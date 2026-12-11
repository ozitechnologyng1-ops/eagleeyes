# Eagle Eye Vite+ evaluation copy

This is the Vite+ evaluation copy of Eagle Eye, a React and TypeScript election management frontend. It contains state branding for Lagos and Ogun and connects to an existing Supabase backend. Do not use this copy to modify production data or deploy it as a replacement for the original application.

## Stack

React 19, TypeScript, Vite+ 1.2.0, Tailwind CSS 4, Supabase JavaScript client, and Vitest through Vite+.

## Setup and commands

Install Node.js and pnpm, then run `pnpm install` in this directory. The project uses `pnpm-lock.yaml` and the Vite+ catalog in `pnpm-workspace.yaml`.

| Task                         | Command                        |
| ---------------------------- | ------------------------------ |
| Local development            | `pnpm exec vp dev --port 5174` |
| Format, lint, and type check | `pnpm exec vp check`           |
| Tests                        | `pnpm exec vp test`            |
| Production bundle            | `pnpm exec vp build`           |

On Windows, `node_modules\\.bin\\vp.cmd` can be used if `vp` is not on `PATH`.

Configure `VITE_CLIENT_BRAND` as `lagos` or `ogun` to override hostname branding. Otherwise the hostname selects the state, with default Eagle Eye branding for unknown hosts. `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` select the Supabase project; use only a public/publishable client key. Do not place service-role keys or private API secrets in `VITE_` variables. The current SMS and image-scanning flows still need a server-side credential review before production use.

EGAB returns `pending` when it accepts an SMS. To keep `sms_logs.status` current, configure the Vercel server variables `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, and `EGAB_WEBHOOK_SECRET`. In the EGAB dashboard, register `https://eagleeyess.vercel.app/api/egab-delivery` for `bulksms.message.delivered` and `bulksms.message.failed`; copy the webhook signing secret shown there into `EGAB_WEBHOOK_SECRET`. This webhook secret is separate from `EGAB_SECRET`. The signed webhook updates the matching log row when EGAB reports a final outcome. The existing Check delivery status action also reads EGAB by message reference and saves the returned status. Never place either secret in a `VITE_` variable.

See [migration findings](docs/MIGRATION.md) and [test coverage](docs/TESTING.md) for current results and limits. The repository includes Vercel and Netlify routing configuration, but this evaluation copy has not been deployed.

## Voter register

The register searches all accessible matching database records before pagination. It displays 500 voters per page and fetches one extra row to determine whether another page exists. Names and phone numbers are searched on the server, including multiword names; WhatsApp/reach filters still apply only to the displayed page.

Voter rows load independently of the exact total. The count beneath the filters shows cumulative progress such as `500 / 200,000`, then `1,000 / 200,000`; totals up to 500 appear as one number. While counting, the list remains usable and the total is marked as pending. A failed count shows `total unavailable` and `Retry total` without hiding successfully loaded voters or presenting the result as empty.

Normal next/previous navigation uses saved row-ID cursors instead of scanning skipped rows. A direct request for a page without a known cursor falls back to an ordered offset. Exact totals may be reused for 30 seconds during pagination within the same active filters and agent session. First-page reloads recount; changing filters or sessions resets the saved state, and voter edits invalidate the cached count. Counts are never substituted with estimates or the current page length, except when the first page contains every matching row.

Search waits 250 ms after typing. Superseded row, count and dashboard-stat requests are cancelled. Temporary network/service failures retry once after 750 ms; permission, validation and database errors do not retry automatically. A row-loading failure shows a short message and Try again, distinct from a successful empty search. The displayed request duration measures when the row page is ready, excluding the subsequent background count.

Existing agent sessions and database row-level security remain required. No database functions, indexes or permissions are deployed by these client changes. Automated request tests cover shared filters for rows/counts, cursor bounds, early row delivery, count failures and cancellation; authenticated browser latency and visual checks must be verified separately.

## Agent registration

State admins can register polling-unit agents from the Voters tab within their assigned state. An agent phone number can be used on only one account. If the person is already registered in that state, edit their existing entry in the Agents tab.

## Election results

The scanner uses OpenAI only. It converts visibly written `NIL` to zero and asks for a clearer photo when a vote figure cannot be read.

The Live Results Sheet and its CSV and PDF exports show **Total PU / Total submitted** by LGA. The first figure is the full LGA polling-unit directory count. The second reflects the selected election and jurisdiction filters. The sheet uses the `election_lga_polling_unit_totals` function in `supabase/security/13-lga-polling-unit-totals.forward.sql`.

### Lagos polling-unit location checks

Lagos polling-unit agents can share a device location before scanning. At submission, the app refreshes an expired reading only if the agent already shared it. Submission stays available when a reading is unavailable or the device is outside the radius. The server checks the assigned polling unit's `lattitude` and `longitude` using a 150-metre radius and a 50-metre accuracy limit. It keeps the outcome privately and discards the separate device coordinates. Under **Agents → Result uploads**, national administrators can review submissions across states, and Lagos state, LGA and ward administrators can review submissions within their assignments. An eligible upload with a stored photo records one ₦10 credit per polling unit and election in `eagle_security.result_venue_credits` for payment review.

Apply `supabase/security/14-result-venue-verification.forward.sql` before deploying the updated Result Capture page. Older clients can continue submitting and are shown as **Location not recorded** when they send no reading. The companion `14-result-venue-verification.rollback.sql` pauses new location recording while preserving historical checks and credits. Terms and Privacy Policy open in place from sign-in and Result Capture.

On environments that previously enabled approximate upload areas, apply `supabase/security/15-result-submission-area.rollback.sql` to retire the area lookup and report endpoints. The radius check and its stored outcomes remain available.

The **Result uploads** tab is at the top of Agent Management. Authorized administrators can also open `/agents?view=result-uploads` directly.

Lagos polling-unit agents can leave a review of up to 500 characters on the Verify screen. The review is saved with the result in a private table and appears in the **PU review** column for administrators within scope. Apply `supabase/security/16-result-upload-review.forward.sql` before deploying the frontend. The companion rollback disables the review endpoints and preserves saved comments.

After a successful Lagos upload, the ward collation pop-up shows the RACC venue for the agent's assigned ward from the [INEC Lagos directory](https://inecnigeria.org/documents/resources/rac/LAGOS.pdf). The dashboard's expandable **Ward collation centre** panel uses the same lookup. Ward codes are matched to the polling-unit register. The directory has no venue for Yaba/Igbobi, so agents are directed to their ward coordinator. Agents should confirm the current venue with that coordinator before travelling.

The scanner reads the EC8A election heading, state, LGA, registration area, polling-unit name and the four printed polling-unit code boxes. It compares the normalized code with the agent’s assigned unit and compares the election heading with the selection. A readable difference is shown alongside the selected or assigned value and the agent can continue. The result table still enforces assignment and uniqueness independently.
