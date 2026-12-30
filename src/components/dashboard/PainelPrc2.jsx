/**
 * Dashboard > Comercial > Investidores, pelas métricas do PRC-2 v1.6 (30/12/2026).
 * Cada métrica mostra, em gráfico, se cumpre a meta: faixa e etiqueta
 * (verde cumpre, âmbar abaixo, vermelho muito abaixo) e linha preta na meta.
 * Capital disponível = capital confirmado com data. Dados: GET /api/crm/painel-prc2.
 */
import { useEffect, useState } from 'react'
import { AlertCircle, Loader2 } from 'lucide-react'
import { apiFetch } from '../../lib/api.js'
import { EUR } from '../../constants.js'
import { Bloco } from './_shared.jsx'

const COR = {
  ok: { faixa: 'border-t-green-600', etiqueta: 'bg-green-50 text-green-700', barra: 'bg-green-600' },
  am: { faixa: 'border-t-amber-500', etiqueta: 'bg-amber-50 text-amber-700', barra: 'bg-amber-500' },
  ko: { faixa: 'border-t-red-600', etiqueta: 'bg-red-50 text-red-700', barra: 'bg-red-500' },
}
// Mais é melhor: cumpre na meta, âmbar a partir de 70%.
const tomMais = (v, meta) => (v >= meta ? 'ok' : v >= meta * 0.7 ? 'am' : 'ko')
const fmtSemana = (s) => { const [, m, d] = String(s).split('-'); return `${d}/${m}` }

function Cartao({ tom, etiqueta, titulo, valor, meta, children }) {
  const c = COR[tom]
  return (
    <div className={`relative rounded-xl border border-line border-t-4 ${c.faixa} bg-surface-raised p-4`}>
      <span className={`absolute top-3 right-3 text-[10px] font-semibold px-2 py-0.5 rounded-full ${c.etiqueta}`}>{etiqueta}</span>
      <p className="text-xs text-ink-muted pr-16">{titulo}</p>
      <p className="text-2xl font-semibold text-ink num mt-1">{valor}{meta && <span className="text-sm font-normal text-ink-muted"> {meta}</span>}</p>
      {children}
    </div>
  )
}

// Barra com a linha da meta. `escala` = valor que enche a barra.
function Progresso({ tom, valor, meta, escala }) {
  const pct = (x) => `${Math.min(100, Math.max(0, escala ? x / escala * 100 : 0))}%`
  return (
    <div className="relative h-2.5 rounded-full bg-line my-2.5">
      <div className={`absolute inset-y-0 left-0 rounded-full ${COR[tom].barra}`} style={{ width: pct(valor) }} />
      <div className="absolute -top-1 -bottom-1 w-0.5 bg-ink" style={{ left: pct(meta) }} title={`Meta: ${meta}`} />
    </div>
  )
}

function Semanas({ semanas, campo, meta }) {
  const max = Math.max(meta * 1.4, ...semanas.map(s => Math.min(s[campo], meta * 2)))
  const cumpriu = semanas.filter(s => s[campo] >= meta).length
  return (
    <>
      <div className="relative flex items-end gap-1 h-16 mt-3 border-b border-line">
        <div className="absolute inset-x-0 border-t border-dashed border-ink" style={{ bottom: `${meta / max * 100}%` }}>
          <span className="absolute right-0 -top-3.5 text-[9px] text-ink-muted num">{meta}</span>
        </div>
        {semanas.map(s => (
          <div key={s.semana} title={`${fmtSemana(s.semana)}: ${s[campo]}`}
            className={`flex-1 rounded-t-sm ${COR[tomMais(s[campo], meta)].barra} opacity-80`}
            style={{ height: `${Math.min(100, s[campo] / max * 100)}%` }} />
        ))}
      </div>
      <div className="flex gap-1 mt-1">{semanas.map(s => <span key={s.semana} className="flex-1 text-center text-[9px] text-ink-muted num">{fmtSemana(s.semana)}</span>)}</div>
      <p className="text-[11px] text-ink-muted mt-1.5">{cumpriu} de {semanas.length} semanas cumpriram a meta</p>
    </>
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
  const atual = semanas[semanas.length - 1] || {}

  // Fechados: compara com o acumulado esperado até ao trimestre actual.
  const tri = Math.floor((Number(d.hoje.slice(5, 7)) - 1) / 3)
  const esperado = m.trimestres.slice(0, tri + 1).reduce((s, x) => s + x, 0)
  const tomFechados = d.fechados.total >= esperado ? 'ok' : d.fechados.total >= esperado * 0.7 ? 'am' : 'ko'

  const cob = d.cobertura
  const tomCob = cob.pct == null ? 'ok' : tomMais(cob.pct, m.cobertura_pct)
  const emCurso = d.negocios.filter(n => n.em_curso)
  const minMatch = emCurso.length ? Math.min(...emCurso.map(n => n.matching)) : null
  const tomMatch = minMatch == null ? 'ok' : tomMais(minMatch, m.investidores_negocio)
  const maxDias = d.negocios.length ? Math.max(...d.negocios.map(n => n.dias_uteis)) : null
  const tomDias = maxDias == null ? 'ok' : maxDias <= m.dias_uteis_confirmado ? 'ok' : maxDias <= m.dias_uteis_confirmado * 1.5 ? 'am' : 'ko'

  const di = d.disciplina
  const linksResp = semanas.slice(-4).reduce((a, s) => ({ e: a.e + s.links, r: a.r + s.links_resposta }), { e: 0, r: 0 })

  return (<>
    <p className="text-[11px] text-ink-muted -mb-2">Verde: cumpre · âmbar: abaixo · vermelho: muito abaixo · linha preta: meta (PRC-2)</p>

    <Bloco titulo="Resultado" nota={`${d.ano}`}>
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        <Cartao tom={tomFechados} etiqueta={tomFechados === 'ok' ? 'Cumpre' : 'Atrasado'} titulo={`Investidores fechados ${d.ano}`} valor={d.fechados.total} meta={`/ ${m.fechados_ano}`}>
          <Progresso tom={tomFechados} valor={d.fechados.total} meta={esperado} escala={m.fechados_ano} />
          <p className="text-[11px] text-ink-muted">Esperado até ao T{tri + 1}: {esperado} · capital confirmado com data</p>
          <div className="grid grid-cols-4 gap-1.5 mt-2.5">
            {m.trimestres.map((meta, i) => {
              const v = d.fechados.trimestres[i]
              return (
                <div key={i} className="text-center">
                  <div className="relative h-8 rounded bg-line overflow-hidden">
                    <div className={`absolute inset-x-0 bottom-0 ${COR[v >= meta ? 'ok' : i < tri ? 'ko' : 'am'].barra}`} style={{ height: `${Math.min(100, v / meta * 100)}%` }} />
                  </div>
                  <span className="text-[10px] text-ink-muted num">T{i + 1} {v}/{meta}</span>
                </div>
              )
            })}
          </div>
        </Cartao>

        <Cartao tom={tomCob} etiqueta={cob.pct == null ? 'Sem negócios' : tomCob === 'ok' ? 'Cumpre' : 'Abaixo'} titulo="Cobertura de capital" valor={cob.pct == null ? '—' : `${cob.pct}%`}>
          <Progresso tom={tomCob} valor={cob.pct ?? 0} meta={m.cobertura_pct} escala={120} />
          <p className="text-[11px] text-ink-muted">{EUR(cob.disponivel)} disponível ÷ {EUR(cob.necessario)} necessário · meta {m.cobertura_pct}%</p>
        </Cartao>

        <Cartao tom={tomMatch} etiqueta={minMatch == null ? 'Sem negócios' : tomMatch === 'ok' ? 'Cumpre' : 'Abaixo'} titulo="Investidores por negócio" valor={minMatch ?? '—'} meta={`/ ${m.investidores_negocio}`}>
          {emCurso.length === 0 && <p className="text-[11px] text-ink-muted mt-2">Sem negócios em curso.</p>}
          {emCurso.map(n => (
            <div key={n.id} className="mt-2">
              <p className="text-[11px] text-ink truncate" title={n.nome}>{n.nome}{n.modelo ? ` (${n.modelo})` : ''} · {n.matching}</p>
              <Progresso tom={tomMais(n.matching, m.investidores_negocio)} valor={n.matching} meta={m.investidores_negocio} escala={Math.max(m.investidores_negocio * 2, n.matching)} />
            </div>
          ))}
          <p className="text-[11px] text-ink-muted">Matching investidores · o negócio com menos</p>
        </Cartao>

        <Cartao tom={tomDias} etiqueta={maxDias == null ? 'Sem negócios' : tomDias === 'ok' ? 'Cumpre' : 'Atrasado'} titulo="Tempo até investidor confirmado" valor={maxDias ?? '—'} meta={`dias úteis / ${m.dias_uteis_confirmado}`}>
          <Progresso tom={tomDias} valor={maxDias ?? 0} meta={m.dias_uteis_confirmado} escala={m.dias_uteis_confirmado * 2} />
          {d.negocios.map(n => (
            <p key={n.id} className="text-[11px] text-ink-muted truncate" title={n.nome}>{n.nome}: {n.dias_uteis} dias úteis{n.em_curso ? ' (em curso)' : ''}</p>
          ))}
          <p className="text-[11px] text-ink-muted">Meta: {m.dias_uteis_confirmado} dias úteis em {m.pct_no_prazo}% · {d.tempo_confirmado.no_prazo} de {d.tempo_confirmado.fechados} fechados no prazo</p>
        </Cartao>
      </div>
    </Bloco>

    <Bloco titulo="Actividade semanal" nota="últimas 7 semanas">
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
        {[
          ['Contactos com sucesso', 'contactos', m.contactos_semana, null],
          ['Novos investidores', 'novos', m.novos_semana, null],
          ['Links landing enviados', 'links', m.links_semana, `Resposta nas últimas 4 semanas: ${linksResp.e ? Math.round(linksResp.r / linksResp.e * 100) : 0}% (${linksResp.r} de ${linksResp.e})`],
        ].map(([titulo, campo, meta, nota]) => {
          const v = atual[campo] ?? 0
          return (
            <Cartao key={campo} tom={tomMais(v, meta)} etiqueta={`${v} / ${meta}`} titulo={titulo} valor={v} meta="esta semana">
              <Semanas semanas={semanas} campo={campo} meta={meta} />
              {nota && <p className="text-[11px] text-ink-muted">{nota}</p>}
            </Cartao>
          )
        })}
      </div>
    </Bloco>

    <Bloco titulo="Disciplina">
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
        <Cartao tom={di.sem_passo === 0 ? 'ok' : 'ko'} etiqueta="Meta 0" titulo="Investidores sem próximo passo" valor={di.sem_passo} meta={`de ${di.follow_total} em Follow Up`}>
          <Progresso tom={di.sem_passo === 0 ? 'ok' : 'ko'} valor={di.sem_passo} meta={0} escala={di.follow_total || 1} />
          <p className="text-[11px] text-ink-muted">Follow Up sem data de próxima ação ou com a data vencida</p>
        </Cartao>
        <Cartao tom={di.capital_sem_data === 0 ? 'ok' : 'am'} etiqueta={di.capital_sem_data === 0 ? 'Cumpre' : 'Rever'} titulo="Capital confirmado sem data" valor={di.capital_sem_data}>
          <Progresso tom={di.capital_sem_data === 0 ? 'ok' : 'am'} valor={di.capital_sem_data} meta={0} escala={(di.capital_sem_data + di.capital_com_data) || 1} />
          <p className="text-[11px] text-ink-muted">{di.capital_sem_data} de {di.capital_sem_data + di.capital_com_data} confirmações sem data: não contam como disponível</p>
        </Cartao>
      </div>
    </Bloco>
  </>)
}
