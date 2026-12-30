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
import { Painel, Progresso } from './ObjetivosDashboard.jsx'

const NEG = '#a8432f'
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
// Mesmo desenho do GraficoAcumulado (Objetivos): grelha de fundo, meta a
// tracejado cinzento, realizado em linha e área douradas, eixo e legenda em HTML.
function Multiplo({ titulo, legenda, semanas, campo, meta }) {
  const v = semanas.map(s => s[campo] ?? 0)
  const n = v.length
  const mx = Math.max(meta * 1.5, ...v.map(x => Math.min(x, meta * 2.5)), 1) * 1.08
  const xy = (k, x) => `${((k + 0.5) / n) * 100},${100 - (Math.min(x, mx) / mx) * 100}`
  return (
    <div>
      <h5 className="text-sm font-semibold text-ink">{titulo}</h5>
      <p className="text-caption text-ink-muted">{legenda}</p>
      <div className="relative h-36 mt-3">
        <div className="absolute inset-0" style={{ background: 'repeating-linear-gradient(to top, rgb(var(--line)) 0 1px, transparent 1px 25%)' }} />
        <svg className="absolute inset-0 w-full h-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none" role="img" aria-label={`${titulo}: ${v.join(', ')}; meta ${meta}`}>
          <polyline fill="none" stroke="rgb(var(--ink-muted))" strokeWidth="1.5" strokeDasharray="5 4" vectorEffect="non-scaling-stroke" points={`${xy(0, meta)} ${xy(n - 1, meta)}`} />
          {n > 0 && <polygon fill="rgb(var(--accent) / 0.18)" points={`${xy(0, 0)} ${v.map((x, k) => xy(k, x)).join(' ')} ${xy(n - 1, 0)}`} />}
          <polyline fill="none" stroke="rgb(var(--accent))" strokeWidth="3" vectorEffect="non-scaling-stroke" points={v.map((x, k) => xy(k, x)).join(' ')} />
        </svg>
      </div>
      <div className="flex text-caption text-ink-muted mt-1">{semanas.map((s, k) => <span key={s.semana} className="flex-1 text-center num" title={`${v[k]}`}>{fmtSemana(s.semana)}</span>)}</div>
      <div className="flex gap-4 text-caption text-ink-muted mt-2">
        <span className="inline-flex items-center gap-1.5"><span className="w-3.5 h-0.5 bg-accent" />Realizado</span>
        <span className="inline-flex items-center gap-1.5"><span className="w-3.5 border-t-2 border-dashed border-ink-muted" />Meta {meta}</span>
      </div>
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

  return (<>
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
    {d.outras && <OutrasMetricas o={d.outras} di={di} />}
  </>)
}

// Restantes métricas do PRC-3 (Captação de Investidores), no estilo da
// "Divisão do objetivo": nome, realizado / meta e barra fina.
const pct = (a, b) => (b > 0 ? Math.round(a / b * 100) : null)
const eur0 = (v) => `${Math.round(v || 0).toLocaleString('pt-PT')} €`

function Linha({ nome, valor, r, nota }) {
  return (
    <div className="mb-2.5">
      <div className="flex justify-between gap-3 text-ui">
        <span className="text-ink">{nome}{nota && <span className="text-caption text-ink-muted"> · {nota}</span>}</span>
        <b className="num whitespace-nowrap">{valor}</b>
      </div>
      {r !== undefined && <Progresso r={r ?? 0} cor="bg-accent" />}
    </div>
  )
}
// Taxa medida pela análise do áudio (investidor_gravacoes.analise.conformidade).
function Taxa({ nome, ok, n, meta, rotulo = "gravações", vazio }) {
  if (!n) return <Linha nome={nome} valor={<span className="font-normal text-caption text-ink-muted">{vazio}</span>} />
  const p = pct(ok, n)
  return <Linha nome={nome} nota={`${ok} de ${n} ${rotulo}`} valor={`${p}% / ${meta}%`} r={p / meta} />
}

function OutrasMetricas({ o, di }) {
  const conv = [
    ['Registo → Contacto com sucesso', o.contactados, o.registados, 70],
    ['Contacto → Aguardar Oportunidades', o.aguardar_parceria, o.contactados, 25],
    ['Close Call → capital confirmado', o.confirmados, o.close_feitas, 25],
    ['Aguardar Oportunidades → Parceria', o.parceria, o.aguardar_parceria, 10],
  ]
  const noShow = pct(o.no_shows, o.close_marcadas)
  const comPasso = di.follow_total ? pct(di.follow_total - di.sem_passo, di.follow_total) : null
  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 mt-3">
      <Painel titulo="Conversão entre fases" nota="Acumulado desde o início e meta do PRC-3">
        {conv.map(([nome, a, b, meta]) => {
          const p = pct(a, b)
          return <Linha key={nome} nome={nome} nota={b ? `${a} de ${b}` : 'sem casos'} valor={`${p ?? '–'}% / ${meta}%`} r={p == null ? 0 : p / meta} />
        })}
        <Taxa nome="Chamada de oportunidade → Interesse" ok={o.interesse_ok} n={o.interesse_n} meta={25} vazio="sem chamadas de oportunidade gravadas" />
      </Painel>

      <Painel titulo="Chamadas e prazos" nota="Semana actual e meta do PRC-3">
        <Linha nome="Cold calls feitas" valor={`${o.cold_semana} / 10`} r={o.cold_semana / 10} />
        <Linha nome="Follow-ups feitos" valor={`${o.follow_semana} / 5`} r={o.follow_semana / 5} />
        <Linha nome="Dias até à primeira chamada" nota="média, 90 dias" valor={o.dias_primeiro == null ? '–' : `${String(o.dias_primeiro).replace('.', ',')} / 3`} r={o.dias_primeiro ? Math.min(1, 3 / o.dias_primeiro) : 0} />
        <Linha nome="Próximo contacto marcado" nota="Follow Up" valor={`${comPasso ?? '–'}% / 100%`} r={(comPasso ?? 0) / 100} />
        <Linha nome="Taxa de no-show" nota={`${o.no_shows} de ${o.close_marcadas} Close Calls`} valor={`${noShow ?? '–'}% / <10%`} r={noShow == null ? 0 : noShow < 10 ? 1 : 10 / noShow} />
      </Painel>

      <Painel titulo="Carteira" nota="Situação actual">
        <Linha nome="Em Aguardar Oportunidades" valor={o.aguardar} />
        <Linha nome="Capital declarado" nota="Follow Up, Aguardar e Parceria" valor={eur0(o.declarado)} />
        <Linha nome="Capital confirmado" nota="com data" valor={eur0(o.confirmado)} r={o.declarado ? o.confirmado / o.declarado : 0} />
        <Linha nome="Capital investido" valor={eur0(o.investido)} />
        <Linha nome="Perfis incompletos" nota={`de ${o.ativos} · sem classe, telemóvel, capital ou origem`} valor={`${o.incompletos} / 0`} r={o.ativos ? 1 - o.incompletos / o.ativos : 0} />
        <Taxa nome="Regra 70/30" ok={o.fala_ok} n={o.fala_n} meta={50} rotulo="chamadas com fala ≤ 30%" vazio="sem chamadas analisadas" />
        <Taxa nome="Decisor na Close Call" ok={o.decisor_ok} n={o.decisor_n} meta={100} vazio="sem Close Calls gravadas" />
      </Painel>
    </div>
  )
}
