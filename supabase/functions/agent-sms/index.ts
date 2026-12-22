import { authorizeAgentRequest } from "../_shared/agent-session.ts";
import { createSmsService, loginMessage, smsStore } from "../_shared/agent-sms.ts";
import { canManageAgent, verifyPassword } from "../_shared/agent-security.ts";
import { EgabConfigError, EgabError } from "../_shared/egab.ts";
import {
  DEFAULT_KUDISMS_SENDER_ID,
  KudiSmsConfigError,
  recordKudiSmsLog,
} from "../_shared/kudisms.ts";
// EGAB browser-routed dispatch disabled while KudiSMS is active
// import { prepareBrowserSms } from "../_shared/browser-sms.ts";
// import { egabConfig, createEgabClient } from "../_shared/egab.ts";

Deno.serve(async (req: Request) => {
  // Reuse the existing ten-per-minute admin rate limit without changing auth/RLS.
  const access = await authorizeAgentRequest(req, "agent-admin");
  if (access instanceof Response) return access;
  const { headers, client, session, body } = access;
  const reply = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { ...headers, "Content-Type": "application/json" },
    });
  try {
    if (body.action === "check") {
      if (!["national_admin", "state_admin"].includes(session.agent.role))
        return reply({ error: "Administrator access required" }, 403);
      const tokenConfigured = Boolean(Deno.env.get("KUDISMS_TOKEN")?.trim());
      const senderId = Deno.env.get("KUDISMS_SENDER_ID")?.trim() || DEFAULT_KUDISMS_SENDER_ID;
      return reply({
        configured: tokenConfigured,
        authenticated: tokenConfigured,
        provider: "kudisms",
        senderId,
      });
    }
    const sms = createSmsService(smsStore(client), (key) =>
      key === "SMS_PROVIDER" ? Deno.env.get(key) || "kudisms" : Deno.env.get(key),
    );
    if (body.action === "test" && typeof body.to === "string" && typeof body.id === "string") {
      if (!["national_admin", "state_admin"].includes(session.agent.role))
        return reply({ error: "Administrator access required" }, 403);
      const testMessage = "EagleEye SMS configuration test.";
      const result = await sms.submit(body.id, session.agent.id, null, body.to, testMessage);
      await recordKudiSmsLog(client, {
        id: body.id,
        recipient: body.to,
        message: testMessage,
        result,
        metadata: { type: "admin_test_sms", test: true },
      });
      return reply({ sms: result });
    }
    if (
      body.action === "send" &&
      typeof body.to === "string" &&
      typeof body.message === "string" &&
      typeof body.id === "string"
    ) {
      if (session.agent.role === "pu_agent") {
        return reply({ error: "Coordinator or administrator access required" }, 403);
      }
      const targetAgentId =
        typeof body.agentId === "string" &&
        /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(body.agentId)
          ? body.agentId
          : null;
      if (targetAgentId) {
        const target = await client
          .from("agents")
          .select("id,role,status,state_id,local_governments_id,wards_id,polling_units_id")
          .eq("id", targetAgentId)
          .maybeSingle();
        if (target.error || !target.data || !canManageAgent(session.agent, target.data)) {
          return reply({ error: "SMS target outside your jurisdiction" }, 403);
        }
      }
      const result = await sms.submit(
        body.id,
        session.agent.id,
        targetAgentId,
        body.to,
        body.message,
      );
      await recordKudiSmsLog(client, {
        id: body.id,
        recipient: body.to,
        message: body.message,
        result,
        metadata: { agent_id: targetAgentId, type: "custom_agent_sms" },
      });
      return reply({ sms: result });
    }
    if (
      (body.action === "status" || body.action === "retryCredentials") &&
      typeof body.id === "string"
    ) {
      const { data, error } = await client
        .from("agent_sms_submissions")
        .select()
        .eq("id", body.id)
        .eq("actor_id", session.agent.id)
        .single();
      if (error || !data) return reply({ error: "SMS submission not found" }, 404);
      if (body.action === "retryCredentials") {
        const target = await client
          .from("agents")
          .select(
            "id,role,status,state_id,local_governments_id,wards_id,polling_units_id,phone,name,first_name,password_hash",
          )
          .eq("id", data.agent_id)
          .single();
        if (
          target.error ||
          !target.data ||
          !canManageAgent(session.agent, target.data) ||
          !(await verifyPassword(body.password, target.data.password_hash))
        )
          return reply({ error: "Credential SMS retry rejected" }, 403);
        const message = loginMessage(
          String(target.data.first_name || target.data.name || "Agent").split(" ")[0],
          target.data.phone,
          body.password as string,
          req,
          Deno.env.get("AGENT_ALLOWED_ORIGINS"),
        );
        return reply({
          sms: await sms.submit(
            data.id,
            session.agent.id,
            target.data.id,
            target.data.phone,
            message,
            true,
          ),
        });
      }
      return reply({ sms: await sms.status(data) });
    }
    return reply({ error: "Invalid SMS request" }, 400);
  } catch (error) {
    if (error instanceof KudiSmsConfigError)
      return reply({ error: error.message, code: error.code }, 503);
    if (error instanceof EgabConfigError)
      return reply({ error: error.message, code: error.code }, 503);
    if (error instanceof EgabError)
      return reply(
        {
          error: error.message,
          code: error.code,
          provider_http_status: error.status,
          request_id: error.requestId,
        },
        503,
      );
    return reply(
      { error: "SMS unavailable; check server configuration and retain the submission key" },
      503,
    );
  }
});
