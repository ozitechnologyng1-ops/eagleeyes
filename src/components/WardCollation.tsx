import { useEffect, useId, useRef } from "react";
import { ChevronDown, MapPin } from "lucide-react";
import { getLagosWardCentre } from "../lib/lagosWardCentres";

type WardCollationProps = { pollingUnitCode?: string | null };

function WardCollationContent({ pollingUnitCode }: WardCollationProps) {
  const centre = getLagosWardCentre(pollingUnitCode);

  return (
    <div className="space-y-3 text-sm text-gray-700">
      <p>
        Help safeguard your polling-unit result. After uploading, follow ward collation and confirm
        the result with your ward coordinator.
      </p>
      {centre && (
        <p className="font-medium text-gray-900">
          {centre.ward} · {centre.lga}
        </p>
      )}
      {centre?.venue ? (
        <div>
          <a
            href={`https://inecnigeria.org/documents/resources/rac/LAGOS.pdf#page=${centre.page}`}
            target="_blank"
            rel="noopener noreferrer"
            className="text-xs font-medium text-gray-700 underline underline-offset-2"
          >
            Venue in the INEC directory
          </a>
          <p className="mt-1 font-semibold text-[#004d25]">{centre.venue}</p>
        </div>
      ) : (
        <p>The venue for your ward isn’t available here. Ask your ward coordinator where to go.</p>
      )}
      {centre?.venue && (
        <p>Confirm the current venue with your ward coordinator before travelling.</p>
      )}
    </div>
  );
}

export function WardCollationDetails({ pollingUnitCode }: WardCollationProps) {
  return (
    <details className="group rounded-xl border border-gray-200 bg-white shadow-xs">
      <summary className="flex cursor-pointer list-none items-center gap-3 rounded-xl px-4 py-3 font-semibold text-[#004d25] [&::-webkit-details-marker]:hidden">
        <MapPin size={18} aria-hidden="true" />
        Ward collation centre
        <ChevronDown size={18} aria-hidden="true" className="ml-auto group-open:rotate-180" />
      </summary>
      <div className="border-t border-gray-100 p-4">
        <WardCollationContent pollingUnitCode={pollingUnitCode} />
      </div>
    </details>
  );
}

export function WardCollationDialog({ pollingUnitCode }: WardCollationProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  }, []);

  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={() => dialog.current?.showModal()}
        className="mb-4 cursor-pointer text-sm font-semibold text-[#004d25] underline underline-offset-2"
      >
        View ward collation centre
      </button>
      <dialog
        ref={dialog}
        aria-labelledby={titleId}
        className="fixed inset-0 m-auto max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] max-w-md overflow-y-auto overscroll-contain rounded-xl bg-white p-5 text-left shadow-xl backdrop:bg-black/50"
      >
        <h2 id={titleId} className="mb-3 text-lg font-semibold text-gray-900">
          Go to your ward collation centre
        </h2>
        <WardCollationContent pollingUnitCode={pollingUnitCode} />
        <form method="dialog" className="mt-5 flex justify-end">
          <button
            type="submit"
            className="cursor-pointer rounded-lg bg-[#004d25] px-4 py-2 font-semibold text-white hover:bg-[#006331]"
          >
            Done
          </button>
        </form>
      </dialog>
    </>
  );
}
