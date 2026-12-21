import { routeAgentAction, type IncomingMessage } from "./green-api-intake.ts";

type Photo = Extract<IncomingMessage, { kind: "photo" }>;
type Election = "governorship" | "presidential" | "senate" | "house" | "state_house";

export type ScannedResult = {
  pollingUnitCode: string | null;
  electionType: Election | null;
  votes: readonly { party: string; count: number }[];
  valid: number;
  rejected: number;
  cast: number;
  year?: number | null;
  form?: Record<string, unknown>;
};

type DraftReceipt = {
  reference: string;
  publication?: string;
  status?: string;
  mode?: "test" | "live";
  pollingUnitName?: string;
};
type ReviewState = "consistent" | "totals_mismatch";
type Confirmation = "submitted" | "already_submitted" | "needs_review" | "not_found" | "expired";

type ResultAgentServices = {
  downloadPhoto: (message: Photo) => Promise<Uint8Array>;
  scanPhoto: (image: Uint8Array, mimeType: string) => Promise<ScannedResult | null>;
  saveDraft: (
    message: Photo,
    result: ScannedResult,
    image: Uint8Array,
    review: ReviewState,
  ) => Promise<DraftReceipt>;
  confirmDraft: (message: IncomingMessage, reference: string) => Promise<Confirmation>;
  requestReplacement: (message: IncomingMessage, reference: string) => Promise<boolean>;
  correctVotes?: (
    message: IncomingMessage,
    action: { reference?: string; party: string; votes: number; previous?: number },
  ) => Promise<string>;
  answerText?: (message: Extract<IncomingMessage, { kind: "text" }>) => Promise<string>;
  reply: (message: IncomingMessage, text: string) => Promise<string>;
};

const electionNames: Record<Election, string> = {
  governorship: "Governorship",
  presidential: "Presidential",
  senate: "Senate",
  house: "House of Representatives",
  state_house: "State House of Assembly",
};

function canSummarize(
  result: ScannedResult,
): result is ScannedResult & { electionType: Election; pollingUnitCode: string } {
  if (!result.electionType || !Object.hasOwn(electionNames, result.electionType)) return false;
  if (!result.pollingUnitCode || !/^\d{2}-\d{2}-\d{2}-\d{3}$/.test(result.pollingUnitCode))
    return false;
  if (result.votes.length > 100) return false;
  return (
    [result.valid, result.rejected, result.cast].every(
      (count) => Number.isSafeInteger(count) && count >= 0,
    ) &&
    result.votes.every(
      ({ party, count }) =>
        /^[\p{L}\p{N} .&'-]{1,60}$/u.test(party) && Number.isSafeInteger(count) && count >= 0,
    )
  );
}

const confirmationReplies: Record<Confirmation, string> = {
  submitted: "Test confirmation recorded. This scan is outside the official tally.",
  already_submitted: "This test result has already been confirmed.",
  needs_review: "Your test photo is saved for review. It is outside the official tally.",
  not_found:
    "I couldn’t find that reference in this chat. Check the reference in your result summary.",
  expired: "That reference has expired. Please send the election sheet again.",
};

const publicationMessages: Record<string, string> = {
  test_only:
    "This sheet arrived before Election Day mode was enabled. Send it again only if it belongs to the live election.",
  wrong_year:
    "Photo saved for review. I couldn’t match the election year on the sheet to the active election year.",
  unmatched:
    "Photo saved for review. I couldn’t match this WhatsApp number and sheet to an assigned polling unit.",
  unverified_sender:
    "Sheet linked to this polling unit for review. This WhatsApp number could not be verified for that unit.",
  unknown_unit:
    "Photo saved for review. I couldn’t find a unique polling unit for the code printed on the sheet. Please check the code.",
  exists:
    "This polling unit already has an election result from another upload. Ask your administrator to check it before replacing it.",
  newer_result: "A newer update is already saved for this polling unit and election.",
  invalid:
    "Photo saved for review. Please check that the election details and vote figures are readable.",
};

export function createResultAgent(services: ResultAgentServices) {
  return async (message: IncomingMessage) => {
    const action = routeAgentAction(message);
    if (message.kind === "photo") {
      const image = await services.downloadPhoto(message);
      const result = await services.scanPhoto(image, message.mimeType);
      if (!result || !canSummarize(result)) {
        return services.reply(
          message,
          "I couldn’t read the election, polling-unit code or vote figures clearly. Please send a clearer photo of the whole election sheet.",
        );
      }

      const partyVotes = result.votes.reduce((total, { count }) => total + count, 0);
      const totalsMatch =
        partyVotes === result.valid &&
        result.valid +
          result.rejected +
          Number(result.form?.number_of_spoiled_ballot_papers ?? 0) ===
          result.cast;
      const receipt = await services.saveDraft(
        message,
        result,
        image,
        totalsMatch ? "consistent" : "totals_mismatch",
      );
      const summary = [
        "Election sheet " + receipt.reference,
        electionNames[result.electionType] + " · " + result.pollingUnitCode,
        ...(receipt.pollingUnitName ? [receipt.pollingUnitName] : []),
        ...result.votes.map(({ party, count }) => party + " " + count),
        "Valid " + result.valid + " · Rejected " + result.rejected + " · Cast " + result.cast,
        receipt.publication === "saved"
          ? `${receipt.mode === "test" ? "Test result saved." : "Result saved."}${receipt.status === "verified" ? "" : " The figures need review."}`
          : (publicationMessages[receipt.publication ?? ""] ?? "Your photo is saved for review."),
        receipt.publication === "saved"
          ? `To correct a vote count, reply ${receipt.reference} APC 45 using the party and number on your sheet. Send a clearer photo to replace this result.`
          : receipt.publication === "unverified_sender"
            ? ""
            : "If the sheet is hard to read, send a clearer photo.",
      ].filter(Boolean);
      return services.reply(message, summary.join("\n"));
    }

    switch (action.kind) {
      case "correct_votes":
        return services.reply(
          message,
          services.correctVotes
            ? await services.correctVotes(message, action)
            : "Result corrections are unavailable right now.",
        );
      case "confirm_result": {
        const outcome = await services.confirmDraft(message, action.reference);
        return services.reply(message, confirmationReplies[outcome]);
      }
      case "request_replacement": {
        const found = await services.requestReplacement(message, action.reference);
        return services.reply(
          message,
          found ? "Send a new photo of the election sheet." : confirmationReplies.not_found,
        );
      }
      case "reply":
        return services.reply(
          message,
          message.kind === "text" && services.answerText
            ? await services.answerText(message)
            : action.message,
        );
      default:
        throw new Error("Photo action requires an incoming photo");
    }
  };
}
