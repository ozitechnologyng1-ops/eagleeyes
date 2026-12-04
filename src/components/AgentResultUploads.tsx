import { useEffect, useState } from "react";
import {
  parseResultVenueStatus,
  offersResultVenueCheck,
  resultVenueLabel,
} from "../lib/resultVenue";
import { supabase } from "../lib/supabase";
import { cn } from "../lib/utils";

const elections = [
  ["presidential", "Presidential"],
  ["governorship", "Governorship"],
  ["senate", "Senate"],
  ["house", "House of Representatives"],
  ["state_house", "State House of Assembly"],
];

const locationFilters = [
  ["all", "All locations"],
  ["verified", "Inside radius"],
  ["outside_venue", "Outside radius"],
  ["review", "Needs review"],
];

const dateFormat = new Intl.DateTimeFormat("en-NG", {
  dateStyle: "medium",
  timeStyle: "short",
  timeZone: "Africa/Lagos",
});

type Upload = {
  result_id: string;
  agent_name: string;
  polling_unit_name: string;
  polling_unit_code: string | null;
  uploaded_at: string;
  venue_status: string;
  submission_area?: string | null;
  state_id: number;
  state_name: string;
};

const pageSize = 25;

type Cursor = { result_id: string; uploaded_at: string };
type State = { id: number; name: string | null };

export default function AgentResultUploads({ national }: { national: boolean }) {
  const [election, setElection] = useState("governorship");
  const [filter, setFilter] = useState("all");
  const [stateId, setStateId] = useState<number | null>(null);
  const [states, setStates] = useState<State[]>();
  const [cursors, setCursors] = useState<Cursor[]>([]);
  const [refresh, setRefresh] = useState(0);
  const [response, setResponse] = useState<{
    key: string;
    rows: Upload[];
    errorMessage: string | null;
  }>();
  const cursor = cursors.at(-1);
  const requestKey = JSON.stringify([election, filter, stateId, cursor, refresh]);
  const current = response?.key === requestKey ? response : undefined;
  const rows = current?.rows.slice(0, pageSize) ?? [];

  useEffect(() => {
    if (!national || states) return;

    const controller = new AbortController();
    supabase
      .from("states")
      .select("id,name")
      .order("name")
      .abortSignal(controller.signal)
      .then(({ data, error }) => {
        if (!controller.signal.aborted && !error) setStates(data ?? []);
      });
    return () => controller.abort();
  }, [national, states]);

  useEffect(() => {
    const controller = new AbortController();
    const args = {
      p_election_type: election,
      p_venue_filter: filter,
      p_state_id: stateId,
      p_before_at: cursor?.uploaded_at ?? null,
      p_before_id: cursor?.result_id ?? null,
    };
    const loadUploads = async () => {
      const report = await supabase
        .rpc("list_pu_result_uploads_with_area", args)
        .abortSignal(controller.signal);
      return report.error?.code === "PGRST202" && !controller.signal.aborted
        ? supabase.rpc("list_pu_result_uploads", args).abortSignal(controller.signal)
        : report;
    };
    loadUploads()
      .then(({ data, error }) => {
        if (controller.signal.aborted) return;
        setResponse({
          key: requestKey,
          rows: Array.isArray(data) ? data : [],
          errorMessage:
            error?.code === "PGRST202"
              ? "Result uploads are not enabled on this database yet."
              : error
                ? "Could not load uploads. Select Refresh to try again."
                : null,
        });
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setResponse({
            key: requestKey,
            rows: [],
            errorMessage: "Could not load uploads. Select Refresh to try again.",
          });
        }
      });
    return () => controller.abort();
  }, [election, filter, stateId, cursor, requestKey]);

  return (
    <section
      aria-labelledby="result-uploads-heading"
      className="mb-6 rounded-xl border border-gray-200 bg-white p-4"
    >
      <h2 id="result-uploads-heading" className="mb-2 text-lg font-semibold text-gray-900">
        Polling-unit submissions
      </h2>
      <p className="mb-3 text-sm text-gray-600">
        {national
          ? "Review polling-unit agent submissions nationwide. Location status applies to Lagos uploads."
          : "See which polling-unit agents have submitted a result in your jurisdiction and whether they were inside the 150 m radius."}
      </p>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        {national && (
          <label className="grid gap-1 text-sm font-medium text-gray-700">
            State
            <select
              value={stateId ?? ""}
              onChange={(event) => {
                setStateId(event.target.value ? Number(event.target.value) : null);
                setCursors([]);
              }}
              className="rounded-lg border border-gray-300 bg-white px-3 py-2"
            >
              <option value="">All states</option>
              {states?.map((state) => (
                <option key={state.id} value={state.id}>
                  {state.name || "State " + state.id}
                </option>
              ))}
            </select>
          </label>
        )}
        <label className="grid gap-1 text-sm font-medium text-gray-700">
          Election
          <select
            value={election}
            onChange={(event) => {
              setElection(event.target.value);
              setCursors([]);
            }}
            className="rounded-lg border border-gray-300 bg-white px-3 py-2"
          >
            {elections.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="grid gap-1 text-sm font-medium text-gray-700">
          Location status
          <select
            value={filter}
            onChange={(event) => {
              setFilter(event.target.value);
              setCursors([]);
            }}
            className="rounded-lg border border-gray-300 bg-white px-3 py-2"
          >
            {locationFilters.map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="cursor-pointer rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
          onClick={() => setRefresh((value) => value + 1)}
        >
          Refresh
        </button>
      </div>
      {!current ? (
        <p role="status" className="text-sm text-gray-600">
          Loading result uploads…
        </p>
      ) : current.errorMessage ? (
        <p role="alert" className="text-sm text-red-700">
          {current.errorMessage}
        </p>
      ) : rows.length === 0 ? (
        <p role="status" className="text-sm text-gray-600">
          {cursors.length > 0
            ? "No more uploads on this page. Select Previous to go back."
            : stateId !== null || filter !== "all"
              ? "No result uploads match the selected filters."
              : "No polling-unit agents have submitted a result for this election in your view yet."}
        </p>
      ) : (
        <div
          role="region"
          aria-label="Polling-unit submissions table"
          tabIndex={0}
          className="overflow-x-auto"
        >
          <table className="w-full min-w-[44rem] text-left text-sm">
            <thead className="bg-gray-50 text-gray-700">
              <tr>
                <th scope="col" className="px-3 py-2">
                  Polling-unit agent
                </th>
                <th scope="col" className="px-3 py-2">
                  Polling unit
                </th>
                {national && (
                  <th scope="col" className="px-3 py-2">
                    State
                  </th>
                )}
                <th scope="col" className="px-3 py-2">
                  Uploaded
                </th>
                <th scope="col" className="px-3 py-2">
                  Location status
                </th>
                <th scope="col" className="px-3 py-2">
                  Upload area
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-100">
              {rows.map((row) => {
                const status = parseResultVenueStatus(row.venue_status) ?? "not_checked";
                const checkApplies = offersResultVenueCheck("pu_agent", row.state_id);
                return (
                  <tr key={row.result_id}>
                    <td className="px-3 py-2 font-medium text-gray-900">{row.agent_name}</td>
                    <td className="px-3 py-2">
                      {row.polling_unit_name}
                      {row.polling_unit_code && (
                        <span className="block text-xs text-gray-600">{row.polling_unit_code}</span>
                      )}
                    </td>
                    {national && <td className="px-3 py-2">{row.state_name}</td>}
                    <td className="px-3 py-2">
                      {row.uploaded_at ? dateFormat.format(new Date(row.uploaded_at)) : "—"}
                    </td>
                    <td className="px-3 py-2">
                      <span
                        className={cn(
                          "inline-block whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-medium",
                          !checkApplies
                            ? "bg-gray-100 text-gray-700"
                            : status === "verified"
                              ? "bg-green-50 text-green-800"
                              : status === "outside_venue"
                                ? "bg-red-50 text-red-800"
                                : "bg-amber-50 text-amber-900",
                        )}
                      >
                        {checkApplies ? resultVenueLabel(status) : "Lagos only"}
                      </span>
                    </td>
                    <td className="px-3 py-2">
                      {status === "outside_venue"
                        ? row.submission_area || "Area not recorded"
                        : "—"}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <div className="mt-4 flex items-center justify-end gap-3 text-sm">
        <button
          type="button"
          disabled={cursors.length === 0 || !current}
          onClick={() => setCursors((previous) => previous.slice(0, -1))}
          className="cursor-pointer rounded-md border border-gray-300 px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-45"
        >
          Previous
        </button>
        <span>Page {cursors.length + 1}</span>
        <button
          type="button"
          disabled={!current || current.rows.length <= pageSize}
          onClick={() => {
            const lastRow = rows.at(-1);
            if (lastRow) {
              const { result_id, uploaded_at } = lastRow;
              setCursors((previous) => [...previous, { result_id, uploaded_at }]);
            }
          }}
          className="cursor-pointer rounded-md border border-gray-300 px-3 py-1.5 disabled:cursor-not-allowed disabled:opacity-45"
        >
          Next
        </button>
      </div>
    </section>
  );
}
