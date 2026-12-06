import pool from "../_shared/pg.ts";
import { registarDespesasMensais } from "../_shared/despesasRecorrentes.ts";

const INTERNAL_API_KEY = Deno.env.get("INTERNAL_API_KEY") || "";

function lisbon() {
  const f = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Lisbon",
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    hour12: false,
  }).formatToParts(new Date());
  const get = (t: string) => f.find((p) => p.type === t)?.value || "";
  return {
    weekday: get("weekday"),
    day: parseInt(get("day")),
    month: parseInt(get("month")),
    hour: parseInt(get("hour")),
  };
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (req.method === "GET" && url.searchParams.get("health") === "1") {
    return Response.json({ ok: true, fn: "cron-despesas" });
  }
  if (INTERNAL_API_KEY && req.headers.get("x-api-key") !== INTERNAL_API_KEY) {
    return new Response("forbidden", { status: 403 });
  }

  // Janela diaria Lisboa 06h. So corria no dia 1 as 00h, e como so lanca
  // subscricoes cujo dia de pagamento ja passou, quase nada era lancado
  // (parou em Setembro 2026). registarDespesasMensais preenche meses em falta
  // e deduplica (ON CONFLICT + meses ja cobertos).
  const t = lisbon();
  if (url.searchParams.get("force") !== "1" && t.hour !== 6) {
    return Response.json({ ok: true, ran: false, reason: "fora da janela", fn: "cron-despesas" });
  }

  const lockKey = 90008;
  const { rows } = await pool.query("SELECT pg_try_advisory_lock($1) AS got", [lockKey]);
  if (!rows[0]?.got) return Response.json({ ok: true, ran: false, reason: "lock ocupado" });
  try {
    const criados = await registarDespesasMensais();
    return Response.json({ ok: true, ran: true, criados, fn: "cron-despesas" });
  } catch (e) {
    console.error("[cron-despesas]", (e as Error).message);
    return Response.json({ ok: false, error: (e as Error).message }, { status: 500 });
  } finally {
    await pool.query("SELECT pg_advisory_unlock($1)", [lockKey]);
  }
});
