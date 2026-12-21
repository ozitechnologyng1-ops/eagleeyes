import { normalizeCe8aCode } from "../analyze-result/form-identity.ts";

export type PollingUnitMatch = { id: number; name: string };

export function pollingUnitCodeVariants(value: string, stateId: number): string[] {
  const code = normalizeCe8aCode(value);
  if (!code || Number(code.slice(0, 2)) !== stateId) return [];
  const parts = code.split("-").map((part) => [...new Set([part, String(Number(part))])]);
  parts[0] = [...parts[0], parts[0][0].padStart(3, "0")];
  return parts
    .reduce<string[][]>(
      (codes, part) => codes.flatMap((prefix) => part.map((piece) => [...prefix, piece])),
      [[]],
    )
    .flatMap((code) => [code.join("-"), code.join("/")]);
}

export function uniquePollingUnit(rows: PollingUnitMatch[]): PollingUnitMatch | null {
  const unique = new Map(rows.map((row) => [row.id, row]));
  return unique.size === 1 ? (unique.values().next().value ?? null) : null;
}
