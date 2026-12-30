'use client'

import { useEffect, useState, useTransition } from 'react'
import { CalendarOff, CheckCircle2, ChevronLeft, ChevronRight, Clock, Fingerprint, Loader2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { submitPublicLeaveAction, submitPublicOvertimeAction, submitPublicPunchAction, verifyPublicEmployeeAction } from '@/lib/qr/public-actions'
import { QR_LEAVE_MAX_DAYS_AHEAD } from '@/lib/qr/constants'

/** Formatea 'YYYY-MM-DD' en UTC para que la zona del celular no cambie el día. */
const formatDay = (iso: string, options: Intl.DateTimeFormatOptions) =>
  new Date(`${iso}T12:00:00Z`).toLocaleDateString('es-EC', { ...options, timeZone: 'UTC' })

const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'))
const MINUTES = Array.from({ length: 12 }, (_, i) => String(i * 5).padStart(2, '0'))

const SELECT_CLASS =
  'h-11 w-full min-w-0 appearance-none rounded-md border border-input bg-transparent text-center text-lg tabular-nums outline-none focus-visible:ring-1 focus-visible:ring-ring'

/**
 * Hora en formato 24 h con dos listas. El input type="time" nativo muestra
 * AM/PM según la configuración del celular y no se puede forzar.
 */
function TimeSelect({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  const [hour = '', minute = '00'] = value ? value.split(':') : []
  return (
    <fieldset className="min-w-0">
      <legend className="mb-1.5 text-sm font-medium">{label}</legend>
      <div className="flex items-center gap-2">
        <select
          required
          aria-label={`${label}: hora`}
          className={SELECT_CLASS}
          value={hour}
          onChange={(e) => onChange(e.target.value ? `${e.target.value}:${minute}` : '')}
        >
          <option value="">Hora</option>
          {HOURS.map((h) => (
            <option key={h} value={h}>
              {h}
            </option>
          ))}
        </select>
        <span aria-hidden className="font-semibold">
          :
        </span>
        <select
          aria-label={`${label}: minutos`}
          className={SELECT_CLASS}
          value={minute}
          disabled={!hour}
          onChange={(e) => onChange(`${hour}:${e.target.value}`)}
        >
          {MINUTES.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </select>
      </div>
    </fieldset>
  )
}

type Kind = 'overtime' | 'leave' | 'punch'

/** Opciones que ve el empleado tras identificarse. Cada función nueva se añade aquí. */
const REQUEST_TYPES: { value: Kind; label: string; description: string; icon: typeof Clock }[] = [
  { value: 'overtime', label: 'Trabajo suplementario', description: 'Registra las horas extra de hoy', icon: Clock },
  { value: 'leave', label: 'Permiso Laboral', description: 'Pide permiso para un día', icon: CalendarOff },
  { value: 'punch', label: 'Marcación biométrica', description: 'Marca tu hora si el biométrico falló', icon: Fingerprint },
]
type Result = { success: true; code: string; time?: string } | { success: false; error: string }

/** Reloj informativo; la hora que se guarda la pone el servidor. */
function LiveClock() {
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000)
    return () => clearInterval(id)
  }, [])
  return (
    <p suppressHydrationWarning className="text-4xl font-bold tabular-nums">
      {now.toLocaleTimeString('es-EC', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'America/Guayaquil' })}
    </p>
  )
}

const addDays = (iso: string, days: number) =>
  new Date(Date.parse(`${iso}T12:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10)

interface PublicRequestFormProps {
  token: string
  today: string
}

export function PublicRequestForm({ token, today }: PublicRequestFormProps) {
  const [nationalId, setNationalId] = useState('')
  const [employeeName, setEmployeeName] = useState<string | null>(null)
  const [startTime, setStartTime] = useState('')
  const [endTime, setEndTime] = useState('')
  const [reason, setReason] = useState('')
  const [authorizedBy, setAuthorizedBy] = useState('')
  const [result, setResult] = useState<Result | null>(null)
  const [kind, setKind] = useState<Kind | null>(null)
  const [leaveDate, setLeaveDate] = useState(today)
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
        if (!kind) return
        const common = { token, nationalId, startTime, endTime, reason, authorizedBy }
        if (kind === 'overtime') setResult(await submitPublicOvertimeAction(common))
        else if (kind === 'leave') setResult(await submitPublicLeaveAction({ token, nationalId, date: leaveDate, reason, authorizedBy }))
        else setResult(await submitPublicPunchAction({ token, nationalId, note: reason }))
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
        <p className="mt-3 rounded-lg border bg-muted/40 p-3 text-sm">
          {kind === 'punch'
            ? `Hora registrada: ${result.time}. RRHH revisará la marcación.`
            : kind === 'overtime'
            ? 'RRHH verificará que las marcaciones biométricas coincidan con el reporte enviado.'
            : 'El permiso queda pendiente: RRHH definirá cómo se compensa y lo aprobará o rechazará. No te ausentes hasta tener la respuesta.'}
        </p>
        <Button
          variant="outline"
          className="mt-5 w-full"
          onClick={() => {
            setResult(null)
            setNationalId('')
            setEmployeeName(null)
            setKind(null)
            setStartTime('')
            setEndTime('')
            setReason('')
            setAuthorizedBy('')
            setLeaveDate(today)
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
          className="h-11 text-base md:text-base"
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
              setKind(null)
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
          {!kind ? (
            <div className="space-y-2">
              <p className="text-sm font-medium">¿Qué vas a registrar?</p>
              {REQUEST_TYPES.map(({ value, label, description, icon: Icon }) => (
                <button
                  key={value}
                  type="button"
                  onClick={() => {
                    setKind(value)
                    setStartTime('')
                    setEndTime('')
                    setReason('')
                    setResult(null)
                  }}
                  className="flex w-full items-center gap-3 rounded-xl border p-4 text-left cursor-pointer hover:bg-muted/50 active:bg-muted"
                >
                  <Icon className="h-6 w-6 shrink-0 text-primary" />
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold">{label}</span>
                    <span className="block text-sm text-muted-foreground">{description}</span>
                  </span>
                  <ChevronRight className="h-5 w-5 shrink-0 text-muted-foreground" />
                </button>
              ))}
            </div>
          ) : (
            <>
              <div className="flex items-center gap-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label="Volver a elegir"
                  onClick={() => {
                    setKind(null)
                    setResult(null)
                  }}
                >
                  <ChevronLeft className="h-5 w-5" />
                </Button>
                <h2 className="font-semibold">{REQUEST_TYPES.find((t) => t.value === kind)?.label}</h2>
              </div>

              {kind !== 'leave' ? (
                <div className="rounded-lg border bg-muted/40 p-4 text-center">
                  <p className="text-sm font-medium text-muted-foreground first-letter:uppercase">{formatDay(today, { weekday: 'long' })}</p>
                  <p className="text-2xl font-bold tabular-nums">
                    {formatDay(today, { day: 'numeric', month: 'long', year: 'numeric' })}
                  </p>
                  {kind === 'punch' && <LiveClock />}
                </div>
              ) : (
                <div className="space-y-1.5">
                  <Label htmlFor="leaveDate">Fecha del permiso</Label>
                  <Input
                    id="leaveDate"
                    type="date"
                    required
                    min={today}
                    max={addDays(today, QR_LEAVE_MAX_DAYS_AHEAD)}
                    className="block min-w-0 appearance-none h-11 text-base md:text-base"
                    value={leaveDate}
                    onChange={(e) => setLeaveDate(e.target.value)}
                  />
                </div>
              )}

              {kind === 'overtime' && (
                <div className="space-y-3">
                  <TimeSelect label="Desde" value={startTime} onChange={setStartTime} />
                  <TimeSelect label="Hasta" value={endTime} onChange={setEndTime} />
                </div>
              )}
              <div className="space-y-1.5">
                <Label htmlFor="reason">
                  {kind === 'punch' ? '¿Qué pasó? (opcional)' : kind === 'overtime' ? 'Trabajo realizado' : 'Motivo del permiso'}
                </Label>
                <Textarea
                  id="reason"
                  className="text-base md:text-base"
                  required={kind !== 'punch'}
                  minLength={kind === 'punch' ? undefined : 10}
                  placeholder={
                    kind === 'punch'
                      ? 'Ej. se fue la luz'
                      : kind === 'leave'
                      ? 'Explica el motivo e indica el horario o cuántos días necesitas'
                      : 'Mínimo 10 caracteres'
                  }
                  maxLength={500}
                  rows={3}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </div>
              {kind !== 'punch' && (
                <div className="space-y-1.5">
                  <Label htmlFor="authorizedBy">Autorizado por</Label>
                  <Input
                    id="authorizedBy"
                    required
                    minLength={3}
                    maxLength={80}
                    autoComplete="off"
                    placeholder="Nombre del jefe que autorizó"
                    className="h-11 text-base md:text-base"
                    value={authorizedBy}
                    onChange={(e) => setAuthorizedBy(e.target.value)}
                  />
                </div>
              )}
            </>
          )}
        </>
      )}
      {result && !result.success && (
        <p role="alert" className="text-sm text-destructive">
          {result.error}
        </p>
      )}
      {(!employeeName || kind) && (
        <Button type="submit" className="w-full h-11" disabled={pending}>
          {pending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
          {!employeeName ? 'Verificar cédula' : kind === 'punch' ? 'Marcar ahora' : 'Enviar solicitud'}
        </Button>
      )}
    </form>
  )
}
