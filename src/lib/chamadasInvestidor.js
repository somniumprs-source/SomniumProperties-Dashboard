// Labels das chamadas gravadas com investidores (SOP 23 v3.1). Espelho dos valores
// aceites em src/db/chamadasInvestidor.js (e no gémeo Deno).

export const TIPO_CHAMADA_INV_LABEL = { cold_call: 'Cold call com discovery', follow_up: 'Recontacto', oportunidade: 'Chamada de oportunidade', close_call: 'Close Call', discovery: 'Discovery Call (histórico)' }
// Tipos que se escolhem hoje: a discovery separada deixou de existir (v3.1).
export const TIPOS_CHAMADA_INV_ATUAIS = ['cold_call', 'follow_up', 'oportunidade', 'close_call']
export const RESULTADO_INV_LABEL = { atendeu: 'Atendeu', nao_atendeu: 'Não atendeu', recusou: 'Recusou', numero_errado: 'Número errado' }
export const PROXIMO_PASSO_INV_LABEL = {
  entrevista_marcada: 'Close Call marcada ou Aguardar Oportunidades',
  follow_up_agendado: 'Follow Up com dia e hora',
  enviar_forms: 'Chamada remarcada',
  sem_interesse: 'Sem interesse (Descartado)',
  nao_elegivel: 'Descartado por outro motivo',
}
export const TEMPERATURA_INV_LABEL = { quente: 'Quente (30 dias)', intermedio: 'Intermédio (60 dias)', frio: 'Frio (90 dias)' }

export const PASSOS_INV_LABEL = {
  decisor_presente: 'Decisor presente',
  apresentacao: 'Apresentação do negócio',
  plano_venda: 'Plano Estratégico de Venda',
  capital_confirmado: 'Capital confirmado',
  abertura: 'Abertura',
  perfil: 'Bloco 3: Perfil e via',
  capital: 'Bloco 1: Capital',
  retorno: 'Retorno esperado e risco',
  alinhamento: 'Alinhamento estratégico',
  compromisso: 'Disponibilidade e timing',
  objeccoes: 'Gestão de objecções',
  fecho: 'Próximo passo com dia e hora',
  retoma: 'Retoma de contexto',
  valor: 'Valor novo',
  actualizacao: 'Actualização da situação',
  dados_em_falta: 'Recolha de dados em falta',
  // SOP 23 v2.1 (gravações antigas)
  gravacao: 'Permissão para gravar',
  experiencia: 'Experiência',
  montante: 'Montante',
  disponibilidade: 'Disponibilidade do capital',
  decisor: 'Decisor apurado',
  sem_retornos: 'Sem oportunidades nem retornos',
  qualifica_falta: 'Qualifica só o que faltava',
  objetivo: 'Bloco 1: Objetivo',
  porque: 'Bloco 2: Porquê e urgência',
  dor: 'Bloco 3: Desafios (a dor)',
  bifurcacao: 'Bifurcação',
  criterios_ativa: 'Critérios de compra (ativa)',
  confirmacao: 'Confirmar antes de terminar',
  regra_70_30: 'Regra 70/30',
  // SOP 23 v3.1
  objetivo_dor: 'Bloco 2: Objetivo, urgência e dor',
  expectativa: 'Bloco 4: Rentabilidade pretendida',
  recapitulacao: 'Bloco 5: Recapitulação',
  teste_compromisso: 'Bloco 6: Teste de compromisso',
  sem_numeros: 'Sem números antes da Close Call',
  angulo_novo: 'Razão nova',
  so_o_que_falta: 'Só os blocos que faltam',
  capital_preso: 'Ramo capital preso',
  aviso: 'Aviso do negócio sem números',
  close_call_marcada: 'Close Call marcada na mesma chamada',
  decisor_nda: 'Decisor presente e NDA',
  brevidade: 'Brevidade (2 a 5 min)',
}

export const CRITERIOS_CLASSIFICACAO_LABEL = {
  capacidade_financeira: 'Capacidade financeira',
  experiencia: 'Experiência imobiliária',
  alinhamento: 'Alinhamento estratégico',
  credibilidade: 'Estabilidade e credibilidade',
  compromisso: 'Disponibilidade e compromisso',
}

// A conversão para classe A–D vive só em supabase/functions/_shared/classeInvestidor.js
// (scorecard da discovery, SOP 23). A pré-classificação de 5 critérios das cold
// calls é só indicativa e já não se converte em classe.

export function corNota(nota) {
  if (nota == null) return 'bg-surface-muted text-ink-muted'
  if (nota >= 75) return 'bg-success/15 text-success'
  if (nota >= 50) return 'bg-warning/15 text-warning'
  return 'bg-danger/15 text-danger'
}

export function corBarra(pct) {
  if (pct == null) return 'bg-line'
  if (pct >= 75) return 'bg-success'
  if (pct >= 50) return 'bg-warning'
  return 'bg-danger'
}
