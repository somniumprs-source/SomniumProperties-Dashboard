/**
 * Filtros dinâmicos por tab. Recebe a região activa via prop (pode ser null).
 * Mostra dropdown de concelho dinâmico baseado na região.
 */
import { invStatusFor, concelhosDe } from '../../constants.js'
import { ESTADOS_IMOVEIS } from '../../constants/pipelineImoveis.js'

export function Filters({ tab, filters, onChange, regiao }) {
  const concelhos = concelhosDe(regiao)

  function set(key, value) {
    onChange({ ...filters, [key]: value || undefined })
  }

  const selectClass = "h-9 pl-3 pr-8 rounded-lg border border-line text-ui text-ink bg-surface-raised cursor-pointer hover:border-ink/30 focus:outline-none focus:border-accent focus:ring-2 focus:ring-accent/30 transition-colors duration-fast"

  // Filtro de concelho — disponível em todas as tabs com entidades geo-referenciadas
  const concelhoFilter = concelhos.length > 0 && ['Imóveis','Negócios','Despesas','Consultores'].includes(tab) && (
    <select value={filters.concelho ?? ''} onChange={e => set('concelho', e.target.value)} className={selectClass}>
      <option value="">Todos os concelhos</option>
      {concelhos.map(c => <option key={c} value={c}>{c}</option>)}
    </select>
  )

  // RGPD (auditoria D4): filtrado no cliente a partir de /bases-legais (CRM.jsx).
  const baseLegalFilter = (
    <select value={filters.base_legal ?? ''} onChange={e => set('base_legal', e.target.value)} className={selectClass}>
      <option value="">RGPD: todas as bases</option>
      <option value="sem">Sem base registada</option>
      <option value="consentimento">Consentimento</option>
      <option value="contrato">Execução de contrato</option>
      <option value="interesse_legitimo">Interesse legítimo</option>
      <option value="retirado">Consentimento retirado</option>
    </select>
  )

  return (
    <div className="flex flex-wrap gap-2 items-center">
      {tab === 'Imóveis' && <>
        <select value={filters.estado ?? ''} onChange={e => set('estado', e.target.value)} className={selectClass}>
          <option value="">Todos os estados</option>
          {ESTADOS_IMOVEIS.map(o =>
            <option key={o} value={o}>{o}</option>
          )}
        </select>
        <select value={filters.origem ?? ''} onChange={e => set('origem', e.target.value)} className={selectClass}>
          <option value="">Todas as origens</option>
          {['Idealista','Imovirtual','Supercasa','Consultor','Referência'].map(o =>
            <option key={o} value={o}>{o}</option>
          )}
        </select>
        <select value={filters.modelo_negocio ?? ''} onChange={e => set('modelo_negocio', e.target.value)} className={selectClass}>
          <option value="">Todos os modelos</option>
          {['Wholesaling','Fix and Flip','CAEP','Mediação Imobiliária','Consultoria/Assessoria'].map(o =>
            <option key={o} value={o}>{o}</option>
          )}
        </select>
        {concelhoFilter}
      </>}
      {tab === 'Investidores' && <>
        <select value={filters.status ?? ''} onChange={e => set('status', e.target.value)} className={selectClass}>
          <option value="">Todos os status</option>
          {invStatusFor(filters.tipo_principal).map(o =>
            <option key={o} value={o}>{o}</option>
          )}
        </select>
        <select value={filters.classificacao ?? ''} onChange={e => set('classificacao', e.target.value)} className={selectClass}>
          <option value="">Todas as classes</option>
          {['A','B','C','D'].map(o => <option key={o} value={o}>{o}</option>)}
        </select>
        <select value={filters.origem ?? ''} onChange={e => set('origem', e.target.value)} className={selectClass}>
          <option value="">Todas as origens</option>
          {['Skool','Grupos Whatsapp','Referenciação','LinkedIn','Eventos Networking','Outro'].map(o =>
            <option key={o} value={o}>{o}</option>
          )}
        </select>
        {/* Data do envio da landing (SOP-2.1, 2.ªs mensagens) */}
        <label className="flex items-center gap-1.5 text-ui text-ink-muted">
          Enviada em
          <input type="date" value={filters.landing_enviada ?? ''} onChange={e => set('landing_enviada', e.target.value)} className={selectClass.replace('pr-8', 'pr-3')} />
        </label>
        {baseLegalFilter}
      </>}
      {tab === 'Consultores' && <>
        <select value={filters.estatuto ?? ''} onChange={e => set('estatuto', e.target.value)} className={selectClass}>
          <option value="">Todos os estatutos</option>
          {['Cold Call','Discovery Call','Follow Up','Parceria'].map(o =>
            <option key={o} value={o}>{o}</option>
          )}
        </select>
        <select value={filters.estado_avaliacao ?? ''} onChange={e => set('estado_avaliacao', e.target.value)} className={selectClass}>
          <option value="">Todos os estados</option>
          {['Ativo','Acompanhamento pontual','Inativo','Encerrado'].map(o =>
            <option key={o} value={o}>{o}</option>
          )}
        </select>
        <select value={filters.classificacao ?? ''} onChange={e => set('classificacao', e.target.value)} className={selectClass}>
          <option value="">Todas as classes</option>
          {['A','B','C','D'].map(o => <option key={o} value={o}>{o}</option>)}
        </select>
        {baseLegalFilter}
        {concelhoFilter}
      </>}
      {tab === 'Negócios' && <>
        <select value={filters.categoria ?? ''} onChange={e => set('categoria', e.target.value)} className={selectClass}>
          <option value="">Todas as categorias</option>
          {['Wholesaling','CAEP','Mediação Imobiliária','Fix and Flip','Consultoria/Assessoria'].map(o =>
            <option key={o} value={o}>{o}</option>
          )}
        </select>
        <select value={filters.fase ?? ''} onChange={e => set('fase', e.target.value)} className={selectClass}>
          <option value="">Todas as fases</option>
          {['Fase de obras','Fase de venda','Vendido'].map(o => <option key={o} value={o}>{o}</option>)}
        </select>
        {concelhoFilter}
      </>}
      {tab === 'Despesas' && <>
        <select value={filters.timing ?? ''} onChange={e => set('timing', e.target.value)} className={selectClass}>
          <option value="">Todos os timings</option>
          {['Mensalmente','Anual','Único'].map(o => <option key={o} value={o}>{o}</option>)}
        </select>
        {concelhoFilter}
      </>}
      {Object.values(filters).some(v => v) && (
        <button onClick={() => onChange({})} className="text-xs text-danger hover:text-danger underline">Limpar</button>
      )}
    </div>
  )
}
