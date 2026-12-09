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
  return { faturas, porDocumentar, porLer, aValidar, semFatura }
}

/**
 * Marca registos como entregues à contabilidade.
 * @param {{despesaIds?: string[], documentoIds?: string[]}} ids
 */
export async function marcarEnviadas(ids) {
  const despesaIds = ids.despesaIds || []
  const documentoIds = ids.documentoIds || []
  await ensureColunas()
  if (despesaIds.length) {
    await pool.query(`UPDATE despesas SET enviada_contabilidade_em = NOW() WHERE id = ANY($1::text[])`, [despesaIds])
  }
  if (documentoIds.length) {
    await pool.query(`UPDATE projeto_documentos SET enviada_contabilidade_em = NOW() WHERE id = ANY($1::text[])`, [documentoIds])
  }
  return { despesas: despesaIds.length, documentos: documentoIds.length }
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

/**
 * Gera o ZIP: <AAAA-MM>/<data>_<descricao>_<valor>.ext + Resumo.xlsx.
 * @returns {{buffer: Uint8Array, fileName: string, total: number, emFalta: number}}
 */
export async function exportarZip({ de, ate, pendentes = false }) {
  const { faturas } = await listarFaturas({ de, ate, pendentes })
  const entradas = {}
  const usados = new Set()
  const porHash = new Map() // mesmo ficheiro anexado em dois sítios → entra uma vez
  const linhas = []

  // Despesas primeiro: em duplicados fica o nome com valor.
  const ordem = [...faturas].sort((a, b) => (a.fonte === 'despesa' ? 0 : 1) - (b.fonte === 'despesa' ? 0 : 1))
  for (const f of ordem) {
    const pasta = f.pasta === 'Impostos' ? `${f.data.slice(0, 7)}/Impostos` : f.data.slice(0, 7)
    const base = `${pasta}/${f.data}_${limparNome(f.descricao)}${valorNome(f.valor)}`
    let nome = `${base}.${extensao(f)}`
    for (let n = 2; usados.has(nome); n++) nome = `${base}_${n}.${extensao(f)}`
    let erro = null
    let duplicado = null
    try {
      const bytes = await lerFicheiro(f.url)
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-1', bytes)))
        .map(b => b.toString(16).padStart(2, '0')).join('')
      duplicado = porHash.get(hash) || null
      if (!duplicado) {
        entradas[nome] = [bytes, { level: 0 }]
        usados.add(nome)
        porHash.set(hash, nome)
      }
    } catch (e) {
      erro = e.message
    }
    linhas.push({ ...f, ficheiro_zip: erro ? '' : (duplicado || nome), erro, duplicado: !!duplicado })
  }

  linhas.sort((a, b) => a.data.localeCompare(b.data) || String(a.descricao).localeCompare(String(b.descricao)))
  // Período real das faturas (a opção "Todas" usa limites largos).
  const dMin = linhas[0]?.data || de
  const dMax = linhas[linhas.length - 1]?.data || ate
  entradas['Resumo.xlsx'] = new Uint8Array(await gerarResumo({ de: dMin, ate: dMax, linhas }))
  const buffer = zipSync(entradas)
  return {
    buffer,
    fileName: `Faturas_Somnium_${dMin}_a_${dMax}.zip`,
    total: linhas.filter(l => !l.erro && !l.duplicado).length,
    emFalta: linhas.filter(l => l.erro).length,
  }
}

async function gerarResumo({ de, ate, linhas }) {
  const wb = new ExcelJS.Workbook()
  wb.creator = 'Somnium Properties CRM'

  const ws = wb.addWorksheet('Faturas')
  ws.columns = [
    { header: 'Data', key: 'data', width: 12 },
    { header: 'Tipo', key: 'pasta', width: 10 },
    { header: 'Nº documento', key: 'numero', width: 20 },
    { header: 'Descrição', key: 'descricao', width: 40 },
    { header: 'Fornecedor', key: 'fornecedor', width: 24 },
    { header: 'Categoria', key: 'categoria', width: 16 },
    { header: 'Projecto / Imóvel', key: 'projeto', width: 28 },
    { header: 'Origem', key: 'origem', width: 20 },
    { header: 'Valor (€)', key: 'valor', width: 12 },
    { header: 'Pago', key: 'pago', width: 8 },
    { header: 'Ficheiro no ZIP', key: 'ficheiro_zip', width: 50 },
    { header: 'Observações', key: 'erro', width: 30 },
  ]
  for (const l of linhas) {
    ws.addRow({
      ...l,
      pago: l.pago == null ? '' : (l.pago ? 'Sim' : 'Não'),
      erro: l.erro ? `Ficheiro não incluído (${l.erro})` : (l.duplicado ? 'Mesmo ficheiro anexado noutro registo' : ''),
    })
  }
  ws.getColumn('valor').numFmt = '#,##0.00'
  ws.getRow(1).font = { bold: true }
  ws.views = [{ state: 'frozen', ySplit: 1 }]
  const total = linhas.reduce((s, l) => s + (Number(l.valor) || 0), 0)
  const rTotal = ws.addRow({ descricao: `Total (${de} a ${ate})`, valor: total })
  rTotal.font = { bold: true }

  return wb.xlsx.writeBuffer()
}
