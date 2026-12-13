// @ts-nocheck
/**
 * Alertas diários do fecho contabilístico (corre de hora a hora, actua entre as 08h e as 11h de Lisboa, um email por dia).
 *
 *  - Dias 1-2: só alerta no CRM (página Alertas, calculado em tempo real).
 *  - Dia 3 e 4: email aos sócios com o que falta do mês anterior (prazo dia 5).
 *  - Depois do prazo: email diário enquanto houver meses em atraso.
 *  - Sempre que haja anexos por ler pela IA há mais de 24h: email (worker no Mac parado).
 *
 * Destinatários: secret ALERTAS_FINANCEIRO_EMAIL (separados por vírgula), fora do código.
 * No máximo um email por dia (tabela contabilidade_alertas_dia).
 */
import pool from "../_shared/pg.ts";
import { estadoContabilidade, PRAZO_DIA_CONTAB } from "../_shared/contabilidade.ts";
import { sendGmail } from "../_shared/gmailSend.ts";

const INTERNAL_API_KEY = Deno.env.get("INTERNAL_API_KEY") || "";
const DESTINOS = (Deno.env.get("ALERTAS_FINANCEIRO_EMAIL") || "").split(",").map((s) => s.trim()).filter(Boolean);
const MESES = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];
const nomeMes = (ym) => `${MESES[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;
const dataPt = (iso) => iso.split("-").reverse().join("/");

function lisboa() {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Lisbon", day: "2-digit", hour: "2-digit", hour12: false, year: "numeric", month: "2-digit" }).formatToParts(new Date());
  const g = (t) => p.find((x) => x.type === t)?.value || "";
  return { dia: parseInt(g("day")), hora: parseInt(g("hour")), iso: `${g("year")}-${g("month")}-${g("day")}` };
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (req.method === "GET" && url.searchParams.get("health") === "1") return Response.json({ ok: true, fn: "cron-contabilidade" });
  if (INTERNAL_API_KEY && req.headers.get("x-api-key") !== INTERNAL_API_KEY) return new Response("forbidden", { status: 403 });

  const t = lisboa();
  const forcar = url.searchParams.get("forcar") === "1";
  if (!forcar && (t.hora < 8 || t.hora > 11)) return Response.json({ ok: true, ran: false, reason: "fora da janela", fn: "cron-contabilidade" });

  try {
    const est = await estadoContabilidade();
    const ant = est.mesAnterior;
    const antAberto = ant && !ant.fechado && !ant.emAtraso;
    const motivos = [];
    if (est.emAtraso.length) motivos.push("atraso");
    if (antAberto && t.dia >= 3 && t.dia <= PRAZO_DIA_CONTAB) motivos.push("prazo");
    if (est.filaParada.length) motivos.push("fila");
    if (!motivos.length) return Response.json({ ok: true, ran: true, enviado: false, reason: "tudo em dia" });
    if (!DESTINOS.length) {
      console.warn("[cron-contabilidade] ALERTAS_FINANCEIRO_EMAIL não configurado; alerta só no CRM.");
      return Response.json({ ok: true, ran: true, enviado: false, reason: "sem destinatários" });
    }

    // Um email por dia, mesmo que a função corra mais de uma vez.
    await pool.query(`CREATE TABLE IF NOT EXISTS contabilidade_alertas_dia (dia DATE PRIMARY KEY, enviado_em TIMESTAMPTZ NOT NULL DEFAULT NOW(), motivos TEXT)`);
    if (!forcar) {
      const { rowCount } = await pool.query(`INSERT INTO contabilidade_alertas_dia (dia, motivos) VALUES ($1, $2) ON CONFLICT (dia) DO NOTHING`, [t.iso, motivos.join(",")]);
      if (!rowCount) return Response.json({ ok: true, ran: true, enviado: false, reason: "já enviado hoje" });
    }

    const linhaMes = (x) => `<li><b>${nomeMes(x.mes)}</b> (prazo ${dataPt(x.prazo)}): ${x.porEnviar} fatura(s) por enviar, ${x.pendencias} pendência(s)</li>`;
    let assunto;
    if (est.emAtraso.length) assunto = `[Em atraso] Fecho contabilístico: ${est.emAtraso.length} mês(es) por fechar`;
    else if (motivos.includes("prazo")) assunto = `[${t.dia === PRAZO_DIA_CONTAB ? "Prazo hoje" : t.dia === PRAZO_DIA_CONTAB - 1 ? "Prazo amanhã" : `Prazo dia ${PRAZO_DIA_CONTAB}`}] Fecho contabilístico de ${nomeMes(ant.mes)}`;
    else assunto = "[Atenção] Faturas por ler pela IA há mais de 24h";

    const html = `<p>Bom dia,</p>
${est.emAtraso.length ? `<p><b>Meses com prazo ultrapassado:</b></p><ul>${est.emAtraso.map(linhaMes).join("")}</ul>` : ""}
${motivos.includes("prazo") ? `<p><b>A fechar até ${dataPt(ant.prazo)}:</b></p><ul>${linhaMes(ant)}</ul>` : ""}
${est.filaParada.length ? `<p><b>${est.filaParada.length} anexo(s) por ler pela IA há mais de 24h.</b> Confirmar que o worker IA no Mac está activo e ligado à corrente.</p><ul>${est.filaParada.slice(0, 10).map((f) => `<li>${String(f.movimento).replace(/</g, "&lt;")}</li>`).join("")}</ul>` : ""}
<p>Resolver em CRM › Financeiro › Contabilidade.</p>
<p>Somnium Properties CRM</p>`;

    const r = await sendGmail({ to: DESTINOS.join(", "), subject: assunto, html, fromName: "Somnium Properties CRM" });
    if (!r.ok) {
      // Liberta o dia: a próxima hora (até às 11h) tenta de novo.
      await pool.query(`DELETE FROM contabilidade_alertas_dia WHERE dia = $1`, [t.iso]);
      throw new Error(r.error || "falha no envio");
    }
    console.log(`[cron-contabilidade] Alerta enviado (${motivos.join(",")})`);
    return Response.json({ ok: true, ran: true, enviado: true, motivos, fn: "cron-contabilidade" });
  } catch (e) {
    console.error("[cron-contabilidade]", e.message);
    return Response.json({ ok: false, error: e.message }, { status: 500 });
  }
});
