/**
 * Janela de registo ao mudar um imóvel de fase. O servidor diz o que falta
 * para entrar na fase de destino (src/db/dealBreakers.js) e esta janela pede
 * só isso, grava no sítio real (visita, campos do imóvel) e devolve ao pai os
 * campos que seguem com a mudança de fase.
 *
 * Fases de espera e de agendamento (auditoria D8): o follow-up segue pela
 * porta única /follow-up (que também muda a fase); a visita e a chamada
 * agendam-se antes de a fase mudar; a data da primeira chamada segue com a
 * mudança de fase.
 * Origem do imóvel (auditoria D7): a rua e a situação legal (artigo, descrição,
 * licença, certificado) pedem-se aqui; os documentos carregam-se no separador
 * Documentos. Com documentos em falta, grava o que se escreveu sem mudar a fase.
 *
 * mover=true  → o pai repete a mudança de fase com os campos (onConfirm).
 * mover=false → só regista o que falta, sem mudar de fase (painel do imóvel).
 */
import { useEffect, useState } from 'react'
import { apiFetch } from '../../lib/api.js'
import { DECISOES, normalizeFicha } from '../../constants/fichaVisitaSchema.js'
import { chamadaSugerida } from '../../constants/pipelineImoveis.js'
import { Modal } from '../ui/Modal.jsx'
import { Button } from '../ui/Button.jsx'
import { MOTIVOS_NAO_INTERESSA_PADRAO } from './detailPanelConstants.js'

const inputClass = 'w-full px-3 py-2 rounded-lg border border-line bg-surface-raised text-ink text-sm focus:outline-none focus:border-accent focus:ring-2 focus:ring-accent/30 transition-colors duration-fast'
const DECISOES_ESPERA = { PERITO: 'Parecer técnico', SEGUNDA_VISITA: 'Segunda visita', STAND_BY: 'Rever informação em falta' }
const EFEITO_DECISAO = {
  GO: 'O imóvel pode entrar em «Estudo de VVR».',
  NO_GO: 'O imóvel não entra em estudo: passa para «Não interessa», com este motivo.',
  PERITO: 'À espera de parecer: escolhe se o imóvel fica em «Pendentes» ou passa a «Follow UP». O follow-up vai para a agenda.',
  SEGUNDA_VISITA: 'À espera da segunda visita: escolhe se o imóvel fica em «Pendentes» ou passa a «Follow UP». O follow-up vai para a agenda.',
  STAND_BY: 'Em espera: escolhe se o imóvel fica em «Pendentes» ou passa a «Follow UP». O follow-up vai para a agenda.',
}

const hoje = () => new Date().toISOString().slice(0, 10)
const agoraLocal = () => {
  const d = new Date()
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset())
  return d.toISOString().slice(0, 16)
}
const emHoras = h => {
  const d = new Date(Date.now() + h * 3600000)
  d.setMinutes(0, 0, 0)
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset())
  return d.toISOString().slice(0, 16)
}
const paraLocal = iso => {
  const d = new Date(iso)
  if (isNaN(d)) return agoraLocal()
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset())
  return d.toISOString().slice(0, 16)
}

function Campo({ label, children }) {
  return (
    <div>
      <label className="text-xs font-medium text-ink-muted block mb-1">{label}</label>
      {children}
    </div>
  )
}

export function TransicaoFaseModal({ open = true, imovel, destino, requisitos = [], mover = true, onCancel, onConfirm, onResolvido, onAbrirImovel }) {
  const acoes = new Set(requisitos.map(r => r.acao))
  const pedeVisita = acoes.has('visita')
  const pedePreco = acoes.has('preco')
  const pedeProposta = acoes.has('proposta')
  const pedeAceite = acoes.has('aceite')
  const pedeVvr = acoes.has('vvr')
  // Só há coisas a fazer noutro separador (VVR, documentos): a janela só informa.
  const soInformativo = [...acoes].every(a => a === 'vvr' || a === 'documentacao')
  const reqFollowUp = requisitos.find(r => r.acao === 'follow_up')
  const faseFollowUp = reqFollowUp?.fase || destino
  const pedeChamadaReg = acoes.has('chamada_registada')
  const pedeVisitaAg = acoes.has('visita_agendada')
  const pedeChamadaAg = acoes.has('chamada_agendada')
  const pedeMorada = acoes.has('morada')
  const pedeLegal = acoes.has('legal')
  const pedeQualif = acoes.has('qualificacao')
  const pedePreEstudo = acoes.has('pre_estudo')
  const pedeReserva = acoes.has('reserva')
  const pedeCpcv = acoes.has('cpcv')
  const docsEmFalta = requisitos.filter(r => r.acao === 'documentacao')
  const legalEmFalta = new Set(requisitos.filter(r => r.acao === 'legal').map(r => r.id))
  const [legal, setLegal] = useState({
    morada: imovel?.morada || '',
    artigo_matricial: imovel?.artigo_matricial || '',
    descricao_predial: imovel?.descricao_predial || '',
    licenca_utilizacao: imovel?.licenca_utilizacao || '',
    licenca_utilizacao_detalhe: imovel?.licenca_utilizacao_detalhe || '',
    certificado_energetico: imovel?.certificado_energetico || '',
  })
  const [lookups, setLookups] = useState({})
  useEffect(() => {
    if (!pedeLegal) return
    apiFetch('/api/crm/lookups').then(r => r.ok ? r.json() : {}).then(setLookups).catch(() => {})
  }, [pedeLegal])
  const setL = (k, val) => setLegal(p => ({ ...p, [k]: val }))
  const [fu, setFu] = useState(() => {
    const d = String(imovel?.data_follow_up || '').slice(0, 10)
    return { motivo: imovel?.motivo_follow_up || '', data: d >= hoje() ? d : hoje() }
  })
  const [agenda, setAgenda] = useState({ chamada: (imovel?.data_chamada || '').slice(0, 10) || hoje(), visita: emHoras(48), proxima: emHoras(24) })

  const [visitaExistente, setVisitaExistente] = useState(null)
  const [v, setV] = useState({ data: agoraLocal(), decisao: '', area: '', obra: '', motivo: '', motivoLista: '', proximo: hoje(), faseEspera: '' })
  const [campos, setCampos] = useState({
    ask_price: imovel?.ask_price || '',
    valor_proposta: imovel?.valor_proposta || '',
    data_proposta: (imovel?.data_proposta || '').slice(0, 10) || hoje(),
    data_proposta_aceite: (imovel?.data_proposta_aceite || '').slice(0, 10) || hoje(),
  })
  // PRC-1 v1.4: critérios de qualificação, pré-estudo, reserva e CPCV.
  const [prc, setPrc] = useState({
    criterio_equity: !!imovel?.criterio_equity,
    criterio_obra: !!imovel?.criterio_obra,
    criterio_pressao: !!imovel?.criterio_pressao,
    pre_estudo_data: (imovel?.pre_estudo_data || '').slice(0, 10) || hoje(),
    pre_estudo_resultado: imovel?.pre_estudo_resultado || '',
    data_reserva: (imovel?.data_reserva || '').slice(0, 10) || hoje(),
    valor_reserva: imovel?.valor_reserva || '',
    data_cpcv: (imovel?.data_cpcv || '').slice(0, 10) || hoje(),
  })
  const setP = (k, val) => setPrc(p => ({ ...p, [k]: val }))
  const [saving, setSaving] = useState(false)
  const [erro, setErro] = useState('')

  // Reaproveita a visita mais recente do imóvel (por exemplo, uma agendada que
  // já se realizou) em vez de criar outra. Visitas com investidor não contam.
  useEffect(() => {
    if (!pedeVisita || !imovel?.id) return
    apiFetch(`/api/crm/imoveis/${imovel.id}/visitas`).then(r => r.ok ? r.json() : []).then(lista => {
      const ult = [...(lista || [])].filter(x => x.estado !== 'cancelada' && !x.investidorId)
        .sort((a, b) => String(b.dataHora || '').localeCompare(String(a.dataHora || '')))[0]
      if (!ult) return
      const f = normalizeFicha(ult.ficha)
      setVisitaExistente(ult)
      setV(p => ({
        ...p,
        data: ult.dataHora ? paraLocal(ult.dataHora) : p.data,
        decisao: f.relatorio.decisao || '',
        area: f.areaMedida || '',
        obra: f.totalObra || '',
        motivo: f.relatorio.justificacao || '',
      }))
    }).catch(() => {})
  }, [imovel?.id, pedeVisita])

  const setCampo = (k, val) => setCampos(p => ({ ...p, [k]: val }))
  const espera = !!DECISOES_ESPERA[v.decisao]

  async function gravarVisita() {
    const ficha = normalizeFicha(visitaExistente?.ficha)
    ficha.relatorio.decisao = v.decisao
    ficha.areaMedida = String(v.area)
    ficha.totalObra = String(v.obra)
    if (v.motivo.trim()) ficha.relatorio.justificacao = v.motivo.trim()
    const body = { imovel_id: imovel.id, data_hora: new Date(v.data).toISOString(), estado: 'realizada', ficha }
    const r = await apiFetch(visitaExistente ? `/api/crm/visitas/${visitaExistente.id}` : '/api/crm/visitas', {
      method: visitaExistente ? 'PUT' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Erro ao gravar a visita')
  }

  async function put(body) {
    const r = await apiFetch(`/api/crm/imoveis/${imovel.id}`, {
      method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    })
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Erro ao guardar')
  }

  async function post(url, body, falha) {
    const r = await apiFetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || falha)
    return r.json().catch(() => ({}))
  }

  async function confirmar() {
    setErro('')
    if (reqFollowUp) {
      if (!fu.motivo.trim()) return setErro('Indica o motivo.')
      if (!fu.data || fu.data < hoje()) return setErro('Indica uma data a partir de hoje.')
    }
    if (pedeChamadaReg && !agenda.chamada) return setErro('Indica a data da primeira chamada.')
    if (pedeVisitaAg && !agenda.visita) return setErro('Indica a data e a hora da visita.')
    if (pedeChamadaAg && !agenda.proxima) return setErro('Indica a data e a hora da próxima tentativa.')
    if (pedeMorada && !legal.morada.trim()) return setErro('Indica a rua do imóvel.')
    if (legalEmFalta.has('legal_identificacao') && (!legal.artigo_matricial.trim() || !legal.descricao_predial.trim())) return setErro('Indica o artigo matricial e a descrição predial.')
    if (legalEmFalta.has('legal_lu') && !legal.licenca_utilizacao) return setErro('Escolhe a situação da licença de utilização.')
    if (legalEmFalta.has('legal_ce') && !legal.certificado_energetico) return setErro('Escolhe a classe ou a situação do certificado energético.')
    if (pedeVisita) {
      if (!v.data || !v.decisao || v.area === '' || v.obra === '') return setErro('Preenche a data, a decisão, a área medida e o custo de obra (pode ser 0).')
      if (v.decisao === 'NO_GO' && !v.motivoLista) return setErro('Escolhe o motivo do NO GO na lista.')
      if (espera && !v.faseEspera) return setErro('Escolhe se o imóvel fica em Pendentes ou passa a Follow UP.')
      if (espera && !v.proximo) return setErro('Indica a data do follow-up.')
    }
    if (pedePreco && !(Number(campos.ask_price) > 0)) return setErro('Indica o preço pedido.')
    if ((pedeProposta || pedeAceite) && !(Number(campos.valor_proposta) > 0)) return setErro('Indica o valor da proposta.')
    if (pedeProposta && !campos.data_proposta) return setErro('Indica a data da proposta.')
    if (pedeAceite && !campos.data_proposta_aceite) return setErro('Indica a data de aceitação.')
    if (pedeQualif && !prc.criterio_equity) return setErro('Sem equity o imóvel não fica qualificado: o equity é obrigatório (PRC-1, regra 3).')
    if (pedeQualif && !prc.criterio_obra && !prc.criterio_pressao) return setErro('Falta um segundo critério: obra/transformação ou pressão de venda.')
    if (pedePreEstudo && (!prc.pre_estudo_data || !prc.pre_estudo_resultado)) return setErro('Indica a data e o resultado do pré-estudo.')
    if (pedePreEstudo && prc.pre_estudo_resultado === 'Descartado') return setErro('O pré-estudo descartou o imóvel: move-o para «Não interessa», com o motivo.')
    if (pedeReserva && (!prc.data_reserva || !(Number(prc.valor_reserva) > 0))) return setErro('Indica a data e o valor da reserva transferida.')
    if (pedeCpcv && !prc.data_cpcv) return setErro('Indica a data de assinatura do CPCV.')

    setSaving(true)
    try {
      if (reqFollowUp) {
        const { estado, consultor } = await post(`/api/crm/imoveis/${imovel.id}/follow-up`,
          { data: fu.data, motivo: fu.motivo.trim(), destino: faseFollowUp }, 'Erro ao agendar o follow-up')
        const onde = consultor ? `o follow-up entrou no contacto com ${consultor.nome}` : 'o follow-up está na agenda'
        return onResolvido?.(estado ? `O imóvel passou para «${estado}» e ${onde}.` : `Guardado: ${onde}.`)
      }
      if (pedeVisitaAg) {
        await post('/api/crm/visitas', { imovel_id: imovel.id, data_hora: new Date(agenda.visita).toISOString(), estado: 'agendada' }, 'Erro ao marcar a visita')
      }
      if (pedeChamadaAg) {
        await post(`/api/crm/imoveis/${imovel.id}/proximos-passos`,
          { tipo: 'chamada', quando: new Date(agenda.proxima).toISOString(), tipo_chamada: chamadaSugerida(destino || imovel?.estado) }, 'Erro ao agendar a chamada')
      }
      if (pedeVisita) {
        await gravarVisita()
        if (v.decisao === 'NO_GO') {
          await put({ estado: 'Não interessa', motivo_nao_interessa: [v.motivoLista, `Visita com decisão NO GO${v.motivo.trim() ? `: ${v.motivo.trim()}` : ''}`].join('; ') })
          return onResolvido?.('Visita registada com NO GO. O imóvel passou para «Não interessa».')
        }
        if (espera) {
          const r = await apiFetch(`/api/crm/imoveis/${imovel.id}/follow-up`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ data: v.proximo, motivo: [DECISOES_ESPERA[v.decisao], v.motivo.trim()].filter(Boolean).join(': '), destino: v.faseEspera }),
          })
          if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || 'Erro ao agendar o próximo passo')
          const { estado, consultor } = await r.json().catch(() => ({}))
          const onde = consultor ? `o follow-up entrou no contacto com ${consultor.nome}` : 'o follow-up foi agendado'
          return onResolvido?.(estado
            ? `Visita registada. O imóvel passou para «${estado}» e ${onde}.`
            : `Visita registada. O imóvel fica em «${v.faseEspera}» e ${onde}.`)
        }
      }
      const extra = {}
      if (pedePreco) extra.ask_price = Number(campos.ask_price)
      if (pedeProposta || pedeAceite) extra.valor_proposta = Number(campos.valor_proposta)
      if (pedeProposta) extra.data_proposta = campos.data_proposta
      if (pedeAceite) extra.data_proposta_aceite = campos.data_proposta_aceite
      if (pedeChamadaReg) extra.data_chamada = agenda.chamada
      if (pedeQualif) Object.assign(extra, { criterio_equity: prc.criterio_equity, criterio_obra: prc.criterio_obra, criterio_pressao: prc.criterio_pressao })
      if (pedePreEstudo) Object.assign(extra, { pre_estudo_data: prc.pre_estudo_data, pre_estudo_resultado: prc.pre_estudo_resultado })
      if (pedeReserva) Object.assign(extra, { data_reserva: prc.data_reserva, valor_reserva: Number(prc.valor_reserva) })
      if (pedeCpcv) extra.data_cpcv = prc.data_cpcv
      if (pedeMorada) extra.morada = legal.morada.trim()
      if (pedeLegal) {
        for (const k of ['artigo_matricial', 'descricao_predial', 'licenca_utilizacao', 'licenca_utilizacao_detalhe', 'certificado_energetico']) {
          const val = String(legal[k] || '').trim()
          if (val !== String(imovel?.[k] || '').trim()) extra[k] = val || null
        }
      }
      // Documentos por carregar: a fase não muda; grava-se o que se escreveu.
      if (docsEmFalta.length) {
        if (Object.keys(extra).length) await put(extra)
        return onResolvido?.(`Guardado. Falta carregar no separador Documentos: ${docsEmFalta.map(r => r.titulo.toLowerCase()).join(', ')}.`)
      }
      if (mover) return await onConfirm?.(extra)
      if (Object.keys(extra).length) await put(extra)
      onResolvido?.(pedeVisita ? 'Visita registada.' : pedeVisitaAg ? 'Visita marcada.' : pedeChamadaAg ? 'Chamada agendada.' : 'Guardado.')
    } catch (e) {
      setErro(e.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal open={open} onClose={onCancel} size="md"
      title={mover ? `Mover para ${destino}` : pedeVisita ? 'Registar visita' : 'Registar em falta'}
      subtitle={`${imovel?.nome ? `Imóvel: ${imovel.nome}. ` : ''}${mover ? 'Esta fase precisa do seguinte:' : 'Fica gravado no registo do imóvel.'}`}
      footer={
        <Modal.Footer>
          <Button variant="secondary" onClick={onCancel} disabled={saving}>
            {soInformativo ? 'Fechar' : 'Cancelar'}
          </Button>
          {!soInformativo && (
            <Button variant="primary" onClick={confirmar} loading={saving}>
              {saving ? 'A guardar…' : mover && !(pedeVisita && v.decisao && v.decisao !== 'GO') ? 'Guardar e mover' : 'Guardar'}
            </Button>
          )}
        </Modal.Footer>
      }>
        <div className="space-y-3">
          {reqFollowUp && (
            <>
              <Campo label={faseFollowUp === 'Pendentes' ? 'Motivo (o que falta resolver)' : 'Motivo do follow-up'}>
                <textarea rows={3} className={inputClass} value={fu.motivo} autoFocus
                  onChange={e => setFu(p => ({ ...p, motivo: e.target.value }))} />
              </Campo>
              <Campo label={`${faseFollowUp === 'Pendentes' ? 'Data de reativação' : 'Data do follow-up'} (cria a tarefa na agenda)`}>
                <input type="date" min={hoje()} className={inputClass} value={fu.data} onChange={e => setFu(p => ({ ...p, data: e.target.value }))} />
              </Campo>
            </>
          )}

          {pedeMorada && (
            <Campo label="Rua do imóvel (com o número, se houver)">
              <input type="text" className={inputClass} value={legal.morada} onChange={e => setL('morada', e.target.value)} />
            </Campo>
          )}

          {pedeLegal && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {legalEmFalta.has('legal_identificacao') && (
                <>
                  <Campo label="Artigo matricial">
                    <input type="text" className={inputClass} value={legal.artigo_matricial} onChange={e => setL('artigo_matricial', e.target.value)} />
                  </Campo>
                  <Campo label="Descrição predial (n.º na conservatória)">
                    <input type="text" className={inputClass} value={legal.descricao_predial} onChange={e => setL('descricao_predial', e.target.value)} />
                  </Campo>
                </>
              )}
              {legalEmFalta.has('legal_lu') && (
                <Campo label="Licença de utilização">
                  <select className={inputClass} value={legal.licenca_utilizacao} onChange={e => setL('licenca_utilizacao', e.target.value)}>
                    <option value="">Escolher…</option>
                    {(lookups.licenca_utilizacao || []).map(o => <option key={o} value={o}>{o}</option>)}
                  </select>
                </Campo>
              )}
              {legalEmFalta.has('legal_lu') && legal.licenca_utilizacao === 'Tem' && (
                <Campo label="Licença: número e data">
                  <input type="text" className={inputClass} value={legal.licenca_utilizacao_detalhe} onChange={e => setL('licenca_utilizacao_detalhe', e.target.value)} />
                </Campo>
              )}
              {legalEmFalta.has('legal_ce') && (
                <Campo label="Certificado energético">
                  <select className={inputClass} value={legal.certificado_energetico} onChange={e => setL('certificado_energetico', e.target.value)}>
                    <option value="">Escolher…</option>
                    {(lookups.certificado_energetico || []).map(o => <option key={o} value={o}>{o}</option>)}
                  </select>
                </Campo>
              )}
            </div>
          )}

          {docsEmFalta.length > 0 && (
            <div className="rounded-lg bg-warning/10 border border-warning/30 px-3 py-2 text-sm text-warning">
              Falta carregar no separador Documentos: {docsEmFalta.map(r => r.titulo.toLowerCase()).join(', ')}. Ao analisar a certidão e a caderneta, a ficha fica preenchida com o artigo, a descrição e o proprietário.
              {onAbrirImovel && (
                <button type="button" onClick={onAbrirImovel} className="block mt-1.5 text-xs font-semibold underline">Abrir o imóvel</button>
              )}
            </div>
          )}

          {pedeChamadaReg && (
            <Campo label="Data da primeira chamada ao proprietário ou consultor">
              <input type="date" max={hoje()} className={inputClass} value={agenda.chamada} onChange={e => setAgenda(p => ({ ...p, chamada: e.target.value }))} />
            </Campo>
          )}

          {pedeVisitaAg && (
            <Campo label="Data e hora da visita (fica no registo de visitas e na agenda)">
              <input type="datetime-local" className={inputClass} value={agenda.visita} onChange={e => setAgenda(p => ({ ...p, visita: e.target.value }))} />
            </Campo>
          )}

          {pedeChamadaAg && (
            <Campo label="Data e hora da próxima tentativa (cria a tarefa na agenda)">
              <input type="datetime-local" className={inputClass} value={agenda.proxima} onChange={e => setAgenda(p => ({ ...p, proxima: e.target.value }))} />
            </Campo>
          )}

          {pedePreco && (
            <Campo label="Preço pedido (€)">
              <input type="number" min="0" step="any" className={inputClass} value={campos.ask_price}
                onChange={e => setCampo('ask_price', e.target.value)} onWheel={e => e.target.blur()} />
            </Campo>
          )}

          {pedeVisita && (
            <>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Campo label="Data e hora da visita">
                  <input type="datetime-local" className={inputClass} value={v.data} onChange={e => setV(p => ({ ...p, data: e.target.value }))} />
                </Campo>
                <Campo label="Decisão">
                  <select className={inputClass} value={v.decisao} onChange={e => setV(p => ({ ...p, decisao: e.target.value }))}>
                    <option value="">Escolher…</option>
                    {DECISOES.map(d => <option key={d.key} value={d.key}>{d.label.split(' — ')[0]}</option>)}
                  </select>
                </Campo>
                <Campo label="Área medida (m²)">
                  <input type="number" min="0" step="any" className={inputClass} value={v.area}
                    onChange={e => setV(p => ({ ...p, area: e.target.value }))} onWheel={e => e.target.blur()} />
                </Campo>
                <Campo label="Custo de obra estimado (€)">
                  <input type="number" min="0" step="any" className={inputClass} value={v.obra}
                    onChange={e => setV(p => ({ ...p, obra: e.target.value }))} onWheel={e => e.target.blur()} />
                </Campo>
              </div>
              {v.decisao === 'NO_GO' && (
                <Campo label="Motivo do NO GO *">
                  <select className={inputClass} value={v.motivoLista} onChange={e => setV(p => ({ ...p, motivoLista: e.target.value }))}>
                    <option value="">Escolher…</option>
                    {MOTIVOS_NAO_INTERESSA_PADRAO.map(m => <option key={m} value={m}>{m}</option>)}
                  </select>
                </Campo>
              )}
              {(v.decisao === 'NO_GO' || espera) && (
                <Campo label="Notas (opcional)">
                  <textarea rows={2} className={inputClass} value={v.motivo} onChange={e => setV(p => ({ ...p, motivo: e.target.value }))} />
                </Campo>
              )}
              {espera && (
                <Campo label="O imóvel fica em">
                  <select className={inputClass} value={v.faseEspera} onChange={e => setV(p => ({ ...p, faseEspera: e.target.value }))}>
                    <option value="">Escolher…</option>
                    <option value="Pendentes">Pendentes — algo a resolver antes de ser analisado</option>
                    <option value="Follow UP">Follow UP — algo tem de mudar para o negócio ser viável</option>
                  </select>
                </Campo>
              )}
              {espera && (
                <Campo label={`Data do follow-up (${DECISOES_ESPERA[v.decisao].toLowerCase()})`}>
                  <input type="date" className={inputClass} value={v.proximo} onChange={e => setV(p => ({ ...p, proximo: e.target.value }))} />
                </Campo>
              )}
              {v.decisao && <p className="text-xs text-ink-muted">{EFEITO_DECISAO[v.decisao]}</p>}
              <p className="text-[11px] text-ink-muted">A Ficha de Visita completa continua disponível na aba Visitas.</p>
            </>
          )}

          {(pedeProposta || pedeAceite) && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Campo label={pedeAceite ? 'Valor final da proposta (€)' : 'Valor da proposta (€)'}>
                <input type="number" min="0" step="any" className={inputClass} value={campos.valor_proposta}
                  onChange={e => setCampo('valor_proposta', e.target.value)} onWheel={e => e.target.blur()} />
              </Campo>
              {pedeProposta && (
                <Campo label="Data de envio da proposta">
                  <input type="date" className={inputClass} value={campos.data_proposta} onChange={e => setCampo('data_proposta', e.target.value)} />
                </Campo>
              )}
              {pedeAceite && (
                <Campo label="Data de aceitação">
                  <input type="date" className={inputClass} value={campos.data_proposta_aceite} onChange={e => setCampo('data_proposta_aceite', e.target.value)} />
                </Campo>
              )}
            </div>
          )}

          {pedeQualif && (
            <Campo label="Critérios de qualificação (equity e pelo menos mais um)">
              <div className="space-y-1.5">
                {[['criterio_equity', 'Equity: o preço permite comprar abaixo do valor de mercado (obrigatório)'],
                  ['criterio_obra', 'Potencial de valorização pela obra: mau estado ou transformação (mudança de uso, frações, ampliação)'],
                  ['criterio_pressao', 'Pressão de venda: o proprietário tem motivo e prazo concretos para vender']].map(([k, t]) => (
                  <label key={k} className="flex items-start gap-2 text-sm text-ink">
                    <input type="checkbox" className="mt-1" checked={prc[k]} onChange={e => setP(k, e.target.checked)} />{t}
                  </label>
                ))}
              </div>
            </Campo>
          )}

          {pedePreEstudo && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Campo label="Data do pré-estudo">
                <input type="date" className={inputClass} value={prc.pre_estudo_data} onChange={e => setP('pre_estudo_data', e.target.value)} />
              </Campo>
              <Campo label="Resultado do pré-estudo">
                <select className={inputClass} value={prc.pre_estudo_resultado} onChange={e => setP('pre_estudo_resultado', e.target.value)}>
                  <option value="">Escolher…</option>
                  <option value="Avança para visita">Avança para visita</option>
                  <option value="Descartado">Descartado</option>
                </select>
              </Campo>
            </div>
          )}

          {pedeReserva && (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <Campo label="Data da transferência da reserva">
                <input type="date" className={inputClass} value={prc.data_reserva} onChange={e => setP('data_reserva', e.target.value)} />
              </Campo>
              <Campo label="Valor da reserva (€)">
                <input type="number" min="0" step="any" className={inputClass} value={prc.valor_reserva}
                  onChange={e => setP('valor_reserva', e.target.value)} onWheel={e => e.target.blur()} />
              </Campo>
              <p className="sm:col-span-2 text-xs text-ink-muted">A partir daqui o imóvel fica reservado: fora do mercado e sem receber visitas.</p>
            </div>
          )}

          {pedeCpcv && (
            <Campo label="Data de assinatura do CPCV">
              <input type="date" className={inputClass} value={prc.data_cpcv} onChange={e => setP('data_cpcv', e.target.value)} />
            </Campo>
          )}

          {pedeVvr && (
            <div className="rounded-lg bg-warning/10 border border-warning/30 px-3 py-2 text-sm text-warning">
              Falta definir o VVR no estudo de mercado. Regista-se na aba Análise Financeira do imóvel.
              {onAbrirImovel && (
                <button type="button" onClick={onAbrirImovel} className="block mt-1.5 text-xs font-semibold underline">Abrir o imóvel</button>
              )}
            </div>
          )}
        </div>

        {erro && <p className="text-xs text-danger mt-3" role="alert">{erro}</p>}
    </Modal>
  )
}
