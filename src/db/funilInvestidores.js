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
             count(*) FILTER (WHERE status = 'Aguardar Oportunidades' AND COALESCE(teste_compromisso, 'por_confirmar') = 'por_confirmar')::int AS teste_por_confirmar,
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
