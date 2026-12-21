import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { expect, test } from "vite-plus/test";

const readPatch = (suffix: string) =>
  readFileSync(
    new URL(`../supabase/security/17-ec8a-whatsapp.${suffix}.sql`, import.meta.url),
    "utf8",
  );

test("EC8A queues one copy of each message and limits admission to the service role", async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role BYPASSRLS;
      CREATE SCHEMA storage;
      CREATE TABLE storage.buckets (
        id text PRIMARY KEY, name text, public boolean, file_size_limit integer, allowed_mime_types text[]
      );
      CREATE TABLE storage.objects (bucket_id text REFERENCES storage.buckets(id));
    `);
    await db.exec(readPatch("forward"));
    await db.exec(readPatch("rollback"));
    await db.exec(readPatch("forward"));
    await db.exec(`
      INSERT INTO public.ec8a_whatsapp_connections (instance_id, state_id, api_url, phone, credentials)
      VALUES ('7103000000', 24, 'https://api.greenapi.com', '2348099999999', 'test-only');
    `);
    const access = await db.query(`
      SELECT has_table_privilege('anon', 'public.ec8a_whatsapp_connections', 'select') AS reads_credentials,
        has_table_privilege('authenticated', 'public.ec8a_whatsapp_messages', 'select') AS reads_messages,
        has_function_privilege('authenticated', 'public.ec8a_whatsapp_enqueue(text,text,jsonb)', 'execute') AS queues,
        public FROM storage.buckets WHERE id = 'ec8a-whatsapp-tests';
    `);
    expect(access.rows).toEqual([
      { reads_credentials: false, reads_messages: false, queues: false, public: false },
    ]);

    await db.exec("SET ROLE service_role");
    const enqueue = (messageId: string) =>
      db.query<{ queued: string | null }>(
        "SELECT public.ec8a_whatsapp_enqueue('7103000000', $1, '{}') AS queued",
        [messageId],
      );
    expect((await enqueue("PHOTO_ONE")).rows[0].queued).toMatch(/^[a-f0-9-]{36}$/);
    expect((await enqueue("PHOTO_ONE")).rows[0].queued).toBeNull();
    expect((await enqueue("PHOTO_TWO")).rows[0].queued).not.toBeNull();
    await db.exec(`
      INSERT INTO public.ec8a_whatsapp_messages (instance_id, provider_message_id, message)
      SELECT '7103000000', 'PHOTO_' || seq, '{}'::jsonb FROM generate_series(3, 120) AS seq;
    `);
    expect((await enqueue("PHOTO_OVER_LIMIT")).rows[0].queued).toBeNull();
    await db.exec("RESET ROLE");
    await expect(db.exec(readPatch("rollback"))).rejects.toThrow(
      /Archive the EC8A WhatsApp test data/,
    );
    await db.exec("ROLLBACK");
  } finally {
    await db.close();
  }
}, 30_000);
