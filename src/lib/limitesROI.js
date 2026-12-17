// Limites de cor do ROI (PRC-1 v1.4, regra 4, revisto a 17/12/2026).
// Retorno total: verde acima de 25%, âmbar entre 20% e 25%, vermelho abaixo de 20%.
// Retorno anualizado: verde acima de 35%, âmbar entre 30% e 35%, vermelho abaixo de 30%.
export const LIMITES_ROI = {
  total: { minimo: 20, verde: 25 },
  anualizado: { minimo: 30, verde: 35 },
}

export function tomROI(valor, tipo = 'total') {
  const { minimo, verde } = LIMITES_ROI[tipo]
  const v = Number(valor) || 0
  if (v > verde) return 'success'
  if (v >= minimo) return 'warning'
  return 'danger'
}

export const TEXTO_TOM = { success: 'text-success', warning: 'text-warning', danger: 'text-danger' }
export const BARRA_TOM = { success: 'bg-success', warning: 'bg-warning', danger: 'bg-danger' }
export const FUNDO_TOM = { success: '#22c55e15', warning: '#f59e0b15', danger: '#ef444415' }
export const textoROI = (valor, tipo) => TEXTO_TOM[tomROI(valor, tipo)]
