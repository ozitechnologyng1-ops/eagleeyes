BEGIN;

-- Coordinate with the frontend rollback to restore uploads without the Lagos check.
-- Keep historical statuses and credits, and continue stripping incoming GPS.
DROP TRIGGER IF EXISTS record_result_venue_check ON public.election_results;
DROP TRIGGER IF EXISTS verify_lagos_result_venue_required ON public.election_results;

CREATE OR REPLACE FUNCTION public.check_result_venue(p_reading jsonb)
RETURNS text
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path TO pg_catalog
AS $$ SELECT 'not_checked'::text $$;

NOTIFY pgrst, 'reload schema';
COMMIT;
