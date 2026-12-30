/**
 * Dashboard > Comercial > Investidores, pelas métricas do PRC-2 v1.6.
 * Mesmo estilo dos Objetivos (Painel, Progresso, text-ui/caption): linha
 * "nome · realizado / meta" com barra fina, caixas por trimestre e por semana.
 * Capital disponível = capital confirmado com data. Dados: GET /api/crm/painel-prc2.
 */
import { useEffect, useState } from 'react'
import { AlertCircle, Loader2 } from 'lucide-react'
import { apiFetch } from '../../lib/api.js'
import { Painel, Progresso, estado } from './ObjetivosDashboard.jsx'

const BARRA = { ok: 'bg-success', warn: 'bg-warning', bad: 'bg-danger', na: 'bg-ink-muted' }
const fmtSemana = (s) => { const [, m, d] = String(s).split('-'); return `${d}/${m}` }
const eur = (v) => `${Math.round(v || 0).toLocaleString('pt-PT')} €`

// Linha do estilo "Divisão do objetivo". `r` = rácio para a cor; menos-é-melhor passa `inv`.
function Linha({ nome, valor, nota, r, inv }) {
  const tom = r == null ? 'na' : estado(inv ? (r <= 1 ? 1 : 1 / r) : r)
  return (
    <div className="mb-2.5">
      <div className="flex justify-between gap-3 text-ui">
        <span className="text-ink">{nome}{nota && <span className="text-caption text-ink-muted"> · {nota}</span>}</span>
        <b className="num whitespace-nowrap">{valor}</b>
      </div>
      <Progresso r={inv ? Math.min(1, r ?? 0) : r} tom={tom} />
    </div>
  )
}

function Caixa({ rotulo, feito, meta, futuro }) {
  const s = futuro ? 'na' : estado(meta ? feito / meta : feito > 0 ? 1 : null)
  return (
    <div className={`rounded-lg border border-line px-2 py-1.5 ${futuro ? 'opacity-60' : ''}`}>
      <span className="block text-caption text-ink-muted">{rotulo}</span>
      <b className="block text-base text-ink num leading-tight">{futuro ? '–' : feito}<span className="text-caption font-normal text-ink-muted"> de {meta}</span></b>
      <span className="block h-1 rounded bg-surface-muted overflow-hidden mt-1">
        <span className={`block h-full ${BARRA[s]}`} style={{ width: `${futuro || !meta ? 0 : Math.min(feito / meta, 1) * 100}%` }} />
      </span>
    </div>
  )
}

function Semanas({ titulo, nota, semanas, campo, meta }) {
  return (
    <div className="mt-4">
      <p className="text-ui font-semibold text-ink">{titulo}</p>
      <p className="text-caption text-ink-muted mb-2">{nota}</p>
      <div className="grid grid-cols-7 gap-1.5">
        {semanas.map(s => <Caixa key={s.semana} rotulo={fmtSemana(s.semana)} feito={s[campo] ?? 0} meta={meta} />)}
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
  const atual = semanas[semanas.length - 1] || {}
  const tri = Math.floor((Number(d.hoje.slice(5, 7)) - 1) / 3)
  const esperado = m.trimestres.slice(0, tri + 1).reduce((s, x) => s + x, 0)

  const cob = d.cobertura
  const emCurso = d.negocios.filter(n => n.em_curso)
  const menor = emCurso.length ? emCurso.reduce((a, n) => (n.matching < a.matching ? n : a)) : null
  const lento = d.negocios.length ? d.negocios.reduce((a, n) => (n.dias_uteis > a.dias_uteis ? n : a)) : null
  const l4 = semanas.slice(-4).reduce((a, s) => ({ e: a.e + s.links, r: a.r + s.links_resposta }), { e: 0, r: 0 })
  const di = d.disciplina

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
      <Painel titulo="Resultado" nota={`Realizado e meta de ${d.ano}`}>
        <Linha nome="Investidores fechados" nota={`esperado até ao T${tri + 1}: ${esperado}`} valor={`${d.fechados.total} / ${m.fechados_ano}`} r={esperado ? d.fechados.total / esperado : null} />
        <Linha nome="Cobertura de capital" nota={cob.pct != null ? `${eur(cob.disponivel)} de ${eur(cob.necessario)}` : 'sem negócios em curso'}
          valor={cob.pct != null ? `${cob.pct}% / ${m.cobertura_pct}%` : '–'} r={cob.pct != null ? cob.pct / m.cobertura_pct : null} />
        <Linha nome="Investidores por negócio" nota={menor?.nome} valor={menor ? `${menor.matching} / ${m.investidores_negocio}` : '–'} r={menor ? menor.matching / m.investidores_negocio : null} />
        <Linha nome="Dias úteis até confirmado" nota={lento ? `${lento.nome}${lento.em_curso ? ', em curso' : ''}` : undefined}
          valor={lento ? `${lento.dias_uteis} / ${m.dias_uteis_confirmado}` : '–'} r={lento ? lento.dias_uteis / m.dias_uteis_confirmado : null} inv />

        <div className="mt-4">
          <p className="text-ui font-semibold text-ink">Investidores fechados por trimestre</p>
          <p className="text-caption text-ink-muted mb-2">Capital confirmado com data, contra o plano 1 / 3 / 4 / 4.</p>
          <div className="grid grid-cols-4 gap-1.5">
            {m.trimestres.map((meta, q) => <Caixa key={q} rotulo={`${q + 1}.º trim.`} feito={d.fechados.trimestres[q]} meta={meta} futuro={q > tri} />)}
          </div>
        </div>

        <div className="mt-4 pt-3 border-t border-line">
          <p className="text-ui font-semibold text-ink mb-2">Disciplina</p>
          <Linha nome="Follow Up sem próximo passo" nota={`de ${di.follow_total}`} valor={`${di.sem_passo} / 0`} r={di.sem_passo ? di.sem_passo / (di.follow_total || 1) * 10 : 0} inv />
          <Linha nome="Capital confirmado sem data" nota="fora do disponível" valor={`${di.capital_sem_data} / 0`} r={di.capital_sem_data ? 10 : 0} inv />
        </div>
      </Painel>

      <Painel titulo="Actividade semanal" nota={`Semana de ${fmtSemana(atual.semana || d.hoje)} e metas do PRC-2`}>
        <Linha nome="Contactos com sucesso" valor={`${atual.contactos ?? 0} / ${m.contactos_semana}`} r={(atual.contactos ?? 0) / m.contactos_semana} />
        <Linha nome="Novos investidores" valor={`${atual.novos ?? 0} / ${m.novos_semana}`} r={(atual.novos ?? 0) / m.novos_semana} />
        <Linha nome="Links landing enviados" nota={`${l4.r} respostas em ${l4.e} (4 semanas)`} valor={`${atual.links ?? 0} / ${m.links_semana}`} r={(atual.links ?? 0) / m.links_semana} />

        <Semanas titulo="Contactos com sucesso por semana" nota="Últimas 7 semanas." semanas={semanas} campo="contactos" meta={m.contactos_semana} />
        <Semanas titulo="Novos investidores por semana" nota="Picos podem incluir importações." semanas={semanas} campo="novos" meta={m.novos_semana} />
      </Painel>
    </div>
  )
}
