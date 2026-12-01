-- ==============================================================================
-- NÓMINA — mes de liquidación de horas extras (shift_requests.metadata.settlement_month)
-- Ejecuta este script en el SQL Editor de Supabase
-- ==============================================================================
--
-- Una solicitud de horas extras puede haberse trabajado en un mes (p. ej. el
-- 31-oct, respaldada por el biométrico) pero pagarse en el rol del mes
-- siguiente. `metadata.settlement_month` ('YYYY-MM') indica el mes de rol en
-- el que se liquida; sin él, rige la `date` de la solicitud (ver
-- src/lib/payroll/cut-shifts.ts).
--
-- Cambios al bloqueo de roles cerrados (enforce_closed_payroll_lock):
--   1. Una solicitud aprobada con settlement_month se bloquea según ESE mes,
--      no según su fecha real: si octubre está cerrado pero noviembre sigue
--      abierto, la solicitud del 31-oct aún se puede anular/ajustar.
--   2. Se permite un UPDATE que solo cambia settlement_month (asignar, mover
--      o quitar el mes de liquidación) siempre que ni el mes anterior ni el
--      nuevo pertenezcan a un rol cerrado/pagado.

create or replace function public.closed_payroll_for_month(
  p_org uuid,
  p_employee uuid,
  p_month text   -- 'YYYY-MM'
)
returns table (id uuid, title text, start_date date, end_date date)
language sql
stable
security definer
set search_path = public
as $$
  select r.id, r.title, r.start_date, r.end_date
  from payroll_reports r
  where r.organization_id = p_org
    and r.status in ('cerrado', 'pagado')
    -- El rol cubre el mes si su fecha de fin cae en ese mes (el rol se
    -- identifica por el mes de su end_date, igual que cutMonthKey en la app).
    and to_char(r.end_date, 'YYYY-MM') = p_month
    and (
      nullif(r.department, '') is null
      or r.department = (select e.department from employees e where e.id = p_employee)
    )
  order by r.end_date desc
  limit 1
$$;

grant execute on function public.closed_payroll_for_month(uuid, uuid, text) to authenticated;

create or replace function public.enforce_closed_payroll_lock()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_old       jsonb := to_jsonb(OLD);
  v_new       jsonb := to_jsonb(NEW);
  v_status    text  := v_old->>'status';
  v_date      date;
  v_counted   boolean := false;
  v_report    record;
  v_old_month text;
  v_new_month text;
begin
  -- Borrado de empleado (RPC delete_employee): se purga todo su historial.
  if current_setting('app.purging_employee', true) = 'on' then
    if TG_OP = 'DELETE' then return OLD; end if;
    return NEW;
  end if;

  if TG_TABLE_NAME = 'shift_requests' then
    v_date := (v_old->>'date')::date;
    v_counted := v_status = 'aprobado';
    v_old_month := v_old #>> '{metadata,settlement_month}';
    v_new_month := v_new #>> '{metadata,settlement_month}';
  elsif TG_TABLE_NAME = 'incidents' then
    v_date := (v_old->>'start_date')::date;
    v_counted := v_status in ('aprobado', 'registrado');
  elsif TG_TABLE_NAME = 'deductions' then
    v_date := (v_old->>'date')::date;
    v_counted := v_status <> 'anulado' and not coalesce((v_old->>'is_recurring')::boolean, false);
  end if;

  if not v_counted or v_date is null then
    if TG_OP = 'DELETE' then return OLD; end if;
    return NEW;
  end if;

  -- Un UPDATE que solo toca updated_at o el programa de recuperación de un
  -- permiso no altera lo ya cobrado en el rol.
  if TG_OP = 'UPDATE'
     and ((v_old - 'updated_at') #- '{metadata,recovery_schedules}')
       = ((v_new - 'updated_at') #- '{metadata,recovery_schedules}') then
    return NEW;
  end if;

  -- Un UPDATE que SOLO cambia el mes de liquidación (horas extras): se permite
  -- si ni el mes anterior ni el nuevo están en un rol cerrado/pagado.
  if TG_OP = 'UPDATE' and TG_TABLE_NAME = 'shift_requests'
     and v_old_month is distinct from v_new_month
     and ((v_old - 'updated_at') #- '{metadata,recovery_schedules}' #- '{metadata,settlement_month}')
       = ((v_new - 'updated_at') #- '{metadata,recovery_schedules}' #- '{metadata,settlement_month}') then
    if v_new_month is not null then
      select * into v_report
      from public.closed_payroll_for_month(
        (v_old->>'organization_id')::uuid, (v_old->>'employee_id')::uuid, v_new_month);
      if found then
        raise exception 'El rol de pagos "%" (% al %) ya fue generado: no se puede liquidar esta solicitud en ese mes.',
          v_report.title, v_report.start_date, v_report.end_date
          using errcode = 'P0001';
      end if;
    end if;
    if v_old_month is not null then
      select * into v_report
      from public.closed_payroll_for_month(
        (v_old->>'organization_id')::uuid, (v_old->>'employee_id')::uuid, v_old_month);
      if found then
        raise exception 'Esta solicitud ya se liquidó en el rol de pagos "%" (% al %), ya generado, y no se puede mover.',
          v_report.title, v_report.start_date, v_report.end_date
          using errcode = 'P0001';
      end if;
    end if;
    return NEW;
  end if;

  -- Borrado en cascada por eliminar al empleado.
  if TG_OP = 'DELETE'
     and not exists (select 1 from employees e where e.id = (v_old->>'employee_id')::uuid) then
    return OLD;
  end if;

  -- Con mes de liquidación, el bloqueo se decide por ese mes y no por la fecha.
  if v_old_month is not null then
    select * into v_report
    from public.closed_payroll_for_month(
      (v_old->>'organization_id')::uuid, (v_old->>'employee_id')::uuid, v_old_month);
  else
    select * into v_report
    from public.closed_payroll_for(
      (v_old->>'organization_id')::uuid,
      (v_old->>'employee_id')::uuid,
      v_date,
      case when TG_TABLE_NAME = 'deductions' then (v_old->>'period_year')::int end,
      case when TG_TABLE_NAME = 'deductions' then (v_old->>'period_month')::int end
    );
  end if;

  if found then
    raise exception 'Este registro pertenece al rol de pagos "%" (% al %), ya generado, y no se puede modificar, anular ni eliminar. Registra la corrección en el siguiente rol.',
      v_report.title, v_report.start_date, v_report.end_date
      using errcode = 'P0001';
  end if;

  if TG_OP = 'DELETE' then return OLD; end if;
  return NEW;
end;
$$;
