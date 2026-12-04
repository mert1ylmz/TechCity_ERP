import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import {
  Prisma,
  QcResponsibilityType,
  QcReworkReason,
  QcReworkSource,
  QcReworkVerification,
} from '@prisma/client';
import { AuditContext, AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/decorators';
import { buildCategoryPathMap, CategoryRow } from '../catalog/category-path';
import { PrismaService } from '../prisma/prisma.service';
import {
  computeInspectorTimeline,
  DayTimeline,
  DEFAULT_QC_WEEK,
  ItemActiveBreakdown,
  localDayKey,
  localDayStartMs,
  normalizeWeekDef,
  QcShiftCalendar,
  QcShiftVersion,
  QcWeekDef,
} from './qc-worktime';

export type QcThresholdSource = 'CATEGORY_TARGET' | 'CATEGORY_AVG_1_5X' | 'DEFAULT';
export type QcAlertLevel = 'OVERDUE' | 'WARNING' | 'NORMAL';
export type SampleLevel = 'INSUFFICIENT' | 'PRELIMINARY' | 'RELIABLE';

/** Onaylanan minimum örneklem: < 5 yetersiz, 5–19 ön değerlendirme, ≥ 20 güvenilir. */
export const QC_MIN_SAMPLE = 5;
export const QC_RELIABLE_SAMPLE = 20;
/** Bu sürenin altındaki muayeneler "çok kısa — doğrulanmalı" olarak işaretlenir. */
export const QC_TOO_SHORT_SECONDS = 30;
/** Masaüstü kişisel ekranı: anonim "diğer personeller" ortalaması için en az farklı personel (oturum sahibi hariç). */
export const QC_OTHERS_MIN_STAFF = 3;
/** Masaüstü kişisel ekranı: anonim karşılaştırma için diğer personellerin en az ürün sayısı. */
export const QC_OTHERS_MIN_PRODUCTS = 10;
/** Kişisel ekranda izin verilen dönemler (dar tarih aralığıyla dolaylı kimlik tespitini önlemek için sabit). */
export const QC_PERSONAL_PERIODS = [7, 30, 90, 0] as const;
const PERSONAL_TREND_WEEKS = 12;

export type OthersComparisonStatus = 'SUFFICIENT' | 'INSUFFICIENT_STAFF' | 'INSUFFICIENT_PRODUCTS' | 'NO_DATA';

export interface PerformanceQueryParams {
  days?: number;
  categoryId?: string;
  inspectorId?: string;
  defaultThresholdMinutes?: number;
}

export interface DurationStats {
  count: number;
  avgSeconds: number | null;
  medianSeconds: number | null;
  p75Seconds: number | null;
  minSeconds: number | null;
  maxSeconds: number | null;
  sampleLevel: SampleLevel;
}

export function sampleLevel(count: number): SampleLevel {
  if (count < QC_MIN_SAMPLE) return 'INSUFFICIENT';
  if (count < QC_RELIABLE_SAMPLE) return 'PRELIMINARY';
  return 'RELIABLE';
}

/** Doğrusal enterpolasyonlu yüzdelik (PostgreSQL percentile_cont ile aynı). */
function percentile(sorted: number[], p: number): number {
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  return Math.round(sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo));
}

export function calcDurationStats(durations: number[]): DurationStats {
  if (durations.length === 0) {
    return {
      count: 0,
      avgSeconds: null,
      medianSeconds: null,
      p75Seconds: null,
      minSeconds: null,
      maxSeconds: null,
      sampleLevel: 'INSUFFICIENT',
    };
  }
  const sorted = [...durations].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    count: sorted.length,
    avgSeconds: Math.round(sum / sorted.length),
    medianSeconds: percentile(sorted, 0.5),
    p75Seconds: percentile(sorted, 0.75),
    minSeconds: sorted[0],
    maxSeconds: sorted[sorted.length - 1],
    sampleLevel: sampleLevel(sorted.length),
  };
}

function pctDiff(value: number | null, baseline: number | null): number | null {
  if (value === null || baseline === null || baseline <= 0) return null;
  return Math.round(((value - baseline) / baseline) * 1000) / 10;
}

function ratio(num: number, den: number): number | null {
  if (den <= 0) return null;
  return Math.round((num / den) * 1000) / 10;
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

/** ISO haftasının pazartesi gününü (YYYY-MM-DD) döndürür. */
function weekStartKey(dayKey: string): string {
  const d = new Date(`${dayKey}T00:00:00Z`);
  const diff = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - diff);
  return d.toISOString().slice(0, 10);
}

type CatRow = CategoryRow & { qcTargetMinutes: number | null };

interface TargetHistoryRow {
  categoryId: string;
  targetMinutes: number | null;
  effectiveFrom: Date;
  effectiveTo: Date | null;
}

interface CompletedRow {
  inspectionId: string;
  unitId: string;
  erpSerial: string;
  productName: string;
  categoryId: string;
  inspectorId: string;
  startedAt: Date;
  completedAt: Date;
  grade: string | null;
  transferAcceptedAt: Date | null;
  breakdown: ItemActiveBreakdown;
  inCurrentPeriod: boolean;
}

const REWORK_REASON_LABEL: Record<QcReworkReason, string> = {
  CUSTOMER_PREFERENCE: 'Müşteri beğenmedi / vazgeçti',
  NEW_FAULT: 'Sonradan oluşan arıza',
  MISSING_PART: 'Eksik parça / aksesuar',
  WRONG_PRODUCT_INFO: 'Yanlış ürün bilgisi',
  WRONG_GRADE: 'Hatalı kalite derecesi',
  UNREPORTED_DEFECT: 'Belirtilmeyen kusur',
  OTHER: 'Diğer',
};

/** Mesai bitiminden kaç dk önce depo görevlilerine toplama bildirimi gösterilir */
export const EOD_PICKUP_LEAD_MIN = 10;
/** Mesai bittikten sonra, hâlâ elde ürün varsa bildirimin açık kalacağı süre (dk) */
export const EOD_PICKUP_GRACE_MIN = 120;

export interface EodPickupStaff {
  userId: string;
  fullName: string;
  units: Array<{ erpSerial: string; productName: string }>;
}

@Injectable()
export class QcAnalyticsService {
  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
  ) {}

  // ───────────────────────── Gün sonu toplama bildirimi ─────────────────────────

  /**
   * Depo görevlileri için: mesai bitimine EOD_PICKUP_LEAD_MIN dk kala (ve mesai bittikten sonra
   * EOD_PICKUP_GRACE_MIN dk boyunca) KK personelinin elinde kalan ürünleri personel bazında döner.
   * Elde ürün kalmadıkça veya pencere dışında `active: false` döner; böylece bildirim kendiliğinden kapanır.
   */
  async getEodPickupAlert(nowMs = Date.now()) {
    const calendar = new QcShiftCalendar(await this.loadShiftVersions());
    const dayKey = localDayKey(nowMs);
    const day = calendar.day(dayKey);
    const inactive = { active: false as const, dayKey, shiftEnd: null as string | null, minutesLeft: null as number | null, staff: [] as EodPickupStaff[] };
    if (!day) return inactive;
    const shiftEnd = day.shiftEnd;
    if (nowMs < shiftEnd - EOD_PICKUP_LEAD_MIN * 60_000 || nowMs >= shiftEnd + EOD_PICKUP_GRACE_MIN * 60_000) {
      return { ...inactive, shiftEnd: new Date(shiftEnd).toISOString() };
    }

    const units = await this.prisma.unit.findMany({
      where: { status: 'QC_IN_PROGRESS' },
      select: {
        erpSerial: true,
        qcStartedById: true,
        variant: { select: { product: { select: { name: true } } } },
        inspections: {
          where: { completedAt: null, cancelledAt: null, isCorrection: false },
          orderBy: { startedAt: 'desc' },
          take: 1,
          select: { inspectorId: true },
        },
      },
    });

    const byStaff = new Map<string, EodPickupStaff>();
    const holderOf = (u: (typeof units)[number]) => u.inspections[0]?.inspectorId ?? u.qcStartedById ?? null;
    const names = await this.userNames(units.map(holderOf));
    for (const u of units) {
      const holderId = holderOf(u);
      if (!holderId) continue;
      const entry = byStaff.get(holderId) ?? { userId: holderId, fullName: names.get(holderId) ?? 'Bilinmeyen personel', units: [] };
      entry.units.push({ erpSerial: u.erpSerial, productName: u.variant.product.name });
      byStaff.set(holderId, entry);
    }
    const staff = [...byStaff.values()].sort((a, b) => b.units.length - a.units.length || a.fullName.localeCompare(b.fullName, 'tr'));
    return {
      active: staff.length > 0,
      dayKey,
      shiftEnd: new Date(shiftEnd).toISOString(),
      minutesLeft: Math.max(0, Math.ceil((shiftEnd - nowMs) / 60_000)),
      staff,
    };
  }

  // ───────────────────────── Mesai takvimi ─────────────────────────

  private async loadShiftVersions(): Promise<QcShiftVersion[]> {
    const rows = await this.prisma.qcShiftSchedule.findMany({ orderBy: { effectiveFrom: 'asc' } });
    return rows.map((r) => ({ effectiveFrom: r.effectiveFrom, week: r.week as unknown as QcWeekDef }));
  }

  async getShiftSchedule() {
    const rows = await this.prisma.qcShiftSchedule.findMany({ orderBy: { effectiveFrom: 'desc' }, take: 50 });
    const users = await this.userNames(rows.map((r) => r.createdById));
    const now = Date.now();
    const current = rows.find((r) => r.effectiveFrom.getTime() <= now);
    return {
      current: current
        ? { week: current.week, effectiveFrom: current.effectiveFrom, isDefault: false }
        : { week: DEFAULT_QC_WEEK, effectiveFrom: null, isDefault: true },
      upcoming: rows
        .filter((r) => r.effectiveFrom.getTime() > now)
        .map((r) => ({ week: r.week, effectiveFrom: r.effectiveFrom })),
      history: rows.map((r) => ({
        id: r.id,
        effectiveFrom: r.effectiveFrom,
        note: r.note,
        createdAt: r.createdAt,
        createdByName: r.createdById ? (users.get(r.createdById) ?? 'Bilinmeyen') : null,
        week: r.week,
      })),
    };
  }

  async updateShiftSchedule(
    user: AuthUser,
    ctx: AuditContext,
    dto: { week: Record<string, unknown>; effectiveFrom?: string; note?: string },
  ) {
    let week: QcWeekDef;
    try {
      week = normalizeWeekDef(dto.week);
    } catch (e) {
      throw new BadRequestException((e as Error).message);
    }
    const todayKey = localDayKey(Date.now());
    const dayKey = dto.effectiveFrom?.trim() || todayKey;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dayKey)) {
      throw new BadRequestException('Geçerlilik tarihi YYYY-AA-GG biçiminde olmalıdır');
    }
    if (dayKey < todayKey) {
      throw new BadRequestException('Geçmiş tarihli takvim değişikliği yapılamaz (geçmiş raporlar korunur)');
    }
    const created = await this.prisma.qcShiftSchedule.create({
      data: {
        effectiveFrom: new Date(localDayStartMs(dayKey)),
        week: week as unknown as Prisma.InputJsonValue,
        note: dto.note?.trim() || null,
        createdById: user.id,
      },
    });
    await this.audit.log(ctx, 'QC_SHIFT_SCHEDULE_UPDATE', 'QcShiftSchedule', created.id, undefined, {
      effectiveFrom: dayKey,
      week,
    });
    return created;
  }

  // ───────────────────────── Hedef süre ─────────────────────────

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

    const now = new Date();
    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.qcCategoryTargetHistory.updateMany({
        where: { categoryId, effectiveTo: null },
        data: { effectiveTo: now },
      });
      await tx.qcCategoryTargetHistory.create({
        data: {
          categoryId,
          targetMinutes: normalized,
          durationType: 'ACTIVE',
          effectiveFrom: now,
          updatedById: ctx.userId ?? null,
        },
      });
      return tx.category.update({
        where: { id: categoryId },
        data: { qcTargetMinutes: normalized },
        select: { id: true, name: true, qcTargetMinutes: true },
      });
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

  // ───────────────────────── Tekrar işlem ─────────────────────────

  async listReworks(params: { days?: number } = {}) {
    const days = params.days !== undefined && Number.isFinite(params.days) ? Math.max(0, Math.floor(params.days)) : 0;
    const since = days > 0 ? new Date(Date.now() - days * 86_400_000) : undefined;
    const rows = await this.prisma.qcRework.findMany({
      where: since ? { reworkAt: { gte: since } } : {},
      orderBy: { reworkAt: 'desc' },
      take: 500,
      include: {
        unit: {
          select: {
            erpSerial: true,
            qcGrade: true,
            variant: { select: { product: { select: { name: true } } } },
          },
        },
      },
    });
    const inspectionIds = rows.flatMap((r) => [r.inspectionId, r.reworkInspectionId]).filter((x): x is string => !!x);
    const inspections = inspectionIds.length
      ? await this.prisma.qcInspection.findMany({
          where: { id: { in: inspectionIds } },
          select: { id: true, inspectorId: true, grade: true, completedAt: true },
        })
      : [];
    const inspById = new Map(inspections.map((i) => [i.id, i]));
    const names = await this.userNames([
      ...rows.flatMap((r) => [r.responsibleUserId, r.verifiedById, r.createdById]),
      ...inspections.map((i) => i.inspectorId),
    ]);
    const name = (id: string | null | undefined) => (id ? (names.get(id) ?? 'Bilinmeyen Personel') : null);
    return rows.map((r) => {
      const orig = r.inspectionId ? inspById.get(r.inspectionId) : undefined;
      const redo = r.reworkInspectionId ? inspById.get(r.reworkInspectionId) : undefined;
      return {
        id: r.id,
        unitId: r.unitId,
        erpSerial: r.unit.erpSerial,
        productName: r.unit.variant.product.name,
        currentGrade: r.unit.qcGrade,
        source: r.source,
        reason: r.reason,
        reasonLabel: REWORK_REASON_LABEL[r.reason],
        responsibilityType: r.responsibilityType,
        verification: r.verification,
        originalInspectorName: name(orig?.inspectorId ?? r.responsibleUserId),
        originalGrade: orig?.grade ?? null,
        originalCompletedAt: orig?.completedAt ?? null,
        reworkInspectorName: name(redo?.inspectorId),
        reworkGrade: redo?.grade ?? null,
        responsibleUserName: name(r.responsibleUserId),
        verifiedByName: name(r.verifiedById),
        verifiedAt: r.verifiedAt,
        createdByName: name(r.createdById),
        outcome: r.outcome,
        note: r.note,
        reworkAt: r.reworkAt,
      };
    });
  }

  async createManualRework(
    user: AuthUser,
    ctx: AuditContext,
    dto: { erpSerial: string; reason: QcReworkReason; responsibilityType?: QcResponsibilityType; note?: string },
  ) {
    const unit = await this.prisma.unit.findUnique({ where: { erpSerial: dto.erpSerial.trim() }, select: { id: true } });
    if (!unit) throw new NotFoundException(`ERP seri bulunamadı: ${dto.erpSerial}`);
    const created = await createQcRework(this.prisma, {
      unitId: unit.id,
      source: 'MANUAL',
      reason: dto.reason,
      responsibilityType: dto.responsibilityType ?? 'UNDETERMINED',
      note: dto.note?.trim() || null,
      createdById: user.id,
    });
    await this.audit.log(ctx, 'QC_REWORK_CREATED', 'QcRework', created.id, undefined, {
      unitId: unit.id,
      reason: dto.reason,
    });
    return created;
  }

  async updateRework(
    user: AuthUser,
    ctx: AuditContext,
    id: string,
    dto: {
      reason?: QcReworkReason;
      responsibilityType?: QcResponsibilityType;
      verification?: QcReworkVerification;
      outcome?: string;
      note?: string;
    },
  ) {
    const existing = await this.prisma.qcRework.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Tekrar işlem kaydı bulunamadı');
    const responsibility = dto.responsibilityType ?? existing.responsibilityType;
    if (dto.verification === 'VERIFIED' && responsibility === 'STAFF' && !existing.responsibleUserId) {
      throw new BadRequestException('Sorumlu personel belirlenemeyen kayıt personel hatası olarak doğrulanamaz');
    }
    const data: Prisma.QcReworkUpdateInput = {
      ...(dto.reason ? { reason: dto.reason } : {}),
      ...(dto.responsibilityType ? { responsibilityType: dto.responsibilityType } : {}),
      ...(dto.outcome !== undefined ? { outcome: dto.outcome.trim() || null } : {}),
      ...(dto.note !== undefined ? { note: dto.note.trim() || null } : {}),
    };
    if (dto.verification && dto.verification !== existing.verification) {
      data.verification = dto.verification;
      data.verifiedById = dto.verification === 'PENDING' ? null : user.id;
      data.verifiedAt = dto.verification === 'PENDING' ? null : new Date();
    } else if (dto.responsibilityType && dto.responsibilityType !== existing.responsibilityType) {
      // Sorumluluk değişirse önceki doğrulama geçersizleşir
      data.verification = 'PENDING';
      data.verifiedById = null;
      data.verifiedAt = null;
    }
    const updated = await this.prisma.qcRework.update({ where: { id }, data });
    await this.audit.log(
      ctx,
      'QC_REWORK_UPDATED',
      'QcRework',
      id,
      {
        reason: existing.reason,
        responsibilityType: existing.responsibilityType,
        verification: existing.verification,
      },
      {
        reason: updated.reason,
        responsibilityType: updated.responsibilityType,
        verification: updated.verification,
      },
    );
    return updated;
  }

  // ───────────────────────── Performans paneli ─────────────────────────

  async getPerformanceDashboard(params: PerformanceQueryParams = {}, opts: { inspectionLimit?: number } = {}) {
    const now = new Date();
    const nowMs = now.getTime();
    const days =
      params.days !== undefined && Number.isFinite(params.days)
        ? Math.max(0, Math.floor(params.days))
        : 30;
    // "Bugün" (days=1) ve diğer dönemler yerel gün başından itibaren sayılır
    const since = days > 0 ? new Date(localDayStartMs(localDayKey(nowMs)) - (days - 1) * 86_400_000) : undefined;
    const prevSince = since ? new Date(since.getTime() - days * 86_400_000) : undefined;
    const defaultThresholdMinutes =
      params.defaultThresholdMinutes !== undefined && Number.isFinite(params.defaultThresholdMinutes)
        ? Math.max(1, Math.floor(params.defaultThresholdMinutes))
        : 120;

    const [categoryRows, targetHistory, shiftVersions] = await Promise.all([
      this.prisma.category.findMany({
        select: { id: true, name: true, parentId: true, qcTargetMinutes: true },
      }) as Promise<CatRow[]>,
      this.prisma.qcCategoryTargetHistory.findMany({
        orderBy: { effectiveFrom: 'asc' },
      }) as Promise<Array<TargetHistoryRow & { id: string; updatedById: string | null; createdAt: Date }>>,
      this.loadShiftVersions(),
    ]);
    const calendar = new QcShiftCalendar(shiftVersions);

    const catById = new Map(categoryRows.map((c) => [c.id, c]));
    const pathMap = buildCategoryPathMap(categoryRows);
    const catPath = (catId: string | null) =>
      catId && catId !== 'UNCATEGORIZED' ? (pathMap.get(catId) ?? [catById.get(catId)?.name ?? 'Kategori']) : ['Kategorisiz'];

    const historyByCat = new Map<string, TargetHistoryRow[]>();
    for (const h of targetHistory) push(historyByCat, h.categoryId, h);

    /** Kategorinin (yoksa en yakın üst kategorinin) verilen andaki hedefi (dk). */
    const targetAt = (catId: string | null, ms: number): number | null => {
      let cur = catId ? catById.get(catId) : undefined;
      const seen = new Set<string>();
      while (cur && !seen.has(cur.id)) {
        seen.add(cur.id);
        const hist = historyByCat.get(cur.id);
        if (hist) {
          const row = hist.find(
            (h) => h.effectiveFrom.getTime() <= ms && (!h.effectiveTo || h.effectiveTo.getTime() > ms),
          );
          if (row?.targetMinutes != null) return row.targetMinutes;
        } else if (cur.qcTargetMinutes != null) {
          return cur.qcTargetMinutes;
        }
        cur = cur.parentId ? catById.get(cur.parentId) : undefined;
      }
      return null;
    };

    const matchesCategoryFilter = (catId: string | null | undefined): boolean => {
      if (!params.categoryId) return true;
      if (!catId) return false;
      let cur = catById.get(catId);
      const seen = new Set<string>();
      while (cur && !seen.has(cur.id)) {
        if (cur.id === params.categoryId) return true;
        seen.add(cur.id);
        cur = cur.parentId ? catById.get(cur.parentId) : undefined;
      }
      return false;
    };

    // Zaman çizelgesi için tüm (düzeltme hariç) muayeneler: çakışma ve boşta kalma kişi bazlı hesaplanır
    const timelineSince = prevSince ? new Date(prevSince.getTime() - 2 * 86_400_000) : undefined;
    const [timelineRaw, activeRaw, pendingRaw] = await Promise.all([
      this.prisma.qcInspection.findMany({
        where: {
          isCorrection: false,
          // Personel filtresi burada uygulanmaz: kategori referansları tüm personelden hesaplanır
          inspectorId: { not: null },
          ...(timelineSince
            ? { OR: [{ startedAt: { gte: timelineSince } }, { completedAt: null, cancelledAt: null }] }
            : {}),
        },
        include: {
          unit: {
            select: {
              id: true,
              erpSerial: true,
              status: true,
              variant: { select: { product: { select: { name: true, categoryId: true } } } },
              qcTransferItems: {
                where: { transfer: { status: 'ACCEPTED', transferNo: { not: { startsWith: 'IADE-' } } } },
                orderBy: { transfer: { acceptedAt: 'desc' } },
                take: 1,
                select: { transfer: { select: { acceptedAt: true } } },
              },
            },
          },
        },
      }),
      this.prisma.unit.findMany({
        where: { status: 'QC_IN_PROGRESS' },
        include: {
          variant: { include: { product: { select: { id: true, name: true, categoryId: true } } } },
          inspections: {
            where: { completedAt: null, cancelledAt: null, isCorrection: false },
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
      this.prisma.unit.findMany({
        where: { status: 'QC_PENDING' },
        select: {
          id: true,
          variant: { select: { product: { select: { categoryId: true } } } },
          qcTransferItems: {
            where: { transfer: { status: 'ACCEPTED', transferNo: { not: { startsWith: 'IADE-' } } } },
            orderBy: { transfer: { acceptedAt: 'desc' } },
            take: 1,
            select: { transfer: { select: { handedOverToId: true } } },
          },
        },
      }),
    ]);

    const partWaitingUnitIds = new Set<string>();
    if (activeRaw.length > 0) {
      const deficiencies = await this.prisma.unitPartDeficiency.findMany({
        where: { unitId: { in: activeRaw.map((u: any) => u.id) }, status: { in: ['WAITING', 'RESERVED'] } },
        select: { unitId: true },
      });
      for (const d of deficiencies) partWaitingUnitIds.add(d.unitId);
    }

    // Veri kalitesi
    const dataIssues: Array<{
      type: 'OVERNIGHT' | 'TOO_SHORT' | 'INVALID_TIMESTAMPS' | 'ORPHAN_OPEN';
      inspectionId: string;
      erpSerial: string;
      inspectorId: string | null;
      detail: string;
      at: string;
    }> = [];

    // Personel bazında zaman çizelgesi
    const itemsByInspector = new Map<string, Array<{ id: string; start: number; end: number }>>();
    for (const row of timelineRaw as any[]) {
      const start = new Date(row.startedAt).getTime();
      const closedAt = row.completedAt ?? row.cancelledAt;
      let end: number;
      if (closedAt) {
        end = new Date(closedAt).getTime();
      } else if (row.unit?.status === 'QC_IN_PROGRESS') {
        end = nowMs;
      } else {
        dataIssues.push({
          type: 'ORPHAN_OPEN',
          inspectionId: row.id,
          erpSerial: String(row.unit?.erpSerial ?? '').trim(),
          inspectorId: row.inspectorId,
          detail: `Muayene kaydı açık kalmış ama cihaz KK'da değil (durum: ${row.unit?.status ?? '?'})`,
          at: new Date(row.startedAt).toISOString(),
        });
        continue;
      }
      if (!(end > start)) {
        dataIssues.push({
          type: 'INVALID_TIMESTAMPS',
          inspectionId: row.id,
          erpSerial: String(row.unit?.erpSerial ?? '').trim(),
          inspectorId: row.inspectorId,
          detail: 'Bitiş zamanı başlangıçtan önce veya eşit',
          at: new Date(row.startedAt).toISOString(),
        });
        continue;
      }
      push(itemsByInspector, row.inspectorId as string, { id: row.id, start, end });
    }

    const periodDay = (dayKey: string) => !since || dayKey >= localDayKey(since.getTime());
    const breakdownById = new Map<string, ItemActiveBreakdown>();
    const dayTimelines = new Map<string, DayTimeline[]>();
    for (const [inspId, items] of itemsByInspector.entries()) {
      const tl = computeInspectorTimeline(items, calendar, nowMs, periodDay);
      for (const [id, bd] of tl.items.entries()) breakdownById.set(id, bd);
      dayTimelines.set(inspId, tl.days);
    }

    // Tamamlanan muayeneler (mevcut + önceki dönem)
    const completedAllCats: CompletedRow[] = [];
    for (const row of timelineRaw as any[]) {
      if (!row.completedAt || row.cancelledAt) continue;
      const completedAt = new Date(row.completedAt);
      if (prevSince && completedAt < prevSince) continue;
      const bd = breakdownById.get(row.id);
      if (!bd) continue;
      completedAllCats.push({
        inspectionId: row.id,
        unitId: row.unitId,
        erpSerial: String(row.unit?.erpSerial ?? '').trim(),
        productName: row.unit?.variant?.product?.name ?? 'Bilinmeyen Ürün',
        categoryId: row.categoryId ?? row.unit?.variant?.product?.categoryId ?? 'UNCATEGORIZED',
        inspectorId: row.inspectorId,
        startedAt: new Date(row.startedAt),
        completedAt,
        grade: row.grade ?? null,
        transferAcceptedAt: row.unit?.qcTransferItems?.[0]?.transfer?.acceptedAt
          ? new Date(row.unit.qcTransferItems[0].transfer.acceptedAt)
          : null,
        breakdown: bd,
        inCurrentPeriod: !since || completedAt >= since,
      });
    }
    const inCategory = completedAllCats.filter((r) => matchesCategoryFilter(r.categoryId === 'UNCATEGORIZED' ? null : r.categoryId));
    const completed = inCategory.filter((r) => r.inCurrentPeriod);
    const previous = inCategory.filter((r) => !r.inCurrentPeriod);

    for (const r of completed) {
      if (r.breakdown.overnight) {
        dataIssues.push({
          type: 'OVERNIGHT',
          inspectionId: r.inspectionId,
          erpSerial: r.erpSerial,
          inspectorId: r.inspectorId,
          detail: 'Ürün gün sonunda depoya iade edilmeden personelde kaldı; yalnızca mesai içi süre sayıldı',
          at: r.startedAt.toISOString(),
        });
      }
      const wall = (r.completedAt.getTime() - r.startedAt.getTime()) / 1000;
      if (wall < QC_TOO_SHORT_SECONDS) {
        dataIssues.push({
          type: 'TOO_SHORT',
          inspectionId: r.inspectionId,
          erpSerial: r.erpSerial,
          inspectorId: r.inspectorId,
          detail: `Muayene ${Math.round(wall)} sn sürdü — doğrulanmalı`,
          at: r.completedAt.toISOString(),
        });
      }
    }

    // Tekrar işlem kayıtları (dönemde tamamlanan muayenelere bağlı olanlar)
    const [reworkTotal, reworkRows] = await Promise.all([
      this.prisma.qcRework.count(),
      completed.length
        ? this.prisma.qcRework.findMany({
            where: { inspectionId: { in: completed.map((r) => r.inspectionId) } },
            select: {
              id: true,
              inspectionId: true,
              reason: true,
              source: true,
              responsibilityType: true,
              responsibleUserId: true,
              verification: true,
            },
          })
        : Promise.resolve([]),
    ]);
    const reworkDataAvailable = reworkTotal > 0;
    const reworksByInspection = new Map<string, typeof reworkRows>();
    for (const rw of reworkRows) if (rw.inspectionId) push(reworksByInspection, rw.inspectionId, rw);
    const isStaffError = (rw: (typeof reworkRows)[number]) =>
      rw.responsibilityType === 'STAFF' && rw.verification === 'VERIFIED';

    const qualityOf = (rows: CompletedRow[]) => {
      if (!reworkDataAvailable) {
        return {
          available: false,
          completedCount: rows.length,
          reworkCount: null,
          reworkRate: null,
          firstPassRate: null,
          staffErrorCount: null,
          staffErrorRate: null,
          pendingVerificationCount: null,
        };
      }
      let reworked = 0;
      let staffErrors = 0;
      let pending = 0;
      for (const r of rows) {
        const list = reworksByInspection.get(r.inspectionId) ?? [];
        if (list.length > 0) reworked++;
        if (list.some(isStaffError)) staffErrors++;
        pending += list.filter((rw) => rw.verification === 'PENDING').length;
      }
      const reworkRate = ratio(reworked, rows.length);
      return {
        available: true,
        completedCount: rows.length,
        reworkCount: reworked,
        reworkRate,
        firstPassRate: reworkRate === null ? null : Math.round((100 - reworkRate) * 10) / 10,
        staffErrorCount: staffErrors,
        staffErrorRate: ratio(staffErrors, rows.length),
        pendingVerificationCount: pending,
      };
    };

    // Kategori referansları: personel filtresinden bağımsız (tüm personel)
    const catActive = new Map<string, number[]>();
    const catStaffActive = new Map<string, Map<string, number[]>>();
    for (const r of completed) {
      push(catActive, r.categoryId, r.breakdown.activeSeconds);
      if (!catStaffActive.has(r.categoryId)) catStaffActive.set(r.categoryId, new Map());
      push(catStaffActive.get(r.categoryId)!, r.inspectorId, r.breakdown.activeSeconds);
    }
    const catStats = new Map<string, DurationStats>();
    for (const [catId, list] of catActive.entries()) catStats.set(catId, calcDurationStats(list));

    const inspectorFilter = (id: string | null | undefined) => !params.inspectorId || id === params.inspectorId;
    const scoped = completed.filter((r) => inspectorFilter(r.inspectorId));
    const scopedPrev = previous.filter((r) => inspectorFilter(r.inspectorId));

    // Aktif (eldeki) cihazlar
    const catInProgress = new Map<string, number>();
    const catOverdue = new Map<string, number>();
    const staffInProgress = new Map<string, number>();
    const staffOverdue = new Map<string, number>();
    const staffPartWaiting = new Map<string, number>();
    const staffOvernightOpen = new Map<string, number>();
    let overdueCount = 0;
    let warningCount = 0;
    let overnightOpenCount = 0;

    const activeUnits = (activeRaw as any[])
      .filter((unit) => {
        if (!matchesCategoryFilter(unit.variant?.product?.categoryId)) return false;
        const inspId = unit.inspections?.[0]?.inspectorId ?? unit.qcStartedById ?? null;
        return inspectorFilter(inspId);
      })
      .map((unit) => {
        const catId: string | null = unit.variant?.product?.categoryId ?? null;
        const catKey = catId ?? 'UNCATEGORIZED';
        const insp = unit.inspections?.[0];
        const inspId: string | null = insp?.inspectorId ?? unit.qcStartedById ?? null;
        const inspKey = inspId ?? 'UNASSIGNED';
        const startedAt = new Date(insp?.startedAt ?? unit.qcStartedAt ?? unit.updatedAt ?? now);
        const elapsedSeconds = Math.max(0, Math.round((nowMs - startedAt.getTime()) / 1000));
        const bd = insp ? breakdownById.get(insp.id) : undefined;
        const activeSeconds = bd?.activeSeconds ?? elapsedSeconds;
        const overnight = localDayKey(startedAt.getTime()) !== localDayKey(nowMs);
        const partWaiting = partWaitingUnitIds.has(unit.id);

        const effectiveTarget = targetAt(catId, nowMs);
        const st = catStats.get(catKey);
        let thresholdSeconds: number;
        let thresholdSource: QcThresholdSource;
        if (effectiveTarget != null && effectiveTarget > 0) {
          thresholdSeconds = effectiveTarget * 60;
          thresholdSource = 'CATEGORY_TARGET';
        } else if (st && st.count >= 3 && st.avgSeconds) {
          thresholdSeconds = Math.round(st.avgSeconds * 1.5);
          thresholdSource = 'CATEGORY_AVG_1_5X';
        } else {
          thresholdSeconds = defaultThresholdMinutes * 60;
          thresholdSource = 'DEFAULT';
        }
        const r = thresholdSeconds > 0 ? activeSeconds / thresholdSeconds : 0;
        const alertLevel: QcAlertLevel = overnight || r >= 1 ? 'OVERDUE' : r >= 0.8 ? 'WARNING' : 'NORMAL';

        const delayReasons: string[] = [];
        if (overnight) delayReasons.push('Gün sonu iade edilmedi');
        if (partWaiting) delayReasons.push('Parça bekliyor');
        if (r >= 1) delayReasons.push('Hedef süre aşıldı');

        if (alertLevel === 'OVERDUE') overdueCount++;
        else if (alertLevel === 'WARNING') warningCount++;
        if (overnight) {
          overnightOpenCount++;
          staffOvernightOpen.set(inspKey, (staffOvernightOpen.get(inspKey) ?? 0) + 1);
        }
        catInProgress.set(catKey, (catInProgress.get(catKey) ?? 0) + 1);
        staffInProgress.set(inspKey, (staffInProgress.get(inspKey) ?? 0) + 1);
        if (partWaiting) staffPartWaiting.set(inspKey, (staffPartWaiting.get(inspKey) ?? 0) + 1);
        if (alertLevel === 'OVERDUE') {
          catOverdue.set(catKey, (catOverdue.get(catKey) ?? 0) + 1);
          staffOverdue.set(inspKey, (staffOverdue.get(inspKey) ?? 0) + 1);
        }

        return {
          unitId: unit.id,
          erpSerial: String(unit.erpSerial ?? '').trim(),
          productName: unit.variant?.product?.name ?? 'Bilinmeyen Ürün',
          categoryId: catId,
          categoryPath: catPath(catId),
          inspectorId: inspId,
          inspectorName: '',
          startedAt: startedAt.toISOString(),
          transferAcceptedAt: unit.qcTransferItems?.[0]?.transfer?.acceptedAt ?? null,
          elapsedSeconds,
          activeSeconds,
          waitingSeconds: Math.max(0, elapsedSeconds - activeSeconds),
          thresholdSeconds,
          thresholdSource,
          alertLevel,
          overnight,
          partWaiting,
          delayReasons,
          transferNo: unit.qcTransferItems?.[0]?.transfer?.transferNo ?? null,
        };
      })
      .sort((a, b) => Number(b.overnight) - Number(a.overnight) || b.activeSeconds - a.activeSeconds);

    const staffAssignedNotStarted = new Map<string, number>();
    for (const u of pendingRaw as any[]) {
      if (!matchesCategoryFilter(u.variant?.product?.categoryId)) continue;
      const to = u.qcTransferItems?.[0]?.transfer?.handedOverToId;
      if (to && inspectorFilter(to)) staffAssignedNotStarted.set(to, (staffAssignedNotStarted.get(to) ?? 0) + 1);
    }

    // Kullanıcı adları
    const names = await this.userNames([
      ...completedAllCats.map((r) => r.inspectorId),
      ...activeUnits.map((u) => u.inspectorId),
      ...staffAssignedNotStarted.keys(),
      ...itemsByInspector.keys(),
      ...targetHistory.map((h) => h.updatedById),
      params.inspectorId,
    ]);
    const nameOf = (id: string | null | undefined) =>
      !id || id === 'UNASSIGNED' ? 'Atanmamış' : (names.get(id) ?? 'Bilinmeyen Personel');
    for (const u of activeUnits) u.inspectorName = nameOf(u.inspectorId);

    // Boşta kalma özetleri (kişi bazlı, kategori filtresinden bağımsız)
    const idleOf = (dayList: DayTimeline[]) => {
      const sum = (k: keyof DayTimeline) => dayList.reduce((s, d) => s + (d[k] as number), 0);
      const scheduled = sum('scheduledWorkSeconds');
      const idle = sum('idleSeconds');
      const firstDelays = dayList
        .filter((d) => d.shiftStart && d.firstActivityAt)
        .map((d) => Math.max(0, (Date.parse(d.firstActivityAt!) - Date.parse(d.shiftStart!)) / 1000));
      return {
        daysWorked: dayList.length,
        scheduledWorkSeconds: scheduled,
        activeWorkSeconds: sum('activeWorkSeconds'),
        idleSeconds: idle,
        idleRate: ratio(idle, scheduled),
        idleDayStartSeconds: sum('idleDayStartSeconds'),
        idleBetweenSeconds: sum('idleBetweenSeconds'),
        idleDayEndSeconds: sum('idleDayEndSeconds'),
        workedInBreakSeconds: sum('workedInBreakSeconds'),
        overtimeSeconds: sum('overtimeSeconds'),
        avgFirstActivityDelaySeconds: firstDelays.length
          ? Math.round(firstDelays.reduce((s, v) => s + v, 0) / firstDelays.length)
          : null,
      };
    };

    const idleInspectorIds = Array.from(dayTimelines.keys()).filter((id) => inspectorFilter(id));
    const allDays = idleInspectorIds.flatMap((id) => dayTimelines.get(id) ?? []);
    const sumHourly = (dayList: DayTimeline[]) => {
      const out = Array.from({ length: 24 }, (_, hour) => ({ hour, active: 0, idle: 0, breakTime: 0 }));
      for (const d of dayList) {
        for (const h of d.hourly) {
          out[h.hour].active += h.active;
          out[h.hour].idle += h.idle;
          out[h.hour].breakTime += h.breakTime;
        }
      }
      return out;
    };
    const hourly = sumHourly(allDays);
    const hourlyByStaff: Record<string, ReturnType<typeof sumHourly>> = {};
    for (const id of idleInspectorIds) hourlyByStaff[id] = sumHourly(dayTimelines.get(id) ?? []);
    const byStaffDay = idleInspectorIds
      .flatMap((id) =>
        (dayTimelines.get(id) ?? []).map((d) => ({
          inspectorId: id,
          inspectorName: nameOf(id),
          date: d.date,
          shiftStart: d.shiftStart,
          shiftEnd: d.shiftEnd,
          scheduledWorkSeconds: d.scheduledWorkSeconds,
          activeWorkSeconds: d.activeWorkSeconds,
          idleSeconds: d.idleSeconds,
          idleDayStartSeconds: d.idleDayStartSeconds,
          idleBetweenSeconds: d.idleBetweenSeconds,
          idleDayEndSeconds: d.idleDayEndSeconds,
          workedInBreakSeconds: d.workedInBreakSeconds,
          overtimeSeconds: d.overtimeSeconds,
          firstActivityAt: d.firstActivityAt,
          lastActivityAt: d.lastActivityAt,
        })),
      )
      .sort((a, b) => b.date.localeCompare(a.date) || a.inspectorName.localeCompare(b.inspectorName, 'tr'));
    const longestGaps = idleInspectorIds
      .flatMap((id) =>
        (dayTimelines.get(id) ?? []).flatMap((d) =>
          d.idleGaps.map((g) => ({ inspectorId: id, inspectorName: nameOf(id), date: d.date, ...g })),
        ),
      )
      .sort((a, b) => b.idleSeconds - a.idleSeconds)
      .slice(0, 25);

    // Kategori tablosu
    const scopedByCat = new Map<string, CompletedRow[]>();
    for (const r of scoped) push(scopedByCat, r.categoryId, r);
    const relevantCats = new Set<string>([...scopedByCat.keys(), ...catInProgress.keys()]);

    const withinTarget = (rows: CompletedRow[]) => {
      let evaluated = 0;
      let within = 0;
      for (const r of rows) {
        const t = targetAt(r.categoryId === 'UNCATEGORIZED' ? null : r.categoryId, r.completedAt.getTime());
        if (t == null) continue;
        evaluated++;
        if (r.breakdown.activeSeconds <= t * 60) within++;
      }
      return { evaluated, withinTargetPct: ratio(within, evaluated) };
    };

    const categories = Array.from(relevantCats)
      .map((catId) => {
        const rows = scopedByCat.get(catId) ?? [];
        const stats = calcDurationStats(rows.map((r) => r.breakdown.activeSeconds));
        const ref = catStats.get(catId) ?? null;
        const cycles = rows
          .filter((r) => r.transferAcceptedAt)
          .map((r) => Math.max(0, Math.round((r.completedAt.getTime() - r.transferAcceptedAt!.getTime()) / 1000)));
        const catRow = catId !== 'UNCATEGORIZED' ? catById.get(catId) : undefined;
        const staffMap = catStaffActive.get(catId) ?? new Map<string, number[]>();
        const tgt = withinTarget(rows);
        return {
          categoryId: catId,
          categoryName: catRow?.name ?? 'Kategorisiz',
          categoryPath: catPath(catId),
          ...stats,
          avgCycleSeconds: cycles.length ? Math.round(cycles.reduce((s, v) => s + v, 0) / cycles.length) : null,
          targetMinutes: catRow?.qcTargetMinutes ?? null,
          effectiveTargetMinutes: catRow ? targetAt(catId, nowMs) : null,
          targetEvaluatedCount: tgt.evaluated,
          withinTargetPct: tgt.withinTargetPct,
          inProgressCount: catInProgress.get(catId) ?? 0,
          overdueCount: catOverdue.get(catId) ?? 0,
          quality: qualityOf(rows),
          staff: Array.from(staffMap.entries())
            .filter(([id]) => inspectorFilter(id))
            .map(([id, list]) => {
              const s = calcDurationStats(list);
              return {
                inspectorId: id,
                inspectorName: nameOf(id),
                ...s,
                deltaPct: pctDiff(s.avgSeconds, ref?.avgSeconds ?? null),
              };
            })
            .sort((a, b) => b.count - a.count),
        };
      })
      .sort(
        (a, b) => b.overdueCount - a.overdueCount || b.count - a.count || (b.avgSeconds ?? 0) - (a.avgSeconds ?? 0),
      );

    // Personel tablosu
    const scopedByStaff = new Map<string, CompletedRow[]>();
    for (const r of scoped) push(scopedByStaff, r.inspectorId, r);
    const relevantStaff = new Set<string>([
      ...scopedByStaff.keys(),
      ...staffInProgress.keys(),
      ...staffAssignedNotStarted.keys(),
      ...idleInspectorIds.filter((id) => (dayTimelines.get(id) ?? []).length > 0),
    ]);
    const staff = Array.from(relevantStaff)
      .map((inspId) => {
        const rows = scopedByStaff.get(inspId) ?? [];
        const stats = calcDurationStats(rows.map((r) => r.breakdown.activeSeconds));
        const perCat = new Map<string, CompletedRow[]>();
        for (const r of rows) push(perCat, r.categoryId, r);
        let weightedSum = 0;
        let weightedN = 0;
        const byCategory = Array.from(perCat.entries())
          .map(([catId, list]) => {
            const s = calcDurationStats(list.map((r) => r.breakdown.activeSeconds));
            const ref = catStats.get(catId) ?? null;
            const deltaPct = pctDiff(s.avgSeconds, ref?.avgSeconds ?? null);
            if (deltaPct !== null) {
              weightedSum += deltaPct * s.count;
              weightedN += s.count;
            }
            return {
              categoryId: catId,
              categoryPath: catPath(catId),
              ...s,
              categoryAvgSeconds: ref?.avgSeconds ?? null,
              categoryCount: ref?.count ?? 0,
              categorySampleLevel: ref?.sampleLevel ?? 'INSUFFICIENT',
              deltaPct,
              quality: qualityOf(list),
            };
          })
          .sort((a, b) => b.count - a.count);
        const overnightViolations = rows.filter((r) => r.breakdown.overnight).length;
        return {
          inspectorId: inspId,
          inspectorName: nameOf(inspId),
          ...stats,
          categoryCount: perCat.size,
          weightedDeltaPct: weightedN > 0 ? Math.round((weightedSum / weightedN) * 10) / 10 : null,
          quality: qualityOf(rows),
          workload: {
            completed: rows.length,
            inProgress: staffInProgress.get(inspId) ?? 0,
            assignedNotStarted: staffAssignedNotStarted.get(inspId) ?? 0,
            partWaiting: staffPartWaiting.get(inspId) ?? 0,
            overdue: staffOverdue.get(inspId) ?? 0,
            overnightOpen: staffOvernightOpen.get(inspId) ?? 0,
            overnightViolations,
          },
          idle: idleOf(dayTimelines.get(inspId) ?? []),
          byCategory,
        };
      })
      .sort((a, b) => b.workload.overdue - a.workload.overdue || b.count - a.count);

    // Trendler
    const dailyMap = new Map<string, number[]>();
    const weeklyMap = new Map<string, number[]>();
    for (const r of scoped) {
      const dk = localDayKey(r.completedAt.getTime());
      push(dailyMap, dk, r.breakdown.activeSeconds);
      push(weeklyMap, weekStartKey(dk), r.breakdown.activeSeconds);
    }
    const trendRow = (list: number[]) => {
      const s = calcDurationStats(list);
      return { completedCount: s.count, avgActiveSeconds: s.avgSeconds, medianActiveSeconds: s.medianSeconds };
    };

    // Tekrar işlem neden dağılımı (kapsamdaki muayeneler)
    const scopedIds = new Set(scoped.map((r) => r.inspectionId));
    const reasonCounts = new Map<string, number>();
    const responsibilityCounts = new Map<string, number>();
    for (const rw of reworkRows) {
      if (!rw.inspectionId || !scopedIds.has(rw.inspectionId)) continue;
      reasonCounts.set(rw.reason, (reasonCounts.get(rw.reason) ?? 0) + 1);
      const respKey = `${rw.responsibilityType}:${rw.verification}`;
      responsibilityCounts.set(respKey, (responsibilityCounts.get(respKey) ?? 0) + 1);
    }

    const overallStats = calcDurationStats(scoped.map((r) => r.breakdown.activeSeconds));
    const prevStats = calcDurationStats(scopedPrev.map((r) => r.breakdown.activeSeconds));
    const cycleList = scoped
      .filter((r) => r.transferAcceptedAt)
      .map((r) => Math.max(0, Math.round((r.completedAt.getTime() - r.transferAcceptedAt!.getTime()) / 1000)));

    const inspections = [...scoped]
      .sort((a, b) => b.completedAt.getTime() - a.completedAt.getTime())
      .slice(0, opts.inspectionLimit ?? 2000)
      .map((r) => {
        const target = targetAt(r.categoryId === 'UNCATEGORIZED' ? null : r.categoryId, r.completedAt.getTime());
        const wallSeconds = Math.round((r.completedAt.getTime() - r.startedAt.getTime()) / 1000);
        return {
          inspectionId: r.inspectionId,
          unitId: r.unitId,
          erpSerial: r.erpSerial,
          productName: r.productName,
          categoryId: r.categoryId,
          categoryPath: catPath(r.categoryId),
          inspectorId: r.inspectorId,
          inspectorName: nameOf(r.inspectorId),
          startedAt: r.startedAt.toISOString(),
          completedAt: r.completedAt.toISOString(),
          date: localDayKey(r.completedAt.getTime()),
          activeSeconds: r.breakdown.activeSeconds,
          inShiftSeconds: r.breakdown.inShiftSeconds,
          inBreakSeconds: r.breakdown.inBreakSeconds,
          offShiftSeconds: r.breakdown.offShiftSeconds,
          excludedSeconds: r.breakdown.excludedSeconds,
          wallSeconds,
          cycleSeconds: r.transferAcceptedAt
            ? Math.max(0, Math.round((r.completedAt.getTime() - r.transferAcceptedAt.getTime()) / 1000))
            : null,
          targetMinutes: target,
          overTarget: target != null ? r.breakdown.activeSeconds > target * 60 : null,
          overnight: r.breakdown.overnight,
          tooShort: wallSeconds < QC_TOO_SHORT_SECONDS,
          grade: r.grade,
          reworkCount: (reworksByInspection.get(r.inspectionId) ?? []).length,
          staffError: (reworksByInspection.get(r.inspectionId) ?? []).some(isStaffError),
        };
      });

    // Ekrandaki filtrelerle tutarlı veri kalitesi listesi
    const scopedIssues = dataIssues
      .filter((i) => inspectorFilter(i.inspectorId))
      .filter((i) => i.type === 'ORPHAN_OPEN' || i.type === 'INVALID_TIMESTAMPS' || scopedIds.has(i.inspectionId))
      .map((i) => ({ ...i, inspectorName: nameOf(i.inspectorId) }));

    // Filtre seçenekleri: KK'dan geçmiş / KK'da olan kategoriler
    const qcUsedCategoryIds = new Set<string>();
    for (const r of completedAllCats) if (r.categoryId !== 'UNCATEGORIZED') qcUsedCategoryIds.add(r.categoryId);
    for (const u of activeRaw as any[]) {
      const cid = u.variant?.product?.categoryId;
      if (cid) qcUsedCategoryIds.add(cid);
    }
    if (params.categoryId) qcUsedCategoryIds.add(params.categoryId);
    const inspectorOptions = new Set<string>([
      ...completedAllCats.map((r) => r.inspectorId),
      ...itemsByInspector.keys(),
      ...((activeRaw as any[]).map((u) => u.inspections?.[0]?.inspectorId ?? u.qcStartedById).filter(Boolean) as string[]),
    ]);
    if (params.inspectorId) inspectorOptions.add(params.inspectorId);

    const currentWeek = calendar.weekAt(nowMs);

    return {
      generatedAt: now.toISOString(),
      scope: {
        days,
        since: since?.toISOString() ?? null,
        previousSince: prevSince?.toISOString() ?? null,
        categoryId: params.categoryId ?? null,
        inspectorId: params.inspectorId ?? null,
        minSample: QC_MIN_SAMPLE,
        reliableSample: QC_RELIABLE_SAMPLE,
        tooShortSeconds: QC_TOO_SHORT_SECONDS,
      },
      summary: {
        completedCount: overallStats.count,
        previousCompletedCount: since ? prevStats.count : null,
        active: overallStats,
        previousAvgActiveSeconds: since ? prevStats.avgSeconds : null,
        avgCycleSeconds: cycleList.length ? Math.round(cycleList.reduce((s, v) => s + v, 0) / cycleList.length) : null,
        inProgressCount: activeUnits.length,
        overdueCount,
        warningCount,
        overnightOpenCount,
        defaultThresholdMinutes,
        quality: qualityOf(scoped),
        idle: idleOf(allDays),
      },
      categories,
      staff,
      activeUnits,
      idleAnalysis: { hourly, hourlyByStaff, byStaffDay, longestGaps },
      quality: {
        available: reworkDataAvailable,
        reasons: Array.from(reasonCounts.entries())
          .map(([reason, count]) => ({ reason, label: REWORK_REASON_LABEL[reason as QcReworkReason] ?? reason, count }))
          .sort((a, b) => b.count - a.count),
        responsibility: Array.from(responsibilityCounts.entries()).map(([key, count]) => {
          const [responsibilityType, verification] = key.split(':');
          return { responsibilityType, verification, count };
        }),
      },
      dailyTrend: Array.from(dailyMap.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, list]) => ({ date, ...trendRow(list) })),
      weeklyTrend: Array.from(weeklyMap.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([weekStart, list]) => ({ weekStart, ...trendRow(list) })),
      inspections,
      dataQuality: {
        overnightCount: scopedIssues.filter((i) => i.type === 'OVERNIGHT').length,
        tooShortCount: scopedIssues.filter((i) => i.type === 'TOO_SHORT').length,
        invalidCount: scopedIssues.filter((i) => i.type === 'INVALID_TIMESTAMPS' || i.type === 'ORPHAN_OPEN').length,
        issues: scopedIssues.slice(0, 200),
      },
      targetHistory: [...targetHistory]
        .sort((a, b) => b.effectiveFrom.getTime() - a.effectiveFrom.getTime())
        .slice(0, 50)
        .map((h) => ({
          id: h.id,
          categoryId: h.categoryId,
          categoryPath: catPath(h.categoryId),
          targetMinutes: h.targetMinutes,
          durationType: 'ACTIVE',
          effectiveFrom: h.effectiveFrom,
          effectiveTo: h.effectiveTo,
          updatedByName: h.updatedById ? nameOf(h.updatedById) : null,
        })),
      shift: {
        week: currentWeek,
        isDefault: !shiftVersions.some((v) => v.effectiveFrom.getTime() <= nowMs),
      },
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
        inspectors: Array.from(inspectorOptions)
          .map((id) => ({ id, fullName: nameOf(id) }))
          .sort((a, b) => a.fullName.localeCompare(b.fullName, 'tr')),
      },
    };
  }

  // ───────────────────────── Kişisel performans (KK masaüstü) ─────────────────────────

  /**
   * Oturum açan personelin kişisel metrikleri. Kimlik yalnızca oturumdan alınır.
   * "Diğer personeller" ortalaması oturum sahibini hariç tutar, ürün ağırlıklıdır ve yalnızca
   * en az QC_OTHERS_MIN_STAFF farklı personel + QC_OTHERS_MIN_PRODUCTS ürün varsa döner; isim/bireysel değer dönmez.
   */
  async getMyPerformance(userId: string, rawDays?: number) {
    const days = (QC_PERSONAL_PERIODS as readonly number[]).includes(Number(rawDays)) ? Number(rawDays) : 30;
    const nowMs = Date.now();
    const todayKey = localDayKey(nowMs);
    const trendSinceKey = localDayKey(localDayStartMs(weekStartKey(todayKey)) - (PERSONAL_TREND_WEEKS - 1) * 7 * 86_400_000 + 12 * 3_600_000);
    const fetchDays = days === 0 ? 0 : Math.max(days, PERSONAL_TREND_WEEKS * 7 + 7);
    const dash = await this.getPerformanceDashboard({ days: fetchDays }, { inspectionLimit: Number.MAX_SAFE_INTEGER });

    const periodFromKey = days === 0 ? null : localDayKey(localDayStartMs(todayKey) - (days - 1) * 86_400_000 + 12 * 3_600_000);
    const inPeriod = dash.inspections.filter((r) => !periodFromKey || r.date >= periodFromKey);
    const mine = inPeriod.filter((r) => r.inspectorId === userId);
    const others = inPeriod.filter((r) => r.inspectorId !== userId);

    const myStats = calcDurationStats(mine.map((r) => r.activeSeconds));
    const today = mine.filter((r) => r.date === todayKey);
    const qualityAvailable = dash.quality.available;
    const reworked = mine.filter((r) => r.reworkCount > 0).length;
    const reworkRate = ratio(reworked, mine.length);

    const catMeta = new Map(dash.categories.map((c) => [c.categoryId, c]));
    const myByCat = new Map<string, typeof mine>();
    for (const r of mine) push(myByCat, r.categoryId, r);
    const othersByCat = new Map<string, typeof others>();
    for (const r of others) push(othersByCat, r.categoryId, r);

    const categories = Array.from(myByCat.entries())
      .map(([categoryId, rows]) => {
        const my = calcDurationStats(rows.map((r) => r.activeSeconds));
        const otherRows = othersByCat.get(categoryId) ?? [];
        const otherStaff = new Set(otherRows.map((r) => r.inspectorId)).size;
        let status: OthersComparisonStatus = 'SUFFICIENT';
        if (otherRows.length === 0) status = 'NO_DATA';
        else if (otherStaff < QC_OTHERS_MIN_STAFF) status = 'INSUFFICIENT_STAFF';
        else if (otherRows.length < QC_OTHERS_MIN_PRODUCTS) status = 'INSUFFICIENT_PRODUCTS';
        const othersStats = status === 'SUFFICIENT' ? calcDurationStats(otherRows.map((r) => r.activeSeconds)) : null;
        const meta = catMeta.get(categoryId);
        return {
          categoryId,
          categoryName: meta?.categoryName ?? rows[0].categoryPath[rows[0].categoryPath.length - 1] ?? 'Kategorisiz',
          categoryPath: rows[0].categoryPath,
          myCompletedCount: my.count,
          myAverageActiveSeconds: my.avgSeconds,
          myMedianActiveSeconds: my.medianSeconds,
          mySampleLevel: my.sampleLevel,
          othersAverageActiveSeconds: othersStats?.avgSeconds ?? null,
          othersMedianActiveSeconds: othersStats?.medianSeconds ?? null,
          differencePercent: othersStats ? pctDiff(my.avgSeconds, othersStats.avgSeconds) : null,
          comparisonAvailable: status === 'SUFFICIENT',
          comparisonStatus: status,
          targetMinutes: meta?.effectiveTargetMinutes ?? null,
          withinTargetPct: ratio(
            rows.filter((r) => r.targetMinutes != null && r.activeSeconds <= r.targetMinutes * 60).length,
            rows.filter((r) => r.targetMinutes != null).length,
          ),
        };
      })
      // Tarafsız sıralama: tamamlanan ürün sayısı
      .sort((a, b) => b.myCompletedCount - a.myCompletedCount);

    const weekly = new Map<string, number[]>();
    for (const r of dash.inspections) {
      if (r.inspectorId !== userId || r.date < trendSinceKey) continue;
      push(weekly, weekStartKey(r.date), r.activeSeconds);
    }
    const weeklyTrend: Array<{ weekStart: string; completedCount: number; avgActiveSeconds: number | null }> = [];
    for (let i = PERSONAL_TREND_WEEKS - 1; i >= 0; i--) {
      const wk = localDayKey(localDayStartMs(weekStartKey(todayKey)) - i * 7 * 86_400_000 + 12 * 3_600_000);
      const list = weekly.get(wk) ?? [];
      const st = calcDurationStats(list);
      // Ürün yoksa sıfır çizilmez: ortalama null döner
      weeklyTrend.push({ weekStart: wk, completedCount: st.count, avgActiveSeconds: st.avgSeconds });
    }

    const todayWindows = new QcShiftCalendar(await this.loadShiftVersions()).day(todayKey);
    const myOpen = dash.activeUnits.filter((u) => u.inspectorId === userId);

    return {
      period: { days, from: periodFromKey, to: todayKey },
      today: {
        shiftStart: todayWindows ? new Date(todayWindows.shiftStart).toISOString() : null,
        shiftEnd: todayWindows ? new Date(todayWindows.shiftEnd).toISOString() : null,
        openUnitCount: myOpen.length,
        // Gün sonu iade edilmemiş (önceki günden kalan) kendi ürünleri — hatırlatma için
        overnightUnits: myOpen
          .filter((u) => u.overnight)
          .map((u) => ({ erpSerial: u.erpSerial, productName: u.productName, startedAt: u.startedAt })),
      },
      summary: {
        completedCount: myStats.count,
        averageActiveSeconds: myStats.avgSeconds,
        medianActiveSeconds: myStats.medianSeconds,
        sampleLevel: myStats.sampleLevel,
        todayCompletedCount: today.length,
        todayAverageActiveSeconds: calcDurationStats(today.map((r) => r.activeSeconds)).avgSeconds,
        quality: qualityAvailable
          ? {
              available: true,
              reworkRate,
              firstPassRate: reworkRate === null ? null : Math.round((100 - reworkRate) * 10) / 10,
              verifiedStaffErrorCount: mine.filter((r) => r.staffError).length,
            }
          : { available: false, reworkRate: null, firstPassRate: null, verifiedStaffErrorCount: null },
      },
      categories,
      weeklyTrend,
      rules: {
        minOtherStaff: QC_OTHERS_MIN_STAFF,
        minOtherProducts: QC_OTHERS_MIN_PRODUCTS,
        minSample: QC_MIN_SAMPLE,
        reliableSample: QC_RELIABLE_SAMPLE,
      },
    };
  }

  private async userNames(ids: Array<string | null | undefined>): Promise<Map<string, string>> {
    const unique = Array.from(new Set(ids.filter((x): x is string => !!x)));
    if (unique.length === 0) return new Map();
    const users = await this.prisma.user.findMany({
      where: { id: { in: unique } },
      select: { id: true, fullName: true },
    });
    return new Map(users.map((u) => [u.id, u.fullName]));
  }
}

type ReworkClient = Pick<PrismaService, 'qcRework' | 'qcInspection'>;

/**
 * Tekrar işlem kaydı açar. Orijinal muayene verilmezse cihazın son tamamlanmış (düzeltme olmayan) muayenesi bağlanır;
 * aday sorumlu personel o muayeneyi yapan kişidir (doğrulanana kadar personel hatasına sayılmaz).
 */
export async function createQcRework(
  client: ReworkClient,
  data: {
    unitId: string;
    source: QcReworkSource;
    reason: QcReworkReason;
    responsibilityType?: QcResponsibilityType;
    inspectionId?: string | null;
    reworkInspectionId?: string | null;
    responsibleUserId?: string | null;
    note?: string | null;
    createdById?: string | null;
  },
) {
  let inspectionId = data.inspectionId ?? null;
  let responsibleUserId = data.responsibleUserId ?? null;
  if (!inspectionId) {
    const last = await client.qcInspection.findFirst({
      where: { unitId: data.unitId, isCorrection: false, completedAt: { not: null } },
      orderBy: { completedAt: 'desc' },
      select: { id: true, inspectorId: true },
    });
    inspectionId = last?.id ?? null;
    responsibleUserId = responsibleUserId ?? last?.inspectorId ?? null;
  }
  return client.qcRework.create({
    data: {
      unitId: data.unitId,
      source: data.source,
      reason: data.reason,
      responsibilityType: data.responsibilityType ?? 'UNDETERMINED',
      inspectionId,
      reworkInspectionId: data.reworkInspectionId ?? null,
      responsibleUserId,
      note: data.note ?? null,
      createdById: data.createdById ?? null,
    },
  });
}
