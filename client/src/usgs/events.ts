// Per-event USGS products (ShakeMap contours, "Did You Feel It?" grid) and
// archive searches, both through the FDSN event web service.
import type { ObservedShaking, Quake } from '../types';
import { toQuakes } from './feed';
import { getJson, UsgsError } from './http';

const HOST = 'https://earthquake.usgs.gov';
const FDSN_URL = `${HOST}/fdsnws/event/1`;

type Point = [number, number];

const round = (v: number) => Math.round(v * 1000) / 1000;
const num = (v: unknown) => (v != null && Number.isFinite(Number(v)) ? Number(v) : null);

/** Product files are only ever fetched from USGS itself; any other URL in a detail response is ignored. */
function safeProductUrl(url: unknown): string | null {
  try {
    const u = new URL(String(url));
    return u.origin === HOST ? u.toString() : null;
  } catch {
    return null;
  }
}

/** ShakeMap MMI contours, one entry per intensity level. */
export function parseShakeMapContours(geojson: any): { mmi: number; lines: Point[][] }[] {
  const out: { mmi: number; lines: Point[][] }[] = [];
  for (const f of geojson?.features ?? []) {
    const mmi = Number(f?.properties?.value);
    const g = f?.geometry;
    if (!Number.isFinite(mmi) || !g) continue;
    const lines: any[][] =
      g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
    const clean = lines
      .map((l) =>
        l
          .filter((p) => Number.isFinite(p?.[0]) && Number.isFinite(p?.[1]))
          .map(([x, y]): Point => [round(x), round(y)]),
      )
      .filter((l) => l.length > 1);
    if (clean.length) out.push({ mmi, lines: clean });
  }
  return out.sort((a, b) => a.mmi - b.mmi);
}

/** DYFI aggregated cells. */
export function parseDyfiCells(
  geojson: any,
): { cdi: number; responses: number; distanceKm: number | null; ring: Point[] }[] {
  const out = [];
  for (const f of geojson?.features ?? []) {
    const p = f?.properties ?? {};
    const cdi = Number(p.cdi);
    const ring = f?.geometry?.type === 'Polygon' ? f.geometry.coordinates?.[0] : null;
    if (!Number.isFinite(cdi) || !Array.isArray(ring) || ring.length < 3) continue;
    const pts = ring.map(([x, y]): Point => [round(x), round(y)]);
    // USGS DYFI cells come as four corners without repeating the first; GeoJSON
    // (and d3) need closed rings, or the square renders as a sliver.
    const [fx, fy] = pts[0];
    const [lx, ly] = pts[pts.length - 1];
    if (fx !== lx || fy !== ly) pts.push([fx, fy]);
    out.push({ cdi, responses: Number(p.nresp) || 0, distanceKm: num(p.dist), ring: pts });
  }
  return out;
}

/** Observed shaking for one event: ShakeMap contours and DYFI cells when USGS has produced them, null for each when it hasn't. */
export async function fetchObserved(
  eventId: string,
  signal?: AbortSignal,
): Promise<ObservedShaking> {
  const detail = await getJson(
    `${FDSN_URL}/query?eventid=${encodeURIComponent(eventId)}&format=geojson`,
    12_000,
    signal,
  );
  const products = detail?.properties?.products;
  const sm = products?.shakemap?.[0];
  const dy = products?.dyfi?.[0];
  const smUrl = safeProductUrl(sm?.contents?.['download/cont_mmi.json']?.url);
  const dyUrl = safeProductUrl(
    (dy?.contents?.['dyfi_geo_10km.geojson'] ?? dy?.contents?.['dyfi_geo_1km.geojson'])?.url,
  );

  const [smJson, dyJson] = await Promise.all([
    smUrl ? getJson(smUrl, 12_000, signal).catch(() => null) : null,
    dyUrl ? getJson(dyUrl, 12_000, signal).catch(() => null) : null,
  ]);
  const page = detail?.properties?.url;
  return {
    eventId,
    shakemap: smJson
      ? {
          maxMmi: num(sm.properties?.maxmmi),
          contours: parseShakeMapContours(smJson),
          url: page ? `${page}/shakemap` : null,
        }
      : null,
    dyfi: dyJson
      ? {
          maxCdi: num(dy.properties?.maxmmi),
          responses: num(dy.properties?.numResp ?? dy.properties?.['num-responses']),
          cells: parseDyfiCells(dyJson),
          url: page ? `${page}/dyfi` : null,
        }
      : null,
  };
}

/** Validated archive search as an FDSN query string. Throws a readable error on bad input. */
export function buildArchiveQuery(q: URLSearchParams): URLSearchParams {
  const date = (name: string) => {
    const v = q.get(name) ?? '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v)))
      throw new Error(`${name} must be YYYY-MM-DD`);
    return v;
  };
  const number = (name: string, lo: number, hi: number) => {
    const v = q.get(name);
    if (!v) return undefined;
    const n = Number(v);
    if (!Number.isFinite(n) || n < lo || n > hi)
      throw new Error(`${name} must be between ${lo} and ${hi}`);
    return n;
  };

  const start = date('start');
  const end = date('end');
  if (Date.parse(end) < Date.parse(start)) throw new Error('end must be after start');
  if (Date.parse(start) < Date.parse('1900-01-01')) throw new Error('start must be 1900 or later');

  const params = new URLSearchParams({
    format: 'geojson',
    starttime: start,
    endtime: `${end}T23:59:59`,
    eventtype: 'earthquake',
  });
  const minmag = number('minmag', 0, 10);
  const lat = number('lat', -90, 90);
  const lon = number('lon', -180, 180);
  const radiusKm = number('radiusKm', 1, 20_001.6);
  const limit = number('limit', 1, 2000) ?? 500;

  if (minmag !== undefined) params.set('minmagnitude', String(minmag));
  if (
    (lat === undefined) !== (lon === undefined) ||
    (lat !== undefined && radiusKm === undefined)
  ) {
    throw new Error('lat, lon and radiusKm go together');
  }
  if (lat !== undefined) {
    params.set('latitude', String(lat));
    params.set('longitude', String(lon));
    params.set('maxradiuskm', String(radiusKm));
  }
  params.set('orderby', q.get('orderby') === 'time' ? 'time' : 'magnitude');
  params.set('limit', String(Math.round(limit)));
  return params;
}

// The past rarely changes, so a repeated search in one visit is not sent again.
const searches = new Map<string, { quakes: Quake[]; truncated: boolean }>();

export async function searchArchive(
  query: URLSearchParams,
  signal?: AbortSignal,
): Promise<{ quakes: Quake[]; truncated: boolean }> {
  const params = buildArchiveQuery(query);
  const key = params.toString();
  const hit = searches.get(key);
  if (hit) return hit;
  let data;
  try {
    data = await getJson(`${FDSN_URL}/query?${params}`, 25_000, signal);
  } catch (err) {
    // FDSN answers 400 for queries it refuses, e.g. more than 20,000 matches before the limit.
    if (err instanceof UsgsError && err.status === 400)
      throw new Error(
        'USGS rejected that search. Try a narrower date range or a higher magnitude.',
      );
    throw err;
  }
  const quakes = await toQuakes(data);
  const result = { quakes, truncated: quakes.length >= Number(params.get('limit')) };
  searches.set(key, result);
  return result;
}
