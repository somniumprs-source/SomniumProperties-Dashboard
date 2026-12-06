/**
 * Cálculos financeiros partilhados — fonte única para burn rate e despesas
 * anuais da empresa, usados em vários endpoints de KPIs/dashboard.
 *
 * Antes desta função existiam ~11 implementações inline ligeiramente
 * diferentes; uma delas (em /api/kpis/financeiro) somava o termo anual/12
 * duas vezes por engano, inflacionando o Burn Rate mostrado no Dashboard e
 * o alerta de "Runway crítico".
 *
 * Despesas de obra (negocioId preenchido) já estão contabilizadas no
 * lucro/custo do negócio a que pertencem — nunca devem entrar nos totais
 * "gerais da empresa" calculados aqui, senão o mesmo custo conta a dobrar.
 */

// Filtra despesas de obra/projecto fora do universo "despesas da empresa".
export function despesasDaEmpresa(despesas: any[]) {
  return (despesas || []).filter((d) => !d.negocioId);
}

// Burn rate mensal = soma simples das despesas mensais + (despesas anuais / 12),
// uma vez só, só despesas gerais da empresa.
export function calcBurnRateMensal(despesas: any[]) {
  // Subscrições pausadas deixam de contar no burn rate.
  const gerais = despesasDaEmpresa(despesas).filter((d) => d.subscricaoAtiva !== false);
  const mensal = gerais.filter((d) => d.timing === "Mensalmente").reduce((s, d) => s + (d.custoMensal || 0), 0);
  const anualComoMensal = gerais.filter((d) => d.timing === "Anual").reduce((s, d) => s + (d.custoAnual || 0) / 12, 0);
  return Math.round((mensal + anualComoMensal) * 100) / 100;
}

// Total anual = burn rate mensal × 12 + despesas "Única vez" do ano corrente,
// só despesas gerais da empresa.
export function calcDespesasAnuaisTotal(despesas: any[], { anoCorrente }: { anoCorrente?: number } = {}) {
  const gerais = despesasDaEmpresa(despesas);
  const burnAnual = calcBurnRateMensal(despesas) * 12;
  const unicaVez = gerais
    .filter((d) => d.timing === "Único" && (!anoCorrente || (d.data || "").slice(0, 4) === String(anoCorrente)))
    .reduce((s, d) => s + (d.custoMensal || d.custoAnual || 0), 0);
  return Math.round((burnAnual + unicaVez) * 100) / 100;
}

// Total de despesas do ano sem contar subscrições a dobrar:
// pagamentos registados (Único + Registado, repartidos pelos meses de
// referência) + meses das subscrições activas ainda sem lançamento até Dezembro.
// Os modelos (Mensalmente/Anual) só entram pela parte ainda não lançada.
export function calcTotalAnoSemDuplicar(despesas: any[], ano: number) {
  const gerais = despesasDaEmpresa(despesas)
  const meses = (d: any): string[] => {
    let m: any = d.mesesReferencia ?? d.meses_referencia
    if (typeof m === 'string') { try { m = JSON.parse(m) } catch { m = null } }
    if (Array.isArray(m) && m.length) return m.map(String)
    return d.data ? [String(d.data).slice(0, 7)] : []
  }
  const Y = String(ano)
  let total = 0
  const cobertos = new Map<string, Set<string>>()
  for (const d of gerais) {
    if (d.timing !== 'Único' && d.timing !== 'Registado') continue
    const ms = meses(d)
    if (!ms.length) continue
    total += (d.custoMensal || d.custoAnual || 0) * ms.filter((m) => m.startsWith(Y)).length / ms.length
    if (d.subscricaoId) {
      const set = cobertos.get(d.subscricaoId) ?? new Set<string>()
      for (const m of ms) set.add(m)
      cobertos.set(d.subscricaoId, set)
    }
  }
  for (const t of gerais) {
    if ((t.timing !== 'Mensalmente' && t.timing !== 'Anual') || t.subscricaoAtiva === false || !t.data) continue
    const inicio = String(t.data).slice(0, 7)
    const set = cobertos.get(t.id) ?? new Set<string>()
    for (let i = 1; i <= 12; i++) {
      const m = `${Y}-${String(i).padStart(2, '0')}`
      if (m < inicio || set.has(m)) continue
      if (t.timing === 'Mensalmente') total += t.custoMensal || 0
      else if (m.slice(5, 7) === String(t.data).slice(5, 7)) total += t.custoAnual || 0
    }
  }
  return Math.round(total * 100) / 100
}
