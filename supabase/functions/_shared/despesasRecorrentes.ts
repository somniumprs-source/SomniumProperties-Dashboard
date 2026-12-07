/**
 * Auto-registo de despesas recorrentes (subscrições).
 *
 * Modelo = despesa com timing 'Mensalmente' ou 'Anual'. Cada mês vencido gera
 * um lançamento 'Registado' (id auto-<modelo>-AAAA-MM) ligado ao modelo por
 * subscricao_id, com meses_referencia = [AAAA-MM].
 *
 * Preenche os meses em falta desde o último lançamento do modelo (ou desde a
 * data de início, se ainda não tiver nenhum) até hoje. Salta meses já cobertos
 * por outro lançamento do mesmo modelo (ex.: uma fatura de Set+Out) e modelos
 * pausados (subscricao_ativa = false).
 */
import pool from "../_shared/pg.ts";
import { camposMoeda } from "./cambio.ts";

export function parseMeses(v: unknown): string[] {
  if (!v) return [];
  if (Array.isArray(v)) return v.filter((m) => /^\d{4}-\d{2}$/.test(String(m))).map(String);
  try { return parseMeses(JSON.parse(String(v))); } catch { return []; }
}

// Meses a que uma despesa respeita: meses_referencia, ou o mês da data.
export function mesesDaDespesa(d: any): string[] {
  const m = parseMeses(d.meses_referencia ?? d.mesesReferencia);
  if (m.length) return m;
  return d.data ? [String(d.data).slice(0, 7)] : [];
}

const mesKey = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}`;

export async function registarDespesasMensais(): Promise<number> {
  try {
    const { rows: subs } = await pool.query(
      "SELECT * FROM despesas WHERE timing IN ('Mensalmente', 'Anual') AND COALESCE(subscricao_ativa, TRUE) AND data IS NOT NULL",
    );
    if (!subs.length) return 0;
    const { rows: lanc } = await pool.query(
      "SELECT subscricao_id, data, meses_referencia FROM despesas WHERE subscricao_id = ANY($1)",
      [subs.map((s: any) => s.id)],
    );
    const cobertos = new Map<string, Set<string>>();
    for (const l of lanc) {
      const set = cobertos.get(l.subscricao_id) ?? new Set<string>();
      for (const m of mesesDaDespesa(l)) set.add(m);
      cobertos.set(l.subscricao_id, set);
    }

    const hoje = new Date();
    const hojeStr = hoje.toISOString().slice(0, 10);
    const rows: any[] = [];
    for (const sub of subs) {
      const ini = new Date(String(sub.data).slice(0, 10) + "T00:00:00Z");
      if (isNaN(ini.getTime())) continue;
      const dia = ini.getUTCDate();
      const feitos = cobertos.get(sub.id) ?? new Set<string>();
      // Começa no mês a seguir ao último lançamento (não recria meses antigos).
      const ultimo = [...feitos].sort().pop();
      let y = ini.getUTCFullYear(), m = ini.getUTCMonth() + 1;
      if (ultimo) { y = +ultimo.slice(0, 4); m = +ultimo.slice(5, 7) + 1; if (m > 12) { m = 1; y++; } }
      const anual = sub.timing === "Anual";
      const valor = anual ? Number(sub.custo_anual) || 0 : Number(sub.custo_mensal) || 0;
      if (valor <= 0) continue;
      for (let guard = 0; guard < 36; guard++) {
        const mk = mesKey(y, m);
        const ultimoDia = new Date(Date.UTC(y, m, 0)).getUTCDate();
        const dataMov = `${mk}-${String(Math.min(dia, ultimoDia)).padStart(2, "0")}`;
        if (dataMov > hojeStr) break;
        const devido = !anual || m === ini.getUTCMonth() + 1;
        if (devido && dataMov >= String(sub.data).slice(0, 10) && !feitos.has(mk)) {
          rows.push({
            id: `auto-${sub.id}-${mk}`, movimento: sub.movimento, categoria: sub.categoria, data: dataMov,
            valor, notas: anual ? "Subscrição anual" : "Subscrição mensal", sub: sub.id, meses: JSON.stringify([mk]),
            regiao: sub.regiao, rateio: sub.rateio,
            moeda: "EUR", valor_moeda: null, cambio: null, cambio_data: null, fornecedor: sub.fornecedor || null,
            _estrangeira: sub.moeda && sub.moeda !== "EUR" && Number(sub.valor_moeda) > 0 ? { moeda: sub.moeda, valor: Number(sub.valor_moeda) } : null,
          });
        }
        m++; if (m > 12) { m = 1; y++; }
      }
    }
    if (!rows.length) return 0;

    // Subscrições em moeda estrangeira: converter ao câmbio do dia de cada pagamento.
    for (const r of rows) {
      if (!r._estrangeira) continue;
      try {
        const m = await camposMoeda(r._estrangeira.moeda, r._estrangeira.valor, r.data);
        Object.assign(r, { valor: m.custo_mensal, moeda: m.moeda, valor_moeda: m.valor_moeda, cambio: m.cambio, cambio_data: m.cambio_data });
      } catch (e) { console.error("[despesas] câmbio:", (e as Error).message); }
    }

    const cols = 15;
    const placeholders = rows.map((_, i) => {
      const o = i * cols;
      return `($${o + 1}, $${o + 2}, $${o + 3}, $${o + 4}, $${o + 5}, 0, 'Registado', $${o + 6}, $${o + 7}, $${o + 8}, $${o + 9}, $${o + 10}, $${o + 11}, $${o + 12}, $${o + 13}, $${o + 14}, $${o + 15}, NOW(), NOW())`;
    }).join(", ");
    const params = rows.flatMap((r) => [r.id, r.movimento, r.categoria, r.data, r.valor, r.notas, r.sub, r.meses, r.regiao, r.rateio, r.moeda, r.valor_moeda, r.cambio, r.cambio_data, r.fornecedor]);
    const { rowCount } = await pool.query(
      `INSERT INTO despesas (id, movimento, categoria, data, custo_mensal, custo_anual, timing, notas, subscricao_id, meses_referencia, regiao, rateio, moeda, valor_moeda, cambio, cambio_data, fornecedor, created_at, updated_at)
           VALUES ${placeholders}
           ON CONFLICT (id) DO NOTHING`,
      params,
    );
    if ((rowCount ?? 0) > 0) console.log(`[despesas] ${rowCount} lançamento(s) de subscrição criado(s)`);
    return rowCount ?? 0;
  } catch (e) {
    console.error("[despesas] Erro auto-registo:", (e as Error).message);
    return 0;
  }
}
