BEGIN;

-- Preserve existing area labels. Older clients and the fallback use the original APIs.
DROP FUNCTION IF EXISTS public.list_pu_result_uploads_with_area(text, text, integer, timestamptz, uuid);
DROP FUNCTION IF EXISTS eagle_venue_api.list_pu_result_uploads_with_area(text, text, integer, timestamptz, uuid);
DROP FUNCTION IF EXISTS public.submit_result_with_location(jsonb, jsonb);
DROP FUNCTION IF EXISTS eagle_venue_api.record_result_submission_area(uuid, jsonb);

NOTIFY pgrst, 'reload schema';
COMMIT;
