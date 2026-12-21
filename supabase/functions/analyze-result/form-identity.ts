export type FormReviewFinding = {
  kind: "mismatch" | "unverified";
  field: "election" | "polling_unit";
  message: string;
};

const electionTitles = {
  governorship: "Governorship",
  presidential: "Presidential",
  senate: "Senate",
  house: "House of Representatives",
  state_house: "State House of Assembly",
} as const;

export function normalizeCe8aCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const parts = value
    .normalize("NFKC")
    .trim()
    .split(/\s*[-/\u2010-\u2015\u2212]\s*|\s+/u);
  if (parts.length !== 4 || parts.some((part) => !/^\d{1,3}$/.test(part))) return null;
  const codes = parts.map(Number);
  if (codes.some((code, index) => code < 1 || code > (index === 3 ? 999 : 99))) return null;
  return codes.map((code, index) => String(code).padStart(index === 3 ? 3 : 2, "0")).join("-");
}

export function readCe8aElection(form: Record<string, unknown>) {
  const title = typeof form.election_title === "string" ? form.election_title : "";
  return /\bgovernorship\b/i.test(title)
    ? "governorship"
    : /\bpresidential\b/i.test(title)
      ? "presidential"
      : /\bsenat(?:e|orial)\b/i.test(title)
        ? "senate"
        : /\bhouse\s+of\s+representatives\b/i.test(title)
          ? "house"
          : /\bhouse\s+of\s+assembly\b/i.test(title)
            ? "state_house"
            : null;
}

export function reviewCe8aAssignment(
  form: Record<string, unknown>,
  selection: unknown,
  assignmentCode?: string | null,
): FormReviewFinding[] {
  const findings: FormReviewFinding[] = [];
  const election = readCe8aElection(form);

  if (typeof selection === "string" && Object.hasOwn(electionTitles, selection)) {
    if (!election) {
      findings.push({
        kind: "unverified",
        field: "election",
        message: "Election type could not be read from the form heading.",
      });
    } else if (selection !== election) {
      findings.push({
        kind: "mismatch",
        field: "election",
        message: `Scanned election: ${electionTitles[election]}. Selected election: ${electionTitles[selection as keyof typeof electionTitles]}.`,
      });
    }
  }

  if (assignmentCode === undefined) return findings;
  const expected = normalizeCe8aCode(assignmentCode);
  const printed = normalizeCe8aCode(form.polling_unit_code);
  if (!expected || !printed) {
    findings.push({
      kind: "unverified",
      field: "polling_unit",
      message: "Polling-unit code could not be confirmed.",
    });
  } else if (printed !== expected) {
    findings.push({
      kind: "mismatch",
      field: "polling_unit",
      message: `Scanned code: ${printed}. Assigned code: ${expected}.`,
    });
  }
  return findings;
}
