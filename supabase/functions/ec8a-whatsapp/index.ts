import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { authorizeAgentRequest } from "../_shared/agent-session.ts";
import { instanceSecrets, randomSecret } from "./credentials.ts";
import { createGreenApiClient } from "./green-api-client.ts";
import { maxAttempts, processMessage } from "./processing.ts";
import {
  connectionFields,
  connections,
  instancePattern,
  messages,
  schedule,
  webhook,
} from "./webhook.ts";
const respond = (body: object, status: number, headers: Record<string, string>) =>
  Response.json(body, { status, headers: { ...headers, "Cache-Control": "no-store" } });

function webhookUrl(instanceId: string, shared: boolean) {
  // Use the configured project URL. A request Host or Origin must never control the callback.
  const callback = new URL(
    `/functions/v1/${shared ? "whatsapp-group-webhook" : "ec8a-whatsapp"}`,
    Deno.env.get("SUPABASE_URL"),
  );
  callback.searchParams.set("instance", instanceId);
  return callback.toString();
}

async function admin(req: Request) {
  // Connection management shares the existing agent-admin request limit.
  const access = await authorizeAgentRequest(req, "agent-admin", 4096);
  if (access instanceof Response) return access;
  const {
    session: { agent },
    headers,
    client,
    body,
  } = access;
  const stateId = agent.state_id;
  if (agent.role !== "state_admin" || !stateId) {
    return respond({ error: "A state administrator session is required." }, 403, headers);
  }

  const fail = (error: string, status: number) => respond({ error }, status, headers);
  try {
    if (body.action === "election_mode") {
      const [mode, tests, earlier] = await Promise.all([
        client
          .from("election_result_state_mode")
          .select("live_since")
          .eq("state_id", stateId)
          .maybeSingle(),
        client
          .from("election_results")
          .select("id", { count: "exact", head: true })
          .eq("state_id", stateId)
          .eq("result_mode", "test"),
        client
          .from("election_results")
          .select("id", { count: "exact", head: true })
          .eq("state_id", stateId)
          .eq("result_mode", "legacy"),
      ]);
      if (mode.error || tests.error || earlier.error) throw new Error("Election mode unavailable");
      return respond(
        {
          liveSince: mode.data?.live_since ?? null,
          testCount: tests.count ?? 0,
          earlierCount: earlier.count ?? 0,
        },
        200,
        headers,
      );
    }
    if (body.action === "go_live") {
      if (body.confirmation !== "ELECTION DAY")
        return fail("Confirm Election Day before going live.", 400);
      const { data, error } = await client.rpc("go_live_election_results", {
        p_state_id: stateId,
        p_actor: agent.id,
      });
      if (error) throw error;
      return respond({ liveSince: data.live_since, cleared: data.cleared }, 200, headers);
    }

    const { data: connection, error } = await client
      .from(connections)
      .select(connectionFields)
      .eq("state_id", stateId)
      .maybeSingle();
    if (error) throw error;

    if (body.action === "status") {
      if (!connection) return respond({ connection: null, recent: [] }, 200, headers);
      const { data: recent, error } = await client
        .from(messages)
        .select(
          "test_reference,received_at,draft_status,replied_at,failure,attempts,published_result_id,polling_unit:draft->>pollingUnitCode,polling_unit_name:draft->pollingUnit->>name,kind:message->>kind",
        )
        .eq("instance_id", connection.instance_id)
        .order("received_at", { ascending: false })
        .limit(10);
      if (error) throw error;
      return respond(
        {
          connection: {
            instanceId: connection.instance_id,
            apiUrl: connection.api_url,
            phone: connection.phone,
            connected: connection.connected,
          },
          recent,
        },
        200,
        headers,
      );
    }

    if (body.action === "check") {
      if (!connection?.connected) return fail("Connect a GREEN-API instance first.", 409);
      const instanceId = connection.instance_id;
      const { token } = await instanceSecrets(instanceId).open(connection.credentials);
      const provider = createGreenApiClient({ apiUrl: connection.api_url, instanceId, token });
      let current;
      try {
        current = await provider.connection();
      } catch {
        return fail("Could not check GREEN-API. Verify the instance token and try again.", 502);
      }
      if (!current)
        return fail("The registered GREEN-API instance is no longer linked to WhatsApp.", 409);
      const { data: recent, error: statusError } = await client
        .from(messages)
        .select("test_reference,chat_id:message->>chatId,reply_id:message->>replyId")
        .eq("instance_id", instanceId)
        .not("message->>replyId", "is", null)
        .order("replied_at", { ascending: false })
        .limit(3);
      if (statusError) throw statusError;
      const delivery = await Promise.all(
        recent.map(async (row) => ({
          reference: row.test_reference,
          status: await provider.replyStatus(row.chat_id, row.reply_id).catch(() => null),
        })),
      );
      return respond(
        {
          phone: current.phone,
          incomingEnabled: current.incomingEnabled,
          outgoingStatusEnabled: current.outgoingStatusEnabled,
          webhookMatches:
            current.webhookUrl === webhookUrl(instanceId, connection.shared_group_monitor),
          delivery,
        },
        200,
        headers,
      );
    }

    if (body.action === "retry") {
      if (!connection?.connected) return fail("Connect a GREEN-API instance first.", 409);
      const reference = body.reference;
      if (
        reference !== undefined &&
        (typeof reference !== "string" || !/^R-[A-F0-9]{16}$/.test(reference))
      ) {
        return fail("Choose a valid test reference.", 400);
      }
      const instanceId = connection.instance_id;
      const { token } = await instanceSecrets(instanceId).open(connection.credentials);
      const provider = createGreenApiClient({ apiUrl: connection.api_url, instanceId, token });
      let query = client
        .from(messages)
        .select("id")
        .eq("instance_id", instanceId)
        .is("replied_at", null)
        .lt("attempts", maxAttempts)
        .lte("locked_until", new Date().toISOString());
      if (typeof reference === "string") query = query.eq("test_reference", reference);
      const { data: jobs, error } = await query.order("received_at", { ascending: false }).limit(3);
      if (error) throw error;
      schedule(
        Promise.all(
          jobs.map(({ id }) => processMessage(client, provider, stateId, id, instanceId)),
        ).then(() => {}),
      );
      return respond({ queued: jobs.length }, 202, headers);
    }

    if (body.action !== "connect") return fail("Unknown action.", 400);
    const instanceId = typeof body.instanceId === "string" ? body.instanceId.trim() : "";
    const apiUrl = typeof body.apiUrl === "string" ? body.apiUrl.trim() : "";
    const token = typeof body.token === "string" ? body.token.trim() : "";
    if (!instancePattern.test(instanceId) || !/^[A-Za-z0-9_-]{20,200}$/.test(token)) {
      return fail("Enter the instance ID and API token shown in GREEN-API.", 400);
    }
    if (connection && (connection.instance_id !== instanceId || connection.api_url !== apiUrl)) {
      return fail(
        "This state already has an EC8A test instance. Use its original ID and API URL.",
        409,
      );
    }
    if (!Deno.env.get("OPENAI")?.trim())
      return fail("The OpenAI scanner needs its server key before connecting.", 503);

    let provider;
    try {
      provider = createGreenApiClient({ apiUrl, instanceId, token });
    } catch {
      return fail("Enter the HTTPS API URL shown for your GREEN-API instance.", 400);
    }
    const { data: outreach, error: outreachError } = await client
      .from("whatsapp_instances")
      .select("state_id,instance_type")
      .eq("id_instance", instanceId)
      .maybeSingle();
    if (outreachError) throw outreachError;
    const shared = outreach?.state_id === stateId && outreach?.instance_type === "group_monitor";
    if ((outreach && !shared) || (connection && connection.shared_group_monitor !== shared)) {
      return fail("Use your state's group-monitor instance or a separate connected instance.", 409);
    }

    const callback = webhookUrl(instanceId, shared);
    const originalGroupCallback = shared
      ? new URL("/functions/v1/whatsapp-group-webhook", callback).href
      : null;
    let current;
    try {
      current = await provider.connection();
    } catch {
      return fail(
        "GREEN-API could not verify the connection. Check the API URL, instance ID and token.",
        502,
      );
    }
    if (!current) return fail("Connect this instance to WhatsApp in GREEN-API first.", 409);
    if (
      current.webhookUrl &&
      current.webhookUrl !== originalGroupCallback &&
      (current.webhookUrl !== callback || !connection)
    ) {
      return fail(
        "This instance already sends webhooks to another service. Choose your state's group monitor or a separate instance.",
        409,
      );
    }

    const store = instanceSecrets(instanceId);
    const webhookSecret = connection
      ? (await store.open(connection.credentials)).webhookSecret
      : randomSecret();
    const credentials = await store.seal({ token, webhookSecret });
    if (!connection) {
      const { error } = await client.from(connections).insert({
        instance_id: instanceId,
        state_id: stateId,
        api_url: apiUrl,
        phone: current.phone,
        credentials,
        shared_group_monitor: shared,
      });
      if (error?.code === "23505")
        return fail(
          "An EC8A connection already exists for this state or instance. Refresh and retry.",
          409,
        );
      if (error) throw error;
    } else {
      const { error } = await client
        .from(connections)
        .update({ credentials, phone: current.phone })
        .eq("instance_id", instanceId)
        .eq("state_id", stateId);
      if (error) throw error;
    }
    try {
      await provider.configure(callback, webhookSecret);
    } catch {
      return fail(
        "GREEN-API did not confirm the webhook settings. Retry with the same instance.",
        502,
      );
    }
    const { error: saveError } = await client
      .from(connections)
      .update({ connected: true })
      .eq("instance_id", instanceId)
      .eq("state_id", stateId);
    if (saveError) throw saveError;
    return respond(
      { connection: { instanceId, apiUrl, phone: current.phone, connected: true } },
      200,
      headers,
    );
  } catch {
    console.error("EC8A WhatsApp admin operation unavailable");
    return fail(
      "The EC8A WhatsApp service is unavailable. Check its Supabase function and migration.",
      503,
    );
  }
}

Deno.serve((req) => {
  const instance = new URL(req.url).searchParams.get("instance");
  return instance === null ? admin(req) : webhook(req, instance);
});
