'use client'

import * as React from 'react'
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react'

import { cn } from '@/lib/utils'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'

const MONTHS = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre']

const monthIdx = (ym: string) => {
  const [y, m] = ym.split('-').map(Number)
  return y * 12 + (m - 1)
}

interface MonthPickerProps {
  id?: string
  /** Mes seleccionado, 'YYYY-MM'. */
  value?: string
  onChange?: (month: string) => void
  disabled?: boolean
  className?: string
  placeholder?: string
  /** Primer mes seleccionable ('YYYY-MM'). Los anteriores quedan deshabilitados. */
  minMonth?: string
  /** Último mes seleccionable ('YYYY-MM'). */
  maxMonth?: string
  align?: 'start' | 'center' | 'end'
}

/** Selector de mes (rejilla de 12 meses con navegación por año). */
export function MonthPicker({
  id,
  value,
  onChange,
  disabled = false,
  className,
  placeholder = 'Seleccionar mes',
  minMonth,
  maxMonth,
  align = 'end',
}: MonthPickerProps) {
  const [open, setOpen] = React.useState(false)
  const selected = value ? { y: Number(value.split('-')[0]), m: Number(value.split('-')[1]) } : null
  const [viewYear, setViewYear] = React.useState(() => selected?.y ?? new Date().getFullYear())

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        if (next && selected) setViewYear(selected.y)
        setOpen(next)
      }}
    >
      <PopoverTrigger
        render={
          <button
            id={id}
            type="button"
            disabled={disabled}
            className={cn(
              'inline-flex h-8 items-center gap-2 rounded-lg border border-input bg-background px-3 text-xs cursor-pointer hover:bg-accent/40 disabled:cursor-not-allowed disabled:opacity-50',
              className
            )}
          />
        }
      >
        <CalendarDays className="h-3.5 w-3.5" />
        {selected ? `${MONTHS[selected.m - 1]} ${selected.y}` : placeholder}
      </PopoverTrigger>
      <PopoverContent align={align} className="w-64 p-3 rounded-xl">
        <div className="flex items-center justify-between">
          <button
            type="button"
            onClick={() => setViewYear((y) => y - 1)}
            aria-label="Año anterior"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md hover:bg-muted cursor-pointer"
          >
            <ChevronLeft className="h-4 w-4" />
          </button>
          <span className="text-sm font-semibold tabular-nums">{viewYear}</span>
          <button
            type="button"
            onClick={() => setViewYear((y) => y + 1)}
            aria-label="Año siguiente"
            className="inline-flex h-7 w-7 items-center justify-center rounded-md hover:bg-muted cursor-pointer"
          >
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>
        <div className="grid grid-cols-3 gap-1.5">
          {MONTHS.map((name, i) => {
            const m = i + 1
            const idx = viewYear * 12 + (m - 1)
            const isDisabled =
              (minMonth !== undefined && idx < monthIdx(minMonth)) ||
              (maxMonth !== undefined && idx > monthIdx(maxMonth))
            const isSelected = selected?.y === viewYear && selected?.m === m
            return (
              <button
                key={name}
                type="button"
                disabled={isDisabled}
                onClick={() => {
                  onChange?.(`${viewYear}-${String(m).padStart(2, '0')}`)
                  setOpen(false)
                }}
                aria-pressed={isSelected}
                className={cn(
                  'h-9 rounded-lg text-xs font-medium transition-colors cursor-pointer',
                  isSelected ? 'bg-primary text-primary-foreground' : 'hover:bg-muted text-foreground',
                  isDisabled && 'opacity-40 cursor-not-allowed hover:bg-transparent'
                )}
              >
                {name.slice(0, 3)}
              </button>
            )
          })}
        </div>
      </PopoverContent>
    </Popover>
  )
}
