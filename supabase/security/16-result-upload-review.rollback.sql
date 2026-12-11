BEGIN;

-- Keep existing reviews. The ordinary result upload and radius report stay available.
DROP FUNCTION IF EXISTS public.list_pu_result_uploads_with_review(text, text, integer, timestamptz, uuid);
DROP FUNCTION IF EXISTS eagle_venue_api.list_pu_result_uploads_with_review(text, text, integer, timestamptz, uuid);
DROP FUNCTION IF EXISTS public.submit_result_with_review(jsonb, text, jsonb);
DROP FUNCTION IF EXISTS eagle_venue_api.record_result_upload_review(uuid, text);

NOTIFY pgrst, 'reload schema';
COMMIT;
