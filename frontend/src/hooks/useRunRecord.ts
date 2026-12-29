import { queryOptions, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { api } from '@/lib/api';
import { isRunActive } from '@/lib/task-client';
import { observationBackoff, readRunSnapshot, retryObservation, type RunSnapshot } from '@/lib/run-observation';

export function runRecordQuery(cache: QueryClient, workspace: string, id: string, enabled: boolean) {
  const key = ['run-observation', workspace, id];
  return queryOptions({
    queryKey: key, enabled: enabled && !!workspace && !!id,
    queryFn: ({ signal }) => readRunSnapshot(api, workspace, id, cache.getQueryData<RunSnapshot>(key), { signal, drain: true }),
    retry: retryObservation, retryDelay: attempt => observationBackoff(attempt),
    staleTime: 1000,
    // The worker persists events while its window is hidden. Resume from
    // the last accepted cursor, including approvals and terminal events.
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: query => !query.state.data || isRunActive(query.state.data.run) ? 'always' : false,
    refetchInterval: query => {
      if (query.state.error) return false;
      const data = query.state.data;
      if (!data || !isRunActive(data.run)) return false;
      return data.run.status === 'running' || data.run.status === 'queued' ? 1400 : 5000;
    },
  });
}

export function useRunRecord(workspace: string, id: string, enabled: boolean) {
  const cache = useQueryClient();
  return useQuery(runRecordQuery(cache, workspace, id, enabled));
}
