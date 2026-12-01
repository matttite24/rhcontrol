import type { SupabaseClient } from '@supabase/supabase-js'
import type { ShiftRequest } from '@/types/employee'

/**
 * Solicitudes de turnos (Novedades) que entran a un corte de rol.
 *
 * Una solicitud lleva su `date` (cuándo ocurrió, p. ej. las horas extras
 * trabajadas el 31/10 y respaldadas por el biométrico) y, opcionalmente,
 * `metadata.settlement_month` ('YYYY-MM'): el mes de rol en el que se paga.
 * Reglas:
 *
 *  1. Sin `settlement_month`: entra al corte que contiene su `date`.
 *  2. Con `settlement_month`: entra SOLO al corte cuyo mes (el de `endDate`)
 *     coincide, sin importar su `date`. Así no se cruza con el rol del mes
 *     de la fecha real, que ya pudo haberse pagado.
 */
export function cutMonthKey(endDate: string): string {
  return endDate.slice(0, 7)
}

export function shiftBelongsToCut(
  shift: Pick<ShiftRequest, 'date' | 'metadata'>,
  startDate: string,
  endDate: string
): boolean {
  const settlement = shift.metadata?.settlement_month as string | undefined
  if (settlement) return settlement === cutMonthKey(endDate)
  return shift.date >= startDate && shift.date <= endDate
}

export async function fetchCutShifts(
  supabase: SupabaseClient,
  organizationId: string,
  startDate: string,
  endDate: string
): Promise<ShiftRequest[]> {
  const month = cutMonthKey(endDate)
  const { data } = await supabase
    .from('shift_requests')
    .select('*')
    .eq('organization_id', organizationId)
    .or(`and(date.gte.${startDate},date.lte.${endDate}),metadata->>settlement_month.eq.${month}`)
    .order('created_at', { ascending: true })

  return ((data || []) as ShiftRequest[]).filter((s) => shiftBelongsToCut(s, startDate, endDate))
}
