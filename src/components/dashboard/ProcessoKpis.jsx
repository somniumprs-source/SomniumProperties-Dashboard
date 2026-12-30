import { Bloco, Numeros } from './_shared.jsx'

// Processos ainda sem medição no CRM: mostra os KPI e as metas do documento,
// sem inventar valores, e diz que o OKR está por definir.
export function ProcessoKpis({ processo: p }) {
  return (
    <div className="flex flex-col gap-5">
      <Bloco titulo="OKR">
        <p className="text-sm text-ink-muted rounded-xl border border-dashed border-line px-4 py-3">OKR por definir: o documento do {p.codigo} ainda só tem KPI.</p>
      </Bloco>
      <Bloco titulo="KPI por medir" nota={`metas do ${p.codigo} v1.0, em elaboração`}>
        <Numeros>
          {p.kpis.map(k => (
            <div key={k.nome} className="rounded-xl border border-line bg-surface-raised p-4">
              <p className="text-ui text-ink">{k.nome}</p>
              <p className="text-sm font-medium text-ink-muted mt-2">Por medir</p>
              <p className="text-caption text-ink-muted">Meta: {k.meta}{k.validar ? ' (por validar)' : ''}</p>
            </div>
          ))}
        </Numeros>
      </Bloco>
    </div>
  )
}
