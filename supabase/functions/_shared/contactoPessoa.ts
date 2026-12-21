// @ts-nocheck
/**
 * Contacto único por pessoa (bloco "Próximos passos" das fichas de consultor e
 * de investidor, e a linha correspondente na ficha do imóvel).
 *
 * A lead é a pessoa; o imóvel é o assunto. Regras:
 *   - cada pessoa tem, no máximo, um próximo contacto por fazer: é uma tarefa
 *     da agenda (origem_tipo = 'consultor' | 'investidor', origem_campo =
 *     'proximo_contacto'), com os assuntos em contacto_assuntos;
 *   - um imóvel que precisa de follow-up entra como assunto nesse contacto, em
 *     vez de ganhar uma chamada própria;
 *   - o contacto feito (ou tentado sem sucesso) fica nas tabelas de interações
 *     que já existiam, e os assuntos tratados passam para essa linha.
 *
 * Port 1:1 de src/db/contactoPessoa.js (manter em sync): recebe o pool como
 * primeiro argumento, tal como lá. Só difere no randomUUID e no tipo das
 * opções de agendarContactoPessoa e anotarPessoa.
 */
const randomUUID = () => crypto.randomUUID()

const CAMPO = 'proximo_contacto'
const ABERTA = "status NOT IN ('Concluída', 'Concluida', 'Não compareceu') AND COALESCE(arquivada, false) = false"
// Contacto marcado (proximo_contacto): por fazer até se registar o resultado.
// Concluir a tarefa na Agenda não o fecha; registar (Feito ou Sem sucesso) tira-a
// de proximo_contacto.
const PENDENTE = "COALESCE(arquivada, false) = false"
export const CANAIS_CONTACTO = ['Chamada', 'WhatsApp', 'Email', 'Reunião']
export const RESULTADOS_CONTACTO = ['Feito', 'Sem sucesso']

// Tipo do contacto: decide a categoria e o título da tarefa na Agenda.
export const TIPOS_CONTACTO = { cold_call: 'Cold Call', discovery_call: 'Discovery Call', follow_up: 'Follow-up', oportunidade: 'Chamada de Oportunidade', close_call: 'Close Call' }
// Só os investidores têm Chamada de Oportunidade e Close Call (SOP-3.3, 16/12/2026).
const tipoValido = (cfg, t) => !!TIPOS_CONTACTO[t] && !!cfg?.categorias?.[t]
// Quem tem finalidade (Discovery / Follow Up) no contacto feito.
const COM_FINALIDADE = ['consultor', 'investidor']

// espelho: campo de data da pessoa que as listas e os dashboards já leem.
// fasesFollowUp: só nessas fases o contacto se chama "Follow-up".
// tipoPorFase: tipo sugerido ao marcar o contacto (sem fase listada: follow-up).
const PESSOAS = {
  consultor: {
    tabela: 'consultores', interacoes: 'consultor_interacoes', fk: 'consultor_id', origem: 'consultor_interacao',
    espelho: 'data_proximo_follow_up', fase: 'estatuto', fasesFollowUp: ['Follow Up'],
    tipoPorFase: { 'Cold Call': 'cold_call', 'Discovery Call': 'discovery_call' },
    categorias: { cold_call: 'Cold Call a Consultores', discovery_call: 'Discovery Call a Consultores', follow_up: 'Follow-up de Consultores' },
  },
  investidor: {
    tabela: 'investidores', interacoes: 'investidor_interacoes', fk: 'investidor_id', origem: 'investidor_interacao',
    espelho: 'data_proxima_acao', fase: 'status', fasesFollowUp: ['Follow Up'],
    tipoPorFase: { 'Por contactar': 'discovery_call' },
    categorias: { cold_call: 'Cold Call a Investidores', discovery_call: 'Cold Call a Investidores', follow_up: 'Follow-up de Investidores',
      oportunidade: 'Chamada de Oportunidade a Investidores', close_call: 'Apresentação de Negócio a Investidores' },
  },
  parceiro: {
    tabela: 'parceiros', interacoes: 'parceiro_interacoes', fk: 'parceiro_id', origem: 'parceiro_interacao',
    espelho: 'data_proximo_contacto', fase: 'estado', fasesFollowUp: ['Parceiro ativo'],
    tipoPorFase: { 'Por contactar': 'cold_call', 'Em avaliação': 'discovery_call' },
    categorias: { cold_call: 'Cold Call a Parceiros', discovery_call: 'Discovery Call a Parceiros', follow_up: 'Follow-up de Parceiros' },
  },
}
const tipoPadrao = (cfg, fase) => cfg.tipoPorFase[fase] || 'follow_up'
const tipoDaCategoria = (cfg, categoria) => Object.keys(cfg.categorias).find(k => cfg.categorias[k] === categoria) || null

const eData = v => /^\d{4}-\d{2}-\d{2}$/.test(v || '')
const instante = v => { const t = new Date(v || 0).getTime(); return isNaN(t) ? 0 : t }

// Cada operação mexe em várias tabelas (tarefa, assuntos, interação, espelhos):
// ou fica tudo gravado ou nada. Dentro de uma transação já aberta (quem chama
// passou uma ligação, não o pool) limita-se a correr.
async function emTransacao(pool, fn) {
  if (typeof pool.release === 'function' || typeof pool.idleCount !== 'number') return fn(pool)
  const cx = await pool.connect()
  try {
    await cx.query('BEGIN')
    const r = await fn(cx)
    await cx.query('COMMIT')
    return r
  } catch (e) {
    await cx.query('ROLLBACK').catch(() => {})
    throw e
  } finally {
    cx.release()
  }
}
const rotuloDe = (cfg, fase) => (cfg.fasesFollowUp.includes(fase) ? 'Follow-up' : 'Próximo contacto')

async function carregarPessoa(pool, tipo, id) {
  const cfg = PESSOAS[tipo]
  if (!cfg) return null
  const { rows: [p] } = await pool.query(`SELECT id, nome, ${cfg.fase} AS fase FROM ${cfg.tabela} WHERE id = $1`, [id])
  return p ? { cfg, tipo, id: p.id, nome: p.nome, fase: p.fase, rotulo: rotuloDe(cfg, p.fase) } : null
}

async function tarefaAberta(pool, tipo, id) {
  const { rows: [t] } = await pool.query(
    `SELECT id, inicio, fim, data_limite, funcionario, categoria FROM tarefas
     WHERE origem_tipo = $1 AND origem_id = $2 AND origem_campo = $3 AND ${PENDENTE}
     ORDER BY created_at DESC LIMIT 1`,
    [tipo, id, CAMPO]
  )
  return t || null
}

async function assuntosDe(pool, origem, ids) {
  if (!ids.length) return []
  const { rows } = await pool.query(
    `SELECT a.id, a.origem_id, a.imovel_id, a.texto, i.nome AS imovel_nome, i.estado AS imovel_estado, i.regiao AS imovel_regiao
     FROM contacto_assuntos a LEFT JOIN imoveis i ON i.id = a.imovel_id
     WHERE a.origem = $1 AND a.origem_id = ANY($2) ORDER BY a.created_at`,
    [origem, ids]
  )
  return rows
}

// Acrescenta assuntos a uma origem, sem repetir o mesmo imóvel.
async function juntarAssuntos(pool, origem, origemId, assuntos) {
  const atuais = await assuntosDe(pool, origem, [origemId])
  const imoveis = new Set(atuais.map(a => a.imovel_id).filter(Boolean))
  for (const a of assuntos || []) {
    const imovelId = a?.imovel_id || null
    const texto = (a?.texto || '').trim() || null
    if (!imovelId && !texto) continue
    if (imovelId && imoveis.has(imovelId)) continue
    if (imovelId) imoveis.add(imovelId)
    await pool.query(
      'INSERT INTO contacto_assuntos (id, origem, origem_id, imovel_id, texto) VALUES ($1,$2,$3,$4,$5)',
      [randomUUID(), origem, origemId, imovelId, imovelId ? null : texto]
    )
  }
}

// Título e região da tarefa acompanham os assuntos: com imóveis é um follow-up
// (leva a região do primeiro); sem eles é contacto com a pessoa, sem região,
// com o tipo escolhido (ou o que a tarefa já tinha, ou o sugerido pela fase).
// A categoria é sempre a da pessoa (modelo centrado na lead, 24/10/2026): os
// imóveis são assuntos do contacto, não fazem dele um "Follow-up de Imóveis".
async function afinarTarefa(pool, p, tarefaId, data, tipoContacto = null) {
  const assuntos = await assuntosDe(pool, 'tarefa', [tarefaId])
  const imoveis = assuntos.filter(a => a.imovel_id)
  let tipo = tipoValido(p.cfg, tipoContacto) ? tipoContacto : null
  if (!tipo) {
    const { rows: [t] } = await pool.query('SELECT categoria FROM tarefas WHERE id = $1', [tarefaId])
    tipo = tipoDaCategoria(p.cfg, t?.categoria) || tipoPadrao(p.cfg, p.fase)
  }
  if (imoveis.length && !tipoValido(p.cfg, tipoContacto)) tipo = 'follow_up'
  const categoria = p.cfg.categorias[tipo]
  const titulo = `${TIPOS_CONTACTO[tipo]} — ${p.nome || 'Sem nome'}${imoveis.length ? ` (${imoveis.map(a => a.imovel_nome || 'Imóvel').join(', ')})` : ''}`
  await pool.query(
    'UPDATE tarefas SET tarefa = $1, categoria = $2, regiao = $3, updated_at = NOW() WHERE id = $4',
    [titulo, categoria, imoveis[0]?.imovel_regiao || null, tarefaId]
  )
  if (data && imoveis.length) {
    await pool.query('UPDATE imoveis SET data_follow_up = $1 WHERE id = ANY($2)', [data, imoveis.map(a => a.imovel_id)])
  }
}

// Tipo da call calculado pelo histórico (preparação das calls, preparacaoCall):
// muda a categoria e o título da tarefa aberta da pessoa, pelo mesmo caminho
// do agendamento, para o Google Calendar receber o título certo.
export async function definirTipoContacto(pool, tipo, id, tarefaId, tipoContacto) {
  if (!TIPOS_CONTACTO[tipoContacto]) return false
  const p = await carregarPessoa(pool, tipo, id)
  if (!p) return false
  await afinarTarefa(pool, p, tarefaId, null, tipoContacto)
  return true
}

// ── Contacto feito → tarefa concluída na agenda ─────────────
// Cada contacto feito fica como tarefa concluída à hora em que aconteceu
// (origem_campo = "contacto:<id da interação>", como "visita:<id>" nas
// visitas): se fechou o contacto marcado é essa tarefa, senão cria-se uma.
// Acompanha as correções do registo; se o registo é apagado (ou deixa de ser
// um contacto feito), a tarefa fica «Cancelada:» — nunca se apaga.
// criar = false: só atualiza a tarefa que já exista (correções de registos antigos).
async function sincronizarTarefaFeita(pool, p, interacaoId, { criar = true, user = null } = {}) {
  const { cfg, tipo, id } = p
  const campo = `contacto:${interacaoId}`
  const { rows: [x] } = await pool.query(`SELECT * FROM ${cfg.interacoes} WHERE id = $1`, [interacaoId])
  const { rows: [t] } = await pool.query(
    'SELECT id, tarefa, categoria FROM tarefas WHERE origem_tipo = $1 AND origem_id = $2 AND origem_campo = $3 ORDER BY created_at LIMIT 1',
    [tipo, id, campo]
  )
  if (!x || x.resultado !== 'Feito' || x.canal === 'Nota') {
    if (t && !String(t.tarefa).startsWith('Cancelada: ')) {
      await pool.query("UPDATE tarefas SET tarefa = $1, status = 'Concluída', updated_at = NOW() WHERE id = $2", [`Cancelada: ${t.tarefa}`, t.id])
    }
    return null
  }
  if (!t && !criar) return null
  const imoveis = (await assuntosDe(pool, cfg.origem, [interacaoId])).filter(a => a.imovel_id)
  // Chamada de Oportunidade e Close Call mantêm a categoria da tarefa marcada (métricas).
  const especial = ['oportunidade', 'close_call'].find(k => cfg.categorias[k] && cfg.categorias[k] === t?.categoria)
  const tipoContacto = especial || (x.finalidade === 'discovery' ? 'discovery_call' : x.finalidade === 'cold_call' ? 'cold_call' : 'follow_up')
  const titulo = `${TIPOS_CONTACTO[tipoContacto]} — ${p.nome || 'Sem nome'}${imoveis.length ? ` (${imoveis.map(a => a.imovel_nome || 'Imóvel').join(', ')})` : ''}`
  const categoria = cfg.categorias[tipoContacto]
  const ini = new Date(x.data_hora)
  const inicio = ini.toISOString()
  const fim = new Date(ini.getTime() + 0.5 * 3600000).toISOString()
  const dia = ini.toLocaleDateString('sv-SE', { timeZone: 'Europe/Lisbon' })
  const regiao = imoveis[0]?.imovel_regiao || null
  if (t) {
    await pool.query(
      `UPDATE tarefas SET tarefa = $1, categoria = $2, regiao = $3, data_limite = $4, inicio = $5, fim = $6, status = 'Concluída', updated_at = NOW() WHERE id = $7`,
      [titulo, categoria, regiao, dia, inicio, fim, t.id]
    )
    return t.id
  }
  const nova = randomUUID()
  await pool.query(
    `INSERT INTO tarefas (id, tarefa, categoria, status, prioridade, data_limite, inicio, fim, user_id, funcionario,
                          tempo_horas, origem_tipo, origem_id, origem_campo, regiao, por_aprovar)
     VALUES ($1,$2,$3,'Concluída','media',$4,$5,$6,$7,$8,0.5,$9,$10,$11,$12,true)`,
    [nova, titulo, categoria, dia, inicio, fim, user?.id || null, user?.nome || x.autor || null, tipo, id, campo, regiao]
  )
  return nova
}

// ── Leitura (ficha da pessoa) ────────────────────────────────
export async function lerContactoPessoa(pool, tipo, id) {
  const p = await carregarPessoa(pool, tipo, id)
  if (!p) return null
  const { cfg } = p
  const t = await tarefaAberta(pool, tipo, id)
  const { rows: feitos } = await pool.query(
    `SELECT x.id, x.data_hora AS quando, x.canal, x.direcao, x.notas, x.resultado, x.proxima_data, x.autor,
            ${tipo === 'consultor' ? 'x.imovel_id AS imovel_antigo_id, i.nome AS imovel_antigo_nome, x.finalidade' : `NULL AS imovel_antigo_id, NULL AS imovel_antigo_nome, ${tipo === 'investidor' ? 'x.finalidade' : 'NULL AS finalidade'}`}
     FROM ${cfg.interacoes} x ${tipo === 'consultor' ? 'LEFT JOIN imoveis i ON i.id = x.imovel_id' : ''}
     WHERE x.${cfg.fk} = $1 ORDER BY x.data_hora DESC LIMIT 100`,
    [id]
  )
  const assuntos = await assuntosDe(pool, cfg.origem, feitos.map(f => f.id))
  const historico = feitos.map(f => {
    const meus = assuntos.filter(a => a.origem_id === f.id)
    // Interações antigas guardavam um único imóvel na própria linha.
    if (!meus.length && f.imovel_antigo_id) meus.push({ imovel_id: f.imovel_antigo_id, imovel_nome: f.imovel_antigo_nome, texto: null })
    return {
      id: f.id, quando: f.quando, canal: f.canal, direcao: f.direcao || null, notas: f.notas, resultado: f.resultado || null,
      proxima_data: f.proxima_data || null, autor: f.autor || null, finalidade: f.finalidade || null,
      assuntos: meus.map(a => ({ imovel_id: a.imovel_id, imovel_nome: a.imovel_nome, texto: a.texto })),
    }
  })
  if (tipo === 'consultor') {
    // Registos do formulário antigo "Histórico Follow-ups": só de leitura.
    const { rows: antigos } = await pool.query(
      `SELECT f.id, f.data, f.motivo, f.proximo_follow_up, f.imovel_id, i.nome AS imovel_nome
       FROM consultor_followups f LEFT JOIN imoveis i ON i.id = f.imovel_id WHERE f.consultor_id = $1`,
      [id]
    )
    for (const f of antigos) {
      historico.push({
        id: `followup:${f.id}`, quando: f.data, canal: null, notas: f.motivo, resultado: 'Feito',
        proxima_data: f.proximo_follow_up || null, autor: null, finalidade: null, antigo: true,
        assuntos: f.imovel_id ? [{ imovel_id: f.imovel_id, imovel_nome: f.imovel_nome, texto: null }] : [],
      })
    }
  }
  // Pela data do contacto (a mais recente primeiro). As datas vêm em formatos
  // mistos (só dia, hora local, ISO em UTC): compara-se o instante, não o texto.
  historico.sort((a, b) => instante(b.quando) - instante(a.quando))
  return {
    pessoa: { tipo, id: p.id, nome: p.nome, fase: p.fase },
    rotulo: p.rotulo,
    tipo_sugerido: tipoPadrao(cfg, p.fase),
    proximo: t ? {
      tarefa_id: t.id, quando: t.inicio || t.data_limite, funcionario: t.funcionario,
      tipo: tipoDaCategoria(cfg, t.categoria) || tipoPadrao(cfg, p.fase),
      assuntos: (await assuntosDe(pool, 'tarefa', [t.id])).map(a => ({
        id: a.id, imovel_id: a.imovel_id, imovel_nome: a.imovel_nome, imovel_estado: a.imovel_estado, texto: a.texto,
      })),
    } : null,
    historico,
  }
}

// ── Agendar (ou mudar) o próximo contacto ────────────────────
// assuntos (opcional): lista completa — substitui a que lá está.
// juntar (opcional): assuntos a acrescentar aos que já lá estão.
// quando (opcional): instante ISO com hora marcada; sem ele é o dia inteiro.
// tipoContacto (opcional): cold_call | discovery_call | follow_up.
// Tipo das opções declarado só aqui (no .js não há tipos): sem ele o
// TypeScript deduzia-as dos valores por defeito e rejeitava data e assuntos.
type OpcoesAgendar = { data?: string; quando?: string | null; assuntos?: any[]; juntar?: any[]; tipoContacto?: string | null; user?: any }
export async function agendarContactoPessoa(poolOuCx, tipo, id, { data, quando = null, assuntos, juntar, tipoContacto = null, user = null }: OpcoesAgendar = {}) {
  return emTransacao(poolOuCx, pool => agendarContactoPessoaTx(pool, tipo, id, { data, quando, assuntos, juntar, tipoContacto, user }))
}

async function agendarContactoPessoaTx(pool, tipo, id, { data, quando = null, assuntos, juntar, tipoContacto = null, user = null } = {}) {
  const p = await carregarPessoa(pool, tipo, id)
  if (!p) return null
  if (!eData(data)) throw new Error('Indica a data do contacto')
  const hora = quando ? new Date(quando) : null
  const comHora = !!hora && !isNaN(hora.getTime())
  const inicio = comHora ? hora.toISOString() : data
  let t = await tarefaAberta(pool, tipo, id)
  // Mudar a hora mantém a duração que o contacto já tinha (ex.: blocos de 15 min).
  const durAnterior = t?.inicio && t?.fim && String(t.inicio).length > 10 ? new Date(t.fim).getTime() - new Date(t.inicio).getTime() : 0
  // Cold Call: blocos de 15 min (SOP-2.2: 15 min de chamada + 5 de intervalo).
  const cold = tipoContacto === 'cold_call'
  const duracao = cold ? 0.25 * 3600000 : durAnterior > 0 && durAnterior <= 4 * 3600000 ? durAnterior : 0.5 * 3600000
  const fim = comHora ? new Date(hora.getTime() + duracao).toISOString() : data
  if (t) {
    await pool.query('UPDATE tarefas SET data_limite = $1, inicio = $2, fim = $3, tempo_horas = $5, updated_at = NOW() WHERE id = $4', [data, inicio, fim, t.id, duracao / 3600000])
  } else {
    t = { id: randomUUID() }
    await pool.query(
      `INSERT INTO tarefas (id, tarefa, categoria, status, prioridade, data_limite, inicio, fim, user_id, funcionario,
                            tempo_horas, origem_tipo, origem_id, origem_campo, por_aprovar)
       VALUES ($1,$2,$3,'A fazer','alta',$4,$5,$6,$7,$8,$12,$9,$10,$11,true)`,
      [t.id, `${p.rotulo} — ${p.nome || 'Sem nome'}`, p.cfg.categorias[tipoPadrao(p.cfg, p.fase)], data, inicio, fim, user?.id || null, user?.nome || null, tipo, id, CAMPO, duracao / 3600000]
    )
  }
  if (Array.isArray(assuntos)) {
    await pool.query("DELETE FROM contacto_assuntos WHERE origem = 'tarefa' AND origem_id = $1", [t.id])
    await juntarAssuntos(pool, 'tarefa', t.id, assuntos)
  }
  if (Array.isArray(juntar)) await juntarAssuntos(pool, 'tarefa', t.id, juntar)
  await afinarTarefa(pool, p, t.id, data, tipoContacto)
  await pool.query(`UPDATE ${p.cfg.tabela} SET ${p.cfg.espelho} = $1 WHERE id = $2`, [data, id])
  return t.id
}

// ── Registar o contacto feito, ou tentado sem sucesso ────────
// tratados: ids dos assuntos (do contacto marcado) tratados nesta conversa.
// novos: assuntos que surgiram na conversa e não estavam marcados.
// proximo: { data, quando } do contacto seguinte; os assuntos que ficaram por
// tratar seguem para ele. Sem sucesso: nada foi tratado, segue tudo.
// avulso: contacto fora do que está marcado («Novo contacto»): o contacto
// marcado e os seus assuntos ficam como estão; com `proximo`, só muda a data.
export async function registarContactoPessoa(poolOuCx, tipo, id, opcoes = {}) {
  return emTransacao(poolOuCx, pool => registarContactoPessoaTx(pool, tipo, id, opcoes))
}

async function registarContactoPessoaTx(pool, tipo, id, {
  resultado, quando = null, canal = 'Chamada', notas = '', finalidade = null, direcao = 'Enviado', tratados = [], novos = [], proximo = null, avulso = false, user = null,
} = {}) {
  const p = await carregarPessoa(pool, tipo, id)
  if (!p) return null
  const { cfg } = p
  const semSucesso = resultado === 'Sem sucesso'
  if (!RESULTADOS_CONTACTO.includes(resultado)) throw new Error('Resultado inválido')
  if (!CANAIS_CONTACTO.includes(canal)) throw new Error('Canal inválido')
  // Enviado = a Somnium contactou; Recebido = a pessoa contactou a Somnium (G27).
  if (!['Enviado', 'Recebido'].includes(direcao)) throw new Error('Indica quem contactou')
  if (semSucesso && !(notas || '').trim()) throw new Error('Indica o motivo do contacto sem sucesso')
  if (semSucesso && !eData(proximo?.data)) throw new Error('Indica a nova data do contacto')
  if (proximo?.data && !eData(proximo.data)) throw new Error('Data do próximo contacto inválida')
  const feitoEm = quando && !isNaN(new Date(quando).getTime()) ? new Date(quando).toISOString() : new Date().toISOString()

  const t = avulso ? null : await tarefaAberta(pool, tipo, id)
  const marcados = t ? await assuntosDe(pool, 'tarefa', [t.id]) : []
  const idsTratados = semSucesso ? [] : marcados.filter(a => (tratados || []).includes(a.id)).map(a => a.id)
  const pendentes = marcados.filter(a => !idsTratados.includes(a.id))

  const interacaoId = randomUUID()
  const agora = new Date().toISOString()
  const cols = ['id', cfg.fk, 'data_hora', 'canal', 'direcao', 'notas', 'resultado', 'proxima_data', 'autor', 'created_at', 'updated_at']
  const vals = [interacaoId, id, feitoEm, canal, direcao, (notas || '').trim() || null, resultado, proximo?.data || null, user?.nome || user?.email || null, agora, agora]
  if (COM_FINALIDADE.includes(tipo)) { cols.push('finalidade'); vals.push(['discovery', 'cold_call'].includes(finalidade) ? finalidade : 'follow_up') }
  await pool.query(`INSERT INTO ${cfg.interacoes} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, vals)

  // Data do primeiro contacto = dia da primeira chamada com sucesso (SOP-3.2 v1.6,
  // 15/12/2026). Não se grava ao criar a ficha nem ao preencher a landing page.
  if (tipo === 'investidor' && !semSucesso && canal === 'Chamada') {
    const dia = new Date(feitoEm).toLocaleDateString('sv-SE', { timeZone: 'Europe/Lisbon' })
    await pool.query(`UPDATE investidores SET data_primeiro_contacto = $2
      WHERE id = $1 AND (NULLIF(data_primeiro_contacto, '') IS NULL OR left(data_primeiro_contacto, 10) > $2)`, [id, dia])
  }

  if (idsTratados.length) {
    await pool.query('UPDATE contacto_assuntos SET origem = $1, origem_id = $2 WHERE id = ANY($3)', [cfg.origem, interacaoId, idsTratados])
  }
  if (!semSucesso) await juntarAssuntos(pool, cfg.origem, interacaoId, novos)
  if (t) await pool.query("UPDATE tarefas SET status = 'Concluída', updated_at = NOW() WHERE id = $1", [t.id])
  // O contacto feito fica na agenda: a tarefa marcada passa a ser a dele (e sai
  // de 'proximo_contacto', já fechada); sem tarefa marcada, cria-se uma concluída.
  if (semSucesso && t) await pool.query('UPDATE tarefas SET origem_campo = $1 WHERE id = $2', [`tentativa:${interacaoId}`, t.id])
  if (!semSucesso) {
    if (t) await pool.query('UPDATE tarefas SET origem_campo = $1 WHERE id = $2', [`contacto:${interacaoId}`, t.id])
    await sincronizarTarefaFeita(pool, p, interacaoId, { user })
  }

  let tarefaId = null
  if (proximo?.data) {
    tarefaId = await agendarContactoPessoa(pool, tipo, id, { data: proximo.data, quando: proximo.quando || null, tipoContacto: proximo.tipo || null, user })
    if (pendentes.length) {
      await pool.query("UPDATE contacto_assuntos SET origem_id = $1 WHERE origem = 'tarefa' AND id = ANY($2)", [tarefaId, pendentes.map(a => a.id)])
      await afinarTarefa(pool, p, tarefaId, proximo.data, proximo.tipo || null)
    }
  } else if (!avulso) {
    // Sem contacto seguinte, o que ficou por tratar deixa de estar marcado.
    if (pendentes.length) await pool.query('DELETE FROM contacto_assuntos WHERE id = ANY($1)', [pendentes.map(a => a.id)])
    await pool.query(`UPDATE ${cfg.tabela} SET ${cfg.espelho} = NULL WHERE id = $1`, [id])
  }
  return { interacao_id: interacaoId, tarefa_id: tarefaId }
}

// ── Nota solta no histórico da pessoa ──────────────────────
// Fica na mesma tabela dos contactos, com canal 'Nota' e sem resultado: aparece
// na linha do tempo, mas não conta como contacto nas métricas nem no churn.
export async function anotarPessoa(pool, tipo, id, { notas, quando = null, user = null }: { notas?: string; quando?: string | null; user?: any } = {}) {
  const p = await carregarPessoa(pool, tipo, id)
  if (!p) return null
  const texto = String(notas ?? '').trim()
  if (!texto) throw new Error('Escreve a nota')
  const { cfg } = p
  const agora = new Date().toISOString()
  const em = quando && !isNaN(new Date(quando).getTime()) ? new Date(quando).toISOString() : agora
  const nid = randomUUID()
  const cols = ['id', cfg.fk, 'data_hora', 'canal', 'direcao', 'notas', 'autor', 'created_at', 'updated_at']
  const vals = [nid, id, em, 'Nota', 'Nota', texto, user?.nome || user?.email || null, agora, agora]
  await pool.query(`INSERT INTO ${cfg.interacoes} (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, vals)
  return nid
}

// ── Corrigir um contacto do histórico ───────────────────────
// hid: id da interação, ou "followup:<id>" nos registos antigos do consultor.
// campos (só os presentes mudam): notas, quando (instante ou dia), canal,
// finalidade ('follow_up' | 'discovery') e imoveis (lista completa de ids dos
// imóveis falados; substitui a que lá está, os assuntos de texto mantêm-se).
export async function editarContacto(poolOuCx, tipo, id, hid, campos = {}) {
  return emTransacao(poolOuCx, pool => editarContactoTx(pool, tipo, id, hid, campos))
}

async function editarContactoTx(pool, tipo, id, hid, campos = {}) {
  const cfg = PESSOAS[tipo]
  if (!cfg) return false
  const tem = k => Object.prototype.hasOwnProperty.call(campos, k)
  const agora = new Date().toISOString()
  let quando = null
  if (tem('quando')) {
    if (!campos.quando || isNaN(new Date(campos.quando).getTime())) throw new Error('Data do contacto inválida')
    quando = new Date(campos.quando).toISOString()
  }
  if (tem('canal') && campos.canal !== 'Nota' && !CANAIS_CONTACTO.includes(campos.canal)) throw new Error('Canal inválido')
  const imoveis = tem('imoveis') && Array.isArray(campos.imoveis) ? [...new Set(campos.imoveis.filter(Boolean))] : null

  const antigo = String(hid || '').match(/^followup:(.+)$/)
  if (antigo) {
    if (tipo !== 'consultor') return false
    const sets = ['updated_at = $1']
    const vals = [agora]
    if (tem('notas')) { vals.push(String(campos.notas ?? '').trim() || null); sets.push(`motivo = $${vals.length}`) }
    if (quando) { vals.push(quando.slice(0, 10)); sets.push(`data = $${vals.length}`) }
    if (imoveis) { vals.push(imoveis[0] || null); sets.push(`imovel_id = $${vals.length}`) }
    vals.push(antigo[1], id)
    const r = await pool.query(`UPDATE consultor_followups SET ${sets.join(', ')} WHERE id = $${vals.length - 1} AND consultor_id = $${vals.length}`, vals)
    return r.rowCount > 0
  }

  const sets = ['updated_at = $1']
  const vals = [agora]
  if (tem('notas')) { vals.push(String(campos.notas ?? '').trim() || null); sets.push(`notas = $${vals.length}`) }
  if (quando) { vals.push(quando); sets.push(`data_hora = $${vals.length}`) }
  if (tem('canal')) { vals.push(campos.canal); sets.push(`canal = $${vals.length}`) }
  if (tem('finalidade') && COM_FINALIDADE.includes(tipo)) {
    vals.push(['discovery', 'cold_call'].includes(campos.finalidade) ? campos.finalidade : 'follow_up'); sets.push(`finalidade = $${vals.length}`)
  }
  // O imóvel único das interações antigas passa para os assuntos.
  if (imoveis && tipo === 'consultor') sets.push('imovel_id = NULL')
  vals.push(hid, id)
  const r = await pool.query(`UPDATE ${cfg.interacoes} SET ${sets.join(', ')} WHERE id = $${vals.length - 1} AND ${cfg.fk} = $${vals.length}`, vals)
  if (!r.rowCount) return false
  if (imoveis) {
    await pool.query('DELETE FROM contacto_assuntos WHERE origem = $1 AND origem_id = $2 AND imovel_id IS NOT NULL', [cfg.origem, hid])
    await juntarAssuntos(pool, cfg.origem, hid, imoveis.map(imovel_id => ({ imovel_id })))
  }
  const p = await carregarPessoa(pool, tipo, id)
  if (p) await sincronizarTarefaFeita(pool, p, hid, { criar: false })
  return true
}

// ── Apagar um contacto do histórico (registo feito por engano) ──
// Leva com ele os assuntos que lhe estavam ligados e marca a tarefa da agenda
// como «Cancelada:»; não mexe no próximo contacto.
export async function apagarContacto(poolOuCx, tipo, id, hid) {
  return emTransacao(poolOuCx, async pool => {
    const cfg = PESSOAS[tipo]
    if (!cfg) return false
    const antigo = String(hid || '').match(/^followup:(.+)$/)
    if (antigo) {
      if (tipo !== 'consultor') return false
      const r = await pool.query('DELETE FROM consultor_followups WHERE id = $1 AND consultor_id = $2', [antigo[1], id])
      return r.rowCount > 0
    }
    const r = await pool.query(`DELETE FROM ${cfg.interacoes} WHERE id = $1 AND ${cfg.fk} = $2`, [hid, id])
    if (!r.rowCount) return false
    await pool.query('DELETE FROM contacto_assuntos WHERE origem = $1 AND origem_id = $2', [cfg.origem, hid])
    const p = await carregarPessoa(pool, tipo, id)
    if (p) await sincronizarTarefaFeita(pool, p, hid)
    return true
  })
}

// ── Lado do imóvel ───────────────────────────────────────────
// Em que contacto o imóvel vai ser tratado e os contactos em que foi assunto.
export async function lerContactosDoImovel(pool, imovelId) {
  const { rows: [im] } = await pool.query('SELECT id, consultor_id FROM imoveis WHERE id = $1', [imovelId])
  if (!im) return null
  const consultor = im.consultor_id ? await carregarPessoa(pool, 'consultor', im.consultor_id) : null
  let contacto = null
  if (consultor) {
    const t = await tarefaAberta(pool, 'consultor', consultor.id)
    if (t) {
      const assuntos = await assuntosDe(pool, 'tarefa', [t.id])
      contacto = { tarefa_id: t.id, quando: t.inicio || t.data_limite, incluido: assuntos.some(a => a.imovel_id === imovelId) }
    }
  }
  const { rows: historico } = await pool.query(
    `SELECT x.id, x.data_hora AS quando, x.canal, x.notas, x.resultado, x.proxima_data, 'consultor' AS pessoa_tipo, c.id AS pessoa_id, c.nome AS pessoa_nome
       FROM consultor_interacoes x JOIN consultores c ON c.id = x.consultor_id
      WHERE x.imovel_id = $1 OR EXISTS (SELECT 1 FROM contacto_assuntos a WHERE a.origem = 'consultor_interacao' AND a.origem_id = x.id AND a.imovel_id = $1)
     UNION ALL
     SELECT x.id, x.data_hora, x.canal, x.notas, x.resultado, x.proxima_data, 'investidor', v.id, v.nome
       FROM investidor_interacoes x JOIN investidores v ON v.id = x.investidor_id
      WHERE EXISTS (SELECT 1 FROM contacto_assuntos a WHERE a.origem = 'investidor_interacao' AND a.origem_id = x.id AND a.imovel_id = $1)
     UNION ALL
     SELECT f.id, f.data::text, NULL, f.motivo, f.resultado, f.proxima_data::text, NULL, NULL, NULL
       FROM imovel_follow_ups f WHERE f.imovel_id = $1
     ORDER BY 2 DESC LIMIT 100`,
    [imovelId]
  )
  return {
    consultor: consultor ? { id: consultor.id, nome: consultor.nome } : null,
    contacto,
    historico,
  }
}

// O imóvel precisa de follow-up e tem consultor: entra como assunto no contacto
// dele. Se o consultor já tem contacto marcado, o imóvel junta-se a ele e a
// data mantém-se — só muda com mover = true (escolha explícita de quem
// regista). Se não tem, é marcado para `data` (null se também não houver data).
// As tarefas de follow-up ou de chamada que o imóvel tivesse em nome próprio
// fecham-se, para não ficarem duas.
export async function juntarImovelAoContacto(poolOuCx, imovelId, { data = null, quando = null, mover = false, user = null } = {}) {
  return emTransacao(poolOuCx, pool => juntarImovelAoContactoTx(pool, imovelId, { data, quando, mover, user }))
}

async function juntarImovelAoContactoTx(pool, imovelId, { data = null, quando = null, mover = false, user = null } = {}) {
  const { rows: [im] } = await pool.query('SELECT id, consultor_id FROM imoveis WHERE id = $1', [imovelId])
  if (!im?.consultor_id) return null
  const p = await carregarPessoa(pool, 'consultor', im.consultor_id)
  if (!p) return null
  let t = await tarefaAberta(pool, 'consultor', p.id)
  let dataFinal = data
  if (t && !(mover && eData(data))) {
    dataFinal = String(t.data_limite || t.inicio || '').slice(0, 10)
    await juntarAssuntos(pool, 'tarefa', t.id, [{ imovel_id: imovelId }])
    await afinarTarefa(pool, p, t.id, dataFinal)
  } else {
    if (!eData(data)) return null
    t = { id: await agendarContactoPessoa(pool, 'consultor', p.id, { data, quando, juntar: [{ imovel_id: imovelId }], user }) }
  }
  await pool.query(
    `UPDATE tarefas SET status = 'Concluída', updated_at = NOW()
     WHERE origem_tipo = 'imovel' AND origem_id = $1 AND origem_campo IN ('data_follow_up', 'proxima_chamada') AND ${ABERTA}`,
    [imovelId]
  )
  return { tarefa_id: t.id, data: dataFinal, consultor: { id: p.id, nome: p.nome } }
}

// ── Espelho CRM ↔ Agenda ↔ Google Calendar (18/11/2026) ──────
// O contacto marcado vive em três sítios: a tarefa (inicio/fim, que o Google
// Calendar espelha), o campo de data da pessoa (o que as listas, o Kanban e os
// alertas leem) e o data_follow_up dos imóveis que são assunto do contacto.
// Mudar num deles tem de mudar os outros.

const TZ = 'Europe/Lisbon'

// Dia (AAAA-MM-DD) de um instante, à hora de Lisboa; datas sem hora ficam como estão.
export function diaLisboa(v) {
  if (!v) return null
  const s = String(v)
  if (eData(s.slice(0, 10)) && s.length <= 10) return s.slice(0, 10)
  const d = new Date(s)
  if (isNaN(d.getTime())) return null
  return d.toLocaleDateString('en-CA', { timeZone: TZ })
}

// Hora (HH:MM) de um instante, à hora de Lisboa; null para datas sem hora.
function horaLisboa(v) {
  const s = String(v || '')
  if (s.length <= 10) return null
  const d = new Date(s)
  if (isNaN(d.getTime())) return null
  return d.toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
}

// Instante ISO de "dia às hh:mm" em Lisboa (UTC+0 no inverno, UTC+1 no verão).
export function instanteLisboa(dia, hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number)
  const [a, mes, d] = dia.split('-').map(Number)
  for (const off of [0, 1]) {
    const t = new Date(Date.UTC(a, mes - 1, d, h - off, m))
    if (diaLisboa(t.toISOString()) === dia && horaLisboa(t.toISOString()) === String(hhmm).slice(0, 5)) return t.toISOString()
  }
  return new Date(Date.UTC(a, mes - 1, d, h, m)).toISOString()
}

// Tarefa → pessoa: depois de a tarefa do contacto mudar de hora (na Agenda do
// CRM ou no Google Calendar), o prazo da tarefa, a data da pessoa e a dos
// imóveis em assunto passam a ser o dia da tarefa. Não mexe no updated_at da
// tarefa, para não voltar a empurrar para o Google o que dele acabou de vir.
export async function espelharTarefaContacto(pool, tarefaId) {
  const { rows: [t] } = await pool.query(
    `SELECT id, origem_tipo, origem_id, inicio, data_limite FROM tarefas
     WHERE id = $1 AND origem_campo = $2 AND ${PENDENTE}`,
    [tarefaId, CAMPO]
  )
  const cfg = t && PESSOAS[t.origem_tipo]
  if (!cfg || !t.origem_id) return null
  const dia = diaLisboa(t.inicio) || diaLisboa(t.data_limite)
  if (!dia) return null
  await pool.query('UPDATE tarefas SET data_limite = $1 WHERE id = $2 AND data_limite IS DISTINCT FROM $1', [dia, t.id])
  await pool.query(`UPDATE ${cfg.tabela} SET ${cfg.espelho} = $1 WHERE id = $2 AND ${cfg.espelho} IS DISTINCT FROM $1`, [dia, t.origem_id])
  await pool.query(
    `UPDATE imoveis SET data_follow_up = $1
     WHERE id IN (SELECT imovel_id FROM contacto_assuntos WHERE origem = 'tarefa' AND origem_id = $2 AND imovel_id IS NOT NULL)
       AND data_follow_up IS DISTINCT FROM $1`,
    [dia, t.id]
  )
  return dia
}

// Pessoa → tarefa: a data do próximo contacto mudou na ficha (formulário).
// A tarefa aberta muda para esse dia e mantém a hora; sem tarefa, cria-se uma
// para o dia (só para hoje em diante: datas antigas não geram tarefas).
// O Google Calendar recebe a mudança no push seguinte (updated_at da tarefa).
export async function alinharContactoComPessoa(pool, tipo, id, dia, { user = null } = {}) {
  const cfg = PESSOAS[tipo]
  if (!cfg || !eData(String(dia || '').slice(0, 10))) return null
  dia = String(dia).slice(0, 10)
  const t = await tarefaAberta(pool, tipo, id)
  if (t && (diaLisboa(t.inicio) || diaLisboa(t.data_limite)) === dia) return t.id
  if (!t && dia < new Date().toLocaleDateString('en-CA', { timeZone: TZ })) return null
  const hora = t ? horaLisboa(t.inicio) : null
  return agendarContactoPessoa(pool, tipo, id, { data: dia, quando: hora ? instanteLisboa(dia, hora) : null, user })
}
