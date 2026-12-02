import { useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import type {
  CheckpointTemplate,
  QcBenchmark,
  QueueUnit,
  ReleaseRow,
  ReturnRow,
  StaffMember,
  TransferRow,
} from '../qcTypes';

export const QC_QUERY_KEYS = {
  transfers: ['qc-transfers'] as const,
  queue: ['qc-queue'] as const,
  releases: ['qc-releases'] as const,
  returns: ['qc-returns'] as const,
  whStaff: ['qc-wh-staff'] as const,
  benchmark: ['qc-benchmark'] as const,
  checkpoints: ['qc-checkpoints'] as const,
};

export function useQcTransfers(enabled: boolean) {
  return useQuery<TransferRow[]>({
    queryKey: QC_QUERY_KEYS.transfers,
    queryFn: () => api<TransferRow[]>('/qc/transfers'),
    enabled,
    refetchInterval: 30_000,
  });
}

export function useQcQueue(enabled: boolean) {
  return useQuery<QueueUnit[]>({
    queryKey: QC_QUERY_KEYS.queue,
    queryFn: () => api<QueueUnit[]>('/qc/queue'),
    enabled,
    refetchInterval: 30_000,
  });
}

export function useQcReleases(enabled: boolean) {
  return useQuery<ReleaseRow[]>({
    queryKey: QC_QUERY_KEYS.releases,
    queryFn: () => api<ReleaseRow[]>('/qc/releases'),
    enabled,
    staleTime: 20_000,
  });
}

export function useQcReturns(enabled: boolean) {
  return useQuery<ReturnRow[]>({
    queryKey: QC_QUERY_KEYS.returns,
    queryFn: () => api<ReturnRow[]>('/qc/returns'),
    enabled,
    staleTime: 20_000,
  });
}

export function useWarehouseStaff(enabled: boolean) {
  return useQuery<StaffMember[]>({
    queryKey: QC_QUERY_KEYS.whStaff,
    queryFn: () => api<StaffMember[]>('/workflow/staff?permission=warehouse.handover'),
    enabled,
    staleTime: 5 * 60_000,
  });
}

export function useQcBenchmark(enabled: boolean) {
  return useQuery<QcBenchmark>({
    queryKey: QC_QUERY_KEYS.benchmark,
    queryFn: () => api<QcBenchmark>('/qc/my-benchmark'),
    enabled,
    staleTime: 30_000,
  });
}

export function useQcCheckpoints(enabled: boolean) {
  return useQuery<CheckpointTemplate[]>({
    queryKey: QC_QUERY_KEYS.checkpoints,
    queryFn: () => api<CheckpointTemplate[]>('/qc/checkpoints'),
    enabled,
    staleTime: 5 * 60_000,
  });
}

export function useInvalidateQcWorkflow() {
  const qc = useQueryClient();

  return useCallback(
    async (scope: 'all' | 'handover' | 'inspect' | 'release' | 'eod_return' = 'all') => {
      const targets: Array<readonly string[]> = [];
      if (scope === 'all' || scope === 'handover') {
        targets.push(QC_QUERY_KEYS.transfers, QC_QUERY_KEYS.queue);
      }
      if (scope === 'all' || scope === 'inspect') {
        targets.push(QC_QUERY_KEYS.queue, QC_QUERY_KEYS.benchmark, QC_QUERY_KEYS.releases);
      }
      if (scope === 'all' || scope === 'release') {
        targets.push(QC_QUERY_KEYS.queue, QC_QUERY_KEYS.releases);
      }
      if (scope === 'all' || scope === 'eod_return') {
        targets.push(QC_QUERY_KEYS.queue, QC_QUERY_KEYS.returns);
      }

      const unique = Array.from(new Set(targets));
      await Promise.all(unique.map((queryKey) => qc.invalidateQueries({ queryKey })));
    },
    [qc],
  );
}
