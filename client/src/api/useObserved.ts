import { useEffect, useState } from 'react';
import type { ObservedShaking, Quake } from '../types';
import { fetchObserved } from '../usgs/events';

const cache = new Map<string, ObservedShaking>();

/** Whether USGS is likely to have ShakeMap or DYFI products for this event, judged from the summary feed. */
export function mayHaveObserved(q: Quake): boolean {
  return q.mmi !== null || (q.felt ?? 0) > 0;
}

export function useObserved(quake: Quake | null): {
  data: ObservedShaking | null;
  loading: boolean;
  error: string | null;
} {
  const id = quake && mayHaveObserved(quake) ? quake.id : null;
  const [state, setState] = useState<{
    data: ObservedShaking | null;
    loading: boolean;
    error: string | null;
  }>({ data: null, loading: false, error: null });

  useEffect(() => {
    if (!id) {
      setState({ data: null, loading: false, error: null });
      return;
    }
    const hit = cache.get(id);
    if (hit) {
      setState({ data: hit, loading: false, error: null });
      return;
    }
    const controller = new AbortController();
    setState({ data: null, loading: true, error: null });
    fetchObserved(id, controller.signal)
      .then((data) => {
        cache.set(id, data);
        if (!controller.signal.aborted) setState({ data, loading: false, error: null });
      })
      .catch((err) => {
        if (!controller.signal.aborted)
          setState({ data: null, loading: false, error: err.message });
      });
    return () => controller.abort();
  }, [id]);

  return state;
}
