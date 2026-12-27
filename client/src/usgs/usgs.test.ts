import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import contMmi from './fixtures/cont_mmi.json';
import detailJson from './fixtures/detail.json';
import dyfiGeo from './fixtures/dyfi_geo_10km.json';
import {
  buildArchiveQuery,
  fetchObserved,
  parseDyfiCells,
  parseShakeMapContours,
  searchArchive,
} from './events';

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body });
const fail = (status: number) => ({ ok: false, status });
const stub = (impl: (url: string) => unknown) => {
  const mock = vi.fn(async (url: string) => impl(url));
  vi.stubGlobal('fetch', mock);
  return mock;
};
afterEach(() => vi.unstubAllGlobals());

const FEED = {
  metadata: { generated: 1750000300000 },
  features: [
    {
      id: 'us1000abcd',
      geometry: { type: 'Point', coordinates: [142.37, 38.3, 29] }, // off Tohoku, on the Japan Trench
      properties: {
        mag: 6.1,
        magType: 'mww',
        place: 'off the east coast of Honshu, Japan',
        time: 1750000000000,
        tsunami: 1,
        sig: 572,
        alert: 'green',
        felt: 120,
        type: 'earthquake',
      },
    },
    {
      id: 'nc2',
      geometry: { type: 'Point', coordinates: [-98.0, 40.0, 5] },
      properties: { mag: 2.6, place: 'Nebraska', time: 1750000200000 },
    }, // intraplate
    { id: 'bad1', geometry: null, properties: { mag: 2.1, time: 1 } },
    { id: 'bad2', geometry: { coordinates: [200, 10, 1] }, properties: { mag: 2.1, time: 1 } },
  ],
};

describe('fetchQuakes', () => {
  // The last good copy is module state, so each test gets a fresh module.
  let fetchQuakes: typeof import('./feed').fetchQuakes;
  beforeEach(async () => {
    vi.resetModules();
    ({ fetchQuakes } = await import('./feed'));
  });

  it('normalizes features, drops invalid ones, sorts newest first and attaches plate context', async () => {
    const mock = stub(() => ok(FEED));
    const res = await fetchQuakes('day');
    expect(mock.mock.calls[0][0]).toMatch(/all_day\.geojson$/);
    expect(res).toMatchObject({ range: 'day', stale: false, generatedAt: 1750000300000 });
    expect(res.quakes.map((q) => q.id)).toEqual(['nc2', 'us1000abcd']);
    expect(res.quakes[1]).toMatchObject({
      mag: 6.1,
      tsunami: 1,
      felt: 120,
      alert: 'green',
      depthKm: 29,
      plate: { kind: 'subduction', subducting: 'Pacific' },
    });
    expect(res.quakes[0].plate).toBeNull();
  });

  it('maps each range to its USGS feed', async () => {
    const mock = stub(() => ok(FEED));
    await fetchQuakes('week');
    await fetchQuakes('month');
    expect(mock.mock.calls[0][0]).toMatch(/all_week\.geojson$/);
    expect(mock.mock.calls[1][0]).toMatch(/2\.5_month\.geojson$/);
  });

  it('falls back to the last good copy of the same range, flagged stale', async () => {
    stub(() => ok(FEED));
    await fetchQuakes('day');
    stub(() => fail(503));
    expect(await fetchQuakes('day')).toMatchObject({
      stale: true,
      quakes: [{ id: 'nc2' }, { id: 'us1000abcd' }],
    });
    await expect(fetchQuakes('week')).rejects.toThrow(/503/);
  });
});

describe('parsers (real USGS samples)', () => {
  it('reads ShakeMap MMI contours, sorted by level', () => {
    const c = parseShakeMapContours(contMmi);
    expect(c.length).toBeGreaterThan(0);
    expect(c[0].mmi).toBe(2);
    for (let i = 1; i < c.length; i++) expect(c[i].mmi).toBeGreaterThanOrEqual(c[i - 1].mmi);
    expect(c[0].lines[0][0]).toHaveLength(2);
  });
  it('reads DYFI cells and closes the four-corner rings USGS publishes', () => {
    const cells = parseDyfiCells(dyfiGeo);
    expect(cells).toHaveLength(5);
    expect(cells[0]).toMatchObject({ cdi: expect.any(Number), responses: expect.any(Number) });
    expect(dyfiGeo.features[0].geometry.coordinates[0]).toHaveLength(4);
    expect(cells[0].ring).toHaveLength(5);
    expect(cells[0].ring[4]).toEqual(cells[0].ring[0]);
  });
  it('skips malformed features instead of throwing', () => {
    expect(parseShakeMapContours({ features: [{ properties: {}, geometry: null }, null] })).toEqual(
      [],
    );
    expect(parseDyfiCells({ features: [{ properties: { cdi: 'x' } }] })).toEqual([]);
    expect(parseDyfiCells(null)).toEqual([]);
  });
});

describe('fetchObserved', () => {
  it('follows the detail response to the ShakeMap and DYFI products', async () => {
    stub((url) => {
      if (url.includes('/query?eventid=us6000pi9w')) return ok(detailJson);
      if (url.endsWith('cont_mmi.json')) return ok(contMmi);
      if (url.endsWith('dyfi_geo_10km.geojson')) return ok(dyfiGeo);
      throw new Error(`unexpected ${url}`);
    });
    const res = await fetchObserved('us6000pi9w');
    expect(res.shakemap!.maxMmi).toBeCloseTo(9.212);
    expect(res.shakemap!.contours.length).toBeGreaterThan(0);
    expect(res.dyfi).toMatchObject({ maxCdi: 9.1, responses: 858 });
    expect(res.dyfi!.cells).toHaveLength(5);
  });

  it('never fetches product URLs on other hosts', async () => {
    const detail: any = structuredClone(detailJson);
    detail.properties.products.shakemap[0].contents['download/cont_mmi.json'].url =
      'https://example.com/cont_mmi.json';
    const mock = stub((url) => ok(url.includes('/query?') ? detail : dyfiGeo));
    expect((await fetchObserved('us6000pi9w')).shakemap).toBeNull();
    expect(mock.mock.calls.some(([u]) => u.includes('example.com'))).toBe(false);
  });

  it('returns nulls for an event without products', async () => {
    stub(() => ok({ properties: { products: {} } }));
    expect(await fetchObserved('nc123456')).toMatchObject({ shakemap: null, dyfi: null });
  });
});

describe('archive', () => {
  const q = (o: Record<string, string>) => new URLSearchParams(o);

  it('builds an FDSN query from validated input', () => {
    const p = buildArchiveQuery(q({ start: '1900-01-01', end: '2026-10-31', minmag: '8' }));
    expect(Object.fromEntries(p)).toMatchObject({
      starttime: '1900-01-01',
      endtime: '2026-10-31T23:59:59',
      minmagnitude: '8',
      orderby: 'magnitude',
      limit: '500',
    });
    const near = buildArchiveQuery(
      q({
        start: '2000-01-01',
        end: '2001-01-01',
        lat: '35.7',
        lon: '139.7',
        radiusKm: '300',
        orderby: 'time',
        limit: '2000',
      }),
    );
    expect(near.get('maxradiuskm')).toBe('300');
    expect(near.get('orderby')).toBe('time');
  });

  it('rejects bad input', () => {
    const year = { start: '2020-01-01', end: '2020-02-01' };
    expect(() => buildArchiveQuery(q({ start: 'yesterday', end: '2020-01-01' }))).toThrow(
      /YYYY-MM-DD/,
    );
    expect(() => buildArchiveQuery(q({ start: '2020-01-02', end: '2020-01-01' }))).toThrow(
      /after start/,
    );
    expect(() => buildArchiveQuery(q({ start: '1800-01-01', end: '2020-01-01' }))).toThrow(/1900/);
    expect(() => buildArchiveQuery(q({ ...year, lat: '10' }))).toThrow(/go together/);
    expect(() => buildArchiveQuery(q({ ...year, minmag: '11' }))).toThrow(/between/);
    expect(() => buildArchiveQuery(q({ ...year, limit: '99999' }))).toThrow(/between/);
  });

  it('normalizes results, flags truncation and does not repeat a search', async () => {
    const features = Array.from({ length: 3 }, (_, i) => ({
      id: `us${i}`,
      geometry: { coordinates: [-72.7, -36.1, 30] },
      properties: { mag: 8 + i / 10, time: 1_000_000 + i, place: 'Chile' },
    }));
    const mock = stub(() => ok({ features }));
    const query = q({ start: '1900-01-01', end: '2026-01-01', minmag: '8', limit: '3' });
    const res = await searchArchive(query);
    expect(res.truncated).toBe(true);
    expect(res.quakes).toHaveLength(3);
    expect(res.quakes[0].plate!.kind).toBe('subduction');
    await searchArchive(query);
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it('explains a USGS refusal and treats 204 as no results', async () => {
    stub(() => fail(400));
    await expect(
      searchArchive(q({ start: '1900-01-01', end: '2026-01-01', minmag: '1' })),
    ).rejects.toThrow(/narrower/);
    stub(() => ({ ok: true, status: 204 }));
    expect(await searchArchive(q({ start: '2020-01-01', end: '2020-01-02', minmag: '9' }))).toEqual(
      { quakes: [], truncated: false },
    );
  });
});
