/**
 * Contabilidade — agrega todas as faturas anexadas no CRM num único sítio
 * (aba Financeiro › Contabilidade) e exporta um ZIP para entregar à contabilidade.
 *
 * Fontes:
 *  - despesas.documentos (JSON)  → Financeiro › Despesas e Projecto › Faturas
 *  - projeto_documentos tipo 'fatura' → Projecto › Documentos
 *
 * Período filtrado pela data da despesa (projeto_documentos não tem data de
 * despesa: usa a data de carregamento).
 *
 * Port Deno: supabase/functions/_shared/contabilidade.ts (manter em paralelo).
 */
import path from 'path'
import { fileURLToPath } from 'url'
import { readFile } from 'fs/promises'
import { zipSync } from 'fflate'
import ExcelJS from 'exceljs'
import pool from './pg.js'
import { sendGmail } from './gmailSend.js'
// Destinatário dos envios mensais: variável de ambiente CONTABILIDADE_EMAIL (fora do código).
const EMAIL_CONTABILIDADE = process.env.CONTABILIDADE_EMAIL || ''
import { REGRA_DOCUMENTO_DESDE } from '../constants/regrasDespesas.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PUBLIC_DIR = path.join(__dirname, '..', '..', 'public')

let colunasOk = false
async function ensureColunas() {
  if (colunasOk) return
  await pool.query(`
    ALTER TABLE despesas ADD COLUMN IF NOT EXISTS enviada_contabilidade_em TIMESTAMPTZ;
    ALTER TABLE projeto_documentos ADD COLUMN IF NOT EXISTS enviada_contabilidade_em TIMESTAMPTZ;
    ALTER TABLE projeto_documentos ADD COLUMN IF NOT EXISTS validado_contabilidade BOOLEAN;
    CREATE TABLE IF NOT EXISTS contabilidade_fechos (
      mes TEXT PRIMARY KEY,
      fechado_em TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      faturas INTEGER NOT NULL DEFAULT 0
    );
    ALTER TABLE contabilidade_fechos ADD COLUMN IF NOT EXISTS excecoes JSONB;
    CREATE TABLE IF NOT EXISTS contabilidade_envios (
      id BIGSERIAL PRIMARY KEY,
      mes TEXT NOT NULL,
      tipo TEXT NOT NULL,
      faturas INTEGER NOT NULL DEFAULT 0,
      total NUMERIC,
      para TEXT,
      message_id TEXT,
      enviado_em TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `)
  colunasOk = true
}

function valorDespesa(d) {
  const mensal = Number(d.custo_mensal) || 0
  const anual = Number(d.custo_anual) || 0
  if (d.timing === 'Anual') return anual || mensal
  return mensal || anual
}

function parseDocs(raw) {
  if (!raw) return []
  try { const v = typeof raw === 'string' ? JSON.parse(raw) : raw; return Array.isArray(v) ? v : [] } catch { return [] }
}

// ── Regras de elegibilidade para a contabilidade ──
// Só seguem documentos fiscais emitidos à empresa (NIF abaixo) e os
// comprovativos de impostos pagos à AT. Orçamentos, comprovativos bancários e
// faturas a outro NIF ficam de fora. Casos duvidosos não entram sem validação.
export const NIF_EMPRESA = '519478738'
// Taxas de retenção na fonte de IRS (categoria B) mais comuns.
const TAXAS_RETENCAO = [0.25, 0.23, 0.2, 0.115]
const TIPOS_FISCAIS = ['fatura', 'fatura_recibo', 'recibo']
const RE_IMPOSTO = /\b(IMT|IS|IMI|AIMI|IUC)\b|[Ii]mposto|[Ss]elo|[Ff]inan[cç]as|[Aa]utoridade [Tt]ribut[aá]ria/
const RE_ORCAMENTO = /or[çc]amento|pro-?forma|pr[oó]-forma/i

const digitos = (s) => String(s || '').replace(/\D/g, '')
const normalizar = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]/gi, '').toUpperCase()
function dataValida(s) {
  const v = String(s || '').slice(0, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) ? v : null
}

/** @returns {{excluir?: string, pasta?: string, motivos: string[]}} */
export function classificarDocumento(l, d, doc, valorCrm) {
  const tipo = String(l?.tipo || '')
  const numero = String(l?.numero || '')
  const nifOk = digitos(l?.cliente_nif) === NIF_EMPRESA
  if (/^OR\b/i.test(numero.trim()) || RE_ORCAMENTO.test(String(doc?.name || ''))) return { excluir: 'orçamento, não é documento fiscal', motivos: [] }
  if (tipo === 'comprovativo_pagamento') {
    const imposto = !l?.fornecedor && (RE_IMPOSTO.test(String(d?.movimento || '').trim()) || /^\d{4}\.\d+$/.test(numero.trim()))
    if (!imposto) return { excluir: 'comprovativo de pagamento, não é fatura', motivos: [] }
    if (!nifOk) return { excluir: `comprovativo de imposto com NIF ${l?.cliente_nif || 'em falta'}`, motivos: [] }
    return { pasta: 'Impostos', motivos: [] }
  }
  if (!nifOk) return { excluir: l?.cliente_nif ? `emitida ao NIF ${l.cliente_nif}, não ao da empresa` : 'sem NIF da empresa no documento', motivos: [] }
  const motivos = []
  if (!TIPOS_FISCAIS.includes(tipo)) motivos.push('Tipo de documento não identificado como fatura ou recibo')
  if (!numero.trim()) motivos.push('Sem número de documento')
  if (l?.confianca === 'baixa') motivos.push('Leitura da IA com confiança baixa')
  const total = Number(l?.total)
  // Valor no CRM = valor pago: com retenção na fonte (honorários) é o total menos
  // a retenção sobre a base sem IVA, e não conta como diferença.
  const semIva = Number(l?.sem_iva)
  const bate = (v) => Math.abs(v - valorCrm) <= 1
  const comRetencao = semIva > 0 && TAXAS_RETENCAO.some(t => bate(total - semIva * t))
  if (l?.moeda === 'EUR' && total > 0 && valorCrm > 0 && !bate(total) && !comRetencao) {
    motivos.push(`Total do documento ${total.toFixed(2)} € diferente do valor no CRM ${Number(valorCrm).toFixed(2)} €`)
  }
  return { pasta: 'Faturas', motivos }
}

/**
 * Decisão manual sobre um documento em "A validar".
 * @param {{id: string, incluir: boolean}} opts  id 'd:<despesa>:<anexo>' ou 'p:<projeto_documento>'
 */
export async function validarDocumento({ id, incluir }) {
  await ensureColunas()
  if (typeof incluir !== 'boolean') throw new Error('incluir tem de ser true ou false')
  if (id.startsWith('p:')) {
    const { rowCount } = await pool.query('UPDATE projeto_documentos SET validado_contabilidade = $2 WHERE id = $1', [id.slice(2), incluir])
    if (!rowCount) throw new Error('Documento não encontrado')
    return { ok: true }
  }
  const m = id.match(/^d:(.+):([^:]+)$/)
  if (!m) throw new Error('Identificador inválido')
  const [, despesaId, docId] = m
  const { rows: [d] } = await pool.query('SELECT documentos FROM despesas WHERE id = $1', [despesaId])
  if (!d) throw new Error('Despesa não encontrada')
  let encontrado = false
  const docs = parseDocs(d.documentos).map(x => {
    if (x.id !== docId) return x
    if (!x.leitura) throw new Error('Documento ainda não foi lido pela IA')
    encontrado = true
    return { ...x, leitura: { ...x.leitura, validado_contabilidade: incluir, validado_em: new Date().toISOString() } }
  })
  if (!encontrado) throw new Error('Anexo não encontrado')
  await pool.query('UPDATE despesas SET documentos = $2, updated_at = NOW() WHERE id = $1', [despesaId, JSON.stringify(docs)])
  return { ok: true }
}

/**
 * @param {{de: string, ate: string, pendentes?: boolean}} opts  datas YYYY-MM-DD
 * @returns {{faturas: object[]}}  só registos com PDF anexado
 */
export async function listarFaturas({ de, ate, pendentes = false }) {
  await ensureColunas()
  const faturas = []
  // Anexos ainda sem leitura da IA: não se sabe o NIF, por isso não entram no
  // ZIP, mas aparecem como aviso para não se perderem.
  const porLer = []
  // Documentos que precisam de confirmação manual antes de seguir.
  const aValidar = []
  // Despesas com anexos, mas nenhum serve à contabilidade.
  const semFatura = []

  const { rows: despesas } = await pool.query(
    `SELECT d.id, d.movimento, d.categoria, d.data, d.custo_mensal, d.custo_anual, d.timing,
            d.created_at, d.fornecedor, d.pago, d.documentos, d.negocio_id, d.enviada_contabilidade_em,
            n.movimento AS negocio_nome, i.nome AS imovel_nome
       FROM despesas d
       LEFT JOIN negocios n ON d.negocio_id = n.id
       LEFT JOIN imoveis i ON n.imovel_id = i.id
      WHERE d.documentos IS NOT NULL AND d.documentos NOT IN ('', '[]')
        AND ($1::boolean = false OR d.enviada_contabilidade_em IS NULL)
      ORDER BY d.data DESC NULLS LAST, d.movimento`,
    [pendentes],
  )
  // Mesmo documento (fornecedor + número) anexado em mais de um registo.
  const vistos = new Map()
  for (const d of despesas) {
    // Sem data de despesa → data de registo.
    const dataCrm = d.data ? String(d.data).slice(0, 10) : String(d.created_at).slice(0, 10)
    const base = {
      fonte: 'despesa',
      registo_id: d.id,
      origem: d.negocio_id ? 'Projecto' : 'Despesas',
      descricao: d.movimento,
      fornecedor: d.fornecedor || null,
      categoria: d.categoria || null,
      projeto: d.imovel_nome || d.negocio_nome || null,
      valor: valorDespesa(d),
      pago: !!d.pago,
      enviada_em: d.enviada_contabilidade_em || null,
    }
    let temValido = false
    const excluidos = []
    for (const doc of parseDocs(d.documentos)) {
      const l = doc?.leitura
      const id = `d:${d.id}:${doc.id}`
      // Mês contabilístico = data de emissão do documento; sem ela, a da despesa.
      const data = dataValida(l?.data) || dataCrm
      if (data < de || data > ate) continue
      const ref = { id, data, descricao: d.movimento, projeto: base.projeto, valor: base.valor, ficheiro: doc.name, url: doc.path }
      if (!l) { porLer.push(ref); temValido = true; continue }
      const c = classificarDocumento(l, d, doc, base.valor)
      if (c.excluir) { excluidos.push(`${doc.name}: ${c.excluir}`); continue }
      temValido = true
      const motivos = [...c.motivos]
      const chave = l.numero ? `${digitos(l.fornecedor_nif) || normalizar(l.fornecedor)}|${normalizar(l.numero)}` : null
      if (chave && vistos.has(chave)) motivos.push(`Documento ${l.numero} também anexado em "${vistos.get(chave)}"`)
      else if (chave) vistos.set(chave, d.movimento)
      if (l.validado_contabilidade === false) continue
      if (motivos.length && l.validado_contabilidade !== true) { aValidar.push({ ...ref, motivos }); continue }
      faturas.push({
        ...base, id, data, pasta: c.pasta, numero: l.numero || null,
        fornecedor: l.fornecedor || base.fornecedor,
        validado_manual: l.validado_contabilidade === true,
        tipo_doc: l.tipo || null,
        fornecedor_nif: l.fornecedor_nif || null,
        total_doc: (!l.moeda || l.moeda === 'EUR') && Number(l.total) > 0 ? Number(l.total) : null,
        sem_iva: (!l.moeda || l.moeda === 'EUR') && Number(l.sem_iva) > 0 ? Number(l.sem_iva) : null,
        ficheiro: doc.name, url: doc.path, mime: doc.type || null,
      })
    }
    if (!temValido && excluidos.length && dataCrm >= de && dataCrm <= ate) {
      semFatura.push({ id: d.id, data: dataCrm, descricao: d.movimento, projeto: base.projeto, valor: base.valor, motivos: excluidos })
    }
  }

  const { rows: docsProjeto } = await pool.query(
    `SELECT pd.id, pd.nome, pd.url, pd.mime, pd.notas, pd.created_at, pd.negocio_id, pd.enviada_contabilidade_em,
            pd.validado_contabilidade, n.movimento AS negocio_nome, i.nome AS imovel_nome
       FROM projeto_documentos pd
       LEFT JOIN negocios n ON pd.negocio_id = n.id
       LEFT JOIN imoveis i ON n.imovel_id = i.id
      WHERE pd.tipo = 'fatura'
        AND (pd.created_at AT TIME ZONE 'Europe/Lisbon')::date BETWEEN $1::date AND $2::date
        AND ($3::boolean = false OR pd.enviada_contabilidade_em IS NULL)
      ORDER BY pd.created_at`,
    [de, ate, pendentes],
  )
  for (const p of docsProjeto) {
    if (p.validado_contabilidade === false) continue
    const data = new Date(p.created_at).toISOString().slice(0, 10)
    const descricao = p.notas || String(p.nome).replace(/\.[a-zA-Z0-9]{2,5}$/, '')
    const projeto = p.imovel_nome || p.negocio_nome || null
    // Sem leitura da IA: o NIF não foi verificado, só entra depois de confirmado.
    if (p.validado_contabilidade !== true) {
      aValidar.push({ id: `p:${p.id}`, data, descricao, projeto, valor: null, ficheiro: p.nome, url: p.url,
        motivos: ['Documento de projecto: NIF do cliente não verificado'] })
      continue
    }
    faturas.push({
      fonte: 'projeto_documento',
      registo_id: p.id,
      id: `p:${p.id}`,
      origem: 'Projecto · Documentos',
      data,
      pasta: 'Faturas',
      numero: null,
      descricao,
      fornecedor: null,
      categoria: null,
      projeto,
      valor: null,
      pago: null,
      validado_manual: true,
      enviada_em: p.enviada_contabilidade_em || null,
      ficheiro: p.nome,
      url: p.url,
      mime: p.mime || null,
    })
  }

  // Mais recente primeiro.
  faturas.sort((a, b) => b.data.localeCompare(a.data) || String(a.descricao).localeCompare(String(b.descricao)))

  // Lançamentos do período sem fatura nem comprovativo (auditoria D3): não
  // entram no ZIP, mas aparecem para não se perderem.
  const { rows: semDoc } = await pool.query(
    `SELECT d.id, d.movimento, d.data, d.custo_mensal, d.custo_anual, d.timing, d.created_at,
            n.movimento AS negocio_nome, i.nome AS imovel_nome
       FROM despesas d
       LEFT JOIN negocios n ON d.negocio_id = n.id
       LEFT JOIN imoveis i ON n.imovel_id = i.id
      WHERE d.timing IN ('Único', 'Registado')
        AND (d.documentos IS NULL OR d.documentos IN ('', '[]'))
        AND GREATEST(COALESCE(d.custo_mensal, 0), COALESCE(d.custo_anual, 0)) > 0
        AND COALESCE(NULLIF(LEFT(d.data::text, 10), ''), LEFT(d.created_at::text, 10)) BETWEEN $1 AND $2
        AND NULLIF(d.created_at::text, '')::timestamptz >= $3::timestamptz
      ORDER BY d.data DESC NULLS LAST, d.movimento`,
    [de, ate, REGRA_DOCUMENTO_DESDE],
  )
  const porDocumentar = semDoc.map(d => ({
    id: d.id,
    data: d.data ? String(d.data).slice(0, 10) : String(d.created_at).slice(0, 10),
    descricao: d.movimento,
    projeto: d.imovel_nome || d.negocio_nome || null,
    valor: valorDespesa(d),
  }))
  const { rows: fechos } = await pool.query(`SELECT mes, fechado_em, faturas, excecoes FROM contabilidade_fechos ORDER BY mes DESC`)
  return { faturas, porDocumentar, porLer, aValidar, semFatura, fechos }
}

/**
 * Marca registos como entregues à contabilidade e, opcionalmente, fecha os meses enviados.
 * @param {{despesaIds?: string[], documentoIds?: string[], fecharMeses?: string[], porMes?: Object}} ids
 */
export async function marcarEnviadas(ids) {
  const despesaIds = ids.despesaIds || []
  const documentoIds = ids.documentoIds || []
  // Meses enviados ficam fechados: o que entrar depois aparece como envio complementar.
  const fecharMeses = (ids.fecharMeses || []).filter(m => /^\d{4}-\d{2}$/.test(m))
  await ensureColunas()
  for (const m of fecharMeses) {
    const n = (ids.porMes && Number(ids.porMes[m])) || 0
    // Fecho com excepções: pendências aceites conscientemente ficam registadas no mês.
    const exc = ids.excecoes && Array.isArray(ids.excecoes[m]) ? ids.excecoes[m].slice(0, 200) : null
    await pool.query(
      `INSERT INTO contabilidade_fechos (mes, fechado_em, faturas, excecoes) VALUES ($1, NOW(), $2, $3::jsonb)
       ON CONFLICT (mes) DO UPDATE SET fechado_em = NOW(), faturas = contabilidade_fechos.faturas + EXCLUDED.faturas,
         excecoes = COALESCE(EXCLUDED.excecoes, contabilidade_fechos.excecoes)`,
      [m, n, exc && exc.length ? JSON.stringify(exc) : null],
    )
  }
  if (despesaIds.length) {
    await pool.query(`UPDATE despesas SET enviada_contabilidade_em = NOW() WHERE id = ANY($1::text[])`, [despesaIds])
  }
  if (documentoIds.length) {
    await pool.query(`UPDATE projeto_documentos SET enviada_contabilidade_em = NOW() WHERE id = ANY($1::text[])`, [documentoIds])
  }
  return { despesas: despesaIds.length, documentos: documentoIds.length, fechados: fecharMeses }
}

/** Reabre um mês fechado (engano no fecho). */
export async function reabrirMes(mes) {
  if (!/^\d{4}-\d{2}$/.test(String(mes))) throw new Error('Mês inválido (AAAA-MM)')
  await ensureColunas()
  await pool.query(`DELETE FROM contabilidade_fechos WHERE mes = $1`, [mes])
  return { reaberto: mes }
}

// Só ficheiros guardados pelo próprio CRM: Supabase Storage ou /uploads local (dev).
async function lerFicheiro(url) {
  if (!url) throw new Error('sem caminho')
  if (url.startsWith('/uploads/')) {
    const abs = path.normalize(path.join(PUBLIC_DIR, url))
    if (!abs.startsWith(path.join(PUBLIC_DIR, 'uploads'))) throw new Error('caminho inválido')
    return new Uint8Array(await readFile(abs))
  }
  const u = new URL(url)
  if (u.protocol !== 'https:' || !u.hostname.endsWith('.supabase.co')) throw new Error('origem não permitida')
  const res = await fetch(u)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return new Uint8Array(await res.arrayBuffer())
}

function limparNome(s, max = 60) {
  return String(s || '')
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, max) || 'Fatura'
}

function extensao(f) {
  const m = String(f.ficheiro || f.url || '').match(/\.([a-zA-Z0-9]{2,5})(?:\?.*)?$/)
  return m ? m[1].toLowerCase() : 'pdf'
}

function valorNome(v) {
  return v == null ? '' : `_${Number(v).toFixed(2).replace('.', ',')}EUR`
}

const MESES = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro']
const pastaMes = (ym) => `${ym} ${MESES[Number(ym.slice(5, 7)) - 1] || ''}`.trim()
const TIPO_DOC = { fatura: 'Fatura', fatura_recibo: 'Fatura-recibo', recibo: 'Recibo', comprovativo_pagamento: 'Comprovativo' }

/**
 * Gera o ZIP organizado por mês:
 *   <AAAA-MM Mês>/Resumo_<AAAA-MM>.xlsx
 *   <AAAA-MM Mês>/Faturas/<NNN>_<data>_<descricao>_<valor>.ext
 *   <AAAA-MM Mês>/Impostos/<NNN>_...
 *   Resumo_Geral.xlsx (só com mais de um mês)
 * O NNN é o mesmo número da coluna "Nº" do Excel do mês.
 * @returns {{buffer: Uint8Array, fileName: string, total: number, emFalta: number}}
 */
export async function exportarZip({ de, ate, pendentes = false }) {
  const lista = await listarFaturas({ de, ate, pendentes })
  const entradas = {}
  const usados = new Set()
  const porHash = new Map() // mesmo ficheiro anexado em dois sítios → entra uma vez
  const contador = new Map() // AAAA-MM → último Nº
  const linhas = []

  // Cronológico; no mesmo dia, despesas primeiro (em duplicados fica o nome com valor).
  const ordem = [...lista.faturas].sort((a, b) => a.data.localeCompare(b.data)
    || (a.fonte === 'despesa' ? 0 : 1) - (b.fonte === 'despesa' ? 0 : 1)
    || String(a.descricao).localeCompare(String(b.descricao)))
  for (const f of ordem) {
    const ym = f.data.slice(0, 7)
    const sub = f.pasta === 'Impostos' ? 'Impostos' : 'Faturas'
    let erro = null
    let duplicado = null
    let bytes = null
    try {
      bytes = await lerFicheiro(f.url)
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-1', bytes)))
        .map(b => b.toString(16).padStart(2, '0')).join('')
      duplicado = porHash.get(hash) || null
      if (!duplicado) porHash.set(hash, '')
      else duplicado = duplicado.nome
      if (!duplicado) {
        const n = (contador.get(ym) || 0) + 1
        contador.set(ym, n)
        const nn = String(n).padStart(3, '0')
        const base = `${sub}/${nn}_${f.data}_${limparNome(f.descricao)}${valorNome(f.valor)}`
        let rel = `${base}.${extensao(f)}`
        for (let k = 2; usados.has(`${ym}/${rel}`); k++) rel = `${base}_${k}.${extensao(f)}`
        usados.add(`${ym}/${rel}`)
        entradas[`${pastaMes(ym)}/${rel}`] = [bytes, { level: 0 }]
        porHash.set(hash, { nome: `${pastaMes(ym)}/${rel}` })
        linhas.push({ ...f, ym, n, ficheiro_rel: rel, erro: null, duplicado: false })
        continue
      }
    } catch (e) {
      erro = e.message
    }
    linhas.push({ ...f, ym, n: null, ficheiro_rel: erro ? '' : duplicado, erro, duplicado: !!duplicado })
  }

  const meses = [...new Set(linhas.map(l => l.ym))].sort()
  const pend = pendentesPorMes(lista)
  for (const ym of meses) {
    const doMes = linhas.filter(l => l.ym === ym)
    entradas[`${pastaMes(ym)}/Resumo_${ym}.xlsx`] =
      new Uint8Array(await gerarResumoMes({ ym, linhas: doMes, pendentes: pend.filter(p => p.data.slice(0, 7) === ym) }))
  }
  const dMin = linhas[0]?.data || de
  const dMax = linhas[linhas.length - 1]?.data || ate
  if (meses.length > 1) {
    entradas['Resumo_Geral.xlsx'] = new Uint8Array(await gerarResumoGeral({ meses, linhas }))
  }
  const buffer = zipSync(entradas)
  const periodo = meses.length === 1 ? meses[0] : `${meses[0] || dMin.slice(0, 7)}_a_${meses[meses.length - 1] || dMax.slice(0, 7)}`
  return {
    buffer,
    fileName: `Somnium_Contabilidade_${periodo}.zip`,
    total: linhas.filter(l => !l.erro && !l.duplicado).length,
    emFalta: linhas.filter(l => l.erro).length,
    // Registos que seguiram no ZIP (para marcar como enviados só o que foi de facto).
    linhas: linhas.map(l => ({ fonte: l.fonte, registo_id: l.registo_id, valor: l.valor, erro: !!l.erro })),
  }
}

function pendentesPorMes(lista) {
  const out = []
  for (const p of lista.aValidar || []) out.push({ data: p.data, descricao: p.descricao, projeto: p.projeto, valor: p.valor, situacao: 'A validar', motivo: (p.motivos || []).join('; ') })
  for (const p of lista.semFatura || []) out.push({ data: p.data, descricao: p.descricao, projeto: p.projeto, valor: p.valor, situacao: 'Sem fatura válida', motivo: (p.motivos || []).join('; ') })
  for (const p of lista.porLer || []) out.push({ data: p.data, descricao: p.descricao, projeto: p.projeto, valor: p.valor, situacao: 'Por ler', motivo: 'Anexo ainda não lido' })
  for (const p of lista.porDocumentar || []) out.push({ data: p.data, descricao: p.descricao, projeto: p.projeto, valor: p.valor, situacao: 'Sem documento', motivo: 'Fatura em falta' })
  return out.sort((a, b) => a.data.localeCompare(b.data))
}

/** Valores contabilísticos da linha, a partir da leitura do documento. */
function valoresLinha(l) {
  const pago = Number(l.valor) || 0
  const total = l.total_doc != null ? Number(l.total_doc) : (pago || null)
  const base = l.sem_iva != null ? Number(l.sem_iva) : null
  const iva = total != null && base != null ? Math.round((total - base) * 100) / 100 : null
  const retencao = total != null && pago > 0 && total - pago > 1 ? Math.round((total - pago) * 100) / 100 : null
  return { base, iva, total, retencao, pago: pago || null }
}

const COLUNAS_FATURAS = [
  { header: 'Nº', key: 'n', width: 6 },
  { header: 'Data', key: 'data', width: 12 },
  { header: 'Tipo', key: 'tipo', width: 14 },
  { header: 'Nº documento', key: 'numero', width: 22 },
  { header: 'Fornecedor', key: 'fornecedor', width: 26 },
  { header: 'NIF fornecedor', key: 'fornecedor_nif', width: 14 },
  { header: 'Descrição', key: 'descricao', width: 36 },
  { header: 'Categoria', key: 'categoria', width: 16 },
  { header: 'Centro de custo', key: 'centro', width: 26 },
  { header: 'Base (€)', key: 'base', width: 12 },
  { header: 'IVA (€)', key: 'iva', width: 11 },
  { header: 'Total documento (€)', key: 'total', width: 14 },
  { header: 'Retenção (€)', key: 'retencao', width: 12 },
  { header: 'Valor pago (€)', key: 'pago', width: 13 },
  { header: 'Ficheiro', key: 'ficheiro', width: 46 },
  { header: 'Observações', key: 'obs', width: 30 },
]
const COLS_VALOR = ['base', 'iva', 'total', 'retencao', 'pago']

function cabecalho(ws) {
  const r = ws.getRow(1)
  r.font = { bold: true, color: { argb: 'FFFFFFFF' } }
  r.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0D0D0D' } }
  ws.views = [{ state: 'frozen', ySplit: 1 }]
}

/** Preenche uma folha de faturas; prefixo = caminho do Excel até à pasta do mês. */
function folhaFaturas(ws, linhas, prefixo) {
  ws.columns = COLUNAS_FATURAS
  const ord = [...linhas].sort((a, b) => (a.n ?? 9999) - (b.n ?? 9999) || a.data.localeCompare(b.data))
  for (const l of ord) {
    // Duplicado: fica visível mas sem valores, para não somar duas vezes.
    const v = l.duplicado ? {} : valoresLinha(l)
    const row = ws.addRow({
      n: l.n,
      data: l.data,
      tipo: l.pasta === 'Impostos' ? 'Imposto' : (TIPO_DOC[l.tipo_doc] || 'Fatura'),
      numero: l.numero,
      fornecedor: l.fornecedor,
      fornecedor_nif: l.fornecedor_nif,
      descricao: l.descricao,
      categoria: l.categoria,
      centro: l.projeto ? `Projecto · ${l.projeto}` : 'Empresa',
      ...v,
      ficheiro: l.duplicado ? '' : (l.ficheiro_rel || ''),
      obs: l.erro ? `Ficheiro não incluído (${l.erro})` : (l.duplicado ? `Duplicado de ${l.ficheiro_rel} (não somado)` : (v.retencao ? 'Retenção na fonte' : '')),
    })
    if (l.ficheiro_rel && !l.erro && !l.duplicado) {
      row.getCell('ficheiro').value = { text: l.ficheiro_rel, hyperlink: `${prefixo}${l.ficheiro_rel}` }
      row.getCell('ficheiro').font = { color: { argb: 'FF0563C1' }, underline: true }
    }
  }
  for (const k of COLS_VALOR) ws.getColumn(k).numFmt = '#,##0.00'
  cabecalho(ws)
  const ult = ws.rowCount
  if (ult > 1) {
    const tot = { descricao: 'TOTAL' }
    for (const k of COLS_VALOR) {
      const col = ws.getColumn(k).letter
      tot[k] = { formula: `SUM(${col}2:${col}${ult})` }
    }
    ws.addRow(tot).font = { bold: true }
  }
}

async function gerarResumoMes({ ym, linhas, pendentes }) {
  const wb = new ExcelJS.Workbook()
  wb.creator = 'Somnium Properties CRM'
  folhaFaturas(wb.addWorksheet(`Faturas ${ym}`), linhas, '')
  const wp = wb.addWorksheet('Pendentes')
  wp.columns = [
    { header: 'Data', key: 'data', width: 12 },
    { header: 'Descrição', key: 'descricao', width: 40 },
    { header: 'Centro de custo', key: 'centro', width: 26 },
    { header: 'Valor (€)', key: 'valor', width: 12 },
    { header: 'Situação', key: 'situacao', width: 18 },
    { header: 'Motivo', key: 'motivo', width: 60 },
  ]
  for (const p of pendentes) wp.addRow({ ...p, centro: p.projeto ? `Projecto · ${p.projeto}` : 'Empresa' })
  if (!pendentes.length) wp.addRow({ descricao: 'Sem pendentes neste mês' })
  wp.getColumn('valor').numFmt = '#,##0.00'
  cabecalho(wp)
  return wb.xlsx.writeBuffer()
}

async function gerarResumoGeral({ meses, linhas }) {
  const wb = new ExcelJS.Workbook()
  wb.creator = 'Somnium Properties CRM'
  const wt = wb.addWorksheet('Totais')
  wt.columns = [
    { header: 'Mês', key: 'mes', width: 18 },
    { header: 'Documentos', key: 'docs', width: 12 },
    { header: 'Base (€)', key: 'base', width: 13 },
    { header: 'IVA (€)', key: 'iva', width: 12 },
    { header: 'Total documento (€)', key: 'total', width: 15 },
    { header: 'Retenção (€)', key: 'retencao', width: 13 },
    { header: 'Valor pago (€)', key: 'pago', width: 14 },
  ]
  for (const ym of meses) {
    const doMes = linhas.filter(l => l.ym === ym && !l.duplicado)
    const soma = { base: 0, iva: 0, total: 0, retencao: 0, pago: 0 }
    for (const l of doMes) {
      const v = valoresLinha(l)
      for (const k of COLS_VALOR) soma[k] += Number(v[k]) || 0
    }
    for (const k of COLS_VALOR) soma[k] = Math.round(soma[k] * 100) / 100
    wt.addRow({ mes: pastaMes(ym), docs: doMes.length, ...soma })
  }
  for (const k of COLS_VALOR) wt.getColumn(k).numFmt = '#,##0.00'
  cabecalho(wt)
  const ult = wt.rowCount
  const tot = { mes: 'TOTAL', docs: { formula: `SUM(B2:B${ult})` } }
  for (const k of COLS_VALOR) { const c = wt.getColumn(k).letter; tot[k] = { formula: `SUM(${c}2:${c}${ult})` } }
  wt.addRow(tot).font = { bold: true }
  for (const ym of meses) folhaFaturas(wb.addWorksheet(pastaMes(ym)), linhas.filter(l => l.ym === ym), `${pastaMes(ym)}/`)
  return wb.xlsx.writeBuffer()
}

// ── Envio automático à contabilidade ──
// Limite prudente para anexos no Gmail (o máximo da API é 25 MB depois de codificado).
const LIMITE_ZIP = 18 * 1024 * 1024
const ENTIDADE = 'ENCAIXABSOLUTO - Mediação Imobiliária Lda (NIF 519478738)'
const MESES_NOME = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro']
const nomeMes = ym => `${MESES_NOME[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`
const eurTxt = v => new Intl.NumberFormat('pt-PT', { style: 'currency', currency: 'EUR' }).format(v || 0)

/**
 * Envia por Gmail o que falta enviar de um mês (ZIP + Resumo) e só depois marca
 * as faturas como enviadas e fecha o mês. Se o email falhar, nada é marcado.
 * Mês já fechado → envio complementar.
 */
export async function enviarMes({ mes, excecoes = [] }) {
  if (!/^\d{4}-\d{2}$/.test(String(mes))) throw new Error('Mês inválido (AAAA-MM)')
  if (!EMAIL_CONTABILIDADE) throw new Error('Destinatário da contabilidade não configurado (CONTABILIDADE_EMAIL). Nada foi enviado.')
  await ensureColunas()
  const [y, m] = mes.split('-').map(Number)
  const de = `${mes}-01`
  const ate = `${mes}-${String(new Date(y, m, 0).getDate()).padStart(2, '0')}`
  const jaFechado = (await pool.query('SELECT 1 FROM contabilidade_fechos WHERE mes = $1', [mes])).rowCount > 0
  const tipo = jaFechado ? 'complemento' : 'fecho'
  const exc = Array.isArray(excecoes) ? excecoes.filter(x => typeof x === 'string').slice(0, 200) : []

  const z = await exportarZip({ de, ate, pendentes: true })
  // Um registo só conta como enviado se todos os seus ficheiros entraram no ZIP.
  const comErro = new Set(z.linhas.filter(l => l.erro).map(l => `${l.fonte}:${l.registo_id}`))
  const incluidos = new Map()
  for (const l of z.linhas) {
    const k = `${l.fonte}:${l.registo_id}`
    if (!l.erro && !comErro.has(k)) incluidos.set(k, l)
  }
  const regs = [...incluidos.values()]
  const total = regs.reduce((a, l) => a + (Number(l.valor) || 0), 0)

  let messageId = null
  if (regs.length) {
    if (z.buffer.length > LIMITE_ZIP) {
      throw new Error(`O ZIP tem ${(z.buffer.length / 1048576).toFixed(1)} MB e excede o limite do email. Descarregar e enviar manualmente.`)
    }
    const titulo = `${nomeMes(mes)}${tipo === 'complemento' ? ' (complemento)' : ''}`
    const html = `<p>Bom dia,</p>
<p>Seguem em anexo as faturas de <b>${titulo}</b> da ${ENTIDADE}.</p>
<table cellpadding="4" style="border-collapse:collapse">
<tr><td>Documentos</td><td align="right"><b>${z.total}</b></td></tr>
<tr><td>Total</td><td align="right"><b>${eurTxt(total)}</b></td></tr>
</table>
<p>O ficheiro Resumo incluído no ZIP lista cada fatura com fornecedor, NIF, data e valor.</p>
${exc.length ? `<p><b>Documentos em falta neste mês</b> (seguem quando chegarem):</p><ul>${exc.map(t => `<li>${t.replace(/</g, '&lt;')}</li>`).join('')}</ul>` : ''}
<p>Com os melhores cumprimentos,<br>Somnium Properties</p>`
    const r = await sendGmail({
      to: EMAIL_CONTABILIDADE,
      subject: `Faturas Somnium · ${titulo} (${z.total} documento${z.total === 1 ? '' : 's'})`,
      html,
      attachments: [{ filename: z.fileName, mimeType: 'application/zip', content: z.buffer }],
    })
    if (!r.ok) throw new Error(`Falha no envio do email: ${r.error || 'erro desconhecido'}. Nada foi marcado como enviado.`)
    messageId = r.messageId || null
  }

  await marcarEnviadas({
    despesaIds: regs.filter(l => l.fonte === 'despesa').map(l => l.registo_id),
    documentoIds: regs.filter(l => l.fonte === 'projeto_documento').map(l => l.registo_id),
    fecharMeses: [mes],
    porMes: { [mes]: regs.length },
    excecoes: exc.length ? { [mes]: exc } : {},
  })
  if (regs.length) {
    await pool.query(
      `INSERT INTO contabilidade_envios (mes, tipo, faturas, total, para, message_id) VALUES ($1, $2, $3, $4, $5, $6)`,
      [mes, tipo, z.total, total, EMAIL_CONTABILIDADE, messageId],
    )
  }
  return { mes, tipo, enviados: regs.length, documentos: z.total, total, emFalta: z.emFalta, messageId, para: regs.length ? EMAIL_CONTABILIDADE : null }
}

/** Histórico de envios à contabilidade, mais recente primeiro. */
export async function listarEnvios() {
  await ensureColunas()
  const { rows } = await pool.query(
    `SELECT id, mes, tipo, faturas, total, para, message_id, enviado_em FROM contabilidade_envios ORDER BY enviado_em DESC LIMIT 100`,
  )
  return rows.map(r => ({ ...r, total: r.total == null ? null : Number(r.total) }))
}

// ── Estado do fecho mensal: alimenta os alertas do CRM e o cron diário ──
export const PRAZO_DIA_CONTAB = 5
const dataPt = iso => iso.split('-').reverse().join('/')

/**
 * Estado de cada mês com movimento. Um mês conta como fechado se tem fecho e nada
 * por enviar, ou se não tem nada pendente (meses antigos tratados antes dos fechos).
 * filaParada: anexos sem leitura da IA há mais de 24h.
 */
export async function estadoContabilidade(hoje = new Date()) {
  const l = await listarFaturas({ de: '2000-01-01', ate: '2100-12-31' })
  const fechados = new Set((l.fechos || []).map(f => f.mes))
  const meses = {}
  const mes = ym => (meses[ym] ||= { mes: ym, faturas: 0, porEnviar: 0, pendencias: 0 })
  for (const f of l.faturas) { const x = mes(f.data.slice(0, 7)); x.faturas++; if (!f.enviada_em) x.porEnviar++ }
  // Faturas sem NIF da empresa (semFatura) são excepção automática: não bloqueiam o fecho.
  for (const p of [...l.porDocumentar, ...l.aValidar, ...l.porLer]) mes(p.data.slice(0, 7)).pendencias++
  const lista = Object.values(meses).map(x => {
    const [y, m] = x.mes.split('-').map(Number)
    const prazo = new Date(Date.UTC(y, m, PRAZO_DIA_CONTAB, 23, 59, 59))
    const fechado = fechados.has(x.mes) ? !x.porEnviar : (!x.porEnviar && !x.pendencias)
    return { ...x, prazo: prazo.toISOString().slice(0, 10), fechado, emAtraso: !fechado && hoje > prazo }
  }).sort((a, b) => a.mes.localeCompare(b.mes))
  const { rows: filaParada } = await pool.query(
    `SELECT d.id, d.movimento, doc->>'uploaded_at' AS carregado_em
       FROM despesas d,
            jsonb_array_elements(CASE WHEN d.documentos ~ '^\\s*\\[' THEN d.documentos::jsonb ELSE '[]'::jsonb END) doc
      WHERE doc->'leitura' IS NULL
        AND NULLIF(doc->>'uploaded_at', '')::timestamptz < NOW() - INTERVAL '24 hours'`,
  )
  const ant = new Date(Date.UTC(hoje.getUTCFullYear(), hoje.getUTCMonth() - 1, 1)).toISOString().slice(0, 7)
  return { meses: lista, emAtraso: lista.filter(x => x.emAtraso), mesAnterior: lista.find(x => x.mes === ant) || null, filaParada }
}

/** Alertas para a página Alertas do CRM. */
export function alertasContabilidade(est) {
  const out = est.emAtraso.map(x => ({
    tipo: 'fecho_contabilidade', severidade: 'critico', entidade: `Fecho de ${nomeMes(x.mes)}`,
    mensagem: `Prazo ${dataPt(x.prazo)} ultrapassado · ${x.porEnviar} por enviar · ${x.pendencias} pendência(s) (Financeiro › Contabilidade)`,
  }))
  const a = est.mesAnterior
  if (a && !a.fechado && !a.emAtraso) {
    out.push({
      tipo: 'fecho_contabilidade', severidade: 'aviso', entidade: `Fecho de ${nomeMes(a.mes)}`,
      mensagem: `Enviar à contabilidade até ${dataPt(a.prazo)} · ${a.porEnviar} por enviar · ${a.pendencias} pendência(s)`,
    })
  }
  if (est.filaParada.length) {
    out.push({
      tipo: 'fila_ia_parada', severidade: 'critico', entidade: 'Leitura de faturas (IA)',
      mensagem: `${est.filaParada.length} anexo(s) por ler há mais de 24h. Confirmar que o worker IA no Mac está activo e ligado à corrente.`,
    })
  }
  return out
}
