/**
 * Chamadas gravadas com o investidor (aba Reuniões): upload do áudio de uma
 * cold call com discovery, recontacto ou chamada de oportunidade, transcrição
 * pelo worker Whisper local e avaliação pelo Claude contra o SOP 23 v3.1. O registo manual (resultado, próximo passo,
 * temperatura, data de follow-up) é a fonte de verdade; a IA só sugere.
 * A leitura agregada fica em Administração > Chamadas > Investidores.
 */
import { useState, useEffect, useCallback } from 'react'
import {
  Mic, Upload, Loader2, Trash2, RefreshCw, Sparkles, ChevronDown, ChevronRight,
  AlertTriangle, ThumbsUp, ThumbsDown, CheckCircle2, XCircle, FileText, Check, ClipboardCheck,
} from 'lucide-react'
import { RevisaoCallModal } from './RevisaoCallInvestidor.jsx'
import { apiFetch } from '../../lib/api.js'
import { useToast } from '../ui/Toast.jsx'
import { friendlyError } from '../../lib/friendlyError.js'
import { confirmar } from '../ui/ConfirmDialog.jsx'
import { inputClass } from './RegistoManualFieldset.jsx'
import {
  TIPO_CHAMADA_INV_LABEL, TIPOS_CHAMADA_INV_ATUAIS, RESULTADO_INV_LABEL, PROXIMO_PASSO_INV_LABEL, TEMPERATURA_INV_LABEL,
  PASSOS_INV_LABEL, CRITERIOS_CLASSIFICACAO_LABEL, corNota, corBarra,
} from '../../lib/chamadasInvestidor.js'
import { CRITERIOS_DISCOVERY, calcularClasseDiscovery } from '../../../supabase/functions/_shared/classeInvestidor.js'

const AUDIO_ACCEPT = 'audio/*,.mp3,.m4a,.wav,.ogg,.webm,.mp4,.aac'
const EM_PROCESSAMENTO = ['pendente', 'a_transcrever', 'aguarda_analise', 'a_analisar']
const hojeISO = () => new Date().toISOString().slice(0, 10)

const ESTADO_META = {
  pendente:      { label: 'Em fila para transcrever', cls: 'bg-warning/10 text-warning border-warning/30', spin: false },
  a_transcrever: { label: 'A transcrever…', cls: 'bg-surface-muted text-ink border-line', spin: true },
  transcrito:    { label: 'Transcrito', cls: 'bg-surface-muted text-ink border-line', spin: false },
  aguarda_analise: { label: 'Em fila para analisar', cls: 'bg-warning/10 text-warning border-warning/30', spin: false },
  a_analisar:    { label: 'A analisar…', cls: 'bg-surface-muted text-ink border-line', spin: true },
  analisado:     { label: 'Analisado', cls: 'bg-success/10 text-success border-success/30', spin: false },
  erro:          { label: 'Erro', cls: 'bg-danger/10 text-danger border-danger/30', spin: false },
}

const REGISTO_KEYS = ['resultado', 'proximo_passo', 'temperatura', 'data_follow_up', 'notas']

function fmtDia(d) {
  if (!d) return '—'
  const dt = new Date(String(d).slice(0, 10) + 'T00:00:00')
  return Number.isNaN(dt.getTime()) ? d : dt.toLocaleDateString('pt-PT')
}

function fmtDuracao(seg) {
  if (!seg && seg !== 0) return null
  const m = Math.floor(seg / 60)
  return m > 0 ? `${m}min ${seg % 60}s` : `${seg}s`
}

function Lista({ titulo, itens, icon }) {
  if (!Array.isArray(itens) || itens.length === 0) return null
  return (
    <div>
      <p className="text-xs font-semibold text-ink-muted mb-1.5">{titulo}</p>
      <ul className="space-y-1">
        {itens.map((it, i) => (
          <li key={i} className="text-xs text-ink-muted flex items-start gap-1.5">
            <span className="shrink-0 mt-0.5">{icon}</span><span>{it}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

function Select({ label, value, options, onChange }) {
  return (
    <label className="block text-xs text-ink-muted">{label}
      <select value={value || ''} onChange={e => onChange(e.target.value || null)} className={`mt-1 ${inputClass}`}>
        <option value="">—</option>
        {Object.entries(options).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
      </select>
    </label>
  )
}

function RegistoManual({ g, onGuardar }) {
  const [form, setForm] = useState(() => Object.fromEntries(REGISTO_KEYS.map(k => [k, g[k] ?? null])))
  const [saving, setSaving] = useState(false)
  useEffect(() => { setForm(Object.fromEntries(REGISTO_KEYS.map(k => [k, g[k] ?? null]))) }, [g])
  const set = (k, v) => setForm(f => ({ ...f, [k]: v }))
  const a = g.analise || {}
  const sugestoes = {
    resultado: a.sugestao_resultado, proximo_passo: a.sugestao_proximo_passo,
    temperatura: a.sugestao_temperatura, data_follow_up: a.sugestao_data_follow_up,
  }
  const temSugestao = Object.values(sugestoes).some(v => v)

  async function guardar(payload, fonte) {
    setSaving(true)
    try { await onGuardar(g.id, payload, fonte) } finally { setSaving(false) }
  }

  return (
    <div className="rounded-lg border border-line p-3 space-y-3 bg-surface">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <p className="text-xs font-semibold text-ink">Registo da chamada</p>
        {g.registo_fonte && (
          <span className="text-[11px] text-ink-muted">
            {g.registo_fonte === 'ia_sugestao_confirmada' ? 'Sugestão da IA confirmada' : g.registo_fonte === 'ia' ? 'Registado pela IA (por confirmar)' : 'Preenchido manualmente'}
          </span>
        )}
      </div>
      {temSugestao && (
        <div className="rounded-lg bg-accent/10 border border-accent/30 p-2.5 text-xs text-ink space-y-1.5">
          <p className="font-semibold flex items-center gap-1.5"><Sparkles className="w-3.5 h-3.5" /> Sugestão da IA</p>
          <p className="text-ink-muted">
            {[RESULTADO_INV_LABEL[sugestoes.resultado], PROXIMO_PASSO_INV_LABEL[sugestoes.proximo_passo],
              TEMPERATURA_INV_LABEL[sugestoes.temperatura], sugestoes.data_follow_up && `Follow-up a ${fmtDia(sugestoes.data_follow_up)}`]
              .filter(Boolean).join(' · ')}
          </p>
          {a.sugestao_justificacao && <p className="text-ink-muted italic">{a.sugestao_justificacao}</p>}
          <button type="button" disabled={saving}
            onClick={() => guardar(Object.fromEntries(Object.entries(sugestoes).filter(([, v]) => v)), 'ia_sugestao_confirmada')}
            className="px-2.5 py-1 rounded-lg bg-accent text-accent-foreground text-xs font-medium disabled:opacity-50">
            Aceitar sugestão
          </button>
        </div>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Select label="Resultado" value={form.resultado} options={RESULTADO_INV_LABEL} onChange={v => set('resultado', v)} />
        <Select label="Próximo passo" value={form.proximo_passo} options={PROXIMO_PASSO_INV_LABEL} onChange={v => set('proximo_passo', v)} />
        <Select label="Temperatura do lead" value={form.temperatura} options={TEMPERATURA_INV_LABEL} onChange={v => set('temperatura', v)} />
        <label className="block text-xs text-ink-muted">Data do próximo contacto
          <input type="date" value={form.data_follow_up || ''} onChange={e => set('data_follow_up', e.target.value || null)} className={`mt-1 ${inputClass}`} />
        </label>
      </div>
      <label className="block text-xs text-ink-muted">Notas
        <textarea rows={2} value={form.notas || ''} onChange={e => set('notas', e.target.value)} className={`mt-1 ${inputClass}`} />
      </label>
      <button type="button" disabled={saving} onClick={() => guardar(form, 'manual')}
        className="px-3 py-1.5 text-xs font-medium rounded-lg bg-ink text-surface hover:opacity-90 disabled:opacity-50 flex items-center gap-1.5">
        {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Check className="w-3.5 h-3.5" />} Guardar registo
      </button>
    </div>
  )
}

const LABEL_ABORDADO = { sim: 'Sim', parcial: 'Parcial', nao: 'Não' }
const ICONE_ABORDADO = { sim: '✓', parcial: '~', nao: '✗' }
const ESTILO_ABORDADO = { sim: 'bg-success/15 text-success border-success/30', parcial: 'bg-warning/15 text-warning border-warning/30', nao: 'bg-danger/15 text-danger border-danger/30' }
const abordadoDe = (p) => p?.abordado || (Number(p?.nota) >= 2 ? 'sim' : Number(p?.nota) === 1 ? 'parcial' : Number.isFinite(Number(p?.nota)) && p?.nota !== null ? 'nao' : null)

// Cumprimento do SOP 23 em etiquetas: cor = abordado, número = nota. Clicar abre o detalhe.
function TopicosSOP({ passos }) {
  const [sel, setSel] = useState(null)
  const notas = passos.map(([, p]) => Number(p?.nota)).filter(Number.isFinite)
  const pct = notas.length ? Math.round(notas.reduce((s, n) => s + n, 0) / (notas.length * 2) * 100) : null
  const abordados = passos.filter(([, p]) => abordadoDe(p) === 'sim').length
  const naoAb = passos.filter(([, p]) => abordadoDe(p) === 'nao').map(([k]) => PASSOS_INV_LABEL[k] || k)
  const p = sel && passos.find(([k]) => k === sel)?.[1]
  return (
    <div>
      <div className="flex items-center justify-between mb-2">
        <p className="text-xs font-semibold text-ink-muted">Cumprimento do SOP 23</p>
        <p className="text-[11px] text-ink-muted num">{abordados}/{passos.length} abordados{pct != null && ` · nota ${pct}%`}</p>
      </div>
      <div className="flex flex-wrap gap-1.5">
        {passos.map(([k, q]) => {
          const ab = abordadoDe(q)
          const nota = Number(q?.nota)
          return (
            <button key={k} type="button" onClick={() => setSel(s => (s === k ? null : k))}
              className={`text-[11px] px-2 py-1 rounded-md border font-medium ${ESTILO_ABORDADO[ab] || 'border-line text-ink-muted'} ${sel === k ? 'ring-2 ring-brand' : ''}`}>
              {ICONE_ABORDADO[ab] || '·'} {PASSOS_INV_LABEL[k] || k} <span className={`num font-bold ${nota >= 2 ? 'text-success' : nota === 1 ? 'text-warning' : Number.isFinite(nota) ? 'text-danger' : ''}`}>{Number.isFinite(nota) ? `${nota}/2` : '—'}</span>
            </button>
          )
        })}
      </div>
      {naoAb.length > 0 && <p className="text-[11px] text-danger mt-1.5">Não abordado: {naoAb.join(', ')}</p>}
      {p && (
        <div className="mt-2 rounded-lg border border-line bg-surface p-2.5 text-xs space-y-1">
          <p className="font-semibold text-ink">{PASSOS_INV_LABEL[sel] || sel} · {LABEL_ABORDADO[abordadoDe(p)] || '—'}</p>
          {p.pergunta && <p><span className="text-ink-muted">Perguntámos:</span> {p.pergunta}</p>}
          <p><span className="text-ink-muted">Respondeu:</span> {p.resposta || '—'}</p>
          {p.evidencia && <p className="text-ink-muted italic">«{p.evidencia}»</p>}
          {p.comentario && <p className="text-ink-muted">A melhorar: {p.comentario}</p>}
        </div>
      )}
    </div>
  )
}

export function Analise({ g }) {
  const a = g.analise
  if (!a) return null
  const passos = Object.entries(a.passos || {})
  const conf = a.conformidade || {}
  const dados = a.dados_recolhidos || {}
  const pc = a.pre_classificacao || {}
  const pcNotas = Object.keys(CRITERIOS_CLASSIFICACAO_LABEL).map(k => pc[k]).filter(v => Number.isFinite(Number(v)) && v !== null)
  const pcTotal = pcNotas.length === 5 ? pcNotas.reduce((s, n) => s + Number(n), 0) : null
  const sd = a.scorecard_discovery || null
  let sdCalc = null
  try { sdCalc = sd ? calcularClasseDiscovery(sd) : null } catch { sdCalc = null }
  const dadosLinhas = [
    ['Tipo', dados.tipo_investidor], ['Capital mín.', dados.capital_min && `${Number(dados.capital_min).toLocaleString('pt-PT')} €`],
    ['Capital máx.', dados.capital_max && `${Number(dados.capital_max).toLocaleString('pt-PT')} €`],
    ['Capital disponível', dados.capital_disponivel_quando], ['ROI pretendido', dados.roi_pretendido],
    ['Experiência', dados.experiencia], ['Intervalo de montante', ({ ate_25k: 'Até 25 mil', '25k_50k': '25 a 50 mil', menos_50k: 'Menos de 50 mil', '50k_200k': '50 a 200 mil', '200k_300k': '200 a 300 mil', mais_300k: 'Mais de 300 mil' })[dados.intervalo_montante] || dados.intervalo_montante],
    ['Capital disponível (hoje)', dados.capital_disponivel], ['Decisor', dados.decisor], ['Objetivo', dados.objetivo], ['Motivo real', dados.motivo_real],
    ['Urgência', dados.urgencia], ['Capital hoje e rendimento', dados.capital_hoje_rendimento], ['Desafio', dados.desafio],
    ['Perfil', (dados.perfil || dados.via) && `${({ passivo: 'Passivo', co_investidor: 'Co-investidor', ativo: 'Ativo' })[dados.perfil] || dados.perfil || dados.via}${dados.sinais_coerentes === false ? ' (sinais não batem)' : ''}`],
    ['Rentabilidade pretendida', dados.expectativa], ['Teste de compromisso', ({ nda_enviado: 'NDA enviado', criterios_por_email: 'Critérios por email', decisor_na_reuniao: 'Outro decisor na reunião', recusou: 'Recusou', nao_feito: 'Não feito' })[dados.teste_compromisso] || dados.teste_compromisso],
    ['O que falta', dados.o_que_falta],
    ['Estratégia', dados.estrategia], ['Tipo de imóvel', dados.tipo_imovel], ['Equipa de obras', dados.equipa_obras],
  ].filter(([, v]) => v)

  return (
    <div className="space-y-4">
      {(dadosLinhas.length > 0 || dados.dados_em_falta?.length > 0) && (
        <div className="rounded-lg border border-brand/40 bg-brand/5 p-3">
          <p className="text-xs font-semibold text-ink mb-2">Dados recolhidos na chamada</p>
          {dadosLinhas.length > 0 && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-4 gap-y-1.5">
              {dadosLinhas.map(([k, v]) => (
                <div key={k} className="text-xs"><p className="text-[10px] uppercase tracking-wide text-ink-muted">{k}</p><p className="text-ink font-medium">{v}</p></div>
              ))}
            </div>
          )}
          {dados.dados_em_falta?.length > 0 && (
            <p className="text-xs text-warning mt-2">Ficou por recolher: {dados.dados_em_falta.join(', ')}</p>
          )}
        </div>
      )}

      {a.resumo && <p className="text-sm text-ink">{a.resumo}</p>}

      {(conf.promessa_rentabilidade_garantida || conf.informacao_financeira_detalhada_cedo || conf.abriu_com_tem_2_minutos || conf.fala_mais_de_metade || conf.urgencia_inventada) && (
        <div className="rounded-lg border border-danger/30 bg-danger/10 p-2.5 text-xs text-danger flex items-start gap-2">
          <AlertTriangle className="w-4 h-4 shrink-0" />
          <div>
            <p className="font-semibold">Alerta de conformidade (SOP 23)</p>
            {conf.promessa_rentabilidade_garantida && <p>Houve promessa de rentabilidade garantida.</p>}
            {conf.informacao_financeira_detalhada_cedo && <p>Foram mostradas oportunidades, números ou retornos antes da apresentação.</p>}
            {conf.abriu_com_tem_2_minutos && <p>Abriu com "tem 2 minutos?".</p>}
            {conf.fala_mais_de_metade && <p>Quem ligou falou mais de metade do tempo (regra 70/30).</p>}
            {conf.urgencia_inventada && <p>Foi criada uma urgência inventada.</p>}
            {conf.comentario && <p className="text-ink-muted mt-1">{conf.comentario}</p>}
          </div>
        </div>
      )}

      {passos.length > 0 && <TopicosSOP passos={passos} />}

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Lista titulo="Pontos fortes" itens={a.pontos_fortes} icon={<ThumbsUp className="w-3 h-3 text-success" />} />
        <Lista titulo="Pontos a melhorar" itens={a.pontos_fracos} icon={<ThumbsDown className="w-3 h-3 text-danger" />} />
      </div>

      {Array.isArray(a.objeccoes) && a.objeccoes.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-ink-muted mb-1.5">Objecções</p>
          <div className="space-y-2">
            {a.objeccoes.map((o, i) => (
              <div key={i} className="text-xs rounded-lg border border-line p-2 space-y-0.5">
                <p className="text-ink flex items-center gap-1.5">
                  {o.eficaz ? <CheckCircle2 className="w-3.5 h-3.5 text-success shrink-0" /> : <XCircle className="w-3.5 h-3.5 text-danger shrink-0" />}
                  {o.objeccao}
                </p>
                {o.resposta_dada && <p className="text-ink-muted">Respondemos: {o.resposta_dada}</p>}
                {o.sugestao && <p className="text-ink">Melhor resposta: {o.sugestao}</p>}
              </div>
            ))}
          </div>
        </div>
      )}

      {Array.isArray(a.melhorias_script) && a.melhorias_script.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-ink-muted mb-1.5">Melhorias ao script</p>
          <div className="space-y-2">
            {a.melhorias_script.map((m, i) => (
              <div key={i} className="text-xs rounded-lg bg-surface p-2 border border-line">
                {m.momento && <p className="text-[10px] uppercase tracking-wide text-ink-muted mb-0.5">{m.momento}</p>}
                {m.em_vez_de && <p className="text-ink-muted line-through">{m.em_vez_de}</p>}
                {m.dizer && <p className="text-ink">{m.dizer}</p>}
              </div>
            ))}
          </div>
        </div>
      )}


      {pcNotas.length > 0 && (
        <div>
          <p className="text-xs font-semibold text-ink-muted mb-1.5">
            Pré-classificação indicativa {pcTotal != null && <span className="text-ink">· {pcTotal}/25</span>}
          </p>
          <div className="flex flex-wrap gap-1.5">
            {Object.entries(CRITERIOS_CLASSIFICACAO_LABEL).map(([k, l]) => pc[k] != null && (
              <span key={k} className="text-[11px] px-2 py-0.5 rounded-full bg-surface-muted text-ink">{l}: {pc[k]}/5</span>
            ))}
          </div>
          {pc.justificacao && <p className="text-[11px] text-ink-muted mt-1">{pc.justificacao}</p>}
          <p className="text-[11px] text-ink-muted mt-1">Não altera a classificação da ficha: a classe sai do scorecard da discovery (SOP 23).</p>
        </div>
      )}

      {sd && (
        <div>
          <p className="text-xs font-semibold text-ink-muted mb-1.5">
            Scorecard de qualificação (prova deste contacto)
            {sdCalc?.total != null && <span className="text-ink"> · {sdCalc.total}/12 · classe {sdCalc.classe}</span>}
          </p>
          <ul className="space-y-1">
            {CRITERIOS_DISCOVERY.map(c => sd[c.chave] && (
              <li key={c.chave} className="text-[11px] text-ink">
                <span className="font-medium">{c.label}: {sd[c.chave].nota ?? '—'}/2</span>
                {sd[c.chave].evidencia && <span className="text-ink-muted"> · "{sd[c.chave].evidencia}"{sd[c.chave].minuto ? ` (${sd[c.chave].minuto})` : ''}</span>}
              </li>
            ))}
          </ul>
          <p className="text-[11px] text-ink-muted mt-1">Critérios sem prova nesta conversa mantêm a nota dos contactos anteriores. Com os 6 critérios a classe fica definida automaticamente (separador Avaliação, com histórico).</p>
        </div>
      )}

      {a.proximo_passo && (
        <div className="rounded-lg bg-surface border border-line p-2.5 text-xs">
          <span className="font-semibold text-ink">Próximo passo recomendado: </span><span className="text-ink-muted">{a.proximo_passo}</span>
        </div>
      )}
    </div>
  )
}

function ChamadaCard({ g, busy, onAnalisar, onRetomar, onApagar, onGuardarRegisto, onRever }) {
  const [aberto, setAberto] = useState(false)
  const [verTranscricao, setVerTranscricao] = useState(false)
  const em = ESTADO_META[g.estado] || ESTADO_META.pendente
  const dur = fmtDuracao(g.duracao_seg)

  return (
    <div className="rounded-xl border border-line overflow-hidden bg-surface-raised">
      <div className="flex items-center gap-3 p-3 cursor-pointer" onClick={() => setAberto(o => !o)}>
        {aberto ? <ChevronDown className="w-4 h-4 text-ink-muted shrink-0" /> : <ChevronRight className="w-4 h-4 text-ink-muted shrink-0" />}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-sm font-medium text-ink">{TIPO_CHAMADA_INV_LABEL[g.tipo_chamada] || 'Chamada'}</span>
            <span className="text-xs text-ink-muted">{fmtDia(g.data_chamada)}</span>
            {dur && <span className="text-xs text-ink-muted">· {dur}</span>}
            {g.realizada_por && <span className="text-xs text-ink-muted">· {g.realizada_por}</span>}
            {g.tarefa_id && <span className="text-[11px] px-2 py-0.5 rounded-full bg-accent/10 text-accent-ink" title={g.titulo || ''}>Ligada à call agendada</span>}
          </div>
          <div className="flex items-center gap-1.5 flex-wrap mt-1">
            <span className={`text-[11px] px-2 py-0.5 rounded-full border flex items-center gap-1 ${em.cls}`}>
              {em.spin && <Loader2 className="w-3 h-3 animate-spin" />}{em.label}
            </span>
            {g.resultado && <span className="text-[11px] px-2 py-0.5 rounded-full bg-surface-muted text-ink">{RESULTADO_INV_LABEL[g.resultado]}</span>}
            {g.proximo_passo && <span className="text-[11px] px-2 py-0.5 rounded-full bg-surface-muted text-ink">{PROXIMO_PASSO_INV_LABEL[g.proximo_passo]}</span>}
          </div>
        </div>
        {g.nota_sop != null && (
          <span className={`text-sm font-semibold px-2.5 py-1 rounded-lg num shrink-0 ${corNota(g.nota_sop)}`} title="Nota SOP 23 (0-100)">{g.nota_sop}</span>
        )}
        <div className="flex items-center gap-1 shrink-0" onClick={e => e.stopPropagation()}>
          {g.estado === 'erro' && (
            <button type="button" onClick={() => onRetomar(g.id)} disabled={!!busy} title="Tentar transcrever de novo"
              className="p-1.5 rounded text-ink-muted hover:text-ink hover:bg-surface-muted disabled:opacity-50">
              <RefreshCw className={`w-3.5 h-3.5 ${busy === 'retomar' ? 'animate-spin' : ''}`} />
            </button>
          )}
          {g.transcricao && !EM_PROCESSAMENTO.includes(g.estado) && (
            <button type="button" onClick={() => onAnalisar(g.id)} disabled={!!busy} title={g.analise ? 'Analisar de novo' : 'Analisar'}
              className="p-1.5 rounded text-ink-muted hover:text-ink hover:bg-surface-muted disabled:opacity-50">
              {busy === 'analisar' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Sparkles className="w-3.5 h-3.5" />}
            </button>
          )}
          {g.analise && (
            <button type="button" title="Relatório PDF da chamada (SOP 23)"
              onClick={async () => {
                try {
                  const r = await apiFetch(`/api/crm/chamadas-investidores/${g.id}/relatorio-pdf`)
                  if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Falha ao gerar o PDF')
                  const url = URL.createObjectURL(await r.blob())
                  window.open(url, '_blank')
                  setTimeout(() => URL.revokeObjectURL(url), 60000)
                } catch (e) { alert(e.message) }
              }}
              className="p-1.5 rounded text-ink-muted hover:text-ink hover:bg-surface-muted">
              <FileText className="w-3.5 h-3.5" />
            </button>
          )}
          {g.estado === 'analisado' && (
            <button type="button" onClick={() => onRever(g.id)} title="Rever call: o que foi preenchido na ficha e o que falta decidir"
              className={`flex items-center gap-1 px-2 py-1 rounded text-xs font-medium ${g.registo_confirmado_em ? 'text-ink-muted hover:text-ink hover:bg-surface-muted' : 'bg-accent/15 text-accent-ink hover:bg-accent/25'}`}>
              <ClipboardCheck className="w-3.5 h-3.5" /> {g.registo_confirmado_em ? 'Revista' : 'Rever call'}
            </button>
          )}
          <button type="button" onClick={() => onApagar(g.id)} disabled={!!busy} title="Apagar"
            className="p-1.5 rounded text-red-400 hover:text-danger hover:bg-danger/10 disabled:opacity-50">
            <Trash2 className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {aberto && (
        <div className="border-t border-line p-3 space-y-4">
          {g.erro && <p className="text-xs text-danger">{g.erro}</p>}
          {EM_PROCESSAMENTO.includes(g.estado) && !g.analise && (
            <p className="text-xs text-ink-muted">A transcrição e a análise correm no Mac (worker de 3 em 3 minutos, Claude Code no plano). A análise aparece aqui automaticamente.</p>
          )}
          <Analise g={g} />
          <RegistoManual g={g} onGuardar={onGuardarRegisto} />
          {g.transcricao && (
            <div>
              <button type="button" onClick={() => setVerTranscricao(v => !v)} className="text-xs text-ink-muted hover:text-ink flex items-center gap-1.5">
                <FileText className="w-3.5 h-3.5" /> {verTranscricao ? 'Esconder transcrição' : 'Ver transcrição'}
              </button>
              {verTranscricao && (
                <div className="mt-2 text-xs whitespace-pre-wrap max-h-80 overflow-y-auto rounded-lg bg-surface p-2.5 border border-line space-y-0.5">
                  {g.analise?.transcricao_falantes
                    ? g.analise.transcricao_falantes.split('\n').map((l, i) => {
                        const inv = l.startsWith('Investidor:')
                        return <p key={i} className={inv ? 'text-ink' : 'text-ink-muted'}><span className={`font-semibold ${inv ? 'text-brand' : ''}`}>{l.split(':')[0]}:</span>{l.slice(l.indexOf(':') + 1)}</p>
                      })
                    : <p className="text-ink-muted">{g.transcricao}</p>}
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export function ChamadasInvestidor({ investidorId }) {
  const toast = useToast()
  const [chamadas, setChamadas] = useState([])
  const [loading, setLoading] = useState(true)
  const [adding, setAdding] = useState(false)
  const [nova, setNova] = useState({ tipo_chamada: 'cold_call', data_chamada: hojeISO(), file: null, tarefa_id: '' })
  const [calls, setCalls] = useState([]) // calls agendadas para ligar à gravação
  const [enviando, setEnviando] = useState(false)
  const [busy, setBusy] = useState({})
  const [rever, setRever] = useState(null) // id da gravação no ecrã "Rever call"

  const load = useCallback(async () => {
    try {
      const r = await apiFetch(`/api/crm/investidores/${investidorId}/chamadas`)
      const d = await r.json()
      setChamadas(Array.isArray(d) ? d : [])
    } catch { setChamadas([]) }
    setLoading(false)
  }, [investidorId])
  useEffect(() => { load() }, [load])

  // Tipo pré-selecionado pela preparação da call (calculado pelo histórico),
  // para a análise usar o guião certo do SOP 23.
  const [sugerido, setSugerido] = useState(null)
  useEffect(() => {
    let vivo = true
    apiFetch(`/api/crm/investidores/${investidorId}/tipo-chamada-sugerido`).then(r => r.json()).then(d => {
      if (!vivo || !d?.tipo) return
      setSugerido(d)
      setNova(n => ({ ...n, tipo_chamada: d.tipo }))
    }).catch(() => {})
    return () => { vivo = false }
  }, [investidorId])

  // Calls agendadas (últimos 14 dias até amanhã): a gravação fica ligada à call escolhida.
  useEffect(() => {
    if (!adding) return
    let vivo = true
    apiFetch(`/api/crm/investidores/${investidorId}/calls-para-gravacao`).then(r => r.json()).then(d => {
      if (!vivo || !Array.isArray(d)) return
      setCalls(d)
      const livre = d.find(c => !c.gravacao_id && String(c.quando || '').slice(0, 10) <= hojeISO())
      if (livre) setNova(n => ({ ...n, tarefa_id: livre.id, tipo_chamada: livre.tipo_chamada, data_chamada: String(livre.quando).slice(0, 10) }))
    }).catch(() => {})
    return () => { vivo = false }
  }, [adding, investidorId])

  const temPendentes = chamadas.some(g => EM_PROCESSAMENTO.includes(g.estado))
  useEffect(() => {
    if (!temPendentes) return
    const t = setInterval(load, 15000)
    return () => clearInterval(t)
  }, [temPendentes, load])

  async function enviar(e) {
    e.preventDefault()
    if (!nova.file) return
    setEnviando(true)
    try {
      const fd = new FormData()
      fd.append('audio', nova.file)
      fd.append('tipo_chamada', nova.tipo_chamada)
      fd.append('data_chamada', nova.data_chamada)
      if (nova.tarefa_id) fd.append('tarefa_id', nova.tarefa_id)
      const r = await apiFetch(`/api/crm/investidores/${investidorId}/chamadas`, { method: 'POST', body: fd })
      const d = await r.json()
      if (!r.ok) throw new Error(d.error || 'Falha ao carregar a chamada')
      setChamadas(p => [d, ...p])
      setAdding(false)
      setNova({ tipo_chamada: sugerido?.tipo || 'cold_call', data_chamada: hojeISO(), file: null, tarefa_id: '' })
      toast(nova.tarefa_id ? 'Chamada carregada e ligada à call agendada (marcada como concluída). Fica em fila para transcrever e analisar.' : 'Chamada carregada. Fica em fila para transcrever e analisar.', 'success')
    } catch (err) { toast(friendlyError(err.message || 'Falha ao carregar a chamada'), 'error') }
    setEnviando(false)
  }

  async function accao(id, tipo, fn) {
    setBusy(p => ({ ...p, [id]: tipo }))
    try { await fn() } catch (err) { toast(friendlyError(err.message || 'Falhou'), 'error') }
    setBusy(p => ({ ...p, [id]: null }))
  }

  const analisar = (id) => accao(id, 'analisar', async () => {
    const r = await apiFetch(`/api/crm/chamadas-investidores/${id}/analisar`, { method: 'POST' })
    const d = await r.json()
    if (!r.ok) throw new Error(d.error || 'Falha na análise')
    setChamadas(p => p.map(g => g.id === id ? d : g))
    toast('Análise em fila. O Mac corre-a no próximo ciclo (até 3 minutos).', 'success')
  })

  const retomar = (id) => accao(id, 'retomar', async () => {
    const r = await apiFetch(`/api/crm/gravacoes/${id}/retomar`, { method: 'POST' })
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Não foi possível retomar')
    await load()
  })

  async function apagar(id) {
    if (!(await confirmar('Apagar esta chamada, o áudio e a análise?'))) return
    accao(id, 'apagar', async () => {
      const r = await apiFetch(`/api/crm/chamadas-investidores/${id}`, { method: 'DELETE' })
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Falha ao apagar')
      setChamadas(p => p.filter(g => g.id !== id))
    })
  }

  async function guardarRegisto(id, payload, fonte) {
    try {
      const r = await apiFetch(`/api/crm/chamadas-investidores/${id}/registo`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, registo_fonte: fonte }),
      })
      const d = await r.json()
      if (!r.ok) throw new Error(d.error || 'Falha ao guardar registo')
      setChamadas(p => p.map(g => g.id === id ? d : g))
      toast('Registo guardado', 'success')
    } catch (err) { toast(friendlyError(err.message || 'Falha ao guardar registo'), 'error') }
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="flex items-center gap-2">
          <Mic className="w-4 h-4 text-ink-muted" />
          <div>
            <h3 className="text-sm font-semibold text-ink">Chamadas gravadas</h3>
            <p className="text-xs text-ink-muted">Cold call com discovery, recontacto e chamada de oportunidade (SOP 23 v3.1)</p>
          </div>
        </div>
        {!adding && (
          <button type="button" onClick={() => setAdding(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg bg-ink text-surface hover:opacity-90">
            <Upload className="w-3.5 h-3.5" /> Carregar chamada
          </button>
        )}
      </div>

      {adding && (
        <form onSubmit={enviar} className="bg-surface-raised rounded-xl border border-line p-4 space-y-3">
          <label className="block text-xs text-ink-muted">Call agendada a que pertence esta gravação
            <select value={nova.tarefa_id} className={`mt-1 ${inputClass}`}
              onChange={e => {
                const c = calls.find(x => x.id === e.target.value)
                setNova(n => c ? { ...n, tarefa_id: c.id, tipo_chamada: c.tipo_chamada, data_chamada: String(c.quando).slice(0, 10) } : { ...n, tarefa_id: '' })
              }}>
              <option value="">Nenhuma (call sem agendamento)</option>
              {calls.map(c => (
                <option key={c.id} value={c.id} disabled={!!c.gravacao_id}>
                  {String(c.quando || '').slice(0, 16).replace('T', ' ')} · {c.tarefa}{c.gravacao_id ? ' (já tem gravação)' : ''}{['Concluída', 'Concluida'].includes(c.status) ? ' · concluída' : ''}
                </option>
              ))}
            </select>
            {nova.tarefa_id && <span className="block mt-1 text-[11px]">O tipo e a data vêm da call escolhida, que fica concluída ao carregar.</span>}
          </label>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Select label="Tipo de chamada" value={nova.tipo_chamada} options={Object.fromEntries(TIPOS_CHAMADA_INV_ATUAIS.map(k => [k, TIPO_CHAMADA_INV_LABEL[k]]))}
              onChange={v => setNova(n => ({ ...n, tipo_chamada: v || 'cold_call' }))} />
            {sugerido?.motivo && nova.tipo_chamada === sugerido.tipo && (
              <p className="sm:col-span-3 -mt-1 text-[11px] text-ink-muted order-last">Pré-selecionado pelo histórico: {sugerido.motivo}</p>
            )}
            <label className="block text-xs text-ink-muted">Data da chamada
              <input type="date" required value={nova.data_chamada} onChange={e => setNova(n => ({ ...n, data_chamada: e.target.value }))} className={`mt-1 ${inputClass}`} />
            </label>
            <label className="block text-xs text-ink-muted">Áudio (mp3, m4a, wav, ogg, aac)
              <input type="file" required accept={AUDIO_ACCEPT} onChange={e => setNova(n => ({ ...n, file: e.target.files?.[0] || null }))}
                className="mt-1 block w-full text-sm text-ink-muted" />
            </label>
          </div>
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setAdding(false)} className="px-3 py-1.5 text-xs font-medium rounded-lg bg-surface-muted text-ink-muted hover:bg-line">
              Cancelar
            </button>
            <button type="submit" disabled={enviando || !nova.file}
              className="px-3 py-1.5 text-xs font-medium rounded-lg bg-ink text-surface hover:opacity-90 disabled:opacity-50 flex items-center gap-1.5">
              {enviando && <Loader2 className="w-3.5 h-3.5 animate-spin" />}{enviando ? 'A carregar...' : 'Carregar'}
            </button>
          </div>
        </form>
      )}

      {loading ? (
        <p className="text-xs text-ink-muted text-center py-3">A carregar...</p>
      ) : chamadas.length === 0 ? (
        !adding && <p className="text-xs text-ink-muted text-center py-3 rounded-xl border border-dashed border-line">Sem chamadas gravadas</p>
      ) : (
        <div className="space-y-2">
          {chamadas.map(g => (
            <ChamadaCard key={g.id} g={g} busy={busy[g.id]} onAnalisar={analisar} onRetomar={retomar}
              onApagar={apagar} onGuardarRegisto={guardarRegisto} onRever={setRever} />
          ))}
        </div>
      )}
      {rever && <RevisaoCallModal gravacaoId={rever} onClose={() => setRever(null)} onAlterado={load} />}
    </div>
  )
}
