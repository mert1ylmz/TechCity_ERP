import { Injectable, NotFoundException } from '@nestjs/common';
import { AuditContext, AuditService } from '../audit/audit.service';
import { buildCategoryPathMap, CategoryRow } from '../catalog/category-path';
import { PrismaService } from '../prisma/prisma.service';

export type QcThresholdSource = 'CATEGORY_TARGET' | 'CATEGORY_AVG_1_5X' | 'DEFAULT';
export type QcAlertLevel = 'OVERDUE' | 'WARNING' | 'NORMAL';

export interface PerformanceQueryParams {
  days?: number;
  categoryId?: string;
  inspectorId?: string;
  defaultThresholdMinutes?: number;
}

export interface CategoryPerformanceRow {
  categoryId: string;
  categoryName: string;
  categoryPath: string[];
  completedCount: number;
  avgDurationSeconds: number;
  medianDurationSeconds: number;
  minDurationSeconds: number;
  maxDurationSeconds: number;
  avgQcExitSeconds: number | null;
  targetMinutes: number | null;
  effectiveTargetMinutes: number | null;
  inProgressCount: number;
  overdueCount: number;
}

export interface ActiveQcUnitRow {
  unitId: string;
  erpSerial: string;
  productName: string;
  categoryId: string | null;
  categoryPath: string[];
  inspectorId: string | null;
  inspectorName: string;
  startedAt: string;
  elapsedSeconds: number;
  thresholdSeconds: number;
  thresholdSource: QcThresholdSource;
  alertLevel: QcAlertLevel;
  transferNo: string | null;
}

export interface StaffCategoryBreakdownRow {
  categoryId: string;
  categoryPath: string[];
  completedCount: number;
  avgDurationSeconds: number;
  categoryAvgDurationSeconds: number;
  deltaPct: number;
}

export interface StaffPerformanceRow {
  inspectorId: string;
  inspectorName: string;
  completedCount: number;
  avgDurationSeconds: number;
  medianDurationSeconds: number;
  minDurationSeconds: number;
  maxDurationSeconds: number;
  inProgressCount: number;
  overdueCount: number;
  vsOverallPct: number;
  byCategory: StaffCategoryBreakdownRow[];
}

interface DurationStats {
  count: number;
  avgDurationSeconds: number;
  medianDurationSeconds: number;
  minDurationSeconds: number;
  maxDurationSeconds: number;
}

function calcDurationStats(durations: number[]): DurationStats {
  if (durations.length === 0) {
    return {
      count: 0,
      avgDurationSeconds: 0,
      medianDurationSeconds: 0,
      minDurationSeconds: 0,
      maxDurationSeconds: 0,
    };
  }
  const sorted = [...durations].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  const mid = Math.floor(sorted.length / 2);
  const median =
    sorted.length % 2 === 1
      ? sorted[mid]
      : Math.round((sorted[mid - 1] + sorted[mid]) / 2);

  return {
    count: sorted.length,
    avgDurationSeconds: Math.round(sum / sorted.length),
    medianDurationSeconds: median,
    minDurationSeconds: sorted[0],
    maxDurationSeconds: sorted[sorted.length - 1],
  };
}

function roundPctDiff(value: number, baseline: number): number {
  if (!baseline || baseline <= 0) return 0;
  return Math.round(((value - baseline) / baseline) * 1000) / 10;
}

@Injectable()
export class QcAnalyticsService {
  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
  ) {}

  async getPerformanceDashboard(params: PerformanceQueryParams = {}) {
    const now = new Date();
    const days =
      params.days !== undefined && Number.isFinite(params.days)
        ? Math.max(0, Math.floor(params.days))
        : 30;
    const since = days > 0 ? new Date(now.getTime() - days * 86_400_000) : undefined;
    const defaultThresholdMinutes =
      params.defaultThresholdMinutes !== undefined && Number.isFinite(params.defaultThresholdMinutes)
        ? Math.max(1, Math.floor(params.defaultThresholdMinutes))
        : 120;

    const categoryRows = (await this.prisma.category.findMany({
      select: { id: true, name: true, parentId: true, qcTargetMinutes: true },
    })) as Array<CategoryRow & { qcTargetMinutes: number | null }>;

    const catById = new Map(categoryRows.map((c) => [c.id, c]));
    const pathMap = buildCategoryPathMap(categoryRows);

    // Her kategori için kendi veya en yakın üst kategorinin hedef KK süresini bul (döngü korumalı)
    const effectiveTargetMap = new Map<string, number | null>();
    for (const row of categoryRows) {
      let target: number | null = null;
      let cur: (CategoryRow & { qcTargetMinutes: number | null }) | undefined = row;
      const seen = new Set<string>();
      while (cur && !seen.has(cur.id)) {
        seen.add(cur.id);
        if (cur.qcTargetMinutes != null) {
          target = cur.qcTargetMinutes;
          break;
        }
        cur = cur.parentId ? catById.get(cur.parentId) : undefined;
      }
      effectiveTargetMap.set(row.id, target);
    }

    const matchesCategoryFilter = (catId: string | null | undefined): boolean => {
      if (!params.categoryId) return true;
      if (!catId) return false;
      let cur: (CategoryRow & { qcTargetMinutes: number | null }) | undefined = catById.get(catId);
      const seen = new Set<string>();
      while (cur && !seen.has(cur.id)) {
        if (cur.id === params.categoryId) return true;
        seen.add(cur.id);
        cur = cur.parentId ? catById.get(cur.parentId) : undefined;
      }
      return false;
    };

    const [completedRaw, activeRaw] = await Promise.all([
      this.prisma.qcInspection.findMany({
        where: {
          isCorrection: false,
          completedAt: {
            not: null,
            ...(since ? { gte: since } : {}),
          },
          ...(params.inspectorId ? { inspectorId: params.inspectorId } : {}),
        },
        include: {
          unit: {
            include: {
              variant: {
                include: {
                  product: { select: { id: true, name: true, categoryId: true } },
                },
              },
              qcTransferItems: {
                orderBy: { transfer: { createdAt: 'desc' } },
                take: 1,
                include: { transfer: { select: { acceptedAt: true } } },
              },
            },
          },
        },
      }),
      this.prisma.unit.findMany({
        where: { status: 'QC_IN_PROGRESS' },
        include: {
          variant: {
            include: {
              product: { select: { id: true, name: true, categoryId: true } },
            },
          },
          inspections: {
            where: { completedAt: null, isCorrection: false },
            orderBy: { startedAt: 'desc' },
            take: 1,
          },
          qcTransferItems: {
            orderBy: { transfer: { createdAt: 'desc' } },
            take: 1,
            include: { transfer: { select: { acceptedAt: true, transferNo: true } } },
          },
        },
      }),
    ]);

    const completedRows = completedRaw.filter((row: any) =>
      matchesCategoryFilter(row.unit?.variant?.product?.categoryId),
    );

    const activeRows = activeRaw.filter((unit: any) => {
      const catId = unit.variant?.product?.categoryId;
      if (!matchesCategoryFilter(catId)) return false;
      const inspId = unit.inspections?.[0]?.inspectorId ?? unit.qcStartedById ?? null;
      if (params.inspectorId && inspId !== params.inspectorId) return false;
      return true;
    });

    // Yalnızca daha önce KK'dan geçmiş veya şu an KK sürecinde bulunan ürünlerin kategorilerini filtrede göster
    const qcUsedCategoryIds = new Set<string>();
    for (const row of completedRaw as any[]) {
      const cid = row.unit?.variant?.product?.categoryId;
      if (cid) qcUsedCategoryIds.add(cid);
    }
    for (const unit of activeRaw as any[]) {
      const cid = unit.variant?.product?.categoryId;
      if (cid) qcUsedCategoryIds.add(cid);
    }
    if (params.categoryId) {
      qcUsedCategoryIds.add(params.categoryId);
    }

    // İlgili kullanıcı adlarını tek sorguda getir
    const userIds = new Set<string>();
    for (const row of completedRows as any[]) {
      if (row.inspectorId) userIds.add(row.inspectorId);
    }
    for (const unit of activeRows as any[]) {
      const inspId = unit.inspections?.[0]?.inspectorId ?? unit.qcStartedById;
      if (inspId) userIds.add(inspId);
    }
    if (params.inspectorId) userIds.add(params.inspectorId);

    const users = userIds.size
      ? await this.prisma.user.findMany({
          where: { id: { in: Array.from(userIds) } },
          select: { id: true, fullName: true },
        })
      : [];
    const userNameById = new Map(users.map((u) => [u.id, u.fullName]));

    // Tamamlanan kayıtları normalize et ve kategori/personel gruplarını hazırla
    const allDurations: number[] = [];
    const catDurationsMap = new Map<string, number[]>();
    const catExitDurationsMap = new Map<string, number[]>();
    const staffDurationsMap = new Map<string, number[]>();
    const staffCatDurationsMap = new Map<string, Map<string, number[]>>();

    const dailyDurationsMap = new Map<string, number[]>();
    for (const row of completedRows as any[]) {
      const completedAt = row.completedAt ? new Date(row.completedAt) : null;
      const startedAt = row.startedAt ? new Date(row.startedAt) : null;
      if (!completedAt || !startedAt) continue;

      const durationSeconds =
        row.durationSeconds !== null && row.durationSeconds !== undefined
          ? Math.max(0, Number(row.durationSeconds))
          : Math.max(0, Math.round((completedAt.getTime() - startedAt.getTime()) / 1000));

      allDurations.push(durationSeconds);
      const dayKey = completedAt.toISOString().slice(0, 10);
      if (!dailyDurationsMap.has(dayKey)) dailyDurationsMap.set(dayKey, []);
      dailyDurationsMap.get(dayKey)!.push(durationSeconds);

      const catId: string = row.unit?.variant?.product?.categoryId ?? 'UNCATEGORIZED';
      if (!catDurationsMap.has(catId)) catDurationsMap.set(catId, []);
      catDurationsMap.get(catId)!.push(durationSeconds);

      const transferAcceptedAtRaw = row.unit?.qcTransferItems?.[0]?.transfer?.acceptedAt ?? null;
      if (transferAcceptedAtRaw) {
        const acceptedAt = new Date(transferAcceptedAtRaw);
        const exitSec = Math.max(0, Math.round((completedAt.getTime() - acceptedAt.getTime()) / 1000));
        if (!catExitDurationsMap.has(catId)) catExitDurationsMap.set(catId, []);
        catExitDurationsMap.get(catId)!.push(exitSec);
      }

      const inspId: string = row.inspectorId ?? 'UNASSIGNED';
      if (!staffDurationsMap.has(inspId)) staffDurationsMap.set(inspId, []);
      staffDurationsMap.get(inspId)!.push(durationSeconds);

      if (!staffCatDurationsMap.has(inspId)) staffCatDurationsMap.set(inspId, new Map());
      const perCat = staffCatDurationsMap.get(inspId)!;
      if (!perCat.has(catId)) perCat.set(catId, []);
      perCat.get(catId)!.push(durationSeconds);
    }

    // Kategori bazlı ortalama map'i (SLA fallback için)
    const catStatsMap = new Map<string, DurationStats>();
    for (const [catId, list] of catDurationsMap.entries()) {
      catStatsMap.set(catId, calcDurationStats(list));
    }

    // Aktif eldeki cihazları ve eşik / gecikme durumlarını hesapla
    const catInProgressCount = new Map<string, number>();
    const catOverdueCount = new Map<string, number>();
    const staffInProgressCount = new Map<string, number>();
    const staffOverdueCount = new Map<string, number>();

    let overdueCount = 0;
    let warningCount = 0;

    const activeUnits: ActiveQcUnitRow[] = (activeRows as any[]).map((unit) => {
      const catId: string | null = unit.variant?.product?.categoryId ?? null;
      const catKey = catId ?? 'UNCATEGORIZED';
      const inspId: string | null = unit.inspections?.[0]?.inspectorId ?? unit.qcStartedById ?? null;
      const inspKey = inspId ?? 'UNASSIGNED';
      const startedRaw = unit.inspections?.[0]?.startedAt ?? unit.qcStartedAt ?? unit.updatedAt ?? now;
      const startedAt = new Date(startedRaw);
      const elapsedSeconds = Math.max(0, Math.round((now.getTime() - startedAt.getTime()) / 1000));

      const effectiveTarget = catId ? (effectiveTargetMap.get(catId) ?? null) : null;
      const catStats = catStatsMap.get(catKey);

      let thresholdSeconds: number;
      let thresholdSource: QcThresholdSource;
      if (effectiveTarget != null && effectiveTarget > 0) {
        thresholdSeconds = effectiveTarget * 60;
        thresholdSource = 'CATEGORY_TARGET';
      } else if (catStats && catStats.count >= 3 && catStats.avgDurationSeconds > 0) {
        thresholdSeconds = Math.round(catStats.avgDurationSeconds * 1.5);
        thresholdSource = 'CATEGORY_AVG_1_5X';
      } else {
        thresholdSeconds = defaultThresholdMinutes * 60;
        thresholdSource = 'DEFAULT';
      }

      const ratio = thresholdSeconds > 0 ? elapsedSeconds / thresholdSeconds : 0;
      const alertLevel: QcAlertLevel =
        ratio >= 1 ? 'OVERDUE' : ratio >= 0.8 ? 'WARNING' : 'NORMAL';

      if (alertLevel === 'OVERDUE') overdueCount++;
      else if (alertLevel === 'WARNING') warningCount++;

      catInProgressCount.set(catKey, (catInProgressCount.get(catKey) ?? 0) + 1);
      staffInProgressCount.set(inspKey, (staffInProgressCount.get(inspKey) ?? 0) + 1);
      if (alertLevel === 'OVERDUE') {
        catOverdueCount.set(catKey, (catOverdueCount.get(catKey) ?? 0) + 1);
        staffOverdueCount.set(inspKey, (staffOverdueCount.get(inspKey) ?? 0) + 1);
      }

      return {
        unitId: unit.id,
        erpSerial: String(unit.erpSerial ?? '').trim(),
        productName: unit.variant?.product?.name ?? 'Bilinmeyen Ürün',
        categoryId: catId,
        categoryPath: catId ? (pathMap.get(catId) ?? []) : ['Kategorisiz'],
        inspectorId: inspId,
        inspectorName: inspId ? (userNameById.get(inspId) ?? 'Bilinmeyen Personel') : 'Atanmamış',
        startedAt: startedAt.toISOString(),
        elapsedSeconds,
        thresholdSeconds,
        thresholdSource,
        alertLevel,
        transferNo: unit.qcTransferItems?.[0]?.transfer?.transferNo ?? null,
      };
    });

    activeUnits.sort((a, b) => b.elapsedSeconds - a.elapsedSeconds);

    // Kategori tablosunu üret (tamamlanmış veya aktif cihazı olan tüm kategoriler)
    const relevantCategoryIds = new Set<string>([
      ...catDurationsMap.keys(),
      ...catInProgressCount.keys(),
    ]);

    const categories: CategoryPerformanceRow[] = Array.from(relevantCategoryIds)
      .map((catId) => {
        const stats = catStatsMap.get(catId) ?? calcDurationStats([]);
        const exitList = catExitDurationsMap.get(catId) ?? [];
        const avgQcExitSeconds =
          exitList.length > 0
            ? Math.round(exitList.reduce((acc, v) => acc + v, 0) / exitList.length)
            : null;
        const catRow = catId !== 'UNCATEGORIZED' ? catById.get(catId) : undefined;
        return {
          categoryId: catId,
          categoryName: catRow?.name ?? 'Kategorisiz',
          categoryPath: catRow ? (pathMap.get(catId) ?? [catRow.name]) : ['Kategorisiz'],
          completedCount: stats.count,
          avgDurationSeconds: stats.avgDurationSeconds,
          medianDurationSeconds: stats.medianDurationSeconds,
          minDurationSeconds: stats.minDurationSeconds,
          maxDurationSeconds: stats.maxDurationSeconds,
          avgQcExitSeconds,
          targetMinutes: catRow?.qcTargetMinutes ?? null,
          effectiveTargetMinutes: catRow ? (effectiveTargetMap.get(catId) ?? null) : null,
          inProgressCount: catInProgressCount.get(catId) ?? 0,
          overdueCount: catOverdueCount.get(catId) ?? 0,
        };
      })
      .sort(
        (a, b) =>
          b.overdueCount - a.overdueCount ||
          b.completedCount - a.completedCount ||
          b.avgDurationSeconds - a.avgDurationSeconds,
      );

    const overallStats = calcDurationStats(allDurations);

    // Personel tablosunu üret
    const relevantInspectorIds = new Set<string>([
      ...staffDurationsMap.keys(),
      ...staffInProgressCount.keys(),
    ]);

    const staff: StaffPerformanceRow[] = Array.from(relevantInspectorIds)
      .map((inspId) => {
        const stats = calcDurationStats(staffDurationsMap.get(inspId) ?? []);
        const perCatMap = staffCatDurationsMap.get(inspId) ?? new Map<string, number[]>();

        const byCategory: StaffCategoryBreakdownRow[] = Array.from(perCatMap.entries())
          .map(([catId, list]) => {
            const st = calcDurationStats(list);
            const catAvg = catStatsMap.get(catId)?.avgDurationSeconds ?? st.avgDurationSeconds;
            const catRow = catId !== 'UNCATEGORIZED' ? catById.get(catId) : undefined;
            return {
              categoryId: catId,
              categoryPath: catRow ? (pathMap.get(catId) ?? [catRow.name]) : ['Kategorisiz'],
              completedCount: st.count,
              avgDurationSeconds: st.avgDurationSeconds,
              categoryAvgDurationSeconds: catAvg,
              deltaPct: roundPctDiff(st.avgDurationSeconds, catAvg),
            };
          })
          .sort((a, b) => b.completedCount - a.completedCount);

        return {
          inspectorId: inspId,
          inspectorName:
            inspId === 'UNASSIGNED'
              ? 'Atanmamış'
              : (userNameById.get(inspId) ?? 'Bilinmeyen Personel'),
          completedCount: stats.count,
          avgDurationSeconds: stats.avgDurationSeconds,
          medianDurationSeconds: stats.medianDurationSeconds,
          minDurationSeconds: stats.minDurationSeconds,
          maxDurationSeconds: stats.maxDurationSeconds,
          inProgressCount: staffInProgressCount.get(inspId) ?? 0,
          overdueCount: staffOverdueCount.get(inspId) ?? 0,
          vsOverallPct: roundPctDiff(stats.avgDurationSeconds, overallStats.avgDurationSeconds),
          byCategory,
        };
      })
      .sort(
        (a, b) =>
          b.overdueCount - a.overdueCount ||
          b.completedCount - a.completedCount ||
          b.avgDurationSeconds - a.avgDurationSeconds,
      );

    return {
      summary: {
        days,
        completedCount: overallStats.count,
        overallAvgDurationSeconds: overallStats.avgDurationSeconds,
        overallMedianDurationSeconds: overallStats.medianDurationSeconds,
        inProgressCount: activeUnits.length,
        overdueCount,
        warningCount,
        defaultThresholdMinutes,
      },
      activeUnits,
      categories,
      staff,
      dailyTrend: Array.from(dailyDurationsMap.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, list]) => ({
          date,
          completedCount: list.length,
          avgDurationSeconds: Math.round(list.reduce((s, v) => s + v, 0) / list.length),
        })),
      filterOptions: {
        categories: categoryRows
          .filter((c) => qcUsedCategoryIds.has(c.id))
          .map((c) => ({
            id: c.id,
            name: c.name,
            path: pathMap.get(c.id) ?? [c.name],
            qcTargetMinutes: c.qcTargetMinutes ?? null,
          }))
          .sort((a, b) => a.path.join(' > ').localeCompare(b.path.join(' > '), 'tr')),
        inspectors: Array.from(userNameById.entries())
          .map(([id, fullName]) => ({ id, fullName }))
          .sort((a, b) => a.fullName.localeCompare(b.fullName, 'tr')),
      },
    };
  }

  async updateCategoryTarget(
    ctx: AuditContext,
    categoryId: string,
    qcTargetMinutes: number | null,
  ) {
    const existing = await this.prisma.category.findUnique({
      where: { id: categoryId },
      select: { id: true, name: true, qcTargetMinutes: true },
    });
    if (!existing) {
      throw new NotFoundException('Kategori bulunamadı');
    }

    const normalized =
      qcTargetMinutes === null || qcTargetMinutes === undefined
        ? null
        : Math.max(1, Math.round(Number(qcTargetMinutes)));

    const updated = await this.prisma.category.update({
      where: { id: categoryId },
      data: { qcTargetMinutes: normalized },
      select: { id: true, name: true, qcTargetMinutes: true },
    });

    await this.audit.log(
      ctx,
      'QC_CATEGORY_TARGET_UPDATE',
      'Category',
      categoryId,
      { qcTargetMinutes: existing.qcTargetMinutes },
      { qcTargetMinutes: updated.qcTargetMinutes },
    );

    return updated;
  }
}
