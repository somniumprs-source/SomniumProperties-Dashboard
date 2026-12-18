// Separador «Visão geral» do Dashboard (topo da escada): objetivo do ano, OKR-1
// do PRC-1, KPI de suporte e um indicador por departamento. Os OKR dos outros
// processos (PRC-2, PRC-3) entram quando cada processo estiver fechado. Ano, período e
// cidade vêm do filtro do topo e do cabeçalho, comuns a todos os separadores.
// Desenho validado na página de teste a 18/12/2026.
import { useEffect, useMemo, useState } from 'react'
import {
  Handshake, Send, MapPin, Inbox, KeyRound, ShieldCheck, CheckCircle2, PhoneCall, FileText, FileCheck,
  AlertTriangle, ArrowUpRight, ArrowDownRight, ArrowRight, Construction, Wallet, ChevronRight,
} from 'lucide-react'
import { EUR } from '../../constants.js'
import { Tabs } from '../ui/Tabs.jsx'
import { Badge } from '../ui/Badge.jsx'
import { apiFetch } from '../../lib/api.js'
import {
  CIDADES, NEGOCIOS_ANO, PLANO_NEGOCIOS, META_AMBICIOSA, GATILHO, CONSULTORES, CONVERSAO, OFF_MARKET_MIN, PRAZOS,
} from '../../lib/metas2027.js'
import { construir, mediana } from '../../lib/objetivos2027.js'

const METRICAS = [{ key: 'receb', label: 'Imóveis' }, { key: 'visitas', label: 'Visitas' }, { key: 'propostas', label: 'Propostas' }]
const MESES_CURTOS = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']

const nf = (n, d = 0) => (n == null || !isFinite(n) ? '—' : n.toLocaleString('pt-PT', { maximumFractionDigits: d }))
const pc = v => (v == null || !isFinite(v) ? '—' : `${Math.round(v * 100)}%`)
const estado = r => (r == null || !isFinite(r) ? 'na' : r >= 1 ? 'ok' : r >= 0.7 ? 'warn' : 'bad')
const ICON_TOM = { ok: 'bg-success/10 text-success', warn: 'bg-warning/10 text-warning', bad: 'bg-danger/10 text-danger', na: 'bg-surface-muted text-ink-muted' }
const BARRA = { ok: 'bg-success', warn: 'bg-warning', bad: 'bg-danger', na: 'bg-ink-muted' }
const TEXTO = { ok: 'text-success', warn: 'text-warning', bad: 'text-danger', na: '' }
const BADGE = { ok: 'green', warn: 'yellow', bad: 'red', na: 'gray' }

function Progresso({ r, cor }) {
  const s = estado(r)
  return (
    <div className="h-1 rounded bg-surface-muted overflow-hidden mt-2">
      <div className={`h-full ${cor || BARRA[s]}`} style={{ width: `${r == null || !isFinite(r) ? 0 : Math.min(r, 1) * 100}%` }} />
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
function Cartao({ icon: Icon, label, valor, extra, r, s, sub, compacto }) {
  const tom = s ?? estado(r)
  return (
    <div className={`rounded-xl border border-line bg-surface-raised ${compacto ? 'p-3.5' : 'p-4'} flex items-start gap-3`}>
      <div className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 ${ICON_TOM[tom]}`}><Icon className="w-4 h-4" aria-hidden="true" /></div>
      <div className="min-w-0 flex-1">
        <p className="text-overline uppercase font-medium text-ink-muted">{label}</p>
        <p className={`font-display ${compacto ? 'text-xl' : 'text-2xl'} font-medium num leading-tight text-ink`}>
          {valor}{extra && <span className="text-ui text-ink-muted font-normal"> {extra}</span>}
        </p>
        {r !== undefined && <Progresso r={r} />}
        {sub && <p className="text-caption text-ink-muted mt-1">{sub}</p>}
      </div>
    </div>
  )
}

function Painel({ titulo, nota, acao, children, className = '' }) {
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
function Trimestres({ plano, porCidade, realizado, atual, completo, selecionado, onTrimestre }) {
  const [foco, setFoco] = useState(null)
  const q0 = foco ?? selecionado ?? atual
  const estadoQ = q => (q < atual || completo ? 'concluído' : q === atual ? 'em curso' : 'por começar')
  const r = realizado[q0]
  return (
    <div className="mt-4">
      <p className="text-ui font-semibold text-ink">Negócios por trimestre</p>
      <p className="text-caption text-ink-muted mb-2">Realizado de previsto no plano. Clica num trimestre para o abrir.</p>
      <div className="grid grid-cols-4 gap-1.5" onMouseLeave={() => setFoco(null)}>
        {plano.map((v, q) => {
          const feito = realizado[q], fut = feito == null
          const s = fut ? 'na' : estado(v ? feito / v : feito > 0 ? 1 : null)
          const ativo = q === q0
          return (
            <button key={q} type="button" disabled={fut} onClick={() => onTrimestre?.(q)}
              onMouseEnter={() => setFoco(q)} onFocus={() => setFoco(q)} onBlur={() => setFoco(null)}
              aria-label={`${q + 1}.º trimestre: ${fut ? 'por começar' : `${feito} de ${v} negócios`}`}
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
        {r == null ? `${plano[q0]} ${plano[q0] === 1 ? 'negócio previsto' : 'negócios previstos'}` : `${r} de ${plano[q0]} ${plano[q0] === 1 ? 'negócio previsto' : 'negócios previstos'}`} ({porCidade[q0]}).
      </p>
    </div>
  )
}

export function ObjetivosDashboard({ regiao, alertas, ano, tipo: per, periodo: P, departamentos, onDepartamento, onTrimestre }) {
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
  if (!m.W || !P) return null

  const ks = P.ks, fim = ks[ks.length - 1]
  const curto = per === 'semana' || per === 'mes'
  const ate = n => Array.from({ length: n + 1 }, (_, k) => k)
  const locs = loc === 'Geral' ? CIDADES : [loc]
  const S = (key, lista, l = locs) => l.reduce((s, c) => s + lista.reduce((a, k) => a + (m.D[c][key][k] || 0), 0), 0)
  const T = (key, lista, l = locs) => l.reduce((s, c) => s + lista.reduce((a, k) => a + m.tw(c, key, k), 0), 0)
  const TN = (lista, l = locs) => l.reduce((s, c) => s + lista.reduce((a, k) => a + m.tn(c, k), 0), 0)
  const LIST = (key, lista) => locs.flatMap(c => lista.flatMap(k => m.D[c][key][k]))
  const ant = ks[0] - ks.length >= 0 ? ks.map(k => k - ks.length) : null
  const doAno = ate(fim)
  const anoMeta = locs.reduce((s, c) => s + NEGOCIOS_ANO[c].ced + NEGOCIOS_ANO[c].flip, 0)

  // 1. Cartões principais
  const negYtd = S('neg', doAno), negMeta = TN(doAno)
  const tReceb = lista => T('recebC', lista) + T('recebP', lista)
  const vol = (key, label, icon) => {
    const v = S(key, ks), t = key === 'receb' ? tReceb(ks) : T(key, ks)
    return <Cartao icon={icon} label={label} valor={nf(v)} r={v / t} sub={<>Meta {nf(t, t < 10 ? 1 : 0)}{ant && S(key, ant) > 0 && <> · <Variacao cur={v} prev={S(key, ant)} /></>}</>} />
  }

  // 2. Gráfico do objetivo (acumulado por semana, ano inteiro)
  let acR = 0, acM = 0
  const real = [], meta = []
  for (let k = 0; k < m.NW; k++) { acM += locs.reduce((s, c) => s + m.tn(c, k), 0); meta.push(acM); if (k < m.W) { acR += S('neg', [k]); real.push(acR) } }
  const mx = Math.max(anoMeta, ...real, 1) * 1.08
  const xy = (k, v) => `${((k + 0.5) / m.NW) * 100},${100 - (v / mx) * 100}`
  const sObj = estado(negYtd / negMeta)
  const negHoje = S('neg', ate(m.W - 1)), metaHoje = TN(ate(m.W - 1))
  const qPlano = [0, 1, 2, 3].map(q => locs.reduce((s, c) => s + PLANO_NEGOCIOS[c][q], 0))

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
  const aks = curto ? doAno : ks, av = S('aceites', aks), at = T('aceites', aks)
  const pcN = S('pcN', ks), pcIn = S('pcIn', ks), pr = S('propostas', ks), dpIn = S('dpIn', ks), ac = S('aceites', ks), daIn = S('daIn', ks)

  // 6. Motivos e rede
  const mot = {}
  for (const x of m.motivos) if (locs.includes(x.c) && ks.includes(x.k)) { mot[x.motivo] = mot[x.motivo] || { n: 0, fases: {} }; mot[x.motivo].n++; mot[x.motivo].fases[x.fase] = (mot[x.motivo].fases[x.fase] || 0) + 1 }
  const motOrd = Object.entries(mot).sort((a, b) => b[1].n - a[1].n)
  const motTot = motOrd.reduce((s, [, v]) => s + v.n, 0), motMx = Math.max(1, ...motOrd.map(([, v]) => v.n))
  const consGeral = CIDADES.reduce((s, c) => s + m.consAtivos(c, m.W - 1), 0)
  const diasGatilho = Math.ceil((new Date(GATILHO.data) - new Date()) / 86400000)
  const parados = alertas?.imoveisParados || 0
  const dash = departamentos?.dash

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

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        <Cartao icon={Handshake} label="Negócios novos" valor={nf(negYtd)} extra={`de ${anoMeta}`} r={negMeta ? negYtd / negMeta : null} sub={`Meta até à data ${nf(negMeta, 1)} · acumulado no ano`} />
        {vol('propostas', 'Propostas enviadas', Send)}
        {vol('visitas', 'Visitas com pré-estudo', MapPin)}
        {vol('receb', 'Imóveis recebidos', Inbox)}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3">
        <Painel className="lg:col-span-2" titulo={`Negócios novos em ${ano}`} nota={`${loc === 'Geral' ? 'Porto e Coimbra' : loc} · acumulado por semana`}
          acao={<Badge tone={BADGE[sObj]}>{sObj === 'ok' ? 'Acima do ritmo' : sObj === 'warn' ? 'Ligeiramente atrás' : sObj === 'bad' ? 'Atrás do ritmo' : 'Sem meta'}</Badge>}>
          <div className="relative h-64">
            <div className="absolute inset-0" style={{ background: 'repeating-linear-gradient(to top, rgb(var(--line)) 0 1px, transparent 1px 25%)' }} />
            <svg className="absolute inset-0 w-full h-full overflow-visible" viewBox="0 0 100 100" preserveAspectRatio="none" aria-label="Negócios acumulados contra a meta">
              <polyline fill="none" stroke="rgb(var(--ink-muted))" strokeWidth="1.5" strokeDasharray="5 4" vectorEffect="non-scaling-stroke" points={meta.map((v, k) => xy(k, v)).join(' ')} />
              {real.length > 0 && <polygon fill="rgb(var(--accent) / 0.18)" points={`${xy(0, 0)} ${real.map((v, k) => xy(k, v)).join(' ')} ${xy(real.length - 1, 0)}`} />}
              <polyline fill="none" stroke="rgb(var(--accent))" strokeWidth="3" vectorEffect="non-scaling-stroke" points={real.map((v, k) => xy(k, v)).join(' ')} />
            </svg>
            {m.W < m.NW && (
              <div className="absolute top-0 bottom-0 border-l border-dashed border-ink-muted" style={{ left: `${((m.W - 0.5) / m.NW) * 100}%` }}>
                <span className={`absolute top-0 text-caption text-ink-muted whitespace-nowrap ${m.W / m.NW > 0.75 ? 'right-1' : 'left-1'}`}>Hoje: {negHoje} de {nf(metaHoje, 1)}</span>
              </div>
            )}
          </div>
          <div className="flex text-caption text-ink-muted mt-1">{MESES_CURTOS.map(x => <span key={x} className="flex-1 text-center">{x}</span>)}</div>
          <div className="flex gap-4 text-caption text-ink-muted mt-2">
            <span className="inline-flex items-center gap-1.5"><span className="w-3.5 h-0.5 bg-accent" />Realizado</span>
            <span className="inline-flex items-center gap-1.5"><span className="w-3.5 border-t-2 border-dashed border-ink-muted" />Meta</span>
          </div>
        </Painel>

        <Painel titulo="Divisão do objetivo" nota="Realizado e meta do ano">
          {loc === 'Geral' && CIDADES.map(c => linhaDiv(c, S('neg', doAno, [c]), NEGOCIOS_ANO[c].ced + NEGOCIOS_ANO[c].flip))}
          {linhaDiv('Cedências', S('ced', doAno), cedY)}
          {flY > 0 && linhaDiv('Flips', S('flip', doAno), flY)}
          <Trimestres plano={qPlano} porCidade={[0, 1, 2, 3].map(q => locs.map(c => `${c} ${PLANO_NEGOCIOS[c][q]}`).join(' · '))}
            realizado={[0, 1, 2, 3].map(q => { const l = ate(m.W - 1).filter(k => m.wk[k].q === q); return l.length ? S('neg', l) : null })}
            atual={m.W ? m.wk[m.W - 1].q : 0} completo={m.W >= m.NW}
            selecionado={per === 'trimestre' ? m.wk[ks[0]].q : null} onTrimestre={onTrimestre} />
          <ul className="mt-3 border-t border-line text-ui">
            {loc === 'Geral' ? <>
              <li className="flex justify-between py-2 gap-2"><b className="text-ink">Meta ambiciosa ({META_AMBICIOSA.Geral})</b>{diasGatilho > 0 && <Badge tone="gray">decide-se em {diasGatilho} dias</Badge>}</li>
              <li className="flex justify-between py-2 border-t border-line"><span className="text-ink-muted">Consultores ativos</span><b className={consGeral >= GATILHO.consultores ? 'text-success' : 'text-warning'}>{consGeral} de {GATILHO.consultores}</b></li>
            </> : <>
              <li className="flex justify-between py-2"><span className="text-ink-muted">Consultores ativos</span><b className="num">{m.consAtivos(loc, m.W - 1)} <span className="font-normal text-ink-muted">meta {CONSULTORES[loc][1]} em junho</span></b></li>
              <li className="flex justify-between py-2 border-t border-line"><span className="text-ink-muted">Meta ambiciosa</span><b>{META_AMBICIOSA[loc]} negócios</b></li>
            </>}
          </ul>
        </Painel>
      </div>

      <section aria-label="Departamentos" className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        {[
          { key: 'comercial', icon: Handshake, nome: 'Departamento Comercial', label: 'Pipeline ponderado', valor: dash ? EUR(dash.pipelinePonderado) : '—' },
          { key: 'obras', icon: Construction, nome: 'Departamento de Obras', label: 'Projetos ativos', valor: dash?.obras ? nf(dash.obras.negociosAtivos) : '—' },
          { key: 'financeiro', icon: Wallet, nome: 'Departamento Financeiro', label: 'Lucro realizado', valor: departamentos?.finKpis ? EUR(departamentos.finKpis.lucroRealTotal) : '—' },
        ].map(({ key, icon: Icon, nome, label, valor }) => {
          const n = departamentos?.abas?.find(t => t.key === key)?.count || 0
          return (
            <button key={key} type="button" onClick={() => onDepartamento?.(key)}
              className="group text-left rounded-xl border border-line bg-surface-raised p-4 flex items-start gap-3 hover:border-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-accent">
              <div className="w-9 h-9 rounded-lg flex items-center justify-center shrink-0 bg-accent/10 text-accent"><Icon className="w-4 h-4" aria-hidden="true" /></div>
              <div className="min-w-0 flex-1">
                <p className="text-overline uppercase font-medium text-ink-muted">{nome}</p>
                <p className="font-display text-xl font-medium num leading-tight text-ink">{valor}</p>
                <p className="text-caption text-ink-muted mt-1">{label} · <span className={n ? 'text-danger font-medium' : ''}>{n ? `${n} a precisar de ação` : 'nada a precisar de ação'}</span></p>
              </div>
              <ChevronRight className="w-4 h-4 text-ink-muted group-hover:text-accent self-center" aria-hidden="true" />
            </button>
          )
        })}
      </section>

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
          sub={nP ? `ROI ≥ 20% e anualizado ≥ 30%, após impostos${roiSem ? ` · ${roiSem} sem análise ativa` : ''}` : 'Sem negócios no período'} />
        <Cartao compacto icon={CheckCircle2} label="Propostas aceites" valor={nf(av)} extra={curto ? 'no ano' : ''} r={at ? av / at : null} sub={`Meta ${curto ? 'até à data ' : ''}${nf(at, 1)}`} />
        <Cartao compacto icon={PhoneCall} label="Primeiro contacto em 1 dia útil" valor={pcN ? pc(pcIn / pcN) : '—'} extra={pcN ? `${pcIn} de ${pcN}` : ''} r={pcN ? pcIn / pcN / PRAZOS.cumprimento : null} sub={`Meta 90% · mediana ${nf(mediana(LIST('pcDias', ks)), 1)} dias`} />
        <Cartao compacto icon={FileText} label="Proposta em 10 dias úteis" valor={pr ? pc(dpIn / pr) : '—'} extra={pr ? `${dpIn} de ${pr}` : ''} r={pr ? dpIn / pr / PRAZOS.cumprimento : null} sub={`Meta 90% · mediana ${nf(mediana(LIST('dpDias', ks)))} dias`} />
        <Cartao compacto icon={FileCheck} label="Aceite em 15 dias úteis" valor={ac ? pc(daIn / ac) : '—'} extra={ac ? `${daIn} de ${ac}` : ''} r={ac ? daIn / ac / PRAZOS.cumprimento : null} sub={ac ? `Meta 90% · mediana ${nf(mediana(LIST('daDias', ks)))} dias` : 'Sem propostas aceites no período'} />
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
    </div>
  )
}
