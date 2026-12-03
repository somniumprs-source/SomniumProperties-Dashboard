// Contactos do dia: investidores com contacto marcado num dia escolhido, por hora.
// Clicar abre a ficha; o botão «Seguinte →» da ficha percorre a mesma fila
// (o dia viaja no URL em ?contactosDia=AAAA-MM-DD).
import { useQuery } from '@tanstack/react-query'
import { CalendarClock, ChevronLeft, ChevronRight, Play, X } from 'lucide-react'
import { apiFetchJson } from '../../lib/api.js'
import { Button } from '../ui/Button.jsx'

export const hojeLocal = () => {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}
const somaDias = (iso, n) => {
  const d = new Date(`${iso}T12:00:00`)
  d.setDate(d.getDate() + n)
  return d.toISOString().slice(0, 10)
}
const hora = (q) => {
  const s = String(q || '')
  if (s.length <= 10) return 'Dia todo'
  const d = new Date(s)
  return isNaN(d) ? '' : d.toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' })
}
const tipoCurto = (cat) => (/^cold/i.test(cat || '') ? 'Cold Call' : /^discovery/i.test(cat || '') ? 'Discovery' : /^follow/i.test(cat || '') ? 'Follow-up' : '')

export function ContactosDoDia({ dia, onDia, onAbrir, onFechar }) {
  const q = useQuery({
    queryKey: ['fila-contactos', dia],
    queryFn: () => apiFetchJson(`/api/crm/investidores-fila-contactos?dia=${dia}`),
    enabled: !!dia,
  })
  const lista = Array.isArray(q.data) ? q.data : []

  return (
    <div className="rounded-xl border border-line bg-surface-raised p-3 sm:p-4 space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <CalendarClock className="w-4 h-4 text-accent" />
        <span className="text-sm font-semibold text-ink">Contactos do dia</span>
        <div className="flex items-center gap-1 ml-1">
          <button type="button" onClick={() => onDia(somaDias(dia, -1))} className="p-1 rounded hover:bg-surface-muted" title="Dia anterior">
            <ChevronLeft className="w-4 h-4" />
          </button>
          <input type="date" value={dia} onChange={e => e.target.value && onDia(e.target.value)}
            className="h-8 px-2 rounded-lg border border-line bg-surface-raised text-xs text-ink" />
          <button type="button" onClick={() => onDia(somaDias(dia, 1))} className="p-1 rounded hover:bg-surface-muted" title="Dia seguinte">
            <ChevronRight className="w-4 h-4" />
          </button>
          {dia !== hojeLocal() && (
            <button type="button" onClick={() => onDia(hojeLocal())} className="text-xs px-2 py-1 rounded-lg bg-surface-muted text-ink-muted hover:bg-line">Hoje</button>
          )}
        </div>
        <span className="text-xs text-ink-muted">{q.isPending ? 'A carregar...' : `${lista.length} por fazer`}</span>
        <div className="ml-auto flex items-center gap-2">
          {lista.length > 0 && (
            <Button size="sm" icon={Play} onClick={() => onAbrir(lista[0].id)}>Começar</Button>
          )}
          <button type="button" onClick={onFechar} className="p-1 rounded hover:bg-surface-muted" title="Fechar">
            <X className="w-4 h-4 text-ink-muted" />
          </button>
        </div>
      </div>

      {!q.isPending && lista.length === 0 && (
        <p className="text-xs text-ink-muted">Sem contactos marcados com investidores neste dia.</p>
      )}
      {lista.length > 0 && (
        <ul className="divide-y divide-line">
          {lista.map(c => (
            <li key={c.id}>
              <button type="button" onClick={() => onAbrir(c.id)}
                className="w-full flex items-center gap-3 py-2 px-1 text-left hover:bg-surface-muted rounded-lg">
                <span className="w-14 shrink-0 text-xs font-medium text-accent">{hora(c.quando)}</span>
                <span className="flex-1 min-w-0 truncate text-sm text-ink">{c.nome || 'Sem nome'}</span>
                {tipoCurto(c.categoria) && <span className="text-[10px] uppercase tracking-wide text-ink-muted">{tipoCurto(c.categoria)}</span>}
                <ChevronRight className="w-4 h-4 text-ink-muted" />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
