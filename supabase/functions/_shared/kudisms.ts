import { bodyDigest, estimateSmsSegments, normalizeNigerianPhone } from "./egab.ts";
import type { SmsResult, SmsStore } from "./agent-sms.ts";

export const KUDISMS_ENDPOINT = "https://my.kudisms.net/api/corporate";
export const DEFAULT_KUDISMS_SENDER_ID = "EagleEyes";

export class KudiSmsConfigError extends Error {
  constructor(
    public code: string,
    message: string,
  ) {
    super(message);
  }
}

export function toKudiRecipient(phone: string): string {
  // normalizeNigerianPhone returns "+234XXXXXXXXXX"; KudiSMS expects "234XXXXXXXXXX"
  return normalizeNigerianPhone(phone).replace(/^\+/, "");
}

export function kudiConfig(env: (key: string) => string | undefined) {
  const token = env("KUDISMS_TOKEN")?.trim();
  if (!token) {
    throw new KudiSmsConfigError(
      "KUDISMS_TOKEN_MISSING",
      "KudiSMS is not configured; set KUDISMS_TOKEN in Supabase Edge Function secrets",
    );
  }
  const senderId = env("KUDISMS_SENDER_ID")?.trim() || DEFAULT_KUDISMS_SENDER_ID;
  return { token, senderId };
}

export function createKudiSmsService(
  store: SmsStore,
  env: (key: string) => string | undefined,
  transport: typeof fetch = fetch,
  now = Date.now,
) {
  return {
    async submit(
      id: string,
      actorId: string,
      agentId: string | null,
      phone: string,
      message: string,
      _credentials = false,
    ): Promise<SmsResult> {
      if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) {
        throw new Error("Invalid SMS submission key");
      }
      if (!message.trim() || message.length > 1000) {
        throw new Error("SMS must contain 1–1000 characters");
      }

      const config = kudiConfig(env);
      const recipient = toKudiRecipient(phone);
      const rawDigestInput = JSON.stringify({
        provider: "kudisms",
        to: recipient,
        senderID: config.senderId,
        message,
      });
      const digest = await bodyDigest(rawDigestInput);

      const row = await store.reserve({
        id,
        actor_id: actorId,
        agent_id: agentId,
        body_hash: digest,
        status: "reserved",
      });
      if (row.actor_id !== actorId || row.body_hash !== digest) {
        throw new Error("SMS key already belongs to another request");
      }
      if (row.reference || row.status === "rejected") return row.result!;
      if (now() - Date.parse(row.created_at) >= 23 * 60 * 60 * 1000) {
        throw new Error("SMS retry window expired; reconcile before creating another submission");
      }

      const form = new FormData();
      form.append("token", config.token);
      form.append("senderID", config.senderId);
      form.append("recipients", recipient);
      form.append("message", message);

      try {
        const res = await transport(KUDISMS_ENDPOINT, {
          method: "POST",
          body: form,
          redirect: "error",
          signal: AbortSignal.timeout(15000),
        });
        const text = await res.text();
        let json: Record<string, unknown> | null = null;
        try {
          json = JSON.parse(text) as Record<string, unknown>;
        } catch {
          json = null;
        }

        const statusStr = typeof json?.status === "string" ? json.status.toLowerCase() : "";
        const errorCode = typeof json?.error_code === "string" ? json.error_code : undefined;
        const ok = res.ok && (statusStr === "success" || errorCode === "000");

        if (!ok) {
          const result: SmsResult = {
            id,
            status: res.status === 401 || res.status === 400 ? "rejected" : "unknown",
            sender_id: config.senderId,
            message_category: "corporate",
            code: errorCode ? `KUDI_${errorCode}` : `HTTP_${res.status}`,
          };
          await store.save(id, result);
          console.warn("KudiSMS submission failed", {
            id,
            httpStatus: res.status,
            errorCode,
          });
          return result;
        }

        let reference = id;
        if (typeof json?.data === "string" && json.data.trim()) {
          const firstEntry = json.data.split(",")[0]?.trim() || "";
          const parts = firstEntry.split("|");
          if (parts.length >= 2 && parts[1]?.trim()) {
            reference = parts[1].trim();
          } else if (firstEntry && !/^\d{10,15}$/.test(firstEntry)) {
            reference = firstEntry;
          }
        } else {
          const dataObj =
            json?.data && typeof json.data === "object"
              ? (json.data as Record<string, unknown>)
              : null;
          reference =
            (typeof dataObj?.reference === "string" && dataObj.reference) ||
            (typeof json?.reference === "string" && json.reference) ||
            (typeof json?.message_id === "string" && json.message_id) ||
            id;
        }

        const result: SmsResult = {
          id,
          reference,
          sender_id: config.senderId,
          message_category: "corporate",
          status: "sent",
          ...estimateSmsSegments(message),
        };
        await store.save(id, result);
        return result;
      } catch (err) {
        const result: SmsResult = {
          id,
          status: "unknown",
          sender_id: config.senderId,
          message_category: "corporate",
          code: "NETWORK_ERROR",
        };
        await store.save(id, result);
        console.warn("KudiSMS network error", {
          id,
          error: err instanceof Error ? err.message : "unknown",
        });
        return result;
      }
    },

    async status(row: {
      id: string;
      reference?: string;
      result: SmsResult | null;
    }): Promise<SmsResult> {
      return row.result || { id: row.id, reference: row.reference, status: "unknown" };
    },
  };
}

export async function recordKudiSmsLog(
  client: { from: (table: string) => any },
  payload: {
    id: string;
    recipient: string;
    message: string;
    result: SmsResult;
    metadata?: Record<string, unknown>;
  },
) {
  try {
    await client.from("sms_logs").upsert(
      {
        id: payload.id,
        recipient: payload.recipient,
        message: payload.message,
        message_json: { to: payload.recipient, message: payload.message },
        status: payload.result.status || "sent",
        reference: payload.result.reference || null,
        sender_id: payload.result.sender_id || null,
        category: payload.result.message_category || "corporate",
        request_id: payload.result.request_id || null,
        metadata: { ...payload.metadata, provider: "kudisms" },
        updated_at: new Date().toISOString(),
      },
      { onConflict: "id" },
    );
  } catch (err) {
    console.warn("Failed to record KudiSMS in sms_logs", err);
  }
}
