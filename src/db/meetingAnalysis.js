/**
 * Análise de reuniões com investidores pelo SOP 23 v3.1 (mesmo guião e scorecard
 * das calls gravadas; a classe A–D é automática).
 * Extrai informação da transcrição + gera sugestões de melhoria.
 * A análise pelo Claude corre no Mac do worker (fila IA, plano Claude, sem API
 * paga): pedirAnaliseReuniao põe o prompt na fila e aplicarAnaliseReuniao grava
 * o resultado. analyzeReuniao (análise por padrões) fica para o PDF sem análise.
 *
 * Gémeo Deno em supabase/functions/_shared/meetingAnalysis.ts — o código é o
 * mesmo, só mudam os imports. Portar qualquer alteração para os dois.
 */
import pool from './pg.js'
import { enfileirarIA, jsonDaResposta, compactarTranscricao } from './filaIA.js'
import { pedirExtracao } from './autopreenchimento.js'
import { buildPrompt } from './chamadasInvestidor.js'
import { classificarAutomaticamente } from './classificacaoInvestidor.js'

/**
 * Analisa uma reunião e retorna:
 * - dados extraídos para preencher a ficha do investidor
 * - sugestões de melhoria para a reunião
 * - resumo executivo
 */
export async function analyzeReuniao(reuniaoId) {
  const { rows: [reuniao] } = await pool.query('SELECT * FROM reunioes WHERE id = $1', [reuniaoId])
  if (!reuniao) throw new Error('Reunião não encontrada')

  return analyzeWithPatterns(reuniao, reuniao.transcricao || '', reuniao.resumo || '')
}

// Põe a análise da reunião na fila do Mac (investidor ou consultor).
export async function pedirAnaliseReuniao(reuniaoId) {
  const { rows: [reuniao] } = await pool.query('SELECT * FROM reunioes WHERE id = $1', [reuniaoId])
  if (!reuniao) throw new Error('Reunião não encontrada')
  const consultor = reuniao.entidade_tipo === 'consultores'
  let investidor = null
  if (!consultor && reuniao.entidade_tipo === 'investidores' && reuniao.entidade_id) {
    investidor = (await pool.query('SELECT * FROM investidores WHERE id = $1', [reuniao.entidade_id])).rows[0] || null
  }
  return enfileirarIA(pool, {
    tipo: consultor ? 'reuniao_consultor' : 'reuniao_investidor',
    ref_id: reuniaoId,
    prompt: consultor ? promptReuniaoConsultor(reuniao) : promptReuniaoInvestidor(reuniao, investidor),
  })
}

// Aplicador da fila IA: preenche a ficha e guarda a análise na reunião.
export async function aplicarAnaliseReuniao(pedido, texto) {
  const analise = jsonDaResposta(texto)
  return pedido.tipo === 'reuniao_consultor'
    ? autoFillConsultor(pedido.ref_id, analise)
    : autoFillInvestidor(pedido.ref_id, analise)
}

// Prompt da análise de reunião com investidor: o mesmo guião e scorecard do
// SOP 23 que as calls gravadas (buildPrompt de chamadasInvestidor), mais as
// chaves que o separador Reuniões e o PDF da reunião já mostram.
function promptReuniaoInvestidor(reuniao, investidor) {
  const transcricao = reuniao.transcricao || ''
  const base = buildPrompt('discovery', investidor || { nome: reuniao.titulo }, { reuniao: true })
  return `${base}

ACRESCENTA AO MESMO OBJECTO JSON estas chaves (usadas no separador Reuniões e no PDF da reunião):
  "tipo_contacto": "cold_call" | "recontacto" | "oportunidade" | "apresentacao" | "outro",
  "resumo_executivo": "2-3 frases sobre a reunião",
  "pontos_chave": ["pontos importantes ditos pelo investidor"],
  "proximos_passos": ["próximo passo com data, segundo o SOP 23"],
  "sugestoes_melhoria": ["o que fazer melhor face ao SOP 23, em frases concretas"],
  "classificacao_sugerida": "A" | "B" | "C" | "D" | null (só se os 6 critérios do scorecard puderem ser avaliados, pela conversão 11-12 A, 9-10 B, 7-8 C, 0-6 D),
  "notas_adicionais": "texto ou null",
  "investidor_dados": { "capital_min": número ou null, "capital_max": número ou null, "estrategia": [], "tipo_investidor": [], "experiencia_imobiliario": "texto ou null", "motivacao": "texto ou null", "objecoes": "texto ou null", "profissao": "texto ou null", "localizacao": "texto ou null" }
Não incluas "scorecard" de 5 critérios nem "probabilidade_investimento" (modelo antigo do SOP 4).

TÍTULO: ${reuniao.titulo || ''}
DATA: ${reuniao.data || ''}
${reuniao.resumo ? `RESUMO EXISTENTE: ${String(reuniao.resumo).slice(0, 2000)}\n` : ''}
--- TRANSCRIÇÃO ---
${compactarTranscricao(transcricao).slice(0, 120000)}`
}

/**
 * Análise por padrões de texto (fallback sem AI)
 */
function analyzeWithPatterns(reuniao, transcricao, resumo) {
  const text = (transcricao + ' ' + resumo).toLowerCase()

  // Extrair capital
  const capitalMatch = text.match(/(\d[\d.,]*)\s*(mil|k|euros?|€)/gi)
  let capital_min = null, capital_max = null
  if (capitalMatch) {
    const values = capitalMatch.map(m => {
      const num = parseFloat(m.replace(/[^\d.,]/g, '').replace(',', '.'))
      return m.toLowerCase().includes('mil') || m.toLowerCase().includes('k') ? num * 1000 : num
    }).filter(v => v > 1000 && v < 10000000).sort((a, b) => a - b)
    if (values.length >= 2) { capital_min = values[0]; capital_max = values[values.length - 1] }
    else if (values.length === 1) { capital_max = values[0] }
  }

  // Estratégias
  const estrategia = []
  if (/wholesal/i.test(text)) estrategia.push('Wholesaling')
  if (/fix\s*[&e]\s*flip/i.test(text)) estrategia.push('Fix and Flip')
  if (/caep/i.test(text)) estrategia.push('CAEP')
  if (/passivo|rendimento|renda/i.test(text)) estrategia.push('Capital Passivo')
  if (/media[çc][aã]o/i.test(text)) estrategia.push('Mediação Imobiliária')

  // Perfil de risco
  let perfil_risco = null
  if (/conservador|seguro|baixo risco|sem risco/i.test(text)) perfil_risco = 'Conservador'
  else if (/agressivo|alto retorno|risco elevado/i.test(text)) perfil_risco = 'Agressivo'
  else if (/moderado|equilibr/i.test(text)) perfil_risco = 'Moderado'

  // Tipo investidor
  const tipo_investidor = []
  if (/passivo/i.test(text)) tipo_investidor.push('Passivo')
  if (/ativo|quer participar|hands.on/i.test(text)) tipo_investidor.push('Ativo')
  if (/empresa|institucional|fundo/i.test(text)) tipo_investidor.push('Institucional')
  else tipo_investidor.push('Particular')

  // Sugestões de melhoria — análise estruturada
  const sugestoes = []
  if (!/(quanto|capital|dinheiro|valor|investir|montante)/i.test(text))
    sugestoes.push('Qualificação financeira: Na próxima reunião, abordar diretamente o capital disponível para investimento e o horizonte de retorno esperado.')
  if (!/(prazo|horizonte|quando|urgência|tempo)/i.test(text))
    sugestoes.push('Horizonte temporal: Definir se o investidor procura retorno a curto prazo (6-12 meses) ou está disponível para projetos de médio/longo prazo.')
  if (!/(risco|segur|garant)/i.test(text))
    sugestoes.push('Apetite ao risco: Explorar a tolerância ao risco — se prefere modelos com Plano B garantido (arrendamento) ou aceita operações com maior retorno e maior risco.')
  if (!/(experiência|já investiu|outros investimentos)/i.test(text))
    sugestoes.push('Experiência prévia: Questionar sobre investimentos anteriores em imobiliário ou noutras classes de ativos para calibrar a comunicação e as expectativas.')
  if (!/(próximo|follow|quando|marcar|agenda)/i.test(text))
    sugestoes.push('Compromisso de follow-up: Terminar sempre a reunião com data marcada para o próximo contacto e ação concreta atribuída a cada parte.')
  if (!/(obje[çc][ãa]|preocupa|receio|dúvida|mas )/i.test(text))
    sugestoes.push('Gestão de objeções: Identificar proativamente receios e preocupações do investidor — é o caminho mais rápido para fechar ou desqualificar.')
  if (!/(nda|contrato|formaliz|assin)/i.test(text))
    sugestoes.push('Formalização: Abordar a assinatura de NDA e formalização da relação na fase adequada para transmitir profissionalismo.')
  if (!/(concorr|compara|outr.*empresa|alternativ)/i.test(text))
    sugestoes.push('Posicionamento competitivo: Perguntar se está a avaliar outras oportunidades de investimento para entender a urgência e diferenciar a proposta Somnium.')
  if (sugestoes.length === 0)
    sugestoes.push('Reunião bem estruturada e abrangente. Recomendação: manter follow-up dentro de 48 horas com resumo escrito dos pontos acordados.')

  // Pontos-chave — limpar e filtrar
  const pontos_chave = []
  if (reuniao.keywords) {
    pontos_chave.push(...reuniao.keywords.split(',').map(k => k.trim()).filter(k => k.length > 2 && !k.startsWith('**')).slice(0, 6))
  }
  // Action items limpos
  const actionItems = (reuniao.action_items || '').split('\n')
    .filter(a => a.length > 5 && !a.startsWith('**'))
    .map(a => a.replace(/\(\d{2}:\d{2}\)/g, '').trim())
    .slice(0, 5)

  // Classificação mais inteligente
  let score = 30
  if (capital_max > 100000) score += 25
  else if (capital_max > 30000) score += 15
  if (estrategia.length > 0) score += 10
  if (perfil_risco) score += 5
  if (/(sim|interessado|quero|vamos|avanç)/i.test(text)) score += 15
  if (/(não|sem interesse|agora não|talvez)/i.test(text)) score -= 10
  score = Math.max(10, Math.min(95, score))

  const classificacao = score >= 70 ? 'A' : score >= 50 ? 'B' : score >= 30 ? 'C' : 'D'

  // Gerar scorecard por padrões
  const tipoInv = tipo_investidor.includes('Ativo') ? 'Ativo' : 'Passivo'
  const sc_c1 = capital_max >= 200000 ? 5 : capital_max >= 100000 ? 4 : capital_max >= 50000 ? 3 : capital_max > 0 ? 2 : 1
  const sc_c2 = /(já investiu|experiência|obras|gerido|remodelação)/i.test(text) ? 4
    : /(fundos|ações|depósitos)/i.test(text) ? 3 : /(primeira vez|nunca)/i.test(text) ? 1 : 2
  const sc_c3 = /(alinhado|aceito|modelo|parceria|longo prazo)/i.test(text) ? 4
    : /(dúvida|mas|condição|à minha maneira)/i.test(text) ? 2 : 3
  const sc_c4 = /(documento|BI|IBAN|coerente|origem)/i.test(text) ? 4
    : /(inconsist|recusa|litígio)/i.test(text) ? 2 : 3
  const sc_c5 = /(pronto|amanhã|imediato|reservado)/i.test(text) ? 5
    : /(60 dias|90 dias|talvez)/i.test(text) ? 2
    : /(30 dias|breve|próximo mês)/i.test(text) ? 4 : 3

  return {
    investidor_dados: {
      capital_min,
      capital_max,
      estrategia: estrategia.length > 0 ? estrategia : null,
      perfil_risco,
      tipo_investidor: tipo_investidor.length > 0 ? tipo_investidor : null,
      experiencia_imobiliario: null,
      motivacao: null,
      objecoes: null,
      profissao: null,
      localizacao: null,
    },
    resumo_executivo: resumo || `Reunião com ${reuniao.titulo} realizada a ${new Date(reuniao.data).toLocaleDateString('pt-PT')} com duração de ${reuniao.duracao_min} minutos.`,
    pontos_chave,
    proximos_passos: actionItems.length > 0 ? actionItems : ['Enviar follow-up por email dentro de 48 horas com resumo da reunião'],
    sugestoes_melhoria: sugestoes.slice(0, 5),
    classificacao_sugerida: classificacao,
    probabilidade_investimento: score,
    notas_adicionais: null,
    scorecard: {
      tipo_investidor: tipoInv,
      c1_score: sc_c1, c1_notas: `Capital detectado: ${capital_max ? '€' + capital_max.toLocaleString() : 'não mencionado'}`,
      c2_score: sc_c2, c2_notas: 'Avaliação por padrões de texto — validar manualmente',
      c3_score: sc_c3, c3_notas: 'Avaliação por padrões de texto — validar manualmente',
      c4_score: sc_c4, c4_notas: 'Avaliação por padrões de texto — validar manualmente',
      c5_score: sc_c5, c5_notas: 'Avaliação por padrões de texto — validar manualmente',
    },
  }
}

/**
 * Auto-preenche campos do investidor com dados extraídos da reunião
 */
async function autoFillInvestidor(reuniaoId, analise) {
  // analise é reatribuída com a classe calculada pela app
  // Buscar a reunião para saber o investidor
  const { rows: [reuniao] } = await pool.query('SELECT * FROM reunioes WHERE id = $1', [reuniaoId])
  if (!reuniao?.entidade_id || reuniao.entidade_tipo !== 'investidores') {
    return { ...analise, autoFilled: false, reason: 'Reunião não ligada a investidor' }
  }

  const { rows: [inv] } = await pool.query('SELECT * FROM investidores WHERE id = $1', [reuniao.entidade_id])
  if (!inv) return { ...analise, autoFilled: false, reason: 'Investidor não encontrado' }

  // A ficha é preenchida pela extração com prova (autopreenchimento: campo a
  // campo, com confiança e citação; nunca sobrescreve). A classe é automática
  // (SOP 23, 4.10; decisão de 17/11/2026): as notas desta reunião juntam-se às
  // dos contactos anteriores e, com os 6 critérios, a classe fica definida.
  try { await pedirExtracao(pool, `reuniao:${reuniaoId}`) } catch (e) { console.error('[meetingAnalysis] extração:', e.message) }
  const updates = {}
  let scorecardCreated = false
  if (analise?.scorecard_discovery && typeof analise.scorecard_discovery === 'object') {
    const data = String(reuniao.data || '').slice(0, 10)
    try {
      const r = await classificarAutomaticamente(pool, inv.id, analise.scorecard_discovery,
        { tipo: 'reuniao', id: reuniaoId, data, descricao: `Reunião de ${data}`, conduzidaPor: reuniao.organizador || null })
      scorecardCreated = !!r?.aplicado
      analise = { ...analise, classificacao_app: r?.classe || null, pontuacao_app: r?.total ?? null, criterios_em_falta: r?.em_falta || [] }
      if (r?.aplicado) analise.classificacao_sugerida = r.classe
    } catch (e) { console.error('[meetingAnalysis] classificação:', e.message) }
  }

  // Persistir análise completa na reunião (para cache e sistema de alertas)
  try {
    await pool.query(
      'UPDATE reunioes SET analise_completa = $1, analise_vista = false, updated_at = $2 WHERE id = $3',
      [JSON.stringify(analise), new Date().toISOString(), reuniaoId]
    )
  } catch (e) {
    console.warn('[meetingAnalysis] Erro ao persistir analise_completa (investidor):', e.message)
  }

  return {
    ...analise,
    autoFilled: true,
    scorecardCreated,
    fieldsUpdated: Object.keys(updates),
    investidor_id: inv.id,
    investidor_nome: inv.nome,
  }
}

/**
 * Análise focada em consultor imobiliário (parceiro Somnium).
 * Não usa scorecard 5C (esse é para investidores). Foca em qualidade de lead,
 * disponibilidade e alinhamento estratégico para parceria.
 */
function promptReuniaoConsultor(reuniao) {
  const transcricao = reuniao.transcricao || ''
  const resumo = reuniao.resumo || ''
  return `Analisa esta transcrição de uma reunião com um consultor imobiliário (potencial parceiro da Somnium Properties, empresa portuguesa de investimento imobiliário com operações em Coimbra e na Área Metropolitana do Porto).

TÍTULO: ${reuniao.titulo}
DATA: ${reuniao.data}
RESUMO FIREFLIES: ${resumo}

TRANSCRIÇÃO:
${transcricao.slice(0, 8000)}

Responde APENAS em JSON válido com esta estrutura:
{
  "consultor_dados": {
    "imobiliaria": null ou nome da imobiliária mencionada,
    "zonas": null ou texto com zonas de actuação (ex: "Coimbra, Lousã" ou "Porto, Vila Nova de Gaia"),
    "tipo_imoveis": null ou texto (ex: "T2/T3 urbano", "rústicos", "comercial"),
    "equipa_remax": null ou nome da equipa se mencionada,
    "imoveis_estimados_mes": null ou número aproximado de leads/imóveis por mês,
    "interesse_parceria": null ou "Alto" ou "Médio" ou "Baixo",
    "objecoes": null ou texto breve com receios/objeções
  },
  "resumo_executivo": "2-3 frases resumindo a reunião",
  "pontos_chave": ["ponto 1", "ponto 2", ...],
  "proximos_passos": ["passo 1", "passo 2", ...],
  "sugestoes_melhoria": [
    "sugestão concreta para melhorar a abordagem comercial ao consultor",
    "sugestão sobre técnica de qualificação ou comunicação"
  ],
  "qualidade_lead": "Alta" ou "Média" ou "Baixa",
  "classificacao_sugerida": "A" ou "B" ou "C" ou "D",
  "scorecard_consultor": {
    "qualidade_lead_score": 1 a 5 (volume e qualidade dos imóveis que consegue trazer),
    "qualidade_lead_notas": "justificação breve",
    "disponibilidade_score": 1 a 5 (timing decisão, frequência contacto, agenda livre),
    "disponibilidade_notas": "justificação breve",
    "alinhamento_score": 1 a 5 (aceita modelo Somnium, comissões, exclusividade),
    "alinhamento_notas": "justificação breve"
  },
  "notas_adicionais": "informação relevante adicional"
}`
}

/**
 * Auto-preenche campos do consultor com dados extraídos da reunião.
 * Espelha autoFillInvestidor mas para a tabela consultores.
 */
async function autoFillConsultor(reuniaoId, analise) {
  const { rows: [reuniao] } = await pool.query('SELECT * FROM reunioes WHERE id = $1', [reuniaoId])
  if (!reuniao) throw new Error('Reunião não encontrada')
  if (!reuniao.entidade_id || reuniao.entidade_tipo !== 'consultores') {
    return { autoFilled: false, reason: 'Reunião não ligada a consultor' }
  }

  const { rows: [cons] } = await pool.query('SELECT * FROM consultores WHERE id = $1', [reuniao.entidade_id])
  if (!cons) return { autoFilled: false, reason: 'Consultor não encontrado' }


  const updates = {}
  const dados = analise.consultor_dados || {}

  if (!cons.imobiliaria && dados.imobiliaria) updates.imobiliaria = dados.imobiliaria
  if (!cons.zonas && dados.zonas) updates.zonas = dados.zonas
  if (!cons.equipa_remax && dados.equipa_remax) updates.equipa_remax = dados.equipa_remax
  if (!cons.classificacao && analise.classificacao_sugerida) updates.classificacao = analise.classificacao_sugerida

  // O resumo da reunião fica na aba Reuniões (não se copia para notas).

  if (Object.keys(updates).length > 0) {
    const sets = Object.entries(updates).map(([k], i) => `${k} = $${i + 1}`)
    sets.push(`updated_at = $${Object.keys(updates).length + 1}`)
    const params = [...Object.values(updates), new Date().toISOString(), cons.id]
    await pool.query(
      `UPDATE consultores SET ${sets.join(', ')} WHERE id = $${params.length}`,
      params
    )
  }

  // Persistir análise completa na reunião (cache + alerta)
  try {
    await pool.query(
      'UPDATE reunioes SET analise_completa = $1, analise_vista = false, updated_at = $2 WHERE id = $3',
      [JSON.stringify(analise), new Date().toISOString(), reuniaoId]
    )
  } catch (e) {
    console.warn('[meetingAnalysis] Erro ao persistir analise_completa (consultor):', e.message)
  }

  return {
    ...analise,
    autoFilled: true,
    fieldsUpdated: Object.keys(updates),
    consultor_id: cons.id,
    consultor_nome: cons.nome,
  }
}
