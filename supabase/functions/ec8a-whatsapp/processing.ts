import type { serviceClient } from "../_shared/agent-session.ts";
import { normalizeCe8aCode, readCe8aElection } from "../analyze-result/form-identity.ts";
import { scanResultImage } from "../analyze-result/handler.ts";
import { bytesToBase64 } from "./credentials.ts";
import { answerQuestion, privateReply } from "./conversation.ts";
import { PhotoDownloadError, type createGreenApiClient } from "./green-api-client.ts";
import type { IncomingMessage } from "./green-api-intake.ts";
import { createResultAgent, type ScannedResult } from "./result-agent.ts";
import { pollingUnitCodeVariants, uniquePollingUnit } from "./polling-unit.ts";

type Client = ReturnType<typeof serviceClient>;
type GreenApi = ReturnType<typeof createGreenApiClient>;
const messages = "ec8a_whatsapp_messages";
const bucket = "ec8a-whatsapp-tests";
type Publication = {
  outcome: string;
  status?: string;
  mode?: "test" | "live";
  previousVotes?: number | null;
};

const formFields = [
  "election_title",
  "form_type",
  "state",
  "local_government_area",
  "registration_area",
  "polling_unit",
  "polling_unit_code",
  "number_of_voters_on_register",
  "number_of_accredited_voters",
  "number_of_ballot_papers_issued",
  "number_of_unused_ballot_papers",
  "number_of_spoiled_ballot_papers",
  "number_of_valid_votes",
  "number_of_rejected_ballots",
  "total_number_of_used_ballots",
  "total_votes_cast",
] as const;
export const maxAttempts = 3;

export function senderPhones(senderId: string, chatId: string) {
  if (chatId !== senderId || !/^234[789]\d{9}@c\.us$/.test(senderId)) return [];
  const national = senderId.slice(3, -5);
  return ["0" + national, "234" + national, "+234" + national];
}

async function matchedAgent(
  client: Client,
  stateId: number,
  message: IncomingMessage,
  code: string,
) {
  const phones = senderPhones(message.senderId, message.chatId);
  if (!phones.length) return null;
  const { data: agents, error } = await client
    .from("agents")
    .select("id,polling_units_id")
    .eq("state_id", stateId)
    .eq("role", "pu_agent")
    .ilike("status", "active")
    .in("phone", phones)
    .limit(2);
  if (error) throw error;
  if (agents.length !== 1 || !agents[0].polling_units_id) return null;
  const { data: unit, error: unitError } = await client
    .from("polling_units")
    .select('"puId",pu_code')
    .eq("state_id", stateId)
    .eq("id", agents[0].polling_units_id)
    .maybeSingle();
  if (unitError) throw unitError;
  return (normalizeCe8aCode(unit?.puId) ?? normalizeCe8aCode(unit?.pu_code)) === code
    ? { id: agents[0].id as string, pollingUnitId: agents[0].polling_units_id as number }
    : null;
}

async function lookupPollingUnit(client: Client, stateId: number, code: string) {
  const variants = pollingUnitCodeVariants(code, stateId);
  if (!variants.length) return null;
  const [byPuid, byCode] = await Promise.all(
    ["puId", "pu_code"].map((field) =>
      client
        .from("polling_units")
        .select("id,name")
        .eq("state_id", stateId)
        .in(field, variants)
        .limit(2),
    ),
  );
  if (byPuid.error || byCode.error) throw byPuid.error ?? byCode.error;
  return uniquePollingUnit([...byPuid.data, ...byCode.data]);
}

export async function processMessage(
  client: Client,
  provider: GreenApi,
  stateId: number,
  id: string,
  instanceId: string,
) {
  const now = new Date();
  const { data: queued, error: queuedError } = await client
    .from(messages)
    .select("attempts")
    .eq("id", id)
    .eq("instance_id", instanceId)
    .maybeSingle();
  if (queuedError) throw queuedError;
  if (!queued || queued.attempts >= maxAttempts) return;

  const lock = new Date(now.getTime() + 120_000).toISOString();
  const { data: job, error } = await client
    .from(messages)
    .update({ locked_until: lock, attempts: queued.attempts + 1, failure: null })
    .eq("id", id)
    .eq("instance_id", instanceId)
    .eq("attempts", queued.attempts)
    .lte("locked_until", now.toISOString())
    .is("replied_at", null)
    .select("message,reply_text,draft,draft_status,test_reference,received_at,published_result_id")
    .maybeSingle();
  if (error) throw error;
  if (!job) return;

  const message = job.message as IncomingMessage;
  const retainedMessage =
    message.kind === "text"
      ? { ...message, text: "", quotedMessageId: null }
      : message.kind === "photo"
        ? { ...message, mediaUrl: undefined }
        : message;
  async function update(values: Record<string, unknown>) {
    const { error } = await client
      .from(messages)
      .update(values)
      .eq("id", id)
      .eq("locked_until", lock);
    if (error) throw error;
  }

  const scopeDraft = (reference: string) =>
    client
      .from(messages)
      .select("id,draft,draft_status,received_at,matched_agent_id,published_result_id")
      .eq("instance_id", instanceId)
      .eq("test_reference", reference)
      .eq("message->>chatId", message.chatId)
      .eq("message->>senderId", message.senderId)
      .not("draft", "is", null)
      .maybeSingle();

  async function publish(photoId: string, inputs: Record<string, unknown> = {}) {
    const { data, error } = await client.rpc("save_whatsapp_election_result", {
      p_event_id: id,
      p_photo_id: photoId,
      ...inputs,
    });
    if (error) throw error;
    return data as Publication;
  }

  let stage = job.reply_text ? "reply" : "scan";
  const agent = createResultAgent({
    downloadPhoto: async (photo) => {
      // Saved draft data can be reused if an earlier worker stopped before saving the reply.
      if (job.draft) return new Uint8Array();
      stage = "download";
      return provider.downloadPhoto(photo);
    },
    scanPhoto: async (image, mime) => {
      if (job.draft) return job.draft as ScannedResult;
      stage = "scan";
      const form = await scanResultImage(bytesToBase64(image), mime, Deno.env.get("OPENAI"));
      if (form instanceof Response) {
        if (form.status === 400 || form.status === 422) return null;
        throw new Error("Election sheet scan temporarily unavailable");
      }
      const code = normalizeCe8aCode(form.polling_unit_code);
      const formType = String(form.form_type ?? "")
        .replace(/[\s()\-]/g, "")
        .toUpperCase();
      if (
        !/^(?:FORM)?EC8A[A-Z0-9]{0,3}$/.test(formType) ||
        !code ||
        Number(code.slice(0, 2)) !== stateId
      )
        return null;
      return {
        pollingUnitCode: code,
        electionType: readCe8aElection(form),
        year: Number(/\b20\d{2}\b/.exec(String(form.election_title ?? ""))?.[0]) || null,
        form: {
          ...Object.fromEntries(formFields.map((field) => [field, form[field]])),
          political_party_results: form.political_party_results,
        },
        votes: form.political_party_results.map(({ party, votes_in_figures }) => ({
          party,
          count: votes_in_figures,
        })),
        valid: Number(form.number_of_valid_votes),
        rejected: Number(form.number_of_rejected_ballots),
        cast: Number(form.total_votes_cast),
      };
    },
    saveDraft: async (photo, result, image, review) => {
      stage = "save";
      const [unit, phoneAssignment] = result.pollingUnitCode
        ? await Promise.all([
            lookupPollingUnit(client, stateId, result.pollingUnitCode),
            matchedAgent(client, stateId, photo, result.pollingUnitCode),
          ])
        : [null, null];
      const assigned =
        phoneAssignment && unit?.id === phoneAssignment.pollingUnitId ? phoneAssignment : null;
      const receipt = (publication: string, status?: string, mode?: "test" | "live") => ({
        reference: job.test_reference,
        publication,
        status,
        mode,
        pollingUnitName: unit?.name,
      });
      if (job.published_result_id) {
        const result = await publish(id);
        return receipt(result.outcome, result.status, result.mode);
      }
      const path = `${stateId}/${id}`;
      const archive = client.storage.from(bucket);
      if (!job.draft) {
        const { error } = await archive.upload(
          path,
          new Blob([new Uint8Array(image)], { type: photo.mimeType }),
          {
            contentType: photo.mimeType,
            upsert: true,
          },
        );
        if (error) throw error;
      }
      await update({
        draft: { ...result, pollingUnit: unit },
        matched_agent_id: assigned?.id ?? null,
        draft_status: assigned && review === "consistent" ? "pending" : "needs_review",
      });
      if (!unit) return receipt("unknown_unit");
      if (!assigned) return receipt("unverified_sender");
      const { data: stateMode, error } = await client
        .from("election_result_state_mode")
        .select("live_since")
        .eq("state_id", stateId)
        .maybeSingle();
      if (error) throw error;
      if (stateMode) {
        const activated = Date.parse(stateMode.live_since);
        if (
          Date.parse(job.received_at) < activated ||
          (photo.providerTimestamp ?? 0) < Math.floor(activated / 1000)
        )
          return receipt("test_only");
        if (
          String(result.year) !==
          new Intl.DateTimeFormat("en", { year: "numeric", timeZone: "Africa/Lagos" }).format(
            activated,
          )
        )
          return receipt("wrong_year");
      }
      if (!result.electionType || !result.form) return receipt("invalid");

      const { data: current, error: currentError } = await client
        .from("election_results")
        .select("agent_id,result_mode")
        .eq("polling_units_id", String(assigned.pollingUnitId))
        .eq("election_type", result.electionType)
        .maybeSingle();
      if (currentError) throw currentError;
      if (
        current &&
        (current.agent_id !== assigned.id || current.result_mode !== (stateMode ? "live" : "test"))
      )
        return receipt("exists");
      let file: Blob = new Blob([new Uint8Array(image)], { type: photo.mimeType });
      if (!image.length) {
        const { data, error } = await archive.download(path);
        if (error) throw error;
        file = data;
      }
      const extension = photo.mimeType === "image/jpeg" ? "jpg" : photo.mimeType.split("/")[1];
      const target = `results/${result.electionType}/${assigned.pollingUnitId}-${result.electionType}-whatsapp-${id}.${extension}`;
      const images = client.storage.from("election-results");
      const { error: storeError } = await images.upload(target, file, {
        contentType: photo.mimeType,
        upsert: true,
      });
      if (storeError) throw storeError;
      const saved = await publish(id, { p_image_url: images.getPublicUrl(target).data.publicUrl });
      return receipt(saved.outcome, saved.status, saved.mode);
    },
    confirmDraft: async (source, reference) => {
      stage = "confirm";
      const { data: draft, error } = await scopeDraft(reference);
      if (error) throw error;
      if (!draft || draft.draft_status === "replaced") return "not_found";
      if (draft.published_result_id) return "already_submitted";
      if (draft.draft_status === "confirmed") return "already_submitted";
      if (now.getTime() - Date.parse(draft.received_at) > 24 * 60 * 60 * 1000) return "expired";
      if (
        draft.draft_status !== "pending" ||
        !draft.matched_agent_id ||
        (await matchedAgent(client, stateId, source, draft.draft.pollingUnitCode))?.id !==
          draft.matched_agent_id
      )
        return "needs_review";
      const { data, error: updateError } = await client
        .from(messages)
        .update({ draft_status: "confirmed" })
        .eq("id", draft.id)
        .eq("draft_status", "pending")
        .select("id")
        .maybeSingle();
      if (updateError) throw updateError;
      return data ? "submitted" : "already_submitted";
    },
    requestReplacement: async (_source, reference) => {
      stage = "confirm";
      const { data: draft, error } = await scopeDraft(reference);
      if (error) throw error;
      if (!draft) return false;
      if (draft.published_result_id) return true;
      const { data, error: updateError } = await client
        .from(messages)
        .update({ draft_status: "replaced" })
        .eq("id", draft.id)
        .in("draft_status", ["pending", "needs_review", "replaced"])
        .select("id")
        .maybeSingle();
      if (updateError) throw updateError;
      return !!data;
    },
    correctVotes: async (source, action) => {
      stage = "save";
      let query = client
        .from(messages)
        .select("id,test_reference,published_result_id")
        .eq("instance_id", instanceId)
        .eq("message->>chatId", source.chatId)
        .eq("message->>senderId", source.senderId)
        .eq("message->>kind", "photo")
        .not("published_result_id", "is", null)
        .lt("received_at", job.received_at);
      if (action.reference) query = query.eq("test_reference", action.reference);
      const { data: photos, error } = await query
        .order("received_at", { ascending: false })
        .limit(action.reference ? 1 : 20);
      if (error) throw error;
      if (new Set(photos.map((photo) => photo.published_result_id)).size > 1) {
        return "You have more than one saved election result. Include the reference first, for example R-… APC 45.";
      }
      const photo = photos[0];
      if (!photo)
        return "I couldn’t find a saved election result from this chat. Send your election sheet first, or include the reference from the saved result.";
      const saved = await publish(photo.id, {
        p_party: action.party,
        p_votes: action.votes,
        p_old_votes: action.previous ?? null,
      });
      if (saved.outcome === "saved") {
        return `${photo.test_reference}: ${action.party} updated to ${action.votes} votes.${saved.status === "verified" ? "" : " The result still needs review because the totals do not reconcile."}`;
      }
      if (saved.outcome === "vote_changed")
        return `The saved count for ${action.party} is ${saved.previousVotes ?? "blank"}. Check the result and send the correct number again.`;
      if (saved.outcome === "invalid_party")
        return "I couldn’t match that party abbreviation. Use the abbreviation printed on the election sheet.";
      if (saved.outcome === "not_found" || saved.outcome === "newer_result")
        return "A newer result may already exist. Use the reference from the latest saved election sheet.";
      return "I couldn’t change this result. Check that you’re using the registered number and the reference from your latest election sheet.";
    },
    answerText: async (source) => {
      if (source.privateTextRemoved) return privateReply;
      const history = client
        .from(messages)
        .select(
          "test_reference,draft_status,polling_unit:draft->>pollingUnitCode,reply_text,published_result_id",
        )
        .eq("instance_id", instanceId)
        .eq("message->>chatId", source.chatId)
        .eq("message->>senderId", source.senderId)
        .lt("received_at", job.received_at)
        .gte("received_at", new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString())
        .not("replied_at", "is", null)
        .order("received_at", { ascending: false })
        .limit(8);
      const { data } = await history;
      const latest = data?.find((row) => row.draft_status && row.polling_unit);
      const draft = latest
        ? {
            reference: latest.test_reference,
            pollingUnitCode: latest.polling_unit,
            status: latest.published_result_id ? "saved" : latest.draft_status,
          }
        : null;
      const replies = (data ?? [])
        .flatMap((row) => (typeof row.reply_text === "string" ? [row.reply_text] : []))
        .reverse();
      return answerQuestion(source.text, draft, replies, Deno.env.get("OPENAI"));
    },
    reply: async (_source, text) => {
      stage = "reply";
      await update({
        reply_text: text,
        message: retainedMessage,
      });
      return provider.reply(message, text);
    },
  });

  try {
    const replyId = job.reply_text
      ? await provider.reply(message, job.reply_text)
      : await agent(message);
    await update({
      message: { ...retainedMessage, replyId },
      replied_at: new Date().toISOString(),
      locked_until: "-infinity",
    });
  } catch (error) {
    const failure =
      stage === "download" && error instanceof PhotoDownloadError
        ? `download:${error.code}`
        : stage;
    if (failure === "download:too-large") {
      try {
        const replyId = await provider.reply(
          message,
          "I received your election sheet photo, but it exceeds the 3 MB scanner limit. Send a smaller clear image with the full sheet visible.",
        );
        await update({
          failure,
          message: { ...retainedMessage, replyId },
          replied_at: new Date().toISOString(),
          locked_until: "-infinity",
        });
        return;
      } catch {
        // Keep the photo retryable if the size guidance could not be sent.
      }
    }
    await update({ failure, locked_until: "-infinity" });
  }
}
