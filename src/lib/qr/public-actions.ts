'use server'

/**
 * Acciones PÚBLICAS (sin sesión) del formulario del QR: horas extras y permisos. Cualquiera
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
import { getEcuadorDateIso, getEcuadorNow, getEcuadorTodayIso } from '@/lib/utils/ecuador-time'
import {
  QR_LEAVE_MAX_DAYS_AHEAD,
  QR_MAX_HOURS_PER_REQUEST,
  QR_MAX_PENDING_PER_EMPLOYEE,
} from './constants'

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

export interface PublicLeaveInput {
  token: string
  nationalId: string
  date: string
  reason: string
  authorizedBy: string
}

export type PublicLeaveResult = { success: true; code: string } | { success: false; error: string }

const addDays = (iso: string, days: number) => {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10)
}

/**
 * Registra un permiso SIN duración definitiva ni forma de compensación: el
 * empleado solo indica el día y describe el resto en el motivo; RRHH completa
 * ambas cosas antes de aprobar (ver registerQrLeaveAction). Queda como 1 día
 * provisional, que no tiene efecto mientras falte `recovery_method`.
 */
export async function submitPublicLeaveAction(input: PublicLeaveInput): Promise<PublicLeaveResult> {
  const reject = (error: string): PublicLeaveResult => ({ success: false, error })
  try {
    const token = String(input?.token ?? '')
    const nationalId = onlyAlnum(String(input?.nationalId ?? '')).slice(0, 20)
    const date = String(input?.date ?? '')
    const reason = String(input?.reason ?? '').trim()
    const authorizedBy = String(input?.authorizedBy ?? '').trim().replace(/\s+/g, ' ')

    if (nationalId.length < 5) return reject('Ingresa tu número de cédula.')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return reject('Elige la fecha del permiso.')
    if (date < getEcuadorTodayIso()) return reject('No se admiten fechas pasadas. Habla con RRHH.')
    if (date > getEcuadorDateIso(QR_LEAVE_MAX_DAYS_AHEAD)) {
      return reject(`Solo puedes pedir permisos hasta ${QR_LEAVE_MAX_DAYS_AHEAD} días adelante.`)
    }

    if (reason.length < 10 || reason.length > 500) return reject('Describe el motivo (10 a 500 caracteres).')
    if (authorizedBy.length < 3 || authorizedBy.length > 80) {
      return reject('Escribe el nombre del jefe que autorizó (3 a 80 caracteres).')
    }

    const identified = await identify(token, nationalId)
    if ('error' in identified) return reject(identified.error)
    const { db, organizationId, employeeId, logAttempt } = identified

    const { data: closed } = await db.rpc('closed_payroll_for', {
      p_org: organizationId,
      p_employee: employeeId,
      p_date: date,
    })
    if (closed?.length) return reject('El rol de pagos de esa fecha ya está cerrado. Habla con RRHH.')

    // ---- Cruces con otros permisos o vacaciones, y tope de pendientes ----
    const { data: rows, error: rowsError } = await db
      .from('shift_requests')
      .select('request_type, status, date, start_time, end_time, metadata')
      .eq('organization_id', organizationId)
      .eq('employee_id', employeeId)
      .in('status', ['pendiente', 'aprobado'])
      .gte('date', getEcuadorDateIso(-90))
    if (rowsError) throw rowsError

    const isType = (r: { request_type: string; metadata: Record<string, unknown> | null }, type: string) =>
      r.request_type === type || r.metadata?.sub_type === type
    const absences = (rows ?? []).filter((r) => isType(r, 'permiso_laboral') || isType(r, 'solicitud_vacaciones'))
    if (absences.filter((r) => r.status === 'pendiente').length >= QR_MAX_PENDING_PER_EMPLOYEE) {
      return reject('Ya tienes varias solicitudes esperando revisión. Habla con RRHH.')
    }

    // Un permiso por horas del mismo día no impide pedir otro.
    const taken = absences.some((r) => {
      if (r.metadata?.leave_unit === 'horas') return false
      const from = String(r.metadata?.start_date || r.date)
      const returns = String(r.metadata?.end_date || '')
      return date >= from && date < (returns > from ? returns : addDays(from, 1))
    })
    if (taken) return reject('Ya tienes un permiso o vacaciones en esa fecha.')

    // ---- Registro ----
    const { code, sequenceNumber } = await getNextShiftRequestSequenceCode(db, organizationId, 'permiso_laboral')
    const row = {
      organization_id: organizationId,
      employee_id: employeeId,
      request_type: 'permiso_laboral',
      title: `[${code}] Permiso Laboral (${date})`,
      reason: `${reason}\nAutorizado por: ${authorizedBy}`,
      date,
      start_time: '08:00',
      end_time: '17:00',
      hours: 8,
      status: 'pendiente',
      metadata: {
        leave_unit: 'dias',
        requested_days: 1,
        start_date: date,
        end_date: addDays(date, 1),
        date,
        document_code: code,
        sequence_number: sequenceNumber,
        authorized_by: authorizedBy,
        requested_at: new Date().toISOString(),
        source: 'qr',
      },
    }
    let { error: insertError } = await db.from('shift_requests').insert(row)
    // Igual que el asistente de RRHH: si el check de la BD no admite el tipo, va como 'otro'.
    if (insertError?.code === '23514') {
      ;({ error: insertError } = await db
        .from('shift_requests')
        .insert({ ...row, request_type: 'otro', metadata: { ...row.metadata, sub_type: 'permiso_laboral' } }))
    }
    if (insertError) throw insertError

    await logAttempt(true)
    revalidatePath('/shifts/requests')
    revalidatePath('/shifts/calendar')
    return { success: true, code }
  } catch (err) {
    console.error('[qr] Error registrando permiso:', err)
    return reject('No se pudo enviar la solicitud. Inténtalo de nuevo.')
  }
}

const PUNCH_MIN_GAP_MINUTES = 5
const PUNCH_MAX_PER_DAY = 6

/**
 * Marcación manual cuando el biométrico no funcionó. La fecha y la hora las
 * pone el servidor (Ecuador). Entra 'pendiente' para que RRHH la revise (las que
 * registra RRHH nacen aprobadas).
 */
export async function submitPublicPunchAction(input: {
  token: string
  nationalId: string
  note?: string
}): Promise<{ success: true; code: string; time: string } | { success: false; error: string }> {
  const reject = (error: string) => ({ success: false as const, error })
  try {
    const nationalId = onlyAlnum(String(input?.nationalId ?? '')).slice(0, 20)
    if (nationalId.length < 5) return reject('Ingresa tu número de cédula.')
    const note = String(input?.note ?? '').trim().slice(0, 300)

    const identified = await identify(String(input?.token ?? ''), nationalId)
    if ('error' in identified) return reject(identified.error)
    const { db, organizationId, employeeId, logAttempt } = identified

    const now = getEcuadorNow()
    const date = getEcuadorTodayIso()
    const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`

    const { data: rows, error: rowsError } = await db
      .from('shift_requests')
      .select('request_type, start_time, metadata')
      .eq('organization_id', organizationId)
      .eq('employee_id', employeeId)
      .eq('date', date)
      .neq('status', 'rechazado')
    if (rowsError) throw rowsError
    const punches = (rows ?? []).filter(
      (r) => r.metadata?.source === 'qr' && (r.request_type === 'incidencia_marcacion' || r.metadata?.sub_type === 'incidencia_marcacion')
    )
    if (punches.length >= PUNCH_MAX_PER_DAY) return reject('Ya tienes varias marcaciones hoy. Habla con RRHH.')
    const minutes = normalizeMinuteRange(time, time).start
    const repeated = punches.some(
      (r) => r.start_time && Math.abs(minutes - normalizeMinuteRange(r.start_time, r.start_time).start) < PUNCH_MIN_GAP_MINUTES
    )
    if (repeated) return reject('Ya registraste una marcación hace un momento.')

    const { code, sequenceNumber } = await getNextShiftRequestSequenceCode(db, organizationId, 'incidencia_marcacion')
    const reason = `Hora marcada: ${time}${note ? `\n${note}` : ''}`
    const row = {
      organization_id: organizationId,
      employee_id: employeeId,
      request_type: 'incidencia_marcacion',
      title: `[${code}] Marcación manual (${time})`,
      reason,
      date,
      start_time: time,
      end_time: null,
      hours: null,
      status: 'pendiente',
      metadata: {
        employee_id: employeeId,
        incident_type: 'sin_marcacion',
        reason,
        document_code: code,
        sequence_number: sequenceNumber,
        requested_at: new Date().toISOString(),
        source: 'qr',
      },
    }
    let { error: insertError } = await db.from('shift_requests').insert(row)
    if (insertError?.code === '23514') {
      ;({ error: insertError } = await db
        .from('shift_requests')
        .insert({ ...row, request_type: 'otro', metadata: { ...row.metadata, sub_type: 'incidencia_marcacion' } }))
    }
    if (insertError) throw insertError

    await logAttempt(true)
    revalidatePath('/shifts/requests')
    return { success: true, code, time }
  } catch (err) {
    console.error('[qr] Error registrando marcación:', err)
    return reject('No se pudo enviar la marcación. Inténtalo de nuevo.')
  }
}
