-- Ajuste de centavos en décimos / fondos de reserva mensualizados de un rol en
-- borrador. El sistema contable externo redondea a veces 1 centavo distinto;
-- este ajuste (delta en dólares, p. ej. +0.01 / -0.01) se suma al valor
-- calculado de un concepto de un empleado SOLO para este rol. Igual que
-- payroll_overtime_adjustments: vive ligado al reporte (payroll_reports), solo
-- se edita mientras el rol sea borrador, y al Generar queda en el snapshot.
create table if not exists payroll_decimal_adjustments (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references organizations(id) on delete cascade,
  payroll_report_id uuid not null references payroll_reports(id) on delete cascade,
  employee_id uuid not null references employees(id) on delete cascade,
  concept text not null check (concept in ('decimo_tercero', 'decimo_cuarto', 'fondos_reserva')),
  -- Solo centavos de diferencia: tope de ±0.10 para evitar usos indebidos.
  delta numeric(4,2) not null check (delta between -0.10 and 0.10 and delta <> 0),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (payroll_report_id, employee_id, concept)
);

create index if not exists idx_payroll_decimal_adjustments_report on payroll_decimal_adjustments(payroll_report_id);
create index if not exists idx_payroll_decimal_adjustments_org on payroll_decimal_adjustments(organization_id);

alter table payroll_decimal_adjustments enable row level security;

drop policy if exists "payroll_decimal_adjustments_select" on payroll_decimal_adjustments;
create policy "payroll_decimal_adjustments_select" on payroll_decimal_adjustments
  for select using (is_org_member(organization_id));

drop policy if exists "payroll_decimal_adjustments_write" on payroll_decimal_adjustments;
create policy "payroll_decimal_adjustments_write" on payroll_decimal_adjustments
  for all using (is_org_admin_or_owner(organization_id))
  with check (is_org_admin_or_owner(organization_id));
