import { constantTimeEqual } from "../_shared/agent-security.ts";

declare const Deno: {
  env: { get(key: string): string | undefined };
  serve(handler: (req: Request) => Promise<Response> | Response): void;
};

function normalizeKudiDeliveryStatus(
  raw: string,
): "delivered" | "failed" | "sent" | "pending" | null {
  const value = raw.trim().toUpperCase();
  if (!value) return null;
  if (["DELIVERED", "DELIVRD", "SUCCESS"].includes(value)) return "delivered";
  if (
    ["FAILED", "FAIL", "REJECTED", "UNDELIV", "UNDELIVERED", "EXPIRED", "DND", "ERROR"].includes(
      value,
    )
  ) {
    return "failed";
  }
  if (["SENT", "SUBMITTED"].includes(value)) return "sent";
  if (["PENDING", "QUEUED", "PROCESSING"].includes(value)) return "pending";
  return null;
}

async function parseCallbackParams(req: Request): Promise<Record<string, string>> {
  const params: Record<string, string> = {};
  const url = new URL(req.url);
  for (const [k, v] of url.searchParams.entries()) {
    params[k] = v;
  }

  if (req.method === "POST") {
    const contentType = (req.headers.get("content-type") || "").toLowerCase();
    if (contentType.includes("application/json")) {
      const text = await req.text();
      if (text.length <= 32768) {
        const json = JSON.parse(text);
        if (json && typeof json === "object" && !Array.isArray(json)) {
          for (const [k, v] of Object.entries(json as Record<string, unknown>)) {
            if (typeof v === "string" || typeof v === "number") {
              params[k] = String(v);
            }
          }
          const nested = (json as Record<string, unknown>).data;
          if (nested && typeof nested === "object" && !Array.isArray(nested)) {
            for (const [k, v] of Object.entries(nested as Record<string, unknown>)) {
              if (typeof v === "string" || typeof v === "number") {
                params[k] = String(v);
              }
            }
          }
        }
      }
    } else if (contentType.includes("application/x-www-form-urlencoded")) {
      const text = await req.text();
      if (text.length <= 32768) {
        for (const [k, v] of new URLSearchParams(text).entries()) {
          params[k] = v;
        }
      }
    } else if (contentType.includes("multipart/form-data")) {
      const form = await req.formData();
      for (const [k, v] of form.entries()) {
        if (typeof v === "string") params[k] = v;
      }
    }
  }

  return params;
}

async function patchByReference(
  supabaseUrl: string,
  serviceKey: string,
  table: string,
  reference: string,
  nonTerminalStatuses: string,
  status: string,
): Promise<boolean> {
  const url = new URL(`/rest/v1/${table}`, supabaseUrl);
  url.searchParams.set("reference", `eq.${reference}`);
  url.searchParams.set("status", `in.(${nonTerminalStatuses})`);
  url.searchParams.set("select", "id");

  const response = await fetch(url, {
    method: "PATCH",
    headers: {
      apikey: serviceKey,
      Authorization: `Bearer ${serviceKey}`,
      "Content-Type": "application/json",
      Prefer: "return=representation",
    },
    body: JSON.stringify({ status, updated_at: new Date().toISOString() }),
    signal: AbortSignal.timeout(6000),
  });

  if (!response.ok) {
    throw new Error(`${table} update HTTP ${response.status}`);
  }
  const rows: unknown = await response.json();
  return Array.isArray(rows) && rows.length > 0;
}

Deno.serve(async (req: Request) => {
  const reply = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });

  if (req.method !== "GET" && req.method !== "POST") {
    return reply({ error: "Method not allowed" }, 405);
  }

  const webhookSecret = Deno.env.get("KUDISMS_WEBHOOK_SECRET")?.trim();
  if (webhookSecret) {
    const url = new URL(req.url);
    const provided =
      req.headers.get("x-kudisms-token")?.trim() || url.searchParams.get("token")?.trim() || "";
    if (!provided || !constantTimeEqual(provided, webhookSecret)) {
      return reply({ error: "Unauthorized" }, 401);
    }
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!supabaseUrl || !serviceKey) {
    return reply({ error: "Service unavailable" }, 503);
  }

  let params: Record<string, string>;
  try {
    params = await parseCallbackParams(req);
  } catch {
    return reply({ error: "Invalid callback payload" }, 400);
  }

  const reference = (
    params.reference ||
    params.message_id ||
    params.msg_id ||
    params.id ||
    params.ref ||
    ""
  ).trim();
  const rawStatus = params.status || params.delivery_status || params.dlr_status || "";
  const normalizedStatus = normalizeKudiDeliveryStatus(rawStatus);

  if (!reference || reference.length > 128 || !/^[A-Za-z0-9_-]+$/.test(reference)) {
    return reply({ error: "Invalid reference" }, 400);
  }
  if (!normalizedStatus) {
    return reply({ ok: true, ignored: true });
  }

  try {
    const [logsUpdated, submissionsUpdated] = await Promise.all([
      patchByReference(
        supabaseUrl,
        serviceKey,
        "sms_logs",
        reference,
        "pending,queued,processing,sent",
        normalizedStatus,
      ),
      patchByReference(
        supabaseUrl,
        serviceKey,
        "agent_sms_submissions",
        reference,
        "reserved,pending,queued,processing,sent,unknown",
        normalizedStatus,
      ),
    ]);
    return reply({ ok: true, updated: logsUpdated || submissionsUpdated });
  } catch (err) {
    console.error("KudiSMS delivery callback failed", err);
    return reply({ error: "Callback update failed" }, 503);
  }
});
