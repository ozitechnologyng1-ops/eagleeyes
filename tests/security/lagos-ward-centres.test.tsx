import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { WardCollationDetails, WardCollationDialog } from "../../src/components/WardCollation";
import wardCentres from "../../src/data/lagosWardCentres.json";
import { getLagosWardCentre } from "../../src/lib/lagosWardCentres";

describe("Lagos ward collation venues", () => {
  it("uses assigned ward codes rather than venue or PDF heading names", () => {
    expect(getLagosWardCentre("024-8-7-023")).toMatchObject({
      ward: "ADO/LANGBASA/BADORE",
      lga: "ETI-OSA",
      venue: "ADO PRY. SCH. ADO",
      page: 4,
    });
    expect(getLagosWardCentre("24-09-01-001")).toMatchObject({
      lga: "IBEJU/LEKKI",
      venue: "IBEJU HIGH SCHOOL",
    });
    expect(getLagosWardCentre("27-08-07-023")).toBeNull();
    expect(getLagosWardCentre("24-08-99-023")).toBeNull();
  });

  it("covers the Lagos ward register and keeps the blank venue explicit", () => {
    expect(Object.keys(wardCentres)).toHaveLength(245);
    expect(Object.values(wardCentres).filter((ward) => ward.venue === null)).toHaveLength(1);
    expect(getLagosWardCentre("24-15-11-001")).toMatchObject({ venue: null });
  });

  it("shares venue content between the success dialog and dashboard details", () => {
    const props = { pollingUnitCode: "24-08-07-023" };
    const dashboard = renderToStaticMarkup(<WardCollationDetails {...props} />);
    const success = renderToStaticMarkup(<WardCollationDialog {...props} />);
    expect(dashboard).toContain("<details");
    expect(success).toContain("<dialog");
    expect(dashboard).toContain("ADO PRY. SCH. ADO");
    expect(success).toContain("ADO PRY. SCH. ADO");
    expect(renderToStaticMarkup(<WardCollationDetails pollingUnitCode="24-15-11-001" />)).toContain(
      "Ask your ward coordinator where to go",
    );
  });
});
