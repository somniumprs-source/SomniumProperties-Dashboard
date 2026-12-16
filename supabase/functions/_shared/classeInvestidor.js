// Classificação A–D de investidores (SOP 23 v3.1, secção 4.4).
//
// Fonte única da regra: scorecard de qualificação (5 critérios de 0 a 2,
// total de 0 a 10; o critério Compromisso saiu a 14/12/2026 com o fim do
// teste de compromisso, SOP-2.2 v1.5), conversão total → classe, elegibilidade para apresentação
// e apresentações a desmarcar.
// Decisão de 17/11/2026 (Alexandre Mendes): a classe é AUTOMÁTICA. Cada
// contacto analisado (call gravada ou reunião, incluindo videochamadas
// gravadas) atualiza os critérios sobre os quais houve prova; com os 6
// critérios a classe fica definida logo, sem validação pelo outro CEO, e pode
// mudar no contacto seguinte (histórico em classificacao_historico).
// Só funções puras, sem BD nem dependências: importado tal e qual pelo
// frontend (Vite), pelo Express de dev (src/db/routes.js) e pelas Edge
// Functions (Deno). Testes: `npm run test:classe`.
//
// NÃO repetir limiares noutros ficheiros: importar daqui.

// Scorecard de qualificação do SOP 23 v3.1 (4.4): 6 critérios de 0 a 2. A
// experiência passou a campo e deixou de pontuar. As chaves `capital` e
// `decisor` mantêm-se da v2.1 (mesmo sentido); as restantes são novas.
export const VERSAO_SCORECARD = '3.1'
export const CRITERIOS_DISCOVERY = [
  { chave: 'capital', label: 'Capital', niveis: ['Depende de algo sem data', 'Disponível com data', 'Disponível hoje'] },
  { chave: 'objetivo_urgencia', label: 'Objetivo e urgência', niveis: ['Vago', 'Concreto, sem gatilho', 'Concreto, com gatilho'] },
  { chave: 'perfil', label: 'Perfil coerente', niveis: ['Indefinido', 'Escolhido, sinais não batem', 'Claro e coerente com os sinais'] },
  { chave: 'expectativa', label: 'Rentabilidade pretendida', niveis: ['Mais de 30%', 'Mais de 20% até 30%', 'Até 20%'] },
  { chave: 'decisor', label: 'Decisor', niveis: ['Ausente e sem acesso', 'Partilhado, vem à Close Call', 'Decide sozinho'] },
]
// Critério "Rentabilidade pretendida" (chave interna `expectativa`), decisão de
// 16/12/2026 (SOP-2.2 v1.6): ROI do negócio, não anualizado, igual para ativo e
// passivo. A nossa rentabilidade é 20%: até 20% = 2, mais de 20% até 30% = 1,
// mais de 30% = 0. A nota sai do campo roi_minimo_aceitavel do perfil; sem valor
// ("por apurar") o critério fica em falta. A divisão do lucro regista-se, não pontua.
export const GAMA_INTERNA_DEFINIDA = true
export const NOTA_EXPECTATIVA_SEM_GAMA = null
export const RENTABILIDADE_NOSSA = 20
export function percentagemRentabilidade(v) {
  if (v === null || v === undefined || v === '') return null
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  const m = String(v).match(/\d+(?:[.,]\d+)?/)
  return m ? Number(m[0].replace(',', '.')) : null
}
export function notaRentabilidade(v) {
  const pct = percentagemRentabilidade(v)
  if (pct === null) return null
  return pct <= RENTABILIDADE_NOSSA ? 2 : pct <= 30 ? 1 : 0
}
// Scorecard gravado com outra versão (chaves da v2.1): a classe atual mantém-se
// até ser repontuado (decisão de 10/12/2026).
export const scorecardDesatualizado = (sc) => !!sc && typeof sc === 'object' && Object.keys(sc).length > 0 && sc.versao !== VERSAO_SCORECARD
export const CHAVES_DISCOVERY = CRITERIOS_DISCOVERY.map((c) => c.chave)
export const PONTUACAO_MAX_DISCOVERY = CRITERIOS_DISCOVERY.length * 2

export const CLASSES = {
  // 14/12/2026 (PRC-2 v1.4): qualquer classe em Aguardar Oportunidades pode
  // ser apresentada; a classe só define a prioridade na chamada de oportunidade.
  A: { label: 'Prioritário', min: 9, max: 10, apresentavel: true, consequencia: 'Primeiro na chamada de oportunidade; Follow Up a 1 mês' },
  B: { label: 'Elegível', min: 7, max: 8, apresentavel: true, consequencia: 'Segundo na chamada de oportunidade; Follow Up a 3 meses' },
  C: { label: 'Observação', min: 5, max: 6, apresentavel: true, consequencia: 'Terceiro na chamada de oportunidade; Follow Up a 6 meses' },
  D: { label: 'Não Elegível', min: 0, max: 4, apresentavel: true, consequencia: 'Último na chamada de oportunidade; Follow Up a 6 meses ou Descartado, com motivo' },
}

export const STATUS_CLASSE_PROPOSTA = 'Por contactar'

// Follow Up com prazo (pipeline de 04/12/2026). Por defeito pela classe; editável.
export const FOLLOW_UP_MESES = [1, 3, 6]
export const FOLLOW_UP_MESES_POR_CLASSE = { A: 1, B: 3, C: 6, D: 6 }

function somaMeses(meses, base = new Date()) {
  const d = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() + meses, base.getUTCDate()))
  return d.toISOString().slice(0, 10)
}

// Completa o body de uma edição do investidor: ao entrar em Follow Up sem prazo
// usa o da classe; ao mudar o prazo (ou entrar em Follow Up) recalcula o
// próximo contacto, salvo se a própria edição já trouxer outra data.
// diaContactoAgendado: data do contacto agendado e por fazer (tarefa), se houver.
// Fora de Follow Up a data do próximo contacto só existe se houver contacto
// agendado; ao sair de Follow Up o prazo e a data do prazo são apagados.
export function aplicarPrazoFollowUp(body, inv, diaContactoAgendado = null) {
  if (!body || !inv) return body
  const vazio = (v) => v == null || v === ''
  if (body.status !== undefined && body.status !== 'Follow Up' && inv.status === 'Follow Up') {
    body.follow_up_meses = null
    if (vazio(body.data_proxima_acao)) body.data_proxima_acao = diaContactoAgendado || null
    return body
  }
  const entraFollowUp = body.status === 'Follow Up' && inv.status !== 'Follow Up'
  const mudaPrazo = !vazio(body.follow_up_meses) && Number(body.follow_up_meses) !== Number(inv.follow_up_meses)
  if (entraFollowUp && vazio(body.follow_up_meses)) body.follow_up_meses = FOLLOW_UP_MESES_POR_CLASSE[inv.classificacao] || 3
  if (!vazio(body.follow_up_meses)) body.follow_up_meses = Number(body.follow_up_meses)
  const dataManual = !vazio(body.data_proxima_acao) && String(body.data_proxima_acao).slice(0, 10) !== String(inv.data_proxima_acao || '').slice(0, 10)
  if ((entraFollowUp || mudaPrazo) && !dataManual) body.data_proxima_acao = somaMeses(body.follow_up_meses)
  return body
}

// ── Aguardar Oportunidades (SOP 23 v3.1, secção 2) ────────────
// Só entra quem cumpriu o teste de compromisso: NDA assinado (passivo ou
// co-investidor) ou critérios confirmados por email (ativo). Os que já lá
// estavam a 10/12/2026 ficaram marcados 'por_confirmar'.
export const ESTADO_AGUARDAR = 'Aguardar Oportunidades'
export const TESTE_COMPROMISSO = {
  por_confirmar: 'Por confirmar',
  pendente: 'Aceitou, por cumprir',
  nda_assinado: 'NDA assinado',
  criterios_confirmados: 'Critérios confirmados por email',
  recusado: 'Recusou o teste',
}
export const testeCumprido = (inv) => ['nda_assinado', 'criterios_confirmados'].includes(inv?.teste_compromisso) || Number(inv?.nda_assinado) === 1
// Teste de compromisso abolido a 14/12/2026 (PRC-2 v1.4): entra em Aguardar
// Oportunidades quem mostrou interesse, em qualquer classe. Mantido como no-op
// para não partir as rotas que o chamam.
export function validarEntradaAguardar(_body, _inv) {}

export const ORIGEM_LEGADO = 'legado'
export const ORIGEM_DISCOVERY = 'discovery'
export const AVISO_LEGADO = 'Classe anterior ao SOP 23 – reclassificar'

export class ErroClassificacao extends Error {}

// Aceita só 0, 1 ou 2 (também em texto). Vazio → null (critério em falta).
export function normalizarNota(v, chave = 'critério') {
  if (v === null || v === undefined || v === '') return null
  const n = typeof v === 'string' ? Number(v.trim()) : v
  if (!Number.isInteger(n) || n < 0 || n > 2) throw new ErroClassificacao(`${chave}: nota inválida (${v}); só 0, 1 ou 2`)
  return n
}

export function classeDoTotal(total) {
  if (!Number.isInteger(total) || total < 0 || total > PONTUACAO_MAX_DISCOVERY) throw new ErroClassificacao(`Total inválido: ${total}`)
  for (const [classe, def] of Object.entries(CLASSES)) if (total >= def.min && total <= def.max) return classe
  throw new ErroClassificacao(`Total sem classe: ${total}`)
}

// Investidor só ativo (tipo_principal com Ativo e sem Passivo). Desde 16/12/2026
// pontua os mesmos 5 critérios que o passivo (a regra de 15/12, 4 critérios
// convertidos para 0–10, foi revogada); mantém-se para informação no ecrã.
export function perfilAtivo(inv) {
  let t = inv?.tipo_principal
  if (typeof t === 'string') { try { t = JSON.parse(t) } catch { t = [t] } }
  const tipos = (Array.isArray(t) ? t : [t]).map((x) => String(x || '').toLowerCase())
  return tipos.includes('ativo') && !tipos.includes('passivo')
}
export const chavesDoPerfil = () => CHAVES_DISCOVERY
export const converterParaDez = (soma) => soma

// notas: { capital: 0..2, ... } ou { capital: { nota: 0..2, ... }, ... }.
// opcoes.rentabilidade: valor do campo roi_minimo_aceitavel; se tiver número,
// manda na nota da Rentabilidade pretendida. Devolve { notas, total, total_bruto,
// classe, em_falta }; total de 0 a 10. Com algum critério
// em falta, total e classe ficam null. Nota fora de 0..2 lança ErroClassificacao.
export function calcularClasseDiscovery(notas = {}, { rentabilidade = null } = {}) {
  const ativo = false
  const chaves = chavesDoPerfil()
  const notaRent = notaRentabilidade(rentabilidade)
  const limpas = {}
  const emFalta = []
  for (const k of chaves) {
    const bruto = notas?.[k]
    const valor = bruto && typeof bruto === 'object' ? bruto.nota : bruto
    let n = k === 'expectativa' && notaRent !== null ? notaRent : normalizarNota(valor, k)
    limpas[k] = n
    if (n === null) emFalta.push(k)
  }
  if (emFalta.length) {
    // Classe provisória (só indicativa, não grava): com 1 ou 2 critérios em falta, o intervalo possível.
    let provisoria = null
    if (emFalta.length <= 2) {
      const parcial = chaves.reduce((s, k) => s + (limpas[k] ?? 0), 0)
      const min = classeDoTotal(converterParaDez(parcial, ativo)), max = classeDoTotal(converterParaDez(parcial + emFalta.length * 2, ativo))
      provisoria = { parcial, min, max, texto: min === max ? min : `${max} a ${min}` }
    }
    return { notas: limpas, total: null, total_bruto: null, classe: null, em_falta: emFalta, provisoria, ativo }
  }
  const soma = chaves.reduce((s, k) => s + limpas[k], 0)
  const total = converterParaDez(soma, ativo)
  return { notas: limpas, total, total_bruto: soma, classe: classeDoTotal(total), em_falta: [], ativo }
}

// Pode ser apresentado a oportunidades? Qualquer classe definitiva (14/12/2026).
// Classe legada (anterior ao SOP 23) continua a valer até à reclassificação
// (decisão de 16/11/2026). Classe em validação não é apresentada.
export function podeSerApresentado(inv) {
  if (!inv || !['A', 'B', 'C', 'D'].includes(inv.classificacao)) return false
  if (inv.classificacao_estado === 'proposta') return false
  if (inv.classificacao_origem === ORIGEM_DISCOVERY) return inv.classificacao_estado === 'validada'
  return true
}

export const ehLegado = (inv) => inv?.classificacao_origem === ORIGEM_LEGADO

// ── Validação pelo outro CEO (SOP 23 v2.1, 4.10 e 4.11) ──────
// Quem conduz a discovery propõe; um CEO diferente de quem propôs valida, em
// 24 horas. Uma validação basta para a classe ficar definitiva.
export const PRAZO_VALIDACAO_HORAS = 24

// decisao: { por, classe, motivo?, follow_up_dias?, motivo_inactivo?, em? }
// Devolve a entrada a registar ou lança ErroClassificacao.
export function validarDecisao({ proposta, propostaPor, decisao, ceos = [] }) {
  if (!proposta) throw new ErroClassificacao('Não há classe proposta para validar')
  const por = String(decisao?.por || '').trim()
  if (!por) throw new ErroClassificacao('Validador desconhecido')
  if (ceos.length && !ceos.includes(por)) throw new ErroClassificacao('Só os CEO podem validar a classificação')
  if (propostaPor && por === propostaPor) throw new ErroClassificacao('Quem propôs a classe não a pode validar: tem de ser o outro CEO')
  const classe = decisao?.classe || proposta
  if (!CLASSES[classe]) throw new ErroClassificacao('Classe inválida')
  const alterada = classe !== proposta
  const motivo = String(decisao?.motivo || '').trim()
  if (alterada && !motivo) throw new ErroClassificacao('Alterar a classe proposta obriga a indicar o motivo')
  const entrada = { por, em: decisao?.em || new Date().toISOString(), classe, proposta, alterada }
  if (alterada) entrada.motivo = motivo
  if (classe === 'D') {
    const m = String(decisao?.motivo_inactivo || '').trim()
    if (!m) throw new ErroClassificacao('Classe D: indica o motivo para passar a Inactivo')
    entrada.motivo_inactivo = m
  }
  return entrada
}

// Classe por validar há mais de 24 horas (destaque no dashboard).
export function validacaoAtrasada(inv, agora = new Date(), horas = PRAZO_VALIDACAO_HORAS) {
  if (inv?.classificacao_estado !== 'proposta' || !inv.classificacao_proposta_em) return false
  return new Date(agora).getTime() - new Date(inv.classificacao_proposta_em).getTime() > horas * 3600000
}

// ── Apresentação marcada (SOP 23, 4.11) ───────────────────────
// Marcada = ficha com data_apresentacao_negocio preenchida, ou tarefa aberta
// "Apresentação negócio <nome do investidor>".
const semAcentos = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
const ESTADOS_TAREFA_FECHADA = new Set(['concluida', 'cancelada'])

export function ehTarefaApresentacao(tarefa, nomeInvestidor) {
  const t = semAcentos(tarefa?.tarefa ?? tarefa)
  const nome = semAcentos(nomeInvestidor)
  return !!nome && t.startsWith('apresentacao negocio') && t.includes(nome)
}

export function temApresentacaoMarcada(inv, tarefas = []) {
  if (String(inv?.data_apresentacao_negocio || '').trim()) return true
  return tarefas.some((t) => !ESTADOS_TAREFA_FECHADA.has(semAcentos(t.status)) && !t.arquivada && ehTarefaApresentacao(t, inv?.nome))
}

// Validação baixou para C ou D e há apresentação marcada: quem conduziu a
// discovery tem de a desmarcar.
export function precisaDesmarcarApresentacao(inv, tarefas = []) {
  return inv?.classificacao_origem === ORIGEM_DISCOVERY && inv?.classificacao_estado === 'validada'
    && ['C', 'D'].includes(inv.classificacao) && temApresentacaoMarcada(inv, tarefas)
}

// Scorecard pontuado à mão antes da call (SOP 23, 3.5 e 4.10): uma linha por critério.
export function linhasScorecardMao(lista) {
  const ROTULO_CRITERIO = Object.fromEntries(CRITERIOS_DISCOVERY.map(c => [c.chave, c.label]))
  const arr = Array.isArray(lista) ? lista : []
  const notas = arr.map(x => x?.nota).filter(n => n !== null && n !== undefined && Number.isFinite(Number(n))).map(Number)
  const linhas = arr.map(x => `${ROTULO_CRITERIO[x?.criterio] || x?.criterio}: ${x?.nota === null || x?.nota === undefined ? 'em branco (perguntar)' : `${x.nota}/2`}${x?.porque ? `. ${x.porque}` : ''}`)
  if (notas.length) linhas.push(`Total parcial: ${notas.reduce((s, n) => s + n, 0)}/${notas.length * 2} (${arr.length - notas.length} critério(s) em branco)`)
  return linhas
}

// ── Scorecard acumulado entre contactos (classificação automática) ──
// anterior: scorecard gravado { capital: { nota, data, ... }, ... }.
// novas: notas deste contacto { capital: { nota, evidencia, minuto } | nota | null }.
// fonte: { data: 'YYYY-MM-DD', tipo: 'gravacao'|'reuniao'|'manual', id, descricao }.
// Um critério só muda com prova neste contacto (nota não nula) e se o contacto
// não for mais antigo do que a prova que já lá está. Devolve o scorecard novo e
// a lista dos critérios que mudaram.
export function fundirScorecard(anterior = {}, novas = {}, fonte = {}) {
  const base = anterior && typeof anterior === 'object' ? anterior : {}
  const out = {}
  const alterados = []
  const data = String(fonte.data || '').slice(0, 10) || null
  for (const k of CHAVES_DISCOVERY) {
    const ant = base[k] && typeof base[k] === 'object' ? base[k] : (base[k] != null ? { nota: base[k] } : null)
    const bruto = novas?.[k]
    const valor = bruto && typeof bruto === 'object' ? bruto.nota : bruto
    let n = null
    try { n = normalizarNota(valor, k) } catch { n = null }
    const antData = ant?.data ? String(ant.data).slice(0, 10) : null
    const maisRecente = !antData || !data || data >= antData
    if (n !== null && maisRecente) {
      out[k] = {
        nota: n, origem: fonte.tipo === 'manual' ? 'manual' : 'ia', data,
        evidencia: (bruto && typeof bruto === 'object' && bruto.evidencia) || null,
        minuto: (bruto && typeof bruto === 'object' && bruto.minuto) || null,
        fonte: fonte.descricao || null, fonte_tipo: fonte.tipo || null, fonte_id: fonte.id || null,
      }
      if (!ant || ant.nota !== n) alterados.push(k)
    } else if (ant) out[k] = ant
  }
  return { scorecard: out, alterados }
}

// ── Matching investidor ↔ negócio (SOP-2.3 v1.7, 16/12/2026) ──
// Entram só Aguardar Oportunidades e Follow Up, em qualquer classe. Sai quem
// pede mais rentabilidade (Rentabilidade pretendida, ROI do negócio, não
// anualizado) do que o negócio dá (imoveis.roi). Falta de dados nunca exclui:
// fica assinalada. Ordem: classe A → D (sem classe no fim) e, dentro da
// classe, pela pontuação (capital 30, região 25, tipologia 20, rentabilidade
// 15, estratégia 10).
export const ESTADOS_MATCHING = ['Aguardar Oportunidades', 'Follow Up']
const ORDEM_CLASSE = { A: 0, B: 1, C: 2, D: 3 }
export function matchInvestidores(im, investidores, regioesEquivalentes = {}) {
  const valor = Number(im?.valor_proposta || im?.ask_price || 0)
  const roiNegocio = Number(im?.roi || 0)
  const tipologia = im?.tipologia || ''
  const modelo = im?.modelo_negocio || ''
  const regiao = im?.regiao || 'Coimbra'
  const lista = (investidores || []).filter((inv) => ESTADOS_MATCHING.includes(inv.status))
  let excluidosRentabilidade = 0
  const top = []
  for (const inv of lista) {
    const pede = percentagemRentabilidade(inv.roi_minimo_aceitavel)
    if (pede !== null && roiNegocio > 0 && pede > roiNegocio) { excluidosRentabilidade++; continue }
    let score = 0
    const reasons = []
    const capMax = Number(inv.capital_max || 0)
    if (valor > 0 && capMax >= valor) { score += 30; reasons.push(`Capital máx € ${Math.round(capMax).toLocaleString('pt-PT')}`) }
    else if (valor > 0 && capMax >= valor * 0.7) { score += 15; reasons.push('Capital próximo (70-100%)') }
    let regs = []
    try { regs = JSON.parse(inv.regioes_preferidas || '[]') } catch { regs = [] }
    if (!Array.isArray(regs)) regs = []
    if (regs.some((r) => (regioesEquivalentes[regiao] || [regiao]).includes(r))) { score += 25; reasons.push(`Região ${regiao} preferida`) }
    if (tipologia && String(inv.tipo_imovel_preferido || '').includes(tipologia)) { score += 20; reasons.push(`Tipologia ${tipologia} preferida`) }
    if (pede !== null && roiNegocio > 0) { score += 15; reasons.push(`Pede ${pede}%, o negócio dá ${Math.round(roiNegocio * 10) / 10}%`) }
    if (modelo && String(inv.estrategia || '').toLowerCase().includes(modelo.toLowerCase())) { score += 10; reasons.push(`Estratégia ${modelo}`) }
    const camposEmFalta = []
    if (!capMax) camposEmFalta.push('capital_max')
    if (!regs.length) camposEmFalta.push('regioes_preferidas')
    if (!inv.tipo_imovel_preferido) camposEmFalta.push('tipo_imovel_preferido')
    if (pede === null) camposEmFalta.push('roi_minimo_aceitavel')
    if (!inv.estrategia) camposEmFalta.push('estrategia')
    top.push({
      id: inv.id, nome: inv.nome, status: inv.status, classificacao: inv.classificacao || null,
      capital_min: inv.capital_min, capital_max: inv.capital_max, rentabilidade_pretendida: pede,
      tipo_imovel_preferido: inv.tipo_imovel_preferido, regioes_preferidas: regs, score, reasons, campos_em_falta: camposEmFalta,
    })
  }
  const ordem = (c) => (c in ORDEM_CLASSE ? ORDEM_CLASSE[c] : 4)
  top.sort((a, b) => ordem(a.classificacao) - ordem(b.classificacao) || b.score - a.score)
  return { imovel_id: im?.id, regiao, roi_negocio: roiNegocio || null, total: top.length, excluidos_rentabilidade: excluidosRentabilidade, top }
}
