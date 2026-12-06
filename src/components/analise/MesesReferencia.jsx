import { useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'

export const MESES_CURTOS = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez']

// Meses a que uma despesa respeita: lista "AAAA-MM" (JSON na BD, array ou vazio).
export function parseMeses(v) {
  if (!v) return []
  if (Array.isArray(v)) return v.filter(m => /^\d{4}-\d{2}$/.test(String(m)))
  try { return parseMeses(JSON.parse(v)) } catch { return [] }
}

export function rotuloMeses(meses) {
  return [...meses].sort().map(m => `${MESES_CURTOS[+m.slice(5, 7) - 1]}${m.slice(2, 4) !== String(new Date().getFullYear()).slice(2) ? ' ' + m.slice(2, 4) : ''}`).join(', ')
}

const EUR2 = v => new Intl.NumberFormat('pt-PT', { style: 'currency', currency: 'EUR' }).format(v || 0)

// Selector de meses (botões). Vazio = conta no mês da data.
export function MesesReferencia({ value, onChange, valor, dataBase }) {
  const sel = parseMeses(value)
  const [ano, setAno] = useState(() => +(sel[0]?.slice(0, 4) || String(dataBase || '').slice(0, 4) || new Date().getFullYear()))
  const toggle = m => {
    const next = sel.includes(m) ? sel.filter(x => x !== m) : [...sel, m].sort()
    onChange(next)
  }
  const porMes = sel.length ? (Number(valor) || 0) / sel.length : 0
  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs text-ink-muted font-semibold uppercase tracking-wide">Meses a que respeita</span>
        <div className="flex items-center gap-1 text-xs text-ink">
          <button type="button" onClick={() => setAno(a => a - 1)} className="p-1 rounded hover:bg-surface-muted" aria-label="Ano anterior"><ChevronLeft className="w-3.5 h-3.5" /></button>
          <span className="num font-semibold w-10 text-center">{ano}</span>
          <button type="button" onClick={() => setAno(a => a + 1)} className="p-1 rounded hover:bg-surface-muted" aria-label="Ano seguinte"><ChevronRight className="w-3.5 h-3.5" /></button>
        </div>
      </div>
      <div className="grid grid-cols-6 border border-line rounded-lg overflow-hidden max-w-md">
        {MESES_CURTOS.map((lbl, i) => {
          const m = `${ano}-${String(i + 1).padStart(2, '0')}`
          const on = sel.includes(m)
          return (
            <button type="button" key={m} onClick={() => toggle(m)}
              className={`py-1.5 text-xs border-r border-b border-line/60 transition-colors ${on ? 'bg-brand-dark text-white font-semibold' : 'text-ink-muted hover:bg-surface-muted'}`}>
              {lbl}
            </button>
          )
        })}
      </div>
      <p className="text-xs text-ink-muted mt-2">
        {sel.length
          ? <>Selecionados: <b className="text-ink">{rotuloMeses(sel)}</b>. Repartido: <b className="text-ink num">{EUR2(porMes)}</b> por mês.</>
          : 'Sem meses selecionados: conta no mês da data.'}
        {sel.length > 0 && <button type="button" onClick={() => onChange([])} className="ml-2 underline">Limpar</button>}
      </p>
    </div>
  )
}
