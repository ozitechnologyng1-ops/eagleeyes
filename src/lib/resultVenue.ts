const venueStatusMessages = {
  verified:
    "Your device is within the polling-unit area. Qualifying uploads are recorded for the ₦10 venue bonus.",
  outside_venue: "Your device appears to be outside the polling-unit area. You can still upload.",
  uncertain: "The reading is too imprecise to confirm your location. Try checking again outdoors.",
  missing_venue: "This polling unit has no usable coordinates for comparison.",
  stale: "The reading expired. Share a new reading to record your location.",
  invalid: "The device did not return a valid location. Try again.",
  not_checked: "Location was not verified for this upload.",
} as const;

export type ResultVenueStatus = keyof typeof venueStatusMessages;

export type ResultVenueReading = {
  latitude: number;
  longitude: number;
  accuracy: number;
  capturedAt: number;
};

export function offersResultVenueCheck(
  role: string | undefined,
  stateId: number | null | undefined,
) {
  return role === "pu_agent" && stateId === 24;
}

export function canReviewResultVenues(
  role: string | undefined,
  stateId: number | null | undefined,
) {
  return (
    role === "national_admin" ||
    (stateId === 24 && (role === "state_admin" || role === "lga_admin" || role === "ward_admin"))
  );
}

export function isFreshResultVenueReading(
  reading: ResultVenueReading | undefined,
  now = Date.now(),
) {
  return Boolean(
    reading && reading.capturedAt >= now - 180_000 && reading.capturedAt <= now + 15_000,
  );
}

export async function refreshSharedVenueReading(
  reading: ResultVenueReading | undefined,
  geolocation: Pick<Geolocation, "getCurrentPosition"> | undefined,
) {
  if (!reading || isFreshResultVenueReading(reading)) return reading;
  try {
    return await getResultVenueReading(geolocation);
  } catch {
    return undefined;
  }
}

export function parseResultVenueStatus(value: unknown): ResultVenueStatus | undefined {
  return typeof value === "string" && Object.hasOwn(venueStatusMessages, value)
    ? (value as ResultVenueStatus)
    : undefined;
}

export function resultVenueMessage(status: ResultVenueStatus) {
  return venueStatusMessages[status];
}

const venueStatusLabels: Record<ResultVenueStatus, string> = {
  verified: "Inside radius",
  outside_venue: "Outside radius",
  uncertain: "Location uncertain",
  missing_venue: "Venue coordinates missing",
  stale: "Reading expired",
  invalid: "Reading invalid",
  not_checked: "Location not recorded",
};

export function resultVenueLabel(status: ResultVenueStatus) {
  return venueStatusLabels[status];
}

export function getResultVenueReading(
  geolocation: Pick<Geolocation, "getCurrentPosition"> | undefined,
) {
  return new Promise<ResultVenueReading>((resolve, reject) => {
    if (!geolocation) {
      reject(new Error("Location is unavailable on this device."));
      return;
    }

    geolocation.getCurrentPosition(
      ({ coords, timestamp }) =>
        resolve({
          latitude: coords.latitude,
          longitude: coords.longitude,
          accuracy: coords.accuracy,
          capturedAt: timestamp,
        }),
      (error) =>
        reject(
          new Error(
            error.code === 1
              ? "Allow location access for Eagle Eye in your browser settings, then try again."
              : "Turn on device location, move outdoors if needed, and try again.",
          ),
        ),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 8000 },
    );
  });
}
