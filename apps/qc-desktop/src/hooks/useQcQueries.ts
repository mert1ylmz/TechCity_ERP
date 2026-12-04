import { useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import type {
  CheckpointTemplate,
  CustomerReturnRow,
  MyPerformance,
  QcConsumableItem,
  QcMaterialRequestRow,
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
  myPerformance: ['qc-my-performance'] as const,
  checkpoints: ['qc-checkpoints'] as const,
  requests: ['qc-requests'] as const,
  consumables: ['qc-consumables'] as const,
  customerReturns: ['qc-customer-returns'] as const,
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

export function useQcCustomerReturns(enabled: boolean) {
  return useQuery<CustomerReturnRow[]>({
    queryKey: QC_QUERY_KEYS.customerReturns,
    queryFn: () => api<CustomerReturnRow[]>('/qc/my-customer-returns'),
    enabled,
    refetchInterval: 60_000,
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

export function useMyPerformance(enabled: boolean, days: number) {
  return useQuery<MyPerformance>({
    queryKey: [...QC_QUERY_KEYS.myPerformance, days],
    queryFn: () => api<MyPerformance>(`/qc/my-performance?days=${days}`),
    enabled,
    staleTime: 30_000,
    refetchInterval: 60_000,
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

export function useQcMyRequests(enabled: boolean) {
  return useQuery<QcMaterialRequestRow[]>({
    queryKey: QC_QUERY_KEYS.requests,
    queryFn: async () => {
      const res = await api<QcMaterialRequestRow[] | { items?: QcMaterialRequestRow[] }>('/qc/requests?scope=me');
      if (Array.isArray(res)) return res;
      return Array.isArray(res?.items) ? res.items : [];
    },
    enabled,
    refetchInterval: 30_000,
  });
}

export function useQcConsumables(enabled: boolean) {
  return useQuery<QcConsumableItem[]>({
    queryKey: QC_QUERY_KEYS.consumables,
    queryFn: async () => {
      const res = await api<QcConsumableItem[] | { items?: QcConsumableItem[] }>('/qc/consumables');
      if (Array.isArray(res)) return res;
      return Array.isArray(res?.items) ? res.items : [];
    },
    enabled,
    staleTime: 60_000,
  });
}

export function useInvalidateQcWorkflow() {
  const qc = useQueryClient();

  return useCallback(
    async (scope: 'all' | 'handover' | 'inspect' | 'release' | 'eod_return' | 'requests' | 'customer_returns' = 'all') => {
      const targets: Array<readonly string[]> = [];
      if (scope === 'all' || scope === 'handover') {
        targets.push(QC_QUERY_KEYS.transfers, QC_QUERY_KEYS.queue);
      }
      if (scope === 'all' || scope === 'inspect') {
        targets.push(QC_QUERY_KEYS.queue, QC_QUERY_KEYS.myPerformance, QC_QUERY_KEYS.releases);
      }
      if (scope === 'all' || scope === 'release') {
        targets.push(QC_QUERY_KEYS.queue, QC_QUERY_KEYS.releases);
      }
      if (scope === 'all' || scope === 'eod_return') {
        targets.push(QC_QUERY_KEYS.queue, QC_QUERY_KEYS.returns);
      }
      if (scope === 'all' || scope === 'customer_returns') {
        targets.push(QC_QUERY_KEYS.customerReturns);
      }
      if (scope === 'all' || scope === 'requests') {
        targets.push(QC_QUERY_KEYS.requests, QC_QUERY_KEYS.consumables);
      }

      const unique = Array.from(new Set(targets));
      await Promise.all(unique.map((queryKey) => qc.invalidateQueries({ queryKey })));
    },
    [qc],
  );
}
