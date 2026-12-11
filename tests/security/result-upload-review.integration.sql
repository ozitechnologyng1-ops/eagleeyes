-- Run against an empty, disposable PostgreSQL database only.
-- psql -X -v ON_ERROR_STOP=1 -v eagle_isolated_fixture=1 -f tests/security/result-upload-review.integration.sql
\if :{?eagle_isolated_fixture}
\else
  \echo This test requires an isolated fixture database.
  \quit
\endif

CREATE ROLE anon;
CREATE ROLE authenticated;
CREATE SCHEMA storage;
CREATE TABLE storage.objects (bucket_id text, name text);
CREATE TABLE public.states (id integer PRIMARY KEY, name text);
CREATE TABLE public.local_governments (id integer PRIMARY KEY, state_id integer, name text);
CREATE TABLE public.wards (id integer PRIMARY KEY, localgovernment_id integer, state_id integer, name text);
CREATE TABLE public.polling_units (
  id integer PRIMARY KEY, name text, "puId" text, state_id integer,
  localgovernment_id integer, ward_id integer, lattitude text, longitude text
);
CREATE TABLE public.agents (id uuid PRIMARY KEY, name text, role text);
CREATE TABLE public.election_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), polling_units_id text, election_type text,
  agent_id uuid, state_id integer, image_url text, created_at timestamptz DEFAULT now(),
  results_json jsonb, total_valid int, total_rejected int, total_cast int, tags text[], status text,
  local_governments_id int, wards_id int, UNIQUE (polling_units_id,election_type)
);
CREATE FUNCTION public.get_current_agent_info()
RETURNS TABLE (out_id uuid, out_role text, out_state_id integer, out_lga_id integer, out_ward_id integer, out_pu_id integer)
LANGUAGE sql STABLE AS $$
  SELECT '00000000-0000-4000-8000-000000000001'::uuid, current_setting('fixture.role',true),
    coalesce(nullif(current_setting('fixture.state',true),''),'24')::int,
    1, coalesce(nullif(current_setting('fixture.ward',true),''),'1')::int, 101
  WHERE current_setting('fixture.role',true) IN ('pu_agent', 'state_admin', 'national_admin', 'lga_admin', 'ward_admin')
$$;
GRANT SELECT ON public.election_results, public.polling_units TO anon;
GRANT INSERT ON public.election_results TO anon;
ALTER TABLE election_results ENABLE ROW LEVEL SECURITY;
CREATE POLICY fixture_public_read ON election_results FOR SELECT TO anon USING (true);
CREATE POLICY fixture_pu_insert ON election_results FOR INSERT TO anon WITH CHECK (
  EXISTS (SELECT 1 FROM public.get_current_agent_info() AS agent
    WHERE agent.out_role='pu_agent' AND agent.out_id=agent_id AND agent.out_pu_id::text=polling_units_id
      AND agent.out_state_id=state_id)
);
INSERT INTO states VALUES (24, 'Lagos'), (27, 'Ogun');
INSERT INTO local_governments VALUES (1,24,'Fixture LGA One'), (2,24,'ETI-OSA'), (3,27,'Fixture Ogun');
INSERT INTO wards VALUES (1,1,24,'Assigned ward'), (2,2,24,'LEKKI/IKATE AND ENVIRONS'), (3,3,27,'Out of scope');
INSERT INTO polling_units VALUES
  (101,'Assigned PU','24-01-02-001',24,1,1,'6.5','3.4'),
  (102,'Approximate reference','24-02-02-001',24,2,2,'6.52','3.41'),
  (103,'Bad reference','24-02-02-002',24,2,2,'invalid','3.41'),
  (104,'Different state','27-01-01-001',27,3,3,'6.52','3.41001');
INSERT INTO agents VALUES ('00000000-0000-4000-8000-000000000001','Fixture agent','pu_agent');

\ir '../../supabase/security/14-result-venue-verification.forward.sql'
\ir '../../supabase/security/16-result-upload-review.forward.sql'

SET ROLE anon;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.list_pu_result_uploads_with_review('governorship','all',24,NULL,NULL))
    THEN RAISE EXCEPTION 'An unsigned request got report rows'; END IF;
END $$;

SET fixture.role = 'pu_agent';
DO $$
DECLARE
  source jsonb := '{"polling_units_id":"101","agent_id":"00000000-0000-4000-8000-000000000001","state_id":24,"results_json":{"total":28}}';
  reading jsonb := jsonb_build_object('latitude',6.52,'longitude',3.41,'accuracy',10,
    'capturedAt',extract(epoch FROM statement_timestamp()) * 1000);
  venue_status text;
BEGIN
  venue_status := public.submit_result_with_review(
    source || '{"election_type":"governorship"}', E'  Counting went smoothly.\nThere was a short delay.  ', reading);
  IF venue_status IS DISTINCT FROM 'outside_venue'
    THEN RAISE EXCEPTION 'Submitting a review changed the radius check'; END IF;

  BEGIN
    PERFORM public.submit_result_with_review(source || '{"election_type":"house"}',repeat('x',501),NULL);
    RAISE EXCEPTION 'An oversized comment was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.submit_result_with_review(source || '{"election_type":"senate"}',E' \n\t  ',NULL);
    RAISE EXCEPTION 'A blank comment was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
  BEGIN
    PERFORM public.submit_result_with_review(source || '{"election_type":"house","polling_units_id":"102"}','Wrong scope',NULL);
    RAISE EXCEPTION 'Review submission bypassed the existing result insert policy';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM public.list_pu_result_uploads_with_review('governorship','all',24,NULL,NULL))
    THEN RAISE EXCEPTION 'A polling-unit agent got administrative report rows'; END IF;
  IF EXISTS (SELECT 1 FROM public.election_results WHERE results_json::text LIKE '%Counting went smoothly%')
    THEN RAISE EXCEPTION 'The review was stored in publicly readable result data'; END IF;
  IF EXISTS (SELECT 1 FROM public.election_results WHERE election_type IN ('house','senate'))
    THEN RAISE EXCEPTION 'A rejected review left a result behind'; END IF;
END $$;

INSERT INTO election_results (polling_units_id,election_type,agent_id,state_id)
VALUES ('101','presidential','00000000-0000-4000-8000-000000000001',24);

SET fixture.role = 'ward_admin';
DO $$
BEGIN
  IF (SELECT polling_unit_review FROM public.list_pu_result_uploads_with_review('governorship','outside_venue',24,NULL,NULL))
    IS DISTINCT FROM E'Counting went smoothly.\nThere was a short delay.'
    THEN RAISE EXCEPTION 'The assigned ward did not receive the review'; END IF;
  IF EXISTS (SELECT 1 FROM public.list_pu_result_uploads_with_review('presidential','all',24,NULL,NULL) WHERE polling_unit_review IS NOT NULL)
    THEN RAISE EXCEPTION 'A submission without a comment acquired a review'; END IF;
END $$;

SET fixture.ward = '2';
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.list_pu_result_uploads_with_review('governorship','all',24,NULL,NULL))
    THEN RAISE EXCEPTION 'The wrong ward received a review'; END IF;
END $$;
SET fixture.role = 'national_admin';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.list_pu_result_uploads_with_review('governorship','all',24,NULL,NULL)
    WHERE polling_unit_review IS NOT NULL)
    THEN RAISE EXCEPTION 'The national admin did not receive the review'; END IF;
END $$;
RESET ROLE;

\ir '../../supabase/security/16-result-upload-review.rollback.sql'
DO $$ BEGIN
  IF (SELECT count(*) FROM eagle_security.result_upload_reviews) <> 1
    THEN RAISE EXCEPTION 'Rollback lost the saved review'; END IF;
  IF (SELECT count(*) FROM public.election_results) <> 2
    THEN RAISE EXCEPTION 'Rollback changed saved election results'; END IF;
END $$;
SELECT 'Private reviews, role scope, optional uploads and rollback passed' AS verification;
