// Edge Function "dashboard" — port READ-ONLY (GET) dos handlers do dashboard do server.js Express.
// Traducao mecanica: logica de negocio identica; so muda a camada wrapper (Express req/res -> Hono).
import { INICIO_CONTAGEM_CONTACTOS, diasContados, horasContadas, ultimoContactoContado, proximoContactoContado } from "../_shared/alertasContacto.js";
import { createApp } from "../_shared/hono.ts";
import { funilLanding } from "../_shared/pesquisaInvestidores.js";
import { prepararCall, ehCallInvestidor, corrigirTipoCall, CATEGORIAS_CALL_INV } from "../_shared/preparacaoCall.ts";
import { espelharTarefaContacto } from "../_shared/contactoPessoa.ts";
import { requireAuth } from "../_shared/auth.ts";
import { RECORD_RESTRICTED_ROLES } from "../_shared/roles.ts";
import { resolveOrProvisionUser } from "../_shared/userResolve.ts";
import pool from "../_shared/pg.ts";
import { funilSop23 } from "../_shared/funilInvestidores.ts";
import { alertasClassificacao } from "../_shared/classificacaoInvestidor.ts";
import { alertasConservacao } from "../_shared/consentimentos.ts";
import { alertasDocumentosEmpresa } from "../_shared/documentosEmpresa.ts";
import { juntarResponsavel, donosDasRegioes } from "../_shared/responsavelRegiao.ts";
import { alertasDeDespesas } from "../_shared/regrasDespesas.ts";
import { estadoContabilidade, alertasContabilidade } from "../_shared/contabilidade.ts";
import { normalizarEstadoTarefa, faltaNaTarefa, tarefaConcluida, tarefaAtrasada, faltaRegistoInvestidor, ESTADO_NAO_COMPARECEU, CATEGORIAS_CONTACTO_INVESTIDOR } from "../_shared/regrasTarefas.ts";
import { auditMiddleware } from "../_shared/audit.ts";
import {
  getNegócios as _getNegócios,
  getDespesas as _getDespesas,
  getImóveis as _getImóveis,
  getInvestidores as _getInvestidores,
  getConsultores as _getConsultores,
  getVisitas as _getVisitas,
  getTarefas as _getTarefas,
  getProjetoInvestidores as _getProjetoInvestidores,
  getReunioesInvestidor as _getReunioesInvestidor,
  getVistoriasObra as _getVistoriasObra,
  isInvestidorPrincipal,
  round2,
} from "../_shared/queries.ts";
import { calcBurnRateMensal, calcTotalAnoSemDuplicar, despesasDaEmpresa } from "../_shared/financeCalc.ts";
import { mesesDaDespesa } from "../_shared/despesasRecorrentes.ts";
import { calcularPLMensal } from "../_shared/plMensal.js";
import { TTLCache } from "../_shared/ttlCache.ts";
import { ehParceria, ehConsultorParceiro, contagemParceria, capacidadeDeclarada, ehChamada, imoveisPorContactar, negocioFechado, escrituraRegistada, resumoFases, resumoProjetos, custoRealObra, imoveisContactados, motivosPerda, cumprimentoTarefas, capitalConfirmado, faltaFinanciamento, resumoBloqueios, respostas24h, custoFinalProjetos, diasNaFase, ESTADOS_COM_PROXIMO_PASSO, diasProximoPassoUltrapassado } from "../_shared/regrasDashboard.js";

// Cache de endpoints pesados — port de endpointCache() em server.js (achado
// da auditoria: dev tinha cache de 2-5min nestes 13 endpoints, produção
// recalculava tudo em cada pedido). Só GET, só respostas 2xx. Em memória por
// instância da Edge Function — beneficia pedidos repetidos na mesma instância
// "quente", tal como a cache de dev; reinicia-se com um cold start novo.
const dashboardCache = new TTLCache(60000);
function endpointCache(ttl: number) {
  return async (c: any, next: any) => {
    const url = new URL(c.req.url);
    const key = `dash:${url.pathname}?${url.searchParams.toString()}|r=${c.req.header("x-regiao") || ""}`;
    const cached = dashboardCache.get(key);
    if (cached !== undefined) return c.json(cached);
    await next();
    if (c.res && c.res.status >= 200 && c.res.status < 300) {
      try {
        const payload = await c.res.clone().json();
        dashboardCache.set(key, payload, ttl);
      } catch { /* resposta não-JSON (ex: erro sem body) — não cachear */ }
    }
  };
}

// pool.query e os mappers das queries resolvem para `any` (pg sem tipos), pelo que
// as funcoes importadas chegam como Promise<any>. Reanotamos aqui para Promise<any[]>
// para que os callbacks (reduce/filter/map) tenham parametros tipados sob strict.
type RegiaoArg = { regiao?: string | null } | { imovelId?: string; regiao?: string | null } | undefined;
const getNegócios = _getNegócios as (a?: RegiaoArg) => Promise<any[]>;
const getDespesas = _getDespesas as (a?: RegiaoArg) => Promise<any[]>;
const getImóveis = _getImóveis as (a?: RegiaoArg) => Promise<any[]>;
const getInvestidores = _getInvestidores as (a?: RegiaoArg) => Promise<any[]>;
const getConsultores = _getConsultores as (a?: RegiaoArg) => Promise<any[]>;
const getVisitas = _getVisitas as (a?: RegiaoArg) => Promise<any[]>;
const getTarefas = _getTarefas as (a?: RegiaoArg) => Promise<any[]>;
const getProjetoInvestidores = _getProjetoInvestidores as (a?: RegiaoArg) => Promise<any[]>;
const getReunioesInvestidor = _getReunioesInvestidor as (a?: RegiaoArg) => Promise<any[]>;
const getVistoriasObra = _getVistoriasObra as (a?: RegiaoArg) => Promise<any[]>;

const app = createApp("/dashboard");

// Auth em codigo: o gateway verify_jwt=true aceita a anon key (publica); requireAuth
// exige um utilizador REAL (rejeita anon), como o middleware global do Render. _health isento.
app.use("*", async (c: any, next: any) => {
  if (c.req.path.endsWith("/_health")) return await next();
  return await requireAuth(c, next);
});

// Autor de cada pedido para o histórico; sessão partilhada sem perfil → escritas recusadas.
app.use("*", auditMiddleware((c: any) => c.get("user")?.email || null));

// ── Bloqueio de roles externos (parceiro/investidor) ──
// Esta função expõe TODO o dashboard interno (financeiro, comercial, KPIs,
// alertas, OKRs, tarefas, métricas) e só tinha requireAuth (qualquer utilizador
// com sessão válida passava) — sem verificação de role nenhuma. parceiro e
// investidor (ROLE_AREAS em userRoutes.js/users edge fn) só têm acesso a
// crm/projectos, nunca a esta área; sem este guard, um investidor conseguia
// pedir directamente /dashboard/financeiro/despesas ou /dashboard/comercial/consultores
// e ver dados financeiros e de consultores da empresa inteira.
// RECORD_RESTRICTED_ROLES vem de ../_shared/roles.ts (fonte única).
const _dashSupabaseUrl = Deno.env.get("SUPABASE_URL") || "https://mjgusjuougzoeiyavsor.supabase.co";
const _dashServiceKey = (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_SERVICE_KEY")) || "";
let _dashAuthClient: ReturnType<typeof import("@supabase/supabase-js").createClient> | null = null;
async function resolveDashboardRole(c: any): Promise<string | null> {
  if (!_dashServiceKey) return null; // dev sem service key: sem restricao de role (como o resto do CRM)
  if (!_dashAuthClient) {
    const { createClient } = await import("@supabase/supabase-js");
    _dashAuthClient = createClient(_dashSupabaseUrl, _dashServiceKey);
  }
  const h = c.req.header("authorization");
  const token = (h?.startsWith("Bearer ") ? h.slice(7) : null) || c.req.query("token");
  if (!token) return null;
  try {
    const { data: { user }, error } = await _dashAuthClient.auth.getUser(token);
    if (error || !user?.email) return null;
    // resolveOrProvisionUser (../_shared/userResolve.ts) em vez de um SELECT
    // simples: um JWT válido cujo utilizador ainda não tem linha em `users`
    // (ex: primeiro pedido cai no dashboard antes de bater em /api/users/me)
    // devolvia role=null aqui, e o guard abaixo só bloqueia quando `role` é
    // truthy — passava sem restrição nenhuma em vez de ficar sujeito ao
    // mesmo default seguro (comercial) que o resto da app usa.
    const u = await resolveOrProvisionUser({ id: user.id, email: user.email });
    return u?.role || null;
  } catch { return null; }
}
app.use("*", async (c: any, next: any) => {
  if (c.req.path.endsWith("/_health")) return await next();
  const role = await resolveDashboardRole(c);
  if (role && RECORD_RESTRICTED_ROLES.has(role)) {
    return c.json({ error: "Sem acesso a esta área" }, 403);
  }
  await next();
});

// ── Helper de regiao (semantica do middleware global do server.js) ──
// ?mercado= tem precedencia sobre header X-Regiao; conjunto valido { Coimbra, AMP }.
function regiaoFrom(c: any): string | null {
  const q = c.req.query("mercado") || c.req.query("regiao");
  const h = c.req.header("x-regiao");
  const v = (q && ["Coimbra", "AMP"].includes(q))
    ? q
    : (h && ["Coimbra", "AMP"].includes(h))
    ? h
    : null;
  return v;
}

// ── Constantes e helpers globais (port verbatim do server.js) ──
const MES_ABREV = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];

function getMesAtual() {
  const now = new Date();
  return { mesAbrev: MES_ABREV[now.getMonth()], ano: now.getFullYear(), month: now.getMonth() + 1 };
}

function isMonth(dateStr: any, year: number, month: number) {
  if (!dateStr) return false;
  const d = new Date(dateStr);
  return d.getFullYear() === year && d.getMonth() + 1 === month;
}

function isYear(dateStr: any, year: number) {
  if (!dateStr) return false;
  return new Date(dateStr).getFullYear() === year;
}

function daysBetween(d1: any, d2: any) {
  if (!d1 || !d2) return null;
  const ms = (new Date(d2) as any) - (new Date(d1) as any);
  return ms > 0 ? round2(ms / 86400000) : null;
}

function avg(arr: any[]) {
  const valid = arr.filter((v) => v != null && !isNaN(v));
  return valid.length > 0 ? round2(valid.reduce((s, v) => s + v, 0) / valid.length) : null;
}

// Anualiza um retorno simples (lucro/capital) para um período de `meses` (espelha calcEngine).
function anualizarRetorno(lucro: number, capital: number, meses: number): number | null {
  if (!(capital > 0) || !(meses > 0)) return null;
  // RA simples: retorno total convertido para base anual (sem capitalizacao)
  return round2((lucro / capital) * (12 / meses) * 100);
}

// Legacy getters (retornam vazio — DBs inacessiveis no Express tambem)
const getEmpreiteiros = async (): Promise<any[]> => [];
const getProjetos = async (): Promise<any[]> => [];
const getCampanhas = async (): Promise<any[]> => [];
const getObras = async (): Promise<any[]> => [];

// ════════════════════════════════════════════════════════════════
// FINANCEIRO
// ════════════════════════════════════════════════════════════════

async function kpisFinanceiro(regiao: string | null) {
  const [negócios, despesas] = await Promise.all([getNegócios({ regiao }), getDespesas({ regiao })]);

  const lucroEstimadoTotal = round2(negócios.reduce((s, n) => s + n.lucroEstimado, 0));
  const lucroRealTotal = round2(negócios.reduce((s, n) => s + n.lucroReal, 0));
  const lucroPendente = round2(lucroEstimadoTotal - lucroRealTotal);
  const pendentes = negócios.filter((n) => n.pagamentoEmFalta);
  const negóciosAtivos = negócios.filter((n) => n.fase !== "Vendido");

  // Burn rate — mensais + anuais ÷ 12, só despesas da empresa (sem obra)
  const burnRate = calcBurnRateMensal(despesas);
  const despesasAnuaisTotal = round2(despesasDaEmpresa(despesas).reduce((s, d) => s + (d.custoAnual || 0), 0));
  const runway = burnRate > 0 && lucroPendente > 0 ? round2(lucroPendente / burnRate) : null;

  // Por categoria
  const porCategoria: Record<string, any> = {};
  for (const n of negócios) {
    const k = n.categoria ?? "Outro";
    if (!porCategoria[k]) porCategoria[k] = { count: 0, lucroEst: 0, lucroReal: 0 };
    porCategoria[k].count++;
    porCategoria[k].lucroEst += n.lucroEstimado;
    porCategoria[k].lucroReal += n.lucroReal;
  }
  const categorias = Object.entries(porCategoria).map(([cat, v]: [string, any]) => ({
    categoria: cat,
    count: v.count,
    lucroEst: round2(v.lucroEst),
    lucroReal: round2(v.lucroReal),
  }));

  // Por fase
  const FASES = ["Fase de obras", "Fase de venda", "Vendido"];
  const porFase = FASES.map((f) => ({
    fase: f,
    count: negócios.filter((n) => n.fase === f).length,
    lucroEst: round2(negócios.filter((n) => n.fase === f).reduce((s, n) => s + n.lucroEstimado, 0)),
  }));

  // Alertas
  const hoje = new Date();
  const alertas: any[] = [];

  // Runway alert
  if (runway !== null && runway < 3) {
    alertas.push({ tipo: "critico", msg: `Runway crítico: ${runway.toFixed(1)} meses`, icon: "🔴" });
  } else if (runway !== null && runway < 6) {
    alertas.push({ tipo: "aviso", msg: `Runway baixo: ${runway.toFixed(1)} meses`, icon: "🟡" });
  }

  // Tranches atrasadas
  const tranchesAtrasadas: any[] = [];
  for (const n of negócios) {
    for (const p of (n.pagamentosFaseados || [])) {
      if (!p.recebido && p.data && new Date(p.data) < hoje) {
        tranchesAtrasadas.push({
          negocio: n.movimento,
          descricao: p.descricao,
          valor: parseFloat(p.valor) || 0,
          data: p.data,
          dias: Math.floor(((hoje as any) - (new Date(p.data) as any)) / 86400000),
        });
      }
    }
  }
  if (tranchesAtrasadas.length > 0) {
    const totalAtrasado = round2(tranchesAtrasadas.reduce((s, t) => s + t.valor, 0));
    alertas.push({
      tipo: "aviso",
      msg: `${tranchesAtrasadas.length} tranche(s) atrasada(s): ${totalAtrasado.toLocaleString("pt-PT")} €`,
      icon: "⏰",
    });
  }

  // Concentração de risco
  const topDeal = negócios.reduce(
    (max, n) => (n.lucroEstimado > max.lucroEstimado ? n : max),
    { lucroEstimado: 0 } as any,
  );
  const concentracao = lucroEstimadoTotal > 0 ? round2(topDeal.lucroEstimado / lucroEstimadoTotal * 100) : 0;
  if (concentracao > 60) {
    alertas.push({
      tipo: "aviso",
      msg: `${concentracao}% do pipeline concentrado em "${topDeal.movimento}"`,
      icon: "⚠️",
    });
  }

  // YTD
  const ytdReal = lucroRealTotal;
  const ytdDespesas = round2(burnRate * (hoje.getMonth() + 1));
  const ytdResultado = round2(ytdReal - ytdDespesas);

  // Enrich negociosLista with relation names (defensive)
  let negociosEnriquecidos = negócios;
  try {
    const [imoveis, consultores, investidores] = await Promise.all([
      getImóveis(),
      getConsultores(),
      getInvestidores(),
    ]);
    const imovelMap = Object.fromEntries(imoveis.map((i) => [i.id, i.nome]));
    const consultorMap = Object.fromEntries(consultores.map((c) => [c.id, c.nome]));
    const investidorMap = Object.fromEntries(investidores.map((i) => [i.id, i.nome]));
    negociosEnriquecidos = negócios.map((n) => ({
      ...n,
      imovelNome: n.imovel?.[0] ? (imovelMap[n.imovel[0]] || null) : null,
      consultorNome: n.consultorIds?.[0] ? (consultorMap[n.consultorIds[0]] || null) : null,
      investidorNome: n.investidor?.[0] ? (investidorMap[n.investidor[0]] || null) : null,
    }));
  } catch (e: any) {
    console.error("[financeiro] Enrich error:", e.message);
  }

  return {
    lucroEstimadoTotal,
    lucroRealTotal,
    lucroPendente,
    burnRate,
    despesasAnuaisTotal,
    runway,
    negóciosAtivos: negóciosAtivos.length,
    negociosPendentes: pendentes.length,
    totalNegócios: negócios.length,
    categorias,
    porFase,
    negociosLista: negociosEnriquecidos,
    alertas,
    tranchesAtrasadas,
    concentracao,
    ytd: { real: ytdReal, despesas: ytdDespesas, resultado: ytdResultado },
  };
}

app.get("/kpis/financeiro", endpointCache(300000), async (c: any) => {
  try {
    const regiao = regiaoFrom(c);
    return c.json(await kpisFinanceiro(regiao));
  } catch (err: any) {
    console.error("[financeiro]", err.message);
    return c.json({ error: err.message }, 500);
  }
});

// ── Despesas operacionais ────────────────────────────────────────
app.get("/financeiro/despesas", endpointCache(300000), async (c: any) => {
  try {
    const despesas = await getDespesas({ regiao: regiaoFrom(c) });
    // Despesas de obra (negocio_id preenchido) já estão no custo do projecto —
    // ficam de fora dos totais/categorias "da empresa", mas continuam visíveis
    // na listagem completa (`todas`).
    const despesasEmpresa = despesasDaEmpresa(despesas);

    const recorrentes = despesasEmpresa.filter((d) => d.timing === "Mensalmente");
    const anuais = despesasEmpresa.filter((d) => d.timing === "Anual");
    const unicaVez = despesasEmpresa.filter((d) => d.timing === "Único");
    // Burn rate = mensais + anuais ÷ 12
    const burnRate = calcBurnRateMensal(despesas);

    const porCategoria: Record<string, any> = {};
    // Modelos de subscrição ficam de fora: os pagamentos (Registado) já contam.
    for (const d of despesasEmpresa.filter((x) => x.timing !== "Mensalmente" && x.timing !== "Anual")) {
      const k = d.categoria ?? "Outros";
      if (!porCategoria[k]) porCategoria[k] = { custoMensal: 0, custoAnual: 0, count: 0 };
      porCategoria[k].custoMensal += d.custoMensal;
      porCategoria[k].custoAnual += d.custoAnual;
      porCategoria[k].count++;
    }
    const categorias = Object.entries(porCategoria)
      .map(([cat, v]: [string, any]) => ({
        categoria: cat,
        custoMensal: round2(v.custoMensal),
        custoAnual: round2(v.custoAnual),
        count: v.count,
      }))
      .sort((a, b) => b.custoAnual - a.custoAnual);

    // Total do ano: pagamentos registados + meses de subscrições ainda por lançar.
    const totalAnual = calcTotalAnoSemDuplicar(despesas, new Date().getFullYear());

    return c.json({
      burnRate,
      burnRateAnual: round2(burnRate * 12),
      totalAnual,
      recorrentes,
      anuais,
      unicaVez,
      todas: despesas,
      categorias,
    });
  } catch (err: any) {
    console.error("[financeiro/despesas]", err.message);
    return c.json({ error: err.message }, 500);
  }
});

// ── Cash Flow & Runway ───────────────────────────────────────────
async function financeiroCashflow(regiao: string | null) {
  const [negócios, despesas] = await Promise.all([getNegócios({ regiao }), getDespesas({ regiao })]);

  const pendentes = negócios.filter((n) => n.pagamentoEmFalta);
  const recebidos = negócios.filter((n) => !n.pagamentoEmFalta && n.lucroReal > 0);
  const burnRate = calcBurnRateMensal(despesas);

  const fatExpectavel = round2(negócios.reduce((s, n) => s + n.lucroEstimado, 0));
  const fatReal = round2(negócios.reduce((s, n) => s + n.lucroReal, 0));
  const lucroPendente = round2(fatExpectavel - fatReal);
  const lucroRecebido = fatReal;
  const runway = burnRate > 0 && lucroPendente > 0 ? round2(lucroPendente / burnRate) : null;

  const pendentesOrdenados = [...pendentes].sort((a, b) => {
    const da = a.dataEstimada ?? a.dataVenda ?? "9999";
    const db = b.dataEstimada ?? b.dataVenda ?? "9999";
    return da.localeCompare(db);
  });

  return { lucroPendente, lucroRecebido, burnRate, runway, pendentes: pendentesOrdenados, recebidos };
}

app.get("/financeiro/cashflow", endpointCache(300000), async (c: any) => {
  try {
    const regiao = regiaoFrom(c);
    return c.json(await financeiroCashflow(regiao));
  } catch (err: any) {
    console.error("[financeiro/cashflow]", err.message);
    return c.json({ error: err.message }, 500);
  }
});

// ── dummy endpoints kept for /api/kpis aggregate compat ─────────
app.get("/financeiro/pl", (c: any) => c.json({}));
app.get("/financeiro/budget", (c: any) => c.json({ linhas: [] }));

// ── Conta Corrente (extrato cronológico) ─────────────────────────
app.get("/financeiro/conta-corrente", endpointCache(300000), async (c: any) => {
  try {
    const regiao = regiaoFrom(c);
    const [negócios, despesasAll] = await Promise.all([getNegócios({ regiao }), getDespesas({ regiao })]);
    const movimentos: any[] = [];

    // Entradas: tranches recebidas de projectos
    for (const n of negócios) {
      const pags = n.pagamentosFaseados || [];
      for (const p of pags) {
        if (p.recebido && parseFloat(p.valor) > 0) {
          movimentos.push({
            tipo: "entrada",
            descricao: `${n.movimento} — ${p.descricao || "Pagamento"}`,
            categoria: n.categoria,
            valor: parseFloat(p.valor),
            data: p.data || n.data || "2026-01-01",
          });
        }
      }
      // Negócios sem tranches mas com lucroReal
      if (pags.length === 0 && n.lucroReal > 0) {
        movimentos.push({
          tipo: "entrada",
          descricao: n.movimento,
          categoria: n.categoria,
          valor: n.lucroReal,
          data: n.dataVenda || n.data || "2026-01-01",
        });
      }
    }

    // Saídas: despesas Único + Registado (pagamentos efectivos já registados)
    for (const d of despesasAll) {
      if (["Único", "Registado"].includes(d.timing) && d.data) {
        const valor = d.custoMensal || d.custoAnual || 0;
        if (valor > 0) {
          movimentos.push({
            tipo: "saida",
            descricao: d.movimento,
            categoria: d.categoria,
            valor,
            data: d.data,
          });
        }
      }
    }

    // Saídas projectadas: subscrições Mensalmente/Anual debitadas automaticamente
    const hoje = new Date();
    const hojeStr = hoje.toISOString().slice(0, 10);

    // Dedupe: se já existe Registado para (movimento, ano-mes) salta a projecção.
    // Um lançamento ligado a uma subscrição cobre todos os seus meses de
    // referência (ex.: fatura do contabilista de Set+Out paga em Dez).
    const registadasJaContadas = new Set<string>();
    const movimentoPorId = new Map(despesasAll.map((d) => [d.id, d.movimento]));
    for (const d of despesasAll) {
      if (d.timing === "Registado" && d.data) {
        registadasJaContadas.add(`${d.movimento}|${d.data.slice(0, 7)}`);
        const mov = d.subscricaoId ? movimentoPorId.get(d.subscricaoId) : null;
        if (mov) for (const m of mesesDaDespesa(d)) registadasJaContadas.add(`${mov}|${m}`);
      }
    }

    // Entradas de capital dos sócios (financiamento, fora do P&L)
    try {
      const { rows: caps } = await pool.query("SELECT socio, data, valor, tipo FROM entradas_capital");
      for (const e of caps) {
        movimentos.push({
          tipo: "entrada",
          descricao: `${e.tipo}: ${e.socio}`,
          categoria: "Capital dos sócios",
          valor: Number(e.valor) || 0,
          data: e.data,
          capital: true,
        });
      }
    } catch (e) { console.error("[conta-corrente] capital:", (e as Error).message); }

    for (const d of despesasAll) {
      if (!d.data) continue;
      const baseDt = new Date(d.data);
      if (isNaN(baseDt as any)) continue;
      const diaPagamento = baseDt.getDate();

      if (d.timing === "Mensalmente") {
        if (!d.subscricaoAtiva) continue;
        const valor = d.custoMensal || 0;
        if (valor <= 0) continue;
        const cursor = new Date(baseDt.getFullYear(), baseDt.getMonth(), 1);
        const fimIter = new Date(hoje.getFullYear(), hoje.getMonth(), 1);
        while (cursor <= fimIter) {
          const ano = cursor.getFullYear();
          const mes = cursor.getMonth() + 1;
          const ultimoDiaMes = new Date(ano, mes, 0).getDate();
          const dia = Math.min(diaPagamento, ultimoDiaMes);
          const dataMov = `${ano}-${String(mes).padStart(2, "0")}-${String(dia).padStart(2, "0")}`;
          if (dataMov >= d.data && dataMov <= hojeStr) {
            const key = `${d.movimento}|${dataMov.slice(0, 7)}`;
            if (!registadasJaContadas.has(key)) {
              movimentos.push({
                tipo: "saida",
                descricao: d.movimento,
                categoria: d.categoria,
                valor,
                data: dataMov,
                projetado: true,
              });
            }
          }
          cursor.setMonth(cursor.getMonth() + 1);
        }
      } else if (d.timing === "Anual") {
        const valor = d.custoAnual || d.custoMensal || 0;
        if (valor <= 0) continue;
        const cursor = new Date(baseDt);
        while (cursor <= hoje) {
          const dataMov = cursor.toISOString().slice(0, 10);
          if (dataMov >= d.data && dataMov <= hojeStr) {
            const key = `${d.movimento}|${dataMov.slice(0, 7)}`;
            if (!registadasJaContadas.has(key)) {
              movimentos.push({
                tipo: "saida",
                descricao: d.movimento,
                categoria: d.categoria,
                valor,
                data: dataMov,
                projetado: true,
              });
            }
          }
          cursor.setFullYear(cursor.getFullYear() + 1);
        }
      }
    }

    // Filtrar a partir de 16/04/2026 (data de início da conta corrente)
    const DATA_INICIO = "2026-04-16";
    const movimentosFiltrados = movimentos.filter((m) => m.data >= DATA_INICIO);

    // Ordenar cronologicamente
    movimentosFiltrados.sort((a, b) => a.data.localeCompare(b.data));

    // Calcular saldo corrente
    let saldo = 0;
    for (const m of movimentosFiltrados) {
      saldo += m.tipo === "entrada" ? m.valor : -m.valor;
      m.saldo = round2(saldo);
    }

    return c.json({ movimentos: movimentosFiltrados, saldo: round2(saldo), dataInicio: DATA_INICIO });
  } catch (err: any) {
    console.error("[conta-corrente]", err.message);
    return c.json({ error: err.message }, 500);
  }
});

// ── Aging de pagamentos faseados ─────────────────────────────────
// ── P&L mensal com valores reais (ver _shared/plMensal.js) ──
app.get("/financeiro/pl-mensal", async (c: any) => {
  try {
    const ano = Number(c.req.query("ano")) || new Date().getFullYear();
    const incluirPrevisto = c.req.query("previsto") === "1";
    const [{ rows: despesas }, { rows: negocios }] = await Promise.all([
      pool.query("SELECT * FROM despesas"),
      pool.query("SELECT id, movimento, categoria, lucro_real, data_venda, pagamentos_faseados, deleted_at FROM negocios WHERE deleted_at IS NULL"),
    ]);
    return c.json(calcularPLMensal({ despesas, negocios, ano, incluirPrevisto }));
  } catch (err: any) {
    console.error("[financeiro/pl-mensal]", err.message);
    return c.json({ error: err.message }, 500);
  }
});

app.get("/financeiro/aging", endpointCache(300000), async (c: any) => {
  try {
    const negocios = await getNegócios();
    const hoje = new Date();
    const buckets: any = { overdue: [], b30: [], b60: [], b90: [], b90plus: [] };
    for (const n of negocios) {
      for (const p of (n.pagamentosFaseados || [])) {
        if (p.recebido || !p.data) continue;
        const dt = new Date(p.data);
        const dias = Math.floor(((dt as any) - (hoje as any)) / 86400000);
        const item = {
          negocio: n.movimento,
          categoria: n.categoria,
          descricao: p.descricao,
          valor: parseFloat(p.valor) || 0,
          data: p.data,
          dias,
        };
        if (dias < 0) buckets.overdue.push(item);
        else if (dias <= 30) buckets.b30.push(item);
        else if (dias <= 60) buckets.b60.push(item);
        else if (dias <= 90) buckets.b90.push(item);
        else buckets.b90plus.push(item);
      }
    }
    const summary = [
      { label: "Atrasado", count: buckets.overdue.length, total: round2(buckets.overdue.reduce((s: number, p: any) => s + p.valor, 0)), color: "red" },
      { label: "< 30 dias", count: buckets.b30.length, total: round2(buckets.b30.reduce((s: number, p: any) => s + p.valor, 0)), color: "yellow" },
      { label: "30-60 dias", count: buckets.b60.length, total: round2(buckets.b60.reduce((s: number, p: any) => s + p.valor, 0)), color: "blue" },
      { label: "60-90 dias", count: buckets.b90.length, total: round2(buckets.b90.reduce((s: number, p: any) => s + p.valor, 0)), color: "indigo" },
      { label: "> 90 dias", count: buckets.b90plus.length, total: round2(buckets.b90plus.reduce((s: number, p: any) => s + p.valor, 0)), color: "gray" },
    ];
    return c.json({ summary, buckets });
  } catch (err: any) {
    return c.json({ error: err.message }, 500);
  }
});

// ── Rentabilidade ────────────────────────────────────────────────
app.get("/financeiro/rentabilidade", endpointCache(300000), async (c: any) => {
  try {
    const [negocios, imoveis, consultores, investidores] = await Promise.all([
      getNegócios(),
      getImóveis(),
      getConsultores(),
      getInvestidores(),
    ]);

    // Margem por modelo de negócio
    const porModelo: Record<string, any> = {};
    for (const n of negocios) {
      const k = n.categoria || "Outro";
      if (!porModelo[k]) porModelo[k] = { count: 0, lucroEst: 0, lucroReal: 0 };
      porModelo[k].count++;
      porModelo[k].lucroEst += n.lucroEstimado;
      porModelo[k].lucroReal += n.lucroReal;
    }
    const modelos = Object.entries(porModelo).map(([modelo, v]: [string, any]) => ({
      modelo,
      count: v.count,
      lucroEst: round2(v.lucroEst),
      lucroReal: round2(v.lucroReal),
      mediaEst: v.count > 0 ? round2(v.lucroEst / v.count) : 0,
    })).sort((a, b) => b.lucroEst - a.lucroEst);

    // Rentabilidade por consultor
    const consultorMap: Record<string, any> = {};
    for (const c2 of consultores) consultorMap[c2.id] = c2.nome;
    const porConsultor: Record<string, any> = {};
    for (const n of negocios) {
      for (const cid of (n.consultorIds || [])) {
        const nome = consultorMap[cid] || "Desconhecido";
        if (!porConsultor[nome]) porConsultor[nome] = { count: 0, lucroEst: 0, lucroReal: 0 };
        porConsultor[nome].count++;
        porConsultor[nome].lucroEst += n.lucroEstimado;
        porConsultor[nome].lucroReal += n.lucroReal;
      }
    }
    const consultoresRent = Object.entries(porConsultor).map(([nome, v]: [string, any]) => ({
      nome,
      count: v.count,
      lucroEst: round2(v.lucroEst),
      lucroReal: round2(v.lucroReal),
      mediaEst: v.count > 0 ? round2(v.lucroEst / v.count) : 0,
    })).sort((a, b) => b.lucroEst - a.lucroEst);

    // ROI por investidor
    const investidorMap: Record<string, any> = {};
    for (const i of investidores) investidorMap[i.id] = i;
    const porInvestidor: Record<string, any> = {};
    for (const n of negocios) {
      for (const iid of (n.investidor || [])) {
        const inv = investidorMap[iid];
        const nome = inv?.nome || "Desconhecido";
        if (!porInvestidor[nome]) {
          porInvestidor[nome] = { count: 0, lucroEst: 0, lucroReal: 0, capitalInvestido: inv?.montanteInvestido || 0 };
        }
        porInvestidor[nome].count++;
        porInvestidor[nome].lucroEst += n.lucroEstimado;
        porInvestidor[nome].lucroReal += n.lucroReal;
      }
    }
    const investidoresRent = Object.entries(porInvestidor).map(([nome, v]: [string, any]) => ({
      nome,
      count: v.count,
      lucroEst: round2(v.lucroEst),
      lucroReal: round2(v.lucroReal),
      capitalInvestido: round2(v.capitalInvestido),
      roiEst: v.capitalInvestido > 0 ? round2(v.lucroEst / v.capitalInvestido * 100) : null,
      roiReal: v.capitalInvestido > 0 ? round2(v.lucroReal / v.capitalInvestido * 100) : null,
    })).sort((a, b) => b.lucroEst - a.lucroEst);

    // Ciclo médio (dias de data_adicionado → data_proposta_aceite)
    const ciclos = imoveis
      .filter((i) => i.dataAdicionado && i.dataPropostaAceite)
      .map((i) => Math.floor(((new Date(i.dataPropostaAceite) as any) - (new Date(i.dataAdicionado) as any)) / 86400000))
      .filter((d) => d >= 0 && d < 365);
    const cicloMedio = ciclos.length > 0 ? round2(ciclos.reduce((s, d) => s + d, 0) / ciclos.length) : null;

    // Concentração de risco
    const totalPipeline = negocios.reduce((s, n) => s + n.lucroEstimado, 0);
    const topDeal = negocios.reduce(
      (max, n) => (n.lucroEstimado > max.lucroEstimado ? n : max),
      { lucroEstimado: 0 } as any,
    );
    const concentracao = totalPipeline > 0 ? round2(topDeal.lucroEstimado / totalPipeline * 100) : 0;

    return c.json({
      modelos,
      consultores: consultoresRent,
      investidores: investidoresRent,
      cicloMedio,
      cicloCount: ciclos.length,
      concentracao,
      topDeal: topDeal.movimento || null,
      totalPipeline: round2(totalPipeline),
    });
  } catch (err: any) {
    console.error("[financeiro/rentabilidade]", err.message);
    return c.json({ error: err.message }, 500);
  }
});

app.get("/financeiro/historico", async (c: any) => {
  try {
    const negócios = await getNegócios();
    // Agrupamos por mês de dataVenda ou data
    const porMes: Record<string, any> = {};
    for (const n of negócios) {
      const d = n.dataVenda ?? n.data;
      if (!d) continue;
      const dt2 = new Date(d);
      const key = `${dt2.getFullYear()}-${String(dt2.getMonth() + 1).padStart(2, "0")}`;
      const label = `${MES_ABREV[dt2.getMonth()]} ${String(dt2.getFullYear()).slice(2)}`;
      if (!porMes[key]) porMes[key] = { label, lucroEst: 0, lucroReal: 0, count: 0 };
      porMes[key].lucroEst += n.lucroEstimado;
      porMes[key].lucroReal += n.lucroReal;
      porMes[key].count++;
    }
    const meses = Object.entries(porMes)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([, v]: [string, any]) => ({ ...v, lucroEst: round2(v.lucroEst), lucroReal: round2(v.lucroReal) }));
    return c.json({ meses });
  } catch (err: any) {
    console.error("[financeiro/historico]", err.message);
    return c.json({ error: err.message }, 500);
  }
});

// ════════════════════════════════════════════════════════════════
// COMERCIAL
// ════════════════════════════════════════════════════════════════
const ESTADOS_NEGATIVOS = ["Descartado", "Nao interessa", "Não interessa", "Cancelado"];

const FUNIL_IMOVEIS = [
  "Em Análise",
  "Visita Marcada",
  "Follow UP",
  "Estudo de VVR",
  "Enviar proposta ao investidor",
  "Wholesaling",
  "Negócio em Curso",
];

// Pipeline de 4 estados (04/12/2026). Descartado fica fora do funil.
const FUNIL_INVESTIDORES = ["Enviada mensagem landing page", "Por contactar", "Follow Up", "Aguardar Oportunidades", "Parceria"];
const FUNIL_INV_LABEL: Record<string, string> = {};

async function kpisComercial(regiao: string | null) {
  const [imoveisResult, investidoresRaw] = await Promise.all([
    getImóveis({ regiao }).catch(() => [] as any[]),
    getInvestidores({ regiao }),
  ]);
  const imoveis = imoveisResult;
  // Excluir cópias duplicadas (Ativo/Passivo) para não contar a mesma pessoa duas vezes
  const investidores = investidoresRaw.filter(isInvestidorPrincipal);

  const ativos = imoveis.filter((i) => !ESTADOS_NEGATIVOS.some((e) => i.estado?.toLowerCase().includes(e.toLowerCase())));
  const negativos = imoveis.filter((i) => ESTADOS_NEGATIVOS.some((e) => i.estado?.toLowerCase().includes(e.toLowerCase())));

  const valorPotencial = round2(ativos.reduce((s, i) => s + i.askPrice, 0));
  const roiMedio = ativos.filter((i) => i.roi > 0).length > 0
    ? round2(ativos.filter((i) => i.roi > 0).reduce((s, i) => s + i.roi, 0) / ativos.filter((i) => i.roi > 0).length)
    : 0;

  // Investidores classificados A ou B
  const investClassificados = investidores.filter((i) => i.classificacao.some((c2: string) => ["A", "B"].includes(c2)));
  const investParceria = investidores.filter((i) => i.status === "Parceria");
  const capitalDisponivel = round2(investClassificados.reduce((s, i) => s + i.capitalMax, 0));

  // Funil imóveis
  const funilImoveis = FUNIL_IMOVEIS.map((estado) => ({
    estado,
    count: imoveis.filter((i) => i.estado === estado).length,
    valorTotal: round2(imoveis.filter((i) => i.estado === estado).reduce((s, i) => s + i.askPrice, 0)),
  })).filter((f) => f.count > 0);

  // Funil investidores — colapsa nomes antigos em labels normalizados
  const funilInvestidoresRaw: Record<string, number> = {};
  for (const status of FUNIL_INVESTIDORES) {
    const label = FUNIL_INV_LABEL[status] ?? status;
    const count = investidores.filter((i) => i.status === status).length;
    if (count > 0) funilInvestidoresRaw[label] = (funilInvestidoresRaw[label] ?? 0) + count;
  }
  const funilInvestidores = Object.entries(funilInvestidoresRaw).map(([status, count]) => ({ status, count }));

  // Por origem
  const porOrigem: Record<string, number> = {};
  for (const i of imoveis) {
    const k = i.origem ?? "Outro";
    porOrigem[k] = (porOrigem[k] ?? 0) + 1;
  }
  const origens = Object.entries(porOrigem).map(([name, value]) => ({ name, value })).sort((a, b) => b.value - a.value);

  return {
    imóveisAtivos: ativos.length,
    imóveisDescartados: negativos.length,
    imóveisTotal: imoveis.length,
    valorPotencial,
    roiMedio,
    investidoresTotal: investidores.length,
    investClassificados: investClassificados.length,
    investParceria: investParceria.length,
    capitalDisponivel,
    funilImoveis,
    funilInvestidores,
    origens,
    imoveisAtivosLista: ativos.slice(0, 15),
  };
}

app.get("/kpis/comercial", endpointCache(300000), async (c: any) => {
  try {
    const regiao = regiaoFrom(c);
    return c.json(await kpisComercial(regiao));
  } catch (err: any) {
    console.error("[comercial]", err.message);
    return c.json({ error: err.message }, 500);
  }
});

app.get("/comercial/imoveis", async (c: any) => {
  try {
    const imoveis = await getImóveis().catch(() => [] as any[]);
    return c.json({ imoveis });
  } catch (err: any) {
    console.error("[comercial/imoveis]", err.message);
    return c.json({ imoveis: [] });
  }
});

app.get("/comercial/investidores", async (c: any) => {
  try {
    const investidores = await getInvestidores();

    // Grouped by classification
    const porClass: any = { A: [], B: [], C: [], D: [], "Sem class.": [] };
    for (const inv of investidores) {
      const classes = inv.classificacao;
      if (classes.includes("A")) porClass.A.push(inv);
      else if (classes.includes("B")) porClass.B.push(inv);
      else if (classes.includes("C")) porClass.C.push(inv);
      else if (classes.includes("D")) porClass.D.push(inv);
      else porClass["Sem class."].push(inv);
    }

    return c.json({ investidores, porClass });
  } catch (err: any) {
    console.error("[comercial/investidores]", err.message);
    return c.json({ error: err.message }, 500);
  }
});

app.get("/comercial/empreiteiros", async (c: any) => {
  try {
    const empreiteiros = await getEmpreiteiros();
    return c.json({ empreiteiros });
  } catch (err: any) {
    console.error("[comercial/empreiteiros]", err.message);
    return c.json({ error: err.message }, 500);
  }
});

app.get("/comercial/consultores", async (c: any) => {
  try {
    const [imoveis, consultoresBase, negocios] = await Promise.all([
      getImóveis(),
      getConsultores(),
      getNegócios(),
    ]);
    const now = new Date();
    const year = now.getFullYear(), month = now.getMonth() + 1;
    const prevMonth = month === 1 ? 12 : month - 1;
    const prevYear = month === 1 ? year - 1 : year;

    const ESTADOS_NEG = new Set(["Descartado", "Nao interessa", "Não interessa", "Cancelado"]);
    const ESTADOS_AV = new Set([
      "Visita Marcada",
      "Follow UP",
      "Estudo de VVR",
      "Enviar proposta ao investidor",
      "Reservado",
      "Wholesaling",
      "Negócio em Curso",
      "CAEP",
      "Fix and Flip",
      "Em negociação",
      "Contrato fechado",
    ]);

    // Pipeline metrics grouped by consultant name
    const byNome: Record<string, any[]> = {};
    for (const im of imoveis) {
      const nome = im.nomeConsultor?.trim() || null;
      if (!nome) continue;
      if (!byNome[nome]) byNome[nome] = [];
      byNome[nome].push(im);
    }

    function calcMetrics(nome: string, leads: any[]) {
      const total = leads.length;
      const descartados = leads.filter((i) => ESTADOS_NEG.has(i.estado)).length;
      const ativos = total - descartados;
      const avancados = leads.filter((i) => ESTADOS_AV.has(i.estado)).length;
      const taxaDescarte = total > 0 ? round2(descartados / total * 100) : 0;
      const taxaConversao = total > 0 ? round2(avancados / total * 100) : 0;

      const valorPipeline = leads
        .filter((i) => !ESTADOS_NEG.has(i.estado))
        .reduce((s, i) => s + (i.valorProposta || i.askPrice || 0), 0);

      const rois = leads.filter((i) => i.roi > 0).map((i) => i.roi);
      const roiMedio = rois.length ? round2(rois.reduce((a, b) => a + b, 0) / rois.length) : null;

      const temposResposta = leads.map((i) => daysBetween(i.dataAdicionado, i.dataChamada)).filter((v) => v != null && v >= 0 && v < 365) as number[];
      const tempoRespostaMedio = temposResposta.length ? round2(temposResposta.reduce((a, b) => a + b, 0) / temposResposta.length) : null;

      const temposNeg = leads.map((i) => daysBetween(i.dataChamada, i.dataProposta)).filter((v) => v != null && v >= 0 && v < 365) as number[];
      const tempoNegociacaoMedio = temposNeg.length ? round2(temposNeg.reduce((a, b) => a + b, 0) / temposNeg.length) : null;

      const leadsEsteMes = leads.filter((i) => isMonth(i.dataAdicionado, year, month)).length;
      const leadsMesAnterior = leads.filter((i) => isMonth(i.dataAdicionado, prevYear, prevMonth)).length;

      const datas = leads.map((i) => i.dataAdicionado).filter(Boolean).sort().reverse();
      const ultimoLead = datas[0] ?? null;
      const diasSemLead = ultimoLead ? Math.floor(((now as any) - (new Date(ultimoLead) as any)) / 86400000) : null;

      const funil = [
        { fase: "Lead adicionado", count: total },
        { fase: "1ª Chamada", count: leads.filter((i) => i.dataChamada).length },
        { fase: "Visita", count: leads.filter((i) => i.dataVisita).length },
        { fase: "Proposta enviada", count: leads.filter((i) => i.dataProposta).length },
        { fase: "Proposta aceite", count: leads.filter((i) => i.dataPropostaAceite).length },
      ];

      return {
        nome,
        total,
        ativos,
        descartados,
        avancados,
        taxaDescarte,
        taxaConversao,
        valorPipeline: round2(valorPipeline),
        roiMedio,
        tempoRespostaMedio,
        tempoNegociacaoMedio,
        leadsEsteMes,
        leadsMesAnterior,
        ultimoLead,
        diasSemLead,
        funil,
      };
    }

    // KPIs de faturação por consultor — indexado por page ID (relação directa)
    const fatById: Record<string, any[]> = {};
    for (const neg of negocios) {
      for (const cid of neg.consultorIds) {
        if (!fatById[cid]) fatById[cid] = [];
        fatById[cid].push(neg);
      }
    }

    function calcFatMetrics(consultorId: string) {
      const negs = fatById[consultorId] ?? [];
      const vendidos = negs.filter((n) => n.fase === "Vendido" || n.dataVenda);
      const emCurso = negs.filter((n) => n.fase !== "Vendido" && !n.dataVenda);
      const lucroRealizado = round2(vendidos.reduce((s, n) => s + (n.lucroReal || 0), 0));
      const lucroPotencial = round2(emCurso.reduce((s, n) => s + (n.lucroEstimado || 0), 0));
      const lucroTotal = round2(negs.reduce((s, n) => s + (n.lucroReal || n.lucroEstimado || 0), 0));
      const dealsEsteMes = negs.filter((n) => isMonth(n.dataVenda ?? n.data, year, month)).length;
      const taxaConversaoFat = negs.length > 0 ? round2(vendidos.length / negs.length * 100) : null;
      return {
        dealsTotal: negs.length,
        dealsVendidos: vendidos.length,
        dealsEmCurso: emCurso.length,
        dealsEsteMes,
        lucroRealizado,
        lucroPotencial,
        lucroTotal,
        taxaConversaoFat,
      };
    }

    // Merge: consultores + pipeline metrics + faturação KPIs (por ID)
    const consultores: any[] = consultoresBase.map((c2) => {
      const leads = byNome[c2.nome] ?? [];
      const metrics = calcMetrics(c2.nome, leads);
      const fat = calcFatMetrics(c2.id);
      const cumpreMeta = c2.metaMensalLeads > 0 ? round2(metrics.leadsEsteMes / c2.metaMensalLeads * 100) : null;
      return { ...c2, ...metrics, ...fat, cumpreMeta };
    });

    // Consultores no pipeline que não estão na lista de consultores
    for (const [nome, leads] of Object.entries(byNome)) {
      if (!consultoresBase.find((c2) => c2.nome === nome)) {
        consultores.push({
          ...calcMetrics(nome, leads),
          dealsTotal: 0,
          dealsVendidos: 0,
          dealsEsteMes: 0,
          lucroTotal: 0,
          taxaConversaoFat: null,
          status: null,
          tipo: null,
          classificacao: null,
          zonas: [],
          metaMensalLeads: 0,
          comissao: 0,
          cumpreMeta: null,
        });
      }
    }

    consultores.sort((a, b) => b.total - a.total);
    return c.json({ consultores, total: consultores.length });
  } catch (err: any) {
    console.error("[comercial/consultores]", err.message);
    return c.json({ error: err.message }, 500);
  }
});

app.get("/comercial/projetos", async (c: any) => {
  try {
    const projetos = await getProjetos().catch(() => [] as any[]);
    return c.json({ projetos });
  } catch (err: any) {
    console.error("[comercial/projetos]", err.message);
    return c.json({ projetos: [] });
  }
});

app.get("/comercial/historico", async (c: any) => {
  try {
    const imoveis = await getImóveis().catch(() => [] as any[]);
    const now = new Date();

    // Imóveis adicionados por mês (últimos 12)
    const meses: any[] = [];
    for (let i = 11; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const ano = d.getFullYear();
      const month = d.getMonth() + 1;
      const label = `${MES_ABREV[d.getMonth()]} ${String(ano).slice(2)}`;
      const adicionados = imoveis.filter((im) => isMonth(im.dataAdicionado, ano, month));
      const descartados = adicionados.filter((im) => ESTADOS_NEGATIVOS.some((e) => im.estado?.toLowerCase().includes(e.toLowerCase())));
      meses.push({
        label,
        adicionados: adicionados.length,
        descartados: descartados.length,
        ativos: adicionados.length - descartados.length,
      });
    }

    // Por tipologia
    const porTipologia: Record<string, any> = {};
    for (const im of imoveis) {
      const k = im.tipologia ?? "Outro";
      if (!porTipologia[k]) porTipologia[k] = { count: 0, valor: 0 };
      porTipologia[k].count++;
      porTipologia[k].valor += im.askPrice;
    }
    const tipologias = Object.entries(porTipologia)
      .map(([name, v]: [string, any]) => ({ name, count: v.count, valor: round2(v.valor) }))
      .sort((a, b) => b.count - a.count);

    return c.json({ meses, tipologias });
  } catch (err: any) {
    console.error("[comercial/historico]", err.message);
    return c.json({ error: err.message }, 500);
  }
});

// ════════════════════════════════════════════════════════════════
// COMERCIAL — Métricas Temporais
// ════════════════════════════════════════════════════════════════
app.get("/comercial/metricas-temporais", async (c: any) => {
  try {
    const [imoveis, investidoresRaw, consultoresRaw, negocios] = await Promise.all([
      getImóveis().catch(() => [] as any[]),
      getInvestidores(),
      getConsultores().catch(() => [] as any[]),
      getNegócios(),
    ]);
    // Excluir cópias duplicadas (Ativo/Passivo) para não contar a mesma pessoa duas vezes
    const investidores = investidoresRaw.filter(isInvestidorPrincipal);

    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth() + 1;

    // ── Períodos ─────────────────────────────────────────────
    const wDay = now.getDay();
    const weekStart = new Date(now);
    weekStart.setDate(now.getDate() - (wDay === 0 ? 6 : wDay - 1));
    weekStart.setHours(0, 0, 0, 0);
    const weekEnd = new Date(weekStart);
    weekEnd.setDate(weekStart.getDate() + 6);
    weekEnd.setHours(23, 59, 59, 999);

    const monthStart = new Date(year, month - 1, 1);
    const monthEnd = new Date(year, month, 0, 23, 59, 59, 999);

    const q = Math.ceil(month / 3);
    const quarterStart = new Date(year, (q - 1) * 3, 1);
    const quarterEnd = new Date(year, q * 3, 0, 23, 59, 59, 999);

    const semStart = month <= 6 ? new Date(year, 0, 1) : new Date(year, 6, 1);
    const semEnd = month <= 6 ? new Date(year, 5, 30, 23, 59, 59, 999) : new Date(year, 11, 31, 23, 59, 59, 999);

    const yearStart = new Date(year, 0, 1);
    const yearEnd = new Date(year, 11, 31, 23, 59, 59, 999);

    function inP(dateStr: any, start: Date, end: Date) {
      if (!dateStr) return false;
      const d = new Date(dateStr);
      return d >= start && d <= end;
    }

    function avgDays(arr: any[]) {
      const valid = arr.filter((v) => v != null && v >= 0 && v < 365);
      return valid.length ? round2(valid.reduce((a, b) => a + b, 0) / valid.length) : null;
    }

    // ── Volume de atividades por período ─────────────────────
    function volImoveis(s: Date, e: Date) {
      return {
        adicionados: imoveis.filter((i) => inP(i.dataAdicionado, s, e)).length,
        chamadas: imoveis.filter((i) => inP(i.dataChamada, s, e)).length,
        visitas: imoveis.filter((i) => inP(i.dataVisita, s, e)).length,
        estudos: imoveis.filter((i) => inP(i.dataEstudoMercado, s, e)).length,
        propostas: imoveis.filter((i) => inP(i.dataProposta, s, e)).length,
        propostasAceites: imoveis.filter((i) => inP(i.dataPropostaAceite, s, e)).length,
        negocios: negocios.filter((n) => inP(n.dataVenda, s, e) || inP(n.dataCompra, s, e)).length,
      };
    }
    const emFollowUp = imoveis.filter((i) => i.estado === "Follow UP").length;

    // ── Funil de conversão por coorte (data adicionado) ──────
    function funilCoorte(s: Date, e: Date) {
      const coorte = imoveis.filter((i) => inP(i.dataAdicionado, s, e));
      const n = coorte.length;
      return {
        adicionados: n,
        comChamada: coorte.filter((i) => i.dataChamada).length,
        comVisita: coorte.filter((i) => i.dataVisita).length,
        comEstudo: coorte.filter((i) => i.dataEstudoMercado).length,
        comProposta: coorte.filter((i) => i.dataProposta).length,
        comPropostaAceite: coorte.filter((i) => i.dataPropostaAceite).length,
        taxaChamada: n > 0 ? round2(coorte.filter((i) => i.dataChamada).length / n * 100) : null,
        taxaVisita: n > 0 ? round2(coorte.filter((i) => i.dataVisita).length / n * 100) : null,
        taxaProposta: n > 0 ? round2(coorte.filter((i) => i.dataProposta).length / n * 100) : null,
      };
    }

    // ── Ciclos médios Imóveis (todos os históricos) ───────────
    const ESTADOS_NEG_SET = new Set(["Descartado", "Nao interessa", "Não interessa", "Cancelado"]);
    const cicloImoveis = {
      leadAChamada: avgDays(imoveis.map((i) => daysBetween(i.dataAdicionado, i.dataChamada))),
      chamadaAVisita: avgDays(imoveis.map((i) => daysBetween(i.dataChamada, i.dataVisita))),
      visitaAEstudo: avgDays(imoveis.map((i) => daysBetween(i.dataVisita, i.dataEstudoMercado))),
      estudoAProposta: avgDays(imoveis.map((i) => daysBetween(i.dataEstudoMercado, i.dataProposta))),
      propostaAFecho: avgDays(imoveis.map((i) => daysBetween(i.dataProposta, i.dataPropostaAceite))),
    };

    // ── Motivos de descarte ────────────────────────────────────
    const motivosDescarte: Record<string, number> = {};
    const descartados = imoveis.filter((i) => ESTADOS_NEG_SET.has(i.estado));
    for (const i of descartados) {
      const m = i.motivoDescarte ?? "Não registado";
      motivosDescarte[m] = (motivosDescarte[m] ?? 0) + 1;
    }
    const motivosDescarteList = Object.entries(motivosDescarte)
      .map(([motivo, count]) => ({ motivo, count }))
      .sort((a, b) => b.count - a.count);

    // Descarte por origem
    const descarteOrigem: Record<string, any> = {};
    for (const i of imoveis) {
      const o = i.origem ?? "Outro";
      if (!descarteOrigem[o]) descarteOrigem[o] = { total: 0, descartados: 0 };
      descarteOrigem[o].total++;
      if (ESTADOS_NEG_SET.has(i.estado)) descarteOrigem[o].descartados++;
    }
    const descarteOrigemList = Object.entries(descarteOrigem)
      .map(([origem, v]: [string, any]) => ({ origem, total: v.total, descartados: v.descartados, taxaDescarte: round2(v.descartados / v.total * 100) }))
      .sort((a, b) => b.total - a.total);

    // ── Investidores ──────────────────────────────────────────
    const INV_PARCERIA = new Set(["Parceria", "Investidor em parceria", "Em Parceria", "Investidor Ativo"]);
    const emParceria = investidores.filter((i) => INV_PARCERIA.has(i.status));

    const invSemContacto60 = investidores
      .filter((i) => i.diasSemContacto != null && diasContados(i.diasSemContacto, now) > 60)
      .map((i) => ({ nome: i.nome, dias: diasContados(i.diasSemContacto, now), status: i.status }));

    // LTV por investidor
    const ltvInvestidores = investidores.map((i) => {
      const negsInv = negocios.filter((n) => n.investidor.includes(i.id));
      const lucroRealizado = round2(negsInv.filter((n) => n.fase === "Vendido").reduce((s, n) => s + n.lucroReal, 0));
      const quotaSomnium = round2(negsInv.filter((n) => n.fase === "Vendido").reduce((s, n) => s + (n.quotaSomnium || n.lucroReal * 0.267), 0));
      return { nome: i.nome, status: i.status, montante: i.montanteInvestido, lucroRealizado, quotaSomnium, numeroNegocios: i.numeroNegocios };
    }).filter((i) => i.montante > 0 || i.lucroRealizado > 0).sort((a, b) => b.lucroRealizado - a.lucroRealizado || b.montante - a.montante);

    const capitalMobilizado = round2(investidores.reduce((s, i) => s + i.montanteInvestido, 0));
    const reinvestiram = emParceria.filter((i) => i.numeroNegocios > 1).length;

    const cicloInvestidor = {
      contactoAReuniao: avgDays(investidores.map((i) => daysBetween(i.dataPrimeiroContacto, i.dataReuniao))),
      reuniaoACapital: avgDays(investidores.map((i) => daysBetween(i.dataReuniao, i.dataCapitalTransferido))),
      totalContactoACapital: avgDays(investidores.map((i) => daysBetween(i.dataPrimeiroContacto, i.dataCapitalTransferido))),
    };

    // ── Consultores ────────────────────────────────────────────
    const CONS_ATIVOS_STATUS = new Set(["Discovery Call", "Follow Up", "Parceria", "Aberto Parcerias", "Em Parceria", "Follow up", "Follow Up"]);
    const consAtivos = consultoresRaw.filter((c2) => CONS_ATIVOS_STATUS.has(c2.estatuto));
    const consInativos = consultoresRaw.filter((c2) => c2.estatuto === "Inativo").length;
    const consFollowUpAtrasado = consultoresRaw.filter((c2) =>
      c2.dataProximoFollowUp && new Date(proximoContactoContado(c2.dataProximoFollowUp)) < now && CONS_ATIVOS_STATUS.has(c2.estatuto)
    ).length;
    const consSemContacto30 = consultoresRaw.filter((c2) => {
      if (!CONS_ATIVOS_STATUS.has(c2.estatuto)) return false;
      const ultima = ultimoContactoContado(c2.dataProximoFollowUp ?? c2.dataFollowUp ?? INICIO_CONTAGEM_CONTACTOS);
      const dias = ((now as any) - (new Date(ultima) as any)) / 86400000;
      return dias > 30;
    }).length;

    const ltvConsultores = consultoresRaw
      .filter((c2) => c2.lucroTotal > 0)
      .map((c2) => ({ nome: c2.nome, ltv: c2.lucroTotal, negocios: c2.dealsTotal, lucroRealizado: c2.lucroRealizado }))
      .sort((a, b) => b.ltv - a.ltv)
      .slice(0, 10);

    const cicloConsultor = {
      inicioA1Call: avgDays(consultoresRaw.filter((c2) => c2.dataInicio && c2.dataPrimeiraCall).map((c2) => daysBetween(c2.dataInicio, c2.dataPrimeiraCall))),
      call1ANegocio: avgDays(consultoresRaw.filter((c2) => c2.dataPrimeiraCall).map((c2) => {
        const primeiroLead = imoveis.filter((i) => i.nomeConsultor?.trim() === c2.nome && i.dataAdicionado).map((i) => i.dataAdicionado).sort()[0];
        return daysBetween(c2.dataPrimeiraCall, primeiroLead);
      })),
    };

    // ── Receita por modelo ─────────────────────────────────────
    function receitaModelo(s: Date, e: Date) {
      const neg = negocios.filter((n) => inP(n.dataVenda, s, e) && n.fase === "Vendido");
      const wh = neg.filter((n) => n.categoria === "Wholesaling");
      const caep = neg.filter((n) => n.categoria === "CAEP");
      return {
        totalNeg: neg.length,
        lucroWhTotal: round2(wh.reduce((s2, n) => s2 + n.lucroReal, 0)),
        lucroWhMedio: wh.length > 0 ? round2(wh.reduce((s2, n) => s2 + n.lucroReal, 0) / wh.length) : null,
        lucroCAEPTotal: round2(caep.reduce((s2, n) => s2 + n.lucroReal, 0)),
        quotaSomniumCAEP: round2(caep.reduce((s2, n) => s2 + (n.quotaSomnium || n.lucroReal * 0.267), 0)),
        negWH: wh.length,
        negCAEP: caep.length,
      };
    }

    return c.json({
      updatedAt: new Date().toISOString(),
      periodos: {
        semana: { de: weekStart.toISOString().slice(0, 10), ate: weekEnd.toISOString().slice(0, 10) },
        mes: { de: monthStart.toISOString().slice(0, 10), ate: monthEnd.toISOString().slice(0, 10) },
        trimestre: `Q${q} ${year}`,
        semestre: month <= 6 ? `S1 ${year}` : `S2 ${year}`,
        ano: year,
      },
      imoveis: {
        volume: {
          semanal: { ...volImoveis(weekStart, weekEnd), emFollowUp },
          mensal: { ...volImoveis(monthStart, monthEnd), emFollowUp },
          trimestral: { ...volImoveis(quarterStart, quarterEnd), emFollowUp },
          semestral: { ...volImoveis(semStart, semEnd), emFollowUp },
          anual: { ...volImoveis(yearStart, yearEnd), emFollowUp },
        },
        funil: {
          mensal: funilCoorte(monthStart, monthEnd),
          trimestral: funilCoorte(quarterStart, quarterEnd),
          semestral: funilCoorte(semStart, semEnd),
          anual: funilCoorte(yearStart, yearEnd),
          total: funilCoorte(new Date("2020-01-01"), yearEnd),
        },
        ciclo: cicloImoveis,
        motivosDescarte: motivosDescarteList,
        descarteOrigem: descarteOrigemList,
      },
      investidores: {
        alertas: { semContacto60d: invSemContacto60 },
        ltv: ltvInvestidores,
        capitalMobilizado,
        emParceria: emParceria.length,
        reinvestiram,
        ciclo: cicloInvestidor,
      },
      consultores: {
        alertas: { followUpAtrasado: consFollowUpAtrasado, inativos: consInativos, semContacto30d: consSemContacto30 },
        ltv: ltvConsultores,
        ciclo: cicloConsultor,
        totalAtivos: consAtivos.length,
      },
      receita: {
        mensal: receitaModelo(monthStart, monthEnd),
        trimestral: receitaModelo(quarterStart, quarterEnd),
        semestral: receitaModelo(semStart, semEnd),
        anual: receitaModelo(yearStart, yearEnd),
      },
    });
  } catch (err: any) {
    console.error("[metricas-temporais]", err.message);
    return c.json({ error: err.message }, 500);
  }
});

// ════════════════════════════════════════════════════════════════
// DASHBOARD COMERCIAL — métricas/KPI por período (semana/mês/trimestre/ano)
// com comparação vs período anterior. Port do handler dev (server.js).
// ════════════════════════════════════════════════════════════════
// Objetivos 2027 (PRC-1): só os registos; as contas fazem-se no separador
// «Objetivos 2027» do Dashboard (src/lib/objetivos2027.js). Sem filtro de
// região: a página separa Porto e Coimbra e soma o Geral.
app.get("/comercial/objetivos", endpointCache(60000), async (c: any) => {
  try {
    const [imoveis, eventos, analises, consultores, chamadas, negocios, capital] = await Promise.all([
      pool.query(`SELECT id, regiao, origem, tipo_oportunidade, estado, nome_consultor, motivo_nao_interessa, data_adicionado, data_chamada, data_visita, data_estudo_mercado, data_proposta, data_proposta_aceite, criterio_equity, criterio_obra, criterio_pressao FROM imoveis`),
      pool.query(`SELECT h.entidade_id AS imovel_id, x->>'antes' AS antes, x->>'depois' AS depois, h.created_at AS em FROM historico_alteracoes h CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(h.alteracoes) = 'array' THEN h.alteracoes ELSE '[]'::jsonb END) x WHERE h.entidade = 'imoveis' AND x->>'campo' = 'estado'`),
      pool.query(`SELECT imovel_id, lucro_liquido, capital_necessario, meses FROM analises WHERE activa = true`),
      pool.query(`SELECT nome, regiao, estatuto FROM consultores`),
      pool.query(`SELECT c.regiao, ci.data_hora FROM consultor_interacoes ci JOIN consultores c ON c.id = ci.consultor_id WHERE ci.direcao = 'Enviado' AND ci.canal ~* 'chamada|telefone|call'`),
      // Projetos ativos para o Lucro Líquido do ano: pagamentos (data, valor,
      // recebido) e datas de venda; a cidade vem do projeto ou do imóvel.
      pool.query(`SELECT n.id, n.movimento, n.categoria, n.fase, n.lucro_estimado, n.lucro_real, n.pagamentos_faseados, n.data_venda, n.data_escritura_venda, n.data_estimada_venda, n.created_at, COALESCE(n.regiao, im.regiao) AS regiao FROM negocios n LEFT JOIN imoveis im ON im.id = n.imovel_id WHERE n.deleted_at IS NULL`),
      // OKR do PRC-3: só a data de confirmação de capital e o tipo, sem nomes nem valores.
      pool.query(`SELECT LEFT(data_capital_confirmado::text, 10) AS em, tipo_principal AS tipo FROM investidores WHERE capital_confirmado > 0 AND data_capital_confirmado IS NOT NULL`),
    ]);
    return c.json({ imoveis: imoveis.rows, eventos: eventos.rows, analises: analises.rows, consultores: consultores.rows, chamadas: chamadas.rows, negocios: negocios.rows, capital: capital.rows });
  } catch (err: any) {
    console.error("[comercial/objetivos]", err.message);
    return c.json({ error: err.message }, 500);
  }
});

app.get("/comercial/dashboard", endpointCache(120000), async (c: any) => {
  try {
    const pq = c.req.query("periodo");
    const periodo = ["semana", "mes", "trimestre", "semestre", "ano"].includes(pq) ? pq : "mes";
    const regiao = c.req.header("x-regiao") || undefined;

    const [imoveisRaw, investidoresRaw, consultores, negocios, despesas, ci, ii, pi, fasesRes, analisesRes, historicoRes, tarefasRes, bloqueiosRes, analisesAtivasRes, custoRes, despesasProjetoRes] = await Promise.all([
      getImóveis({ regiao }).catch(() => [] as any[]),
      getInvestidores({ regiao }).catch(() => [] as any[]),
      getConsultores({ regiao }).catch(() => [] as any[]),
      getNegócios({ regiao }).catch(() => [] as any[]),
      getDespesas({ regiao }).catch(() => [] as any[]),
      pool.query(`SELECT consultor_id, canal, direcao, data_hora FROM consultor_interacoes WHERE canal IS DISTINCT FROM 'Nota' ORDER BY consultor_id, data_hora`).catch(() => ({ rows: [] as any[] })),
      pool.query(`SELECT finalidade, canal, data_hora, resultado FROM investidor_interacoes WHERE canal IS DISTINCT FROM 'Nota'`).catch(() => ({ rows: [] as any[] })),
      pool.query(`SELECT negocio_id, capital FROM projeto_investidores WHERE capital > 0`).catch(() => ({ rows: [] as any[] })),
      pool.query(`SELECT negocio_id, nome, estado, ordem, data_fim_prevista, data_fim_real FROM projeto_fases ORDER BY ordem`).catch(() => ({ rows: [] as any[] })),
      pool.query(`SELECT id FROM negocios WHERE deleted_at IS NULL AND analise_final IS NOT NULL`).catch(() => ({ rows: [] as any[] })),
      pool.query(`SELECT entidade_id, alteracoes, created_at FROM historico_alteracoes WHERE entidade = 'imoveis' AND alteracoes::text LIKE '%"estado"%'`).catch(() => ({ rows: [] as any[] })),
      // null = colunas da migração 0092 ainda por aplicar: C12 fica sem leitura.
      pool.query(`SELECT prazo_original, concluida_em, arquivada, por_aprovar FROM tarefas WHERE prazo_original IS NOT NULL`).catch(() => null),
      // null = tabela da migração 0093 ainda por criar: O09 e W04 ficam sem leitura.
      pool.query(`SELECT b.* FROM projeto_bloqueios b JOIN negocios n ON n.id = b.negocio_id WHERE n.deleted_at IS NULL`).catch(() => null),
      pool.query(`SELECT imovel_id, capital_necessario FROM analises WHERE activa = true`).catch(() => ({ rows: [] as any[] })),
      // null = colunas da migração 0094 ainda por aplicar: O04 e P07 ficam sem leitura.
      pool.query(`SELECT id, movimento, analise_final->'snapshot' AS analise, analise_referencia, previsao_rubricas, previsao_atualizada_em FROM negocios WHERE deleted_at IS NULL AND analise_final IS NOT NULL`).catch(() => null),
      pool.query(`SELECT negocio_id, rubrica_analise, fase_id, custo_mensal FROM despesas WHERE negocio_id IS NOT NULL`).catch(() => ({ rows: [] as any[] })),
    ]);
    // Tipo explícito: sem ele o deno check rejeitava cada filter/map sobre a lista.
    const imoveisAll: any[] = imoveisRaw;
    const investidores = investidoresRaw.filter(isInvestidorPrincipal);
    const capConfirmado = capitalConfirmado(investidores);
    const ciRows = ci.rows, iiRows = ii.rows.filter((r: any) => ehChamada(r.canal)), piRows = pi.rows;
    const idsNegocios = new Set(negocios.map((n: any) => n.id));

    const now = new Date(), Y = now.getFullYear(), MM = now.getMonth();
    function range(p: string, off = 0): [Date, Date] {
      if (p === "semana") {
        const wd = now.getDay();
        const s = new Date(now); s.setDate(now.getDate() - (wd === 0 ? 6 : wd - 1) + off * 7); s.setHours(0, 0, 0, 0);
        const e = new Date(s); e.setDate(s.getDate() + 6); e.setHours(23, 59, 59, 999);
        return [s, e];
      }
      if (p === "mes") return [new Date(Y, MM + off, 1), new Date(Y, MM + off + 1, 0, 23, 59, 59, 999)];
      if (p === "trimestre") { const q = Math.floor(MM / 3) + off; return [new Date(Y, q * 3, 1), new Date(Y, q * 3 + 3, 0, 23, 59, 59, 999)]; }
      if (p === "semestre") { const h = Math.floor(MM / 6) + off; return [new Date(Y, h * 6, 1), new Date(Y, h * 6 + 6, 0, 23, 59, 59, 999)]; }
      return [new Date(Y + off, 0, 1), new Date(Y + off, 11, 31, 23, 59, 59, 999)];
    }
    // Intervalo exato do filtro do topo do Dashboard (?de=&ate=, semanas ISO);
    // sem ele, o período corrente. O anterior tem a mesma duração, logo antes.
    const dataQ = (v: string | undefined) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v || ""); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; };
    const deQ = dataQ(c.req.query("de")), ateQ = dataQ(c.req.query("ate"));
    let start: Date, end: Date, prevStart: Date, prevFim: Date;
    if (deQ && ateQ && ateQ >= deQ && ateQ.getTime() - deQ.getTime() <= 400 * 86400000) {
      start = deQ; end = new Date(ateQ.getFullYear(), ateQ.getMonth(), ateQ.getDate(), 23, 59, 59, 999);
      prevFim = new Date(start.getTime() - 1); prevStart = new Date(start.getTime() - (end.getTime() - start.getTime()) - 1);
    } else {
      [start, end] = range(periodo, 0);
      [prevStart, prevFim] = range(periodo, -1);
    }
    // Comparação justa: se o período ainda vai a meio, o anterior conta só o
    // mesmo número de dias (ex.: 1–19 set. contra 1–19 out.).
    const prevEnd = new Date(Math.min(prevFim.getTime(), prevStart.getTime() + (Math.min(now.getTime(), end.getTime()) - start.getTime())));
    const diasPeriodo = Math.max(1, (end as any - (start as any)) / 86400000);
    const mesesPeriodo = diasPeriodo / 30.44;
    const fatorAnual = 365 / diasPeriodo;

    const inP = (ds: any, s: Date, e: Date) => { if (!ds) return false; const d = new Date(ds); return !isNaN(d as any) && d >= s && d <= e; };
    const pctDelta = (cur: number, prev: number) => (prev > 0 ? round2((cur - prev) / prev * 100) : null);
    const avg = (arr: any[]) => { const v = arr.filter((x) => x != null && Number.isFinite(x)); return v.length ? round2(v.reduce((a, b) => a + b, 0) / v.length) : null; };
    const fechado = (i: any) => !!i.dataPropostaAceite;
    const ESTADOS_NEG = new Set(["Descartado", "Nao interessa", "Não interessa", "Cancelado"]);
    const lucroDe = (n: any) => n.lucroReal || n.lucroEstimado || 0;
    const comEscrituras = escrituraRegistada(negocios);
    const negFechouNoPeriodo = (n: any) => negocioFechado(n) && inP(n.dataEscrituraVenda, start, end);

    // ════════ PILAR 1 — ORIGINAÇÃO & FUNIL ════════
    const countIm = (s: Date, e: Date) => ({
      adicionados: imoveisAll.filter((i) => inP(i.dataAdicionado, s, e)).length,
      chamadas: imoveisAll.filter((i) => inP(i.dataChamada, s, e)).length,
      visitas: imoveisAll.filter((i) => inP(i.dataVisita, s, e)).length,
      em: imoveisAll.filter((i) => inP(i.dataEstudoMercado, s, e)).length,
      propostas: imoveisAll.filter((i) => inP(i.dataProposta, s, e)).length,
    });
    const imCur = countIm(start, end), imPrev = countIm(prevStart, prevEnd);
    const atividadeImoveis: any = {};
    for (const k of Object.keys(imCur)) atividadeImoveis[k] = { valor: (imCur as any)[k], delta: pctDelta((imCur as any)[k], (imPrev as any)[k]) };
    const backlogPorContactar = imoveisPorContactar(imoveisAll).length;

    const coorte = imoveisAll.filter((i) => inP(i.dataAdicionado, start, end));
    const cohortAdd = coorte.length;
    const comChamada = coorte.filter((i) => i.dataChamada).length;
    const comVisita = coorte.filter((i) => i.dataVisita).length;
    const comEstudo = coorte.filter((i) => i.dataEstudoMercado).length;
    const comProposta = coorte.filter((i) => i.dataProposta).length;
    const conversao = {
      chamada: cohortAdd > 0 ? round2(comChamada / cohortAdd * 100) : null,
      visita: cohortAdd > 0 ? round2(comVisita / cohortAdd * 100) : null,
      analise: cohortAdd > 0 ? round2(comEstudo / cohortAdd * 100) : null,
      proposta: cohortAdd > 0 ? round2(comProposta / cohortAdd * 100) : null,
    };
    const aprovacaoAnalise = comEstudo > 0 ? round2(comProposta / comEstudo * 100) : null;
    // G09 (PRC-1 v1.4): das propostas enviadas no período, quantas foram aceites.
    const propostasPeriodo = imoveisAll.filter((i: any) => inP(i.dataProposta, start, end));
    const taxaFecho = propostasPeriodo.length > 0 ? round2(propostasPeriodo.filter(fechado).length / propostasPeriodo.length * 100) : null;
    const origemMap: any = {};
    for (const i of coorte) { const o = i.origem || "Não registado"; origemMap[o] = (origemMap[o] || 0) + 1; }
    const origem = Object.entries(origemMap).map(([origem, total]) => ({ origem, total })).sort((a: any, b: any) => b.total - a.total);
    const contactados = imoveisContactados(imoveisAll, historicoRes.rows);
    const comContacto = coorte.filter((i: any) => contactados.has(i.id)).length;

    // ════════ PILAR 2 — UNIT ECONOMICS ════════
    const negPeriodo = negocios.filter(negFechouNoPeriodo);
    const dealsPeriodo = negPeriodo.length;
    const lucroLiquido = comEscrituras ? round2(negPeriodo.reduce((s: number, n: any) => s + lucroDe(n), 0)) : null;
    const lucroMedio = avg(negPeriodo.map((n: any) => lucroDe(n) || null));
    const margemPct = avg(negPeriodo.filter((n: any) => n.capitalTotal > 0).map((n: any) => lucroDe(n) / n.capitalTotal * 100));
    // "ROI médio" só faz sentido para modelos de compra-e-valoriza (CAEP,
    // Fix and Flip) — Wholesaling é cedência de posição com lucro = fee fixa,
    // não um retorno comparável, e diluía/distorcia esta média (achado da
    // auditoria: mesmo rótulo "ROI médio" a medir populações diferentes
    // consoante o ecrã). Mesma definição usada em /kpis/imoveis e em Métricas.
    const idsRoiElegivel = new Set(
      negocios.filter((n: any) => n.categoria === "CAEP" || n.categoria === "Fix and Flip")
        .flatMap((n: any) => n.imovel),
    );
    const imoveisRoiElegiveis = imoveisAll.filter((i: any) => idsRoiElegivel.has(i.id));
    const roiMedio = avg(imoveisRoiElegiveis.filter((i) => i.roi > 0).map((i) => i.roi));
    const roiAnualizadoMedio = avg(imoveisRoiElegiveis.filter((i) => i.roiAnualizado > 0).map((i) => i.roiAnualizado));
    const descontoMedio = avg(imoveisAll
      .filter((i) => inP(i.dataProposta, start, end) && i.askPrice > 0 && i.valorProposta > 0)
      .map((i) => (i.askPrice - i.valorProposta) / i.askPrice * 100));

    // ════════ PILAR 3 — VELOCIDADE & EFICIÊNCIA DO CAPITAL ════════
    const diasAteFechar = avg(imoveisAll.map((i) => {
      if (!i.dataAdicionado || !i.dataPropostaAceite) return null;
      const d = (new Date(i.dataPropostaAceite) as any - (new Date(i.dataAdicionado) as any)) / 86400000;
      return d >= 0 && d < 730 ? d : null;
    }));
    const throughput = comEscrituras ? round2(dealsPeriodo / mesesPeriodo) : null;
    const capitalPorNegocio: any = {};
    for (const r of piRows) { const k = r.negocio_id; capitalPorNegocio[k] = (capitalPorNegocio[k] || 0) + (Number(r.capital) || 0); }
    const negFechadosIds = new Set(negPeriodo.map((n: any) => n.id));
    const capitalRealizado = Object.entries(capitalPorNegocio).reduce((s: number, [nid, cap]: any) => s + (negFechadosIds.has(nid) ? cap : 0), 0);

    // ════════ PILAR 4 — CAPITAL & RELAÇÕES ════════
    const emParceria = ehParceria;
    const parceria = investidores.filter(emParceria);
    const capitalMobilizado = round2(parceria.reduce((s: number, i: any) => s + (i.montanteInvestido || 0), 0));
    const capitalTurns = comEscrituras && capitalMobilizado > 0 ? round2(capitalRealizado / capitalMobilizado * fatorAnual) : null;
    const churned = parceria.filter((i: any) => i.naoReinveste && inP(i.dataNaoReinveste, start, end));
    const capitalPerdido = round2(churned.reduce((s: number, i: any) => s + (i.montanteInvestido || 0), 0));
    const capitalPerdidoPct = capitalMobilizado > 0 ? round2(capitalPerdido / capitalMobilizado * 100) : null;
    const reinvestimento = parceria.length > 0 ? round2(parceria.filter((i: any) => (i.numeroNegocios || 0) > 1).length / parceria.length * 100) : null;
    const top3 = [...parceria].sort((a: any, b: any) => (b.montanteInvestido || 0) - (a.montanteInvestido || 0)).slice(0, 3).reduce((s: number, i: any) => s + (i.montanteInvestido || 0), 0);
    const concentracaoTop3 = capitalMobilizado > 0 ? round2(top3 / capitalMobilizado * 100) : null;
    const saidaInvestidores = parceria.length > 0 ? round2(churned.length / parceria.length * 100) : null;
    const taxaConvInvestidor = investidores.length > 0 ? round2(parceria.length / investidores.length * 100) : null;
    const ticketMedioSlot = avg(piRows.map((r: any) => Number(r.capital) || null));

    // ════════ PIPELINE PONDERADO POR PROBABILIDADE ════════
    const probDe = (i: any) => i.dataProposta ? 0.6 : i.dataEstudoMercado ? 0.4 : i.dataVisita ? 0.25 : i.dataChamada ? 0.1 : i.dataAdicionado ? 0.05 : 0;
    const lucroEstNegPorImovel: any = {};
    for (const n of negocios) { const iid = Array.isArray(n.imovel) ? n.imovel[0] : null; if (iid) lucroEstNegPorImovel[iid] = (n.lucroEstimado || 0); }
    const pipelinePonderado = round2(imoveisAll
      .filter((i) => !ESTADOS_NEG.has(i.estado) && !i.dataPropostaAceite && i.dataAdicionado)
      .reduce((s: number, i: any) => {
        let lucroEst = lucroEstNegPorImovel[i.id] || 0;
        if (!lucroEst) lucroEst = Math.max(0, (i.valorVendaRemodelado || 0) - (i.askPrice || 0) - (i.custoObra || 0));
        return s + lucroEst * probDe(i);
      }, 0));

    // ════════ ATIVIDADE / CANAIS ════════
    const isChamada = (canal: any) => /chamada|telefone|call/i.test(canal || "");
    const consChamadas = ciRows.filter((r: any) => isChamada(r.canal) && inP(r.data_hora, start, end)).length;
    const consChamadasSomnium = ciRows.filter((r: any) => isChamada(r.canal) && r.direcao === "Enviado" && inP(r.data_hora, start, end)).length;
    const consNovos = consultores.filter((cc: any) => inP(cc.dataInicio, start, end)).length;
    const isDirecaoResposta = (direcao: any) => direcao === "Recebido" || direcao === "Resposta";
    const temposRespostaHoras: number[] = [];
    const ciPorConsultor: any = {};
    for (const r of ciRows) { (ciPorConsultor[r.consultor_id] ||= []).push(r); }
    for (const lista of Object.values(ciPorConsultor) as any[][]) {
      for (let i = 0; i < lista.length; i++) {
        if (lista[i].direcao === "Enviado") {
          const resp = lista.slice(i + 1).find((x: any) => isDirecaoResposta(x.direcao));
          if (resp) {
            const horas = (new Date(resp.data_hora).getTime() - new Date(lista[i].data_hora).getTime()) / 3600000;
            if (horas >= 0) temposRespostaHoras.push(horas);
          }
        }
      }
    }
    const taxaResposta24h = temposRespostaHoras.length > 0
      ? round2(temposRespostaHoras.filter((h) => h <= 24).length / temposRespostaHoras.length * 100) : null;
    const ultimoImovel: any = {};
    for (const i of imoveisAll) {
      if (!i.nomeConsultor || !i.dataAdicionado) continue;
      const t = new Date(i.dataAdicionado).getTime();
      if (!isNaN(t) && (!ultimoImovel[i.nomeConsultor] || t > ultimoImovel[i.nomeConsultor])) ultimoImovel[i.nomeConsultor] = t;
    }
    const parceiros = consultores.filter(ehConsultorParceiro);
    const consInativos60 = parceiros.filter((cc: any) => {
      const last = ultimoImovel[cc.nome] || (cc.dataInicio ? new Date(cc.dataInicio).getTime() : null);
      return last ? (Date.now() - last) / 86400000 > 60 : false;
    }).length;
    const parceirosInativos = parceiros.length > 0 ? round2(consInativos60 / parceiros.length * 100) : null;
    const imComConsultor = imoveisAll.filter((i) => i.nomeConsultor);
    const taxaConvConsultor = imComConsultor.length > 0 ? round2(imComConsultor.filter(fechado).length / imComConsultor.length * 100) : null;
    const ativacaoConsultor = consultores.length > 0 ? round2(consultores.filter((cc: any) => (cc.imoveisEnviados || 0) > 0).length / consultores.length * 100) : null;
    const tempoRespostaConsultor = avg(consultores.map((cc: any) => (cc.tempoMedioResposta != null ? Number(cc.tempoMedioResposta) : null)));
    const premium = consultores
      .map((cc: any) => ({ nome: cc.nome, lucroGerado: round2(cc.lucroGerado || 0), imoveis: cc.imoveisEnviados || 0 }))
      .filter((cc: any) => cc.lucroGerado > 0 || cc.imoveis > 0)
      .sort((a: any, b: any) => b.lucroGerado - a.lucroGerado || b.imoveis - a.imoveis)
      .slice(0, 5);
    const imovelOrigem: any = {}; for (const i of imoveisAll) imovelOrigem[i.id] = i.origem || "Não registado";
    const lucroFonteMap: any = {};
    for (const n of negPeriodo) { const iid = Array.isArray(n.imovel) ? n.imovel[0] : null; const o = imovelOrigem[iid] || "Não registado"; lucroFonteMap[o] = (lucroFonteMap[o] || 0) + lucroDe(n); }
    const lucroPorFonte = Object.entries(lucroFonteMap).map(([origem, lucro]: any) => ({ origem, lucro: round2(lucro) })).filter((x: any) => x.lucro > 0).sort((a: any, b: any) => b.lucro - a.lucro).slice(0, 5);

    // G55: hora (Lisboa) com maior taxa de atendimento das chamadas no período.
    // Só conta chamadas com hora registada (as de 00:00 UTC vêm sem hora) e horas com 3+ chamadas.
    const porHora: Record<number, { t: number; a: number }> = {};
    for (const r of iiRows as any[]) {
      if (r.canal !== "Chamada" || !inP(r.data_hora, start, end)) continue;
      const s = String(r.data_hora || "");
      if (s.length <= 10 || /T00:00(:00(\.000)?)?Z?$/.test(s)) continue;
      const d = new Date(s); if (isNaN(d.getTime())) continue;
      const h = Number(new Intl.DateTimeFormat("pt-PT", { hour: "2-digit", hourCycle: "h23", timeZone: "Europe/Lisbon" }).format(d));
      porHora[h] ??= { t: 0, a: 0 }; porHora[h].t++; if (r.resultado === "Feito") porHora[h].a++;
    }
    const horas = Object.entries(porHora).map(([h, v]) => ({ hora: Number(h), total: v.t, atendidas: v.a, taxa: Math.round(v.a / v.t * 100) }));
    const melhorHora = horas.filter(x => x.total >= 3).sort((a, b) => b.taxa - a.taxa || b.total - a.total)[0] || null;
    const coldCalls = iiRows.filter((r: any) => r.finalidade === "cold_call" && inP(r.data_hora, start, end)).length;
    const coldPrev = iiRows.filter((r: any) => r.finalidade === "cold_call" && inP(r.data_hora, prevStart, prevEnd)).length;
    const discoveryCalls = iiRows.filter((r: any) => r.finalidade === "discovery" && inP(r.data_hora, start, end)).length;
    const followUpCalls = iiRows.filter((r: any) => r.finalidade === "follow_up" && inP(r.data_hora, start, end)).length;
    const discoveryPrev = iiRows.filter((r: any) => r.finalidade === "discovery" && inP(r.data_hora, prevStart, prevEnd)).length;
    const followUpPrev = iiRows.filter((r: any) => r.finalidade === "follow_up" && inP(r.data_hora, prevStart, prevEnd)).length;
    const invNovos = investidores.filter((i: any) => inP(i.dataPrimeiroContacto, start, end)).length;
    // Variação vs período anterior das restantes métricas de fluxo (contagens no período).
    const prevDe = {
      novosInvestidores: investidores.filter((i: any) => inP(i.dataPrimeiroContacto, prevStart, prevEnd)).length,
      chamadasConsultor: ciRows.filter((r: any) => isChamada(r.canal) && inP(r.data_hora, prevStart, prevEnd)).length,
      chamadasSomnium: ciRows.filter((r: any) => isChamada(r.canal) && r.direcao === "Enviado" && inP(r.data_hora, prevStart, prevEnd)).length,
      novosConsultores: consultores.filter((cc: any) => inP(cc.dataInicio, prevStart, prevEnd)).length,
    };

    // Funil da landing page (SOP-3.1), pela data de envio.
    const landing = await funilLanding(pool, start.toISOString().slice(0, 10), end.toISOString().slice(0, 10))
      .catch((e: any) => { console.error("[dashboard] funil landing:", e.message); return null; });

    return c.json({
      periodo,
      landing,
      intervalo: { de: start.toISOString().slice(0, 10), ate: end.toISOString().slice(0, 10) },
      fecho: { negociosFechados: comEscrituras ? dealsPeriodo : null },
      obras: {
        negociosAtivos: negocios.filter((n: any) => !negocioFechado(n)).length,
        negociosTotal: negocios.length,
        comAnaliseFinal: analisesRes.rows.filter((r: any) => idsNegocios.has(r.id)).length,
        custoReal: round2(custoRealObra(despesas, idsNegocios)),
        fases: resumoFases(fasesRes.rows.filter((f: any) => idsNegocios.has(f.negocio_id))),
        projetos: resumoProjetos(negocios, fasesRes.rows, despesas),
        bloqueios: bloqueiosRes ? resumoBloqueios(bloqueiosRes.rows) : null,
        custoFinal: custoRes ? custoFinalProjetos(custoRes.rows, despesasProjetoRes.rows, new Set(negocios.filter((n: any) => !negocioFechado(n)).map((n: any) => n.id))) : null,
      },
      funil: {
        atividade: atividadeImoveis,
        backlogPorContactar,
        dealFlow: cohortAdd,
        aprovacaoAnalise, chegamProposta: conversao.proposta, taxaFecho,
        conversao, origem,
        chamadaVisita: comChamada > 0 ? round2(comVisita / comChamada * 100) : null,
        visitaProposta: comVisita > 0 ? round2(comProposta / comVisita * 100) : null,
        chamadasCobertura: { com: imoveisAll.filter((i) => i.dataChamada).length, total: imoveisAll.length },
        diasNaFase: diasNaFase(imoveisAll, historicoRes.rows),
        contactoEfetivo: cohortAdd > 0 ? { pct: round2(comContacto / cohortAdd * 100), com: comContacto, total: cohortAdd } : null,
        motivosPerda: motivosPerda(imoveisAll),
        cumprimentoTarefas: tarefasRes ? cumprimentoTarefas(tarefasRes.rows, start, end) : null,
      },
      economia: { lucroLiquido, lucroMedio, margemPct, roiMedio, roiAnualizadoMedio, descontoMedio },
      velocidade: { diasAteFechar, capitalTurns, throughput },
      capital: {
        confirmado: capConfirmado, financiamento: faltaFinanciamento(imoveisAll, analisesAtivasRes.rows, capConfirmado.valido),
        mobilizado: capitalMobilizado, capacidadeDeclarada: round2(capacidadeDeclarada(investidores)), parceria: contagemParceria(investidores),
        reinvestimento, concentracaoTop3, capitalPerdido, capitalPerdidoPct,
        saidaInvestidores, taxaConvInvestidor, ticketMedioSlot,
      },
      pipelinePonderado,
      atividade: {
        melhorHoraAtendimento: melhorHora ? { ...melhorHora, porHora: horas.sort((a, b) => a.hora - b.hora) } : null,
        coldCalls: { valor: coldCalls, delta: pctDelta(coldCalls, coldPrev) },
        discoveryCalls: { valor: discoveryCalls, delta: pctDelta(discoveryCalls, discoveryPrev) },
        followUpCalls: { valor: followUpCalls, delta: pctDelta(followUpCalls, followUpPrev) },
        novosInvestidores: invNovos,
        chamadasConsultor: consChamadas, chamadasSomnium: consChamadasSomnium, novosConsultores: consNovos,
        deltas: {
          novosInvestidores: pctDelta(invNovos, prevDe.novosInvestidores),
          chamadasConsultor: pctDelta(consChamadas, prevDe.chamadasConsultor),
          chamadasSomnium: pctDelta(consChamadasSomnium, prevDe.chamadasSomnium),
          novosConsultores: pctDelta(consNovos, prevDe.novosConsultores),
        },
      },
      consultores: {
        taxaConversao: taxaConvConsultor, parceirosInativos, ativacao: ativacaoConsultor, tempoResposta: tempoRespostaConsultor,
        taxaResposta24h, respostas24h: respostas24h(ciRows),
        premium, lucroPorFonte,
      },
      updatedAt: new Date().toISOString(),
    });
  } catch (err: any) {
    console.error("[comercial/dashboard]", err.message);
    return c.json({ error: err.message }, 500);
  }
});

// ════════════════════════════════════════════════════════════════
// MARKETING
// ════════════════════════════════════════════════════════════════
async function kpisMarketing() {
  const { ano, month } = getMesAtual();
  const campanhas = await getCampanhas();

  const doMes = campanhas.filter((c2) => isMonth(c2.dataInicio, ano, month));
  const ativas = campanhas.filter((c2) => c2.status === "Ativa");

  const investimentoTotal = doMes.reduce((s, c2) => s + c2.investimento, 0);
  const leadsGerados = doMes.reduce((s, c2) => s + c2.leadsGerados, 0);
  const sql = doMes.reduce((s, c2) => s + c2.leadsQualificados, 0);
  const receitaAtribuida = doMes.reduce((s, c2) => s + c2.receitaAtribuida, 0);
  const cpl = leadsGerados > 0 ? round2(investimentoTotal / leadsGerados) : 0;
  const taxaQualificacao = leadsGerados > 0 ? round2(sql / leadsGerados * 100) : 0;
  const roi = investimentoTotal > 0 ? round2((receitaAtribuida - investimentoTotal) / investimentoTotal * 100) : 0;

  return { leadsGerados, cpl, sql, taxaQualificacao, receitaAtribuida: round2(receitaAtribuida), roi, campanhasAtivas: ativas.slice(0, 10) };
}

app.get("/kpis/marketing", endpointCache(300000), async (c: any) => {
  try {
    return c.json(await kpisMarketing());
  } catch (err: any) {
    console.error("[marketing]", err.message);
    return c.json({ error: err.message }, 500);
  }
});

app.get("/marketing/historico", async (c: any) => {
  try {
    const campanhas = await getCampanhas();
    const now = new Date();

    // Leads por mês (últimos 12)
    const meses: any[] = [];
    for (let i = 11; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const ano = d.getFullYear();
      const month = d.getMonth() + 1;
      const label = `${MES_ABREV[d.getMonth()]} ${String(ano).slice(2)}`;
      const camp = campanhas.filter((c2) => isMonth(c2.dataInicio, ano, month));
      const invest = camp.reduce((s, c2) => s + c2.investimento, 0);
      const leads = camp.reduce((s, c2) => s + c2.leadsGerados, 0);
      meses.push({
        label,
        leads,
        sql: camp.reduce((s, c2) => s + c2.leadsQualificados, 0),
        investimento: round2(invest),
        receita: round2(camp.reduce((s, c2) => s + c2.receitaAtribuida, 0)),
        cpl: leads > 0 ? round2(invest / leads) : 0,
      });
    }

    // Performance por canal
    const porCanal: Record<string, any> = {};
    for (const c2 of campanhas) {
      const k = c2.canal ?? "Outro";
      if (!porCanal[k]) porCanal[k] = { investimento: 0, leads: 0, sql: 0, receita: 0 };
      porCanal[k].investimento += c2.investimento;
      porCanal[k].leads += c2.leadsGerados;
      porCanal[k].sql += c2.leadsQualificados;
      porCanal[k].receita += c2.receitaAtribuida;
    }
    const canais = Object.entries(porCanal).map(([canal, v]: [string, any]) => ({
      canal,
      investimento: round2(v.investimento),
      leads: v.leads,
      sql: v.sql,
      receita: round2(v.receita),
      roi: v.investimento > 0 ? round2((v.receita - v.investimento) / v.investimento * 100) : 0,
      cpl: v.leads > 0 ? round2(v.investimento / v.leads) : 0,
    })).sort((a, b) => b.leads - a.leads);

    return c.json({ meses, canais });
  } catch (err: any) {
    console.error("[marketing/historico]", err.message);
    return c.json({ error: err.message }, 500);
  }
});

// ════════════════════════════════════════════════════════════════
// OPERAÇÕES
// ════════════════════════════════════════════════════════════════
async function kpisOperacoes() {
  const { ano, month } = getMesAtual();
  const obras = await getObras();

  const obrasAtivas = obras.filter((o) => o.status === "Em curso");
  const obrasConcluidas = obras.filter((o) => o.status === "Concluída" && isMonth(o.dataFimReal, ano, month));
  const noPrazo = obrasConcluidas.filter((o) => o.dataFimReal && o.dataFimPrevista && o.dataFimReal <= o.dataFimPrevista).length;
  const percentNoPrazo = obrasConcluidas.length > 0 ? round2(noPrazo / obrasConcluidas.length * 100) : 0;
  const desvioVals = obras.filter((o) => o.status === "Concluída" && o.desvioPct !== 0).map((o) => o.desvioPct);
  const desvioMedio = desvioVals.length > 0 ? round2(desvioVals.reduce((s, v) => s + v, 0) / desvioVals.length) : 0;

  // Valor total em carteira
  const valorCarteira = obrasAtivas.reduce((s, o) => s + o.orcamentoAprovado, 0);
  // Nº não conformidades abertas
  const naoConformidades = obrasAtivas.reduce((s, o) => s + o.naoConformidades, 0);
  // Taxa de faturação de obras (valor faturado / orçamento)
  const totalOrcado = obrasAtivas.reduce((s, o) => s + o.orcamentoAprovado, 0);
  const totalFaturado = obrasAtivas.reduce((s, o) => s + o.valorFaturado, 0);
  const taxaFaturacao = totalOrcado > 0 ? round2(totalFaturado / totalOrcado * 100) : 0;

  return {
    obrasAtivas: obrasAtivas.length,
    obrasConcluidas: obrasConcluidas.length,
    percentNoPrazo,
    desvioMedio,
    valorCarteira: round2(valorCarteira),
    naoConformidades,
    taxaFaturacao,
    obrasAtivasLista: obrasAtivas.slice(0, 10),
  };
}

app.get("/kpis/operacoes", endpointCache(300000), async (c: any) => {
  try {
    return c.json(await kpisOperacoes());
  } catch (err: any) {
    console.error("[operacoes]", err.message);
    return c.json({ error: err.message }, 500);
  }
});

app.get("/operacoes/historico", async (c: any) => {
  try {
    const obras = await getObras();
    const now = new Date();

    // Obras concluídas por mês (últimos 12)
    const meses: any[] = [];
    for (let i = 11; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      const ano = d.getFullYear();
      const month = d.getMonth() + 1;
      const label = `${MES_ABREV[d.getMonth()]} ${String(ano).slice(2)}`;
      const conc = obras.filter((o) => o.status === "Concluída" && isMonth(o.dataFimReal, ano, month));
      const inic = obras.filter((o) => isMonth(o.dataInicioPrevista, ano, month));
      meses.push({
        label,
        concluidas: conc.length,
        iniciadas: inic.length,
        valorConcluido: round2(conc.reduce((s, o) => s + o.orcamentoAprovado, 0)),
        desvioMedio: conc.length > 0 ? round2(conc.reduce((s, o) => s + o.desvioPct, 0) / conc.length) : 0,
      });
    }

    // Por tipo de obra
    const porTipo: Record<string, any> = {};
    for (const o of obras) {
      const k = o.tipoObra ?? "Outro";
      if (!porTipo[k]) porTipo[k] = { count: 0, valor: 0 };
      porTipo[k].count++;
      porTipo[k].valor += o.orcamentoAprovado;
    }
    const tipos = Object.entries(porTipo).map(([name, v]: [string, any]) => ({ name, count: v.count, valor: round2(v.valor) })).sort((a, b) => b.count - a.count);

    // Status actual
    const STATUS_LIST = ["Planeada", "Em curso", "Pausada", "Concluída", "Cancelada"];
    const porStatus = STATUS_LIST.map((s) => ({ status: s, count: obras.filter((o) => o.status === s).length })).filter((s) => s.count > 0);

    return c.json({ meses, tipos, porStatus });
  } catch (err: any) {
    console.error("[operacoes/historico]", err.message);
    return c.json({ error: err.message }, 500);
  }
});

// ════════════════════════════════════════════════════════════════
// DASHBOARD CENTRAL — fan-out (composicao directa, sem HTTP loopback)
// ════════════════════════════════════════════════════════════════
app.get("/kpis", async (c: any) => {
  try {
    const regiao = regiaoFrom(c);
    // NOTA: o Express compunha tambem analises via internalGet('/api/crm/analises-kpis'),
    // que pertence ao router CRM (fora do ambito desta funcao). O internalGet original
    // devolve {} em caso de erro; replicamos esse fallback.
    const [financeiro, comercial, marketing, operacoes, cashflow] = await Promise.all([
      kpisFinanceiro(regiao),
      kpisComercial(regiao),
      kpisMarketing(),
      kpisOperacoes(),
      financeiroCashflow(regiao),
    ]);
    const analises = {};
    const payload = {
      financeiro: { ...financeiro, cashflow, analises },
      comercial,
      marketing,
      operacoes,
      updatedAt: new Date().toISOString(),
    };
    return c.json(payload);
  } catch (err: any) {
    return c.json({ error: err.message }, 500);
  }
});

// ════════════════════════════════════════════════════════════════
// CASH FLOW PROJETADO — Projeção mensal
// ════════════════════════════════════════════════════════════════
app.get("/financeiro/projecao", endpointCache(300000), async (c: any) => {
  try {
    const [negocios, despesas] = await Promise.all([getNegócios(), getDespesas()]);
    const now = new Date();

    const burnRate = calcBurnRateMensal(despesas);
    const despesasAnuais = despesasDaEmpresa(despesas).filter((d) => d.timing === "Anual");

    // Projeção: próximos 12 meses
    const meses: any[] = [];
    let saldoAcumulado = 0;

    for (let i = 0; i < 12; i++) {
      const d = new Date(now.getFullYear(), now.getMonth() + i, 1);
      const ano = d.getFullYear();
      const month = d.getMonth() + 1;
      const label = `${MES_ABREV[d.getMonth()]} ${String(ano).slice(2)}`;

      // Entradas previstas
      let totalEntradas = 0;
      let dealCount = 0;
      const negociosContados = new Set();

      for (const n of negocios) {
        if (!n.pagamentoEmFalta) continue;
        const pags = n.pagamentosFaseados || [];
        const pagsMes = pags.filter((p: any) => {
          if (p.recebido || !p.data) return false;
          const dt = new Date(p.data);
          return dt.getFullYear() === ano && dt.getMonth() + 1 === month;
        });
        if (pagsMes.length > 0) {
          totalEntradas += pagsMes.reduce((s: number, p: any) => s + (parseFloat(p.valor) || 0), 0);
          if (!negociosContados.has(n.id)) {
            dealCount++;
            negociosContados.add(n.id);
          }
        } else if (pags.length === 0) {
          // Sem faseados — usar data estimada como antes
          const data = n.dataEstimada ?? n.dataVenda;
          if (!data) continue;
          const dt = new Date(data);
          if (dt.getFullYear() === ano && dt.getMonth() + 1 === month) {
            totalEntradas += n.lucroEstimado;
            dealCount++;
          }
        }
      }
      totalEntradas = round2(totalEntradas);

      // Saídas: burn rate + despesas anuais que caem neste mês
      let totalSaidas = burnRate;
      for (const da of despesasAnuais) {
        if (da.data) {
          const dda = new Date(da.data);
          if (dda.getMonth() + 1 === month) totalSaidas += da.custoAnual || da.custoMensal || 0;
        }
      }
      totalSaidas = round2(totalSaidas);

      const liquido = round2(totalEntradas - totalSaidas);
      saldoAcumulado = round2(saldoAcumulado + liquido);

      meses.push({ label, entradas: totalEntradas, saidas: totalSaidas, liquido, saldoAcumulado, deals: dealCount });
    }

    // Break-even
    const despesasAnuaisTotal = round2(burnRate * 12 + despesasAnuais.reduce((s, d) => s + (d.custoAnual || 0), 0));
    const lucroMedioDeal = negocios.length > 0 ? round2(negocios.reduce((s, n) => s + n.lucroEstimado, 0) / negocios.length) : 0;
    const dealsParaBreakEven = lucroMedioDeal > 0 ? Math.ceil(despesasAnuaisTotal / lucroMedioDeal) : null;

    // P&L simplificado
    const receitaTotal = round2(negocios.reduce((s, n) => s + n.lucroReal, 0));
    const receitaEstimada = round2(negocios.reduce((s, n) => s + n.lucroEstimado, 0));
    const despesasTotalAno = despesasAnuaisTotal;
    const resultadoLiquido = round2(receitaTotal - (burnRate * (now.getMonth() + 1)));
    const resultadoEstimado = round2(receitaEstimada - despesasTotalAno);

    return c.json({
      projecao: meses,
      burnRate,
      breakEven: { despesasAnuais: despesasAnuaisTotal, lucroMedioDeal, dealsNecessarios: dealsParaBreakEven },
      pl: {
        receitaReal: receitaTotal,
        receitaEstimada,
        despesasAteAgora: round2(burnRate * (now.getMonth() + 1)),
        despesasAnuaisTotal,
        resultadoLiquido,
        resultadoEstimado,
        mesesDecorridos: now.getMonth() + 1,
      },
    });
  } catch (err: any) {
    console.error("[financeiro/projecao]", err.message);
    return c.json({ error: err.message }, 500);
  }
});

// ════════════════════════════════════════════════════════════════
// MÉTRICAS — Framework completo Wholesaling / Fix & Flip
// ════════════════════════════════════════════════════════════════
app.get("/metricas", async (c: any) => {
  try {
    const regiao = regiaoFrom(c);
    const [imoveis, negocios, investidoresRaw, consultoresRaw, despesas, visitas, projetoInvestidores, reunioesInvestidor, vistoriasObra] = await Promise.all([
      getImóveis({ regiao }).catch(() => [] as any[]),
      getNegócios({ regiao }),
      getInvestidores({ regiao }),
      getConsultores({ regiao }).catch(() => [] as any[]),
      getDespesas({ regiao }).catch(() => [] as any[]),
      getVisitas({ regiao }).catch(() => [] as any[]),
      getProjetoInvestidores({ regiao }).catch(() => [] as any[]),
      getReunioesInvestidor({ regiao }).catch(() => [] as any[]),
      getVistoriasObra({ regiao }).catch(() => [] as any[]),
    ]);
    // Excluir cópias duplicadas (Ativo/Passivo) para não contar a mesma pessoa duas vezes
    const investidores = investidoresRaw.filter(isInvestidorPrincipal);

    const { ano, month } = getMesAtual();
    const now = new Date();

    // Normalização: suporta nomes antigos e novos do Notion em simultâneo
    const ESTADOS_NEGATIVOS_SET = new Set([
      "Descartado", "Nao interessa", "Não interessa", "Cancelado",
    ]);
    const ESTADOS_AVANCADOS_SET = new Set([
      "Visita Marcada", "Necessidade de Visita",
      "Follow UP", "Follow Up após proposta",
      "Estudo de VVR",
      "Enviar proposta ao investidor",
      "Criar Proposta ao Proprietário", "Enviar proposta ao Proprietário",
      "Em negociação", "Proposta aceite", "Reservado",
      "Wholesaling", "Negócio em Curso", "CAEP", "Fix and Flip",
    ]);
    const ESTADOS_PARCERIA = new Set([
      "Parceria", "Investidor em parceria", "Em Parceria", "Investidor Ativo",
    ]);
    const ESTADOS_PROPOSTA_INV = new Set([
      "Aguardar Oportunidades", "Parceria", "Investidor Qualificado em Carteira", "Investidor em espera", "Classificado", "Qualificado",
      "Em Qualificacao", "Em Qualificação",
      "Proposta Enviada", "Em Negociacao", "Em Negociação", "Negociação de Deal",
      "Investidor em parceria", "Em Parceria", "Investidor Ativo",
    ]);
    const ESTADOS_PIPELINE_INV = new Set([
      "Por contactar", "Pendente de Aprovação",
      "Potencial", "Potencial Investidor",
      "Marcar Call", "Marcar call",
      "Discovery call marcada", "Call Marcada", "Call marcada",
      "Follow Up", "Classificado", "Investidor em espera", "Investidor Qualificado em Carteira",
    ]);

    const imoveisAtivos = imoveis.filter((i) => !ESTADOS_NEGATIVOS_SET.has(i.estado));
    const imoveisDescartados = imoveis.filter((i) => ESTADOS_NEGATIVOS_SET.has(i.estado));
    const imoveisDoMes = imoveis.filter((i) => isMonth(i.dataAdicionado, ano, month));

    // ── PIPELINE 1 — Imóveis ────────────────────────────────────
    const leadsGerados = imoveis.length;
    const analisados = imoveis.filter((i) => ESTADOS_AVANCADOS_SET.has(i.estado) || !!i.dataEstudoMercado).length;
    const propostasEnviadas = imoveis.filter((i) => !!i.dataProposta).length;
    const contratosAssinados = negocios.length;
    const escriturasConcluidas = negocios.filter((n) => n.fase === "Vendido").length;

    const taxaConversaoP1 = leadsGerados > 0 ? round2(contratosAssinados / leadsGerados * 100) : 0;

    const spreads = imoveis
      .filter((i) => i.askPrice > 0 && i.valorProposta > 0)
      .map((i) => (i.askPrice - i.valorProposta) / i.askPrice * 100);
    const spreadMedio = avg(spreads);

    const descontosCAEP = imoveis
      .filter((i) => i.valorVendaRemodelado > 0 && i.valorProposta > 0)
      .map((i) => (i.valorVendaRemodelado - i.valorProposta) / i.valorVendaRemodelado * 100);
    const descontoMercado = avg(descontosCAEP);

    const imoveisFF = imoveis.filter((i) => i.roi > 0);
    const abaixoLimiar = imoveisFF.length > 0 ? round2(imoveisFF.filter((i) => i.roi < 15).length / imoveisFF.length * 100) : null;

    const nDueDiligence = imoveis.filter((i) => i.estado === "Estudo de VVR").length;

    const temposNegociacao = imoveis
      .map((i) => daysBetween(i.dataChamada, i.dataPropostaAceite))
      .filter((v) => v != null && v < 365);
    const tempoMedioNegociacao = avg(temposNegociacao);

    const motivosDescarte: Record<string, number> = {};
    for (const i of imoveisDescartados) {
      const m = i.motivoDescarte ?? "Não registado";
      motivosDescarte[m] = (motivosDescarte[m] ?? 0) + 1;
    }

    const descarteOrigem: Record<string, any> = {};
    for (const i of imoveis) {
      const o = i.origem ?? "Outro";
      if (!descarteOrigem[o]) descarteOrigem[o] = { total: 0, descartados: 0 };
      descarteOrigem[o].total++;
      if (ESTADOS_NEGATIVOS_SET.has(i.estado)) descarteOrigem[o].descartados++;
    }
    const descarteOrigemList = Object.entries(descarteOrigem).map(([origem, v]: [string, any]) => ({
      origem, total: v.total, descartados: v.descartados,
      taxaDescarte: round2(v.descartados / v.total * 100),
    })).sort((a, b) => b.taxaDescarte - a.taxaDescarte);

    const modeloCount: Record<string, number> = { "Wholesaling": 0, "Fix and Flip": 0, "Mediação Imobiliária": 0, "Não definido": 0 };
    for (const i of imoveisAtivos) {
      const m = i.modeloNegocio ?? "Não definido";
      modeloCount[m] = (modeloCount[m] ?? 0) + 1;
    }

    // ── PIPELINE 2 — Consultores (derivado de Faturação) ────────
    const porCategoria: Record<string, any> = {};
    for (const n of negocios) {
      const k = n.categoria ?? "Outro";
      if (!porCategoria[k]) porCategoria[k] = { count: 0, lucroEst: 0, lucroReal: 0, fechados: 0 };
      porCategoria[k].count++;
      porCategoria[k].lucroEst += n.lucroEstimado;
      porCategoria[k].lucroReal += n.lucroReal;
      if (n.fase === "Vendido") porCategoria[k].fechados++;
    }
    const dealsPorCategoria = Object.entries(porCategoria).map(([cat, v]: [string, any]) => ({
      categoria: cat, count: v.count, fechados: v.fechados,
      lucroEst: round2(v.lucroEst), lucroReal: round2(v.lucroReal),
      lucroMedio: v.fechados > 0 ? round2(v.lucroReal / v.fechados) : null,
    }));

    const dealsComInvestidor = negocios.filter((n) => n.investidor.length > 0);
    const pctDealsCapitalPassivo = negocios.length > 0 ? round2(dealsComInvestidor.length / negocios.length * 100) : 0;

    const holdingPeriods = negocios
      .map((n) => daysBetween(n.dataCompra, n.dataVenda))
      .filter((v) => v != null && v > 0 && v < 730);
    const holdingMedio = avg(holdingPeriods);

    const negWholesaling = negocios.filter((n) => n.categoria === "Wholesaling");
    const negFF = negocios.filter((n) => ["Fix and Flip", "CAEP"].includes(n.categoria));
    const margemWholesaling = avg(negWholesaling.filter((n) => n.lucroReal > 0).map((n) => n.lucroReal));
    const margemFF = avg(negFF.filter((n) => n.lucroReal > 0).map((n) => n.lucroReal));

    const dealsMes = negocios.filter((n) => isMonth(n.dataVenda, ano, month) && n.fase === "Vendido");
    const receitaMes = round2(dealsMes.reduce((s, n) => s + n.lucroEstimado, 0));

    // ── PIPELINE 3 — Investidores ───────────────────────────────
    // Contactados = quem já teve contacto com sucesso, ou seja, saiu de "Por contactar"
    // (SOP 23 v3.0). Agendamentos e tentativas sem resposta não contam.
    const ESTADOS_NAO_CONTACTADO = new Set(["Enviada mensagem landing page", "Por contactar", "Pendente de Aprovação", "Potencial Investidor", "Marcar call", "Discovery call marcada", "Call marcada"]);
    const total = investidores.filter((i) => !ESTADOS_NAO_CONTACTADO.has(i.status)).length;
    const comReuniao = investidores.filter((i) => !!i.dataReuniao).length;
    const comNDA = investidores.filter((i) => i.ndaAssinado).length;
    const comCapital = investidores.filter((i) => i.montanteInvestido > 0).length;
    const emParceria = investidores.filter((i) => ESTADOS_PARCERIA.has(i.status));
    const comProposta = investidores.filter((i) => ESTADOS_PROPOSTA_INV.has(i.status)).length;
    // Funil pelas etapas do SOP 23 v3.1 (14/12/2026), em vez de reunião/proposta/NDA.
    const funilSop = await funilSop23(pool).catch(() => null);

    const capitalCaptado = round2(investidores.reduce((s, i) => s + i.montanteInvestido, 0));
    const investClassif = investidores.filter((i) => i.classificacao.some((c2: string) => ["A", "B"].includes(c2)));
    const capitalDisponivel = investClassif.length > 0
      ? round2(investClassif.reduce((s, i) => s + i.capitalMax, 0))
      : round2(emParceria.reduce((s, i) => s + i.capitalMax, 0));
    const ticketMedio = comCapital > 0
      ? round2(investidores.filter((i) => i.montanteInvestido > 0).reduce((s, i) => s + i.montanteInvestido, 0) / comCapital)
      : null;

    const taxaConversaoInv = total > 0 ? round2(emParceria.length / total * 100) : 0;

    const taxaRetencao = emParceria.length > 0
      ? round2(emParceria.filter((i) => i.numeroNegocios > 1).length / emParceria.length * 100)
      : null;

    const temposCaptacao = investidores
      .map((i) => daysBetween(i.dataPrimeiroContacto, i.dataCapitalTransferido))
      .filter((v) => v != null && v < 730);
    const tempoMedioCaptacao = avg(temposCaptacao);

    const lucroEntregue = negocios
      .filter((n) => n.investidor.length > 0 && n.fase === "Vendido")
      .reduce((s, n) => s + n.lucroReal, 0);
    const roiEntregue = capitalCaptado > 0 ? round2(lucroEntregue / capitalCaptado * 100) : null;

    const ltvPorInvestidor = investidores
      .filter((i) => i.montanteInvestido > 0)
      .map((i) => ({ nome: i.nome, ltv: i.montanteInvestido, negocios: i.numeroNegocios, status: i.status }))
      .sort((a, b) => b.ltv - a.ltv);

    const capitalAlocado = round2(
      imoveisAtivos
        .filter((i) => ["Wholesaling", "Negócio em Curso"].includes(i.estado))
        .reduce((s, i) => s + i.askPrice, 0),
    );

    const investEmPipeline = investidores.filter((i) => ESTADOS_PIPELINE_INV.has(i.status)).length;

    // ── TRANSVERSAIS ────────────────────────────────────────────
    const pipelineValue = round2(imoveisAtivos.reduce((s, i) => s + i.askPrice, 0));
    const ratioDealFlowCapital = capitalDisponivel > 0 ? round2(pipelineValue / capitalDisponivel) : null;

    const dealsFechados = negocios.filter((n) => n.fase === "Vendido" && n.lucroEstimado > 0);
    const cumpreProjeccao = dealsFechados.length > 0
      ? round2(dealsFechados.filter((n) => n.lucroReal >= n.lucroEstimado * 0.8).length / dealsFechados.length * 100)
      : null;

    const ciclosCompletos: any[] = [];
    for (const n of negocios.filter((n) => n.fase === "Vendido" && n.dataVenda)) {
      const imovelRel = imoveis.find((i) => n.imovel.includes(i.id));
      if (imovelRel?.dataAdicionado) {
        const dias = daysBetween(imovelRel.dataAdicionado, n.dataVenda);
        if (dias && dias > 0 && dias < 730) ciclosCompletos.push(dias);
      }
    }
    const velocidadeCicloCompleto = avg(ciclosCompletos);

    // "ROE" removido — era a mesma fórmula de roiEntregue, duplicada com nome diferente.

    const dealsSilmultaneos = negocios.filter((n) => n.fase !== "Vendido").length;

    // ════════════════════════════════════════════════════════════
    // TRACKER KPIs
    // ════════════════════════════════════════════════════════════
    const isQuarter = (dateStr: any, y: number, qq: number) => {
      if (!dateStr) return false;
      const d = new Date(dateStr);
      return d.getFullYear() === y && Math.ceil((d.getMonth() + 1) / 3) === qq;
    };
    const isSemester = (dateStr: any, y: number, s: number) => {
      if (!dateStr) return false;
      const d = new Date(dateStr);
      return d.getFullYear() === y && (s === 1 ? d.getMonth() < 6 : d.getMonth() >= 6);
    };
    const currentQuarter = Math.ceil(month / 3);
    const currentSemester = month <= 6 ? 1 : 2;
    const isThisWeek = (dateStr: any) => {
      if (!dateStr) return false;
      const d = new Date(dateStr);
      const diffDays = Math.floor(((now as any) - (d as any)) / 86400000);
      return diffDays >= 0 && diffDays < 7;
    };

    // ── 1.1 RECEITA / FATURAÇÃO ─────────────────────────────────
    const negWH = negocios.filter((n) => n.categoria === "Wholesaling");
    const negWHFechados = negWH.filter((n) => n.fase === "Vendido");
    const negWHFechadosAno = negWHFechados.filter((n) => isYear(n.dataVenda, ano));
    const whReceitaAnual = round2(negWHFechadosAno.reduce((s, n) => s + (n.lucroReal || n.lucroEstimado), 0));
    const whReceitaTrimestral = round2(negWHFechados
      .filter((n) => isQuarter(n.dataVenda, ano, currentQuarter))
      .reduce((s, n) => s + (n.lucroReal || n.lucroEstimado), 0));
    const whReceitaSemestral = round2(negWHFechados
      .filter((n) => isSemester(n.dataVenda, ano, currentSemester))
      .reduce((s, n) => s + (n.lucroReal || n.lucroEstimado), 0));
    const whLucros = negWHFechados.filter((n) => n.lucroReal > 0 || n.lucroEstimado > 0).map((n) => n.lucroReal || n.lucroEstimado);
    const whFaturacaoMedia = avg(whLucros);
    const whFaturacaoMinima = whLucros.length > 0 ? Math.min(...whLucros) : null;
    const whPctAcimaMedia = whLucros.length > 0 && whFaturacaoMedia
      ? round2(whLucros.filter((v) => v >= whFaturacaoMedia).length / whLucros.length * 100)
      : null;

    const negCAEP = negocios.filter((n) => n.categoria === "CAEP");
    const negCAEPFechados = negCAEP.filter((n) => n.fase === "Vendido");
    const negCAEPAno = negCAEPFechados.filter((n) => isYear(n.dataVenda, ano));
    const caepQuotaSomnium = negCAEP.map((n) => n.quotaSomnium || round2((n.lucroReal || n.lucroEstimado) * 0.267));
    const caepQuotaTotal = round2(caepQuotaSomnium.reduce((s, v) => s + v, 0));
    const caepQuotaMedia = avg(caepQuotaSomnium.filter((v) => v > 0));
    const caepFaturacaoAnual = round2(negCAEPAno.reduce((s, n) => s + (n.quotaSomnium || (n.lucroReal || n.lucroEstimado) * 0.267), 0));
    const caepFaturacaoMedia = avg(negCAEPFechados.map((n) => n.quotaSomnium || (n.lucroReal || n.lucroEstimado) * 0.267).filter((v) => v > 0));
    const caepDesviosPrazo = negCAEP
      .filter((n) => n.dataVenda && n.dataEstimada)
      .map((n) => ({ movimento: n.movimento, desvio: daysBetween(n.dataEstimada, n.dataVenda) }));
    const caepEstVsReal = negCAEPFechados
      .filter((n) => n.lucroEstimado > 0)
      .map((n) => ({ movimento: n.movimento, estimado: n.lucroEstimado, real: n.lucroReal, desvio: n.lucroReal > 0 ? round2((n.lucroReal - n.lucroEstimado) / n.lucroEstimado * 100) : null }));

    const trackerReceita = {
      wholesaling: {
        receitaAnual: whReceitaAnual, receitaTrimestral: whReceitaTrimestral,
        receitaSemestral: whReceitaSemestral,
        faturacaoMedia: whFaturacaoMedia, faturacaoMinima: whFaturacaoMinima,
        pctAcimaMedia: whPctAcimaMedia,
        acumuladoVsMeta: round2(whReceitaAnual / 50000 * 100),
        metaAnual: 50000, metaTrimestral: 12500, metaSemestral: 25000,
        nDeals: negWH.length, nFechados: negWHFechados.length,
      },
      caep: {
        quotaSomniumTotal: caepQuotaTotal, quotaMediaPorNegocio: caepQuotaMedia,
        faturacaoAnual: caepFaturacaoAnual, faturacaoMedia: caepFaturacaoMedia,
        acumuladoVsMeta: round2(caepFaturacaoAnual / 50000 * 100),
        metaAnual: 50000,
        desviosPrazo: caepDesviosPrazo, lucroEstVsReal: caepEstVsReal,
        nDeals: negCAEP.length, nFechados: negCAEPFechados.length,
      },
    };

    // ── 1.2 TAXA DE CONVERSÃO ───────────────────────────────────
    const imComChamada = imoveis.filter((i) => !!i.dataChamada).length;
    const imComVisita = imoveis.filter((i) => !!i.dataVisita).length;
    const imComProposta = imoveis.filter((i) => !!i.dataProposta).length;
    const imComFecho = contratosAssinados;
    const convImAddToChamada = leadsGerados > 0 ? round2(imComChamada / leadsGerados * 100) : null;
    const convImChamadaToVisita = imComChamada > 0 ? round2(imComVisita / imComChamada * 100) : null;
    const convImVisitaToProposta = imComVisita > 0 ? round2(imComProposta / imComVisita * 100) : null;
    const convImPropostaToFecho = imComProposta > 0 ? round2(imComFecho / imComProposta * 100) : null;
    const convImGlobal = leadsGerados > 0 ? round2(imComFecho / leadsGerados * 100) : null;
    const mixWH = negocios.length > 0 ? round2(negWH.length / negocios.length * 100) : null;
    const mixCAEP = negocios.length > 0 ? round2(negCAEP.length / negocios.length * 100) : null;

    // Métricas SOP 1 — Procura de Negócios (reutilizam estados/campos existentes, sem novo estado)
    const tempoRespostaMedioDias = avg(imoveis.map((i: any) => daysBetween(i.dataAdicionado, i.dataChamada)));
    const imoveisAnalisadosBase = imoveis.filter((i: any) => i.estado !== "Adicionado" && i.estado !== "Pendentes").length;
    const taxaQualificacao = imoveisAnalisadosBase > 0 ? round2(analisados / imoveisAnalisadosBase * 100) : null;
    const imComVisitaOuEstudo = imoveis.filter((i: any) => !!i.dataVisita || i.estado === "Estudo de VVR" || !!i.dataEstudoMercado).length;
    const convImChamadaToVisitaOuEstudo = imComChamada > 0 ? round2(imComVisitaOuEstudo / imComChamada * 100) : null;

    const invComReuniao = investidores.filter((i) => !!i.dataReuniao).length;
    const invClassificados = investidores.filter((i) => i.classificacao.length > 0).length;
    const invComInvestimento = investidores.filter((i) => i.montanteInvestido > 0).length;
    const convInvContactToReuniao = total > 0 ? round2(invComReuniao / total * 100) : null;
    const convInvReuniaoToClassif = invComReuniao > 0 ? round2(invClassificados / invComReuniao * 100) : null;
    const convInvClassifTo1st = invClassificados > 0 ? round2(invComInvestimento / invClassificados * 100) : null;
    const convInvGlobal = total > 0 ? round2(emParceria.length / total * 100) : null;

    const CONS_EM_PARCERIA = new Set(["Parceria", "Consultores em Parceria", "Acesso imoveis Off market"]);
    const CONS_ATIVOS_SET = new Set(["Discovery Call", "Follow Up", "Parceria", "Aberto Parcerias", "Follow up", "Follow Up", "Acesso imoveis Off market", "Consultores em Parceria"]);
    const consComCall = consultoresRaw.filter((c2) => !!c2.dataPrimeiraCall).length;
    const consAtivos = consultoresRaw.filter((c2) => CONS_ATIVOS_SET.has(c2.estatuto)).length;
    const consEmParceria = consultoresRaw.filter((c2) => CONS_EM_PARCERIA.has(c2.estatuto)).length;
    const consComNegocio = consultoresRaw.filter((c2) => c2.lucroGerado > 0 || c2.imoveisEnviados > 0).length;
    const consComNegocioFechado = consultoresRaw.filter((c2) => c2.lucroGerado > 0).length;
    const convConsContactToCall = consultoresRaw.length > 0 ? round2(consComCall / consultoresRaw.length * 100) : null;
    const convConsCallToAtivo = consComCall > 0 ? round2(consAtivos / consComCall * 100) : null;
    const convConsAtivoToNegocio = consAtivos > 0 ? round2(consComNegocio / consAtivos * 100) : null;
    const convConsGlobal = consultoresRaw.length > 0 ? round2(consComNegocioFechado / consultoresRaw.length * 100) : null;

    const trackerConversao = {
      imoveis: {
        addToChamada: convImAddToChamada, metaAddToChamada: 80,
        chamadaToVisita: convImChamadaToVisita, metaChamadaToVisita: 35,
        visitaToProposta: convImVisitaToProposta, metaVisitaToProposta: 50,
        propostaToFecho: convImPropostaToFecho, metaPropostaToFecho: 35,
        global: convImGlobal, metaGlobal: 6,
        mixWH, mixCAEP,
        tempoRespostaMedioDias, metaTempoRespostaMedioDias: 1,
        taxaQualificacao, metaTaxaQualificacao: 25,
        chamadaToVisitaOuEstudo: convImChamadaToVisitaOuEstudo, metaChamadaToVisitaOuEstudo: 15,
        totais: { leads: leadsGerados, chamadas: imComChamada, visitas: imComVisita, propostas: imComProposta, fechos: imComFecho },
      },
      investidores: {
        contactToReuniao: convInvContactToReuniao, metaContactToReuniao: 40,
        reuniaoToClassificado: convInvReuniaoToClassif, metaReuniaoToClassificado: 50,
        classificadoTo1st: convInvClassifTo1st, metaClassificadoTo1st: 30,
        global: convInvGlobal, metaGlobal: 15,
        totais: { contactos: total, reunioes: invComReuniao, classificados: invClassificados, investidores: invComInvestimento, emParceria: emParceria.length },
      },
      consultores: {
        contactToCall: convConsContactToCall, metaContactToCall: 70,
        callToAtivo: convConsCallToAtivo, metaCallToAtivo: 30,
        ativoToNegocio: convConsAtivoToNegocio, metaAtivoToNegocio: 50,
        global: convConsGlobal, metaGlobal: 5,
        totais: { contactos: consultoresRaw.length, calls: consComCall, ativos: consAtivos, comNegocio: consComNegocio, comFecho: consComNegocioFechado },
      },
    };

    // ── 1.3 TICKET MÉDIO ────────────────────────────────────────
    const whLucroMedio = avg(negWHFechados.filter((n) => n.lucroReal > 0).map((n) => n.lucroReal)) || whFaturacaoMedia;
    const whLucroMinimo = negWHFechados.filter((n) => n.lucroReal > 0).length > 0
      ? Math.min(...negWHFechados.filter((n) => n.lucroReal > 0).map((n) => n.lucroReal))
      : whFaturacaoMinima;

    const caepCapitalMedioPorNegocio = avg(negCAEP.filter((n) => n.capitalTotal > 0).map((n) => n.capitalTotal));
    const caepCapitalMedioPorInvestidor = (() => {
      const caps = negCAEP.filter((n) => n.capitalTotal > 0 && n.nInvestidores > 0);
      return avg(caps.map((n) => n.capitalTotal / n.nInvestidores));
    })();
    const caepNMedioInvestidores = avg(negCAEP.filter((n) => n.nInvestidores > 0).map((n) => n.nInvestidores));
    const caepLucroSobreCapital = (() => {
      const caps = negCAEP.filter((n) => n.capitalTotal > 0);
      const lucro = caps.reduce((s, n) => s + (n.quotaSomnium || (n.lucroReal || n.lucroEstimado) * 0.267), 0);
      const capital = caps.reduce((s, n) => s + n.capitalTotal, 0);
      return capital > 0 ? round2(lucro / capital * 100) : null;
    })();
    const caepLucroPorMes = (() => {
      const deals = negCAEP.filter((n) => n.dataCompra && n.dataVenda);
      return avg(deals.map((n) => {
        const meses = (daysBetween(n.dataCompra, n.dataVenda) as number) / 30;
        const quota = n.quotaSomnium || (n.lucroReal || n.lucroEstimado) * 0.267;
        return meses > 0 ? round2(quota / meses) : null;
      }).filter((v) => v != null));
    })();
    const caepRoiInvestidor = avg(investidores.filter((i) => i.roiInvestidor > 0).map((i) => i.roiInvestidor));
    const caepRoiAnualizadoInvestidor = avg(investidores.filter((i) => i.roiAnualizadoInvestidor > 0).map((i) => i.roiAnualizadoInvestidor));

    const consAskPriceMedio = avg(imoveis.filter((i) => i.nomeConsultor && i.askPrice > 0).map((i) => i.askPrice));
    const consLucroMedioGerado = avg(consultoresRaw.filter((c2) => c2.lucroGerado > 0).map((c2) => c2.lucroGerado));
    const pctNegociosViaConsultor = negocios.length > 0
      ? round2(negocios.filter((n) => n.consultorIds.length > 0).length / negocios.length * 100)
      : null;
    const rankingConsultores = consultoresRaw
      .filter((c2) => c2.lucroGerado > 0)
      .map((c2) => ({ nome: c2.nome, lucroGerado: c2.lucroGerado, classificacao: c2.classificacao }))
      .sort((a, b) => b.lucroGerado - a.lucroGerado);

    const trackerTicketMedio = {
      wholesaling: {
        lucroMedio: whLucroMedio, metaLucroMedio: 8333,
        lucroMinimo: whLucroMinimo, metaLucroMinimo: 5000, metaAlvo: 10000,
        pctAcimaMedia: whPctAcimaMedia,
      },
      caep: {
        capitalMedioPorNegocio: caepCapitalMedioPorNegocio,
        capitalMedioPorInvestidor: caepCapitalMedioPorInvestidor,
        nMedioInvestidores: caepNMedioInvestidores,
        lucroSomniumSobreCapital: caepLucroSobreCapital, metaLucroSobreCapital: 8,
        lucroSomniumPorMes: caepLucroPorMes, metaLucroPorMes: 2500,
        roiInvestidor: caepRoiInvestidor, metaRoiInvestidor: 20,
        roiAnualizadoInvestidor: caepRoiAnualizadoInvestidor,
      },
      consultores: {
        askPriceMedio: consAskPriceMedio,
        lucroMedioGerado: consLucroMedioGerado, metaLucroMedio: 8000,
        pctNegociosViaConsultor, metaPctViaConsultor: 40,
        rankingValor: rankingConsultores.slice(0, 10),
      },
    };

    // ── 1.4 MARGEM DE LUCRO ────────────────────────────────────
    const margensPorNegocio = negocios.map((n) => {
      const imovelRel = imoveis.find((i) => n.imovel.includes(i.id));
      const askPrice = imovelRel?.askPrice || 0;
      const margemBruta = askPrice > 0 ? round2((n.lucroEstimado || 0) / askPrice * 100) : null;
      const margemLiquida = margemBruta != null ? round2(margemBruta * 0.7975) : null; // IRC 19% + derrama 1,25%
      const desvioObra = n.custoRealObra > 0 && imovelRel?.custoObra > 0
        ? round2((n.custoRealObra - imovelRel.custoObra) / imovelRel.custoObra * 100)
        : null;
      return { movimento: n.movimento, categoria: n.categoria, margemBruta, margemLiquida, desvioObra };
    });

    // ── ROI médio do portfólio, por modelo e em conjunto ──
    // Usa o ROI e ROI anualizado calculados na Análise Financeira de cada imóvel
    // (imovel.roi / imovel.roiAnualizado — fonte única calcEngine, correta por modelo).
    // Estimado: todos os modelos elegíveis. Real: só F&F + CAEP fechados (Wholesaling
    // só considera estimado), ajustando o ROI projetado pelo rácio lucro real/estimado.
    const ROI_CATS_REAL = new Set(["Fix and Flip", "CAEP"]);
    const imovelComRoi = (n: any) => {
      for (const id of n.imovel) {
        const im = imoveis.find((i) => i.id === id);
        if (im && im.roi > 0) return im;
      }
      return null;
    };
    const mkBucket = () => ({ estTotal: [] as number[], estAnual: [] as number[], realTotal: [] as number[], realAnual: [] as number[] });
    const roiBuckets: Record<string, ReturnType<typeof mkBucket>> = { "Fix and Flip": mkBucket(), "CAEP": mkBucket(), "Wholesaling": mkBucket() };
    for (const n of negocios) {
      const b = roiBuckets[n.categoria];
      if (!b) continue;
      const im = imovelComRoi(n);
      if (!im) continue;
      b.estTotal.push(im.roi);
      if (im.roiAnualizado > 0) b.estAnual.push(im.roiAnualizado);
      if (ROI_CATS_REAL.has(n.categoria) && n.lucroReal > 0 && n.lucroEstimado > 0) {
        const ratio = n.lucroReal / n.lucroEstimado;
        const capitalImplicito = n.lucroEstimado / (im.roi / 100); // base de capital implícita da análise
        b.realTotal.push(round2(im.roi * ratio));
        const meses = (n.dataCompra && n.dataVenda) ? (daysBetween(n.dataCompra, n.dataVenda) as number) / 30 : null;
        const anual = (meses && meses > 0)
          ? anualizarRetorno(n.lucroReal, capitalImplicito, meses)
          : (im.roiAnualizado > 0 ? round2(im.roiAnualizado * ratio) : null);
        if (anual != null) b.realAnual.push(anual);
      }
    }
    const estStats = (b: ReturnType<typeof mkBucket>) => ({ total: avg(b.estTotal), anualizado: avg(b.estAnual), n: b.estTotal.length });
    const realStats = (b: ReturnType<typeof mkBucket>) => ({ total: avg(b.realTotal), anualizado: avg(b.realAnual), n: b.realTotal.length });
    const ff = roiBuckets["Fix and Flip"], cp = roiBuckets["CAEP"], whl = roiBuckets["Wholesaling"];
    const conjunto = {
      estTotal: [...ff.estTotal, ...cp.estTotal, ...whl.estTotal],
      estAnual: [...ff.estAnual, ...cp.estAnual, ...whl.estAnual],
      realTotal: [...ff.realTotal, ...cp.realTotal],
      realAnual: [...ff.realAnual, ...cp.realAnual],
    };
    const roiPortfolio = {
      conjunto: { estimado: estStats(conjunto), real: realStats(conjunto) },
      fixAndFlip: { estimado: estStats(ff), real: realStats(ff) },
      caep: { estimado: estStats(cp), real: realStats(cp) },
      wholesalling: { estimado: estStats(whl) }, // só estimado
    };

    const trackerMargem = {
      roiPortfolio,
      wholesaling: {
        margemBrutaMedia: avg(margensPorNegocio.filter((m) => m.categoria === "Wholesaling" && m.margemBruta != null).map((m) => m.margemBruta)),
        margemLiquidaMedia: avg(margensPorNegocio.filter((m) => m.categoria === "Wholesaling" && m.margemLiquida != null).map((m) => m.margemLiquida)),
        desvioObraMedia: avg(margensPorNegocio.filter((m) => m.categoria === "Wholesaling" && m.desvioObra != null).map((m) => m.desvioObra)),
      },
      caep: {
        roiMedio: avg(negCAEP.filter((n) => n.capitalTotal > 0).map((n) => {
          const lucro = n.lucroReal || n.lucroEstimado;
          return lucro > 0 ? round2(lucro / n.capitalTotal * 100) : null;
        }).filter((v) => v != null)),
        margemSomniumPct: 26.7,
        desvioObraMedia: avg(margensPorNegocio.filter((m) => m.categoria === "CAEP" && m.desvioObra != null).map((m) => m.desvioObra)),
      },
      porNegocio: margensPorNegocio.filter((m) => m.margemBruta != null),
    };

    // ── 2.1 CAC ─────────────────────────────────────────────────
    const CUSTO_HORA = 15;
    const CUSTOS_FIXOS_MENSAIS = 360.40;
    const burnRateMensal = calcBurnRateMensal(despesas) || CUSTOS_FIXOS_MENSAIS;
    const datasIniciais = [
      ...imoveis.map((i) => i.dataAdicionado).filter(Boolean),
      ...investidores.map((i) => i.dataPrimeiroContacto).filter(Boolean),
      ...consultoresRaw.map((c2) => c2.dataInicio || c2.dataPrimeiraCall).filter(Boolean),
    ].map((d) => new Date(d)).sort((a, b) => (a as any) - (b as any));
    const dataInicio = datasIniciais.length > 0 ? datasIniciais[0] : new Date(ano, 0, 1);
    const mesesOperacao = Math.max(1, Math.ceil(((now as any) - (dataInicio as any)) / (30.44 * 86400000)));
    const custoTotalOperacao = round2(burnRateMensal * mesesOperacao);

    const cacPorNegocioFechado = imComFecho > 0 ? round2(custoTotalOperacao / imComFecho) : null;
    const custoPorImovelAdd = leadsGerados > 0 ? round2(custoTotalOperacao / leadsGerados) : null;
    const custoPorVisita = imComVisita > 0 ? round2(custoTotalOperacao / imComVisita) : null;
    const custoPorEstudo = imoveis.filter((i) => !!i.dataEstudoMercado).length > 0
      ? round2(custoTotalOperacao / imoveis.filter((i) => !!i.dataEstudoMercado).length)
      : null;
    const chamadasPorVisita = imComVisita > 0 ? round2(imComChamada / imComVisita) : null;
    const visitasPorProposta = imComProposta > 0 ? round2(imComVisita / imComProposta) : null;
    const propostasPorNegocio = imComFecho > 0 ? round2(imComProposta / imComFecho) : null;

    const custoPorInvestidorAtivo = emParceria.length > 0 ? round2(custoTotalOperacao * 0.3 / emParceria.length) : null;
    const tempoAte1stInvest = avg(investidores
      .filter((i) => i.dataPrimeiroContacto && i.dataCapitalTransferido)
      .map((i) => daysBetween(i.dataPrimeiroContacto, i.dataCapitalTransferido))
      .filter((v) => v != null && v > 0 && v < 730));

    const custoPorConsultorAtivo = consAtivos > 0 ? round2(custoTotalOperacao * 0.2 / consAtivos) : null;
    const consDescontinuados = consultoresRaw.filter((c2) => c2.estatuto === "Cold Call" || !CONS_ATIVOS_SET.has(c2.estatuto)).length;
    const descontinuadosVsAtivos = consAtivos > 0 ? round2(consDescontinuados / consAtivos) : null;

    const receitaTotal = round2(negocios.reduce((s, n) => s + (n.lucroReal || n.lucroEstimado), 0));
    const ferramentasSobreReceita = receitaTotal > 0
      ? round2(burnRateMensal * mesesOperacao / receitaTotal * 100)
      : null;

    const trackerCAC = {
      constantes: { custoHora: CUSTO_HORA, custosFixosMensais: CUSTOS_FIXOS_MENSAIS, burnRateMensal, mesesOperacao, custoTotalOperacao },
      imoveis: {
        cacPorNegocio: cacPorNegocioFechado, metaCACNegocio: 600,
        custoPorImovel: custoPorImovelAdd, metaCustoPorImovel: 45,
        custoPorVisita, metaCustoPorVisita: 30,
        custoPorEstudo, metaCustoPorEstudo: 100,
        chamadasPorVisita, metaChamadasPorVisita: 3,
        visitasPorProposta, metaVisitasPorProposta: 2,
        propostasPorNegocio, metaPropostasPorNegocio: 3,
      },
      investidores: {
        custoPorInvestidorAtivo, metaCusto: 150,
        tempoAte1stInvest, metaTempo: 90,
      },
      consultores: {
        custoPorConsultorAtivo, metaCusto: 50,
        descontinuadosVsAtivos, metaRatio: 5,
      },
      ferramentas: {
        ferramentasSobreReceita, metaPct: 5,
      },
    };

    // ── 2.2 CICLO DE VENDAS ─────────────────────────────────────
    const cicloImLeadToChamada = avg(imoveis.map((i) => daysBetween(i.dataAdicionado, i.dataChamada)).filter((v) => v != null && v >= 0 && v < 365));
    const cicloImChamadaToVisita = avg(imoveis.map((i) => daysBetween(i.dataChamada, i.dataVisita)).filter((v) => v != null && v >= 0 && v < 365));
    const cicloImVisitaToEstudo = avg(imoveis.map((i) => daysBetween(i.dataVisita, i.dataEstudoMercado)).filter((v) => v != null && v >= 0 && v < 365));
    const cicloImEstudoToProposta = avg(imoveis.map((i) => daysBetween(i.dataEstudoMercado, i.dataProposta)).filter((v) => v != null && v >= 0 && v < 365));
    const cicloImPropostaToFecho = avg(imoveis.map((i) => daysBetween(i.dataProposta, i.dataPropostaAceite)).filter((v) => v != null && v >= 0 && v < 365));
    const cicloImLeadToFecho = avg(imoveis
      .filter((i) => i.dataAdicionado && i.dataPropostaAceite)
      .map((i) => daysBetween(i.dataAdicionado, i.dataPropostaAceite))
      .filter((v) => v != null && v >= 0 && v < 730));

    const fasesIm = [
      { fase: "Lead → Chamada", dias: cicloImLeadToChamada },
      { fase: "Chamada → Visita", dias: cicloImChamadaToVisita },
      { fase: "Visita → Estudo", dias: cicloImVisitaToEstudo },
      { fase: "Estudo → Proposta", dias: cicloImEstudoToProposta },
      { fase: "Proposta → Fecho", dias: cicloImPropostaToFecho },
    ].filter((f) => f.dias != null).sort((a, b) => (b.dias as number) - (a.dias as number));
    const faseMaiorDemora = fasesIm.length > 0 ? fasesIm[0] : null;

    const cicloInvContactoToReuniao = avg(investidores
      .map((i) => daysBetween(i.dataPrimeiroContacto, i.dataReuniao))
      .filter((v) => v != null && v >= 0 && v < 365));
    const cicloInvNegocioToAprovacao = avg(investidores
      .filter((i) => i.dataApresentacaoNegocio && i.dataAprovacaoNegocio)
      .map((i) => daysBetween(i.dataApresentacaoNegocio, i.dataAprovacaoNegocio))
      .filter((v) => v != null && v >= 0 && v < 365));
    const cicloInvContactoToCapital = tempoMedioCaptacao;

    const cicloConsCallToNegocio = avg(consultoresRaw
      .filter((c2) => c2.dataPrimeiraCall && c2.lucroGerado > 0)
      .map((c2) => {
        const dataRef = c2.dataFollowUp || c2.dataProximoFollowUp;
        return daysBetween(c2.dataPrimeiraCall, dataRef);
      })
      .filter((v) => v != null && v >= 0 && v < 365));
    const cicloConsFollowUpMedio = avg(consultoresRaw
      .filter((c2) => c2.dataFollowUp && c2.dataProximoFollowUp)
      .map((c2) => daysBetween(c2.dataFollowUp, c2.dataProximoFollowUp))
      .filter((v) => v != null && v > 0 && v < 180));

    const trackerCiclo = {
      imoveis: {
        leadToChamada: cicloImLeadToChamada, metaLeadToChamada: 1,
        chamadaToVisita: cicloImChamadaToVisita, metaChamadaToVisita: 7,
        visitaToEstudo: cicloImVisitaToEstudo, metaVisitaToEstudo: 14,
        estudoToProposta: cicloImEstudoToProposta, metaEstudoToProposta: 7,
        propostaToFecho: cicloImPropostaToFecho, metaPropostaToFecho: 30,
        leadToFechoTotal: cicloImLeadToFecho, metaLeadToFecho: 60,
        faseMaiorDemora,
        fases: fasesIm,
      },
      investidores: {
        contactoToReuniao: cicloInvContactoToReuniao, metaContactoToReuniao: 14,
        negocioToAprovacao: cicloInvNegocioToAprovacao, metaNegocioToAprovacao: 14,
        contactoToCapitalTotal: cicloInvContactoToCapital, metaContactoToCapital: 90,
      },
      consultores: {
        callTo1stNegocio: cicloConsCallToNegocio, metaCallToNegocio: 30,
        followUpMedio: cicloConsFollowUpMedio, metaFollowUp: 15,
      },
    };

    // ── 2.3 MOTIVO DE PERDA ─────────────────────────────────────
    const motivosPorPct = Object.entries(motivosDescarte).map(([motivo, count]) => ({
      motivo, count, pct: imoveisDescartados.length > 0 ? round2(count / imoveisDescartados.length * 100) : 0,
    })).sort((a, b) => b.count - a.count);

    const faseDescarte: Record<string, number> = {};
    for (const i of imoveisDescartados) {
      let ultimaFase = "Adicionado";
      if (i.dataChamada) ultimaFase = "Chamada";
      if (i.dataVisita) ultimaFase = "Visita";
      if (i.dataEstudoMercado) ultimaFase = "Estudo";
      if (i.dataProposta) ultimaFase = "Proposta";
      faseDescarte[ultimaFase] = (faseDescarte[ultimaFase] ?? 0) + 1;
    }

    const motivosNaoAprovacao: Record<string, number> = {};
    const motivosInatividade: Record<string, number> = {};
    for (const inv of investidores) {
      if (inv.motivoNaoAprovacao) {
        motivosNaoAprovacao[inv.motivoNaoAprovacao] = (motivosNaoAprovacao[inv.motivoNaoAprovacao] ?? 0) + 1;
      }
      if (inv.motivoInatividade) {
        motivosInatividade[inv.motivoInatividade] = (motivosInatividade[inv.motivoInatividade] ?? 0) + 1;
      }
    }

    const motivosDescontinuacao: Record<string, number> = {};
    const consDescontinuadosList = consultoresRaw.filter((c2) => c2.motivoDescontinuacao);
    for (const c2 of consDescontinuadosList) {
      motivosDescontinuacao[c2.motivoDescontinuacao] = (motivosDescontinuacao[c2.motivoDescontinuacao] ?? 0) + 1;
    }
    const tempoMedioAteDescontinuacao = avg(consultoresRaw
      .filter((c2) => !CONS_ATIVOS_SET.has(c2.estatuto) && c2.dataPrimeiraCall)
      .map((c2) => {
        const dataFim = c2.dataFollowUp || c2.dataProximoFollowUp;
        return daysBetween(c2.dataPrimeiraCall, dataFim);
      })
      .filter((v) => v != null && v > 0 && v < 365));

    const trackerMotivosPerda = {
      imoveis: {
        top3: motivosPorPct.slice(0, 3),
        todosPorPct: motivosPorPct,
        faseMediaDescarte: Object.entries(faseDescarte).map(([fase, count]) => ({ fase, count })).sort((a, b) => b.count - a.count),
        taxaDescarte: leadsGerados > 0 ? round2(imoveisDescartados.length / leadsGerados * 100) : 0,
      },
      investidores: {
        motivosNaoAprovacao: Object.entries(motivosNaoAprovacao).map(([motivo, count]) => ({ motivo, count })).sort((a, b) => b.count - a.count),
        motivosInatividade: Object.entries(motivosInatividade).map(([motivo, count]) => ({ motivo, count })).sort((a, b) => b.count - a.count),
      },
      consultores: {
        motivosDescontinuacao: Object.entries(motivosDescontinuacao).map(([motivo, count]) => ({ motivo, count })).sort((a, b) => b.count - a.count),
        descontinuadosVsAtivos: descontinuadosVsAtivos,
        tempoMedioAteDescontinuacao, metaTempo: 30,
      },
    };

    // ── 2.4 VOLUME DE ATIVIDADES ─────────────────────────────────
    const imAddSemana = imoveis.filter((i) => isThisWeek(i.dataAdicionado)).length;
    const imAddMes = imoveisDoMes.length;
    const imChamadasSemana = imoveis.filter((i) => isThisWeek(i.dataChamada)).length;
    const imChamadasMes = imoveis.filter((i) => isMonth(i.dataChamada, ano, month)).length;
    const visitasRealizadas = visitas.filter((v) => v.estado === "realizada" && new Date(v.dataHora) <= now);
    const imVisitasSemana = visitasRealizadas.filter((v) => isThisWeek(v.dataHora)).length;
    const imVisitasMes = visitasRealizadas.filter((v) => isMonth(v.dataHora, ano, month)).length;
    const imEstudosMes = imoveis.filter((i) => isMonth(i.dataEstudoMercado, ano, month)).length;
    const imPropostasMes = imoveis.filter((i) => isMonth(i.dataProposta, ano, month)).length;
    const imFollowUpAtivos = imoveis.filter((i) => i.estado === "Follow UP").length;

    const invNovosContactadosSemana = investidores.filter((i) => isThisWeek(i.dataPrimeiroContacto)).length;
    const invReunioesSemana = investidores.filter((i) => isThisWeek(i.dataReuniao)).length;
    const invSemContacto30d = investidores.filter((i) => {
      const ult = ultimoContactoContado(i.dataUltimoContacto || i.dataReuniao || i.dataPrimeiroContacto || INICIO_CONTAGEM_CONTACTOS);
      return Math.floor(((now as any) - (new Date(ult) as any)) / 86400000) > 30;
    }).length;

    const consFollowUpsSemana = consultoresRaw.filter((c2) => isThisWeek(c2.dataFollowUp)).length;
    const consSemContacto15d = consultoresRaw.filter((c2) => {
      if (!CONS_ATIVOS_SET.has(c2.estatuto)) return false;
      const ult = ultimoContactoContado(c2.dataProximoFollowUp || c2.dataFollowUp || INICIO_CONTAGEM_CONTACTOS);
      return Math.floor(((now as any) - (new Date(ult) as any)) / 86400000) > 15;
    }).length;
    const consAtivosFollowUpEmDia = consultoresRaw.filter((c2) => {
      if (!CONS_ATIVOS_SET.has(c2.estatuto)) return false;
      if (!c2.dataProximoFollowUp) return false;
      return new Date(c2.dataProximoFollowUp) >= now;
    }).length;

    const trackerVolume = {
      imoveis: {
        addSemana: imAddSemana, metaAddSemana: 10,
        addMes: imAddMes,
        chamadasSemana: imChamadasSemana, metaChamadasSemana: 8,
        chamadasMes: imChamadasMes,
        visitasSemana: imVisitasSemana, metaVisitasSemana: 2,
        visitasMes: imVisitasMes,
        estudosMes: imEstudosMes, metaEstudosMes: 1,
        propostasMes: imPropostasMes, metaPropostasMes: 1,
        followUpAtivos: imFollowUpAtivos, metaFollowUpAtivos: 5,
      },
      investidores: {
        novosContactadosSemana: invNovosContactadosSemana, metaNovos: 3,
        reunioesSemana: invReunioesSemana, metaReunioes: 2,
        semContacto30d: invSemContacto30d, metaSemContacto: 0,
      },
      consultores: {
        followUpsSemana: consFollowUpsSemana, metaFollowUps: 10,
        semContacto15d: consSemContacto15d, metaSemContacto: 0,
        ativosFollowUpEmDia: consAtivosFollowUpEmDia, metaAtivosEmDia: 5,
      },
    };

    // ── 3.1 LTV ─────────────────────────────────────────────────
    const ltvInvestidores = investidores
      .filter((i) => i.montanteInvestido > 0)
      .map((i) => ({
        nome: i.nome, ltv: i.montanteInvestido, negocios: i.numeroNegocios,
        status: i.status, classificacao: i.classificacao,
        roiInvestidor: i.roiInvestidor, roiAnualizado: i.roiAnualizadoInvestidor,
      }))
      .sort((a, b) => b.ltv - a.ltv);
    const ltvAcumulado = round2(investidores.reduce((s, i) => s + i.montanteInvestido, 0));
    const capitalMobilizado = ltvAcumulado;

    const ltvConsultores = consultoresRaw
      .filter((c2) => c2.lucroGerado > 0)
      .map((c2) => ({ nome: c2.nome, ltv: c2.lucroGerado, estatuto: c2.estatuto, classificacao: c2.classificacao }))
      .sort((a, b) => b.ltv - a.ltv);

    const trackerLTV = {
      investidores: {
        porInvestidor: ltvInvestidores, metaLTV: 25000,
        ltvAcumulado, capitalMobilizado,
      },
      consultores: {
        porConsultor: ltvConsultores, metaLTV: 8000,
        top5: ltvConsultores.slice(0, 5),
      },
    };

    // ── 3.2 TAXA DE RECOMPRA ─────────────────────────────────────
    const invQueReinvestiram = investidores.filter((i) => i.numeroNegocios > 1);
    const nReinvestiram2026 = invQueReinvestiram.filter((i) =>
      isYear(i.dataCapitalTransferido, 2026) || isYear(i.dataAprovacaoNegocio, 2026)
    ).length;
    const consCom2Negocios = consultoresRaw.filter((c2) => c2.lucroGerado > 0 && c2.imoveisEnviados >= 2);

    const trackerRecompra = {
      investidores: {
        nReinvestiram: invQueReinvestiram.length,
        nReinvestiram2026, metaReinvestiram: 1,
      },
      consultores: {
        pctCom2Negocios: consultoresRaw.length > 0 ? round2(consCom2Negocios.length / consultoresRaw.length * 100) : null,
        nCom2Negocios: consCom2Negocios.length, metaN: 2,
      },
    };

    // ── 3.3 CHURN RATE ───────────────────────────────────────────
    const invInativosSem60d = investidores.filter((i) => {
      if (ESTADOS_PARCERIA.has(i.status)) return false;
      const ultReal = i.dataUltimoContacto || i.dataReuniao || i.dataPrimeiroContacto;
      if (!ultReal) return false;
      const ult = ultimoContactoContado(ultReal);
      return Math.floor(((now as any) - (new Date(ult) as any)) / 86400000) > 60;
    }).length;

    const invPerdidos = investidores.filter((i) => i.motivoInatividade || i.motivoNaoAprovacao).length;

    const consPctDescontinuados = consultoresRaw.length > 0 ? round2(consDescontinuados / consultoresRaw.length * 100) : null;
    const consInativosMais30d = consultoresRaw.filter((c2) => {
      if (!CONS_ATIVOS_SET.has(c2.estatuto)) return false;
      const ult = c2.dataProximoFollowUp || c2.dataFollowUp;
      if (!ult) return true;
      return Math.floor(((now as any) - (new Date(ult) as any)) / 86400000) > 30;
    }).length;

    const trackerChurn = {
      investidores: {
        inativosSem60d: invInativosSem60d, metaInativos: 0,
        perdidosPeriodo: invPerdidos,
        motivoMaisFrequente: Object.entries(motivosInatividade).sort((a, b) => b[1] - a[1])[0]?.[0] || null,
      },
      consultores: {
        pctDescontinuados: consPctDescontinuados, metaPct: 60,
        inativosMais30d: consInativosMais30d, metaInativos: 0,
        tempoMedioAteDescontinuacao, metaTempo: 30,
        motivoMaisFrequente: Object.entries(motivosDescontinuacao).sort((a, b) => b[1] - a[1])[0]?.[0] || null,
      },
    };

    // ════════════════════════════════════════════════════════════
    // KPIs AVANÇADOS
    // ════════════════════════════════════════════════════════════
    const ticketMedioGlobal = negocios.length > 0
      ? round2(negocios.reduce((s, n) => s + (n.lucroEstimado || 0), 0) / negocios.length)
      : 0;
    const winRate = negocios.length > 0
      ? round2(negocios.filter((n) => n.fase === "Vendido").length / negocios.length * 100)
      : 0;
    const cicloMedioDias = velocidadeCicloCompleto || cicloImLeadToFecho || 60;
    const pipelineVelocity = cicloMedioDias > 0 && negocios.length > 0
      ? round2((negocios.length * ticketMedioGlobal * (winRate / 100)) / cicloMedioDias)
      : null;

    const leadResponseTimes = imoveis.map((i) => {
      if (!i.dataAdicionado) return null;
      const primeiraAccao = [i.dataChamada, i.dataVisita, i.dataEstudoMercado].filter(Boolean).sort()[0];
      if (!primeiraAccao) return null;
      return daysBetween(i.dataAdicionado, primeiraAccao);
    }).filter((v) => v != null && v >= 0 && v < 365);
    const leadResponseTimeMedio = avg(leadResponseTimes);
    const leadResponseTimeSemana = avg(imoveis
      .filter((i) => isThisWeek(i.dataAdicionado))
      .map((i) => {
        const primeiraAccao = [i.dataChamada, i.dataVisita].filter(Boolean).sort()[0];
        return primeiraAccao ? daysBetween(i.dataAdicionado, primeiraAccao) : null;
      }).filter((v) => v != null && v >= 0));
    const leadsNaoContactados = imoveis.filter((i) =>
      i.dataAdicionado && !i.dataChamada && !i.dataVisita && !ESTADOS_NEGATIVOS_SET.has(i.estado)
    ).length;

    const dealScores = imoveisAtivos.map((i) => {
      let score = 0;
      if (i.roi > 20) score += 30;
      else if (i.roi > 10) score += 20;
      else if (i.roi > 0) score += 10;
      if (i.askPrice > 0 && i.valorProposta > 0) {
        const spread = (i.askPrice - i.valorProposta) / i.askPrice * 100;
        if (spread > 15) score += 20;
        else if (spread > 5) score += 10;
      }
      if (i.origem) score += 5;
      if (i.zonas?.length > 0) score += 5;
      if (i.modeloNegocio) score += 5;
      if (i.custoObra > 0) score += 5;
      if (i.valorVendaRemodelado > 0) score += 10;
      if (ESTADOS_AVANCADOS_SET.has(i.estado)) score += 10;
      return { nome: i.nome, estado: i.estado, score, roi: i.roi, modeloNegocio: i.modeloNegocio };
    }).sort((a, b) => b.score - a.score);

    const winLossPorFonte: Record<string, any> = {};
    for (const i of imoveis) {
      const origem = i.origem ?? "Outro";
      if (!winLossPorFonte[origem]) winLossPorFonte[origem] = { total: 0, wins: 0, losses: 0, ativos: 0 };
      winLossPorFonte[origem].total++;
      if (ESTADOS_NEGATIVOS_SET.has(i.estado)) winLossPorFonte[origem].losses++;
      else winLossPorFonte[origem].ativos++;
    }
    for (const n of negocios) {
      const imovelRel = imoveis.find((i) => n.imovel.includes(i.id));
      if (imovelRel) {
        const origem = imovelRel.origem ?? "Outro";
        if (winLossPorFonte[origem]) winLossPorFonte[origem].wins++;
      }
    }
    const winLossBySource = Object.entries(winLossPorFonte).map(([fonte, v]: [string, any]) => ({
      fonte, total: v.total, wins: v.wins, losses: v.losses, ativos: v.ativos,
      winRate: v.total > 0 ? round2(v.wins / v.total * 100) : 0,
      lossRate: v.total > 0 ? round2(v.losses / v.total * 100) : 0,
    })).sort((a, b) => b.winRate - a.winRate);

    const consEnviaramUltimos30d = consultoresRaw.filter((c2) => {
      const datas = [c2.dataFollowUp, c2.dataProximoFollowUp, c2.dataPrimeiraCall].filter(Boolean);
      return datas.some((d) =>
        daysBetween(d, now.toISOString().slice(0, 10)) != null &&
        Math.abs(daysBetween(d, now.toISOString().slice(0, 10)) as number) <= 30
      );
    }).length;
    const consultantActivationRate = consultoresRaw.length > 0
      ? round2(consEnviaramUltimos30d / consultoresRaw.length * 100)
      : null;

    const invComFollowUp = investidores.filter((i) => i.dataUltimoContacto).length;
    const invQueAvancaram = investidores.filter((i) => i.dataUltimoContacto && ESTADOS_PROPOSTA_INV.has(i.status)).length;
    const followUpEffectivenessInv = invComFollowUp > 0 ? round2(invQueAvancaram / invComFollowUp * 100) : null;

    const consComFollowUp = consultoresRaw.filter((c2) => c2.dataFollowUp).length;
    const consQueAvancaram = consultoresRaw.filter((c2) => c2.dataFollowUp && CONS_EM_PARCERIA.has(c2.estatuto)).length;
    const followUpEffectivenessCons = consComFollowUp > 0 ? round2(consQueAvancaram / consComFollowUp * 100) : null;

    const zonaPerformance: Record<string, any> = {};
    for (const i of imoveis) {
      const z = i.zonas?.[0] || i.zona || "Sem zona";
      if (!zonaPerformance[z]) {
        zonaPerformance[z] = {
          total: 0, ativos: 0, descartados: 0, comDeal: 0,
          roiTotal: 0, roiCount: 0, askTotal: 0, cicloTotal: 0, cicloCount: 0,
        };
      }
      zonaPerformance[z].total++;
      if (ESTADOS_NEGATIVOS_SET.has(i.estado)) zonaPerformance[z].descartados++;
      else zonaPerformance[z].ativos++;
      if (i.roi > 0) {
        zonaPerformance[z].roiTotal += i.roi;
        zonaPerformance[z].roiCount++;
      }
      if (i.askPrice > 0) zonaPerformance[z].askTotal += i.askPrice;
      const ciclo = daysBetween(i.dataAdicionado, i.dataPropostaAceite || i.dataProposta);
      if (ciclo && ciclo > 0 && ciclo < 365) {
        zonaPerformance[z].cicloTotal += ciclo;
        zonaPerformance[z].cicloCount++;
      }
    }
    for (const n of negocios) {
      const imovelRel = imoveis.find((i) => n.imovel.includes(i.id));
      if (imovelRel) {
        const z = imovelRel.zonas?.[0] || imovelRel.zona || "Sem zona";
        if (zonaPerformance[z]) zonaPerformance[z].comDeal++;
      }
    }
    const zonaStats = Object.entries(zonaPerformance).map(([zona, v]: [string, any]) => ({
      zona, total: v.total, ativos: v.ativos, descartados: v.descartados, comDeal: v.comDeal,
      roiMedio: v.roiCount > 0 ? round2(v.roiTotal / v.roiCount) : null,
      askMedio: v.total > 0 ? round2(v.askTotal / v.total) : null,
      cicloMedio: v.cicloCount > 0 ? round2(v.cicloTotal / v.cicloCount) : null,
      winRate: v.total > 0 ? round2(v.comDeal / v.total * 100) : 0,
      taxaDescarte: v.total > 0 ? round2(v.descartados / v.total * 100) : 0,
    })).filter((z) => z.total > 0).sort((a, b) => b.total - a.total);

    const cacCohort: Record<string, any> = {};
    for (const i of imoveis) {
      if (!i.dataAdicionado) continue;
      const m = i.dataAdicionado.substring(0, 7);
      if (!cacCohort[m]) cacCohort[m] = { leads: 0, chamadas: 0, visitas: 0, propostas: 0, fechos: 0 };
      cacCohort[m].leads++;
      if (i.dataChamada) cacCohort[m].chamadas++;
      if (i.dataVisita) cacCohort[m].visitas++;
      if (i.dataProposta) cacCohort[m].propostas++;
    }
    for (const n of negocios) {
      const imovelRel = imoveis.find((i) => n.imovel.includes(i.id));
      if (imovelRel?.dataAdicionado) {
        const m = imovelRel.dataAdicionado.substring(0, 7);
        if (cacCohort[m]) cacCohort[m].fechos++;
      }
    }
    const cacPorCohort = Object.entries(cacCohort).map(([mes, v]: [string, any]) => ({
      mes, ...v,
      custoMes: burnRateMensal,
      cacPorLead: v.leads > 0 ? round2(burnRateMensal / v.leads) : null,
      cacPorDeal: v.fechos > 0 ? round2(burnRateMensal / v.fechos) : null,
      taxaConversao: v.leads > 0 ? round2(v.fechos / v.leads * 100) : 0,
    })).sort((a, b) => a.mes.localeCompare(b.mes));

    const reFinancials = negocios.map((n) => {
      const imovelRel = imoveis.find((i) => n.imovel.includes(i.id));
      const capitalProprio = (imovelRel?.askPrice || 0) + (n.custoRealObra || imovelRel?.custoObra || 0) - (n.capitalTotal || 0);
      const lucro = n.lucroReal || n.lucroEstimado || 0;
      const cashOnCash = capitalProprio > 0 ? round2(lucro / capitalProprio * 100) : null;
      const holdingDays = daysBetween(n.dataCompra || n.data, n.dataVenda || now.toISOString().slice(0, 10));
      const holdingMonths = holdingDays ? round2(holdingDays / 30.44) : null;
      const irr = cashOnCash != null && holdingMonths && holdingMonths > 0
        ? round2(Math.pow(1 + cashOnCash / 100, 12 / holdingMonths) * 100 - 100)
        : null;
      const equityMultiple = capitalProprio > 0 ? round2((capitalProprio + lucro) / capitalProprio) : null;
      const dpi = n.capitalTotal > 0 && n.lucroReal > 0 ? round2(n.lucroReal / n.capitalTotal) : null;
      return {
        movimento: n.movimento, categoria: n.categoria, fase: n.fase,
        capitalProprio: round2(capitalProprio), capitalPassivo: n.capitalTotal,
        lucro, cashOnCash, holdingMonths, irr, equityMultiple, dpi,
      };
    });

    const weeklyActivity: any = {
      imoveisAdicionados: { valor: imAddSemana, meta: 10 },
      chamadasFeitas: { valor: imChamadasSemana, meta: 8 },
      visitasRealizadas: { valor: imVisitasSemana, meta: 2 },
      followUpsInvestidores: { valor: investidores.filter((i) => isThisWeek(i.dataUltimoContacto)).length, meta: 5 },
      followUpsConsultores: { valor: consFollowUpsSemana, meta: 10 },
      reunioesInvestidores: { valor: invReunioesSemana, meta: 2 },
    };
    const weeklyScore = (() => {
      const items: any[] = Object.values(weeklyActivity);
      const totalPct = items.reduce((s, i) => s + Math.min(100, Math.round(i.valor / i.meta * 100)), 0);
      return round2(totalPct / items.length);
    })();

    const okrs: any[] = [
      {
        objectivo: "Fechar o primeiro deal WH",
        krs: [
          { kr: "10 imóveis adicionados/semana × 4 semanas", valor: imAddSemana, meta: 10, unidade: "/sem", tipo: "semanal" },
          { kr: "4 visitas realizadas", valor: imComVisita, meta: 4, unidade: "", tipo: "acumulado" },
          { kr: "2 propostas enviadas", valor: imComProposta, meta: 2, unidade: "", tipo: "acumulado" },
          { kr: "1 contrato assinado", valor: contratosAssinados, meta: 1, unidade: "", tipo: "acumulado" },
        ],
      },
      {
        objectivo: "Captar primeiro capital passivo",
        krs: [
          { kr: "Contactar 20 investidores sem contacto >30d", valor: Math.max(0, 20 - invSemContacto30d), meta: 20, unidade: "", tipo: "acumulado" },
          { kr: "3 reuniões com investidores A/B", valor: investidores.filter((i) => i.classificacao.some((c2: string) => ["A", "B"].includes(c2)) && i.dataReuniao).length, meta: 3, unidade: "", tipo: "acumulado" },
          { kr: "1 NDA assinado", valor: investidores.filter((i) => i.ndaAssinado).length, meta: 1, unidade: "", tipo: "acumulado" },
          { kr: "1 transferência de capital", valor: comCapital, meta: 1, unidade: "", tipo: "acumulado" },
        ],
      },
      {
        objectivo: "Activar rede de consultores",
        krs: [
          { kr: "10 follow-ups/semana × 4 semanas", valor: consFollowUpsSemana, meta: 10, unidade: "/sem", tipo: "semanal" },
          { kr: "5 consultores com follow-up em dia", valor: consAtivosFollowUpEmDia, meta: 5, unidade: "", tipo: "acumulado" },
          { kr: "2 imóveis via consultores/mês", valor: imoveis.filter((i) => i.nomeConsultor && isMonth(i.dataAdicionado, ano, month)).length, meta: 2, unidade: "/mês", tipo: "mensal" },
          { kr: "Data Primeira Call em consultores ativos", valor: consultoresRaw.filter((c2) => CONS_ATIVOS_SET.has(c2.estatuto) && c2.dataPrimeiraCall).length, meta: consAtivos, unidade: "", tipo: "acumulado" },
        ],
      },
      {
        objectivo: "Disciplina de dados ≥ 80%",
        krs: [
          { kr: '0 motivos descarte "Não registado"', valor: Math.max(0, (motivosDescarte["Não registado"] ?? 0)), meta: 0, unidade: "", tipo: "zero", invertido: true },
          { kr: "100% imóveis ativos com Modelo Negócio", valor: imoveisAtivos.filter((i) => i.modeloNegocio).length, meta: imoveisAtivos.length, unidade: "", tipo: "acumulado" },
          { kr: "100% investidores A/B com Data Último Contacto", valor: investClassif.filter((i) => i.dataUltimoContacto).length, meta: investClassif.length, unidade: "", tipo: "acumulado" },
        ],
      },
    ];
    for (const okr of okrs) {
      let totalPct = 0;
      for (const kr of okr.krs) {
        if (kr.invertido) {
          kr.progresso = kr.valor === 0 ? 100 : 0;
        } else {
          kr.progresso = kr.meta > 0 ? Math.min(100, round2(kr.valor / kr.meta * 100)) : 0;
        }
        totalPct += kr.progresso;
      }
      okr.progresso = round2(totalPct / okr.krs.length);
    }

    const trackerAvancado = {
      pipelineVelocity: { valor: pipelineVelocity, ticketMedio: ticketMedioGlobal, winRate, cicloMedioDias },
      leadResponseTime: { medio: leadResponseTimeMedio, semana: leadResponseTimeSemana, naoContactados: leadsNaoContactados, metaDias: 1 },
      dealQualification: dealScores,
      winLossBySource: winLossBySource,
      consultantActivation: { taxa: consultantActivationRate, activosReais: consEnviaramUltimos30d, totalConsultores: consultoresRaw.length },
      followUpEffectiveness: { investidores: followUpEffectivenessInv, consultores: followUpEffectivenessCons },
      zonaPerformance: zonaStats,
      cacCohort: cacPorCohort,
      reFinancials,
      weeklyActivity: { ...weeklyActivity, score: weeklyScore },
      okrs,
    };

    // ════════════════════════════════════════════════════════════
    // SOP 13 §9 — ONBOARDING & OBRA
    // ════════════════════════════════════════════════════════════

    const primeiraReuniaoPorNegocio: Record<string, Date> = {};
    for (const r of reunioesInvestidor) {
      if (r.estado !== "Realizada" || !r.dataHora) continue;
      const d = new Date(r.dataHora);
      if (!primeiraReuniaoPorNegocio[r.negocioId] || d < primeiraReuniaoPorNegocio[r.negocioId]) {
        primeiraReuniaoPorNegocio[r.negocioId] = d;
      }
    }

    const piComOnboarding = projetoInvestidores.filter((pi: any) => pi.onboardingIniciadoEm);

    const piComEmail24h = piComOnboarding.filter((pi: any) => {
      if (!pi.emailBoasVindasEnviadoEm) return false;
      return (new Date(pi.emailBoasVindasEnviadoEm).getTime() - new Date(pi.onboardingIniciadoEm).getTime()) / 3600000 <= 24;
    });
    const taxaBoasVindas24h = piComOnboarding.length > 0
      ? round2(piComEmail24h.length / piComOnboarding.length * 100) : null;

    const piComEmail = piComOnboarding.filter((pi: any) => pi.emailBoasVindasEnviadoEm);
    const piConfirmados48h = piComEmail.filter((pi: any) => {
      if (!pi.confirmacaoContactoEm) return false;
      return (new Date(pi.confirmacaoContactoEm).getTime() - new Date(pi.emailBoasVindasEnviadoEm).getTime()) / 3600000 <= 48;
    });
    const taxaConfirmacao48h = piComEmail.length > 0
      ? round2(piConfirmados48h.length / piComEmail.length * 100) : null;

    const piPrimeiraReuniao7d = piComOnboarding.filter((pi: any) => {
      const reuniao = primeiraReuniaoPorNegocio[pi.negocioId];
      if (!reuniao) return false;
      const dias = daysBetween(pi.onboardingIniciadoEm, reuniao);
      return dias != null && dias <= 7;
    });
    const taxaPrimeiraReuniao7d = piComOnboarding.length > 0
      ? round2(piPrimeiraReuniao7d.length / piComOnboarding.length * 100) : null;

    const investidorPorId = Object.fromEntries(investidoresRaw.map((i: any) => [i.id, i]));
    const temposOnboarding = projetoInvestidores
      .map((pi: any) => {
        const inv = investidorPorId[pi.investidorId];
        const reuniao = primeiraReuniaoPorNegocio[pi.negocioId];
        if (!inv?.dataCapitalTransferido || !reuniao) return null;
        return daysBetween(inv.dataCapitalTransferido, reuniao);
      })
      .filter((v: any) => v != null && v < 365);
    const tempoMedioOnboarding = avg(temposOnboarding);

    const vistoriasPorNegocio: Record<string, any[]> = {};
    for (const v of vistoriasObra) {
      (vistoriasPorNegocio[v.negocioId] ??= []).push(v);
    }
    const entregaRelatorioPorProjeto = negocios
      .filter((n: any) => n.dataInicioObra)
      .map((n: any) => {
        const dias = daysBetween(n.dataInicioObra, n.dataFimObra || now) || 0;
        const semanas = Math.max(1, Math.ceil(dias / 7));
        const vistoriasCount = (vistoriasPorNegocio[n.id] || []).length;
        return { negocioId: n.id, movimento: n.movimento, taxa: round2(Math.min(vistoriasCount / semanas, 1) * 100), vistorias: vistoriasCount, semanas };
      });
    const taxaEntregaRelatorioSemanal = avg(entregaRelatorioPorProjeto.map((p: any) => p.taxa));

    const semaforoPorCor: Record<string, number> = { verde: 0, amarelo: 0, laranja: 0, vermelho: 0 };
    for (const v of vistoriasObra) {
      if (v.semaforoCor && isQuarter(v.semanaData, ano, currentQuarter) && semaforoPorCor[v.semaforoCor] != null) {
        semaforoPorCor[v.semaforoCor]++;
      }
    }
    const ultimaVistoriaPorNegocio: Record<string, any> = {};
    for (const v of vistoriasObra) {
      if (!v.semanaData) continue;
      const atual = ultimaVistoriaPorNegocio[v.negocioId];
      if (!atual || new Date(v.semanaData) > new Date(atual.semanaData)) ultimaVistoriaPorNegocio[v.negocioId] = v;
    }
    const semaforoPorProjeto = Object.values(ultimaVistoriaPorNegocio)
      .filter((v: any) => v.semaforoCor)
      .map((v: any) => ({ negocioId: v.negocioId, movimento: negocios.find((n: any) => n.id === v.negocioId)?.movimento || null, cor: v.semaforoCor, pct: v.semaforoPct }));

    const onboardingObraPayload = {
      taxaBoasVindas24h,
      taxaConfirmacao48h,
      taxaPrimeiraReuniao7d,
      tempoMedioOnboarding,
      entregaRelatorioSemanal: { media: taxaEntregaRelatorioSemanal, porProjecto: entregaRelatorioPorProjeto },
      semaforoDistribuicao: { porCor: semaforoPorCor, porProjecto: semaforoPorProjeto },
    };

    const metricasPayload = {
      updatedAt: new Date().toISOString(),
      top: {
        receitaPrevistaMes: receitaMes,
        dealsFechadosMes: dealsMes.length,
        capitalPassivoCaptado: capitalCaptado,
        velocidadeMediaCiclo: tempoMedioNegociacao,
        weeklyScore,
      },
      pipeline1: {
        funil: [
          { label: "Leads gerados", value: leadsGerados },
          { label: "Analisados (VVR/CAEP)", value: analisados },
          { label: "Propostas enviadas", value: propostasEnviadas },
          { label: "Contratos assinados", value: contratosAssinados },
          { label: "Escrituras concluídas", value: escriturasConcluidas },
        ],
        taxaConversao: taxaConversaoP1,
        spreadMedio: spreadMedio,
        descontoMercado: descontoMercado,
        abaixoLimiarFF: abaixoLimiar,
        nDueDiligence,
        tempoMedioNegociacao,
        motivosDescarte: Object.entries(motivosDescarte)
          .map(([motivo, count]) => ({ motivo, count }))
          .sort((a, b) => b.count - a.count),
        descarteOrigem: descarteOrigemList,
        modeloNegocio: Object.entries(modeloCount)
          .filter(([, v]) => v > 0)
          .map(([modelo, count]) => ({ modelo, count })),
        imoveisDoMes: imoveisDoMes.length,
        taxaDescarte: leadsGerados > 0 ? round2(imoveisDescartados.length / leadsGerados * 100) : 0,
      },
      pipeline2: {
        dealsPorCategoria,
        dealsFechadosMes: dealsMes.length,
        receitaMes,
        margemWholesaling,
        margemFF,
        holdingMedio,
        pctDealsCapitalPassivo,
        totalDeals: negocios.length,
        dealsFechados: negocios.filter((n) => n.fase === "Vendido").length,
        taxaRealizacao: negocios.length > 0 ? round2(negocios.filter((n) => n.fase === "Vendido").length / negocios.length * 100) : 0,
      },
      pipeline3: {
        funil: funilSop
          ? funilSop.funil.map((e: any) => ({ label: e.label, value: e.value }))
          : [{ label: "Contacto com sucesso", value: total }, { label: "Parceria (capital entregue)", value: comCapital }],
        capitalCaptado,
        investidoresAtivos: emParceria.length,
        ticketMedio,
        taxaConversao: taxaConversaoInv,
        taxaRetencao,
        roiEntregue,
        tempoMedioCaptacao,
        capitalDisponivel,
        capitalAlocado,
        ratioCaptacaoAlocacao: capitalDisponivel > 0 ? round2(capitalAlocado / capitalDisponivel * 100) : null,
        investEmPipeline,
        ltvTop5: ltvPorInvestidor.slice(0, 5),
      },
      transversal: {
        ratioDealFlowCapital,
        pctDealsCapitalPassivo,
        velocidadeCicloCompleto,
        dealsSilmultaneos,
        cumpreProjeccao,
        margemWholesaling,
        margemFF,
        pipelineValue,
        capitalDisponivel,
      },
      tracker: {
        receita: trackerReceita,
        conversao: trackerConversao,
        ticketMedio: trackerTicketMedio,
        margem: trackerMargem,
        cac: trackerCAC,
        ciclo: trackerCiclo,
        motivosPerda: trackerMotivosPerda,
        volume: trackerVolume,
        ltv: trackerLTV,
        recompra: trackerRecompra,
        churn: trackerChurn,
      },
      avancado: trackerAvancado,
      onboardingObra: onboardingObraPayload,
    };
    return c.json(metricasPayload);
  } catch (err: any) {
    console.error("[metricas]", err.message);
    return c.json({ error: err.message }, 500);
  }
});

// ════════════════════════════════════════════════════════════════
// TAREFAS — CRUD (port de server.js:4216-4341)
// Sync com Google Calendar e feito pela cron-sync-calendar (proximo tick).
// ════════════════════════════════════════════════════════════════
app.get("/tarefas", async (c: any) => {
  try {
    const limit = c.req.query("limit") ?? 100;
    const offset = c.req.query("offset") ?? 0;
    const status = c.req.query("status");
    const funcionario = c.req.query("funcionario");
    const since = c.req.query("since");
    const until = c.req.query("until");
    const incluir_arquivadas = c.req.query("incluir_arquivadas");
    const regiao = c.req.query("regiao");
    const cappedLimit = Math.min(Math.max(+limit || 100, 1), 2000);
    const cappedOffset = Math.max(+offset || 0, 0);
    const incluirArquivadas = incluir_arquivadas === "true" || incluir_arquivadas === "1";
    let q = "SELECT * FROM tarefas";
    const params: any[] = [];
    const conds: string[] = [];
    if (!incluirArquivadas) conds.push("arquivada = FALSE");
    if (status) {
      conds.push(`status = $${params.length + 1}`);
      params.push(status);
    }
    if (funcionario) {
      conds.push(`funcionario ILIKE $${params.length + 1}`);
      params.push(`%${funcionario}%`);
    }
    if (since) {
      conds.push(`inicio >= $${params.length + 1}`);
      params.push(since);
    }
    if (until) {
      conds.push(`inicio <= $${params.length + 1}`);
      params.push(until);
    }
    // Filtro por região opcional. Tarefas sem categoria geográfica ficam com
    // regiao=NULL e não aparecem aqui — só com o filtro 'todas' no frontend.
    if (regiao) {
      conds.push(`regiao = $${params.length + 1}`);
      params.push(regiao);
    }
    if (conds.length) q += " WHERE " + conds.join(" AND ");
    q += ` ORDER BY inicio DESC NULLS LAST LIMIT $${params.length + 1} OFFSET $${params.length + 2}`;
    params.push(cappedLimit, cappedOffset);
    const { rows } = await pool.query(q, params);
    return c.json({ data: rows, total: rows.length, limit: cappedLimit, offset: cappedOffset });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

app.post("/tarefas", async (c: any) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const { tarefa, categoria, inicio, fim, funcionario, tempo_horas, regiao, gcal_event_id } = body;
    const status = normalizarEstadoTarefa(body.status);
    if (!tarefa) return c.json({ error: "tarefa é obrigatória" }, 400);
    // Tarefa aberta tem responsável e prazo (auditoria D11)
    const falta = faltaNaTarefa({ status: status || "A fazer", inicio, funcionario });
    if (falta) return c.json({ error: falta }, 400);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const horas = tempo_horas != null && tempo_horas !== ""
      ? Number(tempo_horas)
      : (inicio && fim ? round2((new Date(fim).getTime() - new Date(inicio).getTime()) / 3600000) : 0);
    // Região vem explícita do form (só preenchida quando a categoria é
    // geograficamente situada). Categorias sem dimensão geográfica enviam ''
    // e ficam NULL — não há fallback para 'Coimbra' nem para o X-Regiao header.
    const regiaoFinal = regiao || null;
    await pool.query(
      `INSERT INTO tarefas (id, tarefa, status, categoria, inicio, fim, funcionario, tempo_horas, regiao, created_at, updated_at, gcal_event_id, gcal_synced_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
      // gcal_event_id: tarefa "adoptada" na Agenda a partir de um evento que já existe no Google Calendar.
      [id, tarefa, status || "A fazer", categoria || null, inicio || null, fim || null, funcionario || null, horas, regiaoFinal, now, now,
       gcal_event_id || null, gcal_event_id ? now : null],
    );
    return c.json({ id, tarefa, status: status || "A fazer", inicio, fim, funcionario, tempo_horas: horas, regiao: regiaoFinal }, 201);
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

app.put("/tarefas/:id", async (c: any) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const { tarefa, categoria, inicio, fim, funcionario, tempo_horas, regiao, por_aprovar, d2_enviado_em, d1_confirmado_em } = body;
    const status = body.status === undefined ? undefined : normalizarEstadoTarefa(body.status);
    // Tarefa aberta tem responsável e prazo (auditoria D11): vale o resultado final.
    const { rows: [atual] } = await pool.query("SELECT * FROM tarefas WHERE id = $1", [c.req.param("id")]);
    if (!atual) return c.json({ error: "Não encontrada" }, 404);
    const final = { ...atual, ...Object.fromEntries(Object.entries({ status, inicio, funcionario }).filter(([, v]) => v !== undefined)) };
    const falta = faltaNaTarefa(final);
    if (falta) return c.json({ error: falta }, 400);
    if (status === ESTADO_NAO_COMPARECEU && !CATEGORIAS_CONTACTO_INVESTIDOR.includes(categoria ?? atual.categoria))
      return c.json({ error: "«Não compareceu» só se usa em calls e reuniões com investidores" }, 400);
    const semRegisto = await faltaRegistoInvestidor(pool, atual, { ...final, categoria: categoria ?? atual.categoria });
    if (semRegisto) return c.json({ error: semRegisto }, 400);
    const now = new Date().toISOString();
    const horas = tempo_horas != null && tempo_horas !== ""
      ? Number(tempo_horas)
      : (inicio && fim ? round2((new Date(fim).getTime() - new Date(inicio).getTime()) / 3600000) : undefined);
    const sets: string[] = [];
    const params: any[] = [];
    if (tarefa !== undefined) { sets.push(`tarefa = $${params.length + 1}`); params.push(tarefa); }
    if (status !== undefined) { sets.push(`status = $${params.length + 1}`); params.push(status); }
    if (categoria !== undefined) { sets.push(`categoria = $${params.length + 1}`); params.push(categoria); }
    if (inicio !== undefined) { sets.push(`inicio = $${params.length + 1}`); params.push(inicio); }
    if (fim !== undefined) { sets.push(`fim = $${params.length + 1}`); params.push(fim); }
    if (funcionario !== undefined) { sets.push(`funcionario = $${params.length + 1}`); params.push(funcionario); }
    if (horas !== undefined) { sets.push(`tempo_horas = $${params.length + 1}`); params.push(horas); }
    if (regiao !== undefined) { sets.push(`regiao = $${params.length + 1}`); params.push(regiao || null); }
    // Aprovar uma tarefa criada sozinha (pré-aprovação, migration 0089).
    if (por_aprovar !== undefined) { sets.push(`por_aprovar = $${params.length + 1}`); params.push(!!por_aprovar); }
    // Close Call (SOP 2.3): D-2 enviado e D-1 confirmado, marcados à mão. D-1 só depois de D-2.
    if (d1_confirmado_em && !(d2_enviado_em ?? atual.d2_enviado_em)) return c.json({ error: "Marca primeiro o D-2 enviado" }, 400);
    if (d2_enviado_em !== undefined) { sets.push(`d2_enviado_em = $${params.length + 1}`); params.push(d2_enviado_em || null); }
    if (d1_confirmado_em !== undefined) { sets.push(`d1_confirmado_em = $${params.length + 1}`); params.push(d1_confirmado_em || null); }
    if (sets.length === 0) return c.json({ error: "nada para actualizar" }, 400);
    sets.push(`updated_at = $${params.length + 1}`); params.push(now);
    params.push(c.req.param("id"));
    const { rowCount } = await pool.query(
      `UPDATE tarefas SET ${sets.join(", ")} WHERE id = $${params.length}`,
      params,
    );
    if (!rowCount) return c.json({ error: "Não encontrada" }, 404);
    // Contacto movido na Agenda: a data da pessoa e dos imóveis em assunto
    // acompanham (o Google Calendar recebe a tarefa no push seguinte).
    if (atual.origem_campo === "proximo_contacto" && (inicio !== undefined || fim !== undefined)) {
      await espelharTarefaContacto(pool, atual.id).catch((e: any) => console.error("[espelho]", e.message));
    }
    // Call com investidor reprogramada: refaz a preparação (tipo + documento).
    // Mudar a categoria entre Cold Call / Follow-up / Discovery à mão é uma
    // correção manual do tipo (nunca mais recalculada).
    const novaCategoria = categoria ?? atual.categoria;
    if (ehCallInvestidor({ ...atual, categoria: novaCategoria })) {
      if (categoria !== undefined && categoria !== atual.categoria && CATEGORIAS_CALL_INV[atual.categoria]) {
        await corrigirTipoCall(pool, atual.id, CATEGORIAS_CALL_INV[categoria]).catch((e: any) => console.error("[preparacao]", e.message));
      } else if ((inicio !== undefined && inicio !== atual.inicio) || (categoria !== undefined && categoria !== atual.categoria)) {
        await prepararCall(pool, atual.id, { gerar: true }).catch((e: any) => console.error("[preparacao]", e.message));
      }
    }
    return c.json({ ok: true });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

app.delete("/tarefas/:id", async (c: any) => {
  try {
    const { rowCount } = await pool.query("DELETE FROM tarefas WHERE id = $1", [c.req.param("id")]);
    if (!rowCount) return c.json({ error: "Não encontrada" }, 404);
    return c.json({ ok: true });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

app.post("/tarefas/arquivar-antigas", async (c: any) => {
  try {
    const { arquivarTarefasAntigas } = await import("../_shared/tarefasArquivo.ts");
    const dias = Math.max(parseInt(c.req.query("dias") || "90") || 90, 30);
    const arquivadas = await arquivarTarefasAntigas(dias);
    return c.json({ ok: true, arquivadas, dias_limite: dias });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

app.post("/tarefas/desarquivar/:id", async (c: any) => {
  try {
    const { rowCount } = await pool.query(
      "UPDATE tarefas SET arquivada = FALSE, arquivada_em = NULL WHERE id = $1",
      [c.req.param("id")],
    );
    if (!rowCount) return c.json({ error: "Tarefa não encontrada" }, 404);
    return c.json({ ok: true });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

// ════════════════════════════════════════════════════════════════
// OKRs (apenas GET)
// ════════════════════════════════════════════════════════════════
// Mapa fonte → query SQL
const KR_FONTE_QUERIES: Record<string, string> = {
  imoveis_semana: "SELECT COUNT(*) as c FROM imoveis WHERE data_adicionado >= NOW() - INTERVAL '7 days'",
  imoveis_com_visita: "SELECT COUNT(*) as c FROM imoveis WHERE data_visita IS NOT NULL",
  imoveis_com_proposta: "SELECT COUNT(*) as c FROM imoveis WHERE data_proposta IS NOT NULL",
  negocios_total: "SELECT COUNT(*) as c FROM negocios",
  negocios_vendidos: "SELECT COUNT(*) as c FROM negocios WHERE fase = 'Vendido'",
  // Excluir cópias duplicadas (duplicado_de aponta para outro investidor) — só
  // contamos pessoas únicas. Origens auto-referenciadas (duplicado_de = id) ficam dentro.
  investidores_sem_contacto_30d: "SELECT COUNT(*) as c FROM investidores WHERE (duplicado_de IS NULL OR duplicado_de = id) AND GREATEST(COALESCE(NULLIF(data_ultimo_contacto::text, '')::timestamptz, '2026-11-17'::timestamptz), '2026-11-17'::timestamptz) < NOW() - INTERVAL '30 days'",
  investidores_ab_reuniao: "SELECT COUNT(*) as c FROM investidores WHERE (duplicado_de IS NULL OR duplicado_de = id) AND classificacao IN ('A','B') AND data_reuniao IS NOT NULL",
  investidores_nda: "SELECT COUNT(*) as c FROM investidores WHERE (duplicado_de IS NULL OR duplicado_de = id) AND nda_assinado = 1",
  investidores_capital: "SELECT COUNT(*) as c FROM investidores WHERE (duplicado_de IS NULL OR duplicado_de = id) AND montante_investido > 0",
  consultores_followup_semana: "SELECT COUNT(*) as c FROM consultores WHERE data_follow_up >= NOW() - INTERVAL '7 days'",
  consultores_followup_em_dia: "SELECT COUNT(*) as c FROM consultores WHERE data_proximo_follow_up >= NOW() AND estatuto IN ('Discovery Call', 'Follow Up', 'Parceria', 'Aberto Parcerias','Follow up','Acesso imoveis Off market','Consultores em Parceria')",
  consultores_com_call: "SELECT COUNT(*) as c FROM consultores WHERE data_primeira_call IS NOT NULL AND estatuto IN ('Discovery Call', 'Follow Up', 'Parceria', 'Aberto Parcerias','Follow up','Acesso imoveis Off market','Consultores em Parceria')",
  consultores_ativos: "SELECT COUNT(*) as c FROM consultores WHERE estatuto IN ('Discovery Call', 'Follow Up', 'Parceria', 'Aberto Parcerias','Follow up','Acesso imoveis Off market','Consultores em Parceria')",
  imoveis_sem_modelo: "SELECT COUNT(*) as c FROM imoveis WHERE (modelo_negocio IS NULL OR modelo_negocio = '') AND estado NOT IN ('Descartado','Nao interessa','Não interessa')",
  imoveis_com_modelo: "SELECT COUNT(*) as c FROM imoveis WHERE modelo_negocio IS NOT NULL AND modelo_negocio != '' AND estado NOT IN ('Descartado','Nao interessa','Não interessa')",
  imoveis_ativos: "SELECT COUNT(*) as c FROM imoveis WHERE estado NOT IN ('Descartado','Nao interessa','Não interessa')",
  investidores_ab_contacto: "SELECT COUNT(*) as c FROM investidores WHERE (duplicado_de IS NULL OR duplicado_de = id) AND classificacao IN ('A','B') AND data_ultimo_contacto IS NOT NULL",
  investidores_ab_total: "SELECT COUNT(*) as c FROM investidores WHERE (duplicado_de IS NULL OR duplicado_de = id) AND classificacao IN ('A','B')",
};

const REGIAO_FILTER_BY_TABLE: Record<string, (r: string) => { clause: string; param: any }> = {
  imoveis: (r) => ({ clause: "regiao = ?", param: r }),
  consultores: (r) => ({ clause: "regiao = ?", param: r }),
  negocios: (r) => ({ clause: "regiao = ?", param: r }),
  despesas: (r) => ({ clause: "regiao = ?", param: r }),
  tarefas: (r) => ({ clause: "regiao = ?", param: r }),
  empreiteiros: (r) => ({ clause: "regiao = ?", param: r }),
  visitas: (r) => ({ clause: "regiao = ?", param: r }),
  investidores: (r) => ({ clause: "regioes_preferidas LIKE ?", param: `%"${r}"%` }),
};

function applyRegiaoToSql(sql: string, regiao: string | null) {
  if (!regiao) return { sql, params: [] as any[] };
  const m = sql.match(/FROM\s+(\w+)/i);
  if (!m) return { sql, params: [] as any[] };
  const fn = REGIAO_FILTER_BY_TABLE[m[1]];
  if (!fn) return { sql, params: [] as any[] };
  const { clause, param } = fn(regiao);
  const placeholder = clause.replace("?", "$1");
  if (/\bWHERE\b/i.test(sql)) {
    return { sql: sql.replace(/\bWHERE\b/i, `WHERE ${placeholder} AND`), params: [param] };
  }
  return { sql: `${sql} WHERE ${placeholder}`, params: [param] };
}

// Calcular TODOS os valores de KR em batch (uma query por fonte única)
async function calcAllKRValues(fontes: string[], pgPool: any, regiao: string | null = null) {
  const results: Record<string, number> = {};
  await Promise.all(fontes.map(async (fonte) => {
    const rawSql = KR_FONTE_QUERIES[fonte];
    if (!rawSql) {
      results[fonte] = 0;
      return;
    }
    const { sql, params } = applyRegiaoToSql(rawSql, regiao);
    try {
      const { rows } = await pgPool.query(sql, params);
      results[fonte] = parseInt(rows[0].c);
    } catch {
      results[fonte] = 0;
    }
  }));
  return results;
}

// Legacy single KR calc (kept for backward compat)
async function calcKRValue(kr: any, pgPool: any, regiao: string | null = null) {
  if (!kr.fonte) return 0;
  const values = await calcAllKRValues([kr.fonte], pgPool, regiao);
  return values[kr.fonte] ?? 0;
}

app.get("/okrs", async (c: any) => {
  try {
    const trimestre = c.req.query("trimestre");
    const regiao = regiaoFrom(c);
    const where: string[] = [];
    const params: any[] = [];
    if (trimestre) {
      params.push(trimestre);
      where.push(`trimestre = $${params.length}`);
    }
    if (regiao) {
      params.push(regiao);
      where.push(`(regiao IS NULL OR regiao = $${params.length})`);
    }
    const whereSql = where.length ? ` WHERE ${where.join(" AND ")}` : "";
    const q = `SELECT * FROM okrs${whereSql} ORDER BY ordem, created_at`;
    const { rows: okrs } = await pool.query(q, params);

    if (okrs.length === 0) return c.json([]);

    const okrIds = okrs.map((o: any) => o.id);
    const { rows: allKrs } = await pool.query(
      "SELECT * FROM okr_krs WHERE okr_id = ANY($1) ORDER BY ordem, created_at",
      [okrIds],
    );

    const fontes = [...new Set(allKrs.map((kr: any) => kr.fonte).filter(Boolean))] as string[];
    const fonteValues = await calcAllKRValues(fontes, pool, regiao);

    const krsByOkr: Record<string, any[]> = {};
    for (const kr of allKrs) {
      // Sem fonte automática = KR manual: o valor vem de valor_manual (quem
      // gere o OKR actualiza-o à mão), não de uma query à BD.
      kr.valor = kr.fonte ? (fonteValues[kr.fonte] ?? 0) : (kr.valor_manual ?? 0);
      if (kr.invertido) {
        kr.progresso = kr.valor === 0 ? 100 : Math.max(0, Math.round((1 - kr.valor / kr.meta) * 100));
      } else {
        kr.progresso = kr.meta > 0 ? Math.min(100, Math.round(kr.valor / kr.meta * 100)) : 0;
      }
      if (!krsByOkr[kr.okr_id]) krsByOkr[kr.okr_id] = [];
      krsByOkr[kr.okr_id].push(kr);
    }

    for (const okr of okrs) {
      okr.krs = krsByOkr[okr.id] || [];
      okr.progresso = okr.krs.length > 0 ? Math.round(okr.krs.reduce((s: number, kr: any) => s + kr.progresso, 0) / okr.krs.length) : 0;
    }
    return c.json(okrs);
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

// Fontes disponíveis para auto-cálculo de KRs
app.get("/okrs/fontes", (c: any) => {
  return c.json([
    { id: "imoveis_semana", label: "Imóveis adicionados esta semana" },
    { id: "imoveis_com_visita", label: "Imóveis com visita realizada" },
    { id: "imoveis_com_proposta", label: "Imóveis com proposta enviada" },
    { id: "imoveis_ativos", label: "Total imóveis ativos" },
    { id: "imoveis_com_modelo", label: "Imóveis com Modelo de Negócio preenchido" },
    { id: "imoveis_sem_modelo", label: "Imóveis SEM Modelo de Negócio (invertido)" },
    { id: "negocios_total", label: "Total negócios" },
    { id: "negocios_vendidos", label: "Negócios vendidos" },
    { id: "investidores_sem_contacto_30d", label: "Investidores sem contacto >30d (invertido)" },
    { id: "investidores_ab_reuniao", label: "Investidores A/B com reunião" },
    { id: "investidores_nda", label: "Investidores com NDA assinado" },
    { id: "investidores_capital", label: "Investidores com capital transferido" },
    { id: "investidores_ab_contacto", label: "Investidores A/B com contacto recente" },
    { id: "investidores_ab_total", label: "Total investidores A/B" },
    { id: "consultores_followup_semana", label: "Follow-ups consultores esta semana" },
    { id: "consultores_followup_em_dia", label: "Consultores ativos com follow-up em dia" },
    { id: "consultores_com_call", label: "Consultores ativos com Data Primeira Call" },
    { id: "consultores_ativos", label: "Total consultores ativos" },
    { id: null, label: "(Manual — introduzir valor à mão)" },
  ]);
});

// Criar OKR
app.post("/okrs", async (c: any) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const { trimestre, objectivo, ordem, krs, regiao: regiaoBody } = body;
    if (!trimestre || !objectivo) return c.json({ error: "trimestre e objectivo são obrigatórios" }, 400);
    // OKR herda região: explícita no body > região activa do operador > NULL (global).
    const regiao = regiaoBody === null ? null : (regiaoBody || regiaoFrom(c) || null);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await pool.query(
      "INSERT INTO okrs (id, trimestre, objectivo, ordem, regiao, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
      [id, trimestre, objectivo, ordem || 0, regiao, now, now],
    );
    if (krs?.length) {
      for (let i = 0; i < krs.length; i++) {
        const kr = krs[i];
        const krId = crypto.randomUUID();
        await pool.query(
          "INSERT INTO okr_krs (id, okr_id, kr, meta, unidade, tipo, fonte, invertido, ordem, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
          [krId, id, kr.kr, kr.meta || 1, kr.unidade || "", kr.tipo || "acumulado", kr.fonte || null, kr.invertido || false, i, now, now],
        );
      }
    }
    return c.json({ id, trimestre, objectivo }, 201);
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

// Seed OKRs Q2 2026 se tabela vazia
app.post("/okrs/seed-q2", async (c: any) => {
  try {
    const { rows } = await pool.query("SELECT COUNT(*) as c FROM okrs WHERE trimestre = 'Q2 2026'");
    if (parseInt(rows[0].c) > 0) return c.json({ ok: true, message: "OKRs Q2 já existem" });

    const now = new Date().toISOString();
    const okrsData = [
      { obj: "Fechar o primeiro deal WH", krs: [
        { kr: "10 imóveis adicionados/semana × 4 semanas", meta: 10, unidade: "/sem", fonte: "imoveis_semana" },
        { kr: "4 visitas realizadas", meta: 4, fonte: "imoveis_com_visita" },
        { kr: "2 propostas enviadas", meta: 2, fonte: "imoveis_com_proposta" },
        { kr: "1 contrato assinado", meta: 1, fonte: "negocios_total" },
      ] },
      { obj: "Captar primeiro capital passivo", krs: [
        { kr: "3 reuniões com investidores A/B", meta: 3, fonte: "investidores_ab_reuniao" },
        { kr: "1 NDA assinado", meta: 1, fonte: "investidores_nda" },
        { kr: "1 transferência de capital", meta: 1, fonte: "investidores_capital" },
      ] },
      { obj: "Activar rede de consultores", krs: [
        { kr: "10 follow-ups/semana × 4 semanas", meta: 10, unidade: "/sem", fonte: "consultores_followup_semana" },
        { kr: "5 consultores com follow-up em dia", meta: 5, fonte: "consultores_followup_em_dia" },
        { kr: "Data Primeira Call em consultores ativos", meta: 0, fonte: "consultores_com_call" },
      ] },
      { obj: "Disciplina de dados ≥ 80%", krs: [
        { kr: "0 imóveis ativos sem Modelo Negócio", meta: 0, fonte: "imoveis_sem_modelo", invertido: true },
        { kr: "100% investidores A/B com contacto", meta: 0, fonte: "investidores_ab_contacto" },
      ] },
    ];
    for (let i = 0; i < okrsData.length; i++) {
      const o = okrsData[i];
      const okrId = crypto.randomUUID();
      await pool.query(
        "INSERT INTO okrs (id, trimestre, objectivo, ordem, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6)",
        [okrId, "Q2 2026", o.obj, i, now, now],
      );
      for (let j = 0; j < o.krs.length; j++) {
        const kr: any = o.krs[j];
        const krId = crypto.randomUUID();
        await pool.query(
          "INSERT INTO okr_krs (id, okr_id, kr, meta, unidade, tipo, fonte, invertido, ordem, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)",
          [krId, okrId, kr.kr, kr.meta, kr.unidade || "", "acumulado", kr.fonte, kr.invertido || false, j, now, now],
        );
      }
    }
    return c.json({ ok: true, created: okrsData.length });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

// Actualizar OKR
app.put("/okrs/:id", async (c: any) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const { objectivo, ordem, regiao } = body;
    const now = new Date().toISOString();
    // regiao undefined = não tocar; null explícito = converter em global.
    const setRegiao = Object.prototype.hasOwnProperty.call(body, "regiao");
    if (setRegiao) {
      await pool.query(
        "UPDATE okrs SET objectivo = COALESCE($1, objectivo), ordem = COALESCE($2, ordem), regiao = $3, updated_at = $4 WHERE id = $5",
        [objectivo, ordem, regiao || null, now, c.req.param("id")],
      );
    } else {
      await pool.query(
        "UPDATE okrs SET objectivo = COALESCE($1, objectivo), ordem = COALESCE($2, ordem), updated_at = $3 WHERE id = $4",
        [objectivo, ordem, now, c.req.param("id")],
      );
    }
    return c.json({ ok: true });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

// Apagar OKR (cascade apaga KRs)
app.delete("/okrs/:id", async (c: any) => {
  try {
    await pool.query("DELETE FROM okrs WHERE id = $1", [c.req.param("id")]);
    return c.json({ ok: true });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

// Criar KR individual
app.post("/okrs/:okrId/krs", async (c: any) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const { kr, meta, unidade, tipo, fonte, invertido, ordem, valor_manual } = body;
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await pool.query(
      "INSERT INTO okr_krs (id, okr_id, kr, meta, unidade, tipo, fonte, invertido, ordem, valor_manual, created_at, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11)",
      [id, c.req.param("okrId"), kr, meta || 1, unidade || "", tipo || "acumulado", fonte || null, invertido || false, ordem || 0, fonte ? null : (valor_manual ?? 0), now],
    );
    return c.json({ id }, 201);
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

// Actualizar KR individual
app.put("/okr-krs/:id", async (c: any) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const { kr, meta, unidade, tipo, fonte, invertido, ordem, valor_manual } = body;
    const sets: string[] = [];
    const params: any[] = [];
    if (kr !== undefined) { sets.push(`kr = $${params.length + 1}`); params.push(kr); }
    if (meta !== undefined) { sets.push(`meta = $${params.length + 1}`); params.push(meta); }
    if (unidade !== undefined) { sets.push(`unidade = $${params.length + 1}`); params.push(unidade); }
    if (tipo !== undefined) { sets.push(`tipo = $${params.length + 1}`); params.push(tipo); }
    if (fonte !== undefined) { sets.push(`fonte = $${params.length + 1}`); params.push(fonte || null); }
    if (invertido !== undefined) { sets.push(`invertido = $${params.length + 1}`); params.push(invertido); }
    if (ordem !== undefined) { sets.push(`ordem = $${params.length + 1}`); params.push(ordem); }
    if (valor_manual !== undefined) { sets.push(`valor_manual = $${params.length + 1}`); params.push(valor_manual); }
    if (sets.length === 0) return c.json({ error: "nada para actualizar" }, 400);
    sets.push(`updated_at = $${params.length + 1}`); params.push(new Date().toISOString());
    params.push(c.req.param("id"));
    await pool.query(`UPDATE okr_krs SET ${sets.join(",")} WHERE id = $${params.length}`, params);
    return c.json({ ok: true });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

// Apagar KR individual
app.delete("/okr-krs/:id", async (c: any) => {
  try {
    await pool.query("DELETE FROM okr_krs WHERE id = $1", [c.req.param("id")]);
    return c.json({ ok: true });
  } catch (e: any) {
    return c.json({ error: e.message }, 500);
  }
});

// ════════════════════════════════════════════════════════════════
// ALERTAS
// ════════════════════════════════════════════════════════════════
app.get("/alertas", endpointCache(300000), async (c: any) => {
  try {
    const regiao = regiaoFrom(c);
    const [imoveis, investidoresRaw, consultoresRaw, negocios] = await Promise.all([
      getImóveis({ regiao }).catch(() => [] as any[]),
      getInvestidores({ regiao }),
      getConsultores({ regiao }).catch(() => [] as any[]),
      getNegócios({ regiao }),
    ]);
    // Excluir cópias duplicadas (Ativo/Passivo) para não contar a mesma pessoa duas vezes
    const investidores = investidoresRaw.filter(isInvestidorPrincipal);
    const now = new Date();
    const alerts: any[] = [];

    // ── Investidores Pendentes de Aprovação ──
    for (const inv of investidores) {
      if (inv.status !== "Pendente de Aprovação") continue;
      const created = inv.created_at ? new Date(inv.created_at) : null;
      const horas = created ? Math.floor(((now as any) - (created as any)) / 3600000) : null;
      const tempoLabel = horas == null ? "" : horas < 1 ? "agora" : horas < 24 ? `há ${horas}h` : `há ${Math.floor(horas / 24)}d`;
      alerts.push({
        tipo: "pendente_aprovacao",
        severidade: horas == null ? "aviso" : horas > 48 ? "critico" : "aviso",
        entidade: inv.nome,
        mensagem: `Investidor pendente de aprovação${tempoLabel ? " · entrou " + tempoLabel : ""}`,
        status: inv.status,
        id: inv.id,
      });
    }

    // ── Investidores sem contacto >7 dias ──
    const ESTADOS_TERMINAIS = new Set(["Descartado", "Inactivo", "Não qualificado"]);
    // Aguardar Oportunidades só é contactado quando há negócio: não conta como inactivo.
    const ESTADOS_PARCERIA = new Set(["Aguardar Oportunidades", "Parceria", "Investidor em parceria", "Em Parceria", "Investidor Ativo"]);
    const hojeIso = now.toISOString().slice(0, 10);
    for (const inv of investidores) {
      if (inv.status === "Pendente de Aprovação") continue;
      if (ESTADOS_TERMINAIS.has(inv.status)) continue;
      // Follow Up à espera do prazo (1/3/6 meses) não está inactivo.
      if (inv.status === "Follow Up" && String(inv.dataProximaAcao || "").slice(0, 10) >= hojeIso) continue;
      const diasSemReal = inv.diasSemContacto ?? (() => {
        const ultima = inv.dataUltimoContacto ?? inv.dataReuniao ?? inv.dataPrimeiroContacto;
        if (!ultima) return null;
        return Math.floor(((now as any) - (new Date(ultima) as any)) / 86400000);
      })();
      const diasSem = diasContados(diasSemReal, now);
      if (diasSem != null && diasSem > 7 && !ESTADOS_PARCERIA.has(inv.status)) {
        alerts.push({
          tipo: "inatividade_investidor",
          severidade: diasSem > 30 ? "critico" : diasSem > 14 ? "aviso" : "info",
          entidade: inv.nome,
          mensagem: `${diasSem} dias sem contacto`,
          status: inv.status,
          id: inv.id,
        });
      }
    }

    // ── Investidores marcados Inactivos recentemente ──
    for (const inv of investidores) {
      if (inv.status !== "Descartado" && inv.status !== "Inactivo") continue;
      const upd = inv.updatedAt || inv.updated_at;
      const diasDesdeMudanca = upd ? Math.floor(((now as any) - (new Date(upd) as any)) / 86400000) : null;
      if (diasDesdeMudanca != null && diasDesdeMudanca <= 7) {
        alerts.push({
          tipo: "investidor_inactivo_recente",
          severidade: "aviso",
          entidade: inv.nome,
          mensagem: `Marcado Inactivo${diasDesdeMudanca === 0 ? " hoje" : ` há ${diasDesdeMudanca}d`} · ${inv.motivoInatividade || inv.motivo_inatividade || "sem motivo"}`,
          status: inv.status,
          id: inv.id,
        });
      }
    }

    // ── Consultores com follow-up atrasado ──
    const CONS_ATIVOS = new Set(["Discovery Call", "Follow Up", "Parceria", "Aberto Parcerias", "Em Parceria", "Follow up", "Follow Up", "Acesso imoveis Off market"]);
    for (const c2 of consultoresRaw) {
      if (!CONS_ATIVOS.has(c2.estatuto)) continue;
      const proximo = proximoContactoContado(c2.dataProximoFollowUp);
      if (proximo && new Date(proximo) < now) {
        const diasAtraso = Math.floor(((now as any) - (new Date(proximo) as any)) / 86400000);
        alerts.push({
          tipo: "followup_consultor",
          severidade: diasAtraso > 14 ? "critico" : diasAtraso > 7 ? "aviso" : "info",
          entidade: c2.nome,
          mensagem: `Follow-up atrasado ${diasAtraso} dias`,
          status: c2.estatuto,
          id: c2.id,
        });
      }
    }

    // ── Consultores: sem primeiro contacto >48h / inativo >15d ──
    try {
      const { rows: pgConsultores } = await pool.query("SELECT id, nome, estatuto, created_at FROM consultores");
      const { rows: todasInteracoes } = await pool.query("SELECT consultor_id, data_hora FROM consultor_interacoes WHERE canal IS DISTINCT FROM 'Nota'");
      const interacoesPorConsultor: Record<string, any[]> = {};
      for (const i of todasInteracoes) {
        if (!interacoesPorConsultor[i.consultor_id]) interacoesPorConsultor[i.consultor_id] = [];
        interacoesPorConsultor[i.consultor_id].push(i);
      }

      const ESTATUTOS_ATIVOS = ["Follow up", "Discovery Call", "Follow Up", "Parceria", "Aberto Parcerias", "Acesso imoveis Off market", "Consultores em Parceria"];
      for (const c2 of pgConsultores) {
        const horasCriado = horasContadas(((now as any) - (new Date(c2.created_at) as any)) / 3600000, now);
        const interacoesCons = interacoesPorConsultor[c2.id] || [];

        if (horasCriado > 48 && interacoesCons.length === 0 && ESTATUTOS_ATIVOS.includes(c2.estatuto)) {
          alerts.push({
            tipo: "consultor_sem_contacto_48h",
            severidade: "critico",
            entidade: c2.nome,
            mensagem: `Criado há ${Math.floor(horasCriado)}h sem contacto registado`,
            status: c2.estatuto,
            id: c2.id,
          });
        }

        if (interacoesCons.length > 0) {
          const ultimaData = interacoesCons.reduce((max, i) => {
            const d = new Date(i.data_hora);
            return d > max ? d : max;
          }, new Date(0));
          const diasSemContacto = diasContados(Math.floor(((now as any) - (ultimaData as any)) / 86400000), now);
          if (diasSemContacto > 15) {
            const imoveisConsultor = imoveis.filter((im) => im.nomeConsultor?.trim().toLowerCase() === c2.nome?.trim().toLowerCase());
            const imovelRecente = imoveisConsultor.some((im) =>
              im.dataAdicionado && new Date(im.dataAdicionado) > ultimaData
            );
            if (!imovelRecente) {
              alerts.push({
                tipo: "consultor_inativo_15d",
                severidade: "aviso",
                entidade: c2.nome,
                mensagem: `${diasSemContacto} dias sem contacto`,
                status: c2.estatuto,
                id: c2.id,
              });
            }
          }
        }
      }
    } catch (e: any) {
      console.warn("[alertas] Erro ao verificar interacções consultores:", e.message);
    }

    // ── Imóveis parados na mesma fase >5 dias ──
    const ESTADOS_NEG = new Set(["Descartado", "Nao interessa", "Não interessa", "Cancelado"]);
    const ESTADOS_FINAIS = new Set([...ESTADOS_NEG, "Vendido", "Wholesaling", "Negócio em Curso", "CAEP", "Fix and Flip"]);
    for (const im of imoveis) {
      if (ESTADOS_COM_PROXIMO_PASSO.has(im.estado)) {
        const diasAtraso = diasProximoPassoUltrapassado(im.dataFollowUp, now);
        if (diasAtraso > 0) {
          alerts.push({
            tipo: "imovel_parado",
            severidade: diasAtraso > 15 ? "critico" : diasAtraso > 7 ? "aviso" : "info",
            entidade: im.nome,
            mensagem: `Próximo passo ultrapassado há ${diasAtraso} dia${diasAtraso === 1 ? "" : "s"} ("${im.estado}")`,
            estado: im.estado,
            id: im.id,
          });
        }
        continue;
      }
      if (ESTADOS_FINAIS.has(im.estado)) continue;
      const ultimaData = im.dataPropostaAceite ?? im.dataProposta ?? im.dataEstudoMercado ?? im.dataVisita ?? im.dataChamada ?? im.dataAdicionado;
      if (!ultimaData) continue;
      const diasParado = Math.floor(((now as any) - (new Date(ultimaData) as any)) / 86400000);
      if (diasParado > 5) {
        alerts.push({
          tipo: "imovel_parado",
          severidade: diasParado > 15 ? "critico" : diasParado > 7 ? "aviso" : "info",
          entidade: im.nome,
          mensagem: `${diasParado} dias na fase "${im.estado}"`,
          estado: im.estado,
          id: im.id,
        });
      }
    }

    // ── Campos obrigatórios em falta ──
    const camposEmFalta: any[] = [];

    for (const im of imoveis) {
      const missing: string[] = [];
      if (!im.dataAdicionado) missing.push("Data Adicionado");
      if (!im.origem) missing.push("Origem");
      if (!im.zona && im.zonas?.length === 0) missing.push("Zona");
      if (!im.tipologia) missing.push("Tipologia");
      if (ESTADOS_NEG.has(im.estado) && !im.motivoDescarte) missing.push("Motivo Descarte");
      if (["Wholesaling", "Negócio em Curso"].includes(im.estado) && !im.modeloNegocio) missing.push("Modelo de Negócio");
      if (missing.length > 0) camposEmFalta.push({ db: "Imóveis", nome: im.nome, campos: missing, id: im.id });
    }

    for (const inv of investidores) {
      const missing: string[] = [];
      if (!inv.dataPrimeiroContacto) missing.push("Data Primeiro Contacto");
      if (!inv.origem) missing.push("Origem");
      const QUALIFICADOS = ["Follow Up", "Aguardar Oportunidades", "Parceria", "Investidor Qualificado em Carteira", "Investidor em espera", "Investidor em parceria", "Em Parceria", "Negociação de Deal", "Investidor Ativo"];
      const PARCERIA = ["Parceria", "Investidor em parceria", "Em Parceria", "Investidor Ativo"];
      if (inv.classificacao.length === 0 && QUALIFICADOS.includes(inv.status)) missing.push("Classificação");
      if (PARCERIA.includes(inv.status) && inv.montanteInvestido === 0) missing.push("Montante Investido");
      if (missing.length > 0) camposEmFalta.push({ db: "Investidores", nome: inv.nome, campos: missing, id: inv.id });
    }

    for (const c2 of consultoresRaw) {
      const missing: string[] = [];
      if (!c2.contacto) missing.push("Contacto");
      if (c2.imobiliaria.length === 0) missing.push("Imobiliária");
      if (CONS_ATIVOS.has(c2.estatuto) && !c2.dataFollowUp && !c2.dataProximoFollowUp) missing.push("Data Follow Up");
      if (missing.length > 0) camposEmFalta.push({ db: "Consultores", nome: c2.nome, campos: missing, id: c2.id });
    }

    for (const neg of negocios) {
      const missing: string[] = [];
      if (!neg.categoria) missing.push("Categoria");
      if (!neg.fase) missing.push("Fase");
      if (neg.lucroEstimado === 0) missing.push("Lucro Estimado");
      if (neg.fase === "Vendido" && neg.lucroReal === 0) missing.push("Lucro Real");
      if (neg.fase === "Vendido" && !neg.dataVenda) missing.push("Data de Venda");
      if (missing.length > 0) camposEmFalta.push({ db: "Faturação", nome: neg.movimento, campos: missing, id: neg.id });
    }

    // ── Reuniões com relatório comercial novo (não vistas) ──
    try {
      const { rows: novasReunioes } = await pool.query(`
        SELECT r.id, r.titulo, r.data, r.entidade_tipo, r.entidade_id,
          COALESCE(i.nome, c.nome) AS entidade_nome
        FROM reunioes r
        LEFT JOIN investidores i ON r.entidade_tipo = 'investidores' AND i.id = r.entidade_id
        LEFT JOIN consultores  c ON r.entidade_tipo = 'consultores'  AND c.id = r.entidade_id
        WHERE r.analise_completa IS NOT NULL
          AND r.analise_vista = false
          AND r.entidade_id IS NOT NULL
        ORDER BY r.data DESC
        LIMIT 50
      `);
      for (const r of novasReunioes) {
        const dataStr = r.data ? new Date(r.data).toLocaleDateString("pt-PT", { day: "2-digit", month: "short" }) : "";
        alerts.push({
          tipo: "relatorio_reuniao_disponivel",
          severidade: "info",
          entidade: r.entidade_nome || r.titulo,
          mensagem: `Relatório da reunião disponível${dataStr ? ` (${dataStr})` : ""}`,
          reuniao_id: r.id,
          entidade_tipo: r.entidade_tipo,
          id: r.entidade_id,
        });
      }
    } catch (e: any) {
      console.warn("[alertas] Erro ao verificar relatórios de reuniões:", e.message);
    }

    // ── Alertas de análises de rentabilidade ──
    try {
      const { rows: analisesActivas } = await pool.query(`
        SELECT a.*, i.nome as imovel_nome FROM analises a
        JOIN imoveis i ON i.id = a.imovel_id
        WHERE a.activa = true
      `);
      for (const an of analisesActivas) {
        const st = typeof an.stress_tests === "string" ? JSON.parse(an.stress_tests || "null") : an.stress_tests;
        if (st?.pior?.lucro_liquido < 0) {
          alerts.push({
            tipo: "stress_prejuizo",
            severidade: an.lucro_liquido < 0 ? "critico" : "aviso",
            entidade: an.imovel_nome,
            mensagem: `Pior cenário: ${new Intl.NumberFormat("pt-PT", { style: "currency", currency: "EUR", maximumFractionDigits: 0 }).format(st.pior.lucro_liquido)} de prejuízo`,
            id: an.imovel_id,
          });
        }
        if (an.retorno_anualizado > 0 && an.retorno_anualizado < 8) {
          alerts.push({
            tipo: "ra_baixo",
            severidade: "aviso",
            entidade: an.imovel_nome,
            mensagem: `Retorno anualizado de apenas ${an.retorno_anualizado}%`,
            id: an.imovel_id,
          });
        }
        if (an.vpt > an.compra && an.compra > 0) {
          alerts.push({
            tipo: "vpt_superior",
            severidade: "info",
            entidade: an.imovel_nome,
            mensagem: "VPT superior ao preço de compra — IMT calculado sobre VPT",
            id: an.imovel_id,
          });
        }
        if (an.finalidade === "Empresa_isencao" && an.meses > 10) {
          alerts.push({
            tipo: "imt_caducidade",
            severidade: an.meses > 12 ? "critico" : "aviso",
            entidade: an.imovel_nome,
            mensagem: `Isenção IMT caduca aos 12 meses — prazo estimado: ${an.meses}m`,
            id: an.imovel_id,
          });
        }
      }
    } catch (e: any) {
      console.warn("[alertas] Erro ao verificar análises:", e.message);
    }

    // ── RGPD: dados a rever pelo prazo de conservação (auditoria D4) ──
    try { alerts.push(...await alertasConservacao(pool)); } catch (e: any) { console.warn("[alertas] conservação:", e.message); }

    // Documentação da empresa a expirar ou expirada (Administração › Documentos)
    try {
      const { rows: docsEmp } = await pool.query(`SELECT id, categoria, nome, data_validade FROM documentos_empresa WHERE data_validade IS NOT NULL`);
      alerts.push(...alertasDocumentosEmpresa(docsEmp));
    } catch (e: any) { if (!/does not exist/.test(e.message)) console.warn("[alertas] documentos empresa:", e.message); }

    // Tarefas abertas sem responsável ou sem prazo (auditoria D11)
    try {
      const { rows: abertas } = await pool.query(`SELECT id, tarefa, status, inicio, data_limite, funcionario FROM tarefas WHERE status NOT IN ('Concluída', 'Não compareceu') AND COALESCE(arquivada, false) = false AND COALESCE(por_aprovar, false) = false`);
      for (const t of abertas) {
        const falta = faltaNaTarefa(t);
        if (!falta) continue;
        const resp = String(t.funcionario || "").trim();
        alerts.push({ tipo: "tarefa_incompleta", severidade: "aviso", entidade: t.tarefa, mensagem: falta.replace("Indica", "Falta indicar"),
          id: t.id, ...(resp && !resp.includes(",") ? { responsavel: resp } : {}) });
      }
    } catch (e: any) { console.warn("[alertas] tarefas:", e.message); }

    // Despesas sem fatura/comprovativo e fecho do mês anterior (auditoria D3)
    try {
      const [{ rows: desp }, donos] = await Promise.all([
        pool.query(`SELECT id, movimento, data, timing, custo_mensal, custo_anual, documentos, enviada_contabilidade_em, regiao, created_at FROM despesas WHERE timing IN ('Único', 'Registado')`),
        donosDasRegioes(pool),
      ]);
      // O fecho mensal vem do estado real da contabilidade (fechos, prazo dia 5), não só das despesas.
      alerts.push(...alertasDeDespesas(desp, donos).filter((a: any) => a.tipo !== "fecho_contabilidade"));
    } catch (e: any) { console.warn("[alertas] despesas:", e.message); }
    try {
      alerts.push(...alertasContabilidade(await estadoContabilidade()));
    } catch (e: any) { console.warn("[alertas] contabilidade:", e.message); }

    // Responsável pela região de cada alerta (auditoria D10)
    try { alerts.splice(0, alerts.length, ...await juntarResponsavel(pool, alerts)); } catch (e: any) { console.warn("[alertas] responsável:", e.message); }

    // Sort by severity
    const SEV_ORDER: Record<string, number> = { critico: 0, aviso: 1, info: 2 };
    alerts.sort((a, b) => (SEV_ORDER[a.severidade] ?? 3) - (SEV_ORDER[b.severidade] ?? 3));

    return c.json({
      updatedAt: new Date().toISOString(),
      alertas: alerts,
      camposEmFalta,
      resumo: {
        total: alerts.length,
        criticos: alerts.filter((a) => a.severidade === "critico").length,
        avisos: alerts.filter((a) => a.severidade === "aviso").length,
        info: alerts.filter((a) => a.severidade === "info").length,
        camposIncompletos: camposEmFalta.length,
      },
    });
  } catch (err: any) {
    console.error("[alertas]", err.message);
    return c.json({ error: err.message }, 500);
  }
});

// ════════════════════════════════════════════════════════════════
// WEEKLY PULSE
// ════════════════════════════════════════════════════════════════
app.get("/weekly-pulse", async (c: any) => {
  try {
    const regiao = regiaoFrom(c);
    const [imoveis, investidoresRaw, consultoresRaw, negocios, despesas, visitas] = await Promise.all([
      getImóveis({ regiao }).catch(() => [] as any[]),
      getInvestidores({ regiao }),
      getConsultores({ regiao }).catch(() => [] as any[]),
      getNegócios({ regiao }),
      getDespesas({ regiao }),
      getVisitas({ regiao }).catch(() => [] as any[]),
    ]);
    // Excluir cópias duplicadas (Ativo/Passivo) para não contar a mesma pessoa duas vezes
    const investidores = investidoresRaw.filter(isInvestidorPrincipal);
    const now = new Date();
    const wDay = now.getDay();
    const weekStart = new Date(now);
    weekStart.setDate(now.getDate() - (wDay === 0 ? 6 : wDay - 1));
    weekStart.setHours(0, 0, 0, 0);

    function inWeek(dateStr: any) {
      if (!dateStr) return false;
      return new Date(dateStr) >= weekStart && new Date(dateStr) <= now;
    }

    // Atividades da semana
    const imoveisAdicionados = imoveis.filter((i) => inWeek(i.dataAdicionado)).length;
    const chamadasFeitas = imoveis.filter((i) => inWeek(i.dataChamada)).length;
    // Visitas: contar da tabela 'visitas' (multiplas por imovel, com estado).
    // So conta as marcadas como 'realizada' que ja aconteceram.
    const visitasFeitas = visitas.filter((v) => v.estado === "realizada" && inWeek(v.dataHora)).length;
    const propostasEnviadas = imoveis.filter((i) => inWeek(i.dataProposta)).length;
    const dealsFechados = negocios.filter((n) => inWeek(n.dataVenda) || inWeek(n.dataCompra)).length;

    // Alertas críticos
    const ESTADOS_NEG = new Set(["Descartado", "Nao interessa", "Não interessa", "Cancelado"]);
    const imoveisParados = imoveis.filter((i) => {
      // Pendentes e Follow Up esperam por uma data marcada: só ficam parados
      // quando o próximo passo (data_follow_up) já passou.
      if (ESTADOS_COM_PROXIMO_PASSO.has(i.estado)) return diasProximoPassoUltrapassado(i.dataFollowUp, now) > 0;
      if (ESTADOS_NEG.has(i.estado) || ["Vendido", "Wholesaling", "Negócio em Curso", "CAEP", "Fix and Flip"].includes(i.estado)) return false;
      const ultima = i.dataPropostaAceite ?? i.dataProposta ?? i.dataEstudoMercado ?? i.dataVisita ?? i.dataChamada ?? i.dataAdicionado;
      if (!ultima) return false;
      return ((now as any) - (new Date(ultima) as any)) / 86400000 > 7;
    }).length;

    const investSemContacto = investidores.filter((i) => {
      const dias = i.diasSemContacto ?? (() => {
        const u = i.dataUltimoContacto ?? i.dataReuniao ?? i.dataPrimeiroContacto;
        return u ? Math.floor(((now as any) - (new Date(u) as any)) / 86400000) : null;
      })();
      return dias != null && diasContados(dias, now) > 14;
    }).length;

    const CONS_ATIVOS = new Set(["Discovery Call", "Follow Up", "Parceria", "Aberto Parcerias", "Em Parceria", "Follow up", "Follow Up", "Acesso imoveis Off market"]);
    const consFollowUpAtrasado = consultoresRaw.filter((c2) =>
      CONS_ATIVOS.has(c2.estatuto) && c2.dataProximoFollowUp && new Date(proximoContactoContado(c2.dataProximoFollowUp)) < now
    ).length;

    // Cash
    const burnRate = calcBurnRateMensal(despesas);
    const lucroPendente = round2(negocios.filter((n) => n.pagamentoEmFalta).reduce((s, n) => s + n.lucroEstimado, 0));
    const runway = burnRate > 0 ? round2(lucroPendente / burnRate) : null;

    // Pulse score (0-100)
    let score = 50; // base
    score += Math.min(imoveisAdicionados * 5, 15); // até +15 por imóveis novos
    score += Math.min(chamadasFeitas * 3, 10); // até +10 por chamadas
    score += Math.min(visitasFeitas * 5, 10); // até +10 por visitas
    score += dealsFechados * 15; // +15 por deal
    score -= Math.min(imoveisParados * 2, 15); // até -15 por parados
    score -= Math.min(investSemContacto * 1, 10); // até -10 por inativos
    score -= Math.min(consFollowUpAtrasado * 1, 10); // até -10 por follow-ups
    score = Math.max(0, Math.min(100, score));

    const status = score >= 75 ? "excelente" : score >= 50 ? "bom" : score >= 30 ? "atenção" : "crítico";

    const payload = {
      semana: { de: weekStart.toISOString().slice(0, 10), ate: now.toISOString().slice(0, 10) },
      score,
      status,
      atividades: { imoveisAdicionados, chamadasFeitas, visitasFeitas, propostasEnviadas, dealsFechados },
      alertas: { imoveisParados, investSemContacto, consFollowUpAtrasado, ...(await alertasClassificacao(pool).catch(() => ({}))) },
      financeiro: { burnRate, lucroPendente, runway },
    };
    return c.json(payload);
  } catch (err: any) {
    console.error("[weekly-pulse]", err.message);
    return c.json({ error: err.message }, 500);
  }
});

// ════════════════════════════════════════════════════════════════
// OPS SCORECARD
// ════════════════════════════════════════════════════════════════
app.get("/ops-scorecard", async (c: any) => {
  try {
    const [imoveis, consultoresRaw, negocios, investidoresRaw] = await Promise.all([
      getImóveis().catch(() => [] as any[]),
      getConsultores().catch(() => [] as any[]),
      getNegócios(),
      getInvestidores(),
    ]);
    // Excluir cópias duplicadas (Ativo/Passivo) para não contar a mesma pessoa duas vezes
    const investidores = investidoresRaw.filter(isInvestidorPrincipal);
    const now = new Date();
    const CONS_ATIVOS = new Set(["Discovery Call", "Follow Up", "Parceria", "Aberto Parcerias", "Em Parceria", "Follow up", "Follow Up", "Acesso imoveis Off market", "Consultores em Parceria"]);
    const ESTADOS_NEG = new Set(["Descartado", "Nao interessa", "Não interessa", "Cancelado"]);

    // Consultores ativos
    const consAtivos = consultoresRaw.filter((c2) => CONS_ATIVOS.has(c2.estatuto));
    const consParceria = consultoresRaw.filter((c2) => c2.estatuto === "Parceria" || c2.estatuto === "Consultores em Parceria" || c2.estatuto === "Em Parceria");
    const taxaAtivacao = consultoresRaw.length > 0 ? round2(consAtivos.length / consultoresRaw.length * 100) : 0;

    // Pipeline velocity
    const imoveisAtivos = imoveis.filter((i) => !ESTADOS_NEG.has(i.estado));
    const tempoMedioFase = (() => {
      const tempos = imoveisAtivos.map((i) => {
        const ultima = i.dataPropostaAceite ?? i.dataProposta ?? i.dataEstudoMercado ?? i.dataVisita ?? i.dataChamada ?? i.dataAdicionado;
        if (!ultima) return null;
        return Math.floor(((now as any) - (new Date(ultima) as any)) / 86400000);
      }).filter((v) => v != null) as number[];
      return tempos.length > 0 ? round2(tempos.reduce((s, v) => s + v, 0) / tempos.length) : null;
    })();

    // Ranking consultores (top 10 por leads)
    const byNome: Record<string, any> = {};
    for (const im of imoveis) {
      const nome = im.nomeConsultor?.trim();
      if (!nome) continue;
      if (!byNome[nome]) byNome[nome] = { total: 0, ativos: 0, descartados: 0, avancados: 0, visitas: 0 };
      byNome[nome].total++;
      if (ESTADOS_NEG.has(im.estado)) byNome[nome].descartados++;
      else byNome[nome].ativos++;
      if (im.dataVisita) byNome[nome].visitas++;
      if (["Wholesaling", "Negócio em Curso", "Estudo de VVR", "Enviar proposta ao investidor"].includes(im.estado)) byNome[nome].avancados++;
    }

    const rankingConsultores = Object.entries(byNome)
      .map(([nome, v]: [string, any]) => ({
        nome,
        ...v,
        taxaConversao: v.total > 0 ? round2(v.avancados / v.total * 100) : 0,
        consultor: consultoresRaw.find((c2) => c2.nome === nome),
      }))
      .sort((a, b) => b.total - a.total)
      .slice(0, 15);

    // Pipeline por zona
    const porZona: Record<string, any> = {};
    for (const im of imoveis) {
      const zona = im.zonas?.[0] ?? im.zona ?? "Sem zona";
      if (!porZona[zona]) porZona[zona] = { total: 0, ativos: 0, valor: 0 };
      porZona[zona].total++;
      if (!ESTADOS_NEG.has(im.estado)) {
        porZona[zona].ativos++;
        porZona[zona].valor += im.askPrice || 0;
      }
    }
    const zonas = Object.entries(porZona)
      .map(([zona, v]: [string, any]) => ({ zona, ...v, valor: round2(v.valor) }))
      .sort((a, b) => b.ativos - a.ativos);

    // Tempo médio por fase do pipeline
    const faseTimings: Record<string, any> = {};
    const FUNIL = ["dataChamada", "dataVisita", "dataEstudoMercado", "dataProposta", "dataPropostaAceite"];
    const FUNIL_LABELS = ["Lead → Chamada", "Chamada → Visita", "Visita → Estudo", "Estudo → Proposta", "Proposta → Aceite"];
    const FUNIL_FROM = ["dataAdicionado", "dataChamada", "dataVisita", "dataEstudoMercado", "dataProposta"];
    for (let idx = 0; idx < FUNIL.length; idx++) {
      const dias = imoveis.map((i) => {
        const from = i[FUNIL_FROM[idx]];
        const to = i[FUNIL[idx]];
        if (!from || !to) return null;
        const d = ((new Date(to) as any) - (new Date(from) as any)) / 86400000;
        return d >= 0 && d < 365 ? d : null;
      }).filter((v) => v != null) as number[];
      faseTimings[FUNIL_LABELS[idx]] = dias.length > 0 ? round2(dias.reduce((s, v) => s + v, 0) / dias.length) : null;
    }

    // Investidores: funil de conversão
    const invTotal = investidores.length;
    const invReuniao = investidores.filter((i) => i.dataReuniao).length;
    const invClassificado = investidores.filter((i) => i.classificacao?.length > 0).length;
    const invParceria = investidores.filter((i) => ["Parceria", "Investidor em parceria", "Em Parceria"].includes(i.status)).length;
    const invTaxaConversao = invTotal > 0 ? round2(invParceria / invTotal * 100) : 0;

    return c.json({
      updatedAt: new Date().toISOString(),
      consultores: {
        total: consultoresRaw.length,
        ativos: consAtivos.length,
        emParceria: consParceria.length,
        taxaAtivacao,
      },
      pipeline: {
        imoveisAtivos: imoveisAtivos.length,
        imoveisTotal: imoveis.length,
        tempoMedioFase,
        faseTimings,
      },
      investidores: {
        total: invTotal,
        comReuniao: invReuniao,
        classificados: invClassificado,
        emParceria: invParceria,
        taxaConversao: invTaxaConversao,
      },
      negocios: { total: negocios.length, fechados: negocios.filter((n) => n.fase === "Vendido").length },
      rankingConsultores,
      zonas,
    });
  } catch (err: any) {
    console.error("[ops-scorecard]", err.message);
    return c.json({ error: err.message }, 500);
  }
});

// ════════════════════════════════════════════════════════════════
// TIME TRACKING
// ════════════════════════════════════════════════════════════════
app.get("/time-tracking", async (c: any) => {
  try {
    const [tarefas, negocios, despesas] = await Promise.all([
      getTarefas(),
      getNegócios(),
      getDespesas().catch(() => [] as any[]),
    ]);

    const now = new Date();
    const { ano, month } = getMesAtual();
    const CUSTO_HORA = 15;

    // Filtrar outliers (>24h numa tarefa = erro de dados)
    const tarefasValidas = tarefas.filter((t) => t.tempoHoras > 0 && t.tempoHoras <= 24);
    const totalHoras = round2(tarefasValidas.reduce((s, t) => s + t.tempoHoras, 0));
    const totalTarefas = tarefasValidas.length;

    // ── Por funcionário (split: tarefas comuns contam para ambos) ──
    const NOMES_EQUIPA = ["João Abreu", "Alexandre Mendes"];
    const porFuncionario: Record<string, any> = {};
    for (const nome of NOMES_EQUIPA) porFuncionario[nome] = { horas: 0, tarefas: 0, concluidas: 0 };
    for (const t of tarefasValidas) {
      const f = t.funcionario || "";
      // Se contém ambos nomes (separados por vírgula), atribuir a cada um
      const pessoas = NOMES_EQUIPA.filter((n) => f.includes(n));
      if (pessoas.length === 0) pessoas.push("Não atribuído");
      for (const p of pessoas) {
        if (!porFuncionario[p]) porFuncionario[p] = { horas: 0, tarefas: 0, concluidas: 0 };
        porFuncionario[p].horas += t.tempoHoras; // horas completas para cada pessoa
        porFuncionario[p].tarefas++;
        if (t.status === "Concluída") porFuncionario[p].concluidas++;
      }
    }
    const funcionarios = Object.entries(porFuncionario)
      .filter(([, v]: [string, any]) => v.tarefas > 0)
      .map(([nome, v]: [string, any]) => ({
        nome,
        horas: round2(v.horas),
        tarefas: v.tarefas,
        concluidas: v.concluidas,
        custoTotal: round2(v.horas * CUSTO_HORA),
        taxaConclusao: v.tarefas > 0 ? round2(v.concluidas / v.tarefas * 100) : 0,
      })).sort((a, b) => b.horas - a.horas);

    // ── Por mês ──
    const porMes: Record<string, any> = {};
    for (const t of tarefasValidas) {
      if (!t.inicio) continue;
      const m = t.inicio.substring(0, 7);
      if (!porMes[m]) porMes[m] = { horas: 0, tarefas: 0, custoHoras: 0 };
      porMes[m].horas += t.tempoHoras;
      porMes[m].tarefas++;
      porMes[m].custoHoras += t.tempoHoras * CUSTO_HORA;
    }
    const meses = Object.entries(porMes)
      .map(([mes, v]: [string, any]) => ({ mes, horas: round2(v.horas), tarefas: v.tarefas, custoHoras: round2(v.custoHoras) }))
      .sort((a, b) => a.mes.localeCompare(b.mes));

    // ── Por mês + funcionário (split tarefas comuns) ──
    const porMesFunc: Record<string, any> = {};
    for (const t of tarefasValidas) {
      if (!t.inicio) continue;
      const m = t.inicio.substring(0, 7);
      const f = t.funcionario || "";
      const pessoas = NOMES_EQUIPA.filter((n) => f.includes(n));
      if (pessoas.length === 0) pessoas.push("Não atribuído");
      for (const p of pessoas) {
        const key = `${m}|${p}`;
        if (!porMesFunc[key]) porMesFunc[key] = { mes: m, funcionario: p, horas: 0, tarefas: 0 };
        porMesFunc[key].horas += t.tempoHoras;
        porMesFunc[key].tarefas++;
      }
    }
    const mesesFuncionario = Object.values(porMesFunc)
      .filter((v: any) => v.tarefas > 0)
      .map((v: any) => ({ ...v, horas: round2(v.horas) }))
      .sort((a: any, b: any) => a.mes.localeCompare(b.mes) || a.funcionario.localeCompare(b.funcionario));

    // ── Por tipo de actividade (normalizado) ──
    const CATEGORIAS: Record<string, RegExp> = {
      "Cold Call de Imóveis": /cold call/i,
      "Discovery Call de Imóveis": /discovery call/i,
      "Pesquisa de Imóveis": /pesquisa.*im[oó]ve/i,
      "Prospeção de Consultores": /consult/i,
      "Follow-up de Investidores": /follow.*up.*invest|contacto.*invest/i,
      "Reunião com Investidores": /reuni[ãa]o.*invest|call.*invest/i,
      "Reunião de Equipa": /reuni[ãa]o.*(semanal|lu[ií]s|equipa)/i,
      "Visita a Potencial Oportunidade": /visita/i,
      "Proposta e Negociação": /proposta|negocia/i,
      "Apresentação de Negócio a Investidores": /apresenta[çc][ãa]o/i,
      "Processos e SOP": /sop|processo/i,
      "Planeamento": /planeamento|an[aá]lise.*semanal|defini[çc][ãa]o/i,
      "Plataforma e IA": /dashboard|claude|crm|plataforma|otimiza[çc][ãa]o/i,
      "Análise de Negócio": /an[aá]lise|estudo.*mercado|vvr/i,
    };
    const porCategoria: Record<string, any> = {};
    for (const t of tarefasValidas) {
      // Usar categoria guardada na DB; fallback para regex se vazia
      let cat = t.categoria || null;
      if (!cat) {
        cat = "Sem categoria";
        for (const [nome, regex] of Object.entries(CATEGORIAS)) {
          if (regex.test(t.tarefa)) {
            cat = nome;
            break;
          }
        }
      }
      if (!porCategoria[cat]) porCategoria[cat] = { horas: 0, tarefas: 0 };
      porCategoria[cat].horas += t.tempoHoras;
      porCategoria[cat].tarefas++;
    }
    const categorias = Object.entries(porCategoria)
      .map(([categoria, v]: [string, any]) => ({
        categoria,
        horas: round2(v.horas),
        tarefas: v.tarefas,
        pctHoras: totalHoras > 0 ? round2(v.horas / totalHoras * 100) : 0,
        custoTotal: round2(v.horas * CUSTO_HORA),
      }))
      .sort((a, b) => b.horas - a.horas);

    // ── Mês actual ──
    const horasMesActual = round2(tarefasValidas
      .filter((t) => t.inicio && isMonth(t.inicio, ano, month))
      .reduce((s, t) => s + t.tempoHoras, 0));
    const tarefasMesActual = tarefasValidas.filter((t) => t.inicio && isMonth(t.inicio, ano, month)).length;
    const horasMesEfectuadas = round2(tarefasValidas.filter((t) => t.inicio && isMonth(t.inicio, ano, month) && t.status === 'Concluída').reduce((s, t) => s + t.tempoHoras, 0));

    // ── Semana actual ──
    // Ultimos 7 dias ate agora (exclui tarefas futuras)
    const naSemana = (t: any) => { if (!t.inicio) return false; const dias = (now.getTime() - new Date(t.inicio).getTime()) / 86400000; return dias >= 0 && dias < 7 }
    const horasSemanaPlaneadas = round2(tarefasValidas.filter(naSemana).reduce((s, t) => s + t.tempoHoras, 0));
    const horasSemana = round2(tarefasValidas.filter((t) => naSemana(t) && t.status === 'Concluída').reduce((s, t) => s + t.tempoHoras, 0));

    // ── KPIs derivados ──
    // Revenue per hour
    const receitaTotal = round2(negocios.reduce((s, n) => s + (n.lucroReal || n.lucroEstimado), 0));
    const receitaRealizada = round2(negocios.filter((n) => n.fase === "Vendido").reduce((s, n) => s + n.lucroReal, 0));
    const horasConcluidas = round2(tarefasValidas.filter((t) => t.status === "Concluída").reduce((s, t) => s + t.tempoHoras, 0));
    const rph = horasConcluidas > 0 ? round2(receitaTotal / horasConcluidas) : null;
    const rphRealizado = horasConcluidas > 0 && receitaRealizada > 0 ? round2(receitaRealizada / horasConcluidas) : null;

    // Custo por hora (horas × 15€ + custos fixos rateados)
    const burnRateMensal = calcBurnRateMensal(despesas) || 360.40;
    const custoHorasTotal = round2(horasConcluidas * CUSTO_HORA);
    const mesesOp = meses.length || 1;
    const custoFixoTotal = round2(burnRateMensal * mesesOp);
    const custoOperacaoTotal = round2(custoHorasTotal + custoFixoTotal);

    // Horas por deal
    const horasPorDeal = negocios.length > 0 ? round2(horasConcluidas / negocios.length) : null;
    const custoPorDeal = negocios.length > 0 ? round2(custoOperacaoTotal / negocios.length) : null;

    // Produtividade (horas concluídas / horas totais)
    const taxaProdutividade = totalHoras > 0 ? round2(horasConcluidas / totalHoras * 100) : null;

    // Horas por tipo de actividade comercial (para CAC refinado)
    const horasProspeccao = round2((porCategoria["Pesquisa de Imóveis"]?.horas ?? 0) + (porCategoria["Cold Call de Imóveis"]?.horas ?? 0) + (porCategoria["Discovery Call de Imóveis"]?.horas ?? 0) + (porCategoria["Cold Call a Consultores"]?.horas ?? 0) + (porCategoria["Cold Call a Investidores"]?.horas ?? 0) + (porCategoria["Cold Call a Parceiros"]?.horas ?? 0) + (porCategoria["Prospeção de Consultores"]?.horas ?? 0) + (porCategoria["Prospeção de Investidores"]?.horas ?? 0));
    const horasAnalise = round2((porCategoria["Análise de Negócio"]?.horas ?? 0));
    const horasRelacional = round2((porCategoria["Follow-up de Imóveis"]?.horas ?? 0) + (porCategoria["Follow-up de Consultores"]?.horas ?? 0) + (porCategoria["Reunião com Consultores"]?.horas ?? 0) + (porCategoria["Onboarding de Investidores"]?.horas ?? 0) + (porCategoria["Discovery Call a Consultores"]?.horas ?? 0) + (porCategoria["Discovery Call a Investidores"]?.horas ?? 0) + (porCategoria["Discovery Call a Parceiros"]?.horas ?? 0) + (porCategoria["Follow-up de Parceiros"]?.horas ?? 0) + (porCategoria["Reunião com Parceiros"]?.horas ?? 0) + (porCategoria["Follow-up de Investidores"]?.horas ?? 0) + (porCategoria["Reunião com Investidores"]?.horas ?? 0));
    const horasGestao = round2((porCategoria["Planeamento"]?.horas ?? 0) + (porCategoria["Processos e SOP"]?.horas ?? 0) + (porCategoria["Plataforma e IA"]?.horas ?? 0) + (porCategoria["Reunião de Equipa"]?.horas ?? 0));

    // Status das tarefas
    // «Atrasada» é calculada pelo prazo (auditoria D11)
    const statusTarefas = { aFazer: 0, emAndamento: 0, concluida: 0, atrasada: 0 };
    for (const t of tarefas) {
      if (tarefaConcluida(t)) statusTarefas.concluida++;
      else if (tarefaAtrasada(t)) statusTarefas.atrasada++;
      else if (t.status === "Em andamento") statusTarefas.emAndamento++;
      else statusTarefas.aFazer++;
    }

    return c.json({
      updatedAt: new Date().toISOString(),
      resumo: {
        totalHoras,
        totalTarefas,
        horasMesActual, horasMesEfectuadas,
        tarefasMesActual,
        horasSemana, horasSemanaPlaneadas,
        custoHora: CUSTO_HORA,
        custoHorasTotal,
        custoFixoTotal,
        custoOperacaoTotal,
        horasConcluidas,
        taxaProdutividade,
        statusTarefas,
      },
      kpis: {
        rph,
        rphRealizado,
        receitaTotal,
        receitaRealizada,
        horasPorDeal,
        custoPorDeal,
        horasProspeccao,
        horasAnalise,
        horasRelacional,
        horasGestao,
        pctProspeccao: totalHoras > 0 ? round2(horasProspeccao / totalHoras * 100) : null,
        pctAnalise: totalHoras > 0 ? round2(horasAnalise / totalHoras * 100) : null,
        pctRelacional: totalHoras > 0 ? round2(horasRelacional / totalHoras * 100) : null,
        pctGestao: totalHoras > 0 ? round2(horasGestao / totalHoras * 100) : null,
      },
      funcionarios,
      meses,
      mesesFuncionario,
      categorias,
    });
  } catch (err: any) {
    console.error("[time-tracking]", err.message);
    return c.json({ error: err.message }, 500);
  }
});

// ════════════════════════════════════════════════════════════════
// DATA HEALTH
// ════════════════════════════════════════════════════════════════
app.get("/data-health", endpointCache(300000), async (c: any) => {
  try {
    const [imoveis, investidores, consultoresRaw, negocios, despesas] = await Promise.all([
      getImóveis().catch(() => [] as any[]),
      getInvestidores(),
      getConsultores().catch(() => [] as any[]),
      getNegócios(),
      getDespesas(),
    ]);

    function pctFilled(arr: any[], accessor: (item: any) => any) {
      if (arr.length === 0) return 0;
      const filled = arr.filter((item) => {
        const v = accessor(item);
        return v !== null && v !== undefined && v !== "" && v !== 0 && !(Array.isArray(v) && v.length === 0);
      }).length;
      return round2(filled / arr.length * 100);
    }

    const health: Record<string, any> = {
      imoveis: {
        total: imoveis.length,
        campos: {
          "Nome": pctFilled(imoveis, (i) => i.nome),
          "Ask Price": pctFilled(imoveis, (i) => i.askPrice),
          "Estado": pctFilled(imoveis, (i) => i.estado),
          "Data Adicionado": pctFilled(imoveis, (i) => i.dataAdicionado),
          "Origem": pctFilled(imoveis, (i) => i.origem),
          "Zona": pctFilled(imoveis, (i) => i.zonas?.length > 0 ? i.zonas : null),
          "Tipologia": pctFilled(imoveis, (i) => i.tipologia),
          "Data Chamada": pctFilled(imoveis, (i) => i.dataChamada),
          "Data Visita": pctFilled(imoveis, (i) => i.dataVisita),
          "Data Estudo": pctFilled(imoveis, (i) => i.dataEstudoMercado),
          "Data Proposta": pctFilled(imoveis, (i) => i.dataProposta),
          "Modelo Negócio": pctFilled(imoveis, (i) => i.modeloNegocio),
          "ROI": pctFilled(imoveis, (i) => i.roi),
          "Motivo Descarte": pctFilled(imoveis.filter((i) => new Set(["Descartado", "Nao interessa", "Não interessa"]).has(i.estado)), (i) => i.motivoDescarte),
        },
      },
      investidores: {
        total: investidores.length,
        campos: {
          "Nome": pctFilled(investidores, (i) => i.nome),
          "Status": pctFilled(investidores, (i) => i.status),
          "Origem": pctFilled(investidores, (i) => i.origem),
          "Data 1º Contacto": pctFilled(investidores, (i) => i.dataPrimeiroContacto),
          "Data Reunião": pctFilled(investidores, (i) => i.dataReuniao),
          "Data Último Contacto": pctFilled(investidores, (i) => i.dataUltimoContacto),
          "Classificação": pctFilled(investidores, (i) => i.classificacao?.length > 0 ? i.classificacao : null),
          "Capital Mínimo": pctFilled(investidores, (i) => i.capitalMin),
          "Capital Máximo": pctFilled(investidores, (i) => i.capitalMax),
          "Montante Investido": pctFilled(investidores, (i) => i.montanteInvestido),
          "NDA Assinado": pctFilled(investidores, (i) => i.ndaAssinado ? "sim" : null),
          "Estratégia": pctFilled(investidores, (i) => i.estrategia?.length > 0 ? i.estrategia : null),
          "Tipo Investidor": pctFilled(investidores, (i) => i.tipoInvestidor?.length > 0 ? i.tipoInvestidor : null),
          "ROI Investidor %": pctFilled(investidores, (i) => i.roiInvestidor),
        },
      },
      consultores: {
        total: consultoresRaw.length,
        campos: {
          "Nome": pctFilled(consultoresRaw, (c2) => c2.nome),
          "Estatuto": pctFilled(consultoresRaw, (c2) => c2.estatuto),
          "Contacto": pctFilled(consultoresRaw, (c2) => c2.contacto),
          "Imobiliária": pctFilled(consultoresRaw, (c2) => c2.imobiliaria?.length > 0 ? c2.imobiliaria : null),
          "Email": pctFilled(consultoresRaw, (c2) => c2.email),
          "Zona Atuação": pctFilled(consultoresRaw, (c2) => c2.zonas?.length > 0 ? c2.zonas : null),
          "Data Follow Up": pctFilled(consultoresRaw, (c2) => c2.dataFollowUp),
          "Imóveis Enviados": pctFilled(consultoresRaw, (c2) => c2.imoveisEnviados),
          "Imóveis Off/Market": pctFilled(consultoresRaw, (c2) => c2.imoveisOffMarket),
          "Data 1ª Call": pctFilled(consultoresRaw, (c2) => c2.dataPrimeiraCall),
          "Classificação": pctFilled(consultoresRaw, (c2) => c2.classificacao),
        },
      },
      faturacao: {
        total: negocios.length,
        campos: {
          "Movimento": pctFilled(negocios, (n) => n.movimento),
          "Categoria": pctFilled(negocios, (n) => n.categoria),
          "Fase": pctFilled(negocios, (n) => n.fase),
          "Lucro Estimado": pctFilled(negocios, (n) => n.lucroEstimado),
          "Lucro Real": pctFilled(negocios, (n) => n.lucroReal),
          "Data": pctFilled(negocios, (n) => n.data),
          "Data Compra": pctFilled(negocios, (n) => n.dataCompra),
          "Data Venda": pctFilled(negocios, (n) => n.dataVenda),
          "Capital Total": pctFilled(negocios, (n) => n.capitalTotal),
          "Nº Investidores": pctFilled(negocios, (n) => n.nInvestidores),
        },
      },
      despesas: {
        total: despesas.length,
        campos: {
          "Movimento": pctFilled(despesas, (d) => d.movimento),
          "Categoria": pctFilled(despesas, (d) => d.categoria),
          "Timing": pctFilled(despesas, (d) => d.timing),
          "Custo Mensal": pctFilled(despesas, (d) => d.custoMensal),
          "Data": pctFilled(despesas, (d) => d.data),
        },
      },
    };

    // Score global: média das médias de cada DB
    for (const db of Object.values(health)) {
      const vals = Object.values(db.campos) as number[];
      db.scoreMedio = vals.length > 0 ? round2(vals.reduce((s, v) => s + v, 0) / vals.length) : 0;
    }

    const scoreGlobal = round2(Object.values(health).reduce((s, db: any) => s + db.scoreMedio, 0) / Object.keys(health).length);

    return c.json({ updatedAt: new Date().toISOString(), scoreGlobal, databases: health });
  } catch (err: any) {
    console.error("[data-health]", err.message);
    return c.json({ error: err.message }, 500);
  }
});

app.get("/_health", (c: any) => c.json({ ok: true, fn: "dashboard" }));

Deno.serve(app.fetch);
