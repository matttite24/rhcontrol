'use server'

/**
 * Gestión del enlace QR desde Configuración. Usa el cliente con sesión: las
 * políticas RLS de organization_qr_links permiten leer a los miembros y
 * escribir solo a owner/admin.
 */

import { randomBytes } from 'node:crypto'
import { createClient } from '@/lib/supabase/server'

export interface QrLink {
  token: string
  enabled: boolean
}

type QrLinkResult = { success: true; link: QrLink | null } | { success: false; error: string }

const newToken = () => randomBytes(24).toString('base64url')

const explain = (error: { code?: string; message: string }) => {
  if (error.code === '42P01' || error.code === 'PGRST205') {
    return 'Falta ejecutar la migración supabase/migrations/add_overtime_qr.sql en Supabase.'
  }
  if (error.code === '42501' || error.code === 'PGRST116') {
    return 'Solo un propietario o administrador puede cambiar el código QR.'
  }
  return error.message
}

export async function getQrLinkAction(organizationId: string): Promise<QrLinkResult> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('organization_qr_links')
    .select('token, enabled')
    .eq('organization_id', organizationId)
    .maybeSingle()
  if (error) return { success: false, error: explain(error) }
  return { success: true, link: data }
}

/** Crea el enlace o lo reemplaza por uno nuevo (el QR impreso anterior deja de funcionar). */
export async function regenerateQrLinkAction(organizationId: string): Promise<QrLinkResult> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('organization_qr_links')
    .upsert(
      { organization_id: organizationId, token: newToken(), enabled: true, updated_at: new Date().toISOString() },
      { onConflict: 'organization_id' }
    )
    .select('token, enabled')
    .single()
  if (error) return { success: false, error: explain(error) }
  return { success: true, link: data }
}

export async function setQrLinkEnabledAction(organizationId: string, enabled: boolean): Promise<QrLinkResult> {
  const supabase = await createClient()
  const { data, error } = await supabase
    .from('organization_qr_links')
    .update({ enabled, updated_at: new Date().toISOString() })
    .eq('organization_id', organizationId)
    .select('token, enabled')
    .single()
  if (error) return { success: false, error: explain(error) }
  return { success: true, link: data }
}
