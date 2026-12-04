/**
 * Cron Jobs — Follow-up automático + Relatórios com email.
 * Port de src/db/cronJobs.js para Edge Functions (Deno).
 * Todos os horários em Europe/Lisbon (a agenda passa para pg_cron; aqui só a lógica).
 */
import pool from "../_shared/pg.ts";
import { isConfigured as emailConfigured, sendEmail } from "./emailService.ts";
import { generateRelatorioAcompanhamento } from "./pdfProjectoFixFlip.ts";
import { streamToBuffer } from "./pdfkitGuard.ts";
import { uploadPublic } from "./storage.ts";
import { ensureOportunidadesScraperTable, ensurePrecoM2ReferenciaTable } from "./oportunidadesScraper.ts";
import { buscarOportunidadesIdealista } from "./apifyIdealista.ts";

// ── JOB 1: Follow-up diário (08:00) — DESLIGADO ─────────────
// Escrevia sozinho a data do próximo follow-up de cada consultor, conforme a
// classe. Desligado a 11/10/2026: o próximo contacto passa a ser sempre marcado
// por quem regista o contacto (contactoPessoa), nunca aparece uma data que
// ninguém escolheu. A função fica vazia porque o agendamento de produção
// (cron-followup) e a rota manual ainda a chamam.
async function runFollowUp() {
  console.log("[cron] Follow-up diário desligado — o próximo contacto marca-se à mão")
}

// ── JOB 2: Relatório diário Pré-aprovação (19:00) ──────────
async function runRelatorioDiario() {
  console.log("[cron] Relatório diário Pré-aprovação — a gerar");
  try {
    const now = new Date();
    const ontem = new Date(now.getTime() - 24 * 3600000).toISOString();

    const { rows: preAprovacao } = await pool.query(
      "SELECT i.*, c.nome as consultor_nome FROM imoveis i LEFT JOIN consultores c ON LOWER(i.nome_consultor) = LOWER(c.nome) WHERE i.estado = 'Pré-aprovação' ORDER BY i.created_at DESC",
    );
    const novos = preAprovacao.filter((i: any) => i.created_at > ontem);
    const pendentes48h = preAprovacao.filter((i: any) => {
      const h = (now.getTime() - new Date(i.created_at).getTime()) / 3600000;
      return h > 48;
    });

    // Contar acumulado da semana
    const inicioSemana = new Date(now);
    inicioSemana.setDate(inicioSemana.getDate() - inicioSemana.getDay());
    inicioSemana.setHours(0, 0, 0, 0);
    const { rows: [semana] } = await pool.query(
      "SELECT COUNT(*) as c FROM imoveis WHERE estado = 'Pré-aprovação' AND created_at >= $1",
      [inicioSemana.toISOString()],
    );

    const report = {
      tipo: "diario_pre_aprovacao",
      gerado_em: now.toISOString(),
      data: now.toISOString().slice(0, 10),
      total_pre_aprovacao: preAprovacao.length,
      novos_hoje: novos.length,
      pendentes_48h: pendentes48h.length,
      acumulado_semana: parseInt(semana.c),
      imoveis_novos: novos.map((i: any) => ({
        nome: i.nome,
        tipologia: i.tipologia,
        zona: i.zona,
        ask_price: i.ask_price,
        tipo_oportunidade: i.tipo_oportunidade,
        consultor: i.nome_consultor,
        link: i.link,
        notas: i.notas?.slice(0, 200),
        data_entrada: i.created_at,
      })),
      imoveis_pendentes_48h: pendentes48h.map((i: any) => ({
        nome: i.nome,
        horas: Math.round((now.getTime() - new Date(i.created_at).getTime()) / 3600000),
        consultor: i.nome_consultor,
      })),
    };

    // Guardar relatório na DB
    await pool.query(
      `CREATE TABLE IF NOT EXISTS relatorios (id TEXT PRIMARY KEY, tipo TEXT, data TEXT, dados JSONB, created_at TEXT DEFAULT (NOW()::TEXT))`,
    );
    await pool.query(
      "INSERT INTO relatorios (id, tipo, data, dados) VALUES ($1, $2, $3, $4)",
      [crypto.randomUUID(), "diario_pre_aprovacao", now.toISOString().slice(0, 10), JSON.stringify(report)],
    );

    // Enviar email
    if (emailConfigured()) {
      const subject = `Somnium — Relatório Pré-aprovação ${now.toISOString().slice(0, 10)}`;
      const html = `
        <h2 style="color:#C9A84C;">Relatório Diário — Pré-aprovação</h2>
        <p><strong>${novos.length}</strong> imóveis novos hoje · <strong>${preAprovacao.length}</strong> total em pré-aprovação · <strong>${pendentes48h.length}</strong> pendentes há +48h</p>
        ${
        novos.length > 0
          ? `<h3>Novos hoje:</h3><ul>${
            novos.map((i: any) =>
              `<li><strong>${i.nome}</strong> — ${i.zona || "?"} · ${i.ask_price ? i.ask_price + "€" : "?"} · ${
                i.tipo_oportunidade || "?"
              } · Consultor: ${i.nome_consultor || "?"}</li>`
            ).join("")
          }</ul>`
          : ""
      }
        ${
        pendentes48h.length > 0
          ? `<h3 style="color:red;">⚠️ Pendentes há +48h:</h3><ul>${
            pendentes48h.map((i: any) =>
              `<li>${i.nome} — ${
                Math.round((now.getTime() - new Date(i.created_at).getTime()) / 3600000)
              }h sem decisão</li>`
            ).join("")
          }</ul>`
          : ""
      }
        <p>Acumulado da semana: <strong>${semana.c}</strong></p>
        <hr><p style="font-size:11px;color:#999;">Ver relatório completo no CRM → Consultores → Relatório</p>
      `;
      await sendEmail(subject, html);
    }

    console.log(
      `[cron] Relatório diário: ${novos.length} novos, ${preAprovacao.length} total, ${pendentes48h.length} pendentes`,
    );
  } catch (e) {
    console.error("[cron] Erro relatório diário:", (e as Error).message);
  }
}

// ── JOB 3: Relatório semanal consultores (Domingo 09:00) ────
async function runRelatorioSemanal() {
  console.log("[cron] Relatório semanal consultores — a gerar");
  try {
    const now = new Date();
    const inicioSemana = new Date(now);
    inicioSemana.setDate(inicioSemana.getDate() - 7);
    const semanaStr = inicioSemana.toISOString();

    const { rows: consultores } = await pool.query("SELECT * FROM consultores");
    const { rows: imoveis } = await pool.query("SELECT * FROM imoveis");
    const { rows: interacoes } = await pool.query(
      "SELECT * FROM consultor_interacoes WHERE data_hora >= $1 AND canal IS DISTINCT FROM 'Nota'",
      [semanaStr],
    );

    const novosConsultores = consultores.filter((c: any) => c.created_at >= semanaStr);
    const imoveisRecebidos = imoveis.filter((i: any) => i.created_at >= semanaStr);
    const imoveisQualificados = imoveis.filter((i: any) => i.check_qualidade && i.updated_at >= semanaStr);

    // Top 3 por score
    const top3 = [...consultores].sort((a, b) => (b.score_prioridade || 0) - (a.score_prioridade || 0)).slice(0, 3);

    // Follow-ups atrasados
    const atrasados = consultores.filter((c: any) =>
      c.data_proximo_follow_up && new Date(c.data_proximo_follow_up) < now && c.estado_avaliacao !== "Inativo"
    );

    // Distribuição
    const dist: Record<string, number> = { A: 0, B: 0, C: 0, D: 0 };
    for (const c of consultores) dist[c.classificacao || "D"]++;

    // Taxa qualidade geral
    const comImoveis = consultores.filter((c: any) => (c.imoveis_enviados || 0) > 0);
    const mediaQualidade = comImoveis.length > 0
      ? Math.round(comImoveis.reduce((s: number, c: any) => s + (c.taxa_qualidade || 0), 0) / comImoveis.length)
      : 0;

    const report = {
      tipo: "semanal_consultores",
      gerado_em: now.toISOString(),
      semana: `${inicioSemana.toISOString().slice(0, 10)} a ${now.toISOString().slice(0, 10)}`,
      novos_consultores: novosConsultores.length,
      imoveis_recebidos: imoveisRecebidos.length,
      imoveis_qualificados: imoveisQualificados.length,
      interacoes_semana: interacoes.length,
      top3: top3.map((c: any) => ({ nome: c.nome, score: c.score_prioridade, classe: c.classificacao })),
      followup_atrasado: atrasados.length,
      distribuicao: dist,
      taxa_qualidade_geral: mediaQualidade,
    };

    // Guardar
    await pool.query(
      `CREATE TABLE IF NOT EXISTS relatorios (id TEXT PRIMARY KEY, tipo TEXT, data TEXT, dados JSONB, created_at TEXT DEFAULT (NOW()::TEXT))`,
    );
    await pool.query(
      "INSERT INTO relatorios (id, tipo, data, dados) VALUES ($1, $2, $3, $4)",
      [crypto.randomUUID(), "semanal_consultores", now.toISOString().slice(0, 10), JSON.stringify(report)],
    );

    // Email
    if (emailConfigured()) {
      const subject = `Somnium — Relatório Semanal Consultores ${now.toISOString().slice(0, 10)}`;
      const html = `
        <h2 style="color:#C9A84C;">Relatório Semanal — Rede de Consultores</h2>
        <p><strong>${report.semana}</strong></p>
        <table style="border-collapse:collapse;width:100%;max-width:500px;">
          <tr><td style="padding:4px 8px;">Novos consultores</td><td style="padding:4px 8px;font-weight:bold;">${novosConsultores.length}</td></tr>
          <tr><td style="padding:4px 8px;">Imóveis recebidos</td><td style="padding:4px 8px;font-weight:bold;">${imoveisRecebidos.length}</td></tr>
          <tr><td style="padding:4px 8px;">Imóveis qualificados</td><td style="padding:4px 8px;font-weight:bold;">${imoveisQualificados.length}</td></tr>
          <tr><td style="padding:4px 8px;">Interacções registadas</td><td style="padding:4px 8px;font-weight:bold;">${interacoes.length}</td></tr>
          <tr><td style="padding:4px 8px;">Follow-ups em atraso</td><td style="padding:4px 8px;font-weight:bold;color:${
        atrasados.length > 0 ? "red" : "green"
      };">${atrasados.length}</td></tr>
          <tr><td style="padding:4px 8px;">Taxa qualidade geral</td><td style="padding:4px 8px;font-weight:bold;">${mediaQualidade}%</td></tr>
        </table>
        <h3>Top 3:</h3>
        <ol>${
        top3.map((c: any) => `<li><strong>${c.nome}</strong> — Score ${c.score_prioridade}, Classe ${c.classificacao}</li>`)
          .join("")
      }</ol>
        <h3>Distribuição:</h3>
        <p>A: ${dist.A} · B: ${dist.B} · C: ${dist.C} · D: ${dist.D}</p>
        <hr><p style="font-size:11px;color:#999;">Ver relatório completo no CRM → Consultores → Relatório</p>
      `;
      await sendEmail(subject, html);
    }

    console.log(
      `[cron] Relatório semanal: ${novosConsultores.length} novos, ${imoveisRecebidos.length} imóveis, ${atrasados.length} atrasados`,
    );
  } catch (e) {
    console.error("[cron] Erro relatório semanal:", (e as Error).message);
  }
}

// ── JOB 4: Reclassificação semanal de investidores (Domingos 10:00) ──
async function runReclassificacaoInvestidores() {
  // Desactivado (SOP 23, 4.10): a classe A–D só muda pelo scorecard da
  // discovery validado pelo outro CEO (_shared/classeInvestidor.js). A
  // penalização por dias sem contacto despromovia classes validadas.
  console.log("[cron] Reclassificação semanal de investidores desactivada (SOP 23)");
}

// ── JOB 5: Auto-Inactivo (diário 07:00) ─────────────────────
// Passa investidores em "Follow Up" sem actividade > 90d para "Inactivo".
async function runAutoInactivoInvestidores() {
  console.log("[cron] Auto-Inactivo investidores — a correr");
  try {
    const { rowCount } = await pool.query(
      `UPDATE investidores SET
         status = 'Descartado',
         motivo_inatividade = COALESCE(NULLIF(motivo_inatividade, ''), 'Follow Up em atraso há mais de 90 dias sem contacto'),
         updated_at = NOW()::TEXT
       WHERE status = 'Follow Up'
         -- Follow Up tem prazo (1/3/6 meses): só descarta quem tem o próximo
         -- contacto em atraso há 90 dias, não quem está à espera do prazo.
         AND COALESCE(NULLIF(substr(data_proxima_acao, 1, 10), ''), '2000-01-01') < TO_CHAR(NOW() - INTERVAL '90 days', 'YYYY-MM-DD')
         -- contagem reiniciada a 17/11/2026 (ver _shared/alertasContacto.js)
         AND GREATEST(COALESCE(data_ultimo_contacto, data_primeiro_contacto, created_at), '2026-11-17')
             < TO_CHAR(NOW() - INTERVAL '90 days', 'YYYY-MM-DD')`,
    );
    console.log(`[cron] Auto-Inactivo: ${rowCount} investidores movidos para Inactivo`);
  } catch (e) {
    console.error("[cron] Erro auto-Inactivo:", (e as Error).message);
  }
}

// ── JOB 6: Arquivar relatório mensal de obra (dia 1, 06:00) ──
async function runArquivoRelatoriosObra() {
  console.log("[cron] Arquivo mensal de relatórios de obra — a correr");
  try {
    // Projetos com obra (Fix and Flip e CAEP) ativos e não vendidos
    const { rows: negocios } = await pool.query(
      `SELECT * FROM negocios WHERE categoria IN ('Fix and Flip', 'CAEP') AND deleted_at IS NULL AND (fase IS NULL OR fase <> 'Vendido')`,
    );

    const mesIso = new Date().toISOString().slice(0, 7); // YYYY-MM

    let gerados = 0;
    for (const negocio of negocios) {
      try {
        const { rows: fases } = await pool.query(
          "SELECT * FROM projeto_fases WHERE negocio_id = $1 ORDER BY ordem",
          [negocio.id],
        );
        if (fases.length === 0) continue;
        const faseIds = fases.map((f: any) => f.id);
        const { rows: tarefas } = await pool.query("SELECT * FROM projeto_tarefas WHERE fase_id = ANY($1)", [faseIds]);
        const { rows: fotos } = await pool.query("SELECT * FROM projeto_fotos WHERE negocio_id = $1", [negocio.id]);
        let imovel: any = null;
        if (negocio.imovel_id) {
          const { rows } = await pool.query("SELECT * FROM imoveis WHERE id = $1", [negocio.imovel_id]);
          imovel = rows[0] || null;
        }
        const orcAlocado = fases.reduce((s: number, f: any) => s + (Number(f.orcamento_alocado) || 0), 0);
        const custoReal = fases.reduce((s: number, f: any) => s + (Number(f.custo_real) || 0), 0);
        const percGlobal = Math.round(fases.reduce((s: number, f: any) => s + (Number(f.perc_execucao) || 0), 0) / fases.length);

        const doc = generateRelatorioAcompanhamento({ negocio, imovel, fases, tarefas, fotos, percGlobal, orcAlocado, custoReal });
        const buf = await streamToBuffer(doc);
        const safeNome = (negocio.movimento || "projecto").replace(/[^\w]/g, "_").slice(0, 60);
        const storagePath = `arquivo-obra/${negocio.id}__${mesIso}__${safeNome}.pdf`;
        await uploadPublic("projetos", storagePath, buf, "application/pdf");
        gerados++;
      } catch (e) {
        console.error(`[cron arquivo-obra] ${negocio.id}:`, (e as Error).message);
      }
    }
    console.log(`[cron] Arquivo mensal de obra: ${gerados} relatórios gerados em projetos/arquivo-obra (${mesIso})`);
  } catch (e) {
    console.error("[cron] Erro arquivo-obra:", (e as Error).message);
  }
}

// ── Pré-gerar a proposta da Agenda da semana seguinte ───────────
// Corre ao domingo à noite (depois de a equipa marcar disponibilidade),
// para a proposta já estar pronta na segunda-feira de manhã.
async function runGerarAgendaSemanal() {
  const { gerarCadeiasAngariacao, gerarEstudoDeMercado, gerarAnaliseDeNegocio, gerarElaboracaoProposta, gerarTarefasSinteticas, instanciarTemplatesDevidos, gerarFila } =
    await import("./agendaEngine.ts");

  // Segunda-feira da semana seguinte (Europe/Lisbon).
  const hojeLisboa = new Date(
    new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date()) +
      "T00:00:00Z",
  );
  const diaSemana = (hojeLisboa.getUTCDay() + 6) % 7; // 0=Seg
  const diasAteProximaSegunda = 7 - diaSemana;
  const proximaSegunda = new Date(hojeLisboa);
  proximaSegunda.setUTCDate(proximaSegunda.getUTCDate() + diasAteProximaSegunda);
  const semanaInicio = proximaSegunda.toISOString().slice(0, 10);

  const cadeias = await gerarCadeiasAngariacao();
  const estudosMercado = await gerarEstudoDeMercado();
  const analises = await gerarAnaliseDeNegocio();
  const propostas = await gerarElaboracaoProposta();
  const sinteticas = await gerarTarefasSinteticas();
  const instanciadas = await instanciarTemplatesDevidos(semanaInicio);
  const { filaCatalogo, filaAutomatica } = await gerarFila();
  const itensNaFila = filaCatalogo.length + filaAutomatica.length;

  console.log(
    `[cron] Fila da Agenda actualizada para a semana de ${semanaInicio}: ${itensNaFila} itens prontos ` +
      `(catálogo: ${filaCatalogo.length}, automáticas: ${filaAutomatica.length}, cadeias: ${cadeias.criadas}, estudos VVR: ${estudosMercado.criadas}, ` +
      `análises: ${analises.criadas}, propostas: ${propostas.criadas}, sintéticas: ${sinteticas.criadas}, templates: ${instanciadas.criadas})`,
  );
  return { semanaInicio, itensNaFila };
}

// ── Pesquisa diária de imóveis (Idealista via Apify) — SOP 1 §5.2.1 ────
async function runProcuraImoveis() {
  await ensureOportunidadesScraperTable();
  await ensurePrecoM2ReferenciaTable();
  const { candidatos, erros } = await buscarOportunidadesIdealista();

  let novos = 0;
  for (const c of candidatos) {
    const id = crypto.randomUUID();
    const cols = Object.keys(c);
    const { rowCount } = await pool.query(
      `INSERT INTO oportunidades_scraper (id, ${cols.join(", ")})
       VALUES ($1, ${cols.map((_, i) => `$${i + 2}`).join(", ")})
       ON CONFLICT (property_code) DO NOTHING`,
      [id, ...cols.map((k) => (c as any)[k])],
    );
    if (rowCount) novos++;
  }

  console.log(
    `[cron-procura-imoveis] ${candidatos.length} candidatos encontrados, ${novos} novos inseridos` +
      (erros.length ? ` (erros: ${erros.join(" | ")})` : ""),
  );
  return { encontrados: candidatos.length, novos, erros };
}

// Exports para execução manual via API / cron functions
export {
  runArquivoRelatoriosObra,
  runGerarAgendaSemanal,
  runAutoInactivoInvestidores,
  runFollowUp,
  runReclassificacaoInvestidores,
  runRelatorioDiario,
  runRelatorioSemanal,
  runProcuraImoveis,
};
