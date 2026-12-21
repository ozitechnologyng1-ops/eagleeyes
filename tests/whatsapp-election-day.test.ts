import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { expect, test } from "vite-plus/test";
import {
  routeAgentAction,
  type IncomingMessage,
} from "../supabase/functions/ec8a-whatsapp/green-api-intake.ts";

const migration = (name: string) =>
  readFileSync(new URL(`../supabase/security/${name}.forward.sql`, import.meta.url), "utf8");
const stateAdmin = "00000000-0000-4000-8000-000000000001";
const pollingAgent = "00000000-0000-4000-8000-000000000002";
const outsideAdmin = "00000000-0000-4000-8000-000000000003";
const photo = "00000004-0000-4000-8000-000000000004";
const correction = "00000005-0000-4000-8000-000000000005";
const replacement = "00000006-0000-4000-8000-000000000006";
const foreignChat = "00000007-0000-4000-8000-000000000007";
const livePhoto = "00000008-0000-4000-8000-000000000008";
const instanceId = "770000000001";
const sender = "2348012345678@c.us";

test("vote corrections accept clear wording and preserve an optional expected old count", () => {
  const action = (text: string) =>
    routeAgentAction({ kind: "text", text, quotedMessageId: null } as IncomingMessage);
  expect(action("Change APC from 43 to 45")).toEqual({
    kind: "correct_votes",
    party: "APC",
    votes: 45,
    previous: 43,
    reference: undefined,
  });
  expect(action("R-12345ABCDEF67890 APC is 45 votes")).toMatchObject({
    kind: "correct_votes",
    party: "APC",
    votes: 45,
    reference: "R-12345ABCDEF67890",
  });
  expect(action("What if APC is 45?").kind).toBe("reply");
  expect(action("APC -45").kind).toBe("reply");
});

test("WhatsApp writes one test result, corrects and replaces it, and goes live for only the confirmed state", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
      CREATE SCHEMA storage; CREATE SCHEMA eagle_security;
      CREATE TABLE storage.buckets (id text PRIMARY KEY, name text, public boolean, file_size_limit integer, allowed_mime_types text[]);
      CREATE TABLE storage.objects (bucket_id text REFERENCES storage.buckets(id), name text);
      CREATE TABLE public.agents (id uuid PRIMARY KEY, state_id integer, role text, status text, phone text, polling_units_id integer);
      CREATE TABLE public.polling_units (id integer PRIMARY KEY, state_id integer, "puId" text, pu_code text, localgovernment_id integer, ward_id integer);
      CREATE TABLE public.election_results (
        id uuid PRIMARY KEY DEFAULT gen_random_uuid(), polling_units_id text, election_type text, results_json jsonb DEFAULT '{}',
        total_valid integer, total_rejected integer, total_cast integer, image_url text, agent_id uuid, tags text[], status text,
        state_id integer, local_governments_id integer, wards_id integer, created_at timestamptz DEFAULT now(), UNIQUE(polling_units_id,election_type)
      );
      CREATE TABLE eagle_security.result_venue_credits (result_id uuid);
      GRANT USAGE ON SCHEMA storage TO service_role;
      GRANT SELECT ON storage.objects TO service_role;
      GRANT SELECT, UPDATE ON public.agents, public.polling_units TO service_role;
      GRANT SELECT, INSERT, UPDATE, DELETE ON public.election_results TO service_role;
      INSERT INTO public.election_results(polling_units_id,election_type,state_id) VALUES ('9','senate',24);
    `);
    await db.exec(migration("17-ec8a-whatsapp"));
    await db.exec(migration("18-whatsapp-election-results"));
    await db.exec(`
      INSERT INTO storage.buckets VALUES ('election-results','election-results',true,NULL,NULL);
      INSERT INTO public.agents VALUES
        ('${stateAdmin}',24,'state_admin','active','08012345679',NULL),
        ('${pollingAgent}',24,'pu_agent','active','08012345678',1),
        ('${outsideAdmin}',27,'state_admin','active','08012345670',NULL);
      INSERT INTO public.polling_units VALUES (1,24,'024-01-01-001',NULL,2,3);
      INSERT INTO public.ec8a_whatsapp_connections(instance_id,state_id,api_url,phone,credentials,connected)
        VALUES ('${instanceId}',24,'https://example.test','2348000000000','fixture',true);
      INSERT INTO public.election_results(polling_units_id,election_type,state_id) VALUES ('2','senate',24), ('3','senate',27);
    `);
    const queue = async (id: string, kind: string, votes = 43, chat = sender) => {
      const message = {
        kind,
        senderId: chat,
        chatId: chat,
        providerTimestamp: Math.floor(Date.now() / 1000),
      };
      const form = {
        number_of_valid_votes: 44,
        number_of_rejected_ballots: 0,
        number_of_spoiled_ballot_papers: 0,
        total_votes_cast: 44,
        number_of_accredited_voters: 50,
        political_party_results: [{ party: "APC", votes_in_figures: votes }],
      };
      const year = Number(
        new Intl.DateTimeFormat("en", { year: "numeric", timeZone: "Africa/Lagos" }).format(
          new Date(),
        ),
      );
      await db.query(
        `insert into public.ec8a_whatsapp_messages (id,instance_id,provider_message_id,message,draft,matched_agent_id)
        values ($1,$2,$1::uuid::text,$3,$4,$5)`,
        [
          id,
          instanceId,
          message,
          kind === "photo"
            ? { pollingUnitCode: "24-01-01-001", electionType: "governorship", year, form }
            : null,
          pollingAgent,
        ],
      );
    };
    const imagePath = (id: string) => `results/governorship/1-governorship-whatsapp-${id}.jpg`;
    const imageUrl = (id: string) =>
      `https://example.test/storage/v1/object/public/election-results/${imagePath(id)}`;
    await Promise.all(
      [photo, replacement, livePhoto].map((id) =>
        db.query("insert into storage.objects values ('election-results',$1)", [imagePath(id)]),
      ),
    );
    await queue(photo, "photo");
    await queue(correction, "text");
    await queue(replacement, "photo", 44);
    await queue(foreignChat, "text", 43, "2348099999999@c.us");
    const save = async (
      event: string,
      source: string,
      url: string | null,
      party: string | null = null,
      votes: number | null = null,
      old: number | null = null,
    ) =>
      (
        await db.query<{ saved: Record<string, unknown> }>(
          "select public.save_whatsapp_election_result($1,$2,$3,$4,$5,$6) as saved",
          [event, source, url, party, votes, old],
        )
      ).rows[0].saved;
    const goLive = async (admin: string) =>
      (
        await db.query<{ mode: { cleared: number } }>(
          "select public.go_live_election_results(24,$1) as mode",
          [admin],
        )
      ).rows[0].mode;
    await db.exec("SET ROLE service_role");
    const first = await save(photo, photo, imageUrl(photo));
    expect(first).toMatchObject({ outcome: "saved", mode: "test", status: "pending_review" });
    expect(await save(foreignChat, photo, null, "APC", 50)).toEqual({ outcome: "unmatched" });
    expect(await save(correction, photo, null, "APC", 44, 42)).toMatchObject({
      outcome: "vote_changed",
      previousVotes: 43,
    });
    expect(await save(correction, photo, null, "APC", 44, 43)).toMatchObject({
      outcome: "saved",
      resultId: first.resultId,
      status: "verified",
    });
    expect(await save(replacement, replacement, imageUrl(replacement))).toMatchObject({
      outcome: "saved",
      resultId: first.resultId,
    });
    expect(await save(photo, photo, imageUrl(photo))).toMatchObject({
      outcome: "saved",
      resultId: first.resultId,
    });

    await expect(goLive(outsideAdmin)).rejects.toThrow(/State administrator required/);
    expect(await goLive(stateAdmin)).toMatchObject({ cleared: 2 });
    expect(await goLive(stateAdmin)).toMatchObject({ cleared: 0 });
    expect(await save(replacement, replacement, imageUrl(replacement))).toEqual({
      outcome: "test_only",
    });
    await db.exec("RESET ROLE");
    await queue(livePhoto, "photo", 44);
    await db.exec("SET ROLE service_role");
    expect(await save(livePhoto, livePhoto, imageUrl(livePhoto))).toMatchObject({
      outcome: "saved",
      mode: "live",
      status: "verified",
    });
    await db.exec(
      "INSERT INTO public.election_results(polling_units_id,election_type,state_id,result_mode) VALUES ('2','senate',24,'test')",
    );
    const remaining = await db.query(
      "select polling_units_id, result_mode from public.election_results order by polling_units_id",
    );
    expect(remaining.rows).toEqual([
      { polling_units_id: "1", result_mode: "live" },
      { polling_units_id: "2", result_mode: "live" },
      { polling_units_id: "3", result_mode: "test" },
      { polling_units_id: "9", result_mode: "legacy" },
    ]);
  } finally {
    await db.close();
  }
}, 30_000);
