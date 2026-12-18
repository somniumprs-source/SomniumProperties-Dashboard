import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { BookOpen, Construction, Handshake, LayoutGrid, Wallet } from 'lucide-react'
import { Header } from '../components/layout/Header.jsx'
import { ErrorState } from '../components/ui/ErrorState.jsx'
import { ComercialDashboard } from '../components/dashboard/ComercialDashboard.jsx'
import { FinanceiroDashboard } from '../components/dashboard/FinanceiroDashboard.jsx'
import { ObrasDashboard } from '../components/dashboard/ObrasDashboard.jsx'
import { ObjetivosDashboard } from '../components/dashboard/ObjetivosDashboard.jsx'
import { Glossario } from '../components/dashboard/Glossario.jsx'
import { FichaProvider } from '../components/dashboard/Indicador.jsx'
import { useKPIs } from '../hooks/useKPIs.js'
import { KPISkeleton } from '../components/ui/Skeleton.jsx'
import { Tabs } from '../components/ui/Tabs.jsx'
import { apiFetch } from '../lib/api.js'
import { RegiaoToggle } from '../components/RegiaoBadge.jsx'
import { FiltroPeriodo } from '../components/dashboard/FiltroPeriodo.jsx'
import { ANO_OBJETIVOS } from '../lib/metas2027.js'
import { calendario, periodos, dataISO } from '../lib/objetivos2027.js'

// Escada do Dashboard: o filtro do topo (ano, período e, no cabeçalho, a
// cidade) vale para todos os separadores; a Visão geral abre primeiro e cada
// departamento tem os mesmos nomes do menu (navConfig.js).
const DEPT_TABS = [
  { key: 'objetivos',  label: 'Visão geral',               icon: LayoutGrid },
  { key: 'comercial',  label: 'Departamento Comercial',    icon: Handshake },
  { key: 'obras',      label: 'Departamento de Obras',     icon: Construction },
  { key: 'financeiro', label: 'Departamento Financeiro',   icon: Wallet },
]

const REFRESH_INTERVAL_MS = 30_000

const REGIAO_STORAGE_KEY = 'somnium.regiao.dashboard'
function readRegiaoFromStorage() {
  try {
    const r = sessionStorage.getItem(REGIAO_STORAGE_KEY)
    return r === 'Coimbra' || r === 'AMP' ? r : null
  } catch { return null }
}

const hora = (t) => (t ? new Date(t).toLocaleTimeString('pt-PT', { hour: '2-digit', minute: '2-digit' }) : null)

// Lê um bloco e guarda a resposta; `pedidos` impede uma resposta antiga de
// sobrepor um filtro mais recente. A hora só avança quando a leitura corre bem.
async function lerBloco(pedidos, chave, url, opcoes, setDados, setEstado) {
  const pedido = (pedidos.current[chave] = (pedidos.current[chave] || 0) + 1)
  try {
    const r = await apiFetch(url, opcoes)
    const j = r.ok ? await r.json() : null
    if (pedido !== pedidos.current[chave]) return
    if (!j || j.error) throw new Error(j?.error || `HTTP ${r.status}`)
    setDados(j)
    setEstado(e => ({ ...e, [chave]: { em: Date.now(), erro: false } }))
  } catch {
    if (pedido === pedidos.current[chave]) setEstado(e => ({ ...e, [chave]: { ...e[chave], erro: true } }))
  }
}

const NOMES_BLOCO = { dash: 'Comercial e Financeiro', analises: 'Análises de rentabilidade', pulse: 'alertas' }

export function Dashboard() {
  const [dept, setDept] = useState('objetivos')
  // Filtro do topo. Antes de 2027 abre no ano corrente, em teste contra as
  // metas de 2027; a partir daí, nos anos com objetivos até ao corrente.
  const anoAtual = new Date().getFullYear()
  const listaAnos = anoAtual < ANO_OBJETIVOS ? [ANO_OBJETIVOS, anoAtual] : Array.from({ length: anoAtual - ANO_OBJETIVOS + 1 }, (_, k) => anoAtual - k)
  const anos = listaAnos.map(a => ({ key: a, label: a < ANO_OBJETIVOS ? `${a} (teste)` : String(a) }))
  const [ano, setAno] = useState(anoAtual)
  const [periodo, setPeriodo] = useState('semana')
  const [indices, setIndices] = useState({})
  const cal = useMemo(() => calendario(ano), [ano])
  const lista = useMemo(() => periodos(cal, periodo), [cal, periodo])
  const iPer = lista.length ? Math.min(Math.max(indices[`${ano}:${periodo}`] ?? lista.length - 1, 0), lista.length - 1) : -1
  const P = lista[iPer] || null
  const irPara = (i) => setIndices(x => ({ ...x, [`${ano}:${periodo}`]: i }))
  const de = P ? dataISO(P.de) : '', ate = P ? dataISO(P.ate) : ''
  const [dashData, setDashData] = useState(null)
  const [regiao, setRegiaoState] = useState(() => readRegiaoFromStorage())
  const setRegiao = (r) => {
    setRegiaoState(r)
    try {
      if (r) sessionStorage.setItem(REGIAO_STORAGE_KEY, r)
      else sessionStorage.removeItem(REGIAO_STORAGE_KEY)
    } catch {}
  }
  const { kpis, loading, error, refresh: refreshKpis } = useKPIs(regiao)
  const [pulse, setPulse] = useState(null)
  const [analises, setAnalises] = useState(null)
  const [blocos, setBlocos] = useState({})
  const inFlightRef = useRef(false)
  const pedidosRef = useRef({})

  const lerDash = useCallback((fresco) => lerBloco(pedidosRef, 'dash',
    `/api/comercial/dashboard?periodo=${periodo}${de ? `&de=${de}&ate=${ate}` : ''}${fresco ? `&_t=${Date.now()}` : ''}`, { regiao }, setDashData, setBlocos), [periodo, de, ate, regiao])
  const lerSecundarios = useCallback(() => Promise.all([
    lerBloco(pedidosRef, 'pulse', '/api/weekly-pulse', { regiao }, setPulse, setBlocos),
    lerBloco(pedidosRef, 'analises', '/api/crm/analises-kpis', {}, setAnalises, setBlocos),
  ]), [regiao])

  const refreshAll = useCallback(async (fresco = false) => {
    if (inFlightRef.current) return
    inFlightRef.current = true
    try {
      await Promise.all([refreshKpis(), lerSecundarios(), lerDash(fresco)])
    } finally {
      inFlightRef.current = false
    }
  }, [refreshKpis, lerSecundarios, lerDash])

  // Clique manual no botão "Atualizar": re-sincroniza os campos derivados
  // (ROI, ROI anualizado, VVR, custo de obra) das análises activas para os
  // imóveis no servidor e só depois recarrega, sem usar a cache do servidor.
  // O polling/visibilidade continuam a usar refreshAll (sem sync) para não
  // escrever na BD a cada ciclo.
  const refreshManual = useCallback(async () => {
    try {
      await apiFetch('/api/crm/sync-derivados', { method: 'POST' })
    } catch { /* se o sync falhar, recarrega na mesma os dados */ }
    await refreshAll(true)
  }, [refreshAll])

  useEffect(() => { lerSecundarios() }, [lerSecundarios])
  useEffect(() => { lerDash() }, [lerDash])

  // Polling, visibilidade do tab e evento global de mutacao.
  // (Removido window.focus: duplicava visibilitychange e gerava spike ao voltar a tab.)
  useEffect(() => {
    const atualizar = () => refreshAll()
    const interval = setInterval(() => { if (!document.hidden) atualizar() }, REFRESH_INTERVAL_MS)
    const onVisible = () => { if (!document.hidden) atualizar() }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('somnium:refresh', atualizar)
    return () => {
      clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('somnium:refresh', atualizar)
    }
  }, [refreshAll])

  const finKpis = kpis?.financeiro
  const comKpis = kpis?.comercial
  const blocosComErro = Object.keys(NOMES_BLOCO).filter(k => blocos[k]?.erro)

  // A hora apresentada é a da leitura bem-sucedida mais antiga.
  const leituras = [kpis?.updatedAt && new Date(kpis.updatedAt).getTime(), blocos.dash?.em, blocos.pulse?.em, blocos.analises?.em].filter(Boolean)
  const updatedAt = leituras.length ? hora(Math.min(...leituras)) : null

  // Contagem de situações a precisar de ação em cada departamento.
  const alertas = pulse?.alertas
  const contar = (...v) => v.reduce((a, b) => a + (b || 0), 0) || null
  const abas = DEPT_TABS.map(t => ({
    ...t,
    count: {
      objetivos: contar(alertas?.imoveisParados),
      comercial: contar(dashData?.funil?.backlogPorContactar, alertas?.imoveisParados, alertas?.investSemContacto, alertas?.consFollowUpAtrasado, alertas?.classesPorValidar24h, alertas?.apresentacoesADesmarcar),
      obras: contar(dashData?.obras?.fases?.atrasadas),
      financeiro: contar(finKpis?.tranchesAtrasadas?.length),
    }[t.key] ?? undefined,
  }))

  return (
    <FichaProvider>
      <Header
        title="Dashboard"
        subtitle={updatedAt ? `Última leitura completa: ${updatedAt}` : 'A carregar dados...'}
        onRefresh={refreshManual}
        loading={loading}
        regiao={<RegiaoToggle value={regiao} onChange={setRegiao} />}
      />
      <div className="p-4 sm:p-6 flex flex-col gap-4 sm:gap-6">
        {error && (
          <ErrorState compact title="Não foi possível carregar os indicadores" error={error} onRetry={refreshManual} />
        )}
        {blocosComErro.length > 0 && (
          <p role="alert" className="rounded-lg border border-danger/40 bg-danger/10 px-4 py-2 text-sm text-ink">
            Sem leitura de {blocosComErro.map(k => NOMES_BLOCO[k]).join(', ')}. Os valores visíveis podem estar desatualizados.
          </p>
        )}

        {/* Skeleton inicial — só aparece no primeiro boot. Em refresh subsequente
            os números antigos ficam visíveis sem flash. */}
        {loading && !error && !dashData && !kpis && <KPISkeleton count={8} />}

        <FiltroPeriodo anos={anos} ano={ano} onAno={setAno} tipo={periodo} onTipo={setPeriodo} periodo={P}
          temAnterior={iPer > 0} temSeguinte={iPer >= 0 && iPer < lista.length - 1}
          onAnterior={() => irPara(iPer - 1)} onSeguinte={() => irPara(iPer + 1)} />

        <div className="flex flex-wrap items-center justify-between gap-3">
          <Tabs variant="underline" items={abas} value={dept} onChange={setDept} className="max-w-full" />
          <button
            type="button"
            aria-pressed={dept === 'glossario'}
            onClick={() => setDept('glossario')}
            className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-accent ${dept === 'glossario' ? 'border-accent ring-1 ring-accent text-ink' : 'border-line text-ink-muted hover:text-ink'}`}>
            <BookOpen className="w-4 h-4" aria-hidden="true" />
            Glossário
          </button>
        </div>

        {!P && dept !== 'glossario' ? (
          <p className="rounded-xl border border-line bg-surface-raised px-4 py-6 text-sm text-ink-muted text-center">
            O ano de {ano} começa a {cal.wk[0].s.toLocaleDateString('pt-PT', { day: 'numeric', month: 'long' })}. Até lá, escolhe {anoAtual} (teste) para ver os dados reais deste ano contra as metas de {ANO_OBJETIVOS}.
          </p>
        ) : <>
          {dept === 'objetivos' && <ObjetivosDashboard regiao={regiao} alertas={alertas} ano={ano} tipo={periodo} periodo={P}
            departamentos={{ dash: dashData, finKpis, abas }} onDepartamento={setDept}
            onTrimestre={(q) => { setPeriodo('trimestre'); setIndices(x => ({ ...x, [`${ano}:trimestre`]: q })) }} />}
          {dept === 'comercial' && <ComercialDashboard data={dashData} comKpis={comKpis} alertas={alertas} />}
          {dept === 'obras' && <ObrasDashboard data={dashData} />}
          {dept === 'financeiro' && <FinanceiroDashboard data={dashData} finKpis={finKpis} analises={analises} />}
        </>}
        {dept === 'glossario' && <Glossario />}

      </div>
    </FichaProvider>
  )
}
