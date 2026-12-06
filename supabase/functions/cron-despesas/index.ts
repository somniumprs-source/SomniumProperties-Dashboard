import pool from "../_shared/pg.ts";
import { registarDespesasMensais } from "../_shared/despesasRecorrentes.ts";
import { sendGmail } from "../_shared/gmailSend.ts";

const LEMBRETE_PARA = "alexandremendes1007@gmail.com";

// Lembrete mensal: dia 29 às 9h de Lisboa (em Fevereiro, no último dia do mês).
async function lembreteFaturas(ano: number, mes: number) {
  const mm = `${ano}-${String(mes).padStart(2, "0")}`;
  const { rows } = await pool.query(
    `SELECT movimento, data, COALESCE(NULLIF(custo_mensal, 0), custo_anual, 0) AS valor,
            (documentos IS NOT NULL AND documentos::text NOT IN ('', '[]', 'null')) AS tem_fatura
       FROM despesas
      WHERE timing IN ('Único', 'Registado') AND negocio_id IS NULL
        AND to_char(data::date, 'YYYY-MM') = $1 AND enviada_contabilidade_em IS NULL
      ORDER BY data`, [mm]);
  const eur = (v: number) => Number(v).toLocaleString("pt-PT", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
  const esc = (t: string) => String(t ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));
  const linhas = rows.map((r: any) =>
    `<tr><td style="padding:4px 10px">${esc(String(r.data).slice(0, 10))}</td><td style="padding:4px 10px">${esc(r.movimento)}</td><td style="padding:4px 10px;text-align:right">${eur(r.valor)}</td><td style="padding:4px 10px;color:${r.tem_fatura ? "#15803d" : "#b91c1c"}">${r.tem_fatura ? "Fatura anexada" : "Fatura em falta"}</td></tr>`).join("");
  const semFatura = rows.filter((r: any) => !r.tem_fatura).length;
  const html = `<p>Bom dia,</p><p>Lembrete: enviar as faturas de <b>${mm}</b> para a contabilidade.</p>` +
    (rows.length
      ? `<p>${rows.length} despesa(s) ainda por enviar, ${semFatura} sem fatura anexada:</p><table style="border-collapse:collapse;font-size:14px">${linhas}</table>`
      : `<p>Não há despesas deste mês por enviar no CRM.</p>`) +
    `<p>Depois de enviar, marca-as em Financeiro › Despesas, coluna "Enviado contabilidade".</p>`;
  await sendGmail({ to: LEMBRETE_PARA, subject: `Enviar faturas de ${mm} para a contabilidade`, html, text: undefined, replyTo: undefined });
  return rows.length;
}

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
  const ano = new Date().getFullYear();
  const ultimoDia = new Date(Date.UTC(ano, t.month, 0)).getUTCDate();
  const diaLembrete = Math.min(29, ultimoDia);
  if ((t.day === diaLembrete && t.hour === 9) || url.searchParams.get("lembrete") === "1") {
    try {
      const n = await lembreteFaturas(ano, t.month);
      return Response.json({ ok: true, ran: true, lembrete: true, despesas: n, fn: "cron-despesas" });
    } catch (e) {
      console.error("[cron-despesas] lembrete:", (e as Error).message);
      return Response.json({ ok: false, error: (e as Error).message }, { status: 500 });
    }
  }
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
