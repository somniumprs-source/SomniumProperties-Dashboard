/**
 * Chamadas gravadas com investidores, avaliadas contra o SOP 23 v3.1 (Contacto
 * e Qualificação de Investidores, a única versão em uso desde 10/12/2026):
 * cold_call = cold call com discovery (secção 3), follow_up = recontacto de
 * quem está em Follow Up ou Aguardar Oportunidades (3.12), oportunidade =
 * chamada de oportunidade (4.1). 'discovery' só existe no histórico. O SOP 23
 * integrou e revogou o SOP 9.
 *
 * Fluxo igual ao das gravações dos consultores: upload do áudio → worker
 * Whisper local (launchd) transcreve → análise pelo Claude Code no Mac do
 * worker (plano Claude, sem API paga). O backend só prepara os prompts e grava
 * as respostas; a síntese do período segue o mesmo caminho. O registo manual
 * (resultado, próximo passo, temperatura, data de follow-up) é sempre a fonte
 * de verdade; a IA só deixa sugestões dentro de `analise`.
 *
 * Gémeo Deno em supabase/functions/_shared/chamadasInvestidor.ts — o código é
 * o mesmo. Portar qualquer alteração para os dois.
 */

import { aposAnaliseGravacao, instrucoesExtracaoGravacao } from "./autopreenchimento.js"
import { compactarTranscricao, RE_LIMITE_PLANO } from "./filaIA.js"
import { CRITERIOS_DISCOVERY } from '../../supabase/functions/_shared/classeInvestidor.js'

// 'discovery' fica só para o histórico: na v3.1 a discovery faz-se na cold call.
export const TIPOS_CHAMADA_INV = ['cold_call', 'follow_up', 'oportunidade', 'close_call', 'discovery']
export const RESULTADOS_INV = ['atendeu', 'nao_atendeu', 'recusou', 'numero_errado']
export const PROXIMOS_PASSOS_INV = ['entrevista_marcada', 'follow_up_agendado', 'enviar_forms', 'sem_interesse', 'nao_elegivel']
export const TEMPERATURAS_INV = ['quente', 'intermedio', 'frio']

// Passos avaliados (0 = não feito, 1 = superficial, 2 = bem feito), SOP 23 v3.1.
const PASSOS_COLD_CALL = [
  { chave: 'abertura', label: 'Abertura (20 s)', guia: 'Nome e empresa, a origem numa só frase (formulário, diretório ou referência; a um contacto de diretório nunca diz "preencheu o nosso formulário") e "Pode ser agora?". Nunca "tem 2 minutos?". Não apresenta a empresa nem fala de projetos, de Coimbra ou de retornos na abertura. Se o investidor diz "agora não posso": resposta fixa com duas horas ("Ligo-lhe hoje às [hora] ou amanhã às [hora]?") e desliga logo, sem mais nenhuma frase.' },
  { chave: 'gravacao', label: 'Permissão para gravar', guia: 'Pede permissão para gravar no início ("A chamada fica gravada para eu não perder nada do que me disser. Pode ser?"). Sem sim, não grava e toma notas (SOP 18).' },
  { chave: 'capital', label: 'Bloco 1: Capital', guia: 'Perguntas fechadas e por intervalos: experiência (nunca, 1 a 2, 3 ou mais); montante confortável num primeiro negócio (até 25 mil, 25 a 50, 50 a 200, 200 a 300, mais de 300); disponibilidade hoje ou dependente de algo, e até quando (data concreta). Nunca "quanto dinheiro tem". Não há montante mínimo: um montante pequeno não é motivo para encurtar a chamada.' },
  { chave: 'decisor', label: 'Decisor apurado', guia: '"Decide sozinho ou com mais alguém?" Se com alguém: o nome e se consegue estar na reunião quando houver negócio. Meta: decisor apurado em 100% das chamadas.' },
  { chave: 'objetivo_dor', label: 'Bloco 2: Objetivo, urgência e dor', guia: 'O que quer que o capital faça nos próximos 1 a 2 anos e o que teria de acontecer para valer a pena; "porquê agora?" e "o que acontece se o dinheiro ficar onde está mais um ano?"; onde está o capital hoje e quanto rende; o que o impede de investir mais. Aprofunda com "E isso é importante porquê?" até um motivo específico, quantifica sem inventar e liga a dor ao objetivo com o investidor a dizer que sim.' },
  { chave: 'perfil', label: 'Bloco 3: Quem somos, perfil e via', guia: 'Descrição da empresa em 30 segundos no máximo, só factos e sem retornos. Triagem em três perfis (só capital; capital e acompanhar decisões; comprar e gerir a obra) e é o investidor que escolhe. Faz as perguntas do ramo (A: tempo por mês e o que precisa de ver para confiar; B: decisões a acompanhar e frequência de informação; C: tipologia e zona, teto de compra mais obra, margem mínima, posição ou parceria, prazo de decisão) e confirma com os sinais. Se não batem, di-lo como consultor.' },
  { chave: 'expectativa', label: 'Bloco 4: Rentabilidade pretendida', guia: 'Em todos os perfis: pergunta que rentabilidade procura num negócio (ROI do negócio, não anualizado) e em que prazo; no passivo pergunta também como imagina a divisão do lucro (regista-se, não pontua). Nunca responde com números nossos, nem comenta se é alto ou baixo.' },
  { chave: 'recapitulacao', label: 'Bloco 5: Recapitulação em voz alta', guia: 'Recapitula em voz alta: intervalo de capital e disponibilidade, decisor, objetivo e motivo, desafio, perfil e o que procura; termina com "Está certo? Há algo importante que me esteja a escapar?". Os dados críticos só contam se forem ditos aqui.' },
  { chave: 'teste_compromisso', label: 'Bloco 6: Fecho', guia: 'Pergunta de 0 a 10 quanto lhe faz sentido receber negócios e o que faltava para 10; pergunta o que o impediria de avançar se o negócio estiver dentro do que disse; decisor partilhado, o outro decisor na Close Call; termina com o próximo passo com dia e hora. Sem teste de compromisso (abolido a 14/12/2026).' },
  { chave: 'sem_numeros', label: 'Sem números antes da Close Call', guia: 'Não diz números, retornos, margens, divisão do lucro nem projetos concretos; não diz "está salvaguardado", "é seguro" ou "não há risco"; não envia nem promete o dossiê antes da Close Call. Meta: zero chamadas com números.' },
  { chave: 'regra_70_30', label: 'Regra 70/30', guia: 'Quem liga fala 30% do tempo ou menos: uma pergunta de cada vez e depois cala. Se passar de metade, está a apresentar cedo demais.' },
  { chave: 'objeccoes', label: 'Objeções (secção 5)', guia: 'Responde com a resposta da secção 5 do SOP 23 v3.1 (capital preso, "agora não posso", "quanto rende?", "mande por email", outro decisor, "nada fica em meu nome", "quero controlar a obra", "vou pensar", montante pequeno, "é seguro?"…), uma tentativa por objeção e sem urgência inventada. Se não houve objeções, nota null.' },
  { chave: 'fecho', label: 'Próximo passo com dia e hora', guia: 'Não desliga sem o próximo passo marcado com dia e hora ("Ligo-lhe [dia] às [hora] para confirmar que ficou tudo tratado"). Teste cumprido: Aguardar Oportunidades. Teste pendente: Follow Up a 3 dias, com dia e hora. Falta capital, decisor ou timing: Follow Up com data, motivo e ângulo. "Não": Descartado com motivo.' },
]

export const PASSOS_INV = {
  // Cold call com discovery (SOP 23 v3.1, secção 3): obrigatória por telefone, 15 a 20 min.
  cold_call: PASSOS_COLD_CALL,
  // Recontacto de quem está em Follow Up ou em Aguardar Oportunidades (3.12).
  follow_up: [
    { chave: 'retoma', label: 'Retoma do que faltava', guia: 'Abre com o que faltava da última vez: "Da última vez disse-me que [o que faltava]. Isso já mudou?". Personaliza; nunca o mesmo texto do contacto anterior.' },
    { chave: 'angulo_novo', label: 'Razão nova', guia: 'Leva uma razão nova para falar (projeto concluído, zona nova, mudança no que o investidor disse), sem números de retorno. Quem está em Aguardar Oportunidades há um mês sem negócio: confirma se os critérios se mantêm.' },
    { chave: 'so_o_que_falta', label: 'Só os blocos que faltam', guia: 'Se mudou, faz só os blocos em falta (critérios em branco ou baixos do scorecard 4.4), recapitula e marca o próximo passo com dia e hora. Não refaz a conversa toda.' },
    { chave: 'capital_preso', label: 'Ramo capital preso com data', guia: 'Se o capital está preso até uma data: confirma a data, pergunta se o quer a trabalhar logo e propõe assinar já o NDA e ligar 30 dias antes dessa data. Se não se aplica, nota null.' },
    { chave: 'sem_numeros', label: 'Sem números antes da Close Call', guia: 'Não mostra oportunidades concretas nem fala de números, retornos ou divisão do lucro.' },
    { chave: 'objeccoes', label: 'Objeções (secção 5)', guia: 'Uma tentativa por objeção, sem urgência inventada. Se não houve objeções, nota null.' },
    { chave: 'fecho', label: 'Próximo passo com dia e hora', guia: 'Se não mudou: "Ligo-lhe em [mês]. Que dia e a que horas lhe dão mais jeito?" e um ângulo novo registado. Se mudou e o teste ficou cumprido: Aguardar Oportunidades. Nunca termina sem dia e hora.' },
  ],
  // Chamada de oportunidade (4.1): 2 a 5 min, no próprio dia em que surge o negócio.
  oportunidade: [
    { chave: 'aviso', label: 'Aviso do negócio sem números', guia: '"Tenho um negócio dentro do que me disse: [tipologia] em [zona]." Sem números, retornos nem dossiê por telefone.' },
    { chave: 'close_call_marcada', label: 'Close Call marcada na mesma chamada', guia: 'Propõe a videochamada de 40 minutos com duas opções de dia e hora, no máximo a 48 horas, e fica marcada nesta mesma chamada.' },
    { chave: 'decisor_nda', label: 'Decisor presente e NDA', guia: 'Garante que o outro decisor está na Close Call e, no passivo ou co-investidor, que o NDA já está assinado.' },
    { chave: 'sem_numeros', label: 'Números só na Close Call', guia: 'Se pedir números por telefone, responde com a objeção 3 e volta a propor o dia.' },
    { chave: 'brevidade', label: 'Brevidade (2 a 5 min)', guia: 'A chamada dura 2 a 5 minutos: avisar e marcar, sem apresentar o negócio.' },
  ],
  // Close Call (SOP-2.4, 30/12/2026): videochamada de 40 min com pelo menos um decisor presente.
  close_call: [
    { chave: 'decisor_presente', label: 'Decisor presente', guia: 'Pelo menos um dos decisores do investidor está na chamada. Se o outro decisor faltar, não bloqueia, mas fica registado.' },
    { chave: 'apresentacao', label: 'Apresentação do negócio', guia: 'Apresenta o negócio com os números (compra, obra, venda, prazo e rentabilidade), dentro do que o investidor disse que procurava.' },
    { chave: 'plano_venda', label: 'Plano Estratégico de Venda', guia: 'Explica o Plano Estratégico de Venda e o investidor aceita-o; não há negociações intermédias depois disso.' },
    { chave: 'capital_confirmado', label: 'Capital confirmado', guia: 'O investidor confirma o capital para este negócio, com o valor dito em voz alta.' },
    { chave: 'regra_70_30', label: 'Regra 70/30', guia: 'Fora da apresentação, quem conduz ouve mais do que fala.' },
    { chave: 'fecho', label: 'Próximo passo com dia e hora', guia: 'Termina com o próximo passo marcado: confirmação do investidor ou nova data com dia e hora.' },
  ],
  // Histórico: a discovery separada deixou de existir; uma reanálise usa a cold call.
  discovery: PASSOS_COLD_CALL,
}

export const CRITERIOS_CLASSIFICACAO = [
  ['capacidade_financeira', 'Capacidade financeira'],
  ['experiencia', 'Experiência imobiliária'],
  ['alinhamento', 'Alinhamento estratégico'],
  ['credibilidade', 'Estabilidade e credibilidade'],
  ['compromisso', 'Disponibilidade e compromisso'],
]

// ── Gravação ligada à call agendada (tarefa da Agenda) ────────
// Categoria da tarefa => tipo de chamada (o guião do SOP 23 usado na análise).
export const TIPO_POR_CATEGORIA_INV = {
  'Cold Call a Investidores': 'cold_call',
  'Follow-up de Investidores': 'follow_up',
  'Chamada de Oportunidade a Investidores': 'oportunidade',
  'Discovery Call a Investidores': 'cold_call',
  'Apresentação de Negócio a Investidores': 'close_call',
}
const FECHADA = ['Concluída', 'Concluida', 'Não compareceu']

// Calls deste investidor para escolher ao carregar o áudio: dos últimos 14 dias
// até amanhã, mais recentes primeiro, com a gravação já ligada (se houver).
export async function callsParaGravacao(pool, investidorId) {
  await ensureInvestidorGravacoesTable(pool)
  const desde = new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 10)
  const ate = new Date(Date.now() + 86400000).toISOString().slice(0, 10)
  const { rows } = await pool.query(
    `SELECT t.id, t.tarefa, t.categoria, COALESCE(t.inicio, t.data_limite) AS quando, t.status, t.funcionario,
            (SELECT g.id FROM investidor_gravacoes g WHERE g.tarefa_id = t.id LIMIT 1) AS gravacao_id
       FROM tarefas t
      WHERE t.origem_tipo = 'investidor' AND t.origem_id = $1 AND t.categoria = ANY($2)
        AND COALESCE(t.arquivada, false) = false AND t.tarefa NOT LIKE 'Cancelada:%'
        AND left(COALESCE(t.inicio, t.data_limite), 10) BETWEEN $3 AND $4
      ORDER BY COALESCE(t.inicio, t.data_limite) DESC`,
    [investidorId, Object.keys(TIPO_POR_CATEGORIA_INV), desde, ate])
  return rows.map(r => ({ ...r, tipo_chamada: TIPO_POR_CATEGORIA_INV[r.categoria] || 'cold_call' }))
}

// ── Importação semanal do Dictafone (script local importar-dictafone.mjs) ──
// O ficheiro tem o nome do investidor; a gravação fica ligada à call agendada
// com ele (tarefa da Agenda) mais próxima do dia da gravação.
const normNome = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/[^a-z0-9]+/g, ' ').trim()

export async function investidorPorNomeFicheiro(pool, nome) {
  const alvo = normNome(nome)
  if (!alvo) return { erro: 'Nome do ficheiro vazio' }
  const { rows } = await pool.query(`SELECT id, nome FROM investidores WHERE nome IS NOT NULL`)
  const exactos = rows.filter(r => normNome(r.nome) === alvo)
  if (exactos.length === 1) return { investidor: exactos[0] }
  if (exactos.length > 1) return { erro: 'Vários investidores com este nome', candidatos: exactos.map(r => r.nome) }
  // Título com sufixo ("Diogo Claro Investidor"): o nome completo do investidor está contido no título.
  const contidos = rows.filter(r => { const n = normNome(r.nome); return n.length >= 4 && ` ${alvo} `.includes(` ${n} `) })
  if (!contidos.length) {
    // CRM com mais palavras ("Diogo Claro (Passivo)", "Stephane Ferreira"): primeiros nomes iguais e resultado único.
    const semParenteses = (s) => normNome(String(s).replace(/\([^)]*\)/g, ' ')).split(' ').filter(Boolean)
    const t = alvo.split(' ')
    for (const k of t.length >= 2 ? [2] : [1]) {
      const cand = rows.filter(r => { const p = semParenteses(r.nome); return k === 1 ? p.includes(t[0]) : p.slice(0, k).join(' ') === t.slice(0, k).join(' ') })
      if (cand.length === 1) return { investidor: cand[0] }
      if (cand.length > 1) return { erro: 'Vários investidores possíveis', candidatos: cand.map(r => r.nome) }
    }
    return { erro: 'Nenhum investidor com este nome no CRM' }
  }
  const max = Math.max(...contidos.map(r => normNome(r.nome).length))
  const melhores = contidos.filter(r => normNome(r.nome).length === max)
  if (melhores.length === 1) return { investidor: melhores[0] }
  return { erro: 'Vários investidores possíveis', candidatos: melhores.map(r => r.nome) }
}

// Call agendada com o investidor, sem gravação, entre 3 dias antes e 1 dia depois da gravação.
export async function callAgendadaParaGravacao(pool, investidorId, dia) {
  const d = new Date(`${dia}T12:00:00Z`)
  const desde = new Date(d.getTime() - 3 * 86400000).toISOString().slice(0, 10)
  const ate = new Date(d.getTime() + 86400000).toISOString().slice(0, 10)
  const { rows } = await pool.query(
    `SELECT t.id, t.tarefa, t.categoria, COALESCE(t.inicio, t.data_limite) AS quando
       FROM tarefas t
      WHERE t.origem_tipo = 'investidor' AND t.origem_id = $1 AND t.categoria = ANY($2)
        AND COALESCE(t.arquivada, false) = false AND t.tarefa NOT LIKE 'Cancelada:%'
        AND left(COALESCE(t.inicio, t.data_limite), 10) BETWEEN $3 AND $4
        AND NOT EXISTS (SELECT 1 FROM investidor_gravacoes g WHERE g.tarefa_id = t.id)
        AND t.tarefa !~* '^\\s*(whatsapp|e-?mail|mensagem|sms)'
      ORDER BY abs(left(COALESCE(t.inicio, t.data_limite), 10)::date - $5::date), COALESCE(t.inicio, t.data_limite) DESC
      LIMIT 1`,
    [investidorId, Object.keys(TIPO_POR_CATEGORIA_INV), desde, ate, dia])
  return rows[0] || null
}

// Sem call agendada: cria a tarefa da chamada no dia da gravação (concluída),
// em vez de colar o áudio a outra tarefa (ex.: uma mensagem de WhatsApp).
// Responsável copiado da última tarefa deste investidor.
export async function criarCallParaGravacao(pool, investidor, dia) {
  const { rows: [{ n }] } = await pool.query('SELECT count(*)::int AS n FROM investidor_gravacoes WHERE investidor_id = $1', [investidor.id])
  const followUp = n > 0 || (investidor.status && investidor.status !== 'Por contactar')
  const categoria = followUp ? 'Follow-up de Investidores' : 'Cold Call a Investidores'
  const inicio = `${dia}T12:00:00.000Z`, fim = `${dia}T12:10:00.000Z`
  const { rows: [t] } = await pool.query(
    `INSERT INTO tarefas (id, tarefa, inicio, fim, status, concluida_em, prazo_original, categoria, prioridade, funcionario, user_id, origem_tipo, origem_id, tempo_horas, arquivada, simultaneo, por_aprovar)
     SELECT gen_random_uuid()::text, $1, $2, $3, 'Concluída', $3, $2, $4, 'alta', u.funcionario, u.user_id, 'investidor', $5, 0.17, false, false, false
       FROM (SELECT 1) x LEFT JOIN LATERAL (
         SELECT funcionario, user_id FROM tarefas WHERE origem_tipo = 'investidor' AND origem_id = $5 ORDER BY created_at DESC LIMIT 1) u ON true
     RETURNING id, tarefa, categoria, inicio AS quando`,
    [`Chamada: ${investidor.nome}`, inicio, fim, categoria, investidor.id])
  return t
}

export async function gravacaoJaImportada(pool, investidorId, ficheiroNome, dia) {
  const { rows: [g] } = await pool.query(
    `SELECT id, tarefa_id FROM investidor_gravacoes WHERE investidor_id = $1 AND ficheiro_nome = $2 AND data_chamada = $3 LIMIT 1`,
    [investidorId, ficheiroNome, dia])
  return g || null
}

// Valida a tarefa escolhida e devolve tipo, data e título para a gravação.
export async function dadosDaTarefaParaGravacao(pool, investidorId, tarefaId) {
  if (!tarefaId) return null
  const { rows: [t] } = await pool.query(
    `SELECT id, tarefa, categoria, inicio, data_limite, status FROM tarefas WHERE id = $1 AND origem_tipo = 'investidor' AND origem_id = $2`,
    [tarefaId, investidorId])
  if (!t || !TIPO_POR_CATEGORIA_INV[t.categoria]) throw new Error('A call escolhida não pertence a este investidor')
  const data = String(t.inicio || t.data_limite || '').slice(0, 10) || new Date().toISOString().slice(0, 10)
  return { tarefa_id: t.id, tipo: TIPO_POR_CATEGORIA_INV[t.categoria], data, titulo: t.tarefa }
}

// A call aconteceu (há gravação): a tarefa fica concluída.
export async function concluirTarefaDaGravacao(pool, tarefaId) {
  if (!tarefaId) return
  await pool.query(`UPDATE tarefas SET status = 'Concluída', updated_at = NOW() WHERE id = $1 AND status <> ALL($2)`, [tarefaId, FECHADA])
}

let _tabelaGarantida = false
export async function ensureInvestidorGravacoesTable(pool) {
  if (_tabelaGarantida) return
  await pool.query(`
    CREATE TABLE IF NOT EXISTS investidor_gravacoes (
      id TEXT PRIMARY KEY,
      investidor_id TEXT NOT NULL REFERENCES investidores(id) ON DELETE CASCADE,
      tipo_chamada TEXT NOT NULL DEFAULT 'cold_call',
      titulo TEXT,
      data_chamada TEXT,
      realizada_por TEXT,
      ficheiro_path TEXT,
      ficheiro_nome TEXT,
      duracao_seg INTEGER,
      estado TEXT NOT NULL DEFAULT 'pendente',
      erro TEXT,
      transcricao TEXT,
      analise JSONB,
      nota_sop SMALLINT,
      resultado TEXT,
      proximo_passo TEXT,
      temperatura TEXT,
      data_follow_up TEXT,
      notas TEXT,
      registo_fonte TEXT,
      registo_confirmado_em TEXT,
      tarefa_id TEXT,
      created_at TEXT DEFAULT (NOW()::TEXT),
      updated_at TEXT DEFAULT (NOW()::TEXT)
    );
    CREATE INDEX IF NOT EXISTS idx_inv_gravacoes_investidor ON investidor_gravacoes(investidor_id);
    CREATE INDEX IF NOT EXISTS idx_inv_gravacoes_estado ON investidor_gravacoes(estado);
    CREATE INDEX IF NOT EXISTS idx_inv_gravacoes_data ON investidor_gravacoes(data_chamada);
    ALTER TABLE investidor_gravacoes ADD COLUMN IF NOT EXISTS interacao_id TEXT;
    ALTER TABLE investidor_gravacoes ADD COLUMN IF NOT EXISTS repontuacao_estado TEXT;
    ALTER TABLE investidor_gravacoes ADD COLUMN IF NOT EXISTS repontuacao JSONB;
    CREATE TABLE IF NOT EXISTS investidor_chamadas_sinteses (
      id TEXT PRIMARY KEY,
      desde TEXT NOT NULL,
      ate TEXT NOT NULL,
      estado TEXT NOT NULL DEFAULT 'aguarda',
      sintese JSONB,
      erro TEXT,
      created_at TEXT DEFAULT (NOW()::TEXT),
      updated_at TEXT DEFAULT (NOW()::TEXT)
    );
  `)
  _tabelaGarantida = true
}

// O worker de transcrição usa as mesmas rotas /gravacoes/:id/* para as duas
// tabelas: o id (UUID) diz a qual pertence.
export async function tabelaDaGravacao(pool, id) {
  await ensureInvestidorGravacoesTable(pool)
  const { rows } = await pool.query('SELECT 1 FROM investidor_gravacoes WHERE id = $1', [id])
  return rows.length ? 'investidor_gravacoes' : 'consultor_gravacoes'
}

const escolhe = (v, lista) => (lista.includes(v) ? v : null)
const dataISO = (v) => (/^\d{4}-\d{2}-\d{2}/.test(String(v || '')) ? String(v).slice(0, 10) : null)

// Junta o payload novo com o registo actual (só as chaves presentes mudam).
export function sanitizeRegistoInvestidor(input = {}, current = {}) {
  const pick = (k) => (Object.prototype.hasOwnProperty.call(input, k) ? input[k] : current[k])
  return {
    resultado: escolhe(pick('resultado'), RESULTADOS_INV),
    proximo_passo: escolhe(pick('proximo_passo'), PROXIMOS_PASSOS_INV),
    temperatura: escolhe(pick('temperatura'), TEMPERATURAS_INV),
    data_follow_up: dataISO(pick('data_follow_up')),
    notas: String(pick('notas') ?? '').trim() || null,
  }
}

// Nota SOP (0-100): média dos passos avaliados.
export function notaSop(analise, tipo) {
  const passos = PASSOS_INV[tipo] || PASSOS_INV.cold_call
  // Notas a null (critério que não se aplica, ex.: critérios da via ativa numa via passiva) não contam.
  const notas = passos.map(p => analise?.passos?.[p.chave]?.nota).filter(n => n !== null && n !== undefined && n !== '').map(Number).filter(n => Number.isFinite(n))
  if (!notas.length) return null
  const soma = notas.reduce((s, n) => s + Math.max(0, Math.min(2, n)), 0)
  return Math.round(soma / (notas.length * 2) * 100)
}

function contextoInvestidor(inv) {
  if (!inv) return '(sem ficha)'
  const campos = [
    ['Nome', inv.nome], ['Status', inv.status], ['Tipo', inv.tipo_principal], ['Origem', inv.origem],
    ['Capital mín.', inv.capital_min], ['Capital máx.', inv.capital_max], ['Estratégia', inv.estrategia],
    ['ROI pretendido', inv.roi_pretendido], ['ROI anualizado pretendido', inv.roi_anualizado_pretendido],
    ['Experiência', inv.experiencia_imobiliario], ['Equipa de obras', inv.equipa_obras],
    ['Tipo de imóvel', inv.tipo_imovel_preferido], ['Classificação', inv.classificacao], ['Notas', inv.notas],
  ]
  return campos.filter(([, v]) => v != null && v !== '').map(([k, v]) => `${k}: ${v}`).join('\n') || '(ficha vazia)'
}

// opts.reuniao: o mesmo prompt para reuniões (presenciais ou videochamadas gravadas).
export function buildPrompt(tipo, investidor, opts = {}) {
  const passos = PASSOS_INV[tipo] || PASSOS_INV.cold_call
  const nomeTipo = opts.reuniao ? 'REUNIÃO (presencial ou videochamada gravada; avalia-a como cold call com discovery, ou pelo guião que de facto se aplicou)' : tipo === 'follow_up' ? 'RECONTACTO (Follow Up ou Aguardar Oportunidades)' : tipo === 'oportunidade' ? 'CHAMADA DE OPORTUNIDADE (2 a 5 min)' : tipo === 'close_call' ? 'CLOSE CALL (videochamada de 40 min com apresentação do negócio, SOP-2.4)' : 'COLD CALL COM DISCOVERY (primeiro contacto por telefone, 15 a 20 min)'
  const discovery = true // o scorecard sai em todos os contactos (classificação automática, 17/11/2026)
  const scAtual = (() => { try { const v = typeof investidor?.scorecard_discovery === 'string' ? JSON.parse(investidor.scorecard_discovery) : investidor?.scorecard_discovery; return v || {} } catch { return {} } })()
  const scAtualTxt = CRITERIOS_DISCOVERY.map(c => `- ${c.label}: ${scAtual?.[c.chave]?.nota ?? 'em branco'}${scAtual?.[c.chave]?.data ? ` (${scAtual[c.chave].data})` : ''}`).join('\n')
  const scorecardTxt = CRITERIOS_DISCOVERY.map(c => `- ${c.chave} (${c.label}): 0 = ${c.niveis[0]}; 1 = ${c.niveis[1]}; 2 = ${c.niveis[2]}`).join('\n')
  const scorecardJson = CRITERIOS_DISCOVERY.map(c => `    "${c.chave}": { "nota": 0-2 ou null, "evidencia": "frase exacta do investidor ou null", "minuto": "mm:ss ou null", "inferida": true|false }`).join(',\n')
  const passosTxt = passos.map((p, i) => `${i + 1}. ${p.chave} (${p.label}): ${p.guia}`).join('\n')
  const passosJson = passos.map(p => `    "${p.chave}": { "abordado": "sim" | "parcial" | "nao", "pergunta": "o que perguntámos ou dissemos neste tópico, por palavras tuas numa frase, ou null se não foi abordado", "resposta": "o que o investidor respondeu, por palavras tuas e com os dados concretos (valores, prazos, pessoas), ou null se não respondeu", "nota": 0-2 ou null, "evidencia": "citação curta da transcrição ou null", "comentario": "o que faltou e como fazer melhor, segundo o SOP 23, numa frase" }`).join(',\n')
  return `És um analista comercial sénior da Somnium Properties (investimento imobiliário em Coimbra, Gaia e Porto: via ativa por cessão da posição contratual, via passiva como associado num CAEP). Recebes a transcrição de uma ${nomeTipo} entre a nossa equipa (Alexandre Mendes ou João Abreu) e um potencial investidor. Avalia-a contra o SOP 23 v3.1 (Contacto e Qualificação de Investidores), para treinar a equipa e registar no CRM o que o investidor disse.

REGRAS DO SOP 23 v3.1
- Três momentos, um objetivo cada. Cold call com discovery: qualificar e perceber objetivo, dor e perfil, com sucesso = scorecard preenchido e próximo passo com dia e hora. Chamada de oportunidade: avisar do negócio sem números e marcar a Close Call na mesma chamada, no máximo a 48 horas. Close Call de 40 min por videochamada (SOP-2.4): pelo menos um decisor presente, apresentação do negócio e capital confirmado. Recontacto: perceber se o que faltava mudou, sempre com razão nova.
- O primeiro contacto é sempre por telefone. Mensagens escritas só confirmam uma hora já combinada.
- Nenhuma chamada termina sem o próximo passo marcado com dia e hora.
- Não se mostram oportunidades concretas nem se fala de números, retornos, margens ou divisão do lucro antes da Close Call; nunca "está salvaguardado", "é seguro" ou "não há risco"; nunca se envia o dossiê antes da reunião; nunca urgências inventadas.
- Nunca abrir com "tem 2 minutos?". Perguntas fechadas e por intervalos; nunca "quanto dinheiro tem".
- Intervalos de montante: até 25 mil, 25 a 50 mil, 50 a 200 mil, 200 a 300 mil, mais de 300 mil. Servem só para registo: NÃO há montante mínimo e um montante pequeno não é motivo de descarte.
- Perfis: passivo (só capital, CAEP), co-investidor (capital e acompanhar decisões) e ativo (compra e gere a obra, por cessão da posição). É o investidor que escolhe; o comercial só intervém se os sinais não baterem.
- Rentabilidade pretendida (todos os perfis): pergunta-se e regista-se, nunca se comenta nem se contrapõe.
- Recapitulação em voz alta antes do fecho; os dados críticos só contam se forem ditos nela.
- Não há teste de compromisso (abolido a 14/12/2026). O NDA da via ativa assina-se antes da Close Call. Decisor partilhado: o outro decisor na Close Call.
- Estados: teste cumprido => Aguardar Oportunidades; teste pendente => Follow Up a 3 dias com dia e hora; falta capital, decisor ou timing => Follow Up com data, motivo e ângulo (prazo por defeito pela classe: A 1 mês, B 3 meses, C e D 6 meses); "não" => Descartado com motivo. Parceria só com capital transferido.
- Sinais de adiar (4.3): capital dependente de uma venda sem data, "estou só a ver", recusa em trazer o outro decisor, recusa do teste. Não se descarta de vez: Follow Up com data, motivo e ângulo.
- Regra 70/30 em todas as chamadas: quem liga fala 30% do tempo ou menos.
- Objeções (secção 5): uma tentativa por objeção. Capital preso => "Até quando fica preso?" e o ramo capital preso (NDA já e ligar 30 dias antes). "Agora não posso" => resposta fixa com duas horas e desligar. "Quanto rende?" => depende de cada negócio, mostra-se na Close Call, e pergunta que retorno lhe faria sentido. "Mande por email" => mensagem só com a hora, negócios por videochamada. Outro decisor => marcar com os dois. "Quero controlar a obra" => perfil ativo. "Rende mais no banco" => "Comparado com quê? Quanto lhe rendeu no último ano?". "Vou pensar" => "É o montante, o prazo ou a confiança em nós?". Montante pequeno => interessa, não há mínimo. "É seguro?" => todo o investimento tem risco, mostra-se na apresentação.
- Próximos passos (valores do campo): "entrevista_marcada" = Close Call marcada (chamada de oportunidade) ou investidor passa a Aguardar Oportunidades com o teste cumprido; "follow_up_agendado" = Follow Up com data, dia e hora; "enviar_forms" = chamada remarcada ("agora não posso") com dia e hora; "sem_interesse" = Descartado com motivo; "nao_elegivel" = Descartado por outro motivo.

PASSOS A AVALIAR (0 = não feito, 1 = superficial, 2 = bem feito com detalhe concreto; null só se o passo não se aplica a esta conversa)
${passosTxt}

FICHA ACTUAL DO INVESTIDOR NO CRM
${contextoInvestidor(investidor)}

SCORECARD ACUMULADO DOS CONTACTOS ANTERIORES (classe actual: ${investidor?.classificacao || 'sem classe'})
${scAtualTxt}

Responde APENAS com um objecto JSON válido (sem texto antes ou depois, sem markdown), com esta estrutura exacta:
{
  "resumo": "2-3 frases sobre o que aconteceu",
  "sentimento": "positivo" | "neutro" | "negativo",
  "interesse_investidor": "alto" | "medio" | "baixo",
  "passos": {
${passosJson}
  },
  "conformidade": { "promessa_rentabilidade_garantida": true|false, "informacao_financeira_detalhada_cedo": true|false (oportunidades concretas, números ou retornos ditos antes da Close Call), "abriu_com_tem_2_minutos": true|false, "fala_mais_de_metade": true|false (quem liga falou mais de metade do tempo), "urgencia_inventada": true|false, "pediu_permissao_gravar": true|false, "decisor_apurado": true|false, "terminou_com_dia_e_hora": true|false, "interesse_confirmado": true|false|null (só na chamada de oportunidade: o investidor disse que está interessado no negócio; null nos outros tipos), "decisor_presente": true|false|null (só na Close Call: pelo menos um dos decisores do investidor esteve presente; null nos outros tipos), "percentagem_fala_quem_liga": 0-100 ou null, "comentario": "texto ou null" },
  "pontos_fortes": ["o que correu bem"],
  "pontos_fracos": ["onde falhámos face ao SOP 23"],
  "objeccoes": [{ "objeccao": "dúvida ou objecção do investidor, reescrita por ti numa frase clara (nunca copiada da transcrição; perguntas nossas não são objecções)", "resposta_dada": "como respondemos, resumido por ti numa frase clara", "eficaz": true|false, "sugestao": "resposta da secção 5 do SOP 23 adaptada" }],
  "melhorias_script": [{ "momento": "abertura | capital | objetivo | perfil | expectativa | recapitulacao | teste | objeccao | fecho | outro", "em_vez_de": "o que foi dito", "dizer": "frase concreta do guião do SOP 23 v3.1 (Anexo A) a usar da próxima vez" }],
  "dados_recolhidos": {
    "fonte": "referencia | rede | conteudo | formulario | evento | null",
    "experiencia": "nunca | 1-2 | 3+ | null",
    "intervalo_montante": "ate_25k | 25k_50k | 50k_200k | 200k_300k | mais_300k | null",
    "capital_disponivel": "sim | a partir de [data] | depende de [texto] | null",
    "decisor": "sozinho | partilhado com [quem] | null",
    "objetivo": "texto curto ou null",
    "motivo_real": "texto curto ou null",
    "urgencia": "nenhuma | alguma | gatilho: [texto] | null",
    "capital_hoje_rendimento": "onde está o capital e quanto rende, ou null",
    "desafio": "desafio principal, quantificado se possível, ou null",
    "perfil": "passivo | co_investidor | ativo | null",
    "sinais_coerentes": true | false | null,
    "criterios_compra": { "tipologia": "texto ou null", "zona": "texto ou null", "teto_compra_obra": numero ou null, "custo_obra_m2": numero ou null (valor medio de obra por m2 que o investidor usa nas contas dele), "margem_minima": "texto ou null", "prazo_decisao": "48h | semana | mais | null" } ou null,
    "expectativa": "rentabilidade pretendida (ROI do negócio) e, no passivo, divisão, nas palavras dele, ou null",
    "teste_compromisso": "nda_enviado | criterios_por_email | decisor_na_reuniao | recusou | nao_feito | null",
    "frases_investidor": ["duas a três frases literais do investidor, para a recapitulação na Close Call"],
    "o_que_falta": "o que falta para avançar (para o recontacto), ou null",
    "tipo_investidor": "Ativo" | "Passivo" | null, "capital_min": numero ou null, "capital_max": numero ou null, "capital_disponivel_quando": "texto ou null", "estrategia": "texto ou null", "tipo_imovel": "texto ou null", "equipa_obras": "texto ou null",
    "dados_em_falta": ["campos do SOP 23 (secção 4.5 e Anexo B) que ficaram por recolher"]
  },
${discovery ? `  "scorecard_discovery": {\n${scorecardJson}\n  },\n` : ''}  "proximo_passo": "acção recomendada concreta, com data, segundo o SOP 23",
  "sugestao_resultado": "atendeu" | "nao_atendeu" | "recusou" | "numero_errado" | null,
  "sugestao_proximo_passo": "entrevista_marcada" | "follow_up_agendado" | "enviar_forms" | "sem_interesse" | "nao_elegivel" | null,
  "sugestao_temperatura": "quente" | "intermedio" | "frio" | null,
  "sugestao_data_follow_up": "YYYY-MM-DD ou null",
  "sugestao_justificacao": "1-2 frases a justificar as sugestões com o SOP 23 v3.1 (3.11, 3.12, 4.1 ou 4.3)"
}

SCORECARD DE QUALIFICAÇÃO (SOP 23 v3.1, 4.4), em qualquer tipo de contacto: dá uma nota de 0 a 2 por critério quando ESTA conversa traz prova (frase do investidor e minuto), com "inferida": false. Quando não há frase explícita mas há sinais indiretos claros (ex.: "vamos escriturar" mostra que decide; "o dinheiro sai do depósito em março" mostra capital disponível com data; falar de reforma mostra objetivo com gatilho), dá a nota com "inferida": true e cita a frase de onde a deduzes: fica como sugestão para revisão humana. Só usa null quando a conversa não toca no critério de todo; a app mantém a nota do contacto anterior. Se o investidor disse algo que muda uma nota anterior (ex.: o capital deixou de estar disponível), dá a nota nova. Nunca adivinhes.\n${scorecardTxt}\nA Expectativa vale 1 enquanto a gama interna não estiver definida: dá sempre 1. O Compromisso só é 2 com o teste cumprido (NDA assinado ou critérios confirmados por email). A app junta estas notas às dos contactos anteriores e, com os 6 critérios, define a classe automaticamente (11-12 A, 9-10 B, 7-8 C, 0-6 D).\n\nEscreve em português de Portugal, directo e profissional. Não inventes: se algo não aparece na transcrição, usa null.

A transcrição é automática e tem erros (palavras trocadas, frases cortadas, nomes e locais deturpados). Os textos que escreves (resumo, objecções, respostas, próximo passo) aparecem na ficha do investidor e têm de se perceber sem ouvir a call: escreve-os sempre por palavras tuas, em frases completas e com sentido. Nunca copies frases soltas da transcrição para esses campos. Se uma passagem é ininteligível, omite-a. Se um nome, local ou data não é claro, não o reproduzas deturpado: escreve "(não claro na gravação)". Confirma que as datas que escreves são futuras quando falam de recontactos ou disponibilidade de capital (hoje é ${new Date().toISOString().slice(0, 10)}).`
}

// Quem fala: a transcrição do Whisper não separa vozes. O Claude marca cada
// linha (S = Somnium, I = investidor) no mesmo pedido da análise, com uma letra
// por linha para gastar poucos tokens; a app monta o diálogo.
const INSTRUCAO_FALANTES = 'Em "falantes" escreve uma letra por cada linha numerada da transcrição, pela ordem e sem separadores: S = equipa Somnium (quem liga), I = investidor, ? = incerto. Ex.: para 5 linhas "SISSI".'
const linhasCompactas = (t) => String(compactarTranscricao(t || '') || '').split('\n').filter(Boolean)
export function numerarLinhas(t) {
  return linhasCompactas(t).map((l, i) => `${i + 1}| ${l}`).join('\n')
}
export function transcricaoComFalantes(t, falantes) {
  const letras = String(falantes || '').replace(/[^SI?]/gi, '').toUpperCase()
  const linhas = linhasCompactas(t)
  if (!letras || !linhas.length) return null
  const nome = { S: 'Somnium', I: 'Investidor' }
  return linhas.map((l, i) => `${nome[letras[i]] || '?'}: ${l}`).join('\n')
}

// Extrai o primeiro objecto JSON equilibrado: a IA por vezes escreve texto
// ou um segundo bloco depois do JSON, o que partia o regex guloso.
function parseJson(texto) {
  const t = String(texto || '')
  try { return JSON.parse(t) } catch { /* segue */ }
  for (let ini = t.indexOf('{'); ini !== -1; ini = t.indexOf('{', ini + 1)) {
    let prof = 0, str = false, esc = false
    for (let i = ini; i < t.length; i++) {
      const ch = t[i]
      if (str) { if (esc) esc = false; else if (ch === '\\') esc = true; else if (ch === '"') str = false; continue }
      if (ch === '"') str = true
      else if (ch === '{') prof++
      else if (ch === '}' && --prof === 0) {
        try { return JSON.parse(t.slice(ini, i + 1)) } catch { break }
      }
    }
  }
  const m = t.match(/\{[\s\S]*\}/)
  return JSON.parse(m?.[0] || t || '{}')
}

// A IA corre no Mac (Claude Code, plano Claude): o worker pede o prompt, corre-o
// e devolve o texto. Sem resposta devolve { pedido }; com resposta grava.
export const MODELO_IA_INV = 'sonnet'
const agora = () => new Date().toISOString()
const limiteObsoleto = () => new Date(Date.now() - 30 * 60_000).toISOString()

// Põe a chamada em fila para a análise no Mac (também usado para analisar de novo).
export async function pedirAnaliseInvestidor(pool, id) {
  const { rows: [g] } = await pool.query(
    `UPDATE investidor_gravacoes SET estado = 'aguarda_analise', erro = NULL, updated_at = $2
     WHERE id = $1 AND COALESCE(btrim(transcricao), '') <> '' RETURNING *`, [id, agora()])
  if (!g) throw new Error('Gravacao nao encontrada ou sem transcricao')
  return g
}

// Worker: chamadas à espera da análise (ou presas em a_analisar há >30 min).
export async function investidorGravacoesPorAnalisar(pool) {
  await ensureInvestidorGravacoesTable(pool)
  const { rows } = await pool.query(
    `SELECT id, tipo_chamada FROM investidor_gravacoes
      WHERE COALESCE(btrim(transcricao), '') <> ''
        AND (estado = 'aguarda_analise' OR (estado = 'a_analisar' AND updated_at < $1)
          OR repontuacao_estado = 'aguarda' OR (repontuacao_estado = 'a_correr' AND updated_at < $1))
      ORDER BY created_at ASC LIMIT 5`, [limiteObsoleto()])
  return rows
}

export async function passoAnaliseInvestidor(pool, id, resposta) {
  const { rows: [g] } = await pool.query('SELECT * FROM investidor_gravacoes WHERE id = $1', [id])
  if (!g) throw new Error('Gravacao nao encontrada')
  if (!g.transcricao?.trim()) throw new Error('Sem transcricao para analisar')
  if (emRepontuacao(g)) return passoRepontuacao(pool, g, resposta)
  if (resposta == null) {
    // Reserva atómica: com dois Macs a correr o worker, só um fica com a chamada.
    const { rowCount } = await pool.query(
      `UPDATE investidor_gravacoes SET estado = 'a_analisar', updated_at = $2
        WHERE id = $1 AND (estado = 'aguarda_analise' OR (estado = 'a_analisar' AND updated_at < $3))`, [id, agora(), limiteObsoleto()])
    if (!rowCount) return { ocupado: true }
    const { rows: [inv] } = await pool.query('SELECT * FROM investidores WHERE id = $1', [g.investidor_id])
    // Poupança de tokens: análise SOP 23 e extração para a ficha no MESMO pedido,
    // com a transcrição (compactada) enviada uma só vez.
    const ficha = await instrucoesExtracaoGravacao(pool, g).catch(() => null)
    const prompt = ficha
      ? `PARTE 1: ANÁLISE SOP 23\n${buildPrompt(g.tipo_chamada, inv)}\n\nPARTE 2: DADOS PARA A FICHA\n${ficha}\n\n` +
        `FORMATO FINAL (substitui os formatos acima): responde APENAS com um JSON {"analise": <JSON da parte 1>, "ficha": <JSON da parte 2>, "falantes": "<string>"}\n${INSTRUCAO_FALANTES}\n\n--- TRANSCRICAO (linhas numeradas) ---\n${numerarLinhas(g.transcricao)}`
      : `${buildPrompt(g.tipo_chamada, inv)}\nAcrescenta ao JSON a chave "falantes".\n${INSTRUCAO_FALANTES}\n\n--- TRANSCRICAO (linhas numeradas) ---\n${numerarLinhas(g.transcricao)}`
    return { pedido: { passo: 'analise', modelo: MODELO_IA_INV, prompt } }
  }
  const bruto = parseJson(resposta)
  const combinado = bruto && typeof bruto.analise === 'object' && bruto.analise !== null
  const analise = combinado ? bruto.analise : bruto
  const dialogo = transcricaoComFalantes(g.transcricao, bruto?.falantes ?? analise?.falantes)
  if (analise && typeof analise === 'object') { delete analise.falantes; if (dialogo) analise.transcricao_falantes = dialogo }
  const { rows: [final] } = await pool.query(
    `UPDATE investidor_gravacoes SET analise = $2, nota_sop = $3, estado = 'analisado', erro = NULL, updated_at = $4 WHERE id = $1 RETURNING *`,
    [id, JSON.stringify(analise), notaSop(analise, g.tipo_chamada), agora()],
  )
  // Registo automático da call + extração para a ficha (autopreenchimento).
  await aposAnaliseGravacao(pool, id, { extracao: combinado ? bruto.ficha : null })
  return { concluido: true, gravacao: final }
}

// Em erro repõe 'transcrito' para se poder tentar de novo. Limite do plano
// Claude não é falha: volta à fila e é retomada quando o limite repõe.
export async function falhaAnaliseInvestidor(pool, id, erro) {
  const { rows: [g] } = await pool.query('SELECT estado, repontuacao_estado FROM investidor_gravacoes WHERE id = $1', [id])
  if (emRepontuacao(g)) {
    const limite = RE_LIMITE_PLANO.test(String(erro || ''))
    await pool.query(`UPDATE investidor_gravacoes SET repontuacao_estado = $2, erro = $3, updated_at = $4 WHERE id = $1`,
      [id, limite ? 'aguarda' : 'erro', `Repontuação v3.1${limite ? ' adiada (limite do plano)' : ''}: ${String(erro || 'falhou').slice(0, 300)}`, agora()])
    return
  }
  if (RE_LIMITE_PLANO.test(String(erro || ''))) {
    await pool.query(`UPDATE investidor_gravacoes SET estado = 'aguarda_analise', erro = $2, updated_at = $3 WHERE id = $1`,
      [id, `Adiado (limite do plano): ${String(erro).slice(0, 300)}`, agora()])
    return
  }
  await pool.query(`UPDATE investidor_gravacoes SET estado = 'transcrito', erro = $2, updated_at = $3 WHERE id = $1`,
    [id, `Analise: ${String(erro || 'falhou').slice(0, 480)}`, agora()])
}

// ── Repontuação com o scorecard do SOP 23 v3.1 (decisão de 10/12/2026) ──
// Pedido leve, só o scorecard: as notas ficam como sugestões "por confirmar"
// no separador Avaliação do investidor (botão "Usar") e a classe atual só muda
// quando alguém grava o scorecard. Não mexe na análise nem no registo da call.
export const emRepontuacao = (g) => ['aguarda', 'a_correr'].includes(g?.repontuacao_estado) && !['aguarda_analise', 'a_analisar'].includes(g?.estado)

function promptRepontuacao(g, inv) {
  const criterios = CRITERIOS_DISCOVERY.map(c => `- ${c.chave} (${c.label}): 0 = ${c.niveis[0]}; 1 = ${c.niveis[1]}; 2 = ${c.niveis[2]}`).join('\n')
  const json = CRITERIOS_DISCOVERY.map(c => `  "${c.chave}": { "nota": 0-2 ou null, "evidencia": "frase do investidor, por palavras tuas, ou null", "minuto": "mm:ss ou null" }`).join(',\n')
  return `Pontua o investidor ${inv?.nome || ''} com o scorecard de qualificação do SOP 23 v3.1 (secção 4.4) da Somnium Properties, a partir desta chamada gravada (feita com uma versão anterior do SOP). Não avalias quem ligou: só o que o investidor revelou.

CRITÉRIOS (0 a 2):
${criterios}

REGRAS:
- Dá nota só quando a conversa traz prova. Sem prova, "nota": null (é o que se pergunta no próximo recontacto).
- Capital: "disponível hoje" = 2; disponível numa data concreta = 1; depende de algo sem data = 0. Não há montante mínimo.
- Objetivo e urgência: objetivo concreto com um gatilho (reforma, venda de empresa, herança, capital parado com data) = 2; concreto sem gatilho = 1; vago = 0.
- Perfil coerente: passivo (só capital), co-investidor (capital e acompanhar decisões) ou ativo (compra e gere a obra). 2 se o perfil escolhido bate com os sinais (tempo, experiência em obra, vontade de controlo, dor principal); 1 se escolheu mas os sinais não batem; 0 se indefinido.
- Rentabilidade pretendida (ROI do negócio, não anualizado; a nossa é 20%): até 20% = 2; mais de 20% até 30% = 1; mais de 30% = 0. Sem valor dito (por apurar), nota null. Igual para ativo e passivo. A divisão do lucro não pontua.
- Decisor: decide sozinho = 2; decisão partilhada com alguém que pode vir à Close Call = 1; quem decide está ausente e sem acesso = 0.
- A experiência deixou de pontuar.

Responde APENAS com JSON:
{
${json}
}

--- TRANSCRICAO (linhas numeradas) ---
${numerarLinhas(g.transcricao)}`
}

async function passoRepontuacao(pool, g, resposta) {
  if (resposta == null) {
    const { rowCount } = await pool.query(
      `UPDATE investidor_gravacoes SET repontuacao_estado = 'a_correr', updated_at = $2
        WHERE id = $1 AND (repontuacao_estado = 'aguarda' OR (repontuacao_estado = 'a_correr' AND updated_at < $3))`, [g.id, agora(), limiteObsoleto()])
    if (!rowCount) return { ocupado: true }
    const { rows: [inv] } = await pool.query('SELECT id, nome, nda_assinado FROM investidores WHERE id = $1', [g.investidor_id])
    return { pedido: { passo: 'repontuacao', modelo: MODELO_IA_INV, prompt: promptRepontuacao(g, inv) } }
  }
  const r = parseJson(resposta) || {}
  const dataCall = String(g.data_chamada || g.created_at || '').slice(0, 10) || null
  const notas = {}
  for (const c of CRITERIOS_DISCOVERY) {
    const s = r[c.chave]
    const n = Number(s?.nota)
    if (s && s.nota !== null && Number.isInteger(n) && n >= 0 && n <= 2) notas[c.chave] = { nota: n, evidencia: s.evidencia || null, minuto: s.minuto || null }
  }
  await pool.query(`DELETE FROM investidor_campos_ia WHERE origem_tipo = 'gravacao' AND origem_id = $1 AND campo LIKE 'scorecard_discovery.%' AND estado = 'pendente'`, [g.id])
  for (const [chave, s] of Object.entries(notas)) {
    await pool.query(
      `INSERT INTO investidor_campos_ia (id, investidor_id, campo, valor, valor_anterior, confianca, evidencia, minuto, origem_tipo, origem_id, origem_data, modo, estado, motivo, created_at)
       VALUES ($1,$2,$3,$4,'null','media',$5,$6,'gravacao',$7,$8,'auto','pendente','repontuacao_v3.1',$9)`,
      [crypto.randomUUID(), g.investidor_id, `scorecard_discovery.${chave}`, JSON.stringify({ nota: s.nota }), s.evidencia, s.minuto, g.id, dataCall, agora()])
  }
  const { rows: [final] } = await pool.query(
    `UPDATE investidor_gravacoes SET repontuacao_estado = 'feito', repontuacao = $2, updated_at = $3 WHERE id = $1 RETURNING id`,
    [g.id, JSON.stringify({ versao: '3.1', notas, em: agora() }), agora()])
  return { concluido: true, gravacao: final }
}

const media = (arr) => (arr.length ? Math.round(arr.reduce((s, n) => s + n, 0) / arr.length * 10) / 10 : null)
const pct = (a, b) => (b ? Math.round(a / b * 1000) / 10 : null)

function inicioSemana(d) {
  const dt = new Date(String(d).slice(0, 10) + 'T00:00:00Z')
  if (Number.isNaN(dt.getTime())) return null
  const dia = (dt.getUTCDay() + 6) % 7 // segunda = 0
  dt.setUTCDate(dt.getUTCDate() - dia)
  return dt.toISOString().slice(0, 10)
}

// Agregado do período: nota por passo (onde falhamos), conversão, conformidade,
// evolução semanal e objecções. O registo manual prevalece; sem ele usa-se a
// sugestão da IA (contado à parte em `sem_registo_manual`).
export async function relatorioChamadasInvestidores(pool, { desde, ate }) {
  await ensureInvestidorGravacoesTable(pool)
  const { rows } = await pool.query(
    `SELECT g.*, i.nome AS investidor_nome, i.status AS investidor_status
     FROM investidor_gravacoes g LEFT JOIN investidores i ON i.id = g.investidor_id
     WHERE substr(g.data_chamada, 1, 10) BETWEEN $1 AND $2
     ORDER BY g.data_chamada DESC, g.created_at DESC`,
    [desde, ate],
  )
  // Chamadas registadas na ficha sem áudio (ainda): "Sem sucesso" conta como não
  // atendida, "Feito" como atendida (o áudio entra na importação semanal). Saem
  // quando já houver gravação do mesmo dia.
  const { rows: semAudio } = await pool.query(
    `SELECT x.id, x.data_hora, x.investidor_id, x.finalidade, x.notas, x.resultado AS resultado_ficha, i.nome AS investidor_nome, i.status AS investidor_status
     FROM investidor_interacoes x LEFT JOIN investidores i ON i.id = x.investidor_id
     WHERE x.canal = 'Chamada' AND x.resultado IN ('Sem sucesso', 'Feito')
       AND substr(x.data_hora, 1, 10) BETWEEN $1 AND $2
       AND NOT EXISTS (SELECT 1 FROM investidor_gravacoes g WHERE g.investidor_id = x.investidor_id
                       AND substr(g.data_chamada, 1, 10) = substr(x.data_hora, 1, 10))`,
    [desde, ate],
  )
  for (const x of semAudio) {
    rows.push({
      id: `int-${x.id}`, data_chamada: String(x.data_hora).slice(0, 10), investidor_id: x.investidor_id,
      investidor_nome: x.investidor_nome, investidor_status: x.investidor_status,
      tipo_chamada: TIPOS_CHAMADA_INV.includes(x.finalidade) ? x.finalidade : 'follow_up', estado: 'sem_audio',
      resultado: x.resultado_ficha === 'Feito' ? 'atendeu' : 'nao_atendeu', proximo_passo: null, nota_sop: null, analise: null, transcricao: null, sem_audio: true,
    })
  }
  rows.sort((a, b) => String(b.data_chamada).localeCompare(String(a.data_chamada)))
  const efectivo = (g, campo) => g[campo] ?? g.analise?.[`sugestao_${campo}`] ?? null
  const analisadas = rows.filter(g => g.analise && g.nota_sop != null)

  const passos = {}
  for (const tipo of TIPOS_CHAMADA_INV) {
    const doTipo = analisadas.filter(g => g.tipo_chamada === tipo)
    passos[tipo] = PASSOS_INV[tipo].map(p => {
      const notas = doTipo.map(g => Number(g.analise?.passos?.[p.chave]?.nota)).filter(n => Number.isFinite(n))
      return { chave: p.chave, label: p.label, media: media(notas), pct: notas.length ? Math.round(media(notas) / 2 * 100) : null, n: notas.length }
    })
  }

  const cold = rows.filter(g => g.tipo_chamada === 'cold_call')
  const follow = rows.filter(g => g.tipo_chamada === 'follow_up')
  const atendeu = (g) => efectivo(g, 'resultado') === 'atendeu' || (efectivo(g, 'resultado') == null && g.transcricao)
  const coldAtendidas = cold.filter(atendeu)
  const followAtendidas = follow.filter(atendeu)
  const entrevista = (g) => efectivo(g, 'proximo_passo') === 'entrevista_marcada'

  const semanas = {}
  for (const g of analisadas) {
    const s = inicioSemana(g.data_chamada)
    if (!s) continue
    ;(semanas[s] ||= []).push(g.nota_sop)
  }

  const objeccoes = []
  for (const g of analisadas) {
    for (const o of (Array.isArray(g.analise?.objeccoes) ? g.analise.objeccoes : [])) {
      if (o?.objeccao) objeccoes.push({ objeccao: o.objeccao, eficaz: !!o.eficaz, sugestao: o.sugestao || null, investidor: g.investidor_nome, data: g.data_chamada })
    }
  }

  const temperatura = { quente: 0, intermedio: 0, frio: 0 }
  for (const g of rows) { const t = efectivo(g, 'temperatura'); if (t in temperatura) temperatura[t]++ }

  return {
    periodo: { desde, ate },
    totais: {
      chamadas: rows.length,
      cold_call: cold.length,
      follow_up: follow.length,
      analisadas: analisadas.length,
      por_processar: rows.filter(g => ['pendente', 'a_transcrever', 'transcrito', 'aguarda_analise', 'a_analisar'].includes(g.estado)).length,
      sem_registo_manual: rows.filter(g => !g.resultado && !g.proximo_passo).length,
      nao_atendidas: rows.filter(g => efectivo(g, 'resultado') === 'nao_atendeu').length,
      sem_audio: semAudio.length,
    },
    nota_media: {
      global: media(analisadas.map(g => g.nota_sop)),
      cold_call: media(analisadas.filter(g => g.tipo_chamada === 'cold_call').map(g => g.nota_sop)),
      follow_up: media(analisadas.filter(g => g.tipo_chamada === 'follow_up').map(g => g.nota_sop)),
    },
    passos,
    conversao: {
      taxa_contacto: pct(coldAtendidas.length + followAtendidas.length, rows.length),
      cold_atendidas: coldAtendidas.length,
      cold_entrevista: coldAtendidas.filter(entrevista).length,
      taxa_cold_entrevista: pct(coldAtendidas.filter(entrevista).length, coldAtendidas.length),
      follow_atendidas: followAtendidas.length,
      follow_entrevista: followAtendidas.filter(entrevista).length,
      taxa_follow_entrevista: pct(followAtendidas.filter(entrevista).length, followAtendidas.length),
      sem_interesse: rows.filter(g => ['sem_interesse', 'nao_elegivel'].includes(efectivo(g, 'proximo_passo'))).length,
      follow_up_sem_data: rows.filter(g => efectivo(g, 'proximo_passo') === 'follow_up_agendado' && !efectivo(g, 'data_follow_up')).length,
    },
    conformidade: {
      promessas_rentabilidade: analisadas.filter(g => g.analise?.conformidade?.promessa_rentabilidade_garantida === true).length,
      info_financeira_cedo: analisadas.filter(g => g.analise?.conformidade?.informacao_financeira_detalhada_cedo === true).length,
    },
    temperatura,
    evolucao: Object.entries(semanas).sort(([a], [b]) => a.localeCompare(b)).map(([semana, notas]) => ({ semana, nota_media: media(notas), n: notas.length })),
    objeccoes: objeccoes.slice(0, 60),
    chamadas: rows.map(g => ({
      id: g.id, data_chamada: g.data_chamada, investidor_id: g.investidor_id, investidor_nome: g.investidor_nome,
      tipo_chamada: g.tipo_chamada, realizada_por: g.realizada_por, estado: g.estado, nota_sop: g.nota_sop,
      resultado: efectivo(g, 'resultado'), proximo_passo: efectivo(g, 'proximo_passo'), temperatura: efectivo(g, 'temperatura'),
      registo_manual: !!(g.resultado || g.proximo_passo), sem_audio: !!g.sem_audio, resumo: g.analise?.resumo || null,
    })),
  }
}

// Leitura de conjunto pelo Claude: o que mudar no script e nos follow-ups.
// Fica guardada por período (id = desde_ate); o PDF usa a última gerada.
const idSintese = ({ desde, ate }) => `${desde}_${ate}`

export async function lerSinteseInvestidores(pool, periodo) {
  await ensureInvestidorGravacoesTable(pool)
  const { rows: [s] } = await pool.query('SELECT * FROM investidor_chamadas_sinteses WHERE id = $1', [idSintese(periodo)])
  return s || null
}

export async function pedirSinteseInvestidores(pool, periodo) {
  const rel = await relatorioChamadasInvestidores(pool, periodo)
  if (!rel.totais.analisadas) throw new Error('Sem chamadas analisadas no periodo')
  const { rows: [s] } = await pool.query(
    `INSERT INTO investidor_chamadas_sinteses (id, desde, ate, estado, updated_at) VALUES ($1, $2, $3, 'aguarda', $4)
     ON CONFLICT (id) DO UPDATE SET estado = 'aguarda', erro = NULL, updated_at = $4 RETURNING *`,
    [idSintese(periodo), periodo.desde, periodo.ate, agora()])
  return s
}

// Worker: sínteses pedidas (ou presas em a_gerar há >30 min).
export async function sintesesInvestidoresPorGerar(pool) {
  await ensureInvestidorGravacoesTable(pool)
  const { rows } = await pool.query(
    `SELECT id, desde, ate FROM investidor_chamadas_sinteses
      WHERE estado = 'aguarda' OR (estado = 'a_gerar' AND updated_at < $1) ORDER BY updated_at ASC LIMIT 3`, [limiteObsoleto()])
  return rows
}

export async function passoSinteseInvestidores(pool, id, resposta) {
  const { rows: [s] } = await pool.query('SELECT * FROM investidor_chamadas_sinteses WHERE id = $1', [id])
  if (!s) throw new Error('Sintese nao encontrada')
  if (resposta != null) {
    const { rows: [final] } = await pool.query(
      `UPDATE investidor_chamadas_sinteses SET sintese = $2, estado = 'concluida', erro = NULL, updated_at = $3 WHERE id = $1 RETURNING *`,
      [id, JSON.stringify(parseJson(resposta)), agora()])
    return { concluido: true, sintese: final }
  }
  const periodo = { desde: s.desde, ate: s.ate }
  const rel = await relatorioChamadasInvestidores(pool, periodo)
  if (!rel.totais.analisadas) throw new Error('Sem chamadas analisadas no periodo')
  const { rows } = await pool.query(
    `SELECT tipo_chamada, data_chamada, nota_sop, analise FROM investidor_gravacoes
     WHERE analise IS NOT NULL AND substr(data_chamada, 1, 10) BETWEEN $1 AND $2
     ORDER BY data_chamada DESC LIMIT 40`,
    [periodo.desde, periodo.ate],
  )
  const chamadas = rows.map(g => ({
    tipo: g.tipo_chamada, data: String(g.data_chamada).slice(0, 10), nota: g.nota_sop,
    resumo: g.analise?.resumo, pontos_fracos: g.analise?.pontos_fracos, objeccoes: g.analise?.objeccoes,
    melhorias_script: g.analise?.melhorias_script, dados_em_falta: g.analise?.dados_recolhidos?.dados_em_falta,
  }))
  const estat = { totais: rel.totais, nota_media: rel.nota_media, passos: rel.passos, conversao: rel.conversao, conformidade: rel.conformidade, temperatura: rel.temperatura }
  // Reserva atómica (dois Macs): só um gera a síntese.
  const { rowCount } = await pool.query(
    `UPDATE investidor_chamadas_sinteses SET estado = 'a_gerar', updated_at = $2
      WHERE id = $1 AND (estado = 'aguarda' OR (estado = 'a_gerar' AND updated_at < $3))`, [id, agora(), limiteObsoleto()])
  if (!rowCount) return { ocupado: true }
  return { pedido: { passo: 'sintese', modelo: MODELO_IA_INV, prompt: `És o director comercial da Somnium Properties. Analisa o conjunto das chamadas a investidores (cold calls com discovery, recontactos e chamadas de oportunidade) do período ${periodo.desde} a ${periodo.ate}, avaliadas contra o SOP 23 v3.1 (Contacto e Qualificação de Investidores), e diz o que a equipa deve mudar para pôr mais investidores em Aguardar Oportunidades com o teste de compromisso cumprido e marcar mais Close Calls. Usa os KPIs da secção 7 do SOP 23 v3.1. Execução: % de chamadas atendidas e tentativas por contacto; % com fala de quem liga a 30% ou menos (subir todas as semanas); % com permissão de gravação (100%); % com decisor apurado (100%); chamadas com números, retornos ou dossiê antes da Close Call (0); % que terminam com dia e hora (100%); nota média de execução (subir todas as semanas); tempo até à primeira chamada (formulário no próprio dia, referências até 3 dias úteis); registo no próprio dia (100%). Resultado: discoveries feitas (blocos 1 a 6 cumpridos), entradas em Aguardar Oportunidades, chamadas de oportunidade e Close Calls marcadas, distribuição por perfil e classe. "entrevista_marcada" nas estatísticas significa Close Call marcada ou entrada em Aguardar Oportunidades.

ESTATÍSTICAS DO PERÍODO
${JSON.stringify(estat)}

ANÁLISES DAS CHAMADAS
${JSON.stringify(chamadas)}

Responde APENAS com JSON válido, sem markdown:
{
  "diagnostico": "3-5 frases: onde estamos a falhar e porquê, com base nos números",
  "prioridades": [{ "titulo": "mudança concreta", "porque": "evidência nos dados", "accao": "o que fazer já na próxima chamada" }],
  "objeccoes_frequentes": [{ "objeccao": "objecção agrupada", "frequencia": numero, "melhor_resposta": "resposta recomendada, conforme a secção 5 do SOP 23" }],
  "script_cold_call": { "abertura": "abertura de 20 segundos a usar (3.6)", "qualificacao": ["perguntas dos blocos 1 a 3, fechadas e por intervalos, pela ordem"], "fecho": "recapitulação, nota de 0 a 10 e próximo passo com dia e hora" },
  "follow_up": ["recomendações para a cadência D+3/D+7/D+12/D+15 e para os recontactos (o que faltava, razão nova, ramo capital preso)"],
  "discovery": ["recomendações para os blocos da cold call com discovery e para as chamadas de oportunidade (regra 70/30, recapitulação, próximo passo com dia e hora, Close Call marcada na mesma chamada)"]
}
No máximo 5 prioridades e 6 objecções. Português de Portugal, directo. Sem promessas de rentabilidade, sem números de retorno e sem urgências inventadas nos textos sugeridos.` } }
}

export async function falhaSinteseInvestidores(pool, id, erro) {
  await pool.query(`UPDATE investidor_chamadas_sinteses SET estado = 'erro', erro = $2, updated_at = $3 WHERE id = $1`,
    [id, String(erro || 'Falha a gerar a sintese').slice(0, 500), agora()])
}
