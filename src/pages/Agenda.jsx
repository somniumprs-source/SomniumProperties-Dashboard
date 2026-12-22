/**
 * Agenda — espelho do Google Calendar + registo das operações (revisão 04/10/2026).
 *
 * Decisão do utilizador: a Agenda mostra só o que é criado manualmente, na app ou
 * no Google Calendar (um único calendário partilhado, sem distinção de pessoa). É
 * aqui que se assinala quem fez o quê, o estado e as horas. Deixou de haver blocos
 * de disponibilidade, fila automática e catálogo de recorrentes (o motor em
 * agendaEngine está desligado); o que é recorrente cria-se no Google Calendar.
 *
 * Dados: tabela `tarefas` (sincronizada com o GCal por /api/calendar/sync) +
 * eventos lidos em directo do GCal que ainda não são tarefa (ex.: recorrentes).
 * As horas guardadas em `inicio`/`fim` são tratadas como hora local (AAAA-MM-DDTHH:MM).
 *
 * Pré-aprovação (24/10/2026): o que o sistema cria sozinho (mudança de fase,
 * contacto marcado ou feito na ficha, follow-up do imóvel, cópia de um evento
 * do GCal) chega com `por_aprovar` e fica no painel "Por aprovar" — fora do
 * calendário, das listas e do Google Calendar até ser aprovado. Rejeitar apaga.
 */
import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import {
  CalendarClock, ListChecks, ChevronLeft, ChevronRight, RefreshCw, Plus, Trash2, Check, Inbox, ExternalLink, ShieldCheck, X, NotebookPen, UserRound, PhoneCall,
} from 'lucide-react'
import { useNavigate } from 'react-router-dom'
import { hojeLocal } from '../components/crm/ContactosDoDia.jsx'
import { Header } from '../components/layout/Header.jsx'
import { PageSkeleton } from '../components/ui/Skeleton.jsx'
import { apiFetch } from '../lib/api.js'
import { Tabs } from '../components/ui/Tabs.jsx'
import { Button } from '../components/ui/Button.jsx'
import { Modal } from '../components/ui/Modal.jsx'
import { DocumentosTarefa } from '../components/crm/DocumentosConsultor.jsx'
import { PreparacaoTarefa, PreparacaoSemana } from '../components/crm/PreparacaoCall.jsx'
import { CloseCallPainel, CloseCallBadges, BotaoMeet, ehCloseCall, estadoCloseCall } from '../components/crm/CloseCall.jsx'
import { ScrollableTable } from '../components/ui/ScrollableTable.jsx'
import { useToast } from '../components/ui/Toast.jsx'
import { useUrlState } from '../hooks/useUrlState.js'
import { REGIOES } from '../constants.js'
import { confirmar } from '../components/ui/ConfirmDialog.jsx'
import { AnimatePresence } from 'framer-motion'
import { useResponsaveisRegiao } from '../hooks/useResponsaveisRegiao.js'
import { ESTADOS_TAREFA, tarefaAtrasada, faltaNaTarefa, ESTADO_NAO_COMPARECEU, CATEGORIAS_CONTACTO_INVESTIDOR } from '../constants/regrasTarefas.js'

const FUNCIONARIOS = ['João Abreu', 'Alexandre Mendes']
// Calls com investidores: têm documento de preparação (SOP 4).
const CATEGORIAS_CALL_INV = ['Cold Call a Investidores', 'Follow-up de Investidores', 'Chamada de Oportunidade a Investidores', 'Discovery Call a Investidores']
const ehCallInvestidor = (t) => t?.origem_tipo === 'investidor' && !!t?.origem_id && CATEGORIAS_CALL_INV.includes(t?.categoria) && !String(t?.origem_campo || '').startsWith('contacto:')
const AMBOS = 'João Abreu, Alexandre Mendes'
// Rotina semanal do SOP-3.1: os números da sessão ficam na própria tarefa.
// Categorias por departamento. Região só nas que estão amarradas a um imóvel.
const GRUPOS_CATEGORIAS = [
  { grupo: 'Comercial — Imóveis', regiao: true, itens: ['Pesquisa de Imóveis', 'Cold Call de Imóveis', 'Discovery Call de Imóveis', 'Follow-up de Imóveis', 'Análise de Negócio', 'Proposta e Negociação'] },
  { grupo: 'Visitas', regiao: true, itens: ['Visita a Potencial Oportunidade', 'Visita Go/No Go', 'Visita Pré-Obra', 'Visita de Acompanhamento', 'Visita de Fim de Obra', 'Visita com Investidores'] },
  { grupo: 'Comercial — Consultores', regiao: false, itens: ['Prospeção de Consultores', 'Cold Call a Consultores', 'Discovery Call a Consultores', 'Follow-up de Consultores', 'Reunião com Consultores'] },
  { grupo: 'Comercial — Investidores', regiao: false, itens: ['Prospeção de Investidores', 'Cold Call a Investidores', 'Follow-up de Investidores', 'Chamada de Oportunidade a Investidores', 'Onboarding de Investidores', 'Reunião com Investidores', 'Apresentação de Negócio a Investidores', 'Networking / Eventos'] },
  { grupo: 'Parceiros', regiao: false, itens: ['Cold Call a Parceiros', 'Discovery Call a Parceiros', 'Follow-up de Parceiros', 'Reunião com Parceiros'] },
  { grupo: 'Operações — Projeto', regiao: true, itens: ['Documentação do Imóvel', 'Licenciamento e Câmara', 'Escrituras e Contratos', 'Seguros e Serviços', 'Venda do Imóvel'] },
  { grupo: 'Operações — Relatórios', regiao: false, itens: ['Relatórios de Projeto'] },
  { grupo: 'Financeiro', regiao: false, itens: ['Departamento Financeiro', 'Contabilidade'] },
  { grupo: 'Administração', regiao: false, itens: ['Reunião de Equipa', 'Planeamento', 'Processos e SOP', 'Plataforma e IA'] },
]
const CATEGORIAS = GRUPOS_CATEGORIAS.flatMap(g => g.itens)
const CATEGORIAS_COM_REGIAO = new Set(GRUPOS_CATEGORIAS.filter(g => g.regiao).flatMap(g => g.itens))
// «Atrasada» não se escolhe: é calculada pelo prazo (src/constants/regrasTarefas.js, D11).
const STATUS_OPTIONS = ESTADOS_TAREFA
// «Não compareceu» só aparece em calls e reuniões com investidores.
const opcoesEstado = categoria => CATEGORIAS_CONTACTO_INVESTIDOR.includes(categoria) ? [...ESTADOS_TAREFA, ESTADO_NAO_COMPARECEU] : ESTADOS_TAREFA
const STATUS_COLOR = { 'A fazer': 'bg-surface-muted text-ink-muted', 'Em andamento': 'bg-surface-muted text-ink', 'Concluída': 'bg-success/15 text-success', 'Atrasada': 'bg-danger/15 text-danger', [ESTADO_NAO_COMPARECEU]: 'bg-warning/15 text-warning' }
const STATUS_DOT = { 'A fazer': 'bg-ink-muted/40', 'Em andamento': 'bg-ink-muted', 'Concluída': 'bg-success', 'Atrasada': 'bg-danger' }
// Fechada: concluída ou «Não compareceu» (sai das colunas abertas, não fica atrasada).
const concluida = t => t.status === 'Concluída' || t.status === 'Concluida' || t.status === ESTADO_NAO_COMPARECEU
const estadoVisivel = t => (t.status === 'Concluida' ? 'Concluída' : t.status)
const HRS = v => v == null ? '—' : `${Number(v).toFixed(1)}h`

// ── Tempo (hora local em texto) ──────────────────────────────────
const HORA_INI = 7, HORA_FIM = 22, PX_MIN = 0.8, SNAP = 15
const p2 = n => String(n).padStart(2, '0')
const isoDia = d => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`
const diaDe = s => (s || '').slice(0, 10)
const temHora = s => typeof s === 'string' && s.length > 10 && s[10] === 'T'
const minDe = s => temHora(s) ? Number(s.slice(11, 13)) * 60 + Number(s.slice(14, 16)) : null
const hhmm = m => `${p2(Math.floor(m / 60))}:${p2(m % 60)}`
const local = (dia, m) => `${dia}T${hhmm(m)}`
function segunda(d) { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - ((x.getDay() + 6) % 7)); return x }
function maisDias(d, n) { const x = new Date(d); x.setDate(x.getDate() + n); return x }
function calcHoras(inicio, fim) {
  if (!temHora(inicio) || !temHora(fim)) return null
  const ms = new Date(fim.slice(0, 16)) - new Date(inicio.slice(0, 16))
  return ms > 0 ? Math.round(ms / 36000) / 100 : null
}

function corResponsavel(func) {
  const j = (func || '').includes('João'), a = (func || '').includes('Alexandre')
  if (j && a) return 'bg-success/15 border-success text-ink'
  if (j) return 'bg-warning/15 border-warning text-ink'
  if (a) return 'bg-surface-muted border-ink/40 text-ink'
  return 'bg-surface-muted border-ink/20 text-ink'
}

// ════════════════════════════════════════════════════════════════
export function Agenda({ embutido = false }) {
  const toast = useToast()
  const navigate = useNavigate()
  const [tab, setTab] = useUrlState('tab', 'calendario')
  const [tarefas, setTarefas] = useState([])
  const [loading, setLoading] = useState(true)
  const [syncing, setSyncing] = useState(false)
  const [ultimaSync, setUltimaSync] = useState(null)
  const [modal, setModal] = useState(null) // { tarefa?, inicial }
  const [saving, setSaving] = useState(false)
  const syncTimer = useRef(null)

  const carregar = useCallback(async () => {
    try {
      const r = await apiFetch('/api/tarefas?limit=1000')
      const j = await r.json()
      if (j.error) throw new Error(j.error)
      setTarefas(j.data || [])
    } catch (e) { toast?.(e.message, 'error') }
    setLoading(false)
  }, [toast])

  // Push + pull com o Google Calendar. `desde` cobre a semana visível mais antiga.
  const sincronizar = useCallback(async ({ silencioso = false, desde } = {}) => {
    setSyncing(true)
    try {
      const since = desde || isoDia(segunda(new Date()))
      const r = await apiFetch(`/api/calendar/sync?since=${since}&days=45`, { method: 'POST' })
      const j = await r.json().catch(() => ({}))
      if (!r.ok || j.error) throw new Error(j.error || 'Falha na sincronização com o Google Calendar')
      setUltimaSync(new Date())
      await carregar()
      if (!silencioso) toast?.('Google Calendar sincronizado', 'success')
    } catch (e) { if (!silencioso) toast?.(e.message, 'error') }
    setSyncing(false)
  }, [carregar, toast])

  useEffect(() => {
    carregar().then(() => sincronizar({ silencioso: true }))
    const t = setInterval(() => sincronizar({ silencioso: true }), 5 * 60 * 1000)
    return () => clearInterval(t)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // Depois de cada alteração na app: recarrega já e envia para o GCal pouco depois.
  const aposAlterar = useCallback(async (desde) => {
    await carregar()
    clearTimeout(syncTimer.current)
    syncTimer.current = setTimeout(() => sincronizar({ silencioso: true, desde }), 1500)
  }, [carregar, sincronizar])

  const guardar = useCallback(async (tarefa, dados) => {
    const payload = { ...dados }
    if ((payload.tempo_horas === '' || payload.tempo_horas == null) && payload.inicio && payload.fim) {
      const h = calcHoras(payload.inicio, payload.fim); if (h != null) payload.tempo_horas = h
    }
    const r = await apiFetch(tarefa?.id ? `/api/tarefas/${tarefa.id}` : '/api/tarefas', {
      method: tarefa?.id ? 'PUT' : 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    })
    const j = await r.json().catch(() => ({}))
    if (!r.ok || j.error) throw new Error(j.error || 'Falha ao guardar')
    await aposAlterar(diaDe(payload.inicio) || undefined)
  }, [aposAlterar])

  const eliminar = useCallback(async (tarefa, { recarregar = true } = {}) => {
    // Em produção o DELETE da tarefa não apaga o evento: apaga-se primeiro no GCal,
    // senão o próximo pull voltava a criar a tarefa.
    if (tarefa.gcal_event_id) {
      const g = await apiFetch(`/api/calendar/events/${encodeURIComponent(tarefa.gcal_event_id)}`, { method: 'DELETE' }).catch(() => null)
      if (!g?.ok) throw new Error('Não foi possível apagar o evento no Google Calendar. A tarefa não foi eliminada; tenta de novo.')
    }
    const r = await apiFetch(`/api/tarefas/${tarefa.id}`, { method: 'DELETE' })
    if (!r.ok) throw new Error('Falha ao eliminar')
    if (recarregar) await carregar()
  }, [carregar])

  // Apagar várias: 4 de cada vez, uma só recarga no fim; as que falharem
  // ficam e diz-se quantas.
  const eliminarVarias = useCallback(async (lista) => {
    let falhas = 0
    for (let i = 0; i < lista.length; i += 4) {
      const res = await Promise.allSettled(lista.slice(i, i + 4).map(t => eliminar(t, { recarregar: false })))
      falhas += res.filter(x => x.status === 'rejected').length
    }
    await carregar()
    if (falhas) throw new Error(`${falhas} de ${lista.length} tarefa(s) não foram apagadas (Google Calendar indisponível). Tenta de novo.`)
    toast?.(`${lista.length} tarefa(s) apagada(s)`, 'success')
  }, [eliminar, carregar, toast])

  // Aprovar: a tarefa passa para a Agenda (e para o Google Calendar). Se lhe
  // falta responsável ou data, abre-se para os preencher antes.
  const aprovar = useCallback(async (tarefa) => {
    if (faltaNaTarefa(tarefa)) { setModal({ tarefa, aprovar: true }); return }
    await guardar(tarefa, { por_aprovar: false })
  }, [guardar])

  const accao = useCallback(async (fn) => {
    try { await fn() } catch (e) { toast?.(e.message, 'error') }
  }, [toast])

  async function guardarModal(dados) {
    setSaving(true)
    try { await guardar(modal.tarefa, modal.aprovar ? { ...dados, por_aprovar: false } : dados); setModal(null) } catch (e) { toast?.(e.message, 'error') }
    setSaving(false)
  }

  const porAprovar = useMemo(() => tarefas.filter(t => t.por_aprovar), [tarefas])
  const daAgenda = useMemo(() => tarefas.filter(t => !t.por_aprovar), [tarefas])

  return (
    <>
      {!embutido && <Header title="Agenda" subtitle="Google Calendar e registo das operações da equipa" />}
      <div className={embutido ? 'space-y-4' : 'p-4 sm:p-6 space-y-4'}>
        <div className="flex flex-wrap items-center gap-3">
          <Tabs
            variant="segmented"
            items={[
              { key: 'calendario', label: 'Calendário', icon: CalendarClock },
              { key: 'tarefas', label: 'Tarefas', icon: ListChecks },
              { key: 'preparacao', label: 'Preparação da semana', icon: NotebookPen },
            ]}
            value={tab}
            onChange={setTab}
          />
          <div className="ml-auto flex items-center gap-2">
            {ultimaSync && <span className="text-xs text-ink-muted hidden sm:inline">Sincronizado às {hhmm(ultimaSync.getHours() * 60 + ultimaSync.getMinutes())}</span>}
            <Button variant="secondary" icon={RefreshCw} loading={syncing} onClick={() => sincronizar()}>
              Sincronizar Google Calendar
            </Button>
            <Button variant="secondary" icon={PhoneCall} onClick={() => navigate(linkFicha(null, hojeLocal()))}
              title="Abrir a fila de contactos com investidores (escolhe o dia lá)">
              Contactos do dia
            </Button>
            <Button icon={Plus} onClick={() => setModal({ inicial: {} })}>Nova tarefa</Button>
          </div>
        </div>

        {!loading && tab !== 'preparacao' && <HorasSemana tarefas={daAgenda} />}

        {!loading && tab !== 'preparacao' && <ProximasCloseCalls tarefas={daAgenda} abrir={setModal} />}

        {!loading && porAprovar.length > 0 && tab !== 'preparacao' && (
          <PorAprovar lista={porAprovar} agenda={daAgenda} aprovar={aprovar} eliminarVarias={eliminarVarias} accao={accao} abrir={setModal} />
        )}

        {tab === 'preparacao' ? <PreparacaoSemana /> : loading ? <PageSkeleton /> : tab === 'calendario'
          ? <CalendarioTab tarefas={daAgenda} todas={tarefas} guardar={guardar} accao={accao} abrir={setModal} sincronizar={sincronizar} />
          : <TarefasTab tarefas={daAgenda} guardar={guardar} eliminarVarias={eliminarVarias} eliminar={eliminar} accao={accao} abrir={setModal} />}
      </div>

      <AnimatePresence>
        {modal && (
          <TarefaModal modal={modal} saving={saving} onClose={() => setModal(null)} onSave={guardarModal}
            onDelete={modal.tarefa?.id ? () => accao(async () => { await eliminar(modal.tarefa); setModal(null) }) : null} />
        )}
      </AnimatePresence>
    </>
  )
}

// ════════════════════════════════════════════════════════════════
// Modal de tarefa (criar, editar, atribuir quem fez, concluir)
// ════════════════════════════════════════════════════════════════
// Ficha do investidor no CRM, com a fila «Contactos do dia» desse dia (botão «Seguinte →»).
function linkFicha(investidorId, dia) {
  const p = new URLSearchParams({ tab: 'Investidores' })
  if (dia) p.set('contactosDia', dia)
  if (investidorId) p.set('detail', investidorId)
  return `/crm?${p}`
}
// Horas da semana corrente por pessoa (substitui a antiga aba Operações,
// retirada a 10/12/2026). As horas são as da duração de cada tarefa; uma
// tarefa partilhada conta por inteiro para cada um, como fazia a Operações.
function HorasSemana({ tarefas }) {
  const ini = isoDia(segunda(new Date())), fim = isoDia(maisDias(segunda(new Date()), 6))
  const porPessoa = FUNCIONARIOS.map(nome => {
    const daSemana = tarefas.filter(t => {
      const d = diaDaTarefa(t), h = Number(t.tempo_horas)
      return d && d >= ini && d <= fim && h > 0 && h <= 24 && (t.funcionario || '').includes(nome)
    })
    const total = daSemana.reduce((s, t) => s + Number(t.tempo_horas), 0)
    const feitas = daSemana.filter(concluida).reduce((s, t) => s + Number(t.tempo_horas), 0)
    return { nome, total, feitas }
  })
  return (
    <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl border border-line bg-surface-raised px-4 py-3">
      <p className="text-overline uppercase text-ink-muted">Horas desta semana</p>
      {porPessoa.map(p => (
        <p key={p.nome} className="text-sm text-ink">
          <span className="font-semibold">{p.nome.split(' ')[0]}</span>{' '}
          <span className="tabular-nums">{HRS(p.total)}</span>
          <span className="text-ink-muted"> agendadas, <span className="tabular-nums">{HRS(p.feitas)}</span> concluídas</span>
        </p>
      ))}
    </div>
  )
}

// Dia local da tarefa (o início vem em UTC).
function diaDaTarefa(t) {
  const s = String(t?.inicio || '')
  if (s.length > 10) { const d = new Date(s); if (!isNaN(d)) return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
  return String(t?.data_limite || s || '').slice(0, 10) || null
}

function TarefaModal({ modal, saving, onClose, onSave, onDelete }) {
  const navigate = useNavigate()
  const t = modal.tarefa
  const [f, setF] = useState(() => ({
    tarefa: '', status: 'A fazer', categoria: '', regiao: '', funcionario: '', tempo_horas: '',
    ...(t || {}), ...(modal.inicial || {}),
    inicio: ((modal.inicial?.inicio ?? t?.inicio) || '').slice(0, 16),
    fim: ((modal.inicial?.fim ?? t?.fim) || '').slice(0, 16),
  }))
  const set = (k, v) => setF(p => {
    const n = { ...p, [k]: v }
    if ((k === 'inicio' || k === 'fim') && n.inicio && n.fim) { const h = calcHoras(n.inicio, n.fim); if (h != null) n.tempo_horas = h }
    if (k === 'categoria' && !CATEGORIAS_COM_REGIAO.has(v)) n.regiao = ''
    return n
  })
  const campo = 'w-full border border-line bg-surface-raised text-ink rounded-lg px-3 py-2 text-sm transition-colors duration-fast focus:outline-none focus:border-accent focus:ring-2 focus:ring-accent/30'
  const rotulo = 'text-xs text-ink-muted block mb-1'
  const doGoogle = modal.inicial?.gcal_event_id && !t?.id
  function submeter(extra = {}) {
    const d = { ...f, ...extra }
    onSave({
      tarefa: d.tarefa.trim(), status: d.status, categoria: d.categoria || null, regiao: d.regiao || '',
      funcionario: d.funcionario || null, inicio: d.inicio || null, fim: d.fim || null, tempo_horas: d.tempo_horas,
      ...(doGoogle ? { gcal_event_id: modal.inicial.gcal_event_id } : {}),
    })
  }
  return (
    <Modal open onClose={onClose} size="lg"
      title={modal.aprovar ? 'Aprovar tarefa' : t?.id ? 'Editar tarefa' : doGoogle ? 'Registar evento do Google Calendar' : 'Nova tarefa'}
      subtitle={modal.aprovar ? 'Indica o responsável e a data: ao guardar, entra na Agenda' : doGoogle ? 'Passa a tarefa do CRM, ligada ao mesmo evento' : 'Com hora marcada, aparece no Google Calendar'}
      footer={
        <Modal.Footer>
          {t?.origem_tipo === 'investidor' && t?.origem_id && (
            <Button variant="secondary" icon={UserRound} onClick={() => { onClose(); navigate(linkFicha(t.origem_id, diaDaTarefa(t))) }}
              title="Abrir a ficha do investidor para registar o contacto">
              Abrir ficha
            </Button>
          )}
          {onDelete && <Button variant="secondary" icon={Trash2} onClick={async () => { if (await confirmar('Eliminar esta tarefa (e o evento no Google Calendar)?')) onDelete() }}>Eliminar</Button>}
          <Button variant="secondary" onClick={onClose}>Cancelar</Button>
          {t?.id && !concluida(t) && <Button variant="secondary" icon={Check} onClick={() => submeter({ status: 'Concluída' })} loading={saving} disabled={!f.categoria}>Concluir</Button>}
          <Button variant="primary" onClick={() => submeter()} loading={saving} disabled={!f.tarefa.trim() || !f.categoria}>Guardar</Button>
        </Modal.Footer>
      }>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="sm:col-span-2">
          <label className={rotulo}>Tarefa *</label>
          <input autoFocus value={f.tarefa} onChange={e => set('tarefa', e.target.value)} className={campo} placeholder="Ex.: Visita T3 Rua do Forno" />
        </div>
        <div>
          <label className={rotulo}>Quem fez / faz</label>
          <select value={f.funcionario || ''} onChange={e => set('funcionario', e.target.value)} className={campo}>
            <option value="">Por atribuir</option>
            {FUNCIONARIOS.map(x => <option key={x} value={x}>{x}</option>)}
            <option value={AMBOS}>Ambos</option>
            {f.funcionario && ![...FUNCIONARIOS, AMBOS].includes(f.funcionario) && <option value={f.funcionario}>{f.funcionario}</option>}
          </select>
        </div>
        <div>
          <label className={rotulo}>Estado</label>
          <select value={f.status} onChange={e => set('status', e.target.value)} className={campo}>
            {opcoesEstado(f.categoria).map(s => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
        <div>
          <label className={rotulo}>Categoria *</label>
          <select value={f.categoria || ''} onChange={e => set('categoria', e.target.value)} className={campo}>
            <option value="">Selecionar...</option>
            {GRUPOS_CATEGORIAS.map(g => (
              <optgroup key={g.grupo} label={g.grupo}>
                {g.itens.map(c => <option key={c} value={c}>{c}</option>)}
              </optgroup>
            ))}
            {f.categoria && !CATEGORIAS.includes(f.categoria) && <option value={f.categoria}>{f.categoria}</option>}
          </select>
        </div>
        {CATEGORIAS_COM_REGIAO.has(f.categoria) ? (
          <div>
            <label className={rotulo}>Região</label>
            <select value={f.regiao || ''} onChange={e => set('regiao', e.target.value)} className={campo}>
              <option value="">— (sem região)</option>
              {REGIOES.map(r => <option key={r} value={r}>{r}</option>)}
            </select>
          </div>
        ) : <div />}
        <div>
          <label className={rotulo}>Início</label>
          <input type="datetime-local" value={f.inicio} onChange={e => set('inicio', e.target.value)} className={campo} />
        </div>
        <div>
          <label className={rotulo}>Fim</label>
          <input type="datetime-local" value={f.fim} onChange={e => set('fim', e.target.value)} className={campo} />
        </div>
        <div>
          <label className={rotulo}>Horas reais</label>
          <input type="number" step="0.25" min="0" max="24" value={f.tempo_horas ?? ''} onChange={e => set('tempo_horas', e.target.value ? parseFloat(e.target.value) : '')} className={campo} />
        </div>
        <p className="text-xs text-ink-muted self-end pb-2">Sem início, a tarefa fica em "Sem hora marcada" e não aparece no Google Calendar.</p>
        {t?.id && ehCloseCall(t) && <CloseCallPainel tarefa={t} />}
        {t?.id && <DocumentosTarefa tarefaId={t.id} />}
        {t?.id && ehCallInvestidor(t) && (
          <details className="sm:col-span-2" open>
            <summary className="cursor-pointer text-sm font-medium text-ink mb-2">Preparação da call</summary>
            <PreparacaoTarefa tarefaId={t.id} />
          </details>
        )}
      </div>
    </Modal>
  )
}

// ════════════════════════════════════════════════════════════════
// Calendário semanal (arrastar para criar, mover e esticar)
// ════════════════════════════════════════════════════════════════
const DIAS = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom']
const ALTURA = (HORA_FIM - HORA_INI) * 60 * PX_MIN

function CalendarioTab({ tarefas, todas = tarefas, guardar, accao, abrir, sincronizar }) {
  const [ref, setRef] = useState(() => new Date())
  const [quem, setQuem] = useState('todos')
  const [gcal, setGcal] = useState([])
  const [drag, setDrag] = useState(null)
  const grelha = useRef(null)
  const dragRef = useRef(null)

  const seg = useMemo(() => segunda(ref), [ref])
  const dias = useMemo(() => Array.from({ length: 7 }, (_, i) => isoDia(maisDias(seg, i))), [seg])
  const hoje = isoDia(new Date())

  // Eventos em directo do GCal (para mostrar os que ainda não são tarefa, ex.: recorrentes)
  useEffect(() => {
    let vivo = true
    apiFetch(`/api/calendar/events?de=${dias[0]}&ate=${dias[6]}`).then(r => r.json())
      .then(j => { if (vivo) setGcal(Array.isArray(j.events) ? j.events : []) }).catch(() => {})
    return () => { vivo = false }
  }, [dias, tarefas])

  // Ao mudar para uma semana passada, garante que o push cobre essa semana
  useEffect(() => { if (dias[0] < isoDia(segunda(new Date()))) sincronizar({ silencioso: true, desde: dias[0] }) }, [dias[0]]) // eslint-disable-line react-hooks/exhaustive-deps

  const passaFiltro = useCallback(t => quem === 'todos' ? true
    : quem === 'nenhum' ? !t.funcionario : (t.funcionario || '').includes(quem), [quem])

  const { comHora, diaInteiro, semHora } = useMemo(() => {
    const ligados = new Set(todas.map(t => t.gcal_event_id).filter(Boolean))
    const comHora = Object.fromEntries(dias.map(d => [d, []])), diaInteiro = Object.fromEntries(dias.map(d => [d, []]))
    for (const t of tarefas) {
      const d = diaDe(t.inicio)
      if (!(d in comHora) || !passaFiltro(t)) continue
      if (temHora(t.inicio)) {
        const ini = minDe(t.inicio)
        const fim = diaDe(t.fim) === d && minDe(t.fim) > ini ? minDe(t.fim) : diaDe(t.fim) > d ? HORA_FIM * 60 : ini + 60
        comHora[d].push({ key: t.id, tarefa: t, titulo: t.tarefa, ini, fim })
      } else diaInteiro[d].push({ key: t.id, tarefa: t, titulo: t.tarefa })
    }
    if (quem === 'todos' || quem === 'nenhum') {
      for (const e of gcal) {
        const d = diaDe(e.inicio)
        if (ligados.has(e.id) || !(d in comHora)) continue
        if (e.diaInteiro || !temHora(e.inicio)) diaInteiro[d].push({ key: 'g' + e.id, ev: e, titulo: e.titulo })
        else {
          const ini = minDe(e.inicio)
          comHora[d].push({ key: 'g' + e.id, ev: e, titulo: e.titulo, ini, fim: diaDe(e.fim) === d && minDe(e.fim) > ini ? minDe(e.fim) : ini + 60 })
        }
      }
    }
    // Faixas para eventos sobrepostos
    for (const d of dias) {
      const evs = comHora[d].sort((a, b) => a.ini - b.ini || b.fim - a.fim)
      let grupo = [], fimGrupo = -1
      const fechar = () => { const n = Math.max(...grupo.map(x => x.faixa)) + 1; grupo.forEach(x => { x.faixas = n }) }
      for (const e of evs) {
        if (grupo.length && e.ini >= fimGrupo) { fechar(); grupo = []; fimGrupo = -1 }
        const usadas = new Set(grupo.filter(x => x.fim > e.ini).map(x => x.faixa))
        let fx = 0; while (usadas.has(fx)) fx++
        e.faixa = fx; grupo.push(e); fimGrupo = Math.max(fimGrupo, e.fim)
      }
      if (grupo.length) fechar()
    }
    const semHora = tarefas.filter(t => !t.inicio && !concluida(t) && passaFiltro(t))
    return { comHora, diaInteiro, semHora }
  }, [tarefas, todas, gcal, dias, quem, passaFiltro])

  // ── Arrastar na grelha ───────────────────────────────────────
  function posicao(e) {
    const r = grelha.current.getBoundingClientRect()
    const col = Math.min(6, Math.max(0, Math.floor((e.clientX - r.left) / (r.width / 7))))
    const bruto = HORA_INI * 60 + (e.clientY - r.top) / PX_MIN
    const min = Math.min(HORA_FIM * 60, Math.max(HORA_INI * 60, Math.round(bruto / SNAP) * SNAP))
    return { col, min }
  }
  function iniciar(e, tipo, item) {
    if (e.button !== 0) return
    e.preventDefault(); e.stopPropagation()
    const p = posicao(e)
    const d = { tipo, item, x: e.clientX, y: e.clientY, moveu: false, col0: p.col, min0: p.min, col: p.col, ini: item ? item.ini : p.min, fim: item ? item.fim : p.min + 60, desvio: item ? p.min - item.ini : 0 }
    dragRef.current = d; setDrag(d)
  }
  useEffect(() => {
    if (!drag) return
    function mover(e) {
      const d = dragRef.current; if (!d) return
      if (!d.moveu && Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) < 5) return
      const p = posicao(e)
      const n = { ...d, moveu: true }
      if (d.tipo === 'criar') { n.ini = Math.min(d.min0, p.min); n.fim = Math.max(d.min0, p.min); if (n.fim - n.ini < SNAP) n.fim = n.ini + SNAP }
      else if (d.tipo === 'esticar') { n.fim = Math.max(d.item.ini + SNAP, p.min) }
      else { const dur = d.item.fim - d.item.ini; n.col = p.col; n.ini = Math.min(HORA_FIM * 60 - dur, Math.max(HORA_INI * 60, p.min - d.desvio)); n.fim = n.ini + dur }
      dragRef.current = n; setDrag(n)
    }
    function largar() {
      const d = dragRef.current; dragRef.current = null; setDrag(null)
      if (!d) return
      const dia = dias[d.col]
      if (d.tipo === 'criar') {
        const ini = d.moveu ? d.ini : d.min0, fim = d.moveu ? d.fim : d.min0 + 60
        abrir({ inicial: { inicio: local(dia, ini), fim: local(dia, Math.min(fim, 24 * 60 - 1)) } })
      } else if (!d.moveu) {
        abrir({ tarefa: d.item.tarefa })
      } else {
        accao(() => guardar(d.item.tarefa, { inicio: local(dia, d.ini), fim: local(dia, d.fim), tempo_horas: '' }))
      }
    }
    window.addEventListener('mousemove', mover); window.addEventListener('mouseup', largar)
    return () => { window.removeEventListener('mousemove', mover); window.removeEventListener('mouseup', largar) }
  }, [!!drag]) // eslint-disable-line react-hooks/exhaustive-deps

  function largarSemHora(e, dia) {
    const id = e.dataTransfer.getData('text/tarefa'); if (!id) return
    e.preventDefault()
    const t = tarefas.find(x => x.id === id); if (!t) return
    const { min } = posicao(e)
    const dur = Math.max(30, Math.round((t.tempo_horas || 1) * 60))
    accao(() => guardar(t, { inicio: local(dia, min), fim: local(dia, Math.min(min + dur, 24 * 60 - 1)), tempo_horas: '' }))
  }

  const titulo = `${maisDias(seg, 0).toLocaleDateString('pt-PT', { day: 'numeric', month: 'short' })} — ${maisDias(seg, 6).toLocaleDateString('pt-PT', { day: 'numeric', month: 'short', year: 'numeric' })}`
  const estilo = ev => ({ top: (ev.ini - HORA_INI * 60) * PX_MIN, height: Math.max(18, (ev.fim - ev.ini) * PX_MIN - 2), left: `calc(${(ev.faixa / ev.faixas) * 100}% + 2px)`, width: `calc(${100 / ev.faixas}% - 4px)` })

  return (
    <div className="flex flex-col lg:flex-row gap-4">
      <div className="flex-1 min-w-0 bg-surface-raised rounded-xl border border-line">
        <div className="flex flex-wrap items-center gap-2 p-3 border-b border-line">
          <button onClick={() => setRef(d => maisDias(d, -7))} aria-label="Semana anterior" className="p-1.5 rounded-lg border border-line text-ink-muted hover:text-ink hover:bg-surface-muted transition-colors duration-fast"><ChevronLeft className="w-4 h-4" /></button>
          <button onClick={() => setRef(new Date())} className="px-3 py-1.5 text-xs font-medium rounded-lg border border-line text-ink hover:bg-surface-muted transition-colors duration-fast">Hoje</button>
          <button onClick={() => setRef(d => maisDias(d, 7))} aria-label="Semana seguinte" className="p-1.5 rounded-lg border border-line text-ink-muted hover:text-ink hover:bg-surface-muted transition-colors duration-fast"><ChevronRight className="w-4 h-4" /></button>
          <span className="text-sm font-semibold text-ink ml-1">{titulo}</span>
          <div className="ml-auto flex gap-1.5 flex-wrap">
            {[['todos', 'Todos'], ['João', 'João'], ['Alexandre', 'Alexandre'], ['nenhum', 'Por atribuir']].map(([k, l]) => (
              <button key={k} onClick={() => setQuem(k)}
                className={`px-2.5 py-1 text-xs font-medium rounded-lg border transition-colors duration-fast ${quem === k ? 'border-ink/30 bg-surface-muted text-ink' : 'border-line text-ink-muted hover:bg-surface-muted'}`}>{l}</button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <div className="min-w-[860px]">
            {/* Cabeçalho + dia inteiro */}
            <div className="flex border-b border-line">
              <div className="w-12 shrink-0" />
              {dias.map((d, i) => (
                <div key={d} className={`flex-1 min-w-0 px-1 py-1.5 border-l border-line  ${d === hoje ? 'bg-accent/[0.06]' : ''}`}>
                  <p className="text-center text-overline text-ink-muted uppercase">{DIAS[i]} <span className={`font-semibold text-sm num ${d === hoje ? 'text-accent-ink' : 'text-ink'}`}>{Number(d.slice(8))}</span></p>
                  {diaInteiro[d].map(ev => (
                    <button key={ev.key} onClick={() => abrir(ev.tarefa ? { tarefa: ev.tarefa } : { inicial: { tarefa: ev.titulo, inicio: ev.ev.inicio, fim: ev.ev.inicio, gcal_event_id: ev.ev.id } })}
                      className={`block w-full text-left truncate text-[10px] px-1.5 py-0.5 mt-0.5 rounded border-l-2 ${ev.tarefa ? corResponsavel(ev.tarefa.funcionario) : 'bg-surface-raised border-ink/40 text-ink border border-dashed'} ${ev.tarefa && concluida(ev.tarefa) ? 'opacity-50 line-through' : ''}`}>
                      {ev.titulo}
                    </button>
                  ))}
                </div>
              ))}
            </div>

            {/* Grelha de horas */}
            <div className="flex">
              <div className="w-12 shrink-0 relative" style={{ height: ALTURA }}>
                {Array.from({ length: HORA_FIM - HORA_INI }, (_, i) => (
                  <span key={i} className="absolute right-1.5 text-[10px] text-ink-muted -translate-y-1.5" style={{ top: i * 60 * PX_MIN }}>{p2(HORA_INI + i)}:00</span>
                ))}
              </div>
              <div ref={grelha} className="flex flex-1 relative select-none" style={{ height: ALTURA }}>
                {dias.map((d, ci) => (
                  <div key={d} onMouseDown={e => iniciar(e, 'criar')} onDragOver={e => e.preventDefault()} onDrop={e => largarSemHora(e, d)}
                    className={`flex-1 min-w-0 relative border-l border-line  cursor-crosshair ${d === hoje ? 'bg-accent/[0.04]' : ''}`}
                    style={{ backgroundImage: 'linear-gradient(to bottom, rgb(var(--line)) 1px, transparent 1px)', backgroundSize: `100% ${60 * PX_MIN}px` }}>
                    {comHora[d].map(ev => {
                      const aMover = drag?.moveu && drag.item?.key === ev.key
                      if (ev.ev) return (
                        <button key={ev.key} onMouseDown={e => e.stopPropagation()} style={estilo(ev)}
                          onClick={() => abrir({ inicial: { tarefa: ev.titulo, inicio: ev.ev.inicio.slice(0, 16), fim: (ev.ev.fim || '').slice(0, 16), gcal_event_id: ev.ev.id } })}
                          title="Evento do Google Calendar ainda não registado. Clica para atribuir quem fez."
                          className="absolute overflow-hidden text-left rounded-md border border-dashed border-ink/40 bg-surface-raised/90 text-ink px-1.5 py-0.5 text-[10px] leading-tight hover:bg-surface-muted transition-colors duration-fast">
                          <span className="num">{hhmm(ev.ini)}</span> {ev.titulo}
                        </button>
                      )
                      const t = ev.tarefa
                      return (
                        <div key={ev.key} onMouseDown={e => iniciar(e, 'mover', ev)} style={estilo(ev)}
                          className={`absolute overflow-hidden rounded-md border-l-4 px-1.5 py-0.5 text-[10px] leading-tight cursor-grab shadow-sm ${corResponsavel(t.funcionario)} ${concluida(t) ? 'opacity-50 line-through' : ''} ${aMover ? 'opacity-30' : ''}`}>
                          <span className="num">{hhmm(ev.ini)}</span> {ev.titulo}
                          {!t.funcionario && <span className="block text-[9px] text-ink-muted no-underline">Por atribuir</span>}
                          <span onMouseDown={e => iniciar(e, 'esticar', ev)} className="absolute bottom-0 left-0 right-0 h-1.5 cursor-ns-resize" />
                        </div>
                      )
                    })}
                    {drag?.moveu && drag.col === ci && (
                      <div className="absolute left-0.5 right-0.5 rounded-md border-2 border-accent bg-accent/15 text-ink num text-[10px] px-1.5 pointer-events-none z-10"
                        style={{ top: (drag.ini - HORA_INI * 60) * PX_MIN, height: Math.max(14, (drag.fim - drag.ini) * PX_MIN) }}>
                        {hhmm(drag.ini)} – {hhmm(drag.fim)}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
        <div className="flex flex-wrap gap-3 px-3 py-2 border-t border-line text-[11px] text-ink-muted">
          {[['bg-warning', 'João'], ['bg-ink/40', 'Alexandre'], ['bg-success', 'Ambos'], ['bg-ink/20', 'Por atribuir']].map(([c, l]) => (
            <span key={l} className="flex items-center gap-1"><span className={`w-2.5 h-2.5 rounded-sm ${c}`} />{l}</span>
          ))}
          <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded-sm border border-dashed border-ink/40" />Evento do Google por registar</span>
          <span className="ml-auto">Arrasta na grelha para criar. Arrasta um evento para mover; a margem inferior estica.</span>
        </div>
      </div>

      {/* Sem hora marcada */}
      <aside className="lg:w-72 shrink-0 bg-surface-raised rounded-xl border border-line p-3 self-start w-full">
        <h3 className="text-sm font-semibold text-ink flex items-center gap-1.5"><Inbox className="w-4 h-4 text-ink-muted" /> Sem hora marcada <span className="text-ink-muted font-normal">({semHora.length})</span></h3>
        <p className="text-[11px] text-ink-muted mt-0.5 mb-2">Arrasta para um dia da grelha para agendar.</p>
        <div className="flex flex-col gap-1.5 max-h-[640px] overflow-y-auto">
          {semHora.map(t => (
            <div key={t.id} draggable onDragStart={e => { e.dataTransfer.setData('text/tarefa', t.id); e.dataTransfer.effectAllowed = 'move' }}
              onClick={() => abrir({ tarefa: t })}
              className={`rounded-lg border-l-4 px-2 py-1.5 text-xs cursor-grab hover:shadow-sm ${corResponsavel(t.funcionario)}`}>
              <p className="leading-snug">{t.tarefa}</p>
              <p className="text-[10px] opacity-70 mt-0.5">{t.funcionario || 'Por atribuir'}{t.data_limite ? ` · até ${t.data_limite.slice(8, 10)}/${t.data_limite.slice(5, 7)}` : ''}{t.origem_tipo === 'whatsapp' ? ' · WhatsApp' : ''}</p>
            </div>
          ))}
          {!semHora.length && <p className="text-xs text-ink-muted/70 text-center py-6">Nada por agendar</p>}
        </div>
      </aside>
    </div>
  )
}

// ════════════════════════════════════════════════════════════════
// Por aprovar — tarefas criadas sozinhas, à espera de OK
// ════════════════════════════════════════════════════════════════
function origemDe(t) {
  const c = t.origem_campo || ''
  if (c === 'fase') return 'Mudança de fase'
  if (c === 'proximo_contacto') return 'Contacto marcado'
  if (c.startsWith('contacto:')) return 'Contacto feito'
  if (c === 'data_follow_up') return 'Follow-up do imóvel'
  if (t.gcal_event_id && !t.origem_tipo) return 'Cópia no Google Calendar'
  return 'Criada sozinha'
}
const normTitulo = s => String(s || '').toLowerCase().replace(/\s+/g, ' ').trim()

// Close Calls dos próximos dias, com D-2 / D-1 e o link Meet (SOP 2.3 / SOP 11).
function ProximasCloseCalls({ tarefas, abrir }) {
  const lista = tarefas.map(t => ({ t, e: estadoCloseCall(t) }))
    .filter(({ t, e }) => e && new Date(t.inicio) >= new Date(Date.now() - 3600000) && !concluida(t))
    .sort((a, b) => String(a.t.inicio).localeCompare(String(b.t.inicio)))
  if (!lista.length) return null
  return (
    <div className="mb-4">
      <h3 className="text-sm font-semibold text-ink mb-2">Close Calls <span className="text-ink-muted font-normal">({lista.length})</span></h3>
      <div className="flex flex-col gap-1.5">
        {lista.map(({ t, e }) => (
          <div key={t.id} className={`flex flex-wrap items-center gap-3 bg-surface-raised border rounded-lg px-3 py-2 ${e.alerta ? 'border-danger/40 ring-2 ring-danger/10' : 'border-line'}`}>
            <span className="text-sm num font-semibold text-ink w-24 shrink-0">{new Date(t.inicio).toLocaleString('pt-PT', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })}</span>
            <div className="flex-1 min-w-[200px] cursor-pointer" onClick={() => abrir({ tarefa: t })}>
              <p className="text-sm text-ink font-medium leading-tight">{t.tarefa}</p>
              <CloseCallBadges tarefa={t} className="mt-1" />
            </div>
            <BotaoMeet link={t.meet_link} />
          </div>
        ))}
      </div>
    </div>
  )
}

function PorAprovar({ lista: todas, agenda, aprovar, eliminarVarias, accao, abrir }) {
  // Rejeitar tem de ser rápido: a linha some logo (otimista) e o pedido segue
  // em fundo; se falhar, volta a aparecer. Seleção múltipla, por origem e
  // "Rejeitar duplicados" para limpar em lote.
  const [escondidas, setEscondidas] = useState(new Set())
  const [sel, setSel] = useState(new Set())
  const lista = todas.filter(t => !escondidas.has(t.id))
  // Possível duplicado: já há na Agenda uma tarefa aberta com o mesmo título,
  // ou da mesma pessoa/imóvel.
  const duplicadoDe = t => agenda.find(o => !concluida(o) && (normTitulo(o.tarefa) === normTitulo(t.tarefa)
    || (t.origem_tipo && o.origem_tipo === t.origem_tipo && o.origem_id === t.origem_id)))
  const duplicadas = lista.filter(t => duplicadoDe(t))
  const origens = [...lista.reduce((m, t) => m.set(origemDe(t), (m.get(origemDe(t)) || 0) + 1), new Map())]
  const quando = s => s ? new Date(s).toLocaleDateString('pt-PT', { day: '2-digit', month: '2-digit' }) + (temHora(s) ? ' ' + s.slice(11, 16) : '') : 'sem data'
  const alternar = id => setSel(p => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n })
  const selecionarTodas = () => setSel(sel.size === lista.length ? new Set() : new Set(lista.map(t => t.id)))
  const selecionarOrigem = o => setSel(new Set(lista.filter(t => origemDe(t) === o).map(t => t.id)))

  function rejeitar(alvo) {
    if (!alvo.length) return
    const ids = alvo.map(t => t.id)
    setEscondidas(p => new Set([...p, ...ids]))
    setSel(p => { const n = new Set(p); ids.forEach(i => n.delete(i)); return n })
    accao(async () => {
      try { await eliminarVarias(alvo) }
      finally { setEscondidas(p => { const n = new Set(p); ids.forEach(i => n.delete(i)); return n }) }
    })
  }
  async function aprovarTodas() {
    const prontas = lista.filter(t => !faltaNaTarefa(t))
    if (!prontas.length) return
    if (!(await confirmar(`Aprovar ${prontas.length} tarefa(s)?${prontas.length < lista.length ? ` ${lista.length - prontas.length} sem responsável ou data ficam para aprovar uma a uma.` : ''}`))) return
    accao(async () => { for (const t of prontas) await aprovar(t) })
  }
  async function rejeitarTodas() {
    if (!(await confirmar(`Rejeitar e apagar as ${lista.length} tarefa(s) por aprovar?`))) return
    rejeitar(lista)
  }
  async function rejeitarSelecionadas() {
    const alvo = lista.filter(t => sel.has(t.id))
    if (alvo.length > 1 && !(await confirmar(`Rejeitar e apagar ${alvo.length} tarefa(s) selecionada(s)?`))) return
    rejeitar(alvo)
  }
  async function rejeitarDuplicadas() {
    if (!(await confirmar(`Rejeitar e apagar ${duplicadas.length} possível(eis) duplicado(s)? As tarefas que já estão na Agenda ficam.`))) return
    rejeitar(duplicadas)
  }
  if (!lista.length) return null
  const botao = 'px-3 py-1 text-xs font-semibold rounded-lg border'
  return (
    <div className="rounded-xl border border-warning/40 bg-warning/5 p-3 sm:p-4">
      <div className="flex flex-wrap items-center gap-2 mb-2">
        <ShieldCheck className="w-4 h-4 text-ink-muted" />
        <h3 className="text-sm font-semibold text-ink">Por aprovar <span className="text-ink-muted font-normal">({lista.length})</span></h3>
        <span className="text-xs text-ink-muted">Criadas sozinhas pelo CRM. Só entram na Agenda e no Google Calendar depois de aprovadas.</span>
        <div className="ml-auto flex gap-2">
          <button onClick={aprovarTodas} className={`${botao} border-line text-ink bg-surface-raised hover:bg-surface-muted`}>Aprovar todas</button>
          <button onClick={rejeitarTodas} className={`${botao} border-danger/30 text-danger bg-danger/10 hover:bg-danger/15`}>Rejeitar todas</button>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2 mb-3">
        <label className="flex items-center gap-2 text-xs text-ink-muted cursor-pointer select-none">
          <input type="checkbox" checked={sel.size > 0 && sel.size === lista.length} onChange={selecionarTodas} className="rounded border-line" />
          {sel.size > 0 ? `${sel.size} selecionada(s)` : 'Selecionar todas'}
        </label>
        {sel.size > 0 ? (
          <>
            <button onClick={rejeitarSelecionadas} className={`${botao} border-danger/30 text-danger bg-danger/10 hover:bg-danger/15`}>Rejeitar {sel.size} selecionada(s)</button>
            <button onClick={() => setSel(new Set())} className="px-3 py-1 text-xs rounded-lg border border-line text-ink-muted hover:bg-surface-muted">Limpar seleção</button>
          </>
        ) : (
          <>
            {origens.length > 1 && origens.map(([o, n]) => (
              <button key={o} onClick={() => selecionarOrigem(o)} title={`Selecionar as tarefas com origem «${o}»`}
                className="px-2 py-0.5 text-[11px] rounded-full border border-line text-ink-muted bg-surface-raised hover:bg-surface-muted">{o} · {n}</button>
            ))}
            {duplicadas.length > 0 && (
              <button onClick={rejeitarDuplicadas} className={`${botao} border-danger/30 text-danger bg-danger/10 hover:bg-danger/15`}>Rejeitar {duplicadas.length} duplicado(s)</button>
            )}
          </>
        )}
      </div>
      <div className="flex flex-col gap-1.5">
        {lista.map(t => {
          const dup = duplicadoDe(t)
          return (
            <div key={t.id} className={`flex flex-wrap items-center gap-2 bg-surface-raised border rounded-lg px-3 py-2 ${sel.has(t.id) ? 'border-accent ring-1 ring-accent/30' : 'border-line'}`}>
              <input type="checkbox" checked={sel.has(t.id)} onChange={() => alternar(t.id)} className="w-4 h-4 rounded border-line shrink-0 cursor-pointer" />
              <div className="flex-1 min-w-[200px] cursor-pointer" onClick={() => abrir({ tarefa: t, aprovar: true })}>
                <p className="text-sm text-ink font-medium leading-tight">{t.tarefa}</p>
                <div className="flex flex-wrap gap-1 mt-1">
                  <span className="text-[10px] px-1.5 py-0.5 bg-surface-muted text-ink-muted rounded">{origemDe(t)}</span>
                  {t.categoria && <span className="text-[10px] px-1.5 py-0.5 bg-surface-muted text-ink rounded">{t.categoria}</span>}
                  <span className="text-[10px] num px-1.5 py-0.5 text-ink-muted">{quando(t.inicio || t.data_limite)}</span>
                  {dup && <span className="text-[10px] px-1.5 py-0.5 bg-danger/10 text-danger rounded">Possível duplicado de «{dup.tarefa}» ({quando(dup.inicio || dup.data_limite)})</span>}
                </div>
              </div>
              <button onClick={() => accao(() => aprovar(t))} className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded-lg border border-success/30 text-success bg-success/10 hover:bg-success/15"><Check className="w-3.5 h-3.5" />Aprovar</button>
              <button onClick={() => rejeitar([t])} title="Rejeitar e apagar" className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold rounded-lg border border-danger/30 text-danger bg-danger/10 hover:bg-danger/15"><X className="w-3.5 h-3.5" />Rejeitar</button>
            </div>
          )
        })}
      </div>
    </div>
  )
}

// ════════════════════════════════════════════════════════════════
// Tarefas (lista / quadro) — movido de Operações
// ════════════════════════════════════════════════════════════════
function TarefasTab({ tarefas, guardar, eliminar, eliminarVarias, accao, abrir }) {
  const [filtro, setFiltro] = useState('semana')
  const [func, setFunc] = useState('todos')
  const [reg, setReg] = useState('todas')
  const donos = useResponsaveisRegiao()  // dono de cada região (D10)
  const [vista, setVista] = useState('board')
  const [sel, setSel] = useState(new Set())
  const [arrastada, setArrastada] = useState(null)
  const [sobre, setSobre] = useState(null)

  const seg = segunda(new Date()), fimSem = maisDias(seg, 7)
  const destaSemana = t => { if (!t.inicio) return true; const d = new Date(t.inicio); return d >= seg && d < fimSem }
  // Atrasada = aberta com o prazo ultrapassado. O que está "A fazer" com a data
  // ainda por chegar não é atrasado nem pendente: está só marcado.
  const atrasadas = tarefas.filter(t => tarefaAtrasada(t))
  const semana = tarefas.filter(destaSemana)
  const arquivo = tarefas.filter(t => concluida(t) && !destaSemana(t))
  const base = filtro === 'semana' ? semana : filtro === 'atrasadas' ? atrasadas : arquivo
  const lista = base.filter(t => (func === 'todos' || (t.funcionario || '').includes(func)) && (reg === 'todas' || t.regiao === reg))

  const alternar = id => setSel(p => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n })
  const todas = () => setSel(sel.size === lista.length ? new Set() : new Set(lista.map(t => t.id)))
  const mudarEstado = (t, status) => accao(() => guardar(t, { status }))
  async function apagarVarias() {
    if (!sel.size || !(await confirmar(`Apagar ${sel.size} tarefa(s) (e os eventos no Google Calendar)?`))) return
    accao(async () => { await eliminarVarias(tarefas.filter(x => sel.has(x.id))); setSel(new Set()) })
  }
  async function apagarAtrasadas() {
    const alvo = lista.filter(t => tarefaAtrasada(t))
    if (!alvo.length || !(await confirmar(`Apagar as ${alvo.length} tarefa(s) atrasada(s) desta vista (e os eventos no Google Calendar)?`))) return
    accao(async () => { await eliminarVarias(alvo); setSel(new Set()) })
  }
  const data = s => s ? new Date(s).toLocaleDateString('pt-PT', { day: '2-digit', month: '2-digit' }) + (temHora(s) ? ' ' + s.slice(11, 16) : '') : '—'
  const chip = activo => `px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors duration-fast ${activo ? 'border-ink/30 bg-surface-muted text-ink' : 'border-line text-ink-muted hover:bg-surface-muted'}`
  const colunas = ['A fazer', 'Em andamento', 'Atrasada', 'Concluída']

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div className="flex gap-2 flex-wrap">
          {[['semana', `Esta semana (${semana.length})`], ['atrasadas', `Atrasadas (${atrasadas.length})`], ['arquivo', `Arquivo (${arquivo.length})`]].map(([k, l]) => (
            <button key={k} onClick={() => { setFiltro(k); setSel(new Set()) }} className={chip(filtro === k)}>{l}</button>
          ))}
        </div>
        <div className="flex gap-2 flex-wrap">
          {['todos', ...FUNCIONARIOS].map(f => (
            <button key={f} onClick={() => { setFunc(f); setSel(new Set()) }} className={chip(func === f)}>{f === 'todos' ? 'Todos' : f.split(' ')[0]}</button>
          ))}
          <button onClick={() => setVista(v => v === 'list' ? 'board' : 'list')} className={chip(false)}>{vista === 'list' ? 'Quadro' : 'Lista'}</button>
        </div>
      </div>
      <div className="flex gap-2 flex-wrap">
        {['todas', ...REGIOES].map(r => (
          <button key={r} onClick={() => { setReg(r); setSel(new Set()) }} className={chip(reg === r)}>{r === 'todas' ? 'Todas as regiões' : donos[r] ? `${r} · ${donos[r].split(' ')[0]}` : r}</button>
        ))}
      </div>
      <div className="flex items-center gap-3 px-4 py-2 bg-surface rounded-lg border border-line">
        <label className="flex items-center gap-2 cursor-pointer text-xs text-ink-muted">
          <input type="checkbox" checked={sel.size > 0 && sel.size === lista.length} onChange={todas} className="rounded border-line" />
          {sel.size > 0 ? `${sel.size} selecionada(s)` : 'Selecionar todas'}
        </label>
        {sel.size > 0 && <button onClick={apagarVarias} className="px-3 py-1 text-xs font-semibold rounded-lg border border-danger/30 text-danger bg-danger/10 hover:bg-danger/15">Apagar {sel.size} tarefa(s)</button>}
        {sel.size > 0 && <button onClick={() => setSel(new Set())} className="px-3 py-1 text-xs rounded-lg border border-line text-ink-muted hover:bg-surface-muted">Limpar seleção</button>}
        {sel.size === 0 && lista.some(t => tarefaAtrasada(t)) && (
          <button onClick={apagarAtrasadas} className="ml-auto px-3 py-1 text-xs font-semibold rounded-lg border border-danger/30 text-danger bg-danger/10 hover:bg-danger/15">
            Apagar as {lista.filter(t => tarefaAtrasada(t)).length} atrasada(s)
          </button>
        )}
      </div>

      {vista === 'board' && filtro === 'semana' ? (
        <div className={`grid grid-cols-1 gap-4 ${colunas.length === 4 ? 'md:grid-cols-4' : 'md:grid-cols-3'}`}>
          {colunas.map(status => {
            // Atrasada = aberta com o prazo ultrapassado; sai das colunas do estado.
            const col = lista.filter(t => status === 'Concluída' ? concluida(t)
              : status === 'Atrasada' ? tarefaAtrasada(t)
              : t.status === status && !tarefaAtrasada(t))
            return (
              <div key={status} className="flex flex-col">
                <div className="flex items-center justify-between px-3 py-2 rounded-t-xl bg-surface-muted text-ink border border-b-0 border-line">
                  <span className="flex items-center gap-1.5 text-ui font-semibold"><span className={`w-1.5 h-1.5 rounded-full ${STATUS_DOT[status]}`} aria-hidden="true" />{status}</span>
                  <span className="text-xs num text-ink-muted">{col.length} · {HRS(col.reduce((s, t) => s + (t.tempo_horas || 0), 0))}</span>
                </div>
                <div onDragOver={e => { e.preventDefault(); if (sobre !== status) setSobre(status) }}
                  onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget)) setSobre(null) }}
                  onDrop={() => { const t = tarefas.find(x => x.id === arrastada); setArrastada(null); setSobre(null); if (t && status !== 'Atrasada' && t.status !== status) mudarEstado(t, status) }}
                  className={`flex flex-col gap-1.5 p-2 bg-surface  rounded-b-xl min-h-[200px] border border-t-0 transition-colors duration-fast ${sobre === status ? 'border-accent bg-accent/5 ring-1 ring-accent/30' : 'border-line'}`}>
                  {col.map(t => (
                    <div key={t.id} draggable onDragStart={e => { setArrastada(t.id); e.dataTransfer.effectAllowed = 'move' }} onDragEnd={() => { setArrastada(null); setSobre(null) }}
                      className={`bg-surface-raised  rounded-lg p-3 shadow-sm border cursor-grab active:cursor-grabbing ${arrastada === t.id ? 'opacity-40' : ''} ${sel.has(t.id) ? 'border-accent bg-accent/5 ring-1 ring-accent/30' : 'border-line hover:border-ink/30'}`}>
                      <div className="flex items-start gap-2.5">
                        <input type="checkbox" checked={sel.has(t.id)} onChange={() => alternar(t.id)} className="mt-0.5 w-4 h-4 rounded border-line shrink-0 cursor-pointer" />
                        <div className="flex-1 min-w-0 cursor-pointer" onClick={() => abrir({ tarefa: t })}>
                          <p className="text-sm text-ink font-medium leading-tight">{t.tarefa}</p>
                          {t.categoria && <span className="text-[9px] px-1.5 py-0.5 bg-surface-muted text-ink rounded mt-1 inline-block">{t.categoria}</span>}
                          {t.regiao && <span className="text-[9px] px-1.5 py-0.5 bg-surface-muted text-ink-muted rounded mt-1 ml-1 inline-block">{t.regiao}</span>}
                          {t.origem_tipo === 'whatsapp' && <span className="text-[9px] px-1.5 py-0.5 bg-success/10 text-success rounded mt-1 ml-1 inline-block">WhatsApp</span>}
                          {ehCloseCall(t) && <div className="flex flex-wrap items-center gap-1 mt-1"><CloseCallBadges tarefa={t} /><BotaoMeet link={t.meet_link} compacto /></div>}
                          <div className="flex items-center justify-between mt-1.5">
                            <span className="text-[10px] text-ink-muted">{t.funcionario?.split(',')[0] || 'Por atribuir'}</span>
                            <div className="flex items-center gap-2">
                              {t.inicio && <span className="text-[10px] num text-ink-muted">{data(t.inicio)}</span>}
                              {t.tempo_horas > 0 && <span className="text-[10px] num font-bold text-ink">{HRS(t.tempo_horas)}</span>}
                            </div>
                          </div>
                        </div>
                        <button onClick={() => accao(() => eliminar(t))} className="text-ink-muted/70 hover:text-danger hover:bg-danger/10 rounded p-0.5 text-sm shrink-0" title="Apagar">x</button>
                      </div>
                    </div>
                  ))}
                  {!col.length && <p className="text-xs text-ink-muted/70 text-center py-8">Sem tarefas</p>}
                </div>
              </div>
            )
          })}
        </div>
      ) : (
        <div className="bg-surface-raised rounded-xl border border-line shadow-xs overflow-hidden">
          {filtro === 'arquivo' && <div className="px-4 py-3 bg-success/10 border-b border-success/30 text-xs text-success">Arquivo — tarefas concluídas de semanas anteriores.</div>}
          {filtro === 'atrasadas' && <div className="px-4 py-3 bg-danger/10 border-b border-danger/30 text-xs text-danger">Atrasadas — tarefas em aberto com a data já passada. O que está marcado para depois não aparece aqui.</div>}
          <ScrollableTable>
            <table className="min-w-[800px] w-full text-sm">
              <thead>
                <tr className="border-b border-line text-overline text-ink-muted uppercase bg-surface">
                  <th className="py-2.5 px-3 w-8"><input type="checkbox" onChange={todas} checked={sel.size > 0 && sel.size === lista.length} className="rounded border-line" /></th>
                  <th className="text-left py-2.5 px-3">Tarefa</th>
                  <th className="text-left py-2.5 px-3 w-32">Categoria</th>
                  <th className="text-left py-2.5 px-3 w-28">Estado</th>
                  <th className="text-left py-2.5 px-3 w-36">Quem</th>
                  <th className="text-left py-2.5 px-3 w-28">Início</th>
                  <th className="text-left py-2.5 px-3 w-28">Fim</th>
                  <th className="text-right py-2.5 px-3 w-16">Horas</th>
                  <th className="w-10" />
                </tr>
              </thead>
              <tbody>
                {lista.slice(0, 200).map(t => (
                  <tr key={t.id} className={`border-b border-line  hover:bg-surface  ${sel.has(t.id) ? 'bg-accent/5' : ''} ${concluida(t) ? 'opacity-60' : ''}`}>
                    <td className="py-2 px-3"><input type="checkbox" checked={sel.has(t.id)} onChange={() => alternar(t.id)} className="rounded border-line" /></td>
                    <td className="py-2 px-3 text-ink font-medium">
                      <span className={`cursor-pointer hover:underline ${concluida(t) ? 'line-through' : ''}`} onClick={() => abrir({ tarefa: t })}>{t.tarefa}</span>
                      {t.gcal_event_id && <ExternalLink className="inline w-3 h-3 ml-1 text-ink-muted" title="No Google Calendar" />}
                    </td>
                    <td className="py-2 px-3 text-xs">{t.categoria ? <span className="px-1.5 py-0.5 bg-surface-muted text-ink rounded">{t.categoria}</span> : <span className="text-ink-muted/70">—</span>}</td>
                    <td className="py-2 px-3">
                      <select value={estadoVisivel(t)} onChange={e => mudarEstado(t, e.target.value)} className={`px-2 py-0.5 rounded text-xs font-medium border-0 cursor-pointer ${STATUS_COLOR[estadoVisivel(t)] || 'bg-surface-muted'}`}>
                        {opcoesEstado(t.categoria).map(s => <option key={s} value={s}>{s}</option>)}
                      </select>
                    </td>
                    <td className="py-2 px-3 text-xs text-ink-muted">{t.funcionario || 'Por atribuir'}</td>
                    <td className="py-2 px-3 text-xs num text-ink-muted">{data(t.inicio)}</td>
                    <td className="py-2 px-3 text-xs num text-ink-muted">{data(t.fim)}</td>
                    <td className="py-2 px-3 text-right num text-xs font-bold text-ink">{t.tempo_horas > 0 ? HRS(t.tempo_horas) : '—'}</td>
                    <td className="py-2 px-3 text-right"><button onClick={() => accao(() => eliminar(t))} className="text-ink-muted/70 hover:text-danger text-sm">x</button></td>
                  </tr>
                ))}
                {!lista.length && <tr><td colSpan={9} className="py-8 text-center text-ink-muted text-xs">{filtro === 'atrasadas' ? 'Nenhuma tarefa atrasada.' : 'Sem tarefas. Usa "Nova tarefa" ou cria no Google Calendar.'}</td></tr>}
              </tbody>
            </table>
          </ScrollableTable>
          <div className="px-4 py-2 bg-surface border-t border-line flex justify-between text-xs text-ink-muted">
            <span>{lista.length} tarefa(s)</span>
            <span>Total: {HRS(lista.reduce((s, t) => s + (t.tempo_horas || 0), 0))}</span>
          </div>
        </div>
      )}
    </div>
  )
}
