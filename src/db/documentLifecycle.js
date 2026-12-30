// Lifecycle dos documentos automáticos por imóvel.
// Persistência em Supabase Storage (bucket "Documentos") — sobrevive a deploys
// no Render (filesystem efémero).
//
// Política de persistência:
//   - frozen=false (documento "vivo", ex: Ficha do Imóvel) → 1 só objecto por
//     (imovel, tipo). Cada geração faz upsert no bucket e UPDATE in-place na
//     BD (incrementa `version` para auditoria mas mantém o mesmo `pdf_path`).
//   - frozen=true  (Dossier enviado, NDA assinado, Proposta enviada, etc.) →
//     histórico imutável. Cada geração cria novo objecto `{tipo}_{slug}_v{N}.pdf`
//     e nova linha em documentos_imovel.
//
// Hooks:
//   - imoveis.onCreate         → gera Ficha do Imóvel
//   - imoveis.onUpdate(estado) → regenera documentos da fase
//   - manual                   → POST /api/crm/imoveis/:id/documentos/:tipo/regenerar
import { createClient } from '@supabase/supabase-js'
import { generateDoc, appendDocumentacaoChecklist } from './pdfImovelDocs.js'
import { resolveDealData } from './dossier/dataResolver.js'
import { computeContentHash, shortHash } from './dossier/contentHash.js'
import { getFichaVisitaParaImovel } from './queries.js'
import pool from './pg.js'
import { uploadDocToFolder, isConfigured as isDriveConfigured } from './driveSync.js'

// Labels usados pelo footer dos PDFs — espelha DOC_LABELS em pdfImovelDocs.js
// (mantido aqui para evitar dependencia circular).
const TIPO_LABELS = {
  ficha_imovel: 'Ficha do Imovel',
  ficha_visita: 'Ficha de Visita',
  analise_rentabilidade: 'Analise de Rentabilidade',
  estudo_comparaveis: 'Estudo de Comparaveis',
  proposta_formal: 'Proposta ao Proprietario',
  dossier_investidor: 'Dossier de Investimento',
  proposta_investimento_anonima: 'Proposta de Investimento',
  proposta_cedencia_posicao: 'Proposta de Cedencia de Posicao',
  resumo_negociacao: 'Resumo de Negociacao',
  ficha_follow_up: 'Ficha de Follow Up',
  ficha_descarte: 'Ficha de Descarte',
  relatorio_investimento: 'Analise de Investimento',
  relatorio_comparaveis: 'Estudo de Mercado',
  relatorio_caep: 'Parceria CAEP',
  relatorio_stress: 'Analise de Risco',
  relatorio_documental: 'Relatorio Documental',
}

function shortDocId(imovelId, tipo, version) {
  const idPart = String(imovelId || '').replace(/-/g, '').slice(0, 8) || '00000000'
  return `${idPart}-${tipo}-v${version}`
}

const SUPABASE_URL = process.env.SUPABASE_URL || 'https://mjgusjuougzoeiyavsor.supabase.co'
const SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || ''
const supabase = SUPABASE_SERVICE_KEY ? createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY) : null
const BUCKET = 'Documentos'

let bucketEnsured = false
async function ensureBucket() {
  if (bucketEnsured || !supabase) return
  try {
    const { data: buckets } = await supabase.storage.listBuckets()
    const exists = (buckets || []).some(b => b.name === BUCKET)
    if (!exists) {
      await supabase.storage.createBucket(BUCKET, { public: false })
      console.log(`[docs] bucket "${BUCKET}" criado`)
    }
    bucketEnsured = true
  } catch (e) {
    console.error('[docs] ensureBucket:', e.message)
  }
}

async function streamToBuffer(doc) {
  const chunks = []
  return new Promise((resolve, reject) => {
    doc.on('data', c => chunks.push(c))
    doc.on('end', () => resolve(Buffer.concat(chunks)))
    doc.on('error', reject)
  })
}

function slugify(s) {
  return String(s || '')
    .normalize('NFD').replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'imovel'
}

async function uploadToStorage(storagePath, buf) {
  if (!supabase) {
    // Fallback dev: escreve em disco local sob Relatorios/Storage/<storagePath>.
    const fs = await import('fs')
    const path = await import('path')
    const url = await import('url')
    const __dir = path.dirname(url.fileURLToPath(import.meta.url))
    const root = path.resolve(__dir, '../..')
    const abs = path.join(root, 'Relatorios', 'Storage', storagePath)
    await fs.promises.mkdir(path.dirname(abs), { recursive: true })
    await fs.promises.writeFile(abs, buf)
    return `local://${path.relative(root, abs)}`
  }
  await ensureBucket()
  const { error } = await supabase.storage.from(BUCKET).upload(storagePath, buf, {
    contentType: 'application/pdf',
    upsert: true,
  })
  if (error) throw new Error(`storage upload: ${error.message}`)
  const { data } = supabase.storage.from(BUCKET).getPublicUrl(storagePath)
  return data.publicUrl
}

function storagePathFromUrl(url) {
  if (!url) return null
  const m = url.match(/\/storage\/v1\/object\/public\/Documentos\/(.+)$/)
  return m ? m[1] : null
}

// Bucket privado desde 20/10/2026: os documentos (fichas, propostas, dossiês
// de investidor) deixam de ser legíveis por quem tenha o URL. `pdf_path`
// continua a guardar o URL «público» como identificador; para abrir, gera-se
// um link assinado temporário. null se não for possível (cai para regenerar).
export async function urlAssinadaDocumento(url, segundos = 3600) {
  const p = storagePathFromUrl(url)
  if (!p || !supabase) return null
  const { data, error } = await supabase.storage.from(BUCKET).createSignedUrl(p, segundos)
  return error ? null : data?.signedUrl || null
}

async function removeFromStorage(url) {
  const p = storagePathFromUrl(url)
  if (!p || !supabase) return
  try { await supabase.storage.from(BUCKET).remove([p]) } catch {}
}

// Pipes um PDFKit doc para `res` (download/inline para o cliente) e, em paralelo,
// guarda a última versão. Vai para Supabase Storage se SUPABASE_SERVICE_KEY existir;
// senão escreve em disco no caminho local indicado (fallback de dev).
// Falhas na persistência não interrompem a resposta — apenas log.
export function streamPdfToResAndPersist(pdfDoc, res, { storagePath, localPath } = {}) {
  const chunks = []
  pdfDoc.on('data', c => chunks.push(c))
  pdfDoc.on('end', async () => {
    try {
      const buf = Buffer.concat(chunks)
      if (supabase && storagePath) {
        await uploadToStorage(storagePath, buf)
      } else if (localPath) {
        const fs = await import('fs')
        const path = await import('path')
        await fs.promises.mkdir(path.dirname(localPath), { recursive: true })
        await fs.promises.writeFile(localPath, buf)
      }
    } catch (e) {
      console.error('[docs] persistência da última versão falhou:', storagePath || localPath, e.message)
    }
  })
  pdfDoc.pipe(res)
}

// Documentos gerados que também ficam no Drive do imóvel (tipo -> nome do
// ficheiro). A subpasta vem de DOC_SUBFOLDER_MAP em driveSync: estudos e análise
// em "02 Análises e Estudos" ("Estudo de Mercado" nos imóveis antigos), dossier
// em "03 Propostas".
const NOMES_ESPELHO_DRIVE = {
  estudo_comparaveis: 'Estudo de Mercado',
  relatorio_comparaveis: 'Estudo de Mercado',
  analise_rentabilidade: 'Análise de Rentabilidade',
  dossier_investidor: 'Dossier de Investimento',
}

export async function persistDocumento(imovel, tipo, opts = {}) {
  const out = await persistDocumentoInterno(imovel, tipo, opts)
  if (out?.buffer && NOMES_ESPELHO_DRIVE[tipo] && isDriveConfigured()) {
    try {
      // dedup por nome: substitui a versão anterior no Drive em vez de acumular cópias
      await uploadDocToFolder(imovel.id, out.buffer, `${NOMES_ESPELHO_DRIVE[tipo]} - ${imovel.nome || imovel.id}.pdf`, { tipo })
    } catch (e) { console.error('[docs] espelho Drive:', e.message) }
  }
  return out
}

async function persistDocumentoInterno(imovel, tipo, { trigger, generatedBy = 'system', frozen = false, analise = null } = {}) {
  const slug = slugify(imovel.nome || imovel.ref_interna || imovel.id)
  const generatedAt = new Date()

  // Calcular version ANTES de gerar o PDF, para que o renderer possa
  // imprimir o stamp "Ficha gerada em X · Versão N" no documento.
  let version, existingId, existingPath
  if (frozen) {
    const r = await pool.query(
      `SELECT COALESCE(MAX(version), 0) + 1 AS v FROM documentos_imovel WHERE imovel_id = $1 AND tipo = $2`,
      [imovel.id, tipo]
    )
    version = Number(r.rows[0].v)
  } else {
    const existing = await pool.query(
      `SELECT id, version, pdf_path FROM documentos_imovel
        WHERE imovel_id = $1 AND tipo = $2 AND frozen = false
        ORDER BY version DESC LIMIT 1`,
      [imovel.id, tipo]
    )
    if (existing.rows.length > 0) {
      existingId = existing.rows[0].id
      existingPath = existing.rows[0].pdf_path
      version = Number(existing.rows[0].version) + 1
    } else {
      version = 1
    }
  }

  // Hash SHA-256 dos campos financeiros canonicos — tamper-evidence.
  // Calculado antes do render para que o footer mostre os primeiros 12 chars.
  let pdfHashShort = ''
  try {
    const deal = resolveDealData(imovel, analise)
    const fullHash = computeContentHash(deal, version)
    pdfHashShort = shortHash(fullHash)
  } catch (e) {
    console.warn('[docs] hash do conteudo falhou:', e.message)
  }

  const imForRender = {
    ...imovel,
    _version: version,
    _generatedAt: generatedAt.toISOString(),
    _documentId: shortDocId(imovel.id, tipo, version),
    _tipoLabel: TIPO_LABELS[tipo] || tipo,
    _pdfHashShort: pdfHashShort,
  }
  // Ficha de visita: pre-preencher o PDF com as respostas da visita mais recente.
  if (tipo === 'ficha_visita') {
    try { imForRender._fichaVisita = await getFichaVisitaParaImovel(imovel.id) } catch {}
  }
  const pdfDoc = await generateDoc(tipo, imForRender, analise)
  if (!pdfDoc) return null
  let buf = await streamToBuffer(pdfDoc)
  // Dossier de Investimento: anexar PDFs importados na checklist de documentação
  // ao fim do ficheiro entregue ao investidor (pdf-lib merge). Os outros tipos
  // não levam anexos — appendDocumentacaoChecklist é noop sem documentos.
  if (tipo === 'dossier_investidor') {
    buf = await appendDocumentacaoChecklist(buf, imForRender)
  }

  if (frozen) {
    const storagePath = `${imovel.id}/${tipo}_${slug}_v${version}.pdf`
    const url = await uploadToStorage(storagePath, buf)
    await pool.query(
      `INSERT INTO documentos_imovel (imovel_id, tipo, version, pdf_path, pdf_size_bytes, frozen, trigger_event, generated_by, snapshot_data, generated_at)
       VALUES ($1, $2, $3, $4, $5, true, $6, $7, $8, $9)`,
      [imovel.id, tipo, version, url, buf.length, trigger || null, generatedBy, imovel, generatedAt]
    )
    return { tipo, version, pdfPath: url, sizeBytes: buf.length, frozen: true, buffer: buf }
  }

  // Vivo: 1 só ficheiro por (imovel, tipo). Upsert no bucket + UPDATE in-place.
  const storagePath = `${imovel.id}/${tipo}_${slug}.pdf`
  const url = await uploadToStorage(storagePath, buf)

  if (existingId) {
    if (existingPath && existingPath !== url) await removeFromStorage(existingPath)
    await pool.query(
      `UPDATE documentos_imovel
          SET version = $1, pdf_path = $2, pdf_size_bytes = $3,
              trigger_event = $4, generated_by = $5, snapshot_data = $6,
              generated_at = $7
        WHERE id = $8`,
      [version, url, buf.length, trigger || null, generatedBy, imovel, generatedAt, existingId]
    )
    return { tipo, version, pdfPath: url, sizeBytes: buf.length, frozen: false, replaced: true, buffer: buf }
  }

  await pool.query(
    `INSERT INTO documentos_imovel (imovel_id, tipo, version, pdf_path, pdf_size_bytes, frozen, trigger_event, generated_by, snapshot_data, generated_at)
     VALUES ($1, $2, 1, $3, $4, false, $5, $6, $7, $8)`,
    [imovel.id, tipo, url, buf.length, trigger || null, generatedBy, imovel, generatedAt]
  )
  return { tipo, version: 1, pdfPath: url, sizeBytes: buf.length, frozen: false, replaced: false, buffer: buf }
}

// ── Hooks por evento ─────────────────────────────────
export async function onImovelCreated(imovel) {
  try {
    return await persistDocumento(imovel, 'ficha_imovel', { trigger: 'imovel.created' })
  } catch (e) {
    console.error('[docs] Falha ao gerar Ficha:', e.message)
    return null
  }
}

// Ao apagar um imóvel, apaga também os PDFs dele no bucket (decisão do João,
// 20/10/2026 — os documentos de imóveis apagados ficavam para sempre no
// Storage). Os registos em documentos_imovel já saem por ON DELETE CASCADE.
// Só aceita um UUID: nunca pode apagar a raiz do bucket nem outra pasta.
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export async function apagarDocumentosDoImovel(imovelId) {
  if (!supabase || !UUID_RE.test(String(imovelId || ''))) return 0
  let apagados = 0
  for (const pasta of [String(imovelId), `imoveis/${imovelId}`]) {
    const { data, error } = await supabase.storage.from(BUCKET).list(pasta, { limit: 1000 })
    if (error || !data?.length) continue
    const caminhos = data.filter((f) => f.id).map((f) => `${pasta}/${f.name}`)
    if (!caminhos.length) continue
    const r = await supabase.storage.from(BUCKET).remove(caminhos)
    if (r.error) throw new Error(`apagar documentos do imóvel ${imovelId}: ${r.error.message}`)
    apagados += caminhos.length
  }
  return apagados
}

// Ao apagar um imóvel, apaga também as fotos dele no bucket Imoveis (decisão
// do João, 20/10/2026): imoveis/<id>/*, imoveis/<id>_scraped_* e as imagens
// das análises do imóvel (analises/<analiseId>/*, ids recolhidos antes do
// delete — as análises saem por cascata). Nunca apaga uma foto ainda usada
// por um negócio (snapshot da análise) ou pelos comparáveis de outra análise.
// Só aceita UUIDs; assets/ e outras pastas nunca são tocadas.
export async function apagarFotosDoImovel(imovelId, analiseIds = []) {
  if (!supabase || !UUID_RE.test(String(imovelId || ''))) return 0
  const B = 'Imoveis'
  const caminhos = []
  const pasta = await supabase.storage.from(B).list(`imoveis/${imovelId}`, { limit: 1000 })
  for (const f of pasta.data || []) if (f.id) caminhos.push(`imoveis/${imovelId}/${f.name}`)
  const soltas = await supabase.storage.from(B).list('imoveis', { limit: 1000, search: String(imovelId) })
  for (const f of soltas.data || []) if (f.id && f.name.startsWith(`${imovelId}_`)) caminhos.push(`imoveis/${f.name}`)
  for (const aid of analiseIds) {
    if (!UUID_RE.test(String(aid))) continue
    const r = await supabase.storage.from(B).list(`analises/${aid}`, { limit: 1000 })
    for (const f of r.data || []) if (f.id) caminhos.push(`analises/${aid}/${f.name}`)
  }
  if (!caminhos.length) return 0
  // Fotos ainda referidas fora do imóvel apagado ficam.
  const { rows } = await pool.query(
    `SELECT coalesce(analise_snapshot::text, '') || coalesce(analise_final::text, '') AS t FROM negocios
      WHERE coalesce(analise_snapshot::text, '') || coalesce(analise_final::text, '') LIKE '%/Imoveis/%'
     UNION ALL
     SELECT comparaveis::text FROM analises WHERE comparaveis::text LIKE '%/Imoveis/%'`,
  )
  const usadas = rows.map((r) => r.t).join('\n')
  const apagar = caminhos.filter((c) => !usadas.includes(`/Imoveis/${c}`))
  for (let i = 0; i < apagar.length; i += 50) {
    const r = await supabase.storage.from(B).remove(apagar.slice(i, i + 50))
    if (r.error) throw new Error(`apagar fotos do imóvel ${imovelId}: ${r.error.message}`)
  }
  return apagar.length
}

export async function listDocumentos(imovelId) {
  const r = await pool.query(
    `SELECT id, tipo, version, pdf_path, pdf_size_bytes, frozen, trigger_event, generated_at
       FROM documentos_imovel
      WHERE imovel_id = $1
      ORDER BY tipo, frozen, version DESC`,
    [imovelId]
  )
  // pdf_url: link assinado para abrir (o bucket é privado)
  return Promise.all(r.rows.map(async (d) => ({ ...d, pdf_url: await urlAssinadaDocumento(d.pdf_path) })))
}
