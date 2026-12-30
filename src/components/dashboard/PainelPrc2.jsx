/**
 * Dashboard > Comercial > Investidores, pelas métricas do PRC-2 v1.6.
 * Layout editorial (30/12/2026): quatro números de resultado, pequenos
 * múltiplos semanais com a linha da meta e uma linha de disciplina no fim.
 * Cor só para o que está fora da meta. Capital disponível = capital
 * confirmado com data. Dados: GET /api/crm/painel-prc2.
 */
import { useEffect, useState } from 'react'
import { AlertCircle, Loader2 } from 'lucide-react'
import { apiFetch } from '../../lib/api.js'

const NEG = '#a8432f'
const GOLD = '#C9A84C'
const fmtSemana = (s) => { const [, m, d] = String(s).split('-'); return `${d}/${m}` }
const eur = (v) => `${Math.round(v || 0).toLocaleString('pt-PT')} €`

function Numero({ titulo, valor, unidade, comentario, negativo }) {
  return (
    <div className="pt-3 pb-3 pr-5 lg:border-r border-line last:border-0">
      <p className="text-xs text-ink-muted">{titulo}</p>
      <p className="text-[26px] leading-none font-light tracking-tight text-ink num mt-1.5 mb-1">
        {valor}{unidade && <span className="text-sm font-normal text-ink-muted">{unidade}</span>}
      </p>
      <p className="text-[11px] text-ink-muted num" style={{ color: negativo ? NEG : undefined }}>{comentario}</p>
    </div>
  )
}

// Linha semanal com a meta a tracejado dourado; o último ponto fica a vermelho se falhar a meta.
function Multiplo({ titulo, legenda, semanas, campo, meta }) {
  const v = semanas.map(s => s[campo] ?? 0)
  const W = 360, H = 56, TOPO = 12
  const max = Math.max(meta * 1.5, ...v.map(x => Math.min(x, meta * 2)))
  const y = (x) => H - Math.min(x, max) / max * (H - TOPO)
  const X = (i) => 6 + i * (W - 12) / Math.max(1, v.length - 1)
  const pontos = v.map((x, i) => `${X(i)},${y(x)}`).join(' ')
  const ult = v.length - 1
  return (
    <div>
      <h5 className="text-xs font-medium text-ink">{titulo}</h5>
      <p className="text-[10px] text-ink-muted">{legenda}</p>
      <svg viewBox={`0 0 ${W} ${H + 18}`} className="w-full mt-1" role="img" aria-label={`${titulo}: ${v.join(', ')}; meta ${meta}`}>
        <line x1="0" x2={W} y1={H} y2={H} stroke="currentColor" className="text-line" />
        <line x1="0" x2={W} y1={y(meta)} y2={y(meta)} stroke={GOLD} strokeWidth="1.2" strokeDasharray="4 3" />
        <text x={W} y={y(meta) - 5} textAnchor="end" fontSize="8" fill="#9a7f2e">meta {meta}</text>
        <polygon points={`${X(0)},${H} ${pontos} ${X(ult)},${H}`} fill="currentColor" fillOpacity="0.05" className="text-ink" />
        <polyline points={pontos} fill="none" stroke="currentColor" strokeWidth="1.3" className="text-ink" />
        {v.map((x, i) => (
          <g key={i}>
            <circle cx={X(i)} cy={y(x)} r={i === ult ? 2.6 : 0} fill={i === ult && x < meta ? NEG : 'currentColor'} className="text-ink">
              <title>{`${fmtSemana(semanas[i].semana)}: ${x}`}</title>
            </circle>
            <text x={X(i)} y={H + 14} textAnchor="middle" fontSize="7.5" fill="currentColor" className="text-ink-muted">{fmtSemana(semanas[i].semana)}</text>
          </g>
        ))}
      </svg>
    </div>
  )
}

export function PainelPrc2() {
  const [d, setD] = useState(null)
  const [erro, setErro] = useState(null)
  useEffect(() => {
    apiFetch('/api/crm/painel-prc2').then(r => r.json())
      .then(j => { if (j.error) throw new Error(j.error); setD(j) })
      .catch(e => setErro(e.message))
  }, [])

  if (erro) return <p className="text-sm text-danger flex items-center gap-1.5"><AlertCircle className="w-4 h-4" />{erro}</p>
  if (!d) return <div className="py-10 text-center text-ink-muted"><Loader2 className="w-5 h-5 animate-spin inline" /></div>

  const m = d.metas
  const semanas = d.semanal.slice(-7)

  // Fechados: compara com o acumulado do plano até ao trimestre actual.
  const tri = Math.floor((Number(d.hoje.slice(5, 7)) - 1) / 3)
  const esperado = m.trimestres.slice(0, tri + 1).reduce((s, x) => s + x, 0)
  const faltam = esperado - d.fechados.total

  const cob = d.cobertura
  const emCurso = d.negocios.filter(n => n.em_curso)
  const menor = emCurso.length ? emCurso.reduce((a, n) => (n.matching < a.matching ? n : a)) : null
  const lento = d.negocios.length ? d.negocios.reduce((a, n) => (n.dias_uteis > a.dias_uteis ? n : a)) : null
  const desde = lento ? lento.proposta_aceite.split('-').reverse().slice(0, 2).join('/') : ''

  const ultimas4 = semanas.slice(-4).reduce((a, s) => ({ e: a.e + s.links, r: a.r + s.links_resposta }), { e: 0, r: 0 })
  const importacao = semanas.some(s => s.novos >= m.novos_semana * 4)
  const di = d.disciplina

  return (
    <section className="rounded-xl border border-line bg-surface-raised px-5 py-4">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 border-t border-ink">
        <Numero titulo={`Investidores fechados ${d.ano}`} valor={d.fechados.total} unidade={` / ${m.fechados_ano}`}
          negativo={faltam > 0}
          comentario={faltam > 0 ? `${faltam} abaixo do plano até ao T${tri + 1}` : `Em linha com o plano até ao T${tri + 1}`} />
        <Numero titulo="Cobertura de capital" valor={cob.pct ?? '—'} unidade={cob.pct != null ? '%' : ''}
          negativo={cob.pct != null && cob.pct < m.cobertura_pct}
          comentario={cob.pct != null ? `${eur(cob.disponivel)} para ${eur(cob.necessario)} necessários` : 'Sem negócios em curso'} />
        <Numero titulo="Investidores por negócio" valor={menor ? menor.matching : '—'} unidade={` / ${m.investidores_negocio}`}
          negativo={menor && menor.matching < m.investidores_negocio}
          comentario={menor ? (emCurso.length > 1 ? `Mínimo: ${menor.nome}` : menor.nome) : 'Sem negócios em curso'} />
        <Numero titulo="Dias úteis até confirmado" valor={lento ? lento.dias_uteis : '—'} unidade={` / ${m.dias_uteis_confirmado}`}
          negativo={lento && lento.dias_uteis > m.dias_uteis_confirmado}
          comentario={!lento ? 'Sem negócios'
            : lento.dias_uteis > m.dias_uteis_confirmado
              ? `${lento.dias_uteis - m.dias_uteis_confirmado} dias acima${lento.em_curso ? `, em curso desde ${desde}` : ''}`
              : `Dentro do prazo${lento.em_curso ? `, em curso desde ${desde}` : ''}`} />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-8 mt-4">
        <Multiplo titulo="Contactos com sucesso" legenda={`por semana · meta ${m.contactos_semana}`} semanas={semanas} campo="contactos" meta={m.contactos_semana} />
        <Multiplo titulo="Novos investidores" legenda={`por semana · meta ${m.novos_semana}${importacao ? ' · picos incluem importações' : ''}`} semanas={semanas} campo="novos" meta={m.novos_semana} />
        <Multiplo titulo="Links landing enviados" legenda={`por semana · meta ${m.links_semana} · ${ultimas4.r} respostas em ${ultimas4.e} (4 semanas)`} semanas={semanas} campo="links" meta={m.links_semana} />
      </div>

      <div className="mt-3 pt-2.5 border-t border-line flex flex-wrap gap-x-8 gap-y-1 text-[11px] text-ink-muted">
        <span><b className="font-semibold num" style={{ color: di.sem_passo ? NEG : undefined }}>{di.sem_passo}</b> de {di.follow_total} investidores em Follow Up sem próximo passo</span>
        <span><b className="font-semibold num" style={{ color: di.capital_sem_data ? NEG : undefined }}>{di.capital_sem_data}</b> confirmações de capital sem data, fora do disponível</span>
      </div>
    </section>
  )
}
