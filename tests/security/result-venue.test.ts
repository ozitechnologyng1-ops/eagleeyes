import { describe, expect, it, vi } from "vite-plus/test";
import {
  canReviewResultVenues,
  getResultVenueReading,
  isFreshResultVenueReading,
  offersResultVenueCheck,
  parseResultVenueStatus,
  refreshSharedVenueReading,
  resultVenueMessage,
} from "../../src/lib/resultVenue";

describe("result venue check", () => {
  it("requests a fresh location and passes only the fields needed by the server", async () => {
    const getCurrentPosition = vi.fn<Geolocation["getCurrentPosition"]>((resolve) => {
      resolve({
        coords: {
          latitude: 6.5,
          longitude: 3.4,
          accuracy: 12,
          altitude: null,
          altitudeAccuracy: null,
          heading: null,
          speed: null,
          toJSON: () => ({}),
        },
        timestamp: 123456,
        toJSON: () => ({}),
      });
    });

    await expect(getResultVenueReading({ getCurrentPosition })).resolves.toEqual({
      latitude: 6.5,
      longitude: 3.4,
      accuracy: 12,
      capturedAt: 123456,
    });
    expect(getCurrentPosition).toHaveBeenCalledWith(expect.any(Function), expect.any(Function), {
      enableHighAccuracy: true,
      maximumAge: 0,
      timeout: 8000,
    });
  });

  it("tells the agent how to recover when browser access is denied", async () => {
    const getCurrentPosition = vi.fn<Geolocation["getCurrentPosition"]>((_, reject) => {
      reject?.({
        code: 1,
        message: "",
        PERMISSION_DENIED: 1,
        POSITION_UNAVAILABLE: 2,
        TIMEOUT: 3,
      });
    });
    await expect(getResultVenueReading({ getCurrentPosition })).rejects.toThrow("browser settings");
    await expect(getResultVenueReading(undefined)).rejects.toThrow("unavailable");
  });

  it("uses only the recognized server statuses", () => {
    expect(parseResultVenueStatus("verified")).toBe("verified");
    expect(parseResultVenueStatus("outside_venue")).toBe("outside_venue");
    expect(parseResultVenueStatus("constructor")).toBeUndefined();
    expect(parseResultVenueStatus({ status: "verified" })).toBeUndefined();
    expect(resultVenueMessage("outside_venue")).toContain("You can still upload");
  });

  it("offers the location check to Lagos polling-unit agents only", () => {
    expect(offersResultVenueCheck("pu_agent", 24)).toBe(true);
    expect(offersResultVenueCheck("pu_agent", 27)).toBe(false);
    expect(offersResultVenueCheck("state_admin", 24)).toBe(false);
    expect(offersResultVenueCheck(undefined, undefined)).toBe(false);
  });

  it("accepts only recent device readings", () => {
    const reading = { latitude: 6.5, longitude: 3.4, accuracy: 10, capturedAt: 500_000 };
    expect(isFreshResultVenueReading(reading, 600_000)).toBe(true);
    expect(isFreshResultVenueReading(reading, 681_000)).toBe(false);
    expect(isFreshResultVenueReading(undefined, 600_000)).toBe(false);
  });

  it("does not prompt on submission if the agent did not share a reading or the reading is fresh", async () => {
    const geolocation = { getCurrentPosition: vi.fn<Geolocation["getCurrentPosition"]>() };
    const reading = { latitude: 6.5, longitude: 3.4, accuracy: 10, capturedAt: Date.now() };
    expect(await refreshSharedVenueReading(undefined, geolocation)).toBeUndefined();
    expect(await refreshSharedVenueReading(reading, geolocation)).toBe(reading);
    expect(geolocation.getCurrentPosition).not.toHaveBeenCalled();
  });

  it("falls back to an upload without location if a shared reading expires and refresh fails", async () => {
    const getCurrentPosition = vi.fn<Geolocation["getCurrentPosition"]>((_, reject) => {
      reject?.({ code: 3, message: "", PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 });
    });
    const reading = {
      latitude: 6.5,
      longitude: 3.4,
      accuracy: 10,
      capturedAt: Date.now() - 181_000,
    };
    expect(await refreshSharedVenueReading(reading, { getCurrentPosition })).toBeUndefined();
    expect(getCurrentPosition).toHaveBeenCalledOnce();
  });

  it("shows review controls to national and scoped Lagos admins", () => {
    for (const role of ["state_admin", "lga_admin", "ward_admin"]) {
      expect(canReviewResultVenues(role, 24)).toBe(true);
      expect(canReviewResultVenues(role, 27)).toBe(false);
    }
    expect(canReviewResultVenues("national_admin", undefined)).toBe(true);
    expect(canReviewResultVenues("national_admin", 27)).toBe(true);
    expect(canReviewResultVenues("pu_agent", 24)).toBe(false);
  });
});
