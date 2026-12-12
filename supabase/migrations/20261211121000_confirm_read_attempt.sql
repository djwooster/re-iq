-- Keep the deployed two-argument function compatible during rollout. New code confirms only
-- the attempt the reviewer actually saw, not a replacement draft with the same report-read id.
create function public.confirm_report_read(read_id uuid, account_overrides jsonb, expected_attempt uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from public.report_reads r
  where r.id = read_id and r.attempt_id is not distinct from expected_attempt
    and r.status in ('read', 'confirmed') and private.is_org_reader(r.org_id)
  for update;
  if not found then raise exception 'not_allowed' using errcode = '42501'; end if;
  perform public.confirm_report_read(read_id, account_overrides);
end;
$$;
revoke execute on function public.confirm_report_read(uuid, jsonb, uuid) from public, anon, service_role;
grant execute on function public.confirm_report_read(uuid, jsonb, uuid) to authenticated;
