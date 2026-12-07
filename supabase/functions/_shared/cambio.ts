// Câmbio para EUR com as taxas de referência do BCE (API Frankfurter).
// Espelho: src/db/cambio.js (manter em sync).
// Datas sem taxa (fim de semana, feriado, futuro) usam a última taxa publicada.

export const MOEDAS = ["EUR", "USD", "GBP", "CHF", "BRL"];

const cache = new Map<string, { taxa: number; data: string }>();

export async function cambioParaEUR(moeda: string, data?: string | null): Promise<{ taxa: number; data: string }> {
  const m = String(moeda || "EUR").toUpperCase();
  const hoje = new Date().toISOString().slice(0, 10);
  const dia = data && /^\d{4}-\d{2}-\d{2}/.test(data) && data.slice(0, 10) <= hoje ? data.slice(0, 10) : "latest";
  if (m === "EUR") return { taxa: 1, data: dia === "latest" ? hoje : dia };
  if (!MOEDAS.includes(m)) throw new Error(`Moeda não suportada: ${m}`);
  const chave = `${m}|${dia}`;
  const c = cache.get(chave);
  if (c) return c;
  const r = await fetch(`https://api.frankfurter.dev/v1/${dia}?from=${m}&to=EUR`, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`Câmbio indisponível (HTTP ${r.status})`);
  const j = await r.json();
  const taxa = Number(j?.rates?.EUR);
  if (!(taxa > 0)) throw new Error("Câmbio indisponível");
  const out = { taxa, data: String(j.date) };
  cache.set(chave, out);
  return out;
}

// Campos de despesa para um valor numa moeda: EUR calculado ao câmbio do dia.
export async function camposMoeda(moeda: string, valor: number, data?: string | null) {
  const m = String(moeda || "EUR").toUpperCase();
  if (m === "EUR") return { moeda: "EUR", valor_moeda: null, cambio: null, cambio_data: null, custo_mensal: Math.round(valor * 100) / 100 };
  const { taxa, data: d } = await cambioParaEUR(m, data);
  return { moeda: m, valor_moeda: valor, cambio: taxa, cambio_data: d, custo_mensal: Math.round(valor * taxa * 100) / 100 };
}
