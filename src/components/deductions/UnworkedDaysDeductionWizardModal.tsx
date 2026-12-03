'use client'

import React, { useState, useMemo, useEffect } from 'react'
import { useRouter } from 'next/navigation'
import { Employee, Deduction } from '@/types/employee'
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
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { toast } from '@/components/ui/toast'
import {
  CalendarX,
  CheckCircle2,
  ChevronRight,
  ChevronLeft,
  Loader2,
  Search,
  AlertTriangle,
  Info,
} from 'lucide-react'
import { createUnworkedDaysDeductionAction } from '@/lib/deductions/actions'
import { getDeductionCode } from '@/lib/deductions/sequence'
import { createClient } from '@/lib/supabase/client'
import { cn } from '@/lib/utils'
import { getEcuadorTodayIso } from '@/lib/utils/ecuador-time'
import { roundMoney } from '@/lib/utils/money'

interface UnworkedDaysDeductionWizardModalProps {
  organizationId: string
  organizationName?: string
  employees: Employee[]
  onOpenChange: (open: boolean) => void
  onSuccess?: () => void
  onRegisterRequestClose?: (fn: () => void) => void
}

function getInitials(name: string) {
  return name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((n) => n[0])
    .join('')
    .toUpperCase()
}

export function UnworkedDaysDeductionWizardModal({
  organizationId,
  employees,
  onOpenChange,
  onSuccess,
  onRegisterRequestClose,
}: UnworkedDaysDeductionWizardModalProps) {
  const router = useRouter()
  const supabase = useMemo(() => createClient(), [])

  // Pasos: 1: Empleado, 2: Días/Valor/Motivo, 3: Confirmación
  const [step, setStep] = useState<1 | 2 | 3>(1)
  const [searchEmp, setSearchEmp] = useState('')
  const [selectedEmp, setSelectedEmp] = useState<Employee | null>(null)

  const today = getEcuadorTodayIso()

  const [date, setDate] = useState<string>(today)
  const [unit, setUnit] = useState<'dias' | 'horas'>('dias')
  const [days, setDays] = useState<string>('')
  const [dailyValue, setDailyValue] = useState<string>('')
  const [dailyEdited, setDailyEdited] = useState(false)
  const [baseSalary, setBaseSalary] = useState<number | null>(null)
  const [reason, setReason] = useState<string>('')

  const [submitting, setSubmitting] = useState(false)
  const [createdDeduction, setCreatedDeduction] = useState<Deduction | null>(null)
  const [showConfirmClose, setShowConfirmClose] = useState(false)

  const filteredEmployees = useMemo(() => {
    const term = searchEmp.toLowerCase().trim()
    return employees.filter((emp) => {
      if (!term) return true
      return (
        emp.full_name.toLowerCase().includes(term) ||
        (emp.national_id && emp.national_id.includes(term)) ||
        (emp.department && emp.department.toLowerCase().includes(term)) ||
        (emp.position && emp.position.toLowerCase().includes(term))
      )
    })
  }, [employees, searchEmp])

  const parsedDays = Math.max(0, parseFloat(days) || 0)
  const parsedDaily = Math.max(0, parseFloat(dailyValue) || 0)
  const isHours = unit === 'horas'
  const unitLabel = isHours ? 'horas' : 'días'
  // Valor sugerido: sueldo ÷ 30 por día, o ÷ 240 (30 días × 8 h) por hora.
  const suggestedUnitValue = baseSalary ? baseSalary / (isHours ? 240 : 30) : null
  const calculatedAmount = roundMoney(parsedDays * parsedDaily)
  // Valor manual: reemplaza el cálculo para cuadrar con el sistema contable.
  const [manualTotal, setManualTotal] = useState<string>('')
  const parsedManual = manualTotal.trim() === '' ? null : Math.max(0, parseFloat(manualTotal) || 0)
  const totalAmount = parsedManual !== null ? roundMoney(parsedManual) : calculatedAmount

  // Al elegir empleado, sugerir el valor diario = sueldo base / 30 (editable).
  useEffect(() => {
    if (!selectedEmp) {
      setBaseSalary(null)
      return
    }
    const empId = selectedEmp.id
    let isMounted = true
    async function loadSalary() {
      const { data } = await supabase
        .from('employee_salaries')
        .select('amount')
        .eq('employee_id', empId)
        .eq('salary_type', 'Sueldo')
        .maybeSingle()
      if (!isMounted) return
      const salary = data?.amount ? Number(data.amount) : null
      setBaseSalary(salary)
    }
    loadSalary()
    return () => {
      isMounted = false
    }
  }, [selectedEmp, supabase])

  // Mantener el valor sugerido mientras el usuario no lo haya editado.
  useEffect(() => {
    if (suggestedUnitValue && !dailyEdited) setDailyValue(suggestedUnitValue.toFixed(2))
  }, [suggestedUnitValue, dailyEdited])

  function resetState() {
    setStep(1)
    setSelectedEmp(null)
    setSearchEmp('')
    setDate(today)
    setUnit('dias')
    setDays('')
    setDailyValue('')
    setDailyEdited(false)
    setBaseSalary(null)
    setReason('')
    setManualTotal('')
    setCreatedDeduction(null)
  }

  function handleRequestClose() {
    if (step === 3 || (!selectedEmp && parsedDays <= 0 && !reason.trim() && step === 1)) {
      resetState()
      onOpenChange(false)
    } else {
      setShowConfirmClose(true)
    }
  }

  function forceClose() {
    setShowConfirmClose(false)
    resetState()
    onOpenChange(false)
  }

  useEffect(() => {
    onRegisterRequestClose?.(handleRequestClose)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedEmp, parsedDays, reason, step])

  async function handleCreate() {
    if (!selectedEmp) return toast.error('Selecciona un empleado.')
    if (parsedDays <= 0) return toast.error(`Ingresa las ${unitLabel} no laboradas.`)
    if (parsedDaily <= 0) return toast.error(`Ingresa un valor por ${isHours ? 'hora' : 'día'} válido.`)
    if (!reason.trim()) return toast.error('Indica el motivo.')

    setSubmitting(true)
    try {
      const [y, m] = date.split('-').map(Number)
      const res = await createUnworkedDaysDeductionAction({
        organizationId: organizationId || selectedEmp.organization_id,
        employeeId: selectedEmp.id,
        date,
        unit,
        quantity: parsedDays,
        unitValue: parsedDaily,
        manualAmount: parsedManual !== null ? totalAmount : undefined,
        reason: reason.trim(),
        periodMonth: m,
        periodYear: y,
      })
      if (!res.success || !res.data) {
        throw new Error(res.error || 'No se pudo registrar el descuento.')
      }
      setCreatedDeduction(res.data)
      setStep(3)
      toast.success('Descuento por tiempo no laborado registrado.')
      onSuccess?.()
      router.refresh()
    } catch (err: any) {
      console.error('Error creando descuento por días no laborados:', err)
      toast.error(err.message || 'Error al procesar el descuento.')
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <>
      <div
        className={cn(
          'flex flex-col flex-1 min-h-0 transition-[filter] duration-200 ease-out motion-reduce:transition-none',
          showConfirmClose && 'blur-[6px] pointer-events-none'
        )}
      >
        <DialogHeader className="p-5 pb-4 bg-violet-500/10 border-b border-violet-500/20 text-left shrink-0 pr-12">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="p-2 rounded-xl bg-violet-500/15 border border-violet-500/30 text-violet-600 dark:text-violet-400 shrink-0">
              <CalendarX className="h-4 w-4" />
            </div>
            <div className="min-w-0">
              <DialogTitle className="text-base font-bold text-foreground truncate">
                Descuento por Tiempo No Laborado
              </DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground mt-0.5 truncate">
                Días u horas × valor, no requiere aprobación
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {step === 1 && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <Label className="text-xs font-semibold text-foreground">1. Seleccionar Empleado</Label>
                <span className="text-[11px] text-muted-foreground">
                  {employees.length} empleados disponibles
                </span>
              </div>
              <div className="relative">
                <Search className="absolute left-3 top-2.5 h-4 w-4 text-muted-foreground" />
                <Input
                  placeholder="Buscar por nombre, cédula, cargo o departamento..."
                  value={searchEmp}
                  onChange={(e) => setSearchEmp(e.target.value)}
                  className="pl-9 h-9 text-xs"
                />
              </div>
              <div className="border rounded-xl divide-y max-h-[280px] overflow-y-auto bg-card/40">
                {filteredEmployees.length === 0 ? (
                  <div className="p-6 text-center text-xs text-muted-foreground">
                    No se encontraron empleados con esa búsqueda.
                  </div>
                ) : (
                  filteredEmployees.map((emp) => {
                    const isSelected = selectedEmp?.id === emp.id
                    return (
                      <button
                        key={emp.id}
                        type="button"
                        onClick={() => {
                          setSelectedEmp(emp)
                          setDailyEdited(false)
                        }}
                        className={cn(
                          'w-full text-left p-3 flex items-center justify-between transition-colors cursor-pointer text-xs',
                          isSelected
                            ? 'bg-violet-500/10 border-l-4 border-l-violet-500 dark:bg-violet-950/30'
                            : 'hover:bg-muted/50'
                        )}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <Avatar className="h-8 w-8 border border-border shrink-0">
                            <AvatarImage src={emp.avatar_url || ''} />
                            <AvatarFallback className="text-[10px] bg-muted font-bold">
                              {getInitials(emp.full_name)}
                            </AvatarFallback>
                          </Avatar>
                          <div className="min-w-0">
                            <p className="font-semibold text-foreground truncate">{emp.full_name}</p>
                            <p className="text-[11px] text-muted-foreground truncate">
                              {emp.position || 'Sin cargo'} • {emp.department || 'General'}
                            </p>
                          </div>
                        </div>
                        <div className="text-right shrink-0">
                          <span className="font-mono text-[11px] text-muted-foreground block">
                            {emp.national_id || 'Sin C.I.'}
                          </span>
                          {isSelected && (
                            <span className="text-[10px] font-bold text-violet-600 dark:text-violet-400">
                              Seleccionado
                            </span>
                          )}
                        </div>
                      </button>
                    )
                  })
                )}
              </div>
            </div>
          )}

          {step === 2 && (
            <div className="space-y-4">
              <div className="p-3.5 rounded-xl bg-muted/40 border flex items-center gap-2.5 text-xs">
                <Avatar className="h-7 w-7 border">
                  <AvatarImage src={selectedEmp?.avatar_url || ''} />
                  <AvatarFallback className="text-[10px] font-bold">
                    {selectedEmp ? getInitials(selectedEmp.full_name) : ''}
                  </AvatarFallback>
                </Avatar>
                <div>
                  <span className="font-bold text-foreground block">{selectedEmp?.full_name}</span>
                  <span className="text-[11px] text-muted-foreground">
                    {selectedEmp?.position} • C.I.: {selectedEmp?.national_id || '—'}
                  </span>
                </div>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-foreground">Descontar por *</Label>
                <div className="grid grid-cols-2 gap-2">
                  {(['dias', 'horas'] as const).map((u) => (
                    <button
                      key={u}
                      type="button"
                      onClick={() => {
                        setUnit(u)
                        setDailyEdited(false)
                      }}
                      className={cn(
                        'p-2.5 rounded-xl border text-xs font-bold cursor-pointer transition-all',
                        unit === u
                          ? 'bg-violet-500/10 border-violet-500 ring-1 ring-violet-500/30 text-foreground'
                          : 'bg-card hover:bg-muted/40 border-border/60 text-muted-foreground'
                      )}
                    >
                      {u === 'dias' ? 'Días' : 'Horas'}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-foreground">Fecha (primer día) *</Label>
                  <DatePicker
                    name="date"
                    value={date}
                    onChange={(val) => setDate(val || today)}
                    className="w-full"
                  />
                  <p className="text-[10px] text-muted-foreground">
                    Define el rol en que se descuenta (mes de esta fecha).
                  </p>
                </div>
                <div className="space-y-1.5">
                  <Label className="text-xs font-semibold text-foreground">{isHours ? 'Horas no laboradas' : 'Días no laborados'} *</Label>
                  <Input
                    type="number"
                    step={isHours ? '0.25' : '0.5'}
                    min={isHours ? '0.25' : '0.5'}
                    value={days}
                    onChange={(e) => setDays(e.target.value)}
                    placeholder="0"
                    className="h-9 text-xs font-mono font-bold"
                  />
                </div>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-foreground">{isHours ? 'Valor por hora (USD)' : 'Valor diario (USD)'} *</Label>
                <div className="relative">
                  <span className="absolute left-3 top-2.5 text-xs text-muted-foreground font-bold">$</span>
                  <Input
                    type="number"
                    step="0.01"
                    min="0.01"
                    value={dailyValue}
                    onChange={(e) => {
                      setDailyEdited(true)
                      setDailyValue(e.target.value)
                    }}
                    placeholder="0.00"
                    className="pl-7 h-9 text-xs font-mono font-bold"
                  />
                </div>
                <p className="text-[10px] text-muted-foreground">
                  {baseSalary
                    ? `Sugerido: sueldo base $${baseSalary.toFixed(2)} ÷ ${isHours ? '240 horas (30 días × 8 h)' : '30 días'}. Puedes modificarlo.`
                    : 'No se encontró sueldo base; ingresa el valor manualmente.'}
                </p>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-foreground">Motivo *</Label>
                <Input
                  value={reason}
                  onChange={(e) => setReason(e.target.value.slice(0, 200))}
                  placeholder="Ej. Ausencia injustificada / atraso del 10 de noviembre"
                  className="h-9 text-xs"
                  maxLength={200}
                />
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs font-semibold text-foreground">
                  Valor manual del descuento (USD) <span className="font-normal text-muted-foreground">— opcional</span>
                </Label>
                <div className="relative">
                  <span className="absolute left-3 top-2.5 text-xs text-muted-foreground font-bold">$</span>
                  <Input
                    type="number"
                    step="0.01"
                    min="0.01"
                    value={manualTotal}
                    onChange={(e) => setManualTotal(e.target.value)}
                    placeholder={calculatedAmount > 0 ? calculatedAmount.toFixed(2) : '0.00'}
                    className="pl-7 h-9 text-xs font-mono font-bold"
                  />
                </div>
                <p className="text-[10px] text-muted-foreground">
                  Si lo ingresas, este valor reemplaza al calculado (cantidad × valor) para cuadrar con tu sistema contable.
                </p>
              </div>

              <div className="p-3.5 rounded-xl border border-violet-500/30 bg-violet-500/10 text-xs flex items-center justify-between">
                <span className="text-muted-foreground">
                  {parsedManual !== null ? 'Total a descontar (manual)' : 'Total a descontar'}
                </span>
                <span className="font-mono font-bold text-sm text-violet-700 dark:text-violet-300">
                  -${totalAmount.toFixed(2)} USD
                </span>
              </div>
            </div>
          )}

          {step === 3 && (
            <div className="space-y-4 py-2">
              <div className="flex flex-col items-center justify-center text-center p-5 rounded-2xl bg-violet-500/10 border border-violet-500/20">
                <div className="p-3 rounded-full bg-violet-500/20 text-violet-600 dark:text-violet-400 mb-2">
                  <CheckCircle2 className="h-7 w-7" />
                </div>
                <h3 className="text-sm font-bold text-foreground">Descuento Registrado</h3>
                <p className="text-xs text-muted-foreground mt-1 max-w-md">
                  Se descontará en el rol de pagos del período correspondiente.
                </p>
              </div>
              <div className="p-4 rounded-xl border bg-card text-xs space-y-2.5">
                <div className="flex items-center justify-between border-b pb-2">
                  <span className="text-muted-foreground text-[11px]">Documento:</span>
                  <span className="font-bold font-mono text-foreground">
                    {getDeductionCode(createdDeduction || undefined) || '—'}
                  </span>
                </div>
                <div className="flex items-center justify-between border-b pb-2">
                  <span className="text-muted-foreground text-[11px]">Empleado:</span>
                  <span className="font-bold text-foreground">{selectedEmp?.full_name}</span>
                </div>
                <div className="flex items-center justify-between border-b pb-2">
                  <span className="text-muted-foreground text-[11px]">{isHours ? 'Horas × valor por hora:' : 'Días × valor diario:'}</span>
                  <span className="font-mono text-foreground">
                    {parsedDays} × ${parsedDaily.toFixed(2)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground text-[11px]">Total:</span>
                  <span className="font-bold font-mono text-sm text-violet-600 dark:text-violet-400">
                    -${totalAmount.toFixed(2)} USD
                  </span>
                </div>
              </div>
              <div className="p-3 rounded-xl border bg-muted/20 text-xs text-muted-foreground flex items-center gap-2">
                <Info className="h-4 w-4 text-violet-600 shrink-0" />
                <span>Podrás ver o anular este descuento desde el listado de Descuentos.</span>
              </div>
            </div>
          )}
        </div>

        <div className="p-4 border-t bg-muted/10 flex items-center justify-between gap-2 shrink-0">
          {step === 1 && (
            <>
              <Button type="button" variant="ghost" size="sm" onClick={handleRequestClose} className="text-xs cursor-pointer">
                Cancelar
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={!selectedEmp}
                onClick={() => setStep(2)}
                className="text-xs gap-1.5 bg-violet-600 hover:bg-violet-700 text-white font-bold cursor-pointer"
              >
                Continuar
                <ChevronRight className="h-3.5 w-3.5" />
              </Button>
            </>
          )}
          {step === 2 && (
            <>
              <Button type="button" variant="outline" size="sm" onClick={() => setStep(1)} disabled={submitting} className="text-xs gap-1 cursor-pointer">
                <ChevronLeft className="h-3.5 w-3.5" />
                Atrás
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={submitting || parsedDays <= 0 || parsedDaily <= 0 || !reason.trim() || !date}
                onClick={handleCreate}
                className="text-xs gap-1.5 bg-violet-600 hover:bg-violet-700 text-white font-bold cursor-pointer"
              >
                {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin mr-1" />}
                Registrar Descuento
              </Button>
            </>
          )}
          {step === 3 && (
            <Button type="button" size="sm" onClick={forceClose} className="text-xs font-semibold cursor-pointer ml-auto">
              Finalizar
            </Button>
          )}
        </div>
      </div>

      <Dialog open={showConfirmClose} onOpenChange={setShowConfirmClose}>
        <DialogContent className="sm:max-w-md p-6">
          <DialogHeader>
            <div className="flex items-center gap-3">
              <div className="p-2.5 rounded-full bg-violet-500/10 text-violet-600 dark:text-violet-400 border border-violet-500/20 shrink-0">
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div>
                <DialogTitle className="text-base font-bold text-foreground">¿Descartar descuento?</DialogTitle>
                <DialogDescription className="text-xs text-muted-foreground mt-1">
                  Tienes datos ingresados en el formulario. Si sales ahora, se perderá la información no guardada.
                </DialogDescription>
              </div>
            </div>
          </DialogHeader>
          <DialogFooter className="gap-2 mt-4">
            <Button type="button" variant="outline" size="sm" onClick={() => setShowConfirmClose(false)} className="cursor-pointer text-xs">
              Continuar editando
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={forceClose}
              className="cursor-pointer text-xs border-rose-200 dark:border-rose-900/50 bg-rose-50/50 dark:bg-rose-950/20 text-rose-700 dark:text-rose-400 hover:bg-rose-100 dark:hover:bg-rose-900/40 hover:text-rose-800 dark:hover:text-rose-300 hover:border-rose-300"
            >
              Descartar y salir
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
