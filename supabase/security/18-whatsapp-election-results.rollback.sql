-- Pause automatic saving before rollback. Preserve results and their audit history after real use.
BEGIN;
LOCK TABLE public.whatsapp_election_result_changes, public.ec8a_whatsapp_connections IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.whatsapp_election_result_changes) OR
    EXISTS (SELECT 1 FROM public.election_result_state_mode) THEN
    RAISE EXCEPTION 'Preserve election activation and result audit history before removing this migration';
  END IF;
END;
$$;
DROP FUNCTION public.save_whatsapp_election_result(uuid,uuid,text,text,integer,integer);
DROP FUNCTION public.go_live_election_results(integer,uuid);
ALTER TABLE public.ec8a_whatsapp_messages DROP COLUMN published_result_id;
DROP TABLE public.whatsapp_election_result_changes;
DROP TRIGGER skip_test_result_credit ON eagle_security.result_venue_credits;
DROP FUNCTION eagle_security.skip_test_result_credit();
DROP TRIGGER classify_election_result ON public.election_results;
DROP FUNCTION eagle_security.classify_election_result();
DROP TABLE public.election_result_state_mode;
ALTER TABLE public.election_results DROP COLUMN result_mode;
COMMIT;
