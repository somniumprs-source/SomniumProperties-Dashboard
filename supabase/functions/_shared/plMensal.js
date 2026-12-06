/**
 * P&L mensal com valores reais (separador Financeiro > P&L).
 * Partilhado entre server.js (dev) e supabase/functions/dashboard (produção).
 *
 * - Receitas: tranches recebidas dos negócios, no mês em que foram recebidas.
 *   Negócio sem tranches mas com lucro_real conta no mês da data_venda.
 * - Despesas: só da empresa (sem negocio_id: as de obra estão no custo do
 *   projecto), lançamentos efectivos (Único/Registado), repartidos em partes
 *   iguais pelos meses_referencia (vazio = mês da data).
 * - Previsto (opcional): subscrições activas ainda sem lançamento, do mês
 *   actual em diante.
 * - IRC: estimativa sobre o resultado acumulado do ano (provisão mensal =
 *   diferença do IRC acumulado). Taxas de 2026: 15% até 50.000 € de matéria
 *   colectável (PME) e 19% no excedente. Não inclui derrama nem tributações
 *   autónomas: valor indicativo, confirmar com a contabilidade.
 */

export const IRC_TAXA_PME = 0.15
export const IRC_LIMITE_PME = 50000
export const IRC_TAXA_GERAL = 0.19

export function ircEstimado(resultado) {
  if (!(resultado > 0)) return 0
  const a = Math.min(resultado, IRC_LIMITE_PME) * IRC_TAXA_PME
  const b = Math.max(resultado - IRC_LIMITE_PME, 0) * IRC_TAXA_GERAL
  return r2(a + b)
}

const r2 = (v) => Math.round((v || 0) * 100) / 100
const zeros = () => Array(12).fill(0)

function parseJson(v, fb) {
  if (v == null || v === '') return fb
  if (typeof v !== 'string') return v
  try { return JSON.parse(v) } catch { return fb }
}
function mesesDe(d) {
  const m = parseJson(d.meses_referencia, []).filter((x) => /^\d{4}-\d{2}$/.test(String(x)))
  if (m.length) return m
  return d.data ? [String(d.data).slice(0, 7)] : []
}
function estadoDe(d) {
  const docs = parseJson(d.documentos, [])
  if (d.pago && docs.length) return 'ok'
  if (d.pago) return 'doc'
  if (docs.length) return 'doc_por_pagar'
  return 'due'
}

export function calcularPLMensal({ despesas, negocios, ano, incluirPrevisto = false, hoje = new Date() }) {
  const A = String(ano)
  const mesActual = hoje.toISOString().slice(0, 7)
  const receitas = {}
  const despesasCat = {}
  const previsto = {}
  const detalhe = {}
  const add = (obj, cat, i, v) => { (obj[cat] ??= zeros())[i] = r2(obj[cat][i] + v) }
  const det = (tipo, cat, i, item) => { (detalhe[`${tipo}|${cat}|${i}`] ??= []).push(item) }

  for (const n of negocios || []) {
    if (n.deleted_at) continue
    const cat = n.categoria || 'Outros'
    const pags = parseJson(n.pagamentos_faseados, [])
    if (pags.length) {
      for (const p of pags) {
        const v = parseFloat(p.valor) || 0
        if (!p.recebido || v <= 0 || !String(p.data || '').startsWith(A)) continue
        const i = +String(p.data).slice(5, 7) - 1
        add(receitas, cat, i, v)
        det('r', cat, i, { id: n.id, movimento: `${n.movimento} · ${p.descricao || 'Pagamento'}`, data: p.data, valor: r2(v), estado: 'ok' })
      }
    } else if (Number(n.lucro_real) > 0 && String(n.data_venda || '').startsWith(A)) {
      const i = +String(n.data_venda).slice(5, 7) - 1
      add(receitas, cat, i, Number(n.lucro_real))
      det('r', cat, i, { id: n.id, movimento: n.movimento, data: n.data_venda, valor: r2(n.lucro_real), estado: 'ok' })
    }
  }

  const cobertos = new Map() // subscricao_id -> Set(meses)
  for (const d of despesas || []) {
    if (d.subscricao_id) {
      const s = cobertos.get(d.subscricao_id) ?? new Set()
      for (const m of mesesDe(d)) s.add(m)
      cobertos.set(d.subscricao_id, s)
    }
    if (d.negocio_id || !['Único', 'Registado'].includes(d.timing)) continue
    const valor = Number(d.custo_mensal) || Number(d.custo_anual) || 0
    if (valor <= 0) continue
    const meses = mesesDe(d)
    if (!meses.length) continue
    const parte = valor / meses.length
    const cat = d.categoria || 'Sem categoria'
    for (const m of meses) {
      if (!m.startsWith(A)) continue
      const i = +m.slice(5, 7) - 1
      add(despesasCat, cat, i, parte)
      det('d', cat, i, {
        id: d.id, movimento: d.movimento, fornecedor: d.fornecedor || null, data: d.data,
        valor: r2(valor), parte: r2(parte), meses: meses.length, estado: estadoDe(d),
      })
    }
  }

  if (incluirPrevisto) {
    for (const t of despesas || []) {
      if (t.negocio_id || !['Mensalmente', 'Anual'].includes(t.timing) || t.subscricao_ativa === false || !t.data) continue
      const valor = t.timing === 'Anual' ? Number(t.custo_anual) || 0 : Number(t.custo_mensal) || 0
      if (valor <= 0) continue
      const inicio = String(t.data).slice(0, 7)
      const feitos = cobertos.get(t.id) ?? new Set()
      const cat = t.categoria || 'Sem categoria'
      for (let i = 0; i < 12; i++) {
        const m = `${A}-${String(i + 1).padStart(2, '0')}`
        if (m < mesActual || m < inicio || feitos.has(m)) continue
        if (t.timing === 'Anual' && m.slice(5, 7) !== String(t.data).slice(5, 7)) continue
        (previsto[cat] ??= zeros())[i] = r2(previsto[cat][i] + valor)
        det('p', cat, i, { id: t.id, movimento: t.movimento, data: `${m}-${String(t.data).slice(8, 10)}`, valor: r2(valor), estado: 'previsto' })
      }
    }
  }

  const soma = (obj) => zeros().map((_, i) => r2(Object.values(obj).reduce((s, arr) => s + arr[i], 0)))
  const totalReceitas = soma(receitas)
  const totalDespesas = zeros().map((_, i) => r2(soma(despesasCat)[i] + soma(previsto)[i]))
  const resultadoAntesIRC = totalReceitas.map((v, i) => r2(v - totalDespesas[i]))
  let acc = 0
  let ircAcc = 0
  const irc = []
  const resultadoAcumulado = []
  for (const v of resultadoAntesIRC) {
    acc = r2(acc + v)
    const ircAte = ircEstimado(acc)
    irc.push(r2(ircAte - ircAcc))
    ircAcc = ircAte
    resultadoAcumulado.push(r2(acc - ircAte))
  }
  const resultadoLiquido = resultadoAntesIRC.map((v, i) => r2(v - irc[i]))
  const tot = (arr) => r2(arr.reduce((s, v) => s + v, 0))

  const ordenar = (obj) => Object.fromEntries(Object.entries(obj).sort((a, b) => tot(b[1]) - tot(a[1])))
  return {
    ano: Number(ano),
    mesActual,
    receitas: ordenar(receitas),
    despesas: ordenar(despesasCat),
    previsto,
    detalhe,
    totalReceitas,
    totalDespesas,
    resultadoAntesIRC,
    irc,
    resultadoLiquido,
    resultadoAcumulado,
    totais: {
      receitas: tot(totalReceitas),
      despesas: tot(totalDespesas),
      resultadoAntesIRC: tot(resultadoAntesIRC),
      irc: tot(irc),
      resultadoLiquido: tot(resultadoLiquido),
    },
    irc_taxas: { pme: IRC_TAXA_PME, limitePme: IRC_LIMITE_PME, geral: IRC_TAXA_GERAL },
  }
}
