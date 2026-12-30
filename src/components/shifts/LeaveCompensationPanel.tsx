'use client'

import { useEffect, useState, useTransition } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DatePicker } from '@/components/ui/date-picker'
import { TimePicker } from '@/components/ui/time-picker'
import { Label } from '@/components/ui/label'
import { toast } from '@/components/ui/toast'
import { createClient } from '@/lib/supabase/client'
import { registerQrLeaveAction } from '@/lib/shifts/leave-compensation'
import { LeaveRecoveryMethod, ShiftRequest } from '@/types/employee'

const OPTIONS: { value: LeaveRecoveryMethod; label: string }[] = [
  { value: 'cargo_vacaciones', label: 'Cargo a vacaciones' },
  { value: 'descuento_dia', label: 'Descuento en rol de pagos' },
  { value: 'recuperacion_dias', label: 'Recuperación (fechas tras aprobar)' },
  { value: 'reemplazo_personal', label: 'Reemplazo de un compañero' },
  { value: 'sin_descuento', label: 'Autorizado sin descuento' },
]

const SELECT_CLASS = 'h-9 w-full rounded-md border border-input bg-card px-2 text-xs cursor-pointer'

const nextDay = (iso: string) => new Date(Date.parse(`${iso}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10)

export function LeaveCompensationPanel({
  request,
  onSaved,
}: {
  request: ShiftRequest
  onSaved: (updated: ShiftRequest) => void
}) {
  const [unit, setUnit] = useState<'dias' | 'horas'>(request.metadata?.leave_unit === 'horas' ? 'horas' : 'dias')
  const [startDate, setStartDate] = useState(request.date)
  const [returnDate, setReturnDate] = useState<string>(request.metadata?.end_date || nextDay(request.date))
  const [startTime, setStartTime] = useState<string>(request.metadata?.start_time || '')
  const [endTime, setEndTime] = useState<string>(request.metadata?.end_time || '')
  const incomplete = unit === 'dias' ? !startDate || returnDate <= startDate : !startDate || !startTime || !endTime
  const [method, setMethod] = useState<LeaveRecoveryMethod | ''>(request.metadata?.recovery_method ?? '')
  const [replacementId, setReplacementId] = useState<string>(request.metadata?.replacement_employee_id ?? '')
  const [useAdvance, setUseAdvance] = useState(Boolean(request.metadata?.is_advance))
  const [colleagues, setColleagues] = useState<{ id: string; full_name: string }[]>([])
  const [pending, startTransition] = useTransition()

  useEffect(() => {
    if (method !== 'reemplazo_personal') return
    let active = true
    createClient()
      .from('employees')
      .select('id, full_name')
      .eq('organization_id', request.organization_id)
      .in('status', ['activo', 'prueba'])
      .neq('id', request.employee_id)
      .order('full_name')
      .then(({ data }) => {
        if (active) setColleagues(data ?? [])
      })
    return () => {
      active = false
    }
  }, [method, request.organization_id, request.employee_id])

  function save() {
    if (!method) return
    startTransition(async () => {
      const res = await registerQrLeaveAction({
        requestId: request.id,
        unit,
        startDate,
        returnDate,
        startTime,
        endTime,
        method,
        replacementEmployeeId: replacementId || undefined,
        useAdvance,
      })
      if (res.success) {
        toast.success('Permiso registrado. Ya puedes aprobarlo.')
        onSaved(res.data)
      } else {
        toast.error(res.error)
      }
    })
  }

  return (
    <div className="space-y-2 rounded-lg border p-3">
      <p className="text-xs font-semibold">Registrar el permiso según el motivo declarado</p>
      <div className="grid grid-cols-2 gap-2">
        <label className="space-y-1 text-xs">
          <span className="text-muted-foreground">Duración</span>
          <select className={SELECT_CLASS} value={unit} onChange={(e) => setUnit(e.target.value as 'dias' | 'horas')}>
            <option value="dias">Por días</option>
            <option value="horas">Por horas</option>
          </select>
        </label>
        <div className="space-y-1 text-xs">
          <span className="text-muted-foreground">{unit === 'dias' ? 'Primer día' : 'Fecha'}</span>
          <DatePicker name="leaveStart" value={startDate} onChange={setStartDate} />
        </div>
        {unit === 'dias' ? (
          <div className="space-y-1 text-xs">
            <span className="text-muted-foreground">Día en que regresa</span>
            <DatePicker
              name="leaveReturn"
              value={returnDate}
              minDate={startDate ? nextDay(startDate) : undefined}
              onChange={setReturnDate}
            />
          </div>
        ) : (
          <>
            <div className="space-y-1 text-xs">
              <span className="text-muted-foreground block">Desde</span>
              <TimePicker ariaLabel="Desde" className="w-full h-9" value={startTime} onChange={setStartTime} />
            </div>
            <div className="space-y-1 text-xs">
              <span className="text-muted-foreground block">Hasta</span>
              <TimePicker ariaLabel="Hasta" className="w-full h-9" value={endTime} onChange={setEndTime} />
            </div>
          </>
        )}
      </div>
      <Label htmlFor="compensation" className="text-xs">
        Cómo se compensa
      </Label>
      <select
        id="compensation"
        className={SELECT_CLASS}
        value={method}
        onChange={(e) => setMethod(e.target.value as LeaveRecoveryMethod | '')}
      >
        <option value="">Elige una opción</option>
        {OPTIONS.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      {method === 'reemplazo_personal' && (
        <select
          aria-label="Compañero que reemplaza"
          className={SELECT_CLASS}
          value={replacementId}
          onChange={(e) => setReplacementId(e.target.value)}
        >
          <option value="">Elige al compañero</option>
          {colleagues.map((c) => (
            <option key={c.id} value={c.id}>
              {c.full_name}
            </option>
          ))}
        </select>
      )}
      {method === 'cargo_vacaciones' && (
        <label className="flex items-center gap-2 text-xs cursor-pointer">
          <input type="checkbox" checked={useAdvance} onChange={(e) => setUseAdvance(e.target.checked)} />
          Adelantar días del período vigente si no hay saldo
        </label>
      )}
      <Button
        type="button"
        size="sm"
        onClick={save}
        disabled={pending || incomplete || !method || (method === 'reemplazo_personal' && !replacementId)}
      >
        {pending && <Loader2 className="h-4 w-4 mr-1.5 animate-spin" />}
        Guardar permiso
      </Button>
    </div>
  )
}
