// SOP-2.1: envios da landing page a investidores (Ficha Rápida em CRM > Investidores).
// Partilhado entre o frontend, o Express (dev) e as Edge Functions (produção).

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
