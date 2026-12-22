/**
 * Oportunidades — fila de candidatos a imóvel da pesquisa diária Idealista
 * (SOP 1 §5.2.1, cron-procura-imoveis). Aprovar cria o imóvel no CRM, pronto
 * para Cold Call em 24h; rejeitar descarta e não volta a aparecer.
 */
import { useEffect, useState } from 'react'
import { confirmar } from '../ui/ConfirmDialog.jsx'
import { ImageOff, MapPin, Home, Calendar, Ruler } from 'lucide-react'
import { apiFetch } from '../../lib/api.js'
import { useToast } from '../ui/Toast.jsx'
import { Modal } from '../ui/Modal.jsx'
import { QuickCheck } from '../analise/QuickCheck.jsx'
import { EUR } from '../../constants.js'

const PLACEHOLDER_TONES = [
  'from-brand-gold-300 to-brand-gold-600',
  'from-neutral-300 to-neutral-500',
  'from-neutral-400 to-neutral-700',
]

export function OportunidadesPanel({ regiao }) {
  const [data, setData] = useState([])
  const [loading, setLoading] = useState(true)
  const [rentAlvo, setRentAlvo] = useState(null) // candidato aberto no modal de rentabilidade
  const [sel, setSel] = useState(new Set())
  const [aRejeitar, setARejeitar] = useState(false)
  const toast = useToast()

  const load = async () => {
    setLoading(true)
    try {
      const r = await apiFetch('/api/crm/oportunidades?estado=pendente', { regiao })
      const d = await r.json()
      setData(d.data ?? [])
    } catch {
      toast('Não foi possível carregar as oportunidades', 'error')
    }
    setLoading(false)
  }

  useEffect(() => { load() }, [regiao]) // eslint-disable-line react-hooks/exhaustive-deps

  const aprovar = async (id) => {
    try {
      const r = await apiFetch(`/api/crm/oportunidades/${id}/aprovar`, { method: 'POST' })
      const d = await r.json()
      if (!r.ok) throw new Error(d.error || 'Falhou aprovar')
      setData(prev => prev.filter(c => c.id !== id))
      setRentAlvo(null)
      toast('Imóvel criado — pronto para Cold Call', 'success')
    } catch (e) { toast(e.message, 'error') }
  }

  // Rejeitar é rápido: sem pedir motivo, o cartão sai logo e o pedido segue em
  // fundo (volta se falhar). Em lote, 6 de cada vez, pela mesma rota.
  const pedirRejeicao = async (id) => {
    const r = await apiFetch(`/api/crm/oportunidades/${id}/rejeitar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ motivo: null }),
    })
    if (!r.ok && r.status !== 409) throw new Error('Falhou rejeitar')
  }

  const rejeitarVarias = async (ids) => {
    if (!ids.length) return
    const guardadas = data.filter(c => ids.includes(c.id))
    setData(prev => prev.filter(c => !ids.includes(c.id)))
    setSel(p => { const n = new Set(p); ids.forEach(i => n.delete(i)); return n })
    setRentAlvo(null)
    setARejeitar(true)
    const falhadas = []
    for (let i = 0; i < ids.length; i += 6) {
      const lote = ids.slice(i, i + 6)
      const res = await Promise.allSettled(lote.map(pedirRejeicao))
      res.forEach((x, k) => { if (x.status === 'rejected') falhadas.push(lote[k]) })
    }
    setARejeitar(false)
    if (falhadas.length) {
      setData(prev => [...guardadas.filter(c => falhadas.includes(c.id)), ...prev])
      toast(`${falhadas.length} de ${ids.length} não foram rejeitadas. Tenta de novo.`, 'error')
    } else {
      toast(ids.length === 1 ? 'Oportunidade rejeitada' : `${ids.length} oportunidades rejeitadas`, 'success')
    }
    if (!falhadas.length && data.length - ids.length <= 0) load()
  }

  const rejeitar = (id) => rejeitarVarias([id])
  const alternar = id => setSel(p => { const n = new Set(p); n.has(id) ? n.delete(id) : n.add(id); return n })
  const todasSel = data.length > 0 && sel.size === data.length
  const selecionarTodas = () => setSel(todasSel ? new Set() : new Set(data.map(c => c.id)))
  const rejeitarSelecionadas = async () => {
    const ids = data.filter(c => sel.has(c.id)).map(c => c.id)
    if (ids.length > 1 && !(await confirmar(`Rejeitar ${ids.length} oportunidade(s)? Não voltam a aparecer.`))) return
    rejeitarVarias(ids)
  }
  const rejeitarSemSinal = async () => {
    const ids = data.filter(semSinal).map(c => c.id)
    if (!(await confirmar(`Rejeitar as ${ids.length} oportunidade(s) sem sinal de equity? Não voltam a aparecer.`))) return
    rejeitarVarias(ids)
  }

  if (loading) return <div className="text-center text-sm text-ink-muted py-12">A carregar oportunidades...</div>

  if (data.length === 0) {
    return (
      <div className="text-center text-sm text-ink-muted py-16">
        Sem candidatos pendentes. A pesquisa diária corre às 7h — volta amanhã ou aprova/rejeita os que já tens.
      </div>
    )
  }

  const nSemSinal = data.filter(semSinal).length
  const botao = 'px-3 py-1 text-xs font-semibold rounded-lg border'
  return (
    <>
      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-2 mb-3 py-2 bg-surface/95 backdrop-blur">
        <label className="flex items-center gap-2 text-xs text-ink-muted cursor-pointer select-none">
          <input type="checkbox" checked={todasSel} onChange={selecionarTodas} className="w-4 h-4 rounded border-line" />
          {sel.size > 0 ? `${sel.size} de ${data.length} selecionada(s)` : `Selecionar todas (${data.length})`}
        </label>
        {sel.size > 0 ? (
          <>
            <button onClick={rejeitarSelecionadas} disabled={aRejeitar} className={`${botao} border-danger/30 text-danger bg-danger/10 hover:bg-danger/15 disabled:opacity-50`}>Rejeitar {sel.size} selecionada(s)</button>
            <button onClick={() => setSel(new Set())} className="px-3 py-1 text-xs rounded-lg border border-line text-ink-muted hover:bg-surface-muted">Limpar seleção</button>
          </>
        ) : nSemSinal > 0 && (
          <button onClick={rejeitarSemSinal} disabled={aRejeitar} className={`${botao} border-danger/30 text-danger bg-danger/10 hover:bg-danger/15 disabled:opacity-50`}>Rejeitar {nSemSinal} sem sinal de equity</button>
        )}
        {aRejeitar && <span className="text-xs text-ink-muted">A rejeitar…</span>}
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {data.map((c, i) => (
          <OportunidadeCard key={c.id} candidato={c} tone={PLACEHOLDER_TONES[i % PLACEHOLDER_TONES.length]}
            selecionada={sel.has(c.id)} onSelecionar={() => alternar(c.id)}
            onOpen={() => setRentAlvo(c)} onAprovar={() => aprovar(c.id)} onRejeitar={() => rejeitar(c.id)} />
        ))}
      </div>

      <Modal open={!!rentAlvo} onClose={() => setRentAlvo(null)}
        title={rentAlvo?.morada || rentAlvo?.tipologia} subtitle={rentAlvo?.concelho} size="lg">
        {rentAlvo && (
          <div className="space-y-5">
            <p className="text-xs text-ink-muted -mt-2">
              Obra e VVR não vêm do anúncio — são uma estimativa inicial (área × referência da zona), editável abaixo.
              Triagem rápida; a Análise completa só se faz depois de aprovado.
            </p>
            <QuickCheck analise={estimativaAnalise(rentAlvo)} />
            <div className="flex gap-2 pt-2 border-t border-line ">
              <button onClick={() => rejeitar(rentAlvo.id)}
                className="flex-1 py-2 text-sm rounded-lg border border-line  text-ink-muted hover:border-red-400 hover:text-danger transition-colors">
                Rejeitar
              </button>
              <button onClick={() => aprovar(rentAlvo.id)}
                className="flex-1 py-2 text-sm rounded-lg bg-brand-gold text-brand-dark font-semibold hover:brightness-105 transition-[background-color,border-color,color,box-shadow,opacity,transform]">
                Aprovar imóvel
              </button>
            </div>
          </div>
        )}
      </Modal>
    </>
  )
}

const semSinal = c => !c.sinal_equity_ano && !c.sinal_equity_preco_m2 && !c.sinal_obras

function estimativaAnalise(c) {
  const area = Number(c.area) || 0
  const compra = Number(c.preco) || 0
  const obra = Math.round(area * (c.sinal_obras ? 400 : 120))
  const refM2 = Number(c.preco_m2_referencia_usado) || null
  const vvr = refM2 && area ? Math.round(area * refM2) : compra
  return { compra, obra, vvr, meses: 6 }
}

function OportunidadeCard({ candidato: c, tone, selecionada, onSelecionar, onOpen, onAprovar, onRejeitar }) {
  return (
    <div className={`rounded-2xl border ${selecionada ? 'border-accent ring-2 ring-accent/30' : 'border-line'} bg-surface-raised  shadow-sm hover:shadow-lg hover:-translate-y-0.5 transition-[background-color,border-color,color,box-shadow,opacity,transform] cursor-pointer overflow-hidden flex flex-col`}
      onClick={onOpen}>
      <div className={`relative h-36 bg-gradient-to-br ${tone} flex items-center justify-center`}>
        <input type="checkbox" checked={selecionada} onChange={onSelecionar} onClick={e => e.stopPropagation()}
          title="Selecionar" className="absolute top-2.5 left-2.5 w-5 h-5 rounded border-white/70 cursor-pointer" />
        <ImageOff className="w-8 h-8 text-white/60" />
        <span className="absolute top-2.5 right-2.5 text-[10.5px] font-semibold text-white bg-black/40 backdrop-blur px-2.5 py-1 rounded-full">
          {c.concelho}
        </span>
        <span className="absolute left-3 bottom-2.5 text-lg font-extrabold text-white drop-shadow num">
          {EUR(c.preco)}
        </span>
      </div>

      <div className="p-4 flex flex-col gap-2.5 flex-1">
        <div>
          <p className="text-sm font-bold text-ink  line-clamp-1">
            {c.tipologia}{c.morada ? ` — ${c.morada}` : ''}
          </p>
          <p className="text-xs text-ink-muted flex items-center gap-1 mt-0.5">
            <MapPin className="w-3 h-3" /> {c.freguesia || c.concelho}
          </p>
        </div>

        <div className="grid grid-cols-3 gap-2 py-2 border-y border-line  text-center">
          <Stat icon={Ruler} label="€/m²" value={c.preco_m2 ? Math.round(c.preco_m2) : '—'} />
          <Stat icon={Home} label="Área" value={c.area ? `${Math.round(c.area)} m²` : '—'} />
          <Stat icon={Calendar} label="Ano" value={c.ano_construcao || '—'} />
        </div>

        <div className="flex flex-wrap gap-1.5">
          {c.sinal_equity_ano && <Badge tone="green">Construção &lt; 2000</Badge>}
          {c.sinal_equity_preco_m2 && <Badge tone="green">€/m² abaixo da média</Badge>}
          {c.sinal_obras && <Badge tone="amber">Necessita obras</Badge>}
          {!c.sinal_equity_ano && !c.sinal_equity_preco_m2 && !c.sinal_obras && <Badge tone="gray">Sem sinal de equity</Badge>}
        </div>

        <p className="text-[11px] font-semibold text-brand-gold-600">Ver rentabilidade estimada →</p>

        <div className="flex gap-2 mt-auto pt-1" onClick={e => e.stopPropagation()}>
          <button onClick={onRejeitar}
            className="flex-1 py-2 text-xs font-semibold rounded-lg border border-line  text-ink-muted hover:border-red-400 hover:text-danger transition-colors">
            Rejeitar
          </button>
          <button onClick={onAprovar}
            className="flex-1 py-2 text-xs font-semibold rounded-lg bg-brand-gold text-brand-dark shadow-gold hover:brightness-105 transition-[background-color,border-color,color,box-shadow,opacity,transform]">
            Aprovar
          </button>
        </div>
      </div>
    </div>
  )
}

function Stat({ icon: Icon, label, value }) {
  return (
    <div className="flex flex-col items-center gap-0.5">
      <span className="text-[9px] uppercase tracking-wide text-ink-muted font-semibold flex items-center gap-1">
        <Icon className="w-2.5 h-2.5" /> {label}
      </span>
      <span className="text-xs font-bold num text-ink ">{value}</span>
    </div>
  )
}

const BADGE_TONE = {
  green: 'bg-success/10 text-success',
  amber: 'bg-warning/10 text-warning',
  gray: 'bg-surface-muted text-ink-muted',
}
function Badge({ tone, children }) {
  return <span className={`text-[10.5px] font-semibold px-2 py-0.5 rounded-md ${BADGE_TONE[tone]}`}>{children}</span>
}
