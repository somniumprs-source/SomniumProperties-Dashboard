/**
 * Sync bidirecional Tarefas ↔ Google Calendar.
 *
 * PUSH: tarefa criada/atualizada/apagada → cria/atualiza/apaga evento GCal
 * PULL: eventos GCal novos/alterados → cria/atualiza tarefas
 *
 * Usa gcal_event_id para manter a ligação persistente.
 */
import pool from './pg.js'
import { sendEmail } from './emailService.js'

const GCAL_TZ = 'Europe/Lisbon'
const CONFLICT_ALERT_EMAIL = 'somniumprs@gmail.com'

// Alerta por email quando a mesma tarefa foi editada nos dois lados (CRM e
// Google Calendar) desde o último sync — o PULL sobrescreve sempre com a
// versão do GCal (mesmo comportamento de sempre), mas agora avisa em vez de
// perder a edição do CRM em silêncio (achado da auditoria).
async function alertarConflitoSync(tarefaAntes, eventoNovo) {
  const linhas = [
    `A tarefa "${tarefaAntes.tarefa}" foi editada tanto no CRM como no Google Calendar antes da sincronização mais recente.`,
    `A versão do Google Calendar substituiu a do CRM (comportamento normal do sync), mas a edição feita no CRM foi perdida:`,
    '',
    `Versão do CRM (perdida):`,
    `  Tarefa: ${tarefaAntes.tarefa}`,
    `  Início: ${tarefaAntes.inicio || '—'}`,
    `  Fim: ${tarefaAntes.fim || '—'}`,
    `  Funcionário: ${tarefaAntes.funcionario || '—'}`,
    '',
    `Versão do Google Calendar (que ficou a valer):`,
    `  Tarefa: ${eventoNovo.summary}`,
    `  Início: ${eventoNovo.start?.dateTime || eventoNovo.start?.date || '—'}`,
    `  Fim: ${eventoNovo.end?.dateTime || eventoNovo.end?.date || '—'}`,
  ]
  const text = linhas.join('\n')
  try {
    await sendEmail(
      `Conflito de sincronização — tarefa "${tarefaAntes.tarefa}"`,
      `<pre style="font-family:monospace">${text.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</pre>`,
      { to: CONFLICT_ALERT_EMAIL, text }
    )
  } catch (e) {
    console.error('[gcal-sync] Erro ao enviar alerta de conflito:', e.message)
  }
}

// ── PUSH: Tarefa → Google Calendar ──────────────────────────

// Duas sincronizações ao mesmo tempo (abrir a Agenda + o cron, dois
// separadores) criavam dois eventos para a mesma tarefa, e o segundo voltava
// como tarefa duplicada no pull. Antes de criar o evento, a tarefa é reservada
// (gcal_synced_at, válida 2 min): só quem a reserva cria o evento. Tarefa por
// aprovar não vai para o Google Calendar.
async function reservarPush(id) {
  const { rowCount } = await pool.query(
    `UPDATE tarefas SET gcal_synced_at = $1
     WHERE id = $2 AND gcal_event_id IS NULL AND COALESCE(por_aprovar, false) = false
       AND (gcal_synced_at IS NULL OR gcal_synced_at::timestamptz < NOW() - INTERVAL '2 minutes')`,
    [new Date().toISOString(), id]
  )
  return rowCount > 0
}

// Mesmo instante, venha a data como vier (".000Z" vs "Z", só o dia, etc.).
function mesmoInstante(a, b) {
  if (!a || !b) return false
  const sa = String(a), sb = String(b)
  if (sa.slice(0, 16) === sb.slice(0, 16)) return true
  const ta = new Date(sa).getTime(), tb = new Date(sb).getTime()
  return !isNaN(ta) && ta === tb
}

// Close Call = categoria "Apresentação de Negócio a Investidores" (SOP 11).
// Devolve o email do investidor ligado (pode ser null) ou null se não for Close Call.
export const CATEGORIA_CLOSE_CALL = "Apresentação de Negócio a Investidores"
async function dadosCloseCall(tarefa) {
  if (tarefa.categoria !== CATEGORIA_CLOSE_CALL) return null
  if (tarefa.origem_tipo !== "investidor" || !tarefa.origem_id) return { email: null }
  const { rows } = await pool.query("SELECT email FROM investidores WHERE id::text = $1", [String(tarefa.origem_id)])
  const email = String(rows[0]?.email || "").trim()
  return { email: /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) ? email : null }
}

/**
 * Cria evento no GCal a partir de uma tarefa.
 * Guarda o gcal_event_id na tarefa.
 */
export async function pushTarefaToGCal(gcal, calendarId, tarefa) {
  if (!gcal || !tarefa.inicio) return null
  if (!(await reservarPush(tarefa.id))) return null
  try {
    // Close Call: evento com Google Meet e convite por email ao investidor.
    const cc = await dadosCloseCall(tarefa)
    const event = buildEvent(cc ? { ...tarefa, convite_email: cc.email } : tarefa)
    if (cc) event.conferenceData = { createRequest: { requestId: crypto.randomUUID(), conferenceSolutionKey: { type: "hangoutsMeet" } } }
    const r = await gcal.events.insert({ calendarId, resource: event, ...(cc ? { conferenceDataVersion: 1, sendUpdates: cc.email ? "all" : "none" } : {}) })
    const eventId = r.data.id
    if (cc) {
      const meet = r.data.hangoutLink || r.data.conferenceData?.entryPoints?.find((e) => e.entryPointType === "video")?.uri || null
      await pool.query("UPDATE tarefas SET meet_link = $1, convite_email = $2 WHERE id = $3", [meet, cc.email, tarefa.id])
    }
    await pool.query(
      'UPDATE tarefas SET gcal_event_id = $1, gcal_synced_at = $2 WHERE id = $3 AND gcal_event_id IS NULL',
      [eventId, new Date().toISOString(), tarefa.id]
    )
    console.log(`[gcal-sync] PUSH criado: "${tarefa.tarefa}" → ${eventId}`)
    return eventId
  } catch (e) {
    const detail = e.errors?.[0]?.message || e.response?.data?.error?.message || e.message
    console.error(`[gcal-sync] PUSH erro "${tarefa.tarefa}":`, detail)
    await pool.query('UPDATE tarefas SET gcal_synced_at = NULL WHERE id = $1 AND gcal_event_id IS NULL', [tarefa.id]).catch(() => {})
    return null
  }
}

/**
 * Atualiza evento existente no GCal.
 */
export async function updateGCalEvent(gcal, calendarId, tarefa) {
  if (!gcal || !tarefa.gcal_event_id) return false
  try {
    // Contacto que passou a Close Call (Agendar contacto, SOP-3.3): o evento já
    // existia sem Meet. Junta-se o Meet e o convite ao investidor na atualização.
    const cc = !tarefa.meet_link ? await dadosCloseCall(tarefa) : null
    const event = buildEvent(cc ? { ...tarefa, convite_email: cc.email } : tarefa)
    if (cc) event.conferenceData = { createRequest: { requestId: crypto.randomUUID(), conferenceSolutionKey: { type: "hangoutsMeet" } } }
    const r = await gcal.events.update({
      calendarId,
      eventId: tarefa.gcal_event_id,
      resource: event,
      ...(cc ? { conferenceDataVersion: 1, sendUpdates: cc.email ? 'all' : 'none' } : {}),
    })
    if (cc) {
      const meet = r?.data?.hangoutLink || r?.data?.conferenceData?.entryPoints?.find(e => e.entryPointType === 'video')?.uri || null
      await pool.query('UPDATE tarefas SET meet_link = $1, convite_email = $2 WHERE id = $3', [meet, cc.email, tarefa.id])
    }
    await pool.query(
      'UPDATE tarefas SET gcal_synced_at = $1 WHERE id = $2',
      [new Date().toISOString(), tarefa.id]
    )
    console.log(`[gcal-sync] PUSH atualizado: "${tarefa.tarefa}" → ${tarefa.gcal_event_id}`)
    return true
  } catch (e) {
    // Se evento não existe no GCal (apagado manualmente), criar novo
    if (e.code === 404 || e.message?.includes('Not Found')) {
      console.warn(`[gcal-sync] Evento ${tarefa.gcal_event_id} não existe, a criar novo...`)
      await pool.query('UPDATE tarefas SET gcal_event_id = NULL WHERE id = $1', [tarefa.id])
      return pushTarefaToGCal(gcal, calendarId, { ...tarefa, gcal_event_id: null })
    }
    console.error('[gcal-sync] PUSH atualizar erro:', e.message)
    return false
  }
}

/**
 * Apaga evento do GCal quando tarefa é apagada.
 */
export async function deleteGCalEvent(gcal, calendarId, gcalEventId) {
  if (!gcal || !gcalEventId) return false
  try {
    await gcal.events.delete({ calendarId, eventId: gcalEventId })
    console.log(`[gcal-sync] PUSH apagado: ${gcalEventId}`)
    return true
  } catch (e) {
    // Ignorar se já não existe
    if (e.code === 404 || e.code === 410) return true
    console.error('[gcal-sync] PUSH apagar erro:', e.message)
    return false
  }
}

// ── PULL: Google Calendar → Tarefas ─────────────────────────

// Categoria sugerida pelo título, para eventos criados diretamente no Google
// Calendar não entrarem como tarefas sem categoria. Primeira regra que acertar
// ganha; sem acerto fica vazio e escolhe-se na Agenda.
const REGRAS_CATEGORIA = [
  [/relat[óo]rio.*(obra|mercado|fecho|visita)|presta[çc][ãa]o de contas|balan[çc]o interno|ficha de fase/i, 'Relatórios de Projeto'],
  [/visita.*pr[ée]-?\s?obra/i, 'Visita Pré-Obra'],
  [/go\s*\/?\s*(ou\s*)?no\s*go/i, 'Visita Go/No Go'],
  [/visita.*fim de obra|rece[çc][ãa]o.*obra/i, 'Visita de Fim de Obra'],
  [/acompanhamento.*obra|visita.*obra/i, 'Visita de Acompanhamento'],
  [/visita.*investidor/i, 'Visita com Investidores'],
  [/visita/i, 'Visita a Potencial Oportunidade'],
  [/reuni[ãa]o.*parceir/i, 'Reunião com Parceiros'],
  [/cold call.*parceir/i, 'Cold Call a Parceiros'],
  [/discovery.*parceir/i, 'Discovery Call a Parceiros'],
  [/follow.?up.*parceir/i, 'Follow-up de Parceiros'],
  [/reuni[ãa]o.*consultor|apresenta[çc][ãa]o.*parceria/i, 'Reunião com Consultores'],
  [/cold call.*consultor/i, 'Cold Call a Consultores'],
  [/discovery.*consultor/i, 'Discovery Call a Consultores'],
  [/follow.?up.*consultor/i, 'Follow-up de Consultores'],
  [/consultor/i, 'Prospeção de Consultores'],
  [/onboarding/i, 'Onboarding de Investidores'],
  [/reuni[ãa]o.*investidor/i, 'Reunião com Investidores'],
  [/apresenta[çc][ãa]o.*(neg[óo]cio|investidor)/i, 'Apresentação de Negócio a Investidores'],
  [/follow.?up.*investidor/i, 'Follow-up de Investidores'],
  [/prospe[çc]+[ãa]o.*investidor/i, 'Prospeção de Investidores'],
  [/oportunidade.*investidor/i, 'Chamada de Oportunidade a Investidores'],
  [/discovery.*investidor/i, 'Cold Call a Investidores'],
  [/investidor/i, 'Cold Call a Investidores'],
  [/pesquisa.*im[óo]ve/i, 'Pesquisa de Imóveis'],
  [/discovery call/i, 'Discovery Call de Imóveis'],
  [/cold call/i, 'Cold Call de Imóveis'],
  [/follow.?up/i, 'Follow-up de Imóveis'],
  [/proposta|negocia/i, 'Proposta e Negociação'],
  [/an[áa]lise|\bvvr\b|estudo de mercado/i, 'Análise de Negócio'],
  [/escritura|cpcv|hipoteca|procura[çc][ãa]o|solicitador/i, 'Escrituras e Contratos'],
  [/seguro|condom[íi]nio|[áa]gua e luz|luz de obra/i, 'Seguros e Serviços'],
  [/c[âa]mara|licenciamento|\baru\b|vistoria/i, 'Licenciamento e Câmara'],
  [/certid[ãa]o|caderneta|certificado energ/i, 'Documentação do Imóvel'],
  [/\bpev\b|venda do im[óo]vel/i, 'Venda do Imóvel'],
  [/contabili/i, 'Contabilidade'],
  [/fatura|pagamento|despesa|transfer[êe]ncia/i, 'Departamento Financeiro'],
  [/reuni[ãa]o.*(equipa|semanal)/i, 'Reunião de Equipa'],
  [/planeamento/i, 'Planeamento'],
  [/\bsop\b|processo/i, 'Processos e SOP'],
  [/\bcrm\b|plataforma|claude/i, 'Plataforma e IA'],
]
export function categoriaPorTitulo(titulo) {
  for (const [re, cat] of REGRAS_CATEGORIA) if (re.test(titulo || '')) return cat
  return null
}

// Eventos que ficam só no calendário: deslocações (bilhetes que o Gmail põe
// no calendário, ex: "Bus to Coimbra") e blocos livres.
const RE_SO_CALENDARIO = /^\s*((bus|train|flight|comboio|autocarro|voo)\s+(to|para|de)\b|(viagem|desloca[cç][aã]o)\b|bloco\s+livre\b)/i
export function soCalendario(event) {
  return event.eventType === 'fromGmail' || RE_SO_CALENDARIO.test(event.summary || '')
}

/**
 * Sincroniza eventos do GCal para a tabela tarefas.
 * - Eventos novos (sem match por gcal_event_id) → cria tarefa
 * - Eventos alterados (updated > gcal_synced_at) → atualiza tarefa
 * - Eventos cancelados → marca tarefa como Concluida
 */
export async function pullGCalToTarefas(gcal, calendarId, { days = 30 } = {}) {
  if (!gcal) return { created: 0, updated: 0, skipped: 0 }

  const now = new Date()
  const timeMin = new Date(now)
  timeMin.setDate(timeMin.getDate() - 7) // incluir última semana
  const timeMax = new Date(now)
  timeMax.setDate(timeMax.getDate() + days)

  let created = 0, updated = 0, skipped = 0

  try {
    const r = await gcal.events.list({
      calendarId,
      timeMin: timeMin.toISOString(),
      timeMax: timeMax.toISOString(),
      singleEvents: true,
      orderBy: 'startTime',
      maxResults: 250,
      showDeleted: true,
    })

    const events = r.data.items ?? []

    for (const event of events) {
      if (!event.summary) continue // ignorar eventos sem título
      // Eventos recorrentes do GCal não viram tarefas (cada ocorrência gerava
      // uma tarefa nova, ex: "Exportar conversas WhatsApp" x5). Recorrência de
      // tarefas faz-se pelo catálogo (tarefas_templates), não pelo calendário.
      if (event.recurringEventId) { skipped++; continue }
      // Deslocações e blocos livres ficam só no calendário, não são tarefas.
      if (soCalendario(event)) { skipped++; continue }

      const eventId = event.id
      const inicio = event.start?.dateTime || event.start?.date || null
      const fim = event.end?.dateTime || event.end?.date || null
      const titulo = event.summary
      const descricao = event.description || ''
      const cancelled = event.status === 'cancelled'

      // Procurar tarefa existente com este gcal_event_id
      const { rows: [existing] } = await pool.query(
        'SELECT * FROM tarefas WHERE gcal_event_id = $1', [eventId]
      )

      if (cancelled) {
        // Evento apagado no GCal: a tarefa que já estava concluída fica como
        // está (mantém as horas); a que nasceu de um registo do CRM (follow-up,
        // visita…) fecha; a tarefa manual ainda por fazer é arquivada (nunca apagada).
        if (existing && !['Concluída', 'Concluida'].includes(existing.status)) {
          if (existing.origem_tipo) {
            await pool.query(
              'UPDATE tarefas SET status = $1, gcal_synced_at = $2, updated_at = $3 WHERE id = $4',
              ['Concluída', new Date().toISOString(), new Date().toISOString(), existing.id]
            )
          } else {
            // Contenção (20/10/2026): arquivar em vez de apagar — espelho de
            // supabase/functions/calendar/calendarSync.ts.
            const agora = new Date().toISOString()
            await pool.query(
              'UPDATE tarefas SET arquivada = TRUE, arquivada_em = $1, gcal_synced_at = $1, updated_at = $1 WHERE id = $2',
              [agora, existing.id]
            )
          }
          updated++
        }
        continue
      }

      if (existing) {
        // Verificar se o evento foi alterado depois do último sync
        const eventUpdated = new Date(event.updated || event.created)
        const lastSync = existing.gcal_synced_at ? new Date(existing.gcal_synced_at) : new Date(0)

        if (eventUpdated > lastSync) {
          // Conflito: a tarefa também foi editada no CRM desde o último sync
          // (não só no GCal) — a versão do CRM vai ser substituída, avisar.
          const tarefaEditadaNoCrm = existing.updated_at && new Date(existing.updated_at) > lastSync
          if (tarefaEditadaNoCrm) {
            alertarConflitoSync(existing, event).catch(() => {})
          }
          // Atualizar tarefa com dados do GCal
          const horas = inicio && fim ? Math.max(0, (new Date(fim) - new Date(inicio)) / 3600000) : 0
          // Extrair funcionário da descrição se existir
          const funcMatch = descricao.match(/Funcion[aá]rio:\s*(.+)/i)
          const funcionario = funcMatch ? funcMatch[1].trim() : existing.funcionario

          await pool.query(
            `UPDATE tarefas SET tarefa = $1, inicio = $2, fim = $3, tempo_horas = $4,
             funcionario = $5, gcal_synced_at = $6, updated_at = $7
             WHERE id = $8`,
            [titulo, inicio, fim, Math.round(horas * 100) / 100,
             funcionario, new Date().toISOString(), new Date().toISOString(), existing.id]
          )
          // Contacto movido no Google Calendar: a data da pessoa (Kanban, listas,
          // alertas) e a dos imóveis em assunto acompanham a tarefa.
          if (existing.origem_campo === 'proximo_contacto') {
            const { espelharTarefaContacto } = await import('./contactoPessoa.js')
            await espelharTarefaContacto(pool, existing.id).catch(e => console.error('[gcal-sync] espelho:', e.message))
          }
          updated++
        } else {
          skipped++
        }
      } else {
        // Mesmo título à mesma hora: a tarefa sem evento liga-se a ele; se já tem
        // outro evento, este é uma cópia no Google Calendar e a tarefa que dele
        // nascer fica por aprovar (rejeitar apaga a cópia nos dois lados).
        const { rows: iguais } = await pool.query(
          "SELECT id, inicio, gcal_event_id FROM tarefas WHERE lower(trim(tarefa)) = lower(trim($1)) AND COALESCE(arquivada, false) = false",
          [titulo],
        )
        const mesmos = iguais.filter((t) => mesmoInstante(t.inicio, inicio))
        const livre = mesmos.find((t) => !t.gcal_event_id)
        if (livre) {
          await pool.query(
            "UPDATE tarefas SET gcal_event_id = $1, gcal_synced_at = $2 WHERE id = $3 AND gcal_event_id IS NULL AND NOT EXISTS (SELECT 1 FROM tarefas WHERE gcal_event_id = $1)",
            [eventId, new Date().toISOString(), livre.id],
          )
          skipped++
          continue
        }
        const copia = mesmos.length > 0

        // Criar nova tarefa a partir do evento
        const { randomUUID } = await import('crypto')
        const uuid = randomUUID()
        const nowStr = new Date().toISOString()
        const horas = inicio && fim ? Math.max(0, (new Date(fim) - new Date(inicio)) / 3600000) : 0
        const funcMatch = descricao.match(/Funcion[aá]rio:\s*(.+)/i)

        const ins = await pool.query(
          `INSERT INTO tarefas (id, tarefa, status, inicio, fim, funcionario, tempo_horas,
           gcal_event_id, gcal_synced_at, created_at, updated_at, categoria, por_aprovar)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
           ON CONFLICT (gcal_event_id) WHERE gcal_event_id IS NOT NULL DO NOTHING`,
          [uuid, titulo, 'A fazer', inicio, fim,
           funcMatch ? funcMatch[1].trim() : null,
           Math.round(horas * 100) / 100,
           eventId, nowStr, nowStr, nowStr, categoriaPorTitulo(titulo), copia]
        )
        if (ins.rowCount) created++
        else skipped++
      }
    }

    console.log(`[gcal-sync] PULL: ${created} criadas, ${updated} atualizadas, ${skipped} inalteradas`)
  } catch (e) {
    console.error('[gcal-sync] PULL erro:', e.message)
  }

  return { created, updated, skipped }
}

/**
 * Push-only: Tarefas → GCal (GCal é espelho).
 * sinceDate (ISO YYYY-MM-DD) — se definido, só migra tarefas com inicio >= sinceDate.
 */
export async function pushAllTarefas(gcal, calendarId, { sinceDate } = {}) {
  if (!gcal) return { created: 0, updated: 0, skipped: 0 }

  const params = []
  let dateCond = ''
  if (sinceDate) {
    params.push(sinceDate)
    dateCond = ` AND inicio >= $${params.length}`
  }

  // 1. Tarefas com data mas sem gcal_event_id (criar)
  const { rows: unsynced } = await pool.query(
    `SELECT * FROM tarefas WHERE gcal_event_id IS NULL AND inicio IS NOT NULL AND COALESCE(arquivada, false) = false AND COALESCE(por_aprovar, false) = false${dateCond}`,
    params
  )
  let created = 0
  for (const t of unsynced) {
    const eventId = await pushTarefaToGCal(gcal, calendarId, t)
    if (eventId) created++
  }

  // 2. Tarefas alteradas depois do último sync (atualizar evento existente)
  const { rows: stale } = await pool.query(
    `SELECT * FROM tarefas WHERE gcal_event_id IS NOT NULL AND COALESCE(arquivada, false) = false AND COALESCE(por_aprovar, false) = false
     AND updated_at::timestamptz > COALESCE(gcal_synced_at, '1970-01-01')::timestamptz${dateCond}`,
    params
  )
  let updated = 0
  for (const t of stale) {
    const ok = await updateGCalEvent(gcal, calendarId, t)
    if (ok) updated++
  }

  return { created, updated, skipped: 0 }
}

/**
 * Push + pull num único call. Usado pelo /api/calendar/sync e pelo auto-sync (15 min).
 */
export async function fullSync(gcal, calendarId, options = {}) {
  const push = await pushAllTarefas(gcal, calendarId, options)
  const pull = await pullGCalToTarefas(gcal, calendarId, { days: options.days ?? 30 })
  return { push, pull }
}

// ── Helpers ─────────────────────────────────────────────────

// Normaliza strings como "2026-04-23T14:00" → "2026-04-23T14:00:00" (RFC3339)
// Date objects → ISO string. Aceita "2026-04-23T14:00:00.000Z" intacto.
function normaliseDateTime(v) {
  if (!v) return null
  if (v instanceof Date) return v.toISOString()
  let s = String(v).trim()
  // YYYY-MM-DDTHH:MM → adicionar segundos
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) s += ':00'
  return s
}

// Calls com investidores: link para o documento de preparação na ficha.
const CATEGORIAS_CALL_INV = ['Cold Call a Investidores', 'Follow-up de Investidores', 'Chamada de Oportunidade a Investidores', 'Discovery Call a Investidores']
function linkPreparacao(tarefa) {
  if (tarefa.origem_tipo !== 'investidor' || !tarefa.origem_id || !CATEGORIAS_CALL_INV.includes(tarefa.categoria)) return ''
  const base = (process.env.PUBLIC_URL || 'https://somnium-properties-dashboard.vercel.app').replace(/\/$/, '')
  return `Preparação da call: ${base}/crm?tab=Investidores&detail=${encodeURIComponent(tarefa.origem_id)}&ficha=preparacao`
}

function buildEvent(tarefa) {
  const inicioStr = tarefa.inicio instanceof Date
    ? tarefa.inicio.toISOString()
    : String(tarefa.inicio || '')
  const isDiaInteiro = /^\d{4}-\d{2}-\d{2}$/.test(inicioStr)

  const event = {
    summary: tarefa.tarefa,
    // A linha "Funcionário:" tem de ficar em primeiro: o pull lê-a daqui.
    description: [tarefa.funcionario ? `Funcionário: ${tarefa.funcionario}` : '', linkPreparacao(tarefa)].filter(Boolean).join('\n'),
  }

  if (isDiaInteiro) {
    const fimStr = tarefa.fim instanceof Date ? tarefa.fim.toISOString().slice(0,10) : String(tarefa.fim || inicioStr)
    event.start = { date: inicioStr }
    event.end = { date: fimStr.slice(0, 10) }
  } else {
    const inicio = normaliseDateTime(tarefa.inicio)
    let fim = normaliseDateTime(tarefa.fim)
    if (!fim) {
      // Derivar fim a partir de tempo_horas (default 1h)
      fim = new Date(new Date(inicio).getTime() + (tarefa.tempo_horas || 1) * 3600000).toISOString()
    }
    event.start = { dateTime: inicio, timeZone: GCAL_TZ }
    event.end = { dateTime: fim, timeZone: GCAL_TZ }
  }

  // Cor baseada no status (tolera acentos)
  // Convidado da Close Call: repetido em cada update, senão o Google retira-o.
  if (tarefa.convite_email) event.attendees = [{ email: tarefa.convite_email }]

  const status = (tarefa.status || '').toLowerCase()
  if (status.startsWith('conclu')) event.colorId = '2' // verde
  else if (status.startsWith('atrasad')) event.colorId = '11' // vermelho
  else if (status.startsWith('em ')) event.colorId = '5' // amarelo

  return event
}
