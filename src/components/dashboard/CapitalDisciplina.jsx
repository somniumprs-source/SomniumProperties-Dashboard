/**
 * Capital (declarado, confirmado, investido, concentração) e disciplina
 * comercial (follow-ups em atraso, sem próxima acção, fichas incompletas,
 * calls realizadas). Dados: GET /api/crm/capital-disciplina.
 */
import { useEffect, useState } from 'react'
import { apiFetch } from '../../lib/api.js'
import { EUR } from '../../constants.js'
import { Bloco } from './_shared.jsx'

const pct = (a, b) => (b > 0 ? Math.round(a / b * 100) : null)
const fmtM = (v) => (v >= 1e6 ? `${(v / 1e6).toFixed(2).replace('.', ',')} M€` : EUR(v))
const corPct = (p, verde = 80, ambar = 60) => (p == null ? 'text-ink' : p >= verde ? 'text-green-600' : p >= ambar ? 'text-amber-600' : 'text-red-600')

const Th = ({ children, left }) => <th className={`font-semibold px-3 py-2 ${left ? 'text-left' : 'text-right'}`}>{children}</th>
const Tabela = ({ cab, children }) => (
  <div className="overflow-x-auto rounded-xl border border-line bg-surface-raised">
    <table className="w-full text-xs">
      <thead><tr className="text-ink-muted border-b border-line">{cab.map((h, i) => <Th key={h} left={!i}>{h}</Th>)}</tr></thead>
      <tbody>{children}</tbody>
    </table>
  </div>
)
const Cartao = ({ l, v, s, cor = 'text-ink' }) => (
  <div className="rounded-xl border border-line bg-surface-raised px-3 py-2.5">
    <p className="text-xs font-semibold text-ink-muted">{l}</p>
    <p className={`text-2xl font-semibold num ${cor}`}>{v}</p>
    {s && <p className="text-[11px] text-ink-muted">{s}</p>}
  </div>
)
const tr = 'border-b border-line last:border-0'
const tdL = 'px-3 py-2 font-semibold text-ink'
const td = 'px-3 py-2 text-right num'

export function CapitalDisciplina() {
  const [d, setD] = useState(null)
  const [erro, setErro] = useState(null)
  useEffect(() => {
    apiFetch('/api/crm/capital-disciplina').then(r => r.json())
      .then(j => { if (j.error) throw new Error(j.error); setD(j) }).catch(e => setErro(e.message))
  }, [])

  if (erro) return <Bloco titulo="Capital"><p className="text-sm text-red-600">{erro}</p></Bloco>
  if (!d) return <Bloco titulo="Capital"><p className="text-sm text-ink-muted">A carregar…</p></Bloco>

  const { capital: c, disciplina: x } = d
  const t = c.total
  const inc = x.incompletas || {}
  const semAcao = x.sem_acao.reduce((s, r) => s + r.n, 0)
  const ct = x.calls.total
  const taxaCalls = pct(ct.concluidas, ct.agendadas)
  const incompletas = [
    ['Origem', inc.origem, inc.ativos],
    ['Classe A a D (contactados)', inc.classe, inc.ativos],
    ['Telemóvel', inc.telemovel, inc.ativos],
    ['Capital (Follow Up, Aguardar, Parceria)', inc.capital, inc.ativos],
  ]

  return (<>
    <Bloco titulo="Capital" nota="declarado = capital máximo indicado pelo investidor">
      <div className="grid grid-cols-2 xl:grid-cols-4 gap-3 mb-3">
        <Cartao l="Capital declarado" v={fmtM(t.declarado)} s={`${t.com_capital} investidores com valor indicado`} />
        <Cartao l="Capital confirmado" v={fmtM(t.confirmado)} s={`${t.com_confirmado} investidores (${pct(t.confirmado, t.declarado) ?? 0}% do declarado)`} />
        <Cartao l="Capital investido" v={fmtM(c.total_investido)} s={`${c.investidos.length} investidores`} />
        <Cartao l="Concentração top 3" v={c.concentracao_top3 == null ? '—' : `${String(c.concentracao_top3).replace('.', ',')}%`}
          s="do capital investido em 3 nomes" cor={c.concentracao_top3 >= 60 ? 'text-red-600' : 'text-ink'} />
      </div>
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
        <Tabela cab={['Estado', 'Investidores', 'Com capital', 'Declarado', 'Confirmado', 'Investido']}>
          {c.por_estado.map(r => (
            <tr key={r.estado} className={tr}>
              <td className={tdL}>{r.estado}</td><td className={td}>{r.n}</td><td className={td}>{r.com_capital}</td>
              <td className={td}>{r.declarado ? EUR(r.declarado) : '—'}</td><td className={td}>{r.confirmado ? EUR(r.confirmado) : '—'}</td>
              <td className={td}>{r.investido ? EUR(r.investido) : '—'}</td>
            </tr>
          ))}
          <tr className="border-t border-line">
            <td className={tdL}>Total</td><td className={`${td} font-semibold`}>{t.n}</td><td className={`${td} font-semibold`}>{t.com_capital}</td>
            <td className={`${td} font-semibold`}>{EUR(t.declarado)}</td><td className={`${td} font-semibold`}>{EUR(t.confirmado)}</td>
            <td className={`${td} font-semibold`}>{EUR(t.investido)}</td>
          </tr>
        </Tabela>
        <Tabela cab={['Investidor', 'Estado', 'Investido', '% do total']}>
          {c.investidos.map(r => (
            <tr key={r.id} className={tr}>
              <td className={tdL}>{r.nome}</td>
              <td className={`px-3 py-2 text-right ${r.status !== 'Parceria' ? 'text-amber-600' : ''}`}>{r.status}</td>
              <td className={td}>{EUR(r.valor)}</td>
              <td className="px-3 py-2 text-right">
                <div className="flex items-center justify-end gap-2">
                  <div className="w-20 h-1.5 bg-surface-muted rounded"><div className="h-1.5 rounded bg-[#C9A84C]" style={{ width: `${r.pct}%` }} /></div>
                  <span className="num w-12">{String(r.pct).replace('.', ',')}%</span>
                </div>
              </td>
            </tr>
          ))}
        </Tabela>
      </div>
      {c.investidos.some(r => r.status !== 'Parceria') &&
        <p className="text-[11px] text-amber-600 mt-2">A âmbar: tem capital investido mas não está em Parceria (SOP 23: capital entregue = Parceria).</p>}
    </Bloco>

    <Bloco titulo="Disciplina comercial">
      <div className="grid grid-cols-2 xl:grid-cols-4 gap-3 mb-3">
        <Cartao l="Follow-ups em atraso" v={x.follow_atraso.length} s="data de follow-up ultrapassada" cor={x.follow_atraso.length ? 'text-red-600' : 'text-green-600'} />
        <Cartao l="Sem próxima acção" v={semAcao} s={x.sem_acao.map(r => `${r.estado} ${r.n}`).join(' · ')} cor={semAcao ? 'text-amber-600' : 'text-green-600'} />
        <Cartao l="Sem origem" v={inc.origem ?? 0} s={`de ${inc.ativos ?? 0} investidores activos`} cor={inc.origem ? 'text-red-600' : 'text-green-600'} />
        <Cartao l="Calls realizadas" v={taxaCalls == null ? '—' : `${taxaCalls}%`} s={`${ct.concluidas} de ${ct.agendadas} agendadas, últimas ${x.calls.semanas} semanas`} cor={corPct(taxaCalls)} />
      </div>
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
        <Tabela cab={['Investidor', 'Estado', 'Classe', 'Follow-up', 'Dias']}>
          {x.follow_atraso.length === 0 && <tr><td colSpan={5} className="px-3 py-2 text-ink-muted">Sem follow-ups em atraso.</td></tr>}
          {x.follow_atraso.map(r => (
            <tr key={r.id} className={tr}>
              <td className={tdL}>{r.nome}</td><td className="px-3 py-2 text-right">{r.status}</td>
              <td className="px-3 py-2 text-right">{r.classificacao || '—'}</td>
              <td className={td}>{r.data.split('-').reverse().join('/')}</td>
              <td className={`${td} ${r.dias > 60 ? 'text-red-600' : 'text-amber-600'}`}>{r.dias}</td>
            </tr>
          ))}
        </Tabela>
        <div className="space-y-3">
          <Tabela cab={['Campo em falta', 'Investidores', '% activos']}>
            {incompletas.map(([l, n, tot]) => {
              const p = pct(n, tot)
              return (
                <tr key={l} className={tr}>
                  <td className={tdL}>{l}</td><td className={td}>{n ?? 0}</td>
                  <td className={`${td} ${p >= 30 ? 'text-red-600' : p > 0 ? 'text-amber-600' : 'text-green-600'}`}>{p ?? 0}%</td>
                </tr>
              )
            })}
          </Tabela>
          <Tabela cab={['Tipo', 'Agendadas', 'Concluídas', 'Não compareceu', 'Taxa']}>
            {[...x.calls.linhas, { tipo: 'Total', ...ct }].map(r => {
              const p = pct(r.concluidas, r.agendadas)
              return (
                <tr key={r.tipo} className={r.tipo === 'Total' ? 'border-t border-line' : tr}>
                  <td className={tdL}>{r.tipo}</td><td className={td}>{r.agendadas}</td><td className={td}>{r.concluidas}</td>
                  <td className={td}>{r.faltas}</td><td className={`${td} ${corPct(p)}`}>{p == null ? '—' : `${p}%`}</td>
                </tr>
              )
            })}
          </Tabela>
          <p className="text-[11px] text-ink-muted">Só calls já passadas. As que ficaram em «A fazer» contam como não realizadas; as faltas marcam-se com «Não compareceu» na Agenda.</p>
        </div>
      </div>
    </Bloco>
  </>)
}
