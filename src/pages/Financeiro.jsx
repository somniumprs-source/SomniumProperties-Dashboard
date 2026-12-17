import { useState, useEffect, useRef, useMemo } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  BarChart, Bar, PieChart, Pie, Cell, LineChart, Line, ComposedChart, Area,
  XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend, ReferenceLine,
} from 'recharts'
import { Upload, X, FileText, Image, Trash2, Plus, ChevronDown, ChevronUp, Check, Download, Mail } from 'lucide-react'
import { Header } from '../components/layout/Header.jsx'
import { ErrorState } from '../components/ui/ErrorState.jsx'
import { useChartColors, tooltipProps } from '../lib/useChartColors.js'
import { KPICard } from '../components/dashboard/KPICard.jsx'
import { Tabs } from '../components/ui/Tabs.jsx'
import { ScrollableTable } from '../components/ui/ScrollableTable.jsx'
import { apiFetch } from '../lib/api.js'
import { useToast } from '../components/ui/Toast.jsx'
import { friendlyError } from '../lib/friendlyError.js'
import { useUrlState } from '../hooks/useUrlState.js'
import { REGIOES } from '../constants.js'
import { confirmar } from '../components/ui/ConfirmDialog.jsx'
import { estadoDocumental, lancamento, valorDespesa, temDocumento } from '../constants/regrasDespesas.js'
import { avisarLeitura } from '../lib/leituraDespesa.js'
import { MesesReferencia, parseMeses, rotuloMeses } from '../components/analise/MesesReferencia.jsx'
import { SubscricoesTab } from '../components/analise/SubscricoesTab.jsx'
import { RubricaSelect, RUBRICA_EXTRA, MOTIVOS_EXTRA } from '../components/projeto/EstimadoVsReal.jsx'
import { CapitalSociosTab } from '../components/analise/CapitalSociosTab.jsx'
import { PLMensal } from '../components/analise/PLMensal.jsx'
import { textoROI, roiLiquido } from '../lib/limitesROI.js'

const EUR = v => new Intl.NumberFormat('pt-PT', { style: 'currency', currency: 'EUR', maximumFractionDigits: 0 }).format(v ?? 0)
const EUR2 = v => new Intl.NumberFormat('pt-PT', { style: 'currency', currency: 'EUR', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v ?? 0)
const MES_ABREV = ['Jan','Fev','Mar','Abr','Mai','Jun','Jul','Ago','Set','Out','Nov','Dez']

const CAT_COLORS = {
  'Wholesaling':         '#475569',
  'Mediação Imobiliária': '#10b981',
  'Consultoria/Assessoria': '#0891b2',
  'CAEP':                 '#f59e0b',
  'Fix and Flip':         '#ef4444',
}
const CAT_COLORS_LIST = ['#475569','#10b981','#f59e0b','#ef4444','#8b5cf6','#14b8a6']

const FASE_COLOR = {
  'Fase de obras': 'bg-surface-muted text-ink',
  'Fase de venda': 'bg-warning/15 text-warning',
  'Vendido':       'bg-success/15 text-success',
}
const TIMING_COLOR = {
  'Mensalmente': 'bg-surface-muted text-ink',
  'Anual':       'bg-accent/15 text-ink',
  'Único':       'bg-surface-muted text-ink-muted',
}

const TABS = ['Visão Geral', 'Contabilidade', 'Conta Corrente', 'Despesas', 'Capital dos Sócios', 'Tesouraria', 'P&L', 'Rentabilidade']

export function Financeiro() {
  const C = useChartColors()
  const [tab,      setTab]      = useUrlState('tab', 'Visão Geral')
  // Subscrições passou a separador dentro de Despesas (eram uma aba própria).
  const [despSub,  setDespSub]  = useUrlState('desp', 'todas')
  useEffect(() => { if (tab === 'Subscrições') { setTab('Despesas'); setDespSub('subscricoes') } }, [tab])
  const [editingDesp, setEditingDesp] = useState(null)

  const safe = (promise) => promise.then(r => r.ok ? r.json() : null).catch(() => null)

  // Migrado para React Query (Problema 23 da auditoria) e depois dividido em
  // 1 pedido "core" (sempre visível no banner do topo) + 1 pedido por
  // separador, só disparado quando esse separador é aberto (Problema 25 —
  // antes disparava sempre os 9 pedidos, mesmo vendo só 1 separador).
  const coreQuery = useQuery({
    queryKey: ['financeiro-core'],
    queryFn: async () => {
      const [k, c] = await Promise.all([safe(apiFetch('/api/kpis/financeiro')), safe(apiFetch('/api/financeiro/cashflow'))])
      if (!k) throw new Error('Erro ao carregar dados financeiros')
      return { kpis: k, cashflow: c }
    },
  })
  const analisesQuery = useQuery({
    queryKey: ['financeiro-analises'],
    enabled: tab === 'Visão Geral',
    queryFn: () => safe(apiFetch('/api/crm/analises-kpis')),
  })
  // /financeiro/despesas tem cache de 5 min no servidor: depois de criar,
  // editar ou apagar, o refetch tem de saltar a cache (chave com timestamp),
  // senão a despesa apagada volta a aparecer.
  const despesasFresh = useRef(0)
  const despesasQuery = useQuery({
    queryKey: ['financeiro-despesas'],
    enabled: tab === 'Despesas',
    queryFn: async () => {
      const qs = despesasFresh.current ? `?_=${despesasFresh.current}` : ''
      const [d, ds] = await Promise.all([safe(apiFetch(`/api/financeiro/despesas${qs}`)), safe(apiFetch('/api/crm/despesas?limit=1000'))])
      return { despesas: d, crmDespesas: ds?.data ?? [] }
    },
  })
  // Estado contabilístico por despesa: a mesma classificação da aba Contabilidade.
  const estadoContabQuery = useQuery({
    queryKey: ['financeiro-estado-contab'],
    enabled: tab === 'Despesas',
    queryFn: async () => {
      const r = await apiFetch(`/api/crm/contabilidade/faturas?de=${PERIODO_TODAS.de}&ate=${PERIODO_TODAS.ate}`)
      return r.ok ? mapaEstadoContab(await r.json()) : {}
    },
  })
  const estadoContab = estadoContabQuery.data ?? {}
  // Estado do fecho mensal: contador na aba e semáforo na Visão Geral.
  const mesesContabQuery = useQuery({
    queryKey: ['financeiro-contab-meses'],
    staleTime: 5 * 60_000,
    queryFn: async () => {
      const r = await apiFetch(`/api/crm/contabilidade/faturas?de=${PERIODO_TODAS.de}&ate=${PERIODO_TODAS.ate}`)
      return r.ok ? agruparMeses(await r.json()) : []
    },
  })
  const mesesContab = mesesContabQuery.data ?? []
  const pendentesContab = mesesContab.filter(x => x.estado !== 'fechado').reduce((a, x) => a + x.porEnviar.length + x.pendencias.length, 0)
  const agingQuery = useQuery({
    queryKey: ['financeiro-aging'],
    enabled: tab === 'Tesouraria',
    queryFn: () => safe(apiFetch('/api/financeiro/aging')),
  })
  const projecaoQuery = useQuery({
    queryKey: ['financeiro-projecao'],
    enabled: tab === 'P&L',
    queryFn: () => safe(apiFetch('/api/financeiro/projecao')),
  })
  const rentQuery = useQuery({
    queryKey: ['financeiro-rentabilidade'],
    enabled: tab === 'Rentabilidade',
    queryFn: () => safe(apiFetch('/api/financeiro/rentabilidade')),
  })
  const contaQuery = useQuery({
    queryKey: ['financeiro-conta'],
    enabled: tab === 'Conta Corrente',
    queryFn: () => safe(apiFetch('/api/financeiro/conta-corrente')),
  })

  const kpis = coreQuery.data?.kpis ?? null
  const cashflow = coreQuery.data?.cashflow ?? null
  const analises = analisesQuery.data ?? null
  function refetchDespesas() { despesasFresh.current = Date.now(); estadoContabQuery.refetch(); return despesasQuery.refetch() }
  // Projectos para associar despesas pagas com o capital dos investidores.
  const negociosQuery = useQuery({
    queryKey: ['financeiro-negocios'],
    enabled: tab === 'Despesas',
    queryFn: async () => (await safe(apiFetch('/api/crm/negocios?limit=500')))?.data ?? [],
  })
  const negocios = negociosQuery.data ?? []
  const nomeProjecto = id => negocios.find(n => n.id === id)?.movimento || 'Projecto'
  const [despFiltro, setDespFiltro] = useState('todas')
  const despesas = despesasQuery.data?.despesas ?? null
  const crmDespesas = useMemo(() => despesasQuery.data?.crmDespesas ?? [], [despesasQuery.data])
  const aging = agingQuery.data ?? null
  const projecao = projecaoQuery.data ?? null
  const rent = rentQuery.data ?? null
  const conta = contaQuery.data ?? null
  const loading = coreQuery.isPending
  const [error, setError] = useState(null)
  // Botão "Actualizar" do Header: o essencial (banner) é sempre core; o
  // separador aberto no momento já está "activo" e é invalidado
  // automaticamente por qualquer mutação (ver src/lib/queryClient.js), por
  // isso não precisa de ser incluído aqui à parte.
  const load = coreQuery.refetch

  async function saveDespesa(form) {
    try {
      // Normalizar custo_mensal/custo_anual com base no timing
      const payload = { ...form }
      const mensal = parseFloat(payload.custo_mensal) || 0
      const anual = parseFloat(payload.custo_anual) || 0
      if (payload.timing === 'Mensalmente') {
        payload.custo_mensal = mensal || anual / 12
        payload.custo_anual = payload.custo_mensal * 12
      } else if (payload.timing === 'Anual') {
        payload.custo_anual = anual || mensal * 12
        payload.custo_mensal = 0
      } else {
        // Único ou Registado: valor fica em custo_mensal, anual = 0
        payload.custo_mensal = mensal || anual
        payload.custo_anual = 0
      }
      payload.custo_mensal = Math.round(payload.custo_mensal * 100) / 100
      payload.custo_anual = Math.round(payload.custo_anual * 100) / 100

      const isNew = !payload.id
      const url = isNew ? '/api/crm/despesas' : `/api/crm/despesas/${payload.id}`
      const r = await apiFetch(url, { method: isNew ? 'POST' : 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      if (!r.ok) {
        const err = await r.json().catch(() => ({}))
        throw new Error(err.error || `Erro ${r.status}`)
      }
      setEditingDesp(null)
      setError(null)
      // Despesas afeta o burn rate do banner (core) e a lista desta aba.
      coreQuery.refetch(); refetchDespesas()
    } catch (e) {
      console.error('[saveDespesa]', e)
      setError(e.message)
    }
  }

  // Cria um rascunho e anexa a fatura; a leitura (fila IA no Mac) preenche os campos.
  const [aCriarDeFatura, setACriarDeFatura] = useState(false)
  async function criarDeFatura(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setACriarDeFatura(true)
    try {
      const r = await apiFetch('/api/crm/despesas', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ movimento: RASCUNHO_FATURA, timing: 'Único', custo_mensal: 0, custo_anual: 0, por_rever: true, regiao: 'Coimbra' }) })
      const d = await r.json()
      if (!r.ok || d.error) throw new Error(d.error || 'Erro ao criar a despesa')
      const fd = new FormData(); fd.append('file', file)
      const u = await apiFetch(`/api/crm/despesas/${d.id}/upload`, { method: 'POST', body: fd })
      const ud = await u.json()
      if (!u.ok || ud.error) throw new Error(ud.error || 'Erro ao enviar a fatura')
      setEditingDesp({ ...d, documentos: JSON.stringify(ud.documentos ?? []) })
      refetchDespesas()
    } catch (err) { setError(err.message) }
    finally { setACriarDeFatura(false) }
  }

  async function marcarEnviada(d, enviada) {
    if (!enviada && !(await confirmar(`Desmarcar "${d.movimento}" como enviada à contabilidade?`))) return
    try {
      const r = await apiFetch(`/api/crm/despesas/${d.id}`, {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enviada_contabilidade_em: enviada ? new Date().toISOString() : null }),
      })
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Erro ao actualizar')
      refetchDespesas()
    } catch (e) { setError(e.message) }
  }

  async function deleteDespesa(id) {
    if (!(await confirmar('Apagar esta despesa?'))) return
    const r = await apiFetch(`/api/crm/despesas/${id}`, { method: 'DELETE' })
    if (!r.ok && r.status !== 404) {
      const err = await r.json().catch(() => ({}))
      setError(err.error || 'Erro ao apagar despesa')
      return
    }
    coreQuery.refetch(); refetchDespesas()
  }

  async function confirmarPagamento(negocioId, trancheIndex, descricao) {
    if (!(await confirmar(`Confirmar recebimento: ${descricao || 'Pagamento'}?`))) return
    try {
      const r = await apiFetch(`/api/crm/negocios/${negocioId}/confirmar-pagamento`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trancheIndex }),
      })
      if (!r.ok) {
        const err = await r.json().catch(() => ({}))
        throw new Error(err.error || `Erro ${r.status}`)
      }
      // Confirmar pagamento afeta pendentes/recebidos do cashflow (core).
      coreQuery.refetch()
    } catch (e) {
      console.error('[confirmarPagamento]', e)
      setError(e.message)
    }
  }

  const negociosLista  = kpis?.negociosLista ?? []
  const categoriasPie  = (kpis?.categorias ?? [])
    .filter(c => c.lucroEst > 0)
    .map(c => ({ name: c.categoria, value: c.lucroEst }))
  const porFaseData    = (kpis?.porFase ?? []).filter(f => f.count > 0)
  const despCat        = despesas?.categorias ?? []
  const despRecorrentes = despesas?.recorrentes ?? []
  const despOneTime    = [...(despesas?.unicaVez ?? []), ...(despesas?.anuais ?? [])]
  const pendentes      = cashflow?.pendentes ?? []
  const recebidos      = cashflow?.recebidos ?? []

  const runwayMeses  = cashflow?.runway
  const runwayLabel  = runwayMeses == null ? '—'
    : runwayMeses >= 99 ? '∞'
    : `${runwayMeses.toFixed(1)} meses`
  const runwayColor = runwayMeses == null ? 'text-ink-muted' : runwayMeses >= 12 ? 'text-success' : runwayMeses >= 6 ? 'text-warning' : runwayMeses >= 3 ? 'text-orange-600' : 'text-danger'

  return (
    <>
      <Header title="Departamento Financeiro" subtitle="Atualização em tempo real" onRefresh={load} loading={loading} />

      {/* Tabs */}
      <div className="px-4 sm:px-6 pt-3 bg-surface-raised sticky top-0 z-10">
        <Tabs
          variant="underline"
          value={tab}
          onChange={setTab}
          items={TABS.map(t => ({ key: t, label: t, count: t === 'Contabilidade' && pendentesContab ? pendentesContab : null }))}
        />
      </div>

      <div className="p-4 sm:p-6 flex flex-col gap-4 sm:gap-6">
        {(error || coreQuery.error) && (
          <ErrorState compact title="Não foi possível carregar os dados financeiros" error={error || coreQuery.error} onRetry={load} />
        )}

        {/* ══════════════════ VISÃO GERAL ══════════════════ */}
        {tab === 'Visão Geral' && (
          <>
            {/* Estado contabilístico: semáforo dos últimos 6 meses */}
            {mesesContab.length > 0 && (
              <button onClick={() => setTab('Contabilidade')}
                className="text-left bg-surface-raised rounded-xl border border-line p-5 shadow-xs hover:border-ink/30 transition-colors">
                <div className="flex items-center justify-between gap-3 mb-4">
                  <h2 className="text-sm font-semibold text-ink">Estado contabilístico · últimos 6 meses</h2>
                  <span className="text-xs text-ink-muted">
                    {mesesContab.some(x => x.estado === 'atraso')
                      ? <span className="text-danger font-medium">{mesesContab.filter(x => x.estado === 'atraso').length} em atraso</span>
                      : 'Tudo dentro do prazo'} · abrir Contabilidade
                  </span>
                </div>
                <div className="grid grid-cols-6 gap-2">
                  {mesesContab.slice(0, 6).reverse().map(x => (
                    <div key={x.ym} className="flex flex-col items-center gap-1.5 text-center">
                      <span className={`w-7 h-7 rounded-full ${ESTADOS_MES[x.estado].dot}`} title={ESTADOS_MES[x.estado].label} />
                      <span className="text-xs font-medium text-ink">{MESES_PT[Number(x.ym.slice(5, 7)) - 1].slice(0, 3)}</span>
                      <span className="text-[11px] text-ink-muted">{ESTADOS_MES[x.estado].label}</span>
                    </div>
                  ))}
                </div>
              </button>
            )}

            {/* Alertas */}
            {(kpis?.alertas ?? []).length > 0 && (
              <div className="space-y-2">
                {kpis.alertas.map((a, i) => (
                  <div key={i} className={`flex items-center gap-3 px-4 py-3 rounded-xl border text-sm font-medium ${
                    a.tipo === 'critico' ? 'bg-danger/10 border-danger/30 text-danger' : 'bg-warning/10 border-warning/30 text-warning'
                  }`}>
                    <span className="text-lg">{a.icon}</span>
                    <span>{a.msg}</span>
                  </div>
                ))}
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 sm:gap-4">
              <KPICard label="Faturação Estimada" value={EUR(kpis?.lucroEstimadoTotal)} meta="—" status="green"                                       trend="neutral" unit="" />
              <KPICard label="Faturação Real"      value={EUR(kpis?.lucroRealTotal)}     meta="—" status={kpis?.lucroRealTotal > 0 ? 'green' : 'yellow'} trend="neutral" unit="" />
              <KPICard label="A Receber (pendente)" value={EUR((kpis?.lucroEstimadoTotal ?? 0) - (kpis?.lucroRealTotal ?? 0))} meta="—" status={(kpis?.lucroEstimadoTotal ?? 0) - (kpis?.lucroRealTotal ?? 0) > 0 ? 'yellow' : 'green'} trend="neutral" unit="" />
              <KPICard label="Burn Rate / Mês"     value={EUR(kpis?.burnRate)}           meta="—" status="green"                                       trend="neutral" unit="" />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 sm:gap-4">
              <div className="bg-surface-raised  rounded-xl border border-line  p-4 shadow-xs flex flex-col gap-1">
                <span className="text-overline uppercase text-ink-muted">Runway</span>
                <span className={`font-display text-2xl num ${runwayColor}`}>{runwayLabel}</span>
                <div className="w-full bg-surface-muted rounded-full h-2 mt-1">
                  <div className={`h-full rounded-full transition-[background-color,border-color,color,box-shadow,opacity,transform] ${runwayMeses >= 12 ? 'bg-success' : runwayMeses >= 6 ? 'bg-warning' : runwayMeses >= 3 ? 'bg-orange-500' : 'bg-danger'}`}
                    style={{ width: `${Math.min(100, ((runwayMeses || 0) / 24) * 100)}%` }} />
                </div>
              </div>
              <div className="bg-surface-raised  rounded-xl border border-line  p-4 shadow-xs flex flex-col gap-1">
                <span className="text-overline uppercase text-ink-muted">YTD Resultado</span>
                <span className={`font-display text-2xl num ${(kpis?.ytd?.resultado ?? 0) >= 0 ? 'text-success' : 'text-danger'}`}>
                  {EUR(kpis?.ytd?.resultado)}
                </span>
                <span className="text-xs text-ink-muted">Real {EUR(kpis?.ytd?.real)} − Desp. {EUR(kpis?.ytd?.despesas)}</span>
              </div>
              <div className="bg-surface-raised  rounded-xl border border-line  p-4 shadow-xs flex flex-col gap-1">
                <span className="text-overline uppercase text-ink-muted">Negócios Ativos</span>
                <span className="font-display text-2xl text-ink num">{kpis?.negóciosAtivos ?? '—'}</span>
                <span className="text-xs text-ink-muted">{kpis?.negociosPendentes ?? 0} com pagamento pendente</span>
              </div>
              <div className="bg-surface-raised  rounded-xl border border-line  p-4 shadow-xs flex flex-col gap-1">
                <span className="text-overline uppercase text-ink-muted">Concentração de Risco</span>
                <span className={`font-display text-2xl num ${(kpis?.concentracao ?? 0) > 60 ? 'text-danger' : (kpis?.concentracao ?? 0) > 40 ? 'text-warning' : 'text-success'}`}>
                  {kpis?.concentracao ?? 0}%
                </span>
                <span className="text-xs text-ink-muted">Maior deal no pipeline</span>
              </div>
            </div>

            {/* Tranches atrasadas */}
            {(kpis?.tranchesAtrasadas ?? []).length > 0 && (
              <div className="bg-danger/10 rounded-xl border border-danger/30 p-5 shadow-sm">
                <h2 className="text-sm font-semibold text-danger mb-3">Tranches Atrasadas</h2>
                <div className="space-y-2">
                  {kpis.tranchesAtrasadas.map((t, i) => (
                    <div key={i} className="flex items-center justify-between bg-surface-raised rounded-lg px-3 py-2 border border-danger/30">
                      <div>
                        <p className="text-sm font-medium text-ink">{t.negocio}</p>
                        <p className="text-xs text-ink-muted">{t.descricao || 'Pagamento'} — {t.dias} dias de atraso</p>
                      </div>
                      <div className="text-right num">
                        <p className="text-sm num font-semibold text-danger">{EUR(t.valor)}</p>
                        <p className="text-xs text-ink-muted">{t.data}</p>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
              <div className="bg-surface-raised  rounded-xl border border-line  p-5 shadow-xs">
                <h2 className="text-sm font-semibold text-ink mb-4">Faturação por Categoria</h2>
                {categoriasPie.length > 0 ? (
                  <ResponsiveContainer width="100%" height={200}>
                    <PieChart>
                      <Pie data={categoriasPie} dataKey="value" nameKey="name" cx="50%" cy="50%" outerRadius={75}
                        label={({ name, percent }) => `${name} ${(percent * 100).toFixed(0)}%`} labelLine={false}>
                        {categoriasPie.map((c, i) => (
                          <Cell key={i} fill={CAT_COLORS[c.name] ?? CAT_COLORS_LIST[i % CAT_COLORS_LIST.length]} />
                        ))}
                      </Pie>
                      <Tooltip {...tooltipProps(C)} formatter={v => EUR(v)} />
                    </PieChart>
                  </ResponsiveContainer>
                ) : <EmptyState />}
              </div>

              <div className="bg-surface-raised  rounded-xl border border-line  p-5 shadow-xs">
                <h2 className="text-sm font-semibold text-ink mb-4">Negócios por Fase</h2>
                {porFaseData.length > 0 ? (
                  <ResponsiveContainer width="100%" height={200}>
                    <BarChart data={porFaseData} layout="vertical" margin={{ left: 10 }}>
                      <CartesianGrid strokeDasharray="3 3" stroke={C.grid} horizontal={false} />
                      <XAxis type="number" tick={{ fontSize: 11, fill: C.axis }} allowDecimals={false} />
                      <YAxis type="category" dataKey="fase" tick={{ fontSize: 11, fill: C.axis }} width={110} />
                      <Tooltip {...tooltipProps(C)} formatter={(v, n) => n === 'Faturação Estimada €' ? EUR(v) : v} />
                      <Legend />
                      <Bar dataKey="count"    name="Nº Negócios"     fill={C.muted} radius={[0,3,3,0]} />
                      <Bar dataKey="lucroEst" name="Faturação Estimada €"  fill={C.accent} radius={[0,3,3,0]} />
                    </BarChart>
                  </ResponsiveContainer>
                ) : <EmptyState />}
              </div>
            </div>

            {/* Análises de Rentabilidade */}
            {analises?.total > 0 && (
              <div className="bg-surface-raised  rounded-xl border border-line  p-5 shadow-xs">
                <h2 className="text-sm font-semibold text-ink mb-4">Pipeline de Análises (calculadora integrada)</h2>
                <div className="grid grid-cols-2 xl:grid-cols-4 gap-3 mb-4">
                  <div className="bg-success/10 rounded-lg p-3 text-center">
                    <p className="text-xs text-ink-muted">Lucro Líquido Pipeline</p>
                    <p className="text-lg font-bold text-success">{EUR(analises.pipeline_lucro_liquido)}</p>
                  </div>
                  <div className="bg-surface-muted rounded-lg p-3 text-center">
                    <p className="text-xs text-ink-muted">Capital Necessário</p>
                    <p className="text-lg font-bold text-ink">{EUR(analises.pipeline_capital)}</p>
                  </div>
                  <div className="bg-surface-muted rounded-lg p-3 text-center">
                    <p className="text-xs text-ink-muted">RA médio após impostos</p>
                    <p className={`text-lg font-bold ${textoROI(analises.media_retorno_anualizado_liquido, 'anualizado')}`}>{analises.media_retorno_anualizado_liquido ?? '—'}%</p>
                  </div>
                  <div className={`rounded-lg p-3 text-center ${analises.imoveis_com_risco > 0 ? 'bg-danger/10' : 'bg-success/10'}`}>
                    <p className="text-xs text-ink-muted">Imóveis c/ Risco</p>
                    <p className={`text-lg font-bold ${analises.imoveis_com_risco > 0 ? 'text-danger' : 'text-success'}`}>{analises.imoveis_com_risco}</p>
                  </div>
                </div>
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-ink-muted border-b">
                      <th className="text-left py-1.5">Imóvel</th>
                      <th className="text-right py-1.5">Compra</th>
                      <th className="text-right py-1.5">VVR</th>
                      <th className="text-right py-1.5">Capital</th>
                      <th className="text-right py-1.5">Lucro Líquido</th>
                      <th className="text-right py-1.5">RA após impostos</th>
                    </tr>
                  </thead>
                  <tbody>
                    {analises.analises?.map(a => (
                      <tr key={a.id} className="border-b border-line hover:bg-surface">
                        <td className="py-1.5 font-medium text-ink">{a.imovel_nome}</td>
                        <td className="py-1.5 text-right num">{EUR(a.compra)}</td>
                        <td className="py-1.5 text-right num">{EUR(a.vvr)}</td>
                        <td className="py-1.5 text-right num">{EUR(a.capital_necessario)}</td>
                        <td className={`py-1.5 text-right num font-semibold ${a.lucro_liquido >= 0 ? 'text-success' : 'text-danger'}`}>{EUR(a.lucro_liquido)}</td>
                        <td className={`py-1.5 text-right num ${textoROI(roiLiquido(a).anualizado, 'anualizado')}`}>{roiLiquido(a).anualizado ?? '—'}%</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}

        {/* ══════════════════ CONTA CORRENTE ══════════════════ */}
        {tab === 'Contabilidade' && <ContabilidadeTab />}

        {tab === 'Conta Corrente' && (
          <ContaCorrenteTab conta={conta} />
        )}


        {tab === 'Capital dos Sócios' && <CapitalSociosTab />}

        {/* ══════════════════ DESPESAS ══════════════════ */}
        {tab === 'Despesas' && (
          <div className="flex gap-1 border-b border-line" role="tablist">
            {[['todas', 'Todas as despesas'], ['subscricoes', 'Subscrições']].map(([k, l]) => (
              <button key={k} role="tab" aria-selected={despSub === k} onClick={() => setDespSub(k)}
                className={`-mb-px px-3 py-2.5 text-sm font-medium border-b-2 transition-colors ${despSub === k ? 'border-accent text-ink' : 'border-transparent text-ink-muted hover:text-ink'}`}>
                {l}
              </button>
            ))}
          </div>
        )}
        {tab === 'Despesas' && despSub === 'subscricoes' && <SubscricoesTab />}
        {tab === 'Despesas' && despSub !== 'subscricoes' && (
          <>
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
              <div className="flex flex-wrap gap-2">
                <button onClick={() => setEditingDesp({})} className="flex items-center gap-2 px-4 py-2 bg-accent text-accent-foreground text-sm font-medium rounded-xl hover:brightness-[1.04] transition-[filter]">
                  <Plus className="w-4 h-4" /> Nova Despesa
                </button>
                <label className={`flex items-center gap-2 px-4 py-2 border border-line text-sm font-medium rounded-xl cursor-pointer ${aCriarDeFatura ? 'opacity-50 pointer-events-none' : 'hover:bg-surface-muted'}`}>
                  <Upload className="w-4 h-4" /> {aCriarDeFatura ? 'A enviar fatura…' : 'Nova despesa a partir de fatura'}
                  <input type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,.heic" className="hidden" onChange={criarDeFatura} />
                </label>
              </div>
            </div>

            {editingDesp !== null && (
              <DespesaForm key={editingDesp?.id || 'nova'} item={editingDesp} negocios={negocios} crmDespesas={crmDespesas} onSave={saveDespesa} onCancel={() => setEditingDesp(null)} onReload={refetchDespesas} onMovido={() => { setEditingDesp(null); refetchDespesas() }} />
            )}
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 sm:gap-4">
              <KPICard label="Burn Rate / Mês"     value={EUR(despesas?.burnRate)}      meta="—" status="green"  trend="neutral" unit="" />
              <KPICard label="Burn Rate Anual"      value={EUR(despesas?.burnRateAnual)} meta="—" status="green"  trend="neutral" unit="" />
              <KPICard label="Total Despesas (ano)" value={EUR(despesas?.totalAnual)}    meta="—" status="yellow" trend="neutral" unit="" />
              {(() => {
                const ano = String(new Date().getFullYear())
                const proj = (despesas?.todas ?? []).filter(d => d.negocioId && String(d.data || '').startsWith(ano))
                const total = proj.reduce((s, d) => s + (d.custoMensal || d.custoAnual || 0), 0)
                return <KPICard label="Pago pelos investidores (ano)" value={EUR(total)} meta={`${proj.length} despesa(s) de projectos`} status="green" trend="neutral" unit="" />
              })()}
            </div>

            {/* Todas as despesas cronologicamente */}
            <div className="bg-surface-raised  rounded-xl border border-line  p-5 shadow-xs">
              <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
                <h2 className="text-sm font-semibold text-ink">Todas as Despesas</h2>
                <div className="flex gap-1.5" role="group" aria-label="Filtrar despesas">
                  {[['todas', 'Todas'], ['empresa', 'Empresa'], ['projectos', 'Projectos (investidores)'], ['tratar', `Falta tratar (${Object.values(estadoContab).filter(e => ESTADOS_TRATAR.has(e.estado)).length})`]].map(([k, l]) => (
                    <button key={k} type="button" aria-pressed={despFiltro === k} onClick={() => setDespFiltro(k)}
                      className={`px-3 py-1 text-xs rounded-full border transition-colors ${despFiltro === k ? 'border-accent bg-accent/15 text-ink font-semibold' : 'border-line text-ink-muted hover:text-ink'}`}>
                      {l}
                    </button>
                  ))}
                </div>
              </div>
              <ScrollableTable>
                <table className="min-w-full text-sm">
                  <thead>
                    <tr className="border-b border-line text-ink-muted text-xs uppercase tracking-wide">
                      <th className="text-left py-2 px-3">Data</th>
                      <th className="text-left py-2 px-3">Despesa</th>
                      <th className="text-left py-2 px-3">Categoria</th>
                      <th className="text-left py-2 px-3">Tipo</th>
                      <th className="text-left py-2 px-3">Fatura</th>
                      <th className="text-left py-2 px-3">Enviado contabilidade</th>
                      <th className="text-right py-2 px-3">Valor</th>
                      <th className="py-2 px-3"></th>
                    </tr>
                  </thead>
                  <tbody>
                    {(despesas?.todas ?? [])
                      // Modelos de subscrição vivem no separador Subscrições; aqui só pagamentos.
                      .filter(d => d.timing !== 'Mensalmente' && d.timing !== 'Anual')
                      .filter(d => despFiltro === 'todas'
                        || (despFiltro === 'tratar' ? ESTADOS_TRATAR.has(estadoContab[d.id]?.estado)
                        : despFiltro === 'projectos' ? d.negocioId : !d.negocioId))
                      .sort((a, b) => (b.data || '0').localeCompare(a.data || '0'))
                      .map(d => (
                      <tr key={d.id}
                        onClick={() => setEditingDesp(crmDespesas.find(x => x.id === d.id) || d)}
                        className="border-b border-line hover:bg-surface-muted cursor-pointer transition-colors">
                        <td className="py-2 px-3 text-xs text-ink-muted whitespace-nowrap">{d.data ?? '—'}</td>
                        <td className="py-2 px-3 font-medium text-ink">
                          {d.movimento}
                          {(crmDespesas.find(x => x.id === d.id)?.por_rever) && (
                            <span className="ml-2 inline-block px-1.5 py-0.5 text-[10px] rounded bg-warning/15 text-warning font-medium">Por rever</span>
                          )}
                          {d.negocioId && (
                            <span className="ml-2 inline-block px-1.5 py-0.5 text-[10px] rounded bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300 font-medium">{nomeProjecto(d.negocioId)} · Investidores</span>
                          )}
                          {(() => {
                            // Badge de atribuição regional: partilhada (rateio) ou região única.
                            const rateioObj = d.rateio && typeof d.rateio === 'string' ? (() => { try { return JSON.parse(d.rateio) } catch { return null } })() : d.rateio
                            if (rateioObj && Object.keys(rateioObj).length >= 2) {
                              const txt = Object.entries(rateioObj).map(([k,v]) => `${k} ${Math.round(v*100)}%`).join(' / ')
                              return <span className="ml-2 inline-block px-1.5 py-0.5 text-[10px] rounded bg-warning/15 text-warning font-medium">Partilhada · {txt}</span>
                            }
                            if (d.regiao && d.regiao !== 'Coimbra') {
                              return <span className="ml-2 inline-block px-1.5 py-0.5 text-[10px] rounded bg-surface-muted text-ink">{d.regiao}</span>
                            }
                            return null
                          })()}
                          {(() => {
                            const ms = parseMeses(d.meses_referencia ?? d.mesesReferencia)
                            if (!ms.length || (ms.length === 1 && ms[0] === String(d.data || '').slice(0, 7))) return null
                            return <span className="ml-2 inline-block px-1.5 py-0.5 text-[10px] rounded bg-accent/15 text-ink font-medium">Ref. {rotuloMeses(ms)}</span>
                          })()}
                        </td>
                        <td className="py-2 px-3 text-xs text-ink-muted">{d.categoria || '—'}</td>
                        <td className="py-2 px-3">
                          <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${
                            TIMING_COLOR[d.timing] ?? (d.timing === 'Registado' ? 'bg-success/15 text-success' : 'bg-surface-muted text-ink-muted')
                          }`}>
                            {d.timing}
                          </span>
                        </td>
                        <EstadoColunas d={crmDespesas.find(x => x.id === d.id) || d} contab={estadoContab[d.id]} onEnviada={marcarEnviada} />
                        <td className={`py-2 px-3 text-right num font-semibold ${d.negocioId ? 'text-blue-700 dark:text-blue-300' : 'text-danger'}`}>{EUR(d.custoMensal || d.custoAnual)}{(() => {
                          const c = crmDespesas.find(x => x.id === d.id)
                          return c?.moeda && c.moeda !== 'EUR' && c.valor_moeda ? <div className="text-[11px] font-normal text-ink-muted">{fmtMoeda(c.valor_moeda, c.moeda)}</div> : null
                        })()}</td>
                        <td className="py-2 px-3" onClick={e => e.stopPropagation()}>
                          <button onClick={() => deleteDespesa(d.id)} className="px-1.5 py-0.5 text-xs bg-danger/10 text-danger rounded hover:bg-danger/15">x</button>
                        </td>
                      </tr>
                    ))}
                    {!(despesas?.todas ?? []).length && (
                      <tr><td colSpan={8} className="py-8 text-center text-ink-muted text-xs">Sem despesas registadas</td></tr>
                    )}
                  </tbody>
                </table>
              </ScrollableTable>
            </div>
          </>
        )}

        {/* ══════════════════ TESOURARIA ══════════════════ */}
        {tab === 'Tesouraria' && (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 sm:gap-4">
              <div className="bg-surface-raised  rounded-xl border border-line  p-4 shadow-xs">
                <span className="text-xs text-ink-muted uppercase tracking-wide block mb-1">A Receber</span>
                <span className="text-2xl font-bold text-warning">{EUR(cashflow?.lucroPendente)}</span>
                <span className="text-xs text-ink-muted block mt-1">{pendentes.length} negócios pendentes</span>
              </div>
              <div className="bg-surface-raised  rounded-xl border border-line  p-4 shadow-xs">
                <span className="text-xs text-ink-muted uppercase tracking-wide block mb-1">Faturação Real</span>
                <span className="text-2xl font-bold text-success">{EUR(cashflow?.lucroRecebido)}</span>
                <span className="text-xs text-ink-muted block mt-1">{recebidos.length} negócios fechados</span>
              </div>
              <div className="bg-surface-raised  rounded-xl border border-line  p-4 shadow-xs">
                <span className="text-xs text-ink-muted uppercase tracking-wide block mb-1">Burn Rate / Mês</span>
                <span className="text-2xl font-bold text-danger">{EUR(cashflow?.burnRate)}</span>
              </div>
              <div className="bg-surface-raised  rounded-xl border border-line  p-4 shadow-xs">
                <span className="text-xs text-ink-muted uppercase tracking-wide block mb-1">Runway</span>
                <span className={`font-display text-2xl num ${runwayColor}`}>{runwayLabel}</span>
              </div>
            </div>

            {/* Aging de Pagamentos */}
            {aging && aging.summary?.some(b => b.count > 0) && (
              <div className="bg-surface-raised  rounded-xl border border-line  p-5 shadow-xs">
                <h2 className="text-sm font-semibold text-ink mb-4">Aging de Pagamentos</h2>
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                  {aging.summary.map((b, i) => (
                    <div key={i} className={`rounded-lg p-3 text-center border ${
                      b.color === 'red' ? 'bg-danger/10 border-danger/30' :
                      b.color === 'yellow' ? 'bg-warning/10 border-warning/30' :
                      b.color === 'blue' ? 'bg-surface-muted border-line' :
                      b.color === 'indigo' ? 'bg-surface-muted border-line' :
                      'bg-surface border-line'
                    }`}>
                      <p className="text-xs text-ink-muted">{b.label}</p>
                      <p className={`text-lg font-bold ${
                        b.color === 'red' ? 'text-danger' :
                        b.color === 'yellow' ? 'text-warning' :
                        b.color === 'blue' ? 'text-ink' :
                        b.color === 'indigo' ? 'text-ink' :
                        'text-ink-muted'
                      }`}>{b.count > 0 ? EUR(b.total) : '—'}</p>
                      <p className="text-xs text-ink-muted">{b.count} tranche{b.count !== 1 ? 's' : ''}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Pagamentos por Negócio */}
            <TesourariaPagamentos pendentes={pendentes} confirmarPagamento={confirmarPagamento} />

            {recebidos.length > 0 && (
              <div className="bg-surface-raised  rounded-xl border border-line  p-5 shadow-xs">
                <h2 className="text-sm font-semibold text-ink mb-3">Pagamentos Recebidos</h2>
                <table className="min-w-full text-sm">
                  <thead>
                    <tr className="border-b border-line text-ink-muted text-xs uppercase tracking-wide">
                      <th className="text-left py-2 px-3">Negócio</th>
                      <th className="text-left py-2 px-3">Categoria</th>
                      <th className="text-right py-2 px-3">Faturação Real</th>
                      <th className="text-left py-2 px-3">Data Venda</th>
                    </tr>
                  </thead>
                  <tbody>
                    {recebidos.map(n => (
                      <tr key={n.id} className="border-b border-line hover:bg-surface">
                        <td className="py-2 px-3 font-medium text-ink">{n.movimento}</td>
                        <td className="py-2 px-3"><CatBadge cat={n.categoria} /></td>
                        <td className="py-2 px-3 text-right num font-bold text-success">{EUR(n.lucroReal)}</td>
                        <td className="py-2 px-3 text-ink-muted text-xs">{n.dataVenda ?? '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}

        {/* ══════════════════ P&L ══════════════════ */}
        {tab === 'P&L' && <PLMensal />}

        {tab === 'P&L' && projecao && (
          <>
            <h2 className="text-sm font-semibold text-ink mt-2 -mb-1">Projecção a 12 meses</h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 sm:gap-4">
              <div className="bg-surface-raised  rounded-xl border border-line  p-4 shadow-xs">
                <span className="text-xs text-ink-muted uppercase tracking-wide block mb-1">Faturação Estimada</span>
                <span className="text-2xl font-bold text-ink">{EUR(projecao.pl.receitaEstimada)}</span>
                <span className="text-xs text-ink-muted block mt-1">Total estimado</span>
              </div>
              <div className="bg-surface-raised  rounded-xl border border-line  p-4 shadow-xs">
                <span className="text-xs text-ink-muted uppercase tracking-wide block mb-1">Faturação Real</span>
                <span className={`text-2xl font-bold ${projecao.pl.receitaReal > 0 ? 'text-success' : 'text-ink-muted'}`}>{EUR(projecao.pl.receitaReal)}</span>
                <span className="text-xs text-ink-muted block mt-1">Já recebido</span>
              </div>
              <div className="bg-surface-raised  rounded-xl border border-line  p-4 shadow-xs">
                <span className="text-xs text-ink-muted uppercase tracking-wide block mb-1">Despesas ({projecao.pl.mesesDecorridos} meses)</span>
                <span className="text-2xl font-bold text-danger">{EUR(projecao.pl.despesasAteAgora)}</span>
              </div>
              <div className="bg-surface-raised  rounded-xl border border-line  p-4 shadow-xs">
                <span className="text-xs text-ink-muted uppercase tracking-wide block mb-1">Resultado Líquido</span>
                <span className={`text-2xl font-bold ${projecao.pl.resultadoLiquido >= 0 ? 'text-success' : 'text-danger'}`}>
                  {EUR(projecao.pl.resultadoLiquido)}
                </span>
              </div>
            </div>

            {/* Margem Operacional */}
            <div className="bg-surface-raised  rounded-xl border border-line  p-5 shadow-xs">
              <h2 className="text-sm font-semibold text-ink mb-3">Margem Operacional</h2>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <p className="text-xs text-ink-muted uppercase">Faturação Pipeline</p>
                  <p className="text-xl font-bold text-ink mt-1">{EUR(projecao.pl.receitaEstimada)}</p>
                </div>
                <div>
                  <p className="text-xs text-ink-muted uppercase">Despesas Anuais</p>
                  <p className="text-xl font-bold text-danger mt-1">{EUR(projecao.breakEven.despesasAnuais)}</p>
                </div>
                <div>
                  <p className="text-xs text-ink-muted uppercase">Margem Operacional</p>
                  {(() => {
                    const margem = projecao.pl.receitaEstimada > 0
                      ? Math.round((projecao.pl.receitaEstimada - projecao.breakEven.despesasAnuais) / projecao.pl.receitaEstimada * 100)
                      : 0
                    return <p className={`text-xl font-bold mt-1 ${margem >= 50 ? 'text-success' : margem >= 20 ? 'text-warning' : 'text-danger'}`}>{margem}%</p>
                  })()}
                </div>
              </div>
            </div>

            {/* Break-even */}
            <div className="bg-surface-raised  rounded-xl border border-line  p-5 shadow-xs">
              <h2 className="text-sm font-semibold text-ink mb-3">Break-Even</h2>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 sm:gap-6">
                <div>
                  <p className="text-xs text-ink-muted uppercase">Despesas Anuais</p>
                  <p className="text-xl font-bold text-danger mt-1">{EUR(projecao.breakEven.despesasAnuais)}</p>
                </div>
                <div>
                  <p className="text-xs text-ink-muted uppercase">Faturação Média / Deal</p>
                  <p className="text-xl font-bold text-ink mt-1">{EUR(projecao.breakEven.lucroMedioDeal)}</p>
                </div>
                <div>
                  <p className="text-xs text-ink-muted uppercase">Deals para Break-Even</p>
                  <p className="text-xl font-bold text-ink mt-1">{projecao.breakEven.dealsNecessarios ?? '—'}</p>
                  <p className="text-xs text-ink-muted">por ano para cobrir despesas</p>
                </div>
              </div>
            </div>

            {/* Projeção Cash Flow */}
            <div className="bg-surface-raised  rounded-xl border border-line  p-5 shadow-xs">
              <h2 className="text-sm font-semibold text-ink mb-4">Cash Flow Projetado — próximos 12 meses</h2>
              <ResponsiveContainer width="100%" height={280}>
                <ComposedChart data={projecao.projecao}>
                  <CartesianGrid strokeDasharray="3 3" stroke={C.grid} />
                  <XAxis dataKey="label" tick={{ fontSize: 11, fill: C.axis }} />
                  <YAxis tick={{ fontSize: 11, fill: C.axis }} tickFormatter={v => `${(v/1000).toFixed(0)}k`} />
                  <Tooltip {...tooltipProps(C)} formatter={v => EUR(v)} />
                  <Legend />
                  <Bar dataKey="entradas" name="Entradas €" fill={C.success} radius={[3,3,0,0]} />
                  <Bar dataKey="saidas" name="Saídas €" fill={C.danger} radius={[3,3,0,0]} />
                  <Line type="monotone" dataKey="saldoAcumulado" name="Saldo Acum. €" stroke={C.ink} strokeWidth={2} dot={{ r: 3, fill: C.ink }} />
                  <ReferenceLine y={0} stroke={C.grid} />
                </ComposedChart>
              </ResponsiveContainer>
            </div>

            {/* Tabela projeção */}
            <div className="bg-surface-raised  rounded-xl border border-line  p-5 shadow-xs">
              <h2 className="text-sm font-semibold text-ink mb-3">Detalhe Mensal</h2>
              <div className="overflow-x-auto">
                <table className="min-w-full text-xs">
                  <thead>
                    <tr className="border-b border-line text-ink-muted uppercase tracking-wide">
                      <th className="text-left py-1.5 px-2">Mês</th>
                      <th className="text-right py-1.5 px-2">Deals</th>
                      <th className="text-right py-1.5 px-2">Entradas</th>
                      <th className="text-right py-1.5 px-2">Saídas</th>
                      <th className="text-right py-1.5 px-2">Líquido</th>
                      <th className="text-right py-1.5 px-2">Acumulado</th>
                    </tr>
                  </thead>
                  <tbody>
                    {projecao.projecao.map(m => (
                      <tr key={m.label} className="border-b border-line hover:bg-surface">
                        <td className="py-1.5 px-2 font-medium text-ink">{m.label}</td>
                        <td className="py-1.5 px-2 text-right text-ink-muted">{m.deals || '—'}</td>
                        <td className="py-1.5 px-2 text-right num text-success">{m.entradas > 0 ? EUR(m.entradas) : '—'}</td>
                        <td className="py-1.5 px-2 text-right num text-danger">{EUR(m.saidas)}</td>
                        <td className={`py-1.5 px-2 text-right num font-semibold ${m.liquido >= 0 ? 'text-success' : 'text-danger'}`}>{EUR(m.liquido)}</td>
                        <td className={`py-1.5 px-2 text-right num ${m.saldoAcumulado >= 0 ? 'text-ink' : 'text-danger'}`}>{EUR(m.saldoAcumulado)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </>
        )}
        {tab === 'P&L' && !projecao && !projecaoQuery.isPending && (
          <div className="text-center text-ink-muted py-12 text-sm">Sem dados de projeção disponíveis</div>
        )}

        {/* ══════════════════ RENTABILIDADE ══════════════════ */}
        {tab === 'Rentabilidade' && (
          <RentabilidadeTab rent={rent} />
        )}
      </div>
    </>
  )
}

// ══════════════════════════════════════════════════════════════
// CONTA CORRENTE
// ══════════════════════════════════════════════════════════════
// ── Contabilidade: todas as faturas anexadas no CRM (despesas + projectos) ──
const isoDia = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const PERIODO_TODAS = { de: '2000-01-01', ate: '2100-12-31' }
const MESES_PT = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro']
const rotuloMesContab = ym => `${MESES_PT[Number(String(ym).slice(5, 7)) - 1] || ym} ${String(ym).slice(0, 4)}`

// Prazo de entrega à contabilidade: dia 5 do mês seguinte.
const PRAZO_DIA = 5
const prazoDoMes = ym => { const [y, m] = ym.split('-').map(Number); return new Date(y, m, PRAZO_DIA, 23, 59, 59) }
const ymHoje = () => isoDia(new Date()).slice(0, 7)
const fimDoMes = ym => { const [y, m] = ym.split('-').map(Number); return isoDia(new Date(y, m, 0)) }
const ESTADOS_MES = {
  fechado:      { label: 'Fechado',      dot: 'bg-success', badge: 'bg-success/15 text-success' },
  complementar: { label: 'Complemento',  dot: 'bg-warning', badge: 'bg-warning/15 text-warning' },
  curso:        { label: 'Em curso',     dot: 'bg-warning', badge: 'bg-warning/15 text-warning' },
  atraso:       { label: 'Em atraso',    dot: 'bg-danger',  badge: 'bg-danger/15 text-danger' },
}
const PENDENCIAS = {
  sem_doc:    { label: 'Sem fatura',         cls: 'bg-danger/15 text-danger' },
  sem_fatura: { label: 'Sem NIF · excepção', cls: 'bg-ink-muted/10 text-ink-muted' },
  validar:    { label: 'A validar',          cls: 'bg-warning/15 text-warning' },
  por_ler:    { label: 'Por ler (IA)',       cls: 'bg-warning/15 text-warning' },
}

// Agrupa faturas e pendências por mês contabilístico e calcula o estado de cada mês.
function agruparMeses(dados) {
  const meses = {}
  const mes = ym => (meses[ym] ||= { ym, faturas: [], pendencias: [], invalidas: [] })
  for (const f of dados?.faturas ?? []) mes(f.data.slice(0, 7)).faturas.push(f)
  // Faturas sem o NIF da empresa não podem ir à contabilidade: são excepção automática e não bloqueiam o fecho.
  const pend = (lista, tipo) => { for (const p of lista ?? []) mes(p.data.slice(0, 7))[tipo === 'sem_fatura' ? 'invalidas' : 'pendencias'].push({ ...p, tipo }) }
  pend(dados?.porDocumentar, 'sem_doc'); pend(dados?.semFatura, 'sem_fatura'); pend(dados?.aValidar, 'validar'); pend(dados?.porLer, 'por_ler')
  mes(ymHoje())
  const fechos = Object.fromEntries((dados?.fechos ?? []).map(f => [f.mes, f]))
  const agora = new Date()
  return Object.values(meses).sort((a, b) => b.ym.localeCompare(a.ym)).map(m => {
    const porEnviar = m.faturas.filter(f => !f.enviada_em)
    const fecho = fechos[m.ym] || null
    const prazo = prazoDoMes(m.ym)
    // Sem fecho mas sem nada pendente depois do prazo: mês tratado antes de existirem fechos.
    const limpo = !porEnviar.length && !m.pendencias.length
    const estado = fecho ? (porEnviar.length ? 'complementar' : 'fechado') : agora > prazo ? (limpo ? 'fechado' : 'atraso') : 'curso'
    // Valor conta uma vez por registo (uma despesa pode ter vários anexos).
    const total = Object.values(Object.fromEntries(m.faturas.map(f => [`${f.fonte}:${f.registo_id}`, Number(f.valor) || 0]))).reduce((a, b) => a + b, 0)
    return { ...m, porEnviar, fecho, prazo, estado, total }
  })
}

function ContabilidadeTab() {
  const toast = useToast()
  const queryClient = useQueryClient()
  const [dados, setDados] = useState(null)
  const [loading, setLoading] = useState(false)
  const [erro, setErro] = useState(null)
  const [sel, setSel] = useState(null)
  const [aFechar, setAFechar] = useState(false)
  const [comExcecoes, setComExcecoes] = useState(false)
  const [validando, setValidando] = useState(null)
  const [envios, setEnvios] = useState([])

  async function carregar() {
    setLoading(true); setErro(null)
    try {
      const [r, re] = await Promise.all([
        apiFetch(`/api/crm/contabilidade/faturas?de=${PERIODO_TODAS.de}&ate=${PERIODO_TODAS.ate}`),
        apiFetch('/api/crm/contabilidade/envios').catch(() => null),
      ])
      const j = await r.json()
      if (!r.ok) throw Object.assign(new Error(j.error || ''), { status: r.status })
      setDados(j)
      queryClient.setQueryData(['financeiro-contab-meses'], agruparMeses(j))
      if (re?.ok) setEnvios(await re.json().catch(() => []))
    } catch (e) { setErro(e) }
    setLoading(false)
  }
  useEffect(() => { carregar() }, [])

  const meses = useMemo(() => agruparMeses(dados), [dados])
  // Por defeito: o mês por fechar mais antigo; senão o mais recente.
  useEffect(() => {
    if (!meses.length || (sel && meses.some(m => m.ym === sel))) return
    const abertos = meses.filter(m => m.estado !== 'fechado')
    setSel((abertos[abertos.length - 1] || meses[0]).ym)
  }, [meses, sel])
  useEffect(() => { setComExcecoes(false) }, [sel])
  const m = meses.find(x => x.ym === sel)
  const emAtraso = meses.filter(x => x.estado === 'atraso')

  async function validar(id, incluir) {
    setValidando(id)
    try {
      const r = await apiFetch('/api/crm/contabilidade/validar', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, incluir }),
      })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(j.error || 'Falha ao validar')
      await carregar()
    } catch (e) { toast(friendlyError(e.message), 'error') }
    setValidando(null)
  }

  async function reabrir(ym) {
    if (!await confirmar(`Reabrir ${rotuloMesContab(ym)}? As faturas já enviadas continuam marcadas como enviadas.`)) return
    try {
      const r = await apiFetch('/api/crm/contabilidade/reabrir', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mes: ym }),
      })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(j.error || 'Falha ao reabrir')
      await carregar()
    } catch (e) { toast(friendlyError(e.message), 'error') }
  }

  // Envia por email o que falta deste mês; o servidor só marca e fecha depois do envio.
  async function enviarEFechar() {
    if (!m) return
    const nome = rotuloMesContab(m.ym)
    const n = m.porEnviar.length
    const exc = [...m.pendencias, ...m.invalidas].map(p => `${PENDENCIAS[p.tipo].label}: ${p.descricao}${p.valor != null ? ` (${EUR2(p.valor)})` : ''}`)
    const msg = n
      ? `Enviar ${n} fatura(s) de ${nome} por email à contabilidade e ${m.fecho ? 'registar o complemento' : 'fechar o mês'}?`
      : `${nome} não tem nenhuma fatura válida para enviar: não segue email para a contabilidade. Fechar o mês só com as excepções registadas?`
    if (!await confirmar(exc.length ? `${msg} Ficam registadas ${exc.length} excepção(ões), que seguem listadas no email.` : msg)) return
    setAFechar(true)
    try {
      const r = await apiFetch('/api/crm/contabilidade/enviar', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mes: m.ym, excecoes: exc }), timeoutMs: 300_000,
      })
      const j = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(j.error || 'Falha no envio. Nada foi marcado como enviado.')
      toast(j.enviados ? `${nome}: ${j.documentos} documento(s) enviados para ${j.para}.` : `${nome} fechado sem envio de email (não havia faturas válidas).`, 'success')
      if (j.emFalta) toast(`${j.emFalta} ficheiro(s) não foram lidos e ficaram por enviar.`, 'error')
      await carregar()
    } catch (e) { toast(friendlyError(e.message), 'error') }
    setAFechar(false)
  }

  // Alternativa manual: só descarrega o ZIP do que falta, sem marcar nada.
  async function descarregarZip() {
    if (!m) return
    setAFechar(true)
    try {
      const r = await apiFetch(`/api/crm/contabilidade/export?de=${m.ym}-01&ate=${fimDoMes(m.ym)}&pendentes=1`, { timeoutMs: 300_000 })
      if (!r.ok) {
        const txt = await r.text()
        let e = `HTTP ${r.status}`
        try { e = JSON.parse(txt).error || e } catch { /* texto cru */ }
        throw new Error(e)
      }
      const blob = await r.blob()
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = (r.headers.get('Content-Disposition') || '').match(/filename="([^"]+)"/)?.[1] || `Faturas_Somnium_${m.ym}.zip`
      document.body.appendChild(a); a.click(); a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (e) { toast(friendlyError(e.message), 'error') }
    setAFechar(false)
  }

  if (erro) return <ErrorState compact title="Não foi possível carregar as faturas" error={erro} onRetry={carregar} />
  if (!dados) return <div className="text-center text-ink-muted py-12 text-sm">A carregar contabilidade...</div>

  const temPend = m && m.pendencias.length > 0
  const passos = m ? [
    [!m.pendencias.some(p => p.tipo === 'sem_doc'), 'Documentos completos', m.pendencias.filter(p => p.tipo === 'sem_doc').length],
    [!m.pendencias.some(p => p.tipo === 'validar' || p.tipo === 'por_ler'), 'Faturas lidas e validadas', m.pendencias.filter(p => p.tipo === 'validar' || p.tipo === 'por_ler').length],
    [m.porEnviar.length === 0 && m.faturas.length > 0, 'Enviado à contabilidade', m.porEnviar.length],
    [!!m.fecho && m.porEnviar.length === 0, 'Mês fechado', 0],
  ] : []
  const enviadas = m ? m.faturas.length - m.porEnviar.length : 0
  const pct = m && m.faturas.length ? Math.round(enviadas / m.faturas.length * 100) : 0
  const podeFechar = m && m.estado !== 'fechado' && (!temPend || comExcecoes)

  return (
    <>
      {emAtraso.length > 0 && (
        <div className="p-4 bg-danger/5 border border-danger/30 rounded-xl text-sm flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <p className="text-ink">
            <span className="font-semibold text-danger">{emAtraso.length} {emAtraso.length > 1 ? 'meses' : 'mês'} em atraso para a contabilidade.</span>{' '}
            {emAtraso.map(x => rotuloMesContab(x.ym)).reverse().join(', ')}. O prazo é o dia {PRAZO_DIA} do mês seguinte.
          </p>
          <button onClick={() => setSel(emAtraso[emAtraso.length - 1].ym)}
            className="shrink-0 px-3 py-1.5 rounded-lg bg-ink text-surface text-xs font-semibold">Resolver o mais antigo</button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-[230px_1fr] gap-4">
        {/* Lista de meses */}
        <div className="bg-surface-raised rounded-xl border border-line p-2 shadow-xs h-fit">
          {meses.map(x => {
            const e = ESTADOS_MES[x.estado]
            const pendentes = x.pendencias.length + x.porEnviar.length
            return (
              <button key={x.ym} onClick={() => setSel(x.ym)}
                className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg text-sm text-left transition-colors ${x.ym === sel ? 'bg-ink text-surface' : 'text-ink hover:bg-surface-muted'}`}>
                <span className="flex items-center gap-2"><span className={`w-2.5 h-2.5 rounded-full ${e.dot}`} />{rotuloMesContab(x.ym)}</span>
                {pendentes > 0 && <span className={`text-[11px] font-semibold px-1.5 rounded-full ${x.ym === sel ? 'bg-surface/20' : e.badge}`}>{pendentes}</span>}
              </button>
            )
          })}
        </div>

        {/* Mês em foco */}
        {m && (
          <div className="bg-surface-raised rounded-xl border border-line p-5 shadow-xs flex flex-col gap-4 min-w-0">
            <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-lg font-semibold text-ink">{rotuloMesContab(m.ym)}</h2>
                  <span className={`text-xs font-medium px-2 py-0.5 rounded-full ${ESTADOS_MES[m.estado].badge}`}>{ESTADOS_MES[m.estado].label}</span>
                </div>
                <p className={`text-xs mt-0.5 ${m.estado === 'atraso' ? 'text-danger' : 'text-ink-muted'}`}>
                  Prazo {m.prazo.toLocaleDateString('pt-PT')}{m.estado === 'atraso' ? ' · ultrapassado' : ''}
                  {m.fecho && ` · fechado a ${new Date(m.fecho.fechado_em).toLocaleDateString('pt-PT')}`}
                </p>
              </div>
              <div className="flex flex-col items-stretch sm:items-end gap-2">
                {m.estado === 'fechado'
                  ? <button onClick={() => reabrir(m.ym)} className="px-3 py-1.5 rounded-lg border border-line text-xs font-medium text-ink-muted hover:text-ink">Reabrir mês</button>
                  : (
                    <button onClick={enviarEFechar} disabled={!podeFechar || aFechar || loading}
                      className="flex items-center justify-center gap-2 px-4 py-2 bg-accent text-accent-foreground text-sm font-semibold rounded-xl hover:brightness-95 disabled:opacity-50 transition">
                      <Mail className="w-4 h-4" />
                      {aFechar ? 'A enviar...' : m.estado === 'complementar' ? `Enviar complemento (${m.porEnviar.length})` : m.porEnviar.length ? `Enviar à contabilidade e fechar (${m.porEnviar.length})` : 'Fechar mês sem envio'}
                    </button>
                  )}
                {m.porEnviar.length > 0 && (
                  <button onClick={descarregarZip} disabled={aFechar}
                    className="inline-flex items-center justify-end gap-1 text-xs text-ink-muted hover:text-ink underline disabled:opacity-50">
                    <Download className="w-3.5 h-3.5" /> Só descarregar o ZIP
                  </button>
                )}
                {temPend && m.estado !== 'fechado' && (
                  <label className="flex items-center gap-2 text-xs text-ink-muted">
                    <input type="checkbox" checked={comExcecoes} onChange={e => setComExcecoes(e.target.checked)} />
                    Fechar com {m.pendencias.length} excepção(ões) registada(s)
                  </label>
                )}
              </div>
            </div>

            <div>
              <div className="h-1.5 bg-surface-muted rounded-full overflow-hidden"><div className="h-full bg-accent" style={{ width: `${pct}%` }} /></div>
              <p className="text-xs text-ink-muted mt-1.5">
                {enviadas} de {m.faturas.length} fatura(s) enviadas · {EUR2(m.total)}{m.pendencias.length ? ` · ${m.pendencias.length} pendência(s)` : ''}
              </p>
            </div>

            <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {passos.map(([ok, label, n]) => (
                <li key={label} className={`flex items-center gap-2 text-sm px-3 py-2 rounded-lg border ${ok ? 'border-success/30 bg-success/5' : 'border-line'}`}>
                  {ok ? <Check className="w-4 h-4 text-success" /> : <span className={`w-4 h-4 rounded-full border-2 ${m.estado === 'atraso' ? 'border-danger' : 'border-warning'}`} />}
                  <span className="text-ink">{label}</span>
                  {!ok && n > 0 && <span className="ml-auto text-xs text-ink-muted">{n} em falta</span>}
                </li>
              ))}
            </ul>

            {m.fecho?.excecoes?.length > 0 && (
              <div className="p-3 rounded-lg bg-warning/10 border border-warning/30 text-xs">
                <p className="font-semibold text-warning mb-1">Fechado com excepções</p>
                <ul className="list-disc ml-4 text-ink-muted">{m.fecho.excecoes.map((t, i) => <li key={i}>{t}</li>)}</ul>
              </div>
            )}

            <ScrollableTable>
              <table className="min-w-full text-sm">
                <thead>
                  <tr className="border-b border-line text-ink-muted text-xs uppercase tracking-wide">
                    <th className="text-left py-2 px-3">Data</th>
                    <th className="text-left py-2 px-3">Despesa</th>
                    <th className="text-right py-2 px-3">Valor</th>
                    <th className="text-left py-2 px-3">Estado</th>
                    <th className="py-2 px-3" />
                  </tr>
                </thead>
                <tbody>
                  {[...m.pendencias, ...m.invalidas].map(p => (
                    <tr key={`${p.tipo}:${p.id}`} className="border-b border-line align-top">
                      <td className="py-2 px-3 text-xs text-ink-muted whitespace-nowrap">{p.data}</td>
                      <td className="py-2 px-3 text-ink">
                        {p.url ? <a href={p.url} target="_blank" rel="noopener noreferrer" className="font-medium hover:underline">{p.descricao}</a> : <span className="font-medium">{p.descricao}</span>}
                        {p.projeto && <span className="block text-xs text-ink-muted">{p.projeto}</span>}
                        {p.motivos?.length > 0 && <ul className="text-xs text-ink-muted list-disc ml-4 mt-1">{p.motivos.map((t, i) => <li key={i}>{t}</li>)}</ul>}
                      </td>
                      <td className="py-2 px-3 text-right num whitespace-nowrap">{p.valor == null ? '—' : EUR2(p.valor)}</td>
                      <td className="py-2 px-3 whitespace-nowrap"><span className={`text-xs px-2 py-0.5 rounded-full ${PENDENCIAS[p.tipo].cls}`}>{PENDENCIAS[p.tipo].label}</span></td>
                      <td className="py-2 px-3">
                        <div className="flex gap-2 justify-end">
                          {(p.tipo === 'sem_doc' || p.tipo === 'sem_fatura') && <AnexarFatura despesaId={p.id} onFeito={carregar} />}
                          {p.tipo === 'validar' && p.id.startsWith('d:') && <AnexarFatura despesaId={p.id.split(':')[1]} onFeito={carregar} />}
                          {p.tipo === 'validar' && <>
                            <button disabled={validando === p.id} onClick={() => validar(p.id, true)}
                              className="px-3 py-1 rounded-lg bg-success/10 text-success border border-success/30 text-xs font-medium disabled:opacity-50">Incluir</button>
                            <button disabled={validando === p.id} onClick={() => validar(p.id, false)}
                              className="px-3 py-1 rounded-lg bg-danger/10 text-danger border border-danger/30 text-xs font-medium disabled:opacity-50">Excluir</button>
                          </>}
                        </div>
                      </td>
                    </tr>
                  ))}
                  {m.faturas.map(f => (
                    <tr key={f.id} className="border-b border-line">
                      <td className="py-2 px-3 text-xs text-ink-muted whitespace-nowrap">{f.data}</td>
                      <td className="py-2 px-3 text-ink">
                        <a href={f.url} target="_blank" rel="noopener noreferrer" className="font-medium hover:underline inline-flex items-center gap-1">
                          <FileText className="w-3.5 h-3.5 shrink-0" /> {f.descricao}
                        </a>
                        {(f.fornecedor || f.projeto) && <span className="block text-xs text-ink-muted">{[f.fornecedor, f.projeto].filter(Boolean).join(' · ')}</span>}
                      </td>
                      <td className="py-2 px-3 text-right num whitespace-nowrap">{f.valor == null ? '—' : EUR2(f.valor)}</td>
                      <td className="py-2 px-3 whitespace-nowrap">
                        {f.enviada_em
                          ? <span className="text-xs px-2 py-0.5 rounded-full bg-success/15 text-success">Enviada {String(f.enviada_em).slice(0, 10)}</span>
                          : <span className="text-xs px-2 py-0.5 rounded-full bg-warning/15 text-warning">Por enviar</span>}
                      </td>
                      <td />
                    </tr>
                  ))}
                  {!m.faturas.length && !m.pendencias.length && !m.invalidas.length && (
                    <tr><td colSpan={5} className="py-8 text-center text-ink-muted text-xs">Sem despesas registadas neste mês</td></tr>
                  )}
                </tbody>
              </table>
            </ScrollableTable>
          </div>
        )}
      </div>

      {/* Histórico de envios */}
      <div className="bg-surface-raised rounded-xl border border-line p-5 shadow-xs">
        <h2 className="text-sm font-semibold text-ink mb-3">Histórico de envios à contabilidade</h2>
        {envios.length ? (
          <ScrollableTable>
            <table className="min-w-full text-sm">
              <thead>
                <tr className="border-b border-line text-ink-muted text-xs uppercase tracking-wide">
                  <th className="text-left py-2 px-3">Enviado em</th>
                  <th className="text-left py-2 px-3">Mês</th>
                  <th className="text-left py-2 px-3">Tipo</th>
                  <th className="text-right py-2 px-3">Documentos</th>
                  <th className="text-right py-2 px-3">Total</th>
                  <th className="text-left py-2 px-3">Email</th>
                </tr>
              </thead>
              <tbody>
                {envios.map(e => (
                  <tr key={e.id} className="border-b border-line">
                    <td className="py-2 px-3 text-xs text-ink-muted whitespace-nowrap">{new Date(e.enviado_em).toLocaleString('pt-PT', { dateStyle: 'short', timeStyle: 'short' })}</td>
                    <td className="py-2 px-3 text-ink">{rotuloMesContab(e.mes)}</td>
                    <td className="py-2 px-3">
                      <span className={`text-xs px-2 py-0.5 rounded-full ${e.tipo === 'complemento' ? 'bg-warning/15 text-warning' : 'bg-success/15 text-success'}`}>
                        {e.tipo === 'complemento' ? 'Complemento' : 'Fecho'}
                      </span>
                    </td>
                    <td className="py-2 px-3 text-right num">{e.faturas}</td>
                    <td className="py-2 px-3 text-right num whitespace-nowrap">{e.total == null ? '—' : EUR2(e.total)}</td>
                    <td className="py-2 px-3 text-xs">
                      {e.message_id
                        ? <a href={`https://mail.google.com/mail/u/0/#sent/${e.message_id}`} target="_blank" rel="noopener noreferrer" className="hover:underline">abrir no Gmail</a>
                        : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </ScrollableTable>
        ) : <p className="text-xs text-ink-muted">Ainda não há envios registados. Os envios feitos pelo botão acima ficam aqui, com ligação para o email.</p>}
      </div>
    </>
  )
}

// Anexa um documento à despesa sem sair da aba Contabilidade; a IA lê-o e a lista recarrega.
function AnexarFatura({ despesaId, onFeito }) {
  const toast = useToast()
  const [aEnviar, setAEnviar] = useState(false)
  async function enviar(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || !despesaId) return
    setAEnviar(true)
    try {
      const fd = new FormData()
      fd.append('file', file)
      const r = await apiFetch(`/api/crm/despesas/${despesaId}/upload`, { method: 'POST', body: fd })
      const d = await r.json()
      if (!r.ok || d.error) throw new Error(d.error || 'Não foi possível enviar o ficheiro.')
      avisarLeitura(toast, d)
      toast('Fatura anexada. A lista foi actualizada.', 'success')
      onFeito?.()
    } catch (err) { toast(friendlyError(err.message || 'Não foi possível enviar o ficheiro.'), 'error') }
    finally { setAEnviar(false) }
  }
  return (
    <label className={`shrink-0 inline-flex items-center gap-1.5 px-3 py-1 rounded-lg border border-line text-xs font-medium cursor-pointer ${aEnviar ? 'opacity-50 pointer-events-none' : 'hover:bg-surface-muted'}`}>
      <Upload className="w-3.5 h-3.5" /> {aEnviar ? 'A ler fatura…' : 'Anexar fatura'}
      <input type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,.heic" className="hidden" onChange={enviar} disabled={aEnviar} />
    </label>
  )
}

function ContaCorrenteTab({ conta }) {
  if (!conta) return <div className="text-center text-ink-muted py-12 text-sm">A carregar conta corrente...</div>

  const movimentos = conta.movimentos ?? []
  const saldo = conta.saldo ?? 0
  const totalEntradas = movimentos.filter(m => m.tipo === 'entrada').reduce((s, m) => s + m.valor, 0)
  const totalSaidas = movimentos.filter(m => m.tipo === 'saida').reduce((s, m) => s + m.valor, 0)

  return (
    <>
      {/* Saldo actual */}
      <div className="bg-surface-raised  rounded-xl border border-line  p-6 shadow-xs">
        <span className="text-xs text-ink-muted uppercase tracking-wide block mb-1">Saldo Conta Somnium Properties</span>
        <span className={`text-3xl font-bold ${saldo >= 0 ? 'text-success' : 'text-danger'}`}>{EUR(saldo)}</span>
        {conta?.dataInicio && <span className="text-xs text-ink-muted block mt-1">desde {conta.dataInicio}</span>}
        <div className="flex gap-6 mt-3">
          <div>
            <span className="text-xs text-ink-muted block">Total entradas</span>
            <span className="text-sm num font-semibold text-success">{EUR(totalEntradas)}</span>
          </div>
          <div>
            <span className="text-xs text-ink-muted block">Total saídas</span>
            <span className="text-sm num font-semibold text-danger">{EUR(totalSaidas)}</span>
          </div>
          <div>
            <span className="text-xs text-ink-muted block">Movimentos</span>
            <span className="text-sm font-semibold text-ink">{movimentos.length}</span>
          </div>
        </div>
      </div>

      {/* Extrato */}
      <div className="bg-surface-raised  rounded-xl border border-line  p-5 shadow-xs">
        <h2 className="text-sm font-semibold text-ink mb-4">Extrato</h2>
        {movimentos.length > 0 ? (
          <div className="overflow-x-auto">
            <table className="min-w-full text-sm">
              <thead>
                <tr className="border-b border-line text-ink-muted text-xs uppercase tracking-wide">
                  <th className="text-left py-2 px-3">Data</th>
                  <th className="text-left py-2 px-3">Descrição</th>
                  <th className="text-left py-2 px-3">Categoria</th>
                  <th className="text-right py-2 px-3">Entrada</th>
                  <th className="text-right py-2 px-3">Saída</th>
                  <th className="text-right py-2 px-3">Saldo</th>
                </tr>
              </thead>
              <tbody>
                {[...movimentos].reverse().map((m, i) => (
                  <tr key={i} className="border-b border-line hover:bg-surface">
                    <td className="py-2 px-3 text-xs text-ink-muted whitespace-nowrap">{m.data}</td>
                    <td className="py-2 px-3 font-medium text-ink">
                      {m.descricao}
                      {m.projetado && <span className="ml-2 text-[10px] text-ink-muted font-normal">(auto)</span>}
                    </td>
                    <td className="py-2 px-3 text-xs text-ink-muted">{m.categoria || '—'}</td>
                    <td className="py-2 px-3 text-right num text-success">
                      {m.tipo === 'entrada' ? EUR(m.valor) : ''}
                    </td>
                    <td className="py-2 px-3 text-right num text-danger">
                      {m.tipo === 'saida' ? EUR(m.valor) : ''}
                    </td>
                    <td className={`py-2 px-3 text-right num font-semibold ${m.saldo >= 0 ? 'text-ink' : 'text-danger'}`}>
                      {EUR(m.saldo)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p className="text-xs text-ink-muted text-center py-8">Sem movimentos registados</p>
        )}
      </div>
    </>
  )
}

// TESOURARIA — PAGAMENTOS AGRUPADOS POR NEGÓCIO
// ══════════════════════════════════════════════════════════════
function TesourariaPagamentos({ pendentes, confirmarPagamento }) {
  const [expandedDeals, setExpandedDeals] = useState(new Set())
  const toggleDeal = (id) => setExpandedDeals(prev => {
    const next = new Set(prev)
    next.has(id) ? next.delete(id) : next.add(id)
    return next
  })

  const comTranches = pendentes.filter(n => (n.pagamentosFaseados || []).length > 0)
  const semTranches = pendentes.filter(n => !(n.pagamentosFaseados || []).length)

  if (!comTranches.length && !semTranches.length) {
    return (
      <div className="bg-surface-raised  rounded-xl border border-line  p-5 shadow-xs">
        <h2 className="text-sm font-semibold text-ink mb-3">Pagamentos</h2>
        <p className="text-xs text-ink-muted text-center py-6">Sem pagamentos pendentes</p>
      </div>
    )
  }

  return (
    <div className="space-y-3">
      <h2 className="text-sm font-semibold text-ink">Pagamentos por Negócio</h2>

      {comTranches.map(n => {
        const pags = n.pagamentosFaseados || []
        const received = pags.filter(p => p.recebido)
        const totalVal = pags.reduce((s, p) => s + (parseFloat(p.valor) || 0), 0)
        const recVal = received.reduce((s, p) => s + (parseFloat(p.valor) || 0), 0)
        const pct = totalVal > 0 ? Math.round((recVal / totalVal) * 100) : 0
        const isOpen = expandedDeals.has(n.id)
        const temAtrasado = pags.some(p => !p.recebido && p.data && new Date(p.data) < new Date())
        const nextPending = pags.find(p => !p.recebido)

        return (
          <div key={n.id} className={`bg-surface-raised rounded-xl border shadow-sm overflow-hidden ${temAtrasado ? 'border-danger/30' : 'border-line'}`}>
            {/* Card header — always visible */}
            <button onClick={() => toggleDeal(n.id)} className="w-full flex items-center gap-3 px-4 py-3 hover:bg-surface transition-colors text-left">
              {isOpen ? <ChevronUp className="w-4 h-4 text-ink-muted shrink-0" /> : <ChevronDown className="w-4 h-4 text-ink-muted shrink-0" />}
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-ink truncate">{n.movimento}</span>
                  <CatBadge cat={n.categoria} />
                  {n.fase && <span className={`px-1.5 py-0.5 rounded-full text-[10px] font-medium ${FASE_COLOR[n.fase] ?? 'bg-surface-muted text-ink-muted'}`}>{n.fase}</span>}
                  {temAtrasado && <span className="px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-danger/15 text-danger">ATRASADO</span>}
                </div>
                <div className="flex items-center gap-3 mt-1.5">
                  <div className="flex-1 max-w-[200px] bg-surface-muted rounded-full h-2">
                    <div className={`h-full rounded-full transition-[background-color,border-color,color,box-shadow,opacity,transform] ${pct === 100 ? 'bg-success' : temAtrasado ? 'bg-red-400' : 'bg-yellow-400'}`} style={{ width: `${pct}%` }} />
                  </div>
                  <span className="text-xs text-ink-muted">{received.length}/{pags.length} tranches</span>
                </div>
              </div>
              <div className="text-right num shrink-0">
                <p className="text-sm num font-semibold text-ink">{EUR(recVal)} <span className="text-ink-muted font-normal">/ {EUR(totalVal)}</span></p>
                {nextPending?.data && <p className="text-[10px] text-ink-muted mt-0.5">Próx: {nextPending.data}</p>}
              </div>
            </button>

            {/* Expanded — tranche list */}
            {isOpen && (
              <div className="border-t border-line px-4 py-3 bg-surface space-y-1.5">
                {pags.map((p, idx) => {
                  const atrasado = !p.recebido && p.data && new Date(p.data) < new Date()
                  return (
                    <div key={idx} className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-sm ${
                      p.recebido ? 'bg-success/10 border-success/30' :
                      atrasado ? 'bg-danger/10 border-danger/30' :
                      'bg-warning/10 border-warning/30'
                    }`}>
                      {p.recebido
                        ? <Check className="w-4 h-4 text-success shrink-0" />
                        : <div className={`w-4 h-4 rounded-full border-2 shrink-0 ${atrasado ? 'border-red-400' : 'border-yellow-400'}`} />
                      }
                      <div className="flex-1 min-w-0">
                        <p className="text-xs font-medium text-ink">{p.descricao || 'Pagamento'}</p>
                        <p className="text-[10px] text-ink-muted">{p.data || 'Sem data'} {atrasado && <span className="text-danger font-medium">— ATRASADO</span>}</p>
                      </div>
                      <span className={`text-xs num font-semibold shrink-0 ${p.recebido ? 'text-success' : atrasado ? 'text-danger' : 'text-warning'}`}>{EUR(p.valor)}</span>
                      {!p.recebido && (
                        <button
                          onClick={() => confirmarPagamento(n.id, idx, `${n.movimento} — ${p.descricao || 'Pagamento'} (${EUR(p.valor)})`)}
                          className="px-2.5 py-1.5 text-[10px] font-medium bg-success text-white rounded-md hover:bg-green-700 transition-colors shrink-0"
                        >
                          Confirmar
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        )
      })}

      {semTranches.length > 0 && (
        <div className="bg-surface-raised  rounded-xl border border-line  p-5 shadow-xs">
          <h3 className="text-xs text-ink-muted uppercase tracking-wide mb-3">Negócios sem tranches definidas</h3>
          <NegociosTable rows={semTranches} emptyMsg="" />
        </div>
      )}
    </div>
  )
}

// RENTABILIDADE TAB
// ══════════════════════════════════════════════════════════════
function RentabilidadeTab({ rent }) {
  const C = useChartColors()
  if (!rent) return <div className="text-center text-ink-muted py-12 text-sm">A carregar rentabilidade...</div>

  return (
    <>
      {/* KPIs de topo */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 sm:gap-4">
        <div className="bg-surface-raised  rounded-xl border border-line  p-4 shadow-xs">
          <span className="text-xs text-ink-muted uppercase tracking-wide block mb-1">Ciclo Médio</span>
          <span className="text-2xl font-bold text-ink">{rent.cicloMedio != null ? `${rent.cicloMedio} dias` : '—'}</span>
          <span className="text-xs text-ink-muted block mt-1">Adicionado → Proposta aceite ({rent.cicloCount} imóveis)</span>
        </div>
        <div className="bg-surface-raised  rounded-xl border border-line  p-4 shadow-xs">
          <span className="text-xs text-ink-muted uppercase tracking-wide block mb-1">Faturação Total</span>
          <span className="text-2xl font-bold text-success">{EUR(rent.totalPipeline)}</span>
        </div>
        <div className="bg-surface-raised  rounded-xl border border-line  p-4 shadow-xs">
          <span className="text-xs text-ink-muted uppercase tracking-wide block mb-1">Concentração de Risco</span>
          <span className={`text-2xl font-bold ${rent.concentracao > 60 ? 'text-danger' : rent.concentracao > 40 ? 'text-warning' : 'text-success'}`}>
            {rent.concentracao}%
          </span>
          <span className="text-xs text-ink-muted block mt-1 truncate">{rent.topDeal || '—'}</span>
        </div>
        <div className="bg-surface-raised  rounded-xl border border-line  p-4 shadow-xs">
          <span className="text-xs text-ink-muted uppercase tracking-wide block mb-1">Modelos Ativos</span>
          <span className="text-2xl font-bold text-ink">{rent.modelos?.length ?? 0}</span>
        </div>
      </div>

      {/* Margem por Modelo */}
      <div className="bg-surface-raised  rounded-xl border border-line  p-5 shadow-xs">
        <h2 className="text-sm font-semibold text-ink mb-4">Margem por Modelo de Negócio</h2>
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3 mb-4">
          {(rent.modelos || []).map(m => (
            <div key={m.modelo} className="rounded-lg p-4 border border-line" style={{ borderLeftColor: CAT_COLORS[m.modelo] ?? '#475569', borderLeftWidth: '4px' }}>
              <p className="text-xs text-ink-muted font-medium">{m.modelo}</p>
              <p className="text-xl font-bold text-ink mt-1">{EUR(m.lucroEst)}</p>
              <div className="flex justify-between text-xs text-ink-muted mt-1">
                <span>{m.count} deal{m.count !== 1 ? 's' : ''}</span>
                <span>Média: {EUR(m.mediaEst)}</span>
              </div>
              {m.lucroReal > 0 && <p className="text-xs text-success num mt-1">Real: {EUR(m.lucroReal)}</p>}
            </div>
          ))}
        </div>
        {(rent.modelos || []).length > 0 && (
          <ResponsiveContainer width="100%" height={200}>
            <BarChart data={rent.modelos} margin={{ left: 10 }}>
              <CartesianGrid strokeDasharray="3 3" stroke={C.grid} />
              <XAxis dataKey="modelo" tick={{ fontSize: 10, fill: C.axis }} />
              <YAxis tick={{ fontSize: 10, fill: C.axis }} tickFormatter={v => `${(v/1000).toFixed(0)}k`} />
              <Tooltip {...tooltipProps(C)} formatter={v => EUR(v)} />
              <Bar dataKey="lucroEst" name="Estimado" radius={[3,3,0,0]}>
                {rent.modelos.map((m, i) => <Cell key={i} fill={CAT_COLORS[m.modelo] ?? CAT_COLORS_LIST[i % CAT_COLORS_LIST.length]} />)}
              </Bar>
              <Bar dataKey="lucroReal" name="Real" fill={C.success} radius={[3,3,0,0]} />
            </BarChart>
          </ResponsiveContainer>
        )}
      </div>

      {/* Rentabilidade por Consultor */}
      {(rent.consultores || []).length > 0 && (
        <div className="bg-surface-raised  rounded-xl border border-line  p-5 shadow-xs">
          <h2 className="text-sm font-semibold text-ink mb-3">Rentabilidade por Consultor</h2>
          <table className="min-w-full text-sm">
            <thead>
              <tr className="border-b border-line text-ink-muted text-xs uppercase tracking-wide">
                <th className="text-left py-2 px-3">Consultor</th>
                <th className="text-right py-2 px-3">Deals</th>
                <th className="text-right py-2 px-3">Faturação Estimada</th>
                <th className="text-right py-2 px-3">Faturação Real</th>
                <th className="text-right py-2 px-3">Média / Deal</th>
              </tr>
            </thead>
            <tbody>
              {rent.consultores.map(c => (
                <tr key={c.nome} className="border-b border-line hover:bg-surface">
                  <td className="py-2 px-3 font-medium text-ink">{c.nome}</td>
                  <td className="py-2 px-3 text-right text-ink-muted">{c.count}</td>
                  <td className="py-2 px-3 text-right num text-ink font-semibold">{EUR(c.lucroEst)}</td>
                  <td className="py-2 px-3 text-right num text-success">{c.lucroReal > 0 ? EUR(c.lucroReal) : '—'}</td>
                  <td className="py-2 px-3 text-right num text-ink-muted">{EUR(c.mediaEst)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* ROI por Investidor */}
      {(rent.investidores || []).length > 0 && (
        <div className="bg-surface-raised  rounded-xl border border-line  p-5 shadow-xs">
          <h2 className="text-sm font-semibold text-ink mb-3">ROI por Investidor</h2>
          <table className="min-w-full text-sm">
            <thead>
              <tr className="border-b border-line text-ink-muted text-xs uppercase tracking-wide">
                <th className="text-left py-2 px-3">Investidor</th>
                <th className="text-right py-2 px-3">Negócios</th>
                <th className="text-right py-2 px-3">Faturação Estimada</th>
                <th className="text-right py-2 px-3">Faturação Real</th>
                <th className="text-right py-2 px-3">Capital Investido</th>
                <th className="text-right py-2 px-3">ROI</th>
              </tr>
            </thead>
            <tbody>
              {rent.investidores.map(inv => (
                <tr key={inv.nome} className="border-b border-line hover:bg-surface">
                  <td className="py-2 px-3 font-medium text-ink">{inv.nome}</td>
                  <td className="py-2 px-3 text-right text-ink-muted">{inv.count}</td>
                  <td className="py-2 px-3 text-right num text-ink font-semibold">{EUR(inv.lucroEst)}</td>
                  <td className="py-2 px-3 text-right num text-success">{inv.lucroReal > 0 ? EUR(inv.lucroReal) : '—'}</td>
                  <td className="py-2 px-3 text-right num text-ink-muted">{inv.capitalInvestido > 0 ? EUR(inv.capitalInvestido) : '—'}</td>
                  <td className="py-2 px-3 text-right num text-ink-muted">
                    {(inv.roiReal ?? inv.roiEst) != null ? `${(inv.roiReal ?? inv.roiEst).toFixed(1)}%` : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  )
}

// ══════════════════════════════════════════════════════════════
// SHARED COMPONENTS
// ══════════════════════════════════════════════════════════════
function CatBadge({ cat }) {
  const color = CAT_COLORS[cat] ?? '#475569'
  return (
    <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs font-medium bg-surface-muted text-ink whitespace-nowrap">
      <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: color }} aria-hidden="true" />{cat}
    </span>
  )
}

function NegociosTable({ rows, emptyMsg = 'Sem dados' }) {
  return (
    <table className="min-w-full text-sm">
      <thead>
        <tr className="border-b border-line text-ink-muted text-xs uppercase tracking-wide">
          <th className="text-left py-2 px-3">Negócio</th>
          <th className="text-left py-2 px-3">Categoria</th>
          <th className="text-left py-2 px-3">Fase</th>
          <th className="text-right py-2 px-3">Faturação Estimada</th>
          <th className="text-left py-2 px-3">Data Estimada</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(n => (
          <tr key={n.id} className="border-b border-line hover:bg-surface">
            <td className="py-2 px-3 font-medium text-ink">{n.movimento}</td>
            <td className="py-2 px-3"><CatBadge cat={n.categoria} /></td>
            <td className="py-2 px-3">
              <span className={`px-2 py-0.5 rounded-full text-xs font-medium ${FASE_COLOR[n.fase] ?? 'bg-surface-muted text-ink-muted'}`}>
                {n.fase ?? '—'}
              </span>
            </td>
            <td className="py-2 px-3 text-right num font-bold text-ink">{EUR(n.lucroEstimado)}</td>
            <td className="py-2 px-3 text-ink-muted text-xs">{n.dataEstimada ?? n.dataVenda ?? '—'}</td>
          </tr>
        ))}
        {!rows.length && (
          <tr><td colSpan={5} className="py-8 text-center text-ink-muted text-xs">{emptyMsg}</td></tr>
        )}
      </tbody>
    </table>
  )
}

function EmptyState() {
  return <p className="text-xs text-ink-muted text-center py-10">Sem dados suficientes</p>
}

// ── Estado documental (auditoria D3) ─────────────────────────
// Fatura e envio à contabilidade em colunas separadas.
// Estados contabilísticos, por ordem de prioridade (o melhor documento da despesa ganha).
const ESTADO_CONTAB = {
  valida:    { label: 'Válida',    cls: 'bg-success/15 text-success' },
  a_validar: { label: 'A validar', cls: 'bg-warning/15 text-warning' },
  por_ler:   { label: 'Em leitura', cls: 'bg-surface-muted text-ink-muted' },
  invalida:  { label: 'Inválida',  cls: 'bg-danger/10 text-danger' },
  em_falta:  { label: 'Em falta',  cls: 'bg-danger/10 text-danger' },
}
const ORDEM_CONTAB = Object.keys(ESTADO_CONTAB)
const ESTADOS_TRATAR = new Set(['a_validar', 'invalida', 'em_falta'])

function mapaEstadoContab(j) {
  const m = {}
  const marcar = (id, estado, motivos = []) => {
    if (!id) return
    const atual = m[id]
    if (atual && ORDEM_CONTAB.indexOf(atual.estado) <= ORDEM_CONTAB.indexOf(estado)) return
    m[id] = { estado, motivos }
  }
  const despesaDe = id => String(id || '').startsWith('d:') ? String(id).split(':')[1] : null
  for (const f of j.faturas || []) if (f.fonte === 'despesa') marcar(f.registo_id, 'valida')
  for (const a of j.aValidar || []) marcar(despesaDe(a.id), 'a_validar', a.motivos)
  for (const p of j.porLer || []) marcar(despesaDe(p.id), 'por_ler')
  for (const s of j.semFatura || []) marcar(s.id, 'invalida', s.motivos)
  for (const p of j.porDocumentar || []) marcar(p.id, 'em_falta', ['Sem fatura nem comprovativo anexado'])
  return m
}

function EstadoColunas({ d, contab, onEnviada }) {
  // A fatura mostra-se sempre que existe; "Em falta" só para despesas abrangidas
  // pela regra dos documentos (registadas desde 19/10/2026).
  const td = 'py-2 px-3 whitespace-nowrap'
  if (!lancamento(d) || !(valorDespesa(d) > 0)) return <><td className={`${td} text-xs text-ink-muted`}>—</td><td className={`${td} text-xs text-ink-muted`}>—</td></>
  const e = temDocumento(d) ? 'documentada' : estadoDocumental(d) ? 'por_documentar' : null
  const enviada = d.enviada_contabilidade_em ?? d.enviadaContabilidadeEm
  const pill = 'px-2 py-0.5 rounded-full text-xs font-medium'
  return (
    <>
      <td className={td}>{contab ? (
        <span className={`${pill} ${ESTADO_CONTAB[contab.estado].cls}`} title={(contab.motivos || []).join('\n') || undefined}>
          {ESTADO_CONTAB[contab.estado].label}
          {contab.motivos?.length > 0 && contab.estado !== 'em_falta' && <span className="ml-1 font-normal opacity-80">· {String(contab.motivos[0]).replace(/^[^:]*:\s*/, '').slice(0, 40)}</span>}
        </span>
      ) : !e ? <span className="text-xs text-ink-muted">—</span> : e === 'por_documentar'
        ? <span className={`${pill} bg-danger/10 text-danger`}>Em falta</span>
        : <span className={`${pill} bg-success/15 text-success`}>Anexada</span>}</td>
      <td className={td} onClick={e => e.stopPropagation()}>
        <button type="button" onClick={() => onEnviada(d, !enviada)}
          title={enviada ? 'Clicar para desmarcar' : 'Clicar para marcar como enviada à contabilidade'}
          className={`${pill} ${enviada ? 'bg-success/15 text-success' : 'bg-surface-muted text-ink-muted hover:bg-accent/20 hover:text-ink'}`}>
          {enviada ? `Sim · ${new Date(enviada).toLocaleDateString('pt-PT')}` : 'Não · marcar'}
        </button>
      </td>
    </>
  )
}


// Resumo do que o leitor tirou do anexo; avisos críticos a vermelho.
function LeituraResumo({ l }) {
  const critico = (l.avisos || []).some(a => /^\s*CR[IÍ]TICO/i.test(a))
  const partes = [l.numero && `N.º ${l.numero}`, l.fornecedor_nif && `NIF ${l.fornecedor_nif}`, l.total != null && EUR(l.total)].filter(Boolean)
  return (
    <span className={`text-[11px] shrink-0 ${critico ? 'text-danger' : l.avisos?.length ? 'text-warning' : 'text-ink-muted'}`}
      title={[...(l.avisos || []), l.cliente && `Cliente: ${l.cliente}${l.cliente_nif ? ` (NIF ${l.cliente_nif})` : ''}`].filter(Boolean).join('\n')}>
      {critico ? 'Não serve à contabilidade · ' : ''}{partes.join(' · ')}
    </span>
  )
}

const RASCUNHO_FATURA = 'Fatura em leitura…'
const MOEDAS_DESPESA = ['EUR', 'USD', 'GBP', 'CHF', 'BRL']
const fmtMoeda = (v, m) => new Intl.NumberFormat('pt-PT', { style: 'currency', currency: m || 'EUR' }).format(Number(v) || 0)
function documentosDe(d) {
  try { const v = typeof d?.documentos === 'string' ? JSON.parse(d.documentos) : d?.documentos; return Array.isArray(v) ? v : [] } catch { return [] }
}

// Registado vs Fatura: mostra o que a leitura encontrou e deixa aplicar campo a campo.
function ComparacaoFatura({ f, leitura, onAplicar }) {
  const estrangeira = leitura.moeda && leitura.moeda !== 'EUR'
  const num = v => (v == null || v === '' ? null : Number(v))
  const linhas = [
    { k: 'valor', l: 'Valor', reg: estrangeira ? (f.moeda === leitura.moeda ? num(f.valor_moeda) : null) : num(f.custo_mensal), fat: num(leitura.total),
      fmt: v => fmtMoeda(v, estrangeira ? leitura.moeda : 'EUR'),
      aplicar: () => estrangeira ? { moeda: leitura.moeda, valor_moeda: leitura.total } : { custo_mensal: leitura.total, custo_anual: 0 } },
    { k: 'data', l: 'Data', reg: f.data || null, fat: leitura.data, fmt: v => new Date(v).toLocaleDateString('pt-PT'), aplicar: () => ({ data: leitura.data }) },
    { k: 'fornecedor', l: 'Fornecedor', reg: f.fornecedor || null, fat: leitura.fornecedor, aplicar: () => ({ fornecedor: leitura.fornecedor }) },
    { k: 'fornecedor_nif', l: 'NIF fornecedor', reg: f.fornecedor_nif || null, fat: leitura.fornecedor_nif, aplicar: () => ({ fornecedor_nif: leitura.fornecedor_nif }) },
    { k: 'numero_fatura', l: 'Nº da fatura', reg: f.numero_fatura || null, fat: leitura.numero, aplicar: () => ({ numero_fatura: leitura.numero }) },
    { k: 'valor_sem_iva', l: 'Sem IVA', reg: num(f.valor_sem_iva), fat: num(leitura.sem_iva), fmt: v => fmtMoeda(v, estrangeira ? leitura.moeda : 'EUR'), aplicar: () => ({ valor_sem_iva: leitura.sem_iva }) },
    { k: 'valor_iva', l: 'IVA', reg: num(f.valor_iva), fat: num(leitura.iva), fmt: v => fmtMoeda(v, estrangeira ? leitura.moeda : 'EUR'), aplicar: () => ({ valor_iva: leitura.iva }) },
  ].filter(x => x.fat != null && x.fat !== '')
  const igual = x => x.reg != null && (typeof x.fat === 'number' ? Math.abs(Number(x.reg) - x.fat) <= 0.01 : String(x.reg).trim().toLowerCase() === String(x.fat).trim().toLowerCase())
  const pendentes = linhas.filter(x => !igual(x))
  const critico = (leitura.avisos || []).filter(a => /^\s*CR[IÍ]TICO/i.test(a))
  const show = v => v == null ? '—' : v
  return (
    <div className="mt-4 rounded-lg border border-line overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-surface">
        <span className="text-xs font-semibold text-ink">Registado vs Fatura{leitura.lido_em ? ` · lida a ${new Date(leitura.lido_em).toLocaleDateString('pt-PT')}` : ''}{leitura.confianca ? ` · confiança ${leitura.confianca}` : ''}</span>
        {pendentes.length > 0 && <button type="button" onClick={() => onAplicar(Object.assign({}, ...pendentes.map(x => x.aplicar())))} className="px-3 py-1 text-xs rounded-lg bg-accent text-accent-foreground font-semibold">Aplicar todos ({pendentes.length})</button>}
      </div>
      <div className="overflow-x-auto">
        <table className="min-w-full text-xs">
          <thead><tr className="text-ink-muted border-b border-line"><th className="text-left py-1.5 px-3">Campo</th><th className="text-left py-1.5 px-3">Registado</th><th className="text-left py-1.5 px-3">Na fatura</th><th className="py-1.5 px-3"></th></tr></thead>
          <tbody>
            {linhas.map(x => (
              <tr key={x.k} className={`border-b border-line last:border-0 ${igual(x) ? '' : 'bg-warning/10'}`}>
                <td className="py-1.5 px-3 text-ink-muted">{x.l}</td>
                <td className="py-1.5 px-3 num">{x.reg == null ? '—' : x.fmt ? x.fmt(x.reg) : show(x.reg)}</td>
                <td className="py-1.5 px-3 num font-medium text-ink">{x.fmt ? x.fmt(x.fat) : show(x.fat)}</td>
                <td className="py-1.5 px-3 text-right">{igual(x) ? <span className="text-success">Igual</span> : <button type="button" onClick={() => onAplicar(x.aplicar())} className="px-2 py-0.5 rounded bg-accent/20 text-ink font-medium">Aplicar</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {estrangeira && <p className="px-3 py-2 text-xs text-ink-muted border-t border-line">Fatura em {leitura.moeda}: fica registada em {leitura.moeda} e o valor em euros é calculado ao câmbio BCE do dia da despesa.</p>}
      {critico.length > 0 && <p className="px-3 py-2 text-xs text-danger border-t border-line">{critico.join(' ')}</p>}
    </div>
  )
}

// ── Despesa Form ─────────────────────────────────────────────
const DESP_CATEGORIAS = ['Salários', 'Operação', 'Marketing', 'Ferramentas', 'Legal', 'Contabilidade', 'Escritório', 'Formação', 'Viatura', 'Seguros', 'Telecomunicações', 'Subscrição Skool', 'Material Somnium', 'Outro']
const DESP_TIMING = ['Mensalmente', 'Anual', 'Único']

function DespesaForm({ item, negocios = [], crmDespesas = [], onSave, onCancel, onReload, onMovido }) {
  const toast = useToast()
  const isNew = !item.id
  // Normalizar campos camelCase → snake_case (endpoint financeiro vs CRM)
  const normalized = { ...item }
  if (normalized.custoMensal !== undefined && normalized.custo_mensal === undefined) normalized.custo_mensal = normalized.custoMensal
  if (normalized.custoAnual !== undefined && normalized.custo_anual === undefined) normalized.custo_anual = normalized.custoAnual
  // Rateio: serializado como JSON string na BD, objecto em memória.
  let rateioInicial = null
  try {
    const raw = normalized.rateio
    if (raw) rateioInicial = typeof raw === 'string' ? JSON.parse(raw) : raw
  } catch { rateioInicial = null }
  const [f, setF] = useState({
    movimento: '', categoria: '', timing: 'Mensalmente', custo_mensal: '', custo_anual: '', data: '', notas: '',
    regiao: 'Coimbra',
    ...normalized,
  })
  const [fases, setFases] = useState([])
  useEffect(() => {
    if (!f.negocio_id) { setFases([]); return }
    apiFetch(`/api/crm/projetos/${f.negocio_id}/fases`).then(r => r.json()).then(d => setFases(d.fases ?? [])).catch(() => setFases([]))
  }, [f.negocio_id])
  const [meses, setMeses] = useState(() => parseMeses(normalized.meses_referencia ?? normalized.mesesReferencia))
  const [modoAtribuicao, setModoAtribuicao] = useState(rateioInicial ? 'partilhada' : 'unica')
  // Para partilhada, mantemos % Coimbra (0-100); AMP é o complemento.
  const [percCoimbra, setPercCoimbra] = useState(() => {
    if (rateioInicial && rateioInicial.Coimbra != null) return Math.round(rateioInicial.Coimbra * 100)
    return 50
  })
  const [docs, setDocs] = useState(() => {
    try { return item.documentos ? JSON.parse(item.documentos) : [] } catch { return [] }
  })
  const [uploading, setUploading] = useState(false)
  const fileRef = useRef(null)
  const leitura = [...docs].reverse().find(x => x.leitura)?.leitura || null

  // Rascunho a partir de fatura: espera pela leitura (fila IA no Mac) e preenche os campos vazios.
  useEffect(() => {
    if (!item.id || !f.por_rever || leitura) return
    const t = setInterval(async () => {
      try {
        const r = await apiFetch(`/api/crm/despesas/${item.id}`)
        const d = await r.json()
        let nd = []; try { nd = typeof d.documentos === 'string' ? JSON.parse(d.documentos) : (d.documentos || []) } catch { nd = [] }
        if (!nd.some(x => x.leitura)) return
        setDocs(nd)
        setF(p => {
          const out = { ...p }
          for (const k of ['movimento', 'fornecedor', 'data', 'custo_mensal', 'moeda', 'valor_moeda', 'cambio', 'cambio_data', 'numero_fatura', 'fornecedor_nif', 'valor_sem_iva', 'valor_iva', 'tipo_documento']) {
            const vazio = p[k] == null || p[k] === '' || (k === 'custo_mensal' && !(Number(p[k]) > 0)) || (k === 'movimento' && p[k] === RASCUNHO_FATURA) || (k === 'moeda' && p[k] === 'EUR')
            if (vazio && d[k] != null && d[k] !== '') out[k] = d[k]
          }
          return out
        })
      } catch { /* tenta no próximo ciclo */ }
    }, 15000)
    return () => clearInterval(t)
  }, [item.id, f.por_rever, leitura])

  // Moeda estrangeira: EUR = valor na moeda × câmbio BCE do dia da despesa.
  const estrangeira = f.moeda && f.moeda !== 'EUR'
  useEffect(() => {
    if (!estrangeira || !(Number(f.valor_moeda) > 0)) return
    let vivo = true
    apiFetch(`/api/crm/despesas-cambio?moeda=${encodeURIComponent(f.moeda)}&data=${encodeURIComponent(f.data || '')}`)
      .then(r => r.json()).then(c => {
        if (!vivo || !(c?.taxa > 0)) return
        setF(p => ({ ...p, cambio: c.taxa, cambio_data: c.data, custo_mensal: Math.round(Number(p.valor_moeda) * c.taxa * 100) / 100, custo_anual: 0 }))
      }).catch(() => {})
    return () => { vivo = false }
  }, [f.moeda, f.valor_moeda, f.data])

  // Pagamento de subscrição sem fatura que corresponde a esta fatura (rascunho).
  const sugestaoSub = (() => {
    if (!f.por_rever || !leitura) return null
    const forn = String(leitura.fornecedor || '').toLowerCase().split(/[\s,]+/)[0]
    const mes = String(leitura.data || f.data || '').slice(0, 7)
    if (!forn || !mes) return null
    return crmDespesas.find(x => x.subscricao_id && x.id !== item.id && String(x.data || '').slice(0, 7) === mes
      && !documentosDe(x).length
      && (String(x.fornecedor || '').toLowerCase().includes(forn) || crmDespesas.some(y => y.subscricao_id === x.subscricao_id && String(y.fornecedor || '').toLowerCase().includes(forn)))) || null
  })()
  async function anexarASubscricao() {
    try {
      const r = await apiFetch(`/api/crm/despesas/${item.id}/mover-anexos`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ destino: sugestaoSub.id }) })
      const d = await r.json()
      if (!r.ok || d.error) throw new Error(d.error || 'Erro ao anexar')
      toast(`Fatura anexada a ${sugestaoSub.movimento} (${String(sugestaoSub.data).slice(0, 7)}).`, 'success')
      onMovido?.()
    } catch (e) { toast(friendlyError(e.message), 'error') }
  }
  const set = (k, v) => setF(p => ({ ...p, [k]: v }))
  const inputClass = "w-full px-3 py-2 rounded-lg border border-line text-sm focus:outline-none focus:ring-2 focus:ring-accent/30"

  async function handleUpload(e) {
    const file = e.target.files?.[0]
    if (!file || !item.id) return
    setUploading(true)
    try {
      const fd = new FormData()
      fd.append('file', file)
      const r = await apiFetch(`/api/crm/despesas/${item.id}/upload`, { method: 'POST', body: fd })
      const d = await r.json()
      if (d.error) throw new Error(d.error)
      setDocs(d.documentos)
      // A leitura pode ter preenchido fornecedor/data/valor (auditoria D3).
      avisarLeitura(toast, d)
      if (d.preenchidos?.length) onReload?.()
    } catch (err) { toast(friendlyError(err.message || 'Não foi possível enviar o ficheiro.'), 'error') }
    finally { setUploading(false); if (fileRef.current) fileRef.current.value = '' }
  }

  async function handleDeleteDoc(docId) {
    try {
      const r = await apiFetch(`/api/crm/despesas/${item.id}/upload/${docId}`, { method: 'DELETE' })
      const d = await r.json()
      if (d.error) throw new Error(d.error)
      setDocs(d.documentos)
    } catch (err) { toast(friendlyError(err.message || 'Não foi possível remover o documento.'), 'error') }
  }

  return (
    <div className="bg-surface-raised rounded-xl border border-line p-4 sm:p-6 shadow-sm">
      <h3 className="text-sm font-semibold text-ink mb-4">{isNew ? 'Nova Despesa' : 'Editar Despesa'}</h3>
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3 sm:gap-4">
        <div className="sm:col-span-2 xl:col-span-1">
          <label className="text-xs text-ink-muted block mb-1">Descrição *</label>
          <input value={f.movimento} onChange={e => set('movimento', e.target.value)} className={inputClass} placeholder="Ex: ChatGPT Plus, Contabilista..." />
        </div>
        <div>
          <label className="text-xs text-ink-muted block mb-1">Categoria</label>
          <select value={f.categoria} onChange={e => set('categoria', e.target.value)} className={inputClass}>
            <option value="">—</option>
            {DESP_CATEGORIAS.map(o => <option key={o} value={o}>{o}</option>)}
          </select>
        </div>
        <div>
          <label className="text-xs text-ink-muted block mb-1">Periodicidade</label>
          <select value={f.timing} onChange={e => set('timing', e.target.value)} className={inputClass}>
            {DESP_TIMING.map(o => <option key={o} value={o}>{o}</option>)}
          </select>
        </div>
        {f.timing === 'Único' && (
          <div>
            <label className="text-xs text-ink-muted block mb-1">Moeda da fatura</label>
            <select value={f.moeda || 'EUR'} onChange={e => setF(p => ({ ...p, moeda: e.target.value, ...(e.target.value === 'EUR' ? { valor_moeda: null, cambio: null, cambio_data: null } : { valor_moeda: p.valor_moeda || null }) }))} className={inputClass}>
              {MOEDAS_DESPESA.map(m => <option key={m} value={m}>{m}</option>)}
            </select>
          </div>
        )}
        {estrangeira && f.timing === 'Único' ? (
          <div>
            <label className="text-xs text-ink-muted block mb-1">Valor ({f.moeda}) *</label>
            <input type="number" step="0.01" value={f.valor_moeda ?? ''} onChange={e => set('valor_moeda', parseFloat(e.target.value) || null)} className={inputClass} />
            <p className="text-xs text-ink-muted mt-1">
              {f.cambio ? <>= <strong className="text-ink">{EUR(f.custo_mensal)}</strong> · câmbio BCE {Number(f.cambio).toFixed(4)} de {new Date(f.cambio_data).toLocaleDateString('pt-PT')}</> : 'A obter câmbio do BCE…'}
            </p>
          </div>
        ) : (
        <div>
          <label className="text-xs text-ink-muted block mb-1">
            {f.timing === 'Anual' ? 'Valor Anual (€)' : f.timing === 'Mensalmente' ? 'Valor Mensal (€)' : 'Valor (€)'}
          </label>
          <input type="number" step="0.01"
            value={f.timing === 'Anual' ? f.custo_anual : f.custo_mensal}
            onChange={e => {
              const v = parseFloat(e.target.value) || 0
              if (f.timing === 'Anual') {
                setF(p => ({ ...p, custo_anual: v, custo_mensal: 0 }))
              } else if (f.timing === 'Mensalmente') {
                setF(p => ({ ...p, custo_mensal: v, custo_anual: Math.round(v * 12 * 100) / 100 }))
              } else {
                setF(p => ({ ...p, custo_mensal: v, custo_anual: 0 }))
              }
            }}
            className={inputClass} />
        </div>
        )}
        <div>
          <label className="text-xs text-ink-muted block mb-1">
            {f.timing === 'Mensalmente' ? 'Projecção Anual' : f.timing === 'Anual' ? 'Custo Mensal Equivalente' : '—'}
          </label>
          <div className="w-full px-3 py-2 rounded-lg border border-line bg-surface text-sm num text-ink-muted">
            {f.timing === 'Mensalmente' && EUR((parseFloat(f.custo_mensal) || 0) * 12)}
            {f.timing === 'Anual' && EUR((parseFloat(f.custo_anual) || 0) / 12)}
            {!['Mensalmente', 'Anual'].includes(f.timing) && '—'}
          </div>
        </div>
        <div>
          <label className="text-xs text-ink-muted block mb-1">Data</label>
          <input type="date" value={f.data} onChange={e => set('data', e.target.value)} className={inputClass} />
        </div>
        {f.timing === 'Único' && (
          <div className="sm:col-span-2 xl:col-span-3 grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-3 sm:gap-4 pt-3 border-t border-line">
            <div>
              <label className="text-xs text-ink-muted block mb-1">Associar a projecto</label>
              <select value={f.negocio_id || ''} onChange={e => setF(p => ({ ...p, negocio_id: e.target.value || null, fase_id: null, ...(e.target.value ? {} : { rubrica_analise: null, motivo_extra: null, justificacao: null }) }))} className={inputClass}>
                <option value="">Nenhum (despesa da empresa)</option>
                {negocios.map(n => <option key={n.id} value={n.id}>{n.movimento}{n.categoria ? ` (${n.categoria})` : ''}</option>)}
              </select>
            </div>
            {f.negocio_id && (
              <>
                <div>
                  <label className="text-xs text-ink-muted block mb-1">Rubrica da Análise Financeira *</label>
                  <RubricaSelect value={f.rubrica_analise} onChange={v => set('rubrica_analise', v)} className={inputClass} />
                </div>
                <div>
                  <label className="text-xs text-ink-muted block mb-1">Fase de obra</label>
                  <select value={f.fase_id || ''} onChange={e => set('fase_id', e.target.value || null)} className={inputClass}>
                    <option value="">Sem fase</option>
                    {fases.map(fa => <option key={fa.id} value={fa.id}>{fa.nome}</option>)}
                  </select>
                </div>
                {f.rubrica_analise === RUBRICA_EXTRA && (
                  <>
                    <div>
                      <label className="text-xs text-ink-muted block mb-1">Motivo do custo extra *</label>
                      <select value={f.motivo_extra || ''} onChange={e => set('motivo_extra', e.target.value)} className={inputClass}>
                        <option value="" disabled>—</option>
                        {MOTIVOS_EXTRA.map(m => <option key={m} value={m}>{m}</option>)}
                      </select>
                    </div>
                    <div className="sm:col-span-1 xl:col-span-2">
                      <label className="text-xs text-ink-muted block mb-1">Justificação *</label>
                      <input value={f.justificacao || ''} onChange={e => set('justificacao', e.target.value)} className={inputClass} />
                    </div>
                  </>
                )}
                <p className="sm:col-span-2 xl:col-span-3 text-xs rounded-lg px-3 py-2 bg-blue-50 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300">
                  Paga com o capital dos investidores do projecto. Conta no custo do projecto e aparece na página do projecto. Fica fora do burn rate e dos totais da empresa.
                </p>
              </>
            )}
          </div>
        )}
        {f.timing !== 'Mensalmente' && f.timing !== 'Anual' && (
          <div className="sm:col-span-2 xl:col-span-3 pt-3 border-t border-line">
            <MesesReferencia value={meses} onChange={setMeses} valor={f.custo_mensal || f.custo_anual} dataBase={f.data} />
          </div>
        )}
        <div className="sm:col-span-2 xl:col-span-3 pt-3 border-t border-line">
          <label className="text-xs text-ink-muted block mb-2 font-semibold uppercase tracking-wide">Dados da fatura</label>
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-3">
            {[['fornecedor', 'Fornecedor', 'text'], ['fornecedor_nif', 'NIF fornecedor', 'text'], ['numero_fatura', 'Nº da fatura', 'text'], ['valor_sem_iva', `Sem IVA${estrangeira ? ` (${f.moeda})` : ' (€)'}`, 'number'], ['valor_iva', `IVA${estrangeira ? ` (${f.moeda})` : ' (€)'}`, 'number']].map(([k, l, t]) => (
              <div key={k}>
                <label className="text-xs text-ink-muted block mb-1">{l}</label>
                <input type={t} step={t === 'number' ? '0.01' : undefined} value={f[k] ?? ''} onChange={e => set(k, t === 'number' ? (e.target.value === '' ? null : parseFloat(e.target.value)) : e.target.value)} className={inputClass} />
              </div>
            ))}
          </div>
          {f.por_rever && !leitura && docs.length > 0 && (
            <p className="mt-3 text-xs rounded-lg px-3 py-2 bg-warning/10 text-warning">A ler a fatura no Mac… normalmente 1 a 3 minutos. Os campos preenchem-se sozinhos; podes fechar e voltar depois (a despesa fica "Por rever").</p>
          )}
          {sugestaoSub && (
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs rounded-lg px-3 py-2 bg-warning/10 text-warning">
              <span>Esta fatura parece ser de <b>{sugestaoSub.movimento}</b> ({String(sugestaoSub.data).slice(0, 7)}), que ainda não tem fatura. Anexar a esse pagamento em vez de criar uma despesa nova?</span>
              <button type="button" onClick={anexarASubscricao} className="px-3 py-1 rounded-lg bg-accent text-accent-foreground font-semibold">Anexar ao pagamento</button>
            </div>
          )}
          {leitura && <ComparacaoFatura f={f} leitura={leitura} onAplicar={campos => setF(p => ({ ...p, ...campos }))} />}
        </div>
        <div className="sm:col-span-2 xl:col-span-3">
          <label className="text-xs text-ink-muted block mb-1">Notas</label>
          <textarea value={f.notas ?? ''} onChange={e => set('notas', e.target.value)} rows={2} className={inputClass} />
        </div>
        <div className="sm:col-span-2 xl:col-span-3 mt-2 pt-3 border-t border-line">
          <label className="text-xs text-ink-muted block mb-2 font-semibold uppercase tracking-wide">Atribuição Regional</label>
          <div className="flex flex-wrap gap-2 mb-3">
            <button type="button" onClick={() => setModoAtribuicao('unica')}
              className={`px-3 py-1.5 text-xs rounded-lg border transition-colors ${modoAtribuicao === 'unica' ? 'bg-accent/15 border-accent text-ink font-semibold' : 'bg-surface-raised border-line text-ink-muted hover:bg-surface'}`}>
              Região única
            </button>
            <button type="button" onClick={() => setModoAtribuicao('partilhada')}
              className={`px-3 py-1.5 text-xs rounded-lg border transition-colors ${modoAtribuicao === 'partilhada' ? 'bg-accent/15 border-accent text-ink font-semibold' : 'bg-surface-raised border-line text-ink-muted hover:bg-surface'}`}>
              Partilhada (rateio %)
            </button>
          </div>
          {modoAtribuicao === 'unica' ? (
            <div className="max-w-xs">
              <select value={f.regiao || 'Coimbra'} onChange={e => set('regiao', e.target.value)} className={inputClass}>
                {REGIOES.map(r => <option key={r} value={r}>{r}</option>)}
              </select>
              <p className="text-xs text-ink-muted mt-1">Custo é atribuído 100% a esta região no P&L.</p>
            </div>
          ) : (
            <div className="bg-surface rounded-lg p-3 max-w-md">
              <div className="flex items-center justify-between text-xs text-ink-muted mb-2">
                <span>Coimbra: <strong className="text-ink">{percCoimbra}%</strong></span>
                <span>AMP: <strong className="text-ink">{100 - percCoimbra}%</strong></span>
              </div>
              <input type="range" min="0" max="100" step="5" value={percCoimbra}
                onChange={e => setPercCoimbra(parseInt(e.target.value))}
                className="w-full accent-red-500" />
              <p className="text-xs text-ink-muted mt-2">Custo será dividido entre regiões no P&L. Ex: software CRM partilhado pelas duas equipas.</p>
            </div>
          )}
        </div>
      </div>

      {item.id && (
        <div className="mt-5 pt-4 border-t border-line">
          <div className="flex items-center justify-between mb-3">
            <h4 className="text-xs font-semibold text-ink-muted uppercase tracking-wide">Documentos / Faturas</h4>
            <label className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg cursor-pointer transition-colors ${uploading ? 'bg-surface-muted text-ink-muted' : 'bg-surface-muted text-ink hover:bg-surface-muted'}`}>
              <Upload className="w-3.5 h-3.5" />
              {uploading ? 'A enviar...' : 'Anexar ficheiro'}
              <input ref={fileRef} type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,.heic" onChange={handleUpload} disabled={uploading} className="hidden" />
            </label>
          </div>
          {docs.length > 0 ? (
            <div className="flex flex-col gap-2">
              {docs.map(doc => (
                <div key={doc.id} className="flex items-center gap-3 px-3 py-2 bg-surface rounded-lg border border-line">
                  {doc.type?.startsWith('image') ? <Image className="w-4 h-4 text-ink-muted shrink-0" /> : <FileText className="w-4 h-4 text-danger shrink-0" />}
                  <a href={doc.path} target="_blank" rel="noreferrer" className="flex-1 text-sm text-ink hover:text-ink hover:underline truncate">{doc.name}</a>
                  {doc.leitura && <LeituraResumo l={doc.leitura} />}
                  <span className="text-xs text-ink-muted shrink-0">{(doc.size / 1024).toFixed(0)} KB</span>
                  <button onClick={() => handleDeleteDoc(doc.id)} className="text-ink-muted/70 hover:text-danger transition-colors shrink-0">
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          ) : (
            <p className="text-xs text-ink-muted py-3 text-center">Sem documentos anexados.</p>
          )}
        </div>
      )}
      {isNew && (
        <p className="mt-4 text-xs text-ink-muted">Guarda a despesa primeiro para poderes anexar documentos.</p>
      )}

      <div className="flex gap-3 mt-4">
        <button onClick={() => {
          // Serializar rateio antes de submeter. Em modo "partilhada", `regiao`
          // perde sentido — limpamos para evitar confusão no relatório.
          const payload = { ...f }
          // Os anexos são geridos pelos endpoints de upload; enviar a cópia
          // antiga do formulário apagava os documentos acabados de anexar.
          delete payload.documentos
          delete payload.mesesReferencia
          payload.meses_referencia = meses.length && payload.timing !== 'Mensalmente' && payload.timing !== 'Anual' ? JSON.stringify(meses) : null
          if (payload.timing !== 'Único') { payload.negocio_id = null; payload.fase_id = null }
          if (payload.timing !== 'Único' || !payload.moeda || payload.moeda === 'EUR') { payload.moeda = 'EUR'; payload.valor_moeda = null; payload.cambio = null; payload.cambio_data = null }
          else if (!(Number(payload.valor_moeda) > 0) || !(Number(payload.cambio) > 0)) { toast('Indica o valor na moeda da fatura e espera pelo câmbio do BCE.', 'error'); return }
          if (payload.movimento === RASCUNHO_FATURA) { toast('Indica a descrição da despesa.', 'error'); return }
          payload.por_rever = false
          if (payload.negocio_id) {
            if (!payload.rubrica_analise) { toast('Escolhe a rubrica da Análise Financeira do projecto.', 'error'); return }
            if (payload.rubrica_analise === RUBRICA_EXTRA && (!payload.motivo_extra || !String(payload.justificacao || '').trim())) {
              toast('Custo extra: indica o motivo e a justificação.', 'error'); return
            }
          } else {
            payload.rubrica_analise = null; payload.motivo_extra = null; payload.justificacao = null
          }
          if (modoAtribuicao === 'partilhada') {
            const cb = Math.max(0, Math.min(100, percCoimbra)) / 100
            payload.rateio = JSON.stringify({ Coimbra: cb, AMP: 1 - cb })
            payload.regiao = null
          } else {
            payload.rateio = null
          }
          onSave(payload)
        }} disabled={!f.movimento?.trim()} className="px-5 py-2 bg-accent text-accent-foreground text-sm font-medium rounded-xl hover:brightness-[1.04] disabled:opacity-40">
          {isNew ? 'Criar' : 'Guardar'}
        </button>
        <button onClick={onCancel} className="px-5 py-2 bg-surface-muted text-ink-muted text-sm font-medium rounded-xl hover:bg-line">Cancelar</button>
      </div>
    </div>
  )
}

