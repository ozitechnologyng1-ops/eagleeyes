import { createClient } from "npm:@supabase/supabase-js@2";
import { agentCorsHeaders } from "../_shared/agent-cors.ts";
import {
  constantTimeEqual,
  hashPassword,
  readJsonObject,
  sha256,
} from "../_shared/agent-security.ts";
import { verifyPuConfirmationCode } from "../_shared/approval-code.ts";
import {
  KUDISMS_ENDPOINT,
  kudiConfig,
  recordKudiSmsLog,
  toKudiRecipient,
} from "../_shared/kudisms.ts";

declare const Deno: {
  env: { get(key: string): string | undefined };
  serve(handler: (req: Request) => Promise<Response> | Response): void;
};

function serviceClient() {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("Server configuration unavailable");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

const ALLOWED_RESET_ROLES = new Set(["pu_agent", "ward_admin", "lga_admin"]);
const OTP_CHARSET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const COMMON_WEAK_PASSWORDS = new Set([
  "123456",
  "1234567",
  "12345678",
  "123456789",
  "password",
  "qwerty",
  "111111",
  "000000",
  "222222",
  "333333",
  "444444",
  "555555",
  "666666",
  "777777",
  "888888",
  "999999",
  "123123",
  "admin123",
  "abcdef",
  "pass123",
  "secret",
]);

function normalizeNigerianPhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  let local = "";
  if (digits.startsWith("234") && digits.length === 13) {
    local = "0" + digits.slice(3);
  } else if (digits.startsWith("0") && digits.length === 11) {
    local = digits;
  } else if (digits.length === 10 && /^[789]/.test(digits)) {
    local = "0" + digits;
  } else {
    return null;
  }
  return /^0[789]\d{9}$/.test(local) ? local : null;
}

function generateAlphanumericOtp(length = 6): string {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  let code = "";
  for (let i = 0; i < length; i++) {
    code += OTP_CHARSET[bytes[i] % OTP_CHARSET.length];
  }
  return code;
}

function validatePasswordStrength(pwd: unknown): string | null {
  if (typeof pwd !== "string" || pwd.trim().length === 0) {
    return "Password is required.";
  }
  if (pwd.length < 6 || pwd.length > 24) {
    return "Password must be between 6 and 24 characters.";
  }
  if (COMMON_WEAK_PASSWORDS.has(pwd.toLowerCase())) {
    return "This password is too common and weak. Please choose a stronger password.";
  }
  if (/^(.)\1+$/.test(pwd)) {
    return "Password cannot be all the same character.";
  }
  if (!/[a-zA-Z]/.test(pwd) || !/[0-9]/.test(pwd)) {
    return "Password must include both letters and numbers.";
  }
  return null;
}

const rateBuckets = new Map<string, { count: number; resetAt: number }>();
function allowRate(key: string, maxRequests: number, windowMs = 60_000): boolean {
  const now = Date.now();
  const entry = rateBuckets.get(key);
  if (!entry || entry.resetAt <= now) {
    rateBuckets.set(key, { count: 1, resetAt: now + windowMs });
    if (rateBuckets.size > 5000) {
      for (const [k, v] of rateBuckets) {
        if (v.resetAt <= now) rateBuckets.delete(k);
      }
    }
    return true;
  }
  if (entry.count >= maxRequests) return false;
  entry.count += 1;
  return true;
}

async function sendOtpViaKudiSms(phone: string, otp: string, client: any, agentId: string) {
  const config = kudiConfig((key) => Deno.env.get(key));
  const recipient = toKudiRecipient(phone);
  const message = `Your EagleEye password reset OTP is ${otp}. It expires in 10 minutes. Do not share this code.`;

  const form = new FormData();
  form.append("token", config.token);
  form.append("senderID", config.senderId);
  form.append("recipients", recipient);
  form.append("message", message);

  const res = await fetch(KUDISMS_ENDPOINT, {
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

  let reference = crypto.randomUUID();
  if (ok && typeof json?.data === "string" && json.data.trim()) {
    const firstEntry = json.data.split(",")[0]?.trim() || "";
    const parts = firstEntry.split("|");
    if (parts.length >= 2 && parts[1]?.trim()) reference = parts[1].trim();
  }

  const submissionId = crypto.randomUUID();
  await recordKudiSmsLog(client, {
    id: submissionId,
    recipient: phone,
    message: "Your EagleEye password reset OTP is ******. It expires in 10 minutes.",
    result: {
      id: submissionId,
      reference: ok ? reference : undefined,
      sender_id: config.senderId,
      message_category: "corporate",
      status: ok ? "sent" : "rejected",
      code: !ok ? (errorCode ? `KUDI_${errorCode}` : `HTTP_${res.status}`) : undefined,
    },
    metadata: { agent_id: agentId, type: "password_reset_otp" },
  });

  if (!ok) {
    throw new Error("Unable to deliver OTP SMS right now. Please try again.");
  }
}

Deno.serve(async (req: Request) => {
  let headers: Record<string, string>;
  try {
    headers = agentCorsHeaders(req, Deno.env.get("AGENT_ALLOWED_ORIGINS"));
  } catch {
    return new Response(null, { status: 403 });
  }

  const reply = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { ...headers, "Content-Type": "application/json" },
    });

  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
  if (req.method !== "POST") return reply({ error: "Method not allowed" }, 405);

  const clientIp =
    req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
    req.headers.get("cf-connecting-ip")?.trim() ||
    "unknown";

  let body: Record<string, unknown>;
  try {
    body = await readJsonObject(req, 32768);
  } catch {
    return reply({ error: "Invalid request payload" }, 400);
  }

  const action = typeof body.action === "string" ? body.action : "";
  const phone = typeof body.phone === "string" ? normalizeNigerianPhone(body.phone) : null;
  if (!phone) {
    return reply({ error: "Please enter a valid 11-digit Nigerian phone number." }, 400);
  }

  const client = serviceClient();

  try {
    if (action === "request_otp") {
      if (
        !allowRate(`otp_ip:${clientIp}`, 10, 5 * 60_000) ||
        !allowRate(`otp_phone:${phone}`, 5, 10 * 60_000)
      ) {
        return reply({ error: "Too many OTP requests. Please wait a few minutes." }, 429);
      }

      const requestedRole = typeof body.role === "string" ? body.role.trim() : "";
      if (!ALLOWED_RESET_ROLES.has(requestedRole)) {
        return reply({ error: "Please select your role before requesting an OTP." }, 400);
      }

      const { data: agent, error: agentErr } = await client
        .from("agents")
        .select("id,role,status,phone,state_id,local_governments_id,wards_id")
        .eq("phone", phone)
        .limit(1)
        .maybeSingle();

      if (agentErr) {
        return reply({ error: "Password reset is temporarily unavailable." }, 503);
      }

      if (!agent || String(agent.status || "").toLowerCase() !== "active") {
        return reply({ error: "No active account found with this phone number." }, 404);
      }

      if (!ALLOWED_RESET_ROLES.has(String(agent.role))) {
        return reply(
          {
            error:
              "Password reset via this page is not enabled for this account role. Please contact your administrator.",
          },
          403,
        );
      }

      if (agent.role !== requestedRole) {
        return reply(
          {
            error:
              "Selected role does not match this phone number. Please choose the correct role.",
          },
          400,
        );
      }

      if (agent.role === "pu_agent") {
        const codeCheck = await verifyPuConfirmationCode(
          client,
          {
            stateId: agent.state_id ?? null,
            lgaId: agent.local_governments_id ?? null,
            wardId: agent.wards_id ?? null,
          },
          body.confirmationCode,
          { compulsory: agent.state_id === 24 },
        );
        if (!codeCheck.ok) {
          return reply({ error: codeCheck.error || "Invalid confirmation code." }, 403);
        }
      }

      const otp = generateAlphanumericOtp(6);
      const otpHash = await sha256(otp);
      const expiresAt = new Date(Date.now() + 10 * 60_000).toISOString();

      // Invalidate any previous unused OTPs for this phone
      await client
        .from("agent_password_resets")
        .update({ used_at: new Date().toISOString() })
        .eq("phone", phone)
        .is("used_at", null);

      const { error: insertErr } = await client.from("agent_password_resets").insert({
        agent_id: agent.id,
        phone,
        otp_hash: otpHash,
        expires_at: expiresAt,
      });
      if (insertErr) {
        return reply({ error: "Could not generate OTP. Please try again." }, 503);
      }

      await sendOtpViaKudiSms(phone, otp, client, agent.id);

      return reply({
        ok: true,
        message: "A 6-character OTP has been sent to your phone via SMS.",
      });
    }

    if (action === "verify_otp" || action === "reset_password") {
      if (!allowRate(`verify_ip:${clientIp}`, 20, 5 * 60_000)) {
        return reply({ error: "Too many attempts. Please wait a few minutes." }, 429);
      }

      const rawOtp = typeof body.otp === "string" ? body.otp.trim().toUpperCase() : "";
      if (!/^[A-Z0-9]{6}$/.test(rawOtp)) {
        return reply({ error: "Enter the 6-character alphanumeric OTP sent to your phone." }, 400);
      }

      const { data: resetRow, error: resetErr } = await client
        .from("agent_password_resets")
        .select("id,agent_id,otp_hash,expires_at,attempts,used_at")
        .eq("phone", phone)
        .is("used_at", null)
        .order("created_at", { ascending: false })
        .limit(1)
        .maybeSingle();

      if (resetErr) {
        return reply({ error: "Verification temporarily unavailable." }, 503);
      }
      if (!resetRow || Date.parse(resetRow.expires_at) <= Date.now() || resetRow.attempts >= 3) {
        return reply({ error: "Invalid or expired OTP code. Please request a new one." }, 400);
      }

      const enteredHash = await sha256(rawOtp);
      if (!constantTimeEqual(enteredHash, String(resetRow.otp_hash))) {
        await client
          .from("agent_password_resets")
          .update({ attempts: (resetRow.attempts || 0) + 1 })
          .eq("id", resetRow.id);
        return reply({ error: "Invalid or expired OTP code." }, 400);
      }

      const { data: agent, error: agentErr } = await client
        .from("agents")
        .select("id,role,status,state_id,local_governments_id,wards_id")
        .eq("id", resetRow.agent_id)
        .maybeSingle();

      if (
        agentErr ||
        !agent ||
        String(agent.status || "").toLowerCase() !== "active" ||
        !ALLOWED_RESET_ROLES.has(String(agent.role))
      ) {
        return reply({ error: "Account is not eligible for password reset." }, 403);
      }

      if (action === "verify_otp") {
        return reply({
          ok: true,
          requiresConfirmationCode: agent.role === "pu_agent",
        });
      }

      // action === "reset_password"
      const pwdError = validatePasswordStrength(body.newPassword);
      if (pwdError) {
        return reply({ error: pwdError }, 400);
      }

      if (agent.role === "pu_agent") {
        const codeCheck = await verifyPuConfirmationCode(
          client,
          {
            stateId: agent.state_id ?? null,
            lgaId: agent.local_governments_id ?? null,
            wardId: agent.wards_id ?? null,
          },
          body.confirmationCode,
          { compulsory: agent.state_id === 24 },
        );
        if (!codeCheck.ok) {
          return reply({ error: codeCheck.error || "Invalid confirmation code." }, 403);
        }
      }

      const newHash = await hashPassword(body.newPassword as string);
      const { error: updateErr } = await client
        .from("agents")
        .update({ password_hash: newHash })
        .eq("id", agent.id);
      if (updateErr) {
        return reply({ error: "Could not update password. Please try again." }, 503);
      }

      await client
        .from("agent_password_resets")
        .update({ used_at: new Date().toISOString() })
        .eq("id", resetRow.id);

      return reply({
        ok: true,
        message: "Password updated successfully. You can now sign in with your new password.",
      });
    }

    return reply({ error: "Unknown action" }, 400);
  } catch (err) {
    return reply(
      { error: err instanceof Error ? err.message : "Password reset unavailable." },
      503,
    );
  }
});
