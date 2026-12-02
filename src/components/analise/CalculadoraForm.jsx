/**
 * Formulário da calculadora de rentabilidade — secções A-F.
 * Os inputs são guardados com debounce via useAnalise.guardar().
 */
import { useState, useEffect, useCallback } from 'react'
import { EUR } from '../../constants.js'
import { isWholesaling } from '../../lib/modelos.js'
import { apiFetch } from '../../lib/api.js'

const GOLD = '#C9A84C'
const BLACK = '#1A1A1A'

const FINALIDADES = [
  { value: 'Empresa_isencao', label: 'Empresa c/ isenção IMT (Lei 56/2023)' },
  { value: 'Empresa', label: 'Empresa Imobiliária' },
  { value: 'HPP', label: 'Habitação Própria Permanente' },
  { value: 'HS', label: 'Habitação Secundária' },
]

// Derrama de Gaia (sede da Somnium), 2026. A escolha depende da faturação prevista para o ano.
const DERRAMAS_GAIA = [
  { value: '1.25', label: '1,25% (faturação do ano acima de 150 mil €)' },
  { value: '0.9', label: '0,9% (faturação do ano até 150 mil €)' },
]

const REGIMES = [
  { value: 'Empresa', label: 'Empresa (IRC 19%)' },
  { value: 'Particular', label: 'Particular (IRS)' },
  { value: 'Sem', label: 'Sem regime fiscal (valor bruto)' },
]

const CATEGORIAS_IRS = [
  { value: 'G', label: 'Cat. G — Mais-Valia (deal pontual)' },
  { value: 'B-simplificado', label: 'Cat. B — Simplificado (vendas × 0,15)' },
  { value: 'B-organizada', label: 'Cat. B — Contabilidade Organizada' },
]

export function CalculadoraForm({ analise, imovel, onUpdate }) {
  const [form, setForm] = useState({})
  // Só Aquisição e Venda abertos por defeito
  const [openSections, setOpenSections] = useState({
    aquisicao: true, financiamento: false, obra: false,
    detencao: false, venda: true, fiscal: false, exit_alt: false,
  })

  useEffect(() => {
    if (analise) setForm(analise)
  }, [analise?.id, analise?.versao])

  // Referência fiscal do concelho do imóvel (IMI e ARU), mantida na tabela de Compliance.
  const [concelhoRef, setConcelhoRef] = useState(null)
  useEffect(() => {
    setConcelhoRef(null)
    if (!imovel?.concelho) return
    let vivo = true
    apiFetch(`/api/crm/regiao/compliance?concelho=${encodeURIComponent(imovel.concelho)}`)
      .then(r => r.ok ? r.json() : null)
      .then(d => { if (vivo) setConcelhoRef(d?.data?.[0] || null) })
      .catch(() => {})
    return () => { vivo = false }
  }, [imovel?.concelho])

  const handleChange = useCallback((field, value) => {
    setForm(prev => {
      const next = { ...prev, [field]: value }
      onUpdate({ [field]: value })
      return next
    })
  }, [onUpdate])

  const toggleSection = (s) => setOpenSections(prev => ({ ...prev, [s]: !prev[s] }))

  if (!analise) return null

  // Preco de aquisicao sugerido pela ficha (editavel) = valor_proposta. No Wholesaling
  // o fee de cedência soma-se à compra (compra apresentada ao investidor = compra + fee).
  const wholesaling = isWholesaling(imovel)
  const fonteCompra = Number(imovel?.valor_proposta)
  const compraLabel = 'Valor da Proposta'
  const temSugestao = Number.isFinite(fonteCompra) && fonteCompra > 0
  // fee_cedencia: fonte única é a ficha do imóvel (imoveis.fee_cedencia) — a
  // calculadora só lê, nunca tem valor próprio independente.
  const feeCedenciaFicha = Number(imovel?.fee_cedencia) || 0
  const compraApresentada = (Number(form.compra) || 0) + feeCedenciaFicha

  return (
    <div className="space-y-3">
      <CaracterizacaoARU form={form} concelhoRef={concelhoRef} onChange={handleChange} />

      {/* A. Custos de Aquisição */}
      <Section title="Aquisição" tag="A" open={openSections.aquisicao} onToggle={() => toggleSection('aquisicao')}
        summary={analise.total_aquisicao > 0 ? EUR(analise.total_aquisicao) : null}
        hint="Preço de compra, impostos e custos de escritura">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          <Input
            label="Preço de Compra"
            field="compra"
            value={form.compra ?? ''}
            onChange={handleChange}
            placeholder={temSugestao ? String(fonteCompra) : 'Ex: 150000'}
            required
            hint={temSugestao ? `Sugestão da ficha (${compraLabel}): ${EUR(fonteCompra)} — editável` : null}
          />
          {wholesaling && (
            <Input
              label="Valor de Cedência de Posição"
              field="fee_cedencia"
              value={feeCedenciaFicha || ''}
              readOnly
              hint="Definido na ficha do imóvel — soma-se ao Preço de Compra na compra apresentada ao investidor"
            />
          )}
          <Input label="Valor Patrimonial (VPT)" field="vpt" value={form.vpt} onChange={handleChange} placeholder="Caderneta predial" />
          <Select label="Finalidade" field="finalidade" value={form.finalidade} options={FINALIDADES} onChange={handleChange} />
          <Input label="% VPT serviços/comércio" field="perc_servicos" value={form.perc_servicos} onChange={handleChange} step="1" placeholder="0 = tudo habitação"
            hint="Parte do prédio afeta a serviços ou comércio na caderneta. Paga IMT a 6,5%; o resto segue a tabela de habitação." />
          <Input label="Escritura" field="escritura" value={form.escritura} onChange={handleChange} placeholder="~700€" />
          <Input label="CPCV Compra" field="cpcv_compra" value={form.cpcv_compra} onChange={handleChange} placeholder="0" />
          <Input label="Due Diligence" field="due_diligence" value={form.due_diligence} onChange={handleChange} placeholder="0" />
        </div>
        <CalcRow items={[
          ...(wholesaling ? [{ label: 'Compra apresentada ao investidor', value: compraApresentada, bold: true }] : []),
          { label: form.aru ? 'IMT (isento, zona ARU)' : (analise.perc_servicos > 0 ? `IMT (${analise.perc_servicos}% serviços a 6,5%)` : 'IMT'), value: analise.imt },
          { label: 'Imposto Selo', value: analise.imposto_selo },
          { label: 'Total Aquisição', value: analise.total_aquisicao, bold: true },
        ]} />
      </Section>

      {/* B. Financiamento */}
      <Section title="Financiamento" tag="B" open={openSections.financiamento} onToggle={() => toggleSection('financiamento')}
        summary={analise.valor_financiado > 0 ? EUR(analise.valor_financiado) : 'Sem financiamento'}
        hint="Crédito bancário (opcional)">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          <Input label="% Financiamento" field="perc_financiamento" value={form.perc_financiamento} onChange={handleChange} step="1" placeholder="0 = sem crédito" />
          <Input label="Prazo (anos)" field="prazo_anos" value={form.prazo_anos} onChange={handleChange} step="1" placeholder="30" />
          <Input label="TAN %" field="tan" value={form.tan} onChange={handleChange} step="0.1" placeholder="3.5" />
          <Select label="Tipo Taxa" field="tipo_taxa" value={form.tipo_taxa}
            options={[{ value: 'Fixa', label: 'Taxa Fixa' }, { value: 'Variável', label: 'Taxa Variável' }]} onChange={handleChange} />
          <Input label="Comissões Banco" field="comissoes_banco" value={form.comissoes_banco} onChange={handleChange} placeholder="0" />
          <Input label="Hipoteca" field="hipoteca" value={form.hipoteca} onChange={handleChange} placeholder="0" />
        </div>
        <CalcRow items={[
          { label: 'Financiado', value: analise.valor_financiado },
          { label: 'Prestação/mês', value: analise.prestacao_mensal },
          { label: 'IS Financ.', value: analise.is_financiamento },
          { label: 'Penalização', value: analise.penalizacao_amort },
        ]} />
      </Section>

      {/* C. Custos de Obra */}
      <Section title="Obra" tag="C" open={openSections.obra} onToggle={() => toggleSection('obra')}
        summary={analise.obra_com_iva > 0 ? EUR(analise.obra_com_iva) : 'Sem obra'}
        hint="Custos de remodelação e IVA">
        <div className="mb-3">
          <Select label="Modo de cálculo" field="modo_obra" value={form.modo_obra || 'calculado'}
            options={[
              { value: 'calculado', label: 'Calculado (orçamento + PMO % + IVA)' },
              { value: 'fixo', label: 'Valor fixo do empreiteiro / gestor de obra' },
            ]} onChange={handleChange} />
        </div>
        {form.modo_obra === 'fixo' ? (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              <Input label="Valor final (c/ IVA, do empreiteiro)" field="obra" value={form.obra} onChange={handleChange} placeholder="Ex: 36900" />
            </div>
            <div className="mt-2 text-xs text-ink-muted">
              Valor usado tal e qual — sem IVA computado, sem PMO % nem regimes ARU/Ampliação.
              {form.aru && <> Como o imóvel está em zona ARU, confirme que o orçamento do empreiteiro já aplica o IVA a 6%.</>}
            </div>
            <CalcRow items={[
              { label: 'Obra (valor fixo)', value: analise.obra_com_iva, bold: true },
            ]} />
          </>
        ) : (
          <>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
              <Input label="Custo da Obra (s/ IVA)" field="obra" value={form.obra} onChange={handleChange} placeholder="Ex: 30000" />
              <Input label="% Mão-de-obra" field="pmo_perc" value={form.pmo_perc} onChange={handleChange} step="5" placeholder="65" />
              {!form.aru && <Toggle label="Ampliação (IVA 23%)" field="ampliacao" value={form.ampliacao} onChange={handleChange} />}
            </div>
            <p className="mt-2 text-xs text-ink-muted">
              {form.aru
                ? <>Imóvel em zona ARU: IVA a 6% sobre toda a obra (verba 2.27 da Lista I do CIVA).</>
                : <>IVA a 6% na mão-de-obra e 23% nos materiais. Se o imóvel estiver em zona ARU, indique-o no topo da análise.</>}
            </p>
            {(form.pmo_perc > 0) && (
              <div className="mt-3 pl-3 border-l-2" style={{ borderColor: GOLD + '60' }}>
                <div className="text-xs text-ink-muted mb-2">Desagregação do PMO (opcional — mostra detalhe no relatório):</div>
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  <Input label="Arquitetura %" field="pmo_arq_perc" value={form.pmo_arq_perc} onChange={handleChange} step="0.5" placeholder="0" />
                  <Input label="Fiscalização %" field="pmo_fisc_perc" value={form.pmo_fisc_perc} onChange={handleChange} step="0.5" placeholder="0" />
                  <Input label="Coord. Segurança %" field="pmo_seg_obra_perc" value={form.pmo_seg_obra_perc} onChange={handleChange} step="0.5" placeholder="0" />
                  <Input label="Outros %" field="pmo_outros_perc" value={form.pmo_outros_perc} onChange={handleChange} step="0.5" placeholder="0" />
                </div>
                <PMOValidation form={form} />
              </div>
            )}
            <CalcRow items={[
              { label: 'IVA Obra', value: analise.iva_obra },
              { label: 'Obra c/ IVA', value: analise.obra_com_iva, bold: true },
            ]} />
          </>
        )}
        <LicencasCertificacoes form={form} analise={analise} onChange={handleChange} />
      </Section>

      {/* D. Custos de Detenção */}
      <Section title="Detenção" tag="D" open={openSections.detencao} onToggle={() => toggleSection('detencao')}
        summary={`${analise.meses || 6} meses · ${EUR(analise.total_detencao)}`}
        hint="Custos mensais enquanto detém o imóvel">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          <Input label="Meses de detenção" field="meses" value={form.meses} onChange={handleChange} step="1" placeholder="6" required />
          <Input label="Seguro / mês" field="seguro_mensal" value={form.seguro_mensal} onChange={handleChange} placeholder="0" />
          <Input label="Condomínio / mês" field="condominio_mensal" value={form.condominio_mensal} onChange={handleChange} placeholder="0" />
          <Input label="Utilidades / mês" field="utilidades_mensal" value={form.utilidades_mensal} onChange={handleChange} placeholder="0" />
          <Input label="N.º Tranches obra" field="n_tranches" value={form.n_tranches} onChange={handleChange} step="1" placeholder="1" />
          <Input label="Custo / Tranche" field="custo_tranche" value={form.custo_tranche} onChange={handleChange} placeholder="0" />
          <div>
            <Input label="Taxa IMI %" field="taxa_imi" value={form.taxa_imi} onChange={handleChange} step="0.05" placeholder="0.30 a 0.45" />
            {concelhoRef?.imi_perc != null && (
              Number(form.taxa_imi) === Number(concelhoRef.imi_perc)
                ? <p className="text-[10px] text-ink-muted mt-1">Taxa de {concelhoRef.concelho}</p>
                : <button type="button" onClick={() => handleChange('taxa_imi', Number(concelhoRef.imi_perc))}
                    className="text-[10px] text-accent-ink hover:underline mt-1">
                    Usar a taxa de {concelhoRef.concelho}: {String(concelhoRef.imi_perc).replace('.', ',')}%
                  </button>
            )}
          </div>
          <Input label="Ligação Serviços" field="ligacao_servicos" value={form.ligacao_servicos} onChange={handleChange} placeholder="0" />
          <Input label="Excedente Capital" field="excedente_capital" value={form.excedente_capital} onChange={handleChange} placeholder="0" />
        </div>
        <CalcRow items={[
          { label: 'IMI proporcional', value: analise.imi_proporcional },
          { label: 'Total Detenção', value: analise.total_detencao, bold: true },
        ]} />
      </Section>

      {/* E. Custos de Venda */}
      <Section title="Venda" tag="E" open={openSections.venda} onToggle={() => toggleSection('venda')}
        summary={analise.vvr > 0 ? `VVR: ${EUR(analise.vvr)}` : null}
        hint="Preço de venda e custos associados">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          <Input label="VVR (Valor de Venda)" field="vvr" value={form.vvr} onChange={handleChange} placeholder="Ex: 250000" required />
          <Input label="Comissão Agência %" field="comissao_perc" value={form.comissao_perc} onChange={handleChange} step="0.5" placeholder="2.5" />
          <Input label="CPCV Venda" field="cpcv_venda" value={form.cpcv_venda} onChange={handleChange} placeholder="0" />
          <Input label="Certificado Energético" field="cert_energetico" value={form.cert_energetico} onChange={handleChange} placeholder="~250" />
          <Input label="Home Staging" field="home_staging" value={form.home_staging} onChange={handleChange} placeholder="0" />
          <Input label="Outros custos" field="outros_venda" value={form.outros_venda} onChange={handleChange} placeholder="0" />
        </div>
        <CalcRow items={[
          { label: 'Comissão c/ IVA', value: analise.comissao_com_iva },
          { label: 'Total Venda', value: analise.total_venda, bold: true },
        ]} />
      </Section>

      {/* F. Fiscalidade */}
      <Section title="Fiscalidade" tag="F" open={openSections.fiscal} onToggle={() => toggleSection('fiscal')}
        summary={form.regime_fiscal === 'Sem' ? 'Sem regime fiscal (valor bruto)' : (analise.impostos > 0 ? `Impostos: ${EUR(analise.impostos)}` : null)}
        hint="IRC (empresa), IRS (particular) ou valor bruto — OE 2026">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          <Select label="Regime Fiscal" field="regime_fiscal" value={form.regime_fiscal} options={REGIMES} onChange={handleChange} />
          {form.regime_fiscal === 'Empresa' ? <>
            <Select label="Derrama Municipal (Gaia)" field="derrama_perc" value={form.derrama_perc != null ? String(form.derrama_perc) : '1.25'} options={DERRAMAS_GAIA} onChange={(f, v) => handleChange(f, parseFloat(v))} />
          </> : form.regime_fiscal === 'Sem' ? null : <>
            <Select label="Categoria IRS" field="categoria_irs" value={form.categoria_irs || 'G'} options={CATEGORIAS_IRS} onChange={handleChange} />
            <Input label="Ano de Aquisição" field="ano_aquisicao" value={form.ano_aquisicao} onChange={handleChange} step="1" placeholder="2026" />
            {(form.categoria_irs || 'G') === 'G' ? <>
              <Toggle label="Englobamento IRS" field="englobamento" value={form.englobamento} onChange={handleChange} />
              {form.englobamento && <Input label="Taxa IRS Marginal %" field="taxa_irs_marginal" value={form.taxa_irs_marginal} onChange={handleChange} step="1" placeholder="28" />}
            </> : <>
              <Input label="Taxa IRS Marginal %" field="taxa_irs_marginal" value={form.taxa_irs_marginal} onChange={handleChange} step="1" placeholder="28" />
            </>}
          </>}
        </div>
        {form.regime_fiscal === 'Sem' && (
          <div className="mt-2 text-xs text-ink-muted leading-relaxed">
            <strong>Sem regime fiscal</strong>: apresenta o lucro bruto ao investidor, sem deduzir qualquer imposto.
            O lucro líquido iguala o lucro bruto. A fiscalidade fica a cargo do investidor, conforme a estrutura
            jurídica que adotar para o negócio.
          </div>
        )}
        {form.regime_fiscal === 'Particular' && (
          <div className="mt-2 text-xs text-ink-muted leading-relaxed">
            {form.aru
              ? <><strong>Cat. G em zona ARU</strong>: mais-valia tributada à taxa autónoma de 5% (art. 71.º n.º 5 do EBF), salvo opção pelo englobamento.<br /></>
              : <><strong>Cat. G</strong>: mais-valia ocasional — 50% × 28% (autónoma) ou × marginal (englobada). Art. 43.º n.º 2 CIRS.<br /></>}
            <strong>Cat. B simplificado</strong>: atividade habitual de revenda — base = VVR × 0,15 (Art. 31.º), tributada à marginal IRS.<br />
            <strong>Cat. B organizada</strong>: contabilidade organizada — base = lucro bruto × marginal IRS.<br />
            Em dúvida, consultar o contabilista. A AT pode reclassificar Cat. G→B em caso de habitualidade.
          </div>
        )}
        <CalcRow items={[
          { label: 'Impostos', value: analise.impostos, bold: true },
        ]} />
      </Section>

      {/* Exit Alternativo (arrendamento) */}
      <Section title="Exit Alternativo" tag="K" open={openSections.exit_alt} onToggle={() => toggleSection('exit_alt')}
        summary={form.renda_mensal > 0 ? `${EUR(form.renda_mensal)}/mês` : 'Não preenchido'}
        hint="Análise de arrendamento como saída alternativa">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          <Input label="Renda Mensal Estimada" field="renda_mensal" value={form.renda_mensal} onChange={handleChange} placeholder="Ex: 750" />
          <Input label="Vacancy %" field="vacancy_pct" value={form.vacancy_pct} onChange={handleChange} step="0.5" placeholder="5" />
          <Input label="Custos Gestão %" field="gestao_arr_pct" value={form.gestao_arr_pct} onChange={handleChange} step="0.5" placeholder="8" />
        </div>
        <div className="mt-2 text-xs text-ink-muted">
          Ativa a secção "K. Exit Alternativo" no relatório PDF.
        </div>
      </Section>
    </div>
  )
}

// Caracterização do imóvel quanto à zona ARU. É um atributo do imóvel, não da obra:
// o mesmo campo (aru) altera o IVA da obra, o IMT e a tributação das mais-valias,
// e é espelhado no orçamento de obra (zona_aru) pelo backend.
function CaracterizacaoARU({ form, concelhoRef, onChange }) {
  const aru = !!form.aru
  const particularG = form.regime_fiscal === 'Particular' && (form.categoria_irs || 'G') === 'G'
  const efeitos = [
    {
      titulo: 'IVA da obra a 6%',
      texto: form.modo_obra === 'fixo'
        ? 'Em valor fixo, o motor não recalcula o IVA: confirmar que o orçamento do empreiteiro já o aplica.'
        : 'Taxa reduzida sobre toda a empreitada (verba 2.27 da Lista I do CIVA), em vez de 6% só na mão-de-obra.',
    },
    {
      titulo: 'IMT isento',
      texto: 'Art. 45.º n.º 2 al. b) do EBF, desde que as obras comecem até 3 anos após a compra. Se o IMT já tiver sido pago na escritura, pode pedir-se a restituição (n.º 3).',
    },
    {
      titulo: 'Mais-valias a 5%',
      texto: particularG
        ? 'Em IRS, categoria G, a mais-valia passa a ser tributada à taxa autónoma de 5% (art. 71.º n.º 5 do EBF), salvo opção pelo englobamento.'
        : 'Só se aplica a particulares em IRS, categoria G. Em IRC não há alteração.',
    },
    {
      titulo: 'IMI isento depois da obra',
      texto: 'Três anos a contar do ano em que a reabilitação termina, renováveis por mais cinco (art. 45.º n.º 2 al. a) do EBF). Não reduz o IMI durante a detenção, por isso não entra no cálculo.',
    },
  ]
  return (
    <div className="rounded-xl border border-line px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="text-sm font-semibold text-ink">Caracterização do imóvel</div>
          <div className="text-xs text-ink-muted">
            {concelhoRef
              ? (concelhoRef.zona_aru
                  ? <>{concelhoRef.concelho} tem zonas ARU: confirmar se o imóvel fica dentro antes de o assinalar (SOP 21).</>
                  : <>{concelhoRef.concelho} não tem ARU registada.</>)
              : <>Assinale se o imóvel se situa numa Área de Reabilitação Urbana.</>}
          </div>
        </div>
        <Toggle label="Imóvel em zona ARU" field="aru" value={aru} onChange={onChange} />
      </div>
      {concelhoRef?.notas_legais && <p className="mt-1 text-xs text-ink-muted">{concelhoRef.notas_legais}</p>}
      {aru && (
        <div className="mt-3 pt-3 border-t border-line">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            {efeitos.map(e => (
              <div key={e.titulo} className="pl-3 border-l-2" style={{ borderColor: GOLD + '80' }}>
                <div className="text-xs font-semibold text-ink">{e.titulo}</div>
                <div className="text-xs text-ink-muted leading-relaxed">{e.texto}</div>
              </div>
            ))}
          </div>
          <p className="mt-3 text-xs text-ink-muted leading-relaxed">
            Os benefícios dependem de a reabilitação subir o estado de conservação em dois níveis, com nível final
            mínimo de «Bom» (MAEC), e da certidão de localização em ARU emitida pela Câmara. O custo da certidão
            regista-se em «Certificação ARU», na secção Obra.
          </p>
        </div>
      )}
    </div>
  )
}

function PMOValidation({ form }) {
  const total = parseFloat(form.pmo_perc) || 0
  const soma = (parseFloat(form.pmo_arq_perc) || 0)
    + (parseFloat(form.pmo_fisc_perc) || 0)
    + (parseFloat(form.pmo_seg_obra_perc) || 0)
    + (parseFloat(form.pmo_outros_perc) || 0)
  if (soma === 0) return null
  if (Math.abs(soma - total) > 0.1) {
    return (
      <div className="mt-2 text-xs" style={{ color: '#8B1A1A' }}>
        ⚠ Soma dos sub-campos ({soma.toFixed(1)}%) não corresponde ao PMO total ({total.toFixed(1)}%).
      </div>
    )
  }
  return (
    <div className="mt-2 text-xs" style={{ color: '#1B5E20' }}>
      ✓ Desagregação válida ({soma.toFixed(1)}% = PMO total).
    </div>
  )
}

// ── Sub-componentes ──────────────────────────────────────────

function Section({ title, tag, open, onToggle, summary, hint, children }) {
  return (
    <div className="rounded-xl border border-line overflow-hidden transition-shadow hover:shadow-sm">
      <button onClick={onToggle} className="w-full flex items-center gap-3 px-4 py-3 transition-colors hover:bg-surface">
        <span className="w-6 h-6 rounded-md flex items-center justify-center text-xs font-bold text-white shrink-0" style={{ backgroundColor: BLACK }}>
          {tag}
        </span>
        <div className="flex-1 text-left">
          <span className="text-sm font-semibold text-ink">{title}</span>
          {!open && hint && <span className="text-xs text-ink-muted ml-2">{hint}</span>}
        </div>
        <div className="flex items-center gap-2">
          {summary && <span className="text-xs num text-ink-muted hidden sm:inline">{summary}</span>}
          <span className="text-ink-muted text-sm transition-transform" style={{ transform: open ? 'rotate(180deg)' : 'none' }}>▾</span>
        </div>
      </button>
      {open && <div className="px-4 pb-4 pt-1 border-t border-line">{children}</div>}
    </div>
  )
}

function CalcRow({ items }) {
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      {items.map((item, i) => (
        <div key={i} className={`rounded-lg px-3 py-1.5 text-xs ${item.bold ? 'bg-accent/10' : 'bg-surface-muted'}`}>
          <span className="text-ink-muted">{item.label}: </span>
          <span className={`num ${item.bold ? 'font-semibold text-ink' : 'text-ink-muted'}`}>{EUR(item.value)}</span>
        </div>
      ))}
    </div>
  )
}

// Licenças e certificações — o subtotal (licenciamento) é calculado no motor
// a partir destas 3 linhas; não incluir estes valores no custo da obra.
function LicencasCertificacoes({ form, analise, onChange }) {
  return (
    <div className="mt-4 pt-3 border-t border-line">
      <div className="text-xs font-semibold text-ink-muted mb-2">Licenças e certificações</div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <Input label="Licenças e taxas camarárias" field="lic_camara" value={form.lic_camara} onChange={onChange} placeholder="0" />
        <Input label="Certificação ARU" field="lic_aru" value={form.lic_aru} onChange={onChange} placeholder="0" />
        <Input label="Outras licenças e certidões" field="lic_outros" value={form.lic_outros} onChange={onChange} placeholder="0" />
      </div>
      <div className="mt-2 text-xs text-ink-muted">Não incluir estes valores no custo da obra acima, para não duplicar.</div>
      <CalcRow items={[{ label: 'Total licenças e certificações', value: analise.licenciamento, bold: true }]} />
    </div>
  )
}

function Input({ label, field, value, onChange, step, placeholder, required, readOnly, hint }) {
  const handleChange = (e) => {
    const v = e.target.value === '' ? 0 : parseFloat(e.target.value)
    onChange(field, v)
  }
  return (
    <div>
      <label className="text-xs text-ink-muted block mb-1">
        {label}{required && <span className="text-accent-ink"> *</span>}
      </label>
      <input
        type="number"
        step={step || 'any'}
        value={value ?? ''}
        onChange={handleChange}
        onWheel={e => e.target.blur()}
        placeholder={placeholder}
        readOnly={readOnly}
        className={`w-full rounded-lg border border-line px-3 py-2.5 text-sm num placeholder:text-ink-muted/70 focus:outline-none focus:ring-2 transition-shadow ${readOnly ? 'bg-surface cursor-not-allowed text-ink-muted' : ''}`}
        style={{ '--tw-ring-color': GOLD + '66' }}
      />
      {hint && <p className="text-[10px] text-ink-muted mt-1 italic">{hint}</p>}
    </div>
  )
}

function Select({ label, field, value, options, onChange }) {
  return (
    <div>
      <label className="text-xs text-ink-muted block mb-1">{label}</label>
      <select
        value={value ?? options[0]?.value}
        onChange={(e) => onChange(field, e.target.value)}
        className="w-full rounded-lg border border-line px-3 py-2.5 text-sm focus:outline-none focus:ring-2 transition-shadow"
        style={{ '--tw-ring-color': GOLD + '66' }}
      >
        {options.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </div>
  )
}

function Toggle({ label, field, value, onChange }) {
  return (
    <div className="flex items-center gap-3 py-2">
      <button
        type="button"
        onClick={() => onChange(field, !value)}
        className="w-10 h-5 rounded-full transition-colors relative"
        style={{ backgroundColor: value ? GOLD : '#d1d5db' }}
      >
        <div className={`absolute top-0.5 w-4 h-4 bg-surface-raised rounded-full shadow transition-[background-color,border-color,color,box-shadow,opacity,transform] ${value ? 'left-5' : 'left-0.5'}`} />
      </button>
      <span className="text-sm text-ink">{label}</span>
    </div>
  )
}
