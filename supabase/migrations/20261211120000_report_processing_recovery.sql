-- Additive: old application writes continue to work during rollout. New workers use these RPCs.
alter table public.report_reads
  add column attempt_id uuid,
  add column attempt_count integer not null default 0 check (attempt_count >= 0),
  add column started_at timestamptz,
  add column lease_expires_at timestamptz,
  add column completed_at timestamptz,
  add column failure_category text;

-- No automatic AI retries. Expiry makes interrupted work visible for explicit manual retry.
create function public.recover_report_reads(target_org uuid)
returns integer language plpgsql security invoker set search_path = '' as $$
declare affected integer;
begin
  update public.report_reads
  set status = 'failed', completed_at = now(), failure_category = 'interrupted',
      error = 'Reading was interrupted. You can try again.'
  where org_id = target_org and status = 'reading'
    and coalesce(lease_expires_at, created_at + interval '10 minutes') <= now();
  get diagnostics affected = row_count;
  return affected;
end;
$$;

-- Serialize the small per-org admission check across server invocations. The upload lock also
-- serializes against deletion. The observed attempt token makes delayed manual requests no-ops.
create function public.claim_report_read(target_upload uuid, read_model text,
  request_mode text default 'initial', expected_attempt uuid default null)
returns setof public.report_reads language plpgsql security invoker set search_path = '' as $$
declare u public.uploads%rowtype; r public.report_reads%rowtype;
begin
  select * into u from public.uploads where id = target_upload for update;
  if not found then return; end if;
  perform pg_advisory_xact_lock(hashtextextended('report-reading:' || u.org_id::text, 0));
  select * into r from public.report_reads where upload_id = target_upload for update;
  if found then
    if request_mode not in ('retry', 'reread')
      or r.attempt_id is distinct from expected_attempt
      or r.status not in ('failed', 'read')
      or (r.status = 'read' and request_mode <> 'reread')
      or (r.status = 'failed' and (r.attempt_count >= 3 or r.completed_at > now() - interval '30 seconds'))
    then return; end if;
  elsif request_mode <> 'initial' then return;
  end if;
  if (select count(*) from public.report_reads where org_id = u.org_id and status = 'reading'
      and coalesce(lease_expires_at, created_at + interval '10 minutes') > now()) >= 2
  then return; end if;
  return query
    insert into public.report_reads as current (upload_id, org_id, property_id, status, model,
      attempt_id, attempt_count, started_at, lease_expires_at)
    values (u.id, u.org_id, u.property_id, 'reading', read_model, gen_random_uuid(), 1, now(), now() + interval '10 minutes')
    on conflict (upload_id) do update set status = 'reading', model = read_model,
      attempt_id = gen_random_uuid(), attempt_count = current.attempt_count + 1,
      started_at = now(), lease_expires_at = now() + interval '10 minutes', completed_at = null,
      failure_category = null, error = null
    returning *;
end;
$$;

-- Both successful and failed completions are fenced using the DB clock, not a worker's clock.
-- Repeating this RPC after an uncertain response is safe; it never re-executes the AI request.
create function public.finish_report_read(target_upload uuid, target_attempt uuid,
  read_result jsonb default null, category text default null, safe_error text default null)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare affected integer;
begin
  update public.report_reads set
    status = case when category is null then 'read' else 'failed' end,
    result = case when category is null then read_result else result end,
    report_type = case when category is null then read_result->'layout'->>'report_type' else report_type end,
    period = case when category is null then
      case when read_result->'layout'->>'period' ~ '^\d{4}-(0[1-9]|1[0-2])$'
        then ((read_result->'layout'->>'period') || '-01')::date else null end else period end,
    read_at = case when category is null then now() else read_at end,
    completed_at = now(), failure_category = category, error = safe_error,
    overrides = case when category is null then '{}'::jsonb else overrides end
  where upload_id = target_upload and attempt_id = target_attempt
    and status = 'reading' and lease_expires_at > now()
    and (category is not null or read_result is not null);
  get diagnostics affected = row_count;
  if affected = 1 then return true; end if;
  -- A retry of the same completion after the first write committed is acknowledged.
  return exists (select 1 from public.report_reads where upload_id = target_upload
    and attempt_id = target_attempt and completed_at is not null
    and ((category is null and status in ('read', 'confirmed') and result = read_result)
      or (category is not null and status = 'failed' and failure_category = category)));
end;
$$;

revoke execute on function public.claim_report_read(uuid, text, text, uuid),
  public.finish_report_read(uuid, uuid, jsonb, text, text), public.recover_report_reads(uuid)
  from public, anon, authenticated;
grant execute on function public.claim_report_read(uuid, text, text, uuid),
  public.finish_report_read(uuid, uuid, jsonb, text, text), public.recover_report_reads(uuid)
  to service_role;
