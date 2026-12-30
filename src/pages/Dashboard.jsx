import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { BookOpen, Building2, ClipboardList, Construction, FileSignature, Handshake, KeyRound, Users } from 'lucide-react'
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
import { ProcessoKpis } from '../components/dashboard/ProcessoKpis.jsx'
import { OkrInvestidores } from '../components/dashboard/OkrInvestidores.jsx'
import { Bloco, pctOuNulo } from '../components/dashboard/_shared.jsx'
import { PROCESSOS } from '../lib/processos.js'
import { EUR } from '../constants.js'
import { ANO_OBJETIVOS } from '../lib/metas2027.js'
import { calendario, periodos, dataISO } from '../lib/objetivos2027.js'

// Separadores por processo (decisão de 30/12/2026): a Visão geral abre primeiro,
// com o objetivo do ano e as finanças da empresa, transversais aos processos; cada
// PRC tem os seus OKR e KPI. O filtro do topo vale para todos.
const ICONES = { prc1: Building2, prc2: Handshake, prc3: Users, prc4: FileSignature, prc5: Construction, prc6: KeyRound, prc7: ClipboardList }
// Sem ícones, para os oito separadores caberem num ecrã de portátil.
const ABAS = [
  { key: 'geral', label: 'Visão geral' },
  ...PROCESSOS.map(p => ({ key: p.key, label: `${p.codigo} ${p.curto}` })),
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
  const [aba, setAba] = useState('geral')
  // Filtro do topo: só anos com objetivos, de 2027 até ao corrente. Antes de
  // 2027 começar abre já em 2027, com os períodos «por começar» (decisão de 18/12/2026).
  const anoAtual = new Date().getFullYear()
  const anoInicial = Math.max(anoAtual, ANO_OBJETIVOS)
  const anos = Array.from({ length: anoInicial - ANO_OBJETIVOS + 1 }, (_, k) => anoInicial - k).map(a => ({ key: a, label: String(a) }))
  const [ano, setAno] = useState(anoInicial)
  const [periodo, setPeriodo] = useState('semana')
  const [indices, setIndices] = useState({})
  const cal = useMemo(() => calendario(ano), [ano])
  const lista = useMemo(() => periodos(cal, periodo), [cal, periodo])
  const iPer = lista.length ? Math.min(Math.max(indices[`${ano}:${periodo}`] ?? lista.length - 1, 0), lista.length - 1) : -1
  const P = lista[iPer] || null
  const irPara = (i) => setIndices(x => ({ ...x, [`${ano}:${periodo}`]: i }))
  const abrirTrimestre = (q) => { setPeriodo('trimestre'); setIndices(x => ({ ...x, [`${ano}:trimestre`]: q })) }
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

  // Contagem de situações a precisar de ação em cada processo.
  const alertas = pulse?.alertas
  const contar = (...v) => v.reduce((a, b) => a + (b || 0), 0) || null
  const abas = ABAS.map(t => ({
    ...t,
    count: {
      geral: contar(finKpis?.tranchesAtrasadas?.length),
      prc1: contar(dashData?.funil?.backlogPorContactar, alertas?.imoveisParados),
      prc2: contar(alertas?.consFollowUpAtrasado),
      prc3: contar(alertas?.investSemContacto, alertas?.classesPorValidar24h, alertas?.apresentacoesADesmarcar),
      prc5: contar(dashData?.obras?.fases?.atrasadas),
    }[t.key] ?? undefined,
  }))

  // Um número por processo na Visão geral; sem medição no CRM, diz «Por medir».
  const resumo = {
    prc1: [dashData ? EUR(dashData.pipelinePonderado) : '—', 'Pipeline ponderado'],
    prc2: [pctOuNulo(dashData?.consultores?.ativacao) ?? '—', 'Ativação de consultores'],
    prc3: [dashData?.capital?.confirmado?.valido != null ? EUR(dashData.capital.confirmado.valido) : '—', 'Capital confirmado nos últimos 30 dias'],
    prc5: [dashData?.obras?.negociosAtivos ?? '—', 'Projetos ativos'],
  }
  const cartoes = PROCESSOS.map(p => ({ ...p, icon: ICONES[p.key], count: abas.find(t => t.key === p.key)?.count,
    valor: resumo[p.key]?.[0] ?? 'Por medir', label: resumo[p.key]?.[1] ?? 'OKR por definir' }))
  const processo = PROCESSOS.find(p => p.key === aba)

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
          <Tabs variant="underline" items={abas} value={aba} onChange={setAba} className="max-w-full" />
          <button
            type="button"
            aria-pressed={aba === 'glossario'}
            onClick={() => setAba('glossario')}
            className={`inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-accent ${aba === 'glossario' ? 'border-accent ring-1 ring-accent text-ink' : 'border-line text-ink-muted hover:text-ink'}`}>
            <BookOpen className="w-4 h-4" aria-hidden="true" />
            Glossário
          </button>
        </div>

        {P && aba !== 'glossario' && <>
          {(aba === 'geral' || aba === 'prc1') && <ObjetivosDashboard vista={aba} regiao={regiao} alertas={alertas} ano={ano} tipo={periodo} periodo={P}
            processos={cartoes} onProcesso={setAba}
            onTrimestre={abrirTrimestre} />}
          {aba === 'geral' && <Bloco titulo="Finanças da empresa" nota="transversais a todos os processos">
            <FinanceiroDashboard data={dashData} finKpis={finKpis} analises={analises} />
          </Bloco>}
          {aba === 'prc1' && <ComercialDashboard vista="imoveis" data={dashData} comKpis={comKpis} alertas={alertas} />}
          {aba === 'prc2' && <ComercialDashboard vista="consultores" data={dashData} comKpis={comKpis} alertas={alertas} />}
          {aba === 'prc3' && <>
            <OkrInvestidores ano={ano} tipo={periodo} periodo={P} onTrimestre={abrirTrimestre} />
            <ComercialDashboard vista="investidores" data={dashData} comKpis={comKpis} alertas={alertas} />
          </>}
          {aba === 'prc5' && <ObrasDashboard data={dashData} />}
          {processo?.kpis && <ProcessoKpis processo={processo} />}
        </>}
        {aba === 'glossario' && <Glossario />}

      </div>
    </FichaProvider>
  )
}
