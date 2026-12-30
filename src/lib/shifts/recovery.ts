import { recoveryHours } from '@/lib/shifts/time'
import type { ShiftRequest } from '@/types/employee'

type RecoveryRequest = Pick<ShiftRequest, 'status' | 'hours' | 'metadata'>

const round = (n: number) => Math.round(n * 100) / 100

/**
 * Horas que un permiso APROBADO con recuperación todavía debe. Solo cuentan
 * como recuperados los turnos que RRHH marcó como cumplidos; programar una
 * fecha no basta.
 */
export function pendingRecoveryHours(req: RecoveryRequest): number {
  const meta = req.metadata
  if (req.status !== 'aprobado' || meta?.recovery_method !== 'recuperacion_dias') return 0
  const owed =
    meta.leave_unit === 'horas'
      ? Number(meta.requested_hours || req.hours || 0)
      : Number(meta.requested_days || 1) * 8
  const done = (meta.recovery_schedules ?? [])
    .filter((rs: { completed?: boolean }) => rs.completed)
    .reduce((sum: number, rs: Parameters<typeof recoveryHours>[0]) => sum + recoveryHours(rs), 0)
  return Math.max(0, round(owed - done))
}
