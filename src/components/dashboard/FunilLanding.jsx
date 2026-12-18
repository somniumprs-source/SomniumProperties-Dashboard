import { Bloco, Numeros, fmtNum, fmtPct } from './_shared.jsx'

// Funil da landing page (SOP-3.1): fichas criadas na Ficha Rápida de CRM >
// Investidores, contadas pela data de envio dentro do período do Dashboard.
const pct = (v) => (v == null ? '—' : fmtPct(v))
const dataPT = (iso) => iso ? iso.slice(8, 10) + '/' + iso.slice(5, 7) : ''

function Tile({ label, valor, sub, tone = 'text-ink' }) {
  return (
    <div className="bg-surface-raised rounded-xl border border-line p-4">
      <p className="text-xs text-ink-muted">{label}</p>
      <p className={`text-2xl font-bold mt-1 ${tone}`}>{valor}</p>
      {sub && <p className="text-[11px] text-ink-muted mt-0.5">{sub}</p>}
    </div>
  )
}

export function FunilLanding({ dados: d, nota, acao }) {
  return (
    <Bloco titulo="Landing page (SOP-3.1)" nota={nota ? `${nota} · pela data de envio` : 'pela data de envio'} acao={acao}>
      <Numeros>
        <Tile label="Mensagens enviadas" valor={fmtNum(d?.enviadas)} sub="fichas criadas na Ficha Rápida" />
        <Tile label="Responderam" valor={fmtNum(d?.responderam)} sub="preencheram a landing page" tone="text-green-700" />
        <Tile label="Taxa de resposta" valor={pct(d?.taxa)} sub="responderam ÷ (responderam + descartadas)" tone="text-indigo-700" />
        <Tile label="À espera" valor={fmtNum(d?.espera)} sub="dentro dos 14 dias" tone="text-amber-700" />
        <Tile label="Descartadas" valor={fmtNum(d?.descartadas)} sub="14 dias sem preencher" tone="text-red-700" />
      </Numeros>

      <div className="grid md:grid-cols-2 gap-4 mt-4">
        <div>
          <p className="text-xs font-semibold text-ink mb-2">Por canal</p>
          {!d?.canais?.length ? <p className="text-xs text-ink-muted">Sem envios no período.</p> : (
            <table className="w-full text-sm">
              <thead><tr className="text-xs text-ink-muted text-left"><th className="py-1">Canal</th><th>Enviadas</th><th>Responderam</th><th>À espera</th><th>Taxa</th></tr></thead>
              <tbody>{d.canais.map(c => (
                <tr key={c.canal} className="border-t border-line">
                  <td className="py-1.5 text-ink">{c.canal}</td><td>{c.enviadas}</td>
                  <td className="text-green-700">{c.responderam}</td><td className="text-amber-700">{c.espera}</td>
                  <td className="text-indigo-700">{pct(c.taxa)}</td>
                </tr>))}
              </tbody>
            </table>
          )}
        </div>
        <div>
          <p className="text-xs font-semibold text-ink mb-2">Por semana de envio (sessão de sábado)</p>
          {!d?.semanas?.length ? <p className="text-xs text-ink-muted">Sem envios no período.</p> : (
            <div className="space-y-1.5">
              {d.semanas.map(s => (
                <div key={s.semana} className="flex items-center gap-2 text-xs">
                  <span className="w-12 text-ink-muted">{dataPT(s.semana)}</span>
                  <div className="flex-1 h-4 rounded bg-surface flex overflow-hidden" title={`${s.responderam} responderam · ${s.espera} à espera · ${s.descartadas} descartadas`}>
                    <div className="bg-green-500" style={{ width: `${(s.responderam / s.enviadas) * 100}%` }} />
                    <div className="bg-amber-300" style={{ width: `${(s.espera / s.enviadas) * 100}%` }} />
                    <div className="bg-red-300" style={{ width: `${(s.descartadas / s.enviadas) * 100}%` }} />
                  </div>
                  <span className="w-28 text-ink-muted text-right">{s.responderam} de {s.enviadas} ({pct(s.taxa)})</span>
                </div>
              ))}
              <p className="text-[11px] text-ink-muted pt-1">
                <span className="inline-block w-2 h-2 bg-green-500 mr-1" />responderam
                <span className="inline-block w-2 h-2 bg-amber-300 ml-3 mr-1" />à espera
                <span className="inline-block w-2 h-2 bg-red-300 ml-3 mr-1" />descartadas
              </p>
            </div>
          )}
        </div>
      </div>
    </Bloco>
  )
}
