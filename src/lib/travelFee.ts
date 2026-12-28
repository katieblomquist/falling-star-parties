// Shared server-side travel pricing for the estimate and booking intake.
export type LatLng = { lat: number; lng: number };
type Waypoint = { address: string } | { location: { latLng: { latitude: number; longitude: number } } };

export function validLatLng(point: LatLng): boolean {
  return Number.isFinite(point.lat) && Math.abs(point.lat) <= 90 &&
    Number.isFinite(point.lng) && Math.abs(point.lng) <= 180;
}

function waypoint(point: LatLng): Waypoint {
  if (!validLatLng(point)) throw new Error("Invalid coordinates");
  return { location: { latLng: { latitude: point.lat, longitude: point.lng } } };
}

async function getRoute(origin: Waypoint, destination: Waypoint, key: string, signal: AbortSignal) {
  const res = await fetch("https://routes.googleapis.com/directions/v2:computeRoutes", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Goog-Api-Key": key,
      "X-Goog-FieldMask": "routes.distanceMeters,routes.travelAdvisory.tollInfo,geocodingResults",
    },
    signal,
    body: JSON.stringify({
      origin, destination, travelMode: "DRIVE",
      extraComputations: ["TOLLS"],
      routeModifiers: { vehicleInfo: { emissionType: "GASOLINE" } },
    }),
  });
  if (!res.ok) throw new Error("Routes request failed");
  const data = await res.json();
  const route = data.routes?.[0];
  if (!route || !Number.isFinite(route.distanceMeters) || route.distanceMeters < 0) {
    throw new Error("No valid route");
  }
  for (const result of [data.geocodingResults?.origin, data.geocodingResults?.destination]) {
    if (result?.partialMatch || (result?.geocoderStatus?.code ?? 0) !== 0) {
      throw new Error("Uncertain address");
    }
  }

  const tollInfo = route.travelAdvisory?.tollInfo;
  const prices = tollInfo?.estimatedPrice;
  // The Routes API returns tollInfo without estimatedPrice when tolls exist but pricing is unknown.
  if (tollInfo && (!Array.isArray(prices) || prices.length === 0)) {
    throw new Error("Unknown toll price");
  }
  const tolls = (prices ?? []).map((price: { currencyCode?: string; units?: string; nanos?: number }) => {
    const amount = Number(price.units ?? 0) + Number(price.nanos ?? 0) / 1_000_000_000;
    if (price.currencyCode !== "USD" || !Number.isFinite(amount) || amount < 0) {
      throw new Error("Invalid toll price");
    }
    return Math.ceil(amount);
  }) as number[];
  return { distanceMeters: route.distanceMeters as number, tolls };
}

export async function calculateTravelFee(destination: string | LatLng, timeoutMs = 5000) {
  const key = process.env.GOOGLE_KEY;
  const lat = process.env.KATIE_LAT;
  const lng = process.env.KATIE_LONG;
  if (!key || !lat?.trim() || !lng?.trim()) throw new Error("Travel pricing not configured");
  const origin = waypoint({ lat: Number(lat), lng: Number(lng) });
  const target = typeof destination === "string"
    ? { address: destination.trim() } : waypoint(destination);
  if ("address" in target && !target.address) throw new Error("Missing address");

  const signal = AbortSignal.timeout(timeoutMs);
  const outbound = await getRoute(origin, target, key, signal);
  const miles = outbound.distanceMeters / 1609.344;
  let fee = Math.max(0, miles - 30) + Math.max(0, miles - 50);
  fee += outbound.tolls.reduce((sum, toll) => sum + toll, 0);
  // Preserve existing round-trip toll policy.
  if (outbound.tolls.length > 0) {
    const inbound = await getRoute(target, origin, key, signal);
    fee += inbound.tolls.reduce((sum, toll) => sum + toll, 0);
  }
  return { fee: Math.floor(fee), miles: Math.round(miles * 10) / 10, tolls: outbound.tolls.length > 0 };
}
