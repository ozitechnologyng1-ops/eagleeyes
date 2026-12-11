import { normalizeCe8aCode } from "../../supabase/functions/analyze-result/form-identity";
import wardCentres from "../data/lagosWardCentres.json";

type WardCentre = { ward: string; lga: string; venue: string | null; page: number };

export const pollingUnitReviewMaxLength = 500;

export function getLagosWardCentre(pollingUnitCode: string | null | undefined) {
  const code = normalizeCe8aCode(pollingUnitCode);
  if (!code?.startsWith("24-")) return null;
  return (wardCentres as Record<string, WardCentre | undefined>)[code.slice(0, 8)] ?? null;
}
