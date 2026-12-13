import { useState, useEffect } from 'react'
import { apiFetch } from '../../lib/api.js'

// SOP-2.1: bloco da tarefa semanal "Pesquisa de Investidores".
// - Segundas mensagens: quem recebeu o link na sessão anterior e não está no CRM.
// - Links enviados nesta sessão: um nome por pessoa (sempre mensagem privada).
// Os números (links Skool/WhatsApp, 2.ªs mensagens) são contados no backend.
const CANAIS = ['Skool', 'WhatsApp']
const campo = 'border border-line bg-surface-raised text-ink rounded-lg px-2 py-1.5 text-sm focus:outline-none focus:border-accent'

export function PesquisaInvestidores({ tarefaId, metricas, onChange }) {
  const m = metricas || {}
  const enviados = m.enviados || []
  const segundas = m.segundas || []
  const jaPreencheu = m.ja_preencheu || []
  const [pend, setPend] = useState(null)
  const [nome, setNome] = useState('')
  const [canal, setCanal] = useState('Skool')
  const [local, setLocal] = useState('')

  useEffect(() => {
    if (!tarefaId) return
    apiFetch(`/api/tarefas/${tarefaId}/pesquisa-pendentes`).then(r => r.json()).then(setPend).catch(() => setPend({ pendentes: [] }))
  }, [tarefaId])

  const upd = (k, v) => onChange({ ...m, [k]: v })
  const adicionar = () => {
    const n = nome.trim(); if (!n) return
    upd('enviados', [...enviados, { nome: n, canal, local: local.trim() || null }])
    setNome('')
  }
  const toggle = (lista, k, n) => upd(k, lista.includes(n) ? lista.filter(x => x !== n) : [...lista, n])
  const pendentes = (pend?.pendentes || []).filter(p => !jaPreencheu.includes(p.nome))
  const nSkool = enviados.filter(e => e.canal === 'Skool').length

  return (
    <div className="sm:col-span-2 border border-line rounded-lg p-3 space-y-4">
      <p className="text-sm font-medium text-ink">Sessão de pesquisa (SOP-2.1)</p>

      <div>
        <p className="text-xs font-semibold text-ink mb-1">1. Segundas mensagens</p>
        {!pend ? <p className="text-xs text-ink-muted">A carregar...</p>
          : pendentes.length === 0 ? <p className="text-xs text-ink-muted">Ninguém por enviar da sessão anterior.</p>
          : (
            <ul className="space-y-1">
              {pendentes.map(p => (
                <li key={p.nome} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" checked={segundas.includes(p.nome)} onChange={() => toggle(segundas, 'segundas', p.nome)} />
                  <span className="text-ink">{p.nome}</span>
                  <span className="text-xs text-ink-muted">{p.canal}{p.local ? ` · ${p.local}` : ''}</span>
                  <button type="button" className="ml-auto text-xs text-accent hover:underline" onClick={() => toggle(jaPreencheu, 'ja_preencheu', p.nome)}>Já preencheu</button>
                </li>
              ))}
            </ul>
          )}
        <p className="text-[11px] text-ink-muted mt-1">Marca quem recebeu a 2.ª mensagem. Inclui as fichas em "Enviada mensagem landing page" da última semana. Quem já preencheu não aparece.</p>
      </div>

      <div>
        <p className="text-xs font-semibold text-ink mb-1">2. Links enviados nesta sessão</p>
        <div className="flex flex-wrap gap-2">
          <input value={nome} onChange={e => setNome(e.target.value)} placeholder="Nome"
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); adicionar() } }} className={`${campo} flex-1 min-w-[140px]`} />
          <select value={canal} onChange={e => setCanal(e.target.value)} className={campo}>
            {CANAIS.map(c => <option key={c}>{c}</option>)}
          </select>
          <input value={local} onChange={e => setLocal(e.target.value)} placeholder="Grupo / publicação (opcional)"
            onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); adicionar() } }} className={`${campo} flex-1 min-w-[140px]`} />
          <button type="button" onClick={adicionar} className="px-3 py-1.5 text-sm rounded-lg bg-accent text-white">Adicionar</button>
        </div>
        {enviados.length > 0 && (
          <ul className="mt-2 space-y-1">
            {enviados.map((e, i) => (
              <li key={i} className="flex items-center gap-2 text-sm">
                <span className="text-ink">{e.nome}</span>
                <span className="text-xs text-ink-muted">{e.canal}{e.local ? ` · ${e.local}` : ''}</span>
                <button type="button" className="ml-auto text-xs text-ink-muted hover:text-ink" onClick={() => upd('enviados', enviados.filter((_, j) => j !== i))}>Remover</button>
              </li>
            ))}
          </ul>
        )}
      </div>

      <p className="text-xs text-ink-muted">
        Links Skool: <b className="text-ink">{nSkool + (pend?.perfis_sessao?.skool || 0)}</b> · Links WhatsApp: <b className="text-ink">{enviados.length - nSkool + (pend?.perfis_sessao?.whatsapp || 0)}</b> · 2.ªs mensagens: <b className="text-ink">{segundas.length}</b>
      </p>
    </div>
  )
}
