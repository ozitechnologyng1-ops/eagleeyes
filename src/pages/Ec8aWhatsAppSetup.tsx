import { useEffect, useState, type FormEvent } from "react";
import { FunctionsHttpError } from "@supabase/supabase-js";
import type { WhatsAppInstance } from "../lib/greenApi";
import { supabase } from "../lib/supabase";

interface Connection {
  instanceId: string;
  apiUrl: string;
  phone: string;
  connected: boolean;
}

interface IntakeEvent {
  test_reference: string;
  received_at: string;
  draft_status: "pending" | "needs_review" | "confirmed" | "replaced" | null;
  replied_at: string | null;
  failure: string | null;
  polling_unit: string | null;
  polling_unit_name: string | null;
  kind: string;
  published_result_id: string | null;
}

interface Status {
  connection: Connection | null;
  recent: IntakeEvent[];
}

async function request<T>(body: Record<string, string>): Promise<T> {
  const { data, error } = await supabase.functions.invoke<T>("ec8a-whatsapp", { body });
  if (error instanceof FunctionsHttpError) {
    const response = await error.context.json().catch(() => null);
    if (typeof response?.error === "string") throw new Error(response.error);
  }
  if (error || !data) throw new Error("Could not reach the EC8A WhatsApp service.");
  return data;
}

const field = "mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2";
const button =
  "cursor-pointer rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium disabled:cursor-default disabled:opacity-50";
const labels = {
  pending: "Sheet received",
  needs_review: "Needs review",
  confirmed: "Test confirmed",
  replaced: "Retake requested",
};
const failures: Record<string, string> = {
  download: "Photo download failed",
  "download:too-large": "Photo exceeds the 3 MB scanner limit",
  scan: "Scan failed",
  save: "Could not save the draft",
  confirm: "Could not record confirmation",
  reply: "WhatsApp reply failed",
};
const deliveryLabels: Record<string, string> = {
  pending: "Reply pending at GREEN-API",
  sent: "Reply sent",
  delivered: "Reply delivered",
  read: "Reply read",
  failed: "Reply failed at GREEN-API",
  yellowCard: "GREEN-API temporarily paused sending",
};

export function Ec8aWhatsAppSetup({ groupMonitors }: { groupMonitors: WhatsAppInstance[] }) {
  const [form, setForm] = useState({ instanceId: "", apiUrl: "", token: "" });
  const [connection, setConnection] = useState<Connection | null>(null);
  const [recent, setRecent] = useState<IntakeEvent[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [delivery, setDelivery] = useState<Record<string, string>>({});

  useEffect(() => {
    let active = true;
    request<Status>({ action: "status" })
      .then((status) => {
        if (!active) return;
        setConnection(status.connection);
        setRecent(status.recent);
        if (status.connection) {
          const { apiUrl, instanceId } = status.connection;
          setForm((current) => ({ ...current, apiUrl, instanceId }));
        }
      })
      .catch((error: Error) => {
        if (active) setError(error.message);
      });
    return () => {
      active = false;
    };
  }, []);

  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not complete the request.");
    } finally {
      setBusy(false);
    }
  }

  function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void perform(async () => {
      const result = await request<{ connection: Connection }>({ action: "connect", ...form });
      setConnection(result.connection);
      setForm((current) => ({ ...current, token: "" }));
      setNotice(
        "Webhook registered. Send Hi or an election sheet photo in a private WhatsApp chat.",
      );
    });
  }

  return (
    <section
      className="max-w-3xl space-y-5 rounded-xl border border-gray-200 bg-white p-6"
      aria-labelledby="ec8a-title"
    >
      <header>
        <h2 id="ec8a-title" className="text-lg font-semibold text-gray-900">
          WhatsApp election sheets
        </h2>
        <p className="mt-1 text-sm text-gray-600">
          Connect your state’s group-monitor number or a separate GREEN-API instance to receive
          election sheets in private chats.
        </p>
      </header>
      {connection?.connected && (
        <p className="rounded-lg bg-green-50 p-3 text-sm font-medium text-green-900">
          Webhook registered for +{connection.phone}. Send a photo of the election sheet from the
          registered polling-unit agent’s WhatsApp number.
        </p>
      )}
      <form className="space-y-3" onSubmit={connect}>
        {!connection && groupMonitors.length > 0 && (
          <label className="block text-sm font-medium">
            Existing group monitor
            <select
              className={field}
              value={
                groupMonitors.some((item) => String(item.id_instance) === form.instanceId)
                  ? form.instanceId
                  : ""
              }
              onChange={(event) => {
                const instance = groupMonitors.find(
                  (item) => String(item.id_instance) === event.currentTarget.value,
                );
                setForm({
                  instanceId: instance ? String(instance.id_instance) : "",
                  apiUrl: instance?.api_url ?? "",
                  token: "",
                });
              }}
            >
              <option value="">Enter an instance manually</option>
              {groupMonitors.map((item) => (
                <option key={item.id} value={item.id_instance}>
                  {item.name || `Instance ${item.id_instance}`}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm font-medium">
            GREEN-API API URL
            <input
              className={field}
              type="url"
              required
              maxLength={160}
              value={form.apiUrl}
              readOnly={!!connection}
              onChange={(event) => setForm({ ...form, apiUrl: event.target.value })}
            />
          </label>
          <label className="block text-sm font-medium">
            Instance ID
            <input
              className={field}
              required
              inputMode="numeric"
              pattern="[1-9][0-9]{5,19}"
              value={form.instanceId}
              readOnly={!!connection}
              onChange={(event) => setForm({ ...form, instanceId: event.target.value })}
            />
          </label>
        </div>
        <label className="block text-sm font-medium">
          API token for this instance
          <input
            className={field}
            type="password"
            autoComplete="off"
            required
            minLength={20}
            maxLength={200}
            value={form.token}
            onChange={(event) => setForm({ ...form, token: event.target.value })}
          />
        </label>
        <button
          className={`${button} border-green-900 bg-green-900 text-white`}
          disabled={busy}
          type="submit"
        >
          {connection?.connected ? "Reconnect webhook" : "Connect webhook"}
        </button>
      </form>
      {error && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" className="text-sm text-green-900">
          {notice}
        </p>
      )}
      {connection && (
        <section className="space-y-3 border-t border-gray-200 pt-4" aria-labelledby="ec8a-intake">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 id="ec8a-intake" className="font-semibold">
              Recent messages
            </h3>
            <div className="flex flex-wrap gap-2">
              <button
                className={button}
                disabled={busy || !connection.connected}
                type="button"
                onClick={() =>
                  void perform(async () => {
                    const check = await request<{
                      phone: string;
                      incomingEnabled: boolean;
                      outgoingStatusEnabled: boolean;
                      webhookMatches: boolean;
                      delivery: { reference: string; status: string | null }[];
                    }>({ action: "check" });
                    if (!check.incomingEnabled || !check.webhookMatches) {
                      setError(
                        "GREEN-API is linked, but incoming messages are not routed to this webhook. Reconnect the webhook and test again.",
                      );
                      return;
                    }
                    setDelivery(
                      Object.fromEntries(
                        check.delivery.flatMap((row) =>
                          row.status ? [[row.reference, row.status]] : [],
                        ),
                      ),
                    );
                    setNotice(
                      check.outgoingStatusEnabled
                        ? `Incoming messages are enabled for +${check.phone}. Recent reply delivery was checked.`
                        : `Incoming messages are enabled for +${check.phone}. Reconnect this instance to enable reply delivery tracking.`,
                    );
                  })
                }
              >
                Check GREEN-API
              </button>
              <button
                className={button}
                disabled={busy}
                type="button"
                onClick={() =>
                  void perform(async () => {
                    const status = await request<Status>({ action: "status" });
                    setRecent(status.recent);
                    setConnection(status.connection);
                  })
                }
              >
                Refresh
              </button>
              <button
                className={button}
                disabled={busy || !connection.connected}
                type="button"
                onClick={() =>
                  void perform(async () => {
                    const { queued } = await request<{ queued: number }>({ action: "retry" });
                    setNotice(
                      queued
                        ? `Retry requested for ${queued} message${queued === 1 ? "" : "s"}. Refresh to check progress.`
                        : "No messages are ready to retry.",
                    );
                  })
                }
              >
                Retry pending messages
              </button>
            </div>
          </div>
          {recent.length ? (
            <ul className="divide-y divide-gray-100 text-sm">
              {recent.map((event) => (
                <li
                  key={event.test_reference}
                  className="flex flex-wrap justify-between gap-2 py-2"
                >
                  <span>
                    {event.kind === "photo"
                      ? [event.polling_unit_name, event.polling_unit].filter(Boolean).join(" · ") ||
                        "Photo"
                      : "Message"}{" "}
                    ·{" "}
                    <time dateTime={event.received_at}>
                      {new Date(event.received_at).toLocaleString()}
                    </time>
                  </span>
                  <span>
                    {event.failure
                      ? failures[event.failure] ||
                        (event.failure.startsWith("download:")
                          ? `Photo download failed (${event.failure.slice(9)})`
                          : "Processing failed")
                      : event.published_result_id
                        ? "Result saved"
                        : delivery[event.test_reference]
                          ? deliveryLabels[delivery[event.test_reference]]
                          : event.draft_status
                            ? labels[event.draft_status]
                            : event.replied_at
                              ? "Reply queued by GREEN-API"
                              : "Processing"}
                  </span>
                  {event.failure && !event.replied_at && event.kind === "photo" && (
                    <button
                      className={button}
                      disabled={busy}
                      type="button"
                      onClick={() =>
                        void perform(async () => {
                          const { queued } = await request<{ queued: number }>({
                            action: "retry",
                            reference: event.test_reference,
                          });
                          setNotice(
                            queued
                              ? "Photo queued for another attempt. Refresh to check progress."
                              : "This photo is no longer available to retry.",
                          );
                        })
                      }
                    >
                      Retry photo
                    </button>
                  )}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-gray-600">No test messages received yet.</p>
          )}
        </section>
      )}
    </section>
  );
}
