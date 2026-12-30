/**
 * Funil de investidores pelas etapas do SOP 23 v3.1 e métricas de actividade
 * do SOP (14/12/2026). Usado em Dashboard > Comercial > Investidores e no
 * pipeline3 de /metricas.
 *
 * Etapas do funil (cada etapa conta quem já lá chegou):
 *   Entradas > Contacto com sucesso > Classe validada > Aguardar Oportunidades > Parceria
 * Estado actual: Enviada mensagem landing page (1.a etapa), Por contactar,
 * Follow Up, Aguardar Oportunidades, Parceria, Descartado.
 *
 * Metas: tabela metas_comerciais, editadas na app (sem valor = "a definir").
 *
 * Gémeo Deno em supabase/functions/_shared/funilInvestidores.ts: o código é o
 * mesmo. Portar qualquer alteração para os dois.
 */

import { matchInvestidores, ESTADOS_MATCHING } from '../../supabase/functions/_shared/classeInvestidor.js'
// Igual a REGIAO_EQUIVALENTES em regiaoRoutes (matching do imóvel).
const REGIAO_EQUIVALENTES = { Coimbra: ['Coimbra', 'Centro'], AMP: ['AMP', 'Porto', 'Norte'] }

export const ESTADOS_SOP23 = ['Enviada mensagem landing page', 'Por contactar', 'Follow Up', 'Aguardar Oportunidades', 'Parceria', 'Descartado']
const NAO_CONTACTADO = ['Enviada mensagem landing page', 'Por contactar']

// Metas editáveis: chave -> rótulo. Valor por semana.
export const METAS_SOP23 = {
  cold_calls_semana: 'Cold calls concluídas por semana',
  follow_ups_semana: 'Follow-ups concluídos por semana',
  contactos_sucesso_semana: 'Contactos com sucesso por semana',
  novos_investidores_semana: 'Novos investidores por semana',
}

const CAT_COLD = ['Cold Call a Investidores', 'Discovery Call a Investidores']
const CAT_FOLLOW = ['Follow-up de Investidores']

export async function ensureMetasComerciais(pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS metas_comerciais (
    chave TEXT PRIMARY KEY, valor NUMERIC, atualizado_por TEXT, atualizado_em TIMESTAMPTZ DEFAULT NOW())`)
}

export async function lerMetas(pool) {
  await ensureMetasComerciais(pool)
  const { rows } = await pool.query('SELECT chave, valor FROM metas_comerciais')
  const m = Object.fromEntries(Object.keys(METAS_SOP23).map(k => [k, null]))
  for (const r of rows) if (k_ok(r.chave)) m[r.chave] = r.valor == null ? null : Number(r.valor)
  return m
}
const k_ok = (k) => Object.prototype.hasOwnProperty.call(METAS_SOP23, k)

export async function gravarMetas(pool, metas, quem) {
  await ensureMetasComerciais(pool)
  for (const [k, v] of Object.entries(metas || {})) {
    if (!k_ok(k)) continue
    const n = v === '' || v == null ? null : Number(v)
    if (n != null && (!Number.isFinite(n) || n < 0)) throw new Error(`Meta inválida: ${k}`)
    await pool.query(
      `INSERT INTO metas_comerciais (chave, valor, atualizado_por, atualizado_em) VALUES ($1, $2, $3, NOW())
       ON CONFLICT (chave) DO UPDATE SET valor = EXCLUDED.valor, atualizado_por = EXCLUDED.atualizado_por, atualizado_em = NOW()`,
      [k, n, quem || null])
  }
  return lerMetas(pool)
}

// Funil, estado, actividade semanal (8 semanas) e conversão por origem.
export async function funilSop23(pool, { semanas = 8 } = {}) {
  const [funil, estados, alertas, atividade, origens, tempo, metas] = await Promise.all([
    pool.query(`
      SELECT count(*)::int AS entradas,
             count(*) FILTER (WHERE status <> ALL($1) AND NOT (status = 'Descartado' AND classificacao IS NULL AND NULLIF(data_ultimo_contacto, '') IS NULL))::int AS contactados,
             count(*) FILTER (WHERE classificacao_estado = 'validada')::int AS validados,
             count(*) FILTER (WHERE status IN ('Aguardar Oportunidades', 'Parceria'))::int AS aguardar,
             count(*) FILTER (WHERE status = 'Parceria')::int AS parceria,
             COALESCE(sum(montante_investido) FILTER (WHERE status = 'Parceria'), 0)::float AS capital
      FROM investidores`, [NAO_CONTACTADO]),
    pool.query(`SELECT status, count(*)::int AS n FROM investidores GROUP BY status`),
    pool.query(`
      SELECT count(*) FILTER (WHERE status = 'Por contactar' AND created_at < (now() - interval '14 days')::text)::int AS por_contactar_14d,
             count(*) FILTER (WHERE status = 'Follow Up' AND NULLIF(data_proxima_acao, '') IS NOT NULL AND left(data_proxima_acao, 10) < to_char(now() AT TIME ZONE 'Europe/Lisbon', 'YYYY-MM-DD'))::int AS follow_atrasado,
             count(*) FILTER (WHERE status = 'Follow Up' AND NULLIF(data_proxima_acao, '') IS NULL)::int AS follow_sem_data,
             count(*) FILTER (WHERE classificacao IS NOT NULL AND COALESCE(classificacao_estado, '') <> 'validada')::int AS classes_por_validar,
             count(*) FILTER (WHERE NULLIF(btrim(origem), '') IS NULL)::int AS sem_origem
      FROM investidores`),
    pool.query(`
      WITH s AS (
        SELECT generate_series(date_trunc('week', (now() AT TIME ZONE 'Europe/Lisbon')::date) - ($1::int - 1) * interval '7 days',
                               date_trunc('week', (now() AT TIME ZONE 'Europe/Lisbon')::date), interval '7 days')::date AS ini
      ), t AS (
        SELECT date_trunc('week', left(inicio, 10)::date)::date AS ini, categoria, status, origem_campo
        FROM tarefas WHERE inicio ~ '^\\d{4}-\\d{2}-\\d{2}' AND COALESCE(arquivada, false) = false AND tarefa NOT LIKE 'Cancelada:%'
      ), i AS (
        SELECT date_trunc('week', left(data_primeiro_contacto, 10)::date)::date AS ini FROM investidores
        WHERE data_primeiro_contacto ~ '^\\d{4}-\\d{2}-\\d{2}' AND status <> ALL($2)
      ), v AS (
        SELECT date_trunc('week', (classificacao_validada_em AT TIME ZONE 'Europe/Lisbon')::date)::date AS ini FROM investidores WHERE classificacao_validada_em IS NOT NULL
      ), n AS (
        SELECT date_trunc('week', left(created_at, 10)::date)::date AS ini FROM investidores WHERE created_at ~ '^\\d{4}-\\d{2}-\\d{2}'
      )
      SELECT to_char(s.ini, 'YYYY-MM-DD') AS semana,
        (SELECT count(*) FROM t WHERE t.ini = s.ini AND categoria = ANY($3))::int AS cold_agendadas,
        (SELECT count(*) FROM t WHERE t.ini = s.ini AND categoria = ANY($3) AND status IN ('Concluída', 'Concluida'))::int AS cold_feitas,
        (SELECT count(*) FROM t WHERE t.ini = s.ini AND categoria = ANY($4))::int AS follow_agendados,
        (SELECT count(*) FROM t WHERE t.ini = s.ini AND categoria = ANY($4) AND status IN ('Concluída', 'Concluida'))::int AS follow_feitos,
        (SELECT bool_or(status IN ('Concluída', 'Concluida')) FROM t WHERE t.ini = s.ini AND origem_campo = 'pesquisa_investidores') AS pesquisa_feita,
        (SELECT count(*) FROM i WHERE i.ini = s.ini)::int AS contactos_sucesso,
        (SELECT count(*) FROM v WHERE v.ini = s.ini)::int AS classes_validadas,
        (SELECT count(*) FROM n WHERE n.ini = s.ini)::int AS novos
      FROM s ORDER BY s.ini`, [semanas, NAO_CONTACTADO, CAT_COLD, CAT_FOLLOW]),
    pool.query(`
      SELECT COALESCE(NULLIF(btrim(origem), ''), 'Sem origem') AS origem, count(*)::int AS entradas,
             count(*) FILTER (WHERE status <> ALL($1) AND NOT (status = 'Descartado' AND classificacao IS NULL AND NULLIF(data_ultimo_contacto, '') IS NULL))::int AS contactados,
             count(*) FILTER (WHERE status IN ('Aguardar Oportunidades', 'Parceria'))::int AS aguardar,
             count(*) FILTER (WHERE status = 'Parceria')::int AS parceria,
             COALESCE(sum(montante_investido) FILTER (WHERE status = 'Parceria'), 0)::float AS capital
      FROM investidores GROUP BY 1 ORDER BY 2 DESC`, [NAO_CONTACTADO]),
    pool.query(`
      SELECT round(avg(left(data_primeiro_contacto, 10)::date - left(created_at, 10)::date))::int AS dias, count(*)::int AS amostra
      FROM investidores
      WHERE data_primeiro_contacto ~ '^\\d{4}-\\d{2}-\\d{2}' AND created_at ~ '^\\d{4}-\\d{2}-\\d{2}' AND status <> ALL($1)
        AND left(created_at, 10)::date >= (now() - interval '90 days')::date
        AND left(data_primeiro_contacto, 10)::date >= left(created_at, 10)::date`, [NAO_CONTACTADO]),
    lerMetas(pool),
  ])
  const f = funil.rows[0]
  const pct = (a, b) => (b > 0 ? Math.round(a / b * 1000) / 10 : null)
  const porEstado = Object.fromEntries(estados.rows.map(r => [r.status || '(sem estado)', r.n]))
  return {
    funil: [
      { chave: 'entradas', label: 'Entradas (todas as origens)', value: f.entradas, conv: null },
      { chave: 'contactados', label: 'Contacto com sucesso', value: f.contactados, conv: pct(f.contactados, f.entradas) },
      { chave: 'validados', label: 'Classe validada (A-D)', value: f.validados, conv: pct(f.validados, f.contactados) },
      { chave: 'aguardar', label: 'Aguardar Oportunidades', value: f.aguardar, conv: pct(f.aguardar, f.validados) },
      { chave: 'parceria', label: 'Parceria (capital entregue)', value: f.parceria, conv: pct(f.parceria, f.aguardar) },
    ],
    capital_parceria: f.capital,
    estados: ESTADOS_SOP23.map(e => ({ estado: e, n: porEstado[e] || 0 })),
    fora_sop: Object.entries(porEstado).filter(([e]) => !ESTADOS_SOP23.includes(e)).map(([estado, n]) => ({ estado, n })),
    alertas: alertas.rows[0],
    atividade: atividade.rows,
    origens: origens.rows,
    tempo_primeiro_contacto: tempo.rows[0],
    metas,
    metas_rotulos: METAS_SOP23,
  }
}

// Capital e disciplina comercial (14/12/2026). Sem capital ponderado (decisão do Alexandre).
// • Declarado = capital_max; confirmado = capital_confirmado; investido = montante_investido.
// • Follow-up em atraso: data_follow_up ultrapassada, fora de Descartado.
// • Calls realizadas: tarefas já passadas (8 semanas); «Não compareceu» conta à parte.
const ESTADOS_CAPITAL = ['Por contactar', 'Follow Up', 'Aguardar Oportunidades', 'Parceria']
const CAT_CALLS = [['Cold calls', ['Cold Call a Investidores']], ['Follow-ups', ['Follow-up de Investidores']], ['Discovery calls', ['Discovery Call a Investidores']]]

export async function capitalDisciplina(pool, { semanas = 8 } = {}) {
  const hoje = "to_char(now() AT TIME ZONE 'Europe/Lisbon', 'YYYY-MM-DD')"
  const [porEstado, investidos, atraso, semAcao, incompletas, calls] = await Promise.all([
    pool.query(`
      SELECT status AS estado, count(*)::int AS n,
             count(*) FILTER (WHERE capital_max > 0)::int AS com_capital,
             COALESCE(sum(capital_max) FILTER (WHERE capital_max > 0), 0)::float AS declarado,
             count(*) FILTER (WHERE capital_confirmado > 0)::int AS com_confirmado,
             COALESCE(sum(capital_confirmado) FILTER (WHERE capital_confirmado > 0), 0)::float AS confirmado,
             count(*) FILTER (WHERE montante_investido > 0)::int AS com_investido,
             COALESCE(sum(montante_investido) FILTER (WHERE montante_investido > 0), 0)::float AS investido
      FROM investidores WHERE status = ANY($1) GROUP BY status`, [ESTADOS_CAPITAL]),
    pool.query(`SELECT id, nome, status, montante_investido::float AS valor FROM investidores WHERE montante_investido > 0 ORDER BY montante_investido DESC`),
    pool.query(`
      SELECT id, nome, status, classificacao, left(data_follow_up, 10) AS data,
             (${hoje}::date - left(data_follow_up, 10)::date)::int AS dias
      FROM investidores
      WHERE data_follow_up ~ '^\\d{4}-\\d{2}-\\d{2}' AND left(data_follow_up, 10) < ${hoje} AND status <> 'Descartado'
      ORDER BY data_follow_up`),
    pool.query(`
      SELECT status AS estado, count(*)::int AS n FROM investidores
      WHERE status IN ('Por contactar', 'Follow Up', 'Aguardar Oportunidades') AND NULLIF(btrim(data_proxima_acao), '') IS NULL
      GROUP BY status`),
    pool.query(`
      SELECT count(*) FILTER (WHERE status <> 'Descartado')::int AS ativos,
             count(*) FILTER (WHERE status <> 'Descartado' AND NULLIF(btrim(origem), '') IS NULL)::int AS origem,
             count(*) FILTER (WHERE status NOT IN ('Descartado', 'Enviada mensagem landing page') AND NULLIF(btrim(classificacao), '') IS NULL)::int AS classe,
             count(*) FILTER (WHERE status <> 'Descartado' AND NULLIF(btrim(telemovel), '') IS NULL)::int AS telemovel,
             count(*) FILTER (WHERE status IN ('Follow Up', 'Aguardar Oportunidades', 'Parceria') AND COALESCE(capital_max, 0) = 0)::int AS capital
      FROM investidores`),
    pool.query(`
      SELECT categoria, count(*)::int AS agendadas,
             count(*) FILTER (WHERE status IN ('Concluída', 'Concluida'))::int AS concluidas,
             count(*) FILTER (WHERE status = 'Não compareceu')::int AS faltas
      FROM tarefas
      WHERE inicio ~ '^\\d{4}-\\d{2}-\\d{2}' AND COALESCE(arquivada, false) = false AND tarefa NOT LIKE 'Cancelada:%'
        AND inicio::timestamptz < now() AND inicio::timestamptz >= now() - ($1::int * interval '7 days')
      GROUP BY categoria`, [semanas]),
  ])
  const est = ESTADOS_CAPITAL.map(e => porEstado.rows.find(r => r.estado === e) || { estado: e, n: 0, com_capital: 0, declarado: 0, com_confirmado: 0, confirmado: 0, com_investido: 0, investido: 0 })
  const soma = k => est.reduce((s, r) => s + (r[k] || 0), 0)
  const totalInv = investidos.rows.reduce((s, r) => s + r.valor, 0)
  const top3 = investidos.rows.slice(0, 3).reduce((s, r) => s + r.valor, 0)
  const linhasCalls = CAT_CALLS.map(([tipo, cats]) => {
    const rs = calls.rows.filter(r => cats.includes(r.categoria))
    return { tipo, agendadas: rs.reduce((s, r) => s + r.agendadas, 0), concluidas: rs.reduce((s, r) => s + r.concluidas, 0), faltas: rs.reduce((s, r) => s + r.faltas, 0) }
  })
  const tot = linhasCalls.reduce((a, r) => ({ agendadas: a.agendadas + r.agendadas, concluidas: a.concluidas + r.concluidas, faltas: a.faltas + r.faltas }), { agendadas: 0, concluidas: 0, faltas: 0 })
  return {
    capital: {
      por_estado: est,
      total: { n: soma('n'), com_capital: soma('com_capital'), declarado: soma('declarado'), com_confirmado: soma('com_confirmado'), confirmado: soma('confirmado'), com_investido: soma('com_investido'), investido: soma('investido') },
      investidos: investidos.rows.map(r => ({ ...r, pct: totalInv ? Math.round(r.valor / totalInv * 1000) / 10 : 0 })),
      total_investido: totalInv,
      concentracao_top3: totalInv ? Math.round(top3 / totalInv * 1000) / 10 : null,
    },
    disciplina: {
      follow_atraso: atraso.rows,
      sem_acao: ['Por contactar', 'Follow Up', 'Aguardar Oportunidades'].map(e => ({ estado: e, n: semAcao.rows.find(r => r.estado === e)?.n || 0 })),
      incompletas: incompletas.rows[0],
      calls: { semanas, linhas: linhasCalls, total: tot },
    },
  }
}

// Painel PRC-2 v1.6 (30/12/2026): métricas de Dashboard > Comercial > Investidores.
// • Capital disponível = capital_confirmado com data_capital_confirmado (sem data não conta).
// • Investidores fechados = capital disponível confirmado no ano; meta 12 (trimestres 1/3/4/4).
// • Negócios em curso = imóveis com proposta aceite, fora de estados de perda/fecho.
// • Investidores por negócio = total do Matching investidores (matchInvestidores).
// • Tempo até confirmado = dias úteis (seg-sex, sem feriados) entre proposta aceite e
//   data_aceite_investidor; sem esta data conta até hoje (em curso).
export const METAS_PRC2 = { fechados_ano: 12, trimestres: [1, 3, 4, 4], cobertura_pct: 100, investidores_negocio: 5, dias_uteis_confirmado: 7, pct_no_prazo: 90, contactos_semana: 10, novos_semana: 15, links_semana: 20 }
const ESTADOS_FORA = ['Não interessa', 'Descartado', 'Vendido', 'Concluído', 'Concluido', 'Perdido']
const RE_DATA = '^\\d{4}-\\d{2}-\\d{2}'
const CAT_CLOSE = 'Apresentação de Negócio a Investidores'
const CAT_FOLLOW_TODOS = ['Follow-up de Investidores', 'Follow Up Investidores']

function diasUteis(de, ate) {
  const a = new Date(`${de}T00:00:00Z`), b = new Date(`${ate}T00:00:00Z`)
  if (!(a < b)) return 0
  let n = 0
  for (const d = new Date(a); d < b;) { d.setUTCDate(d.getUTCDate() + 1); const w = d.getUTCDay(); if (w && w !== 6) n++ }
  return n
}

export async function painelPrc2(pool, { semanas = 8 } = {}) {
  const ano = Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Lisbon', year: 'numeric' }).format(new Date()))
  const hoje = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Lisbon' }).format(new Date())
  const [fechados, capital, negocios, invsMatch, semanal, follow, outras, metas] = await Promise.all([
    pool.query(`SELECT id, nome, capital_confirmado::float AS valor, left(data_capital_confirmado::text, 10) AS data
      FROM investidores WHERE capital_confirmado > 0 AND data_capital_confirmado::text ~ $1
        AND left(data_capital_confirmado::text, 4) = $2 ORDER BY data_capital_confirmado`, [RE_DATA, String(ano)]),
    pool.query(`SELECT COALESCE(sum(capital_confirmado) FILTER (WHERE data_capital_confirmado::text ~ $1), 0)::float AS disponivel,
        count(*) FILTER (WHERE data_capital_confirmado::text ~ $1)::int AS com_data,
        count(*) FILTER (WHERE NOT COALESCE(data_capital_confirmado::text, '') ~ $1)::int AS sem_data
      FROM investidores WHERE capital_confirmado > 0 AND status <> 'Descartado'`, [RE_DATA]),
    pool.query(`SELECT * FROM imoveis WHERE data_proposta_aceite::text ~ $1 AND COALESCE(estado, '') <> ALL($2)
      ORDER BY data_proposta_aceite`, [RE_DATA, ESTADOS_FORA]),
    pool.query(`SELECT * FROM investidores WHERE status = ANY($1)`, [ESTADOS_MATCHING]),
    pool.query(`
      WITH s AS (
        SELECT generate_series(date_trunc('week', (now() AT TIME ZONE 'Europe/Lisbon')::date) - ($1::int - 1) * interval '7 days',
                               date_trunc('week', (now() AT TIME ZONE 'Europe/Lisbon')::date), interval '7 days')::date AS ini
      )
      SELECT to_char(s.ini, 'YYYY-MM-DD') AS semana,
        (SELECT count(*) FROM investidores i WHERE i.data_primeiro_contacto ~ $2 AND i.status <> ALL($3)
           AND date_trunc('week', left(i.data_primeiro_contacto, 10)::date)::date = s.ini)::int AS contactos,
        (SELECT count(*) FROM investidores i WHERE i.created_at ~ $2
           AND date_trunc('week', left(i.created_at, 10)::date)::date = s.ini)::int AS novos,
        (SELECT count(*) FROM investidores i WHERE i.landing_enviada_em::text ~ $2
           AND date_trunc('week', left(i.landing_enviada_em::text, 10)::date)::date = s.ini)::int AS links,
        (SELECT count(*) FROM investidores i WHERE i.landing_enviada_em::text ~ $2
           AND date_trunc('week', left(i.landing_enviada_em::text, 10)::date)::date = s.ini
           AND i.status NOT IN ('Enviada mensagem landing page', 'Descartado'))::int AS links_resposta
      FROM s ORDER BY s.ini`, [semanas, RE_DATA, NAO_CONTACTADO]),
    pool.query(`SELECT count(*)::int AS total,
        count(*) FILTER (WHERE NULLIF(data_proxima_acao, '') IS NULL OR left(data_proxima_acao, 10) < $1)::int AS sem_passo
      FROM investidores WHERE status = 'Follow Up'`, [hoje]),
    pool.query(`SELECT count(*)::int AS registados,
        count(*) FILTER (WHERE status <> ALL($1) AND NOT (status = 'Descartado' AND classificacao IS NULL AND NULLIF(data_ultimo_contacto, '') IS NULL))::int AS contactados,
        count(*) FILTER (WHERE status IN ('Aguardar Oportunidades', 'Parceria'))::int AS aguardar_parceria,
        count(*) FILTER (WHERE status = 'Aguardar Oportunidades')::int AS aguardar,
        count(*) FILTER (WHERE status = 'Parceria')::int AS parceria,
        count(*) FILTER (WHERE capital_confirmado > 0 AND data_capital_confirmado::text ~ $2)::int AS confirmados,
        count(*) FILTER (WHERE status NOT IN ('Descartado', 'Enviada mensagem landing page'))::int AS ativos,
        count(*) FILTER (WHERE status NOT IN ('Descartado', 'Enviada mensagem landing page') AND (NULLIF(btrim(classificacao), '') IS NULL
          OR NULLIF(btrim(telemovel), '') IS NULL OR COALESCE(capital_max, 0) = 0 OR NULLIF(btrim(origem), '') IS NULL))::int AS incompletos,
        COALESCE(sum(capital_max) FILTER (WHERE status IN ('Follow Up', 'Aguardar Oportunidades', 'Parceria')), 0)::float AS declarado,
        COALESCE(sum(capital_confirmado) FILTER (WHERE status <> 'Descartado' AND data_capital_confirmado::text ~ $2), 0)::float AS confirmado,
        COALESCE(sum(montante_investido), 0)::float AS investido,
        (SELECT round(avg(left(data_primeiro_contacto, 10)::date - left(created_at, 10)::date), 1)::float FROM investidores
          WHERE data_primeiro_contacto ~ $2 AND created_at ~ $2 AND left(data_primeiro_contacto, 10) >= left(created_at, 10)
            AND left(created_at, 10)::date >= current_date - 90) AS dias_primeiro,
        (SELECT count(*) FROM tarefas WHERE categoria = $3 AND status IN ('Concluída', 'Concluida'))::int AS close_feitas,
        (SELECT count(*) FROM tarefas WHERE categoria = $3 AND inicio ~ $2 AND left(inicio, 10) <= to_char(current_date, 'YYYY-MM-DD'))::int AS close_marcadas,
        (SELECT count(*) FROM tarefas WHERE categoria = $3 AND status = 'Não compareceu')::int AS no_shows,
        (SELECT count(*) FROM tarefas WHERE categoria = ANY($4) AND status IN ('Concluída', 'Concluida') AND inicio ~ $2
          AND date_trunc('week', left(inicio, 10)::date) = date_trunc('week', current_date))::int AS cold_semana,
        (SELECT count(*) FROM tarefas WHERE categoria = ANY($5) AND status IN ('Concluída', 'Concluida') AND inicio ~ $2
          AND date_trunc('week', left(inicio, 10)::date) = date_trunc('week', current_date))::int AS follow_semana,
        (SELECT count(*) FROM investidor_gravacoes WHERE analise->'conformidade'->>'percentagem_fala_quem_liga' ~ '^[0-9]+$')::int AS fala_n,
        (SELECT count(*) FROM investidor_gravacoes WHERE analise->'conformidade'->>'percentagem_fala_quem_liga' ~ '^[0-9]+$'
          AND (analise->'conformidade'->>'percentagem_fala_quem_liga')::int <= 30)::int AS fala_ok,
        (SELECT count(*) FROM investidor_gravacoes WHERE tipo_chamada = 'oportunidade' AND analise->'conformidade'->>'interesse_confirmado' IN ('true', 'false'))::int AS interesse_n,
        (SELECT count(*) FROM investidor_gravacoes WHERE tipo_chamada = 'oportunidade' AND analise->'conformidade'->>'interesse_confirmado' = 'true')::int AS interesse_ok,
        (SELECT count(*) FROM investidor_gravacoes WHERE tipo_chamada = 'close_call' AND analise->'conformidade'->>'decisor_presente' IN ('true', 'false'))::int AS decisor_n,
        (SELECT count(*) FROM investidor_gravacoes WHERE tipo_chamada = 'close_call' AND analise->'conformidade'->>'decisor_presente' = 'true')::int AS decisor_ok

      FROM investidores
`, [NAO_CONTACTADO, RE_DATA, CAT_CLOSE, CAT_COLD, CAT_FOLLOW_TODOS]),
    lerMetas(pool),
  ])
  const valorNegocio = (im) => Number(im.valor_proposta || im.ask_price || 0) + Number(im.custo_estimado_obra || 0)
  const lista = negocios.rows.map((im) => {
    const fim = im.data_aceite_investidor ? String(im.data_aceite_investidor).slice(0, 10) : null
    return {
      id: im.id, nome: im.nome, modelo: im.modelo_negocio || null, necessario: valorNegocio(im),
      proposta_aceite: String(im.data_proposta_aceite).slice(0, 10), investidor_confirmado: fim,
      dias_uteis: diasUteis(String(im.data_proposta_aceite).slice(0, 10), fim || hoje), em_curso: !fim,
      matching: matchInvestidores(im, invsMatch.rows, REGIAO_EQUIVALENTES).total,
    }
  })
  const necessario = lista.filter(n => n.em_curso).reduce((s, n) => s + n.necessario, 0)
  const trimestres = [0, 0, 0, 0]
  for (const f of fechados.rows) trimestres[Math.floor((Number(f.data.slice(5, 7)) - 1) / 3)]++
  const c = capital.rows[0]
  const fechadosNeg = lista.filter(n => !n.em_curso)
  return {
    ano, hoje, metas: { ...METAS_PRC2,
      contactos_semana: metas.contactos_sucesso_semana ?? METAS_PRC2.contactos_semana,
      novos_semana: metas.novos_investidores_semana ?? METAS_PRC2.novos_semana },
    fechados: { total: fechados.rows.length, trimestres, lista: fechados.rows },
    cobertura: { disponivel: c.disponivel, necessario, pct: necessario > 0 ? Math.round(c.disponivel / necessario * 100) : null },
    negocios: lista,
    tempo_confirmado: {
      no_prazo: fechadosNeg.filter(n => n.dias_uteis <= METAS_PRC2.dias_uteis_confirmado).length,
      fechados: fechadosNeg.length,
    },
    semanal: semanal.rows,
    disciplina: { follow_total: follow.rows[0].total, sem_passo: follow.rows[0].sem_passo,
      capital_com_data: c.com_data, capital_sem_data: c.sem_data },
    outras: outras.rows[0],
  }
}
