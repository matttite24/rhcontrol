'use server'

/**
 * Acción PÚBLICA (sin sesión) del formulario de horas extras por QR. Cualquiera
 * con el enlace puede invocarla, así que todo se valida aquí: el navegador solo
 * envía token, cédula, horas y motivo. La organización, el empleado, la fecha
 * y el recargo los decide el servidor, y la solicitud siempre nace 'pendiente'.
 */

import { createHash } from 'node:crypto'
import { headers } from 'next/headers'
import { revalidatePath } from 'next/cache'
import { createAdminClient } from '@/lib/supabase/admin'
import { getNextShiftRequestSequenceCode } from '@/lib/incidents/sequence'
import { hoursBetween, intervalsOverlap, normalizeMinuteRange } from '@/lib/shifts/time'
import { getEcuadorTodayIso } from '@/lib/utils/ecuador-time'
import { QR_MAX_HOURS_PER_REQUEST, QR_MAX_PENDING_PER_EMPLOYEE } from './constants'

const ATTEMPT_WINDOW_MINUTES = 15
const MAX_FAILED_ATTEMPTS = 10
// Alto a propósito: en la empresa muchos empleados comparten la misma IP (wifi).
const MAX_SENT_PER_WINDOW = 60

const DAY_NAMES = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado']

export interface PublicOvertimeInput {
  token: string
  nationalId: string
  startTime: string
  endTime: string
  reason: string
  authorizedBy: string
}

export type PublicOvertimeResult =
  | { success: true; code: string; hours: number }
  | { success: false; error: string }

const fail = (error: string): PublicOvertimeResult => ({ success: false, error })

const onlyAlnum = (v: string) => v.replace(/[^a-z0-9]/gi, '').toUpperCase()

const refuse = (error: string) => ({ error })

/** Valida el enlace, aplica el límite de intentos y busca al empleado por cédula. */
async function identify(token: string, nationalId: string) {
  const db = createAdminClient()
  if (!db) {
    console.error('[qr] Falta SUPABASE_SERVICE_ROLE_KEY')
    return refuse('El formulario no está disponible. Avisa a RRHH.')
  }

  const { data: link } = await db
    .from('organization_qr_links')
    .select('organization_id, enabled')
    .eq('token', token)
    .maybeSingle()
  if (!link?.enabled) return refuse('Este código QR ya no está activo. Avisa a RRHH.')
  const organizationId = link.organization_id as string

  // ---- Límite de intentos ----
  const requestHeaders = await headers()
  const ip = requestHeaders.get('x-forwarded-for')?.split(',')[0]?.trim() || 'desconocida'
  const ipHash = createHash('sha256').update(`${organizationId}:${ip}`).digest('hex')
  const since = new Date(Date.now() - ATTEMPT_WINDOW_MINUTES * 60_000).toISOString()
  const attempts = () =>
    db
      .from('qr_submission_attempts')
      .select('id', { count: 'exact', head: true })
      .eq('organization_id', organizationId)
      .eq('ip_hash', ipHash)
      .gte('created_at', since)
  const [failed, sent] = await Promise.all([attempts().eq('success', false), attempts().eq('success', true)])
  if (failed.error || sent.error) {
    console.error('[qr] No se pudo leer qr_submission_attempts:', failed.error || sent.error)
    return refuse('El formulario no está disponible. Avisa a RRHH.')
  }
  if ((failed.count ?? 0) >= MAX_FAILED_ATTEMPTS || (sent.count ?? 0) >= MAX_SENT_PER_WINDOW) {
    return refuse('Demasiados intentos. Espera unos minutos.')
  }
  const logAttempt = (success: boolean) =>
    db.from('qr_submission_attempts').insert({ organization_id: organizationId, ip_hash: ipHash, success })

  // ---- Empleado por cédula ----
  const { data: employees, error: employeesError } = await db
    .from('employees')
    .select('id, full_name, national_id')
    .eq('organization_id', organizationId)
    .in('status', ['activo', 'prueba'])
    .not('national_id', 'is', null)
  if (employeesError) throw employeesError

  const matches = (employees ?? []).filter((e) => onlyAlnum(e.national_id ?? '') === nationalId)
  if (matches.length !== 1) {
    await logAttempt(false)
    return refuse('No pudimos identificarte con esa cédula. Verifica el número o habla con RRHH.')
  }
  const employeeId = matches[0].id as string

  return {
    db,
    organizationId,
    employeeId,
    fullName: String(matches[0].full_name ?? ''),
    logAttempt,
  }
}

/** Nombre parcial: suficiente para que el empleado se reconozca, sin exponerlo entero. */
const maskName = (name: string) =>
  name
    .trim()
    .split(/\s+/)
    .map((word) => (word.length > 3 ? `${word.slice(0, 3)}***` : word))
    .join(' ')

export async function verifyPublicEmployeeAction(input: {
  token: string
  nationalId: string
}): Promise<{ success: true; name: string } | { success: false; error: string }> {
  try {
    const nationalId = onlyAlnum(String(input?.nationalId ?? '')).slice(0, 20)
    if (nationalId.length < 5) return { success: false, error: 'Ingresa tu número de cédula.' }
    const identified = await identify(String(input?.token ?? ''), nationalId)
    if ('error' in identified) return { success: false, error: identified.error }
    return { success: true, name: maskName(identified.fullName) }
  } catch (err) {
    console.error('[qr] Error verificando cédula:', err)
    return { success: false, error: 'No se pudo verificar la cédula. Inténtalo de nuevo.' }
  }
}

export async function submitPublicOvertimeAction(input: PublicOvertimeInput): Promise<PublicOvertimeResult> {
  try {
    const token = String(input?.token ?? '')
    const nationalId = onlyAlnum(String(input?.nationalId ?? '')).slice(0, 20)
    // La fecha la fija el servidor (hoy en Ecuador): no se admiten registros pasados ni futuros.
    const date = getEcuadorTodayIso()
    const startTime = String(input?.startTime ?? '')
    const endTime = String(input?.endTime ?? '')
    const reason = String(input?.reason ?? '').trim()
    const authorizedBy = String(input?.authorizedBy ?? '').trim().replace(/\s+/g, ' ')

    const time = /^([01]\d|2[0-3]):[0-5]\d$/
    if (nationalId.length < 5) return fail('Ingresa tu número de cédula.')
    if (!time.test(startTime) || !time.test(endTime)) return fail('Indica la hora de inicio y de fin.')
    if (startTime === endTime) return fail('La hora de fin debe ser distinta a la de inicio.')
    if (reason.length < 10 || reason.length > 500) return fail('Describe el trabajo realizado (10 a 500 caracteres).')
    if (authorizedBy.length < 3 || authorizedBy.length > 80) {
      return fail('Escribe el nombre del jefe que autorizó (3 a 80 caracteres).')
    }

    const hours = hoursBetween(startTime, endTime)
    if (hours > QR_MAX_HOURS_PER_REQUEST) {
      return fail(`Una solicitud no puede superar ${QR_MAX_HOURS_PER_REQUEST} horas. Revisa el horario.`)
    }

    const identified = await identify(token, nationalId)
    if ('error' in identified) return fail(identified.error)
    const { db, organizationId, employeeId, logAttempt } = identified

    // ---- Rol ya cerrado: la hora extra no se llegaría a pagar ----
    const { data: closed } = await db.rpc('closed_payroll_for', {
      p_org: organizationId,
      p_employee: employeeId,
      p_date: date,
    })
    if (closed?.length) return fail('El rol de pagos de esa fecha ya está cerrado. Habla con RRHH.')

    // ---- Duplicados y tope de pendientes ----
    const [sameDay, pending] = await Promise.all([
      db
        .from('shift_requests')
        .select('start_time, end_time, metadata')
        .eq('organization_id', organizationId)
        .eq('employee_id', employeeId)
        .eq('request_type', 'horas_extras')
        .eq('date', date)
        .in('status', ['pendiente', 'aprobado']),
      db
        .from('shift_requests')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', organizationId)
        .eq('employee_id', employeeId)
        .eq('request_type', 'horas_extras')
        .eq('status', 'pendiente'),
    ])
    if (sameDay.error) throw sameDay.error
    if ((pending.count ?? 0) >= QR_MAX_PENDING_PER_EMPLOYEE) {
      return fail('Ya tienes varias solicitudes esperando revisión. Habla con RRHH.')
    }

    const requested = normalizeMinuteRange(startTime, endTime)
    const overlaps = (from?: string | null, to?: string | null) => {
      if (!from || !to) return false
      const other = normalizeMinuteRange(from, to)
      return intervalsOverlap(requested.start, requested.end, other.start, other.end)
    }
    const duplicated = (sameDay.data ?? []).some(
      (r) =>
        overlaps(r.start_time, r.end_time) ||
        overlaps(r.metadata?.start_time_2 as string, r.metadata?.end_time_2 as string)
    )
    if (duplicated) return fail('Ya tienes horas extras registradas en ese horario.')

    // ---- Recargo: mismas reglas que el asistente de RRHH ----
    const [year, month, day] = date.split('-').map(Number)
    const dayName = DAY_NAMES[new Date(Date.UTC(year, month - 1, day)).getUTCDay()]
    const [holiday, schedule] = await Promise.all([
      db.from('holidays').select('id').eq('organization_id', organizationId).eq('date', date).maybeSingle(),
      db
        .from('employee_schedules')
        .select('*')
        .eq('employee_id', employeeId)
        .eq('day_of_week', dayName)
        .limit(1)
        .maybeSingle(),
    ])
    const isHoliday = Boolean(holiday.data)
    const sch = schedule.data

    if (!isHoliday && sch?.is_workday) {
      const onShift =
        overlaps(sch.start_time_1 || '08:00', sch.end_time_1 || '13:00') ||
        (sch.has_split_shift && overlaps(sch.start_time_2 || '14:00', sch.end_time_2 || '18:00'))
      if (onShift) return fail('Ese horario coincide con tu jornada habitual. Registra solo las horas fuera de ella.')
    }

    const overtimeType = isHoliday || (sch && !sch.is_workday) ? 'extraordinaria_100' : 'suplementaria_50'

    // ---- Registro ----
    const { code, sequenceNumber } = await getNextShiftRequestSequenceCode(db, organizationId, 'horas_extras')
    const { error: insertError } = await db.from('shift_requests').insert({
      organization_id: organizationId,
      employee_id: employeeId,
      request_type: 'horas_extras',
      title: `[${code}] Horas Extras (${hours} hrs) - ${overtimeType === 'suplementaria_50' ? '50% Recargo' : '100% Extraordinaria'}`,
      reason: `${reason}\nAutorizado por: ${authorizedBy}`,
      date,
      start_time: startTime,
      end_time: endTime,
      hours,
      status: 'pendiente',
      metadata: {
        document_code: code,
        sequence_number: sequenceNumber,
        overtime_type: overtimeType,
        overtime_rate: overtimeType === 'suplementaria_50' ? 1.5 : 2.0,
        is_holiday: isHoliday,
        is_workday: sch ? Boolean(sch.is_workday) : null,
        start_time_2: null,
        end_time_2: null,
        requested_at: new Date().toISOString(),
        source: 'qr',
        authorized_by: authorizedBy,
      },
    })
    if (insertError) throw insertError

    await logAttempt(true)
    revalidatePath('/shifts/requests')
    revalidatePath('/shifts/calendar')
    return { success: true, code, hours }
  } catch (err) {
    console.error('[qr] Error registrando horas extras:', err)
    return fail('No se pudo enviar la solicitud. Inténtalo de nuevo.')
  }
}
