// Lista fechada do PRC-1 v1.4 (regra 9, SOP-1.4): um só motivo por imóvel,
// para o indicador «Motivos de saída» ser comparável. Notas livres podem
// seguir o motivo, separadas por «; ».
export const MOTIVOS_NAO_INTERESSA_PADRAO = [
  'Já vendido ou indisponível',
  'Sem resposta do proprietário ou do consultor',
  'Sem equity: o preço não deixa margem',
  'Proprietário sem motivação para vender',
  'Zona ou produto final sem procura',
  'Obra inviável, por custo ou risco técnico',
  'Problemas legais ou documentais',
  'Fora dos critérios da Somnium Properties',
  'Sem comprador ou investidor para o negócio',
]

// Motivo principal (o primeiro da lista fechada) de um texto «motivo; notas».
export const motivoPrincipal = texto => {
  const set = new Set(MOTIVOS_NAO_INTERESSA_PADRAO)
  return String(texto || '').split(/;\s*/).map(s => s.trim()).find(p => set.has(p)) || null
}
