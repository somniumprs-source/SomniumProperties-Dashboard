// SOP-2.1: sessão semanal "Pesquisa de Investidores".
// Na tarefa guardam-se, em metricas, os nomes a quem foi enviado o link da
// landing page (enviados), os que receberam a 2.ª mensagem (segundas) e os
// marcados à mão como já tendo preenchido (ja_preencheu). Partilhado entre o
// Express (dev) e a Edge Function dashboard (produção).

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean)

// Correspondência aproximada: o nome no Skool/WhatsApp raramente é igual ao
// da landing page. Primeiro nome igual e, se ambos tiverem apelido, último
// nome igual (ou um ser a inicial do outro).
export function nomesCorrespondem(a, b) {
  const x = norm(a), y = norm(b)
  if (!x.length || !y.length || x[0] !== y[0]) return false
  if (x.length === 1 || y.length === 1) return true
  const ux = x[x.length - 1], uy = y[y.length - 1]
  return ux === uy || (ux.length === 1 && uy.startsWith(ux)) || (uy.length === 1 && ux.startsWith(uy))
}

// Os números da sessão são contados a partir das listas.
export function contarMetricas(m = {}) {
  const enviados = Array.isArray(m.enviados) ? m.enviados.filter(e => e?.nome?.trim()) : []
  const segundas = Array.isArray(m.segundas) ? m.segundas : []
  return {
    ...m,
    enviados,
    segundas,
    links_skool: enviados.filter(e => e.canal === 'Skool').length,
    links_whatsapp: enviados.filter(e => e.canal === 'WhatsApp').length,
    segundas_mensagens: segundas.length,
  }
}

// Funil da landing page para o Dashboard (Comercial > Investidores).
// Conta as fichas pela data de envio (landing_enviada_em) dentro de [de, ate].
// À espera = ainda no estado; descartadas = descarte automático dos 14 dias;
// responderam = todas as outras (preencheram e seguiram no pipeline).
export async function funilLanding(pool, de, ate) {
  const { rows } = await pool.query(
    `SELECT origem,
            (landing_enviada_em - ((EXTRACT(DOW FROM landing_enviada_em)::int + 1) % 7))::text AS semana,
            CASE WHEN status = 'Enviada mensagem landing page' THEN 'espera'
                 WHEN status = 'Descartado' AND motivo_inatividade LIKE 'Não preencheu a landing page%' THEN 'descartada'
                 ELSE 'respondeu' END AS fim
       FROM investidores
      WHERE landing_enviada_em >= $1::date AND landing_enviada_em <= $2::date`, [de, ate])
  const vazio = () => ({ enviadas: 0, responderam: 0, espera: 0, descartadas: 0 })
  const soma = (o, r) => { o.enviadas++; if (r.fim === 'espera') o.espera++; else if (r.fim === 'descartada') o.descartadas++; else o.responderam++ }
  const total = vazio(), canais = {}, semanas = {}
  for (const r of rows) {
    soma(total, r)
    soma(canais[r.origem || 'Outro'] ||= vazio(), r)
    soma(semanas[r.semana] ||= vazio(), r)
  }
  const taxa = (o) => (o.responderam + o.descartadas ? Math.round(o.responderam / (o.responderam + o.descartadas) * 1000) / 10 : null)
  return {
    ...total, taxa: taxa(total),
    canais: Object.entries(canais).map(([canal, o]) => ({ canal, ...o, taxa: taxa(o) })).sort((a, b) => b.enviadas - a.enviadas),
    semanas: Object.entries(semanas).map(([semana, o]) => ({ semana, ...o, taxa: taxa(o) })).sort((a, b) => a.semana.localeCompare(b.semana)),
  }
}

// Fichas criadas na Ficha Rápida (CRM > Investidores) que contam para a sessão
// que começa em `inicio`: envios desse dia até à véspera da sessão seguinte.
// Conta pela data de envio, por isso não muda quando a pessoa passa de estado.
export async function perfisDaSessao(pool, inicio) {
  const dia = String(inicio || '').slice(0, 10)
  if (!dia) return { skool: 0, whatsapp: 0 }
  const { rows: [r] } = await pool.query(
    `SELECT count(*) FILTER (WHERE origem = 'Skool')::int AS skool,
            count(*) FILTER (WHERE origem = 'Grupos Whatsapp')::int AS whatsapp
       FROM investidores
      WHERE landing_enviada_em >= $1::date AND landing_enviada_em < ($1::date + 7)`, [dia])
  return { skool: r?.skool || 0, whatsapp: r?.whatsapp || 0 }
}

// Números da tarefa = nomes escritos na tarefa + fichas da Ficha Rápida.
export async function metricasComPerfis(pool, tarefaId, m) {
  const base = contarMetricas(m)
  const { rows: [t] } = await pool.query('SELECT inicio FROM tarefas WHERE id = $1', [tarefaId])
  const p = await perfisDaSessao(pool, t?.inicio)
  return { ...base, links_skool: base.links_skool + p.skool, links_whatsapp: base.links_whatsapp + p.whatsapp, perfis_skool: p.skool, perfis_whatsapp: p.whatsapp }
}

// Quem recebeu o link na sessão anterior e não aparece no CRM.
export async function pendentesSegundaMensagem(pool, tarefaId) {
  const { rows: [atual] } = await pool.query('SELECT id, inicio, metricas FROM tarefas WHERE id = $1', [tarefaId])
  if (!atual) return null
  const { rows: [anterior] } = await pool.query(
    `SELECT id, inicio, metricas FROM tarefas
      WHERE origem_campo = 'pesquisa_investidores' AND inicio < $1
      ORDER BY inicio DESC LIMIT 1`, [atual.inicio])
  const marcados = new Set([...(atual.metricas?.ja_preencheu || []), ...(anterior?.metricas?.ja_preencheu || [])])

  // Fichas criadas na Ficha Rápida em lote (CRM > Investidores): enviadas nos
  // 7 dias antes desta sessão e ainda sem preencher a landing page.
  const dia = String(atual.inicio).slice(0, 10)
  const { rows: perfis } = await pool.query(
    `SELECT nome, origem, landing_onde FROM investidores
      WHERE status = 'Enviada mensagem landing page'
        AND landing_enviada_em >= ($1::date - 7) AND landing_enviada_em < $1::date
      ORDER BY landing_enviada_em, nome`, [dia])
  const pendentes = perfis
    .filter(p => !marcados.has(p.nome))
    .map(p => ({ nome: p.nome, canal: p.origem === 'Grupos Whatsapp' ? 'WhatsApp' : p.origem, local: p.landing_onde }))

  // Nomes escritos na própria tarefa (forma antiga), que não estão no CRM.
  const enviados = anterior?.metricas?.enviados || []
  if (enviados.length) {
    const desde = String(anterior.inicio).slice(0, 10)
    const { rows: novos } = await pool.query('SELECT nome FROM investidores WHERE created_at >= $1', [desde])
    for (const e of enviados) {
      if (e?.nome && !marcados.has(e.nome) && !novos.some(i => nomesCorrespondem(e.nome, i.nome))
        && !pendentes.some(p => p.nome === e.nome)) pendentes.push(e)
    }
  }
  return { sessao_anterior: anterior?.inicio || null, pendentes, perfis_sessao: await perfisDaSessao(pool, atual.inicio) }
}
