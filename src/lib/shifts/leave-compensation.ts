'use server'

/**
 * RRHH registra la duración y la forma de compensación de un permiso pendiente
 * (los que llegan por el QR no las traen). Solo guarda la decisión: los efectos
 * (descuento en rol, programar recuperación) siguen ocurriendo al aprobar.
 */

import { revalidatePath } from 'next/cache'
import { createClient } from '@/lib/supabase/server'
import { getEmployeeVacationBalanceAction } from '@/lib/shifts/actions'
import { hoursBetween } from '@/lib/shifts/time'
import { LeaveRecoveryMethod, ShiftRequest } from '@/types/employee'

const METHODS: LeaveRecoveryMethod[] = [
  'cargo_vacaciones',
  'descuento_dia',
  'recuperacion_dias',
  'reemplazo_personal',
  'sin_descuento',
]

export async function registerQrLeaveAction(params: {
  requestId: string
  unit: 'dias' | 'horas'
  startDate: string
  /** Solo por días: día en que se reincorpora. */
  returnDate?: string
  startTime?: string
  endTime?: string
  method: LeaveRecoveryMethod
  replacementEmployeeId?: string
  /** Autoriza usar días del período vigente aún no cumplido. */
  useAdvance?: boolean
}): Promise<{ success: true; data: ShiftRequest } | { success: false; error: string }> {
  const fail = (error: string) => ({ success: false as const, error })
  try {
    const supabase = await createClient()
    const {
      data: { user },
    } = await supabase.auth.getUser()
    if (!user) return fail('No autenticado. Inicia sesión nuevamente.')
    if (!METHODS.includes(params.method)) return fail('Elige la forma de compensación.')

    const isoDate = /^\d{4}-\d{2}-\d{2}$/
    const time = /^([01]\d|2[0-3]):[0-5]\d$/
    const byDays = params.unit === 'dias'
    if (!isoDate.test(params.startDate)) return fail('Indica la fecha del permiso.')

    let days = 0
    let hours = 0
    if (byDays) {
      if (!params.returnDate || !isoDate.test(params.returnDate) || params.returnDate <= params.startDate) {
        return fail('La fecha de regreso debe ser posterior al primer día.')
      }
      days = Math.round((Date.parse(params.returnDate) - Date.parse(params.startDate)) / 86_400_000)
      hours = days * 8
    } else {
      if (!time.test(params.startTime ?? '') || !time.test(params.endTime ?? '')) {
        return fail('Indica la hora de inicio y de fin.')
      }
      hours = hoursBetween(params.startTime, params.endTime)
      if (params.startTime === params.endTime || hours > 8) return fail('Por horas, el permiso va de 0 a 8 horas.')
    }

    const { data: existing, error: fetchError } = await supabase
      .from('shift_requests')
      .select('id, status, request_type, employee_id, organization_id, metadata')
      .eq('id', params.requestId)
      .single()
    if (fetchError || !existing) return fail('No se encontró la solicitud.')

    const metadata = (existing.metadata || {}) as Record<string, unknown>
    const isLeave = existing.request_type === 'permiso_laboral' || metadata.sub_type === 'permiso_laboral'
    if (!isLeave || existing.status !== 'pendiente') return fail('Solo se puede definir en permisos pendientes.')

    let replacementName: string | undefined
    if (params.method === 'reemplazo_personal') {
      if (!params.replacementEmployeeId || params.replacementEmployeeId === existing.employee_id) {
        return fail('Elige al compañero que cubrirá el permiso.')
      }
      const { data: replacement } = await supabase
        .from('employees')
        .select('full_name')
        .eq('id', params.replacementEmployeeId)
        .eq('organization_id', existing.organization_id)
        .single()
      if (!replacement) return fail('No se encontró al compañero elegido.')
      replacementName = replacement.full_name
    }

    let isAdvance = false
    if (params.method === 'cargo_vacaciones') {
      const balance = await getEmployeeVacationBalanceAction(existing.employee_id, existing.id)
      if (!balance.success) return fail(balance.error || 'No se pudo verificar el saldo de vacaciones.')
      const needed = byDays ? days : hours / 8
      if (needed > balance.availableDays) {
        const accrued = Math.max(0, balance.totalLawDays - balance.usedDays)
        if (!params.useAdvance || needed > accrued) {
          return fail(
            `Saldo insuficiente: dispone de ${balance.availableDays} día(s) y ${Math.round(accrued * 100) / 100} acumulados del período; el permiso requiere ${needed}.`
          )
        }
        isAdvance = true
      }
    }

    const { data, error } = await supabase
      .from('shift_requests')
      .update({
        title: `[${metadata.document_code || 'PER'}] Permiso Laboral: ${byDays ? `${days} día(s)` : `${hours} hora(s)`} (${params.startDate})`,
        date: params.startDate,
        start_time: byDays ? '08:00' : params.startTime,
        end_time: byDays ? '17:00' : params.endTime,
        hours,
        metadata: {
          ...metadata,
          leave_unit: params.unit,
          requested_days: byDays ? days : undefined,
          requested_hours: byDays ? undefined : hours,
          start_date: params.startDate,
          end_date: byDays ? params.returnDate : undefined,
          date: params.startDate,
          start_time: byDays ? undefined : params.startTime,
          end_time: byDays ? undefined : params.endTime,
          recovery_method: params.method,
          replacement_employee_id: replacementName ? params.replacementEmployeeId : undefined,
          replacement_employee_name: replacementName,
          is_advance: isAdvance || undefined,
        },
        updated_at: new Date().toISOString(),
      })
      .eq('id', existing.id)
      .select('*, employee:employees (id, full_name, national_id, department, position, avatar_url)')
      .single()
    if (error) return fail(error.message)

    revalidatePath('/shifts/requests')
    return { success: true, data: data as ShiftRequest }
  } catch (err) {
    console.error('Error definiendo la compensación del permiso:', err)
    return fail('No se pudo registrar el permiso.')
  }
}
