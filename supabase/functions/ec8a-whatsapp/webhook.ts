import { serviceClient } from "../_shared/agent-session.ts";
import { instanceSecrets } from "./credentials.ts";
import { prepareQuestion } from "./conversation.ts";
import { createGreenApiClient } from "./green-api-client.ts";
import { createGreenApiIntake, routeAgentAction } from "./green-api-intake.ts";
import { processMessage } from "./processing.ts";

declare const EdgeRuntime: { waitUntil(task: Promise<unknown>): void };

export const connections = "ec8a_whatsapp_connections";
export const messages = "ec8a_whatsapp_messages";
export const instancePattern = /^[1-9]\d{5,19}$/;
export const connectionFields =
  "instance_id,api_url,phone,credentials,connected,state_id,shared_group_monitor";

export function schedule(job: Promise<void>) {
  EdgeRuntime.waitUntil(
    job.catch(() => console.error("EC8A WhatsApp worker could not update its queue")),
  );
}

export async function webhook(
  req: Request,
  instanceId: string,
  forward?: (payload: unknown) => Promise<Response>,
) {
  if (req.method !== "POST") return new Response(null, { status: 405 });
  if (
    !instancePattern.test(instanceId) ||
    !/^Bearer [a-f0-9]{64}$/.test(req.headers.get("Authorization") ?? "")
  ) {
    return new Response(null, { status: 401 });
  }
  try {
    const client = serviceClient();
    const { data: connection, error } = await client
      .from(connections)
      .select(connectionFields)
      .eq("instance_id", instanceId)
      .maybeSingle();
    if (error) throw error;
    if (!connection || connection.shared_group_monitor !== !!forward)
      return new Response(null, { status: 401 });
    const { webhookSecret, token } = await instanceSecrets(instanceId).open(connection.credentials);
    const provider = createGreenApiClient({ apiUrl: connection.api_url, instanceId, token });
    return await createGreenApiIntake({
      instanceId,
      webhookSecret,
      forward,
      enqueue: async (incoming) => {
        if (`${connection.phone}@c.us` === incoming.senderId) return;
        let message = incoming;
        if (incoming.kind === "text" && routeAgentAction(incoming).kind === "reply") {
          const text = prepareQuestion(incoming.text);
          message = { ...incoming, text: text ?? "", privateTextRemoved: text === null };
        }
        const { data: id, error } = await client.rpc("ec8a_whatsapp_enqueue", {
          p_instance_id: instanceId,
          p_message_id: message.messageId,
          p_message: message,
        });
        if (error) throw error;
        if (typeof id === "string")
          schedule(processMessage(client, provider, connection.state_id, id, instanceId));
      },
    })(req);
  } catch {
    return new Response(null, { status: 503 });
  }
}
