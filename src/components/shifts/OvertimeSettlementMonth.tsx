'use client'

import { useState } from 'react'
import { toast } from '@/components/ui/toast'
import { CalendarClock } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { MonthPicker } from '@/components/ui/month-picker'
import { setOvertimeSettlementMonthAction } from '@/lib/shifts/actions'
import type { ShiftRequest } from '@/types/employee'

const MONTHS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre']

export function formatSettlementMonth(ym: string): string {
  const [y, m] = ym.split('-').map(Number)
  return `${MONTHS[m - 1]} ${y}`
}

/** Mes siguiente (YYYY-MM) al de una fecha ISO. */
function nextMonthOf(iso: string): string {
  const [y, m] = iso.split('-').map(Number)
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`
}

/**
 * Mes de liquidación de una solicitud de horas extras: en qué rol se paga,
 * aunque se haya trabajado en otro mes. No altera el documento ni la fecha.
 */
export function OvertimeSettlementMonth({
  request,
  onChanged,
}: {
  request: ShiftRequest
  onChanged?: (updated: ShiftRequest) => void
}) {
  const workedMonth = request.date.slice(0, 7)
  const current = (request.metadata?.settlement_month as string | undefined) || null
  const [value, setValue] = useState<string>(current || nextMonthOf(request.date))
  const [saving, setSaving] = useState(false)

  const save = async (month: string | null) => {
    setSaving(true)
    const res = await setOvertimeSettlementMonthAction(request.id, month)
    setSaving(false)
    if (!res.success || !res.data) {
      toast.error(res.error || 'No se pudo asignar el mes de liquidación.')
      return
    }
    toast.success(month ? `Se pagará en el rol de ${formatSettlementMonth(month)}.` : 'Se pagará en el mes trabajado.')
    onChanged?.(res.data)
  }

  return (
    <div className="col-span-2 pt-1 text-xs">
      <span className="text-muted-foreground block mb-1">Mes de liquidación (rol donde se paga):</span>
      <div className="p-2.5 rounded-lg bg-sky-500/10 border border-sky-500/30 flex flex-wrap items-center gap-2">
        <CalendarClock className="h-3.5 w-3.5 text-sky-600 dark:text-sky-400 shrink-0" />
        <span className="font-medium text-foreground">
          {current ? formatSettlementMonth(current) : `${formatSettlementMonth(workedMonth)} (mes trabajado)`}
        </span>
        <div className="ml-auto flex items-center gap-2">
          <MonthPicker
            value={value}
            onChange={setValue}
            minMonth={workedMonth}
            disabled={saving}
          />
          <Button
            type="button"
            size="sm"
            variant="secondary"
            className="h-8"
            disabled={saving || !value || value === current}
            onClick={() => save(value)}
          >
            Asignar
          </Button>
          {current && (
            <Button type="button" size="sm" variant="ghost" className="h-8" disabled={saving} onClick={() => save(null)}>
              Quitar
            </Button>
          )}
        </div>
      </div>
    </div>
  )
}
