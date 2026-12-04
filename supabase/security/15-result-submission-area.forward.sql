BEGIN;

ALTER TABLE eagle_security.result_venue_checks
  ADD COLUMN IF NOT EXISTS submission_area text;

-- Resolve a nearby ward using the mapped register. A nearby point only supports an approximate label.
CREATE OR REPLACE FUNCTION eagle_venue_api.record_result_submission_area(
  p_result_id uuid, p_reading jsonb
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO pg_catalog
AS $$
DECLARE
  v_lat double precision;
  v_lon double precision;
  v_area text;
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM eagle_security.result_venue_checks AS venue
    JOIN public.get_current_agent_info() AS agent
      ON agent.out_id = venue.agent_id AND agent.out_pu_id = venue.polling_unit_id
    JOIN public.election_results AS result ON result.id = venue.result_id
    WHERE venue.result_id = p_result_id AND venue.status = 'outside_venue'
      AND venue.submission_area IS NULL AND agent.out_role = 'pu_agent' AND agent.out_state_id = 24
      AND result.created_at = statement_timestamp()
  ) OR public.check_result_venue(p_reading) IS DISTINCT FROM 'outside_venue' THEN
    RETURN;
  END IF;

  v_lat := (p_reading->>'latitude')::double precision;
  v_lon := (p_reading->>'longitude')::double precision;

  SELECT 'Near ' || concat_ws(' · ', initcap(nullif(btrim(ward.name), '')),
    initcap(nullif(btrim(lga.name), '')), 'Lagos')
    INTO v_area
  FROM public.polling_units AS pu
  JOIN public.wards AS ward
    ON ward.id = pu.ward_id AND ward.state_id = 24 AND ward.localgovernment_id = pu.localgovernment_id
  JOIN public.local_governments AS lga ON lga.id = pu.localgovernment_id AND lga.state_id = 24
  CROSS JOIN LATERAL (
    SELECT
      CASE WHEN btrim(pu.lattitude) ~ '^[+-]?[0-9]{1,3}([.][0-9]{1,18})?$'
        THEN btrim(pu.lattitude)::double precision END AS latitude,
      CASE WHEN btrim(pu.longitude) ~ '^[+-]?[0-9]{1,3}([.][0-9]{1,18})?$'
        THEN btrim(pu.longitude)::double precision END AS longitude
  ) AS coordinates
  WHERE pu.state_id = 24 AND nullif(btrim(ward.name), '') IS NOT NULL
    AND coordinates.latitude BETWEEN 0 AND 90 AND coordinates.longitude BETWEEN -180 AND 180
    AND (coordinates.latitude <> 0 OR coordinates.longitude <> 0)
    -- 112 km per degree is a conservative upper bound for local distance.
    AND point(coordinates.latitude, coordinates.longitude) <-> point(v_lat, v_lon) <= 1.0 / 112.0
  ORDER BY point(coordinates.latitude, coordinates.longitude) <-> point(v_lat, v_lon), pu.id
  LIMIT 1;

  IF v_area IS NOT NULL THEN
    UPDATE eagle_security.result_venue_checks
    SET submission_area = v_area
    WHERE result_id = p_result_id AND submission_area IS NULL;
  END IF;
END;
$$;

-- Keep the existing INSERT policies, uniqueness checks, and location/credit triggers in effect.
CREATE OR REPLACE FUNCTION public.submit_result_with_location(p_result jsonb, p_reading jsonb)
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

  IF v_status = 'outside_venue' THEN
    PERFORM eagle_venue_api.record_result_submission_area(v_id, p_reading);
  END IF;

  RETURN v_status;
END;
$$;

CREATE OR REPLACE FUNCTION eagle_venue_api.list_pu_result_uploads_with_area(
  p_election_type text, p_venue_filter text, p_state_id integer,
  p_before_at timestamptz, p_before_id uuid
)
RETURNS TABLE (
  result_id uuid, agent_name text, polling_unit_name text, polling_unit_code text,
  uploaded_at timestamptz, venue_status text, state_id integer, state_name text, submission_area text
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO pg_catalog
AS $$
  SELECT upload.*, venue.submission_area
  FROM eagle_venue_api.list_pu_result_uploads(
    p_election_type, p_venue_filter, p_state_id, p_before_at, p_before_id
  ) AS upload
  LEFT JOIN eagle_security.result_venue_checks AS venue
    ON venue.result_id = upload.result_id AND upload.venue_status = 'outside_venue'
  ORDER BY upload.uploaded_at DESC NULLS LAST, upload.result_id DESC;
$$;

CREATE OR REPLACE FUNCTION public.list_pu_result_uploads_with_area(
  p_election_type text, p_venue_filter text, p_state_id integer,
  p_before_at timestamptz, p_before_id uuid
)
RETURNS TABLE (
  result_id uuid, agent_name text, polling_unit_name text, polling_unit_code text,
  uploaded_at timestamptz, venue_status text, state_id integer, state_name text, submission_area text
)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path TO pg_catalog
AS $$
  SELECT * FROM eagle_venue_api.list_pu_result_uploads_with_area(
    p_election_type, p_venue_filter, p_state_id, p_before_at, p_before_id
  );
$$;

REVOKE ALL ON FUNCTION eagle_venue_api.record_result_submission_area(uuid,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION eagle_venue_api.record_result_submission_area(uuid,jsonb) TO anon, authenticated;
REVOKE ALL ON FUNCTION public.submit_result_with_location(jsonb,jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_result_with_location(jsonb,jsonb) TO anon, authenticated;
REVOKE ALL ON FUNCTION eagle_venue_api.list_pu_result_uploads_with_area(text,text,integer,timestamptz,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION eagle_venue_api.list_pu_result_uploads_with_area(text,text,integer,timestamptz,uuid) TO anon, authenticated;
REVOKE ALL ON FUNCTION public.list_pu_result_uploads_with_area(text,text,integer,timestamptz,uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_pu_result_uploads_with_area(text,text,integer,timestamptz,uuid) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
