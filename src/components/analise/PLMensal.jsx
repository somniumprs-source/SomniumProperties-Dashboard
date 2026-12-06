import { useEffect, useState } from 'react'
import { Download } from 'lucide-react'
import { apiFetch } from '../../lib/api.js'
import { useToast } from '../ui/Toast.jsx'
import { friendlyError } from '../../lib/friendlyError.js'
import { MESES_CURTOS } from './MesesReferencia.jsx'

const fmt = v => !v ? '–' : new Intl.NumberFormat('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: 'always' }).format(v)
const fmtE = v => `${new Intl.NumberFormat('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: 'always' }).format(v || 0)} €`
const ESTADO = {
  ok: ['bg-success', 'Pago e documentado'],
  doc: ['bg-warning', 'Pago, falta fatura'],
  doc_por_pagar: ['bg-danger', 'Por pagar (com fatura)'],
  due: ['bg-danger', 'Por pagar'],
  previsto: ['bg-line', 'Previsto'],
}
const sinal = v => v < 0 ? 'text-danger' : v > 0 ? 'text-success' : ''

export function PLMensal() {
  const toast = useToast()
  const [ano, setAno] = useState(new Date().getFullYear())
  const [previsto, setPrevisto] = useState(false)
  const [d, setD] = useState(null)
  const [erro, setErro] = useState(null)
  const [sel, setSel] = useState(null) // { tipo: 'r'|'d', cat, i }
  const [exportando, setExportando] = useState(false)

  useEffect(() => {
    let vivo = true
    setD(null)
    apiFetch(`/api/financeiro/pl-mensal?ano=${ano}${previsto ? '&previsto=1' : ''}`)
      .then(r => r.json())
      .then(j => { if (!vivo) return; if (j.error) throw new Error(j.error); setD(j); setErro(null) })
      .catch(e => vivo && setErro(e.message))
    return () => { vivo = false }
  }, [ano, previsto])

  if (erro) return <div className="text-sm text-danger py-8 text-center">Não foi possível calcular o P&amp;L mensal: {erro}</div>
  if (!d) return <div className="text-center text-ink-muted py-12 text-sm">A calcular o P&amp;L mensal...</div>

  const catsD = [...new Set([...Object.keys(d.despesas), ...Object.keys(d.previsto)])]
  const valD = (cat, i) => (d.despesas[cat]?.[i] || 0) + (d.previsto[cat]?.[i] || 0)
  const totCat = (cat, tipo) => MESES_CURTOS.reduce((s, _, i) => s + (tipo === 'r' ? d.receitas[cat][i] : valD(cat, i)), 0)
  const mesAtual = d.ano === new Date().getFullYear() ? new Date().getMonth() : 11
  const mesesDecorridos = d.ano < new Date().getFullYear() ? 12 : mesAtual + 1
  const mediaDesp = d.totalDespesas.slice(0, mesesDecorridos).reduce((s, v) => s + v, 0) / (mesesDecorridos || 1)
  const melhor = d.resultadoAntesIRC.reduce((b, v, i) => (v > b.v ? { v, i } : b), { v: -Infinity, i: -1 })
  const max = Math.max(1, ...d.totalReceitas, ...d.totalDespesas)
  const nNeg = new Set(Object.keys(d.detalhe).filter(k => k.startsWith('r|')).flatMap(k => d.detalhe[k].map(x => x.id))).size

  const itens = sel ? [
    ...(d.detalhe[`${sel.tipo}|${sel.cat}|${sel.i}`] || []),
    ...(sel.tipo === 'd' ? d.detalhe[`p|${sel.cat}|${sel.i}`] || [] : []),
  ] : []

  async function exportar() {
    setExportando(true)
    try {
      const { default: ExcelJS } = await import('exceljs')
      const wb = new ExcelJS.Workbook()
      const ws = wb.addWorksheet(`P&L ${d.ano}`)
      ws.columns = [{ width: 34 }, ...MESES_CURTOS.map(() => ({ width: 12 })), { width: 14 }]
      ws.addRow([`Somnium Properties: P&L mensal ${d.ano}${previsto ? ' (real + previsto)' : ' (real)'}`]).font = { bold: true, size: 13 }
      ws.addRow([`Gerado em ${new Date().toLocaleDateString('pt-PT')}. Receitas no mês recebido; despesas repartidas pelos meses de referência.`]).font = { italic: true, size: 9 }
      ws.addRow([])
      const head = ws.addRow(['Rubrica', ...MESES_CURTOS, `Total ${d.ano}`])
      head.font = { bold: true, color: { argb: 'FFFFFFFF' } }
      head.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0D0D0D' } } })
      const linha = (nome, arr, estilo) => {
        const r = ws.addRow([nome, ...arr.map(v => Math.round(v * 100) / 100), Math.round(arr.reduce((s, v) => s + v, 0) * 100) / 100])
        if (estilo === 'tot') { r.font = { bold: true }; r.eachCell(c => { c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF4F4F4' } } }) }
        if (estilo === 'sec') r.font = { bold: true, color: { argb: 'FF8A8A8A' } }
        return r
      }
      ws.addRow(['RECEITAS']).font = { bold: true, color: { argb: 'FF8A8A8A' } }
      for (const c of Object.keys(d.receitas)) linha(`  ${c}`, d.receitas[c])
      linha('Total receitas', d.totalReceitas, 'tot')
      ws.addRow(['DESPESAS DA EMPRESA']).font = { bold: true, color: { argb: 'FF8A8A8A' } }
      for (const c of catsD) linha(`  ${c}`, MESES_CURTOS.map((_, i) => valD(c, i)))
      linha('Total despesas', d.totalDespesas, 'tot')
      linha('Resultado antes de IRC', d.resultadoAntesIRC, 'tot')
      linha('IRC estimado', d.irc.map(v => -v))
      linha('Resultado líquido', d.resultadoLiquido, 'tot')
      const acc = ws.addRow(['Resultado acumulado', ...d.resultadoAcumulado.map(v => Math.round(v * 100) / 100), ''])
      acc.font = { italic: true }
      ws.eachRow((r, n) => { if (n > 4) r.eachCell((c, col) => { if (col > 1) c.numFmt = '#,##0.00;[Red]-#,##0.00' }) })
      ws.addRow([])
      ws.addRow([`IRC estimado: ${d.irc_taxas.pme * 100}% até ${d.irc_taxas.limitePme.toLocaleString('pt-PT')} € e ${d.irc_taxas.geral * 100}% no excedente, sobre o resultado acumulado. Sem derrama nem tributações autónomas: valor indicativo.`]).font = { italic: true, size: 9 }

      const ws2 = wb.addWorksheet('Detalhe')
      ws2.columns = [{ header: 'Tipo', width: 10 }, { header: 'Rubrica', width: 22 }, { header: 'Mês', width: 8 }, { header: 'Movimento', width: 42 }, { header: 'Fornecedor', width: 24 }, { header: 'Data', width: 12 }, { header: 'Valor total', width: 12 }, { header: 'Parte do mês', width: 13 }, { header: 'Estado', width: 22 }]
      ws2.getRow(1).font = { bold: true }
      for (const [k, arr] of Object.entries(d.detalhe)) {
        const [t, cat, i] = k.split('|')
        for (const x of arr) ws2.addRow([t === 'r' ? 'Receita' : t === 'p' ? 'Previsto' : 'Despesa', cat, MESES_CURTOS[+i], x.movimento, x.fornecedor || '', x.data || '', x.valor, x.parte ?? x.valor, ESTADO[x.estado]?.[1] || ''])
      }
      ws2.getColumn(7).numFmt = '#,##0.00'; ws2.getColumn(8).numFmt = '#,##0.00'

      const buf = await wb.xlsx.writeBuffer()
      const url = URL.createObjectURL(new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
      const a = document.createElement('a')
      a.href = url; a.download = `PL_Mensal_Somnium_${d.ano}.xlsx`
      document.body.appendChild(a); a.click(); a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (e) { toast(friendlyError(e.message || 'Não foi possível exportar.'), 'error') }
    finally { setExportando(false) }
  }

  const Celula = ({ tipo, cat, i, v, fut }) => {
    const ativo = sel && sel.tipo === tipo && sel.cat === cat && sel.i === i
    return (
      <td onClick={() => v && setSel(ativo ? null : { tipo, cat, i })}
        className={`py-2 px-2 text-right whitespace-nowrap ${v ? 'cursor-pointer hover:bg-surface-muted' : 'text-ink-muted/40'} ${fut ? 'italic text-ink-muted' : ''} ${ativo ? 'bg-brand-gold/15 ring-1 ring-brand-gold' : ''}`}>
        {fmt(v)}
      </td>
    )
  }

  return (
    <div className="bg-surface-raised rounded-xl border border-line shadow-xs p-5">
      <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
        <h2 className="text-base font-semibold text-ink">Demonstração de resultados mensal</h2>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex border border-line rounded-lg overflow-hidden text-xs">
            {[[false, 'Real'], [true, 'Real + previsto']].map(([v, l]) => (
              <button key={l} onClick={() => setPrevisto(v)} className={`px-3 py-1.5 ${previsto === v ? 'bg-surface-muted font-semibold text-ink' : 'text-ink-muted'} ${v ? 'border-l border-line' : ''}`}>{l}</button>
            ))}
          </div>
          <div className="flex border border-line rounded-lg overflow-hidden text-xs">
            {[ano - 1, ano, ano + 1].filter(a => a <= new Date().getFullYear()).map(a => (
              <button key={a} onClick={() => setAno(a)} className={`px-3 py-1.5 num ${a === ano ? 'bg-surface-muted font-semibold text-ink' : 'text-ink-muted'} border-l border-line first:border-l-0`}>{a}</button>
            ))}
          </div>
          <button onClick={exportar} disabled={exportando} className="flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-lg border border-line text-ink hover:bg-surface-muted disabled:opacity-60">
            <Download className="w-3.5 h-3.5" />{exportando ? 'A preparar...' : 'Exportar Excel'}
          </button>
        </div>
      </div>

      {/* Indicadores */}
      <div className="grid grid-cols-2 lg:grid-cols-5 border border-line rounded-lg mb-5 num">
        {[
          [`Receitas ${previsto ? d.ano : 'YTD'}`, fmtE(d.totais.receitas), `${nNeg} negócio(s) com recebimentos`, ''],
          [`Despesas ${previsto ? d.ano : 'YTD'}`, fmtE(d.totais.despesas), 'empresa, sem obra', ''],
          ['Resultado antes de IRC', fmtE(d.totais.resultadoAntesIRC), `IRC estimado ${fmtE(d.totais.irc)}`, sinal(d.totais.resultadoAntesIRC)],
          ['Média mensal de despesas', fmtE(mediaDesp), `${mesesDecorridos} mês(es)`, ''],
          ['Melhor mês', melhor.i >= 0 && melhor.v > 0 ? MESES_CURTOS[melhor.i] : '—', melhor.v > 0 ? `+${fmtE(melhor.v)}` : 'sem meses positivos', ''],
        ].map(([l, v, s, c], i) => (
          <div key={l} className={`px-4 py-3 ${i ? 'lg:border-l' : ''} border-line ${i % 2 ? 'max-lg:border-l' : ''} ${i >= 2 ? 'max-lg:border-t' : ''}`}>
            <div className="text-[11px] uppercase tracking-wide text-ink-muted">{l}</div>
            <div className={`text-xl font-semibold mt-0.5 ${c || 'text-ink'}`}>{v}</div>
            <div className="text-xs text-ink-muted">{s}</div>
          </div>
        ))}
      </div>

      {/* Gráfico */}
      <div className="border border-line rounded-lg px-4 pt-3 pb-2 mb-5">
        <div className="flex flex-wrap justify-between gap-2 text-[11px] uppercase tracking-wide text-ink-muted">
          <span>Receitas e despesas por mês</span>
          <span className="flex gap-3 normal-case tracking-normal"><span className="flex items-center gap-1"><i className="w-2.5 h-2.5 rounded-sm bg-success" />Receitas</span><span className="flex items-center gap-1"><i className="w-2.5 h-2.5 rounded-sm bg-brand-gold" />Despesas</span>{previsto && <span className="flex items-center gap-1"><i className="w-2.5 h-2.5 rounded-sm border border-brand-gold bg-brand-gold/30" />Previsto</span>}</span>
        </div>
        <div className="grid grid-cols-12 gap-2 h-36 items-end mt-3">
          {MESES_CURTOS.map((m, i) => {
            const real = Object.values(d.despesas).reduce((s, a) => s + a[i], 0)
            const prev = d.totalDespesas[i] - real
            return (
              <div key={m} className="relative h-full" title={`${m}: receitas ${fmtE(d.totalReceitas[i])} · despesas ${fmtE(d.totalDespesas[i])}`}>
                {d.totalReceitas[i] > 0 && <i className="absolute bottom-0 left-[12%] right-[52%] bg-success rounded-sm" style={{ height: `${d.totalReceitas[i] / max * 100}%` }} />}
                <i className="absolute bottom-0 left-[52%] right-[12%] bg-brand-gold rounded-sm" style={{ height: `${real / max * 100}%` }} />
                {prev > 0 && <i className="absolute left-[52%] right-[12%] border border-brand-gold bg-brand-gold/30 rounded-sm" style={{ bottom: `${real / max * 100}%`, height: `${prev / max * 100}%` }} />}
              </div>
            )
          })}
        </div>
        <div className="grid grid-cols-12 gap-2 text-[11px] text-ink-muted text-center mt-1">{MESES_CURTOS.map(m => <span key={m}>{m}</span>)}</div>
      </div>

      {/* Tabela */}
      <div className="overflow-x-auto">
        <table className="min-w-full text-sm num">
          <thead>
            <tr className="bg-surface text-[11px] uppercase tracking-wide text-ink-muted">
              <th className="text-left font-semibold py-2.5 px-3 border-b border-line">Rubrica</th>
              {MESES_CURTOS.map(m => <th key={m} className="text-right font-semibold py-2.5 px-2 border-b border-line">{m}</th>)}
              <th className="text-right font-semibold py-2.5 px-3 border-b border-line">Total {d.ano}</th>
              <th className="text-right font-semibold py-2.5 px-2 border-b border-line">%</th>
            </tr>
          </thead>
          <tbody>
            <tr><td colSpan={15} className="pt-3 pb-1 px-3 text-[11px] font-bold uppercase tracking-wide text-ink-muted">Receitas</td></tr>
            {Object.keys(d.receitas).map(c => (
              <tr key={c} className="border-b border-line/50">
                <td className="py-2 pl-6 pr-3 text-ink">{c}</td>
                {MESES_CURTOS.map((_, i) => <Celula key={i} tipo="r" cat={c} i={i} v={d.receitas[c][i]} />)}
                <td className="py-2 px-3 text-right font-semibold">{fmt(totCat(c, 'r'))}</td><td />
              </tr>
            ))}
            {!Object.keys(d.receitas).length && <tr><td colSpan={15} className="py-2 pl-6 text-xs text-ink-muted">Sem recebimentos em {d.ano}.</td></tr>}
            <tr className="bg-surface font-semibold border-t border-line">
              <td className="py-2 px-3">Total receitas</td>{d.totalReceitas.map((v, i) => <td key={i} className="py-2 px-2 text-right">{fmt(v)}</td>)}<td className="py-2 px-3 text-right">{fmt(d.totais.receitas)}</td><td />
            </tr>
            <tr><td colSpan={15} className="pt-4 pb-1 px-3 text-[11px] font-bold uppercase tracking-wide text-ink-muted">Despesas da empresa</td></tr>
            {catsD.map(c => {
              const t = totCat(c, 'd')
              return (
                <tr key={c} className="border-b border-line/50">
                  <td className="py-2 pl-6 pr-3 text-ink">{c}</td>
                  {MESES_CURTOS.map((_, i) => <Celula key={i} tipo="d" cat={c} i={i} v={valD(c, i)} fut={!!d.previsto[c]?.[i] && !d.despesas[c]?.[i]} />)}
                  <td className="py-2 px-3 text-right font-semibold">{fmt(t)}</td>
                  <td className="py-2 px-2 text-right text-xs text-ink-muted">{d.totais.despesas ? `${Math.round(t / d.totais.despesas * 100)}%` : ''}</td>
                </tr>
              )
            })}
            <tr className="bg-surface font-semibold border-t border-line">
              <td className="py-2 px-3">Total despesas</td>{d.totalDespesas.map((v, i) => <td key={i} className="py-2 px-2 text-right">{fmt(v)}</td>)}<td className="py-2 px-3 text-right">{fmt(d.totais.despesas)}</td><td />
            </tr>
            <tr className="font-semibold border-t-2 border-line">
              <td className="py-2 px-3">Resultado antes de IRC</td>{d.resultadoAntesIRC.map((v, i) => <td key={i} className={`py-2 px-2 text-right ${sinal(v)}`}>{fmt(v)}</td>)}<td className={`py-2 px-3 text-right ${sinal(d.totais.resultadoAntesIRC)}`}>{fmt(d.totais.resultadoAntesIRC)}</td><td />
            </tr>
            <tr className="text-ink-muted">
              <td className="py-2 px-3" title="15% até 50.000 € e 19% no excedente, sobre o resultado acumulado do ano">IRC estimado</td>{d.irc.map((v, i) => <td key={i} className="py-2 px-2 text-right">{fmt(-v)}</td>)}<td className="py-2 px-3 text-right">{fmt(-d.totais.irc)}</td><td />
            </tr>
            <tr className="bg-brand-dark text-white font-bold">
              <td className="py-2.5 px-3">Resultado líquido</td>{d.resultadoLiquido.map((v, i) => <td key={i} className={`py-2.5 px-2 text-right ${v < 0 ? 'text-red-300' : v > 0 ? 'text-green-300' : ''}`}>{fmt(v)}</td>)}<td className={`py-2.5 px-3 text-right ${d.totais.resultadoLiquido < 0 ? 'text-red-300' : 'text-green-300'}`}>{fmt(d.totais.resultadoLiquido)}</td><td />
            </tr>
            <tr className="text-xs text-ink-muted">
              <td className="py-2 px-3">Resultado acumulado</td>{d.resultadoAcumulado.map((v, i) => <td key={i} className={`py-2 px-2 text-right ${sinal(v)}`}>{fmt(v)}</td>)}<td /><td />
            </tr>
          </tbody>
        </table>
      </div>
      <p className="text-xs text-ink-muted mt-3">
        Receitas no mês em que foram recebidas. Despesas repartidas pelos meses a que respeitam; as de obra ficam no custo do projecto e as entradas de capital dos sócios não entram aqui.
        IRC estimado: {d.irc_taxas.pme * 100}% até {d.irc_taxas.limitePme.toLocaleString('pt-PT')} € e {d.irc_taxas.geral * 100}% no excedente, sobre o resultado acumulado; sem derrama nem tributações autónomas (indicativo).
      </p>

      {/* Detalhe */}
      {sel && (
        <div className="mt-4 border border-line rounded-lg p-4">
          <div className="flex justify-between items-center mb-2">
            <div className="text-[11px] uppercase tracking-wide text-ink-muted">{sel.cat} · {MESES_CURTOS[sel.i]} {d.ano}</div>
            <button onClick={() => setSel(null)} className="text-xs text-ink-muted hover:text-ink">Fechar</button>
          </div>
          <table className="min-w-full text-sm num">
            <tbody>
              {itens.map((x, k) => (
                <tr key={k} className="border-b border-line/50 last:border-0">
                  <td className="py-1.5 pr-3"><span className={`inline-block w-2 h-2 rounded-full mr-2 ${ESTADO[x.estado]?.[0]}`} />{x.movimento}
                    <div className="text-xs text-ink-muted pl-4">{[x.fornecedor, x.data, x.meses > 1 ? `${fmtE(x.valor)} ÷ ${x.meses} meses` : null].filter(Boolean).join(' · ')}</div></td>
                  <td className="py-1.5 px-3 text-xs text-ink-muted">{ESTADO[x.estado]?.[1]}</td>
                  <td className="py-1.5 pl-3 text-right font-semibold">{fmtE(x.parte ?? x.valor)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-xs text-ink-muted mt-2">Para corrigir, abre a despesa em Despesas ou o lançamento em Despesas › Subscrições.</p>
        </div>
      )}
    </div>
  )
}
