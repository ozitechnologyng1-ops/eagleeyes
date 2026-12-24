// EGAB browser-routed dispatch disabled while KudiSMS is active
// import { prepareBrowserSms } from "../_shared/browser-sms.ts";
import { authorizeAgentRequest } from "../_shared/agent-session.ts";
import { hashPassword } from "../_shared/agent-security.ts";
import { createSmsService, loginMessage, smsStore } from "../_shared/agent-sms.ts";
import { recordKudiSmsLog } from "../_shared/kudisms.ts";
import { ADMIN_CODE_ROLES, generateAdminApprovalCode } from "../_shared/approval-code.ts";

Deno.serve(async (req: Request) => {
  const access = await authorizeAgentRequest(req, "agent-admin", 4194304);
  if (access instanceof Response) return access;
  const { headers, client, session, body } = access;
  const reply = (data: unknown, status = 200) =>
    new Response(JSON.stringify(data), {
      status,
      headers: { ...headers, "Content-Type": "application/json" },
    });
  try {
    if (body.action === "delete") {
      if (
        typeof body.id !== "string" ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(body.id)
      )
        return reply({ error: "Invalid agent" }, 400);

      const caller = session.agent;
      if (!caller || (caller.role !== "national_admin" && caller.role !== "state_admin")) {
        return reply({ error: "Only National and State Admins can delete agents" }, 403);
      }

      if (caller.id === body.id) {
        return reply({ error: "You cannot delete your own account" }, 400);
      }

      const { data: target, error: targetErr } = await client
        .from("agents")
        .select("id, role, state_id, name")
        .eq("id", body.id)
        .maybeSingle();

      if (targetErr || !target) {
        return reply({ error: "Agent not found" }, 404);
      }

      if (caller.role === "state_admin") {
        if (target.role === "national_admin" || target.role === "state_admin") {
          return reply({ error: "State Admins cannot delete National or State Admins" }, 403);
        }
        if (caller.state_id == null || target.state_id !== caller.state_id) {
          return reply({ error: "State Admins can only delete agents in their own state" }, 403);
        }
      }

      await client
        .from("treasury_allocations")
        .update({ updated_by: null })
        .eq("updated_by", target.id);
      await client
        .from("whatsapp_instances")
        .update({ assigned_agent_id: null })
        .eq("assigned_agent_id", target.id);
      await client
        .from("whatsapp_group_monitors")
        .update({ added_by_agent_id: null })
        .eq("added_by_agent_id", target.id);

      const { error: deleteErr } = await client.from("agents").delete().eq("id", target.id);
      if (deleteErr) {
        return reply({ error: deleteErr.message || "Failed to delete agent" }, 500);
      }

      return reply({ success: true, deletedId: target.id });
    }

    if (body.action === "bulk_import_xlsx") {
      const caller = session.agent;
      if (!caller || (caller.role !== "national_admin" && caller.role !== "state_admin")) {
        return reply({ error: "Only National and State Admins can import Excel sheets" }, 403);
      }
      const stateId =
        typeof body.stateId === "number" && Number.isInteger(body.stateId)
          ? body.stateId
          : caller.state_id || 24;
      if (caller.role === "state_admin" && caller.state_id !== stateId) {
        return reply({ error: "State Admins can only import agents for their own state" }, 403);
      }
      if (stateId !== 24) {
        return reply({ error: "Excel sheet import is currently restricted to Lagos State" }, 400);
      }
      if (!Array.isArray(body.rows) || body.rows.length === 0 || body.rows.length > 1500) {
        return reply({ error: "Provide between 1 and 1500 rows per batch" }, 400);
      }

      const normPhone = (raw: unknown): string | null => {
        const digits = String(raw ?? "").replace(/\D/g, "");
        let local = "";
        if (digits.startsWith("234") && digits.length === 13) local = "0" + digits.slice(3);
        else if (digits.startsWith("0") && digits.length === 11) local = digits;
        else if (digits.length === 10 && /^[789]/.test(digits)) local = "0" + digits;
        else return null;
        return /^0[789]\d{9}$/.test(local) ? local : null;
      };

      const splitName = (rawName: unknown) => {
        const s = String(rawName ?? "")
          .trim()
          .replace(/\s+/g, " ");
        if (!s) return null;
        if (s.includes(",")) {
          const idx = s.indexOf(",");
          const last = s.slice(0, idx).trim();
          const first = s.slice(idx + 1).trim();
          const full = `${first} ${last}`.trim();
          return { firstName: first || last, lastName: last, fullName: full };
        }
        const parts = s.split(" ");
        if (parts.length >= 2) {
          return { firstName: parts[0], lastName: parts.slice(1).join(" "), fullName: s };
        }
        return { firstName: s, lastName: "", fullName: s };
      };

      const delims = Array.from(
        new Set(
          body.rows
            .map((r: any) => String(r?.delimitation ?? "").trim())
            .filter((d: string) => d.length > 0),
        ),
      );

      const puMap = new Map<string, { id: number; localgovernment_id: number; ward_id: number }>();
      if (delims.length > 0) {
        const { data: puRows } = await client
          .from("polling_units")
          .select('id, localgovernment_id, ward_id, "puId"')
          .eq("state_id", stateId)
          .in("puId", delims);
        for (const p of puRows || []) {
          if (p.puId) puMap.set(String(p.puId).trim(), p);
        }
      }

      const { data: wardRows } = await client
        .from("wards")
        .select("id, name, localgovernment_id")
        .eq("state_id", stateId);
      const wardByName = new Map<string, { id: number; localgovernment_id: number }>();
      for (const w of wardRows || []) {
        const key = String(w.name || "")
          .trim()
          .toUpperCase();
        if (key && !wardByName.has(key)) wardByName.set(key, w);
      }

      let skippedInvalid = 0;
      let unmatchedCount = 0;
      const seenBatchPhones = new Set<string>();
      const candidates: any[] = [];

      for (const raw of body.rows as any[]) {
        const parsedName = splitName(raw?.agentName);
        const phone = normPhone(raw?.phone);
        if (!parsedName || !phone || seenBatchPhones.has(phone)) {
          skippedInvalid += 1;
          continue;
        }
        seenBatchPhones.add(phone);

        const delim = String(raw?.delimitation ?? "").trim();
        const pu = delim ? puMap.get(delim) : undefined;
        let lgaId: number | null = pu?.localgovernment_id ?? null;
        let wardId: number | null = pu?.ward_id ?? null;
        let puId: number | null = pu?.id ?? null;

        if (!puId) {
          const wardKey = String(raw?.wardName ?? "")
            .trim()
            .toUpperCase();
          const wardMatch = wardKey ? wardByName.get(wardKey) : undefined;
          if (wardMatch) {
            wardId = wardMatch.id;
            lgaId = wardMatch.localgovernment_id;
          } else {
            unmatchedCount += 1;
            continue;
          }
        }

        const rawStatus = String(raw?.verificationStatus ?? "")
          .trim()
          .toLowerCase();
        const approved = rawStatus ? rawStatus === "approved" : true;

        const acctNum = String(raw?.accountNumber ?? "").replace(/\D/g, "");
        const hasValidAcct = /^\d{10}$/.test(acctNum);

        candidates.push({
          name: parsedName.fullName,
          first_name: parsedName.firstName,
          last_name: parsedName.lastName,
          phone,
          role: "pu_agent",
          status: "Active",
          jurisdiction_type: puId ? "pu" : "ward",
          jurisdiction_id: puId ? `pu_${puId}` : `ward_${wardId}`,
          state_id: stateId,
          local_governments_id: lgaId,
          wards_id: wardId,
          polling_units_id: puId,
          bank_name: hasValidAcct ? String(raw?.bankName ?? "").trim() || null : null,
          account_name: hasValidAcct ? String(raw?.accountName ?? "").trim() || null : null,
          account_number: hasValidAcct ? acctNum : null,
          password_hash: null,
          approved,
          registration_completed: false,
          daily_outreach_target: 10,
          whatsapp_earnings_balance: 0,
          supporting_documents: [],
        });
      }

      if (candidates.length === 0) {
        return reply({ inserted: 0, skippedExisting: 0, skippedInvalid, unmatchedCount });
      }

      const phones = candidates.map((c) => c.phone);
      const { data: existingRows } = await client
        .from("agents")
        .select("phone")
        .in("phone", phones);
      const existingSet = new Set((existingRows || []).map((r: any) => String(r.phone)));
      const toInsert = candidates.filter((c) => !existingSet.has(c.phone));
      const skippedExisting = candidates.length - toInsert.length;

      if (toInsert.length > 0) {
        const { error: insertErr } = await client
          .from("agents")
          .upsert(toInsert, { onConflict: "phone", ignoreDuplicates: true });
        if (insertErr) {
          return reply({ error: insertErr.message || "Failed to import agents" }, 500);
        }
      }

      return reply({
        inserted: toInsert.length,
        skippedExisting,
        skippedInvalid,
        unmatchedCount,
      });
    }

    if (body.action !== "create" && body.action !== "update")
      return reply({ error: "Invalid action" }, 400);
    if (
      body.action === "update" &&
      (typeof body.id !== "string" ||
        !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(body.id))
    )
      return reply({ error: "Invalid agent" }, 400);
    if (!body.values || typeof body.values !== "object" || Array.isArray(body.values))
      return reply({ error: "Invalid fields" }, 400);
    const values = { ...body.values } as Record<string, unknown>;
    const registrationPassword = typeof values.password === "string" ? values.password : null;
    if ("password_hash" in values || "pass" in values)
      return reply({ error: "Invalid fields" }, 400);
    if ("password" in values) {
      if (
        typeof values.password !== "string" ||
        values.password.length < 6 ||
        values.password.length > 1024
      )
        return reply({ error: "Password must be at least 6 characters" }, 400);
      values.password_hash = await hashPassword(values.password);
      delete values.password;
    }
    const { data, error } = await client.rpc("agent_write_secure", {
      p_token_hash: session.tokenHash,
      p_target_id: body.action === "create" ? null : body.id,
      p_values: values,
    });
    if (error) {
      const caller = session.agent;
      const phoneConflict =
        error.code === "23505" &&
        (error.message === "Phone already assigned" ||
          error.message.includes('"agents_phone_key"'));
      if (body.action === "create" && phoneConflict && typeof values.phone === "string") {
        const message =
          "This phone number is already registered to an agent. Edit the existing agent or enter a different number.";
        if (caller.role === "national_admin") return reply({ error: message }, 409);
        if (
          caller.role === "state_admin" &&
          caller.state_id != null &&
          values.state_id === caller.state_id &&
          (values.role === "pu_agent" ||
            values.role === "ward_admin" ||
            values.role === "lga_admin")
        ) {
          const { data: existing } = await client
            .from("agents")
            .select("id")
            .eq("state_id", caller.state_id)
            .eq("phone", values.phone)
            .limit(1)
            .maybeSingle();
          if (existing) return reply({ error: message }, 409);
        }
      }
      return reply(
        { error: "Agent change rejected; check permissions and field values" },
        error.code === "28000" ? 401 : error.code === "42501" ? 403 : 400,
      );
    }
    let sms;
    let smsDispatch;
    if (body.action === "create" && data?.id && ADMIN_CODE_ROLES.has(String(data.role))) {
      try {
        await client.from("agent_approval_codes").upsert(
          {
            agent_id: data.id,
            code: generateAdminApprovalCode(String(data.phone || "")),
          },
          { onConflict: "agent_id", ignoreDuplicates: true },
        );
      } catch {
        // Non-fatal if approval code table is unavailable
      }
    }
    if (registrationPassword && data?.id && (body.action === "create" || body.notifySms === true)) {
      const id = crypto.randomUUID();
      try {
        const message = loginMessage(
          String(data.first_name || data.name || "Agent").split(" ")[0],
          String(data.phone),
          registrationPassword,
          req,
          Deno.env.get("AGENT_ALLOWED_ORIGINS"),
        );
        // EGAB browser dispatch disabled while KudiSMS is active
        // if (body.smsTransport === "browser") {
        //   const prepared = await prepareBrowserSms(...);
        //   sms = prepared.sms;
        //   smsDispatch = prepared.dispatch;
        // } else
        sms = await createSmsService(smsStore(client), (key) =>
          key === "SMS_PROVIDER" ? Deno.env.get(key) || "kudisms" : Deno.env.get(key),
        ).submit(id, session.agent.id, data.id, String(data.phone), message, true);
        await recordKudiSmsLog(client, {
          id,
          recipient: String(data.phone),
          message,
          result: sms,
          metadata: { agent_id: data.id, type: "agent_registration_credentials" },
        });
      } catch {
        sms = { id, status: "unavailable", code: "SMS_UNAVAILABLE" };
      }
    }
    return reply({ agent: data, sms, smsDispatch });
  } catch {
    return reply({ error: "Request temporarily unavailable" }, 503);
  }
});
