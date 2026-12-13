// Lucro real da Somnium: faturação real (tranches confirmadas) menos o imposto
// único da empresa, IRC 19% + derrama de Gaia 1,25% (calcEngine, regra fixada a
// 27/11/2026). Um só sítio para o quadro do projeto e para os cartões da página
// Projetos (por modelo de negócio e geral).
export const TAXA_IMPOSTO_SOMNIUM = 20.25

const round2 = x => Math.round((x + Number.EPSILON) * 100) / 100

// Prejuízo não paga imposto: só se desconta sobre valores positivos.
export function aposImpostos(bruto) {
  const v = Number(bruto) || 0
  return v > 0 ? round2(v * (1 - TAXA_IMPOSTO_SOMNIUM / 100)) : round2(v)
}
