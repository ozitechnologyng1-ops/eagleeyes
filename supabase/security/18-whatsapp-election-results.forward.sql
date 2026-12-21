BEGIN;

ALTER TABLE public.election_results ADD COLUMN result_mode text NOT NULL DEFAULT 'legacy'
  CHECK (result_mode IN ('legacy', 'test', 'live'));
-- Two existing Lagos governorship uploads were made during testing and show the 2023 heading.
UPDATE public.election_results SET result_mode = 'test'
WHERE state_id = 24 AND election_type = 'governorship'
  AND results_json->>'election_title' ~ '\m2023\M'
  AND created_at IN ('2026-11-20 17:46:44.424177+00'::timestamptz, '2026-12-04 13:08:56.015252+00'::timestamptz);
CREATE INDEX election_results_state_tests ON public.election_results(state_id) WHERE result_mode = 'test';

CREATE TABLE public.election_result_state_mode (
  state_id integer PRIMARY KEY,
  live_since timestamptz NOT NULL,
  activated_by uuid NOT NULL
);
ALTER TABLE public.election_result_state_mode ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.election_result_state_mode FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.election_result_state_mode TO service_role;

CREATE FUNCTION eagle_security.classify_election_result() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO pg_catalog AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    NEW.result_mode := OLD.result_mode;
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock_shared(187682, coalesce(NEW.state_id, 0));
  NEW.result_mode := CASE WHEN EXISTS (
    SELECT FROM public.election_result_state_mode WHERE state_id = NEW.state_id
  ) THEN 'live' ELSE 'test' END;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION eagle_security.classify_election_result() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER classify_election_result BEFORE INSERT OR UPDATE OF result_mode ON public.election_results
FOR EACH ROW EXECUTE FUNCTION eagle_security.classify_election_result();

CREATE FUNCTION eagle_security.skip_test_result_credit() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path TO pg_catalog AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.election_results WHERE id = NEW.result_id AND result_mode = 'test') THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION eagle_security.skip_test_result_credit() FROM PUBLIC, anon, authenticated;
CREATE TRIGGER skip_test_result_credit BEFORE INSERT ON eagle_security.result_venue_credits
FOR EACH ROW EXECUTE FUNCTION eagle_security.skip_test_result_credit();

ALTER TABLE public.ec8a_whatsapp_messages
  ADD COLUMN published_result_id uuid REFERENCES public.election_results(id) ON DELETE SET NULL;

CREATE TABLE public.whatsapp_election_result_changes (
  message_id uuid PRIMARY KEY REFERENCES public.ec8a_whatsapp_messages(id),
  result_id uuid NOT NULL REFERENCES public.election_results(id) ON DELETE CASCADE,
  photo_id uuid NOT NULL REFERENCES public.ec8a_whatsapp_messages(id),
  agent_id uuid NOT NULL,
  before_result jsonb,
  after_result jsonb NOT NULL,
  saved_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX whatsapp_election_changes_result ON public.whatsapp_election_result_changes(result_id, saved_at DESC);
CREATE INDEX whatsapp_messages_published_result ON public.ec8a_whatsapp_messages(published_result_id) WHERE published_result_id IS NOT NULL;
ALTER TABLE public.whatsapp_election_result_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.whatsapp_election_result_changes FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.whatsapp_election_result_changes TO service_role;

CREATE FUNCTION public.go_live_election_results(p_state_id integer, p_actor uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path TO pg_catalog AS $$
DECLARE activated timestamptz; cleared integer;
BEGIN
  PERFORM pg_advisory_xact_lock(187682, p_state_id);
  PERFORM 1 FROM public.agents WHERE id = p_actor AND state_id = p_state_id
    AND role = 'state_admin' AND lower(status) = 'active' FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'State administrator required' USING ERRCODE = '42501'; END IF;

  SELECT live_since INTO activated FROM public.election_result_state_mode WHERE state_id = p_state_id;
  IF FOUND THEN RETURN jsonb_build_object('live_since', activated, 'cleared', 0); END IF;

  UPDATE public.ec8a_whatsapp_messages AS inbox SET draft = NULL, draft_status = NULL, reply_text = NULL
  WHERE inbox.published_result_id IN (SELECT e.id FROM public.election_results e WHERE e.state_id = p_state_id AND e.result_mode = 'test');
  DELETE FROM public.election_results WHERE state_id = p_state_id AND result_mode = 'test';
  GET DIAGNOSTICS cleared = ROW_COUNT;

  activated := clock_timestamp();
  INSERT INTO public.election_result_state_mode VALUES (p_state_id, activated, p_actor);
  RETURN jsonb_build_object('live_since', activated, 'cleared', cleared);
END;
$$;
REVOKE ALL ON FUNCTION public.go_live_election_results(integer,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.go_live_election_results(integer,uuid) TO service_role;

CREATE FUNCTION public.save_whatsapp_election_result(
  p_event_id uuid, p_photo_id uuid, p_image_url text DEFAULT NULL,
  p_party text DEFAULT NULL, p_votes integer DEFAULT NULL, p_old_votes integer DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path TO pg_catalog AS $$
DECLARE
  event public.ec8a_whatsapp_messages;
  photo public.ec8a_whatsapp_messages;
  connection public.ec8a_whatsapp_connections;
  actor public.agents;
  unit public.polling_units;
  existing public.election_results;
  previous_change public.whatsapp_election_result_changes;
  outcome public.whatsapp_election_result_changes;
  sender text;
  national_phone text;
  codes text[];
  pooling_code text;
  election text;
  result jsonb;
  parties jsonb;
  prior_votes integer;
  valid_votes integer;
  rejected_votes integer;
  spoiled_ballots integer;
  votes_cast integer;
  accredited_voters integer;
  party_total bigint;
  labels text[] := '{}';
  result_status text := 'verified';
  previous_json jsonb;
  result_id uuid;
  image_path text;
  changed_party text;
  live_since timestamptz;
  mode text;
BEGIN
  SELECT * INTO event FROM public.ec8a_whatsapp_messages WHERE id = p_event_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'not_found'); END IF;
  SELECT * INTO connection FROM public.ec8a_whatsapp_connections WHERE instance_id = event.instance_id AND connected FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'not_found'); END IF;
  PERFORM pg_advisory_xact_lock_shared(187682, connection.state_id);
  SELECT * INTO event FROM public.ec8a_whatsapp_messages WHERE id = p_event_id FOR UPDATE;
  SELECT * INTO outcome FROM public.whatsapp_election_result_changes WHERE message_id = event.id;
  IF FOUND THEN
    RETURN jsonb_build_object('outcome', 'saved', 'resultId', outcome.result_id, 'status', outcome.after_result->>'status', 'mode', outcome.after_result->>'result_mode', 'previousVotes', outcome.before_result->'changedVotes');
  END IF;

  SELECT state_mode.live_since INTO live_since FROM public.election_result_state_mode state_mode WHERE state_id = connection.state_id;
  mode := CASE WHEN live_since IS NULL THEN 'test' ELSE 'live' END;
  IF live_since IS NOT NULL AND (event.received_at < live_since OR
    coalesce((event.message->>'providerTimestamp')::bigint, 0) < floor(extract(epoch FROM live_since))) THEN
    RETURN jsonb_build_object('outcome', 'test_only');
  END IF;
  SELECT * INTO photo FROM public.ec8a_whatsapp_messages WHERE id = p_photo_id AND instance_id = event.instance_id;
  IF NOT FOUND OR photo.message->>'kind' <> 'photo' OR photo.draft IS NULL
    OR photo.received_at > event.received_at THEN
    RETURN jsonb_build_object('outcome', 'not_found');
  END IF;
  sender := event.message->>'senderId';
  IF sender IS NULL OR sender !~ '^234[789][0-9]{9}@c[.]us$'
    OR event.message->>'chatId' IS DISTINCT FROM sender
    OR photo.message->>'senderId' IS DISTINCT FROM sender
    OR photo.message->>'chatId' IS DISTINCT FROM sender THEN
    RETURN jsonb_build_object('outcome', 'unmatched');
  END IF;
  national_phone := substring(sender from 4 for 10);
  SELECT * INTO actor FROM public.agents
  WHERE state_id = connection.state_id AND role = 'pu_agent' AND lower(status) = 'active'
    AND phone IN ('0' || national_phone, '234' || national_phone, '+234' || national_phone)
    AND id = photo.matched_agent_id FOR SHARE;
  IF NOT FOUND OR EXISTS (
    SELECT 1 FROM public.agents other WHERE other.id <> actor.id AND other.state_id = actor.state_id
      AND other.role = 'pu_agent' AND lower(other.status) = 'active'
      AND other.phone IN ('0' || national_phone, '234' || national_phone, '+234' || national_phone)
  ) THEN RETURN jsonb_build_object('outcome', 'unmatched'); END IF;

  SELECT * INTO unit FROM public.polling_units WHERE id = actor.polling_units_id AND state_id = actor.state_id FOR SHARE;
  IF NOT FOUND THEN RETURN jsonb_build_object('outcome', 'unmatched'); END IF;
  codes := coalesce(
    regexp_match(trim(unit."puId"), '^0*([1-9][0-9]?)[[:space:]/-]+0*([1-9][0-9]?)[[:space:]/-]+0*([1-9][0-9]?)[[:space:]/-]+0*([1-9][0-9]{0,2})$'),
    regexp_match(trim(unit.pu_code), '^0*([1-9][0-9]?)[[:space:]/-]+0*([1-9][0-9]?)[[:space:]/-]+0*([1-9][0-9]?)[[:space:]/-]+0*([1-9][0-9]{0,2})$')
  );
  pooling_code := lpad(codes[1],2,'0') || '-' || lpad(codes[2],2,'0') || '-' || lpad(codes[3],2,'0') || '-' || lpad(codes[4],3,'0');
  IF pooling_code IS NULL OR photo.draft->>'pollingUnitCode' IS DISTINCT FROM pooling_code THEN
    RETURN jsonb_build_object('outcome', 'unmatched');
  END IF;
  IF live_since IS NOT NULL AND photo.draft->>'year' IS DISTINCT FROM extract(year FROM live_since AT TIME ZONE 'Africa/Lagos')::integer::text THEN
    RETURN jsonb_build_object('outcome', 'wrong_year');
  END IF;
  election := photo.draft->>'electionType';
  IF election IS NULL OR election NOT IN ('presidential','governorship','senate','house','state_house') THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;

  -- The same key serializes beginning, replacing and correcting this polling-unit result.
  PERFORM pg_advisory_xact_lock(hashtextextended(unit.id::text || '/' || election, 0));
  SELECT * INTO existing FROM public.election_results e
  WHERE e.polling_units_id = unit.id::text AND e.election_type = election FOR UPDATE;
  IF FOUND THEN
    SELECT * INTO previous_change FROM public.whatsapp_election_result_changes change
    WHERE change.result_id = existing.id ORDER BY change.saved_at DESC LIMIT 1;
    IF NOT FOUND OR existing.agent_id IS DISTINCT FROM actor.id OR existing.state_id IS DISTINCT FROM actor.state_id
      OR existing.results_json IS DISTINCT FROM previous_change.after_result
      OR existing.result_mode IS DISTINCT FROM mode THEN
      RETURN jsonb_build_object('outcome', 'exists');
    END IF;
    IF event.received_at <= (SELECT received_at FROM public.ec8a_whatsapp_messages WHERE id = previous_change.message_id) THEN
      RETURN jsonb_build_object('outcome', 'newer_result');
    END IF;
    previous_json := existing.results_json;
  END IF;

  IF p_party IS NULL THEN
    IF event.id <> photo.id OR p_image_url IS NULL THEN RETURN jsonb_build_object('outcome', 'invalid'); END IF;
    image_path := split_part(p_image_url, '/storage/v1/object/public/election-results/', 2);
    IF image_path NOT IN ('results/'||election||'/'||unit.id||'-'||election||'-whatsapp-'||photo.id||'.jpg',
      'results/'||election||'/'||unit.id||'-'||election||'-whatsapp-'||photo.id||'.png',
      'results/'||election||'/'||unit.id||'-'||election||'-whatsapp-'||photo.id||'.webp')
      OR NOT EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'election-results' AND name = image_path) THEN
      RETURN jsonb_build_object('outcome', 'invalid');
    END IF;
    result := photo.draft->'form';
  ELSE
    IF event.message->>'kind' <> 'text' OR existing.id IS NULL OR previous_change.photo_id IS DISTINCT FROM photo.id THEN
      RETURN jsonb_build_object('outcome', 'not_found');
    END IF;
    changed_party := upper(p_party);
    IF changed_party !~ '^[A-Z]{1,12}$' OR p_votes IS NULL OR p_votes < 0 THEN RETURN jsonb_build_object('outcome', 'invalid'); END IF;
    result := existing.results_json;
    SELECT (entry->>'votes_in_figures')::integer INTO prior_votes FROM jsonb_array_elements(result->'political_party_results') AS entry
      WHERE upper(entry->>'party') = changed_party;
    IF (p_old_votes IS NOT NULL AND p_old_votes IS DISTINCT FROM prior_votes) THEN
      RETURN jsonb_build_object('outcome', 'vote_changed', 'previousVotes', prior_votes);
    END IF;
    IF prior_votes IS NULL AND changed_party NOT IN ('A','AA','AAC','ADC','ADP','APC','APGA','APM','APP','BP','DLA','LP','NDC','NDP','NNPP','NRM','PDP','PRP','SDP','YP','YPP','ZLP') THEN
      RETURN jsonb_build_object('outcome', 'invalid_party');
    END IF;
    SELECT coalesce(jsonb_agg(entry ORDER BY ordinal), '[]'::jsonb) INTO parties
    FROM jsonb_array_elements(result->'political_party_results') WITH ORDINALITY AS entries(entry, ordinal)
    WHERE upper(entry->>'party') <> changed_party;
    result := jsonb_set(result, '{political_party_results}', parties || jsonb_build_array(jsonb_build_object('party', changed_party, 'votes_in_figures', p_votes)));
    previous_json := previous_json || jsonb_build_object('changedVotes', prior_votes);
    p_image_url := existing.image_url;
  END IF;

  IF jsonb_typeof(result) IS DISTINCT FROM 'object' OR jsonb_typeof(result->'political_party_results') IS DISTINCT FROM 'array' THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(result->'political_party_results') AS party
      GROUP BY upper(party->>'party') HAVING count(*) > 1) THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;
  valid_votes := (result->>'number_of_valid_votes')::integer;
  rejected_votes := (result->>'number_of_rejected_ballots')::integer;
  spoiled_ballots := (result->>'number_of_spoiled_ballot_papers')::integer;
  votes_cast := (result->>'total_votes_cast')::integer;
  accredited_voters := (result->>'number_of_accredited_voters')::integer;
  SELECT coalesce(sum((entry->>'votes_in_figures')::integer),0) INTO party_total FROM jsonb_array_elements(result->'political_party_results') AS entry;
  IF valid_votes IS NULL OR rejected_votes IS NULL OR spoiled_ballots IS NULL OR votes_cast IS NULL OR accredited_voters IS NULL THEN
    RETURN jsonb_build_object('outcome', 'invalid');
  END IF;
  IF party_total <> valid_votes OR valid_votes::bigint + rejected_votes + spoiled_ballots <> votes_cast THEN
    labels := array_append(labels,'math_error'); result_status := 'pending_review';
  END IF;
  IF votes_cast > accredited_voters OR party_total + rejected_votes + spoiled_ballots > accredited_voters THEN
    labels := array_append(labels,'over_voting'); result_status := 'disputed';
  END IF;
  result := result || jsonb_build_object('election_year', photo.draft->'year', 'result_mode', mode, 'status', result_status, 'tags', to_jsonb(labels));
  IF existing.id IS NULL THEN
    INSERT INTO public.election_results AS e (polling_units_id,election_type,results_json,total_valid,total_rejected,total_cast,image_url,agent_id,tags,status,state_id,local_governments_id,wards_id)
    VALUES (unit.id::text,election,result,valid_votes,rejected_votes,votes_cast,p_image_url,actor.id,labels,result_status,actor.state_id,unit.localgovernment_id,unit.ward_id)
    ON CONFLICT (polling_units_id,election_type) DO NOTHING RETURNING e.id INTO result_id;
    IF result_id IS NULL THEN RETURN jsonb_build_object('outcome', 'exists'); END IF;
  ELSE
    UPDATE public.election_results e SET results_json=result,total_valid=valid_votes,total_rejected=rejected_votes,total_cast=votes_cast,
      image_url=p_image_url,tags=labels,status=result_status WHERE e.id=existing.id RETURNING e.id INTO result_id;
  END IF;
  INSERT INTO public.whatsapp_election_result_changes(message_id,result_id,photo_id,agent_id,before_result,after_result)
  VALUES (event.id,result_id,photo.id,actor.id,previous_json,result);
  UPDATE public.ec8a_whatsapp_messages SET published_result_id=result_id WHERE id=event.id;
  RETURN jsonb_build_object('outcome','saved','resultId',result_id,'status',result_status,'mode',mode,'previousVotes',prior_votes);
EXCEPTION WHEN invalid_text_representation OR numeric_value_out_of_range THEN
  RETURN jsonb_build_object('outcome', 'invalid');
END;
$$;

REVOKE ALL ON FUNCTION public.save_whatsapp_election_result(uuid,uuid,text,text,integer,integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.save_whatsapp_election_result(uuid,uuid,text,text,integer,integer) TO service_role;

COMMIT;
