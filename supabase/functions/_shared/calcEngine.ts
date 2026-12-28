/**
 * Motor de cálculo de rentabilidade imobiliária.
 * Portado da calculadora standalone (index.html) para Node.js.
 * Fórmulas OE 2026 (IRC, IMT, IRS, IVA).
 *
 * Fonte única de verdade — o frontend nunca calcula, só envia inputs.
 *
 * Port verbatim de src/db/calcEngine.js — fórmulas inalteradas.
 */

// ── Tabelas fiscais OE 2026 ─────────────────────────────────

const IMT_HPP = [
  { limite: 106346, taxa: 0, parcela: 0 },
  { limite: 145470, taxa: 0.02, parcela: 2126.92 },
  { limite: 198347, taxa: 0.05, parcela: 6490.02 },
  { limite: 330539, taxa: 0.07, parcela: 10456.96 },
  { limite: 660982, taxa: 0.08, parcela: 13762.35 },
  { limite: 1150853, taxa: 0.06, parcela: 0 },  // taxa flat
  { limite: Infinity, taxa: 0.075, parcela: 0 }, // taxa flat
]

const IMT_HS = [
  { limite: 106346, taxa: 0.01, parcela: 0 },
  { limite: 145470, taxa: 0.02, parcela: 1063.46 },
  { limite: 198347, taxa: 0.05, parcela: 5427.56 },
  { limite: 330539, taxa: 0.07, parcela: 9394.50 },
  { limite: 633931, taxa: 0.08, parcela: 12700.09 },
  { limite: 1150853, taxa: 0.06, parcela: 0 },  // taxa flat
  { limite: Infinity, taxa: 0.075, parcela: 0 }, // taxa flat
]

// IRC: 19% a direito sobre todo o lucro (decisão Somnium, nov 2026 — não se usa a taxa reduzida PME)
const IRC_TAXA = 0.19
const DERRAMA_MUNICIPAL_PERC = 1.25

const IRS_ESCALOES = [
  { limite: 8342, taxa: 0.125 },
  { limite: 12587, taxa: 0.157 },
  { limite: 17838, taxa: 0.212 },
  { limite: 23089, taxa: 0.241 },
  { limite: 29397, taxa: 0.311 },
  { limite: 43091, taxa: 0.349 },
  { limite: 46567, taxa: 0.431 },
  { limite: 86634, taxa: 0.446 },
  { limite: Infinity, taxa: 0.48 },
]

// ── Funções de cálculo ──────────────────────────────────────

function calcIMT(base: number, finalidade: string): number {
  if (finalidade === 'Empresa_isencao') return 0
  if (finalidade === 'Empresa') return 0 // empresa imobiliária isenta (Lei 56/2023)

  const tabela = (finalidade === 'HS') ? IMT_HS : IMT_HPP
  for (const escalao of tabela) {
    if (base <= escalao.limite) {
      // Últimos 2 escalões são taxa flat (sem parcela a abater)
      if (escalao.limite >= 1150853 || escalao.limite === Infinity) {
        return round2(base * escalao.taxa)
      }
      return round2(base * escalao.taxa - escalao.parcela)
    }
  }
  return 0
}

// Prédio com partes de afetação diferente (ex.: RC de serviços numa moradia):
// o valor reparte-se na proporção do VPT de cada parte (doutrina da AT). A parte
// de habitação segue a sua tabela sobre o valor dela; a de serviços/comércio paga
// a taxa de «outros prédios urbanos» (art. 17.º, n.º 1, al. d) do CIMT, 6,5%).
const IMT_OUTROS_URBANOS = 0.065

function calcIMTMisto(base: number, finalidade: string, percServicos: number): number {
  if (finalidade === 'Empresa_isencao' || finalidade === 'Empresa') return 0
  const p = Math.min(Math.max(percServicos || 0, 0), 100) / 100
  if (p === 0) return calcIMT(base, finalidade)
  const baseServicos = base * p
  return round2(calcIMT(base - baseServicos, finalidade) + baseServicos * IMT_OUTROS_URBANOS)
}

function calcIS(base: number): number {
  return round2(base * 0.008)
}

function calcIVA(obra: number, pmoPerc: number, aru: boolean, ampliacao: boolean): { iva: number; obraComIva: number } {
  if (!obra || obra <= 0) return { iva: 0, obraComIva: 0 }
  const pmo = pmoPerc / 100

  if (aru) {
    // ARU: 6% em tudo
    const iva = round2(obra * 0.06)
    return { iva, obraComIva: round2(obra + iva) }
  }
  if (ampliacao) {
    // Ampliação: 23% em tudo
    const iva = round2(obra * 0.23)
    return { iva, obraComIva: round2(obra + iva) }
  }
  // Normal: MO a 6%, materiais a 23%
  const mo = obra * pmo
  const mat = obra * (1 - pmo)
  const iva = round2(mo * 0.06 + mat * 0.23)
  return { iva, obraComIva: round2(obra + iva) }
}

function calcISFinanciamento(valorFinanciado: number): number {
  return round2(valorFinanciado * 0.005)
}

function calcPrestacaoMensal(capital: number, tanAnual: number, prazoAnos: number): number {
  if (!capital || capital <= 0 || !tanAnual || tanAnual <= 0 || !prazoAnos) return 0
  const r = tanAnual / 100 / 12
  const n = prazoAnos * 12
  return round2(capital * (r * Math.pow(1 + r, n)) / (Math.pow(1 + r, n) - 1))
}

function calcPenalizacaoAmortizacao(valorFinanciado: number, tipoTaxa: string): number {
  if (!valorFinanciado) return 0
  const taxa = tipoTaxa === 'Variável' ? 0.005 : 0.02
  return round2(valorFinanciado * taxa)
}

export function calcIRC(lucroTributavel: number, derramaPerc: number): { irc: number; derrama: number; total: number } {
  if (lucroTributavel <= 0) return { irc: 0, derrama: 0, total: 0 }
  const irc = round2(lucroTributavel * IRC_TAXA)
  const derrama = round2(lucroTributavel * (derramaPerc / 100))
  return { irc, derrama, total: round2(irc + derrama) }
}


// IRS — três categorias possíveis para regime Particular:
//
//   G — Mais-valias (Cat. G, Art. 10.º + Art. 43.º n.º 2 CIRS).
//       Base = mais-valia (VVR − custos dedutíveis Art. 51.º), tributada em 50%
//       à taxa autónoma (28%) ou englobada à marginal. Aplica-se a deals pontuais.
//
//   B-simplificado — Cat. B em regime simplificado (Art. 31.º CIRS).
//       Base = VVR × 0,15 (coef. vendas de mercadorias / imóveis em revenda).
//       Tributada à taxa marginal IRS (englobamento obrigatório).
//
//   B-organizada — Cat. B com contabilidade organizada.
//       Base = lucro contabilístico (LB neste motor). Marginal IRS.
//
// A escolha entre G e B depende da habitualidade da actividade — decisão fiscal,
// não derivável do imóvel. Faz-se via campo categoria_irs (default 'G').
const COEF_B_VENDAS = 0.15
const IRS_TAXA_AUTONOMA_MV = 0.28
const IRS_TAXA_ARU_MV = 0.05

function calcIRSCatG(maisValia: number, englobamento: boolean, taxaMarginal: number, aru = false): number {
  if (maisValia <= 0) return 0
  // Art. 71.º n.º 5 EBF — mais-valias de imóveis reabilitados em ARU, obtidas por
  // residentes, tributadas à taxa autónoma de 5% (salvo opção pelo englobamento).
  // Aplicada sobre a mais-valia total, por prudência, sem a redução de 50%.
  if (aru && !englobamento) return round2(maisValia * IRS_TAXA_ARU_MV)
  // Art. 43.º n.º 2 CIRS — saldo das mais-valias considerado em 50% para residentes (sempre).
  const base = maisValia * 0.5
  if (englobamento && taxaMarginal > 0) return round2(base * (taxaMarginal / 100))
  return round2(base * IRS_TAXA_AUTONOMA_MV)
}

function calcIRSCatBSimplificado(vvr: number, taxaMarginal: number): number {
  if (vvr <= 0) return 0
  const base = vvr * COEF_B_VENDAS
  const taxa = taxaMarginal > 0 ? (taxaMarginal / 100) : IRS_TAXA_AUTONOMA_MV
  return round2(base * taxa)
}

function calcIRSCatBOrganizada(lucroBruto: number, taxaMarginal: number): number {
  if (lucroBruto <= 0) return 0
  const taxa = taxaMarginal > 0 ? (taxaMarginal / 100) : IRS_TAXA_AUTONOMA_MV
  return round2(lucroBruto * taxa)
}

export function calcIRS({ categoria, maisValia, vvr, lucroBruto, englobamento, taxaMarginal, aru }: any): number {
  switch (categoria) {
    case 'B-simplificado': return calcIRSCatBSimplificado(vvr, taxaMarginal)
    case 'B-organizada':   return calcIRSCatBOrganizada(lucroBruto, taxaMarginal)
    case 'G':
    default:               return calcIRSCatG(maisValia, englobamento, taxaMarginal, aru)
  }
}

// ── Campos só de ecrã ────────────────────────────────────────
// O retorno depois de impostos sai do calcAnalise para o ecrã (Quick Check,
// Stress Tests), mas não tem coluna em analises: o ecrã calcula-o a partir do
// lucro líquido (src/lib/limitesROI.js). Gravá-lo fazia falhar todas as
// gravações de análises desde 17/12/2026 («column retorno_total_liquido of
// relation analises does not exist»). Tirar sempre antes de escrever na BD.
export const CAMPOS_SO_ECRA = ["retorno_total_liquido", "retorno_anualizado_liquido"];
export function paraGravar(calculados: any): any {
  const out = { ...calculados };
  for (const k of CAMPOS_SO_ECRA) delete out[k];
  return out;
}

// ── Cálculo principal ────────────────────────────────────────

export function calcAnalise(inputs: any): any {
  const i = { ...inputs }

  // Defaults
  // Wholesaling: o fee de cedência soma-se à compra — a compra apresentada ao
  // investidor activo é valor_proposta + fee, e é sobre ela que correm IMT/selo/
  // capital/ROI. Para os outros modelos fee_cedencia é nulo e não altera a compra.
  const feeCedencia = parseFloat(i.fee_cedencia) || 0
  const compra = round2((parseFloat(i.compra) || 0) + feeCedencia)
  const vpt = parseFloat(i.vpt) || 0
  const finalidade = i.finalidade || 'Empresa_isencao'
  const percServicos = parseFloat(i.perc_servicos) || 0
  const escritura = parseFloat(i.escritura) || 700
  const cpcvCompra = parseFloat(i.cpcv_compra) || 0
  const dueDiligence = parseFloat(i.due_diligence) || 0

  const percFinanciamento = parseFloat(i.perc_financiamento) || 0
  const prazoAnos = parseInt(i.prazo_anos) || 30
  const tan = parseFloat(i.tan) || 0
  const tipoTaxa = i.tipo_taxa || 'Fixa'
  const comissoesBanco = parseFloat(i.comissoes_banco) || 0
  const hipoteca = parseFloat(i.hipoteca) || 0

  const obra = parseFloat(i.obra) || 0
  const pmoPerc = parseFloat(i.pmo_perc) || 65
  const aru = !!i.aru
  const ampliacao = !!i.ampliacao
  // Licenças e certificações: licenciamento é o subtotal das 3 linhas de detalhe
  // (camarárias, certificação ARU, outras). Análises antigas sem detalhe
  // mantêm o valor único de licenciamento.
  const licCamara = parseFloat(i.lic_camara) || 0
  const licAru = parseFloat(i.lic_aru) || 0
  const licOutros = parseFloat(i.lic_outros) || 0
  const licenciamento = (licCamara + licAru + licOutros) > 0
    ? round2(licCamara + licAru + licOutros)
    : (parseFloat(i.licenciamento) || 0)
  const modoObra = i.modo_obra || 'calculado'

  const meses = Math.max(parseInt(i.meses) || 6, 1)
  const seguroMensal = parseFloat(i.seguro_mensal) || 0
  const condominioMensal = parseFloat(i.condominio_mensal) || 0
  const utilidadesMensal = parseFloat(i.utilidades_mensal) || 0
  const nTranches = parseInt(i.n_tranches) || 1
  const custoTranche = parseFloat(i.custo_tranche) || 0
  const taxaImi = parseFloat(i.taxa_imi) || 0.3
  const ligacaoServicos = parseFloat(i.ligacao_servicos) || 0
  const excedenteCapital = parseFloat(i.excedente_capital) || 0

  const vvr = parseFloat(i.vvr) || 0
  const comissaoPerc = isNaN(parseFloat(i.comissao_perc)) ? 2.5 : parseFloat(i.comissao_perc)
  const cpcvVenda = parseFloat(i.cpcv_venda) || 0
  const certEnergetico = parseFloat(i.cert_energetico) || 0
  const homeStaging = parseFloat(i.home_staging) || 0
  const outrosVenda = parseFloat(i.outros_venda) || 0

  const regimeFiscal = i.regime_fiscal || 'Empresa'
  const categoriaIrs = i.categoria_irs || 'G'  // só relevante quando regime=Particular
  const derramaPerc = isNaN(parseFloat(i.derrama_perc)) ? DERRAMA_MUNICIPAL_PERC : parseFloat(i.derrama_perc)
  const anoAquisicao = parseInt(i.ano_aquisicao) || new Date().getFullYear()
  const englobamento = !!i.englobamento
  const taxaIrsMarginal = parseFloat(i.taxa_irs_marginal) || 0

  // ── A. Aquisição ──────────────────────────────────────────
  const baseIMT = Math.max(compra, vpt)
  // Zona ARU — Art. 45.º n.º 2 al. b) EBF: isenção de IMT na aquisição de imóvel
  // destinado a reabilitação (obras iniciadas até 3 anos após a compra). Quando já
  // foi pago, há lugar a restituição (n.º 3), pelo que o custo líquido é zero.
  const imt = aru ? 0 : calcIMTMisto(baseIMT, finalidade, percServicos)
  const impostoSelo = calcIS(baseIMT)
  const totalAquisicao = round2(compra + imt + impostoSelo + escritura + cpcvCompra + dueDiligence)

  // ── B. Financiamento ──────────────────────────────────────
  const valorFinanciado = round2(compra * percFinanciamento / 100)
  const prestacaoMensal = calcPrestacaoMensal(valorFinanciado, tan, prazoAnos)
  const isFinanciamento = calcISFinanciamento(valorFinanciado)
  const penalizacaoAmort = calcPenalizacaoAmortizacao(valorFinanciado, tipoTaxa)
  const custoFinanciamento = round2(
    isFinanciamento + comissoesBanco + hipoteca +
    (prestacaoMensal * meses) + penalizacaoAmort
  )

  // ── C. Obra ───────────────────────────────────────────────
  // Modo 'fixo': valor final do empreiteiro/PMO usado tal e qual (sem IVA computado).
  // Modo 'calculado' (default): obra + PMO% + IVA conforme regime ARU/Ampliação.
  const { iva: ivaObra, obraComIva } = modoObra === 'fixo'
    ? { iva: 0, obraComIva: round2(obra) }
    : calcIVA(obra, pmoPerc, aru, ampliacao)

  // ── D. Detenção ───────────────────────────────────────────
  const imiProporcional = round2(vpt * (taxaImi / 100) * (meses / 12))
  const manutencaoMensal = round2(seguroMensal + condominioMensal + utilidadesMensal)
  const totalDetencao = round2(
    imiProporcional +
    (manutencaoMensal * meses) +
    (nTranches * custoTranche) +
    ligacaoServicos +
    excedenteCapital
  )

  // ── E. Venda ──────────────────────────────────────────────
  const comissaoComIva = round2(vvr * (comissaoPerc / 100) * 1.23)
  const totalVenda = round2(comissaoComIva + cpcvVenda + certEnergetico + homeStaging + outrosVenda)

  // ── Totais ────────────────────────────────────────────────
  const custoTotal = round2(totalAquisicao + custoFinanciamento + obraComIva + licenciamento + totalDetencao + totalVenda)
  // Comissão de mediação é paga com o sinal do comprador no CPCV de venda — não é capital a adiantar pela Somnium.
  const capitalNecessario = round2(custoTotal - valorFinanciado - comissaoComIva)
  const lucroBruto = round2(vvr - custoTotal)

  // ── F. Fiscalidade ────────────────────────────────────────
  let impostos = 0
  let retencaoDividendos = 0

  if (regimeFiscal === 'Sem') {
    // Sem regime fiscal — apresenta o valor bruto ao investidor: nenhum imposto deduzido.
    // O lucro líquido iguala o lucro bruto; a fiscalidade fica a cargo do investidor
    // conforme a estrutura jurídica que adoptar para o negócio.
    impostos = 0
  } else if (regimeFiscal === 'Empresa') {
    // Empresa — imposto único: IRC 19% + derrama municipal (Gaia 1,25%) = 20,25%.
    // Sem retenção de dividendos: a tributação pessoal do investidor é opção dele,
    // fica fora do cálculo (decisão do João, 01/12/2026).
    const { total: totalIRC } = calcIRC(Math.max(lucroBruto, 0), derramaPerc)
    impostos = totalIRC
  } else {
    // Particular — IRS (Cat. G ou Cat. B). Dispatch via categoriaIrs.
    // Base dedutível Cat. G (Art. 51.º CIRS): compra + IS + IMT + escritura + CPCV
    //   compra/venda + obra (com IVA) + comissão (com IVA).
    const baseDedutivel = compra + impostoSelo + imt + escritura + cpcvCompra + obraComIva + comissaoComIva + cpcvVenda
    const maisValia = Math.max(vvr - baseDedutivel, 0)
    impostos = calcIRS({
      categoria: categoriaIrs,
      maisValia,
      vvr,
      lucroBruto,
      englobamento,
      taxaMarginal: taxaIrsMarginal,
      aru,
    })
  }

  const lucroLiquido = round2(lucroBruto - impostos)

  // ── KPIs ──────────────────────────────────────────────────
  const retornoTotal = capitalNecessario > 0 ? round2((lucroBruto / capitalNecessario) * 100) : 0
  // Sanitização: se LB ≤ −capital, ratio fica ≤ 0 e Math.pow daria NaN. Saturamos em −100%.
  const retornoAnualizado = anualizarRetorno(lucroBruto, capitalNecessario, meses)
  // ROI depois de impostos (PRC-1 v1.4, regra 4): é sobre estes que se medem os mínimos.
  const retornoTotalLiquido = capitalNecessario > 0 ? round2((lucroLiquido / capitalNecessario) * 100) : 0
  const retornoAnualizadoLiquido = anualizarRetorno(lucroLiquido, capitalNecessario, meses)
  const cashOnCash = capitalNecessario > 0 ? round2((lucroLiquido / capitalNecessario) * 100) : 0
  // Break-even VVR: VVR mínimo para LB ≥ 0.
  // A comissão de venda é variável com VVR; tem de ser excluída dos custos fixos
  // antes de absorver no divisor (1 − comissão_efectiva), caso contrário é contada duas vezes.
  const custosFixosVenda = round2(custoTotal - comissaoComIva)
  const breakEven = comissaoPerc > 0
    ? round2(custosFixosVenda / (1 - (comissaoPerc / 100) * 1.23))
    : custosFixosVenda

  return {
    // Calculados A — Aquisição
    imt,
    imposto_selo: impostoSelo,
    total_aquisicao: totalAquisicao,
    // Calculados B — Financiamento
    valor_financiado: valorFinanciado,
    prestacao_mensal: prestacaoMensal,
    is_financiamento: isFinanciamento,
    penalizacao_amort: penalizacaoAmort,
    // Calculados C — Obra
    iva_obra: ivaObra,
    obra_com_iva: obraComIva,
    licenciamento,
    // Calculados D — Detenção
    imi_proporcional: imiProporcional,
    total_detencao: totalDetencao,
    // Calculados E — Venda
    comissao_com_iva: comissaoComIva,
    total_venda: totalVenda,
    // Calculados F — Fiscalidade
    impostos,
    retencao_dividendos: retencaoDividendos,
    // Resultados
    capital_necessario: capitalNecessario,
    lucro_bruto: lucroBruto,
    lucro_liquido: lucroLiquido,
    retorno_total: retornoTotal,
    retorno_anualizado: retornoAnualizado,
    retorno_total_liquido: retornoTotalLiquido,
    retorno_anualizado_liquido: retornoAnualizadoLiquido,
    cash_on_cash: cashOnCash,
    break_even: breakEven,
  }
}

// ── Stress Tests ─────────────────────────────────────────────

export function calcStressTests(inputs: any): any {
  const base = calcAnalise(inputs)
  const vvr = parseFloat(inputs.vvr) || 0
  const obra = parseFloat(inputs.obra) || 0
  const meses = Math.max(parseInt(inputs.meses) || 6, 1)

  function cenario(label: string, descricao: string, overrides: any) {
    const r = calcAnalise({ ...inputs, ...overrides })
    return {
      label,
      descricao,
      lucro_liquido: r.lucro_liquido,
      delta: round2(r.lucro_liquido - base.lucro_liquido),
      retorno_total: r.retorno_total,
      retorno_anualizado: r.retorno_anualizado,
      retorno_total_liquido: r.retorno_total_liquido,
      retorno_anualizado_liquido: r.retorno_anualizado_liquido,
    }
  }

  const downside = [
    cenario('VVR −10%', 'Venda 10% abaixo', { vvr: round2(vvr * 0.9) }),
    cenario('VVR −20%', 'Venda 20% abaixo', { vvr: round2(vvr * 0.8) }),
    cenario('Obra +10%', 'Derrapagem 10%', { obra: round2(obra * 1.1) }),
    cenario('Obra +20%', 'Derrapagem 20%', { obra: round2(obra * 1.2) }),
    cenario('Prazo +3m', 'Atraso 3 meses', { meses: meses + 3 }),
    cenario('Prazo +6m', 'Atraso 6 meses', { meses: meses + 6 }),
    cenario('VVR−10% + Obra+10%', 'Combinado moderado', { vvr: round2(vvr * 0.9), obra: round2(obra * 1.1) }),
    cenario('VVR−20% + Obra+20% + 6m', 'Pior cenário', { vvr: round2(vvr * 0.8), obra: round2(obra * 1.2), meses: meses + 6 }),
  ]

  const upside = [
    cenario('VVR +10%', 'Venda 10% acima', { vvr: round2(vvr * 1.1) }),
    cenario('VVR +20%', 'Venda 20% acima', { vvr: round2(vvr * 1.2) }),
    cenario('Obra −10%', 'Poupança 10%', { obra: round2(obra * 0.9) }),
    cenario('Obra −20%', 'Poupança 20%', { obra: round2(obra * 0.8) }),
    cenario('Prazo −2m', 'Antecipação 2 meses', { meses: Math.max(meses - 2, 1) }),
    cenario('Prazo −3m', 'Antecipação 3 meses', { meses: Math.max(meses - 3, 1) }),
    cenario('VVR+10% + Obra−10%', 'Combinado favorável', { vvr: round2(vvr * 1.1), obra: round2(obra * 0.9) }),
    cenario('VVR+20% + Obra−20% − 3m', 'Melhor cenário', { vvr: round2(vvr * 1.2), obra: round2(obra * 0.8), meses: Math.max(meses - 3, 1) }),
  ]

  const pior = downside[downside.length - 1]
  const melhor = upside[upside.length - 1]

  return {
    base: {
      lucro_liquido: base.lucro_liquido,
      retorno_total: base.retorno_total,
      retorno_anualizado: base.retorno_anualizado,
      retorno_total_liquido: base.retorno_total_liquido,
      retorno_anualizado_liquido: base.retorno_anualizado_liquido,
    },
    pior,
    melhor,
    downside,
    upside,
    veredicto: pior.lucro_liquido >= 0 ? 'resiliente' : 'risco',
  }
}

// ── CAEP (Parcerias) ─────────────────────────────────────────

// Fiscalidade CAEP — um único nível de imposto: IRC 19% (taxa normal, empresa com
// faturação acima de 100k) + derrama municipal 1,25% (Gaia) = 20,25% sobre o lucro.
// Sem retenção de dividendos nem segundo imposto no investidor.
//   base 'bruto'   → reparte-se o lucro bruto; cada parte paga os 20,25% sobre o seu quinhão.
//   base 'liquido' → os 20,25% saem antes da repartição; o quinhão já vem líquido.
// O resultado líquido do investidor é o mesmo nas duas bases; muda só onde o imposto é pago.
// Independente do regime_fiscal da calculadora (que serve as outras estruturas).
// O que cada investidor faz depois com o seu quinhão (IRS, IRC da própria empresa,
// distribuição antes ou depois de 12 meses) é opção dele e não entra no cálculo.
export function calcCAEP(inputs: any, caepConfig: any): any {
  if (!caepConfig) return null

  const base = calcAnalise(inputs)
  // 0% é um valor válido (tudo para os investidores) — só cai no default 40 quando vazio.
  const percRaw = parseFloat(caepConfig.perc_somnium)
  const percSomnium = Number.isFinite(percRaw) ? percRaw : 40
  const baseDistribuicao = caepConfig.base_distribuicao || 'liquido'
  const investidores = caepConfig.investidores || []

  const lucroBruto = base.lucro_bruto
  const { total: impostoNegocio } = calcIRC(Math.max(lucroBruto, 0), DERRAMA_MUNICIPAL_PERC)
  const lucroBase = baseDistribuicao === 'liquido' ? round2(lucroBruto - impostoNegocio) : lucroBruto
  const quotaSomnium = round2(lucroBase * percSomnium / 100)
  // Valores sempre disponíveis em bruto e líquido (após IRC + derrama) para o quadro.
  const quotaSomniumBruto = round2(lucroBruto * percSomnium / 100)
  const impostoSomnium = calcIRC(Math.max(quotaSomniumBruto, 0), DERRAMA_MUNICIPAL_PERC).total
  const lucroInvestidoresBruto = round2(lucroBruto - quotaSomniumBruto)

  // Distribuição proporcional ao capital investido (não por % manual)
  const capitalTotal = investidores.reduce((s: number, inv: any) => s + (parseFloat(inv.capital) || 0), 0)
  const meses = Math.max(parseInt(inputs.meses) || 6, 1)

  const detalhes = investidores.map((inv: any) => {
    const capital = parseFloat(inv.capital) || 0
    // Percentagem calculada automaticamente com base no capital
    const perc = capitalTotal > 0 ? round2((capital / capitalTotal) * 100) : 0
    // Quinhão sempre em bruto (antes dos 20,25%) e em líquido (depois), seja qual for a base:
    // com a taxa única, repartir antes ou depois do imposto dá o mesmo resultado ao investidor.
    const lucro = capitalTotal > 0 ? round2(lucroInvestidoresBruto * capital / capitalTotal) : 0
    const tipo = inv.tipo || 'particular'

    const impostos = calcIRC(Math.max(lucro, 0), DERRAMA_MUNICIPAL_PERC).total

    const lucroLiq = round2(lucro - impostos)
    // Convenção do codebase (alinhada com calcAnalise):
    //   ROI = Retorno Total = lucro bruto / capital × 100  (antes de impostos do investidor)
    //   Cash-on-Cash = lucro líquido / capital × 100  (após impostos do investidor)
    //   RA = anualização do ROI (numerador BRUTO — comparável com RA do imóvel).
    const roi = capital > 0 ? round2((lucro / capital) * 100) : 0
    const cashOnCash = capital > 0 ? round2((lucroLiq / capital) * 100) : 0
    const ra = anualizarRetorno(lucro, capital, meses)

    return {
      nome: inv.nome,
      capital,
      perc_lucro: perc,
      tipo,
      lucro_bruto: lucro,
      impostos,
      lucro_liquido: lucroLiq,
      roi,
      cash_on_cash: cashOnCash,
      retorno_anualizado: ra,
    }
  })

  // Mediação própria — pote separado (50/25/25 em bruto), somado a cada parte.
  const mediacao = calcMediacao(inputs, caepConfig.mediacao)
  if (mediacao) {
    for (const d of detalhes) {
      const m = mediacao.investidores.find((mi: any) => mi.nome === d.nome)
      const valor = m ? m.valor : 0
      d.mediacao = valor
      d.total_com_mediacao = round2(d.lucro_bruto + valor)
    }
  }

  return {
    perc_somnium: percSomnium,
    base_distribuicao: baseDistribuicao,
    quota_somnium: quotaSomnium,
    capital_total: capitalTotal,
    investidores: detalhes,
    lucro_base: lucroBase,
    lucro_bruto_negocio: lucroBruto,
    imposto_negocio: impostoNegocio,
    lucro_liquido_negocio: round2(lucroBruto - impostoNegocio),
    quota_somnium_bruto: quotaSomniumBruto,
    quota_somnium_imposto: impostoSomnium,
    quota_somnium_liquido: round2(quotaSomniumBruto - impostoSomnium),
    taxa_imposto: round2((IRC_TAXA * 100) + DERRAMA_MUNICIPAL_PERC),
    mediacao,
    quota_somnium_total: round2(quotaSomnium + (mediacao ? mediacao.quota_somnium : 0)),
  }
}

// ── Quick Check ──────────────────────────────────────────────

export function quickCheck({ compra, obra, vvr, meses }: any): any {
  const c = parseFloat(compra) || 0
  const o = parseFloat(obra) || 0
  const v = parseFloat(vvr) || 0
  const m = Math.max(parseInt(meses) || 6, 1)

  if (!c || !v) return null

  // Simplificado: empresa imobiliária, IMT isento, comissão 2.5%
  const is = round2(c * 0.008)
  const escritura = 700
  const ivaObra = calcIVA(o, 65, false, false).iva
  const obraTotal = round2(o + ivaObra)
  const imi = round2(c * 0.003 * (m / 12))
  const comissao = round2(v * 0.025 * 1.23)

  const custoTotal = round2(c + is + escritura + obraTotal + imi + comissao)
  const lucroBruto = round2(v - custoTotal)

  // IRC PME
  const { total: irc } = calcIRC(Math.max(lucroBruto, 0), DERRAMA_MUNICIPAL_PERC)
  const lucroLiquido = round2(lucroBruto - irc)

  // Alinhado com calcAnalise: capital_necessario exclui comissão (paga pelo sinal do comprador).
  // QuickCheck assume empresa isenta de IMT, sem financiamento. Aproximação suficiente para triagem.
  const capital = round2(custoTotal - comissao)
  const rt = capital > 0 ? round2((lucroBruto / capital) * 100) : 0
  const ra = anualizarRetorno(lucroBruto, capital, m)
  // Veredicto pelos mínimos do PRC-1, medidos depois de IRC e derrama:
  // entra com ROI > 25% e anualizado > 35%; analisar se cumpre os mínimos (20% e 30%).
  const rtLiq = capital > 0 ? round2((lucroLiquido / capital) * 100) : 0
  const raLiq = anualizarRetorno(lucroLiquido, capital, m)

  let veredicto = 'NAO_ENTRA'
  if (rtLiq > 25 && raLiq > 35) veredicto = 'ENTRA'
  else if (rtLiq >= 20 && raLiq >= 30) veredicto = 'ANALISAR'

  return {
    capital,
    lucro_bruto: lucroBruto,
    lucro_liquido: lucroLiquido,
    retorno_total: rt,
    retorno_anualizado: ra,
    retorno_total_liquido: rtLiq,
    retorno_anualizado_liquido: raLiq,
    veredicto,
    decomposicao: { is, escritura, obra: obraTotal, imi, comissao, irc },
  }
}

// ── Helper ───────────────────────────────────────────────────

function round2(n: number): number {
  return Math.round(n * 100) / 100
}

// Distribuição da comissão de mediação própria (pote separado, em bruto).
// Total = VVR × comissão% (líquida de IVA). Repartido por % fixas: Somnium +
// cada investidor. Não passa por IRC/retenção (pass-through).
function calcMediacao(inputs: any, medCfg: any): any {
  if (!medCfg || !medCfg.ativo) return null
  const vvr = parseFloat(inputs.vvr) || 0
  const comissaoPerc = isNaN(parseFloat(inputs.comissao_perc)) ? 2.5 : parseFloat(inputs.comissao_perc)
  const total = round2(vvr * comissaoPerc / 100)
  const percSomnium = isNaN(parseFloat(medCfg.perc_somnium)) ? 50 : parseFloat(medCfg.perc_somnium)
  const quotaSomnium = round2(total * percSomnium / 100)
  const investidores = (medCfg.investidores || []).map((mi: any) => {
    const perc = parseFloat(mi.perc) || 0
    return { nome: mi.nome, perc, valor: round2(total * perc / 100) }
  })
  const somaPerc = round2(percSomnium + investidores.reduce((s: number, m: any) => s + m.perc, 0))
  return {
    ativo: true,
    comissao_perc: comissaoPerc,
    total,
    perc_somnium: percSomnium,
    quota_somnium: quotaSomnium,
    investidores,
    soma_perc: somaPerc,
    valido: somaPerc === 100,
  }
}

// Anualização robusta de um retorno periódico.
// Se o ratio (1 + lucro/capital) ≤ 0, Math.pow daria NaN — saturamos em −100%.
function anualizarRetorno(lucro: number, capital: number, meses: number): number {
  if (!(capital > 0) || !(meses > 0)) return 0
  // RA simples: retorno total convertido para base anual (sem capitalizacao)
  return round2((lucro / capital) * (12 / meses) * 100)
}
