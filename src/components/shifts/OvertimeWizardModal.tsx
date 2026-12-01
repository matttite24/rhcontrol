'use client'

import React, { useState, useMemo, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { createClient } from '@/lib/supabase/client'
import { Employee, ShiftRequest, EmployeeSchedule, DayOfWeek, Holiday, Organization } from '@/types/employee'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { DatePicker } from '@/components/ui/date-picker'
import { TimePicker } from '@/components/ui/time-picker'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Badge } from '@/components/ui/badge'
import { toast } from '@/components/ui/toast'
import {
  Clock,
  Printer,
  CheckCircle2,
  ChevronRight,
  ChevronLeft,
  Loader2,
  FileText,
  AlertTriangle,
  Calendar as CalendarIcon,
  Info,
  Users,
  X,
} from 'lucide-react'
import { printOvertimeDocument } from '@/lib/shifts/print-overtime'
import { createOvertimeRequestAction, updateOvertimeRequestAction } from '@/lib/shifts/actions'
import { getInitials, formatLongDate } from '@/lib/shifts/format'
import { EmployeePickerStep } from '@/components/shared/EmployeePickerStep'
import { pushRecentEmployeeId } from '@/lib/shifts/recent-employees'
import { parseTimeToMinutes, intervalsOverlap } from '@/lib/shifts/time'
import { cn } from '@/lib/utils'
import { formatTimeHHmm } from '@/lib/shifts/time'
import { getEcuadorTodayIso } from '@/lib/utils/ecuador-time'

interface EmployeeWithSchedule extends Employee {
  schedules?: EmployeeSchedule[]
}

interface OvertimeWizardModalProps {
  organizationId: string
  organizationName?: string
  employees: EmployeeWithSchedule[]
  // El <Dialog> raíz ahora vive en el launcher (NewShiftRequestButton), que
  // decide si mostrar el selector o este wizard dentro de un único backdrop
  // compartido — evita el parpadeo de dos Dialogs independientes al pasar
  // de uno a otro. Este componente solo devuelve su <DialogContent>, y usa
  // onOpenChange para pedirle al padre que lo cierre (con confirmación si
  // hay cambios sin guardar).
  onOpenChange: (open: boolean) => void
  onSuccess?: () => void
  // El Dialog raíz vive en el launcher: para que Escape/click-fuera respeten
  // la misma confirmación de "descartar cambios" que el botón Cerrar interno,
  // este wizard publica su propio handleRequestClose hacia el padre, que lo
  // usa como onOpenChange del Dialog mientras este wizard está activo.
  onRegisterRequestClose?: (fn: () => void) => void
  /**
   * Presente solo cuando se abre en modo edición (desde la lista de
   * Novedades, botón de lápiz en filas 'pendiente'): precarga el formulario
   * con esta solicitud y guarda con updateOvertimeRequestAction en vez de
   * crear una nueva. Solo se permite editar solicitudes en status='pendiente'
   * — la lista ya filtra eso antes de abrir el wizard.
   */
  editRequest?: ShiftRequest
}

const DAYS_OF_WEEK_MAP: Record<number, DayOfWeek> = {
  0: 'Domingo',
  1: 'Lunes',
  2: 'Martes',
  3: 'Miércoles',
  4: 'Jueves',
  5: 'Viernes',
  6: 'Sábado',
}

const WEEKDAY_OPTIONS: { value: number; label: DayOfWeek }[] = [
  { value: 1, label: 'Lunes' },
  { value: 2, label: 'Martes' },
  { value: 3, label: 'Miércoles' },
  { value: 4, label: 'Jueves' },
  { value: 5, label: 'Viernes' },
  { value: 6, label: 'Sábado' },
  { value: 0, label: 'Domingo' },
]

/**
 * Calcula las próximas `count` fechas (ISO) que caen en `weekday` (0=Domingo,
 * ..., 6=Sábado), empezando desde `fromDate` inclusive. Ej. "Sábado" x 3 desde
 * hoy da los próximos 3 sábados — para solicitudes de horas extras repetidas
 * (ver toggle "Repetir" en el Paso 2).
 */
function getUpcomingWeekdayDates(fromDate: string, weekday: number, count: number): string[] {
  const [y, m, d] = fromDate.split('-').map(Number)
  const start = new Date(y, m - 1, d)
  const diff = (weekday - start.getDay() + 7) % 7
  start.setDate(start.getDate() + diff)

  const dates: string[] = []
  for (let i = 0; i < count; i++) {
    const dt = new Date(start)
    dt.setDate(start.getDate() + i * 7)
    const iso = `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`
    dates.push(iso)
  }
  return dates
}

export function OvertimeWizardModal({
  organizationId,
  organizationName = 'RH Garden',
  employees,
  onOpenChange,
  onSuccess,
  onRegisterRequestClose,
  editRequest,
}: OvertimeWizardModalProps) {
  const router = useRouter()
  const supabase = createClient()
  const isEditMode = Boolean(editRequest)

  // Pasos: 1 = Empleado, 2 = Fecha y Horas, 3 = Motivo & Confirmación, 4 = Imprimir / Éxito
  // En modo edición se arranca directo en el paso 2: el empleado ya viene fijo.
  const [step, setStep] = useState<1 | 2 | 3 | 4>(isEditMode ? 2 : 1)
  const [loading, setLoading] = useState(false)
  const [showConfirmClose, setShowConfirmClose] = useState(false)

  // Datos del Formulario — si viene editRequest, se precargan sus valores.
  const [selectedEmpId, setSelectedEmpId] = useState<string>(editRequest?.employee_id || '')
  const [searchQuery, setSearchQuery] = useState('')
  const [date, setDate] = useState<string>(editRequest?.date || getEcuadorTodayIso())
  const [startTime, setStartTime] = useState(formatTimeHHmm(editRequest?.start_time) || '18:00')
  const [endTime, setEndTime] = useState(formatTimeHHmm(editRequest?.end_time) || '20:00')
  // Segundo rango opcional (doble jornada de horas extras)
  const [hasSecondRange, setHasSecondRange] = useState(Boolean(editRequest?.metadata?.start_time_2))
  const [startTime2, setStartTime2] = useState<string>(formatTimeHHmm(editRequest?.metadata?.start_time_2) || '21:00')
  const [endTime2, setEndTime2] = useState<string>(formatTimeHHmm(editRequest?.metadata?.end_time_2) || '22:00')
  const extraStart2 = hasSecondRange ? startTime2 : null
  const extraEnd2 = hasSecondRange ? endTime2 : null
  const [reason, setReason] = useState(editRequest?.reason || '')
  const [isHoliday, setIsHoliday] = useState(Boolean(editRequest?.metadata?.is_holiday))
  const [holidayTouched, setHolidayTouched] = useState(isEditMode)
  const [overtimeType, setOvertimeType] = useState<'suplementaria_50' | 'extraordinaria_100'>(
    (editRequest?.metadata?.overtime_type as 'suplementaria_50' | 'extraordinaria_100') || 'suplementaria_50'
  )
  const [overtimeTypeTouched, setOvertimeTypeTouched] = useState(isEditMode)
  const [createdRequest, setCreatedRequest] = useState<ShiftRequest | null>(null)

  // Modo "Repetir" (solicitud en lote): en vez de una única fecha, se generan
  // N solicitudes independientes para los próximos N días de la semana
  // elegida (ej. "Sábado" x 3 = los próximos 3 sábados), todas con el mismo
  // horario/tipo/motivo. Cada una queda como una fila propia en shift_requests,
  // aprobable/editable por separado — igual que el resto del sistema.
  const [isBatchMode, setIsBatchMode] = useState(false)
  const [batchWeekday, setBatchWeekday] = useState<number>(6) // Sábado por defecto
  const [batchCount, setBatchCount] = useState(3)
  // Modo "Varios empleados": una solicitud independiente por empleado para la
  // misma fecha y horario (ej. todo el equipo de cocina 2 horas un domingo).
  const [isGroupMode, setIsGroupMode] = useState(false)
  const [groupEmpIds, setGroupEmpIds] = useState<string[]>([])
  const [groupSchedules, setGroupSchedules] = useState<Record<string, EmployeeSchedule[]>>({})
  const [createdGroup, setCreatedGroup] = useState<{ employeeId: string; name: string; success: boolean; error?: string }[]>([])
  const [createdBatch, setCreatedBatch] = useState<{ date: string; success: boolean; error?: string }[]>([])
  const [batchProgress, setBatchProgress] = useState(0)

  // Horarios del empleado seleccionado (si no vienen precargados)
  const [employeeSchedules, setEmployeeSchedules] = useState<EmployeeSchedule[]>([])
  const [organization, setOrganization] = useState<Organization | null>(null)
  const [holidays, setHolidays] = useState<Holiday[]>([])

  // Cargar datos de la organización para el encabezado oficial
  useEffect(() => {
    if (!organizationId) return
    async function loadOrg() {
      const { data } = await supabase
        .from('organizations')
        .select('*')
        .eq('id', organizationId)
        .single()
      if (data) setOrganization(data)
    }
    loadOrg()
  }, [organizationId, supabase])

  // Cargar feriados registrados de la organización para sugerir el tipo de recargo
  useEffect(() => {
    if (!organizationId) return
    async function loadHolidays() {
      const { data } = await supabase
        .from('holidays')
        .select('*')
        .eq('organization_id', organizationId)
      if (data) setHolidays(data as Holiday[])
    }
    loadHolidays()
  }, [organizationId, supabase])

  // Empleado seleccionado
  const selectedEmp = useMemo(
    () => employees.find((e) => e.id === selectedEmpId),
    [employees, selectedEmpId]
  )

  // Cargar horarios del empleado si no están en memoria
  useEffect(() => {
    if (!selectedEmpId) {
      setEmployeeSchedules([])
      return
    }

    if (selectedEmp?.schedules && selectedEmp.schedules.length > 0) {
      setEmployeeSchedules(selectedEmp.schedules)
      return
    }

    async function loadSchedules() {
      const { data } = await supabase
        .from('employee_schedules')
        .select('*')
        .eq('employee_id', selectedEmpId)
      if (data) {
        setEmployeeSchedules(data as EmployeeSchedule[])
      }
    }
    loadSchedules()
  }, [selectedEmpId, selectedEmp, supabase])

  // Comprobar si hay datos en proceso para advertir antes de cerrar
  const hasUnsavedChanges = useMemo(() => {
    return Boolean(selectedEmpId || groupEmpIds.length > 0 || reason.trim() || step > 1) && step !== 4
  }, [selectedEmpId, groupEmpIds, reason, step])


  // Identificar el horario habitual para la fecha seleccionada
  const activeDaySchedule = useMemo(() => {
    if (!date) return null
    // Evitar desfase de zona horaria parseando YYYY-MM-DD
    const [y, m, d] = date.split('-').map(Number)
    const dayObj = new Date(y, m - 1, d)
    const dayName = DAYS_OF_WEEK_MAP[dayObj.getDay()]
    return employeeSchedules.find((s) => s.day_of_week === dayName) || null
  }, [date, employeeSchedules])

  // Fechas resultantes del modo "Repetir": próximas `batchCount` ocurrencias
  // de `batchWeekday` a partir de `date` (inclusive, si `date` ya cae en ese
  // día de semana). Se recalcula al vuelo — nada se guarda hasta confirmar.
  const batchDates = useMemo(() => {
    if (!isBatchMode || !date || batchCount <= 0) return []
    return getUpcomingWeekdayDates(date, batchWeekday, batchCount)
  }, [isBatchMode, date, batchWeekday, batchCount])

  // Departamentos con sus empleados, para agregar un equipo completo de una vez.
  const departments = useMemo(() => {
    const map = new Map<string, string[]>()
    for (const e of employees) {
      const name = e.department?.trim()
      if (!name) continue
      map.set(name, [...(map.get(name) || []), e.id])
    }
    return Array.from(map, ([name, ids]) => ({ name, ids })).sort((a, b) => a.name.localeCompare(b.name))
  }, [employees])

  // Empleados del grupo (modo "Varios empleados"), en el orden de la lista.
  const groupEmployees = useMemo(
    () => employees.filter((e) => groupEmpIds.includes(e.id)),
    [employees, groupEmpIds]
  )

  // Horarios de los empleados del grupo: se usan los ya cargados en memoria y
  // se consultan en un solo query los que falten.
  useEffect(() => {
    if (!isGroupMode || groupEmployees.length === 0) return
    const missing = groupEmployees
      .filter((e) => !groupSchedules[e.id] && !(e.schedules && e.schedules.length > 0))
      .map((e) => e.id)
    if (missing.length === 0) return
    let active = true
    supabase
      .from('employee_schedules')
      .select('*')
      .in('employee_id', missing)
      .then(({ data }) => {
        if (!active) return
        const byEmp: Record<string, EmployeeSchedule[]> = {}
        for (const id of missing) byEmp[id] = []
        for (const s of (data || []) as EmployeeSchedule[]) byEmp[s.employee_id]?.push(s)
        setGroupSchedules((prev) => ({ ...prev, ...byEmp }))
      })
    return () => {
      active = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isGroupMode, groupEmployees, supabase])

  // Horario habitual de un empleado del grupo para la fecha elegida.
  const groupDaySchedule = (empId: string): EmployeeSchedule | null => {
    if (!date) return null
    const [y, m, d] = date.split('-').map(Number)
    const dayName = DAYS_OF_WEEK_MAP[new Date(y, m - 1, d).getDay()]
    const own = groupSchedules[empId] ?? employees.find((e) => e.id === empId)?.schedules ?? []
    return own.find((s) => s.day_of_week === dayName) || null
  }

  // Cálculo de horas trabajadas
  const calculatedHours = useMemo(() => {
    const rangeHours = (from: string, to: string) => {
      if (!from || !to) return 0
      const t1 = parseTimeToMinutes(from)
      let t2 = parseTimeToMinutes(to)
      if (t2 <= t1) t2 += 24 * 60 // Pasa de medianoche
      return (t2 - t1) / 60
    }
    const total = rangeHours(startTime, endTime) + (hasSecondRange ? rangeHours(startTime2, endTime2) : 0)
    return Number(total.toFixed(2))
  }, [startTime, endTime, hasSecondRange, startTime2, endTime2])

  // Detección de Conflicto / Solapamiento con jornada laboral regular
  const scheduleOverlapWarning = useMemo(() => {
    if (!startTime || !endTime) return null

    const toInterval = (from: string, to: string): [number, number] => {
      const start = parseTimeToMinutes(from)
      let end = parseTimeToMinutes(to)
      if (end <= start) end += 24 * 60
      return [start, end]
    }

    const ranges: { label: string; from: string; to: string }[] = [
      { label: 'La hora extra solicitada', from: startTime, to: endTime },
    ]
    if (hasSecondRange && startTime2 && endTime2) {
      ranges.push({ label: 'El 2do rango de horas extras', from: startTime2, to: endTime2 })
      // Los dos rangos entre sí tampoco pueden solaparse
      const [aS, aE] = toInterval(startTime, endTime)
      const [bS, bE] = toInterval(startTime2, endTime2)
      if (intervalsOverlap(aS, aE, bS, bE)) {
        return `Los dos rangos de horas extras (${startTime} - ${endTime} y ${startTime2} - ${endTime2}) se solapan entre sí.`
      }
    }

    // Un feriado es día libre para todos: no hay jornada regular con la que solapar.
    if (isHoliday || !activeDaySchedule || !activeDaySchedule.is_workday) return null

    // Se normaliza también el cruce de medianoche del turno regular
    // (ej. 22:00-06:00): sin esto, el intervalo queda mal formado y
    // intervalsOverlap falla silenciosamente.
    const shifts: { name: string; from: string; to: string }[] = [
      {
        name: '1er turno regular',
        from: activeDaySchedule.start_time_1 || '08:00',
        to: activeDaySchedule.end_time_1 || '13:00',
      },
    ]
    if (activeDaySchedule.has_split_shift) {
      shifts.push({
        name: '2do turno regular',
        from: activeDaySchedule.start_time_2 || '14:00',
        to: activeDaySchedule.end_time_2 || '18:00',
      })
    }

    for (const r of ranges) {
      const [oS, oE] = toInterval(r.from, r.to)
      for (const sh of shifts) {
        const [sS, sE] = toInterval(sh.from, sh.to)
        if (intervalsOverlap(oS, oE, sS, sE)) {
          return `${r.label} (${r.from} - ${r.to}) se solapa con su ${sh.name} (${sh.from} a ${sh.to}).`
        }
      }
    }

    return null
  }, [activeDaySchedule, startTime, endTime, hasSecondRange, startTime2, endTime2, isHoliday])

  // Modo grupo: empleados cuyo horario habitual se solapa con las horas extras.
  // Misma regla que scheduleOverlapWarning, evaluada por empleado.
  const groupConflicts = useMemo(() => {
    if (!isGroupMode || !startTime || !endTime || isHoliday) return []
    const toInterval = (from: string, to: string): [number, number] => {
      const s = parseTimeToMinutes(from)
      let e = parseTimeToMinutes(to)
      if (e <= s) e += 24 * 60
      return [s, e]
    }
    const ranges = [[startTime, endTime]]
    if (hasSecondRange && startTime2 && endTime2) ranges.push([startTime2, endTime2])
    const out: { emp: EmployeeWithSchedule; message: string }[] = []
    for (const emp of groupEmployees) {
      const sch = groupDaySchedule(emp.id)
      if (!sch || !sch.is_workday) continue
      const shifts = [[sch.start_time_1 || '08:00', sch.end_time_1 || '13:00']]
      if (sch.has_split_shift) shifts.push([sch.start_time_2 || '14:00', sch.end_time_2 || '18:00'])
      let message: string | null = null
      for (const [rf, rt] of ranges) {
        const [oS, oE] = toInterval(rf, rt)
        for (const [sf, st] of shifts) {
          const [sS, sE] = toInterval(sf, st)
          if (!message && intervalsOverlap(oS, oE, sS, sE)) message = `se solapa con su turno regular (${sf} a ${st})`
        }
      }
      if (message) out.push({ emp, message })
    }
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isGroupMode, groupEmployees, groupSchedules, date, startTime, endTime, hasSecondRange, startTime2, endTime2, isHoliday])

  // Recargo de un empleado del grupo: el elegido manualmente, o el sugerido
  // según SU horario (día libre o feriado => 100%, día laboral => 50%).
  const groupOvertimeTypeFor = (empId: string): 'suplementaria_50' | 'extraordinaria_100' => {
    if (overtimeTypeTouched) return overtimeType
    const sch = groupDaySchedule(empId)
    if (isHoliday || (sch && !sch.is_workday)) return 'extraordinaria_100'
    return 'suplementaria_50'
  }

  // Detectar si la fecha seleccionada corresponde a un feriado registrado
  const matchedHoliday = useMemo(() => {
    if (!date) return null
    return holidays.find((h) => h.date === date) || null
  }, [date, holidays])

  // Autocompletar el checkbox de feriado según el calendario, mientras el usuario no lo edite manualmente
  useEffect(() => {
    if (holidayTouched) return
    setIsHoliday(Boolean(matchedHoliday))
  }, [matchedHoliday, holidayTouched])

  // Sugerencia automática del tipo de recargo:
  // día laboral (según horario habitual) => Suplementaria (50%)
  // día libre/descanso o feriado marcado => Extraordinaria (100%)
  const suggestedOvertimeType = useMemo<'suplementaria_50' | 'extraordinaria_100'>(() => {
    if (isHoliday) return 'extraordinaria_100'
    if (activeDaySchedule && !activeDaySchedule.is_workday) return 'extraordinaria_100'
    return 'suplementaria_50'
  }, [activeDaySchedule, isHoliday])

  // Aplicar la sugerencia mientras el usuario no haya elegido el tipo manualmente
  useEffect(() => {
    if (overtimeTypeTouched) return
    setOvertimeType(suggestedOvertimeType)
  }, [suggestedOvertimeType, overtimeTypeTouched])

  function handleReset() {
    setStep(1)
    setSelectedEmpId('')
    setSearchQuery('')
    setDate(getEcuadorTodayIso())
    setStartTime('18:00')
    setEndTime('20:00')
    setReason('')
    setIsHoliday(false)
    setHolidayTouched(false)
    setHasSecondRange(false)
    setOvertimeType('suplementaria_50')
    setOvertimeTypeTouched(false)
    setCreatedRequest(null)
    setShowConfirmClose(false)
    setIsBatchMode(false)
    setBatchWeekday(6)
    setBatchCount(3)
    setCreatedBatch([])
    setBatchProgress(0)
    setIsGroupMode(false)
    setGroupEmpIds([])
    setCreatedGroup([])
  }

  function handleRequestClose() {
    if (hasUnsavedChanges) {
      setShowConfirmClose(true)
    } else {
      forceClose()
    }
  }

  // Publicar handleRequestClose hacia el padre para que Escape/click-fuera
  // en el Dialog raíz compartido respeten esta misma confirmación.
  useEffect(() => {
    onRegisterRequestClose?.(handleRequestClose)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasUnsavedChanges])

  function forceClose() {
    setShowConfirmClose(false)
    onOpenChange(false)
    setTimeout(handleReset, 300)
  }

  async function handleCreateRequest() {
    if ((isGroupMode ? groupEmpIds.length === 0 : !selectedEmpId) || !date || !startTime || !endTime || !reason.trim()) {
      toast.error('Completa todos los campos obligatorios.')
      return
    }

    if (hasSecondRange && (!startTime2 || !endTime2)) {
      toast.error('Completa el segundo rango de horas.')
      return
    }

    if (scheduleOverlapWarning) {
      toast.error('No puedes emitir una hora extra sobre el horario de trabajo habitual.')
      return
    }

    if (isEditMode) {
      await handleUpdateRequest()
      return
    }

    if (isGroupMode) {
      if (groupConflicts.length > 0) {
        toast.error('Hay empleados con el horario solapado. Quítalos del grupo para continuar.')
        return
      }
      await handleCreateGroupRequests()
      return
    }

    if (isBatchMode) {
      await handleCreateBatchRequests()
      return
    }

    setLoading(true)
    try {
      const result = await createOvertimeRequestAction({
        organizationId,
        employeeId: selectedEmpId,
        date,
        startTime,
        endTime,
        startTime2: extraStart2,
        endTime2: extraEnd2,
        hours: calculatedHours,
        reason,
        overtimeType,
        isHoliday,
        isWorkday: isHoliday ? false : activeDaySchedule ? activeDaySchedule.is_workday : null,
      })

      if (!result.success || !result.data) {
        toast.error(result.error || 'Error al generar la solicitud.')
        return
      }

      setCreatedRequest(result.data)
      setStep(4)
      toast.success('Solicitud de horas extras generada con éxito.')
      if (onSuccess) onSuccess()
      router.refresh()
    } catch (err: any) {
      console.error(err)
      toast.error(err.message || 'Error al generar la solicitud.')
    } finally {
      setLoading(false)
    }
  }

  async function handleUpdateRequest() {
    if (!editRequest) return
    setLoading(true)
    try {
      const result = await updateOvertimeRequestAction({
        requestId: editRequest.id,
        employeeId: selectedEmpId,
        date,
        startTime,
        endTime,
        startTime2: extraStart2,
        endTime2: extraEnd2,
        hours: calculatedHours,
        reason,
        overtimeType,
        isHoliday,
        isWorkday: isHoliday ? false : activeDaySchedule ? activeDaySchedule.is_workday : null,
      })

      if (!result.success || !result.data) {
        toast.error(result.error || 'Error al guardar los cambios.')
        return
      }

      toast.success('Solicitud de horas extras actualizada con éxito.')
      if (onSuccess) onSuccess()
      onOpenChange(false)
      router.refresh()
    } catch (err: any) {
      console.error(err)
      toast.error(err.message || 'Error al guardar los cambios.')
    } finally {
      setLoading(false)
    }
  }

  /**
   * Crea una solicitud independiente por cada fecha del lote (ver batchDates)
   * — mismo horario/tipo/motivo, pero cada una queda como su propia fila en
   * shift_requests, aprobable/editable por separado. Se lanzan en paralelo
   * (Promise.allSettled, no Promise.all): un fallo puntual en una fecha no
   * debe descartar los éxitos del resto del lote, y se reporta cuál falló.
   */
  async function handleCreateBatchRequests() {
    if (batchDates.length === 0) {
      toast.error('No hay fechas para generar en el lote.')
      return
    }

    setLoading(true)
    setBatchProgress(0)
    try {
      const results = await Promise.allSettled(
        batchDates.map((batchDate) =>
          createOvertimeRequestAction({
            organizationId,
            employeeId: selectedEmpId,
            date: batchDate,
            startTime,
            endTime,
            startTime2: extraStart2,
            endTime2: extraEnd2,
            hours: calculatedHours,
            reason,
            overtimeType,
            isHoliday,
            isWorkday: isHoliday ? false : activeDaySchedule ? activeDaySchedule.is_workday : null,
          }).then((r) => {
            setBatchProgress((p) => p + 1)
            return r
          })
        )
      )

      const summary = results.map((r, i) => {
        if (r.status === 'fulfilled' && r.value.success) {
          return { date: batchDates[i], success: true }
        }
        const error = r.status === 'fulfilled' ? r.value.error : (r.reason as Error)?.message
        return { date: batchDates[i], success: false, error: error || 'Error desconocido' }
      })

      setCreatedBatch(summary)
      setStep(4)

      const successCount = summary.filter((s) => s.success).length
      if (successCount === summary.length) {
        toast.success(`${successCount} solicitudes de horas extras generadas con éxito.`)
      } else if (successCount > 0) {
        toast.info(`${successCount} de ${summary.length} solicitudes generadas. Revisa las que fallaron.`)
      } else {
        toast.error('No se pudo generar ninguna solicitud del lote.')
      }

      if (onSuccess) onSuccess()
      router.refresh()
    } catch (err: any) {
      console.error(err)
      toast.error(err.message || 'Error al generar el lote de solicitudes.')
    } finally {
      setLoading(false)
    }
  }

  /**
   * Crea una solicitud independiente por empleado del grupo (misma fecha,
   * horario y motivo). Cada una queda como su propia fila, aprobable y
   * editable por separado. Promise.allSettled: un fallo puntual (p. ej. una
   * solicitud duplicada) no descarta el resto, y se reporta quién falló.
   */
  async function handleCreateGroupRequests() {
    setLoading(true)
    setBatchProgress(0)
    try {
      const results = await Promise.allSettled(
        groupEmployees.map((emp) => {
          const sch = groupDaySchedule(emp.id)
          return createOvertimeRequestAction({
            organizationId,
            employeeId: emp.id,
            date,
            startTime,
            endTime,
            startTime2: extraStart2,
            endTime2: extraEnd2,
            hours: calculatedHours,
            reason,
            overtimeType: groupOvertimeTypeFor(emp.id),
            isHoliday,
            isWorkday: isHoliday ? false : sch ? sch.is_workday : null,
          }).then((r) => {
            setBatchProgress((p) => p + 1)
            return r
          })
        })
      )

      const summary = results.map((r, i) => {
        const emp = groupEmployees[i]
        if (r.status === 'fulfilled' && r.value.success) {
          return { employeeId: emp.id, name: emp.full_name, success: true }
        }
        const error = r.status === 'fulfilled' ? r.value.error : (r.reason as Error)?.message
        return { employeeId: emp.id, name: emp.full_name, success: false, error: error || 'Error desconocido' }
      })

      summary.filter((s) => s.success).forEach((s) => pushRecentEmployeeId(s.employeeId))
      setCreatedGroup(summary)
      setStep(4)

      const successCount = summary.filter((s) => s.success).length
      if (successCount === summary.length) {
        toast.success(`${successCount} solicitudes de horas extras generadas con éxito.`)
      } else if (successCount > 0) {
        toast.info(`${successCount} de ${summary.length} solicitudes generadas. Revisa las que fallaron.`)
      } else {
        toast.error('No se pudo generar ninguna solicitud del grupo.')
      }

      if (onSuccess) onSuccess()
      router.refresh()
    } catch (err) {
      console.error(err)
      toast.error((err as Error).message || 'Error al generar las solicitudes del grupo.')
    } finally {
      setLoading(false)
    }
  }

  function handlePrintDocument() {
    printOvertimeDocument({
      organization: organization || { name: organizationName },
      organizationName,
      employeeName: selectedEmp?.full_name || 'Empleado',
      nationalId: selectedEmp?.national_id || '',
      department: selectedEmp?.department || '',
      position: selectedEmp?.position || '',
      date,
      startTime,
      endTime,
      startTime2: extraStart2,
      endTime2: extraEnd2,
      hours: calculatedHours,
      reason: reason.trim(),
    })
  }

  const overtimeTypeField = (
    <div className="space-y-1.5">
      <Label htmlFor="overtime_type" className="text-xs font-medium">
        Tipo de Recargo *
      </Label>
      <select
        id="overtime_type"
        value={overtimeType}
        onChange={(e) => {
          setOvertimeType(e.target.value as any)
          setOvertimeTypeTouched(true)
        }}
        className="w-full h-9 rounded-md border border-input bg-transparent px-3 text-xs text-foreground focus:ring-1 focus:ring-ring cursor-pointer"
      >
        <option value="suplementaria_50">Suplementaria (50% Recargo)</option>
        <option value="extraordinaria_100">Extraordinaria (100% Feriados / Fines de Semana)</option>
      </select>
      {!overtimeTypeTouched && (
        <p className="text-xs text-muted-foreground italic">
          {isGroupMode
            ? 'Se sugiere por empleado según su horario habitual (día libre o feriado = 100%).'
            : `Sugerido automáticamente según el horario habitual${isHoliday ? ' y el feriado marcado' : ''}.`}
          {isBatchMode && ' Se aplica igual a todas las fechas del lote.'}
        </p>
      )}
    </div>
  )

  return (
    <>
      {/* El <DialogContent> único (clase incluida) vive en el launcher
          (NewShiftRequestButton) para no remontar el Portal/Overlay al
          cambiar de vista — este componente solo aporta su contenido.
          Se difumina (blur + escala leve, solo CSS/GPU) mientras el
          sub-diálogo de "¿Descartar cambios?" está abierto encima, para
          separar visualmente el contenido en segundo plano del que pide
          confirmación — ver showConfirmClose más abajo. */}
      <div
        className={cn(
          'flex flex-col flex-1 min-h-0 transition-[filter] duration-200 ease-out motion-reduce:transition-none',
          showConfirmClose && 'blur-[6px] pointer-events-none'
        )}
      >
          {/* Cabecera del Wizard */}
          <DialogHeader className="p-5 pb-4 border-b bg-muted/20 shrink-0">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="p-2 rounded-lg bg-primary/10 text-primary border border-primary/20">
                  <Clock className="h-5 w-5" />
                </div>
                <div>
                  <DialogTitle className="text-base font-bold text-foreground">
                    {isEditMode ? 'Editar Solicitud de Horas Extras' : 'Solicitud de Horas Extras'}
                  </DialogTitle>
                  <DialogDescription className="text-xs text-muted-foreground mt-0.5">
                    {isEditMode
                      ? 'Modifica los datos mientras la solicitud siga pendiente de aprobación'
                      : 'Asistente paso a paso para autorización y registro legal'}
                  </DialogDescription>
                </div>
              </div>

              {/* Botón Cerrar */}
              <Button
                variant="ghost"
                size="sm"
                onClick={handleRequestClose}
                className="h-8 px-2.5 text-xs text-muted-foreground hover:text-foreground cursor-pointer"
              >
                Cerrar
              </Button>
            </div>
          </DialogHeader>

          {/* Cuerpo del Modal según el paso actual */}
          <div className="p-6 overflow-y-auto flex-1 space-y-4">
            {/* PASO 1: Selección de Empleado */}
            {step === 1 && (
              <div className="space-y-4 animate-in fade-in-50 duration-200">
                <div className="space-y-1">
                  <h3 className="text-sm font-semibold text-foreground">
                    Paso 1: Selecciona el empleado
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    {isGroupMode ? 'Marca a todas las personas a las que se les autorizarán las mismas horas extras.' : 'Elige a la persona a la que se le autorizarán las horas extras.'}
                  </p>
                </div>

                {!isEditMode && (
                  <label
                    htmlFor="group_mode"
                    className="flex items-center gap-2.5 p-3 rounded-xl border bg-muted/10 cursor-pointer select-none"
                  >
                    <input
                      id="group_mode"
                      type="checkbox"
                      checked={isGroupMode}
                      onChange={(e) => {
                        setIsGroupMode(e.target.checked)
                        if (e.target.checked) setIsBatchMode(false)
                      }}
                      className="h-4 w-4 rounded border-input cursor-pointer accent-primary"
                    />
                    <div className="text-xs">
                      <span className="font-medium text-foreground">Varios empleados</span>
                      <p className="text-xs text-muted-foreground">
                        Genera una solicitud por empleado para la misma fecha y horario (ej. todo el equipo de cocina).
                      </p>
                    </div>
                  </label>
                )}

                <EmployeePickerStep
                  employees={employees}
                  selectedEmployeeId={selectedEmpId}
                  selectedEmployeeIds={isGroupMode ? groupEmpIds : undefined}
                  onSelect={(id) => {
                    if (isGroupMode) {
                      setGroupEmpIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
                      return
                    }
                    setSelectedEmpId(id)
                    pushRecentEmployeeId(id)
                  }}
                  searchQuery={searchQuery}
                  onSearchQueryChange={setSearchQuery}
                  header={
                    isGroupMode ? (
                      <div className="space-y-2.5">
                        <div className="flex items-center justify-between gap-2 text-xs">
                          <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                            <Users className="h-3.5 w-3.5 text-primary" />
                            {groupEmpIds.length} {groupEmpIds.length === 1 ? 'seleccionado' : 'seleccionados'}
                          </span>
                          {groupEmpIds.length > 0 && (
                            <button
                              type="button"
                              onClick={() => setGroupEmpIds([])}
                              className="text-muted-foreground hover:text-foreground cursor-pointer"
                            >
                              Limpiar
                            </button>
                          )}
                        </div>
                        {departments.length > 0 && (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-xs text-muted-foreground">Agregar departamento:</span>
                            {departments.map((dept) => (
                              <button
                                key={dept.name}
                                type="button"
                                onClick={() =>
                                  setGroupEmpIds((prev) => Array.from(new Set([...prev, ...dept.ids])))
                                }
                                className="rounded-full border border-primary/30 bg-primary/5 px-2.5 py-1 text-xs font-medium text-primary hover:bg-primary/10 cursor-pointer"
                              >
                                {dept.name} ({dept.ids.length})
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    ) : undefined
                  }
                />
              </div>
            )}

            {/* PASO 2: Selección de Fecha y Horas con Referencia de Horario Regular */}
            {step === 2 && (
              <div className="space-y-4 animate-in fade-in-50 duration-200">
                <div className="space-y-1">
                  <h3 className="text-sm font-semibold text-foreground">
                    Paso 2: Fecha y Horas Autorizadas
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    Define la fecha, el horario y el tipo de recargo a aplicar.
                  </p>
                </div>

                {isGroupMode && (
                  <div className="p-3 rounded-xl border bg-muted/20 space-y-2">
                    <div className="flex items-center gap-2 text-xs font-semibold text-foreground">
                      <Users className="h-4 w-4 text-primary" />
                      {groupEmployees.length} {groupEmployees.length === 1 ? 'empleado' : 'empleados'} en el grupo
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {groupEmployees.map((emp) => (
                        <Badge key={emp.id} variant="outline" className="gap-1 text-xs font-normal">
                          {emp.full_name}
                          <button
                            type="button"
                            aria-label={`Quitar a ${emp.full_name} del grupo`}
                            onClick={() => setGroupEmpIds((prev) => prev.filter((x) => x !== emp.id))}
                            className="rounded-full hover:bg-muted cursor-pointer"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </Badge>
                      ))}
                    </div>
                  </div>
                )}

                {/* Tarjeta de Referencia del Empleado y Horario Regular de la Fecha */}
                {selectedEmp && (
                  <div className="p-3 rounded-xl border bg-muted/20 space-y-2.5">
                    <div className="flex items-center gap-3">
                      <Avatar className="h-8 w-8 ring-1 ring-border shrink-0">
                        <AvatarImage src={selectedEmp.avatar_url ?? undefined} alt={selectedEmp.full_name} />
                        <AvatarFallback className="text-xs font-semibold">
                          {getInitials(selectedEmp.full_name)}
                        </AvatarFallback>
                      </Avatar>
                      <div className="flex flex-col min-w-0 flex-1">
                        <span className="text-xs font-semibold text-foreground">{selectedEmp.full_name}</span>
                        <span className="text-xs text-muted-foreground truncate">{selectedEmp.position || selectedEmp.department || 'Empleado'}</span>
                      </div>
                    </div>

                    {/* Referencia Visual del Horario Regular */}
                    <div className="flex items-center justify-between p-2 rounded-lg bg-card border text-xs">
                      <div className="flex items-center gap-2 text-muted-foreground">
                        <CalendarIcon className="h-3.5 w-3.5 text-primary shrink-0" />
                        <span className="font-medium text-foreground">Horario habitual para esta fecha:</span>
                      </div>
                      <div>
                        {activeDaySchedule ? (
                          activeDaySchedule.is_workday ? (
                            <span className="font-mono font-semibold text-foreground bg-muted px-2 py-0.5 rounded text-xs">
                              {formatTimeHHmm(activeDaySchedule.start_time_1)} - {formatTimeHHmm(activeDaySchedule.end_time_1)}
                              {activeDaySchedule.has_split_shift && ` | ${formatTimeHHmm(activeDaySchedule.start_time_2)} - ${formatTimeHHmm(activeDaySchedule.end_time_2)}`}
                            </span>
                          ) : (
                            <Badge variant="outline" className="text-xs bg-muted/50 text-muted-foreground font-mono">
                              Día Libre / Descanso
                            </Badge>
                          )
                        ) : (
                          <span className="text-muted-foreground text-xs italic">Sin horario asignado</span>
                        )}
                      </div>
                    </div>
                  </div>
                )}

                {/* Toggle "Repetir": genera una solicitud independiente por cada
                    ocurrencia futura del día de semana elegido, en vez de una
                    sola fecha — ej. "Sábado" x 3 = próximos 3 sábados. No
                    aplica en edición: se está editando una única solicitud ya
                    existente, no generando un lote nuevo. */}
                {!isEditMode && !isGroupMode && (
                  <label
                    htmlFor="batch_mode"
                    className="flex items-center gap-2.5 p-3 rounded-xl border bg-muted/10 cursor-pointer select-none"
                  >
                    <input
                      id="batch_mode"
                      type="checkbox"
                      checked={isBatchMode}
                      onChange={(e) => setIsBatchMode(e.target.checked)}
                      className="h-4 w-4 rounded border-input cursor-pointer accent-primary"
                    />
                    <div className="text-xs">
                      <span className="font-medium text-foreground">Repetir en varias fechas</span>
                      <p className="text-xs text-muted-foreground">
                        Genera una solicitud independiente por cada semana, para el mismo día y horario.
                      </p>
                    </div>
                  </label>
                )}

                {isBatchMode ? (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
                    <div className="space-y-1.5">
                      <Label htmlFor="batch_weekday" className="text-xs font-medium">
                        Día de la Semana *
                      </Label>
                      <select
                        id="batch_weekday"
                        value={batchWeekday}
                        onChange={(e) => setBatchWeekday(Number(e.target.value))}
                        className="w-full h-9 rounded-md border border-input bg-transparent px-3 text-xs text-foreground focus:ring-1 focus:ring-ring cursor-pointer"
                      >
                        {WEEKDAY_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>{opt.label}</option>
                        ))}
                      </select>
                    </div>

                    <div className="space-y-1.5">
                      <Label htmlFor="batch_count" className="text-xs font-medium">
                        Cantidad de Repeticiones *
                      </Label>
                      <Input
                        id="batch_count"
                        type="number"
                        min={1}
                        max={26}
                        value={batchCount}
                        onChange={(e) => setBatchCount(Math.max(1, Math.min(26, Number(e.target.value) || 1)))}
                        className="h-9 text-xs"
                      />
                    </div>

                    <div className="sm:col-span-2 space-y-1.5">
                      <Label className="text-xs font-medium">A partir de</Label>
                      <DatePicker
                        id="batch_start_date"
                        name="batch_start_date"
                        value={date}
                        onChange={(val) => setDate(val)}
                        placeholder="Seleccionar fecha de referencia"
                      />
                      {batchDates.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {batchDates.map((d) => (
                            <Badge key={d} variant="outline" className="text-xs font-mono bg-primary/5 border-primary/20 text-primary">
                              {formatLongDate(d)}
                            </Badge>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 items-start">
                    <div className="space-y-1.5">
                      <Label htmlFor="date" className="text-xs font-medium">
                        Fecha Autorizada *
                      </Label>
                      <DatePicker
                        id="date"
                        name="date"
                        value={date}
                        onChange={(val) => setDate(val)}
                        placeholder="Seleccionar fecha"
                      />
                    </div>
                    {overtimeTypeField}
                  </div>
                )}

                {isBatchMode && overtimeTypeField}

                {/* Checkbox: Marcar la fecha como feriado (no existe calendario de feriados en el sistema) */}
                <label
                  htmlFor="is_holiday"
                  className="flex items-center gap-2.5 p-3 rounded-xl border bg-muted/10 cursor-pointer select-none"
                >
                  <input
                    id="is_holiday"
                    type="checkbox"
                    checked={isHoliday}
                    onChange={(e) => {
                      setIsHoliday(e.target.checked)
                      setHolidayTouched(true)
                    }}
                    className="h-4 w-4 rounded border-input cursor-pointer accent-primary"
                  />
                  <div className="text-xs">
                    <span className="font-medium text-foreground">Es día feriado</span>
                    <p className="text-xs text-muted-foreground">
                      {matchedHoliday
                        ? `Detectado automáticamente: ${matchedHoliday.name}.`
                        : 'Marca esta opción si la fecha autorizada corresponde a un feriado nacional o local.'}
                      {' '}Se sugerirá Extraordinaria (100%).
                    </p>
                  </div>
                </label>

                {/* Selectores de Horas usando TimePicker del UI Kit */}
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  <div className="space-y-1.5">
                    <Label className="text-xs font-medium">
                      Hora Desde (Inicio) *
                    </Label>
                    <TimePicker
                      ariaLabel="Hora desde (inicio)"
                      value={startTime}
                      onChange={(t) => setStartTime(t)}
                      className="w-full h-9 text-xs justify-start"
                    />
                  </div>

                  <div className="space-y-1.5">
                    <Label className="text-xs font-medium">
                      Hora Hasta (Fin) *
                    </Label>
                    <TimePicker
                      ariaLabel="Hora hasta (fin)"
                      value={endTime}
                      onChange={(t) => setEndTime(t)}
                      className="w-full h-9 text-xs justify-start"
                    />
                  </div>
                </div>

                {/* Segundo rango horario opcional (doble jornada) */}
                {hasSecondRange ? (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-medium text-muted-foreground">Segundo rango</span>
                      <button
                        type="button"
                        onClick={() => setHasSecondRange(false)}
                        className="text-xs text-destructive hover:underline cursor-pointer"
                      >
                        Quitar segundo rango
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                      <div className="space-y-1.5">
                        <Label className="text-xs font-medium">Hora Desde (Inicio) *</Label>
                        <TimePicker
                          ariaLabel="Segundo rango: hora desde"
                          value={startTime2}
                          onChange={(t) => setStartTime2(t)}
                          className="w-full h-9 text-xs justify-start"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label className="text-xs font-medium">Hora Hasta (Fin) *</Label>
                        <TimePicker
                          ariaLabel="Segundo rango: hora hasta"
                          value={endTime2}
                          onChange={(t) => setEndTime2(t)}
                          className="w-full h-9 text-xs justify-start"
                        />
                      </div>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setHasSecondRange(true)}
                    className="text-xs font-medium text-primary hover:underline cursor-pointer"
                  >
                    + Agregar segundo rango de horas
                  </button>
                )}

                {isGroupMode && groupConflicts.length > 0 && (
                  <div className="space-y-2 p-3 rounded-xl bg-destructive/10 border border-destructive/20 text-destructive text-xs animate-in fade-in-50">
                    <div className="flex items-start gap-2.5">
                      <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                      <span className="font-bold">
                        {groupConflicts.length} {groupConflicts.length === 1 ? 'empleado tiene' : 'empleados tienen'} el horario solapado:
                      </span>
                    </div>
                    <ul className="space-y-1.5 pl-6">
                      {groupConflicts.map(({ emp, message }) => (
                        <li key={emp.id} className="flex items-center justify-between gap-2">
                          <span>
                            <strong>{emp.full_name}</strong> {message}
                          </span>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="h-7 shrink-0 border-destructive/30 text-destructive hover:bg-destructive/10 cursor-pointer"
                            onClick={() => setGroupEmpIds((prev) => prev.filter((x) => x !== emp.id))}
                          >
                            Quitar del grupo
                          </Button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {/* Alerta si hay Solapamiento con la Jornada Regular */}
                {scheduleOverlapWarning ? (
                  <div className="flex items-start gap-2.5 p-3 rounded-xl bg-destructive/10 border border-destructive/20 text-destructive text-xs animate-in fade-in-50">
                    <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                    <div>
                      <span className="font-bold">Conflicto de Horario detectado:</span>
                      <p className="mt-0.5 leading-relaxed">{scheduleOverlapWarning}</p>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center justify-between p-3.5 rounded-xl border bg-primary/5 border-primary/20">
                    <div className="flex items-center gap-2 text-xs font-semibold text-primary">
                      <Clock className="h-4 w-4" />
                      <span>Total Horas Extras Calculadas:</span>
                    </div>
                    <span className="text-sm font-bold font-mono text-primary">
                      {calculatedHours} horas
                    </span>
                  </div>
                )}
              </div>
            )}

            {/* PASO 3: Motivo & Justificación */}
            {step === 3 && (
              <div className="space-y-4 animate-in fade-in-50 duration-200">
                <div className="space-y-1">
                  <h3 className="text-sm font-semibold text-foreground">
                    Paso 3: Motivo y Justificación de la Actividad
                  </h3>
                  <p className="text-xs text-muted-foreground">
                    Describe las labores o motivos que justifiquen el tiempo extraordinario.
                  </p>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="reason" className="text-xs font-medium">
                    Motivo de las Horas Extras *
                  </Label>
                  <textarea
                    id="reason"
                    rows={4}
                    value={reason}
                    onChange={(e) => setReason(e.target.value)}
                    placeholder="Ej. Apoyo en cierre contable y arqueo de fin de mes, atención por inventario general de bodega..."
                    className="w-full rounded-md border border-input bg-transparent p-3 text-xs text-foreground focus:ring-1 focus:ring-ring resize-none leading-relaxed"
                    required
                  />
                </div>

                {/* Resumen Final de la Solicitud */}
                <div className="rounded-xl border bg-card p-4 space-y-2.5 text-xs">
                  <h4 className="font-bold text-foreground flex items-center gap-1.5 border-b pb-2">
                    <FileText className="h-3.5 w-3.5 text-primary" />
                    {isBatchMode
                      ? `Resumen de la Autorización (${batchDates.length} solicitudes)`
                      : isGroupMode
                        ? `Resumen de la Autorización (${groupEmployees.length} solicitudes)`
                        : 'Resumen de la Autorización'}
                  </h4>
                  <div className="grid grid-cols-2 gap-2 text-muted-foreground">
                    {isGroupMode ? (
                      <div className="col-span-2">
                        <span>Empleados:</span>
                        <div className="flex flex-wrap gap-1.5 mt-1">
                          {groupEmployees.map((emp) => (
                            <Badge key={emp.id} variant="outline" className="text-xs bg-primary/5 border-primary/20 text-primary">
                              {emp.full_name}
                            </Badge>
                          ))}
                        </div>
                      </div>
                    ) : (
                      <div>Empleado: <span className="font-medium text-foreground">{selectedEmp?.full_name}</span></div>
                    )}
                    {!isBatchMode && (
                      <div>Fecha Autorizada: <span className="font-medium text-foreground">{formatLongDate(date)}</span></div>
                    )}
                    <div>Jornada Extra: <span className="font-medium font-mono text-foreground">{startTime} a {endTime}{hasSecondRange ? ` y ${startTime2} a ${endTime2}` : ''}</span></div>
                    <div>Duración por fecha: <span className="font-medium font-mono text-primary">{calculatedHours} horas</span></div>
                    <div className="col-span-2">
                      Recargo:{' '}
                      <span className="font-medium text-foreground">
                        {isGroupMode && !overtimeTypeTouched
                          ? (() => {
                              const n100 = groupEmployees.filter((e) => groupOvertimeTypeFor(e.id) === 'extraordinaria_100').length
                              const n50 = groupEmployees.length - n100
                              return [n50 > 0 && `${n50} al 50% (Suplementaria)`, n100 > 0 && `${n100} al 100% (Extraordinaria)`].filter(Boolean).join(' · ')
                            })()
                          : overtimeType === 'suplementaria_50'
                            ? '50% (Suplementaria)'
                            : '100% (Extraordinaria)'}
                      </span>
                    </div>
                    {isBatchMode && (
                      <div className="col-span-2">
                        <span>Fechas:</span>
                        <div className="flex flex-wrap gap-1.5 mt-1">
                          {batchDates.map((d) => (
                            <Badge key={d} variant="outline" className="text-xs font-mono bg-primary/5 border-primary/20 text-primary">
                              {formatLongDate(d)}
                            </Badge>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* PASO 4 (modo lote): Resultado de las N Solicitudes Generadas */}
            {step === 4 && isBatchMode && createdBatch.length > 0 && (
              <div className="space-y-5 animate-in fade-in-50 duration-200">
                {(() => {
                  const successCount = createdBatch.filter((b) => b.success).length
                  const allSucceeded = successCount === createdBatch.length
                  return (
                    <div
                      className={cn(
                        "flex items-center gap-3 p-3.5 rounded-xl border text-xs",
                        allSucceeded
                          ? "bg-emerald-500/10 border-emerald-500/20 text-emerald-700 dark:text-emerald-400"
                          : "bg-amber-500/10 border-amber-500/20 text-amber-700 dark:text-amber-400"
                      )}
                    >
                      {allSucceeded ? (
                        <CheckCircle2 className="h-5 w-5 shrink-0" />
                      ) : (
                        <AlertTriangle className="h-5 w-5 shrink-0" />
                      )}
                      <div>
                        <span className="font-bold">
                          {successCount} de {createdBatch.length} solicitudes generadas
                        </span>
                        <p className="mt-0.5 opacity-90">
                          {allSucceeded
                            ? 'Todas se registraron como Pendiente de Aprobación.'
                            : 'Revisa las fechas que fallaron abajo; el resto ya quedó registrado.'}
                        </p>
                      </div>
                    </div>
                  )
                })()}

                <div className="rounded-xl border bg-card divide-y">
                  {createdBatch.map((entry) => (
                    <div key={entry.date} className="flex items-center justify-between p-3 text-xs">
                      <div className="flex items-center gap-2.5">
                        {entry.success ? (
                          <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        ) : (
                          <AlertTriangle className="h-4 w-4 text-destructive shrink-0" />
                        )}
                        <span className="font-medium text-foreground">{formatLongDate(entry.date)}</span>
                      </div>
                      {!entry.success && (
                        <span className="text-destructive text-xs">{entry.error}</span>
                      )}
                    </div>
                  ))}
                </div>

                <div className="rounded-xl border bg-muted/20 p-3 text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">Empleado:</span> {selectedEmp?.full_name} ·{' '}
                  <span className="font-medium text-foreground">Horario:</span> {startTime} a {endTime}{hasSecondRange ? ` y ${startTime2} a ${endTime2}` : ''} ({calculatedHours} horas c/u)
                </div>
              </div>
            )}

            {/* PASO 4 (modo grupo): Resultado de las solicitudes por empleado */}
            {step === 4 && isGroupMode && createdGroup.length > 0 && (
              <div className="space-y-5 animate-in fade-in-50 duration-200">
                {(() => {
                  const successCount = createdGroup.filter((g) => g.success).length
                  const allSucceeded = successCount === createdGroup.length
                  return (
                    <div
                      className={cn(
                        'flex items-center gap-3 p-3.5 rounded-xl border text-xs',
                        allSucceeded
                          ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-700 dark:text-emerald-400'
                          : 'bg-amber-500/10 border-amber-500/20 text-amber-700 dark:text-amber-400'
                      )}
                    >
                      {allSucceeded ? <CheckCircle2 className="h-5 w-5 shrink-0" /> : <AlertTriangle className="h-5 w-5 shrink-0" />}
                      <div>
                        <span className="font-bold">
                          {successCount} de {createdGroup.length} solicitudes generadas
                        </span>
                        <p className="mt-0.5 opacity-90">
                          {allSucceeded
                            ? 'Todas se registraron como Pendiente de Aprobación. Puedes imprimir cada documento desde el listado de solicitudes.'
                            : 'Revisa los empleados que fallaron abajo; el resto ya quedó registrado.'}
                        </p>
                      </div>
                    </div>
                  )
                })()}

                <div className="rounded-xl border bg-card divide-y">
                  {createdGroup.map((entry) => (
                    <div key={entry.employeeId} className="flex items-center justify-between gap-3 p-3 text-xs">
                      <div className="flex items-center gap-2.5">
                        {entry.success ? (
                          <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0" />
                        ) : (
                          <AlertTriangle className="h-4 w-4 text-destructive shrink-0" />
                        )}
                        <span className="font-medium text-foreground">{entry.name}</span>
                      </div>
                      {!entry.success && <span className="text-destructive text-xs text-right">{entry.error}</span>}
                    </div>
                  ))}
                </div>

                <div className="rounded-xl border bg-muted/20 p-3 text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">Fecha:</span> {formatLongDate(date)} ·{' '}
                  <span className="font-medium text-foreground">Horario:</span> {startTime} a {endTime}{hasSecondRange ? ` y ${startTime2} a ${endTime2}` : ''} ({calculatedHours} horas c/u)
                </div>
              </div>
            )}

            {/* PASO 4 (individual): Solicitud Generada e Impresión */}
            {step === 4 && !isBatchMode && createdRequest && (
              <div className="space-y-5 animate-in fade-in-50 duration-200">
                <div className="flex items-center gap-3 p-3.5 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-700 dark:text-emerald-400">
                  <CheckCircle2 className="h-5 w-5 shrink-0" />
                  <div className="text-xs">
                    <span className="font-bold">¡Solicitud generada con éxito!</span>
                    <p className="mt-0.5 opacity-90">
                      Se registró en el listado de solicitudes como <strong>Pendiente de Aprobación</strong>.
                    </p>
                  </div>
                </div>

                {/* Formato Imprimible de Solicitud de Horas Extras */}
                <div className="p-6 rounded-xl border bg-card shadow-sm space-y-4 print:border-none print:p-0">
                  <div className="flex items-center justify-between border-b pb-3">
                    <div>
                      <h3 className="font-bold text-sm text-foreground uppercase tracking-wide">
                        {organizationName}
                      </h3>
                      <p className="text-xs text-muted-foreground">
                        Autorización de Horas Extras
                      </p>
                    </div>
                    <div className="text-right text-xs font-mono text-muted-foreground">
                      Emisión: {new Date().toLocaleDateString('es-EC')}
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3 text-xs">
                    <div>
                      <span className="text-muted-foreground text-xs block">Empleado:</span>
                      <span className="font-semibold text-foreground">{selectedEmp?.full_name}</span>
                    </div>
                    <div>
                      <span className="text-muted-foreground text-xs block">Cédula:</span>
                      <span className="font-mono text-foreground">{selectedEmp?.national_id || '—'}</span>
                    </div>
                    <div>
                      <span className="text-muted-foreground text-xs block">Cargo / Depto:</span>
                      <span className="text-foreground">{selectedEmp?.position || selectedEmp?.department || '—'}</span>
                    </div>
                    <div>
                      <span className="text-muted-foreground text-xs block">Fecha Autorizada:</span>
                      <span className="font-medium text-foreground">{formatLongDate(date)}</span>
                    </div>
                    <div className="col-span-2">
                      <span className="text-muted-foreground text-xs block">Horario Autorizado:</span>
                      <span className="font-mono text-foreground font-semibold">
                        {startTime} a {endTime}{hasSecondRange ? ` y ${startTime2} a ${endTime2}` : ''} ({calculatedHours} horas)
                      </span>
                    </div>
                  </div>

                  <div className="border-t pt-2 text-xs">
                    <span className="text-muted-foreground text-xs block mb-1">Motivo / Justificación:</span>
                    <p className="text-foreground italic bg-muted/30 p-2.5 rounded-lg border leading-relaxed">
                      "{reason}"
                    </p>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Footer limpio con botones alineados a los extremos */}
          <div className="p-4 border-t bg-muted/10 flex items-center justify-between gap-3 shrink-0">
            {/* Botón Izquierdo: Anterior o Cancelar */}
            <div>
              {step > 1 && step < 4 && !(isEditMode && step === 2) ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={() => setStep((s) => (s - 1) as any)}
                  disabled={loading}
                  className="gap-1.5 cursor-pointer"
                >
                  <ChevronLeft className="h-4 w-4" />
                  Anterior
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={handleRequestClose}
                  className="cursor-pointer text-muted-foreground hover:text-foreground"
                >
                  {step === 4 ? 'Cerrar' : 'Cancelar'}
                </Button>
              )}
            </div>

            {/* Botón Derecho: Siguiente / Guardar / Imprimir */}
            <div className="flex items-center gap-2">
              {step === 1 && (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => setStep(2)}
                  disabled={isGroupMode ? groupEmpIds.length === 0 : !selectedEmpId}
                  className="gap-1.5 cursor-pointer font-medium"
                >
                  Siguiente: Horario
                  <ChevronRight className="h-4 w-4" />
                </Button>
              )}

              {step === 2 && (
                <Button
                  type="button"
                  size="sm"
                  onClick={() => setStep(3)}
                  disabled={
                    !date ||
                    !startTime ||
                    !endTime ||
                    (hasSecondRange && (!startTime2 || !endTime2)) ||
                    calculatedHours <= 0 ||
                    Boolean(scheduleOverlapWarning) ||
                    (isGroupMode && groupConflicts.length > 0) ||
                    (isBatchMode && batchDates.length === 0)
                  }
                  className="gap-1.5 cursor-pointer font-medium"
                >
                  Siguiente: Motivo
                  <ChevronRight className="h-4 w-4" />
                </Button>
              )}

              {step === 3 && (
                <Button
                  type="button"
                  size="sm"
                  onClick={handleCreateRequest}
                  disabled={loading || !reason.trim()}
                  className="gap-1.5 cursor-pointer font-semibold"
                >
                  {loading ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      {isEditMode ? 'Guardando...' : isBatchMode ? `Generando ${batchProgress}/${batchDates.length}...` : isGroupMode ? `Generando ${batchProgress}/${groupEmployees.length}...` : 'Generando...'}
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="h-4 w-4" />
                      {isEditMode ? 'Guardar Cambios' : isBatchMode ? `Generar ${batchDates.length} Solicitudes` : isGroupMode ? `Generar ${groupEmployees.length} Solicitudes` : 'Generar Solicitud'}
                    </>
                  )}
                </Button>
              )}

              {step === 4 && !isBatchMode && !isGroupMode && (
                <Button
                  type="button"
                  size="sm"
                  onClick={handlePrintDocument}
                  className="gap-2 cursor-pointer font-semibold"
                >
                  <Printer className="h-4 w-4" />
                  Imprimir Solicitud
                </Button>
              )}
            </div>
          </div>
      </div>

      {/* Modal de Confirmación para Evitar Cierre Accidental (sub-modal independiente, mantiene su propio Dialog) */}
      <Dialog open={showConfirmClose} onOpenChange={setShowConfirmClose}>
        <DialogContent className="sm:max-w-md p-6">
          <DialogHeader>
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/20">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div>
                <DialogTitle className="text-base font-bold text-foreground">
                  ¿Descartar cambios de la solicitud?
                </DialogTitle>
                <DialogDescription className="text-xs text-muted-foreground mt-1">
                  Tienes datos ingresados en el asistente de horas extras. Si sales ahora, se perderá la información no guardada.
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>

          <DialogFooter className="gap-2 mt-4">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => setShowConfirmClose(false)}
              className="cursor-pointer"
            >
              Continuar editando
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={forceClose}
              className="cursor-pointer border-rose-200 dark:border-rose-900/50 bg-rose-50/50 dark:bg-rose-950/20 text-rose-700 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-900/40 hover:text-rose-800 dark:hover:text-rose-300 hover:border-rose-300"
            >
              Descartar y salir
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
