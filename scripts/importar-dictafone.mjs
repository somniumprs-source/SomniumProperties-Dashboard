#!/usr/bin/env node
// Gravações de calls com investidores feitas no Dictafone do Mac (Voice Memos).
//
//   node importar-dictafone.mjs copiar   -> copia as gravações novas cujo título é o
//                                           nome de um investidor do CRM para
//                                           ~/Documents/Somnium Properties/Gravacoes/Investidores
//   node importar-dictafone.mjs semana   -> (sexta) envia para o CRM os áudios da semana
//                                           (segunda a sexta), ligados à call agendada com
//                                           o investidor. Transcrição e análise SOP 23 ficam
//                                           a cargo do worker transcrever-gravacoes.
//
// Requisitos: Acesso Total ao Disco para o node (Definições > Privacidade e
// Segurança), porque a pasta do Dictafone é protegida pelo macOS.
// Env: SOMNIUM_API_BASE, INTERNAL_API_KEY, SUPABASE_ANON_KEY (iguais ao worker de transcrição).

import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { execFileSync } from 'node:child_process'

const HOME = os.homedir()
const VM_DIR = path.join(HOME, 'Library/Group Containers/group.com.apple.VoiceMemos.shared/Recordings')
const VM_DB = path.join(VM_DIR, 'CloudRecordings.db')
const DESTINO = process.env.DESTINO_DIR || path.join(HOME, 'Documents/Somnium Properties/Gravacoes/Investidores')
const ESTADO = process.env.ESTADO_FILE || path.join(HOME, '.somnium-dictafone-estado.json')
const API = (process.env.SOMNIUM_API_BASE || 'https://mjgusjuougzoeiyavsor.supabase.co/functions/v1').replace(/\/$/, '') + '/crm'
const KEY = process.env.INTERNAL_API_KEY || ''
const ANON = process.env.SUPABASE_ANON_KEY || ''
const EPOCH_APPLE = 978307200 // 2001-01-01 em segundos Unix

const log = (...a) => console.log(new Date().toISOString(), ...a)
const lerEstado = () => { try { return JSON.parse(fs.readFileSync(ESTADO, 'utf8')) } catch { return { copiados: {}, enviados: {} } } }
const gravarEstado = (e) => fs.writeFileSync(ESTADO, JSON.stringify(e, null, 2))
const diaLocal = (d) => new Date(d).toLocaleDateString('sv-SE', { timeZone: 'Europe/Lisbon' })
const nomeBase = (f) => path.basename(f, path.extname(f)).replace(/\s*\d{4}-\d{2}-\d{2}.*$/, '').trim()

function headers() {
  const h = { 'x-api-key': KEY }
  if (ANON) h.Authorization = `Bearer ${ANON}`
  return h
}

async function api(p, opts = {}) {
  const r = await fetch(API + p, { ...opts, headers: { ...headers(), ...(opts.headers || {}) } })
  const txt = await r.text()
  let j; try { j = JSON.parse(txt) } catch { j = { error: txt.slice(0, 200) } }
  if (!r.ok) throw new Error(`${r.status} ${j.error || txt.slice(0, 200)}`)
  return j
}

function notificar(titulo, texto) {
  try { execFileSync('osascript', ['-e', `display notification ${JSON.stringify(texto)} with title ${JSON.stringify(titulo)}`]) } catch {}
}

function gravacoesDictafone() {
  if (!fs.existsSync(VM_DB)) throw new Error(`Sem acesso ao Dictafone (${VM_DB}). Dar Acesso Total ao Disco ao node.`)
  const cols = execFileSync('sqlite3', ['-readonly', VM_DB, 'PRAGMA table_info(ZCLOUDRECORDING);']).toString()
    .split('\n').map(l => l.split('|')[1]).filter(Boolean)
  const titulo = ['ZENCRYPTEDTITLE', 'ZCUSTOMLABEL'].filter(c => cols.includes(c)).join(', ') || "''"
  const uid = cols.includes('ZUNIQUEID') ? 'ZUNIQUEID' : 'Z_PK'
  const out = execFileSync('sqlite3', ['-readonly', '-json', VM_DB,
    `SELECT ${uid} AS uid, COALESCE(${titulo}) AS titulo, ZPATH AS ficheiro, ZDATE AS data FROM ZCLOUDRECORDING WHERE ZPATH IS NOT NULL ORDER BY ZDATE`]).toString()
  return (out.trim() ? JSON.parse(out) : []).map(r => ({
    uid: String(r.uid), titulo: String(r.titulo || '').trim(),
    ficheiro: path.isAbsolute(r.ficheiro) ? r.ficheiro : path.join(VM_DIR, r.ficheiro),
    data: new Date((Number(r.data) + EPOCH_APPLE) * 1000),
  }))
}

async function copiar() {
  const estado = lerEstado()
  const desde = new Date(process.env.DESDE || Date.now() - 7 * 86400000)
  fs.mkdirSync(DESTINO, { recursive: true })
  let n = 0
  for (const g of gravacoesDictafone()) {
    if (estado.copiados[g.uid] || g.data < desde || !g.titulo || !fs.existsSync(g.ficheiro)) continue
    const m = await api(`/gravacoes/investidores/match?nome=${encodeURIComponent(g.titulo)}`)
    if (!m.investidor) { log(`ignorado "${g.titulo}": ${m.erro}`); continue }
    const ext = path.extname(g.ficheiro) || '.m4a'
    let dest = path.join(DESTINO, `${g.titulo}${ext}`)
    if (fs.existsSync(dest)) {
      if (fs.statSync(dest).size === fs.statSync(g.ficheiro).size) { estado.copiados[g.uid] = { destino: dest, dia: diaLocal(g.data) }; continue }
      dest = path.join(DESTINO, `${g.titulo} ${diaLocal(g.data)}${ext}`)
    }
    fs.copyFileSync(g.ficheiro, dest)
    fs.utimesSync(dest, g.data, g.data) // data do ficheiro = data da gravação
    estado.copiados[g.uid] = { destino: dest, dia: diaLocal(g.data), investidor: m.investidor.nome }
    n++
    log(`copiado "${g.titulo}" (${diaLocal(g.data)}) -> ${dest}`)
  }
  gravarEstado(estado)
  if (n) notificar('Dictafone', `${n} gravação(ões) copiada(s) para Investidores`)
}

function semanaAtual() {
  const hoje = new Date(diaLocal(new Date()) + 'T12:00:00Z')
  const seg = new Date(hoje.getTime() - ((hoje.getUTCDay() + 6) % 7) * 86400000)
  const sex = new Date(seg.getTime() + 4 * 86400000)
  return [seg.toISOString().slice(0, 10), sex.toISOString().slice(0, 10)]
}

async function semana() {
  await copiar() // garante que nada da semana fica para trás
  const estado = lerEstado()
  const [ini, fim] = process.env.SEMANA ? process.env.SEMANA.split(',') : semanaAtual()
  const ficheiros = fs.readdirSync(DESTINO).filter(f => /\.(m4a|mp3|wav|aac|caf)$/i.test(f))
  // Data da gravação no Dictafone quando conhecida; senão a data do ficheiro.
  const diaDictafone = Object.fromEntries(Object.values(estado.copiados).map(c => [c.destino, c.dia]))
  const ok = [], falhas = []
  for (const f of ficheiros) {
    const abs = path.join(DESTINO, f)
    const dia = diaDictafone[abs] || diaLocal(fs.statSync(abs).mtime)
    if (dia < ini || dia > fim || estado.enviados[abs]?.ok) continue
    const form = new FormData()
    form.append('audio', new Blob([fs.readFileSync(abs)], { type: 'audio/mp4' }), f)
    form.append('nome', nomeBase(f))
    form.append('data_gravacao', dia)
    try {
      const r = await api('/gravacoes/investidores/importar', { method: 'POST', body: form })
      estado.enviados[abs] = { ...r, dia, em: new Date().toISOString() }
      if (r.ok) { ok.push(`${f} -> ${r.tarefa?.tarefa || r.tarefa_id || 'call'}`); log(`enviado ${f}`, r.duplicado ? '(já existia)' : '') }
      else { falhas.push(`${f}: ${r.motivo}${r.candidatos?.length ? ` (${r.candidatos.join(', ')})` : ''}`); log(`falhou ${f}: ${r.motivo}`) }
    } catch (e) { falhas.push(`${f}: ${e.message}`); log(`erro ${f}: ${e.message}`) }
  }
  gravarEstado(estado)
  const rel = [`Semana ${ini} a ${fim}`, `Enviadas: ${ok.length}`, ...ok.map(s => `  ${s}`), `Por associar: ${falhas.length}`, ...falhas.map(s => `  ${s}`)].join('\n')
  log('\n' + rel)
  fs.writeFileSync(path.join(path.dirname(DESTINO), `Importacao_${ini}_${fim}.txt`), rel + '\n')
  notificar('Dictafone: calls da semana', `${ok.length} enviada(s), ${falhas.length} por associar`)
}

const modo = process.argv[2]
const fn = modo === 'copiar' ? copiar : modo === 'semana' ? semana : null
if (!fn) { console.error('Uso: importar-dictafone.mjs copiar|semana'); process.exit(2) }
fn().catch(e => { log('ERRO', e.message); notificar('Dictafone', e.message); process.exit(1) })
