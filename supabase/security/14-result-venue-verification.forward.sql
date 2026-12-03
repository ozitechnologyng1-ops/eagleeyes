BEGIN;

CREATE SCHEMA IF NOT EXISTS eagle_security;
CREATE SCHEMA IF NOT EXISTS eagle_venue_api;
REVOKE ALL ON SCHEMA eagle_venue_api FROM PUBLIC;
GRANT USAGE ON SCHEMA eagle_venue_api TO anon, authenticated;

ALTER TABLE public.election_results
  ADD COLUMN IF NOT EXISTS venue_status text NOT NULL DEFAULT 'not_checked'
    CHECK (venue_status IN ('not_checked', 'verified', 'outside_venue', 'uncertain', 'missing_venue', 'stale', 'invalid')),
  ADD COLUMN IF NOT EXISTS venue_reading jsonb
    CHECK (venue_reading IS NULL);

-- Keep credits after a result or agent is deleted so a replacement cannot earn twice.
CREATE TABLE IF NOT EXISTS eagle_security.result_venue_credits (
  polling_unit_id integer NOT NULL,
  election_type text NOT NULL,
  agent_id uuid NOT NULL,
  result_id uuid NOT NULL UNIQUE,
  amount_kobo integer NOT NULL CHECK (amount_kobo > 0),
  credited_at timestamptz NOT NULL DEFAULT pg_catalog.statement_timestamp(),
  PRIMARY KEY (polling_unit_id, election_type)
);

ALTER TABLE eagle_security.result_venue_credits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON eagle_security.result_venue_credits FROM PUBLIC, anon, authenticated;

CREATE TABLE IF NOT EXISTS eagle_security.result_venue_checks (
  result_id uuid PRIMARY KEY REFERENCES public.election_results(id) ON DELETE CASCADE,
  polling_unit_id integer NOT NULL,
  election_type text NOT NULL,
  agent_id uuid NOT NULL,
  image_url text,
  status text NOT NULL CHECK (status IN ('verified', 'outside_venue', 'uncertain', 'missing_venue'))
);

ALTER TABLE eagle_security.result_venue_checks ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON eagle_security.result_venue_checks FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.check_result_venue(p_reading jsonb)
RETURNS text
LANGUAGE plpgsql STABLE SECURITY INVOKER
SET search_path TO pg_catalog
AS $$
DECLARE
  v_lat_text text;
  v_lon_text text;
  v_venue_lat numeric;
  v_venue_lon numeric;
  v_lat numeric;
  v_lon numeric;
  v_accuracy numeric;
  v_captured_ms numeric;
  v_now_ms numeric := extract(epoch FROM pg_catalog.statement_timestamp()) * 1000;
  v_haversine double precision;
  v_distance double precision;
  v_radius constant integer := 150;
BEGIN
  IF p_reading IS NULL THEN
    RETURN 'not_checked';
  END IF;

  SELECT btrim(pu.lattitude), btrim(pu.longitude)
    INTO v_lat_text, v_lon_text
    FROM public.get_current_agent_info() AS agent
    LEFT JOIN public.polling_units AS pu
      ON pu.id = agent.out_pu_id AND pu.state_id = agent.out_state_id
    WHERE agent.out_role = 'pu_agent' AND agent.out_state_id = 24;

  IF NOT FOUND THEN
    RETURN 'not_checked';
  END IF;

  IF jsonb_typeof(p_reading) IS DISTINCT FROM 'object'
    OR jsonb_typeof(p_reading->'latitude') IS DISTINCT FROM 'number'
    OR jsonb_typeof(p_reading->'longitude') IS DISTINCT FROM 'number'
    OR jsonb_typeof(p_reading->'accuracy') IS DISTINCT FROM 'number'
    OR jsonb_typeof(p_reading->'capturedAt') IS DISTINCT FROM 'number'
  THEN
    RETURN 'invalid';
  END IF;

  v_lat := (p_reading->>'latitude')::numeric;
  v_lon := (p_reading->>'longitude')::numeric;
  v_accuracy := (p_reading->>'accuracy')::numeric;
  v_captured_ms := (p_reading->>'capturedAt')::numeric;
  IF v_lat NOT BETWEEN -90 AND 90 OR v_lon NOT BETWEEN -180 AND 180 OR v_accuracy < 0 THEN
    RETURN 'invalid';
  END IF;
  IF v_captured_ms < v_now_ms - 180000 OR v_captured_ms > v_now_ms + 15000 THEN
    RETURN 'stale';
  END IF;

  -- These columns are text in the live register. Ignore blanks and malformed coordinates.
  IF v_lat_text IS NULL OR v_lon_text IS NULL
    OR v_lat_text !~ '^[+-]?[0-9]{1,3}(\.[0-9]{1,18})?$'
    OR v_lon_text !~ '^[+-]?[0-9]{1,3}(\.[0-9]{1,18})?$'
  THEN
    RETURN 'missing_venue';
  END IF;

  v_venue_lat := v_lat_text::numeric;
  v_venue_lon := v_lon_text::numeric;
  IF v_venue_lat NOT BETWEEN -90 AND 90 OR v_venue_lon NOT BETWEEN -180 AND 180
    OR (v_venue_lat = 0 AND v_venue_lon = 0)
  THEN
    RETURN 'missing_venue';
  END IF;

  IF v_accuracy > 50 THEN
    RETURN 'uncertain';
  END IF;

  v_haversine := power(sin(radians((v_lat - v_venue_lat)::double precision) / 2), 2)
    + cos(radians(v_venue_lat::double precision)) * cos(radians(v_lat::double precision))
    * power(sin(radians((v_lon - v_venue_lon)::double precision) / 2), 2);
  v_distance := 2 * 6371008.8 * asin(sqrt(least(1, greatest(0, v_haversine))));

  IF v_distance + v_accuracy <= v_radius THEN
    RETURN 'verified';
  ELSIF v_distance - v_accuracy > v_radius THEN
    RETURN 'outside_venue';
  END IF;
  RETURN 'uncertain';
END;
$$;

REVOKE ALL ON FUNCTION public.check_result_venue(jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_result_venue(jsonb) TO anon, authenticated;

CREATE OR REPLACE FUNCTION eagle_security.set_result_venue_status()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER
SET search_path TO pg_catalog
AS $$
DECLARE
  v_reading jsonb := NEW.venue_reading;
  v_status text;
BEGIN
  NEW.venue_reading := NULL;
  NEW.venue_status := 'not_checked';

  IF TG_OP = 'INSERT' AND v_reading IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.get_current_agent_info() AS agent
    WHERE agent.out_role = 'pu_agent'
      AND agent.out_id = NEW.agent_id
      AND agent.out_pu_id::text = NEW.polling_units_id
      AND agent.out_state_id = NEW.state_id
  ) THEN
    v_status := public.check_result_venue(v_reading);
    IF v_status IN ('verified', 'outside_venue', 'uncertain', 'missing_venue') THEN
      NEW.venue_status := v_status;
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION eagle_security.record_result_venue_check()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER
SET search_path TO pg_catalog
AS $$
DECLARE
  v_object_name text := split_part(NEW.image_url, '/storage/v1/object/public/election-results/', 2);
BEGIN
  INSERT INTO eagle_security.result_venue_checks
    (result_id, polling_unit_id, election_type, agent_id, image_url, status)
  VALUES (NEW.id, NEW.polling_units_id::integer, NEW.election_type, NEW.agent_id, NEW.image_url, NEW.venue_status);

  IF NEW.venue_status = 'verified'
    AND NEW.election_type IN ('presidential', 'senate', 'house', 'governorship', 'state_house')
    AND starts_with(v_object_name, 'results/' || NEW.election_type || '/' || NEW.polling_units_id || '-' || NEW.election_type || '-')
    AND EXISTS (SELECT 1 FROM storage.objects WHERE bucket_id = 'election-results' AND name = v_object_name)
  THEN
    INSERT INTO eagle_security.result_venue_credits
      (polling_unit_id, election_type, agent_id, result_id, amount_kobo)
    VALUES (NEW.polling_units_id::integer, NEW.election_type, NEW.agent_id, NEW.id, 1000)
    ON CONFLICT DO NOTHING;
  END IF;

  -- The submitting agent receives the computed status in INSERT RETURNING.
  -- Only the private review table retains it because election results have public SELECT access.
  UPDATE public.election_results SET venue_status = 'not_checked' WHERE id = NEW.id;
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION eagle_security.set_result_venue_status() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION eagle_security.record_result_venue_check() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS set_result_venue_status ON public.election_results;
CREATE TRIGGER set_result_venue_status
BEFORE INSERT OR UPDATE ON public.election_results
FOR EACH ROW EXECUTE FUNCTION eagle_security.set_result_venue_status();

-- Remove the upload gate if the earlier mandatory design was used in a test database.
DROP TRIGGER IF EXISTS verify_lagos_result_venue_required ON public.election_results;

DROP TRIGGER IF EXISTS record_result_venue_check ON public.election_results;
CREATE TRIGGER record_result_venue_check
AFTER INSERT ON public.election_results
FOR EACH ROW WHEN (NEW.venue_status IN ('verified', 'outside_venue', 'uncertain', 'missing_venue'))
EXECUTE FUNCTION eagle_security.record_result_venue_check();

CREATE OR REPLACE FUNCTION eagle_venue_api.list_pu_result_uploads(
  p_election_type text, p_venue_filter text, p_state_id integer,
  p_before_at timestamptz, p_before_id uuid
)
RETURNS TABLE (
  result_id uuid, agent_name text, polling_unit_name text, polling_unit_code text,
  uploaded_at timestamptz, venue_status text, state_id integer, state_name text
)
LANGUAGE sql STABLE SECURITY DEFINER
SET search_path TO pg_catalog
AS $$
  SELECT
    result.id, coalesce(nullif(btrim(agent.name), ''), 'Unnamed agent'),
    pu.name, pu."puId", result.created_at, coalesce(venue.status, 'not_checked'),
    pu.state_id, coalesce(state.name, 'State ' || pu.state_id::text)
  FROM public.get_current_agent_info() AS reviewer
  JOIN public.polling_units AS pu ON reviewer.out_role = 'national_admin'
    OR (
      reviewer.out_state_id = 24 AND pu.state_id = reviewer.out_state_id
      AND (
        reviewer.out_role = 'state_admin'
        OR (reviewer.out_role = 'lga_admin' AND pu.localgovernment_id = reviewer.out_lga_id)
        OR (reviewer.out_role = 'ward_admin' AND pu.ward_id = reviewer.out_ward_id)
      )
    )
  LEFT JOIN public.states AS state ON state.id = pu.state_id
  JOIN public.election_results AS result ON result.polling_units_id = pu.id::text AND result.state_id = pu.state_id
  JOIN public.agents AS agent ON agent.id = result.agent_id AND agent.role = 'pu_agent'
  LEFT JOIN eagle_security.result_venue_checks AS venue ON venue.result_id = result.id
    AND venue.polling_unit_id = pu.id
    AND venue.election_type = result.election_type
    AND venue.agent_id = result.agent_id
    AND venue.image_url IS NOT DISTINCT FROM result.image_url
  WHERE p_election_type IN ('presidential', 'senate', 'house', 'governorship', 'state_house')
    AND result.election_type = p_election_type
    AND (p_state_id IS NULL OR pu.state_id = p_state_id)
    AND (
      (p_before_at IS NULL AND p_before_id IS NULL)
      OR (
        p_before_at IS NOT NULL AND p_before_id IS NOT NULL
        AND (result.created_at, result.id) < (p_before_at, p_before_id)
      )
    )
    AND (
      p_venue_filter = 'all'
      OR (p_venue_filter IN ('verified', 'outside_venue') AND venue.status = p_venue_filter)
      OR (p_venue_filter = 'review' AND pu.state_id = 24 AND coalesce(venue.status, 'not_checked') IN ('uncertain', 'missing_venue', 'not_checked'))
    )
  ORDER BY result.created_at DESC NULLS LAST, result.id DESC
  LIMIT 26;
$$;

CREATE OR REPLACE FUNCTION public.list_pu_result_uploads(
  p_election_type text, p_venue_filter text, p_state_id integer,
  p_before_at timestamptz, p_before_id uuid
)
RETURNS TABLE (
  result_id uuid, agent_name text, polling_unit_name text, polling_unit_code text,
  uploaded_at timestamptz, venue_status text, state_id integer, state_name text
)
LANGUAGE sql STABLE SECURITY INVOKER
SET search_path TO pg_catalog
AS $$
  SELECT * FROM eagle_venue_api.list_pu_result_uploads(p_election_type, p_venue_filter, p_state_id, p_before_at, p_before_id);
$$;

REVOKE ALL ON FUNCTION eagle_venue_api.list_pu_result_uploads(text, text, integer, timestamptz, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION eagle_venue_api.list_pu_result_uploads(text, text, integer, timestamptz, uuid) TO anon, authenticated;
REVOKE ALL ON FUNCTION public.list_pu_result_uploads(text, text, integer, timestamptz, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.list_pu_result_uploads(text, text, integer, timestamptz, uuid) TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
