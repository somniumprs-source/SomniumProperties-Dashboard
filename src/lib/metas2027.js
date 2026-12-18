// Metas de 2027 do PRC-1 – Aquisição de Imóveis (v1.4, secção 6) e plano
// trimestral por cidade aprovado a 18/12/2026. Um negócio conta na data em que o
// cartão passa para Wholesaling, CAEP ou Fix and Flip. Fonte única destas metas:
// o separador «Objetivos 2027» do Dashboard lê só daqui.
export const ANO_OBJETIVOS = 2027

export const CIDADES = ['Porto', 'Coimbra']
// Região do CRM correspondente a cada cidade.
export const REGIAO_CIDADE = { Porto: 'AMP', Coimbra: 'Coimbra' }

// Volumes anuais do funil necessário para a meta base.
export const METAS_ANUAIS = {
  Porto:   { recebC: 315, recebP: 0,   qualC: 126, qualP: 0,  visitas: 67, estudos: 60, propostas: 52, aceites: 8 },
  Coimbra: { recebC: 210, recebP: 230, qualC: 84,  qualP: 46, visitas: 62, estudos: 56, propostas: 46, aceites: 9 },
}

// Negócios novos por trimestre (meta base) e divisão por modelo.
export const PLANO_NEGOCIOS = { Porto: [0, 1, 2, 2], Coimbra: [1, 2, 1, 2] }
export const NEGOCIOS_ANO = { Porto: { ced: 5, flip: 0 }, Coimbra: { ced: 3, flip: 3 } }
export const META_AMBICIOSA = { Geral: '17 a 19', Porto: '10', Coimbra: '7 a 9' }
export const GATILHO = { data: '2027-06-30', consultores: 15 }

// Os volumes crescem com a rede: 20%, 25%, 27% e 28% do ano em cada trimestre.
export const PESO_TRIMESTRE = [0.20, 0.25, 0.27, 0.28]

// Rede de consultores (OKR-2): ativos no fim de cada trimestre.
export const CONSULTORES = { Porto: [6, 9, 11, 12], Coimbra: [4, 6, 7, 8] }
export const CHAMADAS_SEMANA = { Porto: 6, Coimbra: 4 }
export const IMOVEIS_POR_CONSULTOR_SEMANA = 0.5

// Conversões entre fases.
export const CONVERSAO = {
  qualConsultores: 0.40, qualPortais: 0.20, visita: 0.50, estudo: 0.90,
  propostaConsultores: 0.85, propostaPortais: 0.75,
  aceite: { Porto: 0.15, Coimbra: 0.20 },
  negocio: { Porto: 0.65, Coimbra: 0.67 },
}
export const OFF_MARKET_MIN = 0.30
export const PRAZOS = { contacto: 1, proposta: 10, aceite: 15, cumprimento: 0.90 }
export const ROI_MIN = { total: 20, anualizado: 30 }
