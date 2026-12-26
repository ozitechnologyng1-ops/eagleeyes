import { createClient } from "npm:@supabase/supabase-js@2";
import { agentCorsHeaders } from "../_shared/agent-cors.ts";
import { hashPassword, readJsonObject } from "../_shared/agent-security.ts";
import { verifyPuConfirmationCode } from "../_shared/approval-code.ts";
import { createSmsService, loginMessage, smsStore } from "../_shared/agent-sms.ts";
import { recordKudiSmsLog } from "../_shared/kudisms.ts";

function serviceClient() {
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) throw new Error("Server configuration unavailable");
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
}

declare const Deno: {
  env: { get(key: string): string | undefined };
  serve(handler: (req: Request) => Promise<Response> | Response): void;
};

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

const HONORIFICS = new Set(["MR", "MRS", "MISS", "MS", "DR", "CHIEF", "ENGR", "ALHAJI", "ALHAJA"]);

const ALLOWED_IMAGE_PREFIX = /^data:image\/(?:jpeg|jpg|png|webp);base64,/i;
const PUBLIC_AGENT_COLUMNS =
  "id,created_at,name,first_name,last_name,phone,role,status,jurisdiction_type,jurisdiction_id,state_id,local_governments_id,wards_id,polling_units_id,approved,registration_completed";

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

function validateName(value: unknown, label: string): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().replace(/\s+/g, " ");
  if (trimmed.length < 1 || trimmed.length > 100) return null;
  if (/[\r\n\t\x00-\x1f\x7f]/.test(trimmed)) return null;
  return label ? trimmed : null;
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

function parsePositiveInt(value: unknown): number | null {
  const num =
    typeof value === "number"
      ? value
      : typeof value === "string" && /^\d+$/.test(value.trim())
        ? Number.parseInt(value.trim(), 10)
        : NaN;
  return Number.isInteger(num) && num > 0 ? num : null;
}

function verifyNameMatch(
  accountName: string,
  firstName?: string,
  lastName?: string,
): { isMatch: boolean; reason?: string } {
  if (!accountName.trim()) {
    return { isMatch: false, reason: "Account name is empty." };
  }
  const clean = (s: string) =>
    s
      .toUpperCase()
      .replace(/[^A-Z0-9\s]/g, " ")
      .trim();

  const bankTokens = clean(accountName)
    .split(/\s+/)
    .filter((w) => w.length >= 2);
  const candidateTokens = Array.from(
    new Set(
      [firstName || "", lastName || ""]
        .flatMap((part) => clean(part).split(/\s+/))
        .filter((w) => w.length >= 2 && !HONORIFICS.has(w)),
    ),
  );

  if (candidateTokens.length === 0) return { isMatch: true };

  for (const token of candidateTokens) {
    const matched = bankTokens.find((bt) => {
      if (bt === token) return true;
      if (token.length >= 3 && bt.length >= 3) {
        return bt.includes(token) || token.includes(bt);
      }
      return false;
    });
    if (matched) return { isMatch: true };
  }

  return {
    isMatch: false,
    reason: "Bank account name does not match your entered first or last name.",
  };
}

// Simple per-isolate rate limiter (keyed by action + bucket)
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
    body = await readJsonObject(req, 2 * 1024 * 1024);
  } catch {
    return reply({ error: "Invalid request payload" }, 400);
  }

  const action = typeof body.action === "string" ? body.action : "";

  try {
    if (action === "check_phone") {
      if (!allowRate(`check_phone:${clientIp}`, 30)) {
        return reply({ error: "Too many checks. Please wait a moment." }, 429);
      }
      const normalized = typeof body.phone === "string" ? normalizeNigerianPhone(body.phone) : null;
      if (!normalized) {
        return reply({
          valid: false,
          exists: false,
          message: "Please enter a valid 11-digit Nigerian phone number (e.g. 08031234567).",
        });
      }
      const client = serviceClient();
      const { data: existingPhone, error: phoneErr } = await client
        .from("agents")
        .select(
          "id,name,first_name,last_name,phone,state_id,local_governments_id,wards_id,polling_units_id,bank_name,account_name,account_number,registration_completed,password_hash",
        )
        .eq("phone", normalized)
        .limit(1)
        .maybeSingle();
      if (phoneErr) {
        return reply({ error: "Unable to verify phone number right now." }, 503);
      }
      if (existingPhone) {
        const isCompleted =
          existingPhone.registration_completed !== false && existingPhone.password_hash != null;
        if (isCompleted) {
          return reply({
            valid: true,
            exists: true,
            completed: true,
            message:
              "This phone number is already registered. Please sign in or use a different number.",
          });
        }
        return reply({
          valid: true,
          exists: true,
          completed: false,
          prefill: {
            firstName: existingPhone.first_name || "",
            lastName: existingPhone.last_name || "",
            name: existingPhone.name || "",
            phone: existingPhone.phone,
            stateId: existingPhone.state_id,
            lgaId: existingPhone.local_governments_id,
            wardId: existingPhone.wards_id,
            puId: existingPhone.polling_units_id,
            bankName: existingPhone.bank_name || "",
            accountName: existingPhone.account_name || "",
            accountNumber: existingPhone.account_number || "",
          },
        });
      }
      return reply({ valid: true, exists: false, completed: false });
    }

    if (action === "banks") {
      if (!allowRate(`banks:${clientIp}`, 30)) {
        return reply({ error: "Too many requests. Please wait a moment." }, 429);
      }
      const paystackKey = Deno.env.get("PAYSTACK_SECRET_KEY");
      if (!paystackKey) {
        return reply({ error: "Bank verification service is temporarily unavailable." }, 503);
      }
      const res = await fetch("https://api.paystack.co/bank?currency=NGN&perPage=300", {
        headers: {
          Authorization: `Bearer ${paystackKey}`,
          "Content-Type": "application/json",
        },
        signal: AbortSignal.timeout(15000),
        redirect: "error",
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.status || !Array.isArray(json.data)) {
        return reply({ error: "Unable to load Nigerian banks right now." }, 502);
      }
      const banks = json.data
        .filter(
          (b: any) => b && b.active && typeof b.code === "string" && typeof b.name === "string",
        )
        .map((b: any) => ({ id: b.id, name: b.name, code: b.code, active: true }))
        .sort((a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name));
      return reply({ status: true, data: banks });
    }

    if (action === "verify_bank") {
      if (!allowRate(`verify_bank:${clientIp}`, 15)) {
        return reply({ error: "Too many verification attempts. Please wait a minute." }, 429);
      }
      const accountNumber = typeof body.accountNumber === "string" ? body.accountNumber.trim() : "";
      const bankCode = typeof body.bankCode === "string" ? body.bankCode.trim() : "";
      if (!/^[0-9]{10}$/.test(accountNumber) || !/^[0-9]{3,9}$/.test(bankCode)) {
        return reply(
          { status: false, message: "Enter a valid bank and 10-digit account number." },
          400,
        );
      }

      const client = serviceClient();
      const callerPhone =
        typeof body.phone === "string" ? normalizeNigerianPhone(body.phone) : null;
      let acctQuery = client.from("agents").select("id,phone").eq("account_number", accountNumber);
      const { data: existingAcct, error: dupErr } = await acctQuery.limit(1).maybeSingle();
      if (dupErr) {
        return reply({ error: "Unable to verify bank account right now." }, 503);
      }
      if (existingAcct && (!callerPhone || existingAcct.phone !== callerPhone)) {
        return reply(
          {
            status: false,
            code: "DUPLICATE_ACCOUNT",
            message: "This bank account number is already registered in the system.",
          },
          200,
        );
      }

      const paystackKey = Deno.env.get("PAYSTACK_SECRET_KEY");
      if (!paystackKey) {
        return reply({ error: "Bank verification service is temporarily unavailable." }, 503);
      }
      const res = await fetch(
        `https://api.paystack.co/bank/resolve?account_number=${encodeURIComponent(accountNumber)}&bank_code=${encodeURIComponent(bankCode)}`,
        {
          headers: {
            Authorization: `Bearer ${paystackKey}`,
            "Content-Type": "application/json",
          },
          signal: AbortSignal.timeout(15000),
          redirect: "error",
        },
      );
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.status || !json?.data?.account_name) {
        return reply(
          {
            status: false,
            message: json?.message || "Could not verify this account number.",
          },
          200,
        );
      }

      const firstName = typeof body.firstName === "string" ? body.firstName.trim() : "";
      const lastName = typeof body.lastName === "string" ? body.lastName.trim() : "";
      const match = verifyNameMatch(String(json.data.account_name), firstName, lastName);
      if (!match.isMatch) {
        return reply(
          {
            status: false,
            code: "NAME_MISMATCH",
            message: match.reason,
          },
          200,
        );
      }

      return reply({
        status: true,
        data: {
          account_number: String(json.data.account_number || accountNumber),
          account_name: String(json.data.account_name),
          bank_id: json.data.bank_id ?? null,
        },
      });
    }

    if (action !== "register") {
      return reply({ error: "Unknown action" }, 400);
    }

    if (!allowRate(`register:${clientIp}`, 10, 5 * 60_000)) {
      return reply({ error: "Too many registration attempts. Please try again shortly." }, 429);
    }

    const firstName = validateName(body.firstName, "First Name");
    const lastName = validateName(body.lastName, "Last Name");
    if (!firstName || !lastName) {
      return reply({ error: "Valid first name and last name are required." }, 400);
    }

    const phone = typeof body.phone === "string" ? normalizeNigerianPhone(body.phone) : null;
    if (!phone) {
      return reply({ error: "Please enter a valid 11-digit Nigerian phone number." }, 400);
    }

    const pwdError = validatePasswordStrength(body.password);
    if (pwdError) {
      return reply({ error: pwdError }, 400);
    }

    let profilePictureUrl: string | null = null;
    if (typeof body.picture === "string" && body.picture.trim().length > 0) {
      const pic = body.picture.trim();
      if (!ALLOWED_IMAGE_PREFIX.test(pic) || pic.length > 1_000_000) {
        return reply(
          { error: "Profile photo must be a valid JPEG, PNG, or WebP image under 750KB." },
          400,
        );
      }
      profilePictureUrl = pic;
    }

    const stateId = parsePositiveInt(body.stateId);
    const lgaId = parsePositiveInt(body.lgaId);
    const wardId = parsePositiveInt(body.wardId);
    const puId = parsePositiveInt(body.puId);
    if (!stateId || !lgaId || !wardId || !puId) {
      return reply({ error: "Please select your State, LGA, Ward, and Polling Unit." }, 400);
    }

    let bankName: string | null = null;
    let accountName: string | null = null;
    let accountNumber: string | null = null;
    if (typeof body.accountNumber === "string" && body.accountNumber.trim().length > 0) {
      const cleanAcct = body.accountNumber.trim();
      if (!/^[0-9]{10}$/.test(cleanAcct)) {
        return reply({ error: "Account number must be exactly 10 digits." }, 400);
      }
      const cleanBankName = typeof body.bankName === "string" ? body.bankName.trim() : "";
      const cleanAcctName = typeof body.accountName === "string" ? body.accountName.trim() : "";
      if (
        !cleanBankName ||
        !cleanAcctName ||
        cleanBankName.length > 150 ||
        cleanAcctName.length > 150
      ) {
        return reply({ error: "Bank details must be verified before submitting." }, 400);
      }
      bankName = cleanBankName;
      accountName = cleanAcctName;
      accountNumber = cleanAcct;
    }

    const client = serviceClient();

    // Validate complete geographic hierarchy server-side
    const [stateRes, lgaRes, wardRes, puRes] = await Promise.all([
      client.from("states").select("id,name").eq("id", stateId).maybeSingle(),
      client
        .from("local_governments")
        .select("id,name,state_id")
        .eq("id", lgaId)
        .eq("state_id", stateId)
        .maybeSingle(),
      client
        .from("wards")
        .select("id,name,state_id,localgovernment_id")
        .eq("id", wardId)
        .eq("state_id", stateId)
        .eq("localgovernment_id", lgaId)
        .maybeSingle(),
      client
        .from("polling_units")
        .select("id,name,state_id,localgovernment_id,ward_id")
        .eq("id", puId)
        .eq("state_id", stateId)
        .eq("localgovernment_id", lgaId)
        .eq("ward_id", wardId)
        .maybeSingle(),
    ]);

    if (
      stateRes.error ||
      !stateRes.data ||
      lgaRes.error ||
      !lgaRes.data ||
      wardRes.error ||
      !wardRes.data ||
      puRes.error ||
      !puRes.data
    ) {
      return reply(
        { error: "Invalid jurisdiction selection. Please re-select your polling unit." },
        400,
      );
    }

    // Check if phone exists (either already completed or pre-filled pending registration)
    const { data: existingPhone, error: phoneErr } = await client
      .from("agents")
      .select(
        "id,registration_completed,password_hash,state_id,local_governments_id,wards_id,polling_units_id",
      )
      .eq("phone", phone)
      .limit(1)
      .maybeSingle();
    if (phoneErr) {
      return reply({ error: "Registration temporarily unavailable." }, 503);
    }
    const isCompletingPrefill =
      Boolean(existingPhone) &&
      (existingPhone?.registration_completed === false || existingPhone?.password_hash == null);

    if (existingPhone && !isCompletingPrefill) {
      return reply(
        {
          error:
            "This phone number is already registered. Please sign in or use a different number.",
        },
        409,
      );
    }

    if (isCompletingPrefill && existingPhone) {
      if (
        (existingPhone.state_id != null && stateId !== existingPhone.state_id) ||
        (existingPhone.local_governments_id != null &&
          lgaId !== existingPhone.local_governments_id) ||
        (existingPhone.wards_id != null && wardId !== existingPhone.wards_id)
      ) {
        return reply({ error: "Your pre-assigned State, LGA, or Ward cannot be changed." }, 403);
      }
    }

    // Discreet higher-admin confirmation code check is ONLY required for brand-new registrations
    if (!isCompletingPrefill) {
      const codeCheck = await verifyPuConfirmationCode(
        client,
        { stateId, lgaId, wardId },
        body.confirmationCode,
        { compulsory: stateId === 24 },
      );
      if (!codeCheck.ok) {
        return reply({ error: codeCheck.error || "Invalid confirmation code." }, 403);
      }
    }

    // Check bank account uniqueness if provided
    if (accountNumber) {
      let acctQuery = client.from("agents").select("id").eq("account_number", accountNumber);
      if (isCompletingPrefill && existingPhone?.id) {
        acctQuery = acctQuery.neq("id", existingPhone.id);
      }
      const { data: existingAcct, error: acctErr } = await acctQuery.limit(1).maybeSingle();
      if (acctErr) {
        return reply({ error: "Registration temporarily unavailable." }, 503);
      }
      if (existingAcct) {
        return reply(
          { error: "This bank account number is already registered to another agent." },
          409,
        );
      }
    }

    const passwordHash = await hashPassword(body.password as string);

    const agentFields = {
      name: `${firstName} ${lastName}`.trim(),
      first_name: firstName,
      last_name: lastName,
      phone,
      role: "pu_agent",
      status: "Active",
      jurisdiction_type: "pu",
      jurisdiction_id: `pu_${puId}`,
      ...(profilePictureUrl ? { profile_picture_url: profilePictureUrl } : {}),
      bank_name: bankName,
      account_name: accountName,
      account_number: accountNumber,
      state_id: stateId,
      local_governments_id: lgaId,
      wards_id: wardId,
      polling_units_id: puId,
      password_hash: passwordHash,
      registration_completed: true,
    };

    const { data: savedAgent, error: saveErr } =
      isCompletingPrefill && existingPhone?.id
        ? await client
            .from("agents")
            .update(agentFields)
            .eq("id", existingPhone.id)
            .select(PUBLIC_AGENT_COLUMNS)
            .single()
        : await client
            .from("agents")
            .insert({
              ...agentFields,
              approved: true,
              daily_outreach_target: 10,
              whatsapp_earnings_balance: 0,
              supporting_documents: [],
            })
            .select(PUBLIC_AGENT_COLUMNS)
            .single();

    if (saveErr) {
      console.error("agent-register save failed", {
        code: saveErr.code,
        message: saveErr.message,
      });
      if (saveErr.code === "23505") {
        return reply(
          {
            error:
              "This phone number is already registered. Please sign in or use a different number.",
          },
          409,
        );
      }
      return reply(
        { error: "Could not complete registration. Please check your details and try again." },
        400,
      );
    }

    const inserted = savedAgent;

    let sms = null;
    try {
      const smsId = crypto.randomUUID();
      const welcomeMessage = loginMessage(
        firstName,
        phone,
        String(body.password),
        req,
        Deno.env.get("AGENT_ALLOWED_ORIGINS"),
      );
      sms = await createSmsService(smsStore(client), (key) =>
        key === "SMS_PROVIDER" ? Deno.env.get(key) || "kudisms" : Deno.env.get(key),
      ).submit(smsId, inserted.id, inserted.id, phone, welcomeMessage, true);
      await recordKudiSmsLog(client, {
        id: smsId,
        recipient: phone,
        message: welcomeMessage,
        result: sms,
        metadata: { agent_id: inserted.id, type: "self_registration_credentials" },
      });
    } catch (smsErr) {
      console.warn("agent-register SMS warning", smsErr);
    }

    return reply(
      {
        agent: inserted,
        sms,
        jurisdiction: {
          state: stateRes.data.name,
          lga: lgaRes.data.name,
          ward: wardRes.data.name,
          pollingUnit: puRes.data.name,
        },
      },
      201,
    );
  } catch {
    return reply({ error: "Registration temporarily unavailable. Please try again." }, 503);
  }
});
