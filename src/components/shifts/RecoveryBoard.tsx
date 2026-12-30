'use client'

import { useState } from 'react'
import dynamic from 'next/dynamic'
import { ChevronRight } from 'lucide-react'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { formatLongDate, getInitials } from '@/lib/shifts/format'
import { pendingRecoveryHours } from '@/lib/shifts/recovery'
import { getShiftRequestCode } from '@/lib/incidents/sequence'
import { getEcuadorTodayIso } from '@/lib/utils/ecuador-time'
import { cn } from '@/lib/utils'
import { LeaveRecoverySchedule, Organization, ShiftRequest } from '@/types/employee'

// `loading` da al modal su propio límite de Suspense: sin él, la primera descarga
// suspende la página entera y se ve un parpadeo.
const ShiftRequestDetailModal = dynamic(
  () => import('./ShiftRequestDetailModal').then((m) => m.ShiftRequestDetailModal),
  { loading: () => null }
)

type Tab = 'pendientes' | 'cumplidos'

/** Qué falta hacer con un permiso: programar, esperar el turno o confirmarlo. */
function nextStep(req: ShiftRequest, today: string) {
  const turns: LeaveRecoverySchedule[] = req.metadata?.recovery_schedules ?? []
  if (turns.length === 0) return { text: 'Sin fechas programadas', alert: true }
  const open = turns.filter((t) => !t.completed).sort((a, b) => a.date.localeCompare(b.date))
  if (open.length === 0) return { text: 'Programar las horas restantes', alert: true }
  if (open[0].date <= today) return { text: `Por confirmar: ${formatLongDate(open[0].date)}`, alert: true }
  return { text: `Próximo turno: ${formatLongDate(open[0].date)}`, alert: false }
}

export function RecoveryBoard({
  requests,
  tab,
  search,
  organization,
}: {
  requests: ShiftRequest[]
  tab: Tab
  search: string
  organization: Organization
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const today = getEcuadorTodayIso()

  const items = requests.map((req) => ({ req, owed: pendingRecoveryHours(req) }))
  const term = search.trim().toLowerCase()
  const visible = items.filter(
    ({ req, owed }) =>
      (tab === 'pendientes' ? owed > 0 : owed === 0) &&
      (!term || `${req.employee?.full_name} ${req.employee?.national_id}`.toLowerCase().includes(term))
  )

  const groups = new Map<string, typeof visible>()
  for (const item of visible) {
    groups.set(item.req.employee_id, [...(groups.get(item.req.employee_id) ?? []), item])
  }
  const total = (list: typeof visible) => Math.round(list.reduce((sum, i) => sum + i.owed, 0) * 100) / 100
  const sorted = [...groups.values()].sort((a, b) => total(b) - total(a))

  return (
    <>
      {/* El contenedor de la tabla es el que se desplaza, para que la fila de columnas quede fija. */}
      <div data-pending-dim className="flex-1 min-h-0 w-full overflow-auto bg-card [&_[data-slot=table-container]]:h-full [&_[data-slot=table-container]]:overflow-auto">
        {sorted.length === 0 ? (
          <p className="text-sm text-muted-foreground py-16 text-center">
            {term
              ? 'Ningún empleado coincide con la búsqueda.'
              : tab === 'pendientes'
                ? 'Nadie tiene horas pendientes de recuperar.'
                : 'Todavía no hay recuperaciones cumplidas.'}
          </p>
        ) : (
          <Table>
            <TableHeader className="sticky top-0 z-[5] bg-muted shadow-[0_1px_0_var(--border)]">
              <TableRow className="hover:bg-transparent text-xs">
                <TableHead className="pl-6 font-semibold">Empleado</TableHead>
                <TableHead className="font-semibold">Permiso</TableHead>
                <TableHead className="font-semibold">Siguiente paso</TableHead>
                <TableHead className="text-right font-semibold">Faltan</TableHead>
                <TableHead className="w-12 pr-6">
                  <span className="sr-only">Abrir</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {sorted.map((list) =>
                list.map(({ req, owed }, index) => {
                  const step = owed > 0 ? nextStep(req, today) : null
                  const employee = req.employee
                  return (
                    <TableRow
                      key={req.id}
                      onClick={() => setSelectedId(req.id)}
                      className="text-xs cursor-pointer hover:bg-muted/40"
                    >
                      {index === 0 && (
                        // La celda abarca los permisos del empleado; su clic no abre ninguno.
                        <TableCell
                          rowSpan={list.length}
                          onClick={(e) => e.stopPropagation()}
                          className="pl-6 py-3.5 align-top border-r cursor-default"
                        >
                          {/* Acompaña el scroll bajo la fila de columnas (40px + margen) hasta el último permiso del empleado. */}
                          <div className="sticky top-[54px] flex items-center gap-3">
                            <Avatar className="h-8 w-8 ring-1 ring-border">
                              <AvatarImage src={employee?.avatar_url ?? undefined} alt="" />
                              <AvatarFallback className="text-xs font-semibold">
                                {getInitials(employee?.full_name ?? '?')}
                              </AvatarFallback>
                            </Avatar>
                            <div>
                              <p className="font-semibold text-foreground">{employee?.full_name ?? 'Sin nombre'}</p>
                              <p className="text-muted-foreground">
                                {employee?.department}
                                {tab === 'pendientes' && list.length > 1 && ` · Total ${total(list)} h`}
                              </p>
                            </div>
                          </div>
                        </TableCell>
                      )}
                      <TableCell className="py-3.5 whitespace-nowrap">
                        <p className="font-mono font-semibold">{getShiftRequestCode(req)}</p>
                        <p className="text-muted-foreground">{formatLongDate(req.date)}</p>
                      </TableCell>
                      <TableCell
                        className={cn('py-3.5', step?.alert ? 'text-state-warning-fg font-medium' : 'text-muted-foreground')}
                      >
                        {step ? step.text : 'Recuperación completa'}
                      </TableCell>
                      <TableCell className="py-3.5 text-right text-sm font-bold tabular-nums whitespace-nowrap">
                        {owed > 0 ? `${owed} h` : '—'}
                      </TableCell>
                      <TableCell className="pr-6 py-3.5">
                        <button
                          type="button"
                          aria-label={`Ver permiso ${getShiftRequestCode(req)}`}
                          className="rounded-md p-1.5 text-primary hover:bg-primary/10 cursor-pointer"
                        >
                          <ChevronRight className="h-4 w-4" />
                        </button>
                      </TableCell>
                    </TableRow>
                  )
                })
              )}
            </TableBody>
          </Table>
        )}
      </div>

      {selectedId && (
        <ShiftRequestDetailModal
          request={requests.find((r) => r.id === selectedId) ?? null}
          open
          onOpenChange={(open) => {
            if (!open) setSelectedId(null)
          }}
          organization={organization}
        />
      )}
    </>
  )
}
