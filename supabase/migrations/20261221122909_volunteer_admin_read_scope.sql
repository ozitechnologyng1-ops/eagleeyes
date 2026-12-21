BEGIN;

DROP POLICY IF EXISTS volunteers_select_agents ON public.volunteers;
DROP POLICY IF EXISTS volunteers_select_admins ON public.volunteers;

GRANT SELECT ON public.volunteers TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_current_agent_info() TO anon, authenticated;

CREATE POLICY volunteers_select_admins
ON public.volunteers
FOR SELECT
TO anon, authenticated
USING (
  EXISTS (
    SELECT 1
    FROM public.get_current_agent_info() AS caller
    WHERE caller.out_role = 'national_admin'
       OR (
         caller.out_role = 'state_admin'
         AND caller.out_state_id = public.volunteers.state_id
       )
  )
);

COMMIT;
