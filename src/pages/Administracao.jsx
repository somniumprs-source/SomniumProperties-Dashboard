import { Outlet, useLocation } from 'react-router-dom'
import { Suspense } from 'react'
import { Header } from '../components/layout/Header.jsx'
import { BrandLoader } from '../components/ui/BrandLoader.jsx'

// A navegação da Administração vive só no menu lateral (navConfig.js); esta
// página dá apenas o cabeçalho com o mesmo nome do item do menu.
const PAGINAS = {
  agenda:     { titulo: 'Agenda',             subtitulo: 'Google Calendar e registo das operações da equipa' },
  sop:        { titulo: 'SOPs',               subtitulo: 'Procedimentos operacionais por departamento' },
  relatorios: { titulo: 'Relatórios',         subtitulo: 'Relatórios semanais gerados a partir das conversas da comunidade' },
  chamadas:   { titulo: 'Avaliação de calls', subtitulo: 'KPIs de cold, discovery e close call e pivot para parceria (SOP 2)' },
  documentos: { titulo: 'Documentos',         subtitulo: 'Documentação da Somnium Properties: RCBE, certidões, licenças, seguros e validades' },
}

export function Administracao() {
  const location = useLocation()
  const seg = location.pathname.split('/')[2] || 'sop'
  const ativa = PAGINAS[seg] ? seg : 'sop'
  const { titulo, subtitulo } = PAGINAS[ativa]

  return (
    <div className="flex-1 flex flex-col bg-surface min-h-screen">
      <Header title={titulo} subtitle={subtitulo} />
      <main className={`relative flex-1 px-4 sm:px-7 py-5 sm:py-7 w-full mx-auto ${ativa === 'agenda' ? '' : 'max-w-7xl'}`}>
        <Suspense fallback={<BrandLoader variant="inline" label={titulo} />}>
          <Outlet />
        </Suspense>
      </main>
    </div>
  )
}
