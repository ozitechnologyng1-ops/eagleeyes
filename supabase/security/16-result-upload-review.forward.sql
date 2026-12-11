BEGIN;

CREATE TABLE IF NOT EXISTS eagle_security.result_upload_reviews (
  result_id uuid PRIMARY KEY REFERENCES public.election_results(id) ON DELETE CASCADE,
  comment text NOT NULL CHECK (char_length(comment) BETWEEN 1 AND 500)
);

ALTER TABLE eagle_security.result_upload_reviews ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON eagle_security.result_upload_reviews FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION eagle_venue_api.record_result_upload_review(p_result_id uuid, p_review text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO pg_catalog
AS $$
DECLARE
  v_review text := regexp_replace(p_review, '^[[:space:]]+|[[:space:]]+$', '', 'g');
BEGIN
  IF v_review IS NULL OR char_length(v_review) NOT BETWEEN 1 AND 500 THEN
    RAISE EXCEPTION 'Enter a polling-unit review between 1 and 500 characters.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO eagle_security.result_upload_reviews (result_id, comment)
  SELECT result.id, v_review
  FROM public.election_results AS result
  JOIN public.get_current_agent_info() AS agent
    ON agent.out_id = result.agent_id
    AND agent.out_pu_id::text = result.polling_units_id
    AND agent.out_state_id = result.state_id
  WHERE result.id = p_result_id AND result.created_at = statement_timestamp()
    AND agent.out_role = 'pu_agent' AND result.state_id = 24;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'This account cannot add a review for this result.' USING ERRCODE = '42501';
  END IF;
END;
$$;

-- The insert still runs under the caller's election_results policies and existing venue triggers.
CREATE OR REPLACE FUNCTION public.submit_result_with_review(p_result jsonb, p_review text, p_reading jsonb)
RETURNS text
LANGUAGE plpgsql SECURITY INVOKER
SET search_path TO pg_catalog
AS $$
DECLARE
  v_result public.election_results;
  v_id uuid;
  v_status text;
BEGIN
  SELECT * INTO v_result FROM jsonb_populate_record(NULL::public.election_results, p_result);

  INSERT INTO public.election_results (
    polling_units_id, election_type, results_json, total_valid, total_rejected, total_cast,
    image_url, agent_id, tags, status, state_id, local_governments_id, wards_id, venue_reading, created_at
  )
  VALUES (
    v_result.polling_units_id, v_result.election_type, v_result.results_json,
    v_result.total_valid, v_result.total_rejected, v_result.total_cast, v_result.image_url,
    v_result.agent_id, v_result.tags, v_result.status, v_result.state_id,
    v_result.local_governments_id, v_result.wards_id, p_reading, statement_timestamp()
  )
  RETURNING id, venue_status INTO v_id, v_status;

  PERFORM eagle_venue_api.record_result_upload_review(v_id, p_review);
  RETURN v_status;
END;
$$;

CREATE OR REPLACE FUNCTION eagle_venue_api.list_pu_result_uploads_with_review(
  p_election_type text, p_venue_filter text, p_state_id integer,
  p_before_at timestamptz, p_before_id uuid
)
RETURNS TABLE (
  result_id uuid, agent_name text, polling_unit_name text, polling_unit_code text,
  uploaded_at timestamptz, venue_status text, state_id integer, state_name text, polling_unit_review text
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO pg_catalog
AS $$
  SELECT upload.*, review.comment
  FROM eagle_venue_api.list_pu_result_uploads(
    p_election_type, p_venue_filter, p_state_id, p_before_at, p_before_id
  ) AS upload
  LEFT JOIN eagle_security.result_upload_reviews AS review ON review.result_id = upload.result_id
  ORDER BY upload.uploaded_at DESC NULLS LAST, upload.result_id DESC;
$$;

CREATE OR REPLACE FUNCTION public.list_pu_result_uploads_with_review(
  p_election_type text, p_venue_filter text, p_state_id integer,
  p_before_at timestamptz, p_before_id uuid
)
RETURNS TABLE (
  result_id uuid, agent_name text, polling_unit_name text, polling_unit_code text,
  uploaded_at timestamptz, venue_status text, state_id integer, state_name text, polling_unit_review text
)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path TO pg_catalog
AS $$
  SELECT * FROM eagle_venue_api.list_pu_result_uploads_with_review(
    p_election_type, p_venue_filter, p_state_id, p_before_at, p_before_id
  );
$$;

REVOKE ALL ON FUNCTION eagle_venue_api.record_result_upload_review(uuid,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION eagle_venue_api.record_result_upload_review(uuid,text) TO anon, authenticated;
REVOKE ALL ON FUNCTION public.submit_result_with_review(jsonb,text,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_result_with_review(jsonb,text,jsonb) TO anon, authenticated;
REVOKE ALL ON FUNCTION eagle_venue_api.list_pu_result_uploads_with_review(text,text,integer,timestamptz,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION eagle_venue_api.list_pu_result_uploads_with_review(text,text,integer,timestamptz,uuid) TO anon, authenticated;
REVOKE ALL ON FUNCTION public.list_pu_result_uploads_with_review(text,text,integer,timestamptz,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_pu_result_uploads_with_review(text,text,integer,timestamptz,uuid) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
