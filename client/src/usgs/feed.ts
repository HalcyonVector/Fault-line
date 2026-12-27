import type { FeedRange, PlateContext, Quake, QuakeFeedResponse } from '../types';
import { getJson } from './http';

const BASE_URL = 'https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary';

/** The USGS summary feed behind each time window. */
const FEEDS: Record<FeedRange, string> = {
  hour: 'all_hour',
  day: 'all_day',
  week: 'all_week',
  // The full all_month feed is ~10k events and several MB; M2.5+ keeps the month view light and meaningful.
  month: '2.5_month',
};

// The plate model is a separate chunk, requested alongside the first feed.
const plates = import('./plates');

// The last good quakes for each window, shown (flagged `stale`) when a refresh fails.
const lastGood = new Map<FeedRange, QuakeFeedResponse>();
// A location's plate context never changes, so work it out once across refreshes.
const plateMemo = new Map<string, PlateContext | null>();

const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function normalizeFeature(feature: any): Omit<Quake, 'plate'> | null {
  const [lon, lat, depth] = feature?.geometry?.coordinates ?? [];
  const p = feature?.properties ?? {};
  if (num(lon) === null || num(lat) === null || Math.abs(lat) > 90 || Math.abs(lon) > 180)
    return null;
  return {
    id: String(feature.id),
    mag: num(p.mag) ?? 0,
    magType: p.magType ?? null,
    place: p.place || p.title || 'Unknown location',
    time: num(p.time),
    updated: num(p.updated),
    url: p.url ?? null,
    felt: num(p.felt),
    cdi: num(p.cdi),
    mmi: num(p.mmi),
    alert: p.alert ?? null,
    status: p.status ?? null,
    tsunami: p.tsunami ? 1 : 0,
    sig: num(p.sig) ?? 0,
    net: p.net ?? null,
    type: p.type ?? 'earthquake',
    lon,
    lat,
    depthKm: num(depth) ?? 0,
  };
}

/** Normalizes a USGS GeoJSON response, drops invalid events and attaches each one's plate context. */
export async function toQuakes(data: any): Promise<Quake[]> {
  const { classifyPoint } = await plates;
  return (data?.features ?? [])
    .map(normalizeFeature)
    .filter(Boolean)
    .map((q: Omit<Quake, 'plate'>) => {
      const key = `${q.lon},${q.lat}`;
      let plate = plateMemo.get(key);
      if (plate === undefined) {
        plate = classifyPoint(q.lon, q.lat);
        plateMemo.set(key, plate);
      }
      return { ...q, plate };
    });
}

/** Throws only when USGS fails and there is no earlier copy of this window to fall back on. */
export async function fetchQuakes(
  range: FeedRange,
  signal?: AbortSignal,
): Promise<QuakeFeedResponse> {
  try {
    const data = await getJson(`${BASE_URL}/${FEEDS[range]}.geojson`, 15_000, signal);
    const quakes = (await toQuakes(data)).sort((a, b) => (b.time ?? 0) - (a.time ?? 0));
    const payload = {
      range,
      feed: FEEDS[range],
      quakes,
      generatedAt: num(data?.metadata?.generated),
      stale: false,
    };
    lastGood.set(range, payload);
    return payload;
  } catch (err) {
    const last = lastGood.get(range);
    if (last && !signal?.aborted) return { ...last, stale: true };
    throw err;
  }
}
