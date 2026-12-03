import { Link } from "react-router-dom";

export default function AgentPolicies({ policy }: { policy: "terms" | "privacy" }) {
  const isPrivacy = policy === "privacy";

  return (
    <main className="min-h-screen bg-gray-50 px-4 py-10 text-gray-900">
      <article className="mx-auto max-w-2xl rounded-xl border border-gray-200 bg-white p-6 sm:p-8">
        <Link to="/" className="text-sm font-semibold text-[#004d25] underline">
          Back to sign in
        </Link>
        <h1 className="mt-4 text-2xl font-bold sm:text-3xl">
          {isPrivacy ? "Privacy Policy" : "Terms and Conditions"}
        </h1>
        <div className="mt-6 space-y-6 text-sm leading-relaxed text-gray-700">
          {isPrivacy ? (
            <>
              <section aria-labelledby="location-data">
                <h2 id="location-data" className="text-base font-semibold text-gray-900">
                  Location data for Lagos result uploads
                </h2>
                <p className="mt-2">
                  When a Lagos polling-unit agent chooses to share their location, Eagle Eye
                  requests the device’s latitude, longitude, accuracy and reading time. Supabase
                  processes the reading to compare it with the assigned polling unit’s registered
                  coordinates and determine venue credit eligibility. Eagle Eye may refresh a
                  reading when it expires before submission. Location is read for this upload only.
                </p>
              </section>
              <section aria-labelledby="location-retention">
                <h2 id="location-retention" className="text-base font-semibold text-gray-900">
                  What is kept
                </h2>
                <p className="mt-2">
                  Eagle Eye keeps the check outcome in a review record available to national
                  administrators and authorized Lagos administrators within their jurisdictions. The
                  separate device location reading is discarded by the result submission process.
                  The credit ledger records the qualifying result, agent, polling unit, election,
                  amount and time to reconcile credits and prevent duplicate awards, including when
                  a result is replaced. Uploaded photos may contain camera metadata supplied by the
                  device.
                </p>
              </section>
              <section aria-labelledby="location-questions">
                <h2 id="location-questions" className="text-base font-semibold text-gray-900">
                  Questions and corrections
                </h2>
                <p className="mt-2">
                  Contact the deployment administrator who issued your account to ask about your
                  data, correct polling-unit details or dispute a check result.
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
        <Link
          to={isPrivacy ? "/terms" : "/privacy"}
          className="mt-6 inline-block text-sm font-semibold text-[#004d25] underline"
        >
          {isPrivacy ? "Terms and Conditions" : "Privacy Policy"}
        </Link>
      </article>
    </main>
  );
}
