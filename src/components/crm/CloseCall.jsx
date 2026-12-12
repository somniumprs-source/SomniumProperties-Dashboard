// Close Call (SOP 11): categoria "Apresentação de Negócio a Investidores".
// Link Google Meet criado com o evento (calendarSync) e registo manual dos
// lembretes D-2 enviado / D-1 confirmado (SOP 2.3). Só alerta, não reagenda.
import { useState, useEffect } from 'react'
import { Video, Copy, Check, AlertTriangle } from 'lucide-react'
import { apiFetch } from '../../lib/api.js'
import { useToast } from '../ui/Toast.jsx'

export const CATEGORIA_CLOSE_CALL = 'Apresentação de Negócio a Investidores'
export const ehCloseCall = t => t?.categoria === CATEGORIA_CLOSE_CALL

const diaLocal = d => {
  const x = new Date(d)
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`
}
const menosDias = (iso, n) => { const d = new Date(iso); d.setDate(d.getDate() - n); return diaLocal(d) }
const ddmm = dia => `${dia.slice(8, 10)}/${dia.slice(5, 7)}`
const ddmmhh = ts => { const d = new Date(ts); return `${ddmm(diaLocal(d))} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }

// Estado de cada passo: feito, atraso (chegou o dia e não está marcado) ou pendente.
export function estadoCloseCall(t, hoje = diaLocal(new Date())) {
  if (!ehCloseCall(t) || !t.inicio) return null
  const diaCall = diaLocal(t.inicio)
  const ativa = diaCall >= hoje && !String(t.status || '').toLowerCase().startsWith('conclu')
  const passo = (dia, feito) => feito ? { estado: 'ok', dia, feito }
    : ativa && hoje >= dia ? { estado: 'atraso', dia } : { estado: 'pendente', dia }
  const d2 = passo(menosDias(t.inicio, 2), t.d2_enviado_em)
  const d1 = passo(menosDias(t.inicio, 1), t.d1_confirmado_em)
  return { d2, d1, alerta: d2.estado === 'atraso' || d1.estado === 'atraso', hoje }
}

const COR = { ok: 'bg-success/10 text-success', atraso: 'bg-danger/10 text-danger', pendente: 'bg-surface-muted text-ink-muted' }
function textoPasso(nome, p, verbo, hoje) {
  if (p.estado === 'ok') return `${nome} ${verbo} ${ddmmhh(p.feito)}`
  if (p.estado === 'atraso') return `${nome} por ${verbo === 'enviado' ? 'enviar' : 'confirmar'}${p.dia === hoje ? ' (hoje)' : ''}`
  return `${nome} a ${ddmm(p.dia)}`
}

export function CloseCallBadges({ tarefa, className = '' }) {
  const e = estadoCloseCall(tarefa)
  if (!e) return null
  return (
    <span className={`inline-flex flex-wrap gap-1 ${className}`}>
      <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${COR[e.d2.estado]}`}>{textoPasso('D-2', e.d2, 'enviado', e.hoje)}</span>
      <span className={`text-[10px] px-1.5 py-0.5 rounded font-medium ${COR[e.d1.estado]}`}>{textoPasso('D-1', e.d1, 'confirmado', e.hoje)}</span>
    </span>
  )
}

export function BotaoMeet({ link, compacto = false }) {
  if (!link) return null
  return (
    <a href={link} target="_blank" rel="noopener noreferrer" onClick={e => e.stopPropagation()}
      className={`inline-flex items-center gap-1.5 rounded-lg bg-[#C9A84C] text-white font-semibold hover:opacity-90 shrink-0 ${compacto ? 'px-2 py-0.5 text-[10px]' : 'px-3 py-1.5 text-xs'}`}>
      <Video className={compacto ? 'w-3 h-3' : 'w-3.5 h-3.5'} />{compacto ? 'Meet' : 'Entrar no Meet'}
    </a>
  )
}

// Painel no modal da tarefa: Meet, convite e D-2 / D-1.
export function CloseCallPainel({ tarefa, onAlterado }) {
  const toast = useToast()
  const [t, setT] = useState(tarefa)
  const [aGravar, setAGravar] = useState(null)
  const [copiado, setCopiado] = useState(false)
  const e = estadoCloseCall(t)
  if (!e) return null

  async function marcar(campo) {
    setAGravar(campo)
    try {
      const valor = t[campo] ? null : new Date().toISOString()
      const r = await apiFetch(`/api/tarefas/${t.id}`, { method: 'PUT', body: JSON.stringify({ [campo]: valor }) })
      const j = await r.json().catch(() => ({}))
      if (!r.ok || j.error) throw new Error(j.error || 'Não foi possível gravar')
      const n = { ...t, [campo]: valor }
      setT(n); onAlterado?.(n)
    } catch (err) { toast?.(err.message, 'error') }
    setAGravar(null)
  }
  async function copiar() {
    await navigator.clipboard?.writeText(t.meet_link).catch(() => {})
    setCopiado(true); setTimeout(() => setCopiado(false), 1500)
  }

  const linha = 'flex flex-wrap items-center justify-between gap-3 py-3 border-t border-line'
  const rotulo = 'block text-xs text-ink-muted mb-1.5'
  const btn = 'px-3 py-1.5 text-xs font-semibold rounded-lg border border-line bg-surface-raised text-ink hover:bg-surface-muted disabled:opacity-40 disabled:cursor-not-allowed'
  const passo = (campo, nome, p, verbo, bloqueado) => (
    <div className={linha}>
      <div>
        <span className={rotulo}>{nome} ({ddmm(p.dia)})</span>
        <span className={`text-[11px] px-1.5 py-0.5 rounded font-medium ${COR[p.estado]}`}>
          {p.estado === 'ok' ? `${verbo[0].toUpperCase()}${verbo.slice(1)} ${ddmmhh(p.feito)}` : verbo === 'enviado' ? 'Por enviar' : 'Por confirmar'}
        </span>
      </div>
      <button className={btn} disabled={bloqueado || aGravar === campo} onClick={() => marcar(campo)}
        title={bloqueado ? 'Marca primeiro o D-2 enviado' : undefined}>
        {p.estado === 'ok' ? 'Desmarcar' : `Marcar ${nome} ${verbo}`}
      </button>
    </div>
  )

  return (
    <div className="sm:col-span-2 rounded-xl border border-line bg-surface p-4">
      <p className="text-sm font-semibold text-ink mb-1">Close Call</p>
      {e.alerta && (
        <div className="flex items-start gap-2 bg-danger/10 border border-danger/30 text-danger rounded-lg px-3 py-2 text-xs my-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <span>{e.d2.estado === 'atraso' ? 'D-2 por enviar: envia a mensagem de D-2 e marca aqui.' : 'D-1 por confirmar: confirma a presença do investidor e marca aqui.'}</span>
        </div>
      )}
      <div className={linha}>
        <div className="min-w-0 flex-1">
          <span className={rotulo}>Videochamada</span>
          {t.meet_link
            ? <span className="inline-block max-w-full truncate font-mono text-xs bg-surface-raised border border-line rounded-lg px-2.5 py-1.5">{t.meet_link.replace(/^https?:\/\//, '')}</span>
            : <span className="text-xs text-ink-muted">{t.gcal_event_id ? 'Evento criado antes desta funcionalidade: sem link Meet.' : 'O link é criado na próxima sincronização com o Google Calendar.'}</span>}
        </div>
        {t.meet_link && (
          <div className="flex gap-2">
            <button className={btn} onClick={copiar}>{copiado ? <Check className="w-3.5 h-3.5 inline" /> : <Copy className="w-3.5 h-3.5 inline" />} Copiar</button>
            <BotaoMeet link={t.meet_link} />
          </div>
        )}
      </div>
      <div className={linha}>
        <div>
          <span className={rotulo}>Convite Google Calendar</span>
          {t.convite_email
            ? <span className="text-xs text-ink">Enviado para {t.convite_email}</span>
            : <span className="text-xs text-danger">{t.gcal_event_id ? 'Sem convite: o investidor ligado não tinha email.' : 'Liga a tarefa a um investidor com email para o convite seguir.'}</span>}
        </div>
      </div>
      {passo('d2_enviado_em', 'D-2', e.d2, 'enviado', false)}
      {passo('d1_confirmado_em', 'D-1', e.d1, 'confirmado', !t.d2_enviado_em && !t.d1_confirmado_em)}
    </div>
  )
}

// Ficha do investidor: próxima Close Call desta pessoa.
export function ProximaCloseCall({ investidorId }) {
  const hoje = diaLocal(new Date())
  const [tarefas, setTarefas] = useState([])
  useEffect(() => {
    if (!investidorId) return
    let vivo = true
    apiFetch(`/api/tarefas?since=${hoje}&limit=1000`).then(r => r.json())
      .then(j => { if (vivo) setTarefas((j.data || []).filter(x => x.origem_tipo === 'investidor' && String(x.origem_id) === String(investidorId))) })
      .catch(() => {})
    return () => { vivo = false }
  }, [investidorId, hoje])
  const t = tarefas.filter(x => ehCloseCall(x) && x.inicio && diaLocal(x.inicio) >= hoje)
    .sort((a, b) => String(a.inicio).localeCompare(String(b.inicio)))[0]
  if (!t) return null
  return (
    <div className="rounded-xl border border-line bg-surface-raised p-3 mb-3">
      <span className="block text-xs text-ink-muted mb-1.5">Próxima Close Call</span>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-semibold text-ink">{ddmmhh(t.inicio)}</span>
          <CloseCallBadges tarefa={t} />
        </div>
        <BotaoMeet link={t.meet_link} />
      </div>
    </div>
  )
}
