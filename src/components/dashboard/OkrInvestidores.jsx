import { useEffect, useState } from 'react'
import { apiFetch } from '../../lib/api.js'
import { INVESTIDORES_TRIMESTRE } from '../../lib/metas2027.js'
import { investidoresFechados } from '../../lib/objetivos2027.js'
import { Bloco } from './_shared.jsx'

// OKR do PRC-3 (v1.6): investidores com capital confirmado no ano, pela data
// «Confirmado em». Porto e Coimbra juntos: a confirmação não guarda o negócio.
export function OkrInvestidores({ ano }) {
  const [raw, setRaw] = useState(null)
  const [erro, setErro] = useState(false)
  useEffect(() => {
    let vivo = true
    const ler = () => apiFetch('/api/comercial/objetivos').then(r => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(j => { if (vivo) { setRaw(j); setErro(false) } }).catch(() => { if (vivo) setErro(true) })
    ler()
    window.addEventListener('somnium:refresh', ler)
    return () => { vivo = false; window.removeEventListener('somnium:refresh', ler) }
  }, [])
  const q = raw?.capital ? investidoresFechados(raw.capital, ano) : null
  const meta = INVESTIDORES_TRIMESTRE.reduce((a, b) => a + b, 0)
  const total = q?.reduce((a, b) => a + b, 0)
  const linhas = [[`Investidores fechados em ${ano}`, total, meta], ...INVESTIDORES_TRIMESTRE.map((m, i) => [`${i + 1}.º trimestre`, q?.[i], m])]
  return (
    <Bloco titulo={`OKR: fechar ${meta} investidores em ${ano}`} nota="8 compradores de cedências e capital para 4 Flips · conta na data do capital confirmado · Porto e Coimbra juntos">
      {erro && <p className="text-sm text-danger">Não foi possível ler os investidores fechados.</p>}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-2 sm:gap-3">
        {linhas.map(([nome, v, m]) => (
          <div key={nome} className="rounded-xl border border-line bg-surface-raised p-4">
            <p className="text-caption text-ink-muted">{nome}</p>
            <p className="font-display text-xl font-medium num text-ink">{v ?? '—'} <span className="text-ui text-ink-muted">de {m}</span></p>
            <div className="h-1.5 rounded bg-surface-muted overflow-hidden mt-2"><div className="h-full bg-accent" style={{ width: `${Math.min(100, ((v || 0) / m) * 100)}%` }} /></div>
          </div>
        ))}
      </div>
    </Bloco>
  )
}
