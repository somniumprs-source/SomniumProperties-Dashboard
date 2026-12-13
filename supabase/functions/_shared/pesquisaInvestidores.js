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
  return { sessao_anterior: anterior?.inicio || null, pendentes }
}
