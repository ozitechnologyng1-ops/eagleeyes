import { supabase } from "./supabase";

export interface SmsResult {
  id: string;
  status: string;
  reference?: string;
  sender_id?: string;
  message_category?: string;
  request_id?: string;
  code?: string;
  segments?: number;
  encoding?: string;
}

// EGAB browser-side signing disabled while KudiSMS server-side dispatch is active.
export async function signEgabRequest(
  _method: string,
  _path: string,
  _rawBody: string,
  _timestamp: string,
  _secretKey: string,
): Promise<string> {
  throw new Error("Direct browser EGAB signing is disabled; SMS runs server-side via KudiSMS.");
}

/**
 * Tracks SMS details in the Supabase `sms_logs` table.
 */
export async function trackSmsInDatabase(payload: {
  id: string;
  recipient: string;
  message: string;
  messageJson?: Record<string, unknown>;
  status: string;
  reference?: string;
  senderId?: string;
  category?: string;
  requestId?: string;
  metadata?: Record<string, unknown>;
}) {
  try {
    await supabase.from("sms_logs").upsert(
      {
        id: payload.id,
        recipient: payload.recipient,
        message: payload.message,
        message_json: payload.messageJson || {
          to: payload.recipient,
          message: payload.message,
        },
        status: payload.status,
        reference: payload.reference || null,
        sender_id: payload.senderId || null,
        category: payload.category || null,
        request_id: payload.requestId || null,
        metadata: payload.metadata || {},
        updated_at: new Date().toISOString(),
      },
      { onConflict: "id" },
    );
    console.log("[EGAB SMS] Successfully recorded in Supabase `sms_logs` table.");
  } catch (err) {
    console.warn("[EGAB SMS] Failed to write to Supabase `sms_logs`:", err);
  }
}

export function normalizeNigerianPhone(phone: string): string {
  const digits = phone.replace(/[^0-9]/g, "");
  if (digits.startsWith("234") && digits.length === 13) {
    return "0" + digits.slice(3);
  }
  if (digits.startsWith("0") && digits.length === 11) {
    return digits;
  }
  return phone.trim();
}

async function invokeAgentSms(body: Record<string, unknown>) {
  const { data, error } = await supabase.functions.invoke("agent-sms", { body });
  if (error) {
    let message = "Failed to send SMS";
    if (error.context instanceof Response) {
      const errJson = await error.context.json().catch(() => null);
      if (typeof errJson?.error === "string") message = errJson.error;
    }
    throw new Error(message);
  }
  if (data?.error) throw new Error(data.error);
  return data;
}

/**
 * Sends SMS securely via Supabase `agent-sms` Edge Function (KudiSMS).
 * Keeps API tokens strictly server-side with zero exposure to the browser.
 */
export async function sendDirectEgabSms(
  to: string,
  message: string,
  customId?: string,
  messageJson?: Record<string, unknown>,
  metadata?: Record<string, unknown>,
): Promise<SmsResult> {
  const targetPhone = normalizeNigerianPhone(to);
  const id = customId || crypto.randomUUID();
  const agentId = typeof metadata?.agent_id === "string" ? metadata.agent_id : undefined;

  const data = await invokeAgentSms({
    action: "send",
    id,
    to: targetPhone,
    message,
    agentId,
  });

  const result: SmsResult = data?.sms || { id, status: "unknown" };

  await trackSmsInDatabase({
    id: result.id || id,
    recipient: targetPhone,
    message,
    messageJson,
    status: result.status,
    reference: result.reference,
    senderId: result.sender_id,
    category: result.message_category,
    requestId: result.request_id,
    metadata: { ...metadata, provider: "kudisms" },
  });

  return result;
}

export const sendSms = sendDirectEgabSms;

/**
 * Generates an agent password strictly between 6 and 24 characters (default 8 chars).
 * Guaranteed to satisfy strength policies: contains uppercase letters, lowercase letters, and digits.
 */
export function generateAgentPassword(length = 8): string {
  const targetLength = Math.max(6, Math.min(24, length));
  const letters = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz";
  const digits = "23456789";
  const all = letters + digits;

  const buf = new Uint8Array(targetLength);
  crypto.getRandomValues(buf);

  // Prefix with ADC (3 chars)
  let pwd = "ADC";
  // Guarantee digit
  pwd += digits[buf[0] % digits.length];
  // Guarantee lowercase letter
  pwd += "abcdefghjkmnpqrstuvwxyz"[buf[1] % 23];

  for (let i = pwd.length; i < targetLength; i++) {
    pwd += all[buf[i] % all.length];
  }

  return pwd;
}

export function getLoginUrlForState(
  stateId?: number | string | null,
  stateName?: string | null,
  siteUrl?: string,
): string {
  const normName = String(stateName || "")
    .trim()
    .toLowerCase();
  const idNum =
    stateId !== undefined && stateId !== null && stateId !== "" ? Number(stateId) : null;

  // 1. If state is Ogun (id 27 in database, or name is Ogun) -> use ogunadc.com
  if (idNum === 27 || normName === "ogun" || normName.includes("ogun")) {
    return "https://ogunadc.com/login";
  }

  // 2. If state is Lagos (id 24 in database, or name is Lagos) -> use ourlagos2027.com
  if (idNum === 24 || normName === "lagos" || normName.includes("lagos")) {
    return "https://ourlagos2027.com/login";
  }

  // 3. If a custom siteUrl is explicitly provided that isn't localhost or state-specific
  if (
    siteUrl &&
    !siteUrl.includes("localhost") &&
    !siteUrl.includes("127.0.0.1") &&
    !siteUrl.includes("ogunadc.com") &&
    !siteUrl.includes("ourlagos2027.com")
  ) {
    return `${siteUrl.replace(/\/$/, "")}/login`;
  }

  // 4. Fallback for other states without dedicated domain
  return "https://eagleeyess.vercel.app/";
}

export function buildLoginSms(
  vars: {
    firstname: string;
    phone: string;
    password: string;
    stateId?: number | string | null;
    stateName?: string | null;
  },
  origin?: string,
  stateId?: number | string | null,
  stateName?: string | null,
) {
  const effectiveStateId = vars.stateId ?? stateId;
  const effectiveStateName = vars.stateName ?? stateName;
  const loginUrl = getLoginUrlForState(effectiveStateId, effectiveStateName, origin);
  const lowerUrl = loginUrl.toLowerCase();
  const brandLabel = lowerUrl.includes("ogun")
    ? "Ogunadc"
    : lowerUrl.includes("lagos")
      ? "Ourlagos2027"
      : "EagleEye";
  const cleanName = vars.firstname
    .replace(/[\r\n]/g, " ")
    .trim()
    .toUpperCase();
  return `Your ${brandLabel} account has been created successfully. Name: ${cleanName}. Phone: ${vars.phone}. Password: ${vars.password}. login: ${loginUrl}`;
}

export async function sendRegistrationSms(vars: {
  firstname: string;
  phone: string;
  password: string;
  siteUrl?: string;
  agentId?: string;
  stateId?: number | string | null;
  stateName?: string | null;
}): Promise<SmsResult> {
  const loginUrl = getLoginUrlForState(vars.stateId, vars.stateName, vars.siteUrl);
  const message = buildLoginSms(vars, vars.siteUrl, vars.stateId, vars.stateName);
  const messageJson = {
    type: "agent_registration_credentials",
    recipient: vars.phone,
    firstname: vars.firstname,
    phone: vars.phone,
    password: vars.password,
    login_url: loginUrl,
    state_id: vars.stateId || null,
    timestamp: new Date().toISOString(),
  };

  return sendDirectEgabSms(vars.phone, message, undefined, messageJson, {
    agent_id: vars.agentId,
    state_id: vars.stateId,
    site_url: loginUrl,
  });
}

export async function sendTestSms(to: string, id: string): Promise<SmsResult> {
  const targetPhone = normalizeNigerianPhone(to);
  const data = await invokeAgentSms({
    action: "test",
    id,
    to: targetPhone,
  });
  return data?.sms || { id, status: "unknown" };
}

export async function getSmsStatus(referenceOrId: string): Promise<SmsResult> {
  try {
    const data = await invokeAgentSms({
      action: "status",
      id: referenceOrId,
    });
    if (data?.sms) return data.sms;
  } catch {
    // Return unknown if status lookup is unavailable
  }
  return { id: referenceOrId, status: "unknown" };
}

export function retryCredentialSms(to: string, message: string): Promise<SmsResult> {
  return sendDirectEgabSms(to, message);
}
