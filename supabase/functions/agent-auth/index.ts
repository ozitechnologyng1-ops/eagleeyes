import { corsHeaders, requireAgent, serviceClient } from "../_shared/agent-session.ts";
import { createAgentAuthHandler, type AuthClient } from "./handler.ts";

function authClient(): AuthClient {
  const client = serviceClient();
  return {
    rpc: (name, args) => client.rpc(name, args),
    credential: (phone) =>
      client.from("agents").select("id,role,status,password_hash").eq("phone", phone).maybeSingle(),
    approvalCode: async (agentId) => {
      const { data } = await client
        .from("agent_approval_codes")
        .select("code")
        .eq("agent_id", agentId)
        .maybeSingle();
      return typeof data?.code === "string" ? data.code : null;
    },
  };
}
Deno.serve(createAgentAuthHandler({ corsHeaders, requireAgent, serviceClient: authClient }));
