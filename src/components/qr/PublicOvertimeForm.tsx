'use client'

import { useState, useTransition } from 'react'
import { CheckCircle2, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { submitPublicOvertimeAction, verifyPublicEmployeeAction, type PublicOvertimeResult } from '@/lib/qr/public-actions'

/** Formatea 'YYYY-MM-DD' en UTC para que la zona del celular no cambie el día. */
const formatDay = (iso: string, options: Intl.DateTimeFormatOptions) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('es-EC', { ...options, timeZone: 'UTC' })

interface PublicOvertimeFormProps {
  token: string
  today: string
}

export function PublicOvertimeForm({ token, today }: PublicOvertimeFormProps) {
  const [nationalId, setNationalId] = useState('')
  const [employeeName, setEmployeeName] = useState<string | null>(null)
  const [startTime, setStartTime] = useState('')
  const [endTime, setEndTime] = useState('')
  const [reason, setReason] = useState('')
  const [result, setResult] = useState<PublicOvertimeResult | null>(null)
  const [pending, startTransition] = useTransition()


  function handleSubmit(e: React.FormEvent) {
    e.preventDefault()
    setResult(null)
    startTransition(async () => {
      try {
        // Primer paso: identificar al empleado antes de pedir las horas.
        if (!employeeName) {
          const check = await verifyPublicEmployeeAction({ token, nationalId })
          if (check.success) setEmployeeName(check.name)
          else setResult(check)
          return
        }
        setResult(await submitPublicOvertimeAction({ token, nationalId, startTime, endTime, reason }))
      } catch {
        setResult({ success: false, error: 'Sin conexión. Inténtalo de nuevo.' })
      }
    })
  }

  if (result?.success) {
    return (
      <div role="status" className="text-center py-4">
        <CheckCircle2 className="h-12 w-12 mx-auto mb-3 text-state-success-fg" />
        <h2 className="text-lg font-semibold">Solicitud enviada</h2>
        <p className="text-sm text-muted-foreground mt-1">
          <span className="font-mono font-semibold text-foreground">{result.code}</span>. Recursos
          Humanos la revisará.
        </p>
        <Button
          variant="outline"
          className="mt-5 w-full"
          onClick={() => {
            setResult(null)
            setNationalId('')
            setEmployeeName(null)
            setStartTime('')
            setEndTime('')
            setReason('')
          }}
        >
          Registrar otra
        </Button>
      </div>
    )
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="nationalId">Cédula</Label>
        <Input
          id="nationalId"
          required
          inputMode="numeric"
          autoComplete="off"
          maxLength={20}
          value={nationalId}
          readOnly={Boolean(employeeName)}
          onChange={(e) => {
            setNationalId(e.target.value)
            setResult(null)
          }}
        />
      </div>
      {employeeName && (
        <div role="status" className="flex items-center justify-between gap-3 rounded-lg border p-3">
          <p className="flex items-center gap-2 text-sm font-medium">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-state-success-fg" />
            {employeeName}
          </p>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => {
              setEmployeeName(null)
              setNationalId('')
              setResult(null)
            }}
          >
            No soy yo
          </Button>
        </div>
      )}
      {employeeName && (
        <>
          <div className="rounded-lg border bg-muted/40 p-4 text-center">
            <p className="text-sm font-medium text-muted-foreground first-letter:uppercase">{formatDay(today, { weekday: 'long' })}</p>
            <p className="text-2xl font-bold tabular-nums">
              {formatDay(today, { day: 'numeric', month: 'long', year: 'numeric' })}
            </p>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="startTime">Desde</Label>
              <Input id="startTime" type="time" required value={startTime} onChange={(e) => setStartTime(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="endTime">Hasta</Label>
              <Input id="endTime" type="time" required value={endTime} onChange={(e) => setEndTime(e.target.value)} />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="reason">Trabajo realizado</Label>
            <Textarea
              id="reason"
              required
              minLength={5}
              maxLength={500}
              rows={3}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
        </>
      )}
      {result && !result.success && (
        <p role="alert" className="text-sm text-destructive">
          {result.error}
        </p>
      )}
      <Button type="submit" className="w-full h-11" disabled={pending}>
        {pending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
        {employeeName ? 'Enviar solicitud' : 'Verificar cédula'}
      </Button>
    </form>
  )
}
