// Edge Function "crm" — port de src/db/routes.js (Express -> Hono).
// Traducao MECANICA: a logica dos handlers que so dependem dos CRUDs (crud.ts),
// do pool (pg.ts) e das queries (queries.ts) e portada na integra. Os handlers
// que dependem de modulos ainda nao portados (PDF, upload/multer, Drive, Gmail,
// Fireflies, Forms, scraping, reunioes IA, projetos-fases, relatorios, estudo
// de localizacao, Notion-sync, audit/descreverMudanca, leitura de disco)
// devolvem 501 (porting em curso) preservando metodo e path exactos.
//
// A ordem dos registos segue o ficheiro original linha-a-linha — Hono faz
// first-match-wins tal como o Express, por isso os endpoints especificos
// continuam registados ANTES dos crudRoutes/:id correspondentes.
import { createApp } from "../_shared/hono.ts";
import { diasContados, horasContadas } from "../_shared/alertasContacto.js";
import { requireAuth, requireInternalKey } from "../_shared/auth.ts";
import { assertPublicHttpUrl } from "../_shared/ssrfGuard.ts";
import { assertSafeUpload, AUDIO_ALLOWED_EXT, OFFICE_ALLOWED_EXT, checkUploadRateLimit, uploadRateLimitKey } from "../_shared/uploadGuard.ts";
import { ROLE_MODULES, RECORD_RESTRICTED_ROLES, NON_ID_SEGS } from "../_shared/roles.ts";
import { resolveOrProvisionUser } from "../_shared/userResolve.ts";
import pool from "../_shared/pg.ts";
import { funilSop23, gravarMetas, capitalDisciplina, painelPrc2 } from "../_shared/funilInvestidores.ts";
import { auditMiddleware, getAuditUser, perfisDaSessao } from "../_shared/audit.ts";
import {
  Imoveis, Investidores, Consultores, Negocios, Despesas, Tarefas,
  ConsultorInteracoes, InvestidorInteracoes, DocumentosInvestidor, Visitas,
  Empreiteiros, Parceiros, getDashboardStats, ensureColumn,
} from "../_shared/crud.ts";
import { getVisitasEnriquecidas, syncDataVisitaDerivada } from "../_shared/queries.ts";
import {
  generateCompiledReport,
} from "../_shared/pdfImovelDocs.ts";
import { persistDocumento, listDocumentos, urlAssinadaDocumento, apagarDocumentosDoImovel, apagarFotosDoImovel } from "../_shared/documentLifecycle.ts";
import { generateImovelPDF } from "../_shared/pdfReport.ts";
import { generateMeetingPDF } from "../_shared/pdfMeetingReport.ts";
import { generateChamadasInvestidoresPDF, generateChamadaInvestidorPDF } from "../_shared/pdfChamadasInvestidores.ts";
import {
  ensureInvestidorGravacoesTable, tabelaDaGravacao, sanitizeRegistoInvestidor, relatorioChamadasInvestidores, TIPOS_CHAMADA_INV,
  pedirAnaliseInvestidor, investidorGravacoesPorAnalisar, passoAnaliseInvestidor, falhaAnaliseInvestidor,
  callsParaGravacao, dadosDaTarefaParaGravacao, concluirTarefaDaGravacao,
  investidorPorNomeFicheiro, callAgendadaParaGravacao, criarCallParaGravacao, gravacaoJaImportada,
  lerSinteseInvestidores, pedirSinteseInvestidores, sintesesInvestidoresPorGerar, passoSinteseInvestidores, falhaSinteseInvestidores,
} from "../_shared/chamadasInvestidor.ts";
import { analyzeReuniao, pedirAnaliseReuniao, aplicarAnaliseReuniao } from "../_shared/meetingAnalysis.ts";
import {
  prepararCall, lerPreparacao, preparacoesDoInvestidor, preparacoesSemana, corrigirTipoCall, tipoChamadaSugerido,
  aplicarResumoReuniao, aplicarPreparacao, TIPO_FILA_PREPARACAO, TIPO_FILA_RESUMO,
} from "../_shared/preparacaoCall.ts";
import { generatePreparacaoCallsPDF } from "../_shared/pdfPreparacaoCalls.ts";
import { pedirPreparacao, lerPreparacaoChamada, aplicarPreparacaoChamada } from "../_shared/preparacaoChamada.ts";
import { TIPO_FILA as TIPO_FILA_PREP_CHAMADA, VERSAO_PROMPT as PROMPT_PREP_CHAMADA, FICHEIRO_ANEXO_A as ANEXO_A_PREP_CHAMADA } from "../_shared/preparacaoChamadaRegras.js";
import {
  TIPO_FILA_EXTRACAO, aplicarRespostaExtracao, camposIADoInvestidor, revisaoGravacao, confirmarRegistoGravacao,
  aceitarSugestao, rejeitarSugestao, reverterCampo, pedirBackfill, relatorioBackfill, pedirExtracao,
} from "../_shared/autopreenchimento.ts";
import { lerClassificacaoInvestidor, guardarScorecardDiscovery, validarClassificacaoInvestidor, reclassificarPelaRentabilidade } from "../_shared/classificacaoInvestidor.ts";
import { podeSerApresentado, aplicarPrazoFollowUp, validarEntradaAguardar, ESTADO_AGUARDAR } from "../_shared/classeInvestidor.js";
import { estadoIA, emFilaIA, enfileirarIA, jsonDaResposta, pedidosIAPendentes, iniciarIA, concluirIA, falharIA } from "../_shared/filaIA.ts";
import { isConfigured as firefliesConfigured, syncFireflies } from "../_shared/firefliesSync.ts";
import { TIPO_FILA_LOCALIZACAO, registarEstudo, lerAnaliseLocalizacao, guardarPesquisa, atualizarDecisoes, construirPedidoAnalise, marcarAnalisePedida, aplicarAnaliseLocalizacao, aplicarAFicha } from "../_shared/analiseLocalizacaoIA.js";
import { streamToBuffer } from "../_shared/pdfkitGuard.ts";
import PDFKitGuard from "../_shared/pdfkitGuard.ts";
import * as PDFLib from "pdf-lib";
import { LOGO_WHITE_PNG } from "../_shared/logoWhite.ts";
import { DOC_COLORS } from "../_shared/docTheme.ts";
import { carregarDadosDossie, gerarDossieInvestidor, marcarChecklistDossie } from "../_shared/pdfDossieInvestidor.ts";
import { removeFromStorage, supabase, uploadPublic, uploadPrivate } from "../_shared/storage.ts";
import { scrapePhotosFromLink } from "../_shared/linkScraper.ts";
import { isWholesaling } from "../_shared/modelos.ts";
import { avaliarEntrada, painelRequisitos, carregarDadosEntrada } from "../_shared/dealBreakers.ts";
import { PROMPT_EXTRATOR, MODELO_EXTRATOR, lerExtracao, contextoImovel, paraAnalise, camposParaFicha, afetacaoMista, nomesPreenchidos, contextoDespesa, leituraDaFatura, camposDaDespesa, nomesDaDespesa, avisoDeValor } from "../_shared/extratorDocumentos.ts";
import { documentosDe, temDocumento, anteriorARegra, valorDespesa } from "../_shared/regrasDespesas.ts";
import { camposMoeda, cambioParaEUR, MOEDAS } from "../_shared/cambio.ts";

// Descrição provisória de uma despesa criada a partir de uma fatura ainda por ler.
const RASCUNHO_FATURA = "Fatura em leitura…";
import { CATEGORIAS_DOCUMENTOS_EMPRESA } from "../_shared/documentosEmpresa.ts";
import { validarModeloImovel, validarCategoriaNegocio } from "../_shared/modeloNegocio.ts";
import { donosDasRegioes } from "../_shared/responsavelRegiao.ts";
import { tarefaAtrasada } from "../_shared/regrasTarefas.ts";
import { inserirTarefasDoModelo, concluirRecebimentoFee, recalcularFase, lerChecklist, checklistCompleta, investidoresDaFase, pedeDocumento, documentoDoItem, documentosEmFalta, contextoDocumentos } from "../_shared/projetoTarefas.ts";
import { baseLegal, mapaEstados, registar, retirar, retirados } from "../_shared/consentimentos.ts";
import {
  ensureClassificacaoTables, passoAnaliseConsultor, gravacoesPorAnalisar, falhaAnaliseConsultor, lerAvaliacaoConsultor, lerAvaliacao, validarAvaliacao, descartarAvaliacao,
  atualizarCompromisso, lerParametros, guardarParametros, painelRede, apagarDadosGravacoes, atualizarQualificacao, corrigirQualificacao,
  sugestoesConsultores, sugestoesTrimestrais, gerarTarefasSugestao, limparAudiosAntigos,
} from "../_shared/classificacaoConsultor.ts";
import { ensureOportunidadesScraperTable } from "../_shared/oportunidadesScraper.ts";

// 'Resposta' foi renomeado para 'Recebido' numa migração antiga (ver pg.ts);
// dados anteriores à migração ainda usam 'Resposta' — aceitar os dois.
const isDirecaoResposta = (direcao: string) => direcao === "Recebido" || direcao === "Resposta";
import {
  createImovelFolder, isConfigured as driveConfigured, listImovelFiles,
  moveImovelFolder, uploadDocToFolder, uploadUserFileToFolder, uploadComprovativoToFolder, downloadDriveFile,
  createInvestidorFolder, uploadDocumentoInvestidor, uploadDocumentoEmpresa, moverParaElementosApagados, ensureInvestidorFolderShared, uploadGravacao,
} from "../_shared/driveSync.ts";
import {
  autoOrganize, ensureLabels, isConfigured as gmailConfigured, organizeBatch, organizeMessage,
} from "../_shared/gmailSync.ts";
import { registerRegiaoRoutes } from "./regiaoRoutes.ts";
import { registerAnaliseRoutes, propagarParaImovel, resyncCaepInvestidores } from "./analiseRoutes.ts";
import { registerOrcamentoRoutes } from "./orcamentoRoutes.ts";
import { calcAnalise, calcStressTests, calcCAEP, paraGravar } from "../_shared/calcEngine.ts";
// ── Subsistema PROJETOS (Fix and Flip) ─────────────────────────
import {
  FASES_POR_CATEGORIA, getTemplateFases, getFaseConfigGlobal,
} from "../_shared/fasesFixFlip.ts";
import {
  generateFichaAcompanhamento, generateRelatorioAcompanhamento, generateRelatorioSemanalObra,
  generateMemoriaDescritiva, generateRelatorioSaida, semaforoDesvio,
} from "../_shared/pdfProjectoFixFlip.ts";
import { exportProjetoExcel } from "../_shared/projetoExcelExport.ts";
import { audit } from "../_shared/projetoAuditLog.ts";
import { gerarResumoProjeto, aplicarResumoProjeto } from "../_shared/projetoAiAssistant.ts";
import { sendEmail, isConfigured as emailConfigured } from "../_shared/emailService.ts";
// ── Subsistema RELATORIOS / EXPORTS / AUTOMATION (ultimo lote de stubs) ──
import {
  autoGerarRelatoriosSemanaisPendentes, gerarRelatorioSemanal, aplicarRelatorioSemanal,
} from "../_shared/relatorioSemanalAggregator.ts";
import { generateRelatorioSemanalPDF } from "../_shared/pdfRelatorioSemanal.ts";
import { generateRelatorioExpansaoGaia } from "../_shared/pdfRelatorioExpansaoGaia.ts";
import { DADOS_EXPANSAO_GAIA } from "../_shared/expansaoGaiaData.ts";
import { exportDepartment } from "../_shared/excelExport.ts";
import { listarFaturas, exportarZip, marcarEnviadas, validarDocumento, reabrirMes, enviarMes, listarEnvios } from "../_shared/contabilidade.ts";
import { generateDocx, getAvailableTypes } from "../_shared/docxGenerator.ts";
import { carregarChecklist, gravarManual } from "../_shared/checklistImovel.ts";
import { agendarPassoImovel, sincronizarTarefaVisita } from "../_shared/agendaEngine.ts";
import { agendarFollowUpImovelManual, registarFollowUpFeito } from "../_shared/followUpImovel.ts";
import { faseAoAgendarFollowUp, CHAMADAS_IMOVEL, chamadaSugerida } from "../_shared/pipelineImoveis.ts";
import { lerContactoPessoa, agendarContactoPessoa, registarContactoPessoa, editarContacto, apagarContacto, anotarPessoa, lerContactosDoImovel, juntarImovelAoContacto, alinharContactoComPessoa } from "../_shared/contactoPessoa.ts";
import { createClient } from "@supabase/supabase-js";
import { Buffer } from "node:buffer";

// Variavel de contexto guardada pelos middlewares (port de req.regiaoActiva).
declare module "@hono/hono" {
  interface ContextVariableMap {
    regiaoActiva: string;
  }
}

const app = createApp("/crm");

// Cabecalho Content-Disposition para PDFs: por defeito abre na pre-visualizacao
// (inline); com ?download=1 forca o descarregamento (attachment) para enviar a
// investidores ou guardar para analise.
const pdfDisposition = (c: any, filename: string) =>
  `${c.req.query("download") ? "attachment" : "inline"}; filename="${filename}"`;

const REGIOES_VALIDAS = new Set(["Coimbra", "AMP"]);
const TABELAS_ISOLADAS_REGIAO = new Set(["imoveis", "consultores", "negocios", "empreiteiros"]);
const PATH_TO_TABLE: Record<string, string> = {
  imoveis: "imoveis", consultores: "consultores", negocios: "negocios",
  empreiteiros: "empreiteiros", despesas: "despesas", tarefas: "tarefas", investidores: "investidores",
};

// ── Resolucao de utilizador para o CRM (port de routes.js resolveCrmUser) ──
// O CRM bypassa o auth global mas precisa do user para filtros (acessos,
// roles restritos, audit, notificacoes in-app). Sem service key (dev) -> null
// (o handler devolve tudo / age como admin, igual ao Express).
// RECORD_RESTRICTED_ROLES vem de ../_shared/roles.ts (fonte única).
//
// CRM_AUTH_CONFIGURED distingue "sem service key" (dev — os guards abaixo
// deixam passar, como o Express sem supabaseAdmin) de "service key existe mas
// não resolvi utilizador" (token ausente/inválido, ou JWT válido só que ainda
// sem linha em `users`) — este segundo caso tem de REJEITAR, não passar. Antes
// os guards tratavam os dois iguais (`if (!u) return next()`), o que deixava
// qualquer JWT válido de um utilizador ainda não provisionado (ex: primeiro
// pedido cai no CRM antes de bater em /api/users/me) aceder sem NENHUMA
// verificação de role — resolveOrProvisionUser (partilhado com "users") evita
// mesmo esse caso ao criar a linha aí, mas o guard fica correcto de qualquer forma.
const CRM_AUTH_CONFIGURED = !!(Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_SERVICE_KEY"));
const _crmAuthClient = CRM_AUTH_CONFIGURED
  ? createClient(
    Deno.env.get("SUPABASE_URL") || "https://mjgusjuougzoeiyavsor.supabase.co",
    (Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") || Deno.env.get("SUPABASE_SERVICE_KEY"))!,
  )
  : null;

// Memoizado por pedido: os middlewares (audit, só-consulta, requireModule,
// restrictByAccess) e os handlers chamam isto em cadeia — sem memo, cada pedido
// fazia 3-5 idas seguidas ao Supabase Auth (getUser) + outros tantos SELECT a
// `users`, o que tornava lento qualquer clique (notório no Apagar). Guarda-se a
// promise no contexto do pedido; nada passa de um pedido para o seguinte.
function resolveCrmUser(c: any): Promise<any | null> {
  let p = c.get("crmUserPromise");
  if (!p) {
    p = resolveCrmUserUncached(c);
    c.set("crmUserPromise", p);
  }
  return p;
}

async function resolveCrmUserUncached(c: any): Promise<any | null> {
  if (!_crmAuthClient) return null;
  const h = c.req.header("authorization");
  const token = (h?.startsWith("Bearer ") ? h.slice(7) : null) || c.req.query("token");
  if (!token) return null;
  try {
    const { data: { user }, error } = await _crmAuthClient.auth.getUser(token);
    if (error || !user?.email) return null;
    const u = await resolveOrProvisionUser({ id: user.id, email: user.email });
    return (await perfilEscolhido(c, user.email, u)) || u;
  } catch { return null; }
}

// Sessão partilhada pela equipa: o utilizador do pedido é o perfil escolhido
// no seletor (X-User-Id), não o dono da sessão. Assim "realizada por", o autor
// dos contactos e o funcionário das tarefas batem com o histórico de alterações
// (auditMiddleware usa a mesma regra). Só aceita perfis desta sessão.
async function perfilEscolhido(c: any, email: string, u: any): Promise<any | null> {
  const pedido = c.req.header("x-user-id");
  if (!pedido || pedido === u?.id) return null;
  const perfis = await perfisDaSessao(email).catch(() => []);
  if (perfis.length < 2 || !perfis.some((p) => p.id === pedido)) return null;
  const { rows: [o] } = await pool.query("SELECT * FROM users WHERE id = $1 AND ativo", [pedido]);
  return o || null;
}

// Aplica o rate limit de upload (por utilizador, ou por IP sem sessão) —
// devolve a resposta 429 já pronta a devolver quando excedido, ou null se ok.
async function checkUploadLimit(c: any, max = 30, windowMs = 60 * 60 * 1000): Promise<Response | null> {
  const u = await resolveCrmUser(c);
  const key = uploadRateLimitKey(c, u?.id);
  if (!checkUploadRateLimit(key, max, windowMs)) {
    return c.json({ error: "Demasiados uploads. Tente mais tarde." }, 429);
  }
  return null;
}

// ── Camadas de acesso do CRM — port de userRoutes.js (ROLE_MODULES, requireModule,
// restrictByAccess). Em dev (Express) estas rodam montadas no server.js antes do
// router CRM; aqui equivalem-se com app.use(path, mw) do Hono, montado antes de
// cada crudRoutes(). SEM ISTO qualquer utilizador autenticado, independentemente
// do role, lê tudo em /imoveis, /negocios, /investidores, /consultores, /empreiteiros. ──
// ROLE_MODULES vem de ../_shared/roles.ts (fonte única, partilhada com "users" e
// "dashboard" — antes cada Edge Function tinha a sua própria cópia e divergiam
// sem ninguém reparar, ex: "crm.despesas" só existia aqui).

function requireModule(moduleName: string) {
  return async (c: any, next: any) => {
    const u = await resolveCrmUser(c);
    // Sem service key (dev) — passa, igual ao Express sem supabaseAdmin. COM
    // service key, "sem utilizador" é uma falha de autenticação real (token
    // ausente/inválido) — nunca deve passar (ver nota em CRM_AUTH_CONFIGURED acima).
    if (!u) return CRM_AUTH_CONFIGURED ? c.json({ error: "Não autenticado" }, 401) : next();
    if (!u.ativo) return c.json({ error: "Conta inactiva" }, 403);
    if (u.role === "admin") return next();
    const mods = ROLE_MODULES[u.role] || [];
    if (mods.includes(moduleName)) return next();
    return c.json({ error: `Sem acesso a ${moduleName}` }, 403);
  };
}

// Como requireModule, mas o role `investidor` pode LER (GET) o seu próprio
// registo em /investidores (e sub-recursos, ex. /investidores/:id/documentos)
// mesmo sem o módulo `crm.investidores` — dossiê próprio (CAEP, KYC, NDA,
// declaração de risco), sem abrir a lista de todos os investidores.
function requireModuleOrOwnInvestidor(moduleName: string) {
  return async (c: any, next: any) => {
    const u = await resolveCrmUser(c);
    if (!u) return CRM_AUTH_CONFIGURED ? c.json({ error: "Não autenticado" }, 401) : next();
    if (!u.ativo) return c.json({ error: "Conta inactiva" }, 403);
    if (u.role === "admin") return next();
    const mods = ROLE_MODULES[u.role] || [];
    if (mods.includes(moduleName)) return next();
    if (u.role === "investidor" && c.req.method === "GET") {
      const path = new URL(c.req.url).pathname;
      const rest = path.replace(/^.*\/investidores\//, "");
      const firstSeg = rest.split("/")[0] || null;
      if (firstSeg) {
        const r = await pool.query("SELECT 1 FROM investidores WHERE id = $1 AND user_id = $2", [firstSeg, u.id]);
        if (r.rowCount > 0) return next();
      }
    }
    return c.json({ error: `Sem acesso a ${moduleName}` }, 403);
  };
}

// NON_ID_SEGS vem de ../_shared/roles.ts (fonte única, para paridade com o Express).

function restrictByAccessGeneric(entidade: string) {
  return async (c: any, next: any) => {
    const u = await resolveCrmUser(c);
    if (!u || u.role === "admin" || !RECORD_RESTRICTED_ROLES.has(u.role)) return next();

    const mountPrefix = `/${entidade === "imovel" ? "imoveis" : "negocios"}`;
    const path = new URL(c.req.url).pathname;
    const idx = path.indexOf(mountPrefix);
    const rest = idx >= 0 ? path.slice(idx + mountPrefix.length) : path; // ex: "/abc-123/fotos" ou ""
    const m = rest.match(/^\/([^/]+)/);
    const firstSeg = m ? m[1] : null;
    const restPath = m ? rest.slice(m[0].length) : "";
    const isRecordPath = !!firstSeg && !NON_ID_SEGS.has(firstSeg);

    if (c.req.method === "POST" && !isRecordPath) {
      return c.json({ error: "Sem permissão para criar novos registos" }, 403);
    }
    if (c.req.method === "DELETE" && isRecordPath && !restPath) {
      return c.json({ error: "Sem permissão para apagar registos" }, 403);
    }
    if (isRecordPath) {
      const r = await pool.query(
        "SELECT 1 FROM acessos WHERE user_id = $1 AND entidade = $2 AND entidade_id = $3",
        [u.id, entidade, firstSeg],
      );
      if (r.rowCount === 0) return c.json({ error: "Sem acesso a este registo" }, 403);
      return next();
    }
    // Listagem (GET /) — filtrar a resposta pelos IDs a que o user tem acesso.
    if (c.req.method === "GET") {
      const idsRows = await pool.query("SELECT entidade_id FROM acessos WHERE user_id = $1 AND entidade = $2", [u.id, entidade]);
      const ids = new Set(idsRows.rows.map((x: any) => x.entidade_id));
      const origJson = c.json.bind(c);
      c.json = (body: any, ...rest2: any[]) => {
        try {
          if (body && Array.isArray(body.data)) {
            body.data = body.data.filter((item: any) => ids.has(item.id));
            if (typeof body.total === "number") body.total = body.data.length;
          } else if (Array.isArray(body)) {
            body = body.filter((item: any) => ids.has(item.id));
          }
        } catch (e) { console.error("[restrictByAccessGeneric.json]", (e as Error).message); }
        return origJson(body, ...rest2);
      };
    }
    return next();
  };
}

// ── Auto-criar fases+tarefas conforme o template da categoria (port de routes.js criarFasesProjecto) ──
async function criarFasesProjecto(negocioId: string, categoria: string): Promise<void> {
  const template = getTemplateFases(categoria);
  if (!template) return; // categoria sem workflow

  const { rows: existentes } = await pool.query("SELECT id FROM projeto_fases WHERE negocio_id = $1 LIMIT 1", [negocioId]);
  if (existentes.length > 0) return; // idempotente

  const { rows: negRows } = await pool.query("SELECT tipo_projeto FROM negocios WHERE id = $1", [negocioId]);
  const tipoProjeto = negRows[0]?.tipo_projeto || "fracao_unica";

  let fracaoId: string | null = null;
  if (tipoProjeto === "fracao_unica") {
    // Reutilizar fração existente: o INSERT ... DO NOTHING não devolve nada
    // quando há conflito, deixando-nos com um UUID órfão que rebenta a FK de
    // projeto_fases. Procurar primeiro, inserir só se faltar.
    const { rows: existeFrac } = await pool.query(
      `SELECT id FROM projeto_fracoes WHERE negocio_id = $1 AND nome = $2 LIMIT 1`,
      [negocioId, "Fração Única"],
    );
    if (existeFrac.length > 0) {
      fracaoId = existeFrac[0].id;
    } else {
      fracaoId = crypto.randomUUID();
      await pool.query(
        `INSERT INTO projeto_fracoes (id, negocio_id, nome, tipo, ordem)
         VALUES ($1, $2, $3, 'fracao', 0)`,
        [fracaoId, negocioId, "Fração Única"],
      );
    }
  }

  for (let i = 0; i < template.length; i++) {
    const fase = template[i];
    const faseId = crypto.randomUUID();
    await pool.query(
      `INSERT INTO projeto_fases (id, negocio_id, fracao_id, fase_key, nome, ordem, estado)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [faseId, negocioId, fracaoId, fase.key, fase.nome, i, i === 0 ? "em_curso" : "pendente"],
    );
    await inserirTarefasDoModelo(pool, faseId, fase.tarefas, () => crypto.randomUUID());
  }
}
const criarFasesFixFlip = (negocioId: string) => criarFasesProjecto(negocioId, "Fix and Flip");

// ── Notificacao in-app (port de routes.js criarNotificacao) ──
async function criarNotificacao(userId: string, { tipo, titulo, mensagem, link }: any): Promise<void> {
  try {
    await pool.query(
      `INSERT INTO notificacoes (id, user_id, tipo, titulo, mensagem, link) VALUES ($1, $2, $3, $4, $5, $6)`,
      [crypto.randomUUID(), userId, tipo, titulo, mensagem || null, link || null],
    );
  } catch (e) { console.error("[notif]", (e as Error).message); }
}

// ── Carregar dados completos do projecto (port de routes.js loadProjetoCompleto) ──
// As fotos sao pre-carregadas como buffers (_data) para o gerador PDF, ja que
// `/public/uploads` nao existe nos isolates (URLs Supabase obtidas por fetch).
async function fetchFotoBuffer(url: string): Promise<Buffer | null> {
  try {
    if (!url) return null;
    const target = /^https?:\/\//i.test(url) ? url : null;
    if (!target) return null; // paths de disco do servidor antigo nao existem
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 8000);
    try {
      const r = await fetch(target, { signal: ctrl.signal });
      if (!r.ok) return null;
      return Buffer.from(await r.arrayBuffer());
    } finally { clearTimeout(timer); }
  } catch { return null; }
}

async function loadProjetoCompleto(negocioId: string): Promise<any | null> {
  const { rows: negRows } = await pool.query("SELECT * FROM negocios WHERE id = $1", [negocioId]);
  if (!negRows.length) return null;
  const negocio = negRows[0];

  let imovel = null;
  if (negocio.imovel_id) {
    const { rows } = await pool.query("SELECT * FROM imoveis WHERE id = $1", [negocio.imovel_id]);
    imovel = rows[0] || null;
  }

  const { rows: fases } = await pool.query("SELECT * FROM projeto_fases WHERE negocio_id = $1 ORDER BY ordem", [negocioId]);
  const faseIds = fases.map((f: any) => f.id);
  const tarefas = faseIds.length > 0
    ? (await pool.query("SELECT * FROM projeto_tarefas WHERE fase_id = ANY($1) ORDER BY ordem", [faseIds])).rows
    : [];
  const fotos = faseIds.length > 0
    ? (await pool.query(
      `SELECT pf.*, f.fase_key, f.nome AS fase_nome FROM projeto_fotos pf
         JOIN projeto_fases f ON pf.fase_id = f.id
         WHERE pf.negocio_id = $1 ORDER BY f.ordem, pf.created_at`,
      [negocioId],
    )).rows
    : [];
  // Preload buffers das fotos (max 6 por documento; o gerador faz slice tambem).
  for (const foto of fotos.slice(0, 12)) {
    foto._data = await fetchFotoBuffer(foto.url);
  }

  let orcamento = null;
  if (negocio.imovel_id) {
    const { rows } = await pool.query("SELECT * FROM orcamentos_obra WHERE imovel_id = $1 LIMIT 1", [negocio.imovel_id]).catch(() => ({ rows: [] }));
    orcamento = rows?.[0] || null;
    if (orcamento?.seccoes && typeof orcamento.seccoes === "string") {
      try { orcamento.seccoes = JSON.parse(orcamento.seccoes); } catch { /* ignore */ }
    }
  }

  const orcAlocado = fases.reduce((s: number, f: any) => s + (Number(f.orcamento_alocado) || 0), 0);
  const custoReal = fases.reduce((s: number, f: any) => s + (Number(f.custo_real) || 0), 0);
  const percGlobal = fases.length > 0
    ? Math.round(fases.reduce((s: number, f: any) => s + (Number(f.perc_execucao) || 0), 0) / fases.length)
    : 0;

  return { negocio, imovel, fases, tarefas, fotos, orcamento, orcAlocado, custoReal, percGlobal };
}

// ── Notificar investidores quando uma fase muda (port de routes.js, best-effort) ──
async function notificarInvestidoresMudancaFase(negocioId: string, novaFaseKey: string): Promise<void> {
  try {
    if (!emailConfigured()) return;
    const { rows: negs } = await pool.query("SELECT * FROM negocios WHERE id = $1", [negocioId]);
    if (!negs.length) return;
    const negocio = negs[0];

    // investidor_ids nunca é escrito pela app — a ligação real vive em
    // projeto_investidores. Este fallback ficava sempre vazio, o que
    // significava que esta notificação nunca era enviada a ninguém.
    const { rows: piRows } = await pool.query("SELECT investidor_id FROM projeto_investidores WHERE negocio_id = $1", [negocioId]);
    const invIds = piRows.map((p: any) => p.investidor_id);
    if (invIds.length === 0) return;

    const regiaoNegocio = negocio.regiao || "Coimbra";
    const { rows: invs } = await pool.query(
      `SELECT id, nome, email, telemovel, canal_notificacao, regioes_preferidas FROM investidores
       WHERE id = ANY($1) AND (canal_notificacao IS NULL OR canal_notificacao <> 'nenhum')`,
      [invIds],
    );
    const semEnvio = await retirados(pool, "investidor", invs.map((i: any) => i.id)); // RGPD: retiraram o consentimento
    const invsFiltered = invs.filter((inv: any) => {
      if (semEnvio.has(inv.id)) return false;
      let prefs: any[] = [];
      try { prefs = typeof inv.regioes_preferidas === "string" ? JSON.parse(inv.regioes_preferidas || "[]") : (inv.regioes_preferidas || []); } catch { /* ignore */ }
      if (!Array.isArray(prefs) || prefs.length === 0) return true;
      return prefs.includes(regiaoNegocio);
    });
    if (invsFiltered.length === 0) return;

    const faseConfig = getFaseConfigGlobal(novaFaseKey);
    const faseNome = faseConfig?.nome || novaFaseKey;
    const faseIcon = faseConfig?.icon || "🛠️";

    const baseUrl = Deno.env.get("PUBLIC_URL") || "https://somnium-properties-dashboard.vercel.app";
    const link = `${baseUrl}/projectos/${negocioId}`;
    const subject = `${faseIcon} ${negocio.movimento}: nova fase de obra — ${faseNome}`;
    const html = `
      <div style="font-family: -apple-system, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; background: #ffffff;">
        <div style="background: #0d0d0d; padding: 24px; border-radius: 12px; color: white; text-align: center;">
          <p style="color: #C9A84C; font-size: 11px; letter-spacing: 1px; margin: 0; text-transform: uppercase;">SOMNIUM PROPERTIES</p>
          <h1 style="color: #C9A84C; margin: 8px 0 0; font-size: 22px;">${negocio.movimento}</h1>
        </div>
        <div style="padding: 24px 0;">
          <p style="font-size: 15px; color: #1f2937; line-height: 1.6;">Tem uma atualização do projeto <strong>${negocio.movimento}</strong>.</p>
          <div style="background: #f9fafb; border-left: 3px solid #C9A84C; padding: 16px; border-radius: 8px; margin: 16px 0;">
            <p style="margin: 0; color: #6b7280; font-size: 11px; text-transform: uppercase; letter-spacing: 1px;">Nova fase iniciada</p>
            <p style="margin: 6px 0 0; font-size: 18px; font-weight: bold; color: #0d0d0d;">${faseIcon} ${faseNome}</p>
          </div>
          <p style="text-align: center; margin: 28px 0;">
            <a href="${link}" style="background: #0d0d0d; color: #C9A84C; padding: 12px 28px; border-radius: 8px; text-decoration: none; font-weight: 600; display: inline-block;">Ver projeto</a>
          </p>
        </div>
      </div>`;

    const { rows: invsComUser } = await pool.query(
      `SELECT id, user_id FROM investidores WHERE id = ANY($1) AND user_id IS NOT NULL`, [invIds],
    );
    const userIdsPorInv = Object.fromEntries(invsComUser.map((i: any) => [i.id, i.user_id]));

    for (const inv of invsFiltered) {
      const canal = inv.canal_notificacao || "email";
      if ((canal === "email" || canal === "ambos" || canal === "whatsapp") && inv.email) {
        sendEmail(subject, html, { to: inv.email }).catch((e) => console.error(`[notif-fase] email ${inv.email}:`, e.message));
      }
      const userId = userIdsPorInv[inv.id];
      if (userId) {
        await criarNotificacao(userId, {
          tipo: "fase_mudou",
          titulo: `${negocio.movimento}: ${faseNome}`,
          mensagem: `Nova fase iniciada — ${faseIcon} ${faseNome}`,
          link: `/projectos/${negocioId}`,
        });
      }
    }
  } catch (e) { console.error("[notif-fase]", (e as Error).message); }
}

// ── Hook automatico quando todas as fracoes sao vendidas (port de routes.js disparoVendaFracaoAutomatico) ──
async function disparoVendaFracaoAutomatico(fracaoId: string): Promise<void> {
  try {
    const { rows: fracs } = await pool.query("SELECT * FROM projeto_fracoes WHERE id = $1", [fracaoId]);
    if (!fracs.length || fracs[0].estado !== "vendido") return;
    const negocioId = fracs[0].negocio_id;

    const { rows: todas } = await pool.query("SELECT estado FROM projeto_fracoes WHERE negocio_id = $1 AND tipo = 'fracao'", [negocioId]);
    const todasVendidas = todas.every((f: any) => f.estado === "vendido");
    if (!todasVendidas) return;

    if (!emailConfigured()) return;
    const { rows: negs } = await pool.query("SELECT * FROM negocios WHERE id = $1", [negocioId]);
    const negocio = negs[0];
    // investidor_ids nunca é escrito pela app — a ligação real vive em
    // projeto_investidores. Este fallback ficava sempre vazio, o que
    // significava que este email nunca era enviado a ninguém.
    const { rows: piRows2 } = await pool.query("SELECT investidor_id FROM projeto_investidores WHERE negocio_id = $1", [negocioId]);
    const invIds = piRows2.map((p: any) => p.investidor_id);
    if (invIds.length === 0) return;

    const { rows: invs } = await pool.query("SELECT id, nome, email FROM investidores WHERE id = ANY($1) AND email IS NOT NULL", [invIds]);
    if (invs.length === 0) return;

    const data = await loadProjetoCompleto(negocioId);
    if (!data) return;
    const { rows: projInv } = await pool.query(
      `SELECT pi.capital, pi.percentagem, i.nome FROM projeto_investidores pi
       JOIN investidores i ON pi.investidor_id = i.id WHERE pi.negocio_id = $1`,
      [negocioId],
    );
    const investidores = projInv.length > 0
      ? projInv.map((p: any) => ({ nome: p.nome, capital: Number(p.capital) || 0 }))
      : invs.map((i: any) => ({ nome: i.nome, capital: (Number(negocio.capital_total) || 0) / invs.length }));

    const pdfBuffer = await streamToBuffer(generateRelatorioSaida({ ...data, investidores }));
    const subject = `${negocio.movimento}: Relatório de Saída CAEP`;
    const html = `<div style="font-family: -apple-system, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px;">
      <div style="background: #0d0d0d; padding: 24px; border-radius: 12px; color: white; text-align: center;">
        <p style="color: #C9A84C; font-size: 11px; letter-spacing: 1px; text-transform: uppercase; margin: 0;">SOMNIUM PROPERTIES</p>
        <h1 style="color: #C9A84C; margin: 8px 0 0;">${negocio.movimento}</h1>
      </div>
      <p style="font-size: 15px; color: #1f2937; line-height: 1.6;">O projecto foi vendido. Em anexo está o relatório final com a distribuição CAEP.</p>
    </div>`;
    for (const inv of invs) {
      sendEmail(subject, html, {
        to: inv.email,
        attachments: [{ filename: `saida-caep-${negocio.movimento.replace(/[^\w]/g, "_")}.pdf`, content: Buffer.from(pdfBuffer).toString("base64") }],
      }).catch((e) => console.error(`[venda-auto] ${inv.email}:`, e.message));
    }
  } catch (e) { console.error("[venda-auto]", (e as Error).message); }
}


// ── Auth: crm tem verify_jwt=false no gateway (para o fallback ?token= dos PDFs),
// por isso a validacao e em codigo: exige Bearer OU ?token=. _health isento.
// (Substitui a proteccao do middleware global do Express no Render.) ──
app.use("*", async (c, next) => {
  if (c.req.path.endsWith("/_health")) return await next();
  // Worker de transcricao (launchd) autentica por INTERNAL_API_KEY (x-api-key)
  // nas rotas /gravacoes/* — nao tem sessao Supabase. requireInternalKey devolve
  // true em dev (sem key configurada). Demais rotas exigem JWT como sempre.
  if ((c.req.path.includes("/gravacoes") || c.req.path.includes("/ia-fila/")) && requireInternalKey(c)) return await next();
  return await requireAuth(c, next);
});

// ── Middleware no-store (port de routes.js 123-128) ──────────────
app.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store, no-cache, must-revalidate, private");
  c.header("Pragma", "no-cache");
  c.header("Expires", "0");
});

// ── Middleware audit: autor de cada pedido para o histórico — dono da
// sessão, ou o perfil escolhido (X-User-Id) quando a equipa partilha a sessão;
// aí, sem perfil, as escritas são recusadas (PERFIL_OBRIGATORIO).
app.use("*", auditMiddleware(async (c) => (await resolveCrmUser(c))?.email || null));

// ── Middleware regional (port de routes.js 149-167) ──────────────
app.use("*", async (c, next) => {
  const r = c.req.header("x-regiao");
  if (r && REGIOES_VALIDAS.has(r)) c.set("regiaoActiva", r);
  await next();
});

// ── Parceiro: só os imóveis partilhados com ele (decisão do João, out 2026) ──
// Lista fechada em vez de bloqueios avulsos: antes um parceiro lia gravações
// de chamadas, transcrições de reuniões, visitas e estatísticas globais só
// porque nenhuma rota as tinha protegido. Agora só passa:
//  - /imoveis/...  (o restrictByAccessGeneric confirma o imóvel e filtra a lista)
//  - /analises/:id/... e /visitas/... de um imóvel partilhado
//  - /lookups (valores das listas da ficha) e /notificacoes (só as dele)
// Tudo o resto (projetos, negócios, investidores, consultores, gravações,
// reuniões, relatórios, …) devolve 403. Investidores mantêm o regime anterior.
async function imovelPartilhado(userId: string, imovelId: string | null): Promise<boolean> {
  if (!imovelId) return false;
  const r = await pool.query(
    "SELECT 1 FROM acessos WHERE user_id = $1 AND entidade = 'imovel' AND entidade_id = $2",
    [userId, imovelId],
  );
  return r.rowCount > 0;
}
app.use("*", async (c: any, next: any) => {
  const u = await resolveCrmUser(c).catch(() => null);
  if (!u || u.role !== "parceiro") return await next();
  const path = new URL(c.req.url).pathname;
  const i = path.indexOf("/crm/");
  const [seg, id] = (i >= 0 ? path.slice(i + 5) : path).split("/").filter(Boolean);
  let ok = false;
  if (seg === "imoveis" || seg === "lookups" || seg === "notificacoes") {
    ok = true;
  } else if (seg === "analises" && id) {
    const imovelId = (await pool.query("SELECT imovel_id FROM analises WHERE id = $1", [id])).rows[0]?.imovel_id || null;
    ok = await imovelPartilhado(u.id, imovelId);
  } else if (seg === "visitas") {
    let imovelId: string | null = null;
    if (id) imovelId = (await pool.query("SELECT imovel_id FROM visitas WHERE id = $1", [id])).rows[0]?.imovel_id || null;
    else if (c.req.method === "GET") imovelId = c.req.query("imovel_id") || null;
    else if (c.req.method === "POST") imovelId = (await c.req.json().catch(() => ({})))?.imovel_id || null;
    ok = await imovelPartilhado(u.id, imovelId);
  }
  if (!ok) return c.json({ error: "Sem acesso" }, 403);
  await next();
});

// ── Só consulta para roles externos (espelho de server.js) ──────────
// Por agora só a equipa interna altera dados: parceiros e investidores veem
// o que lhes foi partilhado mas não criam, editam nem apagam nada.
// Exceção: parceiro com `users.pode_editar` edita os imóveis que lhe foram
// partilhados (ficha, obra, análises, visitas) — nunca cria nem apaga imóveis
// e continua em consulta em tudo o resto (ver parceiroPodeEscrever).
app.use("*", async (c, next) => {
  if (["GET", "HEAD", "OPTIONS"].includes(c.req.method)) return await next();
  const u = await resolveCrmUser(c).catch(() => null);
  if (u && RECORD_RESTRICTED_ROLES.has(u.role)) {
    const ok = await parceiroPodeEscrever(c, u).catch(() => false);
    if (!ok) return c.json({ error: "Acesso só de consulta" }, 403);
  }
  await next();
});

// Escrita de um parceiro com `pode_editar`: só em caminhos amarrados a um
// imóvel a que tem acesso (tabela `acessos`). Em /imoveis/:id/... a verificação
// do acesso é do restrictByAccessGeneric (que também recusa criar e apagar);
// análises e visitas não vivem sob /imoveis, por isso o imóvel dono é resolvido aqui.
async function parceiroPodeEscrever(c: any, u: any): Promise<boolean> {
  if (!u.pode_editar || u.role !== "parceiro") return false;
  const path = new URL(c.req.url).pathname;
  const i = path.indexOf("/crm/");
  const [seg, id] = (i >= 0 ? path.slice(i + 5) : path).split("/").filter(Boolean);
  if (seg === "imoveis") return !!id && !NON_ID_SEGS.has(id);
  let imovelId: string | null = null;
  if (seg === "analises" && id) {
    imovelId = (await pool.query("SELECT imovel_id FROM analises WHERE id = $1", [id])).rows[0]?.imovel_id || null;
  } else if (seg === "visitas" && id) {
    imovelId = (await pool.query("SELECT imovel_id FROM visitas WHERE id = $1", [id])).rows[0]?.imovel_id || null;
  } else if (seg === "visitas" && c.req.method === "POST") {
    imovelId = (await c.req.json().catch(() => ({})))?.imovel_id || null;
  }
  if (!imovelId) return false;
  const r = await pool.query(
    "SELECT 1 FROM acessos WHERE user_id = $1 AND entidade = 'imovel' AND entidade_id = $2",
    [u.id, imovelId],
  );
  return r.rowCount > 0;
}

// ── Middleware de isolamento regional (port de routes.js 172-194) — 403 em edicao cruzada ──
app.use("*", async (c, next) => {
  try {
    const method = c.req.method;
    if (!["PUT", "PATCH", "DELETE"].includes(method)) return await next();
    const regiaoActiva = c.get("regiaoActiva");
    if (!regiaoActiva) return await next();
    const suffix = c.req.path.replace(/^\/crm/, "");
    const m = suffix.match(/^\/(\w+)\/([^/]+)$/);
    if (!m) return await next();
    const tabela = PATH_TO_TABLE[m[1]];
    if (!tabela || !TABELAS_ISOLADAS_REGIAO.has(tabela)) return await next();
    const { rows } = await pool.query(`SELECT regiao FROM ${tabela} WHERE id = $1`, [m[2]]);
    if (!rows[0]) return await next();
    const regiaoRegisto = rows[0].regiao;
    if (regiaoRegisto && regiaoRegisto !== regiaoActiva) {
      return c.json({
        error: `Acesso negado: registo pertence à região "${regiaoRegisto}" mas operação está em "${regiaoActiva}". Troque de região e tente de novo.`,
        registo_regiao: regiaoRegisto, regiao_activa: regiaoActiva,
      }, 403);
    }
    return await next();
  } catch { return await next(); }
});

// ── Mapa de qualidade por estado do pipeline (port de routes.js 199-215) ──
const ESTADO_QUALIDADE: Record<string, number> = {
  "Adicionado": 0, "Chamada Não Atendida": 0, "Pendentes": 0,
  "Não interessa": 0, "Nao interessa": 0, "Descartado": 0,
  "Pré-aprovação": 0.25,
  "Necessidade de Visita": 0.25, "Follow UP": 0.25,
  "Visita Marcada": 0.50, "Estudo de VVR": 0.50,
  "Em negociação": 0.75, "Proposta aceite": 0.75, "Enviar proposta ao investidor": 0.75, "Follow Up após proposta": 0.75,
  "Criar Proposta ao Proprietário": 1.0, "Enviar proposta ao Proprietário": 1.0,
  "Reservado": 1.0, "Wholesaling": 1.0, "CAEP": 1.0, "Fix and Flip": 1.0, "Negócio em Curso": 1.0,
};
const CLASSE_POR_SCORE = (score: number) => score >= 80 ? "A" : score >= 60 ? "B" : score >= 30 ? "C" : "D";
const CLASSE_LABEL: Record<string, string> = { A: "Parceiro", B: "Activo", C: "Em desenvolvimento", D: "Novo" };
// Os imóveis ligam-se ao consultor por imoveis.consultor_id. Qualidade e
// classificação olham para todos os imóveis do consultor; os leads contam só
// os que ele enviou por referência, anunciados ou off-market (a origem
// 'Referência' é outra coisa: leads vindas de quem não é consultor).
const eLeadReferencia = (i: any) => i.origem === 'Referência por consultores'

function qualidadeImovel(estado: string): number {
  const clean = (estado || "").replace(/^\d+-\s*/, "").trim();
  return ESTADO_QUALIDADE[clean] ?? 0;
}

// ── Generic CRUD route factory (port de routes.js 218-276) ───────
// hooks onCreate/onUpdate ligados (PDF/drive/scrape/fases).
function crudRoutes(
  path: string,
  crud: any,
  hooks: {
    onCreate?: (item: any) => Promise<void>;
    onUpdate?: (item: any, body: any) => Promise<void>;
    // Corre ANTES de crud.update — só aí ainda se tem o registo no estado
    // anterior sem ambiguidade. Se devolver { error }, a rota responde 400.
    beforeUpdate?: (id: string, body: any) => Promise<{ error: string; [k: string]: any } | null>;
    // Corre ANTES do delete (recolhe o que a cascata vai apagar); o resultado
    // passa ao onDelete, que corre DEPOIS de um delete bem-sucedido.
    beforeDelete?: (id: string) => Promise<any>;
    onDelete?: (id: string, ctx?: any) => Promise<unknown>;
  } = {},
) {
  const table = path.slice(1);
  app.get(path, async (c: any) => {
    try {
      const q = c.req.query();
      const { limit = "100", offset = "0", sort, search, ...filter } = q;
      const regiaoActiva = c.get("regiaoActiva");
      if (regiaoActiva && filter.regiao === undefined) filter.regiao = regiaoActiva;
      if (search) {
        const data = await crud.search(search, +limit, { regiao: regiaoActiva });
        return c.json({ data, total: data.length });
      }
      return c.json(await crud.list({ limit: +limit, offset: +offset, sort, filter }));
    } catch (e) { return c.json({ error: (e as Error).message }, 500); }
  });
  app.get(`${path}/stats`, async (c: any) => {
    try { return c.json(await crud.stats({ regiao: c.get("regiaoActiva") })); }
    catch (e) { return c.json({ error: (e as Error).message }, 500); }
  });
  app.get(`${path}/:id`, async (c: any) => {
    try {
      const item = await crud.getById(c.req.param("id"));
      if (!item) return c.json({ error: "Não encontrado" }, 404);
      return c.json(item);
    } catch (e) { return c.json({ error: (e as Error).message }, 500); }
  });
  app.post(path, async (c: any) => {
    try {
      const body = await c.req.json().catch(() => ({}));
      const regiaoActiva = c.get("regiaoActiva");
      if (regiaoActiva) {
        if (table === "investidores") { if (body.regioes_preferidas === undefined) body.regioes_preferidas = JSON.stringify([regiaoActiva]); }
        else if (body.regiao === undefined || body.regiao === null) body.regiao = regiaoActiva;
      }
      const u = await resolveCrmUser(c);
      const item = await crud.create(body, { regiaoActiva, role: u?.role });
      if (hooks.onCreate) emSegundoPlano(hooks.onCreate(item).catch((e: any) => console.error(`[hook] create ${table}:`, e.message)));
      return c.json(item, 201);
    } catch (e) { return c.json({ error: (e as Error).message }, 400); }
  });
  app.put(`${path}/:id`, async (c: any) => {
    try {
      const body = await c.req.json().catch(() => ({}));
      const regiaoActiva = c.get("regiaoActiva");
      if (regiaoActiva) {
        if (table === "investidores") { if (body.regioes_preferidas === undefined) body.regioes_preferidas = JSON.stringify([regiaoActiva]); }
        else if (body.regiao === undefined || body.regiao === null) body.regiao = regiaoActiva;
      }
      if (hooks.beforeUpdate) {
        const check = await hooks.beforeUpdate(c.req.param("id"), body);
        if (check && check.error) return c.json(check, 400);
      }
      const u = await resolveCrmUser(c);
      const item = await crud.update(c.req.param("id"), body, { regiaoActiva, role: u?.role });
      if (!item) return c.json({ error: "Não encontrado" }, 404);
      if (hooks.onUpdate) emSegundoPlano(hooks.onUpdate(item, body).catch((e: any) => console.error(`[hook] update ${table}:`, e.message)));
      return c.json(item);
    } catch (e) { return c.json({ error: (e as Error).message }, 400); }
  });
  app.delete(`${path}/:id`, async (c: any) => {
    try {
      const ctx = hooks.beforeDelete ? await hooks.beforeDelete(c.req.param("id")).catch(() => null) : null;
      const ok = await crud.delete(c.req.param("id"), { regiaoActiva: c.get("regiaoActiva") });
      if (!ok) return c.json({ error: "Não encontrado" }, 404);
      if (hooks.onDelete) await hooks.onDelete(c.req.param("id"), ctx).catch((e: any) => console.error(`[hook] delete ${path}:`, e.message));
      return c.json({ ok: true });
    } catch (e) { return c.json({ error: (e as Error).message }, 500); }
  });
}

// Trabalho que corre depois da resposta (hooks). Na Edge Function, o processo é
// encerrado logo a seguir à resposta e cortava a meio o que ainda estava a
// correr (13/12/2026: a pasta do Drive mudou, mas o projeto do Pé de Cão nunca
// foi criado). EdgeRuntime.waitUntil mantém-no vivo até a promessa acabar.
function emSegundoPlano(p: Promise<unknown>) {
  const rt = (globalThis as any).EdgeRuntime;
  if (rt?.waitUntil) rt.waitUntil(p);
  return p;
}

// Mapa estado do imóvel → categoria de negocio (port de routes.js 280-285)
const ESTADO_IMOVEL_PARA_CATEGORIA: Record<string, string> = {
  "Wholesaling": "Wholesaling",
  "CAEP": "CAEP",
  "Fix and Flip": "Fix and Flip",
};

// Port de routes.js 287-332 (autoCriarNegocioDeImovel).
async function autoCriarNegocioDeImovel(imovel: any, novoEstado: string): Promise<string | undefined> {
  const categoria = ESTADO_IMOVEL_PARA_CATEGORIA[novoEstado];
  if (!categoria) return; // estado não é um modelo de negócio

  // Idempotência: skipar se já existir negocio activo para este imóvel
  const { rows: existentes } = await pool.query(
    `SELECT id FROM negocios WHERE imovel_id = $1 AND (deleted_at IS NULL) LIMIT 1`,
    [imovel.id],
  );
  if (existentes.length > 0) {
    console.log(`[auto-negocio] Skip — já existe negocio para imóvel ${imovel.nome || imovel.id}`);
    return;
  }

  const negocioId = crypto.randomUUID();
  const capital = Number(imovel.valor_proposta) > 0 ? Number(imovel.valor_proposta) : (Number(imovel.ask_price) || 0);
  const lucroEst = Number(imovel.valor_venda_remodelado) > 0 && Number(imovel.custo_estimado_obra) >= 0 && capital > 0
    ? Math.max(0, Number(imovel.valor_venda_remodelado) - capital - Number(imovel.custo_estimado_obra || 0))
    : 0;
  const movimento = imovel.nome || `Projecto ${categoria}`;
  const notas = `Auto-criado a partir do imóvel "${imovel.nome || imovel.id}" (estado: ${novoEstado})`;

  await pool.query(
    `INSERT INTO negocios (id, movimento, categoria, fase, capital_total, lucro_estimado, imovel_id, data, notas, regiao)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      negocioId,
      movimento,
      categoria,
      "Fase de obras",
      capital,
      lucroEst,
      imovel.id,
      new Date().toISOString().slice(0, 10),
      notas,
      imovel.regiao ?? null,
    ],
  );

  // Auto-criar fases conforme template da categoria
  if ((FASES_POR_CATEGORIA as any)[categoria]) {
    await criarFasesProjecto(negocioId, categoria).catch((e) => console.error("[auto-negocio] criarFases:", e.message));
  }
  // CAEP: a quota da Somnium e o capital vêm logo da análise ativa, em vez da
  // estimativa grosseira acima (VVR − compra − obra).
  if (categoria === "CAEP") {
    await resyncCaepInvestidores(imovel.id).catch((e: any) => console.error("[auto-negocio] caep:", e.message));
  }

  console.log(`[auto-negocio] Criado negocio ${negocioId} (${categoria}) para imóvel ${imovel.nome || imovel.id}`);
  return negocioId;
}

// Camada de acesso — port de server.js app.use('/api/crm/imoveis', requireModule('crm.imoveis'), restrictByAccess('imovel')).
app.use("/imoveis", requireModule("crm.imoveis"));
app.use("/imoveis/*", requireModule("crm.imoveis"));
app.use("/imoveis", restrictByAccessGeneric("imovel"));
app.use("/imoveis/*", restrictByAccessGeneric("imovel"));
app.use("/oportunidades", requireModule("crm.imoveis"));
app.use("/oportunidades/*", requireModule("crm.imoveis"));

// Middleware: garante a coluna fee_cedencia (fee de cedência do Wholesaling)
// antes de qualquer POST/PUT em /imoveis — evita drop silencioso no primeiro
// save quando a coluna ainda nao existe em producao (migracoes nao auto-aplicadas).
app.use("/imoveis", async (c: any, next: any) => {
  if (c.req.method === "POST" || c.req.method === "PUT" || c.req.method === "PATCH") {
    await ensureColumn("imoveis", "fee_cedencia REAL");
  }
  await next();
});
app.use("/imoveis/*", async (c: any, next: any) => {
  if (c.req.method === "POST" || c.req.method === "PUT" || c.req.method === "PATCH") {
    await ensureColumn("imoveis", "fee_cedencia REAL");
  }
  await next();
});

// Hooks dos imóveis ligados (port de routes.js 334-428). req.user?.email -> "system" (sem req nos hooks).
// Em constante para a rota do follow-up correr os mesmos efeitos da mudança
// de fase (pasta no Drive, documentos da fase) quando é ela a mover o imóvel.
const HOOKS_IMOVEIS = {
  // Apagar o imóvel apaga também os PDFs e as fotos dele no Storage (20/10/2026).
  beforeDelete: async (id: string) =>
    (await pool.query("SELECT id::text FROM analises WHERE imovel_id = $1", [id])).rows.map((r: any) => r.id),
  onDelete: async (id: string, analiseIds: string[] = []) => {
    await apagarDocumentosDoImovel(id);
    await apagarFotosDoImovel(id, analiseIds || []);
  },
  onCreate: async (item: any) => {
    if (driveConfigured()) {
      await createImovelFolder(item.id, item.nome || "Sem nome", item.estado || "Adicionado");
    }
    // Ficha do imóvel: deixou de ser gerada ao criar (20/10/2026); gera-se ao abrir.
    // Se o imóvel é criado já num estado de modelo de negócio, auto-criar projecto
    if (ESTADO_IMOVEL_PARA_CATEGORIA[item.estado]) {
      await autoCriarNegocioDeImovel(item, item.estado).catch((e: any) => console.error("[auto-negocio] onCreate:", e.message));
    }
    // Auto-scrape fotos do link do anuncio
    if (item.link && item.link.startsWith("http")) {
      scrapePhotosFromLink(item.link, item.id).then(async (photos: any[]) => {
        if (photos.length > 0) {
          const existing = item.fotos ? JSON.parse(item.fotos) : [];
          existing.push(...photos);
          await Imoveis.update(item.id, { fotos: JSON.stringify(existing) });
          console.log(`[scraper] ${photos.length} fotos extraidas automaticamente para ${item.nome || item.id}`);
        }
      }).catch((e: any) => console.error(`[scraper] Erro auto-scrape:`, e.message));
    }
  },
  onUpdate: async (item: any, body: any) => {
    // Auto-scrape fotos quando link e adicionado ou alterado
    if (body.link && body.link.startsWith("http")) {
      const existingFotos = item.fotos ? JSON.parse(item.fotos) : [];
      const alreadyScraped = existingFotos.some((f: any) =>
        f.source === "scraper" && f.source_url?.includes(new URL(body.link).hostname)
      );
      if (!alreadyScraped) {
        scrapePhotosFromLink(body.link, item.id).then(async (photos: any[]) => {
          if (photos.length > 0) {
            const current = await Imoveis.getById(item.id);
            const fotos = current?.fotos ? JSON.parse(current.fotos) : [];
            fotos.push(...photos);
            await Imoveis.update(item.id, { fotos: JSON.stringify(fotos) });
            console.log(`[scraper] ${photos.length} fotos extraidas de link actualizado para ${item.nome || item.id}`);
          }
        }).catch((e: any) => console.error(`[scraper] Erro auto-scrape update:`, e.message));
      }
    }
    if (body.estado) {
      // Auto-criar projecto quando estado é um modelo de negócio. Vem antes do
      // Drive e é esperado: o projeto é o que importa e não pode ficar à mercê
      // de uma falha ou demora do Drive.
      // A idempotência interna de autoCriarNegocioDeImovel garante zero duplicados —
      // não comparamos com o estado anterior porque o item devolvido pelo crud.update
      // já vem merged com body, tornando a comparação sempre falsa.
      if (ESTADO_IMOVEL_PARA_CATEGORIA[body.estado]) {
        await autoCriarNegocioDeImovel({ ...item, ...body }, body.estado).catch((e: any) =>
          console.error("[auto-negocio] onUpdate:", e.message)
        );
      }
      // Mover pasta no Drive
      if (driveConfigured()) {
        await moveImovelFolder(item.id, body.estado).catch((e: any) => console.error("[drive] mover pasta:", e.message));
      }
      // Documentos da fase: deixaram de ser gerados automaticamente (decisão do
      // João, 20/10/2026 — acumulavam PDFs que ninguém abria). São gerados só ao
      // abrir (GET /imoveis/:id/documento/:tipo) ou ao regenerar.
    }
    // Wholesaling: se mudou o fee de cedência (ou a proposta), recompor o lucro esperado dos negocios deste imovel
    if (body.fee_cedencia !== undefined || body.valor_proposta !== undefined) {
      await recomputeLucroWholesalingPorImovel(item.id).catch((e: any) => console.error("[wholesaling/recompute imovel]", (e as Error).message));
    }
    // Se mudou a fonte do preco de aquisicao (valor_proposta, fee_cedencia) ou o modelo, recalcular analise activa
    if (body.fee_cedencia !== undefined || body.valor_proposta !== undefined || body.modelo_negocio !== undefined) {
      await recalcAnaliseActivaCompra(item.id).catch((e: any) => console.error("[analise/recalc compra]", (e as Error).message));
    }
  },
  // Travão de mudança de fase: valida só o que a fase de destino precisa,
  // venha o imóvel de onde vier (ver _shared/dealBreakers.ts). Os campos que
  // vêm no próprio pedido contam, para a janela de registo poder gravar e
  // mover no mesmo passo.
  beforeUpdate: async (id: string, body: any) => {
    // Modelo de negócio num só sítio (auditoria D6)
    const erroModelo = await validarModeloImovel((sql: string, p: unknown[]) => pool.query(sql, p), id, body);
    if (erroModelo) return erroModelo;
    if (!body.estado) return null;
    const dados = await carregarDadosEntrada((sql: string, p: unknown[]) => pool.query(sql, p), id);
    if (!dados) return null;
    const { imovel } = dados;
    if (body.estado === imovel.estado) return null;
    const r = avaliarEntrada(imovel.estado, body.estado, { ...dados, imovel: { ...imovel, ...body } });
    if (r.bloqueado) {
      return { error: `Faltam requisitos para entrar em «${r.destino}»`, destino: r.destino, requisitos: r.emFalta };
    }
    return null;
  },
};
// ── Base legal RGPD (auditoria D4): _shared/consentimentos.ts ──
// Registadas DEPOIS do guard de cada entidade (no Hono, um handler registado
// antes do app.use não passa por ele) e ANTES do crudRoutes/:id.
function rotasBaseLegal(path: string, entidade: string) {
  const autor = async (c: any) => {
    const u = await resolveCrmUser(c).catch(() => null);
    return getAuditUser().userNome || u?.nome || u?.email || null;
  };
  const erro = (c: any, e: any) => c.json({ error: e.message }, e.status || 500);
  if (entidade !== "proprietario") {
    app.get(`${path}/bases-legais`, async (c: any) => {
      try { return c.json(await mapaEstados(pool, entidade)); } catch (e) { return erro(c, e); }
    });
  }
  app.get(`${path}/:id/base-legal`, async (c: any) => {
    try { return c.json(await baseLegal(pool, entidade, c.req.param("id"))); } catch (e) { return erro(c, e); }
  });
  app.post(`${path}/:id/base-legal`, async (c: any) => {
    try {
      const body = await c.req.json().catch(() => ({}));
      await registar(pool, { ...body, entidade, id: c.req.param("id"), por: await autor(c) });
      return c.json(await baseLegal(pool, entidade, c.req.param("id")));
    } catch (e) { return erro(c, e); }
  });
  app.post(`${path}/:id/base-legal/retirar`, async (c: any) => {
    try {
      const body = await c.req.json().catch(() => ({}));
      await retirar(pool, { entidade, id: c.req.param("id"), motivo: body?.motivo, por: await autor(c) });
      return c.json(await baseLegal(pool, entidade, c.req.param("id")));
    } catch (e) { return erro(c, e); }
  });
}

rotasBaseLegal("/imoveis", "proprietario");
crudRoutes("/imoveis", Imoveis, HOOKS_IMOVEIS);

// ════════════════════════════════════════════════════════════════
// OPORTUNIDADES — fila de candidatos a imóvel da pesquisa diária Idealista
// via Apify (SOP 1 §5.2.1, cron-procura-imoveis). Aprovar cria o imóvel de
// facto (mesmos side-effects do onCreate de /imoveis acima); rejeitar só
// marca estado, fica em BD para não voltar a sugerir o mesmo property_code.
// ════════════════════════════════════════════════════════════════
const ZONA_PARA_REGIAO: Record<string, string> = { coimbra: "Coimbra", porto: "AMP" };

app.get("/oportunidades", async (c: any) => {
  try {
    await ensureOportunidadesScraperTable();
    const estado = c.req.query("estado") || "pendente";
    const { rows } = await pool.query(
      `SELECT * FROM oportunidades_scraper WHERE estado = $1 ORDER BY created_at DESC LIMIT 200`,
      [estado],
    );
    return c.json({ data: rows, total: rows.length });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/oportunidades/:id", async (c: any) => {
  try {
    await ensureOportunidadesScraperTable();
    const { rows } = await pool.query(`SELECT * FROM oportunidades_scraper WHERE id = $1`, [c.req.param("id")]);
    if (!rows[0]) return c.json({ error: "Oportunidade não encontrada" }, 404);
    return c.json(rows[0]);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/oportunidades/:id/aprovar", async (c: any) => {
  try {
    await ensureOportunidadesScraperTable();
    const id = c.req.param("id");
    const { rows } = await pool.query(`SELECT * FROM oportunidades_scraper WHERE id = $1`, [id]);
    const cand = rows[0];
    if (!cand) return c.json({ error: "Oportunidade não encontrada" }, 404);
    if (cand.estado !== "pendente") return c.json({ error: `Já foi ${cand.estado}` }, 409);

    const item = await Imoveis.create({
      nome: cand.morada || `${cand.tipologia || "Imóvel"} — ${cand.concelho}`,
      origem: "Idealista",
      link: cand.link,
      distrito: cand.distrito,
      concelho: cand.concelho,
      regiao: ZONA_PARA_REGIAO[cand.zona] || "Coimbra",
      tipologia: cand.tipologia,
      predio_tipo: cand.predio_tipo,
      ask_price: cand.preco,
      area_util: cand.area,
      ano_construcao: cand.ano_construcao,
      estado: "Adicionado",
    });

    // Mesmos side-effects do onCreate de crudRoutes("/imoveis", ...) acima —
    // duplicado de propósito (esse hook só corre para o POST HTTP /imoveis).
    if (driveConfigured()) {
      await createImovelFolder(item.id, item.nome || "Sem nome", item.estado || "Adicionado");
    }
    if (cand.link && cand.link.startsWith("http")) {
      scrapePhotosFromLink(cand.link, item.id).then(async (photos: any[]) => {
        if (photos.length > 0) {
          await Imoveis.update(item.id, { fotos: JSON.stringify(photos) });
        }
      }).catch((e: any) => console.error("[scraper] oportunidade aprovar:", e.message));
    }

    const utilizador = c.get("user")?.email || null;
    await pool.query(
      `UPDATE oportunidades_scraper SET estado = 'aprovado', imovel_id = $2, decidido_por = $3, decidido_em = NOW() WHERE id = $1`,
      [id, item.id, utilizador],
    );
    return c.json({ ok: true, imovel_id: item.id });
  } catch (e) { return c.json({ error: (e as Error).message }, 400); }
});

app.post("/oportunidades/:id/rejeitar", async (c: any) => {
  try {
    await ensureOportunidadesScraperTable();
    const { motivo } = await c.req.json().catch(() => ({}));
    const utilizador = c.get("user")?.email || null;
    const { rowCount } = await pool.query(
      `UPDATE oportunidades_scraper SET estado = 'rejeitado', motivo_rejeicao = $2, decidido_por = $3, decidido_em = NOW()
       WHERE id = $1 AND estado = 'pendente'`,
      [c.req.param("id"), motivo || null, utilizador],
    );
    if (!rowCount) return c.json({ error: "Oportunidade não encontrada ou já decidida" }, 409);
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 400); }
});

// ── Listagem dos documentos persistidos do imovel (listDocumentos) ──
app.get("/imoveis/:id/documentos-persistidos", async (c: any) => {
  try { return c.json(await listDocumentos(c.req.param("id"))); }
  catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Regenerar (cria nova versao e persiste) — port de routes.js 438-451 ──
app.post("/imoveis/:id/documentos/:tipo/regenerar", async (c: any) => {
  const id = c.req.param("id");
  const tipo = c.req.param("tipo");
  try {
    const imovel = await Imoveis.getById(id);
    if (!imovel) return c.json({ error: "Imóvel não encontrado" }, 404);
    let analise: any = null;
    try { const { rows: [a] } = await pool.query("SELECT * FROM analises WHERE imovel_id = $1 AND activa = true LIMIT 1", [imovel.id]); analise = a; } catch { /* ignore */ }
    const out = await persistDocumento(imovel, tipo, { trigger: "manual:regenerar", generatedBy: c.get("user")?.email || "manual", analise });
    if (!out) return c.json({ error: "Tipo inválido" }, 400);
    const { buffer: _b, ...meta } = out;
    return c.json(meta);
  } catch (e) {
    console.error(`[regenerar ${tipo} imovel=${id}] FALHOU:`, (e as Error).message, "\n", (e as Error).stack);
    return c.json({ error: (e as Error).message }, 500);
  }
});

// ── Lookups (dropdowns dinamicos) — port de routes.js 454-468 ──
app.get("/lookups/:categoria", async (c: any) => {
  try {
    const r = await pool.query("SELECT valor, ordem FROM lookups WHERE categoria = $1 AND ativo = true ORDER BY ordem, valor", [c.req.param("categoria")]);
    return c.json(r.rows.map((x: any) => x.valor));
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Dono de cada região (auditoria D10): { Coimbra: 'João Abreu', AMP: 'Alexandre Mendes' }
app.get("/responsaveis-regiao", async (c: any) => {
  try { return c.json(await donosDasRegioes(pool)); } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/lookups", async (c: any) => {
  try {
    const r = await pool.query("SELECT categoria, valor, ordem FROM lookups WHERE ativo = true ORDER BY categoria, ordem, valor");
    const out: Record<string, string[]> = {};
    r.rows.forEach((x: any) => { (out[x.categoria] ||= []).push(x.valor); });
    return c.json(out);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Documento PDF por fase do imovel — port de routes.js 512-568 ──
//
// Estrategia: se ja existe pdf_path persistido e fresco, redireccionar para a
// URL Supabase (instantaneo). So gera o PDF quando ainda nao existe ou esta
// desactualizado. Para forcar regeneracao, ?refresh=1 ou POST .../regenerar.
app.get("/imoveis/:id/documento/:tipo", async (c: any) => {
  const id = c.req.param("id");
  const tipo = c.req.param("tipo");
  try {
    const imovel = await Imoveis.getById(id);
    if (!imovel) return c.json({ error: "Imóvel não encontrado" }, 404);

    // ?refresh=1 (ou refresh=true) forca regeneracao mesmo que exista PDF em cache.
    const refresh = ["1", "true", "yes"].includes(String(c.req.query("refresh") || "").toLowerCase());

    // Analise activa — necessaria para gerar e para detectar desactualizacao.
    let analise: any = null;
    try {
      const { rows: [a] } = await pool.query("SELECT * FROM analises WHERE imovel_id = $1 AND activa = true LIMIT 1", [imovel.id]);
      analise = a;
    } catch { /* ignore */ }

    const im = imovel;

    // Servir PDF em cache APENAS se ainda reflecte os dados actuais. Regenera
    // quando o imovel ou a analise mudaram depois da ultima geracao.
    if (!refresh) {
      try {
        const { rows: [doc] } = await pool.query(
          `SELECT pdf_path, generated_at, frozen FROM documentos_imovel
             WHERE imovel_id = $1 AND tipo = $2
             ORDER BY frozen DESC, version DESC LIMIT 1`,
          [im.id, tipo],
        );
        if (doc?.pdf_path && /^https?:\/\//i.test(doc.pdf_path)) {
          const genMs = doc.generated_at ? new Date(doc.generated_at).getTime() : 0;
          const upImovel = im.updated_at ? new Date(im.updated_at).getTime() : 0;
          const upAnalise = analise?.updated_at ? new Date(analise.updated_at).getTime() : 0;
          // Frozen = snapshot imutavel (intencional). Vivo = so se ainda fresco.
          const fresco = doc.frozen || genMs >= Math.max(upImovel, upAnalise);
          // Bucket privado: abre por link assinado; sem ele, regenera.
          const assinada = fresco ? await urlAssinadaDocumento(doc.pdf_path) : null;
          if (assinada) return c.redirect(assinada, 302);
          // senao: dados mudaram desde a geracao → cai para regeneracao
        }
      } catch { /* cai para geracao */ }
    }

    const out = await persistDocumento(im, tipo, {
      trigger: refresh ? "view:refresh" : "view:auto",
      generatedBy: c.get("user")?.email || "system",
      analise,
    });
    if (!out) return c.json({ error: "Tipo de documento inválido" }, 400);

    const nome = (imovel.nome || "doc").replace(/[^a-zA-Z0-9À-ú ]/g, "").replace(/\s+/g, "_");
    return c.body(out.buffer, 200, {
      "Content-Type": "application/pdf",
      "Content-Disposition": pdfDisposition(c, `${tipo}_${nome}.pdf`),
    });
  } catch (e) {
    console.error(`[documento ${tipo} imovel=${id}] FALHOU:`, (e as Error).message, "\n", (e as Error).stack);
    return c.json({ error: (e as Error).message }, 500);
  }
});

// ── Re-sincronizacao global: analise activa → campos derivados do imovel ──
// port de routes.js 576-598
app.post("/sync-derivados", async (c: any) => {
  try {
    const { rowCount } = await pool.query(
      `UPDATE imoveis i SET
         roi = COALESCE(a.retorno_total, 0),
         roi_anualizado = COALESCE(a.retorno_anualizado, 0),
         valor_venda_remodelado = COALESCE(a.vvr, 0),
         custo_estimado_obra = COALESCE(a.obra_com_iva, 0),
         updated_at = $1
       FROM analises a
       WHERE a.imovel_id = i.id AND a.activa = true
         AND (i.roi IS DISTINCT FROM COALESCE(a.retorno_total, 0)
           OR i.roi_anualizado IS DISTINCT FROM COALESCE(a.retorno_anualizado, 0)
           OR i.valor_venda_remodelado IS DISTINCT FROM COALESCE(a.vvr, 0)
           OR i.custo_estimado_obra IS DISTINCT FROM COALESCE(a.obra_com_iva, 0))`,
      [new Date().toISOString()],
    );
    return c.json({ ok: true, sincronizados: rowCount });
  } catch (e) {
    console.error("[sync-derivados]", (e as Error).message);
    return c.json({ error: (e as Error).message }, 500);
  }
});

// ── Relatorio PDF do imovel — port de routes.js 600-622 ──
app.get("/imoveis/:id/relatorio", async (c: any) => {
  const id = c.req.param("id");
  try {
    const imovel = await Imoveis.getById(id);
    if (!imovel) return c.json({ error: "Imóvel não encontrado" }, 404);

    // Buscar analise activa se existir
    const { rows: [analise] } = await pool.query(
      "SELECT * FROM analises WHERE imovel_id = $1 AND activa = true LIMIT 1", [imovel.id],
    ).catch(() => ({ rows: [] }));

    const nome = (imovel.nome || "imovel").replace(/[^a-zA-Z0-9À-ú ]/g, "").replace(/\s+/g, "_");
    const buffer = await streamToBuffer(generateImovelPDF(imovel, analise || null));
    return c.body(buffer, 200, {
      "Content-Type": "application/pdf",
      "Content-Disposition": pdfDisposition(c, `Relatorio_${nome}.pdf`),
    });
  } catch (e) {
    return c.json({ error: (e as Error).message }, 500);
  }
});

// ── Relatorio compilado para investidor — port de routes.js 625-650 ──
app.get("/imoveis/:id/relatorio-investidor", async (c: any) => {
  const id = c.req.param("id");
  try {
    let imovel = await Imoveis.getById(id);
    if (!imovel) return c.json({ error: "Imóvel não encontrado" }, 404);
    const { rows: [analise] } = await pool.query(
      "SELECT * FROM analises WHERE imovel_id = $1 AND activa = true LIMIT 1", [imovel.id],
    ).catch(() => ({ rows: [] }));

    const seccoes = (c.req.query("seccoes") || "investimento,comparaveis,caep,stress_tests").split(",").filter(Boolean);
    const nome = (imovel.nome || "imovel").replace(/[^a-zA-Z0-9À-ú ]/g, "").replace(/\s+/g, "_");
    const doc = await generateCompiledReport(imovel, analise || null, seccoes);
    const buffer = await streamToBuffer(doc);
    return c.body(buffer, 200, {
      "Content-Type": "application/pdf",
      "Content-Disposition": pdfDisposition(c, `Dossier_Investimento_${nome}.pdf`),
    });
  } catch (e) {
    console.error(`[relatorio-investidor imovel=${id}] FALHOU:`, (e as Error).message, "\n", (e as Error).stack);
    return c.json({ error: (e as Error).message }, 500);
  }
});

// Concede ao user ligado a um investidor acesso (tabela `acessos`) a todos os
// negocios em que esse investidor participa — via projeto_investidores, a
// unica fonte real da ligacao (negocios.investidor_ids e legado, nunca
// escrito pela app). Idempotente. Sem user_id ligado, nao faz nada.
// É o que faz o role "investidor" (RECORD_RESTRICTED) ver os seus projectos em
// /projetos/meus, que filtra por acessos (entidade='negocio').
async function syncInvestidorAcessos(investidorId: string): Promise<number> {
  const { rows: [inv] } = await pool.query("SELECT user_id FROM investidores WHERE id = $1", [investidorId]);
  if (!inv?.user_id) return 0;
  const { rows: negocios } = await pool.query(
    `SELECT DISTINCT n.id FROM negocios n
     JOIN projeto_investidores pi ON pi.negocio_id = n.id AND pi.investidor_id = $1
     WHERE n.deleted_at IS NULL`,
    [investidorId],
  );
  let granted = 0;
  for (const n of negocios) {
    await pool.query(
      `INSERT INTO acessos (id, user_id, entidade, entidade_id, granted_by)
       VALUES ($1, $2, 'negocio', $3, 'auto:investidor')
       ON CONFLICT (user_id, entidade, entidade_id) DO NOTHING`,
      [crypto.randomUUID(), inv.user_id, n.id],
    );
    granted++;
  }
  return granted;
}

// Campos obrigatórios por estado avançado — impede gravar "Investidor
// Qualificado em Carteira" sem classificação, ou "em parceria"/"Ativo" sem
// montante investido (achado da auditoria: eram possíveis sem validação).
const INV_ESTADO_CAMPOS_OBRIGATORIOS: Record<string, { campo: string; label: string }[]> = {
  "Parceria": [{ campo: "montante_investido", label: "Montante Investido" }],
};

app.use("/investidores", requireModuleOrOwnInvestidor("crm.investidores"));
app.use("/investidores/*", requireModuleOrOwnInvestidor("crm.investidores"));
rotasBaseLegal("/investidores", "investidor");
// Titular do capital (migração 0097): garantir a coluna antes do CRUD, senão o
// crud.update descarta o campo em silêncio. Idempotente e em cache por isolate.
const garantirTitularCapital = async (_c: any, next: any) => { await ensureColumn("investidores", "titular_capital JSONB"); return next(); };
app.use("/investidores", garantirTitularCapital);
app.use("/investidores/*", garantirTitularCapital);
crudRoutes("/investidores", Investidores, {
  onCreate: async (item: any) => {
    // Envios da landing page não criam pasta: a maioria nunca chega a contacto.
    if (driveConfigured() && item.status !== "Enviada mensagem landing page") {
      await createInvestidorFolder(item.id, item.nome || "Sem nome");
    }
  },
  onUpdate: async (item: any, body: any) => {
    // Ao ligar um investidor a um utilizador, dar-lhe logo acesso aos projectos
    // e garantir que a pasta Drive (com as 6 subpastas do SOP 13) está partilhada
    // com o email dele — cobre também investidores criados antes desta partilha existir.
    if (body?.user_id) {
      await syncInvestidorAcessos(item.id);
      if (driveConfigured()) await ensureInvestidorFolderShared(item.id).catch((e: any) => console.error("[drive] ensureInvestidorFolderShared:", e.message));
    }
  },
  beforeUpdate: async (id: string, body: any) => {
    // Aguardar Oportunidades só com o teste de compromisso cumprido (SOP 23 v3.1, secção 2).
    if (body.status === ESTADO_AGUARDAR) {
      const { rows: [inv] } = await pool.query("SELECT status, teste_compromisso, nda_assinado FROM investidores WHERE id = $1", [id]);
      try { validarEntradaAguardar(body, inv); } catch (e: any) { return { error: e.message }; }
    }
    // Follow Up com prazo (1, 3 ou 6 meses): completa prazo e próximo contacto.
    if (body.status !== undefined || body.follow_up_meses !== undefined) {
      await ensureColumn("investidores", "follow_up_meses INTEGER");
      const { rows: [atual] } = await pool.query("SELECT status, classificacao, follow_up_meses, data_proxima_acao FROM investidores WHERE id = $1", [id]);
      const { rows: [ag] } = await pool.query(
        `SELECT min(COALESCE(NULLIF(substr(inicio::text,1,10),''), substr(data_limite::text,1,10))) dia FROM tarefas
          WHERE origem_tipo = 'investidor' AND origem_id = $1 AND COALESCE(status,'') NOT IN ('Concluída','Concluida','Cancelada','Não compareceu')
            AND COALESCE(arquivada,false) = false AND categoria ~* '(call|follow|contact|reuni|chamad)'`, [id]);
      aplicarPrazoFollowUp(body, atual, ag?.dia || null);
    }
    // Data da próxima ação mudada no formulário: a tarefa do contacto (e o
    // Google Calendar, no push seguinte) passa para esse dia, com a mesma hora.
    if (body.data_proxima_acao) {
      const { rows: [antes] } = await pool.query("SELECT data_proxima_acao FROM investidores WHERE id = $1", [id]);
      if (antes && String(antes.data_proxima_acao || "").slice(0, 10) !== String(body.data_proxima_acao).slice(0, 10)) {
        await alinharContactoComPessoa(pool, "investidor", id, body.data_proxima_acao)
          .catch((e: any) => console.error("[espelho] investidor:", e.message));
      }
    }
    // Rentabilidade pretendida mudada: a nota desse critério e a classe recalculam-se
    // já (SOP-3.2 v1.6, 16/12/2026). Os campos da classe saem do body para o
    // formulário não os repor com os valores antigos.
    if (body.roi_minimo_aceitavel !== undefined) {
      const r = await reclassificarPelaRentabilidade(pool, id, body.roi_minimo_aceitavel)
        .catch((e: any) => { console.error('[classe] rentabilidade:', e.message); return null; });
      if (r) for (const k of ['classificacao', 'pontuacao_discovery', 'scorecard_discovery']) delete body[k];
    }
    if (body.status === undefined && body.classificacao === undefined) return null;
    const { rows: [inv] } = await pool.query("SELECT * FROM investidores WHERE id = $1", [id]);
    if (!inv) return null;

    // Classificação só pode mudar pelo Scorecard (POST /scorecards, escreve
    // directo na BD) — o formulário geral do investidor já não a deixa editar,
    // isto bloqueia quem tentar na mesma via API directa.
    if (body.classificacao !== undefined && body.classificacao !== inv.classificacao) {
      return { error: "Classificação só pode ser alterada pelo Scorecard, não editada directamente" };
    }

    if (!body.status || body.status === inv.status) return null; // não é uma transição — não bloquear edições de outros campos
    const obrigatorios = INV_ESTADO_CAMPOS_OBRIGATORIOS[body.status];
    if (!obrigatorios) return null;
    const emFalta = obrigatorios.filter(({ campo }: any) => {
      const valor = body[campo] !== undefined ? body[campo] : inv[campo];
      return valor === null || valor === undefined || valor === "" || valor === 0;
    });
    if (emFalta.length > 0) {
      return { error: "Campos obrigatórios em falta para este estado", itens_em_falta: emFalta.map((e: any) => e.label) };
    }
    return null;
  },
});

// ── Documentos enviados a investidores (historico) — port de routes.js 655-693 ──
app.get("/investidores/:id/documentos", async (c: any) => {
  try {
    const { rows } = await pool.query(
      `SELECT d.*, i.nome as imovel_nome
       FROM documentos_investidor d
       LEFT JOIN imoveis i ON i.id = d.imovel_id
       WHERE d.investidor_id = $1
       ORDER BY d.created_at DESC`,
      [c.req.param("id")],
    );
    return c.json(rows);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

const INVESTIDORES_DOCS_BUCKET = "Investidores";

// Documento real do investidor: Supabase Storage privado (fonte primária) +
// espelho no Drive na pasta do investidor (best-effort, não bloqueia a
// resposta). Antes disto, este endpoint só registava tipo/nome/nota sem
// nenhum ficheiro real por trás.
app.post("/investidores/:id/documentos", async (c: any) => {
  try {
    const _rl = await checkUploadLimit(c); if (_rl) return _rl;
    const investidorId = c.req.param("id");
    const form = await c.req.formData();
    const tipo = form.get("tipo");
    const nome = form.get("nome");
    const imovel_id = form.get("imovel_id") || null;
    const notas = form.get("notas") || null;
    const direcao = form.get("direcao") === "recebido" ? "recebido" : "enviado";
    if (!tipo || !nome) return c.json({ error: "tipo e nome são obrigatórios" }, 400);

    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    let storagePath: string | null = null;
    const fRaw = form.get("file");
    const file = fRaw instanceof File ? fRaw : null;
    if (file) {
      assertSafeUpload(file);
      const bytes = new Uint8Array(await file.arrayBuffer());
      const safe = file.name.replace(/[^\w.\- ]+/g, "_");
      storagePath = `${investidorId}/${id}_${safe}`;
      await uploadPrivate(INVESTIDORES_DOCS_BUCKET, storagePath, bytes, file.type || "application/octet-stream");

      if (driveConfigured()) {
        uploadDocumentoInvestidor(investidorId, bytes, file.name, file.type || "application/octet-stream")
          .then((fileId: string | null) => {
            if (fileId) { pool.query("UPDATE documentos_investidor SET drive_file_id = $1 WHERE id = $2", [fileId, id]).catch(() => {}); return; }
            alertarFalhaUploadDrive(`investidor ${investidorId}`, file.name);
          })
          .catch((e: any) => {
            console.error("[drive] espelho documento investidor:", e.message);
            alertarFalhaUploadDrive(`investidor ${investidorId}`, file.name);
          });
      }
    }

    await pool.query(
      `INSERT INTO documentos_investidor (id, investidor_id, imovel_id, tipo, nome, notas, storage_path, direcao, created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [id, investidorId, imovel_id, tipo, nome, notas, storagePath, direcao, now],
    );
    return c.json({ id, investidor_id: investidorId, imovel_id, tipo, nome, notas, storage_path: storagePath, direcao, created_at: now }, 201);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Serve o ficheiro real do documento (Storage, com URL assinada de curta duração).
app.get("/investidores/:id/documentos/:docId/ficheiro", async (c: any) => {
  try {
    const { rows: [doc] } = await pool.query(
      "SELECT storage_path FROM documentos_investidor WHERE id = $1 AND investidor_id = $2",
      [c.req.param("docId"), c.req.param("id")],
    );
    if (!doc) return c.json({ error: "Não encontrado" }, 404);
    if (!doc.storage_path) return c.json({ error: "Este registo não tem ficheiro anexado" }, 404);
    if (!supabase) return c.json({ error: "Storage indisponível" }, 503);
    const { data, error } = await supabase.storage.from(INVESTIDORES_DOCS_BUCKET).createSignedUrl(doc.storage_path, 300);
    if (error || !data?.signedUrl) return c.json({ error: error?.message || "Falha ao gerar link" }, 500);
    return c.redirect(data.signedUrl);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.delete("/investidores/:id/documentos/:docId", async (c: any) => {
  try {
    const { rows: [doc] } = await pool.query(
      "SELECT storage_path, drive_file_id FROM documentos_investidor WHERE id = $1 AND investidor_id = $2",
      [c.req.param("docId"), c.req.param("id")],
    );
    const { rowCount } = await pool.query(
      "DELETE FROM documentos_investidor WHERE id = $1 AND investidor_id = $2",
      [c.req.param("docId"), c.req.param("id")],
    );
    if (rowCount === 0) return c.json({ error: "Não encontrado" }, 404);
    if (doc?.storage_path) await removeFromStorage(INVESTIDORES_DOCS_BUCKET, doc.storage_path);
    // Mesmo tratamento dos documentos de imóvel: mover para "Elementos
    // apagados do CRM" em vez de deixar o espelho no Drive órfão.
    if (doc?.drive_file_id) moverParaElementosApagados(doc.drive_file_id).catch(() => {});
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Orçamentos recebidos de fornecedores/empreiteiros (sub-aba "Documentos
// Orçamentos" da aba Obra) — distinto de orcamentos_obra (estimativa planeada) ──
app.get("/imoveis/:id/orcamentos-obra", async (c: any) => {
  try {
    const { rows } = await pool.query(
      `SELECT o.*, e.nome AS empreiteiro_nome, e.empresa AS empreiteiro_empresa
       FROM orcamentos_obra_recebidos o
       LEFT JOIN empreiteiros e ON e.id = o.empreiteiro_id
       WHERE o.imovel_id = $1 ORDER BY o.created_at DESC`,
      [c.req.param("id")],
    );
    return c.json(rows);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

const OBRA_ORCAMENTOS_BUCKET = "ObraOrcamentos";

app.post("/imoveis/:id/orcamentos-obra", async (c: any) => {
  try {
    const _rl = await checkUploadLimit(c); if (_rl) return _rl;
    const imovelId = c.req.param("id");
    const form = await c.req.formData();
    const fornecedor = form.get("fornecedor");
    const valor = form.get("valor") || null;
    const notas = form.get("notas") || null;
    const empreiteiroId = form.get("empreiteiro_id") || null;
    if (!fornecedor) return c.json({ error: "fornecedor é obrigatório" }, 400);

    const id = crypto.randomUUID();
    const now = new Date().toISOString();

    let storagePath: string | null = null;
    let driveFileId: string | null = null;
    const fRaw = form.get("file");
    const file = fRaw instanceof File ? fRaw : null;
    if (file) {
      assertSafeUpload(file);
      const bytes = new Uint8Array(await file.arrayBuffer());
      const safe = file.name.replace(/[^\w.\- ]+/g, "_");
      storagePath = `${imovelId}/${id}_${safe}`;
      await uploadPrivate(OBRA_ORCAMENTOS_BUCKET, storagePath, bytes, file.type || "application/octet-stream");

      if (driveConfigured()) {
        uploadDocToFolder(imovelId, bytes, file.name, { tipo: "orcamento_obra", mimeType: file.type || "application/octet-stream" })
          .then((fileId: string | null) => {
            if (fileId) { pool.query("UPDATE orcamentos_obra_recebidos SET drive_file_id = $1 WHERE id = $2", [fileId, id]).catch(() => {}); return; }
            alertarFalhaUploadDrive(`imóvel ${imovelId}`, file.name);
          })
          .catch((e: any) => {
            console.error("[drive] espelho orçamento obra:", e.message);
            alertarFalhaUploadDrive(`imóvel ${imovelId}`, file.name);
          });
      }
    }

    await pool.query(
      `INSERT INTO orcamentos_obra_recebidos (id, imovel_id, fornecedor, valor, notas, storage_path, drive_file_id, created_at, empreiteiro_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [id, imovelId, fornecedor, valor, notas, storagePath, driveFileId, now, empreiteiroId],
    );
    return c.json({ id, imovel_id: imovelId, fornecedor, valor, notas, storage_path: storagePath, created_at: now, empreiteiro_id: empreiteiroId }, 201);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/imoveis/:id/orcamentos-obra/:docId/ficheiro", async (c: any) => {
  try {
    const { rows: [doc] } = await pool.query(
      "SELECT storage_path FROM orcamentos_obra_recebidos WHERE id = $1 AND imovel_id = $2",
      [c.req.param("docId"), c.req.param("id")],
    );
    if (!doc) return c.json({ error: "Não encontrado" }, 404);
    if (!doc.storage_path) return c.json({ error: "Este registo não tem ficheiro anexado" }, 404);
    if (!supabase) return c.json({ error: "Storage indisponível" }, 503);
    const { data, error } = await supabase.storage.from(OBRA_ORCAMENTOS_BUCKET).createSignedUrl(doc.storage_path, 300);
    if (error || !data?.signedUrl) return c.json({ error: error?.message || "Falha ao gerar link" }, 500);
    return c.redirect(data.signedUrl);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.delete("/imoveis/:id/orcamentos-obra/:docId", async (c: any) => {
  try {
    const { rows: [doc] } = await pool.query(
      "SELECT storage_path, drive_file_id FROM orcamentos_obra_recebidos WHERE id = $1 AND imovel_id = $2",
      [c.req.param("docId"), c.req.param("id")],
    );
    const { rowCount } = await pool.query(
      "DELETE FROM orcamentos_obra_recebidos WHERE id = $1 AND imovel_id = $2",
      [c.req.param("docId"), c.req.param("id")],
    );
    if (rowCount === 0) return c.json({ error: "Não encontrado" }, 404);
    if (doc?.storage_path) await removeFromStorage(OBRA_ORCAMENTOS_BUCKET, doc.storage_path);
    if (doc?.drive_file_id) moverParaElementosApagados(doc.drive_file_id).catch(() => {});
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Endpoints especificos de consultores (ANTES do crudRoutes) ──
// Guard aplicado ANTES destas rotas (find-or-create/sugestoes-tags/enriched):
// como o Hono compõe os handlers pela ordem de registo, um app.use() de guard
// registado só depois destas nunca chegava a correr para elas — qualquer
// utilizador autenticado (parceiro/investidor/operacoes incluídos) conseguia
// chamar /consultores/enriched e obter todos os consultores sem módulo crm.consultores.
app.use("/consultores", requireModule("crm.consultores"));
app.use("/consultores/*", requireModule("crm.consultores"));
// Link da equipa do consultor (migração 0073) — as migrações não são
// auto-aplicadas em produção, por isso garantimos a coluna em runtime.
const ensureConsultorLinkPerfil = async (_c: any, next: any) => {
  await ensureColumn("consultores", "link_perfil TEXT");
  await next();
};
app.use("/consultores", ensureConsultorLinkPerfil);
app.use("/consultores/*", ensureConsultorLinkPerfil);

// Find-or-create consultor (dedup por nome/contacto) — port de routes.js 698-727
app.post("/consultores/find-or-create", async (c: any) => {
  try {
    const { nome, imobiliaria, contacto, email, regiao } = await c.req.json().catch(() => ({}));
    if (!nome?.trim()) return c.json({ error: "Nome é obrigatório" }, 400);

    if (contacto?.trim()) {
      const { rows } = await pool.query(
        "SELECT * FROM consultores WHERE contacto = $1 LIMIT 1", [contacto.trim()],
      );
      if (rows[0]) return c.json({ ...rows[0], _matched: "contacto" });
    }

    const { rows: byName } = await pool.query(
      "SELECT * FROM consultores WHERE LOWER(nome) = LOWER($1) LIMIT 1", [nome.trim()],
    );
    if (byName[0]) return c.json({ ...byName[0], _matched: "nome" });

    // Criar novo — regiao vem do form (imóvel de origem) ou do header X-Regiao;
    // sem isto o consultor ficava sem regiao e invisível nos lookups regionais.
    const regiaoActiva = regiao || c.get("regiaoActiva") || null;
    const item = await Consultores.create({
      nome: nome.trim(),
      estatuto: "Cold Call",
      estado_avaliacao: "Acompanhamento pontual",
      imobiliaria: imobiliaria || null,
      contacto: contacto || null,
      email: email || null,
      regiao: regiaoActiva,
    }, { regiaoActiva });
    return c.json(item, 201);
  } catch (e) { return c.json({ error: (e as Error).message }, 400); }
});

// Sugestoes de tags (imobiliaria/zonas) — port de routes.js 733-763
const _sugestoesCache = new Map<string, { data: any; exp: number }>();
app.get("/consultores/sugestoes-tags", async (c: any) => {
  try {
    const regiaoActiva = c.get("regiaoActiva");
    const regiao = regiaoActiva || "all";
    const cacheKey = `tags:${regiao}`;
    const now = Date.now();
    const cached = _sugestoesCache.get(cacheKey);
    if (cached && now < cached.exp) return c.json(cached.data);
    const where = regiaoActiva ? "WHERE regiao = $1" : "";
    const params = regiaoActiva ? [regiaoActiva] : [];
    const { rows } = await pool.query(`SELECT imobiliaria, zonas FROM consultores ${where}`, params);
    // Lista fixa por região (lookups imobiliaria_coimbra, imobiliaria_amp…) —
    // migração 0075. Sem região activa entram todas.
    const catImob = regiaoActiva ? `imobiliaria_${String(regiaoActiva).toLowerCase()}` : "imobiliaria_%";
    const { rows: fixas } = await pool.query("SELECT valor FROM lookups WHERE categoria LIKE $1 AND ativo = true", [catImob]);
    const imobiliarias = new Set<string>(fixas.map((f: any) => f.valor));
    const zonas = new Set<string>();
    for (const r of rows) {
      try {
        const arr = typeof r.imobiliaria === "string" ? JSON.parse(r.imobiliaria || "[]") : (r.imobiliaria || []);
        if (Array.isArray(arr)) arr.forEach((x: any) => { const s = String(x || "").trim(); if (s) imobiliarias.add(s); });
      } catch { /* ignore */ }
      try {
        const arr = typeof r.zonas === "string" ? JSON.parse(r.zonas || "[]") : (r.zonas || []);
        if (Array.isArray(arr)) arr.forEach((x: any) => { const s = String(x || "").trim(); if (s) zonas.add(s); });
      } catch { /* ignore */ }
    }
    const data = {
      imobiliarias: [...imobiliarias].sort((a, b) => a.localeCompare(b, "pt")),
      zonas: [...zonas].sort((a, b) => a.localeCompare(b, "pt")),
    };
    _sugestoesCache.set(cacheKey, { data, exp: now + 60_000 });
    return c.json(data);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Lista enriquecida de consultores (com metricas e alertas inline) — port de routes.js 765-840
// Fila de contactos marcados com consultores, de hoje em diante, por hora:
// alimenta o botão «Seguinte» da ficha (passar de contacto em contacto sem o Kanban).
app.get("/consultores/fila-contactos", async (c: any) => {
  try {
    const regiao = c.get("regiaoActiva");
    const { rows } = await pool.query(`SELECT f.*, c.nome FROM (
      SELECT DISTINCT ON (origem_id) origem_id AS id, COALESCE(inicio, data_limite) AS quando, COALESCE(data_limite, LEFT(inicio, 10)) AS dia
      FROM tarefas WHERE origem_tipo = 'consultor' AND origem_campo = 'proximo_contacto' AND COALESCE(arquivada, false) = false
        AND COALESCE(data_limite, LEFT(inicio, 10)) >= (NOW() AT TIME ZONE 'Europe/Lisbon')::date::text
      ORDER BY origem_id, created_at DESC) f JOIN consultores c ON c.id = f.id ${regiao ? "WHERE c.regiao = $1" : ""} ORDER BY f.quando, f.id`, regiao ? [regiao] : []);
    return c.json(rows);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/consultores/enriched", async (c: any) => {
  try {
    const regiao = c.get("regiaoActiva");
    const consultoresWhere = regiao ? "WHERE regiao = $1" : "";
    const imoveisWhere = `WHERE consultor_id IS NOT NULL${regiao ? " AND regiao = $1" : ""}`;
    const params = regiao ? [regiao] : [];
    const [resConsultores, resImoveis, resInteracoes, resFollowupAgg, resProxContacto] = await Promise.all([
      pool.query(`SELECT * FROM consultores ${consultoresWhere} ORDER BY score_prioridade DESC NULLS LAST, updated_at DESC`, params),
      pool.query(`SELECT consultor_id, origem, estado, check_qualidade, data_adicionado FROM imoveis ${imoveisWhere}`, params),
      pool.query("SELECT consultor_id, data_hora, direcao FROM consultor_interacoes WHERE canal IS DISTINCT FROM 'Nota' ORDER BY data_hora DESC"),
      pool.query("SELECT consultor_id, MIN(data) AS primeiro_followup, MAX(data) AS ultimo_followup FROM consultor_followups GROUP BY consultor_id"),
      // Hora do contacto marcado: ordena os cartões do Kanban dentro do mesmo dia.
      pool.query("SELECT DISTINCT ON (origem_id) origem_id, inicio FROM tarefas WHERE origem_tipo = 'consultor' AND origem_campo = 'proximo_contacto' AND COALESCE(arquivada, false) = false ORDER BY origem_id, created_at DESC"),
    ]);
    const proxContactoPor = new Map(resProxContacto.rows.map((t: any) => [t.origem_id, t.inicio]));
    const consultores = resConsultores.rows;
    const imoveis = resImoveis.rows;
    const interacoes = resInteracoes.rows;
    const followupAgg = resFollowupAgg.rows;
    const followupsByConsultor = new Map(followupAgg.map((f: any) => [f.consultor_id, f]));

    const now = Date.now();
    const enriched = consultores.map((cn: any) => {
      const meusImoveis = imoveis.filter((i: any) => i.consultor_id === cn.id);
      const imoveisEntregues = meusImoveis.filter((im: any) => (im.estado || "").replace(/^\d+-\s*/, "").trim() !== "Pré-aprovação");
      const totalImoveis = imoveisEntregues.length;
      const imoveisAvancados = imoveisEntregues.filter((im: any) => qualidadeImovel(im.estado) >= 0.75).length;

      const minhasInteracoes = interacoes.filter((i: any) => i.consultor_id === cn.id);
      const ultimaInteracao = minhasInteracoes[0]?.data_hora;
      const followupAggC: any = followupsByConsultor.get(cn.id);
      const ultimoFollowup = followupAggC?.ultimo_followup || null;
      const ultimoContactoCandidatos = [ultimaInteracao, ultimoFollowup, cn.data_follow_up].filter(Boolean);
      const ultimoContacto = ultimoContactoCandidatos.length
        ? ultimoContactoCandidatos.reduce((max, d) => (new Date(d) > new Date(max) ? d : max))
        : null;
      // Contagem reiniciada a 17/11/2026 (_shared/alertasContacto.js).
      const diasSemContacto = ultimoContacto ? diasContados(Math.floor((now - new Date(ultimoContacto).getTime()) / 86400000), now) : null;
      const temContacto = minhasInteracoes.length > 0 || !!cn.data_primeira_call || !!followupAggC;

      const ultimoImovel = [...meusImoveis].sort((a: any, b: any) => (b.data_adicionado || "").localeCompare(a.data_adicionado || ""))[0];
      const dataUltimoImovel = ultimoImovel?.data_adicionado;

      const horasCriado = horasContadas((now - new Date(cn.created_at).getTime()) / 3600000, now);
      let alertStatus: string | null = null;
      const avancadoRecente = meusImoveis.some((i: any) =>
        qualidadeImovel(i.estado) >= 0.75 && i.data_adicionado && (now - new Date(i.data_adicionado).getTime()) / 86400000 <= 30
      );
      if (avancadoRecente) {
        alertStatus = "green";
      } else if (horasCriado > 48 && !temContacto) {
        alertStatus = "red";
      } else if (diasSemContacto !== null && diasSemContacto > 15) {
        const imovelDepoisContacto = dataUltimoImovel && ultimoContacto && new Date(dataUltimoImovel) > new Date(ultimoContacto);
        if (!imovelDepoisContacto) alertStatus = "orange";
      }

      const imobs = (() => { try { return JSON.parse(cn.imobiliaria || "[]"); } catch { return []; } })();

      return {
        ...cn,
        _totalImoveis: totalImoveis,
        _leadsReferencia: imoveisEntregues.filter(eLeadReferencia).length,
        _imoveisAvancados: imoveisAvancados,
        _diasSemContacto: diasSemContacto,
        _alertStatus: alertStatus,
        _agencia: imobs.join(", ") || "—",
        _proximoContactoInicio: proxContactoPor.get(cn.id) || null,
      };
    });

    return c.json({ data: enriched, total: enriched.length });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

rotasBaseLegal("/consultores", "consultor");
// Classe, validação e pontuação só mudam pela avaliação validada
// (classificacaoConsultor.validarAvaliacao), nunca pelo formulário ou API direta.
crudRoutes("/consultores", Consultores, {
  beforeUpdate: async (id: string, body: any) => {
    // Data do próximo contacto mudada no formulário: a tarefa da Agenda (e o
    // Google Calendar, no push seguinte) passa para esse dia, com a mesma hora.
    if (body.data_proximo_follow_up) {
      const { rows: [antes] } = await pool.query("SELECT data_proximo_follow_up FROM consultores WHERE id = $1", [id]);
      if (antes && String(antes.data_proximo_follow_up || "").slice(0, 10) !== String(body.data_proximo_follow_up).slice(0, 10)) {
        await alinharContactoComPessoa(pool, "consultor", id, body.data_proximo_follow_up)
          .catch((e: any) => console.error("[espelho] consultor:", e.message));
      }
    }
    const fixos = ["classificacao", "validacao", "pontuacao", "cobertura"].filter((k) => body[k] !== undefined);
    if (!fixos.length) return null;
    const { rows: [cn] } = await pool.query("SELECT classificacao, validacao, pontuacao, cobertura FROM consultores WHERE id = $1", [id]);
    if (cn && fixos.some((k) => String(body[k] ?? "") !== String(cn[k] ?? ""))) {
      return { error: "A classe do consultor só muda pela avaliação validada (aba Avaliação)" };
    }
    return null;
  },
});

// Wholesaling: lucro esperado = fee de cedência da ficha do imóvel (imoveis.fee_cedencia).
// Persistido em negocios.lucro_estimado para os KPIs do portfolio (SUM) e Projetos reflectirem.
async function recomputeLucroWholesaling(negocioId: string) {
  await ensureColumn("imoveis", "fee_cedencia REAL");
  const { rows } = await pool.query(
    `SELECT im.fee_cedencia
       FROM negocios n
       LEFT JOIN imoveis im ON im.id = n.imovel_id
      WHERE n.id = $1 AND n.categoria = 'Wholesaling'`,
    [negocioId],
  );
  if (!rows[0]) return;
  const fee = Number(rows[0].fee_cedencia);
  // Só sobrescreve o lucro quando há um fee positivo. Com fee ausente/0 não zera —
  // protege negócios cujo lucro vem das tranches (pagamentos_faseados).
  if (!Number.isFinite(fee) || fee <= 0) return;
  await pool.query(
    `UPDATE negocios SET lucro_estimado = $1, updated_at = NOW()::TEXT WHERE id = $2`,
    [fee, negocioId],
  );
}

// Consultoria/Assessoria: honorário fixo = Σ tranches (pagamentos_faseados).
// Sem tranches não mexe no valor; nunca tem capital próprio da Somnium.
async function recomputeHonorarioConsultoria(negocioId: string) {
  const { rows: [neg] } = await pool.query(
    `SELECT pagamentos_faseados FROM negocios WHERE id = $1 AND categoria = 'Consultoria/Assessoria'`,
    [negocioId],
  );
  if (!neg) return;
  let pags: any[] = [];
  try { pags = typeof neg.pagamentos_faseados === "string" ? JSON.parse(neg.pagamentos_faseados || "[]") : (neg.pagamentos_faseados || []); } catch { /* noop */ }
  const soma = Math.round(pags.reduce((s: number, p: any) => s + (parseFloat(p.valor) || 0), 0) * 100) / 100;
  await pool.query(
    `UPDATE negocios SET lucro_estimado = CASE WHEN $1 > 0 THEN $1 ELSE lucro_estimado END, capital_total = 0, updated_at = NOW()::TEXT WHERE id = $2`,
    [soma, negocioId],
  );
}

async function recomputeLucroWholesalingPorImovel(imovelId: string) {
  await ensureColumn("imoveis", "fee_cedencia REAL");
  const { rows } = await pool.query(
    `SELECT id FROM negocios WHERE imovel_id = $1 AND categoria = 'Wholesaling'`,
    [imovelId],
  );
  for (const r of rows) {
    await recomputeLucroWholesaling(r.id).catch((e) => console.error("[wholesaling/recompute]", (e as Error).message));
  }
}

// Re-run calcAnalise para a analise activa do imovel: compra = valor_proposta e,
// no Wholesaling, injecta o fee de cedência da ficha (somado à compra no calcEngine).
// Disparado quando o utilizador altera valor_proposta, fee_cedencia ou modelo_negocio.
async function recalcAnaliseActivaCompra(imovelId: string) {
  await ensureColumn("imoveis", "fee_cedencia REAL");
  await ensureColumn("analises", "fee_cedencia REAL");
  const { rows: [imovel] } = await pool.query(
    "SELECT modelo_negocio, valor_proposta, fee_cedencia FROM imoveis WHERE id = $1",
    [imovelId],
  );
  if (!imovel) return;
  const compra = Number(imovel.valor_proposta);
  if (!Number.isFinite(compra) || compra <= 0) return;

  const { rows: [analise] } = await pool.query(
    "SELECT * FROM analises WHERE imovel_id = $1 AND activa = true LIMIT 1",
    [imovelId],
  );
  if (!analise) return;

  const feeCedencia = isWholesaling(imovel)
    ? (Number.isFinite(Number(imovel.fee_cedencia)) ? Number(imovel.fee_cedencia) : (analise.fee_cedencia ?? null))
    : null;
  const inputs: any = { ...analise, compra, fee_cedencia: feeCedencia };
  const calculados = calcAnalise(inputs);
  const stress = calcStressTests(inputs);
  const now = new Date().toISOString();
  const updates: any = { compra, fee_cedencia: feeCedencia, ...paraGravar(calculados), stress_tests: JSON.stringify(stress), updated_at: now };

  const entries = Object.entries(updates);
  const sets = entries.map(([k], i) => `${k} = $${i + 1}`);
  const params = entries.map(([, v]) => typeof v === "object" && v !== null ? JSON.stringify(v) : v);
  params.push(analise.id);
  await pool.query(`UPDATE analises SET ${sets.join(", ")} WHERE id = $${params.length}`, params);

  await pool.query(
    `UPDATE imoveis SET roi = $1, roi_anualizado = $2, updated_at = $3 WHERE id = $4`,
    [calculados.retorno_total ?? null, calculados.retorno_anualizado ?? null, now, imovelId],
  );

  // Propagar para negocios.lucro_estimado (todas as categorias, não só
  // Wholesaling) usando a mesma lógica já usada quando a análise é gravada
  // pela calculadora. Com CAEP configurado, o bloco CAEP também se recalcula
  // (antes ficava com a compra antiga: Pé de Cão, 9/12/2026) e é ele que
  // alimenta a quota da Somnium no projeto.
  if (analise.caep) {
    await resyncCaepInvestidores(imovelId).catch((e: any) => console.error("[analise/recalc caep]", (e as Error).message));
  } else {
    await propagarParaImovel(imovelId, calculados, inputs).catch((e: any) => console.error("[analise/recalc propagar]", (e as Error).message));
  }
}

// Camada de acesso — port de server.js app.use('/api/crm/negocios', requireModule('crm.negocios'), restrictByAccess('negocio')).
app.use("/negocios", requireModule("crm.negocios"));
app.use("/negocios/*", requireModule("crm.negocios"));
app.use("/negocios", restrictByAccessGeneric("negocio"));
app.use("/negocios/*", restrictByAccessGeneric("negocio"));
// negocios-lixeira é um path irmão (não bate no mount /negocios/*) — sem uso
// legítimo para roles restritos, bloqueado à parte. requireModule cobre roles
// sem crm.negocios (ex. operacoes, que antes passava sem guard nenhum aqui).
app.use("/negocios-lixeira", requireModule("crm.negocios"));
app.use("/negocios-lixeira", async (c: any, next: any) => {
  const u = await resolveCrmUser(c);
  if (u && RECORD_RESTRICTED_ROLES.has(u.role)) return c.json({ error: "Sem acesso" }, 403);
  return next();
});

// UX12 — Soft delete (lixeira) — port de routes.js 919-934.
// IMPORTANTE: registar ANTES de crudRoutes('/negocios'), senão o DELETE genérico
// do crud (hard delete) apanha o pedido primeiro e rebenta com violação de FK
// (fases, tarefas, fotos, frações referenciam o negócio).
app.delete("/negocios/:id", async (c: any) => {
  try {
    await ensureColumn("negocios", "deleted_at TIMESTAMPTZ");
    const hard = c.req.query("hard") === "1";
    if (hard) {
      const { rows } = await pool.query("DELETE FROM negocios WHERE id = $1 RETURNING id", [c.req.param("id")]);
      if (!rows.length) return c.json({ error: "Não encontrado" }, 404);
      return c.json({ ok: true, hard: true });
    }
    const { rows } = await pool.query(
      `UPDATE negocios SET deleted_at = NOW() WHERE id = $1 AND deleted_at IS NULL RETURNING id`,
      [c.req.param("id")],
    );
    if (!rows.length) return c.json({ error: "Não encontrado ou já apagado" }, 404);
    return c.json({ ok: true, soft_deleted: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Hooks dos negócios ligados — auto-criar fases conforme template (port de routes.js 904-916).
crudRoutes("/negocios", Negocios, {
  // A categoria do projeto vem do imóvel (auditoria D6)
  beforeUpdate: (id: string, body: any) => validarCategoriaNegocio((sql: string, p: unknown[]) => pool.query(sql, p), id, body),
  onCreate: async (item: any) => {
    if ((FASES_POR_CATEGORIA as any)[item.categoria]) {
      await criarFasesProjecto(item.id, item.categoria).catch((e) => console.error("[fases] auto-criar:", e.message));
    }
    if (item.categoria === "Wholesaling") {
      await recomputeLucroWholesaling(item.id).catch((e) => console.error("[wholesaling/recompute]", (e as Error).message));
    }
    if (item.categoria === "Consultoria/Assessoria") {
      await recomputeHonorarioConsultoria(item.id).catch((e) => console.error("[consultoria/honorario]", (e as Error).message));
    }
  },
  onUpdate: async (item: any, body: any) => {
    // Se categoria suporta template, criar fases (idempotente)
    if ((FASES_POR_CATEGORIA as any)[body.categoria]) {
      await criarFasesProjecto(item.id, body.categoria).catch((e) => console.error("[fases] auto-criar update:", e.message));
    }
    if (item.categoria === "Wholesaling" || body.categoria === "Wholesaling") {
      await recomputeLucroWholesaling(item.id).catch((e) => console.error("[wholesaling/recompute]", (e as Error).message));
    }
    if (item.categoria === "Consultoria/Assessoria" || body.categoria === "Consultoria/Assessoria") {
      await recomputeHonorarioConsultoria(item.id).catch((e) => console.error("[consultoria/honorario]", (e as Error).message));
    }
  },
});

// Recovery: criar fases para negócios cuja categoria tem template mas ficaram
// sem fases (ex: mudança de categoria que falhou pelo bug antigo do fracaoId).
app.post("/negocios/recover-fases", async (c: any) => {
  try {
    const categorias = Object.keys(FASES_POR_CATEGORIA);
    const { rows } = await pool.query(
      `SELECT n.id, n.movimento, n.categoria
         FROM negocios n
         LEFT JOIN projeto_fases f ON f.negocio_id = n.id
        WHERE n.categoria = ANY($1)
          AND n.deleted_at IS NULL
          AND f.id IS NULL`,
      [categorias],
    );
    const resultados: any[] = [];
    for (const n of rows) {
      try {
        await criarFasesProjecto(n.id, n.categoria);
        resultados.push({ id: n.id, movimento: n.movimento, categoria: n.categoria, ok: true });
      } catch (e) {
        resultados.push({ id: n.id, movimento: n.movimento, categoria: n.categoria, ok: false, error: (e as Error).message });
      }
    }
    return c.json({ total: rows.length, criados: resultados.filter((r) => r.ok).length, resultados });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Restaurar projecto da lixeira — port de routes.js 937-946
app.post("/negocios/:id/restaurar", async (c: any) => {
  try {
    await ensureColumn("negocios", "deleted_at TIMESTAMPTZ");
    const { rows } = await pool.query(
      `UPDATE negocios SET deleted_at = NULL WHERE id = $1 RETURNING *`,
      [c.req.param("id")],
    );
    if (!rows.length) return c.json({ error: "Não encontrado" }, 404);
    return c.json(rows[0]);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Lista lixeira — port de routes.js 949-956 (guard em "negocios-lixeira é um
// path irmão..." acima; reforçado ali com requireModule("crm.negocios") para
// também bloquear roles sem esse módulo, ex. operacoes).
app.get("/negocios-lixeira", async (c: any) => {
  try {
    await ensureColumn("negocios", "deleted_at TIMESTAMPTZ");
    const { rows } = await pool.query(
      `SELECT * FROM negocios WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC LIMIT 100`,
    );
    return c.json({ data: rows });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Confirmar pagamento de tranche — port de routes.js 959-994 ──
app.put("/negocios/:id/confirmar-pagamento", async (c: any) => {
  try {
    const { trancheIndex } = await c.req.json().catch(() => ({}));
    if (trancheIndex == null) return c.json({ error: "trancheIndex obrigatório" }, 400);

    const { rows } = await pool.query("SELECT * FROM negocios WHERE id = $1", [c.req.param("id")]);
    if (!rows.length) return c.json({ error: "Negócio não encontrado" }, 404);
    const neg = rows[0];

    let pags: any[] = [];
    try { pags = typeof neg.pagamentos_faseados === "string" ? JSON.parse(neg.pagamentos_faseados || "[]") : (neg.pagamentos_faseados || []); } catch { pags = []; }
    if (trancheIndex < 0 || trancheIndex >= pags.length) return c.json({ error: "Índice de tranche inválido" }, 400);

    pags[trancheIndex].recebido = true;

    const totalRecebido = pags.filter((p) => p.recebido).reduce((s, p) => s + (parseFloat(p.valor) || 0), 0);
    const todasRecebidas = pags.every((p) => p.recebido);
    const updates: Record<string, any> = {
      pagamentos_faseados: JSON.stringify(pags),
      lucro_real: Math.round(totalRecebido * 100) / 100,
    };
    if (todasRecebidas) {
      updates.pagamento_em_falta = 0;
    }

    const setClauses = Object.keys(updates).map((k, i) => `${k} = $${i + 2}`).join(", ");
    const values = Object.values(updates);
    await pool.query(`UPDATE negocios SET ${setClauses}, updated_at = NOW() WHERE id = $1`, [c.req.param("id"), ...values]);
    if (todasRecebidas && neg.categoria === "Wholesaling") await concluirRecebimentoFee(pool, neg.id);

    return c.json({ ok: true, todasRecebidas, pagamentos: pags });
  } catch (e) {
    console.error("[confirmar-pagamento]", (e as Error).message);
    return c.json({ error: (e as Error).message }, 500);
  }
});

// "/despesas" nunca teve guard nenhum (nem "crm.despesas" existia em
// ROLE_MODULES) — qualquer utilizador autenticado, incluindo parceiro,
// investidor e operacoes, conseguia ler/criar/editar/apagar TODAS as despesas
// da empresa. Cobre também upload/remoção de documentos de despesa abaixo.
app.use("/despesas", requireModule("crm.despesas"));
app.use("/despesas/*", requireModule("crm.despesas"));
// Nome único: um lançamento de subscrição tem sempre o nome da subscrição
// (Despesas › Todas e Despesas › Subscrições mostram o mesmo). Renomear a
// subscrição propaga para os lançamentos.
async function nomeDaSubscricao(id: string, body: any) {
  if (body.movimento === undefined) return;
  const { rows } = await pool.query("SELECT t.movimento FROM despesas l JOIN despesas t ON t.id = l.subscricao_id WHERE l.id = $1", [id]);
  if (rows[0]) body.movimento = rows[0].movimento;
}
async function propagarNomeSubscricao(item: any, body: any) {
  if (body.movimento === undefined || !["Mensalmente", "Anual"].includes(item.timing)) return;
  await pool.query("UPDATE despesas SET movimento = $1, updated_at = NOW() WHERE subscricao_id = $2 AND movimento IS DISTINCT FROM $1", [item.movimento, item.id]);
}
// Despesa de projecto criada/editada/apagada em Financeiro › Despesas: o custo
// real das fases desse projecto tem de acompanhar (igual a /projetos/.../despesas).
async function recalcularFasesProjecto(negocioId: string | null | undefined) {
  if (!negocioId) return;
  await pool.query(
    `UPDATE projeto_fases f SET custo_real = (SELECT COALESCE(SUM(custo_mensal), 0) FROM despesas WHERE fase_id = f.id), updated_at = NOW() WHERE f.negocio_id = $1`,
    [negocioId]);
}
crudRoutes("/despesas", Despesas, {
  // Anexos só via /despesas/:id/upload. Um PUT do formulário trazia a cópia
  // antiga de `documentos` e apagava o que acabara de ser anexado.
  beforeUpdate: async (id: string, body: any) => {
    delete body.documentos;
    await nomeDaSubscricao(id, body);
    if (body.negocio_id) {
      if (!body.rubrica_analise) return { error: "Rubrica da Análise Financeira obrigatória" };
      const erro = validarRubricaDespesa(body.rubrica_analise, body.justificacao);
      if (erro) return { error: erro };
    }
    // Mudou de projecto: recalcular também o projecto anterior.
    const { rows } = await pool.query("SELECT negocio_id FROM despesas WHERE id = $1", [id]);
    if (rows[0]?.negocio_id && rows[0].negocio_id !== body.negocio_id) await recalcularFasesProjecto(rows[0].negocio_id);
    return null;
  },
  onCreate: async (item: any) => { await recalcularFasesProjecto(item.negocio_id); },
  onUpdate: async (item: any, body: any) => { await propagarNomeSubscricao(item, body); await recalcularFasesProjecto(item.negocio_id); },
  beforeDelete: async (id: string) => (await pool.query("SELECT negocio_id FROM despesas WHERE id = $1", [id])).rows[0]?.negocio_id ?? null,
  onDelete: async (_id: string, negocioId?: string | null) => { await recalcularFasesProjecto(negocioId); },
});

// ── Capital dos sócios: entradas de financiamento (fora do P&L) ──
// Aparecem também como entradas na Conta Corrente (dashboard/financeiro/conta-corrente).
const SOCIOS_CAPITAL = ["Alexandre Mendes", "João Abreu"];
const TIPOS_CAPITAL = ["Suprimento", "Prestação suplementar", "Aumento de capital"];
function validarCapital(b: any, parcial = false): string | null {
  if (!parcial || b.socio !== undefined) if (!SOCIOS_CAPITAL.includes(b.socio)) return "Sócio inválido";
  if (!parcial || b.tipo !== undefined) if (!TIPOS_CAPITAL.includes(b.tipo)) return "Tipo inválido";
  if (!parcial || b.valor !== undefined) if (!(Number(b.valor) > 0)) return "Valor tem de ser maior que zero";
  if (!parcial || b.data !== undefined) if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.data || ""))) return "Data inválida";
  return null;
}
app.use("/capital", requireModule("crm.despesas"));
app.use("/capital/*", requireModule("crm.despesas"));
app.get("/capital", async (c: any) => {
  try {
    const { rows } = await pool.query("SELECT * FROM entradas_capital ORDER BY data DESC, created_at DESC");
    return c.json({ data: rows, socios: SOCIOS_CAPITAL, tipos: TIPOS_CAPITAL });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});
app.post("/capital", async (c: any) => {
  try {
    const b = await c.req.json().catch(() => ({}));
    const err = validarCapital(b); if (err) return c.json({ error: err }, 400);
    const { rows } = await pool.query(
      `INSERT INTO entradas_capital (socio, data, valor, tipo, notas) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [b.socio, b.data, Number(b.valor), b.tipo, b.notas || null]);
    return c.json(rows[0], 201);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});
app.put("/capital/:id", async (c: any) => {
  try {
    const b = await c.req.json().catch(() => ({}));
    const err = validarCapital(b, true); if (err) return c.json({ error: err }, 400);
    const campos = ["socio", "data", "valor", "tipo", "notas"].filter((k) => b[k] !== undefined);
    if (!campos.length) return c.json({ error: "Nada para actualizar" }, 400);
    const sets = campos.map((k, i) => `${k} = $${i + 1}`).join(", ");
    const { rows } = await pool.query(
      `UPDATE entradas_capital SET ${sets}, updated_at = NOW() WHERE id = $${campos.length + 1} RETURNING *`,
      [...campos.map((k) => (k === "valor" ? Number(b[k]) : b[k])), c.req.param("id")]);
    if (!rows[0]) return c.json({ error: "Não encontrado" }, 404);
    return c.json(rows[0]);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});
app.delete("/capital/:id", async (c: any) => {
  try {
    const { rowCount } = await pool.query("DELETE FROM entradas_capital WHERE id = $1", [c.req.param("id")]);
    if (!rowCount) return c.json({ error: "Não encontrado" }, 404);
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});
app.post("/capital/:id/upload", async (c: any) => {
  const id = c.req.param("id");
  try {
    const _rl = await checkUploadLimit(c); if (_rl) return _rl;
    const form = await c.req.formData();
    const fRaw = form.get("file");
    const file = fRaw instanceof File ? fRaw : null;
    if (!file) return c.json({ error: "Ficheiro inválido (PDF, JPG, PNG até 10MB)" }, 400);
    assertSafeUpload(file, 10 * 1024 * 1024);
    const { rows } = await pool.query("SELECT documentos FROM entradas_capital WHERE id = $1", [id]);
    if (!rows[0]) return c.json({ error: "Não encontrado" }, 404);
    const safeName = file.name.normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-zA-Z0-9._-]/g, "_").replace(/_+/g, "_");
    const path = await uploadPublic("despesas", `capital/${id}/${crypto.randomUUID()}_${safeName}`,
      new Uint8Array(await file.arrayBuffer()), file.type || "application/octet-stream");
    const docs = rows[0].documentos ? JSON.parse(rows[0].documentos) : [];
    docs.push({ id: crypto.randomUUID(), name: file.name, path, type: file.type, size: file.size, uploaded_at: new Date().toISOString() });
    await pool.query("UPDATE entradas_capital SET documentos = $1, updated_at = NOW() WHERE id = $2", [JSON.stringify(docs), id]);
    return c.json({ ok: true, documentos: docs });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});
app.delete("/capital/:id/upload/:docId", async (c: any) => {
  try {
    const { rows } = await pool.query("SELECT documentos FROM entradas_capital WHERE id = $1", [c.req.param("id")]);
    if (!rows[0]) return c.json({ error: "Não encontrado" }, 404);
    const docs = (rows[0].documentos ? JSON.parse(rows[0].documentos) : []).filter((d: any) => d.id !== c.req.param("docId"));
    await pool.query("UPDATE entradas_capital SET documentos = $1, updated_at = NOW() WHERE id = $2", [JSON.stringify(docs), c.req.param("id")]);
    return c.json({ ok: true, documentos: docs });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Câmbio BCE para EUR (formulário de despesa em moeda estrangeira) ──
app.get("/despesas-cambio", async (c: any) => {
  try {
    const moeda = String(c.req.query("moeda") || "EUR").toUpperCase();
    if (!MOEDAS.includes(moeda)) return c.json({ error: "Moeda não suportada" }, 400);
    return c.json(await cambioParaEUR(moeda, c.req.query("data") || null));
  } catch (e) { return c.json({ error: (e as Error).message }, 502); }
});

// ── Rascunho criado a partir de uma fatura → anexar a um pagamento existente ──
// Passa os anexos (com a leitura) para a despesa destino, preenche-lhe os campos
// vazios a partir da leitura e apaga o rascunho.
app.post("/despesas/:id/mover-anexos", async (c: any) => {
  try {
    const { destino } = await c.req.json().catch(() => ({}));
    const origem = await Despesas.getById(c.req.param("id"));
    const alvo = destino ? await Despesas.getById(String(destino)) : null;
    if (!origem || !alvo) return c.json({ error: "Despesa não encontrada" }, 404);
    if (!origem.por_rever) return c.json({ error: "Só um rascunho criado a partir de fatura pode ser movido" }, 400);
    const docs = documentosDe(origem);
    const leitura = docs.find((x: any) => x.leitura)?.leitura;
    const campos: any = leitura ? camposDaDespesa(leitura, alvo) : {};
    const todos = [...documentosDe(alvo), ...docs];
    const sets = ["documentos = $1", ...Object.keys(campos).map((k, i) => `${k} = $${i + 2}`), "updated_at = NOW()"];
    await pool.query(`UPDATE despesas SET ${sets.join(", ")} WHERE id = $${Object.keys(campos).length + 2}`,
      [JSON.stringify(todos), ...Object.values(campos), alvo.id]);
    await pool.query("DELETE FROM despesas WHERE id = $1", [origem.id]);
    // Pedidos de leitura ainda em fila passam a apontar para o destino.
    await pool.query(
      `UPDATE ia_fila SET contexto = jsonb_set(contexto, '{despesa_id}', to_jsonb($2::text)), ref_id = replace(ref_id, $1, $2)
        WHERE tipo = 'fatura_despesa' AND contexto->>'despesa_id' = $1 AND estado IN ('aguarda', 'a_processar')`,
      [origem.id, alvo.id]);
    return c.json({ ok: true, despesa_id: alvo.id, preenchidos: nomesDaDespesa(campos) });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Subscrições: criar o lançamento de um mês a partir do modelo ──
app.post("/despesas/:id/lancamento", async (c: any) => {
  try {
    const { mes } = await c.req.json().catch(() => ({}));
    if (!/^\d{4}-\d{2}$/.test(String(mes || ""))) return c.json({ error: "Mês inválido" }, 400);
    const tpl = await Despesas.getById(c.req.param("id"));
    if (!tpl || !["Mensalmente", "Anual"].includes(tpl.timing)) return c.json({ error: "Subscrição não encontrada" }, 404);
    const dia = Math.min(Number(String(tpl.data || "").slice(8, 10)) || 1, new Date(Date.UTC(+mes.slice(0, 4), +mes.slice(5, 7), 0)).getUTCDate());
    const dataLanc = `${mes}-${String(dia).padStart(2, "0")}`;
    // Subscrição em moeda estrangeira: valor na moeda convertido ao câmbio do dia do pagamento.
    const m = tpl.moeda && tpl.moeda !== "EUR" && Number(tpl.valor_moeda) > 0
      ? await camposMoeda(tpl.moeda, Number(tpl.valor_moeda), dataLanc)
      : { moeda: "EUR", valor_moeda: null, cambio: null, cambio_data: null, custo_mensal: tpl.timing === "Anual" ? Number(tpl.custo_anual) || 0 : Number(tpl.custo_mensal) || 0 };
    const { rows } = await pool.query(
      `INSERT INTO despesas (id, movimento, categoria, data, custo_mensal, custo_anual, timing, notas, subscricao_id, meses_referencia, regiao, rateio, moeda, valor_moeda, cambio, cambio_data, fornecedor, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,0,'Registado',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,NOW(),NOW())
       ON CONFLICT (id) DO NOTHING RETURNING *`,
      [`auto-${tpl.id}-${mes}`, tpl.movimento, tpl.categoria, dataLanc, m.custo_mensal,
       tpl.timing === "Anual" ? "Subscrição anual" : "Subscrição mensal", tpl.id, JSON.stringify([mes]), tpl.regiao, tpl.rateio,
       m.moeda, m.valor_moeda, m.cambio, m.cambio_data, tpl.fornecedor || null]);
    if (!rows[0]) return c.json({ error: "Esse mês já tem lançamento" }, 409);
    return c.json(rows[0], 201);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Contagem rapida de tarefas atrasadas — port de routes.js 1003-1012
// IMPORTANTE: registar ANTES de crudRoutes('/tarefas') senao /tarefas/:id apanha "count-atrasadas".
let _countAtrasadasCache = { exp: 0, n: 0 };
app.get("/tarefas/count-atrasadas", async (c: any) => {
  try {
    const now = Date.now();
    if (now < _countAtrasadasCache.exp) return c.json({ atrasadas: _countAtrasadasCache.n });
    // «Atrasada» é calculada pelo prazo (auditoria D11)
    const { rows: abertas } = await pool.query(`SELECT status, inicio, data_limite, arquivada FROM tarefas WHERE status NOT IN ('Concluída', 'Não compareceu') AND COALESCE(arquivada, false) = false AND COALESCE(por_aprovar, false) = false`);
    const rows = [{ n: abertas.filter((t: any) => tarefaAtrasada(t)).length }];
    const n = rows[0]?.n ?? 0;
    _countAtrasadasCache = { exp: now + 30_000, n };
    return c.json({ atrasadas: n });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

crudRoutes("/tarefas", Tarefas);

// "consultor-interacoes" e "investidor-interacoes" não vivem sob /consultores
// ou /investidores, por isso os guards montados nesses prefixos nunca os
// cobriam — qualquer utilizador autenticado, independentemente do role,
// conseguia ler/escrever o histórico de interações com consultores/investidores.
app.use("/consultor-interacoes", requireModule("crm.consultores"));
app.use("/consultor-interacoes/*", requireModule("crm.consultores"));
crudRoutes("/consultor-interacoes", ConsultorInteracoes);
app.use("/investidor-interacoes", requireModule("crm.investidores"));
app.use("/investidor-interacoes/*", requireModule("crm.investidores"));
crudRoutes("/investidor-interacoes", InvestidorInteracoes);
app.use("/empreiteiros", requireModule("crm.empreiteiros"));
app.use("/empreiteiros/*", requireModule("crm.empreiteiros"));
crudRoutes("/empreiteiros", Empreiteiros);
// Parceiros: prestadores de serviços aos projetos (migração 0076).
app.use("/parceiros", requireModule("crm.parceiros"));
app.use("/parceiros/*", requireModule("crm.parceiros"));
crudRoutes("/parceiros", Parceiros);

// ── Visitas — CRUD com sync de imoveis.data_visita — port de routes.js 1021-1060 ──
app.get("/visitas", async (c: any) => {
  try {
    const items = await getVisitasEnriquecidas({ imovelId: c.req.query("imovel_id") });
    return c.json(items);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/imoveis/:id/visitas", async (c: any) => {
  try {
    const items = await getVisitasEnriquecidas({ imovelId: c.req.param("id") });
    return c.json(items);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/visitas", async (c: any) => {
  try {
    const item: any = await Visitas.create(await c.req.json().catch(() => ({})));
    await syncDataVisitaDerivada(item.imovel_id);
    await sincronizarTarefaVisita(item, { user: await resolveCrmUser(c) }).catch((e: any) => console.error("[visitas] tarefa:", e.message));
    return c.json(item, 201);
  } catch (e) { return c.json({ error: (e as Error).message }, 400); }
});

app.put("/visitas/:id", async (c: any) => {
  try {
    await ensureColumn("visitas", "ficha JSONB");
    const item = await Visitas.update(c.req.param("id"), await c.req.json().catch(() => ({})));
    if (!item) return c.json({ error: "Não encontrado" }, 404);
    await syncDataVisitaDerivada(item.imovel_id);
    await sincronizarTarefaVisita(item, { user: await resolveCrmUser(c) }).catch((e: any) => console.error("[visitas] tarefa:", e.message));
    return c.json(item);
  } catch (e) { return c.json({ error: (e as Error).message }, 400); }
});

app.delete("/visitas/:id", async (c: any) => {
  try {
    const existing = await Visitas.getById(c.req.param("id"));
    if (!existing) return c.json({ error: "Não encontrado" }, 404);
    await Visitas.delete(c.req.param("id"));
    await syncDataVisitaDerivada(existing.imovel_id);
    await sincronizarTarefaVisita(existing, { apagada: true }).catch((e: any) => console.error("[visitas] tarefa:", e.message));
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Interaccoes por consultor — port de routes.js 1142-1152 ──
// ── Documentos do consultor (apresentações, propostas…), ligáveis a uma tarefa da Agenda — port de routes.js ──
// Tabela da migração 0074 — as migrações não são auto-aplicadas em produção.
let _consDocsEnsured = false;
async function ensureConsultorDocumentos() {
  if (_consDocsEnsured) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS consultor_documentos (
      id TEXT PRIMARY KEY,
      consultor_id TEXT NOT NULL,
      tarefa_id TEXT,
      titulo TEXT NOT NULL,
      ficheiro_nome TEXT NOT NULL,
      ficheiro_path TEXT NOT NULL,
      mime TEXT,
      tamanho INTEGER,
      created_at TEXT DEFAULT (NOW()::TEXT)
    );
    CREATE INDEX IF NOT EXISTS idx_cons_docs_consultor ON consultor_documentos(consultor_id);
    CREATE INDEX IF NOT EXISTS idx_cons_docs_tarefa ON consultor_documentos(tarefa_id);
  `);
  _consDocsEnsured = true;
}
const CONS_DOCS_BUCKET = "Relatorios";
const CONS_DOCS_EXT = new Set([".pdf", ".ppt", ".pptx", ".doc", ".docx", ".xls", ".xlsx"]);
const DOC_CONSULTOR_SELECT = `SELECT d.id, d.consultor_id, d.tarefa_id, d.titulo, d.ficheiro_nome, d.mime, d.tamanho, d.created_at,
  t.tarefa AS tarefa_nome, COALESCE(t.inicio, t.data_limite) AS tarefa_quando, c.nome AS consultor_nome
  FROM consultor_documentos d LEFT JOIN tarefas t ON t.id = d.tarefa_id LEFT JOIN consultores c ON c.id = d.consultor_id`;

// Documentos associados a uma tarefa (para o modal da Agenda).
app.get("/consultores/documentos-tarefa/:tarefaId", async (c: any) => {
  try {
    await ensureConsultorDocumentos();
    const { rows } = await pool.query(`${DOC_CONSULTOR_SELECT} WHERE d.tarefa_id = $1 ORDER BY d.created_at DESC`, [c.req.param("tarefaId")]);
    return c.json(rows);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/consultores/:id/documentos", async (c: any) => {
  try {
    await ensureConsultorDocumentos();
    const { rows } = await pool.query(`${DOC_CONSULTOR_SELECT} WHERE d.consultor_id = $1 ORDER BY d.created_at DESC`, [c.req.param("id")]);
    return c.json(rows);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/consultores/:id/documentos", async (c: any) => {
  try {
    const _rl = await checkUploadLimit(c); if (_rl) return _rl;
    await ensureConsultorDocumentos();
    if (!supabase) return c.json({ error: "Storage indisponível" }, 503);
    const form = await c.req.formData();
    const txt = (k: string) => { const v = form.get(k); return typeof v === "string" ? v.trim() : ""; };
    const file = form.get("ficheiro");
    if (!(file instanceof File)) return c.json({ error: "Anexe um ficheiro PDF, PowerPoint, Word ou Excel" }, 400);
    assertSafeUpload(file, 15 * 1024 * 1024, CONS_DOCS_EXT);
    const { rows: [cons] } = await pool.query("SELECT id FROM consultores WHERE id = $1", [c.req.param("id")]);
    if (!cons) return c.json({ error: "Consultor não encontrado" }, 404);
    const id = crypto.randomUUID();
    const nome = (file.name.split(/[\\/]/).pop() || "documento").replace(/[^a-zA-Z0-9À-ú._ -]/g, "_");
    const ficheiroPath = `consultores-docs/${cons.id}/${id}/${nome.normalize("NFD").replace(/[^\x20-\x7E]/g, "")}`;
    await uploadPrivate(CONS_DOCS_BUCKET, ficheiroPath, new Uint8Array(await file.arrayBuffer()), file.type || "application/octet-stream");
    await pool.query(
      `INSERT INTO consultor_documentos (id, consultor_id, tarefa_id, titulo, ficheiro_nome, ficheiro_path, mime, tamanho)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
      [id, cons.id, txt("tarefa_id") || null, txt("titulo") || nome, nome, ficheiroPath, file.type || null, file.size],
    );
    const { rows: [doc] } = await pool.query(`${DOC_CONSULTOR_SELECT} WHERE d.id = $1`, [id]);
    return c.json(doc);
  } catch (e) { console.error("[consultor-documentos] criar", (e as Error).message); return c.json({ error: (e as Error).message }, 500); }
});

// Associar (ou desassociar) o documento a uma tarefa da Agenda.
app.patch("/consultores/:id/documentos/:docId", async (c: any) => {
  try {
    await ensureConsultorDocumentos();
    const body = await c.req.json().catch(() => ({}));
    await pool.query("UPDATE consultor_documentos SET tarefa_id = $1 WHERE id = $2 AND consultor_id = $3", [body?.tarefa_id || null, c.req.param("docId"), c.req.param("id")]);
    const { rows: [doc] } = await pool.query(`${DOC_CONSULTOR_SELECT} WHERE d.id = $1 AND d.consultor_id = $2`, [c.req.param("docId"), c.req.param("id")]);
    if (!doc) return c.json({ error: "Documento não encontrado" }, 404);
    return c.json(doc);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/consultores/:id/documentos/:docId/ficheiro", async (c: any) => {
  try {
    await ensureConsultorDocumentos();
    const { rows: [d] } = await pool.query("SELECT * FROM consultor_documentos WHERE id = $1 AND consultor_id = $2", [c.req.param("docId"), c.req.param("id")]);
    if (!d) return c.json({ error: "Documento não encontrado" }, 404);
    if (!supabase) return c.json({ error: "Storage indisponível" }, 503);
    const { data: blob, error: dlErr } = await supabase.storage.from(CONS_DOCS_BUCKET).download(d.ficheiro_path);
    if (dlErr || !blob) return c.json({ error: "Ficheiro não encontrado no Storage" }, 404);
    return c.body(new Uint8Array(await blob.arrayBuffer()), 200, {
      "Content-Type": d.mime || "application/octet-stream",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(d.ficheiro_nome)}`,
    });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.delete("/consultores/:id/documentos/:docId", async (c: any) => {
  try {
    await ensureConsultorDocumentos();
    const { rows: [d] } = await pool.query("SELECT ficheiro_path FROM consultor_documentos WHERE id = $1 AND consultor_id = $2", [c.req.param("docId"), c.req.param("id")]);
    if (!d) return c.json({ error: "Documento não encontrado" }, 404);
    await removeFromStorage(CONS_DOCS_BUCKET, d.ficheiro_path);
    await pool.query("DELETE FROM consultor_documentos WHERE id = $1", [c.req.param("docId")]);
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Documentação da empresa (Administração › Documentos, só admin) — port de routes.js ──
// Linhas criadas à mão (com ou sem ficheiro); ficheiro no bucket privado
// "Empresa" + espelho no Drive em "Documentação Empresa/<categoria>".
// Tabela da migração 0096 — as migrações não são auto-aplicadas em produção.
let _docsEmpresaEnsured = false;
async function ensureDocumentosEmpresa() {
  if (_docsEmpresaEnsured) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS documentos_empresa (
      id TEXT PRIMARY KEY, categoria TEXT NOT NULL, nome TEXT NOT NULL, entidade TEXT, codigo_acesso TEXT,
      data_emissao TEXT, data_validade TEXT, notas TEXT, ficheiro_nome TEXT, ficheiro_path TEXT, mime TEXT,
      tamanho INTEGER, drive_file_id TEXT, created_at TEXT DEFAULT (NOW()::TEXT), updated_at TEXT DEFAULT (NOW()::TEXT)
    );
    CREATE INDEX IF NOT EXISTS idx_docs_empresa_categoria ON documentos_empresa(categoria);
    CREATE INDEX IF NOT EXISTS idx_docs_empresa_validade ON documentos_empresa(data_validade);
  `);
  _docsEmpresaEnsured = true;
}
const DOCS_EMPRESA_BUCKET = "Empresa";
const DOCS_EMPRESA_CAMPOS = ["categoria", "nome", "entidade", "codigo_acesso", "data_emissao", "data_validade", "notas"];
const DOCS_EMPRESA_SELECT = `SELECT id, categoria, nome, entidade, codigo_acesso, data_emissao, data_validade, notas,
  ficheiro_nome, mime, tamanho, drive_file_id, created_at, updated_at FROM documentos_empresa`;

// Só administradores (documentação societária e fiscal da empresa).
async function requireAdminDocsEmpresa(c: any, next: any) {
  const u = await resolveCrmUser(c);
  if (!u) return CRM_AUTH_CONFIGURED ? c.json({ error: "Não autenticado" }, 401) : next();
  if (!u.ativo) return c.json({ error: "Conta inactiva" }, 403);
  if (u.role !== "admin") return c.json({ error: "Só administradores" }, 403);
  return next();
}
app.use("/empresa-documentos", requireAdminDocsEmpresa);
app.use("/empresa-documentos/*", requireAdminDocsEmpresa);

function camposDocEmpresa(body: Record<string, any>) {
  const out: Record<string, any> = {};
  for (const k of DOCS_EMPRESA_CAMPOS) {
    if (body[k] === undefined) continue;
    const v = typeof body[k] === "string" ? body[k].trim() : body[k];
    out[k] = v === "" ? null : v;
  }
  if ("categoria" in out && !CATEGORIAS_DOCUMENTOS_EMPRESA.includes(out.categoria)) out.categoria = "Outros";
  for (const k of ["data_emissao", "data_validade"]) {
    if (out[k] && !/^\d{4}-\d{2}-\d{2}$/.test(out[k])) throw Object.assign(new Error(`Data inválida em ${k}`), { status: 400 });
  }
  return out;
}
function formParaObjecto(form: FormData) {
  const o: Record<string, any> = {};
  for (const k of DOCS_EMPRESA_CAMPOS) { const v = form.get(k); if (typeof v === "string") o[k] = v; }
  return o;
}
async function anexarFicheiroDocEmpresa(doc: any, file: File) {
  assertSafeUpload(file, 15 * 1024 * 1024, OFFICE_ALLOWED_EXT);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mime = file.type || "application/octet-stream";
  const safe = file.name.normalize("NFD").replace(/[^\w.\- ]+/g, "_");
  const storagePath = `${doc.id}/${crypto.randomUUID()}_${safe}`;
  await uploadPrivate(DOCS_EMPRESA_BUCKET, storagePath, bytes, mime);
  await pool.query(
    `UPDATE documentos_empresa SET ficheiro_nome = $1, ficheiro_path = $2, mime = $3, tamanho = $4, drive_file_id = NULL, updated_at = $5 WHERE id = $6`,
    [file.name, storagePath, file.type || null, file.size, new Date().toISOString(), doc.id],
  );
  // Substituição: o ficheiro antigo sai do Storage e o espelho antigo vai para "Elementos apagados do CRM".
  if (doc.ficheiro_path) await removeFromStorage(DOCS_EMPRESA_BUCKET, doc.ficheiro_path);
  if (doc.drive_file_id) moverParaElementosApagados(doc.drive_file_id).catch(() => {});
  if (driveConfigured()) {
    uploadDocumentoEmpresa(doc.categoria, bytes, file.name, mime)
      .then((fileId: string | null) => {
        if (fileId) { pool.query("UPDATE documentos_empresa SET drive_file_id = $1 WHERE id = $2 AND ficheiro_path = $3", [fileId, doc.id, storagePath]).catch(() => {}); return; }
        alertarFalhaUploadDrive("documentação da empresa", file.name);
      })
      .catch((e: any) => { console.error("[drive] espelho documento empresa:", e.message); alertarFalhaUploadDrive("documentação da empresa", file.name); });
  }
}
const erroStatus = (e: any) => (e?.status === 400 ? 400 : 500);

app.get("/empresa-documentos", async (c: any) => {
  try {
    await ensureDocumentosEmpresa();
    const { rows } = await pool.query(`${DOCS_EMPRESA_SELECT} ORDER BY categoria, nome`);
    return c.json(rows);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/empresa-documentos", async (c: any) => {
  try {
    const _rl = await checkUploadLimit(c); if (_rl) return _rl;
    await ensureDocumentosEmpresa();
    const form = await c.req.formData();
    const cp = camposDocEmpresa(formParaObjecto(form));
    if (!cp.nome) return c.json({ error: "O nome do documento é obrigatório" }, 400);
    const fRaw = form.get("ficheiro");
    const file = fRaw instanceof File && fRaw.size > 0 ? fRaw : null;
    if (file) assertSafeUpload(file, 15 * 1024 * 1024, OFFICE_ALLOWED_EXT);
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const categoria = cp.categoria || "Outros";
    await pool.query(
      `INSERT INTO documentos_empresa (id, categoria, nome, entidade, codigo_acesso, data_emissao, data_validade, notas, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $9)`,
      [id, categoria, cp.nome, cp.entidade ?? null, cp.codigo_acesso ?? null, cp.data_emissao ?? null, cp.data_validade ?? null, cp.notas ?? null, now],
    );
    if (file) await anexarFicheiroDocEmpresa({ id, categoria }, file);
    const { rows: [doc] } = await pool.query(`${DOCS_EMPRESA_SELECT} WHERE id = $1`, [id]);
    return c.json(doc, 201);
  } catch (e) { return c.json({ error: (e as Error).message }, erroStatus(e)); }
});

app.put("/empresa-documentos/:id", async (c: any) => {
  try {
    await ensureDocumentosEmpresa();
    const cp = camposDocEmpresa(await c.req.json().catch(() => ({})));
    if ("nome" in cp && !cp.nome) return c.json({ error: "O nome do documento é obrigatório" }, 400);
    const keys = Object.keys(cp);
    if (keys.length) {
      const sets = keys.map((k, i) => `${k} = $${i + 1}`).join(", ");
      const { rowCount } = await pool.query(
        `UPDATE documentos_empresa SET ${sets}, updated_at = $${keys.length + 1} WHERE id = $${keys.length + 2}`,
        [...keys.map((k) => cp[k]), new Date().toISOString(), c.req.param("id")],
      );
      if (!rowCount) return c.json({ error: "Documento não encontrado" }, 404);
    }
    const { rows: [doc] } = await pool.query(`${DOCS_EMPRESA_SELECT} WHERE id = $1`, [c.req.param("id")]);
    if (!doc) return c.json({ error: "Documento não encontrado" }, 404);
    return c.json(doc);
  } catch (e) { return c.json({ error: (e as Error).message }, erroStatus(e)); }
});

app.post("/empresa-documentos/:id/ficheiro", async (c: any) => {
  try {
    const _rl = await checkUploadLimit(c); if (_rl) return _rl;
    await ensureDocumentosEmpresa();
    const form = await c.req.formData();
    const fRaw = form.get("ficheiro");
    if (!(fRaw instanceof File) || fRaw.size === 0) return c.json({ error: "Anexe um PDF, imagem ou documento Office (máx. 15MB)" }, 400);
    const { rows: [atual] } = await pool.query("SELECT id, categoria, ficheiro_path, drive_file_id FROM documentos_empresa WHERE id = $1", [c.req.param("id")]);
    if (!atual) return c.json({ error: "Documento não encontrado" }, 404);
    await anexarFicheiroDocEmpresa(atual, fRaw);
    const { rows: [doc] } = await pool.query(`${DOCS_EMPRESA_SELECT} WHERE id = $1`, [c.req.param("id")]);
    return c.json(doc);
  } catch (e) { return c.json({ error: (e as Error).message }, erroStatus(e)); }
});

app.get("/empresa-documentos/:id/ficheiro", async (c: any) => {
  try {
    await ensureDocumentosEmpresa();
    const { rows: [d] } = await pool.query("SELECT ficheiro_nome, ficheiro_path, mime FROM documentos_empresa WHERE id = $1", [c.req.param("id")]);
    if (!d) return c.json({ error: "Documento não encontrado" }, 404);
    if (!d.ficheiro_path) return c.json({ error: "Este documento ainda não tem ficheiro anexado" }, 404);
    if (!supabase) return c.json({ error: "Storage indisponível" }, 503);
    const { data: blob, error } = await supabase.storage.from(DOCS_EMPRESA_BUCKET).download(d.ficheiro_path);
    if (error || !blob) return c.json({ error: "Ficheiro não encontrado no Storage" }, 404);
    return c.body(new Uint8Array(await blob.arrayBuffer()), 200, {
      "Content-Type": d.mime || "application/octet-stream",
      "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(d.ficheiro_nome || "documento")}`,
    });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.delete("/empresa-documentos/:id", async (c: any) => {
  try {
    await ensureDocumentosEmpresa();
    const { rows: [d] } = await pool.query("SELECT ficheiro_path, drive_file_id FROM documentos_empresa WHERE id = $1", [c.req.param("id")]);
    if (!d) return c.json({ error: "Documento não encontrado" }, 404);
    await pool.query("DELETE FROM documentos_empresa WHERE id = $1", [c.req.param("id")]);
    if (d.ficheiro_path) await removeFromStorage(DOCS_EMPRESA_BUCKET, d.ficheiro_path);
    if (d.drive_file_id) moverParaElementosApagados(d.drive_file_id).catch(() => {});
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Marca Pessoal (Marketing › Marca Pessoal, só admin) — port de routes.js ──
// O conteúdo base das publicações vive no frontend (src/constants/marcaPessoal.js).
// Esta tabela guarda só o que muda na app e publicações novas. Apagar a linha de
// uma publicação base repõe o original. Tabela da migração 0098.
let _marcaPessoalEnsured = false;
async function ensureMarcaPessoal() {
  if (_marcaPessoalEnsured) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS marca_pessoal_posts (
      id TEXT PRIMARY KEY, mes INTEGER, semana INTEGER, ordem INTEGER, tipo TEXT, pilar TEXT, tema TEXT,
      objetivo TEXT, formato TEXT, canal TEXT, guiao TEXT, linkedin TEXT, instagram TEXT, data_prevista TEXT,
      estado TEXT, link_publicacao TEXT, data_publicacao TEXT, notas TEXT, arquivado BOOLEAN,
      created_at TEXT DEFAULT (NOW()::TEXT), updated_at TEXT DEFAULT (NOW()::TEXT)
    );
  `);
  _marcaPessoalEnsured = true;
}
app.use("/marca-pessoal/*", requireAdminDocsEmpresa);

const MP_ESTADOS_VALIDOS = ["Por produzir", "Em produção", "Pronto", "Agendado", "Publicado"];
const MP_CAMPOS_TEXTO = ["tipo", "pilar", "tema", "objetivo", "formato", "canal", "guiao", "linkedin", "instagram", "estado", "link_publicacao", "notas"];
const MP_CAMPOS_INT = ["mes", "semana", "ordem"];
const MP_CAMPOS_DATA = ["data_prevista", "data_publicacao"];
function erro400(msg: string) { return Object.assign(new Error(msg), { status: 400 }); }
function camposMarcaPessoal(body: Record<string, any>) {
  const out: Record<string, any> = {};
  for (const k of MP_CAMPOS_TEXTO) {
    if (body[k] === undefined) continue;
    const v = typeof body[k] === "string" ? body[k].trim() : body[k];
    out[k] = v === "" || v === null ? null : String(v).slice(0, 20000);
  }
  for (const k of MP_CAMPOS_INT) {
    if (body[k] === undefined) continue;
    const n = body[k] === "" || body[k] === null ? null : Number(body[k]);
    if (n !== null && (!Number.isInteger(n) || n < 1 || n > 12)) throw erro400(`Valor inválido em ${k}`);
    out[k] = n;
  }
  for (const k of MP_CAMPOS_DATA) {
    if (body[k] === undefined) continue;
    const v = body[k] || null;
    if (v && !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw erro400(`Data inválida em ${k}`);
    out[k] = v;
  }
  if (body.arquivado !== undefined) out.arquivado = !!body.arquivado;
  if (out.estado && !MP_ESTADOS_VALIDOS.includes(out.estado)) throw erro400("Estado inválido");
  if (out.tipo && !["Literacia", "Prova"].includes(out.tipo)) throw erro400("Tipo inválido");
  if (out.link_publicacao && !/^https?:\/\//i.test(out.link_publicacao)) throw erro400("O link tem de começar por http:// ou https://");
  return out;
}
async function gravarMarcaPessoal(id: string, campos: Record<string, any>) {
  const cols = Object.keys(campos);
  const vals = [id, ...cols.map((k) => campos[k]), new Date().toISOString()];
  const sets = [...cols.map((k) => `${k} = EXCLUDED.${k}`), "updated_at = EXCLUDED.updated_at"];
  const { rows: [row] } = await pool.query(
    `INSERT INTO marca_pessoal_posts (id, ${cols.map((k) => k + ", ").join("")}updated_at)
     VALUES ($1, ${cols.map((_, i) => `$${i + 2}, `).join("")}$${cols.length + 2})
     ON CONFLICT (id) DO UPDATE SET ${sets.join(", ")} RETURNING *`, vals);
  return row;
}

app.get("/marca-pessoal/posts", async (c: any) => {
  try {
    await ensureMarcaPessoal().catch((e) => console.warn("[marca-pessoal] ensure:", (e as Error).message));
    const { rows } = await pool.query("SELECT * FROM marca_pessoal_posts ORDER BY id");
    return c.json(rows);
  } catch (e) {
    if (/does not exist/.test((e as Error).message)) return c.json([]);
    return c.json({ error: (e as Error).message }, 500);
  }
});

app.post("/marca-pessoal/posts", async (c: any) => {
  try {
    await ensureMarcaPessoal();
    const campos = camposMarcaPessoal(await c.req.json().catch(() => ({})));
    if (!campos.tema) return c.json({ error: "Indica o tema da publicação" }, 400);
    if (!campos.estado) campos.estado = "Por produzir";
    return c.json(await gravarMarcaPessoal(`mp-${crypto.randomUUID()}`, campos), 201);
  } catch (e) { return c.json({ error: (e as Error).message }, (e as any).status || 500); }
});

app.put("/marca-pessoal/posts/:id", async (c: any) => {
  try {
    await ensureMarcaPessoal();
    const id = c.req.param("id");
    if (!/^[\w-]{1,80}$/.test(id)) return c.json({ error: "Identificador inválido" }, 400);
    const campos = camposMarcaPessoal(await c.req.json().catch(() => ({})));
    if (!Object.keys(campos).length) return c.json({ error: "Nada para guardar" }, 400);
    return c.json(await gravarMarcaPessoal(id, campos));
  } catch (e) { return c.json({ error: (e as Error).message }, (e as any).status || 500); }
});

// Publicação base: repõe o conteúdo original. Publicação nova: apaga-a.
app.delete("/marca-pessoal/posts/:id", async (c: any) => {
  try {
    await ensureMarcaPessoal();
    await pool.query("DELETE FROM marca_pessoal_posts WHERE id = $1", [c.req.param("id")]);
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/consultores/:id/interacoes", async (c: any) => {
  try {
    const { rows } = await pool.query(
      `SELECT ci.*, i.nome as imovel_nome FROM consultor_interacoes ci
       LEFT JOIN imoveis i ON i.id = ci.imovel_id
       WHERE ci.consultor_id = $1 ORDER BY ci.data_hora DESC`,
      [c.req.param("id")],
    );
    return c.json(rows);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Gravacoes de chamadas (audio → transcricao Whisper local → analise IA) ─────
const GRAVACOES_BUCKET = "Gravacoes";
let _gravacoesTableEnsured = false;
async function ensureGravacoesTable() {
  if (_gravacoesTableEnsured) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS consultor_gravacoes (
      id TEXT PRIMARY KEY,
      consultor_id TEXT NOT NULL,
      followup_id TEXT,
      titulo TEXT,
      data_chamada TEXT,
      ficheiro_path TEXT,
      ficheiro_nome TEXT,
      duracao_seg INTEGER,
      estado TEXT NOT NULL DEFAULT 'pendente',
      erro TEXT,
      transcricao TEXT,
      analise JSONB,
      created_at TEXT DEFAULT (NOW()::TEXT),
      updated_at TEXT DEFAULT (NOW()::TEXT)
    );
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS followup_id TEXT;
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS imovel_id TEXT;
    CREATE INDEX IF NOT EXISTS idx_gravacoes_consultor ON consultor_gravacoes(consultor_id);
    CREATE INDEX IF NOT EXISTS idx_gravacoes_estado ON consultor_gravacoes(estado);
    CREATE INDEX IF NOT EXISTS idx_gravacoes_followup ON consultor_gravacoes(followup_id);
    CREATE INDEX IF NOT EXISTS idx_gravacoes_imovel ON consultor_gravacoes(imovel_id);
    ALTER TABLE consultor_followups ADD COLUMN IF NOT EXISTS imovel_id TEXT;
    CREATE INDEX IF NOT EXISTS idx_followups_imovel ON consultor_followups(imovel_id);

    -- SOP 2 (Cold/Discovery/Close Call + Pivot para Parceria): tipo de chamada
    -- e campos manuais estruturados por tipo. Campo manual e sempre a fonte de
    -- verdade — a IA so sugere dentro de \`analise\` (JSONB). Ver migration 0027.
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS tipo_chamada TEXT;
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS registo_fonte TEXT DEFAULT 'manual';
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS registo_confirmado_em TEXT;
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS registo_confirmado_por TEXT;
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS cc_resultado TEXT;
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS cc_aceita_negociar TEXT;
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS cc_disponibilidade TEXT;
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS cc_documentacao TEXT;
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS dc_score_objetivo SMALLINT;
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS dc_score_motivo_real SMALLINT;
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS dc_score_dor_desafio SMALLINT;
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS dc_score_impacto SMALLINT;
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS dc_score_urgencia SMALLINT;
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS dc_score_tentativas_anteriores SMALLINT;
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS dc_pontuacao_total SMALLINT;
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS dc_onus_verificado BOOLEAN;
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS dc_direito_preferencia_esclarecido BOOLEAN;
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS dc_notas_objetivo TEXT;
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS dc_notas_motivo_real TEXT;
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS dc_notas_dor_desafio TEXT;
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS dc_notas_impacto TEXT;
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS dc_notas_urgencia TEXT;
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS dc_notas_tentativas_anteriores TEXT;
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS cl_resultado TEXT;
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS cl_valor_ancora NUMERIC;
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS cl_valor_contraproposta NUMERIC;
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS cl_deadline TEXT;
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS cl_formalizado_escrito_mesmo_dia BOOLEAN;
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS pp_compromisso_confirmado BOOLEAN;
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS pp_criterios_pesquisa_enviados BOOLEAN;
    ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS pp_negocios_fechados INTEGER;
    CREATE INDEX IF NOT EXISTS idx_gravacoes_tipo_chamada ON consultor_gravacoes(tipo_chamada);
    CREATE INDEX IF NOT EXISTS idx_gravacoes_data_chamada ON consultor_gravacoes(data_chamada);
  `);
  _gravacoesTableEnsured = true;
}

// SOP 2: campos manuais estruturados por fase. O registo manual e SEMPRE a
// fonte de verdade (nunca escrito pela IA directamente — so o utilizador,
// via 'Aceitar sugestao', o confirma).
const CC_RESULTADOS = ["atendeu", "nao_atendeu", "recusou", "numero_errado"];
const SIM_NAO_NP = ["sim", "nao", "nao_perguntado"];
const CC_DISPONIBILIDADE = ["sim", "nao_vendido_reservado"];
const CC_DOCUMENTACAO = ["enviada_na_hora", "prometida_com_prazo", "nao_pedida"];
const CL_RESULTADOS = ["aceite", "recusa_definitiva", "vou_pensar_com_data", "vou_pensar_sem_data"];
const DC_SCORE_FIELDS = ["dc_score_objetivo", "dc_score_motivo_real", "dc_score_dor_desafio", "dc_score_impacto", "dc_score_urgencia", "dc_score_tentativas_anteriores"];
const DC_NOTAS_FIELDS = ["dc_notas_objetivo", "dc_notas_motivo_real", "dc_notas_dor_desafio", "dc_notas_impacto", "dc_notas_urgencia", "dc_notas_tentativas_anteriores"];
const REGISTO_MANUAL_KEYS = [
  "cc_disponibilidade", "cc_documentacao", "cc_resultado", "cc_aceita_negociar", ...DC_SCORE_FIELDS, ...DC_NOTAS_FIELDS,
  "dc_onus_verificado", "dc_direito_preferencia_esclarecido",
  "cl_resultado", "cl_valor_ancora", "cl_valor_contraproposta", "cl_deadline", "cl_formalizado_escrito_mesmo_dia",
  "pp_compromisso_confirmado", "pp_criterios_pesquisa_enviados", "pp_negocios_fechados",
];

function clampScore(v: any): number | null {
  const n = Number(v);
  if (!Number.isFinite(n)) return null;
  return Math.max(0, Math.min(2, Math.round(n)));
}
function toBool(v: any): boolean | null {
  if (v === true || v === "true" || v === "1" || v === 1) return true;
  if (v === false || v === "false" || v === "0" || v === 0) return false;
  return null;
}
function toNum(v: any): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

// Uma chamada real cobre muitas vezes mais do que uma fase do SOP2 na mesma
// conversa (ex: cold call que passa logo a discovery) — por isso nao ha um
// "tipo" escolhido pelo utilizador. Derivamos aqui a fase mais avancada
// coberta, so para etiqueta/agrupamento; os KPIs usam antes presenca de
// campo a campo (ver GET /gravacoes/kpis), nao este valor.
function derivarTipoChamada(out: Record<string, any>): string | null {
  if (out.cl_resultado) return "close_call";
  if (DC_SCORE_FIELDS.some((f) => out[f] !== null)) return "discovery_call";
  if (out.cc_resultado) return "cold_call";
  if (out.pp_compromisso_confirmado !== null || out.pp_criterios_pesquisa_enviados !== null || out.pp_negocios_fechados !== null) return "pivot_parceria";
  return null;
}

// Junta `input` (payload novo, so chaves presentes) com `current` (valores ja
// gravados na BD) e devolve o conjunto completo de colunas do registo manual,
// validado e com dc_pontuacao_total/tipo_chamada recalculados no servidor.
function sanitizeRegistoManual(input: Record<string, any>, current: Record<string, any> = {}) {
  const pick = (key: string) => (Object.prototype.hasOwnProperty.call(input, key) ? input[key] : current[key]);
  const out: Record<string, any> = {};

  out.cc_resultado = CC_RESULTADOS.includes(pick("cc_resultado")) ? pick("cc_resultado") : null;
  out.cc_aceita_negociar = SIM_NAO_NP.includes(pick("cc_aceita_negociar")) ? pick("cc_aceita_negociar") : null;
  out.cc_disponibilidade = CC_DISPONIBILIDADE.includes(pick("cc_disponibilidade")) ? pick("cc_disponibilidade") : null;
  out.cc_documentacao = CC_DOCUMENTACAO.includes(pick("cc_documentacao")) ? pick("cc_documentacao") : null;

  for (const f of DC_SCORE_FIELDS) out[f] = clampScore(pick(f));
  for (const f of DC_NOTAS_FIELDS) out[f] = String(pick(f) ?? "").trim() || null;
  out.dc_onus_verificado = toBool(pick("dc_onus_verificado"));
  out.dc_direito_preferencia_esclarecido = toBool(pick("dc_direito_preferencia_esclarecido"));
  const scoresPresentes = DC_SCORE_FIELDS.some((f) => out[f] !== null);
  out.dc_pontuacao_total = scoresPresentes ? DC_SCORE_FIELDS.reduce((sum, f) => sum + (out[f] || 0), 0) : null;

  out.cl_resultado = CL_RESULTADOS.includes(pick("cl_resultado")) ? pick("cl_resultado") : null;
  out.cl_valor_ancora = toNum(pick("cl_valor_ancora"));
  out.cl_valor_contraproposta = toNum(pick("cl_valor_contraproposta"));
  out.cl_deadline = pick("cl_deadline") || null;
  out.cl_formalizado_escrito_mesmo_dia = toBool(pick("cl_formalizado_escrito_mesmo_dia"));

  out.pp_compromisso_confirmado = toBool(pick("pp_compromisso_confirmado"));
  out.pp_criterios_pesquisa_enviados = toBool(pick("pp_criterios_pesquisa_enviados"));
  const ppNeg = toNum(pick("pp_negocios_fechados"));
  out.pp_negocios_fechados = ppNeg === null ? null : Math.round(ppNeg);

  out.tipo_chamada = derivarTipoChamada(out);

  return out;
}

// Guiao unico do SOP 2: uma chamada real cobre muitas vezes varias fases
// seguidas na mesma conversa (ex: cold call que passa logo a discovery), por
// isso a IA avalia contra as 4 fases em conjunto e so preenche sugestao_*
// para as que reconhecer na transcricao — as outras ficam a null.
const GRAVACAO_GUIAO_SOP2 = `FASE 1 — COLD CALL (2-4 minutos): confirmar se vale a pena investir tempo e ganhar permissao para aprofundar — NAO e para "vender" nem para recolher todos os detalhes do imovel.
Guiao esperado: abertura directa sem pedir permissao (identificar-se como Somnium Properties, grupo de investidores em Coimbra, referir o imovel/zona visto no portal, dizer que ha genuino interesse em avancar rapidamente fora do processo normal de mercado); motivo da chamada numa frase; pergunta de qualificacao unica ("Estao abertos a uma proposta directa, fora do processo normal, se fizer sentido em valor?"); tratar no maximo 1 objeccao; fechar com proximo passo concreto e hora definida.
Regras de qualidade: NAO deve terminar a abertura com "tem 2 minutos?" nem usar "faz sentido?" como muleta vaga. NAO deve negociar valor nesta fase (o valor so se discute na Discovery/Close).
Objeccoes tipicas: "nao tenho pressa nenhuma", "ja tenho comprador/esta em processo", "nao vendo abaixo do anuncio", "nao trabalho com investidores" — resposta certa nunca insiste nem negoceia valor, so tenta manter a porta aberta.

FASE 2 — DISCOVERY CALL: aprofundar a situacao real do proprietario SEM pitch de venda — o foco e encontrar um problema real que a proposta resolve, nao justificar um valor.
Estrutura esperada em 3 blocos: (1) Objectivo — o que pretende fazer depois de vender, ha prazo definido; (2) Motivo Real — aprofundar a resposta superficial ("E isso permitia-lhe fazer o quê?") ate um motivo especifico; (3) Desafios/dor real — clarificacao, quantificacao ("Quanto lhe custa por mes manter o imovel assim?"), tentativas anteriores, duracao do problema, impacto actual.
Regras de conduta: regra 70/30 (o proprietario fala a maior parte do tempo); silencio depois de perguntas de quantificacao; "E depois?" como tecnica de aprofundamento; confirmar sempre no fim com recapitulacao curta + "Ha algo importante que me esteja a escapar?".
Duas verificacoes obrigatorias antes de proposta: onus/hipotecas (Certidao Permanente) e direito de preferencia (se arrendado).
Sinais de descartar: "nao tem pressa nenhuma" (repetido), "esta confortavel", "so vende por X" acima do suportavel, "nao quer investidores" mantido.
Rubrica do scorecard (0-2 por criterio): 0 = nao abordado; 1 = superficial; 2 = aprofundado com detalhe concreto e quantificado.

FASE 3 — CLOSE CALL: obter resposta definitiva — um "sim" verbal NAO e proposta aceite (reversivel ate documento assinado); "vou pensar" sem data de resposta NAO e resultado aceitavel.
Guiao esperado: recapitulacao primeiro (usando a discovery) antes de qualquer valor; apresentar a proposta com ancoragem (dizer o valor uma vez, com clareza, sem desculpar nem justificar); silencio activo depois do numero; contra-proposta com concessao condicional; pedir a decisao directamente; se nao fechar, deadline com justificacao real; formalizar aceitacao por escrito no mesmo dia.
Objeccoes tipicas: "esperava mais, o anuncio diz outro valor" (reconduzir a dor da discovery, nunca ao valor isolado); "preciso de falar com a familia/socio" (deixar proposta valida ate data definida); "vou ver com outro comprador" (criar urgencia real); "nao sei se conseguem pagar tao depressa" (prova de fundos proactiva).

FASE 4 — PIVOT PARA PARCERIA: aplica-se quando o interlocutor e um consultor/agente (nao o proprietario directo), independentemente do resultado sobre o imovel desta chamada — posiciona a Somnium como comprador de referencia para negocios off-market futuros.
Criterios a comunicar: tipologia T1-T6 ou moradias; zonas Coimbra e arredores, Vila Nova de Gaia, Porto e arredores; valor maximo 300 mil euros; estado a precisar de obras.
Criterio de sucesso: o consultor confirma EXPLICITAMENTE um compromisso de contacto futuro — resposta vaga ("mantenho-vos em mente") nao conta.`;

// Prompt da analise comercial (SOP 2). Foco: optimizar os scripts comerciais
// da Somnium e sugerir o preenchimento do registo manual (nunca substitui-lo).
function buildGravacaoPrompt(consultorNome: string) {
  return `Es um analista comercial senior da Somnium Properties (investimento imobiliario em Coimbra, Portugal). Recebes a transcricao de uma chamada entre a nossa equipa e ${consultorNome || "(desconhecido)"}, avaliada contra o SOP 2 (Angariacao de Negocios). Uma chamada real cobre muitas vezes mais do que uma fase seguida (ex: cold call que passa logo a discovery na mesma conversa) — identifica quais das 4 fases abaixo estao realmente presentes na transcricao e avalia so essas.

${GRAVACAO_GUIAO_SOP2}

Avalia a chamada CONTRA o(s) guiao(oes) das fases que identificares, com o objectivo de OPTIMIZAR os nossos scripts e treinar a equipa. As colunas "sugestao_*" abaixo sao apenas uma SUGESTAO para o registo manual — o registo manual e sempre a fonte de verdade e so e alterado se um humano confirmar. Responde APENAS com um objecto JSON valido (sem texto antes ou depois, sem markdown), com esta estrutura exacta — preenche so os campos das fases que a transcricao realmente cobre, deixa os restantes a null:

{
  "resumo": "2-3 frases sobre o que aconteceu na chamada",
  "sentimento": "positivo" | "neutro" | "negativo",
  "classificacao": 1-5 (qualidade global da nossa execucao face ao(s) guiao(oes) aplicavel(eis)),
  "pontos_fortes": ["o que correu bem"],
  "pontos_fracos": ["onde falhamos ou perdemos o controlo da conversa"],
  "objeccoes": [{ "objeccao": "objeccao levantada", "resposta_dada": "como respondemos", "eficaz": true|false, "sugestao": "como responder melhor da proxima vez" }],
  "proximo_passo": "accao recomendada",
  "sugestao_justificacao": "1-2 frases a justificar as sugestoes abaixo e a dizer que fases identificaste na chamada",
  "sugestao_cc_resultado": "atendeu" | "nao_atendeu" | "recusou" | "numero_errado" | null,
  "sugestao_cc_aceita_negociar": "sim" | "nao" | "nao_perguntado" | null,
  "sugestao_dc_score_objetivo": 0-2 ou null, "sugestao_dc_score_motivo_real": 0-2 ou null, "sugestao_dc_score_dor_desafio": 0-2 ou null,
  "sugestao_dc_score_impacto": 0-2 ou null, "sugestao_dc_score_urgencia": 0-2 ou null, "sugestao_dc_score_tentativas_anteriores": 0-2 ou null,
  "sugestao_dc_onus_verificado": true|false|null,
  "sugestao_dc_direito_preferencia_esclarecido": true|false|null,
  "sugestao_cl_resultado": "aceite" | "recusa_definitiva" | "vou_pensar_com_data" | "vou_pensar_sem_data" | null,
  "sugestao_cl_valor_ancora": numero ou null,
  "sugestao_cl_valor_contraproposta": numero ou null,
  "sugestao_cl_deadline": "YYYY-MM-DD ou null",
  "sugestao_cl_formalizado_escrito_mesmo_dia": true|false|null,
  "sugestao_pp_compromisso_confirmado": true|false|null,
  "sugestao_pp_criterios_pesquisa_enviados": true|false|null,
  "sugestao_pp_negocios_fechados": numero ou null
}

Escreve em portugues de Portugal, directo e profissional. Se a chamada nao cobrir uma fase, deixa TODOS os campos sugestao_* dessa fase a null — nao inventes.`;
}

// A análise SOP 2 corre no Mac (Claude Code, plano Claude), como as restantes:
// o backend põe a gravação em fila ('aguarda_analise') e o worker pede o prompt
// em /gravacoes/:id/analise-sop2 e devolve a resposta.
async function pedirAnaliseSop2(id: string) {
  const { rows: [g] } = await pool.query(
    `UPDATE consultor_gravacoes SET estado = 'aguarda_analise', erro = NULL, updated_at = $2
     WHERE id = $1 AND COALESCE(btrim(transcricao), '') <> '' RETURNING *`, [id, new Date().toISOString()]);
  return g;
}

async function nomeConsultor(id: string): Promise<string> {
  try {
    const { rows: [r] } = await pool.query("SELECT nome FROM consultores WHERE id = $1", [id]);
    return r?.nome || "";
  } catch { return ""; }
}

// Upload de uma gravacao de chamada para um consultor. O audio e opcional —
// uma Cold Call "nao atendeu", por exemplo, nao tem nada para gravar; nesse
// caso o registo fica em estado 'sem_audio', so com os campos manuais do SOP2.
app.post("/consultores/:id/gravacoes", async (c: any) => {
  try {
    const _rl = await checkUploadLimit(c, 10, 60 * 60 * 1000); if (_rl) return _rl; // ficheiros até 200MB — limite mais apertado
    await ensureGravacoesTable();
    const consultorId = c.req.param("id");
    const { rows: [cons] } = await pool.query("SELECT id, nome FROM consultores WHERE id = $1", [consultorId]);
    if (!cons) return c.json({ error: "Consultor nao encontrado" }, 404);

    const form = await c.req.formData();
    const fileRaw = form.get("audio");
    const file = fileRaw instanceof File ? fileRaw : null;
    if (file) assertSafeUpload(file, 200 * 1024 * 1024, AUDIO_ALLOWED_EXT);

    let storagePath: string | null = null;
    if (file) {
      if (!supabase) return c.json({ error: "Storage indisponivel" }, 503);
      const fid = crypto.randomUUID();
      const ext = (file.name.match(/\.[a-z0-9]+$/i)?.[0] || ".mp3").toLowerCase();
      storagePath = `${consultorId}/${fid}${ext}`;
      const bytes = new Uint8Array(await file.arrayBuffer());
      await uploadPrivate(GRAVACOES_BUCKET, storagePath, bytes, file.type || "application/octet-stream");
    }

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const titulo = (typeof form.get("titulo") === "string" && form.get("titulo")) || file?.name || "Registo de chamada";
    const dataChamada = (typeof form.get("data_chamada") === "string" && form.get("data_chamada")) || now;
    const followupId = (typeof form.get("followup_id") === "string" && form.get("followup_id")) || null;
    const imovelId = (typeof form.get("imovel_id") === "string" && form.get("imovel_id")) || null;
    const estado = file ? "pendente" : "sem_audio";

    const registoInput: Record<string, any> = {};
    for (const key of REGISTO_MANUAL_KEYS) if (form.has(key)) registoInput[key] = form.get(key);
    const registo = sanitizeRegistoManual(registoInput);
    const registoConfirmadoPor = (typeof form.get("registo_confirmado_por") === "string" && form.get("registo_confirmado_por")) || null;

    const { rows: [row] } = await pool.query(
      `INSERT INTO consultor_gravacoes
        (id, consultor_id, followup_id, imovel_id, titulo, data_chamada, ficheiro_path, ficheiro_nome, estado,
         tipo_chamada, registo_fonte, registo_confirmado_em, registo_confirmado_por,
         cc_disponibilidade, cc_documentacao, cc_resultado, cc_aceita_negociar,
         dc_score_objetivo, dc_score_motivo_real, dc_score_dor_desafio, dc_score_impacto, dc_score_urgencia, dc_score_tentativas_anteriores,
         dc_notas_objetivo, dc_notas_motivo_real, dc_notas_dor_desafio, dc_notas_impacto, dc_notas_urgencia, dc_notas_tentativas_anteriores,
         dc_pontuacao_total, dc_onus_verificado, dc_direito_preferencia_esclarecido,
         cl_resultado, cl_valor_ancora, cl_valor_contraproposta, cl_deadline, cl_formalizado_escrito_mesmo_dia,
         pp_compromisso_confirmado, pp_criterios_pesquisa_enviados, pp_negocios_fechados,
         created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,
         $10,$11,$12,$13,
         $14,$15,$16,$17,
         $18,$19,$20,$21,$22,$23,
         $24,$25,$26,$27,$28,$29,
         $30,$31,$32,
         $33,$34,$35,$36,$37,
         $38,$39,$40,
         $41,$41)
       RETURNING *`,
      [id, consultorId, followupId, imovelId, titulo, dataChamada, storagePath, file?.name || null, estado,
       registo.tipo_chamada, "manual", registo.tipo_chamada ? now : null, registo.tipo_chamada ? registoConfirmadoPor : null,
       registo.cc_disponibilidade, registo.cc_documentacao, registo.cc_resultado, registo.cc_aceita_negociar,
       registo.dc_score_objetivo, registo.dc_score_motivo_real, registo.dc_score_dor_desafio, registo.dc_score_impacto, registo.dc_score_urgencia, registo.dc_score_tentativas_anteriores,
       registo.dc_notas_objetivo, registo.dc_notas_motivo_real, registo.dc_notas_dor_desafio, registo.dc_notas_impacto, registo.dc_notas_urgencia, registo.dc_notas_tentativas_anteriores,
       registo.dc_pontuacao_total, registo.dc_onus_verificado, registo.dc_direito_preferencia_esclarecido,
       registo.cl_resultado, registo.cl_valor_ancora, registo.cl_valor_contraproposta, registo.cl_deadline, registo.cl_formalizado_escrito_mesmo_dia,
       registo.pp_compromisso_confirmado, registo.pp_criterios_pesquisa_enviados, registo.pp_negocios_fechados,
       now],
    );
    // Classificação do consultor: etapa + consentimento. Sem consentimento a
    // gravação fica guardada mas não é transcrita nem analisada.
    if (form.get("etapa_consultor")) {
      await ensureClassificacaoTables(pool);
      const corpo = Object.fromEntries(["etapa_consultor", "realizada_por", "consentimento_modo", "consentimento"].map(k => [k, form.get(k)]));
      const { rows: [comEtapa] } = await pool.query(...dadosEtapaConsultor(row.id, corpo, file ? "pendente" : row.estado));
      return c.json(comEtapa);
    }
    return c.json(row);
  } catch (e) {
    console.error("[gravacoes upload]", (e as Error).message);
    return c.json({ error: (e as Error).message }, 500);
  }
});

// Actualizar o registo manual (SOP2) de uma gravacao ja existente — criar,
// corrigir, ou "aceitar sugestao da IA" (o frontend copia analise.sugestao_*
// para o payload). Nunca mexe em analise/transcricao/estado.
app.patch("/gravacoes/:id/registo", async (c: any) => {
  const id = c.req.param("id");
  try {
    await ensureGravacoesTable();
    const { rows: [current] } = await pool.query("SELECT * FROM consultor_gravacoes WHERE id = $1", [id]);
    if (!current) return c.json({ error: "Gravacao nao encontrada" }, 404);

    const body = await c.req.json().catch(() => ({}));
    const registo = sanitizeRegistoManual(body || {}, current);
    const now = new Date().toISOString();
    const registoFonte = body?.registo_fonte === "ia_sugestao_confirmada" ? "ia_sugestao_confirmada" : "manual";
    // Corrigir a data da chamada (opcional): so aceita AAAA-MM-DD.
    const dataChamada = /^\d{4}-\d{2}-\d{2}$/.test(body?.data_chamada || "") ? body.data_chamada : null;

    const { rows: [row] } = await pool.query(
      `UPDATE consultor_gravacoes SET
        tipo_chamada = $2, registo_fonte = $3, registo_confirmado_em = $4, registo_confirmado_por = $5,
        cc_disponibilidade = $6, cc_documentacao = $7, cc_resultado = $8, cc_aceita_negociar = $9,
        dc_score_objetivo = $10, dc_score_motivo_real = $11, dc_score_dor_desafio = $12, dc_score_impacto = $13, dc_score_urgencia = $14, dc_score_tentativas_anteriores = $15,
        dc_notas_objetivo = $16, dc_notas_motivo_real = $17, dc_notas_dor_desafio = $18, dc_notas_impacto = $19, dc_notas_urgencia = $20, dc_notas_tentativas_anteriores = $21,
        dc_pontuacao_total = $22, dc_onus_verificado = $23, dc_direito_preferencia_esclarecido = $24,
        cl_resultado = $25, cl_valor_ancora = $26, cl_valor_contraproposta = $27, cl_deadline = $28, cl_formalizado_escrito_mesmo_dia = $29,
        pp_compromisso_confirmado = $30, pp_criterios_pesquisa_enviados = $31, pp_negocios_fechados = $32,
        updated_at = $33,
        data_chamada = COALESCE($34, data_chamada),
        titulo = CASE WHEN $34::text IS NOT NULL AND titulo LIKE 'Chamada — %' THEN 'Chamada — ' || $34::text ELSE titulo END
       WHERE id = $1 RETURNING *`,
      [id, registo.tipo_chamada, registoFonte, now, body?.registo_confirmado_por || null,
       registo.cc_disponibilidade, registo.cc_documentacao, registo.cc_resultado, registo.cc_aceita_negociar,
       registo.dc_score_objetivo, registo.dc_score_motivo_real, registo.dc_score_dor_desafio, registo.dc_score_impacto, registo.dc_score_urgencia, registo.dc_score_tentativas_anteriores,
       registo.dc_notas_objetivo, registo.dc_notas_motivo_real, registo.dc_notas_dor_desafio, registo.dc_notas_impacto, registo.dc_notas_urgencia, registo.dc_notas_tentativas_anteriores,
       registo.dc_pontuacao_total, registo.dc_onus_verificado, registo.dc_direito_preferencia_esclarecido,
       registo.cl_resultado, registo.cl_valor_ancora, registo.cl_valor_contraproposta, registo.cl_deadline, registo.cl_formalizado_escrito_mesmo_dia,
       registo.pp_compromisso_confirmado, registo.pp_criterios_pesquisa_enviados, registo.pp_negocios_fechados,
       now, dataChamada],
    );

    return c.json(row);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Lista de gravacoes de um consultor.
app.get("/consultores/:id/gravacoes", async (c: any) => {
  try {
    await ensureGravacoesTable();
    const { rows } = await pool.query(
      `SELECT * FROM consultor_gravacoes WHERE consultor_id = $1 ORDER BY data_chamada DESC, created_at DESC`,
      [c.req.param("id")],
    );
    return c.json(rows);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Worker: gravacoes a aguardar transcricao, com signed URL para o audio.
// Worker: avaliações de consultor por fazer. A IA corre no Mac (Claude Code,
// plano Claude): o worker pede o passo seguinte, corre o prompt e devolve o texto.
app.get("/gravacoes/por-analisar", async (c: any) => {
  try { return c.json(await gravacoesPorAnalisar(pool)); } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/gravacoes/:id/analise-consultor", async (c: any) => {
  try {
    const id = c.req.param("id");
    const body = await c.req.json().catch(() => ({}));
    if (body?.erro) { await falhaAnaliseConsultor(pool, id, body.erro); return c.json({ ok: true }); }
    return c.json(await passoAnaliseConsultor(pool, id, body?.respostas || {}));
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Worker: análises SOP 4 das chamadas com investidores e sínteses do período,
// também corridas no Mac. Sem `resposta` devolve { pedido }; com ela grava.
app.get("/gravacoes/investidores/por-analisar", async (c: any) => {
  try { return c.json(await investidorGravacoesPorAnalisar(pool)); } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/gravacoes/:id/analise-investidor", async (c: any) => {
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => ({}));
  try {
    if (body?.erro) { await falhaAnaliseInvestidor(pool, id, body.erro); return c.json({ ok: true }); }
    return c.json(await passoAnaliseInvestidor(pool, id, body?.resposta ?? null));
  } catch (e) {
    await falhaAnaliseInvestidor(pool, id, (e as Error).message).catch(() => {});
    return c.json({ error: (e as Error).message }, 500);
  }
});

// ── Fila IA (worker no Mac) ──
// Pedidos de várias funcionalidades corridos no Claude Code do Mac. Cada tipo
// tem um aplicador que grava o resultado onde a funcionalidade o espera.
const APLICADORES_IA: Record<string, (pedido: any, texto: string) => Promise<any>> = {
  reuniao_investidor: aplicarAnaliseReuniao,
  reuniao_consultor: aplicarAnaliseReuniao,
  [TIPO_FILA_RESUMO]: (p: any, t: string) => aplicarResumoReuniao(pool, p, t),
  [TIPO_FILA_PREPARACAO]: (p: any, t: string) => aplicarPreparacao(pool, p, t),
  [TIPO_FILA_PREP_CHAMADA]: (p: any, t: string) => aplicarPreparacaoChamada(pool, p, t),
  [TIPO_FILA_EXTRACAO]: (p: any, t: string) => aplicarRespostaExtracao(pool, p, t),
  relatorio_semanal: aplicarRelatorioSemanal,
  resumo_projeto: aplicarResumoProjeto,
  documento_imovel: aplicarDocumentoImovel,
  fatura_despesa: aplicarFaturaDespesa,
  [TIPO_FILA_LOCALIZACAO]: (p: any, t: string) => aplicarAnaliseLocalizacao(pool, p, t),
  predicoes_portfolio: async (pedido: any, texto: string) => ({
    predicoes: jsonDaResposta(texto).predicoes || [],
    gerado_em: new Date().toISOString(),
    modelo: pedido.modelo,
    total_analisados: pedido.contexto?.total_analisados ?? null,
  }),
};

// Funil SOP 23 v3.1 e actividade semanal (Dashboard > Comercial > Investidores).
app.get("/funil-sop23", requireModule("crm.investidores"), async (c: any) => {
  try { return c.json(await funilSop23(pool)); }
  catch (e) { return c.json({ error: (e as Error).message }, 500); }
});
// Painel PRC-2 (30/12/2026).
app.get("/painel-prc2", requireModule("crm.investidores"), async (c: any) => {
  try { return c.json(await painelPrc2(pool)); }
  catch (e) { return c.json({ error: (e as Error).message }, 500); }
});
// Capital e disciplina comercial (14/12/2026).
app.get("/capital-disciplina", requireModule("crm.investidores"), async (c: any) => {
  try { return c.json(await capitalDisciplina(pool)); }
  catch (e) { return c.json({ error: (e as Error).message }, 500); }
});
app.put("/metas-comerciais", requireModule("crm.investidores"), async (c: any) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    return c.json(await gravarMetas(pool, body?.metas || {}, getAuditUser().userNome || null));
  } catch (e) { return c.json({ error: (e as Error).message }, 400); }
});

app.get("/ia-fila/pendentes", async (c: any) => {
  try {
    const rows = await pedidosIAPendentes(pool);
    const out: any[] = [];
    for (const r of rows) {
      let ficheiro_url = null;
      if (r.ficheiro?.bucket && r.ficheiro?.path && supabase) {
        const { data } = await supabase.storage.from(r.ficheiro.bucket).createSignedUrl(r.ficheiro.path, 60 * 60);
        ficheiro_url = data?.signedUrl || null;
      }
      out.push({ ...r, ficheiro_url });
    }
    return c.json(out);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/ia-fila/:id/iniciar", async (c: any) => {
  try { return c.json({ ok: await iniciarIA(pool, c.req.param("id")) }); }
  catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/ia-fila/:id/resposta", async (c: any) => {
  const id = c.req.param("id");
  try {
    const body = await c.req.json().catch(() => ({}));
    try {
      if (body?.erro || body?.resposta == null) { await falharIA(pool, id, body?.erro || "Sem resposta"); return c.json({ ok: true }); }
      return c.json(await concluirIA(pool, id, String(body.resposta), APLICADORES_IA));
    } finally {
      // Ficheiros copiados só para a IA ler saem do Storage depois da resposta.
      const { rows: [p] } = await pool.query("SELECT ficheiro FROM ia_fila WHERE id = $1", [id]);
      if (p?.ficheiro?.temporario && p.ficheiro.bucket && p.ficheiro.path) await removeFromStorage(p.ficheiro.bucket, p.ficheiro.path);
    }
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/gravacoes/sinteses-investidores/por-gerar", async (c: any) => {
  try { return c.json(await sintesesInvestidoresPorGerar(pool)); } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/gravacoes/sinteses-investidores/:id/passo", async (c: any) => {
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => ({}));
  try {
    if (body?.erro) { await falhaSinteseInvestidores(pool, id, body.erro); return c.json({ ok: true }); }
    return c.json(await passoSinteseInvestidores(pool, id, body?.resposta ?? null));
  } catch (e) {
    await falhaSinteseInvestidores(pool, id, (e as Error).message).catch(() => {});
    return c.json({ error: (e as Error).message }, 500);
  }
});

app.get("/gravacoes/pendentes", async (c: any) => {
  try {
    await ensureGravacoesTable();
    await ensureInvestidorGravacoesTable(pool);
    if (!supabase) return c.json([]);
    // Inclui pendentes + gravacoes presas em a_transcrever ha >15min (worker que
    // crashou a meio): de outra forma ficariam encravadas para sempre.
    // Junta as chamadas com investidores: o worker trata as duas da mesma forma
    // (consultor_nome so serve para o log).
    const staleCutoff = new Date(Date.now() - 15 * 60 * 1000).toISOString();
    const { rows } = await pool.query(
      `SELECT * FROM (
         SELECT g.id, g.consultor_id, g.ficheiro_path, g.ficheiro_nome, c.nome AS consultor_nome, g.created_at
         FROM consultor_gravacoes g LEFT JOIN consultores c ON c.id = g.consultor_id
         WHERE g.estado = 'pendente' OR (g.estado = 'a_transcrever' AND g.updated_at < $1)
         UNION ALL
         SELECT g.id, NULL, g.ficheiro_path, g.ficheiro_nome, 'Investidor: ' || COALESCE(i.nome, '?'), g.created_at
         FROM investidor_gravacoes g LEFT JOIN investidores i ON i.id = g.investidor_id
         WHERE g.estado = 'pendente' OR (g.estado = 'a_transcrever' AND g.updated_at < $1)
       ) t ORDER BY created_at ASC LIMIT 5`,
      [staleCutoff],
    );
    const out: any[] = [];
    for (const r of rows) {
      const { data: signed } = await supabase.storage.from(GRAVACOES_BUCKET).createSignedUrl(r.ficheiro_path, 60 * 60);
      out.push({ ...r, audio_url: signed?.signedUrl || null });
    }
    return c.json(out);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Worker: marcar como em transcricao (lock optimista).
app.post("/gravacoes/:id/iniciar-transcricao", async (c: any) => {
  try {
    // Permite re-adquirir um lock obsoleto (a_transcrever ha >15min) sem roubar
    // um lock fresco de outro worker concorrente.
    const staleCutoff = new Date(Date.now() - 15 * 60 * 1000).toISOString();
    const tabela = await tabelaDaGravacao(pool, c.req.param("id"));
    const { rows: [row] } = await pool.query(
      `UPDATE ${tabela} SET estado = 'a_transcrever', updated_at = $2
       WHERE id = $1 AND (estado = 'pendente' OR (estado = 'a_transcrever' AND updated_at < $3)) RETURNING id`,
      [c.req.param("id"), new Date().toISOString(), staleCutoff],
    );
    return c.json({ ok: !!row });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Worker: gravar transcricao e disparar analise IA automaticamente.
app.post("/gravacoes/:id/transcricao", async (c: any) => {
  const id = c.req.param("id");
  try {
    const body = await c.req.json().catch(() => ({}));
    const transcricao = typeof body.transcricao === "string" ? body.transcricao : "";
    if (!transcricao.trim()) return c.json({ error: "Transcricao vazia" }, 400);
    const now = new Date().toISOString();
    if (await tabelaDaGravacao(pool, id) === "investidor_gravacoes") {
      const { rows: [gi] } = await pool.query(
        `UPDATE investidor_gravacoes SET transcricao = $2, duracao_seg = $3, estado = 'aguarda_analise', erro = NULL, updated_at = $4
         WHERE id = $1 RETURNING *`,
        [id, transcricao, body.duracao_seg ?? null, now],
      );
      if (!gi) return c.json({ error: "Gravacao nao encontrada" }, 404);
      // A análise SOP 4 corre no Mac (Claude Code): o worker apanha-a em /gravacoes/investidores/por-analisar.
      return c.json(gi);
    }
    await ensureClassificacaoTables(pool);
    const segmentos = Array.isArray(body.segmentos) ? body.segmentos.slice(0, 5000) : null;
    const { rows: [g] } = await pool.query(
      `UPDATE consultor_gravacoes SET transcricao = $2, duracao_seg = $3, estado = 'transcrito', erro = NULL, updated_at = $4,
         segmentos = COALESCE($5::jsonb, segmentos)
       WHERE id = $1 RETURNING *`,
      [id, transcricao, body.duracao_seg ?? null, now, segmentos ? JSON.stringify(segmentos) : null],
    );
    if (!g) return c.json({ error: "Gravacao nao encontrada" }, 404);

    // Gravações do módulo de classificação só levam SOP 2 quando há imóvel.
    if (!g.etapa_consultor || g.imovel_id) {
      await pedirAnaliseSop2(id);
    } else {
      await pool.query(`UPDATE consultor_gravacoes SET estado = 'analisado' WHERE id = $1`, [id]);
    }
    // Avaliação do consultor: a IA corre no Mac do worker (Claude Code, plano
    // Claude), que a apanha em /gravacoes/por-analisar.
    if (g.etapa_consultor) await pool.query("UPDATE consultor_gravacoes SET estado_consultor = 'aguarda_analise', erro_consultor = NULL WHERE id = $1", [id]);
    const { rows: [final] } = await pool.query("SELECT * FROM consultor_gravacoes WHERE id = $1", [id]);
    return c.json(final);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Worker: reportar falha de transcricao.
app.post("/gravacoes/:id/falha", async (c: any) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const tabela = await tabelaDaGravacao(pool, c.req.param("id"));
    const { rows: [row] } = await pool.query(
      `UPDATE ${tabela} SET estado = 'erro', erro = $2, updated_at = $3 WHERE id = $1 RETURNING id`,
      [c.req.param("id"), String(body.erro || "Falha na transcricao").slice(0, 500), new Date().toISOString()],
    );
    return c.json({ ok: !!row });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Repor uma gravacao em erro para 'pendente' (re-tentar transcricao).
app.post("/gravacoes/:id/retomar", async (c: any) => {
  try {
    const tabela = await tabelaDaGravacao(pool, c.req.param("id"));
    const { rows: [row] } = await pool.query(
      `UPDATE ${tabela} SET estado = 'pendente', erro = NULL, updated_at = $2
       WHERE id = $1 AND estado IN ('erro','a_transcrever') RETURNING *`,
      [c.req.param("id"), new Date().toISOString()],
    );
    if (!row) return c.json({ error: "Gravacao nao encontrada ou nao retomavel" }, 404);
    return c.json(row);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// (Re)correr a analise comercial sobre a transcricao existente: fica em fila
// para o Mac, que a corre no ciclo seguinte do worker.
app.post("/gravacoes/:id/analisar", async (c: any) => {
  try {
    await ensureGravacoesTable();
    const g = await pedirAnaliseSop2(c.req.param("id"));
    if (!g) return c.json({ error: "Gravacao nao encontrada ou sem transcricao" }, 404);
    return c.json(g);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Worker: análises SOP 2 em fila (ou presas em a_analisar há >30 min).
app.get("/gravacoes/sop2/por-analisar", async (c: any) => {
  try {
    await ensureGravacoesTable();
    const { rows } = await pool.query(
      `SELECT id FROM consultor_gravacoes
        WHERE COALESCE(btrim(transcricao), '') <> ''
          AND (estado = 'aguarda_analise' OR (estado = 'a_analisar' AND updated_at < $1))
        ORDER BY created_at ASC LIMIT 5`, [new Date(Date.now() - 30 * 60_000).toISOString()]);
    return c.json(rows);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Worker: sem `resposta` devolve { pedido }; com ela grava a análise.
app.post("/gravacoes/:id/analise-sop2", async (c: any) => {
  const id = c.req.param("id");
  const body = await c.req.json().catch(() => ({}));
  const falha = (msg: string) => pool.query(`UPDATE consultor_gravacoes SET estado = 'transcrito', erro = $2, updated_at = $3 WHERE id = $1`,
    [id, `Analise: ${String(msg).slice(0, 480)}`, new Date().toISOString()]);
  try {
    if (body?.erro) { await falha(body.erro); return c.json({ ok: true }); }
    const { rows: [g] } = await pool.query("SELECT * FROM consultor_gravacoes WHERE id = $1", [id]);
    if (!g) return c.json({ error: "Gravacao nao encontrada" }, 404);
    if (!g.transcricao?.trim()) throw new Error("Sem transcricao para analisar");
    if (body?.resposta == null) {
      // Reserva atómica (dois Macs): só um fica com a gravação.
      const { rowCount } = await pool.query(
        `UPDATE consultor_gravacoes SET estado = 'a_analisar', updated_at = $2
          WHERE id = $1 AND (estado = 'aguarda_analise' OR (estado = 'a_analisar' AND updated_at < $3))`,
        [id, new Date().toISOString(), new Date(Date.now() - 30 * 60_000).toISOString()]);
      if (!rowCount) return c.json({ ocupado: true });
      const prompt = `${buildGravacaoPrompt(await nomeConsultor(g.consultor_id))}\n\n--- TRANSCRICAO ---\n${g.transcricao}`;
      return c.json({ pedido: { passo: "analise", modelo: "sonnet", prompt } });
    }
    const texto = String(body.resposta);
    const analise = JSON.parse(texto.match(/\{[\s\S]*\}/)?.[0] || texto);
    const { rows: [final] } = await pool.query(
      `UPDATE consultor_gravacoes SET analise = $2, estado = 'analisado', erro = NULL, updated_at = $3 WHERE id = $1 RETURNING *`,
      [id, JSON.stringify(analise), new Date().toISOString()]);
    return c.json({ concluido: true, gravacao: final });
  } catch (e) {
    await falha((e as Error).message).catch(() => {});
    return c.json({ error: (e as Error).message }, 500);
  }
});

// Apagar uma gravacao (Storage + BD).
app.delete("/gravacoes/:id", async (c: any) => {
  try {
    await ensureGravacoesDriveCol();
    const { rows: [g] } = await pool.query("SELECT ficheiro_path, drive_file_id FROM consultor_gravacoes WHERE id = $1", [c.req.param("id")]);
    if (!g) return c.json({ error: "Gravacao nao encontrada" }, 404);
    if (g.ficheiro_path) await removeFromStorage(GRAVACOES_BUCKET, g.ficheiro_path);
    if (g.drive_file_id) moverParaElementosApagados(g.drive_file_id).catch(() => {});
    await pool.query("DELETE FROM consultor_gravacoes WHERE id = $1", [c.req.param("id")]);
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Classificação de consultores (spec v1, nov 2026) ─────────
// Só os associados (admin) usam o módulo. Parceiros já estão fora pela lista
// fechada; aqui fecha-se também ao perfil comercial.
async function soAssociados(c: any): Promise<any> {
  const u = await resolveCrmUser(c).catch(() => null);
  if (u && u.role !== "admin") return null;
  return u || {};
}
const SO_ASSOCIADOS = { error: "Só os associados usam a classificação de consultores" };

// UPDATE com etapa, autor e consentimento de uma gravação do consultor.
function dadosEtapaConsultor(id: string, body: any, estadoComConsentimento: string): [string, any[]] {
  const etapa = ["cold_call", "discovery", "acompanhamento"].includes(body.etapa_consultor) ? body.etapa_consultor : null;
  const modo = ["verbal_gravado", "escrito"].includes(body.consentimento_modo) ? body.consentimento_modo : null;
  const consentiu = modo && (body.consentimento === true || body.consentimento === "true");
  const now = new Date().toISOString();
  return [
    `UPDATE consultor_gravacoes SET etapa_consultor = $2, realizada_por = COALESCE($3, realizada_por),
       consentimento_modo = $4, consentimento_em = $5,
       estado = CASE WHEN $5::text IS NULL AND estado = 'pendente' THEN 'aguarda_consentimento'
                     WHEN $5::text IS NOT NULL AND estado = 'aguarda_consentimento' THEN 'pendente'
                     ELSE $6 END,
       updated_at = $7
     WHERE id = $1 RETURNING *`,
    [id, etapa, body.realizada_por || null, consentiu ? modo : null, consentiu ? now : null, estadoComConsentimento, now],
  ];
}

app.patch("/gravacoes/:id/consultor", async (c: any) => {
  try {
    if (!(await soAssociados(c))) return c.json(SO_ASSOCIADOS, 403);
    await ensureClassificacaoTables(pool);
    const id = c.req.param("id");
    const { rows: [g] } = await pool.query("SELECT estado FROM consultor_gravacoes WHERE id = $1", [id]);
    if (!g) return c.json({ error: "Gravacao nao encontrada" }, 404);
    const body = await c.req.json().catch(() => ({}));
    const { rows: [row] } = await pool.query(...dadosEtapaConsultor(id, body, g.estado));
    return c.json(row);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/gravacoes/:id/analisar-consultor", async (c: any) => {
  try {
    if (!(await soAssociados(c))) return c.json(SO_ASSOCIADOS, 403);
    await ensureClassificacaoTables(pool);
    const id = c.req.param("id");
    const { rows: [g] } = await pool.query(
      `UPDATE consultor_gravacoes SET estado_consultor = 'aguarda_analise', erro_consultor = NULL
        WHERE id = $1 AND etapa_consultor IS NOT NULL AND consentimento_em IS NOT NULL AND transcricao IS NOT NULL RETURNING *`, [id]);
    if (!g) return c.json({ error: "A gravação precisa de etapa, consentimento e transcrição" }, 400);
    // O worker do Mac apanha-a no próximo ciclo; o ecrã acompanha pelo estado.
    return c.json(g);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Áudio para o ecrã de revisão (URL assinado de 1 hora).
// Audio arquivado no Drive: servido em bytes pelo backend (o ficheiro nao e publico).
let _gravDriveCol = false;
async function ensureGravacoesDriveCol() {
  if (_gravDriveCol) return;
  await ensureGravacoesTable();
  await ensureInvestidorGravacoesTable(pool);
  await pool.query(`ALTER TABLE consultor_gravacoes ADD COLUMN IF NOT EXISTS drive_file_id TEXT;
                    ALTER TABLE investidor_gravacoes ADD COLUMN IF NOT EXISTS drive_file_id TEXT;`);
  _gravDriveCol = true;
}

app.get("/gravacoes/:id/audio/ficheiro", async (c: any) => {
  try {
    if (!(await soAssociados(c))) return c.json(SO_ASSOCIADOS, 403);
    await ensureGravacoesDriveCol();
    const id = c.req.param("id");
    const tabela = await tabelaDaGravacao(pool, id);
    const { rows: [g] } = await pool.query(`SELECT drive_file_id FROM ${tabela} WHERE id = $1`, [id]);
    if (!g?.drive_file_id) return c.json({ error: "Sem audio no Drive" }, 404);
    const f = await downloadDriveFile(g.drive_file_id);
    return new Response(f.bytes, { headers: { "Content-Type": f.mimeType || "audio/mp4", "Cache-Control": "private, max-age=3600" } });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Move o audio das gravacoes ja analisadas do Storage para o Drive (liberta
// espaco no plano gratuito do Supabase). Idempotente, em lotes; disparado pelo pg_cron.
app.post("/gravacoes/arquivar-drive", async (c: any) => {
  try {
    if (!(await soAssociados(c))) return c.json(SO_ASSOCIADOS, 403);
    if (!driveConfigured() || !supabase) return c.json({ error: "Drive ou Storage nao configurado" }, 500);
    await ensureGravacoesDriveCol();
    const limite = Math.min(Number(c.req.query("limite")) || 10, 25);
    const pendentes = `estado = 'analisado' AND ficheiro_path IS NOT NULL AND drive_file_id IS NULL`;
    const { rows } = await pool.query(
      `SELECT * FROM (
         SELECT 'consultor_gravacoes' AS tabela, 'consultor' AS tipo, id, consultor_id AS entidade_id, ficheiro_path, ficheiro_nome, data_chamada, created_at
           FROM consultor_gravacoes WHERE ${pendentes}
         UNION ALL
         SELECT 'investidor_gravacoes', 'investidor', id, investidor_id, ficheiro_path, ficheiro_nome, data_chamada, created_at
           FROM investidor_gravacoes WHERE ${pendentes}
       ) t ORDER BY created_at ASC LIMIT $1`, [limite]);
    const out = { movidas: 0, falhas: [] as string[], restantes: 0 };
    for (const r of rows) {
      try {
        const { data, error } = await supabase.storage.from(GRAVACOES_BUCKET).download(r.ficheiro_path);
        if (error || !data) throw new Error(error?.message || "download falhou");
        const bytes = new Uint8Array(await data.arrayBuffer());
        const nome = `${String(r.data_chamada || r.created_at || "").slice(0, 10)}_${r.ficheiro_nome || r.ficheiro_path.split("/").pop()}`;
        const fileId = await uploadGravacao(r.tipo, r.entidade_id, bytes, nome, data.type || "audio/mp4");
        if (!fileId) throw new Error("upload Drive falhou");
        await pool.query(`UPDATE ${r.tabela} SET drive_file_id = $1, ficheiro_path = NULL WHERE id = $2`, [fileId, r.id]);
        await removeFromStorage(GRAVACOES_BUCKET, r.ficheiro_path);
        out.movidas++;
      } catch (e) { out.falhas.push(`${r.id}: ${(e as Error).message}`); }
    }
    const { rows: [n] } = await pool.query(
      `SELECT (SELECT COUNT(*) FROM consultor_gravacoes WHERE ${pendentes}) + (SELECT COUNT(*) FROM investidor_gravacoes WHERE ${pendentes}) AS n`);
    out.restantes = Number(n.n);
    return c.json(out);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/gravacoes/:id/audio", async (c: any) => {
  try {
    if (!(await soAssociados(c))) return c.json(SO_ASSOCIADOS, 403);
    await ensureGravacoesDriveCol();
    const id = c.req.param("id");
    const tabela = await tabelaDaGravacao(pool, id);
    const { rows: [g] } = await pool.query(`SELECT ficheiro_path, drive_file_id FROM ${tabela} WHERE id = $1`, [id]);
    if (!g?.ficheiro_path && g?.drive_file_id) return c.json({ url: null, drive: true });
    if (!g?.ficheiro_path || !supabase) return c.json({ url: null });
    const { data } = await supabase.storage.from(GRAVACOES_BUCKET).createSignedUrl(g.ficheiro_path, 60 * 60);
    return c.json({ url: data?.signedUrl || null });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/consultores/:id/avaliacao", async (c: any) => {
  try {
    if (!(await soAssociados(c))) return c.json(SO_ASSOCIADOS, 403);
    const d = await lerAvaliacaoConsultor(pool, c.req.param("id"));
    if (!d) return c.json({ error: "Consultor nao encontrado" }, 404);
    return c.json(d);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/avaliacoes/:id", async (c: any) => {
  try {
    if (!(await soAssociados(c))) return c.json(SO_ASSOCIADOS, 403);
    const d = await lerAvaliacao(pool, c.req.param("id"));
    if (!d) return c.json({ error: "Avaliação não encontrada" }, 404);
    return c.json(d);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/avaliacoes/:id/validar", async (c: any) => {
  try {
    const u = await soAssociados(c);
    if (!u) return c.json(SO_ASSOCIADOS, 403);
    const body = await c.req.json().catch(() => ({}));
    return c.json(await validarAvaliacao(pool, c.req.param("id"), body, u));
  } catch (e) { return c.json({ error: (e as Error).message }, 400); }
});

app.post("/avaliacoes/:id/descartar", async (c: any) => {
  try {
    if (!(await soAssociados(c))) return c.json(SO_ASSOCIADOS, 403);
    return c.json(await descartarAvaliacao(pool, c.req.param("id")));
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.patch("/compromissos/:id", async (c: any) => {
  try {
    if (!(await soAssociados(c))) return c.json(SO_ASSOCIADOS, 403);
    const body = await c.req.json().catch(() => ({}));
    return c.json(await atualizarCompromisso(pool, c.req.param("id"), body));
  } catch (e) { return c.json({ error: (e as Error).message }, 400); }
});

app.get("/parametros-classificacao", async (c: any) => {
  try {
    if (!(await soAssociados(c))) return c.json(SO_ASSOCIADOS, 403);
    return c.json(await lerParametros(pool));
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.put("/parametros-classificacao", async (c: any) => {
  try {
    const u = await soAssociados(c);
    if (!u) return c.json(SO_ASSOCIADOS, 403);
    const body = await c.req.json().catch(() => ({}));
    return c.json(await guardarParametros(pool, body?.valores || {}, u));
  } catch (e) { return c.json({ error: (e as Error).message }, 400); }
});

app.get("/rede-consultores", async (c: any) => {
  try {
    if (!(await soAssociados(c))) return c.json(SO_ASSOCIADOS, 403);
    return c.json(await painelRede(pool));
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Eliminação a pedido do consultor: áudio, transcrições e citações.
app.post("/consultores/:id/apagar-dados-gravacao", async (c: any) => {
  try {
    const u = await soAssociados(c);
    if (!u) return c.json(SO_ASSOCIADOS, 403);
    const remover = (p: string) => removeFromStorage(GRAVACOES_BUCKET, p);
    return c.json(await apagarDadosGravacoes(pool, c.req.param("id"), remover, u));
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Qualificação da oportunidade: recalcular (automática) ou corrigir à mão.
app.get("/oportunidades/:imovelId/qualificacao", async (c: any) => {
  try {
    if (!(await soAssociados(c))) return c.json(SO_ASSOCIADOS, 403);
    return c.json(await atualizarQualificacao(pool, c.req.param("imovelId")));
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.patch("/oportunidades/:imovelId/qualificacao", async (c: any) => {
  try {
    const u = await soAssociados(c);
    if (!u) return c.json(SO_ASSOCIADOS, 403);
    const body = await c.req.json().catch(() => ({}));
    return c.json(await corrigirQualificacao(pool, c.req.param("imovelId"), body, u));
  } catch (e) { return c.json({ error: (e as Error).message }, 400); }
});

// ── KPIs de chamadas (SOP 2) ──────────────────────────────────
const round1 = (n: number) => Math.round(n * 10) / 10;
const SINTOMA_AMOSTRA_MIN = 10;

// Leitura de funil por sintoma (SOP 2, Seccao 7). Os limiares (40%, 7 pontos)
// sao um ponto de partida razoavel, nao valores-alvo oficiais do SOP — o
// proprio documento nao define metas numericas, so a logica de diagnostico.
function diagnosticarFunil(kpis: Record<string, number | null>, amostras: Record<string, number>) {
  const out: { sintoma: string; severidade: string; texto: string }[] = [];
  if (amostras.cold_total >= SINTOMA_AMOSTRA_MIN && kpis.taxa_contacto != null && kpis.taxa_contacto < 40) {
    out.push({ sintoma: "Taxa de contacto baixa", severidade: "media",
      texto: "Boa amostra de Cold Calls mas atendimento baixo — provavel problema de horario das chamadas, nao do guiao." });
  }
  if (amostras.cold_atendeu >= SINTOMA_AMOSTRA_MIN && kpis.taxa_contacto != null && kpis.taxa_contacto >= 40
      && kpis.taxa_passagem_discovery != null && kpis.taxa_passagem_discovery < 40) {
    out.push({ sintoma: "Passagem a Discovery baixa", severidade: "alta",
      texto: "Bom atendimento mas poucas Discovery Calls agendadas — provavel problema na abertura ou na pergunta de qualificacao da Cold Call." });
  }
  if (amostras.discovery_total >= SINTOMA_AMOSTRA_MIN && kpis.pontuacao_media_qualificacao != null && kpis.pontuacao_media_qualificacao < 7) {
    out.push({ sintoma: "Pontuacao de qualificacao sistematicamente baixa", severidade: "alta",
      texto: "Discovery Call provavelmente cortada cedo demais — reforcar os 3 blocos (Objectivo, Motivo Real, Desafios)." });
  }
  if (amostras.close_total >= 5 && kpis.pontuacao_media_qualificacao != null && kpis.pontuacao_media_qualificacao >= 8
      && kpis.taxa_fecho != null && kpis.taxa_fecho < 40) {
    out.push({ sintoma: "Taxa de fecho baixa com boa qualificacao", severidade: "alta",
      texto: "O problema esta na Close Call (ancoragem, tratamento de objeccoes), nao na Discovery." });
  }
  return out;
}

// KPIs agregados + diagnostico de funil (SOP 2, Framework de Metricas Simplificado).
app.get("/gravacoes/kpis", async (c: any) => {
  try {
    const desde = c.req.query("desde") || "1970-01-01";
    const ate = c.req.query("ate") || "2999-12-31";
    // Presenca de campo, nao "tipo_chamada = X": a mesma chamada cobre muitas
    // vezes mais do que uma fase (cold call que passa logo a discovery), por
    // isso uma linha pode contar para varios KPIs ao mesmo tempo.
    const { rows: [r] } = await pool.query(
      `WITH base AS (
        SELECT * FROM consultor_gravacoes WHERE tipo_chamada IS NOT NULL AND data_chamada BETWEEN $1 AND $2
      ), por_consultor AS (
        SELECT consultor_id,
          MIN(data_chamada) FILTER (WHERE cc_resultado IS NOT NULL) AS inicio,
          MAX(data_chamada) FILTER (WHERE cl_resultado IS NOT NULL OR pp_compromisso_confirmado IS NOT NULL) AS fim
        FROM base GROUP BY consultor_id
      )
      SELECT
        COUNT(*) FILTER (WHERE cc_resultado IS NOT NULL) AS cold_total,
        COUNT(*) FILTER (WHERE cc_resultado = 'atendeu') AS cold_atendeu,
        COUNT(*) FILTER (WHERE dc_pontuacao_total IS NOT NULL) AS discovery_total,
        AVG(dc_pontuacao_total) AS dc_media,
        COUNT(*) FILTER (WHERE cl_resultado IS NOT NULL) AS close_total,
        COUNT(*) FILTER (WHERE cl_resultado = 'aceite') AS close_aceite,
        COUNT(DISTINCT consultor_id) FILTER (WHERE pp_compromisso_confirmado IS NOT NULL OR pp_criterios_pesquisa_enviados IS NOT NULL) AS pivot_contactados,
        COUNT(DISTINCT consultor_id) FILTER (WHERE pp_compromisso_confirmado = true) AS pivot_confirmados,
        (SELECT AVG(EXTRACT(EPOCH FROM (fim::timestamptz - inicio::timestamptz)) / 86400.0)
         FROM por_consultor WHERE inicio IS NOT NULL AND fim IS NOT NULL AND fim >= inicio) AS tempo_medio_ciclo_dias
      FROM base`,
      [desde, ate],
    );
    const amostras = {
      cold_total: Number(r.cold_total) || 0,
      cold_atendeu: Number(r.cold_atendeu) || 0,
      discovery_total: Number(r.discovery_total) || 0,
      close_total: Number(r.close_total) || 0,
      pivot_contactados: Number(r.pivot_contactados) || 0,
    };
    const kpis = {
      taxa_contacto: amostras.cold_total ? round1(amostras.cold_atendeu / amostras.cold_total * 100) : null,
      taxa_passagem_discovery: amostras.cold_atendeu ? round1(amostras.discovery_total / amostras.cold_atendeu * 100) : null,
      pontuacao_media_qualificacao: r.dc_media != null ? round1(Number(r.dc_media)) : null,
      taxa_fecho: amostras.close_total ? round1(Number(r.close_aceite) / amostras.close_total * 100) : null,
      tempo_medio_ciclo_dias: r.tempo_medio_ciclo_dias != null ? round1(Number(r.tempo_medio_ciclo_dias)) : null,
      taxa_conversao_parceiro: amostras.pivot_contactados ? round1(Number(r.pivot_confirmados) / amostras.pivot_contactados * 100) : null,
    };
    return c.json({ periodo: { desde, ate }, kpis, amostras, diagnostico: diagnosticarFunil(kpis, amostras) });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Registo de chamadas (SOP 2), filtravel — usado na tabela da aba de Administracao.
app.get("/gravacoes", async (c: any) => {
  try {
    const desde = c.req.query("desde");
    const ate = c.req.query("ate");
    const tipoChamada = c.req.query("tipo_chamada");
    const consultorId = c.req.query("consultor_id");
    const conds = ["g.tipo_chamada IS NOT NULL"];
    const params: any[] = [];
    if (desde) { params.push(desde); conds.push(`g.data_chamada >= $${params.length}`); }
    if (ate) { params.push(ate); conds.push(`g.data_chamada <= $${params.length}`); }
    if (tipoChamada) { params.push(tipoChamada); conds.push(`g.tipo_chamada = $${params.length}`); }
    if (consultorId) { params.push(consultorId); conds.push(`g.consultor_id = $${params.length}`); }
    const { rows } = await pool.query(
      `SELECT g.*, c.nome AS consultor_nome, i.nome AS imovel_nome
       FROM consultor_gravacoes g
       LEFT JOIN consultores c ON c.id = g.consultor_id
       LEFT JOIN imoveis i ON i.id = g.imovel_id
       WHERE ${conds.join(" AND ")}
       ORDER BY g.data_chamada DESC, g.created_at DESC
       LIMIT 200`,
      params,
    );
    return c.json(rows);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Preparação das calls com investidores (SOP 4) ───────────
// Documento de preparação por tarefa de call; tipo calculado pelo histórico.
// Lógica em _shared/preparacaoCall.ts; texto gerado no Mac (fila IA).
async function prepararProximaCall(investidorId: string) {
  try {
    const { rows } = await pool.query(
      `SELECT id FROM tarefas WHERE origem_tipo = 'investidor' AND origem_id = $1 AND origem_campo = 'proximo_contacto'
         AND COALESCE(arquivada, false) = false`, [investidorId]);
    for (const t of rows) await prepararCall(pool, t.id, { gerar: true });
  } catch (e) { console.error("[preparacao]", (e as Error).message); }
}
const semPortalInvestidor = async (c: any, next: any) =>
  (await resolveCrmUser(c))?.role === "investidor" ? c.json({ error: "Sem acesso" }, 403) : next();
app.use("/preparacao-calls", requireModule("crm.investidores"));
app.use("/preparacao-calls/*", requireModule("crm.investidores"));
const diaQ = (v: any, fb: string) => (/^\d{4}-\d{2}-\d{2}$/.test(v || "") ? v : fb);
// Preparação da semana: cada um vê as calls que agendou; admin pode pedir ?todas=1.
async function agendadoPorDe(c: any) {
  const u = await resolveCrmUser(c);
  if (c.req.query("todas") === "1" && (!u || u.role === "admin")) return null;
  return u?.id || null;
}
function semanaAtual() {
  const d = new Date(); const dow = (d.getUTCDay() + 6) % 7;
  const seg = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - dow));
  const dom = new Date(seg.getTime() + 6 * 86400000);
  return { desde: seg.toISOString().slice(0, 10), ate: dom.toISOString().slice(0, 10) };
}

app.get("/preparacao-calls", async (c: any) => {
  try {
    const s = semanaAtual();
    return c.json(await preparacoesSemana(pool, { desde: diaQ(c.req.query("desde"), s.desde), ate: diaQ(c.req.query("ate"), s.ate), agendadoPor: await agendadoPorDe(c) }));
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/preparacao-calls/pdf", async (c: any) => {
  try {
    const s = semanaAtual();
    const periodo = { desde: diaQ(c.req.query("desde"), s.desde), ate: diaQ(c.req.query("ate"), s.ate) };
    const tarefa = c.req.query("tarefa");
    // PDF de uma só call (botão no documento): sem filtro de quem agendou.
    const dados = await preparacoesSemana(pool, { ...periodo, agendadoPor: tarefa ? null : await agendadoPorDe(c) });
    if (tarefa) dados.preparacoes = dados.preparacoes.filter((p: any) => p.tarefa_id === tarefa);
    const u = await resolveCrmUser(c);
    const buffer = await streamToBuffer(generatePreparacaoCallsPDF(dados, { preparadoPara: u?.nome || null }));
    return c.body(buffer, 200, {
      "Content-Type": "application/pdf",
      "Content-Disposition": pdfDisposition(c, `Preparacao_Calls_Investidores_${periodo.desde}_${periodo.ate}.pdf`),
    });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/preparacao-calls/tarefa/:tarefaId", async (c: any) => {
  try {
    const p = await lerPreparacao(pool, c.req.param("tarefaId"));
    if (!p) return c.json({ error: "Esta tarefa não é uma call com investidor" }, 404);
    return c.json(p);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/preparacao-calls/tarefa/:tarefaId/regenerar", async (c: any) => {
  try {
    const p = await prepararCall(pool, c.req.param("tarefaId"), { gerar: true, forcar: true });
    if (!p) return c.json({ error: "Esta tarefa não é uma call com investidor" }, 404);
    return c.json(await lerPreparacao(pool, c.req.param("tarefaId"), { criar: false }));
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.patch("/preparacao-calls/tarefa/:tarefaId/tipo", async (c: any) => {
  try {
    const { tipo } = await c.req.json().catch(() => ({}));
    await corrigirTipoCall(pool, c.req.param("tarefaId"), tipo);
    return c.json(await lerPreparacao(pool, c.req.param("tarefaId"), { criar: false }));
  } catch (e) { return c.json({ error: (e as Error).message }, 400); }
});

// ── Preparação de chamada por investidor (SOP 23 v3.1, botão "Preparar chamada") ──
// Lógica em _shared/preparacaoChamada.ts; prompts em ./prompts (static_files). Texto gerado no Mac (fila IA).
const lerPromptsPrepChamada = async () => ({
  template: await Deno.readTextFile(new URL(`./prompts/${PROMPT_PREP_CHAMADA}`, import.meta.url)),
  anexoA: await Deno.readTextFile(new URL(`./prompts/${ANEXO_A_PREP_CHAMADA}`, import.meta.url)),
});
app.get("/investidores/:id/preparacao-chamada", semPortalInvestidor, async (c: any) => {
  try { return c.json(await lerPreparacaoChamada(pool, c.req.param("id"), { tipo: c.req.query("tipo") || null })); }
  catch (e) { return c.json({ error: (e as Error).message }, 500); }
});
app.post("/investidores/:id/gerar-preparacao", semPortalInvestidor, async (c: any) => {
  const id = c.req.param("id");
  try {
    const body = await c.req.json().catch(() => ({}));
    const u = await resolveCrmUser(c);
    const out = await pedirPreparacao(pool, {
      investidorId: id, quemConduz: body?.quem_conduz || u?.nome || null, geradoPor: u?.nome || c.get("user")?.email || null,
      tipoChamada: body?.tipo_chamada || null, forcar: !!body?.forcar, ...(await lerPromptsPrepChamada()),
    });
    if (!out) return c.json({ error: "Investidor não encontrado" }, 404);
    return c.json(out);
  } catch (e) {
    console.error("[preparacao-chamada]", id, (e as Error).message);
    return c.json({ error: (e as Error).message }, 500);
  }
});

app.get("/investidores/:id/preparacoes", semPortalInvestidor, async (c: any) => {
  try { return c.json(await preparacoesDoInvestidor(pool, c.req.param("id"))); }
  catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Calls agendadas deste investidor para ligar à gravação (últimos 14 dias até amanhã).
app.get("/investidores/:id/calls-para-gravacao", semPortalInvestidor, async (c: any) => {
  try { return c.json(await callsParaGravacao(pool, c.req.param("id"))); }
  catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Fila de contactos marcados com investidores, de hoje em diante, por hora:
// alimenta o botão «Seguinte» da ficha (passar de chamada em chamada sem a Agenda).
// ?dia=AAAA-MM-DD: só os contactos desse dia; sem dia, de hoje em diante.
app.get("/investidores-fila-contactos", semPortalInvestidor, async (c: any) => {
  try {
    const q = c.req.query("dia") || "";
    const dia = /^\d{4}-\d{2}-\d{2}$/.test(q) ? q : null;
    const filtroDia = dia ? "COALESCE(data_limite, LEFT(inicio, 10)) = $1"
      : "COALESCE(data_limite, LEFT(inicio, 10)) >= (NOW() AT TIME ZONE 'Europe/Lisbon')::date::text";
    const { rows } = await pool.query(`SELECT f.*, i.nome FROM (
      SELECT DISTINCT ON (origem_id) origem_id AS id, COALESCE(inicio, data_limite) AS quando, id AS tarefa_id, categoria
      FROM tarefas WHERE origem_tipo = 'investidor' AND origem_campo = 'proximo_contacto' AND COALESCE(arquivada, false) = false
        AND ${filtroDia}
      ORDER BY origem_id, created_at DESC) f JOIN investidores i ON i.id = f.id ORDER BY f.quando, f.id`, dia ? [dia] : []);
    return c.json(rows);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/investidores/:id/tipo-chamada-sugerido", semPortalInvestidor, async (c: any) => {
  try { return c.json(await tipoChamadaSugerido(pool, c.req.param("id"))); }
  catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Preenchimento automático da ficha (calls e reuniões) ─────
// Lógica em _shared/autopreenchimento.ts; extração corrida no Mac (fila IA).
const soCrmInvestidores = requireModule("crm.investidores");
app.use("/campos-ia/*", soCrmInvestidores);
app.use("/autopreenchimento/*", soCrmInvestidores);

// ── Classificação A–D pelo scorecard da discovery (SOP 23, 4.10) ──
// Regra em _shared/classeInvestidor.js; BD em _shared/classificacaoInvestidor.ts.
app.get("/investidores/:id/classificacao", semPortalInvestidor, soCrmInvestidores, async (c: any) => {
  try { return c.json(await lerClassificacaoInvestidor(pool, c.req.param("id"))); }
  catch (e) { return c.json({ error: (e as Error).message }, 400); }
});
app.post("/investidores/:id/scorecard-discovery", semPortalInvestidor, soCrmInvestidores, async (c: any) => {
  try {
    const user = await resolveCrmUser(c).catch(() => null);
    const body = await c.req.json().catch(() => ({}));
    return c.json(await guardarScorecardDiscovery(pool, c.req.param("id"), body, user));
  } catch (e) { return c.json({ error: (e as Error).message }, 400); }
});
app.post("/investidores/:id/validar-classificacao", semPortalInvestidor, soCrmInvestidores, async (c: any) => {
  try {
    const user = await resolveCrmUser(c).catch(() => null);
    const body = await c.req.json().catch(() => ({}));
    return c.json(await validarClassificacaoInvestidor(pool, c.req.param("id"), body, user));
  } catch (e) { return c.json({ error: (e as Error).message }, 400); }
});

app.get("/investidores/:id/campos-ia", semPortalInvestidor, async (c: any) => {
  try { return c.json(await camposIADoInvestidor(pool, c.req.param("id"))); }
  catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/chamadas-investidores/:id/revisao", soCrmInvestidores, async (c: any) => {
  try {
    const r = await revisaoGravacao(pool, c.req.param("id"));
    if (!r) return c.json({ error: "Chamada nao encontrada" }, 404);
    return c.json(r);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/chamadas-investidores/:id/confirmar-registo", soCrmInvestidores, async (c: any) => {
  try {
    const r = await confirmarRegistoGravacao(pool, c.req.param("id"));
    if (!r) return c.json({ error: "Chamada nao encontrada" }, 404);
    return c.json(r);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/chamadas-investidores/:id/extrair", soCrmInvestidores, async (c: any) => {
  try {
    const p = await pedirExtracao(pool, `gravacao:${c.req.param("id")}`);
    if (!p) return c.json({ error: "Chamada sem transcrição" }, 400);
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

for (const [acao, fn] of [["aceitar", aceitarSugestao], ["rejeitar", rejeitarSugestao], ["reverter", reverterCampo]] as const) {
  app.post(`/campos-ia/:id/${acao}`, async (c: any) => {
    try { return c.json(await (fn as any)(pool, c.req.param("id"), await resolveCrmUser(c))); }
    catch (e) { return c.json({ error: (e as Error).message }, 400); }
  });
}

app.post("/autopreenchimento/backfill", async (c: any) => {
  try {
    const u = await resolveCrmUser(c);
    if (u && u.role !== "admin") return c.json({ error: "Só administradores" }, 403);
    return c.json(await pedirBackfill(pool));
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/autopreenchimento/relatorio", async (c: any) => {
  try { return c.json(await relatorioBackfill(pool)); }
  catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Chamadas gravadas com investidores (SOP 23) ──────────────
// Mesmo fluxo das gravacoes dos consultores (bucket "Gravacoes", worker
// Whisper local), mas avaliadas contra o SOP 23. A gravação pode ficar ligada
// à call agendada (tarefa_id): tipo e data vêm dela e a tarefa fica concluída. Logica em chamadasInvestidor.ts.
app.post("/investidores/:id/chamadas", async (c: any) => {
  try {
    const _rl = await checkUploadLimit(c, 10, 60 * 60 * 1000); if (_rl) return _rl;
    await ensureInvestidorGravacoesTable(pool);
    const investidorId = c.req.param("id");
    const { rows: [inv] } = await pool.query("SELECT id FROM investidores WHERE id = $1", [investidorId]);
    if (!inv) return c.json({ error: "Investidor nao encontrado" }, 404);

    const form = await c.req.formData();
    const fileRaw = form.get("audio");
    const file = fileRaw instanceof File ? fileRaw : null;
    if (!file) return c.json({ error: "Escolhe o ficheiro de audio da chamada" }, 400);
    assertSafeUpload(file, 200 * 1024 * 1024, AUDIO_ALLOWED_EXT);
    if (!supabase) return c.json({ error: "Storage indisponivel" }, 503);

    const id = crypto.randomUUID();
    const ext = (file.name.match(/\.[a-z0-9]+$/i)?.[0] || ".mp3").toLowerCase();
    const storagePath = `investidores/${investidorId}/${id}${ext}`;
    await uploadPrivate(GRAVACOES_BUCKET, storagePath, new Uint8Array(await file.arrayBuffer()), file.type || "application/octet-stream");

    const daTarefa = await dadosDaTarefaParaGravacao(pool, investidorId, String(form.get("tarefa_id") || "") || null);
    const tipo = daTarefa?.tipo || (TIPOS_CHAMADA_INV.includes(String(form.get("tipo_chamada"))) ? String(form.get("tipo_chamada")) : "cold_call");
    const dataChamada = daTarefa?.data || (/^\d{4}-\d{2}-\d{2}$/.test(String(form.get("data_chamada") || "")) ? String(form.get("data_chamada")) : new Date().toISOString().slice(0, 10));
    const u = await resolveCrmUser(c);
    const now = new Date().toISOString();
    const { rows: [row] } = await pool.query(
      `INSERT INTO investidor_gravacoes (id, investidor_id, tipo_chamada, titulo, data_chamada, realizada_por, ficheiro_path, ficheiro_nome, estado, created_at, updated_at, tarefa_id, interacao_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pendente',$9,$9,$10,$11) RETURNING *`,
      [id, investidorId, tipo, daTarefa?.titulo || `${tipo === "follow_up" ? "Recontacto" : tipo === "oportunidade" ? "Chamada de oportunidade" : tipo === "discovery" ? "Discovery" : "Cold call"} ${dataChamada}`, dataChamada,
       u?.nome || u?.email || null, storagePath, file.name, now, daTarefa?.tarefa_id || null, String(form.get("interacao_id") || "") || null],
    );
    if (daTarefa?.tarefa_id) await concluirTarefaDaGravacao(pool, daTarefa.tarefa_id);
    return c.json(row);
  } catch (e) {
    console.error("[chamadas investidor upload]", (e as Error).message);
    return c.json({ error: (e as Error).message }, 500);
  }
});

// Importação semanal do Dictafone (scripts/importar-dictafone.mjs, chave interna).
// O nome do ficheiro identifica o investidor; a gravação liga-se à call agendada.
app.get("/gravacoes/investidores/match", async (c: any) => {
  try { return c.json(await investidorPorNomeFicheiro(pool, c.req.query("nome") || "")); }
  catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/gravacoes/investidores/importar", async (c: any) => {
  try {
    await ensureInvestidorGravacoesTable(pool);
    const form = await c.req.formData();
    const fileRaw = form.get("audio");
    const file = fileRaw instanceof File ? fileRaw : null;
    const nome = String(form.get("nome") || "");
    const dia = String(form.get("data_gravacao") || "");
    if (!file) return c.json({ error: "Falta o audio" }, 400);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dia)) return c.json({ error: "data_gravacao invalida" }, 400);
    assertSafeUpload(file, 200 * 1024 * 1024, AUDIO_ALLOWED_EXT);
    if (!supabase) return c.json({ error: "Storage indisponivel" }, 503);

    const m = await investidorPorNomeFicheiro(pool, nome);
    if (!m.investidor) return c.json({ ok: false, motivo: m.erro, candidatos: m.candidatos || [] });
    const inv = m.investidor;
    const ja = await gravacaoJaImportada(pool, inv.id, file.name, dia);
    if (ja) return c.json({ ok: true, duplicado: true, investidor: inv, gravacao_id: ja.id, tarefa_id: ja.tarefa_id });
    // Sem call agendada perto da data: cria a chamada no dia da gravação.
    const call = (await callAgendadaParaGravacao(pool, inv.id, dia)) || (await criarCallParaGravacao(pool, inv, dia));

    const daTarefa = await dadosDaTarefaParaGravacao(pool, inv.id, call.id);
    if (!daTarefa) return c.json({ ok: false, investidor: inv, motivo: "Call agendada encontrada, mas sem dados da tarefa para ligar a gravacao" });
    const id = crypto.randomUUID();
    const ext = (file.name.match(/\.[a-z0-9]+$/i)?.[0] || ".m4a").toLowerCase();
    const storagePath = `investidores/${inv.id}/${id}${ext}`;
    await uploadPrivate(GRAVACOES_BUCKET, storagePath, new Uint8Array(await file.arrayBuffer()), file.type || "audio/mp4");
    const now = new Date().toISOString();
    const { rows: [row] } = await pool.query(
      `INSERT INTO investidor_gravacoes (id, investidor_id, tipo_chamada, titulo, data_chamada, realizada_por, ficheiro_path, ficheiro_nome, estado, created_at, updated_at, tarefa_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'pendente',$9,$9,$10) RETURNING id, tipo_chamada, titulo, data_chamada`,
      [id, inv.id, daTarefa.tipo, daTarefa.titulo, dia, "Dictafone (importacao semanal)", storagePath, file.name, now, daTarefa.tarefa_id],
    );
    await concluirTarefaDaGravacao(pool, daTarefa.tarefa_id);
    return c.json({ ok: true, investidor: inv, tarefa: call, gravacao: row });
  } catch (e) {
    console.error("[importar dictafone]", (e as Error).message);
    return c.json({ error: (e as Error).message }, 500);
  }
});

app.get("/investidores/:id/chamadas", async (c: any) => {
  try {
    await ensureInvestidorGravacoesTable(pool);
    const { rows } = await pool.query(
      `SELECT * FROM investidor_gravacoes WHERE investidor_id = $1 ORDER BY data_chamada DESC, created_at DESC`,
      [c.req.param("id")],
    );
    return c.json(rows);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Registo manual (fonte de verdade): editar ou "aceitar sugestao" da IA.
app.patch("/chamadas-investidores/:id/registo", async (c: any) => {
  try {
    await ensureInvestidorGravacoesTable(pool);
    const id = c.req.param("id");
    const { rows: [current] } = await pool.query("SELECT * FROM investidor_gravacoes WHERE id = $1", [id]);
    if (!current) return c.json({ error: "Chamada nao encontrada" }, 404);
    const body = await c.req.json().catch(() => ({}));
    const r = sanitizeRegistoInvestidor(body || {}, current);
    const tipo = TIPOS_CHAMADA_INV.includes(body?.tipo_chamada) ? body.tipo_chamada : current.tipo_chamada;
    const dataChamada = /^\d{4}-\d{2}-\d{2}$/.test(body?.data_chamada || "") ? body.data_chamada : current.data_chamada;
    const fonte = body?.registo_fonte === "ia_sugestao_confirmada" ? "ia_sugestao_confirmada" : "manual";
    const { rows: [row] } = await pool.query(
      `UPDATE investidor_gravacoes SET resultado = $2, proximo_passo = $3, temperatura = $4, data_follow_up = $5, notas = $6,
         tipo_chamada = $7, data_chamada = $8, registo_fonte = $9, registo_confirmado_em = $10, updated_at = $10
       WHERE id = $1 RETURNING *`,
      [id, r.resultado, r.proximo_passo, r.temperatura, r.data_follow_up, r.notas, tipo, dataChamada, fonte, new Date().toISOString()],
    );
    return c.json(row);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/chamadas-investidores/:id/analisar", async (c: any) => {
  try {
    await ensureInvestidorGravacoesTable(pool);
    return c.json(await pedirAnaliseInvestidor(pool, c.req.param("id")));
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.delete("/chamadas-investidores/:id", async (c: any) => {
  try {
    await ensureInvestidorGravacoesTable(pool);
    await ensureGravacoesDriveCol();
    const { rows: [g] } = await pool.query("SELECT ficheiro_path, drive_file_id FROM investidor_gravacoes WHERE id = $1", [c.req.param("id")]);
    if (!g) return c.json({ error: "Chamada nao encontrada" }, 404);
    if (g.ficheiro_path) await removeFromStorage(GRAVACOES_BUCKET, g.ficheiro_path);
    if (g.drive_file_id) moverParaElementosApagados(g.drive_file_id).catch(() => {});
    await pool.query("DELETE FROM investidor_gravacoes WHERE id = $1", [c.req.param("id")]);
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

const periodoChamadas = (c: any) => ({
  desde: /^\d{4}-\d{2}-\d{2}$/.test(c.req.query("desde") || "") ? c.req.query("desde") : "1970-01-01",
  ate: /^\d{4}-\d{2}-\d{2}$/.test(c.req.query("ate") || "") ? c.req.query("ate") : "2999-12-31",
});

app.get("/chamadas-investidores/relatorio", async (c: any) => {
  try { return c.json(await relatorioChamadasInvestidores(pool, periodoChamadas(c))); }
  catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Síntese guardada do período (null se nunca foi pedida). Gerar = pôr em fila
// para o Mac; o frontend volta a ler até ficar concluída.
app.get("/chamadas-investidores/sintese", async (c: any) => {
  try { return c.json(await lerSinteseInvestidores(pool, periodoChamadas(c))); }
  catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/chamadas-investidores/sintese", async (c: any) => {
  try { return c.json(await pedirSinteseInvestidores(pool, periodoChamadas(c))); }
  catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Relatório PDF de uma chamada (análise SOP 23).
app.get("/chamadas-investidores/:id/relatorio-pdf", async (c: any) => {
  try {
    await ensureInvestidorGravacoesTable(pool);
    const { rows: [g] } = await pool.query("SELECT * FROM investidor_gravacoes WHERE id = $1", [c.req.param("id")]);
    if (!g) return c.json({ error: "Chamada nao encontrada" }, 404);
    if (!g.analise) return c.json({ error: "Chamada ainda sem analise" }, 400);
    const { rows: [inv] } = await pool.query("SELECT * FROM investidores WHERE id = $1", [g.investidor_id]);
    const buffer = await streamToBuffer(generateChamadaInvestidorPDF(g, inv || {}));
    const nome = String(inv?.nome || "Investidor").normalize("NFD").replace(/[^A-Za-z0-9]+/g, "_");
    return c.body(buffer, 200, { "Content-Type": "application/pdf", "Content-Disposition": pdfDisposition(c, `Relatorio_Chamada_${nome}_${String(g.data_chamada).slice(0, 10)}.pdf`) });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/chamadas-investidores/relatorio/pdf", async (c: any) => {
  try {
    const periodo = periodoChamadas(c);
    const rel = await relatorioChamadasInvestidores(pool, periodo);
    const s = await lerSinteseInvestidores(pool, periodo);
    const sintese = s?.sintese || null;
    const buffer = await streamToBuffer(generateChamadasInvestidoresPDF(rel, sintese));
    return c.body(buffer, 200, {
      "Content-Type": "application/pdf",
      "Content-Disposition": pdfDisposition(c, `Relatorio_Chamadas_Investidores_${periodo.desde}_${periodo.ate}.pdf`),
    });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/investidores/:id/interacoes", async (c: any) => {
  try {
    const { rows } = await pool.query(
      `SELECT * FROM investidor_interacoes WHERE investidor_id = $1 ORDER BY data_hora DESC`,
      [c.req.param("id")],
    );
    return c.json(rows);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Interaccoes por imovel — port de routes.js 1155-1165 ──
app.get("/imoveis/:id/interacoes", async (c: any) => {
  try {
    const { rows } = await pool.query(
      `SELECT ci.*, c.nome as consultor_nome FROM consultor_interacoes ci
       LEFT JOIN consultores c ON c.id = ci.consultor_id
       WHERE ci.imovel_id = $1 ORDER BY ci.data_hora DESC`,
      [c.req.param("id")],
    );
    return c.json(rows);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Follow-up do imóvel (bloco "Próximos passos") — port de routes.js ──
// Porta única do follow-up: grava data e motivo, agenda logo a tarefa 'A fazer'
// (agendarFollowUpImovelManual) e trata da fase — fora de Pendentes e das
// fases de follow-up, agendar um follow-up passa o imóvel para a fase de
// follow-up com o motivo como justificação (faseAoAgendarFollowUp).
app.get("/imoveis/:id/follow-up", async (c: any) => {
  try {
    const imovel = await Imoveis.getById(c.req.param("id"));
    if (!imovel) return c.json({ error: "Não encontrado" }, 404);
    const { rows: tarefas } = await pool.query(
      `SELECT id, tarefa, status, data_limite, inicio, funcionario, created_at FROM tarefas
       WHERE origem_tipo = 'imovel' AND origem_id = $1 AND origem_campo = 'data_follow_up'
       ORDER BY COALESCE(data_limite, inicio) DESC, created_at DESC`,
      [c.req.param("id")],
    );
    const { rows: historico } = await pool.query(
      `SELECT id, data, resultado, motivo, proxima_data, autor FROM imovel_follow_ups
       WHERE imovel_id = $1 ORDER BY data DESC, created_at DESC`,
      [c.req.param("id")],
    );
    return c.json({ data_follow_up: imovel.data_follow_up, motivo_follow_up: imovel.motivo_follow_up, tarefas, historico });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/imoveis/:id/follow-up", async (c: any) => {
  try {
    const { data, motivo, sem_sucesso, quando, destino, juntar, mover_contacto } = await c.req.json().catch(() => ({}));
    // juntar: o imóvel entra no contacto já marcado ao consultor, sem data própria.
    // mover_contacto: o contacto já marcado ao consultor passa para esta data.
    if (!juntar && !/^\d{4}-\d{2}-\d{2}$/.test(data || "")) return c.json({ error: "Data do follow-up é obrigatória" }, 400);
    if (quando && isNaN(new Date(quando).getTime())) return c.json({ error: "Hora do follow-up inválida" }, 400);
    if (sem_sucesso && !(motivo || "").trim()) return c.json({ error: "Indica o motivo do follow-up sem sucesso" }, 400);
    const id = c.req.param("id");
    const imovel = await Imoveis.getById(id);
    if (!imovel) return c.json({ error: "Não encontrado" }, 404);
    const fase = faseAoAgendarFollowUp(imovel.estado, destino);
    if (!fase.aplica) return c.json({ error: "Imóvel com negócio fechado: o acompanhamento faz-se no Departamento de Obras, não há follow-up" }, 400);
    if (fase.mover && !(motivo || "").trim()) return c.json({ error: `Indica o motivo: é a justificação da passagem para «${fase.mover}»` }, 400);
    if (fase.mover && !juntar && data < new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Lisbon' })) return c.json({ error: "A data tem de ser hoje ou depois: entrar na fase pede um passo à frente" }, 400);
    // Imóvel com consultor: o follow-up é um assunto do contacto com ele (um
    // só próximo contacto por pessoa), não uma tarefa do imóvel. Sem sucesso
    // também: fica no histórico do imóvel e o contacto passa para a nova data.
    const user = await resolveCrmUser(c);
    if (imovel.consultor_id && sem_sucesso) {
      await registarFollowUpFeito(id, { resultado: "Sem sucesso", motivo, proximaData: data, user });
    }
    const noContacto = imovel.consultor_id
      ? await juntarImovelAoContacto(pool, id, { data: juntar ? null : data, quando: juntar ? null : quando, mover: !!mover_contacto || !!sem_sucesso, user })
      : null;
    if (juntar && !noContacto) return c.json({ error: "O consultor não tem contacto marcado: indica a data" }, 400);
    const patch: Record<string, any> = { data_follow_up: noContacto ? noContacto.data : data };
    if (motivo !== undefined) patch.motivo_follow_up = (motivo || "").trim() || null;
    if (fase.mover) patch.estado = fase.mover;
    const item = await Imoveis.update(id, patch);
    if (fase.mover && item) emSegundoPlano(HOOKS_IMOVEIS.onUpdate(item, { estado: fase.mover }).catch((e: any) => console.error("[hook] follow-up imoveis:", e.message)));
    const tarefaId = noContacto
      ? noContacto.tarefa_id
      : await agendarFollowUpImovelManual(id, { semSucesso: !!sem_sucesso, motivo, quando: quando || null, user });
    return c.json({ ok: true, tarefa_id: tarefaId, estado: fase.mover || null, consultor: noContacto?.consultor || null, data_contacto: noContacto?.data || null });
  } catch (e) { return c.json({ error: (e as Error).message }, 400); }
});

// ── Contacto único por pessoa (bloco "Próximos passos" do consultor e do
// investidor) e o seu reflexo na ficha do imóvel — port de routes.js. Ver
// ../_shared/contactoPessoa.ts.
for (const [rota, tipo] of [["consultores", "consultor"], ["investidores", "investidor"], ["parceiros", "parceiro"]]) {
  app.get(`/${rota}/:id/contacto`, async (c: any) => {
    try {
      // O investidor com acesso ao portal lê o seu próprio registo, mas não as
      // notas internas dos contactos.
      if ((await resolveCrmUser(c))?.role === "investidor") return c.json({ error: "Sem acesso" }, 403);
      const r = await lerContactoPessoa(pool, tipo, c.req.param("id"));
      if (!r) return c.json({ error: "Não encontrado" }, 404);
      return c.json(r);
    } catch (e) { return c.json({ error: (e as Error).message }, 500); }
  });
  app.post(`/${rota}/:id/contacto/agendar`, async (c: any) => {
    try {
      const { data, quando, assuntos, tipo_contacto } = await c.req.json().catch(() => ({}));
      const tarefaId = await agendarContactoPessoa(pool, tipo, c.req.param("id"), { data, quando: quando || null, assuntos, tipoContacto: tipo_contacto || null, user: await resolveCrmUser(c) });
      if (!tarefaId) return c.json({ error: "Não encontrado" }, 404);
      // Call com investidor: tipo pelo histórico + preparação (fila IA no Mac).
      if (tipo === "investidor") await prepararCall(pool, tarefaId, { gerar: true }).catch((e: any) => console.error("[preparacao]", e.message));
      return c.json({ ok: true, tarefa_id: tarefaId });
    } catch (e) { return c.json({ error: (e as Error).message }, 400); }
  });
  app.post(`/${rota}/:id/contacto/registar`, async (c: any) => {
    try {
      const body = await c.req.json().catch(() => ({}));
      const r = await registarContactoPessoa(pool, tipo, c.req.param("id"), { ...body, user: await resolveCrmUser(c) });
      if (!r) return c.json({ error: "Não encontrado" }, 404);
      if (tipo === "investidor") await prepararProximaCall(c.req.param("id"));
      return c.json({ ok: true, ...r });
    } catch (e) { return c.json({ error: (e as Error).message }, 400); }
  });
  app.post(`/${rota}/:id/contacto/nota`, async (c: any) => {
    try {
      const body = await c.req.json().catch(() => ({}));
      const nid = await anotarPessoa(pool, tipo, c.req.param("id"), { notas: body?.notas, quando: body?.quando || null, user: await resolveCrmUser(c) });
      if (!nid) return c.json({ error: "Não encontrado" }, 404);
      return c.json({ ok: true, id: nid });
    } catch (e) { return c.json({ error: (e as Error).message }, 400); }
  });
  app.put(`/${rota}/:id/contacto/historico/:hid`, async (c: any) => {
    try {
      const body = await c.req.json().catch(() => ({}));
      const ok = await editarContacto(pool, tipo, c.req.param("id"), c.req.param("hid"), body || {});
      if (!ok) return c.json({ error: "Não encontrado" }, 404);
      return c.json({ ok: true });
    } catch (e) { return c.json({ error: (e as Error).message }, 400); }
  });
  app.delete(`/${rota}/:id/contacto/historico/:hid`, async (c: any) => {
    try {
      const ok = await apagarContacto(pool, tipo, c.req.param("id"), c.req.param("hid"));
      if (!ok) return c.json({ error: "Não encontrado" }, 404);
      return c.json({ ok: true });
    } catch (e) { return c.json({ error: (e as Error).message }, 400); }
  });
}

app.get("/imoveis/:id/contactos", async (c: any) => {
  try {
    const r = await lerContactosDoImovel(pool, c.req.param("id"));
    if (!r) return c.json({ error: "Não encontrado" }, 404);
    return c.json(r);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Próximos passos do imóvel (bloco no topo da ficha) — port de routes.js ──
// As tarefas em aberto ligadas ao imóvel são o registo do que está agendado
// (chamada, visita, follow-up): não há campos de data paralelos.
app.get("/imoveis/:id/proximos-passos", async (c: any) => {
  try {
    const { rows } = await pool.query(
      `SELECT id, tarefa, categoria, status, inicio, data_limite, origem_campo, funcionario FROM tarefas
       WHERE origem_tipo = 'imovel' AND origem_id = $1 AND status != 'Concluída' AND COALESCE(arquivada, false) = false
       ORDER BY COALESCE(inicio, data_limite) ASC`,
      [c.req.param("id")],
    );
    return c.json(rows);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/imoveis/:id/proximos-passos", async (c: any) => {
  try {
    const { tipo, quando, data, juntar, mover_contacto, tipo_chamada } = await c.req.json().catch(() => ({}));
    if (tipo !== "chamada") return c.json({ error: "Tipo de passo inválido" }, 400);
    // data (só o dia) serve para o contacto com o consultor; a chamada do próprio imóvel pede hora.
    const soDia = /^\d{4}-\d{2}-\d{2}$/.test(data || "") && !quando;
    if (!juntar && !soDia && (!quando || isNaN(new Date(quando).getTime()))) return c.json({ error: "Data e hora são obrigatórias" }, 400);
    // Imóvel com consultor: a chamada é o contacto com ele (um só por pessoa),
    // com o imóvel como assunto. juntar / mover_contacto: ver a rota do follow-up.
    const noContacto = await juntarImovelAoContacto(pool, c.req.param("id"), {
      data: juntar ? null : soDia ? data : new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon" }).format(new Date(quando)),
      quando: juntar || soDia ? null : quando, mover: !!mover_contacto, user: await resolveCrmUser(c),
    });
    if (noContacto) return c.json({ ok: true, tarefa_id: noContacto.tarefa_id, consultor: noContacto.consultor, data_contacto: noContacto.data });
    if (juntar) return c.json({ error: "O consultor não tem contacto marcado: indica a data" }, 400);
    if (soDia) return c.json({ error: "Data e hora são obrigatórias" }, 400);
    // Cold Call ou Discovery Call: o escolhido, ou o sugerido pela fase do imóvel.
    const { rows: [im] } = await pool.query("SELECT estado FROM imoveis WHERE id = $1", [c.req.param("id")]);
    const chamadas: Record<string, { nome: string; categoria: string }> = CHAMADAS_IMOVEL;
    const chamada = chamadas[tipo_chamada] || chamadas[chamadaSugerida(im?.estado)];
    const tarefaId = await agendarPassoImovel({
      imovelId: c.req.param("id"), campo: "proxima_chamada", prefixo: chamada.nome, categoria: chamada.categoria,
      quando, horas: 0.25, user: await resolveCrmUser(c),
    });
    if (!tarefaId) return c.json({ error: "Imóvel não encontrado" }, 404);
    return c.json({ ok: true, tarefa_id: tarefaId });
  } catch (e) { return c.json({ error: (e as Error).message }, 400); }
});

// Passo feito: conclui a tarefa. Uma chamada feita fica também como a data da
// última chamada do imóvel; um follow-up feito entra no histórico de follow-ups.
app.put("/imoveis/:id/proximos-passos/:tarefaId", async (c: any) => {
  try {
    const { rows: [t] } = await pool.query(
      `UPDATE tarefas SET status = 'Concluída', updated_at = NOW()
       WHERE id = $1 AND origem_tipo = 'imovel' AND origem_id = $2 RETURNING id, origem_campo`,
      [c.req.param("tarefaId"), c.req.param("id")],
    );
    if (!t) return c.json({ error: "Passo não encontrado" }, 404);
    if (t.origem_campo === "proxima_chamada") {
      await Imoveis.update(c.req.param("id"), { data_chamada: new Date().toISOString().slice(0, 10) });
    }
    if (t.origem_campo === "data_follow_up") {
      await registarFollowUpFeito(c.req.param("id"), { resultado: "Feito", user: await resolveCrmUser(c) });
    }
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 400); }
});

app.get("/imoveis/:id/gravacoes", async (c: any) => {
  try {
    await ensureGravacoesTable();
    const { rows } = await pool.query(
      `SELECT * FROM consultor_gravacoes WHERE imovel_id = $1 ORDER BY data_chamada DESC, created_at DESC`,
      [c.req.param("id")],
    );
    return c.json(rows);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Extrair fotos de link (scrapePhotosFromLink) — port de routes.js 1168-1185 ──
app.post("/imoveis/:id/scrape-fotos", async (c: any) => {
  const id = c.req.param("id");
  try {
    const imovel = await Imoveis.getById(id);
    if (!imovel) return c.json({ error: "Imóvel não encontrado" }, 404);

    const body = await c.req.json().catch(() => ({}));
    const url = body.url || imovel.link;
    if (!url) return c.json({ error: 'Nenhum link fornecido. Enviar { url: "..." } ou preencher o campo link do imóvel.' }, 400);

    const scraped = await scrapePhotosFromLink(url, id);
    if (scraped.length === 0) return c.json({ ok: true, fotos: [], message: "Nenhuma foto encontrada no link." });

    const fotos = imovel.fotos ? JSON.parse(imovel.fotos) : [];
    fotos.push(...scraped);
    await Imoveis.update(id, { fotos: JSON.stringify(fotos) });

    return c.json({ ok: true, extraidas: scraped.length, fotos });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Alerta por email quando o espelho de um upload no Drive falha (rede, quota,
// configuração) — antes era só um console.error, ninguém sabia.
async function alertarFalhaUploadDrive(contexto: string, nomeFicheiro: string): Promise<void> {
  try {
    const text = `O espelho no Google Drive do ficheiro "${nomeFicheiro}" (${contexto}) falhou. O ficheiro está guardado no Storage do CRM, mas não foi copiado para o Drive — pode ser preciso repetir o upload ou verificar a configuração da integração.`;
    await sendEmail(`Falha no espelho Drive — ${nomeFicheiro}`, `<p>${text}</p>`, { to: "somniumprs@gmail.com", text });
  } catch (e) { console.error("[drive] Erro ao enviar alerta de falha de upload:", (e as Error).message); }
}

// ── Upload de fotos (multer/Supabase Storage) — port de routes.js 1188-1228 ──
// Multipart (multer array 'fotos', 20) → Hono formData + uploadPublic.
app.post("/imoveis/:id/fotos", async (c: any) => {
  const id = c.req.param("id");
  try {
    const _rl = await checkUploadLimit(c); if (_rl) return _rl;
    const form = await c.req.formData();
    const files = form.getAll("fotos").filter((f: any): f is File => f instanceof File);
    if (!files.length) return c.json({ error: "Nenhum ficheiro recebido (limite 15MB por ficheiro)" }, 400);
    const folder = form.get("folder") === "documentos" ? "documentos" : undefined;
    // Slot opcional: liga o ficheiro a um item da checklist canónica de
    // documentação. Múltiplos ficheiros podem partilhar o mesmo slot.
    const slotRaw = form.get("slot");
    const slot = typeof slotRaw === "string" && slotRaw.trim() ? slotRaw.trim() : undefined;
    const imovel = await Imoveis.getById(id);
    if (!imovel) return c.json({ error: "Imóvel não encontrado" }, 404);

    for (const file of files) assertSafeUpload(file);

    let fotos = imovel.fotos ? JSON.parse(imovel.fotos) : [];
    const driveJobs: Promise<unknown>[] = [];
    for (const file of files) {
      const bytes = new Uint8Array(await file.arrayBuffer());
      // Storage keys do Supabase rejeitam caracteres não-ASCII (ç, ã, espaços, etc.).
      // Usar só UUID + extensão; o nome original fica preservado em `name`.
      const ext = file.name?.match(/\.[^.]+$/)?.[0] || "";
      const storagePath = `imoveis/${id}/${crypto.randomUUID()}${ext}`;
      const filePath = await uploadPublic("Imoveis", storagePath, bytes, file.type || "application/octet-stream");

      const fotoEntry: any = {
        id: crypto.randomUUID(),
        name: file.name,
        path: filePath,
        type: file.type,
        size: file.size,
        uploaded_at: new Date().toISOString(),
        ...(folder ? { folder } : {}),
        ...(slot ? { slot } : {}),
      };

      // Espelho no Google Drive (fonte primária continua a ser o Storage)
      if (driveConfigured()) {
        driveJobs.push(
          uploadUserFileToFolder(id, bytes, file.name || `ficheiro${ext}`, {
            isPhoto: folder !== "documentos",
            mimeType: file.type || "application/octet-stream",
          }).then((driveFileId: string | null) => {
            if (driveFileId) { fotoEntry.drive_file_id = driveFileId; return; }
            alertarFalhaUploadDrive(imovel.nome || id, file.name);
          }).catch((e: Error) => {
            console.error("[drive] espelho upload:", e.message);
            alertarFalhaUploadDrive(imovel.nome || id, file.name);
          }),
        );
      }

      fotos.push(fotoEntry);
    }
    await Imoveis.update(id, { fotos: JSON.stringify(fotos) });
    // Best-effort: espelho no Drive não bloqueia o sucesso da resposta
    if (driveJobs.length) await Promise.allSettled(driveJobs);
    return c.json({ ok: true, fotos });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Análise documental por IA (Claude) — port de routes.js 1235-1370 ──
// Analisa um documento legal e devolve JSON estruturado. Persiste a análise
// no array imoveis.documentacao_analise (upsert por doc_id).
const DOC_MEDIA: Record<string, { kind: string; media: string }> = {
  ".pdf": { kind: "document", media: "application/pdf" },
  ".jpg": { kind: "image", media: "image/jpeg" },
  ".jpeg": { kind: "image", media: "image/jpeg" },
  ".png": { kind: "image", media: "image/png" },
  ".webp": { kind: "image", media: "image/webp" },
};
// Fallback por mimetype quando a extensão do nome/path não é fiável.
const CT_MEDIA: Record<string, { kind: string; media: string }> = {
  "application/pdf": { kind: "document", media: "application/pdf" },
  "image/jpeg": { kind: "image", media: "image/jpeg" },
  "image/jpg": { kind: "image", media: "image/jpeg" },
  "image/png": { kind: "image", media: "image/png" },
  "image/webp": { kind: "image", media: "image/webp" },
};
// Resolve o bloco de media (kind/media_type) por extensão ou, em alternativa, por mimetype.
function resolveDocMedia(ext: string, ...contentTypes: (string | null)[]) {
  if (ext && DOC_MEDIA[ext]) return DOC_MEDIA[ext];
  for (const ct of contentTypes) {
    const norm = String(ct || "").split(";")[0].trim().toLowerCase();
    if (CT_MEDIA[norm]) return CT_MEDIA[norm];
  }
  return null;
}
// A IA pode devolver valido como string; normaliza para true|false|'warning'.
// Resolve os bytes + extensão do documento, vindo do form (File) ou de um path/url.
// Versao Hono: aceita File do form OU body.path (url http -> fetch; paths de
// disco sao ignorados, ja nao existem em Edge Functions).
async function resolveDocBuffer(
  file: File | null,
  bodyPath: string | null,
  bodyName: string | null,
): Promise<{ bytes: Uint8Array; ext: string; name: string; contentType: string | null } | null> {
  if (file) {
    assertSafeUpload(file, 20 * 1024 * 1024);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const ext = (file.name?.match(/\.[a-z0-9]+$/i)?.[0] || "").toLowerCase();
    return { bytes, ext, name: file.name, contentType: file.type || null };
  }
  const p = bodyPath;
  if (!p) return null;
  const ext = ((bodyName || p).split("?")[0].match(/\.[a-z0-9]+$/i)?.[0] || "").toLowerCase();
  if (/^https?:\/\//i.test(p)) {
    assertPublicHttpUrl(p); // SSRF: nunca deixar apontar para localhost/rede privada/metadata
    const r = await fetch(p);
    if (!r.ok) throw new Error(`Não foi possível obter o ficheiro (${r.status})`);
    return { bytes: new Uint8Array(await r.arrayBuffer()), ext, name: bodyName || p.split("/").pop() || "documento", contentType: r.headers.get("content-type") };
  }
  // Paths de disco do servidor antigo nao existem nas Edge Functions.
  throw new Error("Caminho inválido (apenas File do upload ou URL http são suportados)");
}

app.post("/imoveis/:id/documentos/analise", async (c: any) => {
  const id = c.req.param("id");
  try {
    const _rl = await checkUploadLimit(c, 60, 60 * 60 * 1000); if (_rl) return _rl; // protege a fila do Mac
    const imovel = await Imoveis.getById(id);
    if (!imovel) return c.json({ error: "Imóvel não encontrado" }, 404);

    // O frontend envia JSON (analise por path); multipart e suportado como fallback.
    let file: File | null = null;
    let bodyPath: string | null = null;
    let bodyName: string | null = null;
    let bodyFotoId: string | null = null;
    let bodyTipoImovel: string | null = null;
    let bodyType: string | null = null;
    let bodyDriveFileId: string | null = null;
    const contentType = c.req.header("content-type") || "";
    if (contentType.includes("application/json")) {
      const body = await c.req.json().catch(() => ({}));
      bodyPath = typeof body.path === "string" ? body.path : null;
      bodyName = typeof body.name === "string" ? body.name : null;
      bodyFotoId = typeof body.fotoId === "string" ? body.fotoId : null;
      bodyTipoImovel = typeof body.tipoImovel === "string" ? body.tipoImovel : null;
      bodyType = typeof body.type === "string" ? body.type : null;
      bodyDriveFileId = typeof body.driveFileId === "string" ? body.driveFileId : null;
    } else {
      const form = await c.req.formData();
      const fichRaw = form.get("ficheiro");
      file = fichRaw instanceof File ? fichRaw : null;
      bodyPath = typeof form.get("path") === "string" ? form.get("path") as string : null;
      bodyName = typeof form.get("name") === "string" ? form.get("name") as string : null;
      bodyFotoId = typeof form.get("fotoId") === "string" ? form.get("fotoId") as string : null;
      bodyTipoImovel = typeof form.get("tipoImovel") === "string" ? form.get("tipoImovel") as string : null;
      bodyType = typeof form.get("type") === "string" ? form.get("type") as string : null;
      bodyDriveFileId = typeof form.get("driveFileId") === "string" ? form.get("driveFileId") as string : null;
    }

    let doc;
    if (bodyDriveFileId) {
      // Documento que vive no Google Drive — download autenticado (o link público não serve).
      try {
        const df = await downloadDriveFile(bodyDriveFileId);
        const ext = (df.name?.match(/\.[a-z0-9]+$/i)?.[0] || "").toLowerCase();
        doc = { bytes: df.bytes, ext, name: df.name || bodyName || "documento", contentType: df.mimeType };
      } catch (e) { return c.json({ error: (e as Error).message }, 400); }
    } else {
      try { doc = await resolveDocBuffer(file, bodyPath, bodyName); }
      catch (e) { return c.json({ error: (e as Error).message }, 400); }
    }
    if (!doc?.bytes?.length) return c.json({ error: "Nenhum documento para analisar (PDF, JPG ou PNG)." }, 400);

    const meta = resolveDocMedia(doc.ext, bodyType, doc.contentType);
    if (!meta) return c.json({ error: "Formato não suportado. Usa PDF, JPG, JPEG, PNG ou WEBP." }, 400);
    if (doc.bytes.length > 15 * 1024 * 1024) return c.json({ error: "Ficheiro demasiado grande (máx. 15MB)." }, 400);

    // Agente «extrator-documentos» (_shared/extratorDocumentos.ts), corrido no Mac
    // (fila IA, plano Claude): o ficheiro vai para o Storage privado, o Claude
    // só o lê e a plataforma preenche os campos vazios em aplicarDocumentoImovel.
    const tipoImovel = bodyTipoImovel || imovel.predio_tipo || imovel.tipologia || "";
    const tmpPath = `ia-fila/${crypto.randomUUID()}${doc.ext || (meta.kind === "document" ? ".pdf" : ".jpg")}`;
    await uploadPrivate(GRAVACOES_BUCKET, tmpPath, doc.bytes, meta.media);
    const fotoId = bodyFotoId || null;
    await enfileirarIA(pool, {
      tipo: "documento_imovel", ref_id: `${id}:${fotoId || tmpPath}`, modelo: MODELO_EXTRATOR,
      prompt: `${PROMPT_EXTRATOR}\n\n${contextoImovel(tipoImovel)}`,
      ficheiro: { bucket: GRAVACOES_BUCKET, path: tmpPath, nome: doc.name, temporario: true },
      contexto: { imovel_id: id, fotoId, nome_ficheiro: doc.name },
    });
    return c.json({ ok: true, em_fila: true, fotoId });
  } catch (e) {
    console.error(`[documentos/analise imovel=${id}] FALHOU:`, (e as Error).message);
    return c.json({ error: (e as Error).message || "Falha na análise do documento." }, 500);
  }
});

// Estado da análise de um documento em fila (o frontend lê até concluir).
app.get("/imoveis/:id/documentos/analise/estado/:fotoId", async (c: any) => {
  try {
    const id = c.req.param("id");
    const fila = await estadoIA(pool, "documento_imovel", `${id}:${c.req.param("fotoId")}`);
    const imovel = await Imoveis.getById(id);
    return c.json({
      estado: fila?.estado || null, erro: fila?.erro || null,
      documentacao_analise: Array.isArray(imovel?.documentacao_analise) ? imovel.documentacao_analise : [],
    });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Aplicador da fila IA: grava a análise do documento e preenche a ficha.
async function aplicarDocumentoImovel(pedido: any, texto: string) {
  const { imovel_id, fotoId, nome_ficheiro } = pedido.contexto || {};
  const extracao = lerExtracao(texto);
  if (!extracao) throw new Error("A IA devolveu uma resposta ilegível.");
  // Lê a ficha agora: outra análise pode ter gravado entretanto.
  const fresco = await Imoveis.getById(imovel_id);
  if (!fresco) throw new Error("Imóvel não encontrado");
  const preenchidos = camposParaFicha(extracao, fresco);
  const entry = {
    fotoId: fotoId || null,
    nome_ficheiro,
    ...paraAnalise(extracao),
    preenchidos: nomesPreenchidos(preenchidos),
    analyzed_at: new Date().toISOString(),
  };
  await ensureColumn("imoveis", "documentacao_analise JSONB DEFAULT '[]'");
  const atual = Array.isArray(fresco.documentacao_analise) ? fresco.documentacao_analise : [];
  const next = [...atual.filter((a: any) => !(entry.fotoId && a.fotoId === entry.fotoId)), entry];
  await Imoveis.update(imovel_id, { documentacao_analise: JSON.stringify(next), ...preenchidos });
  // Caderneta com afetação mista: VPT e % de comércio/serviços seguem para a
  // análise ativa, que é recalculada (IMT a 6,5% na parte não habitacional).
  if (/caderneta/i.test(String(extracao.tipo_documento || ""))) {
    const mista = afetacaoMista(extracao);
    if (mista) {
      await recalcAnaliseAfetacao(imovel_id, mista).catch((e: any) => console.error("[analise/afetacao]", (e as Error).message));
      entry.preenchidos.push(`afetação mista (${mista.perc_servicos}% comércio/serviços)`);
    }
  }
  return { fotoId: entry.fotoId, preenchidos: entry.preenchidos };
}

// Caderneta com afetação mista: grava VPT + perc_servicos na análise ativa e
// recalcula (IMT, stress tests e CAEP, se houver).
async function recalcAnaliseAfetacao(imovelId: string, mista: { vpt: number; perc_servicos: number }) {
  const { rows: [analise] } = await pool.query(
    "SELECT * FROM analises WHERE imovel_id = $1 AND activa = true LIMIT 1",
    [imovelId],
  );
  if (!analise) return;
  const inputs: any = { ...analise, vpt: mista.vpt, perc_servicos: mista.perc_servicos };
  const calculados = calcAnalise(inputs);
  const stress = calcStressTests(inputs);
  const caepCfg = analise.caep ? (typeof analise.caep === "string" ? JSON.parse(analise.caep) : analise.caep) : null;
  const caep: any = caepCfg ? calcCAEP(inputs, caepCfg) : null;
  if (caep && caepCfg.investidores_fonte) caep.investidores_fonte = caepCfg.investidores_fonte;
  const now = new Date().toISOString();
  const updates: any = { vpt: mista.vpt, perc_servicos: mista.perc_servicos, ...paraGravar(calculados), stress_tests: stress, versao: (analise.versao || 1) + 1, updated_at: now };
  if (caep) updates.caep = caep;
  const entries = Object.entries(updates);
  const sets = entries.map(([k], i) => `${k} = $${i + 1}`);
  const params: any[] = entries.map(([, v]) => typeof v === "object" && v !== null ? JSON.stringify(v) : v);
  params.push(analise.id);
  await pool.query(`UPDATE analises SET ${sets.join(", ")} WHERE id = $${params.length}`, params);
  await pool.query(
    "UPDATE imoveis SET roi = $1, roi_anualizado = $2, updated_at = $3 WHERE id = $4",
    [calculados.retorno_total ?? null, calculados.retorno_anualizado ?? null, now, imovelId],
  );
  await propagarParaImovel(imovelId, calculados, inputs, caep).catch((e: any) => console.error("[analise/afetacao propagar]", (e as Error).message));
}

// ── Remover analise documental (Imoveis CRUD + JSON) — port de routes.js 1373-1382 ──
app.delete("/imoveis/:id/documentos/analise/:fotoId", async (c: any) => {
  try {
    const imovel = await Imoveis.getById(c.req.param("id"));
    if (!imovel) return c.json({ error: "Imóvel não encontrado" }, 404);
    await ensureColumn("imoveis", "documentacao_analise JSONB DEFAULT '[]'");
    const atual = Array.isArray(imovel.documentacao_analise) ? imovel.documentacao_analise : [];
    const next = atual.filter((a: any) => a.fotoId !== c.req.param("fotoId"));
    await Imoveis.update(c.req.param("id"), { documentacao_analise: JSON.stringify(next) }, { regiaoActiva: c.get("regiaoActiva") });
    return c.json({ ok: true, documentacao_analise: next });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Mover ficheiro entre categorias (fotos <-> documentos) — port de routes.js 1385-1397 ──
app.put("/imoveis/:id/fotos/:fotoId/mover", async (c: any) => {
  try {
    const imovel = await Imoveis.getById(c.req.param("id"));
    if (!imovel) return c.json({ error: "Imóvel não encontrado" }, 404);
    const { folder } = await c.req.json().catch(() => ({}));
    if (!["fotos", "documentos"].includes(folder)) return c.json({ error: "Pasta inválida" }, 400);

    const fotos = imovel.fotos ? JSON.parse(imovel.fotos) : [];
    const updated = fotos.map((f: any) => f.id === c.req.param("fotoId") ? { ...f, folder } : f);
    await Imoveis.update(c.req.param("id"), { fotos: JSON.stringify(updated) });
    return c.json({ ok: true, fotos: updated });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Upload da imagem de localizacao — port de routes.js 1400-1422 ──
// Multipart (multer single 'imagem') → Hono parseBody + uploadPublic.
// ── Deal breakers do imóvel (painel do Comercial) — port de routes.js ──
app.get("/imoveis/:id/deal-breakers", async (c: any) => {
  try {
    const dados = await carregarDadosEntrada((sql: string, p: unknown[]) => pool.query(sql, p), c.req.param("id"));
    if (!dados) return c.json({ error: "Imóvel não encontrado" }, 404);
    return c.json(painelRequisitos(dados, dados.imovel.estado));
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/imoveis/:id/localizacao", async (c: any) => {
  const id = c.req.param("id");
  try {
    const body = await c.req.parseBody();
    const file = body["imagem"] as File | undefined;
    if (!file || typeof file === "string") {
      return c.json({ error: "Nenhum ficheiro válido (JPG, PNG, WEBP até 15MB)" }, 400);
    }
    const imovel = await Imoveis.getById(id);
    if (!imovel) return c.json({ error: "Imóvel não encontrado" }, 404);

    const ext = (file.name?.match(/\.[a-z0-9]+$/i)?.[0] || ".png");
    const storagePath = `imoveis/${id}/localizacao_${Date.now()}${ext}`;
    const filePath = await uploadPublic(
      "Imoveis", storagePath, new Uint8Array(await file.arrayBuffer()), file.type || "image/png",
    );
    await Imoveis.update(id, { localizacao_imagem: filePath });
    return c.json({ ok: true, localizacao_imagem: filePath });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Apagar imagem de localizacao — port de routes.js 1424-1436 ──
app.delete("/imoveis/:id/localizacao", async (c: any) => {
  const id = c.req.param("id");
  try {
    const imovel = await Imoveis.getById(id);
    if (!imovel) return c.json({ error: "Imóvel não encontrado" }, 404);
    const url = imovel.localizacao_imagem;
    if (url && supabase && url.includes("supabase.co/storage/")) {
      const match = url.match(/\/storage\/v1\/object\/public\/Imoveis\/(.+)$/);
      if (match) await supabase.storage.from("Imoveis").remove([match[1]]).catch(() => {});
    }
    await Imoveis.update(id, { localizacao_imagem: null });
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Apagar foto (Supabase Storage remove + JSON) — port de routes.js 1438-1458 ──
app.delete("/imoveis/:id/fotos/:fotoId", async (c: any) => {
  const id = c.req.param("id");
  const fotoId = c.req.param("fotoId");
  try {
    const imovel = await Imoveis.getById(id);
    if (!imovel) return c.json({ error: "Imóvel não encontrado" }, 404);

    const fotos = imovel.fotos ? JSON.parse(imovel.fotos) : [];
    const foto = fotos.find((f: any) => f.id === fotoId);

    // Apagar do Supabase Storage se for URL do Supabase
    if (foto && foto.path?.includes("supabase.co/storage/")) {
      const match = foto.path.match(/\/storage\/v1\/object\/public\/Imoveis\/(.+)$/);
      if (match) await removeFromStorage("Imoveis", match[1]);
    }
    // Em vez de deixar o espelho no Drive órfão (ou apagá-lo), move para
    // "Elementos apagados do CRM" — fica histórico do que já existiu.
    if (foto?.drive_file_id) {
      moverParaElementosApagados(foto.drive_file_id).catch(() => {});
    }

    const filtered = fotos.filter((f: any) => f.id !== fotoId);
    // Apagar em cascata a análise de IA associada a este ficheiro — senão
    // fica órfã na ficha, sem documento nenhum por trás.
    const analiseAtual = Array.isArray(imovel.documentacao_analise) ? imovel.documentacao_analise : [];
    const analiseFiltrada = analiseAtual.filter((a: any) => a.fotoId !== fotoId);
    await Imoveis.update(id, {
      fotos: JSON.stringify(filtered),
      ...(analiseFiltrada.length !== analiseAtual.length ? { documentacao_analise: JSON.stringify(analiseFiltrada) } : {}),
    });
    return c.json({ ok: true, fotos: filtered });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Listar ficheiros do Google Drive do imovel (port routes.js ~1461) ──
app.get("/imoveis/:id/drive-files", async (c: any) => {
  try {
    const imovel = await Imoveis.getById(c.req.param("id"));
    if (!imovel) return c.json({ error: "Imóvel não encontrado" }, 404);
    if (!imovel.drive_folder_id) return c.json({ files: [], fotos: [], documentos: [], configured: false });
    if (!driveConfigured()) return c.json({ files: [], fotos: [], documentos: [], configured: false });
    return c.json(await listImovelFiles(imovel.drive_folder_id));
  } catch (e) {
    console.error("[drive] list files error:", (e as Error).message);
    return c.json({ files: [], fotos: [], documentos: [], configured: false, error: (e as Error).message });
  }
});

// Leitura do anexo de uma despesa com o extrator (auditoria D3), corrida no Mac
// (fila IA, plano Claude): guarda o resumo no anexo (documentos[].leitura) e
// preenche os campos vazios da despesa em aplicarFaturaDespesa. Formato não
// suportado: o anexo fica, sem leitura.
async function lerAnexoDespesa(despesaId: string, docId: string, bucket: string, storagePath: string, nome: string, mime: string, tamanho: number) {
  if (!tamanho || tamanho > 15 * 1024 * 1024) return;
  if (!resolveDocMedia((nome.match(/\.[a-z0-9]+$/i)?.[0] || "").toLowerCase(), mime)) return;
  try {
    await enfileirarIA(pool, {
      tipo: "fatura_despesa", ref_id: `${despesaId}:${docId}`, modelo: MODELO_EXTRATOR,
      prompt: `${PROMPT_EXTRATOR}\n\n${contextoDespesa()}`,
      ficheiro: { bucket, path: storagePath, nome },
      contexto: { despesa_id: despesaId, doc_id: docId },
    });
  } catch (e) { console.warn("[despesas] leitura do anexo:", (e as Error).message); }
}

async function aplicarFaturaDespesa(pedido: any, texto: string) {
  const { despesa_id, doc_id } = pedido.contexto || {};
  const ex = lerExtracao(texto);
  if (!ex) throw new Error("A IA devolveu uma resposta ilegível.");
  const leitura = leituraDaFatura(ex);
  // Relê a despesa: pode ter mudado enquanto a IA lia.
  const d = await Despesas.getById(despesa_id);
  if (!d) throw new Error("Despesa não encontrada");
  const aviso = avisoDeValor(leitura, d);
  if (aviso) leitura.avisos.push(aviso);
  const docs = documentosDe(d).map((x: any) => (x.id === doc_id ? { ...x, leitura } : x));
  const campos: any = camposDaDespesa(leitura, d);
  // Fatura em moeda estrangeira: regista na moeda e converte para EUR ao câmbio do dia.
  if (leitura.moeda && leitura.moeda !== "EUR" && leitura.total != null && leitura.total > 0 && !(Number(d.valor_moeda) > 0) && !(valorDespesa(d) > 0)) {
    try {
      const m = await camposMoeda(leitura.moeda, leitura.total as number, d.data || leitura.data);
      Object.assign(campos, m);
    } catch (e) { leitura.avisos.push(`Câmbio ${leitura.moeda} indisponível: ${(e as Error).message}`); }
  }
  // Rascunho criado a partir da fatura: a descrição provisória passa a ser o fornecedor.
  if (d.por_rever && leitura.fornecedor && (!d.movimento || d.movimento === RASCUNHO_FATURA)) campos.movimento = leitura.fornecedor;
  const sets = ["documentos = $1", ...Object.keys(campos).map((k, i) => `${k} = $${i + 2}`), "updated_at = NOW()"];
  await pool.query(`UPDATE despesas SET ${sets.join(", ")} WHERE id = $${Object.keys(campos).length + 2}`,
    [JSON.stringify(docs), ...Object.values(campos), despesa_id]);
  return { despesa_id, preenchidos: nomesDaDespesa(campos) };
}

// ── Upload de documentos para despesas (multer/Storage) — port de routes.js 1523-1542 ──
// Multipart (multer single 'file') → Hono formData + uploadPublic (bucket "despesas").
app.post("/despesas/:id/upload", async (c: any) => {
  const id = c.req.param("id");
  try {
    const _rl = await checkUploadLimit(c); if (_rl) return _rl;
    const form = await c.req.formData();
    const fRaw = form.get("file");
    const file = fRaw instanceof File ? fRaw : null;
    if (!file) return c.json({ error: "Ficheiro inválido (PDF, JPG, PNG até 10MB)" }, 400);
    assertSafeUpload(file, 10 * 1024 * 1024);
    const despesa = await Despesas.getById(id);
    if (!despesa) return c.json({ error: "Despesa não encontrada" }, 404);

    const bytes = new Uint8Array(await file.arrayBuffer());
    // Sanitizar nome para chave do Storage (sem acentos, espaços, parênteses) — file.name original fica em docs.name
    const safeName = file.name
      .normalize("NFD").replace(/[\u0300-\u036f]/g, "")  // remover acentos (ã→a, à→a)
      .replace(/[^a-zA-Z0-9._-]/g, "_")                  // restantes chars inválidos → _
      .replace(/_+/g, "_");                              // colapsar __ repetidos
    const storagePath = `despesas/${id}/${crypto.randomUUID()}_${safeName}`;
    const filePath = await uploadPublic("despesas", storagePath, bytes, file.type || "application/octet-stream");

    const docs = despesa.documentos ? JSON.parse(despesa.documentos) : [];
    docs.push({
      id: crypto.randomUUID(),
      name: file.name,
      path: filePath,
      type: file.type,
      size: file.size,
      uploaded_at: new Date().toISOString(),
    });
    await Despesas.update(id, { documentos: JSON.stringify(docs) });
    // Espelho no Google Drive ("06 Financeiro" do imóvel), como no upload do projecto.
    if (driveConfigured()) {
      try {
        await uploadComprovativoToFolder(id, bytes, file.name, file.type || "application/octet-stream");
      } catch (e) { console.error("[drive] espelho documento despesa:", (e as Error).message); }
    }
    await lerAnexoDespesa(id, docs[docs.length - 1].id, "despesas", storagePath, file.name, file.type, bytes.length);
    return c.json({ ok: true, documentos: docs, leitura: null, preenchidos: [], leitura_em_fila: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Apagar documento de despesa (Despesas CRUD + JSON) — port de routes.js 1544-1555 ──
app.delete("/despesas/:id/upload/:docId", async (c: any) => {
  try {
    const id = c.req.param("id");
    const docId = c.req.param("docId");
    const despesa = await Despesas.getById(id);
    if (!despesa) return c.json({ error: "Despesa não encontrada" }, 404);

    const docs = despesa.documentos ? JSON.parse(despesa.documentos) : [];
    const filtered = docs.filter((d: any) => d.id !== docId);
    await Despesas.update(id, { documentos: JSON.stringify(filtered) });
    return c.json({ ok: true, documentos: filtered });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Dashboard stats — port de routes.js 1557-1560 ──
app.get("/stats", async (c: any) => {
  try { return c.json(await getDashboardStats({ regiao: c.get("regiaoActiva") })); }
  catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Reunioes (Fireflies) — port de routes.js 1563-1593 ──
// Coluna relatorio_path (migração 0068) — as migrações não são auto-aplicadas em produção.
let _reunioesRelatorioPathEnsured = false;
async function ensureReunioesRelatorioPath() {
  if (_reunioesRelatorioPathEnsured) return;
  await pool.query("ALTER TABLE reunioes ADD COLUMN IF NOT EXISTS relatorio_path TEXT");
  _reunioesRelatorioPathEnsured = true;
}

app.get("/reunioes", async (c: any) => {
  try {
    await ensureReunioesRelatorioPath();
    const entidade_tipo = c.req.query("entidade_tipo");
    const entidade_id = c.req.query("entidade_id");
    const limit = c.req.query("limit") ?? "50";
    let query = "SELECT id, fireflies_id, titulo, data, duracao_min, participantes, resumo, keywords, action_items, entidade_tipo, entidade_id, organizador, relatorio_path, created_at FROM reunioes";
    const params: any[] = [];
    if (entidade_tipo && entidade_id) {
      query += " WHERE entidade_tipo = $1 AND entidade_id = $2";
      params.push(entidade_tipo, entidade_id);
    }
    query += ` ORDER BY data DESC LIMIT $${params.length + 1}`;
    params.push(+limit);
    const { rows } = await pool.query(query, params);
    return c.json(rows);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Reunião adicionada manualmente na ficha (investidor/consultor) com relatório PDF anexado.
app.post("/reunioes", async (c: any) => {
  try {
    const _rl = await checkUploadLimit(c); if (_rl) return _rl;
    await ensureReunioesRelatorioPath();
    if (!supabase) return c.json({ error: "Storage indisponível" }, 503);
    const form = await c.req.formData();
    const txt = (k: string) => { const v = form.get(k); return typeof v === "string" ? v.trim() : ""; };
    const titulo = txt("titulo"), data = txt("data"), entidade_tipo = txt("entidade_tipo"), entidade_id = txt("entidade_id");
    if (!titulo || !data) return c.json({ error: "Título e data são obrigatórios" }, 400);
    if (!["investidores", "consultores"].includes(entidade_tipo) || !entidade_id) return c.json({ error: "Contacto inválido" }, 400);
    const file = form.get("relatorio");
    if (!(file instanceof File) || !/\.pdf$/i.test(file.name)) return c.json({ error: "Anexe o relatório em PDF" }, 400);
    assertSafeUpload(file, 15 * 1024 * 1024, OFFICE_ALLOWED_EXT);
    const id = crypto.randomUUID();
    const relatorioPath = `reunioes-manuais/${id}/relatorio.pdf`;
    await uploadPrivate(REUNIOES_BUCKET, relatorioPath, new Uint8Array(await file.arrayBuffer()), "application/pdf");
    const { rows: [reuniao] } = await pool.query(
      `INSERT INTO reunioes (id, titulo, data, duracao_min, resumo, transcricao, entidade_tipo, entidade_id, relatorio_path, analise_vista)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, true)
       RETURNING id, fireflies_id, titulo, data, duracao_min, participantes, resumo, keywords, action_items, entidade_tipo, entidade_id, organizador, relatorio_path, created_at`,
      [id, titulo, data, parseInt(txt("duracao_min")) || 0, txt("resumo") || null, txt("transcricao") || null, entidade_tipo, entidade_id, relatorioPath],
    );
    return c.json(reuniao);
  } catch (e) { console.error("[reunioes] criar manual", (e as Error).message); return c.json({ error: (e as Error).message }, 500); }
});

// Só reuniões manuais (com relatório anexado) podem ser apagadas; as do Fireflies voltariam no sync.
app.delete("/reunioes/:id", async (c: any) => {
  try {
    await ensureReunioesRelatorioPath();
    const { rows: [r] } = await pool.query("SELECT relatorio_path FROM reunioes WHERE id = $1", [c.req.param("id")]);
    if (!r) return c.json({ error: "Reunião não encontrada" }, 404);
    if (!r.relatorio_path) return c.json({ error: "Só reuniões adicionadas manualmente podem ser apagadas" }, 400);
    await removeFromStorage(REUNIOES_BUCKET, r.relatorio_path);
    await pool.query("DELETE FROM reunioes WHERE id = $1", [c.req.param("id")]);
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/reunioes/:id", async (c: any) => {
  try {
    const { rows: [reuniao] } = await pool.query("SELECT * FROM reunioes WHERE id = $1", [c.req.param("id")]);
    if (!reuniao) return c.json({ error: "Reunião não encontrada" }, 404);
    return c.json(reuniao);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/reunioes/:id/transcricao", async (c: any) => {
  try {
    const { rows: [reuniao] } = await pool.query("SELECT titulo, transcricao FROM reunioes WHERE id = $1", [c.req.param("id")]);
    if (!reuniao) return c.json({ error: "Reunião não encontrada" }, 404);
    return c.json({ titulo: reuniao.titulo, transcricao: reuniao.transcricao });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Relatorio PDF reuniao — port de routes.js 1595-1626 ──
app.get("/reunioes/:id/relatorio", async (c: any) => {
  const id = c.req.param("id");
  try {
    const { rows: [reuniao] } = await pool.query("SELECT * FROM reunioes WHERE id = $1", [id]);
    if (!reuniao) return c.json({ error: "Reunião não encontrada" }, 404);

    // Reunião manual: devolver o PDF anexado em vez de gerar um.
    if (reuniao.relatorio_path) {
      if (!supabase) return c.json({ error: "Storage indisponível" }, 503);
      const { data: blob, error: dlErr } = await supabase.storage.from(REUNIOES_BUCKET).download(reuniao.relatorio_path);
      if (dlErr || !blob) return c.json({ error: "Relatório não encontrado no Storage" }, 404);
      const nomeAnexo = (reuniao.titulo || "reuniao").replace(/[^a-zA-Z0-9À-ú ]/g, "").replace(/\s+/g, "_");
      return c.body(new Uint8Array(await blob.arrayBuffer()), 200, {
        "Content-Type": "application/pdf",
        "Content-Disposition": pdfDisposition(c, `Relatorio_Reuniao_${nomeAnexo}.pdf`),
      });
    }

    // Usar analise_completa guardada se existir, senão fallback para análise por padrões
    let analise: any;
    if (reuniao.analise_completa) {
      try { analise = JSON.parse(reuniao.analise_completa); } catch { analise = await analyzeReuniao(id); }
    } else {
      analise = await analyzeReuniao(id);
    }

    let investidor: any = null;
    if (reuniao.entidade_id && reuniao.entidade_tipo === "investidores") {
      const { rows: [inv] } = await pool.query("SELECT * FROM investidores WHERE id = $1", [reuniao.entidade_id]);
      investidor = inv;
    }

    const nome = (reuniao.titulo || "reuniao").replace(/[^a-zA-Z0-9À-ú ]/g, "").replace(/\s+/g, "_");
    const buffer = await streamToBuffer(generateMeetingPDF(reuniao, analise, investidor));
    return c.body(buffer, 200, {
      "Content-Type": "application/pdf",
      "Content-Disposition": pdfDisposition(c, `Relatorio_Reuniao_${nome}.pdf`),
    });
  } catch (e) {
    return c.json({ error: (e as Error).message }, 500);
  }
});

// ── Actualizar reuniao — port de routes.js 1628-1640 ──
app.put("/reunioes/:id", async (c: any) => {
  try {
    const { analise_completa, entidade_tipo, entidade_id } = await c.req.json().catch(() => ({}));
    const sets = ["updated_at = $1"];
    const params: any[] = [new Date().toISOString()];
    if (analise_completa !== undefined) { params.push(analise_completa); sets.push(`analise_completa = $${params.length}`); }
    if (entidade_tipo !== undefined) { params.push(entidade_tipo); sets.push(`entidade_tipo = $${params.length}`); }
    if (entidade_id !== undefined) { params.push(entidade_id); sets.push(`entidade_id = $${params.length}`); }
    params.push(c.req.param("id"));
    await pool.query(`UPDATE reunioes SET ${sets.join(", ")} WHERE id = $${params.length}`, params);
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Analisar reuniao — port de routes.js ──
// Devolve a análise guardada; sem ela (ou com ?forcar=1) põe-na na fila do Mac
// (Claude Code, plano Claude) e o frontend lê GET /reunioes/:id/analise até chegar.
app.post("/reunioes/:id/analisar", async (c: any) => {
  const id = c.req.param("id");
  try {
    const { rows: [r] } = await pool.query("SELECT analise_completa FROM reunioes WHERE id = $1", [id]);
    if (!r) return c.json({ error: "Reunião não encontrada" }, 404);
    if (r.analise_completa && c.req.query("forcar") !== "1") {
      try { return c.json(JSON.parse(r.analise_completa)); } catch { /* análise corrompida: pede nova */ }
    }
    const p = await pedirAnaliseReuniao(id);
    return c.json({ em_fila: true, estado: p.estado });
  } catch (e) {
    return c.json({ error: (e as Error).message }, 500);
  }
});

app.get("/reunioes/:id/analise", async (c: any) => {
  const id = c.req.param("id");
  try {
    const { rows: [r] } = await pool.query("SELECT entidade_tipo, analise_completa FROM reunioes WHERE id = $1", [id]);
    if (!r) return c.json({ error: "Reunião não encontrada" }, 404);
    const fila = await estadoIA(pool, r.entidade_tipo === "consultores" ? "reuniao_consultor" : "reuniao_investidor", id);
    let analise: any = null;
    if (emFilaIA(fila)) return c.json({ em_fila: true, estado: fila.estado });
    if (fila?.estado === "concluido" && fila.resultado) analise = fila.resultado;
    else if (r.analise_completa) { try { analise = JSON.parse(r.analise_completa); } catch { /* ignora */ } }
    if (analise) return c.json(analise);
    return c.json({ error: fila?.erro || "Sem análise" });
  } catch (e) {
    return c.json({ error: (e as Error).message }, 500);
  }
});

// ── Marcar reuniao vista — port de routes.js 1654-1662 ──
app.post("/reunioes/:id/marcar-vista", async (c: any) => {
  try {
    await pool.query(
      "UPDATE reunioes SET analise_vista = true, updated_at = $1 WHERE id = $2",
      [new Date().toISOString(), c.req.param("id")],
    );
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Fireflies sync — port de routes.js 1664-1684 ──
app.post("/fireflies/sync", async (c: any) => {
  try {
    if (!firefliesConfigured()) return c.json({ error: "FIREFLIES_API_KEY não configurada" }, 503);
    const result: any = await syncFireflies();

    // Auto-analisar e preencher investidores para reuniões novas
    if (result.created > 0) {
      const { rows: novas } = await pool.query(
        "SELECT id FROM reunioes WHERE entidade_tipo = 'investidores' AND entidade_id IS NOT NULL ORDER BY created_at DESC LIMIT $1",
        [result.created],
      );
      for (const r of novas) {
        try { await pedirAnaliseReuniao(r.id); } catch { /* ignora falhas individuais */ }
      }
      result.analyzed = novas.length;
    }

    return c.json(result);
  } catch (e) {
    return c.json({ error: (e as Error).message }, 500);
  }
});

// ── Gmail (port routes.js ~1695-1729) ──
app.get("/gmail/labels", async (c: any) => {
  try {
    if (!gmailConfigured()) {
      return c.json({ error: "Gmail não configurado. Correr: node scripts/auth-google.js" }, 503);
    }
    const labels = await ensureLabels();
    return c.json({ labels });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/gmail/organize", async (c: any) => {
  try {
    if (!gmailConfigured()) return c.json({ error: "Gmail não configurado" }, 503);
    const { messageId, label, markRead } = await c.req.json();
    if (!messageId || !label) return c.json({ error: "messageId e label obrigatórios" }, 400);
    const result = await organizeMessage(messageId, label, markRead !== false);
    return c.json(result);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/gmail/organize-batch", async (c: any) => {
  try {
    if (!gmailConfigured()) return c.json({ error: "Gmail não configurado" }, 503);
    const { messages } = await c.req.json();
    if (!Array.isArray(messages)) return c.json({ error: "messages deve ser um array" }, 400);
    const results = await organizeBatch(messages);
    return c.json({ results });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/gmail/auto-organize", async (c: any) => {
  try {
    if (!gmailConfigured()) return c.json({ error: "Gmail não configurado" }, 503);
    const result = await autoOrganize();
    return c.json(result);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Contabilidade: faturas de todo o CRM por período (data da despesa) — port de routes.js ──
// Mesmo módulo que /despesas (financeiro + admin).
app.use("/contabilidade/*", requireModule("crm.despesas"));
const DATA_RE_CONTAB = /^\d{4}-\d{2}-\d{2}$/;
function periodoContabilidade(c: any) {
  const de = c.req.query("de") || "";
  const ate = c.req.query("ate") || "";
  if (!DATA_RE_CONTAB.test(de) || !DATA_RE_CONTAB.test(ate) || de > ate) return null;
  return { de, ate, pendentes: c.req.query("pendentes") === "1" };
}

app.get("/contabilidade/faturas", async (c: any) => {
  try {
    const p = periodoContabilidade(c);
    if (!p) return c.json({ error: "Período inválido (de/ate em AAAA-MM-DD)" }, 400);
    return c.json(await listarFaturas(p));
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/contabilidade/export", async (c: any) => {
  try {
    const p = periodoContabilidade(c);
    if (!p) return c.json({ error: "Período inválido (de/ate em AAAA-MM-DD)" }, 400);
    const { buffer, fileName, total, emFalta } = await exportarZip(p);
    return c.body(buffer, 200, {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${fileName}"`,
      "X-Faturas-Total": String(total),
      "X-Faturas-Em-Falta": String(emFalta),
      "Access-Control-Expose-Headers": "Content-Disposition, X-Faturas-Total, X-Faturas-Em-Falta",
    });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/contabilidade/marcar-enviadas", async (c: any) => {
  try {
    const { despesaIds, documentoIds, fecharMeses, porMes, excecoes } = await c.req.json().catch(() => ({}));
    const lista = (v: any) => (Array.isArray(v) ? v.filter((x: any) => typeof x === "string") : []);
    return c.json(await marcarEnviadas({ despesaIds: lista(despesaIds), documentoIds: lista(documentoIds), fecharMeses: lista(fecharMeses), porMes: porMes && typeof porMes === "object" ? porMes : {}, excecoes: excecoes && typeof excecoes === "object" ? excecoes : {} }));
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Envio automático por Gmail: ZIP do que falta enviar do mês → marca e fecha (atómico do ponto de vista do utilizador).
app.post("/contabilidade/enviar", async (c: any) => {
  try {
    const { mes, excecoes } = await c.req.json().catch(() => ({}));
    return c.json(await enviarMes({ mes, excecoes: Array.isArray(excecoes) ? excecoes : [] }));
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/contabilidade/envios", async (c: any) => {
  try { return c.json(await listarEnvios()); }
  catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/contabilidade/reabrir", async (c: any) => {
  try {
    const { mes } = await c.req.json().catch(() => ({}));
    return c.json(await reabrirMes(mes));
  } catch (e) { return c.json({ error: (e as Error).message }, 400); }
});

app.post("/contabilidade/validar", async (c: any) => {
  try {
    const { id, incluir } = await c.req.json().catch(() => ({}));
    if (typeof id !== "string" || typeof incluir !== "boolean") return c.json({ error: "id e incluir obrigatórios" }, 400);
    return c.json(await validarDocumento({ id, incluir }));
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Excel Export por departamento — port de routes.js 1732-1744 ──
// exportDepartment devolve { buffer, fileName, driveFile }. Por defeito faz
// download do xlsx (download !== "false"); upload p/ Drive so se driveFolderId.
app.get("/export/:dept", async (c: any) => {
  try {
    const dept = c.req.param("dept");
    const driveFolderId = c.req.query("driveFolderId") || null;
    const { buffer, fileName, driveFile } = await exportDepartment(dept, driveFolderId);
    if (c.req.query("download") !== "false") {
      return c.body(new Uint8Array(buffer), 200, {
        "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${fileName}"`,
      });
    }
    return c.json({ fileName, driveFile });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── DOCX — documentos Word — port de routes.js 1747-1754 ──
app.get("/imoveis/:id/docx/:tipo", async (c: any) => {
  try {
    const { buffer, fileName } = await generateDocx(c.req.param("tipo"), c.req.param("id"));
    return c.body(new Uint8Array(buffer), 200, {
      "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      "Content-Disposition": `attachment; filename="${fileName}"`,
    });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── DOCX tipos disponiveis — port de routes.js 1756-1758 ──
app.get("/docx/tipos", (c: any) => c.json({ tipos: getAvailableTypes() }));

// ── CSV Export — port de routes.js 1761-1783 ──
// Sem guard nenhum: "/export-csv" e "/import-csv" não vivem sob nenhum dos
// prefixos com requireModule (imoveis/investidores/consultores/negocios/...),
// por isso qualquer utilizador autenticado — incluindo parceiro/investidor —
// conseguia exportar TODAS as tabelas (despesas incluído, sem módulo
// crm.negocios sequer) e, pior, importar linhas arbitrárias (ver import-csv
// abaixo). Não há uso deste endpoint no frontend — restringido a admin.
app.get("/export-csv/:entity", async (c: any) => {
  try {
    const u = await resolveCrmUser(c);
    if (u && u.role !== "admin") return c.json({ error: "Apenas administradores" }, 403);
    const entity = c.req.param("entity");
    const allowed = ["imoveis", "investidores", "consultores", "negocios", "despesas", "tarefas"];
    if (!allowed.includes(entity)) return c.json({ error: `Entidade invalida. Usar: ${allowed.join(", ")}` }, 400);
    const { rows } = await pool.query(`SELECT * FROM ${entity} ORDER BY created_at DESC`);
    if (rows.length === 0) return c.json({ error: "Sem dados" }, 404);
    const headers = Object.keys(rows[0]);
    const csvRows = [headers.join(",")];
    for (const row of rows) {
      csvRows.push(headers.map((h) => {
        let v = row[h];
        if (v == null) return "";
        if (v instanceof Date) return v.toISOString().slice(0, 10);
        v = String(v).replace(/"/g, '""');
        return v.includes(",") || v.includes('"') || v.includes("\n") ? `"${v}"` : v;
      }).join(","));
    }
    c.header("Content-Type", "text/csv; charset=utf-8");
    c.header("Content-Disposition", `attachment; filename="${entity}_${new Date().toISOString().slice(0, 10)}.csv"`);
    return c.body("﻿" + csvRows.join("\n"));
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── CSV Import — port de routes.js 1786-1803 ──
// As `keys` do INSERT vinham directas de Object.keys(row) do JSON do pedido,
// sem validar contra as colunas reais da tabela — injecção de SQL via nome de
// coluna (ex.: um "key" tipo `nome, (SELECT ...)` interpolado sem qualquer
// escaping). Agora filtra-se por information_schema, tal como o crud.js faz
// para o CRUD genérico.
app.post("/import-csv/:entity", async (c: any) => {
  try {
    const u = await resolveCrmUser(c);
    if (u && u.role !== "admin") return c.json({ error: "Apenas administradores" }, 403);
    const entity = c.req.param("entity");
    const allowed = ["investidores", "consultores", "despesas"];
    if (!allowed.includes(entity)) return c.json({ error: `Import permitido para: ${allowed.join(", ")}` }, 400);
    const { rows: data } = await c.req.json().catch(() => ({ rows: undefined }));
    if (!Array.isArray(data) || data.length === 0) return c.json({ error: "Body deve conter { rows: [...] }" }, 400);
    const { rows: colRows } = await pool.query(
      `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`,
      [entity],
    );
    const validCols = new Set(colRows.map((r: any) => r.column_name));
    let imported = 0;
    for (const row of data) {
      const keys = Object.keys(row).filter((k) => k !== "id" && k !== "created_at" && k !== "updated_at" && validCols.has(k));
      if (keys.length === 0) continue;
      const vals = keys.map((_, i) => `$${i + 1}`);
      await pool.query(`INSERT INTO ${entity} (${keys.join(",")}) VALUES (${vals.join(",")})`, keys.map((k) => row[k] || null));
      imported++;
    }
    return c.json({ imported, total: data.length });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Pesquisa global — port de routes.js 1806-1825 ──
app.get("/search", async (c: any) => {
  try {
    const q = c.req.query("q");
    if (!q || q.length < 2) return c.json({ results: [] });
    const term = `%${q}%`;
    const [imoveis, investidores, consultores, negocios] = await Promise.all([
      pool.query("SELECT id, nome, zona, estado, 'imovel' as tipo FROM imoveis WHERE nome ILIKE $1 OR zona ILIKE $1 OR notas ILIKE $1 ORDER BY (nome ILIKE $1) DESC, nome LIMIT 10", [term]),
      pool.query("SELECT id, nome, email, status, 'investidor' as tipo FROM investidores WHERE nome ILIKE $1 OR email ILIKE $1 OR telemovel ILIKE $1 LIMIT 10", [term]),
      pool.query("SELECT id, nome, email, estatuto, 'consultor' as tipo FROM consultores WHERE nome ILIKE $1 OR email ILIKE $1 OR contacto ILIKE $1 LIMIT 10", [term]),
      pool.query("SELECT id, movimento, categoria, fase, 'negocio' as tipo FROM negocios WHERE deleted_at IS NULL AND (movimento ILIKE $1 OR categoria ILIKE $1) ORDER BY (movimento ILIKE $1) DESC, movimento LIMIT 10", [term]),
    ]);
    return c.json({
      results: [
        ...imoveis.rows, ...investidores.rows,
        ...consultores.rows, ...negocios.rows,
      ],
      total: imoveis.rowCount + investidores.rowCount + consultores.rowCount + negocios.rowCount,
    });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Ficha de detalhe do imovel com relacoes — port de routes.js 1839-1895 ──
app.get("/imoveis/:id/full", async (c: any) => {
  try {
    const { rows: [imovel] } = await pool.query("SELECT * FROM imoveis WHERE id = $1", [c.req.param("id")]);
    if (!imovel) return c.json({ error: "Não encontrado" }, 404);
    const { rows: negocios } = await pool.query("SELECT * FROM negocios WHERE imovel_id = $1", [imovel.id]);
    const { rows: consultores } = imovel.nome_consultor
      ? await pool.query("SELECT id, nome, estatuto, classificacao, contacto, email FROM consultores WHERE nome ILIKE $1", [`%${imovel.nome_consultor}%`])
      : { rows: [] };
    const { rows: tarefas } = await pool.query("SELECT * FROM tarefas WHERE tarefa ILIKE $1 ORDER BY created_at DESC", [`%${imovel.nome}%`]);
    const { rows: analises } = await pool.query("SELECT * FROM analises WHERE imovel_id = $1 ORDER BY activa DESC, updated_at DESC", [imovel.id]);
    const { rows: timeline } = await pool.query("SELECT * FROM audit_log WHERE registo_id = $1 ORDER BY created_at DESC LIMIT 20", [imovel.id]);
    const { rows: interacoes } = await pool.query(
      `SELECT ci.*, c.nome as consultor_nome FROM consultor_interacoes ci
       LEFT JOIN consultores c ON c.id = ci.consultor_id
       WHERE ci.imovel_id = $1 ORDER BY ci.data_hora DESC`,
      [imovel.id],
    );
    return c.json({ ...imovel, negocios, consultores, tarefas, analises, timeline, interacoes });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/investidores/:id/full", async (c: any) => {
  try {
    const { rows: [inv] } = await pool.query("SELECT * FROM investidores WHERE id = $1", [c.req.param("id")]);
    if (!inv) return c.json({ error: "Não encontrado" }, 404);
    // Negócios onde este investidor aparece — via projeto_investidores, a
    // única fonte real da ligação (investidor_ids é um campo legado, nunca
    // escrito pela app).
    const { rows: negocios } = await pool.query(
      `SELECT n.* FROM negocios n JOIN projeto_investidores pi ON pi.negocio_id = n.id WHERE pi.investidor_id = $1`,
      [inv.id],
    );
    const { rows: tarefas } = await pool.query("SELECT * FROM tarefas WHERE tarefa ILIKE $1 ORDER BY created_at DESC", [`%${inv.nome}%`]);
    const { rows: timeline } = await pool.query("SELECT * FROM audit_log WHERE registo_id = $1 ORDER BY created_at DESC LIMIT 20", [inv.id]);
    const { rows: documentos } = await pool.query(
      `SELECT d.*, i.nome as imovel_nome FROM documentos_investidor d LEFT JOIN imoveis i ON i.id = d.imovel_id WHERE d.investidor_id = $1 ORDER BY d.created_at DESC`,
      [inv.id],
    );
    return c.json({ ...inv, negocios, tarefas, timeline, documentos });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/parceiros/:id/full", async (c: any) => {
  try {
    const { rows: [p] } = await pool.query("SELECT * FROM parceiros WHERE id = $1", [c.req.param("id")]);
    if (!p) return c.json({ error: "Não encontrado" }, 404);
    return c.json(p);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/consultores/:id/full", async (c: any) => {
  try {
    const { rows: [cons] } = await pool.query("SELECT * FROM consultores WHERE id = $1", [c.req.param("id")]);
    if (!cons) return c.json({ error: "Não encontrado" }, 404);
    const { rows: imoveis } = await pool.query("SELECT id, nome, estado, tipologia, ask_price, zona, tipo_oportunidade, origem, check_qualidade, data_adicionado FROM imoveis WHERE consultor_id = $1", [cons.id]);
    const { rows: negocios } = await pool.query("SELECT * FROM negocios WHERE consultor_ids LIKE $1", [`%${cons.notion_id ?? cons.id}%`]);
    const { rows: tarefas } = await pool.query("SELECT * FROM tarefas WHERE tarefa ILIKE $1 ORDER BY created_at DESC", [`%${cons.nome}%`]);
    const { rows: timeline } = await pool.query("SELECT * FROM audit_log WHERE registo_id = $1 ORDER BY created_at DESC LIMIT 20", [cons.id]);
    const { rows: interacoes } = await pool.query(
      `SELECT ci.*, i.nome as imovel_nome FROM consultor_interacoes ci
       LEFT JOIN imoveis i ON i.id = ci.imovel_id
       WHERE ci.consultor_id = $1 ORDER BY ci.data_hora DESC`,
      [cons.id],
    );
    const totalImoveis = imoveis.length;
    const somaQualidade = imoveis.reduce((sum: number, im: any) => sum + qualidadeImovel(im.estado), 0);
    const taxaQualidade = totalImoveis > 0 ? Math.round(somaQualidade / totalImoveis * 100) : 0;
    const imoveisAvancados = imoveis.filter((im: any) => qualidadeImovel(im.estado) >= 0.75).length;
    let tempoMedio: number | null = null;
    const sortedInteracoes = [...interacoes].sort((a: any, b: any) => new Date(a.data_hora).getTime() - new Date(b.data_hora).getTime());
    const tempos: number[] = [];
    for (let i = 0; i < sortedInteracoes.length; i++) {
      if (sortedInteracoes[i].direcao === "Enviado") {
        const resposta = sortedInteracoes.slice(i + 1).find((x: any) => isDirecaoResposta(x.direcao));
        if (resposta) {
          const horas = (new Date(resposta.data_hora).getTime() - new Date(sortedInteracoes[i].data_hora).getTime()) / 3600000;
          if (horas >= 0) tempos.push(horas);
        }
      }
    }
    if (tempos.length > 0) tempoMedio = Math.round(tempos.reduce((a, b) => a + b, 0) / tempos.length * 10) / 10;
    return c.json({ ...cons, imoveis, negocios, tarefas, timeline, interacoes, _totalImoveis: totalImoveis, _imoveisAvancados: imoveisAvancados, _taxaQualidade: taxaQualidade, _tempoMedioResposta: tempoMedio });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── KPIs rapidos por tab — port de routes.js 1955-2025 ──
app.get("/kpis/:tab", async (c: any) => {
  try {
    const tab = c.req.param("tab");
    const regiao = c.get("regiaoActiva");
    const wReg = regiao ? `WHERE regiao = $1` : "";
    const params = regiao ? [regiao] : [];
    const wInv = regiao ? `WHERE regioes_preferidas LIKE $1` : "";
    const paramsInv = regiao ? [`%"${regiao}"%`] : [];
    if (tab === "imoveis") {
      const { rows } = await pool.query(`
        SELECT estado, COUNT(*) as count, COALESCE(SUM(ask_price),0) as valor
        FROM imoveis ${wReg} GROUP BY estado ORDER BY count DESC
      `, params);
      const { rows: [totals] } = await pool.query(`
        SELECT
          COUNT(*) AS total,
          COALESCE(
            AVG(NULLIF(i.roi, 0)) FILTER (
              WHERE EXISTS (
                SELECT 1 FROM negocios n
                WHERE n.imovel_id = i.id
                  AND n.deleted_at IS NULL
                  AND n.categoria IN ('CAEP', 'Fix and Flip')
              )
            ),
            0
          ) AS roi_medio
        FROM imoveis i
        ${regiao ? "WHERE i.regiao = $1" : ""}
      `, params);
      return c.json({ byEstado: rows, total: parseInt(totals.total), roiMedio: parseFloat(totals.roi_medio).toFixed(1) });
    } else if (tab === "investidores") {
      // Excluir cópias duplicadas (Ativo/Passivo) — só contam pessoas únicas.
      // Origens auto-referenciadas (duplicado_de = id) ficam dentro.
      const dupGuard = "(duplicado_de IS NULL OR duplicado_de = id)";
      const wInvDup = wInv ? `${wInv} AND ${dupGuard}` : `WHERE ${dupGuard}`;
      const { rows } = await pool.query(`SELECT status, COUNT(*) as count FROM investidores ${wInvDup} GROUP BY status ORDER BY count DESC`, paramsInv);
      const { rows: [totals] } = await pool.query(`
        SELECT COUNT(*) as total,
          COUNT(CASE WHEN classificacao IN ('A','B') THEN 1 END) as ab,
          COALESCE(SUM(capital_max),0) as capital
        FROM investidores ${wInvDup}
      `, paramsInv);
      return c.json({ byStatus: rows, total: parseInt(totals.total), classAB: parseInt(totals.ab), capitalTotal: parseFloat(totals.capital) });
    } else if (tab === "consultores") {
      const { rows } = await pool.query(`SELECT estatuto, COUNT(*) as count FROM consultores ${wReg} GROUP BY estatuto ORDER BY count DESC`, params);
      const { rows: [totals] } = await pool.query(`SELECT COUNT(*) as total FROM consultores ${wReg}`, params);
      return c.json({ byEstatuto: rows, total: parseInt(totals.total) });
    } else if (tab === "negocios") {
      // negocios tem soft-delete (migração 0020): excluir lixeira senão os KPIs somam apagados.
      const wRegNeg = regiao ? "WHERE regiao = $1 AND deleted_at IS NULL" : "WHERE deleted_at IS NULL";
      const { rows: [totals] } = await pool.query(`
        SELECT COUNT(*) as total, COALESCE(SUM(lucro_estimado),0) as lucro_est,
          COALESCE(SUM(lucro_real),0) as lucro_real,
          COUNT(CASE WHEN fase = 'Vendido' THEN 1 END) as vendidos
        FROM negocios ${wRegNeg}
      `, params);
      return c.json(totals);
    } else if (tab === "despesas") {
      const { rows: [totals] } = await pool.query(`
        SELECT COUNT(*) as total,
          COALESCE(SUM(CASE WHEN timing = 'Mensalmente' THEN custo_mensal ELSE 0 END),0) as burn_rate,
          COALESCE(SUM(custo_anual),0) as total_anual
        FROM despesas ${wReg}
      `, params);
      return c.json(totals);
    } else {
      return c.json({ error: "Tab not found" }, 404);
    }
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Tarefas automaticas por mudanca de fase — port de routes.js 2028-2091 ──
// Investidores/consultores: cria 1 tarefa conforme TASK_MAP. randomUUID via crypto global.
app.post("/auto-task", async (c: any) => {
  try {
    const { entity, entityId, entityName, newPhase } = await c.req.json();

    // Tarefa automática por fase (investidores/consultores). Os imóveis não
    // geram itens: a checklist deles é calculada dos dados (checklistImovel.ts).
    const TASK_MAP: Record<string, Record<string, string>> = {
      investidores: {
        // Comuns
        // Follow Up não cria tarefa aqui: o prazo (1/3/6 meses) gera
        // data_proxima_acao e o motor da agenda cria o follow-up nessa data.
        "Por contactar": "Marcar Discovery Call com {name}",
        "Aguardar Oportunidades": "Procurar oportunidade compatível para {name}",
        "Parceria": "Preparar onboarding de {name}",
      },
      consultores: {
        "Follow Up": "Follow-up com consultor {name}",
        "Discovery Call": "Discovery call com {name}",
      },
    };
    const taskTemplates = TASK_MAP[entity] ?? {};
    const template = taskTemplates[newPhase];
    if (!template) return c.json({ ok: true, created: false, reason: "No task for this phase" });

    const tarefa = template.replace("{name}", entityName);
    // Modelo centrado na lead: a pessoa já com tarefa aberta (contacto marcado
    // ou sugestão anterior) não ganha outra. A sugestão fica por aprovar na Agenda.
    const origemTipo = entity === "consultores" ? "consultor" : "investidor";
    const { rows: [aberta] } = await pool.query(
      `SELECT id FROM tarefas WHERE ((origem_tipo = $1 AND origem_id = $2) OR lower(trim(tarefa)) = lower(trim($3)))
         AND status NOT IN ('Concluída', 'Concluida', 'Não compareceu') AND COALESCE(arquivada, false) = false LIMIT 1`,
      [origemTipo, entityId || "", tarefa],
    );
    if (aberta) return c.json({ ok: true, created: false, reason: "A pessoa já tem uma tarefa aberta" });
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    await pool.query(
      `INSERT INTO tarefas (id, tarefa, status, created_at, updated_at, origem_tipo, origem_id, origem_campo, por_aprovar)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'fase', true)`,
      [id, tarefa, "A fazer", now, now, origemTipo, entityId || null],
    );
    return c.json({ ok: true, created: true, tarefa, id });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Checklist de imóveis (espelho dos dados reais; sob o guard de /imoveis) — port de routes.js ──
app.get("/imoveis/:imovelId/checklist", async (c: any) => {
  try {
    const checklist = await carregarChecklist(pool, c.req.param("imovelId"));
    if (!checklist) return c.json({ error: "Imóvel não encontrado" }, 404);
    return c.json(checklist);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Declaração manual de um item que acontece fora do CRM.
app.put("/imoveis/:imovelId/checklist/:key", async (c: any) => {
  try {
    const { valor, desfazer } = await c.req.json().catch(() => ({}));
    const u = await resolveCrmUser(c);
    const r: any = await gravarManual(pool, c.req.param("imovelId"), c.req.param("key"), { valor, desfazer: !!desfazer, por: u?.nome || null });
    if (r.error) return c.json(r, 400);
    return c.json(await carregarChecklist(pool, c.req.param("imovelId")));
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Relation lookups (dropdowns) — port de routes.js 2170-2213 ──
const _lookupCache = new Map<string, { data: any; exp: number }>();
function lookupCacheGet(key: string) {
  const e = _lookupCache.get(key);
  if (e && Date.now() < e.exp) return e.data;
  if (e) _lookupCache.delete(key);
  return null;
}
function lookupCacheSet(key: string, data: any, ttl = 120_000) {
  _lookupCache.set(key, { data, exp: Date.now() + ttl });
}
async function serveLookup(key: string, sql: string, c: any) {
  try {
    const cached = lookupCacheGet(key);
    if (cached) return c.json(cached);
    const { rows } = await pool.query(sql);
    lookupCacheSet(key, rows);
    return c.json(rows);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
}
app.get("/lookup/imoveis", (c: any) =>
  serveLookup("imoveis", "SELECT id, nome, estado FROM imoveis ORDER BY nome", c));
app.get("/lookup/investidores", (c: any) =>
  serveLookup("investidores", "SELECT id, nome, status FROM investidores ORDER BY nome", c));
app.get("/lookup/consultores", (c: any) => {
  const regiao = c.get("regiaoActiva");
  if (regiao) {
    const key = `consultores:${regiao}`;
    const sql = `SELECT id, nome, estatuto FROM consultores WHERE regiao = '${regiao.replace(/'/g, "''")}' ORDER BY nome`;
    return serveLookup(key, sql, c);
  }
  return serveLookup("consultores", "SELECT id, nome, estatuto, regiao FROM consultores ORDER BY nome", c);
});

// ── Scorecard helper (port de routes.js 2560-2664) ──
const PESOS_SCORECARD: Record<string, Record<string, number>> = {
  Passivo: { c1: 0.20, c2: 0.10, c3: 0.30, c4: 0.20, c5: 0.20 },
  Ativo: { c1: 0.25, c2: 0.30, c3: 0.20, c4: 0.15, c5: 0.10 },
};
const CRITERIOS_LABELS: Record<string, string> = {
  c1: "Capacidade Financeira",
  c2: "Experiência Imobiliária",
  c3: "Alinhamento Estratégico",
  c4: "Estabilidade e Credibilidade",
  c5: "Disponibilidade e Compromisso",
};
const RUBRICA: Record<string, Record<string, any[]>> = {
  Passivo: {
    c1: [
      { min: 1, max: 1, desc: "Sem capital mobilizável ou < €30.000" },
      { min: 2, max: 2, desc: "€30.000–€49.999, mobilização > 60 dias" },
      { min: 3, max: 3, desc: "€50.000–€99.999, mobilizável em 30 dias" },
      { min: 4, max: 4, desc: "€100.000–€199.999, conta corrente/depósito" },
      { min: 5, max: 5, desc: "≥ €200.000, capital exclusivo, mobilização imediata" },
    ],
    c2: [
      { min: 1, max: 1, desc: "Sem experiência de investimento" },
      { min: 2, max: 2, desc: "Experiência em depósitos/certificados apenas" },
      { min: 3, max: 3, desc: "Investimentos diversificados (ações, fundos)" },
      { min: 4, max: 4, desc: "Investimento imobiliário indireto (fundos, REITs)" },
      { min: 5, max: 5, desc: "Investimentos imobiliários diretos anteriores" },
    ],
    c3: [
      { min: 1, max: 1, desc: "Expectativas irrealistas ou quer controlo operacional" },
      { min: 2, max: 2, desc: "ROI esperado acima do mercado, pouca flexibilidade" },
      { min: 3, max: 3, desc: "ROI realista mas baixa tolerância a imprevistos" },
      { min: 4, max: 4, desc: "Alinhado com modelo Somnium, aceita volatilidade" },
      { min: 5, max: 5, desc: "Totalmente alinhado, delega operação, foco longo prazo" },
    ],
    c4: [
      { min: 1, max: 1, desc: "Incoerências graves entre Forms e entrevista" },
      { min: 2, max: 2, desc: "Resistente a documentação KYC" },
      { min: 3, max: 3, desc: "Coerente mas sem documentação imediata" },
      { min: 4, max: 4, desc: "Coerente, KYC parcial, origem capital clara" },
      { min: 5, max: 5, desc: "Totalmente coerente, KYC completo, referências" },
    ],
    c5: [
      { min: 1, max: 1, desc: "Sem data de decisão, apenas curiosidade" },
      { min: 2, max: 2, desc: "Interessado mas com impedimentos indefinidos" },
      { min: 3, max: 3, desc: "Decisão em 60–90 dias, capital parcialmente reservado" },
      { min: 4, max: 4, desc: "Decisão em 30 dias, capital reservado" },
      { min: 5, max: 5, desc: "Pronto para investir, capital disponível, sem impedimentos" },
    ],
  },
  Ativo: {
    c1: [
      { min: 1, max: 1, desc: "Sem capital ou < €100.000" },
      { min: 2, max: 2, desc: "€100.000–€149.999, sem reserva contingência" },
      { min: 3, max: 3, desc: "€150.000–€199.999, cobre aquisição mas não obra" },
      { min: 4, max: 4, desc: "€200.000–€299.999, cobre aquisição + obra" },
      { min: 5, max: 5, desc: "≥ €300.000, com reserva contingência, sem pressão liquidez" },
    ],
    c2: [
      { min: 1, max: 1, desc: "Sem experiência em gestão de obra" },
      { min: 2, max: 2, desc: "1 obra gerida, sem empreiteiro fixo" },
      { min: 3, max: 3, desc: "2-3 obras, empreiteiro ocasional, conhece preços" },
      { min: 4, max: 4, desc: "3-5 obras, empreiteiro de confiança, gestão sólida" },
      { min: 5, max: 5, desc: "5+ obras, equipa própria, estimativas precisas" },
    ],
    c3: [
      { min: 1, max: 1, desc: "Quer fazer à sua maneira, não aceita modelo Somnium" },
      { min: 2, max: 2, desc: "Aceita parceria mas com muitas condições" },
      { min: 3, max: 3, desc: "Alinhado parcialmente, necessita alinhamento" },
      { min: 4, max: 4, desc: "Aceita modelo Somnium, experiência com parcerias" },
      { min: 5, max: 5, desc: "Totalmente alinhado, historial de parcerias bem-sucedidas" },
    ],
    c4: [
      { min: 1, max: 1, desc: "Sem historial verificável, incoerências" },
      { min: 2, max: 2, desc: "Historial parcial, recusa documentação" },
      { min: 3, max: 3, desc: "Coerente, historial parcialmente verificável" },
      { min: 4, max: 4, desc: "Historial sólido, KYC parcial, sem litígios" },
      { min: 5, max: 5, desc: "Historial exemplar, KYC completo, referências verificadas" },
    ],
    c5: [
      { min: 1, max: 1, desc: "Sem equipa, sem agenda, sem capital imediato" },
      { min: 2, max: 2, desc: "Capital OK mas sem empreiteiro disponível" },
      { min: 3, max: 3, desc: "Capital + empreiteiro em 60 dias" },
      { min: 4, max: 4, desc: "Capital + empreiteiro em 30 dias, agenda livre" },
      { min: 5, max: 5, desc: "Tudo pronto: capital, empreiteiro, agenda, foco total" },
    ],
  },
};

// ── Automacoes PostgreSQL — port de routes.js 2216-2276 ──
app.post("/automation/score-investidores", async (c: any) => {
  // Desactivado (SOP 23, 4.10): não recalcula nem a classe nem a pontuação antiga.
  return c.json({ ok: true, atualizados: 0, detalhes: [], desactivado: "A classificação de investidores é automática: sai do scorecard de qualificação de cada contacto analisado (SOP 23, 4.10)" });
});

// automation/calc-roi removido — usava uma fórmula naive diferente da
// calculadora. O ROI apresentado é sempre o da análise activa
// (ver /sync-derivados e propagarParaImovel em analiseRoutes.ts).

// automation/score-consultores removido — duplicava score-prioridade-consultores
// (fórmula simples vs ponderada) escrevendo os dois na mesma coluna
// consultores.classificacao com resultados diferentes (achado da auditoria).
// score-prioridade-consultores cobre tudo o que esta fazia e mais — única fonte.

// port de routes.js 2344-2461
app.post("/automation/score-prioridade-consultores", async (c: any) => {
  try {
    const { rows: consultores } = await pool.query("SELECT * FROM consultores");
    const { rows: imoveis } = await pool.query("SELECT consultor_id, origem, estado, check_qualidade FROM imoveis WHERE consultor_id IS NOT NULL");
    const { rows: interacoes } = await pool.query("SELECT consultor_id, data_hora, direcao FROM consultor_interacoes WHERE canal IS DISTINCT FROM 'Nota' ORDER BY data_hora ASC");
    const now = Date.now();

    const leadCounts = consultores.map((cn: any) =>
      imoveis.filter((i: any) => i.consultor_id === cn.id).length
    );
    const maxLeads = Math.max(...leadCounts, 1);

    const updated: any[] = [];
    const relatorio: any = { total: consultores.length, reclassificados: 0, semDados: 0, inativos: 0, distribuicao: { A: 0, B: 0, C: 0, D: 0 }, top5: [], mudancas: [], semDadosList: [] };

    for (const cn of consultores) {
      const meusImoveis = imoveis.filter((i: any) => i.consultor_id === cn.id);
      const imoveisEntregues = meusImoveis.filter((im: any) => (im.estado || "").replace(/^\d+-\s*/, "").trim() !== "Pré-aprovação");
      const totalImoveis = imoveisEntregues.length;
      const leadsReferencia = imoveisEntregues.filter(eLeadReferencia).length;
      const classeAnterior = cn.classificacao;

      const diasSemUpdate = Math.floor((now - new Date(cn.updated_at || cn.created_at).getTime()) / 86400000);
      const ultimaInteracao = interacoes.filter((i: any) => i.consultor_id === cn.id).sort((a: any, b: any) => new Date(b.data_hora).getTime() - new Date(a.data_hora).getTime())[0];
      const diasSemActividade = ultimaInteracao
        ? Math.floor((now - new Date(ultimaInteracao.data_hora).getTime()) / 86400000)
        : diasSemUpdate;
      const isInativo = diasSemActividade >= 60 && totalImoveis === 0;

      // Inativo deixou de ser escrito aqui: passa a sugestão validada pelo
      // associado (sugestoesConsultores, no fim). A classe A–D também não é
      // escrita: vem só da avaliação validada (classificação de consultores).
      if (isInativo) {
        relatorio.inativos++;
        continue;
      }

      if (totalImoveis === 0) {
        relatorio.distribuicao.D++;
        if (cn.score_prioridade !== 0) {
          await pool.query("UPDATE consultores SET score_prioridade = 0, taxa_qualidade = 0, imoveis_enviados = 0, updated_at = $1 WHERE id = $2",
            [new Date().toISOString(), cn.id]);
          relatorio.reclassificados++;
        }
        relatorio.semDados++;
        relatorio.semDadosList.push({ nome: cn.nome, motivo: "Sem imóveis associados" });
        continue;
      }

      const somaQualidade = imoveisEntregues.reduce((sum: number, im: any) => sum + qualidadeImovel(im.estado), 0);
      const taxaQualidade = Math.round(somaQualidade / totalImoveis * 100);

      const volumeNorm = Math.min(Math.round(totalImoveis / maxLeads * 100), 100);

      const minhasInteracoes = interacoes.filter((i: any) => i.consultor_id === cn.id);
      const tempos: number[] = [];
      for (let i = 0; i < minhasInteracoes.length; i++) {
        if (minhasInteracoes[i].direcao === "Enviado") {
          const resp = minhasInteracoes.slice(i + 1).find((x: any) => isDirecaoResposta(x.direcao));
          if (resp) {
            const horas = (new Date(resp.data_hora).getTime() - new Date(minhasInteracoes[i].data_hora).getTime()) / 3600000;
            if (horas >= 0) tempos.push(horas);
          }
        }
      }
      const tempoMedio = tempos.length > 0 ? Math.round(tempos.reduce((a, b) => a + b, 0) / tempos.length * 10) / 10 : null;
      const speedScore = tempoMedio != null ? Math.max(0, Math.min(100, Math.round(100 - tempoMedio * 2))) : 50;

      const scorePrioridade = Math.round(taxaQualidade * 0.5 + volumeNorm * 0.3 + speedScore * 0.2);
      const classificacao = CLASSE_POR_SCORE(scorePrioridade);
      relatorio.distribuicao[classificacao]++;

      const imoveisAvancados = imoveisEntregues.filter((im: any) => qualidadeImovel(im.estado) >= 0.75).length;

      const changed = Math.abs((cn.score_prioridade || 0) - scorePrioridade) > 0.5 ||
        Math.abs((cn.taxa_qualidade || 0) - taxaQualidade) > 0.5 ||
        (cn.tempo_medio_resposta || null) !== tempoMedio ||
        (cn.imoveis_enviados || 0) !== leadsReferencia;

      if (changed) {
        await pool.query(
          `UPDATE consultores SET score_prioridade = $1, taxa_qualidade = $2, tempo_medio_resposta = $3,
           imoveis_enviados = $4, updated_at = $5 WHERE id = $6`,
          [scorePrioridade, taxaQualidade, tempoMedio, leadsReferencia, new Date().toISOString(), cn.id],
        );
        relatorio.reclassificados++;
      }

      if (tempoMedio === null) {
        relatorio.semDadosList.push({ nome: cn.nome, motivo: "Sem log de interacções (velocidade = 50 neutro)" });
      }

      updated.push({ nome: cn.nome, scorePrioridade, taxaQualidade, tempoMedio, classificacao, classeAnterior, imoveisReais: totalImoveis, imoveisAvancados });
    }

    relatorio.top5 = updated.sort((a, b) => b.scorePrioridade - a.scorePrioridade).slice(0, 5).map((u) => ({
      nome: u.nome, score: u.scorePrioridade, classe: u.classificacao, imoveis: u.imoveisReais, qualidade: u.taxaQualidade,
    }));

    // Classificação de consultores: sugestões "Por aprovar" (inativo, baixa
    // qualidade, incumprimento, sem oportunidades, revisão trimestral) e
    // conservação dos áudios já revistos.
    const sugestoes = [...await sugestoesConsultores(pool), ...await sugestoesTrimestrais(pool)];
    (relatorio as any).sugestoes_criadas = await gerarTarefasSugestao(pool, sugestoes);
    (relatorio as any).audios_apagados = await limparAudiosAntigos(pool, (p: string) => removeFromStorage(GRAVACOES_BUCKET, p)).catch(() => 0);

    return c.json({ ok: true, atualizados: relatorio.reclassificados, relatorio, detalhes: updated });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Relatorio semanal de investidores — port de routes.js 2464-2555 ──
// Exclui cópias duplicadas (Ativo/Passivo) — só contam pessoas únicas.
app.get("/relatorio/investidores", async (c: any) => {
  try {
    const { rows: investidores } = await pool.query("SELECT * FROM investidores WHERE duplicado_de IS NULL OR duplicado_de = id ORDER BY pontuacao_discovery DESC NULLS LAST");
    const { rows: negocios } = await pool.query("SELECT * FROM negocios");
    const { rows: reunioes } = await pool.query("SELECT id, entidade_id, data, duracao_min FROM reunioes WHERE entidade_tipo = 'investidores'");
    // Ligação real investidor↔negócio — investidor_ids é campo legado, nunca escrito pela app.
    const { rows: projInv } = await pool.query("SELECT negocio_id, investidor_id FROM projeto_investidores");
    const now = new Date();

    const statusOrder = ["Enviada mensagem landing page", "Por contactar", "Follow Up", "Aguardar Oportunidades", "Parceria", "Descartado"];

    const report: any = {
      gerado_em: now.toISOString(),
      semana: `${now.toISOString().slice(0, 10)} (Semana ${Math.ceil(now.getDate() / 7)})`,
      total_investidores: investidores.length,
      distribuicao: { A: 0, B: 0, C: 0, D: 0, "Sem classificação": 0 },
      por_status: {},
      top5: [],
      investidores_detalhados: [],
      alertas: { sem_contacto_30d: 0, sem_reuniao: 0, sem_capital: 0, sem_classificacao: 0, nda_pendente: 0 },
      metricas_globais: {
        capital_total: 0, capital_investido: 0, media_capital: 0,
        com_reuniao: 0, com_nda: 0, em_parceria: 0,
        taxa_conversao: 0, ticket_medio: 0,
      },
    };

    for (const s of statusOrder) report.por_status[s] = 0;

    let somaCapital = 0, comCapital = 0;

    for (const inv of investidores) {
      const classe = inv.classificacao || "Sem classificação";
      if (report.distribuicao[classe] !== undefined) report.distribuicao[classe]++;
      else report.distribuicao["Sem classificação"]++;

      const status = inv.status || "?";
      if (report.por_status[status] !== undefined) report.por_status[status]++;
      else report.por_status[status] = (report.por_status[status] || 0) + 1;

      const capitalMax = inv.capital_max || 0;
      const montante = inv.montante_investido || 0;
      const meusNegocioIds = new Set(projInv.filter((pi: any) => pi.investidor_id === inv.id).map((pi: any) => pi.negocio_id));
      const meusNegocios = negocios.filter((n: any) => meusNegocioIds.has(n.id));
      const minhasReunioes = reunioes.filter((r: any) => r.entidade_id === inv.id);

      // Contagem reiniciada a 17/11/2026 (_shared/alertasContacto.js): quem
      // ainda não tem contacto registado conta a partir dessa data.
      const diasSemContacto = inv.data_ultimo_contacto
        ? diasContados(Math.floor((now.getTime() - new Date(inv.data_ultimo_contacto).getTime()) / 86400000), now)
        : null;
      const diasDesdeReinicio = diasContados(Number.MAX_SAFE_INTEGER, now);

      if ((diasSemContacto ?? diasDesdeReinicio) > 30) report.alertas.sem_contacto_30d++;
      if (minhasReunioes.length === 0) report.alertas.sem_reuniao++;
      if (!capitalMax) report.alertas.sem_capital++;
      if (!inv.classificacao) report.alertas.sem_classificacao++;
      if (!inv.nda_assinado && ["Follow Up", "Aguardar Oportunidades", "Parceria"].includes(status)) report.alertas.nda_pendente++;

      if (capitalMax > 0) { somaCapital += capitalMax; comCapital++; }
      report.metricas_globais.capital_total += capitalMax;
      report.metricas_globais.capital_investido += montante;
      if (minhasReunioes.length > 0) report.metricas_globais.com_reuniao++;
      if (inv.nda_assinado) report.metricas_globais.com_nda++;
      if (status === "Parceria") report.metricas_globais.em_parceria++;

      let estrategias: any[] = [];
      try { estrategias = JSON.parse(inv.estrategia || "[]"); } catch { /* ignore */ }

      report.investidores_detalhados.push({
        id: inv.id, nome: inv.nome, status, classificacao: inv.classificacao || null,
        pontuacao: inv.pontuacao_discovery || 0, capitalMax, montanteInvestido: montante,
        email: inv.email, telemovel: inv.telemovel,
        estrategias, perfilRisco: inv.perfil_risco,
        ndaAssinado: !!inv.nda_assinado,
        reunioes: minhasReunioes.length, negocios: meusNegocios.length,
        diasSemContacto, proximaAcao: inv.proxima_acao, dataProximaAcao: inv.data_proxima_acao,
        dataReuniao: inv.data_reuniao, dataPrimeiroContacto: inv.data_primeiro_contacto,
      });
    }

    report.metricas_globais.media_capital = comCapital > 0 ? Math.round(somaCapital / comCapital) : 0;
    report.metricas_globais.taxa_conversao = investidores.length > 0
      ? Math.round(report.metricas_globais.em_parceria / investidores.length * 100) : 0;
    report.metricas_globais.ticket_medio = report.metricas_globais.em_parceria > 0
      ? Math.round(report.metricas_globais.capital_investido / report.metricas_globais.em_parceria) : 0;

    report.top5 = report.investidores_detalhados
      .filter((i: any) => i.capitalMax > 0)
      .sort((a: any, b: any) => b.capitalMax - a.capitalMax)
      .slice(0, 5)
      .map((i: any) => ({ nome: i.nome, classificacao: i.classificacao, capital: i.capitalMax, status: i.status, reunioes: i.reunioes }));

    return c.json(report);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Scorecards Discovery Call (SOP 2) — port de routes.js 2667-2737 ──
app.get("/scorecards/rubrica", (c: any) => {
  return c.json({ pesos: PESOS_SCORECARD, criterios: CRITERIOS_LABELS, rubrica: RUBRICA });
});

app.get("/scorecards/:investidorId", async (c: any) => {
  try {
    const { rows } = await pool.query(
      "SELECT * FROM scorecards WHERE investidor_id = $1 ORDER BY created_at DESC",
      [c.req.param("investidorId")],
    );
    return c.json(rows);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/scorecards", async (c: any) => {
  // Scorecard antigo de 5 critérios (0–100): substituído pelo da discovery
  // (POST /investidores/:id/scorecard-discovery). Histórico fica só de leitura.
  return c.json({ error: "A classificação de investidores é automática: sai do scorecard de qualificação de cada contacto analisado (SOP 23, 4.10). Usa o scorecard da discovery no separador Avaliação." }, 410);
});

// ── Historico de classificacao — port de routes.js 2740-2748 ──
app.get("/classificacao-historico/:investidorId", async (c: any) => {
  try {
    const { rows } = await pool.query(
      "SELECT * FROM classificacao_historico WHERE investidor_id = $1 ORDER BY created_at DESC",
      [c.req.param("investidorId")],
    );
    return c.json(rows);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// /investidores/:id/duplicar removido (ver B3 da auditoria) — tipo_principal
// passou a ser multi-valor (JSON array), um investidor Activo+Passivo em
// simultâneo aparece nas duas abas sem precisar de ficha duplicada.

// ── Reclassificacao periodica — port de routes.js 2816-2912 ──
const FOLLOWUP_INVESTIDOR_RULES: Record<string, any> = {
  A: { dias_quente: 30, dias_intermedio: 60, dias_frio: 90, penalizacao_quente: 0, penalizacao_intermedio: 5, penalizacao_frio: 15 },
  B: { dias_quente: 30, dias_intermedio: 60, dias_frio: 90, penalizacao_quente: 0, penalizacao_intermedio: 8, penalizacao_frio: 20 },
  C: { dias_quente: 30, dias_intermedio: 60, dias_frio: 90, penalizacao_quente: 0, penalizacao_intermedio: 10, penalizacao_frio: 25 },
  D: { dias_quente: 30, dias_intermedio: 60, dias_frio: 90, penalizacao_quente: 0, penalizacao_intermedio: 5, penalizacao_frio: 10 },
};

app.post("/automation/reclassificar-investidores", async (c: any) => {
  // SOP 23, 4.10: já não reclassifica nem penaliza a pontuação; só sinaliza
  // investidores com follow-up em atraso.
  try {
    const { rows: investidores } = await pool.query("SELECT * FROM investidores WHERE classificacao IS NOT NULL AND classificacao <> 'D'");
    const now = new Date();
    const alertas: any = { promovidos: [], despromovidos: [], follow_up_urgente: [], arquivo: [] };
    for (const inv of investidores) {
      const ultimoContacto = inv.data_ultimo_contacto || inv.data_reuniao || inv.data_primeiro_contacto;
      if (!ultimoContacto) continue;
      const diasSem = Math.floor((now.getTime() - new Date(ultimoContacto).getTime()) / 86400000);
      const rules = FOLLOWUP_INVESTIDOR_RULES[inv.classificacao] || FOLLOWUP_INVESTIDOR_RULES.C;
      if (diasSem >= rules.dias_intermedio) alertas.follow_up_urgente.push({ nome: inv.nome, classificacao: inv.classificacao, diasSem, proximoLimite: rules.dias_frio });
    }
    return c.json({ ok: true, atualizados: 0, detalhes: [], alertas, desactivado: "A classificação de investidores é automática: sai do scorecard de qualificação de cada contacto analisado (SOP 23, 4.10)" });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Relatorio semanal de consultores — port de routes.js 2915-2997 ──
app.get("/relatorio/consultores", async (c: any) => {
  try {
    const { rows: consultores } = await pool.query("SELECT * FROM consultores ORDER BY score_prioridade DESC NULLS LAST");
    const { rows: imoveis } = await pool.query("SELECT consultor_id, origem, estado, check_qualidade FROM imoveis WHERE consultor_id IS NOT NULL");
    const { rows: interacoes } = await pool.query("SELECT consultor_id, data_hora, direcao FROM consultor_interacoes WHERE canal IS DISTINCT FROM 'Nota'");
    const now = new Date();

    const leadCounts = consultores.map((cn: any) =>
      imoveis.filter((i: any) => i.consultor_id === cn.id).length
    );
    const maxLeads = Math.max(...leadCounts, 1);

    const report: any = {
      gerado_em: now.toISOString(),
      semana: `${now.toISOString().slice(0, 10)} (Semana ${Math.ceil((now.getDate()) / 7)})`,
      total_consultores: consultores.length,
      distribuicao: { A: 0, B: 0, C: 0, D: 0, Inativo: 0 },
      top5: [],
      consultores_detalhados: [],
      alertas: { sem_contacto_48h: 0, inativos_15d: 0, inativos_60d: 0 },
      metricas_globais: { media_score: 0, media_qualidade: 0, total_imoveis: imoveis.length, consultores_com_imoveis: 0, consultores_com_interacoes: 0 },
    };

    let somaScore = 0, somaQual = 0, comImoveis = 0;

    for (const cn of consultores) {
      const meusImoveis = imoveis.filter((i: any) => i.consultor_id === cn.id);
      const totalIm = meusImoveis.length;
      const minhasInt = interacoes.filter((i: any) => i.consultor_id === cn.id);

      const somaQ = meusImoveis.reduce((sum: number, im: any) => sum + qualidadeImovel(im.estado), 0);
      const tq = totalIm > 0 ? Math.round(somaQ / totalIm * 100) : 0;
      const vol = Math.min(Math.round(totalIm / maxLeads * 100), 100);

      const tempos: number[] = [];
      for (let i = 0; i < minhasInt.length; i++) {
        if (minhasInt[i].direcao === "Enviado") {
          const resp = minhasInt.slice(i + 1).find((x: any) => isDirecaoResposta(x.direcao));
          if (resp) { const h = (new Date(resp.data_hora).getTime() - new Date(minhasInt[i].data_hora).getTime()) / 3600000; if (h >= 0) tempos.push(h); }
        }
      }
      const tmr = tempos.length > 0 ? Math.round(tempos.reduce((a, b) => a + b, 0) / tempos.length * 10) / 10 : null;
      const sp = tempos.length > 0 ? Math.max(0, Math.min(100, Math.round(100 - (tmr as number) * 2))) : 50;

      const score = totalIm > 0 ? Math.round(tq * 0.5 + vol * 0.3 + sp * 0.2) : 0;
      const classe = totalIm > 0 ? CLASSE_POR_SCORE(score) : "D";

      // Contagem reiniciada a 17/11/2026 (_shared/alertasContacto.js).
      const diasCriado = diasContados(Math.floor((now.getTime() - new Date(cn.created_at).getTime()) / 86400000), now);
      const ultimaInt = minhasInt.sort((a: any, b: any) => new Date(b.data_hora).getTime() - new Date(a.data_hora).getTime())[0];
      const diasSemContacto = ultimaInt ? diasContados(Math.floor((now.getTime() - new Date(ultimaInt.data_hora).getTime()) / 86400000), now) : null;

      report.distribuicao[classe]++;
      if (totalIm > 0) { comImoveis++; somaScore += score; somaQual += tq; }
      if (minhasInt.length > 0) report.metricas_globais.consultores_com_interacoes++;
      if (diasCriado > 2 && minhasInt.length === 0) report.alertas.sem_contacto_48h++;
      if (diasSemContacto !== null && diasSemContacto > 15) report.alertas.inativos_15d++;
      if ((diasSemContacto !== null && diasSemContacto > 60) || (diasSemContacto === null && diasCriado > 60)) report.alertas.inativos_60d++;

      const imoveisDetalhe = meusImoveis.map((im: any) => ({
        nome: im.nome_consultor, estado: (im.estado || "").replace(/^\d+-\s*/, ""),
        qualidade: Math.round(qualidadeImovel(im.estado) * 100),
      }));

      report.consultores_detalhados.push({
        nome: cn.nome, score, classe, classeLabel: CLASSE_LABEL[classe] || classe,
        taxaQualidade: tq, volume: totalIm, tempoResposta: tmr,
        estatuto: cn.estatuto, agencia: (() => { try { return JSON.parse(cn.imobiliaria || "[]").join(", "); } catch { return ""; } })(),
        contacto: cn.contacto, email: cn.email,
        diasSemContacto, proximoFollowUp: cn.data_proximo_follow_up,
        imoveis: imoveisDetalhe, interacoes: minhasInt.length,
      });
    }

    report.metricas_globais.consultores_com_imoveis = comImoveis;
    report.metricas_globais.media_score = comImoveis > 0 ? Math.round(somaScore / comImoveis) : 0;
    report.metricas_globais.media_qualidade = comImoveis > 0 ? Math.round(somaQual / comImoveis) : 0;
    report.top5 = report.consultores_detalhados.filter((cn: any) => cn.score > 0).slice(0, 5).map((cn: any) => ({
      nome: cn.nome, score: cn.score, classe: cn.classe, imoveis: cn.volume, qualidade: cn.taxaQualidade,
    }));

    return c.json(report);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Run-all automacoes — port de routes.js 2999-3011 ──
// O Express fazia fetch interno aos seus proprios /api/crm/automation/<ep>.
// Em Hono dispatchamos internamente via app.request() (basePath /crm) para os
// handlers ja portados — mesmo conjunto, mesma ordem, mesma forma de resultado.
app.post("/automation/run-all", async (c: any) => {
  try {
    const results: Record<string, any> = {};
    for (const ep of ["score-investidores", "score-prioridade-consultores"]) {
      try {
        const r = await app.request(`/crm/automation/${ep}`, { method: "POST" });
        results[ep] = await r.json();
      } catch (e) { results[ep] = { error: (e as Error).message }; }
    }
    return c.json({ ok: true, results });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Audit log — port de routes.js 3014-3025 ──
app.get("/audit", async (c: any) => {
  try {
    const limit = c.req.query("limit") ?? "50";
    const tabela = c.req.query("tabela");
    let query = "SELECT * FROM audit_log";
    const params: any[] = [];
    if (tabela) { query += " WHERE tabela = $1"; params.push(tabela); }
    query += ` ORDER BY created_at DESC LIMIT $${params.length + 1}`;
    params.push(+limit);
    const { rows } = await pool.query(query, params);
    return c.json(rows);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Undo (reverter alteracao via audit log) — port de routes.js 3028-3078 ──
app.post("/undo/:auditId", async (c: any) => {
  try {
    const { rows } = await pool.query("SELECT * FROM audit_log WHERE id = $1", [c.req.param("auditId")]);
    if (!rows[0]) return c.json({ error: "Entrada não encontrada" }, 404);
    const entry = rows[0];
    const tabela = entry.tabela;
    const registoId = entry.registo_id;

    if (entry.acao === "UPDATE" && entry.dados_anteriores) {
      const anterior = JSON.parse(entry.dados_anteriores);
      const SKIP = new Set(["id", "created_at", "notion_id"]);
      const fields = Object.entries(anterior).filter(([k]) => !SKIP.has(k));
      const sets = fields.map(([k], i) => `${k} = $${i + 1}`);
      const params = [...fields.map(([, v]) => v), registoId];
      await pool.query(`UPDATE ${tabela} SET ${sets.join(", ")} WHERE id = $${params.length}`, params);
      await pool.query(
        "INSERT INTO audit_log (tabela, registo_id, acao, dados_anteriores, dados_novos) VALUES ($1, $2, $3, $4, $5)",
        [tabela, registoId, "UNDO", entry.dados_novos, entry.dados_anteriores],
      );
      return c.json({ ok: true, action: "restored", tabela, registoId });
    } else if (entry.acao === "DELETE" && entry.dados_anteriores) {
      const anterior = JSON.parse(entry.dados_anteriores);
      const fields = Object.entries(anterior).filter(([, v]) => v !== undefined && v !== null);
      const cols = fields.map(([k]) => k);
      const vals = fields.map((_, i) => `$${i + 1}`);
      const params = fields.map(([, v]) => v);
      await pool.query(`INSERT INTO ${tabela} (${cols.join(", ")}) VALUES (${vals.join(", ")}) ON CONFLICT (id) DO NOTHING`, params);
      await pool.query(
        "INSERT INTO audit_log (tabela, registo_id, acao, dados_anteriores, dados_novos) VALUES ($1, $2, $3, $4, $5)",
        [tabela, registoId, "UNDO_DELETE", null, entry.dados_anteriores],
      );
      return c.json({ ok: true, action: "restored_deleted", tabela, registoId });
    } else if (entry.acao === "INSERT") {
      await pool.query(`DELETE FROM ${tabela} WHERE id = $1`, [registoId]);
      await pool.query(
        "INSERT INTO audit_log (tabela, registo_id, acao, dados_anteriores, dados_novos) VALUES ($1, $2, $3, $4, $5)",
        [tabela, registoId, "UNDO_INSERT", entry.dados_novos, null],
      );
      return c.json({ ok: true, action: "deleted_created", tabela, registoId });
    } else {
      return c.json({ error: "Não é possível reverter esta ação" }, 400);
    }
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Backup — port de routes.js 3081-3243 ──
const BACKUP_TABLES = ["imoveis", "investidores", "consultores", "negocios", "despesas", "tarefas"];

app.get("/backup", async (c: any) => {
  const denied = await requireAdminAudit(c);
  if (denied) return denied;
  try {
    const backup: any = {};
    let total = 0;
    for (const t of BACKUP_TABLES) {
      const { rows } = await pool.query(`SELECT * FROM ${t}`);
      backup[t] = rows;
      total += rows.length;
    }
    const { rows: audit } = await pool.query("SELECT * FROM audit_log ORDER BY created_at DESC LIMIT 500");
    backup.audit_log = audit;
    backup.exported_at = new Date().toISOString();
    backup.total = total;
    if (c.req.query("download") === "true") {
      c.header("Content-Type", "application/json");
      c.header("Content-Disposition", `attachment; filename=somnium-backup-${new Date().toISOString().slice(0, 10)}.json`);
    }
    return c.json(backup);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/backup/auto", async (c: any) => {
  const denied = await requireAdminAudit(c);
  if (denied) return denied;
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS backups (
        id SERIAL PRIMARY KEY,
        data JSONB NOT NULL,
        total_registos INT DEFAULT 0,
        created_at TEXT DEFAULT (NOW()::TEXT)
      )
    `);
    const backup: any = {};
    let total = 0;
    for (const t of BACKUP_TABLES) {
      const { rows } = await pool.query(`SELECT * FROM ${t}`);
      backup[t] = rows;
      total += rows.length;
    }
    await pool.query(
      "INSERT INTO backups (data, total_registos, created_at) VALUES ($1, $2, $3)",
      [JSON.stringify(backup), total, new Date().toISOString()],
    );
    await pool.query(`DELETE FROM backups WHERE id NOT IN (SELECT id FROM backups ORDER BY created_at DESC LIMIT 30)`);
    return c.json({ ok: true, total, timestamp: new Date().toISOString() });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/backup/list", async (c: any) => {
  const denied = await requireAdminAudit(c);
  if (denied) return denied;
  try {
    await pool.query(`CREATE TABLE IF NOT EXISTS backups (id SERIAL PRIMARY KEY, data JSONB NOT NULL, total_registos INT DEFAULT 0, created_at TEXT DEFAULT (NOW()::TEXT))`);
    const { rows } = await pool.query("SELECT id, total_registos, created_at FROM backups ORDER BY created_at DESC LIMIT 30");
    return c.json(rows);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/backup/restore/:id", async (c: any) => {
  const denied = await requireAdminAudit(c);
  if (denied) return denied;
  try {
    const body = await c.req.json().catch(() => ({}));
    const { rows } = await pool.query("SELECT * FROM backups WHERE id = $1", [c.req.param("id")]);
    if (!rows[0]) return c.json({ error: "Backup não encontrado" }, 404);

    const restoreRegiao = (body?.regiao === "AMP" || body?.regiao === "Coimbra") ? body.regiao : null;
    const confirmPerdaAmp = body?.confirm_perda_amp === true;

    const backup = typeof rows[0].data === "string" ? JSON.parse(rows[0].data) : rows[0].data;
    const backupTemAmp = (backup.imoveis || []).some((r: any) => r.regiao === "AMP")
      || (backup.consultores || []).some((r: any) => r.regiao === "AMP")
      || (backup.negocios || []).some((r: any) => r.regiao === "AMP");
    // guard:deleted-at-ok — conta linhas FÍSICAS (incl. lixeira) p/ avisar de perda real num restore
    const { rows: ampActual } = await pool.query(
      `SELECT (SELECT COUNT(*)::int FROM imoveis WHERE regiao = 'AMP') AS imoveis,
              (SELECT COUNT(*)::int FROM consultores WHERE regiao = 'AMP') AS consultores,
              (SELECT COUNT(*)::int FROM negocios WHERE regiao = 'AMP') AS negocios`,
    );
    const totalAmpAtual = (ampActual[0]?.imoveis || 0) + (ampActual[0]?.consultores || 0) + (ampActual[0]?.negocios || 0);
    if (!restoreRegiao && !backupTemAmp && totalAmpAtual > 0 && !confirmPerdaAmp) {
      return c.json({
        error: "Restore bloqueado: backup é anterior à expansão AMP e existem " + totalAmpAtual +
          ' registos AMP que seriam perdidos. Reenvie com {"confirm_perda_amp":true} para forçar, ' +
          'ou {"regiao":"Coimbra"} para restaurar só Coimbra preservando AMP.',
        amp_atual: ampActual[0],
        backup_tem_amp: backupTemAmp,
      }, 409);
    }

    const currentBackup: any = {};
    let currentTotal = 0;
    for (const t of BACKUP_TABLES) {
      const { rows: current } = await pool.query(`SELECT * FROM ${t}`);
      currentBackup[t] = current;
      currentTotal += current.length;
    }
    await pool.query(`CREATE TABLE IF NOT EXISTS backups (id SERIAL PRIMARY KEY, data JSONB NOT NULL, total_registos INT DEFAULT 0, created_at TEXT DEFAULT (NOW()::TEXT))`);
    await pool.query(
      "INSERT INTO backups (data, total_registos, created_at) VALUES ($1, $2, $3)",
      [JSON.stringify(currentBackup), currentTotal, new Date().toISOString() + "_pre_restore"],
    );

    let restored = 0;
    for (const t of BACKUP_TABLES) {
      if (!backup[t]?.length) continue;
      if (restoreRegiao) {
        const colsCheck = await pool.query(
          `SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 AND column_name='regiao' LIMIT 1`, [t]);
        const hasRegiao = (colsCheck.rowCount ?? 0) > 0;
        if (hasRegiao) {
          await pool.query(`DELETE FROM ${t} WHERE regiao = $1`, [restoreRegiao]);
        } else {
          continue;
        }
        for (const row of backup[t]) {
          if ((row.regiao || "Coimbra") !== restoreRegiao) continue;
          const fields = Object.entries(row).filter(([, v]) => v !== undefined && v !== null);
          const cols = fields.map(([k]) => k);
          const vals = fields.map((_, i) => `$${i + 1}`);
          await pool.query(`INSERT INTO ${t} (${cols.join(", ")}) VALUES (${vals.join(", ")}) ON CONFLICT (id) DO NOTHING`, fields.map(([, v]) => v));
          restored++;
        }
      } else {
        await pool.query(`DELETE FROM ${t}`);
        for (const row of backup[t]) {
          const fields = Object.entries(row).filter(([, v]) => v !== undefined && v !== null);
          const cols = fields.map(([k]) => k);
          const vals = fields.map((_, i) => `$${i + 1}`);
          await pool.query(`INSERT INTO ${t} (${cols.join(", ")}) VALUES (${vals.join(", ")}) ON CONFLICT (id) DO NOTHING`, fields.map(([, v]) => v));
          restored++;
        }
      }
    }
    return c.json({ ok: true, restored, fromBackup: rows[0].created_at, regiao: restoreRegiao || "global" });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/backup/:id/download", async (c: any) => {
  const denied = await requireAdminAudit(c);
  if (denied) return denied;
  try {
    const { rows } = await pool.query("SELECT * FROM backups WHERE id = $1", [c.req.param("id")]);
    if (!rows[0]) return c.json({ error: "Backup não encontrado" }, 404);
    const data = typeof rows[0].data === "string" ? JSON.parse(rows[0].data) : rows[0].data;
    data.exported_at = rows[0].created_at;
    data.total = rows[0].total_registos;
    c.header("Content-Type", "application/json");
    c.header("Content-Disposition", `attachment; filename=somnium-backup-${rows[0].created_at.slice(0, 10)}.json`);
    return c.json(data);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});



// ── Análise IA da localização (pontos de interesse + pontos fortes/fracos) — gémeo em routes.js ──
app.get("/imoveis/:id/analise-localizacao-ia", async (c: any) => {
  try {
    const id = c.req.param("id");
    const dados = await lerAnaliseLocalizacao(pool, id);
    const fila = await estadoIA(pool, TIPO_FILA_LOCALIZACAO, id);
    return c.json({ dados, fila: fila ? { estado: fila.estado, erro: fila.erro, updated_at: fila.updated_at } : null, em_fila: emFilaIA(fila) });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});
app.post("/imoveis/:id/analise-localizacao-ia/pesquisa", async (c: any) => {
  try { return c.json({ dados: await guardarPesquisa(pool, c.req.param("id"), await c.req.json().catch(() => null)) }); }
  catch (e) { return c.json({ error: (e as Error).message }, 400); }
});
app.patch("/imoveis/:id/analise-localizacao-ia", async (c: any) => {
  try { return c.json({ dados: await atualizarDecisoes(pool, c.req.param("id"), await c.req.json().catch(() => ({}))) }); }
  catch (e) { return c.json({ error: (e as Error).message }, 400); }
});
app.post("/imoveis/:id/analise-localizacao-ia/analisar", async (c: any) => {
  try {
    const id = c.req.param("id");
    const { prompt, total_validados } = await construirPedidoAnalise(pool, id);
    await enfileirarIA(pool, { tipo: TIPO_FILA_LOCALIZACAO, ref_id: id, prompt, modelo: "opus", contexto: { total_validados } });
    return c.json({ dados: await marcarAnalisePedida(pool, id), em_fila: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 400); }
});
// A imagem é gerada no browser (a Edge Function não tem CPU para a compor); aqui só se guarda e regista.
app.post("/imoveis/:id/analise-localizacao-ia/estudo", async (c: any) => {
  try {
    const id = c.req.param("id");
    const body = await c.req.parseBody();
    const file = body["imagem"] as File | undefined;
    if (!file || typeof file === "string") return c.json({ error: "Imagem do estudo em falta" }, 400);
    const tipo = file.type === "image/png" ? "image/png" : "image/jpeg";
    const url = await uploadPublic("Imoveis", `imoveis/${id}/localizacao_estudo_${Date.now()}.${tipo === "image/png" ? "png" : "jpg"}`, new Uint8Array(await file.arrayBuffer()), tipo);
    let meta: any = {};
    try { meta = JSON.parse(String(body["meta"] || "{}")); } catch { /* sem meta */ }
    return c.json(await registarEstudo(pool, id, { url, meta }));
  } catch (e) { console.error("[analise-localizacao-ia/estudo]", e); return c.json({ error: (e as Error).message }, 400); }
});
app.post("/imoveis/:id/analise-localizacao-ia/aplicar", async (c: any) => {
  try { return c.json(await aplicarAFicha(pool, c.req.param("id"))); }
  catch (e) { return c.json({ error: (e as Error).message }, 400); }
});



// "relatorios-semanais", "relatorios-documentos" e "reunioes-documentos" são
// conteúdo interno de administração (resumos de reuniões, relatórios da
// equipa) sem módulo nenhum a cobri-los — qualquer utilizador autenticado
// conseguia lê-los/geri-los. Não há caso de uso legítimo para parceiro/
// investidor (roles externos, sem a área "administracao" em ROLE_AREAS);
// bloqueiam-se aqui sem restringir os roles internos (admin/comercial/
// financeiro/operacoes), que já usam isto nas páginas de Administração.
app.use("/relatorios-semanais", async (c: any, next: any) => {
  const u = await resolveCrmUser(c);
  if (u && RECORD_RESTRICTED_ROLES.has(u.role)) return c.json({ error: "Sem acesso" }, 403);
  return next();
});
app.use("/relatorios-semanais/*", async (c: any, next: any) => {
  const u = await resolveCrmUser(c);
  if (u && RECORD_RESTRICTED_ROLES.has(u.role)) return c.json({ error: "Sem acesso" }, 403);
  return next();
});
app.use("/relatorios-documentos", async (c: any, next: any) => {
  const u = await resolveCrmUser(c);
  if (u && RECORD_RESTRICTED_ROLES.has(u.role)) return c.json({ error: "Sem acesso" }, 403);
  return next();
});
app.use("/relatorios-conversas", async (c: any, next: any) => {
  const u = await resolveCrmUser(c);
  if (u && RECORD_RESTRICTED_ROLES.has(u.role)) return c.json({ error: "Sem acesso" }, 403);
  return next();
});
app.use("/reunioes-documentos", async (c: any, next: any) => {
  const u = await resolveCrmUser(c);
  if (u && RECORD_RESTRICTED_ROLES.has(u.role)) return c.json({ error: "Sem acesso" }, 403);
  return next();
});
app.use("/reunioes-documentos/*", async (c: any, next: any) => {
  const u = await resolveCrmUser(c);
  if (u && RECORD_RESTRICTED_ROLES.has(u.role)) return c.json({ error: "Sem acesso" }, 403);
  return next();
});

// ── Relatorios Semanais Administracao — port de routes.js 3410-3510 ──
app.get("/relatorios-semanais", async (c: any) => {
  try {
    const { rows } = await pool.query(
      "SELECT id, semana_iso, data_inicio, data_fim, titulo, subtitulo, reuniao_ids, notas, created_at, updated_at FROM relatorios_semanais ORDER BY data_inicio DESC",
    );
    return c.json(rows);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Documentos (PDF/PPTX) por semana, no bucket privado "Relatorios" do Storage.
// Devolve [{ semana, ficheiros: [{ nome, ext, tamanho, atualizado, url (assinada 1h) }] }]
app.get("/relatorios-documentos", async (c: any) => {
  try {
    if (!supabase) return c.json([]);
    const BUCKET = "Relatorios";
    const { data: folders, error } = await supabase.storage
      .from(BUCKET).list("", { limit: 200, sortBy: { column: "name", order: "desc" } });
    if (error) throw error;
    const semanas = (folders || []).filter((f: any) => f.id === null && /^\d{4}-W\d{2}$/.test(f.name));
    const out: any[] = [];
    for (const s of semanas) {
      const { data: files } = await supabase.storage.from(BUCKET).list(s.name, { limit: 200 });
      const ficheiros: any[] = [];
      for (const f of (files || [])) {
        const ext = (f.name.split(".").pop() || "").toLowerCase();
        if (!["pdf", "pptx"].includes(ext)) continue;
        const { data: signed } = await supabase.storage
          .from(BUCKET).createSignedUrl(`${s.name}/${f.name}`, 60 * 60);
        ficheiros.push({
          nome: f.name,
          ext,
          tamanho: f.metadata?.size ?? null,
          atualizado: f.updated_at || f.created_at || null,
          url: signed?.signedUrl || null,
        });
      }
      if (ficheiros.length) {
        ficheiros.sort((a: any, b: any) => a.nome.localeCompare(b.nome));
        out.push({ semana: s.name, ficheiros });
      }
    }
    out.sort((a: any, b: any) => b.semana.localeCompare(a.semana));
    return c.json(out);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Relatórios das conversas WhatsApp (pipeline semanal no Mac, sexta 04:00).
// Bucket privado "Relatorios", pasta conversas/<AAAA-MM-DD>/ (sexta em que terminou a semana).
// Devolve [{ semana, ficheiros: [{ nome, tamanho, atualizado, url (assinada 1h) }] }]
app.get("/relatorios-conversas", async (c: any) => {
  try {
    if (!supabase) return c.json([]);
    const BUCKET = "Relatorios";
    const { data: folders, error } = await supabase.storage
      .from(BUCKET).list("conversas", { limit: 200, sortBy: { column: "name", order: "desc" } });
    if (error) throw error;
    const semanas = (folders || []).filter((f: any) => f.id === null && /^\d{4}-\d{2}-\d{2}$/.test(f.name));
    const out: any[] = [];
    for (const s of semanas) {
      const pasta = `conversas/${s.name}`;
      const { data: files } = await supabase.storage.from(BUCKET).list(pasta, { limit: 200 });
      const ficheiros: any[] = [];
      for (const f of (files || [])) {
        if (!f.name.toLowerCase().endsWith(".pdf")) continue;
        const { data: signed } = await supabase.storage.from(BUCKET).createSignedUrl(`${pasta}/${f.name}`, 60 * 60);
        ficheiros.push({ nome: f.name, tamanho: f.metadata?.size ?? null, atualizado: f.updated_at || f.created_at || null, url: signed?.signedUrl || null });
      }
      if (ficheiros.length) {
        ficheiros.sort((a: any, b: any) => a.nome.localeCompare(b.nome));
        out.push({ semana: s.name, ficheiros });
      }
    }
    out.sort((a: any, b: any) => b.semana.localeCompare(a.semana));
    return c.json(out);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Eliminar um documento de reuniao do Storage (bucket Relatorios)
app.delete("/relatorios-documentos", async (c: any) => {
  try {
    if (!supabase) return c.json({ error: "Storage indisponível" }, 503);
    const { semana, nome } = await c.req.json().catch(() => ({}));
    if (!semana || !nome || !/^\d{4}-W\d{2}$/.test(semana)) return c.json({ error: "semana/nome inválidos" }, 400);
    if (String(nome).includes("/") || String(nome).includes("..")) return c.json({ error: "nome inválido" }, 400);
    const caminho = `${semana}/${nome}`;
    const { error } = await supabase.storage.from("Relatorios").remove([caminho]);
    if (error) throw error;
    return c.json({ ok: true, removido: caminho });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ════════════════════════════════════════════════════════════════
// REUNIOES DOCUMENTOS — reunioes editaveis com upload de ficheiros
// Ficheiros no bucket privado "Relatorios" do Storage em <pasta>/<ficheiro>.
// ════════════════════════════════════════════════════════════════
const REUNIOES_BUCKET = "Relatorios";
let _reunioesTableEnsured = false;
async function ensureReunioesTable() {
  if (_reunioesTableEnsured) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS reunioes_documentos (
      id TEXT PRIMARY KEY,
      titulo TEXT NOT NULL,
      data TEXT,
      semana_iso TEXT,
      notas TEXT,
      pasta TEXT NOT NULL,
      created_at TEXT DEFAULT (NOW()::TEXT),
      updated_at TEXT DEFAULT (NOW()::TEXT)
    );
  `);
  _reunioesTableEnsured = true;
}

function semanaIsoDeData(dataIso: string | null | undefined): string | null {
  if (!dataIso) return null;
  try {
    const d = new Date(dataIso);
    const date = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
    const dayNum = date.getUTCDay() || 7;
    date.setUTCDate(date.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(date.getUTCFullYear(), 0, 1));
    const weekNum = Math.ceil(((date.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
    return `${date.getUTCFullYear()}-W${String(weekNum).padStart(2, "0")}`;
  } catch { return null; }
}

async function listarFicheirosReuniao(pasta: string): Promise<any[]> {
  if (!supabase || !pasta) return [];
  const { data: files } = await supabase.storage.from(REUNIOES_BUCKET).list(pasta, { limit: 200 });
  const out: any[] = [];
  for (const f of (files || [])) {
    if (f.id === null) continue;
    const ext = (f.name.split(".").pop() || "").toLowerCase();
    const { data: signed } = await supabase.storage
      .from(REUNIOES_BUCKET).createSignedUrl(`${pasta}/${f.name}`, 60 * 60);
    out.push({
      nome: f.name,
      ext,
      tamanho: f.metadata?.size ?? null,
      atualizado: f.updated_at || f.created_at || null,
      url: signed?.signedUrl || null,
    });
  }
  out.sort((a: any, b: any) => a.nome.localeCompare(b.nome));
  return out;
}

app.get("/reunioes-documentos", async (c: any) => {
  try {
    await ensureReunioesTable();
    const { rows: existentes } = await pool.query("SELECT pasta FROM reunioes_documentos");
    const pastasExistentes = new Set(existentes.map((r: any) => r.pasta));

    if (supabase) {
      const { data: folders } = await supabase.storage
        .from(REUNIOES_BUCKET).list("", { limit: 200, sortBy: { column: "name", order: "desc" } });
      const semanas = (folders || []).filter((f: any) => f.id === null && /^\d{4}-W\d{2}$/.test(f.name));
      for (const s of semanas) {
        if (pastasExistentes.has(s.name)) continue;
        const ficheiros = await listarFicheirosReuniao(s.name);
        if (!ficheiros.length) continue;
        const id = crypto.randomUUID();
        await pool.query(
          `INSERT INTO reunioes_documentos (id, titulo, data, semana_iso, pasta) VALUES ($1, $2, NULL, $3, $4)`,
          [id, `Reunião ${s.name}`, s.name, s.name],
        );
        pastasExistentes.add(s.name);
      }
    }

    const { rows } = await pool.query(
      "SELECT * FROM reunioes_documentos ORDER BY COALESCE(data, semana_iso, created_at) DESC, created_at DESC",
    );
    const out: any[] = [];
    for (const r of rows) {
      out.push({ ...r, ficheiros: await listarFicheirosReuniao(r.pasta) });
    }
    return c.json(out);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/reunioes-documentos", async (c: any) => {
  try {
    await ensureReunioesTable();
    const { titulo, data, notas } = await c.req.json().catch(() => ({}));
    if (!titulo || !String(titulo).trim()) return c.json({ error: "Título obrigatório" }, 400);
    const id = crypto.randomUUID();
    const pasta = `reunioes/${id}`;
    const { rows: [r] } = await pool.query(
      `INSERT INTO reunioes_documentos (id, titulo, data, semana_iso, notas, pasta)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [id, String(titulo).trim(), data || null, semanaIsoDeData(data), notas || null, pasta],
    );
    return c.json({ ...r, ficheiros: [] }, 201);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.put("/reunioes-documentos/:id", async (c: any) => {
  try {
    await ensureReunioesTable();
    const { titulo, data, notas } = await c.req.json().catch(() => ({}));
    const sets = ["updated_at = $1"];
    const params: any[] = [new Date().toISOString()];
    if (titulo !== undefined) { params.push(titulo); sets.push(`titulo = $${params.length}`); }
    if (data !== undefined) {
      params.push(data || null); sets.push(`data = $${params.length}`);
      params.push(semanaIsoDeData(data)); sets.push(`semana_iso = $${params.length}`);
    }
    if (notas !== undefined) { params.push(notas || null); sets.push(`notas = $${params.length}`); }
    params.push(c.req.param("id"));
    const { rows: [r] } = await pool.query(
      `UPDATE reunioes_documentos SET ${sets.join(", ")} WHERE id = $${params.length} RETURNING *`, params,
    );
    if (!r) return c.json({ error: "Reunião não encontrada" }, 404);
    return c.json({ ...r, ficheiros: await listarFicheirosReuniao(r.pasta) });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.delete("/reunioes-documentos/:id", async (c: any) => {
  try {
    await ensureReunioesTable();
    const { rows: [r] } = await pool.query("SELECT pasta FROM reunioes_documentos WHERE id = $1", [c.req.param("id")]);
    if (!r) return c.json({ error: "Não encontrada" }, 404);
    if (supabase) {
      const { data: files } = await supabase.storage.from(REUNIOES_BUCKET).list(r.pasta, { limit: 200 });
      const paths = (files || []).filter((f: any) => f.id !== null).map((f: any) => `${r.pasta}/${f.name}`);
      if (paths.length) await supabase.storage.from(REUNIOES_BUCKET).remove(paths).catch(() => {});
    }
    await pool.query("DELETE FROM reunioes_documentos WHERE id = $1", [c.req.param("id")]);
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/reunioes-documentos/:id/ficheiros", async (c: any) => {
  try {
    const _rl = await checkUploadLimit(c); if (_rl) return _rl;
    await ensureReunioesTable();
    if (!supabase) return c.json({ error: "Storage indisponível" }, 503);
    const { rows: [r] } = await pool.query("SELECT pasta FROM reunioes_documentos WHERE id = $1", [c.req.param("id")]);
    if (!r) return c.json({ error: "Reunião não encontrada" }, 404);
    const form = await c.req.formData();
    const files = form.getAll("ficheiros").filter((f: any): f is File => f instanceof File);
    if (!files.length) return c.json({ error: "Nenhum ficheiro recebido" }, 400);
    for (const file of files) assertSafeUpload(file, 25 * 1024 * 1024, OFFICE_ALLOWED_EXT);
    for (const file of files) {
      const safe = file.name.replace(/[^\w.\- ]+/g, "_");
      const bytes = new Uint8Array(await file.arrayBuffer());
      await uploadPrivate(REUNIOES_BUCKET, `${r.pasta}/${safe}`, bytes, file.type || "application/octet-stream");
    }
    await pool.query("UPDATE reunioes_documentos SET updated_at = $1 WHERE id = $2", [new Date().toISOString(), c.req.param("id")]);
    return c.json({ ficheiros: await listarFicheirosReuniao(r.pasta) });
  } catch (e) { console.error("[reunioes-documentos] upload", (e as Error).message); return c.json({ error: (e as Error).message }, 500); }
});

app.delete("/reunioes-documentos/:id/ficheiros/:nome", async (c: any) => {
  try {
    await ensureReunioesTable();
    if (!supabase) return c.json({ error: "Storage indisponível" }, 503);
    const { rows: [r] } = await pool.query("SELECT pasta FROM reunioes_documentos WHERE id = $1", [c.req.param("id")]);
    if (!r) return c.json({ error: "Reunião não encontrada" }, 404);
    const nome = decodeURIComponent(c.req.param("nome"));
    await supabase.storage.from(REUNIOES_BUCKET).remove([`${r.pasta}/${nome}`]);
    return c.json({ ficheiros: await listarFicheirosReuniao(r.pasta) });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/relatorios-semanais/:id", async (c: any) => {
  try {
    const { rows: [r] } = await pool.query("SELECT * FROM relatorios_semanais WHERE id = $1", [c.req.param("id")]);
    if (!r) return c.json({ error: "Relatório não encontrado" }, 404);
    return c.json(r);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── PDF relatorio semanal — port de routes.js 3427-3460 ──
// O Express servia um pdf_original_path do disco quando existia; em Deno (isolate
// sem FS persistente, sem streamPdfToResAndPersist) geramos sempre do template e
// devolvemos inline via streamToBuffer.
app.get("/relatorios-semanais/:id/pdf", async (c: any) => {
  try {
    const { rows: [r] } = await pool.query("SELECT * FROM relatorios_semanais WHERE id = $1", [c.req.param("id")]);
    if (!r) return c.json({ error: "Relatório não encontrado" }, 404);
    const doc = generateRelatorioSemanalPDF(r);
    const buffer = await streamToBuffer(doc);
    return c.body(buffer, 200, {
      "Content-Type": "application/pdf",
      "Content-Disposition": pdfDisposition(c, `Relatorio_Semanal_${r.semana_iso}.pdf`),
    });
  } catch (e) { console.error("[relatorios-semanais/pdf]", (e as Error).message); return c.json({ error: (e as Error).message }, 500); }
});

// ── Gerar relatorio semanal — port de routes.js 3462-3472 ──
app.post("/relatorios-semanais/gerar", async (c: any) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const { semana_iso, data_inicio, data_fim, regenerar } = body || {};
    const result = await gerarRelatorioSemanal({ semana_iso, data_inicio, data_fim, regenerar });
    return c.json(result);
  } catch (e) { console.error("[relatorios-semanais/gerar]", (e as Error).message); return c.json({ error: (e as Error).message }, 500); }
});

// ── Auto-gerar relatorios semanais — port de routes.js 3474-3484 ──
app.post("/relatorios-semanais/auto-gerar", async (c: any) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const apenas_pendentes = body?.apenas_pendentes ?? c.req.query("apenas_pendentes") === "true";
    const r = await autoGerarRelatoriosSemanaisPendentes({ apenas_pendentes: !!apenas_pendentes });
    return c.json(r);
  } catch (e) { console.error("[relatorios-semanais/auto-gerar]", (e as Error).message); return c.json({ error: (e as Error).message }, 500); }
});

app.delete("/relatorios-semanais/:id", async (c: any) => {
  try {
    const { rowCount } = await pool.query("DELETE FROM relatorios_semanais WHERE id = $1", [c.req.param("id")]);
    if (rowCount === 0) return c.json({ error: "Não encontrado" }, 404);
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.put("/relatorios-semanais/:id", async (c: any) => {
  try {
    const { titulo, subtitulo, conteudo_json, notas } = await c.req.json().catch(() => ({}));
    const sets = ["updated_at = $1"];
    const params: any[] = [new Date().toISOString()];
    if (titulo !== undefined) { params.push(titulo); sets.push(`titulo = $${params.length}`); }
    if (subtitulo !== undefined) { params.push(subtitulo); sets.push(`subtitulo = $${params.length}`); }
    if (conteudo_json !== undefined) {
      params.push(typeof conteudo_json === "string" ? conteudo_json : JSON.stringify(conteudo_json));
      sets.push(`conteudo_json = $${params.length}`);
    }
    if (notas !== undefined) { params.push(notas); sets.push(`notas = $${params.length}`); }
    params.push(c.req.param("id"));
    await pool.query(`UPDATE relatorios_semanais SET ${sets.join(", ")} WHERE id = $${params.length}`, params);
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ════════════════════════════════════════════════════════════════
// PROJETOS FIX AND FLIP — Fases, Tarefas, Fotos
// ════════════════════════════════════════════════════════════════

// Guard de acesso para /projetos — port de userRoutes.js restrictProjetosAccess.
// Ao contrário de /negocios, as rotas aqui não seguem /:id/subpath limpo —
// misturam negocioId-first (/:negocioId/resumo) com sub-recurso-first
// (/fases/:faseId). Para roles restritos (parceiro/investidor):
//   - path negocioId-first → valida acesso ao negócio via `acessos`
//   - path por sub-recurso → bloqueado (sem resolução barata para o negócio dono)
//   - rotas agregadas já auto-filtradas dentro do handler → passam
// Lucro do negocio inteiro (lucro bruto da analise activa do imovel), com
// fallback para lucro_estimado. Usado na vista do investidor. Requer alias `n`.
const LUCRO_TOTAL_NEGOCIO_SQL =
  "COALESCE((SELECT an.lucro_bruto FROM analises an WHERE an.imovel_id = n.imovel_id AND an.activa ORDER BY an.updated_at DESC LIMIT 1), n.lucro_estimado)";

const PROJETOS_SUBRESOURCE_BLOQUEADO = new Set([
  "fases", "tarefas", "fotos", "documentos", "despesas", "investidores", "fracoes", "comentarios", "reunioes",
]);
const PROJETOS_PASSTHROUGH = new Set(["meus", "templates", "calendario", "portfolio"]);
app.use("/projetos/*", async (c: any, next: any) => {
  try {
    const u = await resolveCrmUser(c);
    if (!u || u.role === "admin" || !RECORD_RESTRICTED_ROLES.has(u.role)) return next();

    const path = new URL(c.req.url).pathname;
    const rest = path.replace(/^.*\/projetos\//, "");
    const firstSeg = rest.split("/")[0] || null;

    if (!firstSeg || PROJETOS_PASSTHROUGH.has(firstSeg)) return next();
    if (PROJETOS_SUBRESOURCE_BLOQUEADO.has(firstSeg)) {
      return c.json({ error: "Sem permissão para esta operação" }, 403);
    }

    // Caso contrário, firstSeg é o negocioId
    const r = await pool.query(
      "SELECT 1 FROM acessos WHERE user_id = $1 AND entidade = $2 AND entidade_id = $3",
      [u.id, "negocio", firstSeg],
    );
    if (r.rowCount === 0) return c.json({ error: "Sem acesso a este registo" }, 403);
    return next();
  } catch (e) {
    console.error("[restrictProjetosAccess]", (e as Error).message);
    return next();
  }
});

// ── GET lista de projectos — port de routes.js 3519-3543 ──
app.get("/projetos/meus", async (c: any) => {
  try {
    const u = await resolveCrmUser(c);
    if (!u) {
      const { rows } = await pool.query(`SELECT n.*, i.nome AS imovel_nome FROM negocios n LEFT JOIN imoveis i ON n.imovel_id = i.id WHERE n.deleted_at IS NULL ORDER BY n.created_at DESC LIMIT 200`);
      return c.json({ data: rows, role: "admin" });
    }
    const isRestricted = RECORD_RESTRICTED_ROLES.has(u.role);
    if (!isRestricted) {
      const { rows } = await pool.query(`SELECT n.*, i.nome AS imovel_nome FROM negocios n LEFT JOIN imoveis i ON n.imovel_id = i.id WHERE n.deleted_at IS NULL ORDER BY n.created_at DESC LIMIT 200`);
      return c.json({ data: rows, role: u.role });
    }
    const { rows } = await pool.query(
      `SELECT n.*, i.nome AS imovel_nome, ${LUCRO_TOTAL_NEGOCIO_SQL} AS lucro_total_negocio FROM negocios n
       JOIN acessos a ON a.entidade = 'negocio' AND a.entidade_id = n.id
       LEFT JOIN imoveis i ON n.imovel_id = i.id
       WHERE a.user_id = $1 AND n.deleted_at IS NULL
       ORDER BY n.created_at DESC`,
      [u.id],
    );
    // Investidor ve o lucro do negocio inteiro, nao a quota da Somnium.
    if (u.role === "investidor") for (const r of rows) r.lucro_estimado = r.lucro_total_negocio;
    return c.json({ data: rows, role: u.role });
  } catch (e) { console.error("[projetos/meus]", (e as Error).message); return c.json({ error: (e as Error).message }, 500); }
});

// ── GET analises (cenarios) do imovel de um projecto, so leitura ──
// Para o investidor/parceiro, que nao tem o modulo crm.imoveis: o acesso ao
// negocio ja foi validado pelo middleware /projetos/* (tabela acessos).
app.get("/projetos/:negocioId/analises", async (c: any) => {
  try {
    const { rows } = await pool.query(
      `SELECT a.* FROM analises a JOIN negocios n ON n.imovel_id = a.imovel_id
       WHERE n.id = $1 AND n.deleted_at IS NULL ORDER BY a.activa DESC, a.updated_at DESC`,
      [c.req.param("negocioId")],
    );
    return c.json(rows);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── GET fases + tarefas + fotos — port de routes.js 3546-3583 ──
app.get("/projetos/:negocioId/fases", async (c: any) => {
  try {
    const { rows: fases } = await pool.query(
      `SELECT * FROM projeto_fases WHERE negocio_id = $1 ORDER BY ordem`,
      [c.req.param("negocioId")],
    );
    const ids = fases.map((f: any) => f.id);
    let tarefas: any[] = [];
    let fotosCounts: Record<string, number> = {};
    if (ids.length > 0) {
      const { rows: tarefasRows } = await pool.query(
        `SELECT * FROM projeto_tarefas WHERE fase_id = ANY($1) ORDER BY ordem`,
        [ids],
      );
      tarefas = tarefasRows;
      const { rows: fotosRows } = await pool.query(
        `SELECT fase_id, COUNT(*)::int AS c FROM projeto_fotos WHERE fase_id = ANY($1) GROUP BY fase_id`,
        [ids],
      );
      fotosCounts = Object.fromEntries(fotosRows.map((r: any) => [r.fase_id, r.c]));
    }
    const enriched = fases.map((f: any) => {
      const fts = tarefas.filter((t) => t.fase_id === f.id);
      // Tarefas opcionais por ativar não contam (nem para o total nem para a %)
      const ativas = fts.filter((t) => t.ativa !== false);
      const concluidas = ativas.filter((t) => t.concluida).length;
      const total = ativas.length;
      const percTarefas = total > 0 ? Math.round((concluidas / total) * 100) : 0;
      return {
        ...f,
        tarefas: fts,
        tarefas_total: total,
        tarefas_concluidas: concluidas,
        perc_tarefas: percTarefas,
        fotos_count: fotosCounts[f.id] || 0,
      };
    });
    return c.json({ fases: enriched });
  } catch (e) { console.error("[projetos/fases]", (e as Error).message); return c.json({ error: (e as Error).message }, 500); }
});

// ── POST inicializar fases — usa categoria do negócio (port de routes.js 3586-3591) ──
app.post("/projetos/:negocioId/fases/inicializar", async (c: any) => {
  try {
    const negocioId = c.req.param("negocioId");
    const { rows } = await pool.query("SELECT categoria FROM negocios WHERE id = $1", [negocioId]);
    if (!rows.length) return c.json({ error: "Negócio não encontrado" }, 404);
    const categoria = rows[0].categoria;
    if (!(FASES_POR_CATEGORIA as any)[categoria]) {
      return c.json({ error: `Categoria "${categoria || "—"}" não tem workflow de fases.` }, 400);
    }
    await criarFasesProjecto(negocioId, categoria);
    return c.json({ ok: true, categoria });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── PUT fase — port de routes.js 3594-3636 ──
app.put("/projetos/fases/:faseId", async (c: any) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const { rows: antes } = await pool.query("SELECT estado, fase_key, negocio_id FROM projeto_fases WHERE id = $1", [c.req.param("faseId")]);
    const estadoAntes = antes[0]?.estado;

    const allowed = ["estado", "perc_execucao", "data_inicio_prevista", "data_fim_prevista", "data_inicio_real", "data_fim_real", "orcamento_alocado", "custo_real", "responsavel", "notas"];
    const sets: string[] = [];
    const params: any[] = [];
    for (const k of allowed) {
      if (body[k] !== undefined) {
        params.push(body[k]);
        sets.push(`${k} = $${params.length}`);
      }
    }
    if (sets.length === 0) return c.json({ error: "Sem campos para atualizar" }, 400);
    sets.push(`updated_at = NOW()`);
    params.push(c.req.param("faseId"));
    const { rows } = await pool.query(`UPDATE projeto_fases SET ${sets.join(", ")} WHERE id = $${params.length} RETURNING *`, params);
    if (!rows.length) return c.json({ error: "Fase não encontrada" }, 404);

    if (body.estado === "em_curso" && estadoAntes !== "em_curso") {
      notificarInvestidoresMudancaFase(rows[0].negocio_id, rows[0].fase_key).catch(() => {});
    }

    const user = await resolveCrmUser(c).catch(() => null);
    for (const k of Object.keys(body)) {
      audit({
        negocioId: rows[0].negocio_id, entidade: "fase", entidadeId: rows[0].id,
        acao: "update", campo: k, valorDepois: body[k],
        descricao: `Fase "${rows[0].nome}": ${k} = ${body[k]}`,
        user,
      });
    }
    // Fase reaberta: a percentagem volta a ser a das tarefas
    if (body.estado && body.estado !== "concluida") await recalcularFase(pool, rows[0].id);
    return c.json(rows[0]);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── POST nova tarefa numa fase — port de routes.js 3639-3652 ──
app.post("/projetos/fases/:faseId/tarefas", async (c: any) => {
  try {
    const { descricao, responsavel, deadline, notas } = await c.req.json().catch(() => ({}));
    if (!descricao?.trim()) return c.json({ error: "descricao obrigatória" }, 400);
    const { rows: maxOrdem } = await pool.query("SELECT COALESCE(MAX(ordem), -1) AS m FROM projeto_tarefas WHERE fase_id = $1", [c.req.param("faseId")]);
    const id = crypto.randomUUID();
    const { rows } = await pool.query(
      `INSERT INTO projeto_tarefas (id, fase_id, descricao, ordem, responsavel, deadline, notas)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [id, c.req.param("faseId"), descricao.trim(), maxOrdem[0].m + 1, responsavel || null, deadline || null, notas || null],
    );
    await recalcularFase(pool, c.req.param("faseId"));
    return c.json(rows[0], 201);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── PUT tarefa — port de routes.js 3655-3694 ──
app.put("/projetos/tarefas/:tarefaId", async (c: any) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const { rows: [atual] } = await pool.query("SELECT fase_id, checklist, opcional FROM projeto_tarefas WHERE id = $1", [c.req.param("tarefaId")]);
    if (!atual) return c.json({ error: "Tarefa não encontrada" }, 404);
    // Uma tarefa com checklist só se conclui com os itens obrigatórios feitos
    if (body.concluida) {
      const ch = lerChecklist(atual.checklist);
      if (ch) {
        const inv = ch.por_investidor ? await investidoresDaFase(pool, atual.fase_id) : [];
        if (!checklistCompleta(ch, inv)) {
          return c.json({ error: ch.por_investidor && !inv.length ? "Associa os investidores ao projeto antes de concluir esta tarefa" : "Completa a checklist antes de concluir a tarefa" }, 400);
        }
        const emFalta = documentosEmFalta(ch, inv, await contextoDocumentos(pool, atual.fase_id));
        if (emFalta.length) {
          return c.json({ error: `Faltam ${emFalta.length} documento(s) na checklist: carrega-os antes de concluir a tarefa` }, 400);
        }
      }
    }
    if (body.ativa !== undefined && !atual.opcional) return c.json({ error: "Só as tarefas opcionais se ativam ou desativam" }, 400);
    const allowed = ["descricao", "concluida", "responsavel", "deadline", "notas", "ativa"];
    const sets: string[] = [];
    const params: any[] = [];
    for (const k of allowed) {
      if (body[k] !== undefined) {
        params.push(body[k]);
        sets.push(`${k} = $${params.length}`);
      }
    }
    if (body.concluida !== undefined) {
      params.push(body.concluida ? new Date().toISOString() : null);
      sets.push(`concluida_em = $${params.length}`);
    }
    if (sets.length === 0) return c.json({ error: "Sem campos" }, 400);
    params.push(c.req.param("tarefaId"));
    const { rows } = await pool.query(`UPDATE projeto_tarefas SET ${sets.join(", ")} WHERE id = $${params.length} RETURNING *`, params);
    if (!rows.length) return c.json({ error: "Tarefa não encontrada" }, 404);

    if (body.concluida !== undefined) {
      const { rows: faseRows } = await pool.query("SELECT negocio_id FROM projeto_fases WHERE id = $1", [rows[0].fase_id]);
      const negId = faseRows[0]?.negocio_id;
      if (negId) {
        const user = await resolveCrmUser(c).catch(() => null);
        audit({
          negocioId: negId, entidade: "tarefa", entidadeId: rows[0].id,
          acao: "status_change",
          descricao: `Tarefa "${rows[0].descricao}" ${body.concluida ? "concluída" : "reaberta"}`,
          user,
        });
      }
    }
    await recalcularFase(pool, rows[0].fase_id);
    return c.json(rows[0]);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── PUT item da checklist de uma tarefa (regista quem e quando) — port de routes.js ──
// Um item que pede documento só fica feito com o documento carregado
// (projetoTarefas.ts); doc_id liga um documento do projeto ao item.
app.put("/projetos/tarefas/:tarefaId/checklist", async (c: any) => {
  try {
    const { chave, feito, nota, doc_id, na } = await c.req.json().catch(() => ({}));
    const { rows: [t] } = await pool.query("SELECT fase_id, checklist FROM projeto_tarefas WHERE id = $1", [c.req.param("tarefaId")]);
    if (!t) return c.json({ error: "Tarefa não encontrada" }, 404);
    const ch = lerChecklist(t.checklist);
    const k = String(chave || "");
    const itemK = k.includes(":") ? k.split(":").pop() : k;
    const item = ch?.itens.find((i: any) => i.k === itemK);
    if (!item) return c.json({ error: "Item da checklist inválido" }, 400);
    const u = await resolveCrmUser(c).catch(() => null);
    const autor = getAuditUser().userNome || u?.nome || u?.email || null;
    const anterior = ch.estado?.[k] || {};
    const ctx = pedeDocumento(item) ? await contextoDocumentos(pool, t.fase_id) : null;
    let doc = anterior.doc || null;
    if (doc_id !== undefined) {
      const d = doc_id ? ctx?.docsProjeto.find((x: any) => x.id === doc_id) : null;
      if (doc_id && (!item.doc || !d)) return c.json({ error: "Documento inválido para este item" }, 400);
      doc = d ? { id: d.id, nome: d.nome, url: d.url } : null;
    }
    // «Não aplicável» (só itens com documento): fica feito sem prova, com o motivo.
    // na = motivo marca; na = null (ou desmarcar o item) anula.
    if (na !== undefined && !pedeDocumento(item)) return c.json({ error: "Só os itens com documento se marcam como não aplicáveis" }, 400);
    if (na && !String(na).trim()) return c.json({ error: "Indica o motivo de não se aplicar" }, 400);
    const naFinal = na !== undefined ? (na ? String(na).trim() : null) : (feito === false ? null : anterior.na || null);
    const mudou = feito !== undefined || na !== undefined;
    ch.estado = { ...(ch.estado || {}), [k]: {
      feito: na !== undefined ? !!naFinal : feito !== undefined ? !!feito : !!anterior.feito,
      nota: nota !== undefined ? String(nota) : (anterior.nota || ""),
      por: mudou ? autor : anterior.por || null,
      em: mudou ? new Date().toISOString() : anterior.em || null,
      ...(doc ? { doc } : {}),
      ...(naFinal ? { na: naFinal } : {}),
    } };
    if (ch.estado[k].feito && !ch.estado[k].na && ctx && !documentoDoItem(item, k, ch.estado, ctx)) {
      return c.json({ error: item.imovel ? "Preenche primeiro na ficha do imóvel o nome e o NIF do proprietário" : "Carrega o documento antes de assinalar este item" }, 400);
    }
    const { rows } = await pool.query("UPDATE projeto_tarefas SET checklist = $1 WHERE id = $2 RETURNING *", [JSON.stringify(ch), c.req.param("tarefaId")]);
    await recalcularFase(pool, t.fase_id);
    return c.json(rows[0]);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── DELETE tarefa — port de routes.js 3696-3701 ──
app.delete("/projetos/tarefas/:tarefaId", async (c: any) => {
  try {
    const { rows: [t] } = await pool.query("DELETE FROM projeto_tarefas WHERE id = $1 RETURNING fase_id", [c.req.param("tarefaId")]);
    if (t) await recalcularFase(pool, t.fase_id);
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── GET fotos do projecto — port de routes.js 3716-3728 ──
app.get("/projetos/:negocioId/fotos", async (c: any) => {
  try {
    const { rows } = await pool.query(
      `SELECT pf.*, f.fase_key, f.nome AS fase_nome, f.ordem AS fase_ordem
       FROM projeto_fotos pf
       JOIN projeto_fases f ON pf.fase_id = f.id
       WHERE pf.negocio_id = $1
       ORDER BY f.ordem, pf.created_at`,
      [c.req.param("negocioId")],
    );
    return c.json({ fotos: rows });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── POST fotos da fase — port de routes.js 3730-3750 ──
// Multipart (multer array 'fotos', 20) → Hono formData + uploadPublic (bucket "projetos").
app.post("/projetos/fases/:faseId/fotos", async (c: any) => {
  try {
    const _rl = await checkUploadLimit(c); if (_rl) return _rl;
    const { rows: faseRows } = await pool.query("SELECT negocio_id FROM projeto_fases WHERE id = $1", [c.req.param("faseId")]);
    if (!faseRows.length) return c.json({ error: "Fase não encontrada" }, 404);
    const negocioId = faseRows[0].negocio_id;
    const form = await c.req.formData();
    const files = form.getAll("fotos").filter((f: any): f is File => f instanceof File);
    const tipo = (typeof form.get("tipo") === "string" ? form.get("tipo") as string : "") || "durante";
    const legenda = (typeof form.get("legenda") === "string" ? form.get("legenda") as string : "") || "";
    for (const file of files) assertSafeUpload(file);
    const inserted: any[] = [];
    const driveJobs: Promise<any>[] = [];
    for (const file of files) {
      const id = crypto.randomUUID();
      const bytes = new Uint8Array(await file.arrayBuffer());
      const safeName = file.name.replace(/[^\w.\- ]+/g, "_");
      const storagePath = `fotos/${negocioId}/${crypto.randomUUID()}_${safeName}`;
      const url = await uploadPublic("projetos", storagePath, bytes, file.type || "application/octet-stream");
      const { rows } = await pool.query(
        `INSERT INTO projeto_fotos (id, fase_id, negocio_id, url, legenda, tipo)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
        [id, c.req.param("faseId"), negocioId, url, legenda, tipo],
      );
      inserted.push(rows[0]);
      if (driveConfigured()) driveJobs.push(espelharFotoObraNoDrive(rows[0].id, bytes, safeName, file.type));
    }
    await Promise.all(driveJobs);
    return c.json({ fotos: inserted }, 201);
  } catch (e) { console.error("[projetos/fotos] upload", (e as Error).message); return c.json({ error: (e as Error).message }, 500); }
});

// Espelho de uma foto de obra na pasta de fotos do imóvel no Drive ("Fotos"
// nos imóveis antigos, "05 Fotos" nos novos). Nome com a fase à frente.
// Falha no Drive não estraga o upload: a foto fica no Storage e é alertada.
async function espelharFotoObraNoDrive(fotoId: string, bytes: Uint8Array | null, nome: string, mime?: string) {
  try {
    const { rows: [f] } = await pool.query(
      `SELECT p.url, p.drive_file_id, fa.nome AS fase, n.imovel_id, i.nome AS imovel_nome
       FROM projeto_fotos p JOIN projeto_fases fa ON fa.id = p.fase_id
       JOIN negocios n ON n.id = p.negocio_id LEFT JOIN imoveis i ON i.id = n.imovel_id
       WHERE p.id = $1`, [fotoId]);
    if (!f?.imovel_id || f.drive_file_id) return false;
    if (!bytes) {
      const r = await fetch(f.url);
      if (!r.ok) throw new Error(`download ${r.status}`);
      bytes = new Uint8Array(await r.arrayBuffer());
      mime = mime || r.headers.get("content-type") || undefined;
    }
    const fileName = `Obra - ${f.fase} - ${nome}`;
    const driveId = await uploadUserFileToFolder(f.imovel_id, bytes, fileName, { isPhoto: true, mimeType: mime || "image/jpeg" });
    if (!driveId) { alertarFalhaUploadDrive(f.imovel_nome || f.imovel_id, fileName); return false; }
    await pool.query("UPDATE projeto_fotos SET drive_file_id = $1 WHERE id = $2", [driveId, fotoId]);
    return true;
  } catch (e) {
    console.error("[drive] foto obra:", (e as Error).message);
    return false;
  }
}

// ── POST recuperar fotos de obra sem cópia no Drive (só admin) ──
app.post("/projetos/:negocioId/fotos/sync-drive", async (c: any) => {
  try {
    const u = await resolveCrmUser(c);
    if (CRM_AUTH_CONFIGURED && u?.role !== "admin") return c.json({ error: "Só administradores" }, 403);
    if (!driveConfigured()) return c.json({ error: "Drive não configurado" }, 400);
    const { rows } = await pool.query(
      "SELECT id, url FROM projeto_fotos WHERE negocio_id = $1 AND drive_file_id IS NULL ORDER BY created_at",
      [c.req.param("negocioId")]);
    let ok = 0;
    for (const r of rows) {
      const nome = decodeURIComponent(String(r.url).split("/").pop() || "foto.jpg").replace(/^[0-9a-f-]{36}_/, "");
      if (await espelharFotoObraNoDrive(r.id, null, nome)) ok++;
    }
    return c.json({ pendentes: rows.length, enviadas: ok });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── PUT foto — port de routes.js 3752-3772 ──
app.put("/projetos/fotos/:fotoId", async (c: any) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const allowed = ["legenda", "tipo", "ordem"];
    const sets: string[] = [];
    const params: any[] = [];
    for (const k of allowed) {
      if (body[k] !== undefined) {
        params.push(body[k]);
        sets.push(`${k} = $${params.length}`);
      }
    }
    if (sets.length === 0) return c.json({ error: "Sem campos" }, 400);
    params.push(c.req.param("fotoId"));
    const { rows } = await pool.query(
      `UPDATE projeto_fotos SET ${sets.join(", ")} WHERE id = $${params.length} RETURNING *`,
      params,
    );
    if (!rows.length) return c.json({ error: "Foto não encontrada" }, 404);
    return c.json(rows[0]);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── DELETE foto — port de routes.js 3774-3783 (unlink disco → removeFromStorage) ──
app.delete("/projetos/fotos/:fotoId", async (c: any) => {
  try {
    const { rows } = await pool.query("DELETE FROM projeto_fotos WHERE id = $1 RETURNING url", [c.req.param("fotoId")]);
    const url = rows[0]?.url;
    if (url && url.includes("supabase.co/storage/")) {
      const match = url.match(/\/storage\/v1\/object\/public\/projetos\/(.+)$/);
      if (match) await removeFromStorage("projetos", match[1]);
    }
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── PDF: Ficha de Acompanhamento (por fase) — port de routes.js 3832-3846 ──
app.get("/projetos/:negocioId/pdf/ficha/:faseId", async (c: any) => {
  try {
    const data = await loadProjetoCompleto(c.req.param("negocioId"));
    if (!data) return c.json({ error: "Projecto não encontrado" }, 404);
    const fase = data.fases.find((f: any) => f.id === c.req.param("faseId"));
    if (!fase) return c.json({ error: "Fase não encontrada" }, 404);
    const tarefas = data.tarefas.filter((t: any) => t.fase_id === fase.id);
    const fotos = data.fotos.filter((f: any) => f.fase_id === fase.id);
    const buf = await streamToBuffer(generateFichaAcompanhamento({ negocio: data.negocio, imovel: data.imovel, fase, tarefas, fotos }));
    return c.body(buf, 200, {
      "Content-Type": "application/pdf",
      "Content-Disposition": pdfDisposition(c, `ficha-${fase.fase_key}-${data.negocio.movimento.replace(/[^\w]/g, "_")}.pdf`),
    });
  } catch (e) { console.error("[pdf/ficha]", (e as Error).message); return c.json({ error: (e as Error).message }, 500); }
});

// ── PDF: Relatório de Acompanhamento (executivo) — port de routes.js 3849-3858 ──
app.get("/projetos/:negocioId/pdf/relatorio", async (c: any) => {
  try {
    const data = await loadProjetoCompleto(c.req.param("negocioId"));
    if (!data) return c.json({ error: "Projecto não encontrado" }, 404);
    const buf = await streamToBuffer(generateRelatorioAcompanhamento(data));
    return c.body(buf, 200, {
      "Content-Type": "application/pdf",
      "Content-Disposition": pdfDisposition(c, `relatorio-obra-${data.negocio.movimento.replace(/[^\w]/g, "_")}.pdf`),
    });
  } catch (e) { console.error("[pdf/relatorio]", (e as Error).message); return c.json({ error: (e as Error).message }, 500); }
});

// ── PDF: Memória Descritiva de Acabamentos — port de routes.js 3861-3870 ──
app.get("/projetos/:negocioId/pdf/memoria", async (c: any) => {
  try {
    const data = await loadProjetoCompleto(c.req.param("negocioId"));
    if (!data) return c.json({ error: "Projecto não encontrado" }, 404);
    const buf = await streamToBuffer(generateMemoriaDescritiva(data));
    return c.body(buf, 200, {
      "Content-Type": "application/pdf",
      "Content-Disposition": pdfDisposition(c, `memoria-acabamentos-${data.negocio.movimento.replace(/[^\w]/g, "_")}.pdf`),
    });
  } catch (e) { console.error("[pdf/memoria]", (e as Error).message); return c.json({ error: (e as Error).message }, 500); }
});

// ── PDF: Relatório de Saída CAEP — port de routes.js 3873-3905 ──
app.get("/projetos/:negocioId/pdf/saida", async (c: any) => {
  try {
    const data = await loadProjetoCompleto(c.req.param("negocioId"));
    if (!data) return c.json({ error: "Projecto não encontrado" }, 404);

    // Fonte única: projeto_investidores (capital + % reais). investidor_ids
    // é um campo legado nunca escrito pela app — descontinuado (confirmado
    // que nenhum negócio depende só dele).
    const { rows: projInv } = await pool.query(
      `SELECT pi.investidor_id, pi.capital, pi.percentagem, i.nome
       FROM projeto_investidores pi
       JOIN investidores i ON pi.investidor_id = i.id
       WHERE pi.negocio_id = $1
       ORDER BY pi.capital DESC`,
      [c.req.param("negocioId")],
    );
    let investidores = projInv.map((p: any) => ({ investidor_id: p.investidor_id, nome: p.nome, capital: Number(p.capital) || 0 }));

    // Investidor só vê a própria distribuição — os capitais dos restantes
    // co-investidores do mesmo negócio não são dele para ver.
    let apenasProprio = false;
    const u = await resolveCrmUser(c);
    if (u?.role === "investidor") {
      const { rows: [meu] } = await pool.query("SELECT id FROM investidores WHERE user_id = $1", [u.id]);
      investidores = meu ? investidores.filter((i: any) => i.investidor_id === meu.id) : [];
      apenasProprio = true;
    }

    const buf = await streamToBuffer(generateRelatorioSaida({ ...data, investidores, apenasProprio }));
    return c.body(buf, 200, {
      "Content-Type": "application/pdf",
      "Content-Disposition": pdfDisposition(c, `saida-caep-${data.negocio.movimento.replace(/[^\w]/g, "_")}.pdf`),
    });
  } catch (e) { console.error("[pdf/saida]", (e as Error).message); return c.json({ error: (e as Error).message }, 500); }
});

// ── Relatorio Executivo Expansao Gaia — port de routes.js 3910-3920 ──
// O Express fazia doc.pipe(res); em Deno geramos os bytes via streamToBuffer e
// devolvemos inline. Dataset injectado explicitamente (default do gerador).
app.get("/relatorios/expansao-gaia", async (c: any) => {
  try {
    const doc = generateRelatorioExpansaoGaia(DADOS_EXPANSAO_GAIA);
    const buffer = await streamToBuffer(doc);
    return c.body(buffer, 200, {
      "Content-Type": "application/pdf",
      "Content-Disposition": pdfDisposition(c, "relatorio-expansao-gaia.pdf"),
    });
  } catch (e) { console.error("[pdf/expansao-gaia]", (e as Error).message); return c.json({ error: (e as Error).message }, 500); }
});

// ── Mover negocio entre fases (drag&drop) — port de routes.js 3923-3981 ──
app.put("/projetos/:negocioId/mover-fase", async (c: any) => {
  try {
    const negocioId = c.req.param("negocioId");
    const { faseKey } = await c.req.json().catch(() => ({}));
    if (!faseKey) return c.json({ error: "faseKey obrigatório" }, 400);
    let { rows: fases } = await pool.query("SELECT id, fase_key, ordem FROM projeto_fases WHERE negocio_id = $1 ORDER BY ordem", [negocioId]);
    if (fases.length === 0) {
      const { rows: negs } = await pool.query("SELECT categoria FROM negocios WHERE id = $1", [negocioId]);
      const categoria = negs[0]?.categoria;
      if (!(FASES_POR_CATEGORIA as any)[categoria]) {
        return c.json({ error: `Categoria "${categoria || "—"}" não tem workflow de fases.` }, 400);
      }
      await criarFasesProjecto(negocioId, categoria);
      const reload = await pool.query("SELECT id, fase_key, ordem FROM projeto_fases WHERE negocio_id = $1 ORDER BY ordem", [negocioId]);
      fases = reload.rows;
      if (fases.length === 0) return c.json({ error: "Falha a inicializar fases" }, 500);
    }

    const novaFase = fases.find((f: any) => f.fase_key === faseKey);
    if (!novaFase) return c.json({ error: "Fase inválida" }, 400);

    for (const f of fases) {
      let estado, perc;
      if (f.ordem < novaFase.ordem) { estado = "concluida"; perc = 100; }
      else if (f.ordem === novaFase.ordem) { estado = "em_curso"; perc = Math.max(1, Math.min(99, 50)); }
      else { estado = "pendente"; perc = 0; }
      await pool.query(
        `UPDATE projeto_fases SET estado = $1,
           perc_execucao = CASE WHEN $2 = 100 THEN 100 WHEN $2 = 0 THEN 0 ELSE perc_execucao END,
           ${f.ordem === novaFase.ordem ? "data_inicio_real = COALESCE(data_inicio_real, $4)," : ""}
           updated_at = NOW()
         WHERE id = $3`,
        f.ordem === novaFase.ordem
          ? [estado, perc, f.id, new Date().toISOString().slice(0, 10)]
          : [estado, perc, f.id],
      );
    }
    notificarInvestidoresMudancaFase(negocioId, faseKey).catch(() => {});

    const user = await resolveCrmUser(c).catch(() => null);
    audit({
      negocioId, entidade: "negocio", entidadeId: negocioId,
      acao: "status_change", campo: "fase_atual", valorDepois: faseKey,
      descricao: `Projecto movido para fase "${faseKey}"`,
      user,
    });
    return c.json({ ok: true, faseKey });
  } catch (e) { console.error("[mover-fase]", (e as Error).message); return c.json({ error: (e as Error).message }, 500); }
});

// ── GET documentos do projecto — port de routes.js 4108-4120 ──
app.get("/projetos/:negocioId/documentos", async (c: any) => {
  try {
    const { rows } = await pool.query(
      `SELECT pd.*, f.fase_key, f.nome AS fase_nome, f.ordem AS fase_ordem
       FROM projeto_documentos pd
       LEFT JOIN projeto_fases f ON pd.fase_id = f.id
       WHERE pd.negocio_id = $1
       ORDER BY COALESCE(f.ordem, 999), pd.created_at DESC`,
      [c.req.param("negocioId")],
    );
    return c.json({ documentos: rows });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── POST documentos do projecto — port de routes.js 4122-4138 ──
// Multipart (multer array 'files', 10) → Hono formData + uploadPublic (bucket "projetos").
app.post("/projetos/:negocioId/documentos", async (c: any) => {
  try {
    const _rl = await checkUploadLimit(c); if (_rl) return _rl;
    const negocioId = c.req.param("negocioId");
    const form = await c.req.formData();
    const files = form.getAll("files").filter((f: any): f is File => f instanceof File);
    const faseId = typeof form.get("faseId") === "string" ? form.get("faseId") as string : null;
    const tipo = typeof form.get("tipo") === "string" ? form.get("tipo") as string : null;
    const notas = typeof form.get("notas") === "string" ? form.get("notas") as string : null;
    for (const file of files) assertSafeUpload(file, 25 * 1024 * 1024, OFFICE_ALLOWED_EXT);
    const inserted: any[] = [];
    for (const file of files) {
      const id = crypto.randomUUID();
      const bytes = new Uint8Array(await file.arrayBuffer());
      const safeName = file.name.replace(/[^\w.\- ]+/g, "_");
      const storagePath = `docs/${negocioId}/${crypto.randomUUID()}_${safeName}`;
      const url = await uploadPublic("projetos", storagePath, bytes, file.type || "application/octet-stream");
      const { rows } = await pool.query(
        `INSERT INTO projeto_documentos (id, fase_id, negocio_id, url, nome, tipo, tamanho, mime, notas)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
        [id, faseId || null, negocioId, url, file.name, tipo || "outro", file.size, file.type, notas || null],
      );
      inserted.push(rows[0]);
    }
    return c.json({ documentos: inserted }, 201);
  } catch (e) { console.error("[projetos/documentos] upload", (e as Error).message); return c.json({ error: (e as Error).message }, 500); }
});

// Importar orçamento interno: copia o orçamento de obra (25 secções) do
// imóvel ligado para o projecto, como cópia estática — a partir daqui é este
// orçamento (e não o do Comercial, meramente ilustrativo) que conta como o
// real do projecto. Só sincroniza de novo se o utilizador pedir outra vez.
// Acção só para a equipa (não parceiro/investidor). Port de routes.js.
app.post("/projetos/:negocioId/orcamento-interno/importar", async (c: any) => {
  try {
    const u = await resolveCrmUser(c);
    if (u && RECORD_RESTRICTED_ROLES.has(u.role)) return c.json({ error: "Sem permissão para esta operação" }, 403);

    const negocioId = c.req.param("negocioId");
    await ensureColumn("negocios", "orcamento_obra_snapshot JSONB");
    const { rows: [negocio] } = await pool.query("SELECT imovel_id FROM negocios WHERE id = $1", [negocioId]);
    if (!negocio) return c.json({ error: "Projecto não encontrado" }, 404);
    if (!negocio.imovel_id) return c.json({ error: "Projecto sem imóvel associado" }, 400);

    const { rows: [orcamento] } = await pool.query("SELECT * FROM orcamentos_obra WHERE imovel_id = $1", [negocio.imovel_id]);
    if (!orcamento) return c.json({ error: "Este imóvel ainda não tem orçamento interno preenchido no Comercial" }, 404);

    const snapshot = { ...orcamento, _importado_em: new Date().toISOString() };
    const { rows: [updated] } = await pool.query(
      `UPDATE negocios SET orcamento_obra_snapshot = $1, updated_at = NOW()::TEXT WHERE id = $2 RETURNING orcamento_obra_snapshot`,
      [JSON.stringify(snapshot), negocioId],
    );
    return c.json({ orcamento_obra_snapshot: updated.orcamento_obra_snapshot });
  } catch (e) { console.error("[orcamento-interno/importar]", (e as Error).message); return c.json({ error: (e as Error).message }, 500); }
});

// ── PUT documento do projecto — port de routes.js 4140-4157 ──
app.put("/projetos/documentos/:docId", async (c: any) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const allowed = ["fase_id", "tipo", "nome", "notas"];
    const sets: string[] = [];
    const params: any[] = [];
    for (const k of allowed) {
      if (body[k] !== undefined) {
        params.push(body[k]);
        sets.push(`${k} = $${params.length}`);
      }
    }
    if (sets.length === 0) return c.json({ error: "Sem campos" }, 400);
    params.push(c.req.param("docId"));
    const { rows } = await pool.query(`UPDATE projeto_documentos SET ${sets.join(", ")} WHERE id = $${params.length} RETURNING *`, params);
    if (!rows.length) return c.json({ error: "Documento não encontrado" }, 404);
    return c.json(rows[0]);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── DELETE documento do projecto — port de routes.js 4159-4168 (unlink → removeFromStorage) ──
app.delete("/projetos/documentos/:docId", async (c: any) => {
  try {
    const { rows } = await pool.query("DELETE FROM projeto_documentos WHERE id = $1 RETURNING url", [c.req.param("docId")]);
    const url = rows[0]?.url;
    if (url && url.includes("supabase.co/storage/")) {
      const match = url.match(/\/storage\/v1\/object\/public\/projetos\/(.+)$/);
      if (match) await removeFromStorage("projetos", match[1]);
    }
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── GET despesas por fase — port de routes.js 4171-4183 ──
// rubrica_analise liga a fatura a uma rubrica da Análise Financeira (lista em
// src/components/projeto/EstimadoVsReal.jsx). "extra" = custo fora da Análise,
// obriga a justificação para a análise final do negócio.
function validarRubricaDespesa(rubrica: unknown, justificacao: unknown): string | null {
  if (rubrica == null || rubrica === "") return null;
  if (typeof rubrica !== "string" || !/^[a-z_]{1,40}$/.test(rubrica)) return "rubrica_analise inválida";
  if (rubrica === "extra" && !String(justificacao || "").trim()) return "Custo extra exige justificação";
  return null;
}

app.get("/projetos/:negocioId/despesas", async (c: any) => {
  try {
    const { rows } = await pool.query(
      `SELECT d.*, f.fase_key, f.nome AS fase_nome, f.ordem AS fase_ordem
       FROM despesas d
       LEFT JOIN projeto_fases f ON d.fase_id = f.id
       WHERE d.negocio_id = $1
       ORDER BY COALESCE(f.ordem, 999), d.data DESC NULLS LAST`,
      [c.req.param("negocioId")],
    );
    return c.json({ despesas: rows });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Documento que suporta cada custo da aba "Faturas e Comprovativos": a compra
// do imóvel, o IMT e o IS não têm fatura, só comprovativo — e contam na mesma.
const TIPOS_DOCUMENTO_DESPESA = ["fatura", "comprovativo_pagamento"];

// ── POST despesa por fase — port de routes.js 4185-4214 ──
app.post("/projetos/:negocioId/despesas", async (c: any) => {
  try {
    const negocioId = c.req.param("negocioId");
    const { fase_id, fracao_id, movimento, valor, data, categoria, fornecedor, notas, pago, rubrica_analise, motivo_extra, justificacao, tipo_documento } = await c.req.json().catch(() => ({}));
    if (!movimento?.trim()) return c.json({ error: "movimento obrigatório" }, 400);
    // Rubrica obrigatória; despesas de uma fase de obra ficam automaticamente em "obra".
    const rubricaFinal = rubrica_analise || (fase_id ? "obra" : null);
    if (!rubricaFinal) return c.json({ error: "Rubrica da Análise Financeira obrigatória" }, 400);
    const tipoDoc = tipo_documento || "fatura";
    if (!TIPOS_DOCUMENTO_DESPESA.includes(tipoDoc)) return c.json({ error: "tipo_documento inválido" }, 400);
    // Um comprovativo prova o pagamento — o custo nasce já como pago.
    const pagoFinal = !!pago || tipoDoc !== "fatura";
    const erroRubrica = validarRubricaDespesa(rubricaFinal, justificacao);
    if (erroRubrica) return c.json({ error: erroRubrica }, 400);
    const id = crypto.randomUUID();
    // Anexo de comprovativo passa sempre por despesas.documentos — ver
    // POST /projetos/despesas/:despesaId/comprovativo, chamado depois de criar
    // a despesa. Nunca escrever comprovativo_url/comprovativo_nome aqui.
    const { rows } = await pool.query(
      `INSERT INTO despesas (id, movimento, categoria, custo_mensal, custo_anual, timing, data, notas, negocio_id, fase_id, fracao_id, fornecedor, pago, data_pagamento, rubrica_analise, motivo_extra, justificacao, tipo_documento)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18) RETURNING *`,
      [id, movimento.trim(), categoria || "Obra", Number(valor) || 0, 0, "Único", data || null, notas || null,
        negocioId, fase_id || null, fracao_id || null,
        fornecedor || null, pagoFinal, pagoFinal ? new Date().toISOString().slice(0, 10) : null,
        rubricaFinal, rubricaFinal === "extra" ? (motivo_extra || null) : null, justificacao?.trim() || null, tipoDoc],
    );
    if (fase_id) {
      await pool.query(
        `UPDATE projeto_fases SET custo_real = (SELECT COALESCE(SUM(custo_mensal), 0) FROM despesas WHERE fase_id = $1), updated_at = NOW() WHERE id = $1`,
        [fase_id],
      );
    }
    const user = await resolveCrmUser(c).catch(() => null);
    audit({
      negocioId, entidade: "despesa", entidadeId: id,
      acao: "create", valorDepois: `${movimento.trim()} (${Number(valor) || 0}€)`,
      descricao: `Despesa registada: ${movimento.trim()} — ${Number(valor) || 0}€${fornecedor ? ` · ${fornecedor}` : ""}`,
      user,
    });
    return c.json(rows[0], 201);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── PUT despesa/fatura — aba "Faturas" do Projecto (editar valor/estado de pagamento) ──
app.put("/projetos/despesas/:despesaId", async (c: any) => {
  try {
    const despesaId = c.req.param("despesaId");
    const despesa = await Despesas.getById(despesaId);
    if (!despesa) return c.json({ error: "Despesa não encontrada" }, 404);
    const { movimento, fornecedor, valor, data, categoria, pago, data_pagamento, rubrica_analise, motivo_extra, justificacao, tipo_documento } = await c.req.json().catch(() => ({}));
    if (tipo_documento !== undefined && !TIPOS_DOCUMENTO_DESPESA.includes(tipo_documento)) return c.json({ error: "tipo_documento inválido" }, 400);
    const novoPago = pago !== undefined ? !!pago : despesa.pago;
    const campos = {
      movimento: movimento !== undefined ? movimento.trim() : despesa.movimento,
      fornecedor: fornecedor !== undefined ? (fornecedor || null) : despesa.fornecedor,
      custo_mensal: valor !== undefined ? (Number(valor) || 0) : despesa.custo_mensal,
      data: data !== undefined ? (data || null) : despesa.data,
      categoria: categoria !== undefined ? categoria : despesa.categoria,
      pago: novoPago,
      rubrica_analise: rubrica_analise !== undefined ? (rubrica_analise || null) : despesa.rubrica_analise,
      motivo_extra: motivo_extra !== undefined ? (motivo_extra || null) : despesa.motivo_extra,
      justificacao: justificacao !== undefined ? (justificacao?.trim() || null) : despesa.justificacao,
      tipo_documento: tipo_documento !== undefined ? tipo_documento : (despesa.tipo_documento ?? null),
      data_pagamento: data_pagamento !== undefined
        ? (data_pagamento || null)
        : (novoPago && !despesa.data_pagamento ? new Date().toISOString().slice(0, 10) : (novoPago ? despesa.data_pagamento : null)),
    };
    // Só se marca como pago com a fatura ou o comprovativo anexado (auditoria D3).
    if (novoPago && !despesa.pago && !temDocumento(despesa) && !anteriorARegra(despesa)) return c.json({ error: "Anexa a fatura ou o comprovativo antes de marcar como pago." }, 400);
    if (campos.rubrica_analise !== "extra") campos.motivo_extra = null;
    if (rubrica_analise !== undefined && !campos.rubrica_analise && !despesa.fase_id) return c.json({ error: "Rubrica da Análise Financeira obrigatória" }, 400);
    const erroRubrica = validarRubricaDespesa(campos.rubrica_analise, campos.justificacao);
    if (erroRubrica) return c.json({ error: erroRubrica }, 400);
    const { rows } = await pool.query(
      `UPDATE despesas SET movimento = $1, fornecedor = $2, custo_mensal = $3, data = $4, categoria = $5, pago = $6, data_pagamento = $7,
         rubrica_analise = $8, motivo_extra = $9, justificacao = $10, tipo_documento = $11, updated_at = NOW() WHERE id = $12 RETURNING *`,
      [campos.movimento, campos.fornecedor, campos.custo_mensal, campos.data, campos.categoria, campos.pago, campos.data_pagamento,
        campos.rubrica_analise, campos.motivo_extra, campos.justificacao, campos.tipo_documento, despesaId],
    );
    if (despesa.fase_id) {
      await pool.query(
        `UPDATE projeto_fases SET custo_real = (SELECT COALESCE(SUM(custo_mensal), 0) FROM despesas WHERE fase_id = $1), updated_at = NOW() WHERE id = $1`,
        [despesa.fase_id],
      );
    }
    return c.json(rows[0]);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── POST comprovativo de despesa — port de routes.js 4229-4240 ──
// Multipart (multer single 'comprovativo') → Hono formData + uploadPublic (bucket "projetos").
// Usa o mesmo mecanismo (despesas.documentos) do resto das despesas, em vez de
// comprovativo_url/comprovativo_nome (campo paralelo sem nenhuma UI a mostrá-lo).
app.post("/projetos/despesas/:despesaId/comprovativo", async (c: any) => {
  try {
    const _rl = await checkUploadLimit(c); if (_rl) return _rl;
    const despesaId = c.req.param("despesaId");
    const despesa = await Despesas.getById(despesaId);
    if (!despesa) return c.json({ error: "Despesa não encontrada" }, 404);
    const form = await c.req.formData();
    const fRaw = form.get("comprovativo");
    const file = fRaw instanceof File ? fRaw : null;
    if (!file) return c.json({ error: "Sem ficheiro" }, 400);
    assertSafeUpload(file);
    const bytes = new Uint8Array(await file.arrayBuffer());
    const safeName = file.name.replace(/[^\w.\- ]+/g, "_");
    const storagePath = `comprovativos/${despesaId}/${crypto.randomUUID()}_${safeName}`;
    const url = await uploadPublic("projetos", storagePath, bytes, file.type || "application/octet-stream");

    const docs = despesa.documentos ? JSON.parse(despesa.documentos) : [];
    docs.push({
      id: crypto.randomUUID(),
      name: file.name,
      path: url,
      type: file.type,
      size: file.size,
      uploaded_at: new Date().toISOString(),
    });
    const { rows } = await pool.query(
      `UPDATE despesas SET documentos = $1 WHERE id = $2 RETURNING *`,
      [JSON.stringify(docs), despesaId],
    );
    if (!rows.length) return c.json({ error: "Despesa não encontrada" }, 404);
    // Espelho no Google Drive (best-effort — não bloqueia a resposta)
    if (driveConfigured()) {
      try {
        await uploadComprovativoToFolder(despesaId, bytes, file.name, file.type || "application/octet-stream");
      } catch (e) { console.error("[drive] espelho comprovativo:", (e as Error).message); }
    }
    await lerAnexoDespesa(despesaId, docs[docs.length - 1].id, "projetos", storagePath, file.name, file.type, bytes.length);
    return c.json({ ...rows[0], leitura: null, preenchidos: [], leitura_em_fila: true });
  } catch (e) { console.error("[comprovativo]", (e as Error).message); return c.json({ error: (e as Error).message }, 500); }
});

// ── DELETE despesa do projecto — port de routes.js 4242-4253 ──
app.delete("/projetos/despesas/:despesaId", async (c: any) => {
  try {
    const { rows } = await pool.query("DELETE FROM despesas WHERE id = $1 RETURNING fase_id", [c.req.param("despesaId")]);
    if (rows[0]?.fase_id) {
      await pool.query(
        `UPDATE projeto_fases SET custo_real = (SELECT COALESCE(SUM(custo_mensal), 0) FROM despesas WHERE fase_id = $1), updated_at = NOW() WHERE id = $1`,
        [rows[0].fase_id],
      );
    }
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Dossiê de Investidor (SOP 12, 8.7) — port de routes.js ──
// Gera o PDF consolidado (KYC, investimento, conformidade e anexos), arquiva-o
// em documentos_investidor (bucket privado + Drive) e marca no checklist da
// Pré-aquisição os itens «Dossiê consolidado» e «Arquivado no CRM».
app.post("/projetos/:negocioId/investidores/:investidorId/dossie", async (c: any) => {
  try {
    if (!supabase) return c.json({ error: "Storage indisponível" }, 503);
    // Dados KYC de todos os investidores do projecto: vedado a parceiros e investidores.
    const u = await resolveCrmUser(c).catch(() => null);
    if (u && RECORD_RESTRICTED_ROLES.has(u.role)) return c.json({ error: "Sem permissão para esta operação" }, 403);
    await ensureColumn("investidores", "titular_capital JSONB");
    const negocioId = c.req.param("negocioId");
    const investidorId = c.req.param("investidorId");
    const dados = await carregarDadosDossie(pool, negocioId, investidorId);
    const baixar = async (a: any) => {
      if (a.storage_path) {
        const { data, error } = await supabase!.storage.from(INVESTIDORES_DOCS_BUCKET).download(a.storage_path);
        if (error || !data) return null;
        return new Uint8Array(await data.arrayBuffer());
      }
      if (a.url) { const r = await fetch(a.url); return r.ok ? new Uint8Array(await r.arrayBuffer()) : null; }
      return null;
    };
    const { bytes, anexos } = await gerarDossieInvestidor(dados, {
      deps: { PDFDocument: PDFKitGuard, PDFLib, logo: LOGO_WHITE_PNG, cores: DOC_COLORS }, baixar,
    });

    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const nomeBase = `Dossie_Investidor_${String(dados.investidor.nome || "investidor").replace(/[^\w]+/g, "_")}_${String(dados.negocio.movimento || "").replace(/[^\w]+/g, "_")}.pdf`;
    const storagePath = `${investidorId}/${id}_${nomeBase}`;
    await uploadPrivate(INVESTIDORES_DOCS_BUCKET, storagePath, bytes, "application/pdf");
    const notas = `Gerado no CRM com ${anexos.filter((a: any) => !a.erro).length} anexo(s)`;
    await pool.query(
      `INSERT INTO documentos_investidor (id, investidor_id, imovel_id, tipo, nome, notas, storage_path, direcao, created_at)
       VALUES ($1, $2, $3, 'dossie_investidor', $4, $5, $6, 'enviado', $7)`,
      [id, investidorId, dados.negocio.imovel_id || null, nomeBase, notas, storagePath, now],
    );
    if (driveConfigured()) {
      uploadDocumentoInvestidor(investidorId, bytes, nomeBase, "application/pdf")
        .then((fileId: string | null) => { if (fileId) pool.query("UPDATE documentos_investidor SET drive_file_id = $1 WHERE id = $2", [fileId, id]).catch(() => {}); })
        .catch((e: any) => console.error("[drive] dossiê investidor:", e.message));
    }
    const autor = getAuditUser().userNome || u?.nome || u?.email || null;
    const fases = await marcarChecklistDossie(pool, negocioId, investidorId, autor, nomeBase);
    for (const f of fases) await recalcularFase(pool, f);
    return c.json({ id, investidor_id: investidorId, nome: nomeBase, anexos }, 201);
  } catch (e) { return c.json({ error: (e as Error).message }, (e as any).status || 500); }
});

// ── GET investidores por projecto — port de routes.js 4256-4268 ──
app.get("/projetos/:negocioId/investidores", async (c: any) => {
  try {
    const { rows } = await pool.query(
      `SELECT pi.*, i.nome AS investidor_nome, i.email AS investidor_email
       FROM projeto_investidores pi
       JOIN investidores i ON pi.investidor_id = i.id
       WHERE pi.negocio_id = $1
       ORDER BY pi.capital DESC NULLS LAST`,
      [c.req.param("negocioId")],
    );
    return c.json({ investidores: rows });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── POST investidor ao projecto — port de routes.js 4270-4285 ──
// investidores.montante_investido deixa de ser editável à mão — passa a ser
// sempre a soma real do capital desse investidor em projeto_investidores
// (fonte de verdade). Recalculado a cada escrita nesta tabela.
async function syncMontanteInvestido(investidorId: string) {
  if (!investidorId) return;
  const { rows: [r] } = await pool.query(
    "SELECT COALESCE(SUM(capital), 0) AS total FROM projeto_investidores WHERE investidor_id = $1",
    [investidorId],
  );
  await pool.query("UPDATE investidores SET montante_investido = $1 WHERE id = $2", [Number(r.total) || 0, investidorId]);
}

// SOP 13, Passo 1-2 — onboarding começa quando um investidor entra num
// projecto. Dispara o email de boas-vindas (Anexo 1 do SOP) e grava as datas
// de origem das métricas de onboarding (SOP 13 §9). Best-effort, não bloqueia
// a resposta do endpoint.
async function iniciarOnboardingInvestidor(linkId: string, negocioId: string, investidorId: string) {
  try {
    await pool.query("UPDATE projeto_investidores SET onboarding_iniciado_em = NOW() WHERE id = $1", [linkId]);

    if (!emailConfigured()) return;
    const { rows: negs } = await pool.query("SELECT movimento FROM negocios WHERE id = $1", [negocioId]);
    const { rows: invs } = await pool.query("SELECT nome, email FROM investidores WHERE id = $1", [investidorId]);
    const negocio = negs[0];
    const investidor = invs[0];
    if (!negocio || !investidor?.email) return;

    const subject = `Bem-vindo à Somnium Properties | Projeto ${negocio.movimento}`;
    const html = `
      <div style="font-family: -apple-system, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; background: #ffffff;">
        <div style="background: #0d0d0d; padding: 24px; border-radius: 12px; color: white; text-align: center;">
          <p style="color: #C9A84C; font-size: 11px; letter-spacing: 1px; margin: 0; text-transform: uppercase;">SOMNIUM PROPERTIES</p>
          <h1 style="color: #C9A84C; margin: 8px 0 0; font-size: 22px;">Bem-vindo, ${investidor.nome}!</h1>
        </div>
        <div style="padding: 24px 0;">
          <p style="font-size: 15px; color: #1f2937; line-height: 1.6;">
            É com enorme satisfação que confirmamos a formalização da nossa parceria no projeto <strong>${negocio.movimento}</strong>.
            Agradecemos a confiança e asseguramos total compromisso com transparência, comunicação e excelência.
          </p>
          <div style="background: #f9fafb; border-left: 3px solid #C9A84C; padding: 16px; border-radius: 8px; margin: 16px 0;">
            <p style="margin: 0; color: #6b7280; font-size: 11px; text-transform: uppercase; letter-spacing: 1px;">O que pode esperar</p>
            <p style="margin: 6px 0 0; font-size: 14px; color: #0d0d0d;">Transparência total · comunicação regular · resposta em até 24h · gestão profissional</p>
          </div>
          <p style="font-size: 14px; color: #6b7280;">
            Nas próximas 48h vamos confirmar consigo os canais de comunicação e agendar a primeira reunião de acompanhamento.
          </p>
        </div>
        <div style="border-top: 1px solid #e5e7eb; padding-top: 12px; text-align: center;">
          <p style="font-size: 10px; color: #9ca3af; margin: 0;">Somnium Properties · ${new Date().toLocaleDateString("pt-PT")}</p>
        </div>
      </div>
    `;
    sendEmail(subject, html, { to: investidor.email })
      .then(() => pool.query("UPDATE projeto_investidores SET email_boas_vindas_enviado_em = NOW() WHERE id = $1", [linkId]))
      .catch((e: any) => console.error("[onboarding-investidor] email boas-vindas:", e.message));
  } catch (e) { console.error("[onboarding-investidor]", (e as Error).message); }
}

// A análise activa do imóvel (secção CAEP da calculadora) deriva sempre os
// investidores desta tabela — ver getCaepInvestidoresDoProjeto em
// analiseRoutes.ts. Reflecte aqui qualquer alteração de capital/ligação.
async function resyncCaepAposProjetoInvestidor(negocioId: string) {
  if (!negocioId) return;
  try {
    const { rows: [neg] } = await pool.query("SELECT imovel_id, categoria FROM negocios WHERE id = $1", [negocioId]);
    if (!neg || neg.categoria !== "CAEP" || !neg.imovel_id) return;
    await resyncCaepInvestidores(neg.imovel_id);
  } catch (e) { console.error("[projeto-investidor] resyncCaep:", (e as Error).message); }
}

app.post("/projetos/:negocioId/investidores", async (c: any) => {
  try {
    const { investidor_id, capital, percentagem, notas } = await c.req.json().catch(() => ({}));
    if (!investidor_id) return c.json({ error: "investidor_id obrigatório" }, 400);
    const { rows: existentes } = await pool.query(
      "SELECT id FROM projeto_investidores WHERE negocio_id = $1 AND investidor_id = $2",
      [c.req.param("negocioId"), investidor_id],
    );
    const jaExistia = existentes.length > 0;
    const id = crypto.randomUUID();
    const { rows } = await pool.query(
      `INSERT INTO projeto_investidores (id, negocio_id, investidor_id, capital, percentagem, notas)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (negocio_id, investidor_id) DO UPDATE
         SET capital = EXCLUDED.capital, percentagem = EXCLUDED.percentagem, notas = EXCLUDED.notas
       RETURNING *`,
      [id, c.req.param("negocioId"), investidor_id, Number(capital) || 0, Number(percentagem) || 0, notas || null],
    );
    // Se este investidor tem um utilizador ligado, dar-lhe acesso a este projecto.
    syncInvestidorAcessos(investidor_id).catch((e: any) => console.error("[projeto-investidor] syncAcessos:", e.message));
    syncMontanteInvestido(investidor_id).catch((e: any) => console.error("[projeto-investidor] syncMontante:", e.message));
    if (!jaExistia) {
      iniciarOnboardingInvestidor(rows[0].id, c.req.param("negocioId"), investidor_id).catch((e: any) => console.error("[projeto-investidor] onboarding:", e.message));
    }
    resyncCaepAposProjetoInvestidor(c.req.param("negocioId"));
    return c.json(rows[0], 201);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── PUT investidor do projecto — port de routes.js 4287-4304 ──
app.put("/projetos/investidores/:linkId", async (c: any) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const allowed = ["capital", "percentagem", "notas"];
    const sets: string[] = [];
    const params: any[] = [];
    for (const k of allowed) {
      if (body[k] !== undefined) {
        params.push(body[k]);
        sets.push(`${k} = $${params.length}`);
      }
    }
    if (sets.length === 0) return c.json({ error: "Sem campos" }, 400);
    params.push(c.req.param("linkId"));
    const { rows } = await pool.query(`UPDATE projeto_investidores SET ${sets.join(", ")} WHERE id = $${params.length} RETURNING *`, params);
    if (!rows.length) return c.json({ error: "Ligação não encontrada" }, 404);
    syncMontanteInvestido(rows[0].investidor_id).catch((e: any) => console.error("[projeto-investidor] syncMontante:", e.message));
    resyncCaepAposProjetoInvestidor(rows[0].negocio_id);
    return c.json(rows[0]);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// SOP 13, Passo 3 — confirmação de contacto (chamada/WhatsApp, Anexo 3),
// registada manualmente pelo Coordenador de Investidores. Idempotente.
app.put("/projetos/investidores/:linkId/confirmar-contacto", async (c: any) => {
  try {
    const { rows } = await pool.query(
      `UPDATE projeto_investidores SET confirmacao_contacto_em = NOW()
       WHERE id = $1 AND confirmacao_contacto_em IS NULL RETURNING *`,
      [c.req.param("linkId")],
    );
    if (!rows.length) {
      const { rows: existente } = await pool.query("SELECT * FROM projeto_investidores WHERE id = $1", [c.req.param("linkId")]);
      if (!existente.length) return c.json({ error: "Ligação não encontrada" }, 404);
      return c.json(existente[0]);
    }
    return c.json(rows[0]);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── DELETE investidor do projecto — port de routes.js 4306-4311 ──
app.delete("/projetos/investidores/:linkId", async (c: any) => {
  try {
    const { rows } = await pool.query("DELETE FROM projeto_investidores WHERE id = $1 RETURNING investidor_id, negocio_id", [c.req.param("linkId")]);
    if (rows[0]) {
      syncMontanteInvestido(rows[0].investidor_id).catch((e: any) => console.error("[projeto-investidor] syncMontante:", e.message));
      resyncCaepAposProjetoInvestidor(rows[0].negocio_id);
    }
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ════════════════════════════════════════════════════════════════
// REUNIÕES de acompanhamento com investidores (SOP 13 — agendamento já
// era feito por email; isto é o registo consultável no CRM).
// ════════════════════════════════════════════════════════════════
let _reunioesInvestidorTableEnsured = false;
async function ensureReunioesInvestidorTable() {
  if (_reunioesInvestidorTableEnsured) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS reunioes_investidor (
      id TEXT PRIMARY KEY,
      negocio_id TEXT NOT NULL REFERENCES negocios(id) ON DELETE CASCADE,
      data_hora TIMESTAMPTZ NOT NULL,
      formato TEXT DEFAULT 'Online',
      estado TEXT DEFAULT 'Agendada',
      notas TEXT,
      criado_por TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
  `);
  _reunioesInvestidorTableEnsured = true;
}

app.get("/projetos/:negocioId/reunioes", async (c: any) => {
  try {
    await ensureReunioesInvestidorTable();
    const { rows } = await pool.query(
      `SELECT * FROM reunioes_investidor WHERE negocio_id = $1 ORDER BY data_hora DESC`,
      [c.req.param("negocioId")],
    );
    return c.json({ reunioes: rows });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/projetos/:negocioId/reunioes", async (c: any) => {
  try {
    await ensureReunioesInvestidorTable();
    const body = await c.req.json().catch(() => ({}));
    if (!body.data_hora) return c.json({ error: "data_hora obrigatória" }, 400);
    const u = await resolveCrmUser(c);
    const { rows } = await pool.query(
      `INSERT INTO reunioes_investidor (id, negocio_id, data_hora, formato, notas, criado_por)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [crypto.randomUUID(), c.req.param("negocioId"), body.data_hora, body.formato || "Online", body.notas || null, u?.email || null],
    );
    return c.json(rows[0], 201);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.put("/projetos/reunioes/:reuniaoId", async (c: any) => {
  try {
    await ensureReunioesInvestidorTable();
    const body = await c.req.json().catch(() => ({}));
    const sets: string[] = []; const params: any[] = [];
    if (body.data_hora !== undefined) { params.push(body.data_hora); sets.push(`data_hora = $${params.length}`); }
    if (body.formato !== undefined) { params.push(body.formato); sets.push(`formato = $${params.length}`); }
    if (body.estado !== undefined) { params.push(body.estado); sets.push(`estado = $${params.length}`); }
    if (body.notas !== undefined) { params.push(body.notas); sets.push(`notas = $${params.length}`); }
    if (!sets.length) return c.json({ error: "Nada para actualizar" }, 400);
    params.push(c.req.param("reuniaoId"));
    const { rows } = await pool.query(`UPDATE reunioes_investidor SET ${sets.join(", ")} WHERE id = $${params.length} RETURNING *`, params);
    if (!rows[0]) return c.json({ error: "Não encontrada" }, 404);
    return c.json(rows[0]);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.delete("/projetos/reunioes/:reuniaoId", async (c: any) => {
  try {
    await ensureReunioesInvestidorTable();
    await pool.query("DELETE FROM reunioes_investidor WHERE id = $1", [c.req.param("reuniaoId")]);
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ════════════════════════════════════════════════════════════════
// VISTORIAS SEMANAIS DE OBRA — Template A/B do SOP 13. Input único de
// campo (transposto do PDF preenchido em obra); gera o Relatório Semanal.
// ════════════════════════════════════════════════════════════════
const RUBRICAS_MQT = [
  "Preliminares", "Paredes / Estrutura", "Tetos", "Impermeabilizações",
  "Revestimentos", "Carpintarias", "Pinturas", "Loiças e acessórios",
  "Redes hidráulicas", "Redes eléctricas / ITED", "Ar condicionado", "Limpeza final",
];

let _vistoriasObraTableEnsured = false;
async function ensureVistoriasObraTable() {
  if (_vistoriasObraTableEnsured) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS vistorias_obra (
      id TEXT PRIMARY KEY,
      negocio_id TEXT NOT NULL REFERENCES negocios(id) ON DELETE CASCADE,
      semana_data DATE NOT NULL,
      rubricas JSONB NOT NULL DEFAULT '[]',
      desvio_dias INTEGER,
      desvio_causa TEXT,
      desvio_accao TEXT,
      incidentes TEXT,
      proximos_passos TEXT,
      criado_por TEXT,
      created_at TIMESTAMPTZ DEFAULT NOW()
    );
    ALTER TABLE vistorias_obra ADD COLUMN IF NOT EXISTS semaforo_pct NUMERIC;
    ALTER TABLE vistorias_obra ADD COLUMN IF NOT EXISTS semaforo_cor TEXT;
    ALTER TABLE vistorias_obra ADD COLUMN IF NOT EXISTS relatorio_gerado_em TIMESTAMPTZ;
  `);
  _vistoriasObraTableEnsured = true;
}

// ── Bloqueios e prazos contratuais do projeto (O09, W04) ──
// Só a equipa interna: são notas de gestão, não informação para investidores.
const TIPOS_BLOQUEIO = ["bloqueio", "prazo"];
const eDia = (v: unknown) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ""));
async function soEquipaInterna(c: any) {
  const u = await resolveCrmUser(c).catch(() => null);
  if (u && RECORD_RESTRICTED_ROLES.has(u.role)) return null;
  return u || {};
}

app.get("/projetos/:negocioId/bloqueios", async (c: any) => {
  try {
    if (!(await soEquipaInterna(c))) return c.json({ error: "Sem acesso" }, 403);
    const { rows } = await pool.query(
      `SELECT * FROM projeto_bloqueios WHERE negocio_id = $1 ORDER BY resolvido_em IS NOT NULL, COALESCE(data_limite, aberto_em)`,
      [c.req.param("negocioId")],
    );
    return c.json({ bloqueios: rows });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/projetos/:negocioId/bloqueios", async (c: any) => {
  try {
    const u: any = await soEquipaInterna(c);
    if (!u) return c.json({ error: "Sem acesso" }, 403);
    const { tipo, descricao, depende_de, aberto_em, data_limite } = await c.req.json().catch(() => ({}));
    if (!TIPOS_BLOQUEIO.includes(tipo)) return c.json({ error: "Tipo inválido" }, 400);
    if (!String(descricao || "").trim()) return c.json({ error: "Indica a descrição" }, 400);
    if (tipo === "prazo" && !eDia(data_limite)) return c.json({ error: "Indica a data limite" }, 400);
    if (aberto_em && !eDia(aberto_em)) return c.json({ error: "Data de início inválida" }, 400);
    const { rows } = await pool.query(
      `INSERT INTO projeto_bloqueios (id, negocio_id, tipo, descricao, depende_de, aberto_em, data_limite, autor)
       VALUES ($1, $2, $3, $4, $5, COALESCE($6, to_char(current_date, 'YYYY-MM-DD')), $7, $8) RETURNING *`,
      [crypto.randomUUID(), c.req.param("negocioId"), tipo, String(descricao).trim(), String(depende_de || "").trim() || null,
        aberto_em || null, eDia(data_limite) ? data_limite : null, u.nome || u.email || null],
    );
    return c.json(rows[0], 201);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// Só se resolve ou reabre: o histórico dos bloqueios não se apaga.
app.put("/projetos/:negocioId/bloqueios/:id", async (c: any) => {
  try {
    if (!(await soEquipaInterna(c))) return c.json({ error: "Sem acesso" }, 403);
    const { resolvido_em } = await c.req.json().catch(() => ({}));
    if (resolvido_em != null && !eDia(resolvido_em)) return c.json({ error: "Data inválida" }, 400);
    const { rows } = await pool.query(
      `UPDATE projeto_bloqueios SET resolvido_em = $1, updated_at = NOW() WHERE id = $2 AND negocio_id = $3 RETURNING *`,
      [resolvido_em ?? null, c.req.param("id"), c.req.param("negocioId")],
    );
    if (!rows.length) return c.json({ error: "Não encontrado" }, 404);
    return c.json(rows[0]);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/projetos/:negocioId/vistorias", async (c: any) => {
  try {
    await ensureVistoriasObraTable();
    const { rows } = await pool.query(
      `SELECT * FROM vistorias_obra WHERE negocio_id = $1 ORDER BY semana_data DESC`,
      [c.req.param("negocioId")],
    );
    return c.json({ vistorias: rows, rubricasPadrao: RUBRICAS_MQT });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/projetos/:negocioId/vistorias", async (c: any) => {
  try {
    await ensureVistoriasObraTable();
    const body = await c.req.json().catch(() => ({}));
    if (!body.semana_data) return c.json({ error: "semana_data obrigatória" }, 400);
    const u = await resolveCrmUser(c);
    // Congela o semáforo de desvio orçamental (SOP 13 §9) com os custos DESTA
    // semana — evita que o histórico mude se os custos do projecto mudarem depois.
    const projeto = await loadProjetoCompleto(c.req.param("negocioId"));
    const semaforoPct = projeto && projeto.orcAlocado > 0 ? ((projeto.custoReal - projeto.orcAlocado) / projeto.orcAlocado) * 100 : null;
    const semaforo = semaforoDesvio(semaforoPct);
    const { rows } = await pool.query(
      `INSERT INTO vistorias_obra (id, negocio_id, semana_data, rubricas, desvio_dias, desvio_causa, desvio_accao, incidentes, proximos_passos, criado_por, semaforo_pct, semaforo_cor)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING *`,
      [crypto.randomUUID(), c.req.param("negocioId"), body.semana_data, JSON.stringify(body.rubricas || []), body.desvio_dias ?? null, body.desvio_causa || null, body.desvio_accao || null, body.incidentes || null, body.proximos_passos || null, u?.email || null, semaforoPct, semaforo.tag],
    );
    return c.json(rows[0], 201);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── PDF: Relatório Semanal de Obra, gerado a partir de uma vistoria ──
app.get("/projetos/:negocioId/pdf/relatorio-semanal/:vistoriaId", async (c: any) => {
  try {
    await ensureVistoriasObraTable();
    const data = await loadProjetoCompleto(c.req.param("negocioId"));
    if (!data) return c.json({ error: "Projecto não encontrado" }, 404);
    const { rows: vRows } = await pool.query("SELECT * FROM vistorias_obra WHERE id = $1 AND negocio_id = $2", [c.req.param("vistoriaId"), c.req.param("negocioId")]);
    const vistoria = vRows[0];
    if (!vistoria) return c.json({ error: "Vistoria não encontrada" }, 404);

    // Telemetria da taxa de entrega do relatório semanal (SOP 13 §9) — só
    // a primeira geração conta como "entregue", não bloqueia a resposta.
    pool.query("UPDATE vistorias_obra SET relatorio_gerado_em = NOW() WHERE id = $1 AND relatorio_gerado_em IS NULL", [vistoria.id])
      .catch((e: any) => console.error("[pdf/relatorio-semanal] relatorio_gerado_em:", e.message));

    const inicioSemana = new Date(vistoria.semana_data);
    const fimSemana = new Date(inicioSemana.getTime() + 7 * 24 * 60 * 60 * 1000);
    const fotosSemana = data.fotos.filter((f: any) => {
      const d = new Date(f.created_at);
      return d >= inicioSemana && d < fimSemana;
    });

    const { rows: todasVistorias } = await pool.query("SELECT semana_data FROM vistorias_obra WHERE negocio_id = $1 ORDER BY semana_data ASC", [c.req.param("negocioId")]);
    const semanaAtual = todasVistorias.findIndex((v: any) => String(v.semana_data) === String(vistoria.semana_data)) + 1;

    const buf = await streamToBuffer(generateRelatorioSemanalObra({
      negocio: data.negocio, imovel: data.imovel, vistoria, fases: data.fases,
      fotos: fotosSemana, orcAlocado: data.orcAlocado, custoReal: data.custoReal,
      semanaAtual: semanaAtual || null, semanaTotal: todasVistorias.length || null,
    }));
    return c.body(buf, 200, {
      "Content-Type": "application/pdf",
      "Content-Disposition": pdfDisposition(c, `relatorio-semanal-${vistoria.semana_data}-${data.negocio.movimento.replace(/[^\w]/g, "_")}.pdf`),
    });
  } catch (e) { console.error("[pdf/relatorio-semanal]", (e as Error).message); return c.json({ error: (e as Error).message }, 500); }
});

// ── GET fracoes do projecto — port de routes.js 4316-4330 ──
app.get("/projetos/:negocioId/fracoes", async (c: any) => {
  try {
    const { rows } = await pool.query(
      `SELECT f.*,
              (SELECT COUNT(*) FROM projeto_fases WHERE fracao_id = f.id) AS num_fases,
              (SELECT COALESCE(AVG(perc_execucao), 0) FROM projeto_fases WHERE fracao_id = f.id) AS perc_global,
              (SELECT COALESCE(SUM(custo_real), 0) FROM projeto_fases WHERE fracao_id = f.id) AS custo_total
       FROM projeto_fracoes f
       WHERE f.negocio_id = $1
       ORDER BY f.ordem, f.nome`,
      [c.req.param("negocioId")],
    );
    return c.json({ fracoes: rows });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── POST fracao — port de routes.js 4332-4380 ──
app.post("/projetos/:negocioId/fracoes", async (c: any) => {
  try {
    const { nome, tipo, categoria_comum, tipologia, andar, area_m2, estado, valor_venda_estimado, data_venda_estimada, notas, duplicarFases } = await c.req.json().catch(() => ({}));
    if (!nome?.trim()) return c.json({ error: "nome obrigatório" }, 400);
    const tipoVal = tipo === "area_comum" ? "area_comum" : "fracao";
    const id = crypto.randomUUID();
    const { rows: maxOrdem } = await pool.query("SELECT COALESCE(MAX(ordem), -1) AS m FROM projeto_fracoes WHERE negocio_id = $1", [c.req.param("negocioId")]);
    const { rows } = await pool.query(
      `INSERT INTO projeto_fracoes (id, negocio_id, nome, tipo, categoria_comum, tipologia, andar, area_m2, estado, valor_venda_estimado, data_venda_estimada, notas, ordem)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING *`,
      [id, c.req.param("negocioId"), nome.trim(), tipoVal, tipoVal === "area_comum" ? (categoria_comum || null) : null,
        tipoVal === "fracao" ? (tipologia || null) : null, andar || null,
        Number(area_m2) || null, estado || "em_obra", Number(valor_venda_estimado) || 0,
        data_venda_estimada || null, notas || null, maxOrdem[0].m + 1],
    );

    if (duplicarFases) {
      const { rows: fasesComuns } = await pool.query(
        `SELECT * FROM projeto_fases WHERE negocio_id = $1 AND fracao_id IS NULL ORDER BY ordem`,
        [c.req.param("negocioId")],
      );
      for (const f of fasesComuns) {
        const novaFaseId = crypto.randomUUID();
        await pool.query(
          `INSERT INTO projeto_fases (id, negocio_id, fracao_id, fase_key, nome, ordem, estado)
           VALUES ($1, $2, $3, $4, $5, $6, 'pendente')`,
          [novaFaseId, c.req.param("negocioId"), id, f.fase_key, `${f.nome} · ${nome.trim()}`, f.ordem],
        );
        const { rows: tarefas } = await pool.query(
          `SELECT descricao, ordem, checklist, opcional, ativa FROM projeto_tarefas WHERE fase_id = $1 ORDER BY ordem`,
          [f.id],
        );
        for (const t of tarefas) {
          const ch = lerChecklist(t.checklist);
          await pool.query(
            `INSERT INTO projeto_tarefas (id, fase_id, descricao, ordem, checklist, opcional, ativa) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [crypto.randomUUID(), novaFaseId, t.descricao, t.ordem, ch ? JSON.stringify({ ...ch, estado: {} }) : null, t.opcional, t.ativa],
          );
        }
      }
    }

    return c.json(rows[0], 201);
  } catch (e) {
    if ((e as any).code === "23505") return c.json({ error: "Já existe uma fração com esse nome no projecto" }, 400);
    return c.json({ error: (e as Error).message }, 500);
  }
});

// ── PUT fracao — port de routes.js 4382-4416 ──
app.put("/projetos/fracoes/:fracaoId", async (c: any) => {
  try {
    const fracaoId = c.req.param("fracaoId");
    const body = await c.req.json().catch(() => ({}));
    const { rows: antes } = await pool.query("SELECT estado, negocio_id, nome FROM projeto_fracoes WHERE id = $1", [fracaoId]);
    const estadoAntes = antes[0]?.estado;

    const allowed = ["nome", "tipo", "categoria_comum", "tipologia", "andar", "area_m2", "estado", "valor_venda_estimado", "valor_venda_real", "data_venda_estimada", "data_venda_real", "comprador", "notas", "ordem"];
    const sets: string[] = [];
    const params: any[] = [];
    for (const k of allowed) {
      if (body[k] !== undefined) {
        params.push(body[k]);
        sets.push(`${k} = $${params.length}`);
      }
    }
    if (sets.length === 0) return c.json({ error: "Sem campos" }, 400);
    sets.push(`updated_at = NOW()`);
    params.push(fracaoId);
    const { rows } = await pool.query(`UPDATE projeto_fracoes SET ${sets.join(", ")} WHERE id = $${params.length} RETURNING *`, params);
    if (!rows.length) return c.json({ error: "Fração não encontrada" }, 404);

    if (body.estado === "vendido" && estadoAntes !== "vendido") {
      disparoVendaFracaoAutomatico(fracaoId).catch(() => {});
      const user = await resolveCrmUser(c).catch(() => null);
      audit({
        negocioId: rows[0].negocio_id, entidade: "fracao", entidadeId: rows[0].id,
        acao: "status_change",
        descricao: `Fração "${rows[0].nome}" marcada como Vendida`,
        user,
      });
    }
    return c.json(rows[0]);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── DELETE fracao — port de routes.js 4418-4427 ──
app.delete("/projetos/fracoes/:fracaoId", async (c: any) => {
  try {
    await pool.query("UPDATE projeto_fases SET fracao_id = NULL WHERE fracao_id = $1", [c.req.param("fracaoId")]);
    await pool.query("UPDATE projeto_fotos SET fracao_id = NULL WHERE fracao_id = $1", [c.req.param("fracaoId")]);
    await pool.query("UPDATE despesas SET fracao_id = NULL WHERE fracao_id = $1", [c.req.param("fracaoId")]);
    await pool.query("DELETE FROM projeto_fracoes WHERE id = $1", [c.req.param("fracaoId")]);
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── Export Excel completo do projecto — port de routes.js 4430-4439 ──
// O modulo devolve { workbook, filename }; geramos o buffer via xlsx.writeBuffer().
app.get("/projetos/:negocioId/export-excel", async (c: any) => {
  try {
    const result = await exportProjetoExcel(c.req.param("negocioId"));
    if (!result) return c.json({ error: "Projecto não encontrado" }, 404);
    const buf = await result.workbook.xlsx.writeBuffer();
    return c.body(new Uint8Array(buf), 200, {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${result.filename}"`,
    });
  } catch (e) { console.error("[export-excel]", (e as Error).message); return c.json({ error: (e as Error).message }, 500); }
});

// ── Forecast de tesouraria — port de routes.js 4443-4533 ──
app.get("/projetos/:negocioId/forecast", async (c: any) => {
  try {
    const { rows: negs } = await pool.query("SELECT * FROM negocios WHERE id = $1", [c.req.param("negocioId")]);
    if (!negs.length) return c.json({ error: "Projecto não encontrado" }, 404);
    const negocio = negs[0];

    const { rows: fases } = await pool.query(
      `SELECT * FROM projeto_fases WHERE negocio_id = $1 ORDER BY ordem`, [c.req.param("negocioId")],
    );

    const outflows: any[] = [];
    for (const f of fases) {
      if (f.estado === "concluida") continue;
      const orc = Number(f.orcamento_alocado) || 0;
      const gasto = Number(f.custo_real) || 0;
      const restante = Math.max(0, orc - gasto);
      if (restante === 0) continue;
      const dataFim = f.data_fim_prevista || negocio.data_estimada_venda || new Date().toISOString().slice(0, 10);
      outflows.push({
        data: dataFim,
        descricao: `Outflow previsto: ${f.nome}`,
        valor: -restante,
        tipo: "despesa_prevista",
      });
    }

    let pags: any[] = [];
    try { pags = typeof negocio.pagamentos_faseados === "string" ? JSON.parse(negocio.pagamentos_faseados || "[]") : (negocio.pagamentos_faseados || []); } catch { /* ignore */ }
    const inflows: any[] = pags.filter((p) => !p.recebido).map((p) => ({
      data: p.data || negocio.data_estimada_venda || new Date().toISOString().slice(0, 10),
      descricao: `Tranche: ${p.descricao || "Pagamento"}`,
      valor: Number(p.valor) || 0,
      tipo: "tranche_prevista",
    }));

    if (!negocio.data_venda && negocio.data_estimada_venda && (Number(negocio.lucro_estimado) || 0) > 0) {
      const totalTranches = pags.reduce((s, p) => s + (Number(p.valor) || 0), 0);
      const lucroEsp = Number(negocio.lucro_estimado) || 0;
      const valorVenda = lucroEsp + (Number(negocio.capital_total) || 0) + (Number(negocio.custo_real_obra) || 0);
      const naoCobertoPorTranches = Math.max(0, valorVenda - totalTranches);
      if (naoCobertoPorTranches > 0) {
        inflows.push({
          data: negocio.data_estimada_venda,
          descricao: "Venda esperada (líquido de tranches definidas)",
          valor: naoCobertoPorTranches,
          tipo: "venda_prevista",
        });
      }
    }

    const eventos = [...outflows, ...inflows].sort((a, b) => (a.data || "").localeCompare(b.data || ""));

    let saldo = 0;
    const cashflow = eventos.map((e) => {
      saldo += e.valor;
      return { ...e, saldo_acumulado: saldo };
    });

    const totalOut = outflows.reduce((s, e) => s + Math.abs(e.valor), 0);
    const totalIn = inflows.reduce((s, e) => s + e.valor, 0);
    const saldoFinal = totalIn - totalOut;

    const FACTOR_CUSTO = 1.20;
    const FACTOR_RECEITA = 0.90;
    const cenarioPessimista = {
      outflow: totalOut * FACTOR_CUSTO,
      inflow: totalIn * FACTOR_RECEITA,
      saldo_previsto: (totalIn * FACTOR_RECEITA) - (totalOut * FACTOR_CUSTO),
    };
    const atrasoHistorico = fases.filter((f: any) => f.data_fim_real && f.data_fim_prevista && new Date(f.data_fim_real) > new Date(f.data_fim_prevista)).length;
    const factorRisco = atrasoHistorico >= 2 ? "alto" : atrasoHistorico === 1 ? "medio" : "baixo";

    return c.json({
      eventos: cashflow,
      totais: { outflow: totalOut, inflow: totalIn, saldo_previsto: saldoFinal },
      cenario_pessimista: cenarioPessimista,
      factor_risco: factorRisco,
      observacao: `Cenário pessimista aplica +20% custos e -10% receita. Factor de risco actual: ${factorRisco} (${atrasoHistorico} fase${atrasoHistorico !== 1 ? "s" : ""} com atraso histórico)`,
    });
  } catch (e) { console.error("[forecast]", (e as Error).message); return c.json({ error: (e as Error).message }, 500); }
});

// ── IA preditiva de portfolio — port de routes.js 4611-4689 ──
// Corre no Mac (fila IA, plano Claude). A última previsão fica guardada; com
// mais de 30 min (ou ?fresh=1) pede-se uma nova e mostra-se a anterior.
app.get("/projetos/portfolio/ia-predicoes", async (c: any) => {
  try {
    const ultimo = await estadoIA(pool, "predicoes_portfolio", "portfolio");
    const { rows: [ant] } = await pool.query(
      `SELECT resultado FROM ia_fila WHERE tipo = 'predicoes_portfolio' AND estado = 'concluido' ORDER BY updated_at DESC LIMIT 1`);
    const anterior = ant?.resultado || null;
    if (emFilaIA(ultimo)) return c.json({ ...(anterior || { predicoes: [] }), em_fila: true });
    const fresco = ultimo?.estado === "concluido" && Date.now() - new Date(ultimo.updated_at).getTime() < 30 * 60 * 1000;
    if (anterior && fresco && c.req.query("fresh") !== "1") return c.json({ ...anterior, cached: true });

    const { rows: projectos } = await pool.query(
      `SELECT n.id, n.movimento, n.categoria, n.data_compra, n.data_estimada_venda
       FROM negocios n
       WHERE n.categoria = 'Fix and Flip' AND (n.fase IS NULL OR n.fase <> 'Vendido')`,
    );

    const contextos: any[] = [];
    for (const p of projectos) {
      const { rows: fases } = await pool.query(
        `SELECT nome, estado, perc_execucao, data_fim_prevista FROM projeto_fases
         WHERE negocio_id = $1 ORDER BY ordem`, [p.id],
      );
      if (fases.length === 0) continue;
      contextos.push({
        id: p.id,
        nome: p.movimento,
        venda_estimada: p.data_estimada_venda,
        fases: fases.map((f: any) => `${f.nome}: ${f.estado} ${f.perc_execucao || 0}% ${f.data_fim_prevista ? `(prev. ${f.data_fim_prevista})` : ""}`),
      });
    }

    if (contextos.length === 0) return c.json({ predicoes: [] });

    const prompt = `És um consultor de obra experiente. Analisa o estado destes projectos Fix and Flip e identifica os que estão em RISCO de atraso ou desvio orçamental significativo.

Hoje é ${new Date().toLocaleDateString("pt-PT")}.

PROJECTOS:
${contextos.map((ctx) => `\n--- ${ctx.nome} (venda esperada ${ctx.venda_estimada || "—"}) ---\n${ctx.fases.join("\n")}`).join("\n")}

Devolve JSON estrito:
{
  "predicoes": [
    { "projeto_id": "id-do-projecto", "projeto_nome": "nome", "risco": "alto"|"medio"|"baixo", "razao": "1 frase curta", "acao_recomendada": "1 acção concreta" }
  ]
}

Regras:
- Considera "alto" risco quando há fase em curso com data prevista a menos de 30 dias mas <50% executada, ou venda esperada nos próximos 60 dias com obra incompleta.
- "medio" se há sinais preocupantes mas ainda há margem.
- Apenas inclui projectos onde haja efectivamente risco. NÃO listes projectos saudáveis.
- Máximo 10 entradas. Devolve APENAS o JSON, sem texto à volta.`;

    await enfileirarIA(pool, { tipo: "predicoes_portfolio", ref_id: "portfolio", prompt, contexto: { total_analisados: contextos.length } });
    return c.json({ ...(anterior || { predicoes: [] }), em_fila: true });
  } catch (e) { console.error("[ia-predicoes]", (e as Error).message); return c.json({ error: (e as Error).message }, 500); }
});

// ── F15 — Assinaturas digitais in-house — port de routes.js 4696-4745 ──
app.post("/projetos/:negocioId/assinaturas", async (c: any) => {
  try {
    const { documento_tipo, documento_hash, investidor_id, investidor_nome, investidor_email } = await c.req.json().catch(() => ({}));
    if (!documento_tipo || !documento_hash) return c.json({ error: "documento_tipo e documento_hash obrigatórios" }, 400);
    const id = crypto.randomUUID();
    const token = crypto.randomUUID().replace(/-/g, "");
    const { rows } = await pool.query(
      `INSERT INTO projeto_assinaturas (id, negocio_id, documento_tipo, documento_hash, token, investidor_id, investidor_nome, investidor_email)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [id, c.req.param("negocioId"), documento_tipo, documento_hash, token, investidor_id || null, investidor_nome || null, investidor_email || null],
    );
    return c.json({ ...rows[0], link_aceitacao: `/aceitar/${token}` }, 201);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/projetos/:negocioId/assinaturas", async (c: any) => {
  try {
    const { rows } = await pool.query(
      "SELECT * FROM projeto_assinaturas WHERE negocio_id = $1 ORDER BY created_at DESC",
      [c.req.param("negocioId")],
    );
    return c.json({ assinaturas: rows });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/assinaturas/:token/validar", async (c: any) => {
  try {
    const { rows } = await pool.query("SELECT * FROM projeto_assinaturas WHERE token = $1", [c.req.param("token")]);
    if (!rows.length) return c.json({ error: "Pedido não encontrado" }, 404);
    return c.json(rows[0]);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/assinaturas/:token/aceitar", async (c: any) => {
  try {
    const ip = c.req.header("x-forwarded-for")?.split(",")[0].trim() || "unknown";
    const ua = c.req.header("user-agent") || "unknown";
    const { rows } = await pool.query(
      `UPDATE projeto_assinaturas
       SET aceite_em = NOW(), aceite_ip = $1, aceite_user_agent = $2
       WHERE token = $3 AND aceite_em IS NULL
       RETURNING *`,
      [ip.slice(0, 45), ua.slice(0, 250), c.req.param("token")],
    );
    if (!rows.length) return c.json({ error: "Pedido inválido ou já aceite" }, 404);
    return c.json({ ok: true, aceitacao: rows[0] });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── F18 — Track de visita do investidor — port de routes.js 4750-4763 ──
app.post("/projetos/:negocioId/track", async (c: any) => {
  try {
    const u = await resolveCrmUser(c).catch(() => null);
    if (!u) return c.json({ ok: true, skipped: true });
    const body = await c.req.json().catch(() => ({}));
    const ip = c.req.header("x-forwarded-for")?.split(",")[0].trim() || "unknown";
    const ua = c.req.header("user-agent") || "";
    await pool.query(
      `INSERT INTO investidor_acessos (id, user_id, negocio_id, pagina, tab, ip, user_agent)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [crypto.randomUUID(), u.id, c.req.param("negocioId"), body?.pagina || null, body?.tab || null, ip.slice(0, 45), ua.slice(0, 250)],
    );
    return c.json({ ok: true });
  } catch (e) { return c.json({ ok: false, error: (e as Error).message }); }
});

// ── GET analytics do projecto — port de routes.js 4765-4785 ──
app.get("/projetos/:negocioId/analytics", async (c: any) => {
  try {
    const { rows: visitas } = await pool.query(
      `SELECT user_id, COUNT(*)::int AS num_visitas, MAX(created_at) AS ultima_visita,
              COUNT(DISTINCT DATE(created_at))::int AS dias_distintos
       FROM investidor_acessos WHERE negocio_id = $1 GROUP BY user_id ORDER BY ultima_visita DESC`,
      [c.req.param("negocioId")],
    );
    const userIds = visitas.map((v: any) => v.user_id);
    let users: any[] = [];
    if (userIds.length > 0) {
      const { rows } = await pool.query("SELECT id, nome, email FROM users WHERE id = ANY($1)", [userIds]);
      users = rows;
    }
    const enriched = visitas.map((v: any) => ({
      ...v,
      user: users.find((u) => u.id === v.user_id) || { nome: "Desconhecido" },
    }));
    return c.json({ analytics: enriched });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── F19 — Notificacoes in-app — port de routes.js 4790-4827 ──
app.get("/notificacoes", async (c: any) => {
  try {
    const u = await resolveCrmUser(c).catch(() => null);
    if (!u) return c.json({ notificacoes: [], unread: 0 });
    const { rows } = await pool.query("SELECT * FROM notificacoes WHERE user_id = $1 ORDER BY created_at DESC LIMIT 30", [u.id]);
    const { rows: unreadRows } = await pool.query("SELECT COUNT(*)::int AS c FROM notificacoes WHERE user_id = $1 AND lida = false", [u.id]);
    return c.json({ notificacoes: rows, unread: unreadRows[0]?.c || 0 });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.get("/notificacoes/count", async (c: any) => {
  try {
    const u = await resolveCrmUser(c).catch(() => null);
    if (!u) return c.json({ unread: 0 });
    const { rows } = await pool.query("SELECT COUNT(*)::int AS c FROM notificacoes WHERE user_id = $1 AND lida = false", [u.id]);
    return c.json({ unread: rows[0]?.c || 0 });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/notificacoes/marcar-lidas", async (c: any) => {
  try {
    const u = await resolveCrmUser(c).catch(() => null);
    if (!u) return c.json({ ok: false });
    await pool.query("UPDATE notificacoes SET lida = true WHERE user_id = $1", [u.id]);
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── F16 — Templates de obra — port de routes.js 4842-4869 ──
app.get("/projetos/templates", async (c: any) => {
  try {
    const u = await resolveCrmUser(c).catch(() => null);
    const { rows } = await pool.query("SELECT * FROM projeto_templates WHERE publico = true OR created_by = $1 ORDER BY nome", [u?.id || ""]);
    const defaults = [
      { id: "__default_ff__", nome: "Fix and Flip (default)", descricao: "8 fases padrão para reabilitação em PT", fases_json: JSON.stringify(FASES_POR_CATEGORIA["Fix and Flip"]) },
      { id: "__default_caep__", nome: "CAEP (default)", descricao: "9 fases — pré-aquisição à venda", fases_json: JSON.stringify(FASES_POR_CATEGORIA["CAEP"]) },
      { id: "__default_whs__", nome: "Wholesaling (default)", descricao: "7 fases — prospecção a fee recebido", fases_json: JSON.stringify(FASES_POR_CATEGORIA["Wholesaling"]) },
      { id: "__default_med__", nome: "Mediação Imobiliária (default)", descricao: "7 fases — captação a escritura", fases_json: JSON.stringify(FASES_POR_CATEGORIA["Mediação Imobiliária"]) },
      { id: "__default_cons__", nome: "Consultoria/Assessoria (default)", descricao: "6 fases — proposta a faturação do honorário", fases_json: JSON.stringify(FASES_POR_CATEGORIA["Consultoria/Assessoria"]) },
    ].map((t) => ({ ...t, publico: true, created_at: null }));
    return c.json({ templates: [...defaults, ...rows] });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

app.post("/projetos/templates", async (c: any) => {
  try {
    const { nome, descricao, fases_json } = await c.req.json().catch(() => ({}));
    if (!nome?.trim() || !fases_json) return c.json({ error: "nome e fases_json obrigatórios" }, 400);
    const id = crypto.randomUUID();
    const u = await resolveCrmUser(c).catch(() => null);
    const { rows } = await pool.query(
      `INSERT INTO projeto_templates (id, nome, descricao, fases_json, created_by)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [id, nome.trim(), descricao || null, typeof fases_json === "string" ? fases_json : JSON.stringify(fases_json), u?.id || null],
    );
    return c.json(rows[0], 201);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── DELETE template — port de routes.js 4871-4876 ──
app.delete("/projetos/templates/:id", async (c: any) => {
  try {
    await pool.query("DELETE FROM projeto_templates WHERE id = $1", [c.req.param("id")]);
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── P4.1: GET audit log do projecto — port de routes.js 4879-4888 ──
app.get("/projetos/:negocioId/audit", async (c: any) => {
  try {
    const limit = Math.min(parseInt(c.req.query("limit")) || 100, 500);
    const { rows } = await pool.query(
      `SELECT * FROM projeto_audit WHERE negocio_id = $1 ORDER BY created_at DESC LIMIT $2`,
      [c.req.param("negocioId"), limit],
    );
    return c.json({ eventos: rows });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── P4.3: GET comentarios por fase — port de routes.js 4891-4899 ──
app.get("/projetos/fases/:faseId/comentarios", async (c: any) => {
  try {
    const { rows } = await pool.query(
      `SELECT * FROM projeto_comentarios WHERE fase_id = $1 ORDER BY created_at ASC`,
      [c.req.param("faseId")],
    );
    return c.json({ comentarios: rows });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── POST comentario por fase — port de routes.js 4901-4915 ──
app.post("/projetos/fases/:faseId/comentarios", async (c: any) => {
  try {
    const faseId = c.req.param("faseId");
    const { texto } = await c.req.json().catch(() => ({}));
    if (!texto?.trim()) return c.json({ error: "texto obrigatório" }, 400);
    const { rows: faseRows } = await pool.query("SELECT negocio_id FROM projeto_fases WHERE id = $1", [faseId]);
    if (!faseRows.length) return c.json({ error: "Fase não encontrada" }, 404);
    const user = await resolveCrmUser(c).catch(() => null);
    const id = crypto.randomUUID();
    const { rows } = await pool.query(
      `INSERT INTO projeto_comentarios (id, fase_id, negocio_id, autor_id, autor_nome, texto)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [id, faseId, faseRows[0].negocio_id, user?.id || null, user?.nome || user?.email || "Sistema", texto.trim()],
    );
    return c.json(rows[0], 201);
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── DELETE comentario — port de routes.js 4918-4923 ──
app.delete("/projetos/comentarios/:comentarioId", async (c: any) => {
  try {
    await pool.query("DELETE FROM projeto_comentarios WHERE id = $1", [c.req.param("comentarioId")]);
    return c.json({ ok: true });
  } catch (e) { return c.json({ error: (e as Error).message }, 500); }
});

// ── P3.16 — Calendario: deadlines de fases e tarefas — port de routes.js 4928-4971 ──
app.get("/projetos/calendario", async (c: any) => {
  try {
    const qFrom = c.req.query("from");
    const qTo = c.req.query("to");
    const from = qFrom ? new Date(qFrom) : new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    const to = qTo ? new Date(qTo) : new Date(new Date().getFullYear(), new Date().getMonth() + 2, 0);
    const fromStr = from.toISOString().slice(0, 10);
    const toStr = to.toISOString().slice(0, 10);

    const u = await resolveCrmUser(c);
    const isRestricted = u && RECORD_RESTRICTED_ROLES.has(u.role);
    const filtro = isRestricted
      ? `n.id IN (SELECT entidade_id FROM acessos WHERE entidade = 'negocio' AND user_id = $3)`
      : `1=1`;
    const params = isRestricted ? [fromStr, toStr, u.id] : [fromStr, toStr];

    const { rows: fases } = await pool.query(
      `SELECT f.id, f.nome AS titulo, f.data_fim_prevista AS data, f.estado, f.fase_key,
              n.id AS negocio_id, n.movimento AS projeto
       FROM projeto_fases f
       JOIN negocios n ON n.id = f.negocio_id
       WHERE f.data_fim_prevista IS NOT NULL
         AND f.data_fim_prevista::date BETWEEN $1::date AND $2::date
         AND ${filtro}`,
      params,
    );
    const { rows: tarefas } = await pool.query(
      `SELECT t.id, t.descricao AS titulo, t.deadline AS data, t.concluida, t.responsavel,
              f.fase_key, f.nome AS fase,
              n.id AS negocio_id, n.movimento AS projeto
       FROM projeto_tarefas t
       JOIN projeto_fases f ON t.fase_id = f.id
       JOIN negocios n ON n.id = f.negocio_id
       WHERE t.deadline IS NOT NULL
         AND t.deadline::date BETWEEN $1::date AND $2::date
         AND ${filtro}`,
      params,
    );

    const eventos = [
      ...fases.map((f: any) => ({ ...f, tipo: "fase" })),
      ...tarefas.map((t: any) => ({ ...t, tipo: "tarefa" })),
    ];
    return c.json({ eventos, from: fromStr, to: toStr });
  } catch (e) { console.error("[calendario]", (e as Error).message); return c.json({ error: (e as Error).message }, 500); }
});

// ── P3.18 — AI assistant: resumo do projecto — port de routes.js 4974-4982 ──
app.get("/projetos/:negocioId/ai-resumo", async (c: any) => {
  try {
    const ignorarCache = c.req.query("fresh") === "1";
    const r = await gerarResumoProjeto(c.req.param("negocioId"), { ignorarCache });
    if (!r.ok) return c.json({ error: r.error }, 500);
    return c.json(r);
  } catch (e) { console.error("[ai-resumo]", (e as Error).message); return c.json({ error: (e as Error).message }, 500); }
});

// ── F2.7 — KPIs agregados de portfolio Fix and Flip — port de routes.js 4985-5043 ──
app.get("/projetos/portfolio/kpis", async (c: any) => {
  try {
    const u = await resolveCrmUser(c);
    const isRestricted = u && RECORD_RESTRICTED_ROLES.has(u.role);

    const categoria = (c.req.query("categoria") || "").trim();  // '' = todos os modelos de negócio
    const regiaoActiva = c.get("regiaoActiva");
    const conds: string[] = ["n.deleted_at IS NULL"];  // ignorar negócios na lixeira (senão KPIs somam apagados)
    const params: any[] = [];
    if (isRestricted) {
      params.push(u.id);
      conds.push(`n.id IN (SELECT entidade_id FROM acessos WHERE entidade = 'negocio' AND user_id = $${params.length})`);
    }
    if (categoria) {
      params.push(categoria);
      conds.push(`n.categoria = $${params.length}`);
    }
    if (regiaoActiva) {
      params.push(regiaoActiva);
      conds.push(`n.regiao = $${params.length}`);
    }
    const filterNegocio = conds.length ? conds.join(" AND ") : "1=1";
    // Investidor ve a faturacao estimada do negocio inteiro (lucro bruto da
    // analise activa), nao a quota da Somnium.
    const estimadoExpr = u?.role === "investidor" ? LUCRO_TOTAL_NEGOCIO_SQL : "n.lucro_estimado";

    const { rows: stats } = await pool.query(
      `SELECT
         COUNT(*) AS total,
         COUNT(*) FILTER (WHERE n.fase <> 'Vendido') AS ativos,
         COALESCE(SUM(${estimadoExpr}), 0) AS lucro_estimado_total,
         COALESCE(SUM(n.lucro_real), 0) AS lucro_real_total,
         COALESCE(SUM(n.capital_total), 0) AS capital_total
       FROM negocios n WHERE ${filterNegocio}`,
      params,
    );

    const { rows: faseStats } = await pool.query(
      `SELECT estado, COUNT(*) AS c FROM projeto_fases f
       JOIN negocios n ON n.id = f.negocio_id
       WHERE ${filterNegocio}
       GROUP BY estado`,
      params,
    );
    const { rows: atrasos } = await pool.query(
      `SELECT f.id, f.nome, f.data_fim_prevista, n.id AS negocio_id, n.movimento, n.categoria,
              (CURRENT_DATE - f.data_fim_prevista::date)::int AS dias_atraso
       FROM projeto_fases f
       JOIN negocios n ON n.id = f.negocio_id
       WHERE f.data_fim_prevista IS NOT NULL
         AND f.data_fim_prevista::date < CURRENT_DATE
         AND f.estado <> 'concluida'
         AND ${filterNegocio}
       ORDER BY dias_atraso DESC
       LIMIT 5`,
      params,
    );
    const { rows: distribuicao } = await pool.query(
      `SELECT f.fase_key, f.nome, COUNT(*) AS projetos
       FROM projeto_fases f
       JOIN negocios n ON n.id = f.negocio_id
       WHERE f.estado = 'em_curso' AND ${filterNegocio}
       GROUP BY f.fase_key, f.nome ORDER BY projetos DESC`,
      params,
    );

    return c.json({
      totais: stats[0],
      fases: Object.fromEntries(faseStats.map((r: any) => [r.estado, Number(r.c)])),
      topAtrasos: atrasos,
      distribuicaoFases: distribuicao,
    });
  } catch (e) { console.error("[portfolio/kpis]", (e as Error).message); return c.json({ error: (e as Error).message }, 500); }
});

// ── Vista agregada por negocio — port de routes.js 5047-5075 ──
app.get("/projetos/:negocioId/resumo", async (c: any) => {
  try {
    const { rows: negRows } = await pool.query("SELECT * FROM negocios WHERE id = $1", [c.req.param("negocioId")]);
    if (!negRows.length) return c.json({ error: "Negócio não encontrado" }, 404);
    const negocio = negRows[0];

    const { rows: fases } = await pool.query(
      `SELECT id, fase_key, nome, ordem, estado, perc_execucao, data_inicio_prevista, data_fim_prevista,
              data_inicio_real, data_fim_real, orcamento_alocado, custo_real
       FROM projeto_fases WHERE negocio_id = $1 ORDER BY ordem`,
      [c.req.param("negocioId")],
    );

    let imovel = null;
    let analise = null;
    if (negocio.imovel_id) {
      const { rows: imRows } = await pool.query(
        "SELECT id, nome, zona, tipologia, fotos, estado, modelo_negocio, valor_proposta, fee_cedencia, area_bruta FROM imoveis WHERE id = $1",
        [negocio.imovel_id],
      );
      imovel = imRows[0] || null;

      // Análise financeira contínua — a mesma análise activa do imóvel no
      // Comercial, calculada em tempo real (não é cópia; acompanha o imóvel
      // ao longo da evolução de lead a projecto).
      try {
        const { rows: [analiseAtiva] } = await pool.query(
          "SELECT * FROM analises WHERE imovel_id = $1 AND activa = true LIMIT 1", [negocio.imovel_id],
        );
        if (analiseAtiva) analise = { ...analiseAtiva, ...calcAnalise(analiseAtiva) };
      } catch (e) { console.error("[projetos/resumo] análise:", (e as Error).message); }
    }
    // Com a Análise guardada como final, o estimado do projeto usa a cópia
    // congelada e deixa de acompanhar edições posteriores da análise do imóvel.
    const final = negocio.analise_final;
    if (final?.snapshot) analise = final.snapshot;
    const analiseFinal = final?.snapshot
      ? { analise_id: final.analise_id, versao: final.versao, guardada_em: final.guardada_em, guardada_por: final.guardada_por }
      : null;
    delete negocio.analise_final;

    const orcAlocado = fases.reduce((s: number, f: any) => s + (Number(f.orcamento_alocado) || 0), 0);
    const custoReal = fases.reduce((s: number, f: any) => s + (Number(f.custo_real) || 0), 0);
    const percGlobal = fases.length > 0
      ? Math.round(fases.reduce((s: number, f: any) => s + (Number(f.perc_execucao) || 0), 0) / fases.length)
      : 0;
    const faseAtual = fases.find((f: any) => f.estado === "em_curso") || fases.find((f: any) => f.estado === "pendente") || fases[fases.length - 1];

    return c.json({ negocio, imovel, analise, analiseFinal, fases, orcAlocado, custoReal, percGlobal, faseAtual });
  } catch (e) { console.error("[projetos/resumo]", (e as Error).message); return c.json({ error: (e as Error).message }, 500); }
});

// Guarda a Análise Financeira ativa do imóvel como final no projeto (cópia
// congelada com os cálculos). Por agora só administradores.
app.post("/projetos/:negocioId/analise-final", async (c: any) => {
  try {
    const u = await resolveCrmUser(c).catch(() => null);
    if (!u || u.role !== "admin") return c.json({ error: "Só administradores podem guardar a análise final" }, 403);
    const { rows: [neg] } = await pool.query("SELECT id, imovel_id FROM negocios WHERE id = $1 AND deleted_at IS NULL", [c.req.param("negocioId")]);
    if (!neg) return c.json({ error: "Projeto não encontrado" }, 404);
    if (!neg.imovel_id) return c.json({ error: "Projeto sem imóvel associado" }, 400);
    const { rows: [a] } = await pool.query("SELECT * FROM analises WHERE imovel_id = $1 AND activa = true LIMIT 1", [neg.imovel_id]);
    if (!a) return c.json({ error: "O imóvel não tem Análise Financeira ativa" }, 400);
    const final = {
      analise_id: a.id, versao: a.versao ?? null,
      guardada_em: new Date().toISOString(), guardada_por: u?.nome || u?.email || null,
      snapshot: { ...a, ...calcAnalise(a) },
    };
    // A referência do lucro (P07) fica com a primeira análise final e não muda depois.
    await pool.query("UPDATE negocios SET analise_final = $1, analise_referencia = COALESCE(analise_referencia, ($1::jsonb)->'snapshot'), updated_at = NOW() WHERE id = $2", [JSON.stringify(final), neg.id]);
    const { snapshot: _s, ...meta } = final;
    return c.json({ ok: true, analiseFinal: meta });
  } catch (e) { console.error("[projetos/analise-final]", (e as Error).message); return c.json({ error: (e as Error).message }, 500); }
});

// ── Routers portados (analises, orcamento-obra, regiao) — port dos sub-routers Express ──
// Estes registam apenas paths especificos (/regiao/*, /analises/*, /analises-kpis,
// /imoveis/:imovelId/analises, /imoveis/:imovelId/orcamento-obra) que nao colidem
// com os crudRoutes/:id ja registados. Replica a ordem de montagem do Express.
registerAnaliseRoutes(app);
registerOrcamentoRoutes(app);
registerRegiaoRoutes(app);

// ── Auditoria · historico de alteracoes (admin only) ──────────────
async function requireAdminAudit(c: any): Promise<Response | null> {
  // Em dev sem service-role, deixa passar
  if (!_crmAuthClient) return null;
  const u = await resolveCrmUser(c);
  if (!u) return c.json({ error: "Nao autenticado" }, 401);
  if (u.role !== "admin") return c.json({ error: "So administradores" }, 403);
  return null;
}

app.get("/auditoria", async (c) => {
  const denied = await requireAdminAudit(c);
  if (denied) return denied;
  try {
    const entidade = c.req.query("entidade");
    const entidadeId = c.req.query("entidade_id");
    const userEmail = c.req.query("user_email");
    const from = c.req.query("from");
    const to = c.req.query("to");
    const limit = Math.min(parseInt(c.req.query("limit") || "100"), 500);
    const offset = parseInt(c.req.query("offset") || "0");

    const where: string[] = [];
    const params: any[] = [];
    if (entidade) { params.push(entidade); where.push(`a.entidade = $${params.length}`); }
    if (entidadeId) { params.push(entidadeId); where.push(`a.entidade_id = $${params.length}`); }
    if (userEmail) { params.push(`%${userEmail}%`); where.push(`(a.user_email ILIKE $${params.length} OR a.user_nome ILIKE $${params.length})`); }
    // Origem (auditoria D13): pessoas ou sistema (automáticos e registos antigos sem autor).
    const origem = c.req.query("origem");
    if (origem === "pessoas") where.push(`COALESCE(a.user_nome, '') <> 'Sistema' AND (a.user_nome IS NOT NULL OR a.user_email IS NOT NULL)`);
    if (origem === "sistema") where.push(`(a.user_nome = 'Sistema' OR (a.user_nome IS NULL AND a.user_email IS NULL))`);
    if (from) { params.push(from); where.push(`a.created_at >= $${params.length}`); }
    if (to) { params.push(to); where.push(`a.created_at <= $${params.length}`); }
    const whereClause = where.length ? `WHERE ${where.join(" AND ")}` : "";

    const [{ rows }, { rows: countRows }] = await Promise.all([
      pool.query(
        `SELECT a.id, a.entidade, a.entidade_id, a.operacao, a.user_email, a.user_nome, a.alteracoes, a.created_at,
                CASE
                  WHEN a.entidade = 'imoveis' THEN (SELECT nome FROM imoveis WHERE id = a.entidade_id)
                  WHEN a.entidade = 'investidores' THEN (SELECT nome FROM investidores WHERE id = a.entidade_id)
                  WHEN a.entidade = 'negocios' THEN (SELECT COALESCE(NULLIF(notas,''), id::text) FROM negocios WHERE id = a.entidade_id)
                END AS entidade_nome
         FROM historico_alteracoes a
         ${whereClause}
         ORDER BY a.created_at DESC
         LIMIT ${limit} OFFSET ${offset}`,
        params,
      ),
      pool.query(`SELECT COUNT(*)::int AS total FROM historico_alteracoes a ${whereClause}`, params),
    ]);

    return c.json({ rows, total: countRows[0]?.total || 0, limit, offset });
  } catch (e) {
    const msg = (e as Error).message;
    console.error("[auditoria]", msg);
    const missing = /relation .*historico_alteracoes.* does not exist/i.test(msg);
    return c.json({
      error: missing
        ? "Tabela historico_alteracoes nao existe. Correr: node scripts/run-migration-0013.mjs"
        : "Erro: " + msg,
    }, 500);
  }
});

app.get("/auditoria/utilizadores", async (c) => {
  const denied = await requireAdminAudit(c);
  if (denied) return denied;
  try {
    const { rows } = await pool.query(
      `SELECT DISTINCT COALESCE(NULLIF(user_nome,''), user_email) AS nome FROM historico_alteracoes
       WHERE COALESCE(NULLIF(user_nome,''), user_email) IS NOT NULL ORDER BY nome`,
    );
    return c.json(rows.map((r: any) => r.nome));
  } catch (e) {
    console.error("[auditoria/utilizadores]", (e as Error).message);
    return c.json({ error: "Erro" }, 500);
  }
});

app.get("/_health", (c) => c.json({ ok: true, fn: "crm" }));

Deno.serve(app.fetch);
