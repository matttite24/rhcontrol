-- ==============================================================================
-- QR DE HORAS EXTRAS — un enlace público por organización
-- Ejecuta este script en el SQL Editor de Supabase
-- ==============================================================================
--
-- El formulario público (/solicitud/[token]) NO abre ninguna política RLS a
-- usuarios anónimos: toda la lectura y escritura pasa por el servidor con
-- service_role (ver src/lib/qr/).

create table if not exists public.organization_qr_links (
  organization_id uuid primary key references public.organizations(id) on delete cascade,
  token           text not null unique check (length(token) >= 24),
  enabled         boolean not null default true,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

alter table public.organization_qr_links enable row level security;

drop policy if exists "Ver enlace QR" on public.organization_qr_links;
create policy "Ver enlace QR" on public.organization_qr_links
  for select using (public.is_org_member(organization_id));

drop policy if exists "Crear enlace QR" on public.organization_qr_links;
create policy "Crear enlace QR" on public.organization_qr_links
  for insert with check (public.is_org_admin_or_owner(organization_id));

drop policy if exists "Actualizar enlace QR" on public.organization_qr_links;
create policy "Actualizar enlace QR" on public.organization_qr_links
  for update using (public.is_org_admin_or_owner(organization_id));

-- Intentos de envío, para frenar el abuso del formulario público. Sin políticas:
-- solo el servidor (service_role) puede leer o escribir.
create table if not exists public.qr_submission_attempts (
  id              bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations(id) on delete cascade,
  ip_hash         text not null,
  success         boolean not null default false,
  created_at      timestamptz not null default now()
);

create index if not exists qr_submission_attempts_lookup_idx
  on public.qr_submission_attempts (organization_id, ip_hash, created_at desc);

alter table public.qr_submission_attempts enable row level security;

-- Funciones que el servidor llama con service_role desde el formulario público.
-- Vienen de migraciones anteriores; si no están aplicadas se omiten (la app
-- numera con su método de respaldo y no valida roles cerrados en el QR).
do $$
begin
  if to_regprocedure('public.get_next_document_sequence(uuid, text)') is not null then
    grant execute on function public.get_next_document_sequence(uuid, text) to service_role;
  end if;
  if to_regprocedure('public.closed_payroll_for(uuid, uuid, date, integer, integer)') is not null then
    grant execute on function public.closed_payroll_for(uuid, uuid, date, integer, integer) to service_role;
  end if;
end $$;
