import { useEffect, useMemo, useState } from 'react'
import { apiFetch } from '../../lib/api.js'
import { INVESTIDORES_ANO, INVESTIDORES_TRIMESTRE } from '../../lib/metas2027.js'
import { investidoresFechados } from '../../lib/objetivos2027.js'
import { GraficoAcumulado, Painel, Progresso, Trimestres, estado } from './ObjetivosDashboard.jsx'

const soma = (lista, fim) => lista.reduce((s, v, k) => s + (k <= fim ? v : 0), 0)

// OKR do PRC-3 (v1.6), com o mesmo desenho do PRC-1: investidores com capital
// confirmado no ano, pela data «Confirmado em». Porto e Coimbra juntos.
export function OkrInvestidores({ ano, tipo, periodo: P, onTrimestre }) {
  const [raw, setRaw] = useState(null)
  const [erro, setErro] = useState(false)
  useEffect(() => {
    let vivo = true
    const ler = () => apiFetch('/api/comercial/objetivos').then(r => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(j => { if (!Array.isArray(j.capital)) throw new Error('sem capital'); if (vivo) { setRaw(j); setErro(false) } }).catch(() => { if (vivo) setErro(true) })
    ler()
    window.addEventListener('somnium:refresh', ler)
    return () => { vivo = false; window.removeEventListener('somnium:refresh', ler) }
  }, [])
  const m = useMemo(() => (raw ? investidoresFechados(raw.capital, ano) : null), [raw, ano])
  if (erro && !m) return <p className="rounded-lg border border-danger/40 bg-danger/10 px-4 py-2 text-sm text-ink">Não foi possível ler os investidores fechados.</p>
  if (!m) return <p className="text-sm text-ink-muted">A carregar os objetivos…</p>

  const total = INVESTIDORES_ANO.ced + INVESTIDORES_ANO.flip, fim = P.ks[P.ks.length - 1]
  const meta = m.meta.map((_, k) => soma(m.meta, k))
  const real = Array.from({ length: m.W }, (_, k) => soma(m.S.total, k))
  const metaFim = m.metaAte(fim), ambos = soma(m.S.ambos, fim)
  const linha = (nome, v, t) => (
    <div key={nome} className="mb-2.5">
      <div className="flex justify-between text-ui"><span className="text-ink">{nome}</span><b className="num">{t ? `${v} / ${t}` : v}</b></div>
      {t && <Progresso r={v / t} cor="bg-accent" />}
    </div>
  )
  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
      <GraficoAcumulado className="lg:col-span-2" titulo={`Investidores fechados em ${ano}`} nota="Porto e Coimbra · com capital confirmado · acumulado por semana"
        rotulo="Investidores fechados acumulados contra a meta" m={m} meta={meta} real={real} total={total}
        s={m.W ? estado(metaFim ? soma(m.S.total, fim) / metaFim : null) : 'na'} hoje={soma(m.S.total, m.W - 1)} metaHoje={m.metaAte(m.W - 1)} />
      <Painel titulo="Divisão do objetivo" nota="Realizado e meta do ano, pelo tipo de investidor">
        {linha('Total', soma(m.S.total, fim), total)}
        {linha('Compradores de cedências (ativos)', soma(m.S.ced, fim), INVESTIDORES_ANO.ced)}
        {linha('Capital para Flips (passivos)', soma(m.S.flip, fim), INVESTIDORES_ANO.flip)}
        {ambos > 0 && linha('Ativos e passivos, por atribuir', ambos)}
        <Trimestres titulo="Investidores por trimestre" nomes={['investidor previsto', 'investidores previstos']} plano={INVESTIDORES_TRIMESTRE}
          realizado={[0, 1, 2, 3].map(q => { const ks = m.wk.map((w, k) => k).filter(k => m.wk[k].q === q && k < m.W); return ks.length ? ks.reduce((s, k) => s + m.S.total[k], 0) : null })}
          atual={m.W ? m.wk[m.W - 1].q : 0} completo={m.W >= m.NW} comecou={m.W > 0}
          selecionado={tipo === 'trimestre' ? m.wk[P.ks[0]].q : null} onTrimestre={onTrimestre} />
      </Painel>
    </div>
  )
}
