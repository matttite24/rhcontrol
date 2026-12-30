'use client'

import { useEffect, useState, useTransition } from 'react'
import QRCode from 'qrcode'
import { Copy, Download, Loader2, Printer, RefreshCw } from 'lucide-react'
import { Button, buttonVariants } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { toast } from '@/components/ui/toast'
import {
  getQrLinkAction,
  regenerateQrLinkAction,
  setQrLinkEnabledAction,
  type QrLink,
} from '@/lib/qr/admin-actions'
import { QR_PUBLIC_PATH } from '@/lib/qr/constants'
import { Organization } from '@/types/employee'

const escapeHtml = (v: string) => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

export function OvertimeQrSettings({ organization }: { organization: Organization }) {
  const [link, setLink] = useState<QrLink | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [image, setImage] = useState('')
  const [confirmRegenerate, setConfirmRegenerate] = useState(false)
  const [pending, startTransition] = useTransition()

  const baseUrl =
    process.env.NEXT_PUBLIC_SITE_URL?.replace(/\/$/, '') ||
    (typeof window !== 'undefined' ? window.location.origin : '')
  const url = link ? `${baseUrl}${QR_PUBLIC_PATH}/${link.token}` : ''

  useEffect(() => {
    let active = true
    getQrLinkAction(organization.id).then((res) => {
      if (!active) return
      if (res.success) setLink(res.link)
      else setError(res.error)
      setLoaded(true)
    })
    return () => {
      active = false
    }
  }, [organization.id])

  useEffect(() => {
    if (!url) return
    let active = true
    QRCode.toDataURL(url, { width: 600, margin: 2 }).then((data) => {
      if (active) setImage(data)
    })
    return () => {
      active = false
    }
  }, [url])

  function run(action: () => ReturnType<typeof regenerateQrLinkAction>) {
    startTransition(async () => {
      const res = await action()
      if (res.success) {
        setLink(res.link)
        setError(null)
        setConfirmRegenerate(false)
      } else {
        toast.error(res.error)
      }
    })
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(url)
      toast.success('Enlace copiado')
    } catch {
      toast.error('No se pudo copiar el enlace.')
    }
  }

  function printPoster() {
    const win = window.open('', '_blank')
    if (!win) {
      toast.error('Permite las ventanas emergentes para imprimir.')
      return
    }
    win.document.write(`<!doctype html><html lang="es"><head><meta charset="utf-8"><title>QR de solicitudes</title>
<style>body{font-family:system-ui,sans-serif;text-align:center;padding:40px}img{width:420px;max-width:100%}h1{font-size:32px;margin:8px 0}p{font-size:18px;color:#444}</style></head>
<body><p>${escapeHtml(organization.name)}</p><h1>Horas extras y permisos</h1>
<img src="${image}" alt="Código QR" onload="window.print()">
<p>Escanea con la cámara de tu celular e ingresa tu cédula.<br>Recursos Humanos revisará tu solicitud.</p></body></html>`)
    win.document.close()
  }

  return (
    <Card className="max-w-xl">
      <CardHeader>
        <CardTitle>QR de solicitudes</CardTitle>
        <CardDescription>
          Los empleados escanean el código, ingresan su cédula y registran horas extras o piden un permiso. Llega a
          Novedades como pendiente para que la apruebes o rechaces.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {!loaded ? (
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        ) : error ? (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        ) : !link ? (
          <Button disabled={pending} onClick={() => run(() => regenerateQrLinkAction(organization.id))}>
            {pending && <Loader2 className="h-4 w-4 mr-2 animate-spin" />}
            Generar código QR
          </Button>
        ) : (
          <>
            {!link.enabled && (
              <p className="text-sm text-destructive">Desactivado: el formulario no acepta solicitudes.</p>
            )}
            {image && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={image}
                alt={`Código QR de solicitudes de ${organization.name}`}
                className={`w-60 h-60 rounded-lg border bg-white ${link.enabled ? '' : 'opacity-30'}`}
              />
            )}
            <p className="text-xs font-mono break-all text-muted-foreground">{url}</p>
            {/localhost|127\.0\.0\.1/.test(url) && (
              <p className="text-xs text-destructive">
                Este enlace apunta a tu equipo local. Genera el afiche desde el sitio publicado.
              </p>
            )}
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={copyLink}>
                <Copy className="h-4 w-4 mr-1.5" />
                Copiar enlace
              </Button>
              {image && (
                <a href={image} download="qr-solicitudes.png" className={buttonVariants({ variant: 'outline', size: 'sm' })}>
                  <Download className="h-4 w-4 mr-1.5" />
                  Descargar PNG
                </a>
              )}
              <Button variant="outline" size="sm" onClick={printPoster} disabled={!image}>
                <Printer className="h-4 w-4 mr-1.5" />
                Imprimir afiche
              </Button>
              <Button
                variant="outline"
                size="sm"
                disabled={pending}
                onClick={() => run(() => setQrLinkEnabledAction(organization.id, !link.enabled))}
              >
                {link.enabled ? 'Desactivar' : 'Activar'}
              </Button>
              <Button variant="ghost" size="sm" disabled={pending} onClick={() => setConfirmRegenerate(true)}>
                <RefreshCw className="h-4 w-4 mr-1.5" />
                Generar uno nuevo
              </Button>
            </div>
            {confirmRegenerate && (
              <div className="rounded-lg border p-3 space-y-2">
                <p className="text-sm">Los afiches ya impresos dejarán de funcionar.</p>
                <div className="flex gap-2">
                  <Button
                    variant="destructive"
                    size="sm"
                    disabled={pending}
                    onClick={() => run(() => regenerateQrLinkAction(organization.id))}
                  >
                    Reemplazar código
                  </Button>
                  <Button variant="outline" size="sm" onClick={() => setConfirmRegenerate(false)}>
                    Cancelar
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  )
}
