import type { Metadata } from 'next'
import { createAdminClient } from '@/lib/supabase/admin'
import { getEcuadorTodayIso } from '@/lib/utils/ecuador-time'
import { PublicOvertimeForm } from '@/components/qr/PublicOvertimeForm'

export const metadata: Metadata = {
  title: 'Registro de trabajo suplementario',
  robots: { index: false, follow: false },
}

export const dynamic = 'force-dynamic'

export default async function PublicOvertimePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params
  const db = createAdminClient()
  const { data: link } = db
    ? await db
        .from('organization_qr_links')
        .select('enabled, organizations(name)')
        .eq('token', token)
        .maybeSingle()
    : { data: null }

  const organization = link?.organizations as unknown as { name: string } | null

  return (
    <main className="min-h-dvh flex items-start sm:items-center justify-center bg-muted/30 p-4">
      <div className="w-full max-w-md bg-card border rounded-2xl p-6 shadow-sm">
        {link?.enabled && organization ? (
          <>
            <p className="text-sm text-muted-foreground">{organization.name}</p>
            <h1 className="text-xl font-bold mb-5">Registro de trabajo suplementario</h1>
            <PublicOvertimeForm token={token} today={getEcuadorTodayIso()} />
          </>
        ) : (
          <>
            <h1 className="text-xl font-bold">Enlace no disponible</h1>
            <p className="text-sm text-muted-foreground mt-2">
              Este código QR no existe o fue desactivado. Avisa a Recursos Humanos.
            </p>
          </>
        )}
      </div>
    </main>
  )
}
