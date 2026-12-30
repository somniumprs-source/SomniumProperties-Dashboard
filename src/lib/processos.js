// Processos da empresa (PRC), pela ordem dos separadores do Dashboard.
// `kpis` = métricas e metas dos documentos PRC-4 a PRC-7 (v1.0, em elaboração)
// que o CRM ainda não mede; `validar` = meta marcada «proposta a validar» no
// documento. PRC-1, PRC-2 e PRC-3 têm vista própria com dados reais.
export const PROCESSOS = [
  { key: 'prc1', codigo: 'PRC-1', curto: 'Aquisição',      nome: 'Aquisição de Imóveis' },
  { key: 'prc2', codigo: 'PRC-2', curto: 'Consultores',    nome: 'Captação de Consultores Parceiros' },
  { key: 'prc3', codigo: 'PRC-3', curto: 'Investidores',   nome: 'Captação de Investidores' },
  { key: 'prc4', codigo: 'PRC-4', curto: 'Estruturação',   nome: 'Estruturação do Negócio', kpis: [
    { nome: 'Dias do CPCV à decisão de destino', meta: 'até 5 dias úteis' },
    { nome: 'Dias da Close Call ao contrato assinado', meta: 'até 15 dias', validar: true },
    { nome: 'Dias da assinatura ao capital recebido', meta: 'até 5 dias', validar: true },
    { nome: 'Cedências fechadas dentro da janela do CPCV', meta: '100%' },
    { nome: 'Minutas assinadas sem parecer jurídico', meta: '0' },
  ] },
  { key: 'prc5', codigo: 'PRC-5', curto: 'Obra',           nome: 'Obra e Reabilitação', kpis: [
    { nome: 'Obras adjudicadas com 3 propostas', meta: '100%' },
    { nome: 'Obras adjudicadas com IVA validado por escrito', meta: '100%' },
    { nome: 'Desvio de custo final face ao orçamento', meta: 'até 10%' },
    { nome: 'Desvio de prazo final face ao cronograma', meta: 'até 2 semanas', validar: true },
    { nome: 'Relatórios semanais de custos feitos', meta: '100%' },
  ] },
  { key: 'prc6', codigo: 'PRC-6', curto: 'Venda e Fecho',  nome: 'Venda e Fecho', kpis: [
    { nome: 'Dias em mercado face ao prazo-alvo do plano', meta: 'dentro do prazo-alvo' },
    { nome: 'Preço de venda face ao VVR', meta: '95% ou mais', validar: true },
    { nome: 'Dias da escritura à distribuição', meta: 'até 30 dias', validar: true },
    { nome: 'Fechos com ficha de lições aprendidas', meta: '100%' },
  ] },
  { key: 'prc7', codigo: 'PRC-7', curto: 'Gestão Interna', nome: 'Gestão Interna', kpis: [
    { nome: 'Colaboradores com formação RGPD na 1.ª semana', meta: '100%' },
    { nome: 'Reclamações registadas em 24 horas', meta: '100%' },
    { nome: 'Reclamações resolvidas dentro do prazo', meta: '100%' },
  ] },
]
