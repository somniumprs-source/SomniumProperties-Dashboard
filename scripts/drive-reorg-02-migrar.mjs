// Reorganizacao da Drive, passo 4: move pastas e ficheiros para a estrutura nova.
// Uso:
//   node scripts/drive-reorg-02-migrar.mjs            -> simulacao (nao altera nada)
//   node scripts/drive-reorg-02-migrar.mjs --aplicar  -> executa
//   node scripts/drive-reorg-02-migrar.mjs --reverter -> repoe a partir do log
// Mover nao muda IDs: drive_folder_id de imoveis e investidores continua valido.
import 'dotenv/config'
import { google } from 'googleapis'
import { readFileSync, writeFileSync, existsSync } from 'fs'
import { getGoogleAuth } from '../src/db/googleAuth.js'

const APLICAR = process.argv.includes('--aplicar')
const REVERTER = process.argv.includes('--reverter')
const LOG = new URL('./drive-reorg-log.json', import.meta.url)
const E = JSON.parse(readFileSync(new URL('./drive-reorg-estrutura.json', import.meta.url), 'utf8'))
const drive = google.drive({ version: 'v3', auth: getGoogleAuth() })

const SOMNIUM = '1J-52XXqIf3B4c2vuyfY6kJ_i-i6VnPEm'
const PIPELINE = '1FT6uIpAad7R_XnGO1rHU1uLTsR-xOtFK'
const COMERCIAL = '1KyMJ5AfjrOUgCTHVjUbSV8j2O_WTDLC6'
const WHATSAPP = '1CtDMA2I-AGBvh32YRpePO-hgIFh12ASG'

// 1. Conteudo das pastas de fase antigas -> 6 fases novas
const FASES = {
  '1cpVLqgKw43swyU1Hb2l7RkeJmWF6QM8J': '1 Em analise',    // 0 Pre-aprovacao
  '1JeSnIFus-ZOEzkqS-wXeYx6a50MRle5K': '1 Em analise',    // 1 Adicionado
  '1y19JbJHojeQJUsrGAJdYy8WRO5li_Eur': '1 Em analise',    // 2 Chamada Nao Atendida
  '1OsF_9Rwp6hWbHRRQTXYQwdIgQU9GNRvr': '1 Em analise',    // 3 Pendentes
  '1aeeCXWU6Wm1RAwDPK5egzKpyrqJnDCl8': '1 Em analise',    // Pendentes (ID do CRM)
  '1Oh4dU1eUku-PTMgdytos0gYHt8ajmWy6': '1 Em analise',    // 4 Necessidade de Visita
  '1rnnguah42TZUAfKcMqFxlC2q_uTP_WqD': '1 Em analise',    // 5 Visita Marcada
  '1dU2wxAx9c0qYynPitFYPd7SsKr-go16-': '1 Em analise',    // 6 Estudo de VVR
  '13nKzAWyGCZSqbOJc77yM7rTm1iFdvGq3': '2 Em negociacao', // 7
  '1NQO9nb69Jm5FmWcJNgBbxScLACdi2L_t': '2 Em negociacao', // 8
  '1hsaQF7FGIRzZVTPXP2s4l0WG7XAs85sl': '2 Em negociacao', // 9
  '1lEAKei9viJ44LZyi7Ob5QXnvJqigVuj2': '2 Em negociacao', // 10
  '1v79KPdvTF0HorZWMfYVdVWkDYviCfiF0': '2 Em negociacao', // 11
  '16EqJfhbTp26iXG7YN6r1Ro2yR6BQY_EC': '2 Em negociacao', // 12
  '1jRaZXia5LAIwImN4SlDdDfszDlI86jI5': '3 Em execucao',   // 13 Wholesaling
  '1hPJDDwB_0lGI7QeVbouitD9r6ydXtCWB': '3 Em execucao',   // 14 CAEP
  '1gtjKXT9zGJpTW9c0KV1uh4OSb1vcPAEN': '3 Em execucao',   // 15 Fix and Flip
  '13CobsbcEv8x33TDgzcdzv4c4Nn95IX9Q': '9 Descartados',   // 16 Nao interessa
  '10iwPgF6ULwllONutkMGXxsEW-ouAOofR': '9 Descartados',   // 17 Follow UP
}

// 2. Pastas inteiras -> destino (chave de estrutura.json)
const PASTAS = {
  '1NGbM2Z_4tjjYfJrDE5D_5ctlGPhgl5BH': { conteudo: true, para: '02 Investidores' },            // Pipeline/Investidores (pastas do CRM)
  '18aCJmPpH51quCxScNiqVmR10RsXY4N2e': { para: '02 Investidores/Arquivo anterior' },           // Comercial/Investidores
  '1np2-lHuSXq4LWtGZvqvrxHbbK-p4CVPY': { para: '02 Investidores/Arquivo anterior' },           // Whatsapp/Comercial - Investidores
  '1AK9XXpMpjxicnJlHHMpdSPpYeHyNupCe': { conteudo: true, para: '03 Consultores e Parceiros/Consultores' },
  '1TXKlb96eGOrpk4IqmiT052vtJlH63j-M': { conteudo: true, para: '03 Consultores e Parceiros/Consultores' },
  '1guVh2fsU4Mk8iLMIkCXK7oxsUMLuhsv-': { conteudo: true, para: '03 Consultores e Parceiros/Construtores' },
  '1Ak-9Llu_PjaX_QKa9OorwXs2elQj624p': { conteudo: true, para: '04 Empresa/Legal' },          // Documentacao Empresa
  '1GstRHqxCcWB91LFwiWvQB9QvoeyBMX0P': { conteudo: true, para: '04 Empresa/Financeiro' },     // Departamento Financeiro
  '1o4VGdBWz3gXAA6WeDKuQWMK-CQ3Psbd3': { conteudo: true, para: '04 Empresa/Financeiro' },     // Whatsapp/Departamento Financeiro
  '1cZ-Adu-8GTz-PptrzYLaX6K6O54AhfvG': { conteudo: true, para: '05 Operacoes/SOPs' },
  '19x9zGU9FQQAyYRz0pdVGXqldCvAOCkXF': { para: '05 Operacoes/Templates' },                   // Scripts/Templates
  '1ow3lTx1u1_HY5-1zJe793vf2Z1Nj9E5T': { para: '05 Operacoes/Templates' },                   // Templates e Recursos
  '1GAbrVffxA5ZDa2tJN0RCea8ywloO4Hqz': { para: '05 Operacoes/Templates' },                   // Forms
  '1nZ5ZOF1ZyPu8E7aciamMnm3QZwmogEVg': { para: '05 Operacoes/Templates' },                   // Check List
  '1dV3DLJ9tZEY8IMyv1Vglox6wDHK0s5oF': { conteudo: true, para: '06 Gestao/Relatorios' },
  '1mfLyocNbYlpHYesikKW8qWq6-fs1MUC1': { para: '06 Gestao/Relatorios' },                     // Comercial/Reunioes
  '11n_gRuCUyCUmNwciDgnXY7BwQqF8OWuR': { para: '06 Gestao' },                                // Whatsapp/CEO
  '1nmDjfcUBhbz9-IpsnCx5Rv-dYaA6nmRP': { para: '06 Gestao/OKRs e Planeamento' },             // Otimizacao Empresa
  '1cnXRs_YvnKO0d0AgsdtPzbw67qbZ9Kkq': { para: '06 Gestao/Notas e Brainstorming' },
  '1_57WNvMImJu_r1YV9cITNL56ezjulp7-': { para: '01 Imoveis/Arquivo anterior' },              // Comercial/Propostas
  '1QbIaz1_FSBYaPZMHJvbSYaByw6z7-xw6': { para: '01 Imoveis/Arquivo anterior' },              // Predio Bencanta
  '1lCqHOeDmSa2-7yFroIJf--nz5-nJ6Fp2': { para: '01 Imoveis/Arquivo anterior' },              // T2 Condeixa
  '1gPaOMieYb9VXP0dLYnuODn9jFM-aZ3SA': { para: '01 Imoveis/Arquivo anterior' },              // Predio Rua do Clube
  '1pGZvpu_2znRrfj4vXyNB0_j0SHFoKsDI': { para: '01 Imoveis/Arquivo anterior' },              // Comercial - Imoveis
  '1Q7Rt_iXYt8Z_Y4E8JEe0dggrPi_bNXiu': { para: '01 Imoveis/Arquivo anterior' },              // Whatsapp/CAEP
  '1t7OC_18E5HAgFtKo8AwFKN-rkmFarkV0': { para: '01 Imoveis/Arquivo anterior' },              // Obras
  '1J40nglEtkgpSWC_PGnrEONSOTkhsbPiM': { conteudo: true, para: 'ROOT/Marca Pessoal' },
  '1yRVPfsYsZX2Py6G5d47PyGge4M1TOyIs': { conteudo: true, para: 'ROOT/Conteudo Teorico' },
  '1RT2KIy0y6d6bH2arq6-0YM58VuLJCX6A': { para: '99 Arquivo Morto' },                         // BACKUP
  '1HiDlw3wBU2joHIWhQL4SmQIlYqCcad1o': { para: '99 Arquivo Morto' },                         // Outros
  '1ZnvyfRHnBeieAxbD_PxN1pFEH_800FZX': { para: '99 Arquivo Morto' },                         // Whatsapp/Geral
  '1-bGdR2p15ovOnggZlhEXQb5HnLUxeGbI': { para: '99 Arquivo Morto' },                         // Implementacao Claude Code
}

// 3. Ficheiros soltos na raiz de "A minha unidade", por titulo
const RAIZ = [
  [/Contrato_Comodato/i, '01 Imoveis/Arquivo anterior'],
  [/QuintaDomJoao/i, '01 Imoveis/Arquivo anterior'],
  [/Plano Estrat/i, '06 Gestao/OKRs e Planeamento'],
  [/Base de Tarefas|Tarefas pendentes|Discovery call|^Brainstorming$/i, '06 Gestao/Notas e Brainstorming'],
  [/Workolic/i, '99 Arquivo Morto'],
]
const LIXO = /^(Documento sem nome|Folha de c.lculo sem nome)$/i // vazios, vao para o lixo (recuperavel 30 dias)

const FOLDER = 'application/vnd.google-apps.folder'
// Ligacoes oficiais do CRM (exportadas da BD): pasta -> estado actual
const CRM = JSON.parse(readFileSync(new URL('./drive-reorg-crm.json', import.meta.url), 'utf8'))
const ESTADO_FASE = {
  'Pré-aprovação': '1 Em analise', 'Adicionado': '1 Em analise', 'Chamada Não Atendida': '1 Em analise',
  'Pendentes': '1 Em analise', 'Necessidade de Visita': '1 Em analise', 'Visita Marcada': '1 Em analise',
  'Estudo de VVR': '1 Em analise', 'Criar Proposta ao Proprietário': '2 Em negociacao',
  'Enviar proposta ao Proprietário': '2 Em negociacao', 'Em negociação': '2 Em negociacao',
  'Proposta aceite': '2 Em negociacao', 'Enviar proposta ao investidor': '2 Em negociacao',
  'Follow Up após proposta': '2 Em negociacao', 'Wholesaling': '3 Em execucao', 'CAEP': '3 Em execucao',
  'Fix and Flip': '3 Em execucao', 'Não interessa': '9 Descartados', 'Follow UP': '9 Descartados',
}
const IMOVEL_CRM = new Map(CRM.imoveis)
const INVESTIDOR_CRM = new Set(CRM.investidores)
const ELEMENTOS_APAGADOS = '1snmzGXyAEGMejzQTOTCXc8km7HnYgsPX'
const acoes = []

async function filhos(id) {
  const out = []; let t
  do {
    const r = await drive.files.list({ q: `'${id}' in parents and trashed=false`, pageSize: 1000, pageToken: t,
      fields: 'nextPageToken,files(id,name,mimeType,parents,size)' })
    out.push(...r.data.files); t = r.data.nextPageToken
  } while (t)
  return out
}

function mover(f, destinoChave, de) {
  const destino = E[destinoChave]
  if (!destino) throw new Error(`Destino sem ID: ${destinoChave}`)
  acoes.push({ tipo: 'mover', id: f.id, nome: f.name, de, para: destino, destino: destinoChave })
}

async function planear() {
  for (const faseId of Object.keys(FASES)) {
    for (const f of await filhos(faseId).catch(() => [])) {
      const estado = IMOVEL_CRM.get(f.id)
      if (estado) { mover(f, `01 Imoveis/${ESTADO_FASE[estado]}`, faseId); IMOVEL_CRM.delete(f.id) }
      else mover(f, '01 Imoveis/Arquivo anterior/Sem ligacao ao CRM', faseId)
    }
  }
  // Pastas ligadas ao CRM que estejam fora das pastas de fase
  for (const [id, estado] of IMOVEL_CRM) {
    const meta = await drive.files.get({ fileId: id, fields: 'id,name,parents,trashed' }).catch(() => null)
    if (meta && !meta.data.trashed) mover(meta.data, `01 Imoveis/${ESTADO_FASE[estado]}`, meta.data.parents[0])
    else console.warn('AVISO pasta do CRM inexistente:', id, estado)
  }
  for (const [id, { conteudo, para }] of Object.entries(PASTAS)) {
    if (conteudo) {
      const meta = await drive.files.get({ fileId: id, fields: 'parents' }).catch(() => null)
      if (!meta) continue
      for (const f of await filhos(id)) {
        if (id === '1NGbM2Z_4tjjYfJrDE5D_5ctlGPhgl5BH' && !INVESTIDOR_CRM.has(f.id)) mover(f, '02 Investidores/Arquivo anterior', id)
        else mover(f, para, id)
      }
      acoes.push({ tipo: 'mover', id, nome: '(pasta vazia antiga)', de: meta.data.parents[0], para: E['99 Arquivo Morto'], destino: '99 Arquivo Morto' })
    } else {
      const meta = await drive.files.get({ fileId: id, fields: 'id,name,parents' }).catch(() => null)
      if (meta) mover(meta.data, para, meta.data.parents[0])
    }
  }
  for (const f of await filhos('root')) {
    if (f.mimeType === FOLDER) continue
    if (LIXO.test(f.name) && Number(f.size || 0) <= 4096) { acoes.push({ tipo: 'lixo', id: f.id, nome: f.name }); continue }
    const regra = RAIZ.find(([re]) => re.test(f.name))
    if (regra) mover(f, regra[1], f.parents[0])
  }
  // Restos dentro de Pipeline, Comercial, Whatsapp e da raiz Somnium -> Inbox; cascas vazias -> Arquivo Morto
  const CASCAS = [PIPELINE, COMERCIAL, WHATSAPP]
  const tratados = new Set([...acoes.map(a => a.id), ...Object.keys(FASES), ...CASCAS])
  mover({ id: ELEMENTOS_APAGADOS, name: 'Elementos apagados do CRM' }, '99 Arquivo Morto', PIPELINE)
  tratados.add(ELEMENTOS_APAGADOS)
  const novos = new Set(Object.values(E))
  for (const casca of [PIPELINE, COMERCIAL, WHATSAPP]) {
    for (const f of await filhos(casca)) if (!tratados.has(f.id)) mover(f, '00 Inbox', casca)
  }
  for (const f of await filhos(SOMNIUM)) {
    if (novos.has(f.id) || tratados.has(f.id) || [PIPELINE, COMERCIAL, WHATSAPP].includes(f.id)) continue
    mover(f, '00 Inbox', SOMNIUM)
  }
  for (const faseId of Object.keys(FASES)) {
    const meta = await drive.files.get({ fileId: faseId, fields: 'name,parents,trashed' }).catch(() => null)
    if (meta && !meta.data.trashed && meta.data.parents[0] !== PIPELINE) mover({ id: faseId, name: meta.data.name }, '99 Arquivo Morto', meta.data.parents[0])
  }
  for (const casca of CASCAS) {
    const meta = await drive.files.get({ fileId: casca, fields: 'name,parents' })
    acoes.push({ tipo: 'mover', id: casca, nome: `(casca antiga) ${meta.data.name}`, de: meta.data.parents[0], para: E['99 Arquivo Morto'], destino: '99 Arquivo Morto' })
  }
}

async function executar(lista) {
  let ok = 0, erro = 0
  for (const a of lista) {
    try {
      if (a.tipo === 'lixo') await drive.files.update({ fileId: a.id, requestBody: { trashed: true } })
      else if (a.tipo === 'mover' && a.de !== a.para) await drive.files.update({ fileId: a.id, addParents: a.para, removeParents: a.de })
      ok++
    } catch (e) { erro++; console.error('ERRO', a.nome, e.message) }
  }
  console.log(`concluido: ${ok} ok, ${erro} erros`)
}

if (REVERTER) {
  if (!existsSync(LOG)) throw new Error('Sem log para reverter')
  const log = JSON.parse(readFileSync(LOG, 'utf8')).reverse()
  await executar(log.map(a => a.tipo === 'lixo' ? { ...a, tipo: 'restaurar' } : { ...a, de: a.para, para: a.de })
    .map(a => a.tipo === 'restaurar' ? a : a))
  for (const a of log.filter(a => a.tipo === 'lixo')) await drive.files.update({ fileId: a.id, requestBody: { trashed: false } })
} else {
  await planear()
  const resumo = {}
  for (const a of acoes) resumo[a.destino || 'LIXO'] = (resumo[a.destino || 'LIXO'] || 0) + 1
  console.table(resumo)
  for (const a of acoes) console.log(`${a.tipo === 'lixo' ? 'LIXO ' : 'MOVER'} ${a.nome}  ->  ${a.destino || ''}`)
  if (APLICAR) {
    writeFileSync(LOG, JSON.stringify(acoes, null, 2))
    await executar(acoes)
  } else console.log(`\nSIMULACAO: ${acoes.length} accoes. Nada foi alterado. Correr com --aplicar para executar.`)
}
