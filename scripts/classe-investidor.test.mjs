// Testes da regra de classificação A–D de investidores (SOP 23 v3.1, secção 4.4).
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  calcularClasseDiscovery, classeDoTotal, podeSerApresentado, validarDecisao, validacaoAtrasada,
  temApresentacaoMarcada, precisaDesmarcarApresentacao, ErroClassificacao, CHAVES_DISCOVERY,
  fundirScorecard, validarEntradaAguardar, scorecardDesatualizado, VERSAO_SCORECARD,
} from '../supabase/functions/_shared/classeInvestidor.js'

// Constrói notas com o total pedido (enche critérios a 2 pela ordem).
function notasComTotal(total) {
  const notas = {}
  let resto = total
  for (const k of CHAVES_DISCOVERY) { const n = Math.min(2, resto); notas[k] = n; resto -= n }
  return notas
}

test('limites da conversão 0–10 → A–D (14/12/2026)', () => {
  const esperado = { 0: 'D', 4: 'D', 5: 'C', 6: 'C', 7: 'B', 8: 'B', 9: 'A', 10: 'A' }
  for (const [total, classe] of Object.entries(esperado)) {
    const r = calcularClasseDiscovery(notasComTotal(Number(total)))
    assert.equal(r.total, Number(total))
    assert.equal(r.classe, classe, `total ${total}`)
    assert.equal(classeDoTotal(Number(total)), classe)
  }
})

test('critério com valor 3 é rejeitado', () => {
  assert.throws(() => calcularClasseDiscovery({ ...notasComTotal(10), capital: 3 }), ErroClassificacao)
  assert.throws(() => calcularClasseDiscovery({ ...notasComTotal(10), perfil: -1 }), ErroClassificacao)
  assert.throws(() => calcularClasseDiscovery({ ...notasComTotal(10), perfil: 1.5 }), ErroClassificacao)
})

test('critério em falta: sem classe', () => {
  const notas = notasComTotal(10)
  delete notas.decisor
  const r = calcularClasseDiscovery(notas)
  assert.equal(r.classe, null)
  assert.equal(r.total, null)
  assert.deepEqual(r.em_falta, ['decisor'])
  assert.equal(calcularClasseDiscovery({ ...notasComTotal(10), objetivo_urgencia: '' }).classe, null)
})

test('aceita notas em texto e no formato { nota }', () => {
  const notas = Object.fromEntries(CHAVES_DISCOVERY.map((k) => [k, { nota: '2', origem: 'manual' }]))
  assert.equal(calcularClasseDiscovery(notas).classe, 'A')
})

test('elegibilidade: qualquer classe definitiva; proposta nunca', () => {
  assert.equal(podeSerApresentado({ classificacao: 'A', classificacao_origem: 'discovery', classificacao_estado: 'validada' }), true)
  assert.equal(podeSerApresentado({ classificacao: 'B', classificacao_origem: 'legado' }), true)
  assert.equal(podeSerApresentado({ classificacao: 'A', classificacao_origem: 'legado', classificacao_estado: 'proposta' }), false)
  assert.equal(podeSerApresentado({ classificacao: 'A', classificacao_origem: 'discovery', classificacao_estado: null }), false)
  assert.equal(podeSerApresentado({ classificacao: 'C', classificacao_origem: 'discovery', classificacao_estado: 'validada' }), true)
  assert.equal(podeSerApresentado({ classificacao: 'D', classificacao_origem: 'legado' }), true)
  assert.equal(podeSerApresentado({ classificacao: null }), false)
})

const CEOS = ['Alexandre Mendes', 'João Abreu']

test('validação: basta o outro CEO; quem propôs não valida', () => {
  assert.throws(() => validarDecisao({ proposta: 'B', propostaPor: 'Alexandre Mendes', decisao: { por: 'Alexandre Mendes' }, ceos: CEOS }), /outro CEO/)
  const e = validarDecisao({ proposta: 'B', propostaPor: 'Alexandre Mendes', decisao: { por: 'João Abreu' }, ceos: CEOS })
  assert.equal(e.classe, 'B')
  assert.equal(e.alterada, false)
  assert.throws(() => validarDecisao({ proposta: 'B', propostaPor: 'Comercial', decisao: { por: 'Outra Pessoa' }, ceos: CEOS }), /CEO/)
  // Proposta feita por quem não é CEO: qualquer CEO valida.
  assert.equal(validarDecisao({ proposta: 'A', propostaPor: 'Comercial', decisao: { por: 'Alexandre Mendes' }, ceos: CEOS }).classe, 'A')
})

test('validação: alterar guarda a proposta e obriga a motivo', () => {
  assert.throws(() => validarDecisao({ proposta: 'B', propostaPor: 'João Abreu', decisao: { por: 'Alexandre Mendes', classe: 'A' }, ceos: CEOS }), /motivo/)
  const e = validarDecisao({ proposta: 'B', propostaPor: 'João Abreu', decisao: { por: 'Alexandre Mendes', classe: 'A', motivo: 'Capital já transferido' }, ceos: CEOS })
  assert.deepEqual([e.proposta, e.classe, e.alterada, e.motivo], ['B', 'A', true, 'Capital já transferido'])
})

test('validação: D exige motivo', () => {
  const d = { proposta: 'D', propostaPor: 'João Abreu', ceos: CEOS }
  assert.throws(() => validarDecisao({ ...d, decisao: { por: 'Alexandre Mendes' } }), /motivo/)
  assert.equal(validarDecisao({ ...d, decisao: { por: 'Alexandre Mendes', motivo_inactivo: 'Sem capital' } }).motivo_inactivo, 'Sem capital')
})

test('prazo de 24 horas', () => {
  const agora = new Date('2026-11-17T12:00:00Z')
  assert.equal(validacaoAtrasada({ classificacao_estado: 'proposta', classificacao_proposta_em: '2026-11-16T11:00:00Z' }, agora), true)
  assert.equal(validacaoAtrasada({ classificacao_estado: 'proposta', classificacao_proposta_em: '2026-11-16T13:00:00Z' }, agora), false)
  assert.equal(validacaoAtrasada({ classificacao_estado: 'validada', classificacao_proposta_em: '2026-11-01T00:00:00Z' }, agora), false)
})

test('apresentação marcada: campo da ficha ou tarefa aberta com o nome', () => {
  const inv = { nome: 'Élsio Mota', classificacao: 'C', classificacao_origem: 'discovery', classificacao_estado: 'validada' }
  assert.equal(temApresentacaoMarcada({ ...inv, data_apresentacao_negocio: '2026-11-20' }), true)
  assert.equal(temApresentacaoMarcada(inv, [{ tarefa: 'Apresentação negócio Elsio Mota', status: 'A fazer' }]), true)
  assert.equal(temApresentacaoMarcada(inv, [{ tarefa: 'Apresentação negócio Elsio Mota', status: 'Concluída' }]), false)
  assert.equal(temApresentacaoMarcada(inv, [{ tarefa: 'Apresentação negócio Pedro Vieira', status: 'A fazer' }]), false)
  assert.equal(precisaDesmarcarApresentacao({ ...inv, data_apresentacao_negocio: '2026-11-20' }), true)
  assert.equal(precisaDesmarcarApresentacao({ ...inv, classificacao: 'B', data_apresentacao_negocio: '2026-11-20' }), false)
})

test('fundirScorecard: só muda critérios com prova e não recua no tempo', () => {
  const a = fundirScorecard({}, { capital: { nota: 2, evidencia: 'tenho hoje' }, perfil: null }, { data: '2026-11-10', tipo: 'gravacao', id: 'g1' })
  assert.deepEqual(a.alterados, ['capital'])
  assert.equal(a.scorecard.capital.nota, 2)
  assert.equal(a.scorecard.perfil, undefined)
  // contacto seguinte baixa o capital e define o perfil
  const b = fundirScorecard(a.scorecard, { capital: 0, perfil: { nota: 2 } }, { data: '2026-11-15', tipo: 'reuniao', id: 'r1' })
  assert.equal(b.scorecard.capital.nota, 0)
  assert.equal(b.scorecard.perfil.nota, 2)
  assert.deepEqual(b.alterados.sort(), ['capital', 'perfil'])
  // contacto mais antigo processado depois não sobrepõe
  const c = fundirScorecard(b.scorecard, { capital: 2 }, { data: '2026-11-12', tipo: 'gravacao', id: 'g0' })
  assert.equal(c.scorecard.capital.nota, 0)
  assert.deepEqual(c.alterados, [])
  // nota inválida é ignorada
  const d = fundirScorecard(b.scorecard, { capital: 5 }, { data: '2026-11-20' })
  assert.equal(d.scorecard.capital.nota, 0)
})

test('fundirScorecard + calcular: classe muda entre contactos (A depois C)', () => {
  const todos2 = Object.fromEntries(CHAVES_DISCOVERY.map(k => [k, 2]))
  const um = fundirScorecard({}, todos2, { data: '2026-11-10' })
  assert.equal(calcularClasseDiscovery(um.scorecard).classe, 'A')
  const dois = fundirScorecard(um.scorecard, { capital: 0, objetivo_urgencia: 0, decisor: 1 }, { data: '2026-11-17' })
  assert.equal(calcularClasseDiscovery(dois.scorecard).total, 5)
  assert.equal(calcularClasseDiscovery(dois.scorecard).classe, 'C')
})

test('v3.1: Expectativa vale 1 enquanto não há gama interna', () => {
  const notas = { capital: 2, objetivo_urgencia: 2, perfil: 2, decisor: 2 }
  const r = calcularClasseDiscovery(notas)
  assert.equal(r.total, 9)
  assert.equal(r.classe, 'A')
  assert.equal(r.notas.expectativa, 1)
})

test('v3.1: a experiência deixou de pontuar', () => {
  assert.ok(!CHAVES_DISCOVERY.includes('experiencia'))
  assert.deepEqual(CHAVES_DISCOVERY, ['capital', 'objetivo_urgencia', 'perfil', 'expectativa', 'decisor'])
})

test('v3.1: scorecard com chaves antigas fica por repontuar', () => {
  assert.equal(scorecardDesatualizado({ capital: { nota: 2 }, via: { nota: 1 } }), true)
  assert.equal(scorecardDesatualizado({ versao: VERSAO_SCORECARD, capital: { nota: 2 } }), false)
  assert.equal(scorecardDesatualizado({}), false)
  assert.equal(scorecardDesatualizado(null), false)
})

test('14/12/2026: sem teste de compromisso, Aguardar Oportunidades não é bloqueado', () => {
  const body = { status: 'Aguardar Oportunidades' }
  assert.doesNotThrow(() => validarEntradaAguardar(body, { status: 'Follow Up' }))
  assert.doesNotThrow(() => validarEntradaAguardar(body, { status: 'Por contactar', teste_compromisso: 'recusado' }))
})

// Investidor só ativo (15/12/2026, SOP-2.2 v1.6): sem Expectativa, 0–8 convertido para 0–10.
import { perfilAtivo } from '../supabase/functions/_shared/classeInvestidor.js'
test('perfil ativo: só com Ativo e sem Passivo', () => {
  assert.equal(perfilAtivo({ tipo_principal: '["Ativo"]' }), true)
  assert.equal(perfilAtivo({ tipo_principal: 'Ativo' }), true)
  assert.equal(perfilAtivo({ tipo_principal: '["Ativo","Passivo"]' }), false)
  assert.equal(perfilAtivo({ tipo_principal: '["Passivo"]' }), false)
  assert.equal(perfilAtivo({ tipo_principal: null }), false)
})
test('ativo: Expectativa não conta e a soma 0–8 converte para 0–10', () => {
  const base = { capital: 0, objetivo_urgencia: 0, perfil: 0, decisor: 0 }
  const esperado = { 0: [0, 'D'], 3: [4, 'D'], 4: [5, 'C'], 5: [6, 'C'], 6: [8, 'B'], 7: [9, 'A'], 8: [10, 'A'] }
  for (const [soma, [total, classe]] of Object.entries(esperado)) {
    const notas = { ...base }; let resto = Number(soma)
    for (const k of Object.keys(notas)) { const n = Math.min(2, resto); notas[k] = n; resto -= n }
    const r = calcularClasseDiscovery({ ...notas, expectativa: 0 }, { ativo: true })
    assert.equal(r.total, total, `soma ${soma}`); assert.equal(r.classe, classe, `soma ${soma}`); assert.equal(r.total_bruto, Number(soma))
  }
  assert.deepEqual(calcularClasseDiscovery({ capital: 2 }, { ativo: true }).em_falta, ['objetivo_urgencia', 'perfil', 'decisor'])
})
