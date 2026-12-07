import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, FileText, Image, Plus, Trash2, Upload, X } from 'lucide-react'
import { apiFetch } from '../../lib/api.js'
import { useToast } from '../ui/Toast.jsx'
import { friendlyError } from '../../lib/friendlyError.js'
import { confirmar } from '../ui/ConfirmDialog.jsx'
import { MesesReferencia, MESES_CURTOS, parseMeses, rotuloMeses } from './MesesReferencia.jsx'

const EUR = v => new Intl.NumberFormat('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: 'always' }).format(v || 0)
const parseDocs = v => { try { return Array.isArray(v) ? v : JSON.parse(v || '[]') || [] } catch { return [] } }
const mesesDe = d => { const m = parseMeses(d.meses_referencia); return m.length ? m : (d.data ? [String(d.data).slice(0, 7)] : []) }
const valorDe = d => Number(d.custo_mensal) || Number(d.custo_anual) || 0
const valorModelo = t => t.timing === 'Anual' ? Number(t.custo_anual) || 0 : Number(t.custo_mensal) || 0
const JSONH = { 'Content-Type': 'application/json' }
const hojeMes = () => new Date().toISOString().slice(0, 7)

// Estado de um lançamento: ok = pago e documentado; doc = pago, falta fatura; due = por pagar.
function estado(l) {
  if (!l) return null
  const docs = parseDocs(l.documentos).length > 0
  if (l.pago && docs) return 'ok'
  if (l.pago) return 'doc'
  return 'due'
}
const COR = { ok: 'bg-success', doc: 'bg-warning', due: 'bg-danger', none: 'bg-line' }
const ROTULO = { ok: 'Pago e documentado', doc: 'Pago, falta fatura', due: 'Por pagar', none: 'Sem lançamento' }

const CATEGORIAS = ['Ferramentas', 'Contabilidade', 'Subscrição Skool', 'Operação', 'Marketing', 'Telecomunicações', 'Seguros', 'Escritório', 'Formação', 'Outro']

export function SubscricoesTab() {
  const toast = useToast()
  const [ano, setAno] = useState(new Date().getFullYear())
  const [rows, setRows] = useState(null)
  const [erro, setErro] = useState(null)
  const [sel, setSel] = useState(null) // { tplId, mes }
  const [nova, setNova] = useState(false)

  async function carregar() {
    try {
      const r = await apiFetch('/api/crm/despesas?limit=2000')
      const d = await r.json()
      if (d.error) throw new Error(d.error)
      setRows(d.data ?? d)
      setErro(null)
    } catch (e) { setErro(e.message) }
  }
  useEffect(() => { carregar() }, [])

  const { modelos, lancPorModelo } = useMemo(() => {
    const all = rows ?? []
    const modelos = all.filter(d => d.timing === 'Mensalmente' || d.timing === 'Anual')
      .sort((a, b) => (b.subscricao_ativa !== false) - (a.subscricao_ativa !== false) || String(a.movimento).localeCompare(String(b.movimento)))
    const lancPorModelo = new Map()
    for (const d of all) {
      if (!d.subscricao_id) continue
      const arr = lancPorModelo.get(d.subscricao_id) ?? []
      arr.push(d); lancPorModelo.set(d.subscricao_id, arr)
    }
    return { modelos, lancPorModelo }
  }, [rows])

  const mesesAno = MESES_CURTOS.map((_, i) => `${ano}-${String(i + 1).padStart(2, '0')}`)
  const lancDoMes = (tplId, mes) => (lancPorModelo.get(tplId) ?? []).find(l => mesesDe(l).includes(mes))

  const activos = modelos.filter(m => m.subscricao_ativa !== false)
  const custoMensal = activos.reduce((s, t) => s + (t.timing === 'Anual' ? valorModelo(t) / 12 : valorModelo(t)), 0)
  const lancAno = [...lancPorModelo.values()].flat().filter(l => mesesDe(l).some(m => m.startsWith(String(ano))))
  const porDocumentar = lancAno.filter(l => parseDocs(l.documentos).length === 0).length
  const porPagar = lancAno.filter(l => !l.pago).length

  const totalMes = mes => modelos.reduce((s, t) => {
    const l = lancDoMes(t.id, mes)
    return l ? s + valorDe(l) / mesesDe(l).length : s
  }, 0)
  const totalAnoModelo = t => (lancPorModelo.get(t.id) ?? []).reduce((s, l) => {
    const ms = mesesDe(l)
    return s + valorDe(l) * ms.filter(m => m.startsWith(String(ano))).length / ms.length
  }, 0)

  async function criarLancamento(tpl, mes) {
    try {
      const r = await apiFetch(`/api/crm/despesas/${tpl.id}/lancamento`, { method: 'POST', headers: JSONH, body: JSON.stringify({ mes }) })
      const d = await r.json()
      if (d.error) throw new Error(d.error)
      await carregar()
      setSel({ tplId: tpl.id, mes })
    } catch (e) { toast(friendlyError(e.message), 'error') }
  }

  async function alternarAtiva(tpl) {
    const ativa = tpl.subscricao_ativa !== false
    if (ativa && !await confirmar(`Pausar "${tpl.movimento}"? Deixa de ser lançada automaticamente e sai do burn rate.`)) return
    try {
      const r = await apiFetch(`/api/crm/despesas/${tpl.id}`, { method: 'PUT', headers: JSONH, body: JSON.stringify({ subscricao_ativa: !ativa }) })
      const d = await r.json()
      if (d.error) throw new Error(d.error)
      carregar()
    } catch (e) { toast(friendlyError(e.message), 'error') }
  }

  if (erro) return <div className="text-sm text-danger py-8 text-center">Não foi possível carregar as subscrições: {erro}</div>
  if (!rows) return <div className="text-center text-ink-muted py-12 text-sm">A carregar subscrições...</div>

  const tplSel = sel && modelos.find(m => m.id === sel.tplId)
  const lancSel = sel && lancDoMes(sel.tplId, sel.mes)

  return (
    <div className="bg-surface-raised rounded-xl border border-line shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 pt-5">
        <h2 className="text-base font-semibold text-ink">Subscrições</h2>
        <div className="flex items-center gap-2">
          <div className="flex items-center border border-line rounded-lg text-xs">
            <button onClick={() => setAno(a => a - 1)} className="px-2 py-1.5 hover:bg-surface-muted rounded-l-lg" aria-label="Ano anterior"><ChevronLeft className="w-3.5 h-3.5" /></button>
            <span className="px-3 font-semibold num">{ano}</span>
            <button onClick={() => setAno(a => a + 1)} className="px-2 py-1.5 hover:bg-surface-muted rounded-r-lg" aria-label="Ano seguinte"><ChevronRight className="w-3.5 h-3.5" /></button>
          </div>
          <button onClick={() => setNova(v => !v)} className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-brand-dark text-white">
            <Plus className="w-3.5 h-3.5" /> Nova subscrição
          </button>
        </div>
      </div>

      {/* Indicadores */}
      <div className="grid grid-cols-2 lg:grid-cols-4 m-5 border border-line rounded-lg">
        {[
          ['Activas', String(activos.length), `${modelos.length - activos.length} pausada(s)`],
          ['Custo mensal', `${EUR(custoMensal)} €`, 'recorrente'],
          ['Custo anual', `${EUR(custoMensal * 12)} €`, 'projectado'],
          ['Por documentar', String(porDocumentar), `${porPagar} por pagar em ${ano}`],
        ].map(([l, v, s], i) => (
          <div key={l} className={`px-4 py-3 ${i ? 'border-l border-line' : ''} ${i === 2 ? 'max-lg:border-l-0 max-lg:border-t' : ''} ${i === 3 ? 'max-lg:border-t' : ''}`}>
            <div className="text-[11px] uppercase tracking-wide text-ink-muted">{l}</div>
            <div className={`text-xl font-semibold num mt-0.5 ${l === 'Por documentar' && porDocumentar ? 'text-danger' : 'text-ink'}`}>{v}</div>
            <div className="text-xs text-ink-muted">{s}</div>
          </div>
        ))}
      </div>

      {nova && <NovaSubscricao onClose={() => setNova(false)} onCreated={() => { setNova(false); carregar() }} />}

      {/* Grelha */}
      <div className="overflow-x-auto px-5">
        <table className="min-w-full text-sm num">
          <thead>
            <tr className="bg-surface text-[11px] uppercase tracking-wide text-ink-muted">
              <th className="text-left font-semibold py-2.5 px-3 border-b border-line">Subscrição</th>
              <th className="text-right font-semibold py-2.5 px-3 border-b border-line">Valor</th>
              {mesesAno.map((m, i) => <th key={m} className={`text-right font-semibold py-2.5 px-2 border-b border-line ${m === hojeMes() ? 'text-ink' : ''}`}>{MESES_CURTOS[i]}</th>)}
              <th className="text-right font-semibold py-2.5 px-3 border-b border-line">Total {ano}</th>
              <th className="border-b border-line" />
            </tr>
          </thead>
          <tbody>
            {modelos.map(t => {
              const ativa = t.subscricao_ativa !== false
              const inicio = String(t.data || '').slice(0, 7)
              const mesAnual = String(t.data || '').slice(5, 7)
              return (
                <tr key={t.id} className={`border-b border-line/60 ${ativa ? '' : 'opacity-50'}`}>
                  <td className="py-2.5 px-3 whitespace-nowrap">
                    <div className="font-medium text-ink">{t.movimento}</div>
                    <div className="text-xs text-ink-muted">{t.categoria || '—'} · {t.timing === 'Anual' ? `anual, ${String(t.data).slice(8, 10)}/${mesAnual}` : `dia ${Number(String(t.data).slice(8, 10)) || 1}`}{ativa ? '' : ' · pausada'}</div>
                  </td>
                  <td className="py-2.5 px-3 text-right whitespace-nowrap">{EUR(valorModelo(t))} €{t.timing === 'Anual' && <span className="text-ink-muted text-xs">/ano</span>}</td>
                  {mesesAno.map(m => {
                    const l = lancDoMes(t.id, m)
                    const st = estado(l)
                    const futuro = m > hojeMes()
                    // Meses antes do início continuam clicáveis: permite registar pagamentos anteriores.
                    const antesInicio = m < inicio
                    const foraPeriodo = t.timing === 'Anual' && m.slice(5, 7) !== mesAnual
                    const ativo = sel?.tplId === t.id && sel?.mes === m
                    if (!l && (foraPeriodo || futuro)) {
                      return <td key={m} className="py-2.5 px-2 text-right text-ink-muted/40">{futuro && !foraPeriodo && !antesInicio ? EUR(valorModelo(t)) : '–'}</td>
                    }
                    const partes = l ? mesesDe(l).length : 1
                    return (
                      <td key={m} className="py-1.5 px-1 text-right">
                        <button
                          onClick={() => l ? setSel(ativo ? null : { tplId: t.id, mes: m }) : criarLancamento(t, m)}
                          title={l ? `${ROTULO[st]}${partes > 1 ? ` · fatura de ${rotuloMeses(mesesDe(l))}` : ''}` : antesInicio ? 'Antes do início: clicar para registar um pagamento anterior' : 'Sem lançamento: clicar para criar'}
                          className={`inline-flex items-center justify-end gap-1.5 w-full px-2 py-1 rounded-md text-xs transition-colors ${ativo ? 'bg-surface-muted ring-1 ring-ink/20' : 'hover:bg-surface-muted'} ${l ? 'text-ink' : `text-ink-muted border border-dashed border-line ${antesInicio ? 'opacity-40 hover:opacity-100' : ''}`}`}>
                          {l ? <><i className={`w-2 h-2 rounded-full ${COR[st]}`} />{EUR(valorDe(l) / partes)}{partes > 1 && <span className="text-[10px] text-ink-muted">×{partes}</span>}</> : '+'}
                        </button>
                      </td>
                    )
                  })}
                  <td className="py-2.5 px-3 text-right font-medium whitespace-nowrap">{EUR(totalAnoModelo(t))} €</td>
                  <td className="py-2.5 pr-3 text-right">
                    <button onClick={() => alternarAtiva(t)} className="text-xs text-ink-muted hover:text-ink underline-offset-2 hover:underline">{ativa ? 'Pausar' : 'Retomar'}</button>
                  </td>
                </tr>
              )
            })}
            {!modelos.length && <tr><td colSpan={16} className="py-8 text-center text-ink-muted text-sm">Sem subscrições. Cria a primeira em "Nova subscrição".</td></tr>}
            <tr className="bg-surface font-semibold">
              <td className="py-2.5 px-3">Total</td><td />
              {mesesAno.map(m => <td key={m} className="py-2.5 px-2 text-right">{totalMes(m) ? EUR(totalMes(m)) : '–'}</td>)}
              <td className="py-2.5 px-3 text-right">{EUR(modelos.reduce((s, t) => s + totalAnoModelo(t), 0))} €</td><td />
            </tr>
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap gap-4 text-xs text-ink-muted px-5 pt-3 pb-5">
        {['ok', 'doc', 'due', 'none'].map(k => <span key={k} className="flex items-center gap-1.5"><i className={`w-2 h-2 rounded-full ${COR[k]}`} />{ROTULO[k]}</span>)}
        <span>· Clica numa célula para pagar, anexar ou ajustar os meses.</span>
      </div>

      {tplSel && lancSel && (
        <PainelLancamento key={lancSel.id} tpl={tplSel} l={lancSel} onClose={() => setSel(null)} onChange={carregar} />
      )}
    </div>
  )
}

function PainelLancamento({ tpl, l, onClose, onChange }) {
  const toast = useToast()
  const [docs, setDocs] = useState(parseDocs(l.documentos))
  const [meses, setMeses] = useState(mesesDe(l))
  const [valor, setValor] = useState(valorDe(l))
  const [aGuardar, setAGuardar] = useState(false)
  const [uploading, setUploading] = useState(false)
  const fileRef = useRef(null)

  async function put(body) {
    const r = await apiFetch(`/api/crm/despesas/${l.id}`, { method: 'PUT', headers: JSONH, body: JSON.stringify(body) })
    const d = await r.json()
    if (d.error) throw new Error(d.error)
    return d
  }
  async function marcarPago() {
    try {
      await put(l.pago ? { pago: false, data_pagamento: null } : { pago: true, data_pagamento: new Date().toISOString().slice(0, 10) })
      onChange()
    } catch (e) { toast(friendlyError(e.message), 'error') }
  }
  async function guardar() {
    if (!meses.length) { toast('Escolhe pelo menos um mês.', 'error'); return }
    setAGuardar(true)
    try {
      await put({ meses_referencia: JSON.stringify(meses), custo_mensal: Number(valor) || 0, custo_anual: 0 })
      toast('Lançamento actualizado.', 'success')
      onChange()
    } catch (e) { toast(friendlyError(e.message), 'error') }
    finally { setAGuardar(false) }
  }
  async function upload(e) {
    const input = e.target
    const file = input.files?.[0]
    if (!file) return
    setUploading(true)
    try {
      const fd = new FormData()
      fd.append('file', file)
      const r = await apiFetch(`/api/crm/despesas/${l.id}/upload`, { method: 'POST', body: fd })
      const d = await r.json()
      if (d.error) throw new Error(d.error)
      setDocs(d.documentos)
      onChange()
    } catch (err) { toast(friendlyError(err.message), 'error') }
    finally { setUploading(false); input.value = '' }
  }
  async function apagarDoc(docId) {
    try {
      const r = await apiFetch(`/api/crm/despesas/${l.id}/upload/${docId}`, { method: 'DELETE' })
      const d = await r.json()
      if (d.error) throw new Error(d.error)
      setDocs(d.documentos)
      onChange()
    } catch (err) { toast(friendlyError(err.message), 'error') }
  }
  async function apagarLancamento() {
    if (!await confirmar(`Apagar o lançamento de ${rotuloMeses(mesesDe(l))} de "${tpl.movimento}"?`)) return
    try {
      const r = await apiFetch(`/api/crm/despesas/${l.id}`, { method: 'DELETE' })
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Erro ao apagar')
      onClose(); onChange()
    } catch (e) { toast(friendlyError(e.message), 'error') }
  }

  const st = estado({ ...l, documentos: docs })
  return (
    <div className="mx-5 mb-5 border border-line rounded-lg grid md:grid-cols-2">
      <div className="p-4">
        <div className="flex items-start justify-between mb-3">
          <div>
            <div className="text-[11px] uppercase tracking-wide text-ink-muted">Lançamento · {tpl.movimento}</div>
            <div className="flex items-center gap-2 mt-1 text-sm text-ink"><i className={`w-2 h-2 rounded-full ${COR[st]}`} />{ROTULO[st]}</div>
          </div>
          <button onClick={onClose} className="text-ink-muted hover:text-ink" aria-label="Fechar"><X className="w-4 h-4" /></button>
        </div>
        <dl className="text-sm divide-y divide-line/60">
          <div className="flex justify-between py-1.5"><dt className="text-ink-muted">Data</dt><dd className="num">{l.data || '—'}</dd></div>
          <div className="flex justify-between py-1.5"><dt className="text-ink-muted">Pago em</dt><dd className="num">{l.pago ? (l.data_pagamento || 'sim') : 'por pagar'}</dd></div>
          <div className="flex justify-between items-center py-1.5"><dt className="text-ink-muted">Valor (€)</dt>
            <dd><input type="number" step="0.01" value={valor} onChange={e => setValor(e.target.value)} className="w-28 text-right num px-2 py-1 rounded border border-line text-sm" /></dd></div>
        </dl>
        <div className="flex flex-wrap gap-2 mt-3">
          <button onClick={marcarPago} className={`px-3 py-1.5 text-xs font-semibold rounded-lg ${l.pago ? 'bg-surface-muted text-ink' : 'bg-brand-dark text-white'}`}>{l.pago ? 'Desmarcar pago' : 'Marcar como pago'}</button>
          <label className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg cursor-pointer bg-surface-muted text-ink ${uploading ? 'opacity-60' : ''}`}>
            <Upload className="w-3.5 h-3.5" />{uploading ? 'A enviar...' : 'Anexar fatura / comprovativo'}
            <input ref={fileRef} type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,.heic" onChange={upload} disabled={uploading} className="hidden" />
          </label>
          <button onClick={apagarLancamento} className="px-3 py-1.5 text-xs text-danger hover:underline ml-auto">Apagar lançamento</button>
        </div>
        <div className="mt-3 flex flex-col gap-1.5">
          {docs.map(doc => (
            <div key={doc.id} className="flex items-center gap-2 px-2.5 py-1.5 bg-surface rounded border border-line text-xs">
              {doc.type?.startsWith('image') ? <Image className="w-3.5 h-3.5 text-ink-muted" /> : <FileText className="w-3.5 h-3.5 text-danger" />}
              <a href={doc.path} target="_blank" rel="noreferrer" className="flex-1 truncate hover:underline">{doc.name}</a>
              <button onClick={() => apagarDoc(doc.id)} className="text-ink-muted hover:text-danger" aria-label="Remover"><Trash2 className="w-3 h-3" /></button>
            </div>
          ))}
          {!docs.length && <p className="text-xs text-ink-muted">Sem documentos anexados.</p>}
        </div>
      </div>
      <div className="p-4 md:border-l border-t md:border-t-0 border-line">
        <MesesReferencia value={meses} onChange={setMeses} valor={valor} dataBase={l.data} />
        <p className="text-xs text-ink-muted mt-2">Uma fatura que cobre vários meses (ex.: Set e Out) fica num só lançamento: selecciona os meses aqui.</p>
        <button onClick={guardar} disabled={aGuardar} className="mt-3 px-3 py-1.5 text-xs font-semibold rounded-lg bg-brand-dark text-white disabled:opacity-60">{aGuardar ? 'A guardar...' : 'Guardar valor e meses'}</button>
      </div>
    </div>
  )
}

function NovaSubscricao({ onClose, onCreated }) {
  const toast = useToast()
  const [f, setF] = useState({ movimento: '', categoria: 'Ferramentas', timing: 'Mensalmente', valor: '', moeda: 'EUR', data: new Date().toISOString().slice(0, 10), fornecedor: '' })
  const set = (k, v) => setF(p => ({ ...p, [k]: v }))
  const cls = 'w-full px-3 py-2 rounded-lg border border-line text-sm'
  async function criar() {
    if (!f.movimento.trim() || !(Number(f.valor) > 0) || !f.data) { toast('Preenche nome, valor e data de início.', 'error'); return }
    let v = Number(f.valor)
    let moedaCampos = { moeda: 'EUR', valor_moeda: null }
    try {
      // Subscrição em moeda estrangeira: guarda o valor na moeda; o custo em EUR
      // (burn rate) usa o câmbio BCE de hoje e cada pagamento o câmbio do seu dia.
      if (f.moeda !== 'EUR') {
        const c = await (await apiFetch(`/api/crm/despesas-cambio?moeda=${f.moeda}`)).json()
        if (!(c?.taxa > 0)) throw new Error(c?.error || 'Câmbio indisponível')
        moedaCampos = { moeda: f.moeda, valor_moeda: v }
        v = Math.round(v * c.taxa * 100) / 100
      }
      const r = await apiFetch('/api/crm/despesas', { method: 'POST', headers: JSONH, body: JSON.stringify({
        movimento: f.movimento.trim(), categoria: f.categoria, timing: f.timing, data: f.data, fornecedor: f.fornecedor || null,
        custo_mensal: f.timing === 'Anual' ? 0 : v, custo_anual: f.timing === 'Anual' ? v : Math.round(v * 12 * 100) / 100,
        subscricao_ativa: true, ...moedaCampos,
      }) })
      const d = await r.json()
      if (d.error) throw new Error(d.error)
      toast('Subscrição criada. Os meses vencidos são lançados automaticamente.', 'success')
      onCreated()
    } catch (e) { toast(friendlyError(e.message), 'error') }
  }
  return (
    <div className="mx-5 mb-5 p-4 border border-line rounded-lg">
      <div className="text-[11px] uppercase tracking-wide text-ink-muted mb-3">Nova subscrição</div>
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div><label className="text-xs text-ink-muted block mb-1">Nome *</label><input value={f.movimento} onChange={e => set('movimento', e.target.value)} className={cls} placeholder="Ex: ChatGPT Plus" /></div>
        <div><label className="text-xs text-ink-muted block mb-1">Categoria</label><select value={f.categoria} onChange={e => set('categoria', e.target.value)} className={cls}>{CATEGORIAS.map(c => <option key={c}>{c}</option>)}</select></div>
        <div><label className="text-xs text-ink-muted block mb-1">Fornecedor</label><input value={f.fornecedor} onChange={e => set('fornecedor', e.target.value)} className={cls} /></div>
        <div><label className="text-xs text-ink-muted block mb-1">Periodicidade</label><select value={f.timing} onChange={e => set('timing', e.target.value)} className={cls}><option>Mensalmente</option><option>Anual</option></select></div>
        <div><label className="text-xs text-ink-muted block mb-1">Moeda</label><select value={f.moeda} onChange={e => set('moeda', e.target.value)} className={cls}>{['EUR', 'USD', 'GBP', 'CHF', 'BRL'].map(m => <option key={m}>{m}</option>)}</select></div>
        <div><label className="text-xs text-ink-muted block mb-1">{f.timing === 'Anual' ? `Valor anual (${f.moeda}) *` : `Valor mensal (${f.moeda}) *`}</label><input type="number" step="0.01" value={f.valor} onChange={e => set('valor', e.target.value)} className={`${cls} num`} /></div>
        <div><label className="text-xs text-ink-muted block mb-1">Início (dia de pagamento) *</label><input type="date" value={f.data} onChange={e => set('data', e.target.value)} className={cls} /></div>
      </div>
      <div className="flex gap-2 mt-4">
        <button onClick={criar} className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-brand-dark text-white">Criar subscrição</button>
        <button onClick={onClose} className="px-3 py-1.5 text-xs rounded-lg bg-surface-muted text-ink">Cancelar</button>
      </div>
    </div>
  )
}
