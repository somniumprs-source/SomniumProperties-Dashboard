/**
 * Funil de investidores pelas etapas do SOP 23 v3.1, estado da carteira,
 * actividade semanal do SOP com metas editáveis e conversão por origem.
 * Dados: GET /api/crm/funil-sop23. Metas: PUT /api/crm/metas-comerciais.
 */
import { useEffect, useState } from 'react'
import { Pencil, Check, X } from 'lucide-react'
import { apiFetch } from '../../lib/api.js'
import { EUR } from '../../constants.js'
import { Bloco } from './_shared.jsx'

const fmtSemana = (s) => { const [, m, d] = String(s).split('-'); return `${d}/${m}` }
const fmtPct = (v) => (v == null ? '' : `${String(v).replace('.', ',')}%`)

// Indicadores semanais com meta: chave da meta -> campo da actividade.
const LINHAS = [
  { meta: 'cold_calls_semana', rotulo: 'Cold calls concluídas', feito: 'cold_feitas', total: 'cold_agendadas' },
  { meta: 'follow_ups_semana', rotulo: 'Follow-ups concluídos', feito: 'follow_feitos', total: 'follow_agendados' },
  { meta: 'contactos_sucesso_semana', rotulo: 'Contactos com sucesso', feito: 'contactos_sucesso' },
  { meta: 'novos_investidores_semana', rotulo: 'Novos investidores', feito: 'novos' },
  { rotulo: 'Classes validadas', feito: 'classes_validadas' },
  { rotulo: 'Pesquisa de sábado feita', feito: 'pesquisa_feita', bool: true },
]

function cor(valor, meta) {
  if (meta == null || valor == null) return 'text-ink'
  return valor >= meta ? 'text-green-600' : valor >= meta * 0.7 ? 'text-amber-600' : 'text-red-600'
}

export function FunilSop23() {
  const [d, setD] = useState(null)
  const [erro, setErro] = useState(null)
  const [editar, setEditar] = useState(false)
  const [rascunho, setRascunho] = useState({})
  const [aGravar, setAGravar] = useState(false)

  const carregar = () => apiFetch('/api/crm/funil-sop23')
    .then(r => r.json()).then(j => { if (j.error) throw new Error(j.error); setD(j); setErro(null) })
    .catch(e => setErro(e.message))
  useEffect(() => { carregar() }, [])

  const gravar = async () => {
    setAGravar(true)
    try {
      const r = await apiFetch('/api/crm/metas-comerciais', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ metas: rascunho }),
      })
      const j = await r.json()
      if (!r.ok || j.error) throw new Error(j.error || 'Falha ao gravar as metas')
      setD(x => ({ ...x, metas: j })); setEditar(false)
    } catch (e) { setErro(e.message) }
    setAGravar(false)
  }

  if (erro && !d) return <Bloco titulo="Funil SOP 23"><p className="text-sm text-red-600">{erro}</p></Bloco>
  if (!d) return <Bloco titulo="Funil SOP 23"><p className="text-sm text-ink-muted">A carregar…</p></Bloco>

  const max = d.funil[0]?.value || 1
  const a = d.alertas || {}
  const semanas = d.atividade || []
  const metas = d.metas || {}
  const sub = {
    'Enviada mensagem landing page': '1.ª etapa',
    'Por contactar': a.por_contactar_14d ? `${a.por_contactar_14d} há mais de 14 dias` : null,
    'Follow Up': (a.follow_atrasado || a.follow_sem_data) ? `${a.follow_atrasado} em atraso · ${a.follow_sem_data} sem data` : null,
    'Aguardar Oportunidades': a.teste_por_confirmar ? `${a.teste_por_confirmar} com teste de compromisso por confirmar` : null,
    'Parceria': d.capital_parceria ? `${EUR(d.capital_parceria)} investidos` : null,
  }
  const alerta = { 'Por contactar': a.por_contactar_14d, 'Aguardar Oportunidades': a.teste_por_confirmar }

  return (<>
    <Bloco titulo="Funil pelas etapas do SOP 23" nota="cada etapa conta quem já lá chegou">
      <div className="rounded-xl border border-line bg-surface-raised px-4 py-3 space-y-2">
        {d.funil.map(e => (
          <div key={e.chave} className="grid grid-cols-[180px_1fr_150px] items-center gap-3">
            <span className="text-xs text-ink">{e.label}</span>
            <div className="h-6 bg-surface-muted rounded">
              <div className="h-6 rounded bg-[#C9A84C] flex items-center px-2 text-xs font-semibold text-[#0d0d0d]"
                style={{ width: `${Math.max(3, Math.round(e.value / max * 100))}%` }}>{e.value}</div>
            </div>
            <span className="text-xs text-ink-muted text-right">{e.conv == null ? '100%' : `${fmtPct(e.conv)} da etapa anterior`}</span>
          </div>
        ))}
      </div>
    </Bloco>

    <Bloco titulo="Estado actual da carteira" nota={a.classes_por_validar ? `${a.classes_por_validar} classes por validar · ${a.sem_origem} sem origem` : undefined}>
      <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-3">
        {d.estados.map(e => (
          <div key={e.estado} className="rounded-xl border border-line bg-surface-raised px-3 py-2.5">
            <p className="text-xs text-ink-muted">{e.estado}</p>
            <p className={`text-2xl font-semibold num ${alerta[e.estado] ? 'text-red-600' : 'text-ink'}`}>{e.n}</p>
            {sub[e.estado] && <p className={`text-[11px] ${alerta[e.estado] ? 'text-red-600' : 'text-ink-muted'}`}>{sub[e.estado]}</p>}
          </div>
        ))}
      </div>
      {d.fora_sop?.length > 0 && <p className="text-xs text-amber-600 mt-2">Estados fora do SOP: {d.fora_sop.map(x => `${x.estado} (${x.n})`).join(' · ')}</p>}
    </Bloco>

    <Bloco titulo="Actividade do SOP por semana"
      nota={d.tempo_primeiro_contacto?.dias != null ? `tempo médio até ao 1.º contacto: ${d.tempo_primeiro_contacto.dias} dias (${d.tempo_primeiro_contacto.amostra} investidores, 90 dias)` : undefined}
      acao={editar
        ? <span className="flex gap-2">
            <button onClick={gravar} disabled={aGravar} className="text-xs flex items-center gap-1 px-2 py-1 rounded-md bg-[#C9A84C] text-[#0d0d0d]"><Check className="w-3.5 h-3.5" />Gravar metas</button>
            <button onClick={() => setEditar(false)} className="text-xs flex items-center gap-1 px-2 py-1 rounded-md border border-line text-ink-muted"><X className="w-3.5 h-3.5" />Cancelar</button>
          </span>
        : <button onClick={() => { setRascunho({ ...metas }); setEditar(true) }} className="text-xs flex items-center gap-1 px-2 py-1 rounded-md border border-line text-ink-muted hover:text-ink"><Pencil className="w-3.5 h-3.5" />Definir metas</button>}>
      <div className="overflow-x-auto rounded-xl border border-line bg-surface-raised">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-ink-muted border-b border-line">
              <th className="text-left font-semibold px-3 py-2">Indicador</th>
              {semanas.map(s => <th key={s.semana} className="text-right font-semibold px-2 py-2">{fmtSemana(s.semana)}</th>)}
              <th className="text-right font-semibold px-3 py-2">Meta semanal</th>
            </tr>
          </thead>
          <tbody>
            {LINHAS.map(l => (
              <tr key={l.rotulo} className="border-b border-line last:border-0">
                <td className="px-3 py-2 font-semibold text-ink">{l.rotulo}</td>
                {semanas.map(s => (
                  <td key={s.semana} className={`px-2 py-2 text-right num ${l.bool ? '' : cor(s[l.feito], l.meta ? metas[l.meta] : null)}`}>
                    {l.bool ? (s[l.feito] ? 'Sim' : s[l.feito] === false ? 'Não' : '—') : `${s[l.feito] ?? 0}${l.total ? ` / ${s[l.total] ?? 0}` : ''}`}
                  </td>
                ))}
                <td className="px-3 py-2 text-right">
                  {!l.meta ? <span className="text-ink-muted">—</span>
                    : editar
                      ? <input type="number" min="0" value={rascunho[l.meta] ?? ''} onChange={e => setRascunho(r => ({ ...r, [l.meta]: e.target.value }))}
                          className="w-16 text-right border border-line bg-surface-raised rounded px-1 py-0.5" />
                      : <span className="num">{metas[l.meta] ?? 'a definir'}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[11px] text-ink-muted mt-2">Concluídas / agendadas, pela semana da tarefa (segunda a domingo). Verde: meta cumprida; âmbar: 70% ou mais; vermelho: abaixo.</p>
      {erro && <p className="text-xs text-red-600 mt-1">{erro}</p>}
    </Bloco>

    <Bloco titulo="Conversão por origem">
      <div className="overflow-x-auto rounded-xl border border-line bg-surface-raised">
        <table className="w-full text-xs">
          <thead>
            <tr className="text-ink-muted border-b border-line">
              {['Origem', 'Entradas', 'Contactados', 'Aguardar + Parceria', 'Parceria', 'Capital'].map((h, i) =>
                <th key={h} className={`font-semibold px-3 py-2 ${i ? 'text-right' : 'text-left'}`}>{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {d.origens.map(o => (
              <tr key={o.origem} className="border-b border-line last:border-0">
                <td className={`px-3 py-2 font-semibold ${o.origem === 'Sem origem' ? 'text-red-600' : 'text-ink'}`}>{o.origem}</td>
                <td className="px-3 py-2 text-right num">{o.entradas}</td>
                <td className="px-3 py-2 text-right num">{o.contactados}</td>
                <td className="px-3 py-2 text-right num">{o.aguardar}</td>
                <td className="px-3 py-2 text-right num">{o.parceria}</td>
                <td className="px-3 py-2 text-right num">{o.capital ? EUR(o.capital) : '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Bloco>
  </>)
}
