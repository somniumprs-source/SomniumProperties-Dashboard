import { useState, useEffect, useCallback } from 'react'
import { FileText, ListChecks, ExternalLink, Loader2, RefreshCw } from 'lucide-react'
import { apiFetch } from '../lib/api.js'
import { ErrorState } from '../components/ui/ErrorState.jsx'

// Relatórios da Administração: só os Relatórios Conversas. Os Relatórios
// Administrativos (sínteses semanais de reuniões) saíram a 10/12/2026 por
// falta de uso; os endpoints e as tabelas ficam no backend, sem ecrã.

function fmtSize(b) {
  if (b == null) return ''
  if (b < 1024) return `${b} B`
  if (b < 1048576) return `${(b / 1024).toFixed(0)} KB`
  return `${(b / 1048576).toFixed(1)} MB`
}

// Relatórios gerados automaticamente a partir das conversas WhatsApp da
// comunidade (pipeline no Mac, sexta 04:00): 1 PDF de tarefas pendentes +
// 1 PDF por grupo com actividade na semana.
function nomeDocumento(nome) {
  return nome.replace(/\.pdf$/i, '').replace(/^00_/, '').replace(/_-_/g, ' - ').replace(/_/g, ' ')
}

function semanaLabel(fimISO) {
  const fim = new Date(fimISO + 'T00:00:00')
  const ini = new Date(fim); ini.setDate(ini.getDate() - 7)
  const f = d => d.toLocaleDateString('pt-PT', { day: '2-digit', month: 'short' })
  return `${f(ini)} — ${f(fim)} ${fim.getFullYear()}`
}

export function RelatoriosAdmin() {
  const [semanas, setSemanas] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  const load = useCallback(async () => {
    setLoading(true); setError(null)
    try {
      const r = await apiFetch('/api/crm/relatorios-conversas')
      const j = await r.json()
      if (!r.ok) throw new Error(j.error || 'Falha ao carregar')
      setSemanas(Array.isArray(j) ? j : [])
    } catch (e) { setError(e) }
    setLoading(false)
  }, [])

  useEffect(() => { load() }, [load])

  return (
    <div className="space-y-4">
      <div className="flex items-start justify-between gap-3">
        <p className="text-sm text-ink-muted ">
          Gerados automaticamente todas as sextas-feiras às 04:00 a partir das conversas WhatsApp da comunidade
          (texto e áudios): resumo executivo, tarefas pendentes e um anexo por grupo com actividade. As tarefas
          entram em <span className="font-semibold">Agenda &rsaquo; Tarefas</span> com o estado "A fazer".
        </p>
        <button onClick={load} className="p-2 rounded-lg border border-line text-ink-muted hover:text-ink hover:bg-surface-muted transition-colors duration-fast" title="Atualizar" aria-label="Atualizar">
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>
      {error && <ErrorState compact title="Não foi possível carregar os relatórios de conversas" error={error} onRetry={load} />}
      {loading ? (
        <div className="flex items-center gap-2 text-sm text-ink-muted"><Loader2 className="w-4 h-4 animate-spin" /> A carregar…</div>
      ) : !semanas.length ? (
        <p className="text-sm text-ink-muted">Ainda não há relatórios de conversas.</p>
      ) : semanas.map(s => {
        const principais = s.ficheiros.filter(f => /^0\d_/.test(f.nome))
        const grupos = s.ficheiros.filter(f => !/^0\d_/.test(f.nome))
        return (
          <div key={s.semana} className="rounded-xl border border-line  bg-surface-raised  p-4">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-base font-semibold text-ink ">Semana {semanaLabel(s.semana)}</h3>
              <span className="text-xs text-ink-muted">{grupos.length} {grupos.length === 1 ? 'grupo' : 'grupos'}</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mb-3">
              {principais.map(f => {
                const exec = /Resumo_executivo/i.test(f.nome)
                const Icon = exec ? FileText : ListChecks
                return (
                  <a key={f.nome} href={f.url || '#'} target="_blank" rel="noreferrer"
                    className="flex items-center gap-2 px-3 py-2 rounded-lg border border-line bg-surface text-sm font-semibold text-ink hover:bg-surface-muted transition-colors duration-fast">
                    <Icon className="w-4 h-4 text-ink-muted" /> {exec ? 'Resumo executivo' : 'Tarefas pendentes'}
                    <ExternalLink className="w-3.5 h-3.5 ml-auto text-ink-muted" />
                  </a>
                )
              })}
            </div>
            {grupos.length > 0 && <p className="text-xs uppercase tracking-wide text-ink-muted mb-1.5">Anexos por grupo</p>}
            <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-2">
              {grupos.map(f => (
                <a key={f.nome} href={f.url || '#'} target="_blank" rel="noreferrer"
                  className="flex items-center gap-2 px-3 py-2 rounded-lg border border-line  text-sm text-ink hover:border-ink/20 hover:bg-surface-muted transition-colors duration-fast">
                  <FileText className="w-4 h-4 text-ink-muted shrink-0" />
                  <span className="truncate">{nomeDocumento(f.nome)}</span>
                  <span className="ml-auto text-xs text-ink-muted shrink-0">{fmtSize(f.tamanho)}</span>
                </a>
              ))}
            </div>
          </div>
        )
      })}
    </div>
  )
}
