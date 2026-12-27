import { useEffect, useState } from 'react';
import { archiveParams, type ArchiveQuery } from '../lib/archive';
import type { Quake } from '../types';
import { searchArchive } from '../usgs/events';

export interface ArchiveState {
  quakes: Quake[];
  truncated: boolean;
  loading: boolean;
  error: string | null;
}

/** Runs an archive search whenever `query` changes (null = idle). */
export function useArchive(query: ArchiveQuery | null): ArchiveState {
  const [state, setState] = useState<ArchiveState>({
    quakes: [],
    truncated: false,
    loading: false,
    error: null,
  });
  const key = query ? archiveParams(query).toString() : null;

  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    setState((s) => ({ ...s, loading: true, error: null }));
    searchArchive(new URLSearchParams(key), controller.signal)
      .then(({ quakes, truncated }) => {
        if (!controller.signal.aborted)
          setState({ quakes, truncated, loading: false, error: null });
      })
      .catch((err) => {
        if (!controller.signal.aborted)
          setState({ quakes: [], truncated: false, loading: false, error: err.message });
      });
    return () => controller.abort();
  }, [key]);

  return state;
}
