import { useState, useEffect } from 'react'
import { apiFetch } from '../../lib/api.js'
import { confirmar } from '../ui/ConfirmDialog.jsx'
import { INV_ESTADO_LANDING, ORIGENS_INVESTIDORES } from '../../constants.js'
import { nomesCorrespondem } from '../../../supabase/functions/_shared/pesquisaInvestidores.js'

// SOP-2.1: Ficha Rápida em lote. Uma linha por pessoa a quem foi enviada a
// mensagem com o link da landing page; um só "Criar" para todas. Cada linha
// cria um investidor em "Enviada mensagem landing page".
const inputClass = 'w-full px-3 py-2 rounded-lg border border-line text-sm focus:outline-none focus:ring-2 focus:ring-accent/40'
// Canal onde se conheceu o investidor = origem (a landing é etapa, não origem).
const CANAIS = ORIGENS_INVESTIDORES
const vazia = () => ({ nome: '', canal: '', onde: '', contacto: '' })
const hojeISO = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Lisbon' })
const pareceTelemovel = (s) => /^[+\d\s()-]{9,}$/.test(s)

export function FichaRapidaLanding({ regiao, tipo = 'Passivo', onCriados, onCancel, onMostrarTodos }) {
  const [data, setData] = useState(hojeISO())
  const [canalBase, setCanalBase] = useState('Skool')
  const [ondeBase, setOndeBase] = useState('')
  const [linhas, setLinhas] = useState([vazia(), vazia(), vazia()])
  const [colar, setColar] = useState(false)
  const [texto, setTexto] = useState('')
  const [existentes, setExistentes] = useState([])
  const [aCriar, setACriar] = useState(false)
  const [erro, setErro] = useState(null)

  useEffect(() => {
    apiFetch('/api/crm/investidores?limit=5000', { regiao }).then(r => r.json())
      .then(d => setExistentes(d.data || d || [])).catch(() => {})
  }, [regiao])

  const set = (i, k, v) => setLinhas(ls => {
    const n = ls.map((l, j) => j === i ? { ...l, [k]: v } : l)
    if (i === n.length - 1 && k === 'nome' && v) n.push(vazia())
    return n
  })
  const validas = linhas.filter(l => l.nome.trim())

  const aplicarColar = () => {
    const nomes = texto.split('\n').map(s => s.trim()).filter(Boolean)
    setLinhas([...linhas.filter(l => l.nome.trim()), ...nomes.map(nome => ({ ...vazia(), nome })), vazia()])
    setTexto(''); setColar(false)
  }

  const duplicadoDe = (l) => {
    const dig = (s) => String(s || '').replace(/\D/g, '').slice(-9)
    const c = l.contacto.trim()
    return existentes.find(e => (c && pareceTelemovel(c) && e.telemovel && dig(e.telemovel) === dig(c)))
      || existentes.find(e => nomesCorrespondem(e.nome, l.nome))
  }

  async function criar() {
    setErro(null)
    const dups = validas.map(l => [l, duplicadoDe(l)]).filter(([, d]) => d)
    let saltar = new Set()
    if (dups.length) {
      const ok = await confirmar(
        `Possíveis duplicados\n\nJá existem no CRM: ${dups.map(([l, d]) => `${l.nome} (≈ ${d.nome}, ${d.status || 'sem estado'})`).join('; ')}.\n\nCriar mesmo assim? Se saltares, estes ficam de fora e os restantes são criados.`,
        { confirmLabel: 'Criar todos', cancelLabel: 'Saltar duplicados' },
      )
      if (!ok) saltar = new Set(dups.map(([l]) => l))
    }
    const lista = validas.filter(l => !saltar.has(l))
    if (!lista.length) return
    setACriar(true)
    const falhas = []
    for (const l of lista) {
      const c = l.contacto.trim()
      const body = {
        nome: l.nome.trim(),
        status: INV_ESTADO_LANDING,
        // Sem tipo não aparece em nenhuma aba: fica o da aba aberta (Passivos/Ativos).
        tipo_principal: JSON.stringify([tipo]),
        origem: l.canal || canalBase,
        landing_enviada_em: data,
        landing_onde: (l.onde || ondeBase).trim() || null,
        telemovel: c && pareceTelemovel(c) ? c : null,
        landing_perfil: c && !pareceTelemovel(c) ? c : null,
      }
      try {
        const r = await apiFetch('/api/crm/investidores', {
          method: 'POST', regiao, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        })
        if (!r.ok) falhas.push(l.nome)
      } catch { falhas.push(l.nome) }
    }
    setACriar(false)
    if (falhas.length) {
      setErro(`Não foi possível criar: ${falhas.join(', ')}`)
      setLinhas([...falhas.map(nome => lista.find(l => l.nome === nome)), vazia()])
    }
    onCriados?.(lista.length - falhas.length)
  }

  return (
    <div className="bg-surface-raised rounded-xl border border-line p-6 shadow-xs">
      <div className="flex items-center justify-between mb-1 gap-3">
        <h2 className="text-sm font-semibold text-ink">Nova Ficha Rápida · envios da landing page</h2>
        <button type="button" onClick={onMostrarTodos} className="text-xs text-ink hover:underline whitespace-nowrap">Mostrar todos os campos (1 investidor)</button>
      </div>
      <p className="text-xs text-ink-muted mb-4">Um nome por linha. Todos entram em <b>{INV_ESTADO_LANDING}</b>, como investidores {tipo === 'Ativo' ? 'ativos' : 'passivos'}. Canal e onde em branco usam os valores por defeito.</p>

      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-4 p-3 rounded-lg bg-surface">
        <div><label className="block text-xs text-ink-muted mb-1">Data do envio</label>
          <input type="date" value={data} onChange={e => setData(e.target.value)} className={inputClass} /></div>
        <div><label className="block text-xs text-ink-muted mb-1">Canal por defeito</label>
          <select value={canalBase} onChange={e => setCanalBase(e.target.value)} className={inputClass}>{CANAIS.map(c => <option key={c}>{c}</option>)}</select></div>
        <div><label className="block text-xs text-ink-muted mb-1">Onde por defeito (grupo / publicação)</label>
          <input value={ondeBase} onChange={e => setOndeBase(e.target.value)} placeholder="ex.: comunidade ou grupo" className={inputClass} /></div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-sm min-w-[640px]">
          <thead><tr className="text-xs text-ink-muted text-left">
            <th className="pb-1 w-8">#</th><th className="pb-1">Nome *</th><th className="pb-1 w-44">Canal</th><th className="pb-1">Onde</th><th className="pb-1">Telemóvel / link perfil</th><th className="w-6"></th></tr></thead>
          <tbody>
            {linhas.map((l, i) => {
              const dup = l.nome.trim() && duplicadoDe(l)
              return (
                <tr key={i}>
                  <td className="text-xs text-ink-muted pr-2 align-top pt-3">{i + 1}</td>
                  <td className="py-1 pr-2">
                    <input value={l.nome} onChange={e => set(i, 'nome', e.target.value)} placeholder="Nome" className={`${inputClass}${dup ? ' border-amber-400' : ''}`} />
                    {dup && <p className="text-[11px] text-warning mt-0.5">Já existe: {dup.nome} ({dup.status || 'sem estado'})</p>}
                  </td>
                  <td className="py-1 pr-2 align-top"><select value={l.canal} onChange={e => set(i, 'canal', e.target.value)} className={inputClass}><option value="">{canalBase}</option>{CANAIS.map(c => <option key={c}>{c}</option>)}</select></td>
                  <td className="py-1 pr-2 align-top"><input value={l.onde} onChange={e => set(i, 'onde', e.target.value)} placeholder={ondeBase || 'Grupo / publicação'} className={inputClass} /></td>
                  <td className="py-1 pr-2 align-top"><input value={l.contacto} onChange={e => set(i, 'contacto', e.target.value)} placeholder="opcional" className={inputClass} /></td>
                  <td className="align-top pt-2"><button type="button" onClick={() => setLinhas(linhas.length > 1 ? linhas.filter((_, j) => j !== i) : [vazia()])} className="text-ink-muted hover:text-ink text-xs" aria-label="Remover linha">✕</button></td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>

      {colar ? (
        <div className="mt-3 space-y-2">
          <textarea value={texto} onChange={e => setTexto(e.target.value)} rows={5} placeholder="Cola aqui os nomes, um por linha" className={inputClass} />
          <button type="button" onClick={aplicarColar} className="px-3 py-2 bg-surface-muted text-ink text-xs rounded-lg">Adicionar à lista</button>
        </div>
      ) : (
        <button type="button" onClick={() => setColar(true)} className="mt-2 text-xs text-accent hover:underline">Colar lista de nomes</button>
      )}

      {erro && <p className="text-xs text-red-600 mt-3">{erro}</p>}
      <div className="flex gap-2 mt-5">
        <button type="button" onClick={criar} disabled={!validas.length || aCriar} className="px-4 py-2 bg-accent text-accent-foreground text-sm font-medium rounded-lg disabled:opacity-40">
          {aCriar ? 'A criar...' : `Criar ${validas.length || ''} ${validas.length === 1 ? 'ficha' : 'fichas'}`}
        </button>
        <button type="button" onClick={onCancel} className="px-4 py-2 bg-surface-muted text-ink-muted text-sm rounded-lg">Cancelar</button>
      </div>
    </div>
  )
}
