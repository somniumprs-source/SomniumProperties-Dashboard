// Filtro do topo do Dashboard: ano, tipo de período e navegação entre
// períodos. Vale para todos os separadores; a cidade escolhe-se no cabeçalho.
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { Tabs } from '../ui/Tabs.jsx'

export const TIPOS_PERIODO = [
  { key: 'semana', label: 'Semana' }, { key: 'mes', label: 'Mês' }, { key: 'trimestre', label: 'Trimestre' },
  { key: 'semestre', label: 'Semestre' }, { key: 'ano', label: 'Ano' },
]

const botao = 'w-9 h-9 rounded-lg border border-line bg-surface-raised inline-flex items-center justify-center disabled:opacity-35 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent'

export function FiltroPeriodo({ anos, ano, onAno, tipo, onTipo, periodo, temAnterior, temSeguinte, onAnterior, onSeguinte }) {
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line bg-surface-raised px-3 py-2.5">
      {anos.length > 1 && <Tabs variant="segmented" size="sm" items={anos} value={ano} onChange={onAno} />}
      <Tabs variant="segmented" size="sm" items={TIPOS_PERIODO} value={tipo} onChange={onTipo} className="max-w-full overflow-x-auto" />
      {periodo && (
        <div className="flex items-center gap-2 ml-auto">
          <button type="button" aria-label="Período anterior" disabled={!temAnterior} onClick={onAnterior} className={botao}><ChevronLeft className="w-4 h-4" /></button>
          <div className="min-w-[170px] text-center leading-tight">
            <p className="text-ui font-semibold text-ink">{periodo.lab}</p>
            <p className="text-caption text-ink-muted">{periodo.sub}</p>
          </div>
          <button type="button" aria-label="Período seguinte" disabled={!temSeguinte} onClick={onSeguinte} className={botao}><ChevronRight className="w-4 h-4" /></button>
        </div>
      )}
    </div>
  )
}
