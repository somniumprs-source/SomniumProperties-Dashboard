import { useEffect, useState } from 'react'
import { FileText, Image, Pencil, Plus, Trash2, Upload, X } from 'lucide-react'
import { apiFetch } from '../../lib/api.js'
import { useToast } from '../ui/Toast.jsx'
import { friendlyError } from '../../lib/friendlyError.js'
import { confirmar } from '../ui/ConfirmDialog.jsx'

const EUR = v => new Intl.NumberFormat('pt-PT', { minimumFractionDigits: 2, maximumFractionDigits: 2, useGrouping: 'always' }).format(v || 0)
const JSONH = { 'Content-Type': 'application/json' }
const parseDocs = v => { try { return Array.isArray(v) ? v : JSON.parse(v || '[]') || [] } catch { return [] } }
const SOCIOS = ['Alexandre Mendes', 'João Abreu']
const TIPOS = ['Suprimento', 'Prestação suplementar', 'Aumento de capital']
const dataPT = d => d ? `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)}` : '—'

export function CapitalSociosTab() {
  const toast = useToast()
  const [rows, setRows] = useState(null)
  const [erro, setErro] = useState(null)
  const [form, setForm] = useState(null) // null | {} (nova) | entrada (editar)

  async function carregar() {
    try {
      const r = await apiFetch('/api/crm/capital')
      const d = await r.json()
      if (d.error) throw new Error(d.error)
      setRows(d.data ?? [])
      setErro(null)
    } catch (e) { setErro(e.message) }
  }
  useEffect(() => { carregar() }, [])

  async function apagar(e) {
    if (!await confirmar(`Apagar a entrada de ${EUR(e.valor)} € de ${e.socio} (${dataPT(e.data)})?`)) return
    try {
      const r = await apiFetch(`/api/crm/capital/${e.id}`, { method: 'DELETE' })
      const d = await r.json()
      if (d.error) throw new Error(d.error)
      carregar()
    } catch (err) { toast(friendlyError(err.message), 'error') }
  }

  if (erro) return <div className="text-sm text-danger py-8 text-center">Não foi possível carregar o capital dos sócios: {erro}</div>
  if (!rows) return <div className="text-center text-ink-muted py-12 text-sm">A carregar capital dos sócios...</div>

  const total = rows.reduce((s, e) => s + Number(e.valor || 0), 0)
  const porSocio = SOCIOS.map(s => ({ socio: s, valor: rows.filter(e => e.socio === s).reduce((a, e) => a + Number(e.valor || 0), 0) }))

  return (
    <>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {porSocio.map(({ socio, valor }) => {
          const pct = total ? Math.round(valor / total * 100) : 0
          return (
            <div key={socio} className="bg-surface-raised rounded-xl border border-line p-5 shadow-xs">
              <div className="text-[11px] uppercase tracking-wide text-ink-muted">{socio}</div>
              <div className="text-2xl font-semibold num text-ink mt-1">{EUR(valor)} €</div>
              <div className="h-1.5 rounded bg-surface-muted mt-3 overflow-hidden"><div className="h-full bg-brand-gold" style={{ width: `${pct}%` }} /></div>
              <div className="text-xs text-ink-muted mt-1.5 num">{pct}% do total · {rows.filter(e => e.socio === socio).length} entrada(s)</div>
            </div>
          )
        })}
      </div>

      <div className="bg-surface-raised rounded-xl border border-line shadow-xs">
        <div className="flex items-center justify-between px-5 pt-5 pb-3">
          <div>
            <h2 className="text-base font-semibold text-ink">Entradas de capital</h2>
            <p className="text-xs text-ink-muted mt-0.5">Financiamento dos sócios: entra na Conta Corrente, não entra no P&amp;L. Total: <b className="text-ink num">{EUR(total)} €</b></p>
          </div>
          <button onClick={() => setForm({})} className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-brand-dark text-white">
            <Plus className="w-3.5 h-3.5" /> Registar entrada
          </button>
        </div>

        {form && <FormEntrada key={form.id || 'nova'} entrada={form} onClose={() => setForm(null)} onSaved={() => { setForm(null); carregar() }} />}

        <div className="overflow-x-auto px-5 pb-5">
          <table className="min-w-full text-sm num">
            <thead>
              <tr className="bg-surface text-[11px] uppercase tracking-wide text-ink-muted">
                <th className="text-left font-semibold py-2.5 px-3 border-b border-line">Data</th>
                <th className="text-left font-semibold py-2.5 px-3 border-b border-line">Sócio</th>
                <th className="text-left font-semibold py-2.5 px-3 border-b border-line">Tipo</th>
                <th className="text-right font-semibold py-2.5 px-3 border-b border-line">Valor</th>
                <th className="text-left font-semibold py-2.5 px-3 border-b border-line">Comprovativo</th>
                <th className="text-left font-semibold py-2.5 px-3 border-b border-line">Notas</th>
                <th className="border-b border-line" />
              </tr>
            </thead>
            <tbody>
              {rows.map(e => {
                const docs = parseDocs(e.documentos)
                return (
                  <tr key={e.id} className="border-b border-line/60">
                    <td className="py-2.5 px-3 whitespace-nowrap">{dataPT(e.data)}</td>
                    <td className="py-2.5 px-3 whitespace-nowrap">{e.socio}</td>
                    <td className="py-2.5 px-3"><span className="px-2 py-0.5 rounded-full bg-surface-muted text-xs text-ink">{e.tipo}</span></td>
                    <td className="py-2.5 px-3 text-right font-medium whitespace-nowrap">{EUR(e.valor)} €</td>
                    <td className="py-2.5 px-3">
                      {docs.length
                        ? docs.map(d => <a key={d.id} href={d.path} target="_blank" rel="noreferrer" className="block text-xs hover:underline truncate max-w-[180px]">{d.name}</a>)
                        : <span className="text-xs text-danger">Em falta</span>}
                    </td>
                    <td className="py-2.5 px-3 text-xs text-ink-muted max-w-[240px] truncate">{e.notas || '—'}</td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      <button onClick={() => setForm(e)} className="p-1 text-ink-muted hover:text-ink" aria-label="Editar"><Pencil className="w-3.5 h-3.5" /></button>
                      <button onClick={() => apagar(e)} className="p-1 text-ink-muted hover:text-danger" aria-label="Apagar"><Trash2 className="w-3.5 h-3.5" /></button>
                    </td>
                  </tr>
                )
              })}
              {!rows.length && <tr><td colSpan={7} className="py-8 text-center text-ink-muted text-sm">Sem entradas registadas. Usa "Registar entrada".</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </>
  )
}

function FormEntrada({ entrada, onClose, onSaved }) {
  const toast = useToast()
  const isNova = !entrada.id
  const [f, setF] = useState({ socio: SOCIOS[0], tipo: TIPOS[0], data: new Date().toISOString().slice(0, 10), valor: '', notas: '', ...entrada })
  const [docs, setDocs] = useState(parseDocs(entrada.documentos))
  const [id, setId] = useState(entrada.id || null)
  const [uploading, setUploading] = useState(false)
  const set = (k, v) => setF(p => ({ ...p, [k]: v }))
  const cls = 'w-full px-3 py-2 rounded-lg border border-line text-sm'

  async function guardar() {
    const body = { socio: f.socio, tipo: f.tipo, data: f.data, valor: Number(f.valor), notas: f.notas || null }
    try {
      const r = await apiFetch(id ? `/api/crm/capital/${id}` : '/api/crm/capital', { method: id ? 'PUT' : 'POST', headers: JSONH, body: JSON.stringify(body) })
      const d = await r.json()
      if (d.error) throw new Error(d.error)
      if (!id) { setId(d.id); toast('Entrada registada. Anexa agora o comprovativo.', 'success'); return }
      onSaved()
    } catch (e) { toast(friendlyError(e.message), 'error') }
  }
  async function upload(e) {
    const input = e.target
    const file = input.files?.[0]
    if (!file || !id) return
    setUploading(true)
    try {
      const fd = new FormData(); fd.append('file', file)
      const r = await apiFetch(`/api/crm/capital/${id}/upload`, { method: 'POST', body: fd })
      const d = await r.json()
      if (d.error) throw new Error(d.error)
      setDocs(d.documentos)
    } catch (err) { toast(friendlyError(err.message), 'error') }
    finally { setUploading(false); input.value = '' }
  }
  async function apagarDoc(docId) {
    try {
      const r = await apiFetch(`/api/crm/capital/${id}/upload/${docId}`, { method: 'DELETE' })
      const d = await r.json()
      if (d.error) throw new Error(d.error)
      setDocs(d.documentos)
    } catch (err) { toast(friendlyError(err.message), 'error') }
  }

  return (
    <div className="mx-5 mb-4 p-4 border border-line rounded-lg">
      <div className="flex justify-between mb-3">
        <div className="text-[11px] uppercase tracking-wide text-ink-muted">{isNova && !id ? 'Nova entrada de capital' : 'Editar entrada de capital'}</div>
        <button onClick={id && isNova ? onSaved : onClose} className="text-ink-muted hover:text-ink" aria-label="Fechar"><X className="w-4 h-4" /></button>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
        <div><label className="text-xs text-ink-muted block mb-1">Sócio</label><select value={f.socio} onChange={e => set('socio', e.target.value)} className={cls}>{SOCIOS.map(s => <option key={s}>{s}</option>)}</select></div>
        <div><label className="text-xs text-ink-muted block mb-1">Tipo</label><select value={f.tipo} onChange={e => set('tipo', e.target.value)} className={cls}>{TIPOS.map(s => <option key={s}>{s}</option>)}</select></div>
        <div><label className="text-xs text-ink-muted block mb-1">Data</label><input type="date" value={f.data} onChange={e => set('data', e.target.value)} className={cls} /></div>
        <div><label className="text-xs text-ink-muted block mb-1">Valor (€)</label><input type="number" step="0.01" value={f.valor} onChange={e => set('valor', e.target.value)} className={`${cls} num`} /></div>
        <div className="sm:col-span-4"><label className="text-xs text-ink-muted block mb-1">Notas</label><input value={f.notas || ''} onChange={e => set('notas', e.target.value)} className={cls} /></div>
      </div>
      {id ? (
        <div className="mt-3">
          <label className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg cursor-pointer bg-surface-muted text-ink ${uploading ? 'opacity-60' : ''}`}>
            <Upload className="w-3.5 h-3.5" />{uploading ? 'A enviar...' : 'Anexar comprovativo'}
            <input type="file" accept=".pdf,.jpg,.jpeg,.png,.webp,.heic" onChange={upload} disabled={uploading} className="hidden" />
          </label>
          <div className="mt-2 flex flex-col gap-1.5">
            {docs.map(doc => (
              <div key={doc.id} className="flex items-center gap-2 px-2.5 py-1.5 bg-surface rounded border border-line text-xs">
                {doc.type?.startsWith('image') ? <Image className="w-3.5 h-3.5 text-ink-muted" /> : <FileText className="w-3.5 h-3.5 text-danger" />}
                <a href={doc.path} target="_blank" rel="noreferrer" className="flex-1 truncate hover:underline">{doc.name}</a>
                <button onClick={() => apagarDoc(doc.id)} className="text-ink-muted hover:text-danger" aria-label="Remover"><Trash2 className="w-3 h-3" /></button>
              </div>
            ))}
          </div>
        </div>
      ) : <p className="text-xs text-ink-muted mt-3">Depois de guardar podes anexar o comprovativo da transferência.</p>}
      <div className="flex gap-2 mt-4">
        <button onClick={guardar} className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-brand-dark text-white">{id ? 'Guardar' : 'Registar'}</button>
        <button onClick={id && isNova ? onSaved : onClose} className="px-3 py-1.5 text-xs rounded-lg bg-surface-muted text-ink">{id && isNova ? 'Concluir' : 'Cancelar'}</button>
      </div>
    </div>
  )
}
