// Reorganizacao da Drive, passo 2: cria a estrutura nova (idempotente).
// Uso: node scripts/drive-reorg-01-estrutura.mjs
// Escreve os IDs em scripts/drive-reorg-estrutura.json (lido pelo 02 e pelo CRM).
import 'dotenv/config'
import { google } from 'googleapis'
import { writeFileSync } from 'fs'
import { getGoogleAuth } from '../src/db/googleAuth.js'

const SOMNIUM_ROOT = '1J-52XXqIf3B4c2vuyfY6kJ_i-i6VnPEm' // "Somnium Properties"

const ARVORE = {
  '00 Inbox': {},
  '01 Imoveis': {
    '1 Em analise': {}, '2 Em negociacao': {}, '3 Em execucao': {},
    '4 Em venda': {}, '5 Concluidos': {}, '9 Descartados': {}, 'Arquivo anterior': { 'Sem ligacao ao CRM': {} },
  },
  '02 Investidores': { 'Relatorios Carteira': {}, 'Arquivo anterior': {} },
  '03 Consultores e Parceiros': { 'Consultores': {}, 'Construtores': {} },
  '04 Empresa': { 'Legal': {}, 'Financeiro': {}, 'Contabilidade e Fiscal': {}, 'Seguros e Contratos': {} },
  '05 Operacoes': { 'SOPs': {}, 'Templates': {}, 'Orcamentos Referencia': {} },
  '06 Gestao': { 'Relatorios': {}, 'OKRs e Planeamento': {}, 'Reunioes de Socios': {}, 'Notas e Brainstorming': {} },
  '07 Marketing e Marca': {},
  '99 Arquivo Morto': {},
}

const drive = google.drive({ version: 'v3', auth: getGoogleAuth() })
const q = s => String(s).replace(/'/g, "\\'")

async function ensure(parent, nome) {
  const r = await drive.files.list({
    q: `'${parent}' in parents and name='${q(nome)}' and mimeType='application/vnd.google-apps.folder' and trashed=false`,
    fields: 'files(id)',
  })
  if (r.data.files[0]) return r.data.files[0].id
  const c = await drive.files.create({
    requestBody: { name: nome, mimeType: 'application/vnd.google-apps.folder', parents: [parent] },
    fields: 'id',
  })
  console.log('criada:', nome)
  return c.data.id
}

const ids = {}
async function criar(parent, arvore, prefixo) {
  for (const [nome, filhos] of Object.entries(arvore)) {
    const id = await ensure(parent, nome)
    const chave = prefixo ? `${prefixo}/${nome}` : nome
    ids[chave] = id
    await criar(id, filhos, chave)
  }
}

await criar(SOMNIUM_ROOT, ARVORE, '')
// Pastas pessoais, fora da Somnium, na raiz de "A minha unidade"
ids['ROOT/Marca Pessoal'] = await ensure('root', 'Marca Pessoal')
ids['ROOT/Conteudo Teorico'] = await ensure('root', 'Conteudo Teorico')

writeFileSync(new URL('./drive-reorg-estrutura.json', import.meta.url), JSON.stringify(ids, null, 2))
console.log(JSON.stringify(ids, null, 2))
