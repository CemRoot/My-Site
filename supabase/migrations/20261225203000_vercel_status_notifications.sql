-- =============================================================================
-- vercel_status_notifications: incidents the Vercel monitor already reported
-- =============================================================================
-- scripts/vercel-status-monitor.js reads and writes this table, but no migration
-- created it. Without it the monitor cannot remember what it sent, so an incident
-- can be reported on more than one run.
--
-- Only the service role uses it: RLS is on with no policy, so anon and
-- authenticated have no access. Safe to run more than once.
-- =============================================================================

BEGIN;

CREATE TABLE IF NOT EXISTS public.vercel_status_notifications (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  incident_id    text NOT NULL UNIQUE,
  incident_title text NOT NULL,
  notified_at    timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.vercel_status_notifications ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.vercel_status_notifications FROM anon, authenticated;
GRANT SELECT, INSERT ON public.vercel_status_notifications TO service_role;

COMMIT;
