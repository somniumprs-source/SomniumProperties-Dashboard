// Objetivos de 2027 em duas vistas do Dashboard. «geral» (Visão geral): objetivo do
// ano, Lucro Líquido e um cartão por processo. «prc1»: OKR e KPI do PRC-1 (v1.5).
// Ano, período e cidade vêm do filtro do topo, comuns a todos os separadores.
import { useEffect, useMemo, useState } from 'react'
import {
  Handshake, Send, MapPin, Inbox, KeyRound, ShieldCheck, CheckCircle2, PhoneCall, FileText, FileCheck,
  AlertTriangle, ArrowUpRight, ArrowDownRight, ArrowRight, ChevronRight,
} from 'lucide-react'
import { EUR } from '../../constants.js'
import { Tabs } from '../ui/Tabs.jsx'
import { Badge } from '../ui/Badge.jsx'
import { apiFetch } from '../../lib/api.js'
import {
  CIDADES, METAS_ANUAIS, NEGOCIOS_ANO, LUCRO_EM_ANDAMENTO, LUCRO_POR_NEGOCIO, TAXA_IMPOSTO, objetivoLucro, lucroMedioNegocio, PLANO_CEDENCIAS, CONVERSAO, OFF_MARKET_MIN, PRAZOS, ROI_MIN,
} from '../../lib/metas2027.js'
import { construir, mediana, lucroDoAno } from '../../lib/objetivos2027.js'

const METRICAS = [{ key: 'receb', label: 'Imóveis' }, { key: 'visitas', label: 'Visitas' }, { key: 'propostas', label: 'Propostas' }]
const MESES_CURTOS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']

const nf = (n, d = 0) => (n == null || !isFinite(n) ? '—' : n.toLocaleString('pt-PT', { maximumFractionDigits: d }))
const pc = v => (v == null || !isFinite(v) ? '—' : `${Math.round(v * 100)}%`)
export const estado = r => (r == null || !isFinite(r) ? 'na' : r >= 1 ? 'ok' : r >= 0.7 ? 'warn' : 'bad')
const ICON_TOM = { ok: 'bg-success/10 text-success', warn: 'bg-warning/10 text-warning', bad: 'bg-danger/10 text-danger', na: 'bg-surface-muted text-ink-muted' }
const BARRA = { ok: 'bg-success', warn: 'bg-warning', bad: 'bg-danger', na: 'bg-ink-muted' }
const TEXTO = { ok: 'text-success', warn: 'text-warning', bad: 'text-danger', na: '' }
const BADGE = { ok: 'green', warn: 'yellow', bad: 'red', na: 'gray' }

// Barra contra a meta. Com «p», a barra mostra o avanço sobre a meta do período e a
// «marca» assinala onde devíamos estar hoje; a cor vem sempre do ritmo (r).
export function Progresso({ r, cor, p, marca, tom }) {
  const s = tom || estado(r)
  const w = p !== undefined ? p : r
  const pct = x => `${x == null || !isFinite(x) ? 0 : Math.max(0, Math.min(x, 1)) * 100}%`
  return (
    <div className={`relative ${marca != null ? 'h-1.5' : 'h-1'} rounded bg-surface-muted mt-2`}>
      <div className={`h-full rounded ${cor || BARRA[s]}`} style={{ width: pct(w) }} />
      {marca != null && marca > 0 && marca < 1 && (
        <div className="absolute -top-1 -bottom-1 w-0.5 rounded bg-ink" style={{ left: `calc(${pct(marca)} - 1px)` }} aria-hidden="true" />
      )}
    </div>
  )
}

function Variacao({ cur, prev }) {
  if (!prev) return null
  const d = (cur - prev) / prev * 100, s = Math.sign(d)
  const Seta = s > 0 ? ArrowUpRight : s < 0 ? ArrowDownRight : ArrowRight
  return (
    <span className={`inline-flex items-center font-medium ${s > 0 ? 'text-success' : s < 0 ? 'text-danger' : ''}`}>
      <Seta className="w-3 h-3 mr-0.5" aria-hidden="true" />{nf(Math.abs(d))}%<span className="text-ink-muted font-normal">&nbsp;vs anterior</span>
    </span>
  )
}

// Mesmo desenho do KpiCard da plataforma, com a barra de progresso contra a meta.
// Leitura do ritmo face à meta: período em curso, fechado ou ainda por começar.
function textoRitmo(r, fase) {
  if (fase === 'futuro') return ['Por começar', 'na']
  if (r == null || !isFinite(r)) return null
  if (fase === 'fechado') return r >= 1 ? ['Meta cumprida', 'ok'] : ['Meta não cumprida', r >= 0.7 ? 'warn' : 'bad']
  return r >= 1 ? ['Dentro do ritmo', 'ok'] : r >= 0.7 ? ['Ligeiramente atrás do ritmo', 'warn'] : ['Atrás do ritmo', 'bad']
}

function Cartao({ icon: Icon, label, valor, extra, r, s, sub, compacto, fase, prog }) {
  const tom = s ?? (fase === 'futuro' ? 'na' : estado(r))
  const ritmo = fase && textoRitmo(r, fase)
  return (
    <div title={ritmo ? ritmo[0] : undefined} className={`rounded-xl border border-line bg-surface-raised ${compacto ? 'p-3.5' : 'p-4'} flex items-start gap-3`}>
      <div className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${ICON_TOM[tom]}`}><Icon className="w-4 h-4" aria-hidden="true" /></div>
      <div className="min-w-0 flex-1">
        <p className="text-overline uppercase font-medium text-ink-muted">{label}</p>
        <p className={`font-display ${compacto ? 'text-xl' : 'text-2xl'} font-medium num leading-tight text-ink`}>
          {valor}{extra && <span className="text-ui text-ink-muted font-normal"> {extra}</span>}
        </p>
        {prog ? <Progresso r={r} tom={tom} p={prog.p} marca={prog.marca} /> : r !== undefined && <Progresso r={r} />}
        {sub && <p className="text-caption text-ink-muted mt-1">{sub}</p>}
      </div>
    </div>
  )
}

export function Painel({ titulo, nota, acao, children, className = '' }) {
  return (
    <section className={`rounded-xl border border-line bg-surface-raised p-4 ${className}`}>
      <div className="flex flex-wrap items-start justify-between gap-2 mb-3">
        <div><h3 className="text-sm font-semibold text-ink">{titulo}</h3>{nota && <p className="text-caption text-ink-muted">{nota}</p>}</div>
        {acao}
      </div>
      {children}
    </section>
  )
}

const MESES_TRIMESTRE = ['janeiro a março', 'abril a junho', 'julho a setembro', 'outubro a dezembro']

// Plano de negócios por trimestre. Cada trimestre diz o que é (realizado de
// previsto), em que estado está e, ao clicar, leva o filtro do topo para ele.
// Flips novos: marcos com data limite, para serem vendidos ainda no ano.
function MarcosFlips({ marcos, geral }) {
  return (
    <div className="mt-4">
      <p className="text-ui font-semibold text-ink">Flips novos: marcos</p>
      <p className="text-caption text-ink-muted mb-2">Flips assinados até cada data limite, para serem vendidos ainda no ano.</p>
      <div className="grid grid-cols-2 gap-1.5">
        {marcos.map((x, i) => {
          const s = !x.comecou ? 'na' : estado(x.r)
          return (
            <div key={i} title={`${x.feito} de ${x.alvo} Flips até ${x.lim.toLocaleDateString('pt-PT')}`} className="rounded-lg border border-line px-2 py-1.5">
              <span className="block text-caption text-ink-muted">Até {x.lim.toLocaleDateString('pt-PT', { day: 'numeric', month: 'short' })}{geral ? ` · ${x.c}` : ''}</span>
              <b className="block text-base text-ink num leading-tight">{x.comecou ? x.feito : '–'}<span className="text-caption font-normal text-ink-muted"> de {x.alvo}</span></b>
              <span className="block h-1 rounded bg-surface-muted overflow-hidden mt-1">
                <span className={`block h-full ${BARRA[s]}`} style={{ width: `${x.alvo ? Math.min(x.feito / x.alvo, 1) * 100 : 0}%` }} />
              </span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function Trimestres({ titulo = 'Cedências por trimestre', nomes = ['cedência prevista', 'cedências previstas'], plano, porCidade, realizado, atual, completo, comecou, selecionado, onTrimestre }) {
  const [foco, setFoco] = useState(null)
  const q0 = foco ?? selecionado ?? atual
  const estadoQ = q => (!comecou || q > atual ? 'por começar' : q < atual || completo ? 'concluído' : 'em curso')
  const r = realizado[q0]
  return (
    <div className="mt-4">
      <p className="text-ui font-semibold text-ink">{titulo}</p>
      <p className="text-caption text-ink-muted mb-2">Realizado de previsto no plano. Clica num trimestre para o abrir.</p>
      <div className="grid grid-cols-4 gap-1.5" onMouseLeave={() => setFoco(null)}>
        {plano.map((v, q) => {
          const feito = realizado[q], fut = feito == null
          const s = fut ? 'na' : estado(v ? feito / v : feito > 0 ? 1 : null)
          const ativo = q === q0
          return (
            <button key={q} type="button" disabled={fut} onClick={() => onTrimestre?.(q)}
              onMouseEnter={() => setFoco(q)} onFocus={() => setFoco(q)} onBlur={() => setFoco(null)}
              aria-label={`${q + 1}.º trimestre: ${fut ? 'por começar' : `${feito} de ${v} ${nomes[1]}`}`}
              className={`rounded-lg border px-2 py-1.5 text-left transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-default
                ${selecionado === q ? 'border-accent bg-accent/10' : ativo ? 'border-ink-muted' : 'border-line'} ${fut ? 'opacity-60' : 'hover:border-accent'}`}>
              <span className="block text-caption text-ink-muted">{q + 1}.º trim.</span>
              <b className="block text-base text-ink num leading-tight">{fut ? '–' : feito}<span className="text-caption font-normal text-ink-muted"> de {v}</span></b>
              <span className="block h-1 rounded bg-surface-muted overflow-hidden mt-1">
                <span className={`block h-full ${BARRA[s]}`} style={{ width: `${fut || !v ? 0 : Math.min(feito / v, 1) * 100}%` }} />
              </span>
            </button>
          )
        })}
      </div>
      <p className="text-caption text-ink-muted mt-2 min-h-[2.5em]" aria-live="polite">
        <b className="text-ink">{q0 + 1}.º trimestre ({MESES_TRIMESTRE[q0]}), {estadoQ(q0)}:</b>{' '}
        {r == null ? '' : `${r} de `}{plano[q0]} {nomes[plano[q0] === 1 ? 0 : 1]}{porCidade ? ` (${porCidade[q0]})` : ''}.
      </p>
    </div>
  )
}

const eur0 = v => `${Math.round(v).toLocaleString('pt-PT')} €`
const MODELO_CURTO = { Wholesaling: 'Cedência', CAEP: 'CAEP', 'Fix and Flip': 'Fix and Flip', 'Mediação Imobiliária': 'Mediação', 'Consultoria/Assessoria': 'Consultoria' }

// Lucro Líquido da Somnium Properties no ano: recebido, garantido para entrar
// no ano e o que falta angariar, contra o que devia estar garantido a esta data.
function LucroLiquido({ ano, linhas, objetivo, esperado, porCidade, medio, fase }) {
  const recebido = linhas.reduce((s, l) => s + l.recebido, 0), aReceber = linhas.reduce((s, l) => s + l.aReceber, 0)
  const garantido = recebido + aReceber, falta = Math.max(0, objetivo - garantido)
  const r = esperado ? garantido / esperado : null, s = estado(r)
  const dif = garantido - esperado
  const pc0 = v => `${Math.min(100, (v / Math.max(objetivo, garantido, 1)) * 100)}%`
  const status = !esperado ? 'Por começar' : s === 'ok' ? 'Dentro do ritmo' : s === 'warn' ? 'Ligeiramente atrás do ritmo' : s === 'bad' ? 'Atrás do ritmo' : 'Sem meta'
  const notas = l => [l.fonte === 'valor médio' && 'valor médio do objetivo', l.semData && 'sem data de venda', l.atraso && 'pagamento em atraso'].filter(Boolean).join(' · ')
  return (
    <Painel titulo={`Lucro Líquido da Somnium Properties em ${ano}`} nota={`Objetivo ${eur0(objetivo)}${porCidade ? ` (${porCidade})` : ''} · depois de IRC e derrama (20,25%)`}
      acao={<Badge tone={BADGE[s]}>{status}</Badge>}>
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          ['Recebido', recebido, 'bg-success', 'pagamentos já confirmados'],
          [`A receber em ${ano}`, aReceber, 'bg-accent', 'negócios feitos, com data neste ano'],
          ['Garantido', garantido, null, `esperado até hoje ${eur0(esperado)}`],
          ['Por angariar', falta, 'bg-surface-muted border border-line', medio ? `cerca de ${Math.ceil(falta / medio)} ${Math.ceil(falta / medio) === 1 ? 'negócio' : 'negócios'} ao valor médio` : ''],
        ].map(([t, v, cor, sub]) => (
          <div key={t}>
            <p className="text-overline uppercase font-medium text-ink-muted flex items-center gap-1.5">{cor && <span className={`inline-block w-2 h-2 rounded-sm ${cor}`} />}{t}</p>
            <p className={`font-display text-xl font-medium num ${t === 'Garantido' ? TEXTO[s] || 'text-ink' : 'text-ink'}`}>{eur0(v)}</p>
            <p className="text-caption text-ink-muted">{sub}</p>
          </div>
        ))}
      </div>
      <div className="relative mt-4">
        <div className="flex h-3 rounded bg-surface-muted overflow-hidden">
          <div className="bg-success" style={{ width: pc0(recebido) }} />
          <div className="bg-accent" style={{ width: pc0(aReceber) }} />
        </div>
        <div className="absolute -top-1 -bottom-1 border-l-2 border-ink" style={{ left: pc0(esperado) }} title={`Devia estar garantido até hoje: ${eur0(esperado)}`} />
      </div>
      <p className="text-caption text-ink-muted mt-1.5">
        {fase === 'futuro' ? 'O ano ainda não começou: conta já o que está garantido para entrar em ' + ano + '. ' : ''}
        {!esperado ? null : dif >= 0 ? <>Garantido acima do ritmo em <b className="text-success">{eur0(dif)}</b>.</> : <>Faltam <b className="text-danger">{eur0(-dif)}</b> para estar no ritmo.</>}
        {' '}A linha preta marca o que devia estar garantido até hoje.
      </p>
      {linhas.length > 0 && (
        <div className="overflow-x-auto mt-3 border-t border-line">
          <table className="w-full text-ui">
            <thead><tr className="text-caption text-ink-muted text-left">
              <th className="py-2 font-medium">Projeto</th><th className="py-2 font-medium">Modelo</th><th className="py-2 font-medium">Cidade</th><th className="py-2 font-medium text-right">Lucro bruto</th>
              <th className="py-2 font-medium text-right">Recebido</th><th className="py-2 font-medium text-right">A receber</th><th className="py-2 font-medium text-right">Próxima data</th><th className="py-2 font-medium pl-3">Nota</th>
            </tr></thead>
            <tbody>{linhas.map(l => (
              <tr key={l.id} className="border-t border-line">
                <td className="py-2 text-ink">{l.nome}</td><td className="py-2 text-ink-muted">{MODELO_CURTO[l.categoria] || l.categoria}</td><td className="py-2 text-ink-muted">{l.cidade || '—'}</td><td className="py-2 text-right num text-ink-muted">{l.bruto ? eur0(l.bruto) : '—'}</td>
                <td className="py-2 text-right num">{l.recebido ? eur0(l.recebido) : '—'}</td><td className="py-2 text-right num">{l.aReceber ? eur0(l.aReceber) : '—'}</td>
                <td className="py-2 text-right num text-ink-muted">{l.proxima ? l.proxima.toLocaleDateString('pt-PT') : '—'}</td>
                <td className={`py-2 pl-3 text-caption ${l.atraso ? 'text-danger' : 'text-ink-muted'}`}>{notas(l)}</td>
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
      <p className="text-caption text-ink-muted mt-3">Cada pagamento conta no ano da sua data. Numa cedência, o lucro bruto é a fee faturada e o Lucro Líquido é a fee menos 20,25%; ao valor médio do objetivo, uma cedência dá {eur0(LUCRO_POR_NEGOCIO.ced / (1 - TAXA_IMPOSTO))} de lucro bruto e {eur0(LUCRO_POR_NEGOCIO.ced)} de Lucro Líquido. No CAEP e no Fix and Flip entra a parte líquida da Somnium Properties na análise ativa. Projeto sem lucro calculado conta pelo valor médio do objetivo.</p>
    </Painel>
  )
}

// Gráfico do objetivo do ano: realizado acumulado por semana contra a meta.
// Partilhado pelo PRC-1 (negócios) e pelo PRC-3 (investidores fechados).
export function GraficoAcumulado({ titulo, nota, rotulo, m, meta, real, total, s, hoje, metaHoje, className }) {
  const mx = Math.max(total, ...real, 1) * 1.08
  const xy = (k, v) => `${((k + 0.5) / m.NW) * 100},${100 - (v / mx) * 100}`
  return (
    <Painel className={className} titulo={titulo} nota={nota}
      acao={<Badge tone={BADGE[s]}>{!m.W ? 'Por começar' : s === 'ok' ? 'Dentro do ritmo' : s === 'warn' ? 'Ligeiramente atrás do ritmo' : s === 'bad' ? 'Atrás do ritmo' : 'Sem meta'}</Badge>}>
      <div className="relative h-64">
        <div className="absolute inset-0" style={{ background: 'repeating-linear-gradient(to top, rgb(var(--line)) 0 1px, transparent 1px 25%)' }} />
        <svg className="absolute inset-0 w-full h-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none" aria-label={rotulo}>
          <polyline fill="none" stroke="rgb(var(--ink-muted))" strokeWidth="1.5" strokeDasharray="5 4" vectorEffect="non-scaling-stroke" points={meta.map((v, k) => xy(k, v)).join(' ')} />
          {real.length > 0 && <polygon fill="rgb(var(--accent) / 0.18)" points={`${xy(0, 0)} ${real.map((v, k) => xy(k, v)).join(' ')} ${xy(real.length - 1, 0)}`} />}
          <polyline fill="none" stroke="rgb(var(--accent))" strokeWidth="3" vectorEffect="non-scaling-stroke" points={real.map((v, k) => xy(k, v)).join(' ')} />
        </svg>
        {m.W > 0 && m.W < m.NW && (
          <div className="absolute top-0 bottom-0 border-l border-dashed border-ink-muted" style={{ left: `${((m.W - 0.5) / m.NW) * 100}%` }}>
            <span className={`absolute top-0 text-caption text-ink-muted whitespace-nowrap ${m.W / m.NW > 0.75 ? 'right-1' : 'left-1'}`}>Hoje: {hoje} de {nf(metaHoje, 1)}</span>
          </div>
        )}
      </div>
      <div className="flex text-caption text-ink-muted mt-1">{MESES_CURTOS.map(x => <span key={x} className="flex-1 text-center">{x}</span>)}</div>
      <div className="flex gap-4 text-caption text-ink-muted mt-2">
        <span className="inline-flex items-center gap-1.5"><span className="w-3.5 h-0.5 bg-accent" />Realizado</span>
        <span className="inline-flex items-center gap-1.5"><span className="w-3.5 border-t-2 border-dashed border-ink-muted" />Meta</span>
      </div>
    </Painel>
  )
}

export function ObjetivosDashboard({ vista = 'geral', regiao, alertas, ano, tipo: per, periodo: P, processos = [], onProcesso, onTrimestre }) {
  const loc = regiao === 'AMP' ? 'Porto' : regiao === 'Coimbra' ? 'Coimbra' : 'Geral'
  const [raw, setRaw] = useState(null)
  const [erro, setErro] = useState(null)
  const [met, setMet] = useState('visitas')

  useEffect(() => {
    let vivo = true
    const ler = () => apiFetch('/api/comercial/objetivos').then(r => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then(j => { if (vivo) { setRaw(j); setErro(null) } }).catch(e => { if (vivo) setErro(e.message) })
    ler()
    window.addEventListener('somnium:refresh', ler)
    return () => { vivo = false; window.removeEventListener('somnium:refresh', ler) }
  }, [])

  const m = useMemo(() => (raw ? construir(raw, ano) : null), [raw, ano])
  if (erro) return <p className="rounded-lg border border-danger/40 bg-danger/10 px-4 py-2 text-sm text-ink">Não foi possível ler os dados dos objetivos ({erro}).</p>
  if (!m) return <p className="text-sm text-ink-muted">A carregar os objetivos…</p>
  if (!P) return null

  const ks = P.ks, fim = ks[ks.length - 1]
  const curto = per === 'semana' || per === 'mes'
  const ate = n => Array.from({ length: n + 1 }, (_, k) => k)
  const locs = loc === 'Geral' ? CIDADES : [loc]
  const S = (key, lista, l = locs) => l.reduce((s, c) => s + lista.reduce((a, k) => a + (m.D[c][key][k] || 0), 0), 0)
  const T = (key, lista, l = locs) => l.reduce((s, c) => s + lista.reduce((a, k) => a + m.tw(c, key, k), 0), 0)
  // Metas «até hoje»: a semana em curso conta só os dias já passados; as futuras não contam.
  const hoje = new Date()
  const frac = k => (k < m.W - 1 ? 1 : k > m.W - 1 ? 0 : Math.min(1, (Math.floor((hoje - m.wk[k].s) / 86400000) + 1) / 7))
  const TA = (key, lista, l = locs) => l.reduce((s, c) => s + lista.reduce((a, k) => a + m.tw(c, key, k) * frac(k), 0), 0)
  const TNA = (lista, l = locs) => l.reduce((s, c) => s + lista.reduce((a, k) => a + m.tn(c, k) * frac(k), 0), 0)
  const fase = ks[0] >= m.W ? 'futuro' : ks.includes(m.W - 1) && frac(m.W - 1) < 1 ? 'curso' : 'fechado'
  const LIST = (key, lista) => locs.flatMap(c => lista.flatMap(k => m.D[c][key][k]))
  const ant = ks[0] - ks.length >= 0 ? ks.map(k => k - ks.length) : null
  const doAno = ate(fim)
  const anoMeta = locs.reduce((s, c) => s + NEGOCIOS_ANO[c].ced + NEGOCIOS_ANO[c].flip, 0)

  // 1. Cartões principais
  const negYtd = S('neg', doAno), negMeta = TNA(doAno)
  const tReceb = lista => T('recebC', lista) + T('recebP', lista)
  const tRecebA = lista => TA('recebC', lista) + TA('recebP', lista)
  const n1 = t => nf(t, t < 10 ? 1 : 0)
  const vol = (key, label, icon) => {
    const v = S(key, ks), t = key === 'receb' ? tReceb(ks) : T(key, ks), ta = key === 'receb' ? tRecebA(ks) : TA(key, ks)
    const meta = fase === 'futuro' ? `Meta do período ${n1(t)}` : fase === 'curso' ? `Meta até hoje ${n1(ta)} · do período ${n1(t)}` : `Meta ${n1(t)}`
    return <Cartao icon={icon} label={label} valor={nf(v)} fase={fase} r={fase === 'futuro' ? undefined : ta ? v / ta : null}
      prog={{ p: t ? v / t : 0, marca: fase === 'curso' && t ? ta / t : null }}
      sub={<>{meta}{ant && S(key, ant) > 0 && <> · <Variacao cur={v} prev={S(key, ant)} /></>}</>} />
  }

  // 2. Gráfico do objetivo (acumulado por semana, ano inteiro)
  let acR = 0, acM = 0
  const real = [], meta = []
  for (let k = 0; k < m.NW; k++) { acM += locs.reduce((s, c) => s + m.tn(c, k), 0); meta.push(acM); if (k < m.W) { acR += S('neg', [k]); real.push(acR) } }
  const sObj = m.W ? estado(negYtd / negMeta) : 'na'
  const negHoje = S('neg', ate(m.W - 1)), metaHoje = TNA(ate(m.W - 1))
  const qPlano = [0, 1, 2, 3].map(q => locs.reduce((s, c) => s + PLANO_CEDENCIAS[c][q], 0))
  // Marcos dos Flips: alvo acumulado até cada data limite e Flips feitos até lá (ou até hoje).
  const marcosF = []
  for (const c of locs) {
    let alvo = 0
    for (const x of m.marcos[c]) {
      alvo += x.n
      const ateK = Math.min(x.fim, m.W)
      const feito = S('flip', ate(ateK - 1), [c])
      const fechado = m.W >= x.fim, esperado = fechado ? alvo : alvo - x.n + x.porSemana * Math.max(0, Math.min(m.W, x.fim) - x.ini)
      marcosF.push({ c, alvo, feito, lim: x.lim, fechado, comecou: m.W > 0, r: esperado ? feito / esperado : null })
    }
  }

  // 3. Funil (Semana e Mês: últimos 90 dias)
  const kf = curto ? ate(fim).filter(k => k > fim - 13) : ks
  const f = k => S(k, kf), rc = f('recebC'), rp = f('recebP'), qc = f('qualC'), qp = f('qualP')
  const tQ = rc + rp ? (CONVERSAO.qualConsultores * rc + CONVERSAO.qualPortais * rp) / (rc + rp) : null
  const tEP = qc + qp ? (CONVERSAO.propostaConsultores * qc + CONVERSAO.propostaPortais * qp) / (qc + qp) : null
  const passos = [
    ['Recebidos', rc + rp], ['Qualificados', qc + qp, tQ], ['Visitas', f('visitas'), CONVERSAO.visita], ['Estudos', f('estudos'), CONVERSAO.estudo],
    ['Propostas', f('propostas'), tEP], ['Aceites', f('aceites'), CONVERSAO.aceite[loc]], ['Negócios', f('neg'), CONVERSAO.negocio[loc]],
  ]
  const fmx = Math.max(1, ...passos.map(p => p[1]))

  // 4. Ritmo semanal
  const kr = per === 'semana' ? ate(fim).filter(k => k > fim - 8) : ks
  const val = k => S(met, [k]), tgt = k => (met === 'receb' ? tReceb([k]) : T(met, [k]))
  const rmx = Math.max(1, ...kr.map(k => Math.max(val(k), tgt(k)))) * 1.1

  // 5. Cartões secundários
  const off = S('off', ks), rcP = S('recebC', ks)
  const nP = S('neg', ks), roiOk = S('roiOk', ks), roiSem = S('roiSem', ks)
  const aks = curto ? doAno : ks, av = S('aceites', aks), at = TA('aceites', aks)
  const pcN = S('pcN', ks), pcIn = S('pcIn', ks), pr = S('propostas', ks), dpIn = S('dpIn', ks), viN = S('viN', ks), viIn = S('viIn', ks), ac = S('aceites', ks), daIn = S('daIn', ks)

  // 6. Motivos e rede
  const mot = {}
  for (const x of m.motivos) if (locs.includes(x.c) && ks.includes(x.k)) { mot[x.motivo] = mot[x.motivo] || { n: 0, fases: {} }; mot[x.motivo].n++; mot[x.motivo].fases[x.fase] = (mot[x.motivo].fases[x.fase] || 0) + 1 }
  const motOrd = Object.entries(mot).sort((a, b) => b[1].n - a[1].n)
  const motTot = motOrd.reduce((s, [, v]) => s + v.n, 0), motMx = Math.max(1, ...motOrd.map(([, v]) => v.n))
  const parados = alertas?.imoveisParados || 0
  const geral = vista === 'geral', prazo = pc(PRAZOS.cumprimento)
  // 7. Lucro Líquido do ano (até ao fim do período escolhido)
  const linhasLL = lucroDoAno(raw.negocios, ano, P.ate < hoje ? P.ate : hoje, hoje).filter(l => loc === 'Geral' || l.cidade === loc)
  const objetivoLL = locs.reduce((s, c) => s + objetivoLucro(c), 0)
  const esperadoLL = locs.reduce((s, c) => s + LUCRO_EM_ANDAMENTO[c] + TNA(ate(Math.max(m.W - 1, 0)), [c]) * lucroMedioNegocio(c), 0)
  const medioLL = (objetivoLL - locs.reduce((s, c) => s + LUCRO_EM_ANDAMENTO[c], 0)) / anoMeta

  const linhaDiv = (nome, v, t) => (
    <div key={nome} className="mb-2.5">
      <div className="flex justify-between text-ui"><span className="text-ink">{nome}</span><b className="num">{v} / {t}</b></div>
      <Progresso r={t ? v / t : 0} cor="bg-accent" />
    </div>
  )
  const cedY = locs.reduce((s, c) => s + NEGOCIOS_ANO[c].ced, 0), flY = locs.reduce((s, c) => s + NEGOCIOS_ANO[c].flip, 0)

  return (
    <div className="flex flex-col gap-4 sm:gap-5">
      {parados > 0 && (
        <div role="alert" className="flex items-center gap-2.5 rounded-xl border border-danger/30 bg-danger/10 px-4 py-2.5 text-sm font-medium text-danger">
          <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
          {parados} {parados === 1 ? 'imóvel parado' : 'imóveis parados'}: marcar o próximo passo na ficha
        </div>
      )}

      {!geral && <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        <Cartao icon={Handshake} label="Negócios novos" valor={nf(negYtd)} extra={`de ${anoMeta}`} fase={m.W ? 'curso' : 'futuro'} r={m.W ? (negMeta ? negYtd / negMeta : null) : undefined}
          prog={{ p: anoMeta ? negYtd / anoMeta : 0, marca: m.W && anoMeta ? negMeta / anoMeta : null }}
          sub={m.W ? `Meta até hoje ${nf(negMeta, 1)} · acumulado no ano` : `Meta do ano ${anoMeta} · o ano começa a ${m.wk[0].s.toLocaleDateString('pt-PT', { day: 'numeric', month: 'long' })}`} />
        {vol('propostas', 'Propostas enviadas', Send)}
        {vol('visitas', 'Visitas com pré-estudo', MapPin)}
        {vol('receb', 'Imóveis recebidos', Inbox)}
      </div>}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
        <GraficoAcumulado className="lg:col-span-2" titulo={`Negócios novos em ${ano}`} nota={`${loc === 'Geral' ? 'Porto e Coimbra' : loc} · acumulado por semana`}
          rotulo="Negócios acumulados contra a meta" m={m} meta={meta} real={real} total={anoMeta} s={sObj} hoje={negHoje} metaHoje={metaHoje} />

        <Painel titulo="Divisão do objetivo" nota="Realizado e meta do ano">
          {loc === 'Geral' && CIDADES.map(c => linhaDiv(c, S('neg', doAno, [c]), NEGOCIOS_ANO[c].ced + NEGOCIOS_ANO[c].flip))}
          {linhaDiv('Cedências', S('ced', doAno), cedY)}
          {flY > 0 && linhaDiv('Flips', S('flip', doAno), flY)}
          {marcosF.length > 0 && <MarcosFlips marcos={marcosF} geral={loc === 'Geral'} />}
          <Trimestres plano={qPlano} porCidade={[0, 1, 2, 3].map(q => locs.map(c => `${c} ${PLANO_CEDENCIAS[c][q]}`).join(' · '))}
            realizado={[0, 1, 2, 3].map(q => { const l = ate(m.W - 1).filter(k => m.wk[k].q === q); return l.length ? S('ced', l) : null })}
            atual={m.W ? m.wk[m.W - 1].q : 0} completo={m.W >= m.NW} comecou={m.W > 0}
            selecionado={per === 'trimestre' ? m.wk[ks[0]].q : null} onTrimestre={onTrimestre} />
        </Painel>
      </div>

      {geral && <LucroLiquido ano={ano} linhas={linhasLL} objetivo={objetivoLL} esperado={esperadoLL} medio={medioLL} fase={m.W ? 'curso' : 'futuro'}
        porCidade={loc === 'Geral' ? CIDADES.map(c => `${c} ${eur0(objetivoLucro(c))}`).join(' · ') : null} />}

      {geral && <section aria-label="Processos" className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
        {processos.map(({ key, icon: Icon, codigo, nome, label, valor, count: n = 0 }) => (
          <button key={key} type="button" onClick={() => onProcesso?.(key)}
            className="group text-left rounded-xl border border-line bg-surface-raised p-4 flex items-start gap-3 hover:border-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-accent">
            <div className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0 bg-accent/10 text-accent"><Icon className="w-4 h-4" aria-hidden="true" /></div>
            <div className="min-w-0 flex-1">
              <p className="text-overline uppercase font-medium text-ink-muted">{codigo} · {nome}</p>
              <p className="font-display text-xl font-medium num leading-tight text-ink">{valor}</p>
              <p className="text-caption text-ink-muted mt-1">{label}{n ? <> · <span className="text-danger font-medium">{n} a precisar de ação</span></> : null}</p>
            </div>
            <ChevronRight className="w-4 h-4 text-ink-muted group-hover:text-accent self-center" aria-hidden="true" />
          </button>
        ))}
      </section>}

      {!geral && <>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        <Painel titulo="Funil de aquisição" nota="Imóveis por fase e conversão para a fase seguinte" acao={<Badge tone="gray">{curto ? 'Últimos 90 dias' : P.lab}</Badge>}>
          {passos.map(([nome, x, t], j) => {
            const c = j && passos[j - 1][1] ? x / passos[j - 1][1] : null, s = c != null && t ? estado(c / t) : 'na'
            return (
              <div key={nome} className="grid grid-cols-[92px_minmax(0,1fr)_40px_64px] items-center gap-2.5 text-ui mb-2">
                <span className="text-ink">{nome}</span>
                <div className="h-4 rounded bg-surface-muted overflow-hidden"><div className="h-full rounded bg-accent" style={{ width: `${Math.max(1, (x / fmx) * 100)}%` }} /></div>
                <b className="text-right num">{x}</b>
                <span className={`text-right font-semibold num leading-tight ${TEXTO[s]}`}>{j ? pc(c) : ''}<small className="block text-[11px] font-normal text-ink-muted">{j ? (t ? `meta ${pc(t)}` : 'sem meta') : ''}</small></span>
              </div>
            )
          })}
        </Painel>
        <Painel titulo="Ritmo semanal" nota={`${METRICAS.find(x => x.key === met).label} por semana`}
          acao={<Tabs variant="segmented" size="sm" items={METRICAS} value={met} onChange={setMet} />}>
          <div className="flex items-end gap-1 h-48 border-b border-line">
            {kr.map(k => (
              <div key={k} className="relative flex-1 h-full flex items-end" title={`Semana ${k + 1}: ${val(k)}, meta ${nf(tgt(k), 1)}`}>
                <div className={`w-full rounded-t ${per === 'semana' && k === fim ? 'bg-ink' : 'bg-accent'}`} style={{ height: `${(val(k) / rmx) * 100}%`, minHeight: 2 }} />
                <div className="absolute -left-px -right-px border-t-2 border-danger" style={{ bottom: `${(tgt(k) / rmx) * 100}%` }} />
              </div>
            ))}
          </div>
          <div className="flex gap-1 text-caption text-ink-muted mt-1">{kr.map((k, j) => <span key={k} className="flex-1 text-center overflow-hidden whitespace-nowrap">{kr.length > 12 && j % 2 ? '' : `S${k + 1}`}</span>)}</div>
        </Painel>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3">
        <Cartao compacto icon={KeyRound} label="Imóveis Off Market" valor={pc(rcP ? off / rcP : null)} extra={rcP ? `${off} de ${rcP}` : ''} r={rcP ? off / rcP / OFF_MARKET_MIN : null} sub="Meta 30% dos imóveis de consultores e parceiros" />
        <Cartao compacto icon={ShieldCheck} label="Dentro dos mínimos de ROI" valor={nP ? `${roiOk} de ${nP}` : '—'} s={nP ? (roiOk === nP ? 'ok' : 'bad') : 'na'}
          sub={nP ? `ROI ≥ ${ROI_MIN.total}% e anualizado ≥ ${ROI_MIN.anualizado}%, após impostos${roiSem ? ` · ${roiSem} sem análise ativa` : ''}` : 'Sem negócios no período'} />
        <Cartao compacto icon={CheckCircle2} label="Propostas aceites" fase={curto ? (m.W ? 'curso' : 'futuro') : fase} valor={nf(av)} extra={curto ? 'no ano' : ''} r={at ? av / at : null} sub={m.W ? `Meta ${curto ? 'até hoje ' : ''}${nf(at, 1)}` : `Meta do ano ${nf(locs.reduce((s, c) => s + METAS_ANUAIS[c].aceites, 0))}`} />
        <Cartao compacto icon={PhoneCall} label="Primeiro contacto em 24 horas" valor={pcN ? pc(pcIn / pcN) : '—'} extra={pcN ? `${pcIn} de ${pcN}` : ''} r={pcN ? pcIn / pcN / PRAZOS.cumprimento : null} sub={`Meta ${prazo} · mediana ${nf(mediana(LIST('pcDias', ks)), 1)} dias`} />
        <Cartao compacto icon={MapPin} label={`Primeira visita em ${PRAZOS.visitaHoras} horas`} valor={viN ? pc(viIn / viN) : '—'} extra={viN ? `${viIn} de ${viN}` : ''} r={viN ? viIn / viN / PRAZOS.cumprimento : null} sub={`Meta ${prazo} · mediana ${nf(mediana(LIST('viDias', ks)), 1)} dias`} />
        <Cartao compacto icon={FileText} label={`Proposta em ${PRAZOS.proposta} dias úteis`} valor={pr ? pc(dpIn / pr) : '—'} extra={pr ? `${dpIn} de ${pr}` : ''} r={pr ? dpIn / pr / PRAZOS.cumprimento : null} sub={`Meta ${prazo} · mediana ${nf(mediana(LIST('dpDias', ks)))} dias`} />
        <Cartao compacto icon={FileCheck} label={`Aceite em ${PRAZOS.aceite} dias úteis`} valor={ac ? pc(daIn / ac) : '—'} extra={ac ? `${daIn} de ${ac}` : ''} r={ac ? daIn / ac / PRAZOS.cumprimento : null} sub={ac ? `Meta ${prazo} · mediana ${nf(mediana(LIST('daDias', ks)))} dias` : 'Sem propostas aceites no período'} />
      </div>

      <div className="grid grid-cols-1 gap-3">
        <Painel titulo="Motivos de saída" nota="Imóveis descartados no período e fase em que saem mais vezes" acao={<Badge tone="gray">{motTot} imóveis</Badge>}>
          {motTot === 0 ? <p className="text-sm text-ink-muted">Sem imóveis descartados no período.</p> : motOrd.slice(0, 5).map(([nome, v]) => {
            const fase = Object.entries(v.fases).sort((a, b) => b[1] - a[1])[0][0]
            return (
              <div key={nome} className="mb-2.5">
                <div className="flex justify-between gap-2 text-ui"><span className="text-ink">{nome} <span className="text-caption text-ink-muted">· {fase}</span></span><b className="num">{v.n}</b></div>
                <div className="h-1.5 rounded bg-surface-muted overflow-hidden mt-1"><div className="h-full bg-ink/70" style={{ width: `${(v.n / motMx) * 100}%` }} /></div>
              </div>
            )
          })}
        </Painel>
      </div>

      <div className="flex flex-wrap gap-x-4 gap-y-1 text-caption text-ink-muted">
        <span><span className="inline-block w-2 h-2 rounded-full bg-success mr-1.5" />Na meta</span>
        <span><span className="inline-block w-2 h-2 rounded-full bg-warning mr-1.5" />70% a 99% da meta</span>
        <span><span className="inline-block w-2 h-2 rounded-full bg-danger mr-1.5" />Abaixo de 70%</span>
        <span><span className="inline-block w-2 h-2 rounded-full bg-ink-muted mr-1.5" />Sem meta</span>
      </div>
      </>}
    </div>
  )
}
