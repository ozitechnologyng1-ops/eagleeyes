import "jsr:@supabase/functions-js/edge-runtime.d.ts";

import { authorizeAgentRequest } from "../_shared/agent-session.ts";
import { createAnalyzeResultHandler } from "./handler.ts";
import { normalizeCe8aCode, reviewCe8aAssignment } from "./form-identity.ts";

Deno.serve(
  createAnalyzeResultHandler(
    authorizeAgentRequest,
    () => Deno.env.get("OPENAI"),
    fetch,
    async ({ session: { agent }, client, body }, result) => {
      if (agent.role !== "pu_agent") return reviewCe8aAssignment(result, body.electionType);
      if (!agent.polling_units_id) return reviewCe8aAssignment(result, body.electionType, null);
      const { data: pu, error } = await client
        .from("polling_units")
        .select('"puId",pu_code,state_id')
        .eq("id", agent.polling_units_id)
        .maybeSingle();
      const code =
        error || !pu || (agent.state_id && agent.state_id !== pu.state_id)
          ? null
          : (normalizeCe8aCode(pu.puId) ?? normalizeCe8aCode(pu.pu_code));
      return reviewCe8aAssignment(result, body.electionType, code);
    },
  ),
);
