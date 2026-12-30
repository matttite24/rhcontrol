import { createClient } from '@/lib/supabase/server'
import { getCurrentOrganization } from '@/lib/org/server'
import { PageHeader } from '@/components/layout/PageHeader'
import { SubHeader } from '@/components/layout/SubHeader'
import { StatusTabs, type StatusTab } from '@/components/ui/status-tabs'
import { NoActiveOrg } from '@/components/org/NoActiveOrg'
import { RecoveryBoard } from '@/components/shifts/RecoveryBoard'
import { pendingRecoveryHours } from '@/lib/shifts/recovery'
import { ShiftRequest } from '@/types/employee'

export const dynamic = 'force-dynamic'

interface RecoveryPageProps {
  searchParams: Promise<{ q?: string; status?: string }>
}

export default async function RecoveryPage({ searchParams }: RecoveryPageProps) {
  const params = await searchParams
  const currentOrg = await getCurrentOrganization()
  if (!currentOrg) return <NoActiveOrg action="ver la recuperación de permisos" />

  const supabase = await createClient()
  const { data, error } = await supabase
    .from('shift_requests')
    .select('*, employee:employees (id, full_name, national_id, department, position, avatar_url)')
    .eq('organization_id', currentOrg.id)
    .eq('status', 'aprobado')
    .eq('metadata->>recovery_method', 'recuperacion_dias')
    .order('date', { ascending: true })
  if (error) throw new Error(error.message)

  const all = (data as ShiftRequest[]) ?? []
  // La búsqueda y la pestaña se filtran en el cliente sobre la lista completa:
  // así el detalle abierto no desaparece al marcar el último turno cumplido.
  const term = params.q?.trim().toLowerCase() ?? ''
  const matches = all.filter(
    (r) => !term || `${r.employee?.full_name} ${r.employee?.national_id}`.toLowerCase().includes(term)
  )
  const pendingCount = matches.filter((r) => pendingRecoveryHours(r) > 0).length
  const tab = params.status === 'cumplidos' ? 'cumplidos' : 'pendientes'

  const tabs: StatusTab[] = [
    { value: 'pendientes', label: 'Pendientes', count: pendingCount, tone: 'warning', alwaysShow: true },
    { value: 'cumplidos', label: 'Cumplidos', count: matches.length - pendingCount, tone: 'success', alwaysShow: true },
  ]

  function buildTabHref(value: string) {
    const sp = new URLSearchParams()
    if (params.q) sp.set('q', params.q)
    if (value !== 'pendientes') sp.set('status', value)
    const qs = sp.toString()
    return qs ? `/shifts/recovery?${qs}` : '/shifts/recovery'
  }

  return (
    <div className="flex flex-col h-dvh">
      <PageHeader title="Permisos" description="Horas que cada empleado debe recuperar por permisos aprobados" />
      <SubHeader
        search={{ name: 'q', defaultValue: params.q, placeholder: 'Empleado o cédula…' }}
        hasFilters={Boolean(params.q)}
        clearHref="/shifts/recovery"
        className="bg-muted"
        trailing={
          <StatusTabs ariaLabel="Estado de la recuperación" tabs={tabs} activeValue={tab} buildHref={buildTabHref} />
        }
      />
      <RecoveryBoard requests={all} tab={tab} search={params.q ?? ''} organization={currentOrg} />
    </div>
  )
}
