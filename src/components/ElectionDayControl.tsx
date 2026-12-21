import { useEffect, useRef, useState, type FormEvent } from "react";
import { FunctionsHttpError } from "@supabase/supabase-js";
import { supabase } from "../lib/supabase";

type ElectionMode = { liveSince: string | null; testCount: number; earlierCount: number };

async function electionModeRequest<T>(body: Record<string, string>) {
  const { data, error } = await supabase.functions.invoke<T>("ec8a-whatsapp", { body });
  if (error instanceof FunctionsHttpError) {
    const payload = await error.context.json().catch(() => null);
    if (typeof payload?.error === "string") throw new Error(payload.error);
  }
  if (error || !data) throw new Error("Election Day settings are unavailable. Try again.");
  return data;
}

export function ElectionDayControl({ refreshResults }: { refreshResults: () => Promise<void> }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<ElectionMode | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    let active = true;
    electionModeRequest<ElectionMode>({ action: "election_mode" })
      .then((mode) => {
        if (active) setMode(mode);
      })
      .catch(() => {
        if (active) setError("Could not load Election Day settings.");
      });
    return () => {
      active = false;
    };
  }, []);

  async function goLive(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!confirmed || busy || !mode || mode.liveSince) return;
    setBusy(true);
    setError("");
    try {
      const { liveSince, cleared } = await electionModeRequest<{
        liveSince: string;
        cleared: number;
      }>({ action: "go_live", confirmation: "ELECTION DAY" });
      setMode({ ...mode, liveSince, testCount: 0 });
      setNotice(
        `Election Day mode is on. ${cleared} test ${cleared === 1 ? "result was" : "results were"} cleared.`,
      );
      dialog.current?.close();
      await refreshResults().catch(() =>
        setError("Election Day mode is on. Refresh the dashboard to update the results."),
      );
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not go live. Try again.");
    } finally {
      setBusy(false);
    }
  }

  if (!mode)
    return error ? (
      <p role="status" className="text-sm text-gray-600">
        {error}
      </p>
    ) : null;

  return (
    <section
      className="space-y-3 rounded-xl border border-gray-200 bg-white p-4"
      aria-labelledby="election-day-title"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="election-day-title" className="font-semibold text-gray-900">
            Election Day
          </h2>
          <p className="mt-1 text-sm text-gray-600">
            {mode.liveSince
              ? "Live results are open for this state."
              : "Test mode is on for app and WhatsApp uploads."}
          </p>
        </div>
        {!mode.liveSince && (
          <button
            type="button"
            className="cursor-pointer rounded-lg bg-emerald-900 px-4 py-2 text-sm font-medium text-white"
            onClick={() => {
              setError("");
              setConfirmed(false);
              dialog.current?.showModal();
            }}
          >
            Go live
          </button>
        )}
      </div>
      {notice && (
        <p role="status" className="text-sm text-emerald-900">
          {notice}
        </p>
      )}
      {error && !dialog.current?.open && (
        <p role="alert" className="text-sm text-red-700">
          {error}
        </p>
      )}
      <dialog
        ref={dialog}
        className="m-auto w-[min(92vw,30rem)] rounded-xl border border-gray-200 bg-white p-6 shadow-xl backdrop:bg-black/40"
        aria-labelledby="confirm-election-day"
        onCancel={(event) => {
          if (busy) event.preventDefault();
        }}
      >
        <form className="space-y-4" onSubmit={(event) => void goLive(event)}>
          <h3 id="confirm-election-day" className="text-lg font-semibold text-gray-900">
            Go live for this state
          </h3>
          <p className="text-sm text-gray-700">
            This permanently removes this state’s test results and starts accepting live election
            results. There {mode.testCount === 1 ? "is" : "are"} {mode.testCount}{" "}
            {mode.testCount === 1 ? "test result" : "test results"} now.
          </p>
          {mode.earlierCount > 0 && (
            <p className="text-sm text-gray-700">
              {mode.earlierCount} earlier {mode.earlierCount === 1 ? "result has" : "results have"}{" "}
              no test marker and will stay in the database.
            </p>
          )}
          <label className="flex cursor-pointer items-start gap-2 text-sm font-medium text-gray-900">
            <input
              type="checkbox"
              checked={confirmed}
              disabled={busy}
              onChange={(event) => setConfirmed(event.target.checked)}
              className="mt-0.5"
            />
            This is election day. Clear this state’s test results and go live.
          </label>
          {error && (
            <p role="alert" className="text-sm text-red-700">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <button
              type="button"
              disabled={busy}
              className="cursor-pointer rounded-lg border border-gray-300 px-4 py-2 text-sm disabled:opacity-50"
              onClick={() => dialog.current?.close()}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!confirmed || busy}
              className="cursor-pointer rounded-lg bg-emerald-900 px-4 py-2 text-sm font-medium text-white disabled:cursor-default disabled:opacity-50"
            >
              {busy ? "Going live…" : "Confirm and go live"}
            </button>
          </div>
        </form>
      </dialog>
    </section>
  );
}
