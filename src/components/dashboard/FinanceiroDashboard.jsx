import { useState } from 'react'
import { Receipt, Wallet, Calculator } from 'lucide-react'
import { EUR } from '../../constants.js'
import { POR_MEDIR } from '../../lib/catalogoMetricas.js'
import { resumoAnalisesNegocios } from '../../../supabase/functions/_shared/regrasDashboard.js'
import { Subdivisoes, Bloco, Numeros, PrecisaAcao, pctOuNulo, numOuNulo, fmtNum } from './_shared.jsx'
import { Indicador, PorMedir } from './Indicador.jsx'
import { PeriodSelector } from './PeriodSelector.jsx'

// Departamento Financeiro: caixa, capital e rentabilidade em vistas separadas.
const SUBDIVISOES = [
  { key: 'caixa',         label: 'Caixa e recebimentos', icon: Receipt },
  { key: 'capital',       label: 'Capital',              icon: Wallet },
  { key: 'rentabilidade', label: 'Rentabilidade',        icon: Calculator },
]

const eur = (v) => (v == null ? null : EUR(v))

export function FinanceiroDashboard({ data: d, finKpis: f, analises: a, periodo, onPeriodo }) {
  const [sub, setSub] = useState('caixa')
  const ca = d?.capital, ec = d?.economia
  const fechados = d?.fecho?.negociosFechados
  const semFechos = fechados === 0 ? 'sem negócios fechados no período' : undefined
  const notaPeriodo = d?.intervalo ? `${d.intervalo.de} a ${d.intervalo.ate}` : undefined
  const seletor = <PeriodSelector value={periodo} onChange={onPeriodo} />
  const vencidos = f?.tranchesAtrasadas?.reduce((s, t) => s + t.valor, 0)
  const r = resumoAnalisesNegocios(a?.analises)

  return (
    <div className="flex flex-col gap-5">
      <Subdivisoes items={SUBDIVISOES} value={sub} onChange={setSub} />

      {sub === 'caixa' && <>
        <PrecisaAcao itens={[{ valor: f?.tranchesAtrasadas?.length, texto: 'recebimentos vencidos', para: '/financeiro' }]} />
        <Bloco titulo="Situação atual">
          <Numeros>
            <Indicador id="W01" value={eur(f?.lucroRealTotal)} tone="green" />
            <Indicador id="G45" value={eur(f?.lucroPendente)} tone="amber" />
            <Indicador id="F07" value={eur(vencidos)} tone={vencidos > 0 ? 'red' : 'green'} />
            <Indicador id="F02" value={eur(f?.burnRate)} tone="amber" />
          </Numeros>
        </Bloco>
      </>}

      {sub === 'capital' && <>
        <Bloco titulo="Situação atual" nota="capital efetivamente investido">
          <Numeros>
            <Indicador id="I03" value={eur(ca?.mobilizado)} sub="só capital recebido" tone="green" />
            <Indicador id="G40" value={eur(ca?.ticketMedioSlot)} tone="green" />
            <Indicador id="I08" value={pctOuNulo(ca?.concentracaoTop3)} tone={ca?.concentracaoTop3 > 60 ? 'red' : 'amber'} />
          </Numeros>
        </Bloco>
        <Bloco titulo="Para novos negócios" nota="capital confirmado nos últimos 30 dias">
          <Numeros>
            <Indicador id="I02" value={eur(ca?.confirmado?.valido)} tone="green"
              sub={ca?.confirmado ? `${ca.confirmado.validas} ${ca.confirmado.validas === 1 ? 'investidor' : 'investidores'}` : undefined} />
            <Indicador id="I04" value={eur(ca?.financiamento?.falta)} tone={ca?.financiamento?.falta > 0 ? 'red' : 'green'}
              sub={ca?.financiamento ? (ca.financiamento.operacoes
                ? `cobertura ${pctOuNulo(ca.financiamento.cobertura)} de ${EUR(ca.financiamento.necessidade)} · ${ca.financiamento.operacoes} ${ca.financiamento.operacoes === 1 ? 'operação' : 'operações'}`
                : 'sem operações em fase de proposta') : undefined} />
          </Numeros>
        </Bloco>
        <Bloco titulo="No período" nota={notaPeriodo} acao={seletor}>
          <Numeros>
            <Indicador id="G42" value={eur(ca?.capitalPerdido)} sub={ca?.capitalPerdidoPct != null ? `${pctOuNulo(ca.capitalPerdidoPct)} do capital` : undefined} tone={ca?.capitalPerdido > 0 ? 'red' : 'green'} />
            <Indicador id="G39" value={numOuNulo(d?.velocidade?.capitalTurns)} sub={semFechos ?? 'vezes por ano'} tone="indigo" />
          </Numeros>
        </Bloco>
      </>}

      {sub === 'rentabilidade' && <>
        <Bloco titulo="Realizado no período" nota={notaPeriodo ? `só com escritura de venda · ${notaPeriodo}` : undefined} acao={seletor}>
          <Numeros>
            <Indicador id="G30" value={fmtNum(fechados)} tone="green" />
            <Indicador id="G31" value={eur(ec?.lucroMedio)} sub={semFechos ?? 'alvo: 15 000 € a 20 000 €'} tone="green" />
            <Indicador id="G32" value={pctOuNulo(ec?.margemPct)} sub={semFechos ?? (fechados ? `${fechados} ${fechados === 1 ? 'negócio' : 'negócios'}` : undefined)} tone="indigo" />
          </Numeros>
        </Bloco>
        {d?.obras?.custoFinal?.some(c => c.erosao) && (
          <Bloco titulo="Erosão de lucro por projeto" nota="lucro na compra face ao previsto hoje">
            <Numeros>
              {d.obras.custoFinal.filter(c => c.erosao).map((c) => (
                <Indicador key={c.id} id="P07" value={eur(c.erosao.erosao)} tone={c.erosao.erosao > 0 ? 'red' : 'green'}
                  sub={`${c.nome} · ${EUR(c.erosao.lucroReferencia)} → ${EUR(c.erosao.lucroPrevisto)}`} />
              ))}
            </Numeros>
          </Bloco>
        )}
        {d?.obras?.projetos?.length > 0 && (
          <Bloco titulo="Contribuição da Somnium por projeto" nota="ainda sem descontar custos diretos">
            <Numeros>
              {d.obras.projetos.map((p) => (
                <Indicador key={p.id} id="P05" value={eur(p.contribuicaoSomnium)}
                  sub={p.parteSomniumPct != null ? `${p.nome} · ${fmtNum(p.parteSomniumPct)}% da quota` : `${p.nome} · sem parte da Somnium registada`} tone="green" />
              ))}
            </Numeros>
          </Bloco>
        )}
        <Bloco titulo="Previsto" nota={r.total > 0 ? `${r.total} ${r.total === 1 ? 'negócio com análise' : 'negócios com análise'}` : undefined}>
          <Numeros>
            <Indicador id="G43" value={eur(f?.lucroEstimadoTotal)} />
            {r.total > 0 && <>
              <Indicador id="P03" value={eur(r.lucro)} tone="green" />
              <Indicador id="P04" value={pctOuNulo(r.retornoTotal)} sub="mínimo 20%, verde acima de 25%" tone="indigo" />
              <Indicador id="G53" value={pctOuNulo(r.retornoAnualizado)} tone="indigo" />
              <Indicador id="G51" value={eur(r.capital)} />
            </>}
          </Numeros>
        </Bloco>
      </>}

      <PorMedir ids={POR_MEDIR.financeiro[sub]} />
    </div>
  )
}
