import { constantTimeEqual } from "./agent-security.ts";

export const ADMIN_CODE_ROLES = new Set(["ward_admin", "lga_admin", "state_admin"]);

export function generateAdminApprovalCode(phone?: string | null): string {
  const digits = String(phone || "").replace(/\D/g, "");
  if (digits.length >= 4) {
    return `OLADC${digits.slice(-4)}`;
  }
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  const suffix = String(buf[0] % 10000).padStart(4, "0");
  return `OLADC${suffix}`;
}

export async function verifyPuConfirmationCode(
  client: any,
  jurisdiction: {
    stateId: number | null;
    lgaId: number | null;
    wardId: number | null;
  },
  enteredCode: unknown,
  options?: { compulsory?: boolean },
): Promise<{ ok: boolean; error?: string }> {
  const { stateId, lgaId, wardId } = jurisdiction;
  const isCompulsory = Boolean(options?.compulsory) || stateId === 24;
  const candidate = typeof enteredCode === "string" ? enteredCode.trim() : "";

  if (isCompulsory && !candidate) {
    return {
      ok: false,
      error:
        "Admin confirmation code is required. Please obtain a valid code from your Ward, LGA, or State Admin.",
    };
  }

  const filters: string[] = [];
  if (wardId) filters.push(`and(role.eq.ward_admin,wards_id.eq.${wardId})`);
  if (lgaId) filters.push(`and(role.eq.lga_admin,local_governments_id.eq.${lgaId})`);
  if (stateId) filters.push(`and(role.eq.state_admin,state_id.eq.${stateId})`);

  if (filters.length === 0) {
    return isCompulsory
      ? {
          ok: false,
          error: "Invalid confirmation code. Please check with your Ward, LGA, or State Admin.",
        }
      : { ok: true };
  }

  const { data: admins, error: adminErr } = await client
    .from("agents")
    .select("id")
    .ilike("status", "active")
    .or(filters.join(","));

  if (adminErr) {
    return { ok: false, error: "Unable to verify confirmation code right now. Please try again." };
  }

  const adminIds = Array.isArray(admins)
    ? admins.map((a: { id: string }) => a.id).filter(Boolean)
    : [];
  if (adminIds.length === 0) {
    return isCompulsory
      ? {
          ok: false,
          error: "Invalid confirmation code. Please check with your Ward, LGA, or State Admin.",
        }
      : { ok: true };
  }

  const { data: codeRows, error: codeErr } = await client
    .from("agent_approval_codes")
    .select("code")
    .in("agent_id", adminIds);

  if (codeErr) {
    return { ok: false, error: "Unable to verify confirmation code right now. Please try again." };
  }

  const activeCodes = (Array.isArray(codeRows) ? codeRows : [])
    .map((r: { code?: string | null }) => (typeof r.code === "string" ? r.code.trim() : ""))
    .filter((c: string) => c.length > 0);

  if (activeCodes.length === 0) {
    // Higher admins do not have a confirmation code set -> discreetly allow unless compulsory
    return isCompulsory
      ? {
          ok: false,
          error: "Invalid confirmation code. Please check with your Ward, LGA, or State Admin.",
        }
      : { ok: true };
  }

  if (!candidate) {
    return {
      ok: false,
      error:
        "Confirmation code is required. Please obtain a valid code from your Ward, LGA, or State Admin.",
    };
  }

  const matched = activeCodes.some((validCode: string) => constantTimeEqual(candidate, validCode));
  if (!matched) {
    return {
      ok: false,
      error: "Invalid confirmation code. Please check with your Ward, LGA, or State Admin.",
    };
  }

  return { ok: true };
}
