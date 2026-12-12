-- CUTOVER GATE: apply only during the approved, quiesced deployment window.
-- Old application confirmations stop working after this migration; drain old invocations first.
-- Retain the body: the three-argument SECURITY DEFINER wrapper calls it as its owner.
-- This retires direct API execution, without duplicating authorization/override validation.
revoke execute on function public.confirm_report_read(uuid, jsonb)
  from public, anon, authenticated, service_role;
