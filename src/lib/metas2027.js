// Metas de 2027 do PRC-1 – Aquisição de Imóveis (v1.5, secção 6) e plano
// trimestral por cidade aprovado a 18/12/2026. A 18/12/2026 Coimbra passou de 3
// para 4 Flips: 12 negócios no total (Porto 5 cedências; Coimbra 3 + 4 Flips). Um negócio conta na data em que o
// cartão passa para Wholesaling, CAEP ou Fix and Flip. Fonte única destas metas:
// o separador «Visão geral» do Dashboard lê só daqui.
export const ANO_OBJETIVOS = 2027

export const CIDADES = ['Porto', 'Coimbra']
// Região do CRM correspondente a cada cidade.
export const REGIAO_CIDADE = { Porto: 'AMP', Coimbra: 'Coimbra' }

// Volumes anuais do funil necessário para a meta base.
export const METAS_ANUAIS = {
  Porto:   { recebC: 315, recebP: 0,   qualC: 126, qualP: 0,  visitas: 67, estudos: 60, propostas: 52, aceites: 8 },
  // Coimbra: volumes de 6 negócios × 7/6, arredondados para cima.
  Coimbra: { recebC: 245, recebP: 269, qualC: 98,  qualP: 54, visitas: 73, estudos: 66, propostas: 54, aceites: 11 },
}

// Cedências por trimestre. Os Flips não se dividem por trimestre: têm marcos com
// data limite (decisão de 22/12/2026), para serem vendidos ainda em 2027 —
// 1 assinado até ao fim de fevereiro e os restantes 3 até ao fim de agosto.
export const PLANO_CEDENCIAS = { Porto: [0, 1, 2, 2], Coimbra: [0, 1, 1, 1] }
// Marcos dos Flips novos: n Flips a mais até ao dia/mês indicado (acumulam).
export const MARCOS_FLIPS = { Porto: [], Coimbra: [{ mes: 2, dia: 28, n: 1 }, { mes: 8, dia: 31, n: 3 }] }
export const NEGOCIOS_ANO = { Porto: { ced: 5, flip: 0 }, Coimbra: { ced: 3, flip: 4 } }

// Os volumes crescem com a rede: 20%, 25%, 27% e 28% do ano em cada trimestre.
export const PESO_TRIMESTRE = [0.20, 0.25, 0.27, 0.28]

// Rede de consultores (OKR-2): ativos no fim de cada trimestre.
export const CONSULTORES = { Porto: [6, 9, 11, 12], Coimbra: [4, 6, 7, 8] }
export const CHAMADAS_SEMANA = { Porto: 6, Coimbra: 4 }
export const IMOVEIS_POR_CONSULTOR_SEMANA = 0.5

// Conversões entre fases.
export const CONVERSAO = {
  qualConsultores: 0.40, qualPortais: 0.20, visita: 0.50, estudo: 0.90,
  propostaConsultores: 0.75, propostaPortais: 0.75,
  aceite: { Porto: 0.15, Coimbra: 0.20 },
  negocio: { Porto: 0.65, Coimbra: 0.67 },
}
export const OFF_MARKET_MIN = 0.30
// PRC-1 v1.5: primeiro contacto em 24 horas e primeira visita em 48 horas desde a
// entrada no CRM; proposta e aceite em dias úteis. Cumprir em pelo menos 70% dos imóveis.
export const PRAZOS = { contactoHoras: 24, visitaHoras: 48, proposta: 5, aceite: 7, cumprimento: 0.70 }
export const ROI_MIN = { total: 25, anualizado: 35 }

// PRC-3 v1.6: investidores a fechar (capital confirmado) por trimestre; 12 no ano.
export const INVESTIDORES_TRIMESTRE = [1, 3, 4, 4]
export const INVESTIDORES_ANO = { ced: 8, flip: 4 }

// Lucro Líquido da Somnium Properties em 2027 (decisão de 18/12/2026): depois de
// IRC e derrama de Gaia (20,25%). Cada cedência vale 5 000 € e cada Flip 20 000 €;
// os dois Flips já em obra (T2 Sub-Cave Lages e M2 + Café Pé de Cão, ambos em
// Coimbra) contam 20 000 € cada. Objetivo: Porto 25 000 €, Coimbra 135 000 €.
export const TAXA_IMPOSTO = 0.2025
export const LUCRO_POR_NEGOCIO = { ced: 5000, flip: 20000 }
export const LUCRO_EM_ANDAMENTO = { Porto: 0, Coimbra: 40000 }
export const objetivoLucro = c => NEGOCIOS_ANO[c].ced * LUCRO_POR_NEGOCIO.ced + NEGOCIOS_ANO[c].flip * LUCRO_POR_NEGOCIO.flip + LUCRO_EM_ANDAMENTO[c]
// Lucro médio de um negócio novo do plano, para saber quanto devia estar garantido a cada data.
export const lucroMedioNegocio = c => (objetivoLucro(c) - LUCRO_EM_ANDAMENTO[c]) / (NEGOCIOS_ANO[c].ced + NEGOCIOS_ANO[c].flip)
