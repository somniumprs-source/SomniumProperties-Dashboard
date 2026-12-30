// Contas do separador «Objetivos 2027» do Dashboard. O servidor devolve só os
// registos (imóveis, passagens de fase, análises, consultores e chamadas); aqui
// constroem-se as séries semanais por cidade e as metas de cada semana, para a
// página somar qualquer período (semana, mês, trimestre, semestre ou ano).
import {
  CIDADES, REGIAO_CIDADE, METAS_ANUAIS, PLANO_CEDENCIAS, MARCOS_FLIPS, PESO_TRIMESTRE, CONSULTORES, TAXA_IMPOSTO, LUCRO_POR_NEGOCIO, PRAZOS, ROI_MIN, INVESTIDORES_TRIMESTRE,
} from './metas2027.js'
import { motivoPrincipal } from '../components/crm/detailPanelConstants.js'

export const FASES_NEGOCIO = new Set(['Wholesaling', 'CAEP', 'Fix and Flip'])
const PORTAIS = 'Pesquisa em portais/sites'
const MES = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']
const DIA = 86400000

// Datas do funil vêm como 'AAAA-MM-DD' (ou com hora): lê-las como data local.
export function lerData(v) {
  if (!v) return null
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v))
  if (m && String(v).length <= 10) return new Date(+m[1], +m[2] - 1, +m[3])
  const d = new Date(v)
  return isNaN(d) ? null : d
}
const soDia = d => new Date(d.getFullYear(), d.getMonth(), d.getDate())
// Primeiro contacto em 24 horas: com só o dia da chamada, é o próprio dia ou o seguinte.
const PRAZO_CONTACTO_DIAS = 1

// Dias úteis (segunda a sexta) entre duas datas; 0 no mesmo dia.
export function diasUteis(a, b) {
  if (!a || !b) return null
  let x = soDia(a), y = soDia(b)
  if (y < x) return 0
  let n = 0
  while (x < y) { x = new Date(x.getTime() + DIA); const w = x.getDay(); if (w !== 0 && w !== 6) n++ }
  return n
}

// Semanas ISO do ano: a 1.ª é a que contém o dia 4 de janeiro.
export function semanasDoAno(ano) {
  const j4 = new Date(ano, 0, 4), wd = (j4.getDay() + 6) % 7
  const ini = new Date(ano, 0, 4 - wd), wk = []
  for (let k = 0; k < 53; k++) {
    const s = new Date(ini.getFullYear(), ini.getMonth(), ini.getDate() + 7 * k)
    const th = new Date(s.getFullYear(), s.getMonth(), s.getDate() + 3)
    if (th.getFullYear() !== ano) break
    wk.push({ s, e: new Date(s.getFullYear(), s.getMonth(), s.getDate() + 6), m: th.getMonth(), q: Math.floor(th.getMonth() / 3) })
  }
  return wk
}

// Calendário do filtro de período do Dashboard: semanas ISO do ano e quantas
// já começaram. Serve a Visão geral e os departamentos, para todos os
// separadores contarem exatamente os mesmos dias.
export function calendario(ano, hoje = new Date()) {
  const wk = semanasDoAno(ano), NW = wk.length
  const ini = wk[0].s.getTime()
  const semana = d => { if (!d) return -1; const k = Math.floor((soDia(d).getTime() - ini) / (7 * DIA)); return k >= 0 && k < NW ? k : -1 }
  const kHoje = semana(hoje)
  const W = hoje < wk[0].s ? 0 : kHoje < 0 ? NW : kHoje + 1 // semanas já começadas
  return { ano, wk, NW, W, semana }
}

export function construir(raw, ano, hoje = new Date()) {
  const { wk, NW, W, semana } = calendario(ano, hoje)
  const nQ = [0, 0, 0, 0]; wk.forEach(w => nQ[w.q]++)
  const cidadeDe = regiao => (regiao === REGIAO_CIDADE.Porto ? 'Porto' : regiao === REGIAO_CIDADE.Coimbra ? 'Coimbra' : null)

  const KEYS = ['receb', 'recebC', 'recebP', 'qual', 'qualC', 'qualP', 'off', 'visitas', 'estudos', 'propostas', 'aceites',
    'neg', 'ced', 'flip', 'pcN', 'pcIn', 'viN', 'viIn', 'dpIn', 'daIn', 'cham', 'recebCons', 'roiOk', 'roiSem']
  const D = {}
  for (const c of CIDADES) { D[c] = {}; for (const k of KEYS) D[c][k] = Array(NW).fill(0); D[c].pcDias = wk.map(() => []); D[c].viDias = wk.map(() => []); D[c].dpDias = wk.map(() => []); D[c].daDias = wk.map(() => []) }
  const add = (c, key, d, n = 1) => { const k = semana(d); if (c && k >= 0) D[c][key][k] += n; return k }

  const imoveis = raw?.imoveis || []
  const porId = new Map(imoveis.map(i => [i.id, i]))
  for (const i of imoveis) {
    const c = cidadeDe(i.regiao); if (!c) continue
    const dAdd = lerData(i.data_adicionado), portal = !i.origem || i.origem === PORTAIS
    const kA = add(c, 'receb', dAdd)
    if (kA >= 0) {
      D[c][portal ? 'recebP' : 'recebC'][kA]++
      if (!portal && i.tipo_oportunidade === 'Off-Market') D[c].off[kA]++
      if (!portal && i.nome_consultor) D[c].recebCons[kA]++
      D[c].pcN[kA]++
      const dCh = lerData(i.data_chamada)
      // Prazo de 24 horas desde a hora de entrada no CRM. O CRM guarda só o dia da
      // chamada, por isso cumpre quando a chamada é no próprio dia ou no seguinte.
      if (dCh && dAdd) { const dd = Math.max(0, Math.round((soDia(dCh) - soDia(dAdd)) / DIA)); D[c].pcDias[kA].push(dd); if (dd <= PRAZO_CONTACTO_DIAS) D[c].pcIn[kA]++ }
    }
    if (i.criterio_equity && (i.criterio_obra || i.criterio_pressao)) {
      const kq = add(c, 'qual', lerData(i.data_chamada) || dAdd)
      if (kq >= 0) D[c][portal ? 'qualP' : 'qualC'][kq]++
    }
    const dV = lerData(i.data_visita), kV = add(c, 'visitas', dV)
    // O CRM guarda só o dia da visita: 48 horas = até dois dias depois da entrada.
    if (kV >= 0 && dAdd) { const dd = Math.max(0, Math.round((soDia(dV) - soDia(dAdd)) / DIA)); D[c].viN[kV]++; D[c].viDias[kV].push(dd); if (dd <= PRAZOS.visitaHoras / 24) D[c].viIn[kV]++ }
    add(c, 'estudos', lerData(i.data_estudo_mercado))
    const dP = lerData(i.data_proposta), kP = add(c, 'propostas', dP)
    if (kP >= 0 && dAdd) { const du = diasUteis(dAdd, dP); D[c].dpDias[kP].push(du); if (du <= PRAZOS.proposta) D[c].dpIn[kP]++ }
    const dAc = lerData(i.data_proposta_aceite), kAc = add(c, 'aceites', dAc)
    if (kAc >= 0 && dAdd) { const du = diasUteis(dAdd, dAc); D[c].daDias[kAc].push(du); if (du <= PRAZOS.aceite) D[c].daIn[kAc]++ }
  }

  // Passagens de fase (histórico de alterações): negócios e saídas.
  const eventos = (raw?.eventos || []).map(e => ({ ...e, d: lerData(e.em) })).filter(e => e.d).sort((a, b) => a.d - b.d)
  const analise = new Map((raw?.analises || []).map(a => [a.imovel_id, a]))
  const jaNegocio = new Set(), saida = new Map()
  const negocios = []
  for (const e of eventos) {
    const i = porId.get(e.imovel_id), c = cidadeDe(i?.regiao)
    if (!c) continue
    if (FASES_NEGOCIO.has(e.depois) && !FASES_NEGOCIO.has(e.antes) && !jaNegocio.has(e.imovel_id)) {
      jaNegocio.add(e.imovel_id)
      const k = semana(e.d)
      if (k < 0) continue
      D[c].neg[k]++; D[c][e.depois === 'Wholesaling' ? 'ced' : 'flip'][k]++
      const a = analise.get(e.imovel_id)
      if (!a || !(a.capital_necessario > 0)) D[c].roiSem[k]++
      else {
        const t = a.lucro_liquido / a.capital_necessario * 100, an = t * 12 / Math.max(parseInt(a.meses) || 6, 1)
        if (t >= ROI_MIN.total && an >= ROI_MIN.anualizado) D[c].roiOk[k]++
      }
      negocios.push({ k, c, modelo: e.depois })
    }
    if (e.depois === 'Não interessa') saida.set(e.imovel_id, { k: semana(e.d), c, fase: e.antes || '—' })
  }
  const motivos = []
  for (const [id, s] of saida) {
    if (s.k < 0) continue
    motivos.push({ ...s, motivo: motivoPrincipal(porId.get(id)?.motivo_nao_interessa) || 'Sem motivo da lista' })
  }

  for (const ch of raw?.chamadas || []) add(cidadeDe(ch.regiao), 'cham', lerData(ch.data_hora))

  // Consultores parceiros ativos: com um imóvel enviado nos 60 dias antes do fim da semana.
  const datasPorConsultor = new Map()
  for (const i of imoveis) {
    const d = lerData(i.data_adicionado); if (!i.nome_consultor || !d) continue
    const n = i.nome_consultor.trim().toLowerCase()
    if (!datasPorConsultor.has(n)) datasPorConsultor.set(n, [])
    datasPorConsultor.get(n).push(d.getTime())
  }
  const parceiros = (raw?.consultores || []).filter(c => c.estatuto === 'Parceria' || c.estatuto === 'Consultores em Parceria')
  function consAtivos(c, k) {
    const fim = wk[k].e.getTime() + DIA, desde = fim - 60 * DIA
    return parceiros.filter(p => cidadeDe(p.regiao) === c && (datasPorConsultor.get((p.nome || '').trim().toLowerCase()) || []).some(t => t >= desde && t < fim)).length
  }

  const tw = (c, key, k) => METAS_ANUAIS[c][key] * PESO_TRIMESTRE[wk[k].q] / nQ[wk[k].q]
  // Meta semanal de negócios: cedências repartidas pelo trimestre; cada marco de
  // Flips repartido pelas semanas entre o marco anterior e a sua data limite.
  const marcos = Object.fromEntries(CIDADES.map(c => {
    let ini = 0
    return [c, MARCOS_FLIPS[c].map(x => {
      const lim = new Date(ano, x.mes - 1, x.dia)
      let fim = ini; while (fim < NW && wk[fim].s <= lim) fim++
      const o = { ...x, lim, ini, fim, porSemana: fim > ini ? x.n / (fim - ini) : 0 }
      ini = fim
      return o
    })]
  }))
  const tf = (c, k) => marcos[c].reduce((s, x) => s + (k >= x.ini && k < x.fim ? x.porSemana : 0), 0)
  const tc = (c, k) => PLANO_CEDENCIAS[c][wk[k].q] / nQ[wk[k].q]
  const tn = (c, k) => tc(c, k) + tf(c, k)
  function consT(c, k) {
    const q = wk[k].q; let pos = 0
    for (let j = 0; j < k; j++) if (wk[j].q === q) pos++
    const s0 = q ? CONSULTORES[c][q - 1] : CONSULTORES[c][0] / 2
    return s0 + (CONSULTORES[c][q] - s0) * (pos + 1) / nQ[q]
  }
  return { ano, wk, NW, W, D, motivos, negocios, consAtivos, tw, tn, tc, tf, marcos, consT, nQ }
}

// OKR do PRC-3: investidores com capital confirmado, por semana do ano, nas mesmas
// semanas ISO do PRC-1. O CRM não liga a confirmação a um negócio, por isso a divisão
// segue o tipo do investidor: ativo compra cedências, passivo entra com capital nos
// Flips; quem é os dois fica por atribuir.
export function investidoresFechados(capital, ano, hoje = new Date()) {
  const cal = calendario(ano, hoje), { wk, NW, W, semana } = cal
  const nQ = [0, 0, 0, 0]; wk.forEach(w => nQ[w.q]++)
  const S = { total: Array(NW).fill(0), ced: Array(NW).fill(0), flip: Array(NW).fill(0), ambos: Array(NW).fill(0) }
  for (const x of capital || []) {
    const k = semana(lerData(x.em)); if (k < 0) continue
    const ativo = /Ativo/.test(x.tipo || ''), passivo = /Passivo/.test(x.tipo || '')
    S.total[k]++; S[ativo && !passivo ? 'ced' : passivo && !ativo ? 'flip' : 'ambos'][k]++
  }
  const meta = wk.map(w => INVESTIDORES_TRIMESTRE[w.q] / nQ[w.q])
  // A semana em curso conta só os dias já passados.
  const frac = k => (k < W - 1 ? 1 : k > W - 1 ? 0 : Math.min(1, (Math.floor((hoje - wk[k].s) / DIA) + 1) / 7))
  return { ...cal, S, meta, metaAte: n => meta.reduce((s, v, k) => s + (k <= n ? v * frac(k) : 0), 0) }
}

const intervalo = (a, b) => a.getMonth() === b.getMonth() && a.getFullYear() === b.getFullYear()
  ? `${a.getDate()} a ${b.getDate()} de ${MES[a.getMonth()]}`
  : `${a.getDate()} de ${MES[a.getMonth()]}${a.getFullYear() !== b.getFullYear() ? ` de ${a.getFullYear()}` : ''} a ${b.getDate()} de ${MES[b.getMonth()]}${a.getFullYear() !== b.getFullYear() ? ` de ${b.getFullYear()}` : ''}`
const cap = s => s[0].toUpperCase() + s.slice(1)

// Períodos navegáveis, só até à semana atual. `ks` = índices das semanas.
export function periodos(m, tipo) {
  // Antes de o ano começar mostra-se o primeiro período de cada tipo, «por começar».
  const { wk, ano } = m, W = Math.max(m.W, 1)
  const ks = f => { const r = []; for (let k = 0; k < W; k++) if (f(wk[k], k)) r.push(k); return r }
  const emCurso = lista => lista.includes(m.W - 1) && m.W < m.NW
  // `de` e `ate` são as datas que os departamentos pedem ao servidor; o texto
  // por baixo do período mostra sempre os dias exatos que entram na conta.
  const p = (l, lab) => {
    const de = wk[l[0]].s, ate = wk[l[l.length - 1]].e
    return { ks: l, lab, de, ate, sub: `${intervalo(de, ate)}${l[0] >= m.W ? ' · por começar' : emCurso(l) ? ' · em curso' : ''}` }
  }
  if (tipo === 'semana') return ks(() => true).map(k => p([k], `Semana ${k + 1}`))
  if (tipo === 'mes') {
    const meses = [...new Set(ks(() => true).map(k => wk[k].m))]
    return meses.map(mm => p(ks(w => w.m === mm), `${cap(MES[mm])} de ${ano}`))
  }
  if (tipo === 'trimestre') {
    const qs = [...new Set(ks(() => true).map(k => wk[k].q))]
    return qs.map(q => p(ks(w => w.q === q), `${q + 1}.º trimestre`))
  }
  if (tipo === 'semestre') {
    const ss = [...new Set(ks(() => true).map(k => (wk[k].q < 2 ? 0 : 1)))]
    return ss.map(s => p(ks(w => (w.q < 2 ? 0 : 1) === s), `${s + 1}.º semestre`))
  }
  return [p(ks(() => true), `Ano de ${ano}`)]
}

// Data local em 'AAAA-MM-DD', para os parâmetros ?de=&ate= do servidor.
export const dataISO = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

export function mediana(v) {
  if (!v.length) return null
  const s = [...v].sort((a, b) => a - b), h = s.length >> 1
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2
}

// ── Lucro Líquido da Somnium Properties no ano ─────────────────────────────
// Conta-se dinheiro, não negócios: cada pagamento entra no ano da sua data.
// Cedências, mediação e consultoria guardam o valor faturado (antes de
// impostos), por isso o líquido é 79,75% dele; no CAEP e no Fix and Flip o
// lucro do projeto já é a parte líquida da Somnium (análise ativa). Projeto sem
// lucro calculado conta pelo valor médio do objetivo, assinalado.
const FATURADO = new Set(['Wholesaling', 'Mediação Imobiliária', 'Consultoria/Assessoria'])
const num = v => (Number.isFinite(+v) ? +v : 0)

export function lucroDoAno(negocios, ano, ate, hoje = new Date()) {
  const fimAno = new Date(ano, 11, 31, 23, 59, 59)
  const corte = ate < fimAno ? ate : fimAno
  const cidadeDe = r => (r === REGIAO_CIDADE.Porto ? 'Porto' : r === REGIAO_CIDADE.Coimbra ? 'Coimbra' : null)
  const linhas = []
  for (const n of negocios || []) {
    const fator = FATURADO.has(n.categoria) ? 1 - TAXA_IMPOSTO : 1
    const flip = n.categoria === 'CAEP' || n.categoria === 'Fix and Flip'
    let estimado = num(n.lucro_estimado) * fator, fonte = 'análise'
    if (estimado <= 0) { estimado = n.categoria === 'Wholesaling' ? LUCRO_POR_NEGOCIO.ced : flip ? LUCRO_POR_NEGOCIO.flip : 0; fonte = 'valor médio' }
    let pags = n.pagamentos_faseados
    if (typeof pags === 'string') { try { pags = JSON.parse(pags || '[]') } catch { pags = [] } }
    pags = Array.isArray(pags) ? pags.filter(p => num(p.valor) > 0) : []
    const dataVenda = lerData(n.data_escritura_venda) || lerData(n.data_venda) || lerData(n.data_estimada_venda)
    const entradas = pags.length
      ? pags.map(p => ({ d: lerData(p.data), v: num(p.valor) * fator, rec: !!p.recebido }))
      : [{ d: dataVenda, v: num(n.lucro_real) > 0 ? num(n.lucro_real) * fator : estimado, rec: num(n.lucro_real) > 0 }]
    let recebido = 0, aReceber = 0, semData = false, atraso = false, proxima = null
    for (const e of entradas) {
      if (e.d && e.d.getFullYear() !== ano) continue
      if (!e.d) semData = true
      if (e.rec && e.d && e.d <= corte) recebido += e.v
      else {
        aReceber += e.v
        if (e.d && e.d < hoje && !e.rec) atraso = true
        if (e.d && (!proxima || e.d < proxima)) proxima = e.d
      }
    }
    if (recebido + aReceber <= 0) continue
    // Nas cedências (e na mediação e consultoria) mostra-se também o lucro bruto: o valor faturado antes de impostos.
    const bruto = FATURADO.has(n.categoria) ? (recebido + aReceber) / (1 - TAXA_IMPOSTO) : null
    linhas.push({ id: n.id, nome: n.movimento || 'Projeto sem nome', categoria: n.categoria, cidade: cidadeDe(n.regiao), recebido, aReceber, bruto, semData, atraso, proxima, fonte })
  }
  return linhas.sort((a, b) => (b.recebido + b.aReceber) - (a.recebido + a.aReceber))
}
