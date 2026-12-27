export class UsgsError extends Error {
  constructor(readonly status: number) {
    super(`USGS responded ${status}`);
  }
}

/** GET JSON from USGS. Null for 204 No Content; every USGS endpoint used here answers cross-origin requests. */
export async function getJson(url: string, timeoutMs: number, signal?: AbortSignal): Promise<any> {
  const timeout = AbortSignal.timeout(timeoutMs);
  // AbortSignal.any is missing in browsers from before 2024; those keep only the caller's signal.
  const res = await fetch(url, {
    signal: !signal ? timeout : AbortSignal.any ? AbortSignal.any([signal, timeout]) : signal,
  });
  if (res.status === 204) return null;
  if (!res.ok) throw new UsgsError(res.status);
  return res.json();
}
