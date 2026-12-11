import { useId, useRef } from "react";
import { Link } from "react-router-dom";

const policyTitles = {
  terms: "Terms and Conditions",
  privacy: "Privacy Policy",
} as const;

type Policy = keyof typeof policyTitles;

function PolicyContent({ policy }: { policy: Policy }) {
  return (
    <div className="space-y-6 text-sm leading-relaxed text-gray-700">
      {policy === "privacy" ? (
        <>
          <section aria-labelledby="location-data">
            <h2 id="location-data" className="text-base font-semibold text-gray-900">
              Location data for Lagos result uploads
            </h2>
            <p className="mt-2">
              When a Lagos polling-unit agent chooses to share their location, Eagle Eye requests
              the device’s latitude, longitude, accuracy and reading time. Supabase processes the
              reading to compare it with the assigned polling unit’s registered coordinates and
              determine venue credit eligibility. Eagle Eye may refresh a reading when it expires
              before submission. Location is read for this upload only.
            </p>
          </section>
          <section aria-labelledby="location-retention">
            <h2 id="location-retention" className="text-base font-semibold text-gray-900">
              What is kept
            </h2>
            <p className="mt-2">
              Eagle Eye keeps the check outcome for national administrators and authorized Lagos
              administrators to review within their jurisdictions. The separate device location
              reading is discarded during submission. The credit ledger records the qualifying
              result, agent, polling unit, election, amount and time to reconcile credits and
              prevent duplicate awards, including when a result is replaced. Uploaded photos may
              contain camera metadata supplied by the device.
            </p>
          </section>
          <section aria-labelledby="polling-unit-reviews">
            <h2 id="polling-unit-reviews" className="text-base font-semibold text-gray-900">
              Polling-unit reviews
            </h2>
            <p className="mt-2">
              A comment you choose to send is kept with the result for authorized administrators
              within their jurisdictions.
            </p>
          </section>
          <section aria-labelledby="location-questions">
            <h2 id="location-questions" className="text-base font-semibold text-gray-900">
              Questions and corrections
            </h2>
            <p className="mt-2">
              Contact the deployment administrator who issued your account to ask about your data,
              correct polling-unit details or dispute a check result.
            </p>
          </section>
        </>
      ) : (
        <>
          <section aria-labelledby="upload-location">
            <h2 id="upload-location" className="text-base font-semibold text-gray-900">
              Location checks for Lagos polling-unit agents
            </h2>
            <p className="mt-2">
              Sharing your device location helps administrators review where you submitted the
              result. Submissions without a reading are marked Location not recorded. Results
              submitted outside the polling-unit radius can still be reviewed.
            </p>
          </section>
          <section aria-labelledby="venue-credit">
            <h2 id="venue-credit" className="text-base font-semibold text-gray-900">
              ₦10 venue credit
            </h2>
            <p className="mt-2">
              An upload with a result photo qualifies when the device reading is sufficiently
              accurate and within 150 metres of the assigned polling unit. Eagle Eye records one
              venue credit per polling unit and election for later payment review. The check
              describes the device’s location during submission. It does not establish where the
              photo was taken.
            </p>
          </section>
        </>
      )}
    </div>
  );
}

export function AgentPolicyButton({ policy }: { policy: Policy }) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const title = policyTitles[policy];

  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        className="cursor-pointer underline underline-offset-2"
        onClick={() => dialogRef.current?.showModal()}
      >
        {title}
      </button>
      <dialog
        ref={dialogRef}
        aria-labelledby={titleId}
        className="fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-2xl overflow-y-auto overscroll-contain rounded-xl bg-white p-0 text-left text-gray-900 shadow-xl backdrop:overflow-hidden backdrop:overscroll-contain backdrop:bg-black/50"
      >
        <header className="sticky top-0 flex items-center justify-between gap-4 border-b border-gray-200 bg-white px-5 py-4 sm:px-7">
          <h1 id={titleId} className="text-lg font-semibold sm:text-xl">
            {title}
          </h1>
          <form method="dialog">
            <button
              type="submit"
              className="cursor-pointer rounded-md border border-gray-300 px-3 py-2 text-sm font-semibold text-[#004d25] hover:bg-gray-50"
            >
              Close
            </button>
          </form>
        </header>
        <div className="px-5 py-5 sm:px-7">
          <PolicyContent policy={policy} />
        </div>
      </dialog>
    </>
  );
}

export default function AgentPolicies({ policy }: { policy: Policy }) {
  return (
    <main className="min-h-screen bg-gray-50 px-4 py-10 text-gray-900">
      <article className="mx-auto max-w-2xl rounded-xl border border-gray-200 bg-white p-6 sm:p-8">
        <Link to="/" className="text-sm font-semibold text-[#004d25] underline">
          Back to sign in
        </Link>
        <h1 className="mt-4 text-2xl font-bold sm:text-3xl">{policyTitles[policy]}</h1>
        <div className="mt-6">
          <PolicyContent policy={policy} />
        </div>
        <div className="mt-6 text-sm font-semibold text-[#004d25]">
          <AgentPolicyButton policy={policy === "privacy" ? "terms" : "privacy"} />
        </div>
      </article>
    </main>
  );
}
