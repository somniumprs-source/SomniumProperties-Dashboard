// @ts-nocheck
/**
 * Google Drive — criar/mover pastas de imóveis e listar ficheiros.
 * Port de src/db/driveSync.js para Deno/Edge Functions.
 *
 * Adaptações:
 *  - env via Deno.env.get.
 *  - getGoogleAuth() ENV-ONLY (sem disco) de ./googleAuth.ts.
 *  - uploadDocToFolder: o original recolhia um pdfStream Node em buffer; aqui
 *    aceita Uint8Array | ArrayBuffer | Buffer (ou ainda um stream Node, por
 *    compatibilidade), e faz upload via google-auth-library com body.
 *  - listImovelFiles: extraída do handler GET /imoveis/:id/drive-files do
 *    routes.js (que construía o cliente Drive inline a partir de disco) e
 *    reescrita para usar getGoogleAuth().
 */
import { drive } from "@googleapis/drive";
import { Buffer } from "node:buffer";
import pool from "./pg.ts";
import { getGoogleAuth, isGoogleConfigured } from "./googleAuth.ts";

// Estrutura da Drive reorganizada a 2026-12-10 (scripts/drive-reorg-*). IDs fixos:
// pasta de cada imovel vive numa das 6 fases de "Somnium Properties/01 Imoveis".
const FASE_EM_ANALISE   = '1QSbFaNEK8Somef_6OykcVi4M_0sDtBN4'
const FASE_EM_NEGOCIACAO = '10KW4E2WsIdZ_ogLi_-9_Jv03iyxNWRVm'
const FASE_EM_EXECUCAO  = '1QSPpRVEFK7xRRbBS-HTDV493Twyb4Yw_'
const FASE_DESCARTADOS  = '1_M-Xy8lbHuk2Fo7AfZ1zfp74HSu5pOmI'
const PIPELINE_FOLDER_ID = '1v21YvIPNxJZTmKEj6Gzx8Pv4UucuIshg'         // 01 Imoveis
const INVESTIDORES_FOLDER_ID = '1m4-aLrJrS2ILELYRdOOu-BP7R3IT_rQf'     // 02 Investidores
const EMPRESA_LEGAL_FOLDER_ID = '1fYoToMapBGIsAzZ1X01sQBRjrmrFCKDY'    // 04 Empresa/Legal
const EMPRESA_FINANCEIRO_FOLDER_ID = '13BrA20ru8Cr4lFQIy-zohKGrGbsKP3WH' // 04 Empresa/Financeiro
const ARQUIVO_MORTO_FOLDER_ID = '1L059765qXo4rDMf5Sxj4VbEQEomMDNkV'    // 99 Arquivo Morto

// Mapeamento estado CRM -> pasta de fase no Drive
const ESTADO_FOLDER_MAP = {
  'Pré-aprovação':                  FASE_EM_ANALISE,
  'Adicionado':                     FASE_EM_ANALISE,
  'Chamada Não Atendida':           FASE_EM_ANALISE,
  'Pendentes':                      FASE_EM_ANALISE,
  'Necessidade de Visita':          FASE_EM_ANALISE,
  'Visita Marcada':                 FASE_EM_ANALISE,
  'Estudo de VVR':                  FASE_EM_ANALISE,
  'Criar Proposta ao Proprietário': FASE_EM_NEGOCIACAO,
  'Enviar proposta ao Proprietário':FASE_EM_NEGOCIACAO,
  'Em negociação':                  FASE_EM_NEGOCIACAO,
  'Proposta aceite':                FASE_EM_NEGOCIACAO,
  'Enviar proposta ao investidor':  FASE_EM_NEGOCIACAO,
  'Follow Up após proposta':        FASE_EM_NEGOCIACAO,
  'Reservado':                      FASE_EM_NEGOCIACAO,
  'Wholesaling':                    FASE_EM_EXECUCAO,
  'CAEP':                           FASE_EM_EXECUCAO,
  'Fix and Flip':                   FASE_EM_EXECUCAO,
  'Follow UP':                      FASE_DESCARTADOS,
  'Não interessa':                  FASE_DESCARTADOS,
}

function getDrive() {
  const auth = getGoogleAuth()
  if (!auth) return null
  return drive({ version: 'v3', auth })
}

export function isConfigured() {
  return isGoogleConfigured()
}

// ── Taxonomia das subpastas (por finalidade) dentro da pasta de cada imóvel ──
const SUB_DOCS_LEGAL  = '01 Documentação Legal'
const SUB_ANALISES    = '02 Análises e Estudos'
const SUB_PROPOSTAS   = '03 Propostas'
const SUB_FICHAS      = '04 Fichas e Follow-up'
const SUB_FOTOS       = '05 Fotos'
const SUB_FINANCEIRO  = '06 Financeiro'

const SUBFOLDERS = [SUB_DOCS_LEGAL, SUB_ANALISES, SUB_PROPOSTAS, SUB_FICHAS, SUB_FOTOS, SUB_FINANCEIRO]

// ── Subpastas da pasta partilhada com o investidor (SOP 13, Passo 7) ──
const SUBFOLDERS_INVESTIDOR = [
  '01 Documentação',
  '02 Excel de Controlo de Custos',
  '03 Faturas',
  '04 Fotos do Antes',
  '05 Fotos do Depois',
  '06 Fotos do Progresso Semanal',
]

// Categorização para listImovelFiles — inclui nomes legados (imóveis antigos).
const FOTO_FOLDER_NAMES = new Set([SUB_FOTOS, 'Fotos'])
const DOC_FOLDER_NAMES = new Set([SUB_DOCS_LEGAL, SUB_ANALISES, SUB_PROPOSTAS, SUB_FICHAS, 'Documentos', 'Estudo de Mercado'])

// Tipo de documento gerado → subpasta de destino
const DOC_SUBFOLDER_MAP = {
  analise_rentabilidade:          SUB_ANALISES,
  estudo_comparaveis:             SUB_ANALISES,
  relatorio_documental:           SUB_ANALISES,
  relatorio_investimento:         SUB_ANALISES,
  relatorio_comparaveis:          SUB_ANALISES,
  relatorio_stress:               SUB_ANALISES,
  relatorio_caep:                 SUB_ANALISES,
  proposta_formal:                SUB_PROPOSTAS,
  dossier_investidor:             SUB_PROPOSTAS,
  proposta_investimento_anonima:  SUB_PROPOSTAS,
  proposta_cedencia_posicao:      SUB_PROPOSTAS,
  ficha_imovel:                   SUB_FICHAS,
  ficha_visita:                   SUB_FICHAS,
  resumo_negociacao:              SUB_FICHAS,
  ficha_follow_up:                SUB_FICHAS,
  ficha_descarte:                 SUB_FICHAS,
}

// Pasta de topo para comprovativos de despesas sem imóvel associado.
let financeiroGeralFolderId = EMPRESA_FINANCEIRO_FOLDER_ID

function escapeQ(s) {
  return String(s).replace(/'/g, "\\'")
}

// Normaliza Uint8Array | ArrayBuffer | Buffer | stream Node → Uint8Array.
async function toBytes(data) {
  if (data instanceof Uint8Array) return data
  if (data instanceof ArrayBuffer) return new Uint8Array(data)
  if (data && typeof data.on === 'function') {
    const chunks = []
    await new Promise((resolve, reject) => {
      data.on('data', c => chunks.push(c))
      data.on('end', resolve)
      data.on('error', reject)
    })
    return new Uint8Array(await new Blob(chunks).arrayBuffer())
  }
  return new Uint8Array(data)
}

// Procura subpasta por nome dentro de parentFolderId; cria se faltar (idempotente).
async function ensureSubfolder(drive, parentFolderId, nome) {
  const list = await drive.files.list({
    q: `'${parentFolderId}' in parents and name='${escapeQ(nome)}' and mimeType='application/vnd.google-apps.folder' and trashed=false`,
    fields: 'files(id)',
    supportsAllDrives: true,
  })
  const existing = list.data.files?.[0]?.id
  if (existing) return existing
  const created = await drive.files.create({
    requestBody: { name: nome, mimeType: 'application/vnd.google-apps.folder', parents: [parentFolderId] },
    fields: 'id',
    supportsAllDrives: true,
  })
  return created.data.id
}

// Upload de bytes para um folderId exacto. dedup=true apaga ficheiro homónimo antes.
async function uploadBytesToFolder(drive, folderId, bytes, fileName, mimeType, { dedup = true } = {}) {
  if (dedup) {
    const existing = await drive.files.list({
      q: `'${folderId}' in parents and name='${escapeQ(fileName)}' and trashed=false`,
      fields: 'files(id)',
      supportsAllDrives: true,
    })
    for (const f of existing.data.files || []) {
      await drive.files.delete({ fileId: f.id, supportsAllDrives: true }).catch(() => {})
    }
  }
  const { Readable } = await import('node:stream')
  const file = await drive.files.create({
    requestBody: { name: fileName, mimeType, parents: [folderId] },
    media: { mimeType, body: Readable.from(Buffer.from(bytes)) },
    fields: 'id',
    supportsAllDrives: true,
  })
  return file.data.id
}

// Upload para uma subpasta (por nome) da pasta do imóvel, criando-a se faltar.
// Pastas da estrutura antiga (imóveis criados antes da taxonomia 01-06).
// Se a pasta antiga existir no imóvel, usa-se essa em vez de criar a nova.
const SUBFOLDER_LEGADO = { [SUB_FOTOS]: ['Fotos'] }
const DOC_TIPO_LEGADO = { estudo_comparaveis: ['Estudo de Mercado'], relatorio_comparaveis: ['Estudo de Mercado'] }

async function findSubfolder(drive, parentFolderId, nome) {
  const list = await drive.files.list({
    q: `'${parentFolderId}' in parents and name='${escapeQ(nome)}' and mimeType='application/vnd.google-apps.folder' and trashed=false`,
    fields: 'files(id)',
    supportsAllDrives: true,
  })
  return list.data.files?.[0]?.id || null
}

async function uploadBytesToSubfolder(drive, imovelFolderId, subfolderName, bytes, fileName, mimeType, opts: any = {}) {
  let target = null
  for (const legado of [...(opts?.legado || []), ...(SUBFOLDER_LEGADO[subfolderName] || [])]) {
    target = await findSubfolder(drive, imovelFolderId, legado)
    if (target) break
  }
  if (!target) target = (await ensureSubfolder(drive, imovelFolderId, subfolderName)) || imovelFolderId
  return uploadBytesToFolder(drive, target, bytes, fileName, mimeType, opts)
}

async function ensureFinanceiroGeralFolder(drive) {
  if (financeiroGeralFolderId) return financeiroGeralFolderId
  financeiroGeralFolderId = await ensureSubfolder(drive, PIPELINE_FOLDER_ID, 'Financeiro Geral')
  return financeiroGeralFolderId
}

// Pasta de arquivo para tudo o que é apagado do CRM (fotos, documentos) mas
// tem espelho no Drive — em vez de apagar a cópia no Drive (ou deixá-la
// órfã, como acontecia antes), o ficheiro é movido para aqui, mantendo
// histórico do que já existiu.
let elementosApagadosFolderId: string | null = null
async function ensureElementosApagadosFolder(drive) {
  if (elementosApagadosFolderId) return elementosApagadosFolderId
  elementosApagadosFolderId = await ensureSubfolder(drive, ARQUIVO_MORTO_FOLDER_ID, 'Elementos apagados do CRM')
  return elementosApagadosFolderId
}

/**
 * Move um ficheiro do Drive para a pasta "Elementos apagados do CRM", em vez
 * de o apagar — chamar sempre que um registo com espelho no Drive (foto,
 * documento) é apagado no CRM.
 */
export async function moverParaElementosApagados(fileId: string | null): Promise<boolean> {
  if (!fileId) return false
  const drive = getDrive()
  if (!drive) return false
  try {
    const destino = await ensureElementosApagadosFolder(drive)
    if (!destino) return false
    const file = await drive.files.get({ fileId, fields: 'parents', supportsAllDrives: true })
    const currentParents = (file.data.parents || []).join(',')
    await drive.files.update({
      fileId, addParents: destino, removeParents: currentParents, supportsAllDrives: true,
    })
    console.log(`[drive] Ficheiro ${fileId} movido para "Elementos apagados do CRM"`)
    return true
  } catch (e) {
    if ((e as any).code === 404) return true
    console.error('[drive] Erro ao mover para Elementos apagados:', (e as Error).message)
    return false
  }
}

// Pasta de topo para os investidores. DRIVE_INVESTIDORES_FOLDER_ID é opcional —
// sem ela, cria/usa uma subpasta "Investidores" dentro do pipeline (mesmo
// padrão de ensureFinanceiroGeralFolder).
let investidoresRootFolderId = INVESTIDORES_FOLDER_ID
async function ensureInvestidoresRootFolder(drive) {
  if (investidoresRootFolderId) return investidoresRootFolderId
  investidoresRootFolderId = await ensureSubfolder(drive, PIPELINE_FOLDER_ID, 'Investidores')
  return investidoresRootFolderId
}

/**
 * Partilha uma pasta do Drive com o email do investidor (leitor). Idempotente
 * na prática — o Drive não duplica uma permissão já existente para o mesmo
 * email/role, apenas devolve o mesmo resultado.
 */
async function partilharComInvestidor(drive, folderId, email) {
  if (!email) return
  try {
    await drive.permissions.create({
      fileId: folderId,
      requestBody: { type: 'user', role: 'reader', emailAddress: email },
      sendNotificationEmail: true,
      supportsAllDrives: true,
    })
    console.log(`[drive] Pasta ${folderId} partilhada com ${email}`)
  } catch (e) {
    console.error(`[drive] Erro ao partilhar pasta ${folderId} com ${email}:`, e.message)
  }
}

/**
 * Criar pasta do investidor no Drive, com as 6 subpastas do SOP 13 (Passo 7:
 * Documentação, Excel de Controlo de Custos, Faturas, Fotos do Antes/Depois/
 * Progresso Semanal), e partilhá-la com o email do investidor.
 * Retorna o ID da pasta criada.
 */
export async function createInvestidorFolder(investidorId, nome) {
  const drive = getDrive()
  if (!drive) return null

  try {
    const parentId = await ensureInvestidoresRootFolder(drive)
    if (!parentId) return null

    const folder = await drive.files.create({
      requestBody: { name: nome || 'Sem nome', mimeType: 'application/vnd.google-apps.folder', parents: [parentId] },
      fields: 'id',
      supportsAllDrives: true,
    })
    const folderId = folder.data.id

    for (const sub of SUBFOLDERS_INVESTIDOR) {
      await drive.files.create({
        requestBody: { name: sub, mimeType: 'application/vnd.google-apps.folder', parents: [folderId] },
        supportsAllDrives: true,
      })
    }

    await pool.query('UPDATE investidores SET drive_folder_id = $1 WHERE id = $2', [folderId, investidorId])

    const { rows: [inv] } = await pool.query('SELECT email FROM investidores WHERE id = $1', [investidorId])
    if (inv?.email) await partilharComInvestidor(drive, folderId, inv.email)

    console.log(`[drive] Pasta de investidor criada: "${nome}" (${folderId})`)
    return folderId
  } catch (e) {
    console.error('[drive] Erro ao criar pasta de investidor:', e.message)
    return null
  }
}

/**
 * Garante que a pasta do investidor existe e está partilhada com o email
 * actual dele — chamado no onboarding (após CAEP assinado) e idempotente
 * para investidores criados antes desta funcionalidade existir.
 */
export async function ensureInvestidorFolderShared(investidorId) {
  const drive = getDrive()
  if (!drive) return null

  try {
    const { rows: [inv] } = await pool.query('SELECT nome, email, drive_folder_id FROM investidores WHERE id = $1', [investidorId])
    if (!inv) return null
    let folderId = inv.drive_folder_id
    if (!folderId) return await createInvestidorFolder(investidorId, inv.nome)
    if (inv.email) await partilharComInvestidor(drive, folderId, inv.email)
    return folderId
  } catch (e) {
    console.error('[drive] Erro ao garantir partilha da pasta de investidor:', e.message)
    return null
  }
}

/**
 * Upload de um documento para a pasta do investidor. Cria a pasta se ainda
 * não existir (investidores criados antes desta funcionalidade).
 */
export async function uploadDocumentoInvestidor(investidorId, bytes, fileName, mimeType) {
  const drive = getDrive()
  if (!drive) return null

  try {
    const { rows: [inv] } = await pool.query('SELECT nome, drive_folder_id FROM investidores WHERE id = $1', [investidorId])
    if (!inv) return null
    let folderId = inv.drive_folder_id
    if (!folderId) folderId = await createInvestidorFolder(investidorId, inv.nome)
    if (!folderId) return null

    return await uploadBytesToFolder(drive, folderId, bytes, fileName, mimeType)
  } catch (e) {
    console.error('[drive] Erro ao enviar documento de investidor:', e.message)
    return null
  }
}

// Arquivo de gravacoes: o audio sai do Storage do Supabase (limite de 1 GB no
// plano gratuito) e fica no Drive depois de analisado.
// Investidor -> <pasta do investidor>/Gravacoes; consultor -> 01 Imoveis/Gravacoes Consultores.
export async function uploadGravacao(tipo, entidadeId, bytes, fileName, mimeType) {
  const drive = getDrive()
  if (!drive) return null
  try {
    let parent = null
    if (tipo === 'investidor') {
      const { rows: [inv] } = await pool.query('SELECT nome, drive_folder_id FROM investidores WHERE id = $1', [entidadeId])
      if (!inv) return null
      parent = inv.drive_folder_id || await createInvestidorFolder(entidadeId, inv.nome)
      if (!parent) return null
      parent = await ensureSubfolder(drive, parent, 'Gravacoes')
    } else {
      parent = await ensureSubfolder(drive, PIPELINE_FOLDER_ID, 'Gravacoes Consultores')
    }
    return await uploadBytesToFolder(drive, parent, bytes, fileName, mimeType || 'audio/mp4', { dedup: false })
  } catch (e) {
    console.error('[drive] Erro ao arquivar gravacao:', e.message)
    return null
  }
}

// Documentação da empresa (Administração › Documentos): espelho no Drive em
// "Documentação Empresa/<categoria>" dentro da pasta de topo do CRM.
let documentacaoEmpresaFolderId = null
export async function uploadDocumentoEmpresa(categoria, bytes, fileName, mimeType) {
  const drive = getDrive()
  if (!drive) return null
  try {
    if (!documentacaoEmpresaFolderId) documentacaoEmpresaFolderId = EMPRESA_LEGAL_FOLDER_ID
    const folderId = await ensureSubfolder(drive, documentacaoEmpresaFolderId, categoria || 'Outros')
    return await uploadBytesToFolder(drive, folderId, bytes, fileName, mimeType || 'application/octet-stream', { dedup: false })
  } catch (e) {
    console.error('[drive] Erro ao enviar documento da empresa:', e.message)
    return null
  }
}

/**
 * Upload de documento PDF gerado para a subpasta certa do imóvel no Drive.
 * `pdfData` aceita Uint8Array | ArrayBuffer | Buffer (ou stream Node legacy).
 * `opts.tipo` determina a subpasta via DOC_SUBFOLDER_MAP (fallback Documentação Legal).
 */
export async function uploadDocToFolder(imovelId, pdfData, fileName, opts = {}) {
  const drive = getDrive()
  if (!drive) return null

  try {
    const { rows: [imovel] } = await pool.query('SELECT drive_folder_id, nome FROM imoveis WHERE id = $1', [imovelId])
    if (!imovel?.drive_folder_id) return null

    const subfolder = (opts.tipo && DOC_SUBFOLDER_MAP[opts.tipo]) || SUB_DOCS_LEGAL
    const mimeType = opts.mimeType || 'application/pdf'
    const bytes = await toBytes(pdfData)

    const id = await uploadBytesToSubfolder(drive, imovel.drive_folder_id, subfolder, bytes, fileName, mimeType,
      { legado: (opts.tipo && DOC_TIPO_LEGADO[opts.tipo]) || [] })
    console.log(`[drive] Upload: ${fileName} → ${imovel.nome}/${subfolder} (${id})`)
    return id
  } catch (e) {
    console.error('[drive] Upload erro:', e.message)
    return null
  }
}

/**
 * Espelha um ficheiro carregado pelo utilizador na subpasta certa do imóvel.
 * isPhoto=true → "05 Fotos"; caso contrário → "01 Documentação Legal".
 */
export async function uploadUserFileToFolder(imovelId, data, fileName, { isPhoto = false, mimeType }: { isPhoto?: boolean; mimeType?: string } = {}) {
  const drive = getDrive()
  if (!drive) return null

  try {
    const { rows: [imovel] } = await pool.query('SELECT drive_folder_id, nome FROM imoveis WHERE id = $1', [imovelId])
    if (!imovel?.drive_folder_id) return null

    const subfolder = isPhoto ? SUB_FOTOS : SUB_DOCS_LEGAL
    const bytes = await toBytes(data)
    const id = await uploadBytesToSubfolder(
      drive, imovel.drive_folder_id, subfolder, bytes, fileName, mimeType || 'application/octet-stream', { dedup: false },
    )
    console.log(`[drive] Upload utilizador: ${fileName} → ${imovel.nome}/${subfolder} (${id})`)
    return id
  } catch (e) {
    console.error('[drive] Upload utilizador erro:', e.message)
    return null
  }
}

/**
 * Espelha um comprovativo de despesa no Drive. Resolve o imóvel via
 * despesa → negócio → imóvel; com imóvel vai para "06 Financeiro" desse imóvel,
 * sem imóvel vai para "Financeiro Geral"/ano.
 */
export async function uploadComprovativoToFolder(despesaId, data, fileName, mimeType, opts = {}) {
  const drive = getDrive()
  if (!drive) return null

  try {
    const { rows: [row] } = await pool.query(
      `SELECT d.id, i.drive_folder_id, i.nome AS imovel_nome
         FROM despesas d
         LEFT JOIN negocios n ON d.negocio_id = n.id
         LEFT JOIN imoveis i ON n.imovel_id = i.id
        WHERE d.id = $1`,
      [despesaId],
    )
    const bytes = await toBytes(data)
    const mt = mimeType || 'application/octet-stream'

    if (row?.drive_folder_id) {
      const id = await uploadBytesToSubfolder(drive, row.drive_folder_id, SUB_FINANCEIRO, bytes, fileName, mt, { dedup: false })
      console.log(`[drive] Comprovativo: ${fileName} → ${row.imovel_nome}/${SUB_FINANCEIRO} (${id})`)
      return id
    }

    const geral = await ensureFinanceiroGeralFolder(drive)
    if (!geral) return null
    const ano = opts.ano || String(new Date().getFullYear())
    const anoFolder = await ensureSubfolder(drive, geral, ano)
    const id = await uploadBytesToFolder(drive, anoFolder, bytes, fileName, mt, { dedup: false })
    console.log(`[drive] Comprovativo (Financeiro Geral ${ano}): ${fileName} (${id})`)
    return id
  } catch (e) {
    console.error('[drive] Comprovativo erro:', e.message)
    return null
  }
}

/**
 * Criar pasta do imóvel com subpastas no Drive.
 * Retorna o ID da pasta criada.
 */
export async function createImovelFolder(imovelId, nome, estado) {
  const drive = getDrive()
  if (!drive) return null

  try {
    // Determinar pasta pai baseado no estado
    const parentId = ESTADO_FOLDER_MAP[estado] || ESTADO_FOLDER_MAP['Adicionado'] || PIPELINE_FOLDER_ID

    // Criar pasta principal do imóvel
    const folder = await drive.files.create({
      requestBody: {
        name: nome,
        mimeType: 'application/vnd.google-apps.folder',
        parents: [parentId],
      },
      fields: 'id',
      supportsAllDrives: true,
    })
    const folderId = folder.data.id

    // Criar subpastas (por finalidade)
    for (const sub of SUBFOLDERS) {
      await drive.files.create({
        requestBody: {
          name: sub,
          mimeType: 'application/vnd.google-apps.folder',
          parents: [folderId],
        },
        supportsAllDrives: true,
      })
    }

    // Guardar ID da pasta no imóvel
    await pool.query('UPDATE imoveis SET drive_folder_id = $1 WHERE id = $2', [folderId, imovelId])

    console.log(`[drive] Pasta criada: "${nome}" em ${estado} (${folderId})`)
    return folderId
  } catch (e) {
    console.error('[drive] Erro ao criar pasta:', e.message)
    return null
  }
}

/**
 * Mover pasta do imóvel para a pasta do novo estado.
 */
export async function moveImovelFolder(imovelId, novoEstado) {
  const drive = getDrive()
  if (!drive) return false

  try {
    // Buscar drive_folder_id do imóvel
    const { rows: [imovel] } = await pool.query('SELECT drive_folder_id, nome FROM imoveis WHERE id = $1', [imovelId])
    if (!imovel?.drive_folder_id) {
      console.log(`[drive] Imóvel ${imovelId} sem pasta Drive — a criar...`)
      await createImovelFolder(imovelId, imovel?.nome || 'Sem nome', novoEstado)
      return true
    }

    const folderId = imovel.drive_folder_id
    const novoParentId = ESTADO_FOLDER_MAP[novoEstado]
    if (!novoParentId) {
      console.warn(`[drive] Estado "${novoEstado}" sem pasta mapeada`)
      return false
    }

    // Obter pai actual
    const file = await drive.files.get({
      fileId: folderId,
      fields: 'parents',
      supportsAllDrives: true,
    })
    const currentParents = (file.data.parents || []).join(',')

    // Mover (remover do pai actual, adicionar ao novo)
    await drive.files.update({
      fileId: folderId,
      addParents: novoParentId,
      removeParents: currentParents,
      supportsAllDrives: true,
    })

    console.log(`[drive] Pasta "${imovel.nome}" movida para ${novoEstado}`)
    return true
  } catch (e) {
    console.error('[drive] Erro ao mover pasta:', e.message)
    return false
  }
}

/**
 * Listar ficheiros das subpastas da pasta Drive de um imóvel.
 * Extraído do handler GET /imoveis/:id/drive-files do routes.js, reescrito para
 * usar getGoogleAuth() (env-only) em vez de construir o cliente a partir de disco.
 * Retorna { files, fotos, documentos, configured, folderId } — mesma forma do original.
 */
export async function listImovelFiles(driveFolderId) {
  const empty = { files: [], fotos: [], documentos: [], configured: false }
  if (!driveFolderId) return empty
  if (!isGoogleConfigured()) return empty

  const drive = getDrive()
  if (!drive) return empty

  try {
    // Listar subpastas
    const foldersRes = await drive.files.list({
      q: `'${driveFolderId}' in parents and mimeType='application/vnd.google-apps.folder' and trashed=false`,
      fields: 'files(id,name)',
      supportsAllDrives: true,
    })
    const subfolders = foldersRes.data.files || []

    const result = { files: [], fotos: [], documentos: [], configured: true, folderId: driveFolderId }

    for (const folder of subfolders) {
      const filesRes = await drive.files.list({
        q: `'${folder.id}' in parents and trashed=false`,
        fields: 'files(id,name,mimeType,size,createdTime,thumbnailLink,webViewLink,webContentLink)',
        orderBy: 'createdTime desc',
        supportsAllDrives: true,
      })
      const files = (filesRes.data.files || []).map(f => ({
        id: f.id,
        name: f.name,
        mimeType: f.mimeType,
        size: parseInt(f.size || '0'),
        createdTime: f.createdTime,
        thumbnailLink: f.thumbnailLink,
        viewLink: f.webViewLink,
        downloadLink: f.webContentLink,
        folder: folder.name,
      }))

      result.files.push(...files)
      if (FOTO_FOLDER_NAMES.has(folder.name)) result.fotos.push(...files)
      if (DOC_FOLDER_NAMES.has(folder.name)) result.documentos.push(...files)
    }

    return result
  } catch (e) {
    console.error('[drive] list files error:', e.message)
    return { files: [], fotos: [], documentos: [], configured: false, error: e.message }
  }
}

/**
 * Descarrega os bytes de um ficheiro do Drive (autenticado). Necessário para a
 * análise por IA de documentos que vivem no Drive — o webContentLink não é
 * acessível anonimamente em ficheiros privados.
 */
export async function downloadDriveFile(fileId) {
  if (!isGoogleConfigured()) throw new Error('Google Drive não configurado')
  const d = getDrive()
  if (!d) throw new Error('Google Drive não configurado')
  const meta = await d.files.get({ fileId, fields: 'name,mimeType', supportsAllDrives: true })
  const res = await d.files.get(
    { fileId, alt: 'media', supportsAllDrives: true },
    { responseType: 'arraybuffer' },
  )
  return {
    bytes: new Uint8Array(res.data),
    name: meta.data.name,
    mimeType: meta.data.mimeType || null,
  }
}
