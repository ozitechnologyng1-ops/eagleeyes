-- Run against an empty, disposable PostgreSQL database only.
-- psql -X -v ON_ERROR_STOP=1 -v eagle_isolated_fixture=1 -f tests/security/result-submission-area.integration.sql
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
\ir '../../supabase/security/15-result-submission-area.forward.sql'

SET ROLE anon;
SET fixture.role = 'pu_agent';
DO $$
DECLARE
  source jsonb := '{"polling_units_id":"101","agent_id":"00000000-0000-4000-8000-000000000001","state_id":24}';
  reading jsonb := jsonb_build_object('latitude',6.52,'longitude',3.41,'accuracy',10,
    'capturedAt',extract(epoch FROM statement_timestamp()) * 1000);
BEGIN
  IF public.submit_result_with_location(source || '{"election_type":"governorship"}', reading)
    <> 'outside_venue' THEN RAISE EXCEPTION 'Outside result did not submit'; END IF;
  IF public.submit_result_with_location(source || '{"election_type":"house"}',reading || '{"latitude":7.1}')
    <> 'outside_venue' THEN RAISE EXCEPTION 'Unmapped result did not submit'; END IF;
  IF public.submit_result_with_location(source || '{"election_type":"senate"}',reading || '{"latitude":6.5,"longitude":3.4}')
    <> 'verified' THEN RAISE EXCEPTION 'Inside result did not submit'; END IF;
  IF public.submit_result_with_location(source || '{"election_type":"presidential"}',NULL)
    <> 'not_checked' THEN RAISE EXCEPTION 'Result without reading did not submit'; END IF;
  BEGIN
    PERFORM public.submit_result_with_location(source || '{"election_type":"governorship","polling_units_id":"102"}',reading);
    RAISE EXCEPTION 'Cross-jurisdiction insert bypassed RLS';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF EXISTS (SELECT 1 FROM public.list_pu_result_uploads_with_area('governorship','all',24,NULL,NULL))
    THEN RAISE EXCEPTION 'PU agent got admin report rows'; END IF;
END $$;

SET fixture.role = 'ward_admin';
DO $$
BEGIN
  IF (SELECT submission_area FROM public.list_pu_result_uploads_with_area('governorship','all',24,NULL,NULL))
    IS DISTINCT FROM 'Near Lekki/Ikate And Environs · Eti-Osa · Lagos'
    THEN RAISE EXCEPTION 'Authorized admin did not see saved area'; END IF;
  IF EXISTS (SELECT 1 FROM public.list_pu_result_uploads_with_area('house','all',24,NULL,NULL) WHERE submission_area IS NOT NULL)
    THEN RAISE EXCEPTION 'Unmapped point was mislabeled'; END IF;
  IF EXISTS (SELECT 1 FROM public.list_pu_result_uploads_with_area('senate','all',24,NULL,NULL) WHERE submission_area IS NOT NULL)
    THEN RAISE EXCEPTION 'Inside result disclosed an area'; END IF;
END $$;
SET fixture.ward = '2';
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM public.list_pu_result_uploads_with_area('governorship','all',24,NULL,NULL))
    THEN RAISE EXCEPTION 'Viewing the approximate area expanded the reviewer scope'; END IF;
END $$;
SET fixture.role = 'national_admin';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.list_pu_result_uploads_with_area('governorship','outside_venue',24,NULL,NULL) WHERE submission_area IS NOT NULL)
    THEN RAISE EXCEPTION 'National report did not show area'; END IF;
END $$;
RESET ROLE;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM election_results WHERE venue_reading IS NOT NULL)
    THEN RAISE EXCEPTION 'Device coordinates persisted'; END IF;
END $$;
\ir '../../supabase/security/15-result-submission-area.rollback.sql'
DO $$ BEGIN
  IF (SELECT count(*) FROM eagle_security.result_venue_checks WHERE submission_area IS NOT NULL) <> 1
    THEN RAISE EXCEPTION 'Rollback lost stored area'; END IF;
  IF (SELECT count(*) FROM election_results) <> 4
    THEN RAISE EXCEPTION 'Rollback changed election results'; END IF;
  IF to_regprocedure('public.list_pu_result_uploads_with_area(text,text,integer,timestamptz,uuid)') IS NOT NULL
    OR to_regprocedure('public.submit_result_with_location(jsonb,jsonb)') IS NOT NULL
    THEN RAISE EXCEPTION 'Area endpoints are still available'; END IF;
END $$;
SET ROLE anon;
DO $$ BEGIN
  IF (SELECT venue_status FROM public.list_pu_result_uploads('governorship','all',24,NULL,NULL))
    IS DISTINCT FROM 'outside_venue'
    THEN RAISE EXCEPTION 'The original radius status is unavailable after rollback'; END IF;
END $$;
SET fixture.role = 'pu_agent';
INSERT INTO election_results (polling_units_id,election_type,agent_id,state_id)
VALUES ('101','state_house','00000000-0000-4000-8000-000000000001',24);
RESET ROLE;
SELECT 'Upload area, permission checks, fallback states and rollback passed' AS verification;
