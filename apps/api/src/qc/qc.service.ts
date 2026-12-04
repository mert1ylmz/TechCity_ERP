import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { computeQcGradeLock, gradeLockMessage, isGradeAllowedByLock, QcStepFindings } from '@techcity/shared';
import { normalizeBarcode } from '@techcity/shared';
import { randomBytes } from 'crypto';
import {
  MovementType,
  Prisma,
  QcReleaseDecision,
  QcRequestStatus,
  QcResponsibilityType,
  QcReworkReason,
  ServiceDispatchStatus,
  ServiceTicketStatus,
  UnitStatus,
} from '@prisma/client';
import { AuditContext, AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/decorators';
import { loadCategoryPathMap } from '../catalog/category-path';
import { MarketplaceStockService } from '../marketplace/sync/marketplace-stock.service';
import { PrismaService } from '../prisma/prisma.service';
import { createQcRework } from './qc-analytics.service';
import {
  GEMINI_SCHEMA_RESPONSE_SCHEMA,
  GEMINI_SCHEMA_SYSTEM_PROMPT,
  normalizeGeminiSchemaCells,
  NormalizedSchemaCell,
} from './qc-schema-ai';
import {
  AcceptQcReleaseDto,
  CompleteQcDto,
  CorrectQcDto,
  CreateAuthorizedVendorDto,
  CreateLocationDto,
  CreateQcReleaseDto,
  CreateQcRequestDto,
  CreateQcTransferDto,
  CreateServiceDispatchDto,
  CreateWarehouseDto,
  DeliverServiceDispatchDto,
  HandoverServiceDispatchDto,
  PutawayDto,
  ReassignQcUnitVariantDto,
  RespondQcRequestDto,
  ReturnServiceUnitDto,
  ScanPutawayUnitDto,
  UndoPutawayDto,
  UpdateAuthorizedVendorDto,
  UpdateLocationDto,
  UpdateServiceTicketDto,
} from './dto';
import {
  canCompleteQc,
  canCorrectQc,
  canHandoverToQc,
  canPutaway,
  canReleaseFromQc,
  canScanForQc,
  checkShelfGradeCompatibility,
  computeTransferCounts,
  inferExpectedGradeForLocation,
  statusForPutawayLocation,
  suggestWarehouseCategoryForGrade,
} from './qc-rules';

type Tx = Prisma.TransactionClient;

export const QC_NOTE_MAX_WORDS = 30;

export function countQcWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length;
}

export function validateQcNotes(raw?: string | null): string {
  const clean = (raw ?? '').trim();
  if (!clean) {
    throw new BadRequestException('Kalite kontrol yorumu girilmesi zorunludur.');
  }
  const wc = countQcWords(clean);
  if (wc > QC_NOTE_MAX_WORDS) {
    throw new BadRequestException(
      `Kalite kontrol yorumu en fazla ${QC_NOTE_MAX_WORDS} kelime olabilir (şu an: ${wc} kelime).`,
    );
  }
  return clean;
}

const WARRANTY_REQUIRED_PATTERNS: RegExp[] = [
  /robot\s*s[üu]p[üu]rge/i,
  /roborock|dreame|roomba|viomi|ecovacs|deebot|vacuum[\s-]*mop/i,
  /mutfak|blender|mikser|air[\s-]*fryer|frit[öo]z|tost\s*makine|[çc]ay\s*makine|kettle|su\s*[ıi]s[ıi]t[ıi]c[ıi]|do[ğg]ray[ıi]c[ıi]|rondo|ekmek\s*k[ıi]zartma|waffle|f[ıi]r[ıi]n|mikrodalga|ocak|davlumbaz/i,
  /kahve\s*makine|espresso|t[üu]rk\s*kahvesi|filtre\s*kahve|kaps[üu]l\s*kahve|barista|delonghi|nespresso|tchibo|arzum\s*okka|karaca\s*hat[ıi]r/i,
  /bilgisayar|laptop|notebook|ultrabook|macbook|masa[üu]st[üu]|all[\s-]*in[\s-]*one|mini\s*pc|monit[öo]r|ekran\s*kart[ıi]|anakart|i[şs]lemci|\bimac\b|mac\s*mini|mac\s*studio|chromebook|thinkpad|ideapad|zenbook|vivobook|legion|victus|omen|pavilion|inspiron|latitude|\bxps\b|predator|\bpc\b/i,
];

/** Robot süpürge, mutfak, kahve/espresso makinesi ve PC ürünlerinde garanti numarası zorunlu tutulur. */
export function isWarrantyNumberRequired(productName?: string | null, categoryPath?: string[] | null): boolean {
  const haystack = [productName ?? '', ...(categoryPath ?? [])].join(' ').trim();
  if (!haystack) return false;
  return WARRANTY_REQUIRED_PATTERNS.some((rx) => rx.test(haystack));
}

export function makeDocNo(prefix: string): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  // 8 haneli kriptografik rastgele entropi (4.29 milyar kombinasyon, doğum günü çakışmasını engeller)
  const entropy = randomBytes(4).toString('hex').toUpperCase();
  return `${prefix}-${y}${m}${d}-${entropy}`;
}

@Injectable()
export class QcService {
  private readonly logger = new Logger(QcService.name);

  constructor(
    private prisma: PrismaService,
    private audit: AuditService,
    @Optional() private readonly marketplaceStock?: MarketplaceStockService,
  ) {}

  private async appendInspectionDurationCsv(row: {
    erpSerial: string;
    productName: string;
    brandName: string;
    categoryName: string;
    inspectorName: string;
    startedAt: Date;
    completedAt: Date;
    durationSeconds: number;
    grade: string;
  }) {
    try {
      const fsMod = await import('fs');
      const pathMod = await import('path');
      const reportsDir = pathMod.join(process.cwd(), 'uploads', 'reports');
      fsMod.mkdirSync(reportsDir, { recursive: true });
      const filePath = pathMod.join(reportsDir, 'qc-inspection-durations.csv');
      const needsHeader = !fsMod.existsSync(filePath);

      const csvCell = (val: string | number) => {
        const s = String(val ?? '').replace(/"/g, '""');
        return `"${s}"`;
      };
      const mins = Math.floor(row.durationSeconds / 60);
      const secs = row.durationSeconds % 60;
      const durationFormatted = `${mins}:${String(secs).padStart(2, '0')}`;

      const line = [
        csvCell(row.erpSerial),
        csvCell(row.productName),
        csvCell(row.brandName),
        csvCell(row.categoryName),
        csvCell(row.inspectorName),
        csvCell(row.startedAt.toISOString()),
        csvCell(row.completedAt.toISOString()),
        csvCell(row.durationSeconds),
        csvCell(durationFormatted),
        csvCell(row.grade),
      ].join(',');

      if (needsHeader) {
        const header = [
          'ERP Seri No',
          'Ürün Adı',
          'Ürün Markası',
          'Kategori',
          'Yenileyen Kişi',
          'Yenileme Başlangıç Zamanı',
          'Yenileme Bitiş Zamanı',
          'Yenileme Süresi (sn)',
          'Yenileme Süresi (dk:sn)',
          'Kalite Derecesi',
        ]
          .map(csvCell)
          .join(',');
        fsMod.writeFileSync(filePath, `\uFEFF${header}\n${line}\n`, 'utf8');
      } else {
        fsMod.appendFileSync(filePath, `${line}\n`, 'utf8');
      }
    } catch (err) {
      this.logger.warn(
        `QC muayene süresi CSV dosyasına yazılamadı: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private async notifyMarketplaceStockSync(variantIds: string[], ctx: AuditContext) {
    if (!this.marketplaceStock || variantIds.length === 0) return;
    const uniqueVariantIds = [...new Set(variantIds.filter(Boolean))];
    if (uniqueVariantIds.length === 0) return;

    const eqByVariant = new Map<string, string | null>();
    if (typeof (this.prisma as { variant?: { findMany?: unknown } }).variant?.findMany === 'function') {
      try {
        const variants = await this.prisma.variant.findMany({
          where: { id: { in: uniqueVariantIds } },
          select: { id: true, equivalenceGroupId: true },
        });
        for (const v of variants) {
          eqByVariant.set(v.id, v.equivalenceGroupId ?? null);
        }
      } catch (err) {
        this.logger.warn(
          `Pazaryeri stok bildiriminde varyant bilgisi alınamadı: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    for (const vId of uniqueVariantIds) {
      try {
        await this.marketplaceStock.syncAffectedListings(
          vId,
          eqByVariant.get(vId) ?? null,
          ctx,
        );
      } catch (err) {
        this.logger.warn(
          `Pazaryeri stok tetiklemesi başarısız (${vId}): ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  private async resolveUserNames(ids: (string | null | undefined)[]): Promise<Map<string, string>> {
    const unique = [...new Set(ids.filter((x): x is string => Boolean(x)))];
    if (unique.length === 0) return new Map();
    const users = await this.prisma.user.findMany({
      where: { id: { in: unique } },
      select: { id: true, fullName: true },
    });
    return new Map(users.map((u) => [u.id, u.fullName]));
  }

  private person(names: Map<string, string>, id: string | null | undefined) {
    return id ? { id, name: names.get(id) ?? 'Bilinmeyen Personel' } : null;
  }

  async buildHandoverChain(
    unit: any,
    currentActor?: { id: string; fullName: string },
    _prismaClient?: Tx,
  ) {
    if (!unit) {
      return {
        handoverChain: [],
        inspectorName: currentActor?.fullName ?? null,
        inspectionsWithNames: [],
      };
    }

    const transfer = unit.qcTransferItems?.[0]?.transfer ?? null;
    const release = unit.qcReleaseItems?.[0]?.release ?? null;
    const releaseItem = unit.qcReleaseItems?.[0] ?? null;
    const inspections = unit.inspections ?? [];
    const latestInspection = inspections[0] ?? null;

    const idsToResolve = [
      transfer?.handedOverById,
      transfer?.handedOverToId,
      transfer?.acceptedById,
      unit.qcStartedById,
      unit.qcCompletedById,
      latestInspection?.inspectorId,
      release?.releasedById,
      release?.receivedById,
      release?.acceptedById,
      currentActor?.id,
      ...inspections.map((i: any) => i.inspectorId),
    ];

    const names = await this.resolveUserNames(idsToResolve);
    if (currentActor) {
      names.set(currentActor.id, currentActor.fullName);
    }

    const handedOverByName = transfer?.handedOverById ? names.get(transfer.handedOverById) ?? 'Bilinmeyen Personel' : null;
    const qcEntryAcceptedByName = transfer?.acceptedById
      ? names.get(transfer.acceptedById) ?? 'Bilinmeyen Personel'
      : transfer?.handedOverToId
        ? names.get(transfer.handedOverToId) ?? 'Bilinmeyen Personel'
        : null;

    const inspectorId = latestInspection?.inspectorId ?? unit.qcCompletedById ?? unit.qcStartedById ?? currentActor?.id ?? null;
    const inspectorName = inspectorId ? names.get(inspectorId) ?? 'Bilinmeyen Personel' : null;

    const releasedByName = release?.releasedById ? names.get(release.releasedById) ?? 'Bilinmeyen Personel' : null;
    const depotAcceptedByName = release?.acceptedById
      ? names.get(release.acceptedById) ?? 'Bilinmeyen Personel'
      : release?.receivedById
        ? names.get(release.receivedById) ?? 'Bilinmeyen Personel'
        : null;

    const handoverChain = [
      {
        step: 1,
        key: 'DEPOT_HANDOVER',
        title: '1. Depodan KK\'ya Teslim (Giriş Sevk)',
        roleLabel: 'Depo Sorumlusu (Teslim Eden)',
        personId: transfer?.handedOverById ?? null,
        personName: handedOverByName,
        date: transfer?.handedOverAt ?? null,
        docNo: transfer?.transferNo ?? null,
        status: transfer ? 'COMPLETED' : 'PENDING',
        note: transfer?.note ?? null,
      },
      {
        step: 2,
        key: 'QC_ACCEPT',
        title: '2. KK Giriş Kabulü (Depodan Teslim Alma)',
        roleLabel: 'KK Sorumlusu (Teslim Alan)',
        personId: transfer?.acceptedById ?? transfer?.handedOverToId ?? null,
        personName: qcEntryAcceptedByName,
        date: transfer?.acceptedAt ?? null,
        status: transfer?.status === 'ACCEPTED' ? 'COMPLETED' : transfer ? 'WAITING' : 'PENDING',
        note: null,
      },
      {
        step: 3,
        key: 'QC_INSPECTION',
        title: '3. Kalite Kontrol Muayenesi',
        roleLabel: 'KK Muayene Personeli',
        personId: inspectorId,
        personName: inspectorName,
        date: unit.qcCompletedAt ?? latestInspection?.completedAt ?? unit.qcStartedAt ?? null,
        startedAt: unit.qcStartedAt ?? latestInspection?.startedAt ?? null,
        completedAt: unit.qcCompletedAt ?? latestInspection?.completedAt ?? null,
        grade: unit.qcGrade ?? latestInspection?.grade ?? null,
        notes: unit.qcNotes ?? latestInspection?.notes ?? null,
        conditionTag: latestInspection?.conditionTag ?? unit.conditionTag ?? 'NORMAL',
        isCorrection: latestInspection?.isCorrection ?? false,
        correctionReason: latestInspection?.correctionReason ?? null,
        status: unit.qcCompletedAt
          ? 'COMPLETED'
          : unit.qcStartedAt || unit.status === 'QC_IN_PROGRESS'
            ? 'IN_PROGRESS'
            : 'PENDING',
        note: unit.qcNotes ?? latestInspection?.notes ?? null,
      },
      {
        step: 4,
        key: 'QC_RELEASE',
        title: '4. KK\'dan Depoya Çıkış Teslimi (Çıkış Fişi)',
        roleLabel: 'KK Sorumlusu (Teslim Eden)',
        personId: release?.releasedById ?? null,
        personName: releasedByName,
        date: release?.releasedAt ?? null,
        docNo: release?.releaseNo ?? null,
        decision: releaseItem?.decision ?? null,
        status: release ? 'COMPLETED' : unit.qcCompletedAt ? 'WAITING' : 'PENDING',
        note: release?.note ?? releaseItem?.notes ?? null,
      },
      {
        step: 5,
        key: 'DEPOT_RECEIVE',
        title: '5. Depoda Geri Teslim Alma & Rafa Kabul',
        roleLabel: 'Depo Sorumlusu (Kabul Eden)',
        personId: release?.acceptedById ?? release?.receivedById ?? null,
        personName: depotAcceptedByName,
        date: release?.acceptedAt ?? null,
        decision: releaseItem?.decision ?? null,
        locationCode: unit.location?.code ?? null,
        warehouseName: unit.location?.warehouse?.name ?? null,
        status: release?.status === 'ACCEPTED' ? 'COMPLETED' : release ? 'WAITING' : 'PENDING',
        note: null,
      },
    ];

    const inspectionsWithNames = inspections.map((ins: any) => ({
      ...ins,
      inspectorName: ins.inspectorId ? names.get(ins.inspectorId) ?? 'Bilinmeyen Personel' : 'Sistem',
    }));

    return {
      handoverChain,
      inspectorName,
      inspectionsWithNames,
    };
  }

  private async requireStaffWithAnyPermission(userId: string, permissions: string[], roleLabel: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { roles: { include: { role: true } } },
    });
    if (!user || !user.isActive) {
      throw new BadRequestException(`${roleLabel} olarak seçilen kullanıcı bulunamadı veya pasif`);
    }
    const perms = new Set(user.roles.flatMap((r) => r.role.permissions));
    const allowed = perms.has('user.manage') || permissions.some((p) => perms.has(p));
    if (!allowed) {
      throw new BadRequestException(`${user.fullName} için ${roleLabel} yetkisi tanımlı değil`);
    }
    return user;
  }

  private event(
    tx: Tx,
    e: {
      actorId?: string | null;
      eventType: string;
      unitId?: string | null;
      qcTransferId?: string | null;
      qcReleaseId?: string | null;
      serviceDispatchId?: string | null;
      qcRequestId?: string | null;
      targetUserId?: string | null;
      note?: string | null;
      data?: unknown;
    },
  ) {
    return tx.processEvent.create({
      data: {
        actorId: e.actorId ?? null,
        eventType: e.eventType,
        unitId: e.unitId ?? null,
        qcTransferId: e.qcTransferId ?? null,
        qcReleaseId: e.qcReleaseId ?? null,
        serviceDispatchId: e.serviceDispatchId ?? null,
        qcRequestId: e.qcRequestId ?? null,
        targetUserId: e.targetUserId ?? null,
        note: e.note ?? null,
        data: e.data === undefined ? undefined : (JSON.parse(JSON.stringify(e.data)) as Prisma.InputJsonValue),
      },
    });
  }

  private async userNames(userIds: string[]): Promise<Map<string, string>> {
    const ids = [...new Set(userIds.filter(Boolean))];
    if (ids.length === 0) return new Map();
    const users = await this.prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, fullName: true },
    });
    return new Map(users.map((u) => [u.id, u.fullName]));
  }

  // ── Depolar ve Raf Kodları ──
  async listWarehouses() {
    return this.prisma.warehouse.findMany({
      where: { isActive: true },
      orderBy: { name: 'asc' },
      include: {
        locations: {
          where: { isActive: true },
          orderBy: { code: 'asc' },
          include: {
            _count: {
              select: {
                units: { where: { status: { notIn: ['SOLD', 'SCRAP', 'CANCELLED'] } } },
              },
            },
          },
        },
      },
    });
  }

  async createWarehouse(ctx: AuditContext, dto: CreateWarehouseDto) {
    const code = dto.code.trim().toUpperCase();
    const name = dto.name.trim();
    const dup = await this.prisma.warehouse.findFirst({ where: { OR: [{ code }, { name }] } });
    if (dup) throw new ConflictException(`Depo kodu veya adı zaten kayıtlı: ${code}`);

    const wh = await this.prisma.warehouse.create({
      data: { code, name, category: dto.category?.trim().toUpperCase() || 'SELLABLE' },
    });
    await this.audit.log(ctx, 'CREATE', 'Warehouse', wh.id, undefined, wh);
    return wh;
  }

  async createLocation(ctx: AuditContext, warehouseId: string, dto: CreateLocationDto) {
    const wh = await this.prisma.warehouse.findUnique({ where: { id: warehouseId } });
    if (!wh) throw new NotFoundException('Depo bulunamadı');
    const code = dto.code.trim().toUpperCase();
    const dup = await this.prisma.location.findUnique({
      where: { warehouseId_code: { warehouseId, code } },
    });
    if (dup) throw new ConflictException(`Bu depoda raf/lokasyon kodu zaten var: ${code}`);

    const capacity = dto.capacity && dto.capacity > 0 ? dto.capacity : null;
    const targetGrade = dto.targetGrade?.trim().toUpperCase() || null;

    const loc = await this.prisma.location.create({
      data: { warehouseId, code, type: dto.type, capacity, targetGrade },
    });
    await this.audit.log(ctx, 'CREATE', 'Location', loc.id, undefined, loc);
    return loc;
  }

  async updateLocation(ctx: AuditContext, locationId: string, dto: UpdateLocationDto) {
    const existing = await this.prisma.location.findUnique({ where: { id: locationId } });
    if (!existing) throw new NotFoundException('Raf / lokasyon bulunamadı');

    const data: Prisma.LocationUpdateInput = {};
    if (dto.code !== undefined) {
      const code = dto.code.trim().toUpperCase();
      if (code !== existing.code) {
        const dup = await this.prisma.location.findUnique({
          where: { warehouseId_code: { warehouseId: existing.warehouseId, code } },
        });
        if (dup) throw new ConflictException(`Bu depoda raf/lokasyon kodu zaten var: ${code}`);
        data.code = code;
      }
    }
    if (dto.type !== undefined) {
      data.type = dto.type;
    }
    if (dto.capacity !== undefined) {
      data.capacity = dto.capacity && dto.capacity > 0 ? dto.capacity : null;
    }
    if (dto.targetGrade !== undefined) {
      data.targetGrade = dto.targetGrade?.trim().toUpperCase() || null;
    }

    const updated = await this.prisma.location.update({
      where: { id: locationId },
      data,
    });
    await this.audit.log(ctx, 'UPDATE', 'Location', updated.id, existing, updated);
    return updated;
  }

  // ── 1. Depo Yöneticisi → KK Yöneticisi Teslim Fişi (Giriş) ──
  /**
   * Raftaki (satış / karantina / mal kabul) bir cihazı barkod veya ERP seri no ile bulur.
   * Yeniden KK'ye gönderme listesine eklenmeden önce uygunluğunu doğrular.
   */
  async lookupUnitForHandover(code: string) {
    const clean = (code ?? '').trim();
    if (!clean) throw new BadRequestException('Barkod veya ERP seri numarası girin');

    const units = await this.prisma.unit.findMany({
      where: {
        OR: [{ erpSerial: clean }, { barcodeCode: clean }, { originalBarcodeCode: clean }],
      },
      take: 2,
      include: {
        variant: { include: { product: { select: { name: true } } } },
        location: { select: { code: true } },
      },
    });
    if (units.length === 0) throw new NotFoundException(`${clean} ile eşleşen cihaz bulunamadı`);
    if (units.length > 1) {
      throw new BadRequestException(`${clean} birden fazla cihazla eşleşti. ERP seri numarasını okutun`);
    }

    const unit = units[0];
    if (!canHandoverToQc(unit.status)) {
      throw new BadRequestException(
        `${unit.erpSerial.trim()} KK'ye gönderilemez (Durum: ${unit.status}). Sadece raftaki, karantinadaki veya İç Kabul cihazları gönderilebilir.`,
      );
    }

    const pendingItem = await this.prisma.qcTransferItem.findFirst({
      where: {
        unitId: unit.id,
        transfer: { status: 'PENDING_ACCEPTANCE', transferNo: { not: { startsWith: 'IADE-' } } },
      },
    });
    if (pendingItem) {
      throw new BadRequestException(`${unit.erpSerial.trim()} zaten onay bekleyen bir KK teslim fişinde`);
    }

    return {
      id: unit.id,
      erpSerial: unit.erpSerial.trim(),
      barcodeCode: unit.originalBarcodeCode ?? unit.barcodeCode,
      status: unit.status,
      qcGrade: unit.qcGrade,
      productName: unit.variant.product.name,
      locationCode: unit.location?.code ?? null,
    };
  }

  async listHandoverCandidates() {
    const [units, categoryPaths] = await Promise.all([
      this.prisma.unit.findMany({
        where: {
          status: { in: ['STAGING', 'RETURN_QUARANTINE'] },
          qcTransferItems: {
            none: {
              transfer: {
                status: 'PENDING_ACCEPTANCE',
                transferNo: { not: { startsWith: 'IADE-' } },
              },
            },
          },
        },
        orderBy: { createdAt: 'desc' },
        take: 300,
        include: {
          location: { include: { warehouse: true } },
          variant: {
            include: {
              product: { select: { id: true, name: true, model: true, categoryId: true, imageUrl: true, description: true } },
              barcodes: { orderBy: { isPrimary: 'desc' }, take: 1 },
            },
          },
        },
      }),
      loadCategoryPathMap(this.prisma),
    ]);

    return units.map((u) => ({
      ...u,
      erpSerial: u.erpSerial.trim(),
      categoryPath: categoryPaths.get(u.variant.product.categoryId) ?? [],
    }));
  }

  async listTransfers() {
    const [transfers, categoryPaths] = await Promise.all([
      this.prisma.qcTransfer.findMany({
        where: { transferNo: { not: { startsWith: 'IADE-' } } },
        orderBy: { handedOverAt: 'desc' },
        take: 100,
        include: {
          items: {
            include: {
              unit: {
                include: {
                  variant: {
                    include: {
                      product: {
                  select: {
                    id: true,
                    name: true,
                    categoryId: true,
                    brand: { select: { name: true } },
                  },
                },
                      barcodes: { orderBy: { isPrimary: 'desc' }, take: 1 },
                    },
                  },
                },
              },
              releaseItem: {
                include: {
                  release: true,
                },
              },
            },
          },
        },
      }),
      loadCategoryPathMap(this.prisma),
    ]);

    const userIds = transfers.flatMap((t) => [
      t.handedOverById,
      t.handedOverToId,
      t.acceptedById,
      ...t.items.flatMap((i) => [
        i.unit.qcStartedById,
        i.unit.qcCompletedById,
        i.releaseItem?.release.releasedById,
        i.releaseItem?.release.receivedById,
      ]),
    ]);
    const names = await this.resolveUserNames(userIds);

    return transfers.map((t) => {
      const counts = computeTransferCounts(
        t.items.map((i) => ({
          unitStatus: i.unit.status,
          hasAcceptedRelease: i.releaseItem?.release.status === 'ACCEPTED',
          hasPendingRelease: i.releaseItem?.release.status === 'PENDING_ACCEPTANCE',
        })),
      );

      // Tablo görünümü (fotoğraftaki Google Sheets özeti: Barkod + Grubu + Adet + Teslim Adet + KALAN)
      const groupMap = new Map<
        string,
        {
          barcodeCode: string;
          productId: string;
          productName: string;
          categoryGroup: string;
          totalQty: number;
          releasedQty: number;
          remainingQty: number;
          lastReleasedAt: string | null;
          lastReleasedBy: { id: string; name: string } | null;
          lastReceivedBy: { id: string; name: string } | null;
        }
      >();

      for (const item of t.items) {
        const u = item.unit;
        const bc = u.barcodeCode ?? u.variant.barcodes[0]?.code ?? u.variant.sku;
        const catPath = categoryPaths.get(u.variant.product.categoryId) ?? [];
        const categoryGroup = catPath[0] ?? 'Diğer';
        const key = `${u.variant.product.id}::${bc}`;

        let row = groupMap.get(key);
        if (!row) {
          row = {
            barcodeCode: bc,
            productId: u.variant.product.id,
            productName: u.variant.product.name,
            categoryGroup,
            totalQty: 0,
            releasedQty: 0,
            remainingQty: 0,
            lastReleasedAt: null,
            lastReleasedBy: null,
            lastReceivedBy: null,
          };
          groupMap.set(key, row);
        }
        row.totalQty += 1;
        const rel = item.releaseItem?.release;
        if (rel && rel.status === 'ACCEPTED') {
          row.releasedQty += 1;
          const relAt = (rel.acceptedAt ?? rel.releasedAt).toISOString();
          if (!row.lastReleasedAt || relAt > row.lastReleasedAt) {
            row.lastReleasedAt = relAt;
            row.lastReleasedBy = this.person(names, rel.releasedById);
            row.lastReceivedBy = this.person(names, rel.receivedById);
          }
        }
        row.remainingQty = Math.max(0, row.totalQty - row.releasedQty);
      }

      return {
        id: t.id,
        transferNo: t.transferNo,
        status: t.status,
        handedOverAt: t.handedOverAt,
        acceptedAt: t.acceptedAt,
        note: t.note,
        handedOverBy: this.person(names, t.handedOverById),
        handedOverTo: this.person(names, t.handedOverToId),
        acceptedBy: this.person(names, t.acceptedById),
        counts,
        groupedRows: [...groupMap.values()],
        items: t.items.map((i) => ({
          id: i.id,
          unitId: i.unitId,
          erpSerial: i.unit.erpSerial.trim(),
          barcodeCode: i.unit.barcodeCode ?? i.unit.variant.barcodes[0]?.code ?? i.unit.variant.sku,
          productId: i.unit.variant.product.id,
          productName: i.unit.variant.product.name,
          categoryPath: categoryPaths.get(i.unit.variant.product.categoryId) ?? [],
          unitStatus: i.unit.status,
          qcGrade: i.unit.qcGrade,
          qcNotes: i.unit.qcNotes,
          qcStartedAt: i.unit.qcStartedAt,
          qcStartedBy: this.person(names, i.unit.qcStartedById),
          qcCompletedAt: i.unit.qcCompletedAt,
          qcCompletedBy: this.person(names, i.unit.qcCompletedById),
          release: i.releaseItem
            ? {
              releaseId: i.releaseItem.releaseId,
              releaseNo: i.releaseItem.release.releaseNo,
              status: i.releaseItem.release.status,
              decision: i.releaseItem.decision,
              releasedAt: i.releaseItem.release.releasedAt,
              acceptedAt: i.releaseItem.release.acceptedAt,
              releasedBy: this.person(names, i.releaseItem.release.releasedById),
              receivedBy: this.person(names, i.releaseItem.release.receivedById),
            }
            : null,
        })),
      };
    });
  }

  async createTransfer(user: AuthUser, ctx: AuditContext, dto: CreateQcTransferDto) {
    const unitIds = [...new Set(dto.unitIds)];
    await this.requireStaffWithAnyPermission(dto.handedOverToId, ['qc.manage'], 'KK Yöneticisi');

    return this.prisma.$transaction(async (tx) => {
      const units = await tx.unit.findMany({
        where: { id: { in: unitIds } },
        include: {
          qcTransferItems: {
            where: {
              transfer: {
                status: 'PENDING_ACCEPTANCE',
                transferNo: { not: { startsWith: 'IADE-' } },
              },
            },
          },
        },
      });
      if (units.length !== unitIds.length) {
        throw new NotFoundException('Seçilen cihazlardan biri sistemde bulunamadı');
      }
      for (const u of units) {
        if (!canHandoverToQc(u.status)) {
          throw new BadRequestException(
            `${u.erpSerial.trim()} teslim fişine eklenemez (Durum: ${u.status}). Sadece İç Kabul / Karantina cihazları teslim edilebilir.`,
          );
        }
        if (u.qcTransferItems.length > 0) {
          throw new BadRequestException(`${u.erpSerial.trim()} zaten onay bekleyen bir KK teslim fişinde yer alıyor`);
        }
      }

      const transfer = await tx.qcTransfer.create({
        data: {
          transferNo: makeDocNo('KKG'),
          status: 'PENDING_ACCEPTANCE',
          handedOverById: user.id,
          handedOverToId: dto.handedOverToId,
          note: dto.note?.trim() || null,
          items: {
            create: unitIds.map((unitId) => ({ unitId })),
          },
        },
        include: { items: true },
      });

      await this.event(tx, {
        actorId: user.id,
        targetUserId: dto.handedOverToId,
        eventType: 'QC_TRANSFER_CREATED',
        qcTransferId: transfer.id,
        note: dto.note?.trim() || `${unitIds.length} adet cihaz KK yöneticisine teslim fişi ile gönderildi`,
        data: { transferNo: transfer.transferNo, unitCount: unitIds.length },
      });

      await this.audit.log(
        ctx,
        'QC_TRANSFER_CREATE',
        'QcTransfer',
        transfer.id,
        undefined,
        { transferNo: transfer.transferNo, unitIds, handedOverToId: dto.handedOverToId },
        tx,
      );

      return transfer;
    });
  }

  async acceptTransfer(user: AuthUser, ctx: AuditContext, transferId: string) {
    return this.prisma.$transaction(async (tx) => {
      const transfer = await tx.qcTransfer.findUnique({
        where: { id: transferId },
        include: { items: { include: { unit: true } } },
      });
      if (!transfer) throw new NotFoundException('Teslim fişi bulunamadı');
      if (transfer.transferNo.startsWith('IADE-')) {
        throw new BadRequestException(
          'Gün sonu iade fişleri bu ekrandan değil, Gün Sonu Depoya İade bölümünden onaylanmalıdır.',
        );
      }
      if (transfer.status !== 'PENDING_ACCEPTANCE') {
        throw new BadRequestException(`Bu teslim fişi onay bekleyen durumda değil (${transfer.status})`);
      }

      const now = new Date();
      const updated = await tx.qcTransfer.update({
        where: { id: transferId },
        data: { status: 'ACCEPTED', acceptedAt: now, acceptedById: user.id },
      });

      for (const item of transfer.items) {
        if (!canHandoverToQc(item.unit.status)) {
          throw new BadRequestException(
            `${item.unit.erpSerial.trim()} durumu değişmiş (${item.unit.status}); teslim onaylanamadı`,
          );
        }
        await tx.unit.update({
          where: { id: item.unitId },
          data: { status: 'QC_PENDING' },
        });
        await this.event(tx, {
          actorId: user.id,
          eventType: 'QC_TRANSFER_ACCEPTED',
          unitId: item.unitId,
          qcTransferId: transfer.id,
          note: `KK yöneticisi ${transfer.transferNo} fişini onayladı (QC Bekliyor)`,
        });
      }

      await this.audit.log(
        ctx,
        'QC_TRANSFER_ACCEPT',
        'QcTransfer',
        transfer.id,
        { status: transfer.status },
        { status: 'ACCEPTED', acceptedAt: now, unitCount: transfer.items.length },
        tx,
      );

      return updated;
    });
  }

  async cancelTransfer(user: AuthUser, ctx: AuditContext, transferId: string) {
    return this.prisma.$transaction(async (tx) => {
      const transfer = await tx.qcTransfer.findUnique({ where: { id: transferId } });
      if (!transfer) throw new NotFoundException('Teslim fişi bulunamadı');
      if (transfer.transferNo.startsWith('IADE-')) {
        throw new BadRequestException(
          'Gün sonu iade fişleri bu ekrandan değil, Gün Sonu Depoya İade bölümünden onaylanmalıdır.',
        );
      }
      if (transfer.status !== 'PENDING_ACCEPTANCE') {
        throw new BadRequestException('Yalnızca henüz onaylanmamış teslim fişleri iptal edilebilir');
      }
      const updated = await tx.qcTransfer.update({
        where: { id: transferId },
        data: { status: 'CANCELLED' },
      });
      await this.event(tx, {
        actorId: user.id,
        eventType: 'QC_TRANSFER_CANCELLED',
        qcTransferId: transfer.id,
        note: `${transfer.transferNo} teslim fişi iptal edildi`,
      });
      await this.audit.log(ctx, 'QC_TRANSFER_CANCEL', 'QcTransfer', transfer.id, { status: transfer.status }, { status: 'CANCELLED' }, tx);
      return updated;
    });
  }

  // ── 2. Kalite Kontrol Kuyruğu & Muayene (KK Elemanı + KK Yöneticisi) ──
  async listQcQueue() {
    const [units, categoryPaths] = await Promise.all([
      this.prisma.unit.findMany({
        where: { status: { in: ['QC_PENDING', 'QC_IN_PROGRESS', 'QC_DONE_AWAITING_RELEASE'] } },
        orderBy: [{ isPriorityQc: 'desc' }, { status: 'asc' }, { updatedAt: 'desc' }],
        take: 300,
        include: {
          location: { include: { warehouse: true } },
          variant: {
            include: {
              product: { select: { id: true, name: true, model: true, categoryId: true, brandId: true, imageUrl: true, description: true } },
              barcodes: { orderBy: { isPrimary: 'desc' }, take: 1 },
            },
          },
          qcTransferItems: {
            where: {
              transfer: {
                status: 'ACCEPTED',
                transferNo: { not: { startsWith: 'IADE-' } },
              },
            },
            orderBy: { transfer: { acceptedAt: 'desc' } },
            take: 1,
            include: {
              transfer: {
                select: {
                  id: true,
                  transferNo: true,
                  acceptedAt: true,
                  handedOverAt: true,
                  handedOverById: true,
                  acceptedById: true,
                  handedOverToId: true,
                },
              },
            },
          },
          qcReleaseItems: {
            where: { release: { status: 'PENDING_ACCEPTANCE' } },
            take: 1,
            include: {
              release: {
                select: {
                  id: true,
                  releaseNo: true,
                  releasedAt: true,
                  releasedById: true,
                  receivedById: true,
                },
              },
            },
          },
          inspections: {
            orderBy: { createdAt: 'desc' },
            take: 5,
          },
        },
      }),
      loadCategoryPathMap(this.prisma),
    ]);

    const names = await this.resolveUserNames(
      units.flatMap((u) => [
        u.qcStartedById,
        u.qcCompletedById,
        ...u.inspections.map((i) => i.inspectorId),
        u.qcTransferItems[0]?.transfer?.handedOverById,
        u.qcTransferItems[0]?.transfer?.acceptedById,
        u.qcTransferItems[0]?.transfer?.handedOverToId,
        u.qcReleaseItems[0]?.release?.releasedById,
        u.qcReleaseItems[0]?.release?.receivedById,
      ]),
    );

    return units.map((u) => {
      const tr = u.qcTransferItems[0]?.transfer;
      const rel = u.qcReleaseItems[0]?.release;
      const catPath = categoryPaths.get(u.variant.product.categoryId) ?? [];
      return {
        ...u,
        sourceType: u.status === 'QC_PENDING' && !u.qcGrade ? 'GOODS_RECEIPT_BATCH' : 'QC_RELEASE',
        erpSerial: u.erpSerial.trim(),
        categoryPath: catPath,
        warrantyRequired: isWarrantyNumberRequired(u.variant.product.name, catPath),
        qcStartedBy: this.person(names, u.qcStartedById),
        qcCompletedBy: this.person(names, u.qcCompletedById),
        latestTransfer: tr
          ? {
            ...tr,
            handedOverByName: tr.handedOverById ? names.get(tr.handedOverById) ?? 'Depo' : null,
            acceptedByName: (tr.acceptedById ? names.get(tr.acceptedById) : null) ??
              (tr.handedOverToId ? names.get(tr.handedOverToId) : null) ?? 'KK',
          }
          : null,
        pendingRelease: rel
          ? {
            ...rel,
            releasedByName: rel.releasedById ? names.get(rel.releasedById) ?? 'KK' : null,
            receivedByName: rel.receivedById ? names.get(rel.receivedById) ?? 'Depo' : null,
          }
          : null,
        inspections: u.inspections.map((ins) => ({
          ...ins,
          inspectorName: ins.inspectorId ? names.get(ins.inspectorId) ?? 'Bilinmeyen Personel' : 'Sistem',
        })),
      };
    });
  }

  /** KK Elemanı ERP seri okutur = teslim alma saati kaydedilir */
  async scanForQc(user: AuthUser, ctx: AuditContext, erpSerialRaw: string) {
    const clean = erpSerialRaw.trim();
    const [unitCheck, categoryPaths] = await Promise.all([
      this.prisma.unit.findUnique({ where: { erpSerial: clean }, select: { id: true } }),
      loadCategoryPathMap(this.prisma),
    ]);
    if (!unitCheck) throw new NotFoundException(`ERP Seri numarası bulunamadı: ${clean}`);

    return this.prisma.$transaction(async (tx) => {
      const unit = await tx.unit.findUnique({
        where: { erpSerial: clean },
        include: {
          location: { include: { warehouse: true } },
          variant: {
            include: {
              product: { select: { id: true, name: true, model: true, categoryId: true, brandId: true, imageUrl: true, description: true } },
              barcodes: { orderBy: { isPrimary: 'desc' }, take: 1 },
            },
          },
          inspections: { orderBy: { createdAt: 'desc' }, take: 5 },
          qcTransferItems: {
            where: {
              transfer: {
                status: 'ACCEPTED',
                transferNo: { not: { startsWith: 'IADE-' } },
              },
            },
            orderBy: { transfer: { acceptedAt: 'desc' } },
            take: 1,
            include: { transfer: true },
          },
          qcReleaseItems: {
            orderBy: { release: { createdAt: 'desc' } },
            take: 1,
            include: { release: true },
          },
        },
      });
      if (!unit) throw new NotFoundException(`ERP Seri numarası bulunamadı: ${clean}`);

      if (!canScanForQc(unit.status)) {
        if (unit.status === 'STAGING' || unit.status === 'RETURN_QUARANTINE') {
          throw new BadRequestException(
            `Bu cihaz (${clean}) henüz Depo Yöneticisi tarafından KK Yöneticisine teslim edilip onaylanmadı.`,
          );
        }
        throw new BadRequestException(`Bu cihaz şu an kalite kontrol aşamasında değil (Durum: ${unit.status})`);
      }

      const latestTransferItem = await tx.qcTransferItem.findFirst({
        where: {
          unitId: unit.id,
          transfer: {
            status: 'ACCEPTED',
            transferNo: { not: { startsWith: 'IADE-' } },
          },
        },
        orderBy: { transfer: { acceptedAt: 'desc' } },
        include: { transfer: { select: { handedOverToId: true } } },
      });
      if (latestTransferItem && latestTransferItem.transfer.handedOverToId !== user.id) {
        throw new ForbiddenException(
          `Bu ürün (${clean}) size teslim edilmemiş! Yalnızca ürünün teslim edildiği personel kalite kontrol sürecini yürütebilir.`,
        );
      }

      if (unit.status === 'QC_PENDING') {
        const now = new Date();
        await tx.qcInspection.create({
          data: {
            unitId: unit.id,
            inspectorId: user.id,
            startedAt: now,
            isReinspection: unit.qcGrade !== null,
            previousGrade: unit.qcGrade,
            categoryId: unit.variant.product.categoryId,
          },
        });
        const updated = await tx.unit.update({
          where: { id: unit.id },
          data: {
            status: 'QC_IN_PROGRESS',
            qcStartedAt: now,
            qcStartedById: user.id,
          },
          include: {
            location: { include: { warehouse: true } },
            variant: {
              include: {
                product: { select: { id: true, name: true, model: true, categoryId: true, brandId: true, imageUrl: true, description: true } },
                barcodes: { orderBy: { isPrimary: 'desc' }, take: 1 },
              },
            },
            inspections: { orderBy: { createdAt: 'desc' }, take: 5 },
            qcTransferItems: {
              where: {
                transfer: {
                  status: 'ACCEPTED',
                  transferNo: { not: { startsWith: 'IADE-' } },
                },
              },
              orderBy: { transfer: { acceptedAt: 'desc' } },
              take: 1,
              include: { transfer: true },
            },
            qcReleaseItems: {
              orderBy: { release: { createdAt: 'desc' } },
              take: 1,
              include: { release: true },
            },
          },
        });
        await this.event(tx, {
          actorId: user.id,
          eventType: 'QC_SCAN_STARTED',
          unitId: unit.id,
          note: `KK elemanı ${clean} seri numarasını okutup teslim aldı`,
        });
        await this.audit.log(ctx, 'QC_START', 'Unit', unit.id, { status: unit.status }, { status: 'QC_IN_PROGRESS', qcStartedAt: now }, tx);

        const { handoverChain, inspectorName } = await this.buildHandoverChain(
          updated,
          { id: user.id, fullName: user.fullName },
          tx,
        );

        const tr = updated.qcTransferItems?.[0]?.transfer;
        const trNames = tr
          ? await this.resolveUserNames([tr.handedOverById, tr.acceptedById, tr.handedOverToId])
          : new Map<string, string>();
        const latestTransfer = tr
          ? {
            id: tr.id,
            transferNo: tr.transferNo,
            acceptedAt: tr.acceptedAt,
            handedOverAt: tr.handedOverAt,
            handedOverByName: tr.handedOverById ? trNames.get(tr.handedOverById) ?? 'Depo' : null,
            acceptedByName: (tr.acceptedById ? trNames.get(tr.acceptedById) : null) ??
              (tr.handedOverToId ? trNames.get(tr.handedOverToId) : null) ?? 'KK',
          }
          : null;

        const updatedCatPath = categoryPaths.get(updated.variant.product.categoryId) ?? [];
        return {
          ...updated,
          erpSerial: updated.erpSerial.trim(),
          categoryPath: updatedCatPath,
          warrantyRequired: isWarrantyNumberRequired(updated.variant.product.name, updatedCatPath),
          inspectorName,
          latestTransfer,
          handoverChain,
        };
      }

      const { handoverChain, inspectorName } = await this.buildHandoverChain(
        unit,
        { id: user.id, fullName: user.fullName },
        tx,
      );

      const tr = unit.qcTransferItems?.[0]?.transfer;
      const trNames = tr
        ? await this.resolveUserNames([tr.handedOverById, tr.acceptedById, tr.handedOverToId])
        : new Map<string, string>();
      const latestTransfer = tr
        ? {
          id: tr.id,
          transferNo: tr.transferNo,
          acceptedAt: tr.acceptedAt,
          handedOverAt: tr.handedOverAt,
          handedOverByName: tr.handedOverById ? trNames.get(tr.handedOverById) ?? 'Depo' : null,
          acceptedByName: (tr.acceptedById ? trNames.get(tr.acceptedById) : null) ??
            (tr.handedOverToId ? trNames.get(tr.handedOverToId) : null) ?? 'KK',
        }
        : null;

      const unitCatPath = categoryPaths.get(unit.variant.product.categoryId) ?? [];
      return {
        ...unit,
        erpSerial: unit.erpSerial.trim(),
        categoryPath: unitCatPath,
        warrantyRequired: isWarrantyNumberRequired(unit.variant.product.name, unitCatPath),
        inspectorName,
        latestTransfer,
        handoverChain,
      };
    });
  }

  /** KK Elemanı Kalite Derecesi + Zorunlu QC Yorumu (max 30 kelime) + gereken ürünlerde Garanti Numarası girer ve etiket basar. */
  async completeQc(user: AuthUser, ctx: AuditContext, unitId: string, dto: CompleteQcDto) {
    const notes = validateQcNotes(dto.notes);
    // Derece kilidi: muayene bulguları dereceyi belirler; son adımda bulguyla çelişen derece seçilemez.
    const stepFindings: QcStepFindings = {
      ...(dto.stepFindings ?? {}),
      ...((dto.missingSchemaPartIds?.length ?? 0) > 0 ? { missing: true } : {}),
    };
    const gradeLock = computeQcGradeLock(stepFindings);
    if (!isGradeAllowedByLock(gradeLock, dto.grade)) {
      throw new BadRequestException(gradeLockMessage(gradeLock));
    }
    return this.prisma.$transaction(async (tx) => {
      const [unit, categoryPaths] = await Promise.all([
        tx.unit.findUnique({
          where: { id: unitId },
          include: {
            variant: {
              include: {
                product: {
                  select: {
                    id: true,
                    name: true,
                    categoryId: true,
                    brand: { select: { name: true } },
                  },
                },
                barcodes: { orderBy: { isPrimary: 'desc' }, take: 1 },
                equivalenceGroup: { select: { altCode: true, status: true } },
              },
            },
            inspections: {
              where: { completedAt: null, cancelledAt: null },
              orderBy: { startedAt: 'desc' },
              take: 1,
            },
          },
        }),
        loadCategoryPathMap(tx),
      ]);
      if (!unit) throw new NotFoundException('Cihaz bulunamadı');
      if (!canCompleteQc(unit.status)) {
        throw new BadRequestException(
          `QC tamamlamak için önce KK elemanı ERP seriyi okutmalıdır (Mevcut durum: ${unit.status})`,
        );
      }

      const catPath = unit.variant.product.categoryId
        ? categoryPaths.get(unit.variant.product.categoryId) ?? []
        : [];
      const warrantyReq = isWarrantyNumberRequired(unit.variant.product.name, catPath);
      const warrantyNumber = dto.warrantyNumber?.trim() || unit.warrantyNumber?.trim() || null;
      if (warrantyReq && !warrantyNumber) {
        throw new BadRequestException(
          'Bu ürün grubu için garanti numarası girilmesi zorunludur (Robot Süpürge, Mutfak, Kahve/Espresso Makinesi, PC).',
        );
      }

      const previousGrade = unit.qcGrade ?? null;
      const gradeChangeReason = dto.gradeChangeReason?.trim() || null;
      if (previousGrade && previousGrade !== dto.grade && !gradeChangeReason) {
        throw new BadRequestException(
          `Kalite derecesi ${previousGrade} → ${dto.grade} olarak değiştiriliyor. Değişiklik gerekçesini girmelisiniz.`,
        );
      }

      const now = new Date();
      const openInspection = unit.inspections[0];
      const startedAt = openInspection?.startedAt ?? unit.qcStartedAt ?? now;
      const durationSeconds = Math.max(0, Math.round((now.getTime() - startedAt.getTime()) / 1000));

      let inspectionId: string;
      if (openInspection) {
        inspectionId = openInspection.id;
        await tx.qcInspection.update({
          where: { id: openInspection.id },
          data: {
            inspectorId: user.id,
            grade: dto.grade,
            notes,
            passed: true,
            relabelRequired: true,
            completedAt: now,
            durationSeconds,
            categoryId: unit.variant.product.categoryId,
            isReinspection: previousGrade !== null,
            previousGrade,
            gradeChangeReason: previousGrade && previousGrade !== dto.grade ? gradeChangeReason : null,
            checklist: { stepFindings, gradeLock } as unknown as Prisma.InputJsonValue,
          },
        });
      } else {
        const createdInsp = await tx.qcInspection.create({
          data: {
            unitId: unit.id,
            inspectorId: user.id,
            grade: dto.grade,
            notes,
            passed: true,
            relabelRequired: true,
            startedAt,
            completedAt: now,
            durationSeconds,
            categoryId: unit.variant.product.categoryId,
            isReinspection: previousGrade !== null,
            previousGrade,
            gradeChangeReason: previousGrade && previousGrade !== dto.grade ? gradeChangeReason : null,
            checklist: { stepFindings, gradeLock } as unknown as Prisma.InputJsonValue,
          },
        });
        inspectionId = createdInsp.id;
      }

      if (Array.isArray(dto.checkpoints) && dto.checkpoints.length > 0) {
        await tx.qcInspectionCheckpoint.createMany({
          data: dto.checkpoints.map((c) => ({
            inspectionId,
            templateId: c.templateId || null,
            label: String(c.label || '').slice(0, 200),
            passed: Boolean(c.passed),
          })),
        });
      }

      if (Array.isArray(dto.missingSchemaPartIds) && dto.missingSchemaPartIds.length > 0) {
        const validMissingParts = await tx.schemaPart.findMany({
          where: {
            id: { in: dto.missingSchemaPartIds },
            schema: { productId: unit.variant.product.id, isActive: true },
            partType: { not: 'CHASSIS_ANGLE' },
            allowMissing: true,
          },
          select: { id: true },
        });
        for (const mp of validMissingParts) {
          const existingDef = await tx.unitPartDeficiency.findFirst({
            where: {
              unitId: unit.id,
              missingSchemaPartId: mp.id,
              status: { in: ['WAITING', 'RESERVED'] },
            },
            select: { id: true },
          });
          if (!existingDef) {
            await tx.unitPartDeficiency.create({
              data: {
                unitId: unit.id,
                productId: unit.variant.product.id,
                missingSchemaPartId: mp.id,
                status: 'WAITING',
                note: 'KK hücre kontrolünde kutudan çıkmadı olarak işaretlendi',
              },
            });
          }
        }
      }

      const updated = await tx.unit.update({
        where: { id: unit.id },
        data: {
          status: 'QC_DONE_AWAITING_RELEASE',
          qcGrade: dto.grade,
          qcNotes: notes,
          ...(warrantyNumber !== null ? { warrantyNumber } : {}),
          qcCompletedAt: now,
          qcCompletedById: user.id,
        },
        include: {
          location: { include: { warehouse: true } },
          variant: {
            include: {
              product: { select: { id: true, name: true } },
              barcodes: { orderBy: { isPrimary: 'desc' }, take: 1 },
              equivalenceGroup: { select: { altCode: true, status: true } },
            },
          },
          qcTransferItems: {
            where: { transfer: { transferNo: { not: { startsWith: 'IADE-' } } } },
            orderBy: { transfer: { createdAt: 'desc' } },
            take: 1,
            include: { transfer: true },
          },
          qcReleaseItems: {
            orderBy: { release: { createdAt: 'desc' } },
            take: 1,
            include: { release: true },
          },
          inspections: {
            orderBy: { createdAt: 'desc' },
            take: 5,
          },
        },
      });

      const barcodeCode = updated.originalBarcodeCode ?? updated.barcodeCode ?? updated.variant.barcodes[0]?.code ?? updated.variant.sku;
      const altCode =
        updated.variant.equivalenceGroup?.status === 'ACTIVE' ? updated.variant.equivalenceGroup.altCode : undefined;

      await this.event(tx, {
        actorId: user.id,
        eventType: 'QC_COMPLETED',
        unitId: unit.id,
        note: `QC tamamlandı: Derece ${dto.grade}${notes ? ` · ${notes}` : ''}`,
        data: { grade: dto.grade, notes },
      });

      await this.audit.log(
        ctx,
        'QC_COMPLETE',
        'Unit',
        unit.id,
        { status: unit.status, qcGrade: unit.qcGrade, qcNotes: unit.qcNotes },
        { status: 'QC_DONE_AWAITING_RELEASE', qcGrade: dto.grade, qcNotes: notes },
        tx,
      );

      const { handoverChain, inspectorName } = await this.buildHandoverChain(
        updated,
        { id: user.id, fullName: user.fullName },
        tx,
      );

      await this.appendInspectionDurationCsv({
        erpSerial: unit.erpSerial,
        productName: unit.variant.product.name,
        brandName: unit.variant.product.brand?.name ?? '',
        categoryName: catPath.join(' > '),
        inspectorName: inspectorName || user.fullName || user.email || '',
        startedAt,
        completedAt: now,
        durationSeconds,
        grade: dto.grade,
      });

      // Dummy stok / öncelikli KK siparişi uzlaştırması
      const isSellableGrade = dto.grade === 'A' || dto.grade === 'B' || dto.grade === 'C' || dto.grade === 'D';
      if (unit.priorityOrderId) {
        const priorityOrder = await tx.marketplaceOrder.findUnique({
          where: { id: unit.priorityOrderId },
          include: {
            account: true,
            items: {
              include: {
                listing: true,
                allocations: { where: { releasedAt: null } },
              },
            },
          },
        });

        if (priorityOrder && priorityOrder.status !== 'CANCELLED') {
          const matchingItem = priorityOrder.items.find((it) => {
            const needed = Math.max(0, it.quantity - it.cancelledQty - it.allocations.length);
            if (needed <= 0) return false;
            return it.variantId === unit.variantId || it.listing?.variantId === unit.variantId || Boolean(it.listing?.equivalenceGroupId);
          });

          const allowedGrades =
            matchingItem?.listing?.allowedGrades && matchingItem.listing.allowedGrades.length > 0
              ? matchingItem.listing.allowedGrades
              : (priorityOrder.account.defaultAllowedGrades?.length > 0
                  ? priorityOrder.account.defaultAllowedGrades
                  : ['A', 'B', 'C']);

          if (matchingItem && isSellableGrade && allowedGrades.includes(dto.grade)) {
            await tx.unit.update({
              where: { id: unit.id },
              data: {
                status: 'RESERVED',
                isPriorityQc: false,
                priorityOrderId: null,
              },
            });
            await tx.orderUnitAllocation.create({
              data: {
                orderItemId: matchingItem.id,
                unitId: unit.id,
              },
            });

            const allFulfilled = priorityOrder.items.every((it) => {
              const currentCount = it.allocations.length + (it.id === matchingItem.id ? 1 : 0);
              return currentCount >= Math.max(0, it.quantity - it.cancelledQty);
            });

            if (allFulfilled) {
              await tx.marketplaceOrder.update({
                where: { id: priorityOrder.id },
                data: {
                  status: 'RESERVED',
                  awaitingQcAllocation: false,
                },
              });
            }
          } else {
            // Arızalı (E) veya uygun olmayan derece: sıradaki başka bir derecesiz cihaza devret veya siparişi iptal et
            await tx.unit.update({
              where: { id: unit.id },
              data: {
                isPriorityQc: false,
                priorityOrderId: null,
              },
            });

            const replacementUnit = await tx.unit.findFirst({
              where: {
                variantId: unit.variantId,
                id: { not: unit.id },
                qcGrade: null,
                isPriorityQc: false,
                status: { in: ['STAGING', 'QC_PENDING', 'QC_IN_PROGRESS', 'SELLABLE'] },
              },
              orderBy: { createdAt: 'asc' },
              select: { id: true },
            });

            if (replacementUnit) {
              await tx.unit.update({
                where: { id: replacementUnit.id },
                data: {
                  isPriorityQc: true,
                  priorityOrderId: priorityOrder.id,
                },
              });
            } else {
              await tx.marketplaceOrder.update({
                where: { id: priorityOrder.id },
                data: {
                  status: 'CANCELLED',
                  awaitingQcAllocation: false,
                },
              });
            }
          }
        }
      } else if (isSellableGrade && unit.variant.dummyStockBalance < 0) {
        // Sipariş yokken KK'dan sağlam çıkan ürün mevcut negatif dummy bakiyeyi dengeler
        await tx.variant.update({
          where: { id: unit.variantId },
          data: { dummyStockBalance: { increment: 1 } },
        });
      }

      return {
        unit: { ...updated, erpSerial: updated.erpSerial.trim() },
        relabelRequired: true,
        labelPayload: {
          unitId: updated.id,
          erpSerial: updated.erpSerial.trim(),
          barcodeCode,
          ...(altCode ? { altCode } : {}),
          productName: updated.variant.product.name,
          grade: dto.grade,
        },
        inspectorName,
        handoverChain,
      };
    });
  }

  /** KK Yöneticisi kaydı günceller — eski kayıt silinmez, düzeltme kaydı eklenir. */
  async correctQc(user: AuthUser, ctx: AuditContext, unitId: string, dto: CorrectQcDto) {
    const notes = validateQcNotes(dto.notes);
    return this.prisma.$transaction(async (tx) => {
      const [unit, categoryPaths] = await Promise.all([
        tx.unit.findUnique({
          where: { id: unitId },
          include: {
            variant: {
              include: {
                product: {
                  select: {
                    id: true,
                    name: true,
                    categoryId: true,
                    brand: { select: { name: true } },
                  },
                },
                barcodes: { orderBy: { isPrimary: 'desc' }, take: 1 },
                equivalenceGroup: { select: { altCode: true, status: true } },
              },
            },
            inspections: { orderBy: { createdAt: 'desc' }, take: 1 },
            qcReleaseItems: {
              where: { release: { status: 'PENDING_ACCEPTANCE' } },
            },
          },
        }),
        loadCategoryPathMap(tx),
      ]);
      if (!unit) throw new NotFoundException('Cihaz bulunamadı');
      if (!canCorrectQc(unit.status)) {
        throw new BadRequestException(
          `Düzeltme yalnızca QC tamamlanıp çıkış bekleyen cihazlarda yapılabilir (Durum: ${unit.status})`,
        );
      }

      const catPath = unit.variant.product.categoryId
        ? categoryPaths.get(unit.variant.product.categoryId) ?? []
        : [];
      const warrantyReq = isWarrantyNumberRequired(unit.variant.product.name, catPath);
      const warrantyNumber =
        dto.warrantyNumber !== undefined
          ? dto.warrantyNumber.trim() || null
          : unit.warrantyNumber?.trim() || null;
      if (warrantyReq && !warrantyNumber) {
        throw new BadRequestException(
          'Bu ürün grubu için garanti numarası girilmesi zorunludur (Robot Süpürge, Mutfak, Kahve/Espresso Makinesi, PC).',
        );
      }

      const prev = unit.inspections[0];
      const now = new Date();
      const gradeChanged = unit.qcGrade !== dto.grade;
      const reason = dto.correctionReason?.trim() || '';
      if (gradeChanged && !reason) {
        throw new BadRequestException(
          `Kalite derecesi ${unit.qcGrade ?? '—'} → ${dto.grade} olarak değiştiriliyor. Düzeltme gerekçesini girmelisiniz.`,
        );
      }

      const correction = await tx.qcInspection.create({
        data: {
          unitId: unit.id,
          inspectorId: user.id,
          categoryId: unit.variant.product.categoryId,
          grade: dto.grade,
          notes,
          passed: true,
          relabelRequired: gradeChanged,
          startedAt: prev?.startedAt ?? unit.qcStartedAt ?? now,
          completedAt: now,
          isCorrection: true,
          previousInspectionId: prev?.id ?? null,
          correctionReason: reason || null,
          previousGrade: unit.qcGrade,
          gradeChangeReason: gradeChanged ? reason : null,
        },
      });

      // Derece değiştiyse hatalı sınıflandırma tekrar işlem kaydı açılır (sorumluluk yönetici onayı bekler)
      if (gradeChanged && (tx as any).qcRework?.create) {
        await createQcRework(tx, {
          unitId: unit.id,
          source: 'CORRECTION',
          reason: 'WRONG_GRADE',
          reworkInspectionId: correction?.id ?? null,
          note: `${unit.qcGrade ?? '—'} → ${dto.grade}: ${reason}`,
          createdById: user.id,
        });
      }

      const updated = await tx.unit.update({
        where: { id: unit.id },
        data: {
          qcGrade: dto.grade,
          qcNotes: notes,
          ...(dto.warrantyNumber !== undefined ? { warrantyNumber } : {}),
        },
        include: {
          location: { include: { warehouse: true } },
          variant: {
            include: {
              product: { select: { id: true, name: true } },
              barcodes: { orderBy: { isPrimary: 'desc' }, take: 1 },
              equivalenceGroup: { select: { altCode: true, status: true } },
            },
          },
          qcTransferItems: {
            where: { transfer: { transferNo: { not: { startsWith: 'IADE-' } } } },
            orderBy: { transfer: { createdAt: 'desc' } },
            take: 1,
            include: { transfer: true },
          },
          qcReleaseItems: {
            orderBy: { release: { createdAt: 'desc' } },
            take: 1,
            include: { release: true },
          },
          inspections: {
            orderBy: { createdAt: 'desc' },
            take: 5,
          },
        },
      });

      // Bekleyen çıkış fişi varsa derece/not senkronize edilir
      for (const relItem of unit.qcReleaseItems) {
        await tx.qcReleaseItem.update({
          where: { id: relItem.id },
          data: { grade: dto.grade, notes },
        });
      }

      const barcodeCode = updated.originalBarcodeCode ?? updated.barcodeCode ?? updated.variant.barcodes[0]?.code ?? updated.variant.sku;
      const altCode =
        updated.variant.equivalenceGroup?.status === 'ACTIVE' ? updated.variant.equivalenceGroup.altCode : undefined;

      await this.event(tx, {
        actorId: user.id,
        eventType: 'QC_CORRECTED',
        unitId: unit.id,
        note: `KK yöneticisi kaydı güncelledi (${unit.qcGrade ?? '—'} → ${dto.grade}): ${reason}`,
        data: { prevGrade: unit.qcGrade, newGrade: dto.grade, prevNotes: unit.qcNotes, newNotes: notes, reason },
      });

      await this.audit.log(
        ctx,
        'QC_CORRECT',
        'Unit',
        unit.id,
        { qcGrade: unit.qcGrade, qcNotes: unit.qcNotes },
        { qcGrade: dto.grade, qcNotes: notes, correctionReason: reason },
        tx,
      );

      const { handoverChain, inspectorName } = await this.buildHandoverChain(
        updated,
        { id: user.id, fullName: user.fullName },
        tx,
      );

      return {
        unit: { ...updated, erpSerial: updated.erpSerial.trim() },
        gradeChanged,
        relabelRequired: gradeChanged,
        labelPayload: {
          unitId: updated.id,
          erpSerial: updated.erpSerial.trim(),
          barcodeCode,
          ...(altCode ? { altCode } : {}),
          productName: updated.variant.product.name,
          grade: dto.grade,
        },
        inspectorName,
        handoverChain,
      };
    });
  }

  /** KK aşamasında yanlış kutu/renk/varyant çıkan cihaz için katalogdan hedef ürün/barkod/SKU arar. */
  async searchCatalogVariantsForQc(rawQuery: string) {
    const q = rawQuery.trim();
    if (q.length < 2) return [];
    const clean = normalizeBarcode(q);
    const stripped = clean.replace(/^0+/, '');
    const candidates = [...new Set([clean, stripped, stripped ? `0${stripped}` : '', `0${clean}`].filter(Boolean))];

    const variants = await this.prisma.variant.findMany({
      where: {
        status: { not: 'ARCHIVED' },
        OR: [
          { sku: { contains: q, mode: 'insensitive' } },
          { sku2: { contains: q, mode: 'insensitive' } },
          { supplierCode: { contains: q, mode: 'insensitive' } },
          ...(candidates.length > 0 ? [{ barcodes: { some: { code: { in: candidates } } } }] : []),
          { barcodes: { some: { code: { contains: q, mode: 'insensitive' } } } },
          { product: { name: { contains: q, mode: 'insensitive' } } },
          { product: { model: { contains: q, mode: 'insensitive' } } },
        ],
      },
      orderBy: { updatedAt: 'desc' },
      take: 15,
      include: {
        product: { select: { id: true, name: true, model: true, imageUrl: true } },
        barcodes: { orderBy: { isPrimary: 'desc' }, select: { code: true, isPrimary: true } },
      },
    });

    return variants.map((v) => ({
      variantId: v.id,
      sku: v.sku,
      productId: v.product.id,
      productName: v.product.name,
      model: v.product.model,
      imageUrl: v.product.imageUrl ?? null,
      primaryBarcode: v.barcodes.find((b) => b.isPrimary)?.code ?? v.barcodes[0]?.code ?? v.sku,
      barcodes: v.barcodes.map((b) => b.code),
    }));
  }

  /**
   * KK personeli kutu içerisinden farklı renk/model/varyant ürün çıkması halinde
   * ERP seri numarasını koruyarak cihaza bağlı ürün varyantını / EAN / SKU kodunu değiştirir.
   * İşlem için en az 5 karakterlik zorunlu yorum gerekir.
   */
  async reassignUnitVariant(user: AuthUser, ctx: AuditContext, unitId: string, dto: ReassignQcUnitVariantDto) {
    const reason = dto.reason?.trim() ?? '';
    if (reason.length < 5) {
      throw new BadRequestException('Ürün / EAN / SKU değişikliği için en az 5 karakterlik zorunlu yorum girilmelidir');
    }
    const rawCode = dto.targetCode?.trim() ?? '';
    if (!dto.targetVariantId && rawCode.length < 2) {
      throw new BadRequestException('Yeni ürün varyantı seçilmeli veya geçerli bir EAN / SKU girilmelidir');
    }

    return this.prisma.$transaction(async (tx) => {
      const unit = await tx.unit.findUnique({
        where: { id: unitId },
        include: {
          variant: {
            include: {
              product: { select: { id: true, name: true, model: true, categoryId: true, imageUrl: true, description: true } },
              barcodes: { orderBy: { isPrimary: 'desc' } },
            },
          },
        },
      });
      if (!unit) throw new NotFoundException('Cihaz bulunamadı');

      if (!['QC_PENDING', 'QC_IN_PROGRESS', 'QC_DONE_AWAITING_RELEASE'].includes(unit.status)) {
        throw new BadRequestException(
          `Ürün/barkod değişikliği yalnızca Kalite Kontrol aşamasındaki cihazlarda yapılabilir (Mevcut durum: ${unit.status})`,
        );
      }

      const variantInclude = {
        product: { select: { id: true, name: true, model: true, categoryId: true, imageUrl: true } },
        barcodes: { orderBy: { isPrimary: 'desc' as const } },
        equivalenceGroup: { select: { altCode: true, status: true } },
      };

      let matchedBarcodeCode: string | null = null;
      let targetVariant: any = null;

      if (dto.targetVariantId) {
        targetVariant = await tx.variant.findFirst({
          where: { id: dto.targetVariantId, status: { not: 'ARCHIVED' } },
          include: variantInclude,
        });
      } else {
        const clean = normalizeBarcode(rawCode);
        const stripped = clean.replace(/^0+/, '');
        const candidates = [...new Set([clean, stripped, stripped ? `0${stripped}` : '', `0${clean}`].filter(Boolean))];
        if (candidates.length > 0 && typeof (tx as any).productBarcode?.findFirst === 'function') {
          const pb = await tx.productBarcode.findFirst({
            where: { code: { in: candidates }, variant: { status: { not: 'ARCHIVED' } } },
            include: { variant: { include: variantInclude } },
          });
          if (pb?.variant) {
            targetVariant = pb.variant;
            matchedBarcodeCode = pb.code;
          }
        }
        if (!targetVariant) {
          targetVariant = await tx.variant.findFirst({
            where: {
              status: { not: 'ARCHIVED' },
              OR: [
                { sku: { equals: rawCode, mode: 'insensitive' } },
                { sku2: { equals: rawCode, mode: 'insensitive' } },
                { supplierCode: { equals: rawCode, mode: 'insensitive' } },
              ],
            },
            include: variantInclude,
          });
        }
      }

      if (!targetVariant || !targetVariant.product) {
        throw new NotFoundException('Girilen EAN / Barkod veya SKU katalogda bulunamadı');
      }

      const targetBarcodes: { code: string; isPrimary?: boolean }[] = targetVariant.barcodes ?? [];
      const newBarcodeCode =
        matchedBarcodeCode ??
        targetBarcodes.find((b) => b.isPrimary)?.code ??
        targetBarcodes[0]?.code ??
        targetVariant.sku;

      if (targetVariant.id === unit.variantId && newBarcodeCode === unit.barcodeCode) {
        throw new BadRequestException('Seçilen ürün/barkod mevcut kayıtla aynı');
      }

      const oldVariantId = unit.variantId;
      const oldProductName = unit.variant.product.name;
      const oldSku = unit.variant.sku;
      const oldBarcode =
        unit.originalBarcodeCode ?? unit.barcodeCode ?? unit.variant.barcodes[0]?.code ?? unit.variant.sku;

      const updated = await tx.unit.update({
        where: { id: unit.id },
        data: {
          variantId: targetVariant.id,
          barcodeCode: newBarcodeCode,
          originalBarcodeCode: newBarcodeCode,
        },
        include: {
          location: { include: { warehouse: true } },
          variant: {
            include: {
              product: { select: { id: true, name: true, model: true, categoryId: true, imageUrl: true, description: true } },
              barcodes: { orderBy: { isPrimary: 'desc' }, take: 1 },
              equivalenceGroup: { select: { altCode: true, status: true } },
            },
          },
          inspections: { orderBy: { createdAt: 'desc' }, take: 5 },
          qcTransferItems: {
            where: { transfer: { transferNo: { not: { startsWith: 'IADE-' } } } },
            orderBy: { transfer: { createdAt: 'desc' } },
            take: 1,
            include: { transfer: true },
          },
          qcReleaseItems: {
            orderBy: { release: { createdAt: 'desc' } },
            take: 1,
            include: { release: true },
          },
        },
      });

      const changeNote = `KK Ürün/Barkod Değişimi: ${oldProductName} (${oldSku} / ${oldBarcode}) → ${targetVariant.product.name} (${targetVariant.sku} / ${newBarcodeCode}) · Yorum: ${reason}`;

      await tx.stockMovement.create({
        data: {
          unitId: unit.id,
          type: 'ADJUSTMENT',
          fromLocationId: unit.locationId,
          toLocationId: unit.locationId,
          userId: user.id,
          refType: 'QC_VARIANT_REASSIGN',
          refId: unit.id,
          note: changeNote,
        },
      });

      await this.event(tx, {
        actorId: user.id,
        eventType: 'QC_VARIANT_REASSIGN',
        unitId: unit.id,
        note: changeNote,
        data: {
          batchId: unit.purchaseBatchId ?? null,
          erpSerial: unit.erpSerial.trim(),
          oldVariantId,
          oldProductName,
          oldSku,
          oldBarcode,
          newVariantId: targetVariant.id,
          newProductName: targetVariant.product.name,
          newSku: targetVariant.sku,
          newBarcode: newBarcodeCode,
          reason,
        },
      });

      await this.audit.log(
        ctx,
        'QC_VARIANT_REASSIGN',
        'Unit',
        unit.id,
        { variantId: oldVariantId, sku: oldSku, barcodeCode: oldBarcode, productName: oldProductName },
        { variantId: targetVariant.id, sku: targetVariant.sku, barcodeCode: newBarcodeCode, productName: targetVariant.product.name, reason },
        tx,
      );

      const categoryPaths =
        typeof (tx as any).category?.findMany === 'function'
          ? await loadCategoryPathMap(tx)
          : new Map<string, string[]>();
      const newCatPath = targetVariant.product.categoryId
        ? categoryPaths.get(targetVariant.product.categoryId) ?? []
        : [];
      const { handoverChain, inspectorName } = await this.buildHandoverChain(
        updated,
        { id: user.id, fullName: user.fullName },
        tx,
      );
      const altCode =
        updated.variant.equivalenceGroup?.status === 'ACTIVE' ? updated.variant.equivalenceGroup.altCode : undefined;

      return {
        unit: {
          ...updated,
          erpSerial: updated.erpSerial.trim(),
          categoryPath: newCatPath,
          warrantyRequired: isWarrantyNumberRequired(updated.variant.product.name, newCatPath),
          inspectorName,
          handoverChain,
        },
        changeNote,
        labelPayload: {
          unitId: updated.id,
          erpSerial: updated.erpSerial.trim(),
          barcodeCode: newBarcodeCode,
          ...(altCode ? { altCode } : {}),
          productName: updated.variant.product.name,
          grade: updated.qcGrade ?? undefined,
        },
      };
    });
  }

  // ── 3. KK Yöneticisi → Depo Yöneticisi Çıkış Fişi (Kısmi / Tam İade) ──
  async listReleases() {
    const [releases, categoryPaths] = await Promise.all([
      this.prisma.qcRelease.findMany({
        orderBy: { releasedAt: 'desc' },
        take: 100,
        include: {
          items: {
            include: {
              unit: {
                include: {
                  variant: {
                    include: {
                      product: {
                  select: {
                    id: true,
                    name: true,
                    categoryId: true,
                    brand: { select: { name: true } },
                  },
                },
                      barcodes: { orderBy: { isPrimary: 'desc' }, take: 1 },
                    },
                  },
                },
              },
              transferItem: {
                include: {
                  transfer: { select: { id: true, transferNo: true } },
                },
              },
            },
          },
        },
      }),
      loadCategoryPathMap(this.prisma),
    ]);

    const names = await this.resolveUserNames(
      releases.flatMap((r) => [r.releasedById, r.receivedById, r.acceptedById]),
    );

    return releases.map((r) => ({
      id: r.id,
      releaseNo: r.releaseNo,
      status: r.status,
      releasedAt: r.releasedAt,
      acceptedAt: r.acceptedAt,
      note: r.note,
      releasedBy: this.person(names, r.releasedById),
      receivedBy: this.person(names, r.receivedById),
      acceptedBy: this.person(names, r.acceptedById),
      itemCount: r.items.length,
      items: r.items.map((i) => ({
        id: i.id,
        unitId: i.unitId,
        erpSerial: i.unit.erpSerial.trim(),
        barcodeCode: i.unit.barcodeCode ?? i.unit.variant.barcodes[0]?.code ?? i.unit.variant.sku,
        productId: i.unit.variant.product.id,
        productName: i.unit.variant.product.name,
        categoryPath: categoryPaths.get(i.unit.variant.product.categoryId) ?? [],
        grade: i.grade,
        notes: i.notes,
        decision: i.decision,
        issueDescription: i.issueDescription,
        externalVendor: i.externalVendor,
        unitStatus: i.unit.status,
        transferNo: i.transferItem?.transfer.transferNo ?? null,
      })),
    }));
  }

  async createRelease(user: AuthUser, ctx: AuditContext, dto: CreateQcReleaseDto) {
    const unitIds = [...new Set(dto.items.map((i) => i.unitId))];
    if (unitIds.length !== dto.items.length) {
      throw new BadRequestException('Aynı cihaz çıkış fişine birden fazla kez eklenemez');
    }

    await this.requireStaffWithAnyPermission(dto.receivedById, ['warehouse.handover'], 'Depo Yöneticisi');

    return this.prisma.$transaction(async (tx) => {
      const units = await tx.unit.findMany({
        where: { id: { in: unitIds } },
        include: {
          qcReleaseItems: { where: { release: { status: 'PENDING_ACCEPTANCE' } } },
          qcTransferItems: {
            where: {
              transfer: { status: 'ACCEPTED', transferNo: { not: { startsWith: 'IADE-' } } },
              releaseItem: null,
            },
            orderBy: { transfer: { acceptedAt: 'desc' } },
            take: 1,
          },
        },
      });
      if (units.length !== unitIds.length) {
        throw new NotFoundException('Seçilen cihazlardan biri bulunamadı');
      }
      const unitMap = new Map(units.map((u) => [u.id, u]));

      for (const itemDto of dto.items) {
        const u = unitMap.get(itemDto.unitId)!;
        if (!canReleaseFromQc(u.status) || !u.qcGrade) {
          throw new BadRequestException(
            `${u.erpSerial.trim()} çıkış fişine eklenemez (Durum: ${u.status}, Derece: ${u.qcGrade ?? 'Yok'})`,
          );
        }
        if (u.qcReleaseItems.length > 0) {
          throw new BadRequestException(`${u.erpSerial.trim()} zaten onay bekleyen bir çıkış fişinde yer alıyor`);
        }
      }

      const release = await tx.qcRelease.create({
        data: {
          releaseNo: makeDocNo('KKC'),
          status: 'PENDING_ACCEPTANCE',
          releasedById: user.id,
          receivedById: dto.receivedById,
          note: dto.note?.trim() || null,
          items: {
            create: dto.items.map((itemDto) => {
              const u = unitMap.get(itemDto.unitId)!;
              return {
                unitId: u.id,
                transferItemId: u.qcTransferItems[0]?.id ?? null,
                grade: u.qcGrade!,
                notes: u.qcNotes,
                decision: itemDto.decision ?? 'PUTAWAY',
                issueDescription: itemDto.issueDescription?.trim() || null,
                externalVendor: itemDto.externalVendor?.trim() || null,
              };
            }),
          },
        },
        include: { items: true },
      });

      await this.event(tx, {
        actorId: user.id,
        targetUserId: dto.receivedById,
        eventType: 'QC_RELEASE_CREATED',
        qcReleaseId: release.id,
        note: dto.note?.trim() || `${dto.items.length} adet cihaz Depo yöneticisine çıkış fişi ile sunuldu`,
        data: { releaseNo: release.releaseNo, unitCount: dto.items.length },
      });

      await this.audit.log(
        ctx,
        'QC_RELEASE_CREATE',
        'QcRelease',
        release.id,
        undefined,
        { releaseNo: release.releaseNo, unitIds, receivedById: dto.receivedById },
        tx,
      );

      return release;
    });
  }

  async acceptRelease(user: AuthUser, ctx: AuditContext, releaseId: string, dto: AcceptQcReleaseDto) {
    const overrideMap = new Map((dto.decisions ?? []).map((d) => [d.unitId, d]));

    return this.prisma.$transaction(async (tx) => {
      const release = await tx.qcRelease.findUnique({
        where: { id: releaseId },
        include: {
          items: {
            include: {
              unit: {
                include: {
                  variant: {
                    include: {
                      product: {
                        include: {
                          brand: true,
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      });
      if (!release) throw new NotFoundException('Çıkış fişi bulunamadı');
      if (release.status !== 'PENDING_ACCEPTANCE') {
        throw new BadRequestException(`Bu çıkış fişi onay bekleyen durumda değil (${release.status})`);
      }

      const now = new Date();
      const [srvLoc, extLoc, scrapLoc] = await Promise.all([
        tx.location.findFirst({ where: { type: 'SERVICE', isActive: true } }),
        tx.location.findFirst({ where: { type: 'EXTERNAL_SERVICE', isActive: true } }),
        tx.location.findFirst({ where: { type: 'SCRAP', isActive: true } }),
      ]);

      const updated = await tx.qcRelease.update({
        where: { id: releaseId },
        data: {
          status: 'ACCEPTED',
          acceptedAt: now,
          acceptedById: user.id,
          note: dto.note?.trim() ? `${release.note ? release.note + ' | ' : ''}${dto.note.trim()}` : release.note,
        },
      });

      for (const item of release.items) {
        const u = item.unit;
        if (!canReleaseFromQc(u.status)) {
          throw new BadRequestException(`${u.erpSerial.trim()} çıkış için uygun durumda değil (${u.status})`);
        }
        const ov = overrideMap.get(item.unitId);
        let decision: QcReleaseDecision = ov?.decision ?? item.decision;
        if (item.grade === 'E4' || u.qcGrade === 'E4') {
          decision = 'SCRAP';
        }
        const issueDescription = ov?.issueDescription?.trim() || item.issueDescription || u.qcNotes || 'QC sonrası servis';
        const externalVendor = ov?.externalVendor?.trim() || item.externalVendor || null;

        if (ov) {
          await tx.qcReleaseItem.update({
            where: { id: item.id },
            data: { decision, issueDescription, externalVendor },
          });
        }

        let nextStatus: UnitStatus = 'SELLABLE_PENDING_PUTAWAY';
        let nextLocationId = u.locationId;
        let moveType: MovementType = 'TRANSFER';
        let moveNote = `KK çıkışı onaylandı (${release.releaseNo} · Derece ${item.grade}) → Rafa yerleştirme bekliyor`;

        if (decision === 'SERVICE_INTERNAL' || decision === 'SERVICE_EXTERNAL') {
          // Sistemde tek tip teknik servis vardır: Yetkili Servis.
          // Kalite kontrolde servis kararı alan ürünler sevk için Servis Rafına (SERVIS-01) alınır.
          nextStatus = 'IN_SERVICE';
          if (srvLoc) nextLocationId = srvLoc.id;

          const brandName = u.variant?.product?.brand?.name;
          let matchedVendor: any = null;
          if (brandName) {
            matchedVendor = await tx.authorizedVendor.findFirst({
              where: {
                brand: { equals: brandName, mode: 'insensitive' },
                isActive: true,
              },
            });
          }

          const ticketNo = await this.makeServiceTicketNo(tx);
          const vendorName = matchedVendor?.name || externalVendor || (brandName ? `${brandName} Yetkili Servisi` : null);

          await tx.serviceTicket.create({
            data: {
              unitId: u.id,
              ticketNo,
              type: 'EXTERNAL',
              status: 'OPEN',
              issueDescription,
              vendorId: matchedVendor?.id ?? null,
              externalVendor: vendorName,
              createdById: user.id,
            },
          });
          moveNote = `KK çıkışı → Yetkili Servis Rafı (${release.releaseNo} · Derece ${item.grade} · No: ${ticketNo}): ${issueDescription}`;
        } else if (decision === 'SCRAP') {
          nextStatus = 'SCRAP';
          moveType = 'SCRAP';
          if (scrapLoc) nextLocationId = scrapLoc.id;
          moveNote = `KK çıkışı → Hurda (${release.releaseNo} · Derece ${item.grade})`;
        }

        await tx.unit.update({
          where: { id: u.id },
          data: { status: nextStatus, locationId: nextLocationId },
        });

        await tx.stockMovement.create({
          data: {
            unitId: u.id,
            type: moveType,
            fromLocationId: u.locationId,
            toLocationId: nextLocationId,
            userId: user.id,
            refType: 'QC_RELEASE',
            refId: release.id,
            note: moveNote,
          },
        });

        await this.event(tx, {
          actorId: user.id,
          eventType: 'QC_RELEASE_ACCEPTED',
          unitId: u.id,
          qcReleaseId: release.id,
          note: moveNote,
          data: { decision, grade: item.grade },
        });
      }

      await this.audit.log(
        ctx,
        'QC_RELEASE_ACCEPT',
        'QcRelease',
        release.id,
        { status: release.status },
        { status: 'ACCEPTED', acceptedAt: now, unitCount: release.items.length },
        tx,
      );

      return updated;
    });
  }

  async cancelRelease(user: AuthUser, ctx: AuditContext, releaseId: string) {
    return this.prisma.$transaction(async (tx) => {
      const release = await tx.qcRelease.findUnique({ where: { id: releaseId } });
      if (!release) throw new NotFoundException('Çıkış fişi bulunamadı');
      if (release.status !== 'PENDING_ACCEPTANCE') {
        throw new BadRequestException('Yalnızca henüz onaylanmamış çıkış fişleri iptal edilebilir');
      }
      const updated = await tx.qcRelease.update({
        where: { id: releaseId },
        data: { status: 'CANCELLED' },
      });
      await this.event(tx, {
        actorId: user.id,
        eventType: 'QC_RELEASE_CANCELLED',
        qcReleaseId: release.id,
        note: `${release.releaseNo} çıkış fişi iptal edildi`,
      });
      await this.audit.log(ctx, 'QC_RELEASE_CANCEL', 'QcRelease', release.id, { status: release.status }, { status: 'CANCELLED' }, tx);
      return updated;
    });
  }

  // ── 4. Depo Personeli → Dereceye Göre Rafa Yerleştirme (Putaway) ──
  async listPutawayQueue() {
    const [units, categoryPaths] = await Promise.all([
      this.prisma.unit.findMany({
        where: {
          OR: [
            { status: 'SELLABLE_PENDING_PUTAWAY' },
            { status: 'QC_PENDING', goodsReceivedAt: { not: null }, qcGrade: null },
          ],
        },
        orderBy: { updatedAt: 'desc' },
        take: 300,
        include: {
          location: { include: { warehouse: true } },
          variant: {
            include: {
              product: { select: { id: true, name: true, model: true, categoryId: true, imageUrl: true, description: true } },
              barcodes: { orderBy: { isPrimary: 'desc' }, take: 1 },
              equivalenceGroup: { select: { id: true, altCode: true, status: true } },
            },
          },
          qcReleaseItems: {
            where: { release: { status: 'ACCEPTED' } },
            orderBy: { release: { acceptedAt: 'desc' } },
            take: 1,
            include: { release: { select: { releaseNo: true, acceptedAt: true } } },
          },
        },
      }),
      loadCategoryPathMap(this.prisma),
    ]);

    // Aynı Alternatif Kod Grubundaki mevcut SELLABLE ürünlerin raflarını öneri olarak getir
    const eqGroupIds = [
      ...new Set(
        units
          .map((u) => (u.variant as any)?.equivalenceGroup)
          .filter((g): g is { id: string; altCode: string; status: string } => Boolean(g && g.status === 'ACTIVE'))
          .map((g) => g.id),
      ),
    ];

    const shelvesByGroupId = new Map<
      string,
      { warehouseName: string; warehouseCategory: string; locationCode: string; count: number }[]
    >();
    if (eqGroupIds.length > 0 && typeof this.prisma.unit.findMany === 'function') {
      const siblingSellable = await this.prisma.unit.findMany({
        where: {
          status: 'SELLABLE',
          locationId: { not: null },
          variant: { equivalenceGroupId: { in: eqGroupIds } },
        },
        select: {
          variant: { select: { equivalenceGroupId: true } },
          location: { select: { code: true, warehouse: { select: { name: true, category: true } } } },
        },
        take: 500,
      });
      const shelfAgg = new Map<
        string,
        Map<string, { warehouseName: string; warehouseCategory: string; locationCode: string; count: number }>
      >();
      for (const su of siblingSellable ?? []) {
        const gid = (su as any)?.variant?.equivalenceGroupId;
        const loc = (su as any)?.location;
        if (!gid || !loc?.warehouse) continue;
        const gm = shelfAgg.get(gid) ?? new Map();
        const key = `${loc.warehouse.name}::${loc.code}`;
        const cur = gm.get(key) ?? {
          warehouseName: loc.warehouse.name,
          warehouseCategory: loc.warehouse.category,
          locationCode: loc.code,
          count: 0,
        };
        cur.count += 1;
        gm.set(key, cur);
        shelfAgg.set(gid, gm);
      }
      for (const [gid, gm] of shelfAgg.entries()) {
        shelvesByGroupId.set(gid, [...gm.values()].sort((a, b) => b.count - a.count).slice(0, 5));
      }
    }

    return units.map((u) => {
      const eq = (u.variant as any)?.equivalenceGroup;
      const activeEq = eq && eq.status === 'ACTIVE' ? eq : null;
      return {
        ...u,
        sourceType: u.status === 'QC_PENDING' && !u.qcGrade ? 'GOODS_RECEIPT_BATCH' : 'QC_RELEASE',
        erpSerial: u.erpSerial.trim(),
        originalBarcodeCode: (u as any).originalBarcodeCode ?? u.barcodeCode,
        altCode: activeEq?.altCode ?? null,
        suggestedShelves: activeEq ? shelvesByGroupId.get(activeEq.id) ?? [] : [],
        categoryPath: categoryPaths.get(u.variant.product.categoryId) ?? [],
        suggestedWarehouseCategory: suggestWarehouseCategoryForGrade(u.qcGrade),
        latestRelease: u.qcReleaseItems[0]?.release ?? null,
      };
    });
  }

  async putawayUnits(user: AuthUser, ctx: AuditContext, dto: PutawayDto) {
    const canAct =
      user.permissions.includes('user.manage') ||
      user.permissions.includes('goods_receipt.write') ||
      user.permissions.includes('warehouse.handover') ||
      user.permissions.includes('warehouse.manage');
    if (!canAct) {
      throw new ForbiddenException('Rafa yerleştirme için depo yetkisi gerekir');
    }

    const unitIds = [...new Set(dto.unitIds)];
    const affectedVariantIds = new Set<string>();
    const result = await this.prisma.$transaction(async (tx) => {
      const loc = await tx.location.findUnique({
        where: { id: dto.targetLocationId },
        include: { warehouse: true },
      });
      if (!loc || !loc.isActive) {
        throw new BadRequestException('Hedef raf / lokasyon bulunamadı veya pasif');
      }

      const units = await tx.unit.findMany({ where: { id: { in: unitIds } } });
      if (units.length !== unitIds.length) {
        throw new NotFoundException('Seçilen cihazlardan biri bulunamadı');
      }

      const mismatches: { erpSerial: string; actualGrade: string | null; expectedGrade: string | null; reason: string }[] = [];
      for (const u of units) {
        if (u.qcGrade === 'E4' && loc.type !== 'SCRAP' && loc.warehouse?.category !== 'SCRAP') {
          mismatches.push({
            erpSerial: u.erpSerial.trim(),
            actualGrade: 'E4',
            expectedGrade: 'SCRAP',
            reason: 'E4 (Hurda) kalite derecesine sahip ürünler stoğa eklenemez; yalnızca Hurda (SCRAP) rafına alınabilir.',
          });
          continue;
        }
        const compat = checkShelfGradeCompatibility(
          u.qcGrade,
          loc.code,
          loc.targetGrade,
          loc.warehouse?.category,
          loc.type,
        );
        if (!compat.compatible) {
          mismatches.push({
            erpSerial: u.erpSerial.trim(),
            actualGrade: compat.actualGrade,
            expectedGrade: compat.expectedGrade,
            reason: compat.reason ?? 'Kalite derecesi uyuşmazlığı',
          });
        }
      }
      if (mismatches.length > 0) {
        throw new BadRequestException(
          mismatches.length === 1
            ? `${mismatches[0].reason} Ürün farklı dereceli rafa yerleştirilemez.`
            : `${mismatches.length} cihazın kalite derecesi hedef raf (${loc.code}) ile uyuşmuyor (Örn: ${mismatches[0].erpSerial} → Derece ${mismatches[0].actualGrade ?? '—'}). Ürün farklı dereceli rafa yerleştirilemez.`,
        );
      }

      const nextStatus = statusForPutawayLocation(loc.type);
      const moveType: MovementType = nextStatus === 'SCRAP' ? 'SCRAP' : 'TRANSFER';

      for (const u of units) {
        if (!canPutaway(u.status)) {
          throw new BadRequestException(
            `${u.erpSerial.trim()} rafa yerleştirme için uygun durumda değil (Durum: ${u.status})`,
          );
        }

        if (nextStatus === 'SELLABLE' || u.status === 'SELLABLE') {
          if (u.variantId) affectedVariantIds.add(u.variantId);
        }

        await tx.unit.update({
          where: { id: u.id },
          data: { status: nextStatus, locationId: loc.id },
        });

        const note =
          dto.note?.trim() ||
          `Rafa yerleştirildi (Derece ${u.qcGrade ?? '—'}) → ${loc.warehouse.code ?? loc.warehouse.name} / ${loc.code}`;

        await tx.stockMovement.create({
          data: {
            unitId: u.id,
            type: moveType,
            fromLocationId: u.locationId,
            toLocationId: loc.id,
            userId: user.id,
            refType: 'PUTAWAY',
            note,
          },
        });

        await this.event(tx, {
          actorId: user.id,
          eventType: 'UNIT_PUTAWAY',
          unitId: u.id,
          note,
          data: { locationId: loc.id, locationCode: loc.code, warehouseName: loc.warehouse.name, nextStatus },
        });
      }

      await this.audit.log(
        ctx,
        'UNIT_PUTAWAY',
        'Location',
        loc.id,
        undefined,
        { unitIds, targetLocationId: loc.id, nextStatus },
        tx,
      );

      const currentOccupancy =
        typeof tx.unit.count === 'function'
          ? await tx.unit.count({
            where: { locationId: loc.id, status: { notIn: ['SOLD', 'SCRAP'] } },
          })
          : units.length;
      const capacity = loc.capacity ?? null;
      const isOverCapacity = capacity != null && currentOccupancy > capacity;
      const overflowCount = capacity != null ? Math.max(0, currentOccupancy - capacity) : 0;

      return {
        ok: true,
        count: units.length,
        locationCode: loc.code,
        warehouseName: loc.warehouse.name,
        nextStatus,
        currentOccupancy,
        capacity,
        isOverCapacity,
        overflowCount,
      };
    });

    await this.notifyMarketplaceStockSync([...affectedVariantIds], ctx);
    return result;
  }

  async scanPutawayUnit(user: AuthUser, ctx: AuditContext, dto: ScanPutawayUnitDto) {
    const canAct =
      user.permissions.includes('user.manage') ||
      user.permissions.includes('goods_receipt.write') ||
      user.permissions.includes('warehouse.handover') ||
      user.permissions.includes('warehouse.manage');
    if (!canAct) {
      throw new ForbiddenException('Rafa yerleştirme için depo yetkisi gerekir');
    }

    const clean = dto.barcode.trim();
    if (!clean) {
      throw new BadRequestException('Barkod veya ERP seri numarası boş olamaz');
    }

    let affectedVariantId: string | null = null;
    const result = await this.prisma.$transaction(async (tx) => {
      const loc = await tx.location.findUnique({
        where: { id: dto.targetLocationId },
        include: { warehouse: true },
      });
      if (!loc || !loc.isActive) {
        throw new BadRequestException('Hedef raf / lokasyon bulunamadı veya pasif');
      }

      const unitInclude = {
        location: { include: { warehouse: true } },
        variant: {
          include: {
            product: { select: { id: true, name: true, model: true } },
            barcodes: { orderBy: { isPrimary: 'desc' as const }, take: 3 },
            equivalenceGroup: { select: { id: true, altCode: true, status: true } },
          },
        },
      };

      // 1) Önce tam ERP seri eşleşmesi ara
      let unit = await tx.unit.findFirst({
        where: {
          erpSerial: { equals: clean, mode: 'insensitive' },
        },
        include: unitInclude,
      });

      // 2) ERP seri değilse (EAN barkodu / SKU / TCH-ALT okutulduysa) önce yerleştirme bekleyen kuyrukta ara
      if (!unit) {
        unit = await tx.unit.findFirst({
          where: {
            status: 'SELLABLE_PENDING_PUTAWAY',
            OR: [
              { barcodeCode: { equals: clean, mode: 'insensitive' } },
              { originalBarcodeCode: { equals: clean, mode: 'insensitive' } },
              { variant: { sku: { equals: clean, mode: 'insensitive' } } },
              { variant: { barcodes: { some: { code: { equals: clean, mode: 'insensitive' } } } } },
              { variant: { equivalenceGroup: { altCode: { equals: clean, mode: 'insensitive' } } } },
            ],
          },
          orderBy: { updatedAt: 'desc' },
          include: unitInclude,
        });
      }

      // 3) Kuyrukta yoksa başka bir rafta bulunan (taşınabilir SELLABLE) cihazlar arasında ara
      if (!unit) {
        unit = await tx.unit.findFirst({
          where: {
            status: 'SELLABLE',
            locationId: { not: loc.id },
            OR: [
              { barcodeCode: { equals: clean, mode: 'insensitive' } },
              { originalBarcodeCode: { equals: clean, mode: 'insensitive' } },
              { variant: { sku: { equals: clean, mode: 'insensitive' } } },
              { variant: { barcodes: { some: { code: { equals: clean, mode: 'insensitive' } } } } },
              { variant: { equivalenceGroup: { altCode: { equals: clean, mode: 'insensitive' } } } },
            ],
          },
          orderBy: { updatedAt: 'desc' },
          include: unitInclude,
        });
      }

      if (!unit) {
        throw new NotFoundException(
          `Rafa yerleştirilebilir veya taşınabilir cihaz bulunamadı: "${clean}"`,
        );
      }

      if (!canPutaway(unit.status)) {
        throw new BadRequestException(
          `${unit.erpSerial.trim()} rafa yerleştirme için uygun durumda değil (Mevcut Durum: ${unit.status})`,
        );
      }

      const nextStatus = statusForPutawayLocation(loc.type);

      if (unit.locationId === loc.id && unit.status === nextStatus) {
        throw new ConflictException(
          `${unit.erpSerial.trim()} (${unit.variant.product.name}) zaten ${loc.code} rafında bulunuyor.`,
        );
      }

      // Kalite derecesi / raf uyumu kontrolü (katı kural: derece uyuşmuyorsa kesinlikle yerleştirilmez)
      const compat = checkShelfGradeCompatibility(
        unit.qcGrade,
        loc.code,
        loc.targetGrade,
        loc.warehouse.category,
        loc.type,
      );

      if (!compat.compatible) {
        throw new BadRequestException(
          `${compat.reason ?? 'Kalite derecesi hedef raf ile uyuşmuyor.'} Ürün farklı dereceli rafa yerleştirilemez.`,
        );
      }

      const wasRelocated =
        unit.locationId != null && unit.locationId !== loc.id && unit.status === 'SELLABLE';
      const previousLocationCode = unit.location?.code ?? null;
      const previousWarehouseName = unit.location?.warehouse?.name ?? null;
      const moveType: MovementType = nextStatus === 'SCRAP' ? 'SCRAP' : 'TRANSFER';
      if (nextStatus === 'SELLABLE' || unit.status === 'SELLABLE') {
        affectedVariantId = unit.variantId;
      }

      await tx.unit.update({
        where: { id: unit.id },
        data: { status: nextStatus, locationId: loc.id },
      });

      const defaultNote = wasRelocated
        ? `Raf değişikliği (${previousLocationCode ?? 'Eski Raf'} → ${loc.code}) · Derece ${unit.qcGrade ?? '—'}`
        : `Seri barkod okutma ile ${loc.warehouse.code ?? loc.warehouse.name} / ${loc.code} rafına yerleştirildi (Derece ${unit.qcGrade ?? '—'})`;
      const note = dto.note?.trim() || defaultNote;

      await tx.stockMovement.create({
        data: {
          unitId: unit.id,
          type: moveType,
          fromLocationId: unit.locationId,
          toLocationId: loc.id,
          userId: user.id,
          refType: wasRelocated ? 'SHELF_RELOCATION' : 'PUTAWAY',
          note,
        },
      });

      await this.event(tx, {
        actorId: user.id,
        eventType: 'UNIT_PUTAWAY',
        unitId: unit.id,
        note,
        data: {
          locationId: loc.id,
          locationCode: loc.code,
          warehouseName: loc.warehouse.name,
          previousLocationCode,
          wasRelocated,
          nextStatus,
        },
      });

      await this.audit.log(
        ctx,
        wasRelocated ? 'UNIT_RELOCATE' : 'UNIT_PUTAWAY',
        'Location',
        loc.id,
        undefined,
        {
          unitId: unit.id,
          erpSerial: unit.erpSerial.trim(),
          fromLocationId: unit.locationId,
          targetLocationId: loc.id,
          wasRelocated,
        },
        tx,
      );

      const currentOccupancy =
        typeof tx.unit.count === 'function'
          ? await tx.unit.count({
            where: { locationId: loc.id, status: { notIn: ['SOLD', 'SCRAP'] } },
          })
          : 1;
      const capacity = loc.capacity ?? null;
      const isAtCapacity = capacity != null && currentOccupancy === capacity;
      const isOverCapacity = capacity != null && currentOccupancy > capacity;
      const overflowCount = capacity != null ? Math.max(0, currentOccupancy - capacity) : 0;

      return {
        ok: true,
        requiresConfirmation: false,
        wasRelocated,
        previousLocationCode,
        previousWarehouseName,
        unit: {
          id: unit.id,
          erpSerial: unit.erpSerial.trim(),
          barcodeCode: unit.barcodeCode,
          qcGrade: unit.qcGrade,
          qcNotes: unit.qcNotes,
          productName: unit.variant.product.name,
          productId: unit.variant.product.id,
          sku: unit.variant.sku,
          altCode:
            unit.variant.equivalenceGroup?.status === 'ACTIVE'
              ? unit.variant.equivalenceGroup.altCode
              : null,
          status: nextStatus,
        },
        location: {
          id: loc.id,
          code: loc.code,
          warehouseName: loc.warehouse.name,
          warehouseCode: loc.warehouse.code,
          capacity,
          targetGrade: loc.targetGrade ?? inferExpectedGradeForLocation(loc.code, loc.targetGrade),
          currentOccupancy,
          isAtCapacity,
          isOverCapacity,
          overflowCount,
        },
      };
    });

    if (affectedVariantId) {
      await this.notifyMarketplaceStockSync([affectedVariantId], ctx);
    }
    return result;
  }

  async undoPutawayUnits(user: AuthUser, ctx: AuditContext, dto: UndoPutawayDto) {
    const canAct =
      user.permissions.includes('user.manage') ||
      user.permissions.includes('goods_receipt.write') ||
      user.permissions.includes('warehouse.handover') ||
      user.permissions.includes('warehouse.manage');
    if (!canAct) {
      throw new ForbiddenException('Rafa yerleştirme geri alma işlemi için depo yetkisi gerekir');
    }

    const unitIds = [...new Set(dto.unitIds)];
    const affectedVariantIds = new Set<string>();
    const result = await this.prisma.$transaction(async (tx) => {
      const units = await tx.unit.findMany({
        where: { id: { in: unitIds } },
        include: { location: true },
      });
      if (units.length === 0) {
        throw new NotFoundException('Geri alınacak cihaz bulunamadı');
      }

      const stagingLoc = await tx.location.findFirst({
        where: { type: 'STAGING', isActive: true },
      });

      for (const u of units) {
        if (u.status !== 'SELLABLE' && u.status !== 'IN_SERVICE' && u.status !== 'RETURN_QUARANTINE') {
          throw new BadRequestException(
            `${u.erpSerial.trim()} raftan geri alınabilir durumda değil (Durum: ${u.status})`,
          );
        }

        if (u.status === 'SELLABLE' && u.variantId) {
          affectedVariantIds.add(u.variantId);
        }

        const prevLocId = u.locationId;
        const prevLocCode = u.location?.code ?? 'Raf';
        const fallbackLocId =
          stagingLoc && stagingLoc.id !== prevLocId ? stagingLoc.id : null;

        await tx.unit.update({
          where: { id: u.id },
          data: {
            status: 'SELLABLE_PENDING_PUTAWAY',
            locationId: fallbackLocId,
          },
        });

        const note =
          dto.note?.trim() ||
          `Rafa yerleştirme geri alındı (${prevLocCode} rafından çıkarıldı → yerleştirme kuyruğuna döndü)`;

        await tx.stockMovement.create({
          data: {
            unitId: u.id,
            type: 'TRANSFER',
            fromLocationId: prevLocId,
            toLocationId: fallbackLocId,
            userId: user.id,
            refType: 'PUTAWAY_UNDO',
            note,
          },
        });

        await this.event(tx, {
          actorId: user.id,
          eventType: 'UNIT_PUTAWAY',
          unitId: u.id,
          note,
          data: { undoneFromLocationId: prevLocId, undoneFromLocationCode: prevLocCode },
        });
      }

      await this.audit.log(
        ctx,
        'UNIT_PUTAWAY_UNDO',
        'Unit',
        unitIds[0],
        undefined,
        { unitIds },
        tx,
      );

      return { ok: true, count: units.length };
    });

    await this.notifyMarketplaceStockSync([...affectedVariantIds], ctx);
    return result;
  }

  async lookupUnitForShelfAudit(code: string) {
    const clean = (code || '').trim();
    if (!clean) {
      throw new BadRequestException('Sorgulanacak barkod veya ERP seri boş olamaz');
    }

    const unitInclude = {
      location: { include: { warehouse: true } },
      variant: {
        include: {
          product: { select: { id: true, name: true, model: true } },
          barcodes: { orderBy: { isPrimary: 'desc' as const }, take: 3 },
          equivalenceGroup: { select: { id: true, altCode: true, status: true } },
        },
      },
    };

    let unit = await this.prisma.unit.findFirst({
      where: { erpSerial: { equals: clean, mode: 'insensitive' } },
      include: unitInclude,
    });

    if (!unit) {
      unit = await this.prisma.unit.findFirst({
        where: {
          status: { notIn: ['SOLD', 'SCRAP'] },
          OR: [
            { barcodeCode: { equals: clean, mode: 'insensitive' } },
            { originalBarcodeCode: { equals: clean, mode: 'insensitive' } },
            { variant: { sku: { equals: clean, mode: 'insensitive' } } },
            { variant: { barcodes: { some: { code: { equals: clean, mode: 'insensitive' } } } } },
          ],
        },
        orderBy: { updatedAt: 'desc' },
        include: unitInclude,
      });
    }

    if (!unit) {
      return { found: false, unit: null };
    }

    return {
      found: true,
      unit: {
        id: unit.id,
        erpSerial: unit.erpSerial.trim(),
        barcodeCode: unit.barcodeCode,
        status: unit.status,
        qcGrade: unit.qcGrade,
        qcNotes: unit.qcNotes,
        productId: unit.variant.product.id,
        productName: unit.variant.product.name,
        sku: unit.variant.sku,
        locationId: unit.locationId,
        locationCode: unit.location?.code ?? null,
        warehouseName: unit.location?.warehouse?.name ?? null,
      },
    };
  }

  // ── Geçmiş QC Muayeneleri & Süreç Olayları ──
  async listCheckpoints(categoryId?: string, brandId?: string, productId?: string) {
    const where: any = {};
    if (categoryId) where.categoryId = categoryId;
    if (brandId) where.brandId = brandId;
    if (productId) where.productId = productId;
    const rows = await this.prisma.qcCheckpointTemplate.findMany({
      where,
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
    const catIds = [...new Set(rows.map((r) => r.categoryId).filter((x): x is string => Boolean(x)))];
    const brandIds = [...new Set(rows.map((r) => r.brandId).filter((x): x is string => Boolean(x)))];
    const [cats, brands] = await Promise.all([
      catIds.length ? this.prisma.category.findMany({ where: { id: { in: catIds } }, select: { id: true, name: true } }) : [],
      brandIds.length ? this.prisma.brand.findMany({ where: { id: { in: brandIds } }, select: { id: true, name: true } }) : [],
    ]);
    const catMap = new Map(cats.map((c) => [c.id, c.name]));
    const brandMap = new Map(brands.map((b) => [b.id, b.name]));
    return rows.map((r) => ({
      ...r,
      categoryName: r.categoryId ? catMap.get(r.categoryId) ?? r.categoryId : null,
      brandName: r.brandId ? brandMap.get(r.brandId) ?? r.brandId : null,
    }));
  }

  async getCheckpointsForProduct(categoryId?: string | null, brandId?: string | null) {
    const orConditions: any[] = [{ categoryId: null, brandId: null }];
    if (categoryId) {
      orConditions.push({ categoryId, brandId: null });
      if (brandId) {
        orConditions.push({ categoryId, brandId });
      }
    }
    return this.prisma.qcCheckpointTemplate.findMany({
      where: { isActive: true, OR: orConditions },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    });
  }

  async createCheckpoint(dto: {
    title: string;
    productId?: string | null;
    categoryId?: string | null;
    brandId?: string | null;
    inputType?: string;
    isRequired?: boolean;
    sortOrder?: number;
    status?: string;
  }) {
    if (!dto.title?.trim()) throw new BadRequestException('Checkpoint başlığı zorunludur');
    const st = dto.status || 'ACTIVE';
    return this.prisma.qcCheckpointTemplate.create({
      data: {
        title: dto.title.trim(),
        productId: dto.productId || null,
        categoryId: dto.categoryId || null,
        brandId: dto.brandId || null,
        inputType: dto.inputType || 'BOOLEAN',
        isRequired: dto.isRequired ?? true,
        sortOrder: dto.sortOrder ?? 0,
        status: st,
        isActive: st === 'ACTIVE',
      },
    });
  }

  async updateCheckpoint(
    id: string,
    dto: { title?: string; isRequired?: boolean; isActive?: boolean; sortOrder?: number },
  ) {
    return this.prisma.qcCheckpointTemplate.update({
      where: { id },
      data: {
        ...(dto.title !== undefined ? { title: dto.title.trim() } : {}),
        ...(dto.isRequired !== undefined ? { isRequired: dto.isRequired } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        ...(dto.sortOrder !== undefined ? { sortOrder: dto.sortOrder } : {}),
      },
    });
  }

  async deleteCheckpoint(id: string) {
    return this.prisma.qcCheckpointTemplate.delete({ where: { id } });
  }

  /** Aynı kategori ve markadaki benzer ürünleri listeler (yönetici onaylı checkpoint yayma için) */
  async getSimilarProductsForCheckpoints(productId: string) {
    const prod = await this.prisma.product.findUnique({
      where: { id: productId },
      select: { id: true, categoryId: true, brandId: true },
    });
    if (!prod) throw new NotFoundException('Ürün bulunamadı');
    return this.prisma.product.findMany({
      where: {
        id: { not: productId },
        categoryId: prod.categoryId,
        brandId: prod.brandId,
      },
      select: { id: true, name: true, model: true },
      orderBy: { name: 'asc' },
      take: 30,
    });
  }

  /** Ürüne özel aktif checkpointleri seçilen benzer ürünlere tekrar oluşturmadan kopyalar */
  async copyCheckpointsToSimilar(sourceProductId: string, targetProductIds: string[]) {
    const targets = [...new Set(targetProductIds ?? [])].filter((id) => id && id !== sourceProductId);
    if (targets.length === 0) throw new BadRequestException('En az 1 hedef ürün seçilmelidir');
    const sourceCps = await this.prisma.qcCheckpointTemplate.findMany({
      where: { productId: sourceProductId, isActive: true },
      orderBy: { sortOrder: 'asc' },
    });
    if (sourceCps.length === 0) {
      throw new BadRequestException('Kaynak üründe aktif checkpoint bulunamadı (önce şemayı onaylayın)');
    }
    let copiedCount = 0;
    for (const targetId of targets) {
      const existing = await this.prisma.qcCheckpointTemplate.findMany({
        where: { productId: targetId },
        select: { title: true },
      });
      const normSet = new Set(existing.map((e) => e.title.trim().toLowerCase()));
      for (const cp of sourceCps) {
        if (normSet.has(cp.title.trim().toLowerCase())) continue;
        await this.prisma.qcCheckpointTemplate.create({
          data: {
            title: cp.title,
            productId: targetId,
            inputType: cp.inputType,
            isRequired: cp.isRequired,
            sortOrder: cp.sortOrder,
            status: 'ACTIVE',
            isActive: true,
          },
        });
        copiedCount += 1;
      }
    }
    return { copiedCount, targetProductCount: targets.length };
  }

  // ─── İnteraktif Parça Şeması, Sarf Stok & E4 Geri Kazanım (Faz 1) ──────

  async getProductSchema(productId: string) {
    const schema = await this.prisma.productSchema.findFirst({
      where: { productId, isActive: true },
      orderBy: { version: 'desc' },
      include: {
        parts: {
          orderBy: [{ sequenceOrder: 'asc' }, { partCode: 'asc' }],
          include: {
            stocks: true,
            compatibilities: {
              include: {
                group: {
                  include: {
                    parts: {
                      include: {
                        schemaPart: { include: { stocks: true } },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    if (!schema) return null;
    const gridCols = Math.min(4, Math.max(2, Math.ceil(Math.sqrt(schema.parts.length || 1))));
    const gridRows = Math.ceil((schema.parts.length || 1) / gridCols);
    return {
      ...schema,
      gridCols,
      gridRows,
      parts: schema.parts.map((pt) => {
        const compatibleStock = pt.compatibilities.reduce(
          (s, c) =>
            s +
            c.group.parts.reduce(
              (ps, gp) =>
                gp.schemaPartId === pt.id
                  ? ps
                  : ps + gp.schemaPart.stocks.reduce((ss, st) => ss + st.quantityAvailable, 0),
              0,
            ),
          0,
        );
        return { ...pt, compatibleStock };
      }),
    };
  }

  async createProductSchema(dto: { productId: string; baseImageUrl: string; sourceType?: string }) {
    if (!dto.baseImageUrl?.trim()) throw new BadRequestException('Şema görsel URL zorunludur');
    return this.prisma.$transaction(async (tx) => {
      const latest = await tx.productSchema.findFirst({
        where: { productId: dto.productId },
        orderBy: { version: 'desc' },
        select: { version: true },
      });
      const nextVer = (latest?.version ?? 0) + 1;
      await tx.productSchema.updateMany({
        where: { productId: dto.productId, isActive: true },
        data: { isActive: false },
      });
      await tx.product.update({
        where: { id: dto.productId },
        data: { isModular: true, qcMethod: 'COMPONENT_BASED' },
      });
      return tx.productSchema.create({
        data: {
          productId: dto.productId,
          version: nextVer,
          baseImageUrl: dto.baseImageUrl.trim(),
          sourceType: dto.sourceType || 'MANUAL',
          status: 'DRAFT',
          isActive: true,
        },
        include: { parts: true },
      });
    });
  }

  async verifyProductSchema(schemaId: string) {
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.productSchema.update({
        where: { id: schemaId },
        data: { status: 'VERIFIED' },
      });
      await tx.qcCheckpointTemplate.updateMany({
        where: { productId: updated.productId, status: 'DRAFT' },
        data: { status: 'ACTIVE', isActive: true },
      });
      return updated;
    });
  }

  async deleteProductSchema(schemaId: string) {
    return this.prisma.productSchema.delete({
      where: { id: schemaId },
    });
  }

  /** AI destekli (Gemini) veya ürün görseli tabanlı otomatik parça şeması üretir ve ürün kartına bağlar */
  async generateAiProductSchema(productId: string, forceNewVersion = false) {
    const existing = await this.getProductSchema(productId);
    if (existing && !forceNewVersion) return existing;
    const nextVersion = existing ? existing.version + 1 : 1;

    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      include: { brand: { select: { name: true } }, category: { select: { name: true } } },
    });
    if (!product) throw new NotFoundException('Ürün bulunamadı');

    let baseImageUrl = product.imageUrl || product.images?.[0] || '/placeholder-product.png';
    let parts: { partCode: string; partName: string; coordX: number; coordY: number; isSalvageable: boolean }[] = [];
    let isModular = true;
    let aiMeta: any = { mode: 'FALLBACK' };

    const apiKey = process.env.GEMINI_API_KEY;
    if (apiKey) {
      try {
        // Adım 1 & 2: Google Search Grounding ile Modülerlik + Parça Ağacı Çıkarımı
        const prompt = `Sen bir elektronik/ev aletleri teknik servis uzmanısın.
Ürün: "${product.name}" | Marka: "${product.brand?.name ?? ''}" | Kategori: "${product.category?.name ?? ''}"
Bu ürünün tamir edilebilir veya E4 hurdadan kurtarılabilir modüler parçalarını JSON olarak döndür:
{
  "is_modular": true/false,
  "parts": [
    { "partCode": "A1", "partName": "Parça Adı", "coordX": 50, "coordY": 40, "isSalvageable": true }
  ]
}
Sadece geçerli JSON döndür. En fazla 6 temel parça yaz.`;
        const res = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{ parts: [{ text: prompt }] }],
              generationConfig: { responseMimeType: 'application/json' },
            }),
            signal: AbortSignal.timeout(20000),
          },
        );
        if (res.ok) {
          const json: any = await res.json();
          const txt = json?.candidates?.[0]?.content?.parts?.[0]?.text;
          if (txt) {
            const parsed = JSON.parse(txt);
            isModular = Boolean(parsed.is_modular ?? true);
            if (Array.isArray(parsed.parts)) {
              parts = parsed.parts.slice(0, 8).map((p: any, idx: number) => ({
                partCode: String(p.partCode || `A${idx + 1}`).slice(0, 10).toUpperCase(),
                partName: String(p.partName || `Parça ${idx + 1}`).slice(0, 140),
                coordX: Math.min(92, Math.max(8, Number(p.coordX) || 25 + (idx % 3) * 25)),
                coordY: Math.min(92, Math.max(8, Number(p.coordY) || 25 + Math.floor(idx / 3) * 30)),
                isSalvageable: p.isSalvageable !== false,
              }));
            }
            aiMeta = { mode: 'GEMINI_FLASH_GROUNDED', raw: parsed };
          }
        }

        // Adım 3: Yazısız Patlatılmış Görsel Üretimi (gemini-2.5-flash-image) + Adım 4: Vision Grounding
        if (isModular && parts.length > 0) {
          const imgPrompt = `Create a clean, isometric exploded-view technical illustration of "${product.brand?.name ?? ''} ${product.name}". Separate all main components and detachable spare parts floating neatly in alignment on a solid light-gray (#F4F5F7) studio background. CRITICAL RULE: Do NOT include any text, letters, numbers, labels, arrows, dashed lines, or watermarks anywhere in the image. Purely visual components only.`;
          const imgRes = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent?key=${encodeURIComponent(apiKey)}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                contents: [{ parts: [{ text: imgPrompt }] }],
                generationConfig: { responseModalities: ['IMAGE'] },
              }),
            },
          );
          if (imgRes.ok) {
            const imgJson: any = await imgRes.json();
            const imgPart = imgJson?.candidates?.[0]?.content?.parts?.find((p: any) => p?.inlineData?.data);
            const b64 = imgPart?.inlineData?.data;
            const mime = imgPart?.inlineData?.mimeType || 'image/png';
            const ext = mime.includes('jpeg') || mime.includes('jpg') ? 'jpg' : mime.includes('webp') ? 'webp' : 'png';
            if (b64) {
              const fsMod = await import('fs');
              const pathMod = await import('path');
              const schemasDir = pathMod.join(process.cwd(), 'uploads', 'schemas');
              fsMod.mkdirSync(schemasDir, { recursive: true });
              const fileName = `${productId}-v${nextVersion}.${ext}`;
              fsMod.writeFileSync(pathMod.join(schemasDir, fileName), Buffer.from(b64, 'base64'));
              baseImageUrl = `/api/uploads/schemas/${fileName}`;
              aiMeta.imageGenerated = true;

              // Adım 4: Vision Grounding ile görsel üzerinden kesin pin koordinatları
              const visionPrompt = `Analyze the provided exploded-view image and match each part from this list to its exact visual component center (x, y) as percentages from 0.0 to 100.0 relative to top-left: ${JSON.stringify(parts.map((p) => ({ partCode: p.partCode, partName: p.partName })))}. Return JSON: { "coordinates": [ { "partCode": "A1", "coordX": 45.5, "coordY": 30.0 } ] }`;
              const visRes = await fetch(
                `https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
                {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({
                    contents: [
                      {
                        parts: [
                          { inlineData: { mimeType: mime, data: b64 } },
                          { text: visionPrompt },
                        ],
                      },
                    ],
                    generationConfig: { responseMimeType: 'application/json' },
                  }),
                },
              );
              if (visRes.ok) {
                const visJson: any = await visRes.json();
                const visTxt = visJson?.candidates?.[0]?.content?.parts?.[0]?.text;
                if (visTxt) {
                  const visParsed = JSON.parse(visTxt);
                  const coordMap = new Map<string, { x: number; y: number }>();
                  for (const c of visParsed?.coordinates ?? []) {
                    if (c.partCode) {
                      coordMap.set(String(c.partCode).toUpperCase(), {
                        x: Math.min(92, Math.max(8, Number(c.coordX) || 50)),
                        y: Math.min(92, Math.max(8, Number(c.coordY) || 50)),
                      });
                    }
                  }
                  parts = parts.map((p) => {
                    const hit = coordMap.get(p.partCode);
                    return hit ? { ...p, coordX: hit.x, coordY: hit.y } : p;
                  });
                  aiMeta.visionGrounded = true;
                }
              }
            } else {
              aiMeta.imageError = 'No inlineData returned from gemini-2.5-flash-image';
            }
          } else {
            aiMeta.imageError = `HTTP ${imgRes.status}: ${await imgRes.text().catch(() => '')}`;
          }
        }
      } catch (err) {
        aiMeta.error = (err as Error).message;
      }
    }

    if (!isModular) {
      await this.prisma.product.update({
        where: { id: productId },
        data: { isModular: false, qcMethod: 'FUNCTIONAL' },
      });
      return null;
    }

    if (parts.length === 0) {
      parts = this.buildSmartFallbackParts(product.name, product.category?.name ?? '');
    }

    try {
      return await this.prisma.$transaction(async (tx) => {
        if (existing) {
          await tx.productSchema.updateMany({
            where: { productId, isActive: true },
            data: { isActive: false },
          });
        }
        await tx.product.update({
          where: { id: productId },
          data: { isModular: true, qcMethod: 'COMPONENT_BASED' },
        });
        const created = await tx.productSchema.create({
          data: {
            productId,
            version: nextVersion,
            baseImageUrl,
            sourceType: 'AI_GENERATED',
            status: 'DRAFT',
            isActive: true,
            aiMetadata: aiMeta,
            parts: { create: parts },
          },
          include: {
            parts: {
              orderBy: { partCode: 'asc' },
              include: { stocks: true, compatibilities: { include: { group: true } } },
            },
          },
        });
        return created;
      });
    } catch {
      return this.getProductSchema(productId);
    }
  }

  private buildSmartFallbackParts(
    productName: string,
    categoryName: string,
  ): { partCode: string; partName: string; coordX: number; coordY: number; isSalvageable: boolean }[] {
    const text = `${productName} ${categoryName}`.toLowerCase();
    if (/kulakl|buds|airpods|tws|headphone|hoparl|speaker|jbl/.test(text)) {
      return [
        { partCode: 'A1', partName: 'Ana Gövde / Dış Kasa', coordX: 50, coordY: 30, isSalvageable: true },
        { partCode: 'A2', partName: 'Hoparlör Sürücüsü / Diyafram', coordX: 28, coordY: 55, isSalvageable: true },
        { partCode: 'B1', partName: 'Dahili Batarya / Şarj Devresi', coordX: 72, coordY: 55, isSalvageable: true },
        { partCode: 'B2', partName: 'Şarj Portu / Tuş Takımı / Kutu Kapağı', coordX: 50, coordY: 78, isSalvageable: true },
      ];
    }
    if (/kahve|espresso|çay|kettle|su ısıt/.test(text)) {
      return [
        { partCode: 'A1', partName: 'Su Haznesi', coordX: 25, coordY: 35, isSalvageable: true },
        { partCode: 'A2', partName: 'Su Haznesi Kapağı', coordX: 25, coordY: 16, isSalvageable: true },
        { partCode: 'B1', partName: 'Damlama Tepsisi & Izgara', coordX: 70, coordY: 78, isSalvageable: true },
        { partCode: 'B2', partName: 'Portafiltre / Öğütücü / Demleme Grubu', coordX: 55, coordY: 48, isSalvageable: true },
        { partCode: 'C1', partName: 'Isıtıcı Pompa / Anakart', coordX: 72, coordY: 32, isSalvageable: true },
      ];
    }
    if (/süpürge|robot|vacuum|dyson|roborock/.test(text)) {
      return [
        { partCode: 'A1', partName: 'Toz Haznesi & HEPA Filtre', coordX: 30, coordY: 35, isSalvageable: true },
        { partCode: 'A2', partName: 'Ana Fırça & Yan Fırça Modülü', coordX: 50, coordY: 75, isSalvageable: true },
        { partCode: 'B1', partName: 'Batarya Paketi', coordX: 72, coordY: 45, isSalvageable: true },
        { partCode: 'B2', partName: 'Tekerlek & Sensör / Lazer Kulesi', coordX: 50, coordY: 25, isSalvageable: true },
        { partCode: 'C1', partName: 'Şarj İstasyonu / Adaptör', coordX: 80, coordY: 75, isSalvageable: true },
      ];
    }
    if (/telefon|iphone|samsung|android|tablet|ipad/.test(text)) {
      return [
        { partCode: 'A1', partName: 'Ekran & Dokunmatik Panel', coordX: 35, coordY: 40, isSalvageable: true },
        { partCode: 'A2', partName: 'Arka Kapak / Kasa Çerçevesi', coordX: 68, coordY: 40, isSalvageable: true },
        { partCode: 'B1', partName: 'Batarya', coordX: 50, coordY: 65, isSalvageable: true },
        { partCode: 'B2', partName: 'Kamera Modülü / Hoparlör / Şarj Soketi', coordX: 50, coordY: 22, isSalvageable: true },
      ];
    }
    return [
      { partCode: 'A1', partName: 'Ana Gövde / Dış Kasa', coordX: 50, coordY: 32, isSalvageable: true },
      { partCode: 'A2', partName: 'Motor / Güç & Kontrol Kartı', coordX: 32, coordY: 62, isSalvageable: true },
      { partCode: 'B1', partName: 'Çıkarılabilir Hazne / Başlık / Kapak', coordX: 68, coordY: 62, isSalvageable: true },
      { partCode: 'B2', partName: 'Güç Kablosu / Adaptör / Aksesuar', coordX: 50, coordY: 82, isSalvageable: true },
    ];
  }

  /** Kullanıcının manuel yüklediği teknik/patlatılmış şema görselini kaydeder ve Gemini Vision ile üzerindeki parçaları/numaraları otomatik okur */
  async uploadAndAnalyzeProductSchema(productId: string, imageBase64: string, mimeType = 'image/png') {
    if (!imageBase64?.trim()) throw new BadRequestException('Şema görseli boş olamaz');
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      include: { category: { select: { name: true } } },
    });
    if (!product) throw new NotFoundException('Ürün bulunamadı');

    const latest = await this.prisma.productSchema.findFirst({
      where: { productId },
      orderBy: { version: 'desc' },
      select: { version: true },
    });
    const nextVersion = (latest?.version ?? 0) + 1;

    const cleanB64 = imageBase64.replace(/^data:[^;]+;base64,/, '');
    const ext = mimeType.includes('jpeg') || mimeType.includes('jpg') ? 'jpg' : mimeType.includes('webp') ? 'webp' : 'png';
    const fsMod = await import('fs');
    const pathMod = await import('path');
    const schemasDir = pathMod.join(process.cwd(), 'uploads', 'schemas');
    fsMod.mkdirSync(schemasDir, { recursive: true });
    const fileName = `${productId}-v${nextVersion}.${ext}`;
    fsMod.writeFileSync(pathMod.join(schemasDir, fileName), Buffer.from(cleanB64, 'base64'));
    const baseImageUrl = `/api/uploads/schemas/${fileName}`;

    let parts: NormalizedSchemaCell[] = [];
    let aiCheckpoints: string[] = [];
    let aiMeta: any = { mode: 'MANUAL_UPLOAD' };

    const apiKey = process.env.GEMINI_API_KEY;
    if (apiKey) {
      try {
        const userPrompt = `Ürün: "${product.name}" (Kategori: "${product.category?.name ?? 'Genel'}").
Görseldeki tüm parça/aksesuar ve dış kasa açısı hücrelerini 0-1000 bounding box koordinatlarıyla tespit et, sıra numarası ver, sarf/yedek/dış kasa olarak sınıflandır ve bu ürün için 4-5 adet kısa fonksiyonel test sorusu öner.`;
        let visRes: Response | null = null;
        for (const modelName of ['gemini-2.5-flash', 'gemini-3.5-flash-lite', 'gemini-3-flash-preview', 'gemini-3.8-flash']) {
          try {
            const candidateRes = await fetch(
              `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(apiKey)}`,
              {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  systemInstruction: {
                    parts: [{ text: GEMINI_SCHEMA_SYSTEM_PROMPT }],
                  },
                  contents: [
                    {
                      parts: [
                        { inlineData: { mimeType, data: cleanB64 } },
                        { text: userPrompt },
                      ],
                    },
                  ],
                  generationConfig: {
                    temperature: 0.1,
                    responseMimeType: 'application/json',
                    responseSchema: GEMINI_SCHEMA_RESPONSE_SCHEMA,
                  },
                }),
                signal: AbortSignal.timeout(20000),
              },
            );
            if (candidateRes.ok) {
              visRes = candidateRes;
              break;
            }
          } catch {
            // Try next model
          }
        }
        if (visRes && visRes.ok) {
          const visJson: any = await visRes.json();
          const visTxt = visJson?.candidates?.[0]?.content?.parts?.[0]?.text;
          if (visTxt) {
            const parsed = JSON.parse(visTxt);
            const normalized = normalizeGeminiSchemaCells(parsed, 60);
            if (normalized.length > 0) {
              parts = normalized;
              aiMeta = {
                mode: 'MANUAL_UPLOAD_STRUCTURED_BBOX',
                count: parts.length,
                summary: parsed.schemaSummary ?? null,
              };
            }
            const cpSource = Array.isArray(parsed.suggestedFunctionalCheckpoints)
              ? parsed.suggestedFunctionalCheckpoints
              : Array.isArray(parsed.checkpoints)
                ? parsed.checkpoints
                : [];
            if (cpSource.length > 0) {
              aiCheckpoints = cpSource
                .map((c: unknown) => String(c || '').trim())
                .filter((c: string) => c.length >= 4)
                .slice(0, 6);
            }
          }
        }
      } catch (err) {
        aiMeta.visionError = (err as Error).message;
      }
    }

    if (parts.length === 0) {
      const fb = this.buildSmartFallbackParts(product.name, product.category?.name ?? '');
      parts = normalizeGeminiSchemaCells({ parts: fb }, 60);
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.productSchema.updateMany({
        where: { productId, isActive: true },
        data: { isActive: false },
      });
      await tx.product.update({
        where: { id: productId },
        data: { isModular: true, qcMethod: 'COMPONENT_BASED' },
      });
      const createdSchema = await tx.productSchema.create({
        data: {
          productId,
          version: nextVersion,
          baseImageUrl,
          sourceType: 'MANUAL',
          status: 'DRAFT',
          isActive: true,
          aiMetadata: aiMeta,
          parts: { create: parts },
        },
        include: {
          parts: {
            orderBy: [{ sequenceOrder: 'asc' }, { partCode: 'asc' }],
            include: { stocks: true, compatibilities: { include: { group: true } } },
          },
        },
      });

      // Dış kasa açısı olmayan (sarf/yedek parça) hücreleri Sarf Malzeme Listesine (0 stokla) kaydet
      for (let idx = 0; idx < createdSchema.parts.length; idx++) {
        const sp = createdSchema.parts[idx];
        if (sp.partType === 'CHASSIS_ANGLE') continue;
        await tx.sparePartInventory.upsert({
          where: { schemaPartId_warehouseLocation: { schemaPartId: sp.id, warehouseLocation: 'SARF-GENEL' } },
          create: { schemaPartId: sp.id, warehouseLocation: 'SARF-GENEL', quantityAvailable: 0 },
          update: {},
        });
      }

      // AI tarafından çıkarılan fonksiyonel checkpointleri TASLAK (DRAFT) olarak kaydet (şema onaylanınca aktifleşir)
      const cpList =
        aiCheckpoints.length > 0
          ? aiCheckpoints
          : [
              'Cihaz elektrik alıp açılıyor, tuş/ekran paneli tepki veriyor mu?',
              'Ana işlevini (ısıtma / öğütme / motor / ses / çekim) sorunsuz yapıyor mu?',
              'Çalışma sırasında anormal ses, koku veya sızıntı/kaçak yok mu?',
              'Hareketli parçalar, kilit mandalları ve kapaklar tam oturuyor mu?',
            ];
      for (let idx = 0; idx < cpList.length; idx++) {
        const cpTitle = cpList[idx].slice(0, 200);
        const existsCp = await tx.qcCheckpointTemplate.findFirst({
          where: { title: cpTitle, productId },
          select: { id: true },
        });
        if (!existsCp) {
          await tx.qcCheckpointTemplate.create({
            data: {
              title: cpTitle,
              productId,
              status: 'DRAFT',
              isActive: false,
              isRequired: true,
              sortOrder: 100 + idx,
            },
          });
        }
      }

      return createdSchema;
    });
  }

  async addSchemaPart(
    schemaId: string,
    dto: {
      partCode: string;
      partName: string;
      coordX: number;
      coordY: number;
      targetX?: number | null;
      targetY?: number | null;
      isSalvageable?: boolean;
      parentPartId?: string | null;
      sequenceOrder?: number;
      partType?: string;
      consumableSubType?: string | null;
      allowMissing?: boolean;
      bboxYmin?: number | null;
      bboxXmin?: number | null;
      bboxYmax?: number | null;
      bboxXmax?: number | null;
    },
  ) {
    if (!dto.partCode?.trim() || !dto.partName?.trim()) {
      throw new BadRequestException('Parça kodu ve parça adı zorunludur');
    }
    const partType =
      dto.partType === 'CHASSIS_ANGLE' || dto.partType === 'ACCESSORY_CONSUMABLE' || dto.partType === 'SPARE_PART'
        ? dto.partType
        : 'SPARE_PART';
    const isChassis = partType === 'CHASSIS_ANGLE';
    return this.prisma.schemaPart.create({
      data: {
        schemaId,
        partCode: dto.partCode.trim().toUpperCase(),
        partName: dto.partName.trim(),
        coordX: dto.coordX,
        coordY: dto.coordY,
        targetX: dto.targetX ?? null,
        targetY: dto.targetY ?? null,
        sequenceOrder: dto.sequenceOrder ?? 0,
        partType,
        consumableSubType: isChassis ? 'NONE' : dto.consumableSubType ?? null,
        allowMissing: isChassis ? false : dto.allowMissing ?? true,
        isSalvageable: isChassis ? false : dto.isSalvageable ?? true,
        parentPartId: dto.parentPartId || null,
        bboxYmin: dto.bboxYmin ?? null,
        bboxXmin: dto.bboxXmin ?? null,
        bboxYmax: dto.bboxYmax ?? null,
        bboxXmax: dto.bboxXmax ?? null,
      },
    });
  }

  async updateSchemaPart(
    partId: string,
    dto: {
      partName?: string;
      coordX?: number;
      coordY?: number;
      targetX?: number | null;
      targetY?: number | null;
      isSalvageable?: boolean;
      sequenceOrder?: number;
      partType?: string;
      consumableSubType?: string | null;
      allowMissing?: boolean;
      bboxYmin?: number | null;
      bboxXmin?: number | null;
      bboxYmax?: number | null;
      bboxXmax?: number | null;
    },
  ) {
    const validType =
      dto.partType === 'CHASSIS_ANGLE' || dto.partType === 'ACCESSORY_CONSUMABLE' || dto.partType === 'SPARE_PART'
        ? dto.partType
        : undefined;
    const isChassis = validType === 'CHASSIS_ANGLE';
    return this.prisma.schemaPart.update({
      where: { id: partId },
      data: {
        ...(dto.partName !== undefined ? { partName: dto.partName.trim() } : {}),
        ...(dto.coordX !== undefined ? { coordX: dto.coordX } : {}),
        ...(dto.coordY !== undefined ? { coordY: dto.coordY } : {}),
        ...(dto.targetX !== undefined ? { targetX: dto.targetX } : {}),
        ...(dto.targetY !== undefined ? { targetY: dto.targetY } : {}),
        ...(dto.sequenceOrder !== undefined ? { sequenceOrder: dto.sequenceOrder } : {}),
        ...(validType !== undefined ? { partType: validType } : {}),
        ...(dto.consumableSubType !== undefined ? { consumableSubType: dto.consumableSubType } : {}),
        ...(isChassis
          ? { allowMissing: false, isSalvageable: false }
          : {
              ...(dto.allowMissing !== undefined ? { allowMissing: dto.allowMissing } : {}),
              ...(dto.isSalvageable !== undefined ? { isSalvageable: dto.isSalvageable } : {}),
            }),
        ...(dto.bboxYmin !== undefined ? { bboxYmin: dto.bboxYmin } : {}),
        ...(dto.bboxXmin !== undefined ? { bboxXmin: dto.bboxXmin } : {}),
        ...(dto.bboxYmax !== undefined ? { bboxYmax: dto.bboxYmax } : {}),
        ...(dto.bboxXmax !== undefined ? { bboxXmax: dto.bboxXmax } : {}),
      },
    });
  }

  async deleteSchemaPart(partId: string) {
    return this.prisma.schemaPart.delete({ where: { id: partId } });
  }

  /** Aynı markadaki diğer ürünlerin parçalarıyla anlamsal/vektör (text-embedding-004 veya token) benzerlik önerisi */
  async suggestCompatibleParts(partId: string) {
    const part = await this.prisma.schemaPart.findUnique({
      where: { id: partId },
      include: { schema: { include: { product: { include: { brand: true } } } } },
    });
    if (!part) throw new NotFoundException('Parça bulunamadı');

    const candidates = await this.prisma.schemaPart.findMany({
      where: {
        id: { not: partId },
        schema: {
          productId: { not: part.schema.productId },
          product: { brandId: part.schema.product.brandId },
        },
      },
      include: { schema: { include: { product: { select: { id: true, name: true } } } } },
      take: 40,
    });
    if (candidates.length === 0) return [];

    const apiKey = process.env.GEMINI_API_KEY;
    if (apiKey) {
      try {
        const embed = async (text: string): Promise<number[] | null> => {
          const r = await fetch(
            `https://generativelanguage.googleapis.com/v1beta/models/text-embedding-004:embedContent?key=${encodeURIComponent(apiKey)}`,
            {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ content: { parts: [{ text }] } }),
            },
          );
          if (!r.ok) return null;
          const j: any = await r.json();
          return j?.embedding?.values ?? null;
        };
        const targetVec = await embed(`${part.schema.product.brand?.name ?? ''} | ${part.partName}`);
        if (targetVec) {
          const cosine = (a: number[], b: number[]) => {
            let dot = 0, na = 0, nb = 0;
            for (let i = 0; i < a.length; i++) {
              dot += a[i] * b[i];
              na += a[i] * a[i];
              nb += b[i] * b[i];
            }
            return dot / (Math.sqrt(na) * Math.sqrt(nb) || 1);
          };
          const scored: { partId: string; productName: string; partCode: string; partName: string; similarity: number }[] = [];
          for (const c of candidates.slice(0, 15)) {
            const vec = await embed(`${part.schema.product.brand?.name ?? ''} | ${c.partName}`);
            if (vec) {
              const sim = cosine(targetVec, vec);
              if (sim >= 0.85) {
                scored.push({
                  partId: c.id,
                  productName: c.schema.product.name,
                  partCode: c.partCode,
                  partName: c.partName,
                  similarity: Number(sim.toFixed(2)),
                });
              }
            }
          }
          return scored.sort((a, b) => b.similarity - a.similarity).slice(0, 5);
        }
      } catch {
        // Fallback to token similarity
      }
    }

    const tok = (s: string) => new Set(s.toLowerCase().replace(/[^a-z0-9ğüşöçıİĞÜŞÖÇ\s]/g, '').split(/\s+/).filter(Boolean));
    const tA = tok(part.partName);
    return candidates
      .map((c) => {
        const tB = tok(c.partName);
        const inter = [...tA].filter((x) => tB.has(x)).length;
        const union = new Set([...tA, ...tB]).size || 1;
        return {
          partId: c.id,
          productName: c.schema.product.name,
          partCode: c.partCode,
          partName: c.partName,
          similarity: Number((inter / union).toFixed(2)),
        };
      })
      .filter((x) => x.similarity >= 0.5)
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, 5);
  }

  private hasAnyPermission(user: AuthUser, permissions: string[]) {
    return user.permissions.includes('user.manage') || permissions.some((p) => user.permissions.includes(p));
  }

  async listSparePartsAndDeficiencies(user?: AuthUser) {
    if (user && !this.hasAnyPermission(user, ['qc.read', 'qc.inspect', 'qc.manage', 'warehouse.manage', 'warehouse.handover'])) {
      throw new ForbiddenException('Sarf malzeme ve eksik parça listesini görüntüleme yetkiniz yok');
    }
    const [stocks, deficiencies, transactions] = await Promise.all([
      this.prisma.sparePartInventory.findMany({
        orderBy: [{ quantityAvailable: 'desc' }, { updatedAt: 'desc' }],
        take: 100,
        include: {
          schemaPart: {
            include: {
              schema: {
                include: {
                  product: {
                    select: {
                      id: true,
                      name: true,
                      variants: { select: { sku: true, barcodes: { select: { code: true } } } },
                    },
                  },
                },
              },
            },
          },
        },
      }),
      this.prisma.unitPartDeficiency.findMany({
        where: { status: 'WAITING' },
        orderBy: { createdAt: 'desc' },
        include: {
          missingPart: {
            include: {
              stocks: true,
              compatibilities: {
                include: {
                  group: {
                    include: {
                      parts: {
                        include: {
                          schemaPart: { include: { stocks: true } },
                        },
                      },
                    },
                  },
                },
              },
              schema: {
                include: {
                  product: {
                    select: {
                      id: true,
                      name: true,
                      variants: { select: { sku: true, barcodes: { select: { code: true } } } },
                    },
                  },
                },
              },
            },
          },
        },
      }),
      this.prisma.sparePartTransaction.findMany({
        orderBy: { createdAt: 'desc' },
        take: 30,
        include: {
          schemaPart: {
            include: {
              schema: {
                include: {
                  product: {
                    select: {
                      id: true,
                      name: true,
                      variants: { select: { sku: true, barcodes: { select: { code: true } } } },
                    },
                  },
                },
              },
            },
          },
        },
      }),
    ]);
    const unitIds = [...new Set(deficiencies.map((d) => d.unitId).filter(Boolean))];
    const units = unitIds.length
      ? await this.prisma.unit.findMany({
          where: { id: { in: unitIds } },
          select: {
            id: true,
            erpSerial: true,
            status: true,
            qcGrade: true,
            location: { select: { code: true, warehouse: { select: { name: true, code: true } } } },
          },
        })
      : [];
    const unitMap = new Map(units.map((u) => [u.id, u]));
    const enrichedDeficiencies = deficiencies.map((d) => {
      const directStock = d.missingPart.stocks.reduce((s, x) => s + x.quantityAvailable, 0);
      const compatStock = d.missingPart.compatibilities.reduce(
        (s, c) =>
          s +
          c.group.parts.reduce(
            (ps, gp) =>
              gp.schemaPartId === d.missingSchemaPartId
                ? ps
                : ps + gp.schemaPart.stocks.reduce((ss, st) => ss + st.quantityAvailable, 0),
            0,
          ),
        0,
      );
      const u = unitMap.get(d.unitId);
      return {
        ...d,
        unitErpSerial: u?.erpSerial ?? d.unitId.slice(0, 8),
        unitStatus: u?.status ?? null,
        unitGrade: u?.qcGrade ?? null,
        unitLocationLabel: u?.location
          ? `${u.location.warehouse.code ?? u.location.warehouse.name} / ${u.location.code}`
          : null,
        totalAvailableStock: directStock + compatStock,
      };
    });
    return { stocks, deficiencies: enrichedDeficiencies, transactions };
  }

  async listE4UnitsForDisassembly(user: AuthUser) {
    if (!this.hasAnyPermission(user, ['warehouse.manage', 'warehouse.handover'])) {
      throw new ForbiddenException('E4 parçalarına ayırma listesini yalnızca depo personeli görüntüleyebilir');
    }
    const units = await this.prisma.unit.findMany({
      where: {
        qcGrade: 'E4',
        status: { not: UnitStatus.CANCELLED },
      },
      orderBy: { updatedAt: 'desc' },
      take: 100,
      include: {
        location: { select: { id: true, code: true, warehouse: { select: { id: true, name: true, code: true } } } },
        variant: {
          include: {
            product: {
              include: {
                schemas: {
                  where: { isActive: true },
                  orderBy: { version: 'desc' },
                  take: 1,
                  include: {
                    parts: {
                      orderBy: { sequenceOrder: 'asc' },
                      select: {
                        id: true,
                        partCode: true,
                        partName: true,
                        partType: true,
                        isSalvageable: true,
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    const unitIds = units.map((u) => u.id);
    const salvageTxs = unitIds.length
      ? await this.prisma.sparePartTransaction.findMany({
          where: { sourceUnitId: { in: unitIds }, transactionType: 'SALVAGE_IN' },
          select: { sourceUnitId: true, schemaPartId: true },
        })
      : [];
    const salvagedMap = new Map<string, string[]>();
    for (const tx of salvageTxs) {
      if (!tx.sourceUnitId) continue;
      const arr = salvagedMap.get(tx.sourceUnitId) ?? [];
      arr.push(tx.schemaPartId);
      salvagedMap.set(tx.sourceUnitId, arr);
    }

    return units.map((u) => {
      const schema = u.variant.product.schemas[0] ?? null;
      const alreadySalvagedPartIds = salvagedMap.get(u.id) ?? [];
      const salvageableParts = (schema?.parts ?? []).filter((p) => p.isSalvageable);
      return {
        id: u.id,
        erpSerial: u.erpSerial,
        status: u.status,
        qcGrade: u.qcGrade,
        qcNotes: u.qcNotes,
        updatedAt: u.updatedAt,
        productId: u.variant.product.id,
        productName: u.variant.product.name,
        variantSku: u.variant.sku,
        location: u.location
          ? {
              id: u.location.id,
              code: u.location.code,
              warehouseName: u.location.warehouse.name,
              warehouseCode: u.location.warehouse.code,
            }
          : null,
        schemaParts: salvageableParts,
        alreadySalvagedPartIds,
        remainingSalvageableCount: salvageableParts.filter((p) => !alreadySalvagedPartIds.includes(p.id)).length,
      };
    });
  }

  async salvagePartsFromUnit(
    user: AuthUser,
    ctx: AuditContext,
    dto: { unitId: string; schemaPartIds: string[]; warehouseLocation?: string; grade?: string },
  ) {
    if (!this.hasAnyPermission(user, ['warehouse.manage', 'warehouse.handover'])) {
      throw new ForbiddenException(
        'Parçalarına ayırma ve sarf stoğuna ekleme işlemi yalnızca depo personeli tarafından yapılabilir. Kalite kontrol personeli yalnızca kalite derecesi (E4) belirleyebilir.',
      );
    }
    const partIds = [...new Set(dto.schemaPartIds ?? [])].filter(Boolean);
    if (partIds.length === 0) throw new BadRequestException('En az 1 parça seçilmelidir');
    const loc = dto.warehouseLocation?.trim() || 'SARF-GENEL';

    return this.prisma.$transaction(async (tx) => {
      const unit = await tx.unit.findUnique({ where: { id: dto.unitId }, select: { id: true, qcGrade: true } });
      if (!unit) throw new NotFoundException('Ürün bulunamadı');
      const effectiveGrade = unit.qcGrade ?? dto.grade ?? null;
      if (effectiveGrade !== 'E4') {
        throw new BadRequestException(
          'Yalnızca E4 (Tamamen kırık/hurda) kalite derecesine sahip ürünler sarf malzemesi olarak parçalarına ayrılabilir',
        );
      }
      let salvagedCount = 0;
      for (const partId of partIds) {
        const alreadySalvaged = await tx.sparePartTransaction.findFirst({
          where: { sourceUnitId: dto.unitId, schemaPartId: partId, transactionType: 'SALVAGE_IN' },
          select: { id: true },
        });
        if (alreadySalvaged) continue;
        salvagedCount += 1;
        await tx.sparePartInventory.upsert({
          where: { schemaPartId_warehouseLocation: { schemaPartId: partId, warehouseLocation: loc } },
          create: { schemaPartId: partId, warehouseLocation: loc, quantityAvailable: 1 },
          update: { quantityAvailable: { increment: 1 } },
        });
        await tx.sparePartTransaction.create({
          data: {
            schemaPartId: partId,
            transactionType: 'SALVAGE_IN',
            quantity: 1,
            sourceUnitId: dto.unitId,
            performedById: user.id,
            note: `E4 hurda üründen kurtarıldı (${loc})`,
          },
        });
      }
      if (salvagedCount === 0) {
        throw new BadRequestException('Seçilen parçalar bu üründen zaten sarf stoğuna kurtarılmış');
      }

      // Otomatik Eşleştirme: WAITING durumundaki eksik parçalı ürünleri tara
      const compatGroups = await tx.schemaPartCompatibility.findMany({
        where: { schemaPartId: { in: partIds } },
        select: { compatibilityGroupId: true },
      });
      const groupIds = compatGroups.map((g) => g.compatibilityGroupId);
      let compatiblePartIds = [...partIds];
      if (groupIds.length > 0) {
        const siblings = await tx.schemaPartCompatibility.findMany({
          where: { compatibilityGroupId: { in: groupIds } },
          select: { schemaPartId: true },
        });
        compatiblePartIds = [...new Set([...compatiblePartIds, ...siblings.map((s) => s.schemaPartId)])];
      }

      const matchedDeficiencies = await tx.unitPartDeficiency.findMany({
        where: { missingSchemaPartId: { in: compatiblePartIds }, status: 'WAITING' },
        include: { missingPart: true },
      });

      await this.audit.log(
        ctx,
        'QC_PARTS_SALVAGED',
        'Unit',
        dto.unitId,
        undefined,
        { salvagedCount: partIds.length, matchedWaitingCount: matchedDeficiencies.length },
        tx,
      );

      return { salvagedCount, matchedDeficiencies };
    });
  }

  async reportPartDeficiency(dto: { unitId: string; productId: string; missingSchemaPartId: string; note?: string }) {
    const compatGroups = await this.prisma.schemaPartCompatibility.findMany({
      where: { schemaPartId: dto.missingSchemaPartId },
      select: { compatibilityGroupId: true },
    });
    const groupIds = compatGroups.map((g) => g.compatibilityGroupId);
    let candidatePartIds = [dto.missingSchemaPartId];
    if (groupIds.length > 0) {
      const siblings = await this.prisma.schemaPartCompatibility.findMany({
        where: { compatibilityGroupId: { in: groupIds } },
        select: { schemaPartId: true },
      });
      candidatePartIds = [...new Set([...candidatePartIds, ...siblings.map((s) => s.schemaPartId)])];
    }
    const stock = await this.prisma.sparePartInventory.findFirst({
      where: { schemaPartId: { in: candidatePartIds }, quantityAvailable: { gt: 0 } },
    });
    const deficiency = await this.prisma.unitPartDeficiency.create({
      data: {
        unitId: dto.unitId,
        productId: dto.productId,
        missingSchemaPartId: dto.missingSchemaPartId,
        status: 'WAITING',
        note: dto.note?.trim() || null,
      },
      include: { missingPart: true },
    });
    return { deficiency, availableInStock: Boolean(stock), stock };
  }

  async fulfillPartDeficiency(
    user: AuthUser,
    ctx: AuditContext,
    deficiencyId: string,
    dto?: { sendToQc?: boolean; externalPartArrived?: boolean; note?: string },
  ) {
    if (!this.hasAnyPermission(user, ['warehouse.manage', 'warehouse.handover', 'qc.manage', 'qc.inspect'])) {
      throw new ForbiddenException('Eksik parça tamamlama ve KK sevki yetkiniz yok');
    }
    return this.prisma.$transaction(async (tx) => {
      const def = await tx.unitPartDeficiency.findUnique({
        where: { id: deficiencyId },
        include: { missingPart: true },
      });
      if (!def || def.status !== 'WAITING') {
        throw new BadRequestException('Bekleyen eksik parça kaydı bulunamadı');
      }
      const compatGroups = await tx.schemaPartCompatibility.findMany({
        where: { schemaPartId: def.missingSchemaPartId },
        select: { compatibilityGroupId: true },
      });
      const groupIds = compatGroups.map((g) => g.compatibilityGroupId);
      let candidatePartIds = [def.missingSchemaPartId];
      if (groupIds.length > 0) {
        const siblings = await tx.schemaPartCompatibility.findMany({
          where: { compatibilityGroupId: { in: groupIds } },
          select: { schemaPartId: true },
        });
        candidatePartIds = [...new Set([...candidatePartIds, ...siblings.map((s) => s.schemaPartId)])];
      }
      const stock = await tx.sparePartInventory.findFirst({
        where: { schemaPartId: { in: candidatePartIds }, quantityAvailable: { gt: 0 } },
      });
      if (!stock && !dto?.externalPartArrived) {
        throw new BadRequestException('Sarf stoğunda bu parçadan veya uyumlu muadilinden yeterli adet yok');
      }
      if (stock) {
        await tx.sparePartInventory.update({
          where: { id: stock.id },
          data: { quantityAvailable: { decrement: 1 } },
        });
        await tx.sparePartTransaction.create({
          data: {
            schemaPartId: stock.schemaPartId,
            transactionType: 'REPAIR_OUT',
            quantity: 1,
            targetUnitId: def.unitId,
            performedById: user.id,
            note:
              dto?.note?.trim() ||
              (stock.schemaPartId === def.missingSchemaPartId
                ? 'Eksik parça tamamlandı'
                : 'Uyumlu muadil parça ile tamamlandı'),
          },
        });
      } else {
        await tx.sparePartTransaction.create({
          data: {
            schemaPartId: def.missingSchemaPartId,
            transactionType: 'ADJUSTMENT',
            quantity: 1,
            targetUnitId: def.unitId,
            performedById: user.id,
            note: dto?.note?.trim() || 'Eksik parça dışarıdan/depoya teslim alındı ve ürünle birleştirildi',
          },
        });
      }

      const updated = await tx.unitPartDeficiency.update({
        where: { id: deficiencyId },
        data: { status: 'FULFILLED', fulfilledAt: new Date() },
      });

      let sentToQc = false;
      if (dto?.sendToQc !== false) {
        const unit = await tx.unit.findUnique({ where: { id: def.unitId }, select: { id: true, status: true } });
        if (unit && unit.status !== UnitStatus.CANCELLED && unit.status !== UnitStatus.SOLD) {
          await tx.unit.update({
            where: { id: def.unitId },
            data: {
              status: UnitStatus.QC_PENDING,
              qcCompletedAt: null,
              qcCompletedById: null,
            },
          });
          sentToQc = true;
          await this.event(tx, {
            actorId: user.id,
            eventType: 'DEFICIENCY_FULFILLED_SENT_TO_QC',
            unitId: def.unitId,
            note: `${def.missingPart.partCode} — ${def.missingPart.partName} parçası eklendi ve KK'ya gönderildi`,
            data: {
              deficiencyId,
              schemaPartId: stock?.schemaPartId ?? def.missingSchemaPartId,
              fromStock: Boolean(stock),
            },
          });
        }
      }

      await this.audit.log(
        ctx,
        'QC_PART_DEFICIENCY_FULFILLED',
        'UnitPartDeficiency',
        deficiencyId,
        undefined,
        { sentToQc, fromStock: Boolean(stock) },
        tx,
      );
      return { ...updated, sentToQc };
    });
  }

  async listCompatibilityGroups() {
    return this.prisma.partCompatibilityGroup.findMany({
      orderBy: { createdAt: 'desc' },
      include: {
        parts: {
          include: {
            schemaPart: {
              include: {
                schema: {
                include: {
                  product: {
                    select: {
                      id: true,
                      name: true,
                      variants: { select: { sku: true, barcodes: { select: { code: true } } } },
                    },
                  },
                },
              },
              },
            },
          },
        },
      },
    });
  }

  async createCompatibilityGroup(groupName: string) {
    if (!groupName?.trim()) throw new BadRequestException('Grup adı zorunludur');
    return this.prisma.partCompatibilityGroup.create({
      data: { groupName: groupName.trim() },
    });
  }

  async linkPartToCompatibilityGroup(groupId: string, schemaPartId: string) {
    return this.prisma.schemaPartCompatibility.upsert({
      where: { schemaPartId_compatibilityGroupId: { schemaPartId, compatibilityGroupId: groupId } },
      create: { schemaPartId, compatibilityGroupId: groupId },
      update: {},
    });
  }

  async unlinkPartFromCompatibilityGroup(groupId: string, schemaPartId: string) {
    return this.prisma.schemaPartCompatibility.delete({
      where: { schemaPartId_compatibilityGroupId: { schemaPartId, compatibilityGroupId: groupId } },
    });
  }

  async updateSparePartCost(stockId: string, unitValue: number) {
    if (typeof unitValue !== 'number' || Number.isNaN(unitValue) || unitValue < 0) {
      throw new BadRequestException('Geçerli bir birim maliyet girilmelidir');
    }
    return this.prisma.sparePartInventory.update({
      where: { id: stockId },
      data: { averageUnitValue: unitValue },
    });
  }

  /** İade gelen ürünlerin hangi KK personeli tarafından yenilendiğini ve iade nedenini (Müşteri vs Personel Hatası) listeler */
  async getReturnsAnalysis() {
    const units = await this.prisma.unit.findMany({
      where: {
        OR: [
          { status: 'RETURN_QUARANTINE' },
          { movements: { some: { type: 'RETURN_IN' } } },
        ],
      },
      orderBy: { updatedAt: 'desc' },
      take: 100,
      include: {
        variant: { include: { product: { select: { name: true } } } },
        inspections: { orderBy: { completedAt: 'desc' }, take: 1 },
        movements: { where: { type: 'RETURN_IN' }, orderBy: { at: 'desc' }, take: 1 },
      },
    });
    const inspectorIds = [
      ...new Set(
        units
          .map((u) => u.qcCompletedById ?? u.inspections[0]?.inspectorId)
          .filter((x): x is string => Boolean(x)),
      ),
    ];
    const names = await this.resolveUserNames(inspectorIds);
    return units.map((u) => {
      const inspId = u.qcCompletedById ?? u.inspections[0]?.inspectorId ?? null;
      const moveNote = u.movements[0]?.note ?? u.qcNotes ?? '';
      let blameType: 'CUSTOMER_PREFERENCE' | 'QC_OVERSIGHT' | 'OTHER' = 'OTHER';
      if (/\[QC_OVERSIGHT\]|kusur|hata|belirtilme/i.test(moveNote)) blameType = 'QC_OVERSIGHT';
      else if (/\[CUSTOMER_PREFERENCE\]|beğen|vazgeç|keyfi/i.test(moveNote)) blameType = 'CUSTOMER_PREFERENCE';
      return {
        unitId: u.id,
        erpSerial: u.erpSerial,
        productName: u.variant.product.name,
        status: u.status,
        qcGrade: u.qcGrade,
        inspectorName: inspId ? names.get(inspId) ?? 'Bilinmeyen Personel' : '—',
        returnReason: moveNote || 'Belirtilmemiş',
        blameType,
        returnedAt: u.movements[0]?.at ?? u.updatedAt,
      };
    });
  }

  async classifyReturnUnit(
    user: AuthUser,
    ctx: AuditContext,
    unitId: string,
    dto: { blameType: 'CUSTOMER_PREFERENCE' | 'QC_OVERSIGHT' | 'OTHER'; reasonNote?: string },
  ) {
    const tag = `[${dto.blameType}]`;
    const note = `${tag} ${dto.reasonNote?.trim() || (dto.blameType === 'QC_OVERSIGHT' ? 'Personel hatası — satışta belirtilmeyen kusur' : 'Müşteri beğenmedi / vazgeçti')}`;
    const lastReturn = await this.prisma.stockMovement.findFirst({
      where: { unitId, type: 'RETURN_IN' },
      orderBy: { at: 'desc' },
    });
    if (lastReturn) {
      await this.prisma.stockMovement.update({ where: { id: lastReturn.id }, data: { note } });
    } else {
      await this.prisma.stockMovement.create({
        data: { unitId, type: 'RETURN_IN', note },
      });
    }
    const reworkData = {
      reason: (dto.blameType === 'QC_OVERSIGHT'
        ? 'UNREPORTED_DEFECT'
        : dto.blameType === 'CUSTOMER_PREFERENCE'
          ? 'CUSTOMER_PREFERENCE'
          : 'OTHER') as QcReworkReason,
      responsibilityType: (dto.blameType === 'QC_OVERSIGHT'
        ? 'STAFF'
        : dto.blameType === 'CUSTOMER_PREFERENCE'
          ? 'CUSTOMER'
          : 'UNDETERMINED') as QcResponsibilityType,
    };
    const existingRework = await this.prisma.qcRework.findFirst({
      where: { unitId, source: 'MARKETPLACE_RETURN' },
      orderBy: { reworkAt: 'desc' },
    });
    if (existingRework) {
      // Sınıflandırma değişince personel sorumluluğu yeniden doğrulanmalıdır
      await this.prisma.qcRework.update({
        where: { id: existingRework.id },
        data: { ...reworkData, note, verification: 'PENDING', verifiedById: null, verifiedAt: null },
      });
    } else {
      await createQcRework(this.prisma, {
        unitId,
        source: 'MARKETPLACE_RETURN',
        ...reworkData,
        note,
        createdById: user.id,
      });
    }
    await this.audit.log(ctx, 'QC_RETURN_CLASSIFIED', 'Unit', unitId, undefined, { blameType: dto.blameType, note });
    return { ok: true, blameType: dto.blameType, note };
  }

  /** KK Yöneticisi için: KK personellerinin elindeki ürünleri ve durumlarını listeler */
  async getStaffHoldings() {
    const transfers = await this.prisma.qcTransfer.findMany({
      where: { status: 'ACCEPTED', transferNo: { not: { startsWith: 'IADE-' } } },
      orderBy: { acceptedAt: 'desc' },
      include: {
        items: {
          include: {
            unit: {
              select: {
                id: true,
                erpSerial: true,
                status: true,
                qcGrade: true,
                qcCompletedAt: true,
                location: { select: { code: true } },
                variant: {
                  select: {
                    barcodes: { take: 1, select: { code: true } },
                    product: { select: { name: true } },
                  },
                },
                inspections: {
                  orderBy: { createdAt: 'desc' },
                  take: 1,
                  select: { startedAt: true, completedAt: true },
                },
              },
            },
          },
        },
      },
    });

    const userIds = [...new Set(transfers.map((t) => t.handedOverToId).filter(Boolean))];
    const users = userIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, fullName: true, email: true },
        })
      : [];
    const userMap = new Map(users.map((u) => [u.id, u]));

    const byStaff = new Map<
      string,
      {
        staff: { id: string; name: string; email: string };
        units: {
          id: string;
          erpSerial: string;
          productName: string;
          barcode: string;
          status: string;
          qualityGrade: string | null;
          inspectionStatus: string | null;
          locationCode: string | null;
          acceptedAt: Date | null;
        }[];
      }
    >();

    const seenUnitIds = new Set<string>();
    for (const t of transfers) {
      const staff = userMap.get(t.handedOverToId);
      if (!staff) continue;
      for (const item of t.items) {
        const u = item.unit;
        if (!u || seenUnitIds.has(u.id)) continue;
        // Sadece henüz depoya/satışa çıkmamış veya KK sürecindeki ürünleri göster
        if (!['QC_PENDING', 'QC_IN_PROGRESS', 'QC_DONE_AWAITING_RELEASE'].includes(u.status)) continue;
        seenUnitIds.add(u.id);
        let entry = byStaff.get(staff.id);
        if (!entry) {
          entry = { staff: { id: staff.id, name: staff.fullName, email: staff.email }, units: [] };
          byStaff.set(staff.id, entry);
        }
        const latestInsp = u.inspections[0];
        entry.units.push({
          id: u.id,
          erpSerial: u.erpSerial,
          productName: u.variant?.product?.name ?? 'Ürün',
          barcode: u.variant?.barcodes?.[0]?.code ?? '-',
          status: u.status,
          qualityGrade: u.qcGrade,
          inspectionStatus: latestInsp?.completedAt ? 'KK TAMAMLANDI' : latestInsp?.startedAt ? 'MUAYENEDE' : 'KK BEKLİYOR',
          locationCode: u.location?.code ?? null,
          acceptedAt: t.acceptedAt,
        });
      }
    }

    return Array.from(byStaff.values());
  }

  /** Gün sonu depoya iade fişlerini listeler */
  async listReturnsToWarehouse() {
    const transfers = await this.prisma.qcTransfer.findMany({
      where: { transferNo: { startsWith: 'IADE-' } },
      orderBy: { createdAt: 'desc' },
      take: 30,
      include: {
        items: {
          include: {
            unit: {
              select: {
                id: true,
                erpSerial: true,
                status: true,
                location: { select: { code: true } },
                variant: { select: { product: { select: { name: true } } } },
              },
            },
          },
        },
      },
    });
    const userIds = [
      ...new Set(
        transfers
          .flatMap((t) => [t.handedOverById, t.handedOverToId, t.acceptedById])
          .filter(Boolean) as string[],
      ),
    ];
    const users = userIds.length
      ? await this.prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, fullName: true } })
      : [];
    const uMap = new Map(users.map((u) => [u.id, u.fullName]));
    return transfers.map((t) => ({
      id: t.id,
      transferNo: t.transferNo,
      status: t.status,
      note: t.note,
      createdAt: t.createdAt,
      acceptedAt: t.acceptedAt,
      fromUserId: t.handedOverById,
      toUserId: t.handedOverToId,
      acceptedById: t.acceptedById,
      fromName: uMap.get(t.handedOverById) ?? 'KK Personeli',
      toName: uMap.get(t.handedOverToId) ?? 'Depo Yöneticisi',
      items: t.items.map((i) => ({
        unitId: i.unit.id,
        erpSerial: i.unit.erpSerial.trim(),
        unitStatus: i.unit.status,
        productName: i.unit.variant?.product?.name ?? 'Ürün',
        locationCode: i.unit.location?.code ?? null,
      })),
    }));
  }

  /** KK personelinin gün sonunda kontrolden geçmemiş ürünleri depoya iade etmek üzere fiş açması */
  async createReturnToWarehouse(
    user: AuthUser,
    ctx: AuditContext,
    dto: { toUserId: string; unitIds: string[]; note?: string },
  ) {
    const unitIds = [...new Set(dto.unitIds ?? [])].filter(Boolean);
    if (unitIds.length === 0) {
      throw new BadRequestException('İade edilecek en az 1 ürün seçilmelidir');
    }
    const targetUser = await this.prisma.user.findUnique({
      where: { id: dto.toUserId },
      include: { roles: { include: { role: true } } },
    });
    if (!targetUser || !targetUser.isActive) {
      throw new BadRequestException('Depocu olarak seçilen kullanıcı bulunamadı veya pasif');
    }
    const targetPerms = new Set(targetUser.roles.flatMap((r) => r.role.permissions));
    if (!targetPerms.has('warehouse.handover')) {
      throw new BadRequestException('Gün sonu iade ürünleri yalnızca depo elemanlarına (depoculara) teslim edilebilir.');
    }

    return this.prisma.$transaction(async (tx) => {
      const units = await tx.unit.findMany({
        where: { id: { in: unitIds } },
        select: {
          id: true,
          erpSerial: true,
          status: true,
          qcTransferItems: {
            where: {
              transfer: {
                status: 'PENDING_ACCEPTANCE',
                transferNo: { startsWith: 'IADE-' },
              },
            },
            select: { id: true },
          },
        },
      });
      if (units.length !== unitIds.length) {
        throw new BadRequestException('Seçilen ürünlerden bazıları bulunamadı');
      }
      for (const u of units) {
        const cleanSerial = u.erpSerial.trim();
        if (!['QC_PENDING', 'QC_IN_PROGRESS'].includes(u.status)) {
          throw new BadRequestException(`${cleanSerial} depoya iade edilemez (Durum: ${u.status})`);
        }
        if (u.qcTransferItems && u.qcTransferItems.length > 0) {
          throw new BadRequestException(`${cleanSerial} için zaten onay bekleyen bir gün sonu iade fişi mevcut`);
        }
      }
      const transferNo = makeDocNo('IADE');
      const note = dto.note?.trim() || `Gün sonu depoya iade (${units.length} adet)`;
      const created = await tx.qcTransfer.create({
        data: {
          transferNo,
          status: 'PENDING_ACCEPTANCE',
          handedOverById: user.id,
          handedOverToId: dto.toUserId,
          note,
          items: { create: unitIds.map((unitId) => ({ unitId })) },
        },
        include: {
          items: { select: { unitId: true } },
        },
      });
      await this.event(tx, {
        actorId: user.id,
        targetUserId: dto.toUserId,
        eventType: 'QC_RETURN_CREATED',
        qcTransferId: created.id,
        note,
        data: { transferNo, count: unitIds.length },
      });
      await this.audit.log(ctx, 'QC_RETURN_CREATED', 'QcTransfer', created.id, undefined, { transferNo, count: unitIds.length }, tx);
      return created;
    });
  }

  /** Depo yöneticisinin gün sonu iade edilen ürünleri okutup depoya geri kabul etmesi */
  async acceptReturnToWarehouse(user: AuthUser, ctx: AuditContext, transferId: string) {
    return this.prisma.$transaction(async (tx) => {
      const transfer = await tx.qcTransfer.findUnique({
        where: { id: transferId },
        include: { items: { select: { unitId: true } } },
      });
      if (!transfer) throw new NotFoundException('İade fişi bulunamadı');
      if (!transfer.transferNo.startsWith('IADE-')) {
        throw new BadRequestException('Bu belge bir gün sonu iade fişi değildir');
      }
      if (transfer.status !== 'PENDING_ACCEPTANCE') {
        throw new BadRequestException('Bu iade fişi onay bekleyen durumda değil');
      }
      if (transfer.handedOverToId !== user.id) {
        throw new ForbiddenException('Bu iade fişini yalnızca teslim alacak depocu onaylayabilir.');
      }
      const now = new Date();
      await tx.qcTransfer.update({
        where: { id: transferId },
        data: { status: 'ACCEPTED', acceptedAt: now, acceptedById: user.id },
      });
      const unitIds = transfer.items.map((i) => i.unitId);
      await tx.unit.updateMany({
        where: { id: { in: unitIds }, status: { in: ['QC_PENDING', 'QC_IN_PROGRESS'] } },
        data: { status: 'STAGING', qcStartedAt: null, qcStartedById: null },
      });
      // Açık muayeneler silinmez: iade fişinin oluşturulduğu anda kapatılır (çalışma süresi zaman çizelgesinde kalır)
      await tx.qcInspection.updateMany({
        where: { unitId: { in: unitIds }, completedAt: null, cancelledAt: null },
        data: { cancelledAt: transfer.createdAt ?? now, cancelReason: 'EOD_RETURN' },
      });
      await this.event(tx, {
        actorId: user.id,
        eventType: 'QC_RETURN_ACCEPTED',
        qcTransferId: transferId,
        note: `${transfer.transferNo} gün sonu iade fişi depo tarafından teslim alındı (${unitIds.length} adet ürün İç Kabul Deposuna döndü)`,
        data: { transferNo: transfer.transferNo, unitIds },
      });
      await this.audit.log(ctx, 'QC_RETURN_ACCEPTED', 'QcTransfer', transferId, undefined, { count: unitIds.length }, tx);
      return { accepted: true, transferNo: transfer.transferNo, count: unitIds.length, acceptedAt: now };
    });
  }

  async listInspections() {
    const rows = await this.prisma.qcInspection.findMany({
      where: { completedAt: { not: null } },
      orderBy: { completedAt: 'desc' },
      take: 150,
      include: {
        unit: {
          include: {
            location: { include: { warehouse: true } },
            preAcceptTrip: { select: { batchId: true } },
            variant: {
              include: {
                product: { select: { id: true, name: true } },
                barcodes: { orderBy: { isPrimary: 'desc' }, take: 1 },
              },
            },
            qcTransferItems: {
              where: { transfer: { transferNo: { not: { startsWith: 'IADE-' } } } },
              take: 1,
              orderBy: { transfer: { createdAt: 'desc' } },
              include: {
                transfer: {
                  select: {
                    transferNo: true,
                    handedOverById: true,
                    acceptedById: true,
                    handedOverToId: true,
                    handedOverAt: true,
                    acceptedAt: true,
                  },
                },
              },
            },
            qcReleaseItems: {
              take: 1,
              orderBy: { release: { createdAt: 'desc' } },
              include: {
                release: {
                  select: {
                    releaseNo: true,
                    releasedById: true,
                    acceptedById: true,
                    receivedById: true,
                    releasedAt: true,
                    acceptedAt: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    const userIds = rows.flatMap((r) => [
      r.inspectorId,
      r.unit.qcTransferItems[0]?.transfer?.handedOverById,
      r.unit.qcTransferItems[0]?.transfer?.acceptedById,
      r.unit.qcTransferItems[0]?.transfer?.handedOverToId,
      r.unit.qcReleaseItems[0]?.release?.releasedById,
      r.unit.qcReleaseItems[0]?.release?.acceptedById,
      r.unit.qcReleaseItems[0]?.release?.receivedById,
    ]);
    const names = await this.resolveUserNames(userIds);

    return rows.map((r) => {
      const tr = r.unit.qcTransferItems[0]?.transfer;
      const rel = r.unit.qcReleaseItems[0]?.release;
      return {
        ...r,
        unit: { ...r.unit, erpSerial: r.unit.erpSerial.trim() },
        inspectorName: r.inspectorId ? names.get(r.inspectorId) ?? 'Bilinmeyen Personel' : 'Sistem',
        transfer: tr
          ? {
            transferNo: tr.transferNo,
            handedOverByName: tr.handedOverById ? names.get(tr.handedOverById) ?? 'Depo' : null,
            acceptedByName: (tr.acceptedById ? names.get(tr.acceptedById) : null) ??
              (tr.handedOverToId ? names.get(tr.handedOverToId) : null) ?? 'KK',
            acceptedAt: tr.acceptedAt,
          }
          : null,
        release: rel
          ? {
            releaseNo: rel.releaseNo,
            releasedByName: rel.releasedById ? names.get(rel.releasedById) ?? 'KK' : null,
            acceptedByName: (rel.acceptedById ? names.get(rel.acceptedById) : null) ??
              (rel.receivedById ? names.get(rel.receivedById) : null) ?? 'Depo',
            acceptedAt: rel.acceptedAt,
          }
          : null,
      };
    });
  }

  /** Bir cihazın (veya ERP serisinin) tam Kalite Kontrol Muayene Kartı & Personel Teslim Zinciri */
  async getUnitQcCard(identifier: string) {
    const clean = identifier.trim();
    const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(clean);

    const [unit, categoryPaths, variantChangeMoves] = await Promise.all([
      this.prisma.unit.findFirst({
        where: isUuid ? { id: clean } : { erpSerial: clean },
        include: {
          location: { include: { warehouse: true } },
          variant: {
            include: {
              product: { select: { id: true, name: true, model: true, categoryId: true, imageUrl: true, description: true } },
              barcodes: { orderBy: { isPrimary: 'desc' }, take: 2 },
            },
          },
          inspections: {
            orderBy: { createdAt: 'desc' },
          },
          qcTransferItems: {
            where: { transfer: { transferNo: { not: { startsWith: 'IADE-' } } } },
            orderBy: { transfer: { createdAt: 'desc' } },
            take: 1,
            include: { transfer: true },
          },
          qcReleaseItems: {
            orderBy: { release: { createdAt: 'desc' } },
            take: 1,
            include: { release: true },
          },
        },
      }),
      loadCategoryPathMap(this.prisma),
      typeof (this.prisma as any).stockMovement?.findMany === 'function'
        ? this.prisma.stockMovement.findMany({
          where: isUuid
            ? { unitId: clean, refType: 'QC_VARIANT_REASSIGN' }
            : { unit: { erpSerial: clean }, refType: 'QC_VARIANT_REASSIGN' },
          orderBy: { at: 'desc' },
        })
        : Promise.resolve([]),
    ]);

    if (!unit) {
      throw new NotFoundException(`Cihaz bulunamadı: ${clean}`);
    }

    const [{ handoverChain, inspectorName, inspectionsWithNames }, moveActorNames] = await Promise.all([
      this.buildHandoverChain(unit),
      this.resolveUserNames((variantChangeMoves as { userId?: string | null }[]).map((m) => m.userId)),
    ]);

    const cardCatPath = categoryPaths.get(unit.variant.product.categoryId) ?? [];
    return {
      unit: {
        ...unit,
        erpSerial: unit.erpSerial.trim(),
        categoryPath: cardCatPath,
        warrantyNumber: unit.warrantyNumber ?? null,
        warrantyRequired: isWarrantyNumberRequired(unit.variant.product.name, cardCatPath),
      },
      inspectorName,
      handoverChain,
      inspections: inspectionsWithNames,
      variantChanges: (variantChangeMoves as { id: string; at: Date; userId?: string | null; note: string | null }[]).map((m) => ({
        id: m.id,
        at: m.at,
        actorName: m.userId ? moveActorNames.get(m.userId) ?? 'KK Personeli' : 'KK Personeli',
        note: m.note,
      })),
    };
  }

  // ── Teknik Servis Kayıtları ──
  async listServiceTickets(status?: ServiceTicketStatus) {
    const rows = await this.prisma.serviceTicket.findMany({
      where: status ? { status } : undefined,
      orderBy: { createdAt: 'desc' },
      take: 200,
      include: {
        vendor: true,
        unit: {
          include: {
            location: { include: { warehouse: true } },
            preAcceptTrip: { select: { batchId: true } },
            variant: {
              include: {
                product: {
                  select: {
                    id: true,
                    name: true,
                    model: true,
                    brand: { select: { id: true, name: true } },
                  },
                },
                barcodes: { orderBy: { isPrimary: 'desc' }, take: 1 },
              },
            },
          },
        },
      },
    });
    const names = await this.resolveUserNames(rows.map((r) => r.createdById));
    const batchIds = [
      ...new Set(
        rows
          .map((r) => r.unit.purchaseBatchId ?? r.unit.preAcceptTrip?.batchId)
          .filter((x): x is string => Boolean(x)),
      ),
    ];
    const batches = batchIds.length
      ? await this.prisma.purchaseBatch.findMany({
          where: { id: { in: batchIds } },
          select: {
            id: true,
            referenceNo: true,
            supplierName: true,
            documents: { select: { id: true, type: true, title: true, originalName: true } },
          },
        })
      : [];
    const batchMap = new Map(batches.map((b) => [b.id, b]));
    return rows.map((r) => {
      const bId = r.unit.purchaseBatchId ?? r.unit.preAcceptTrip?.batchId ?? null;
      return {
        ...r,
        staffName: r.createdById ? names.get(r.createdById) ?? 'Bilinmeyen Personel' : 'Sistem',
        brandName: r.unit.variant.product.brand?.name ?? r.vendor?.brand ?? '-',
        modelName: r.unit.variant.product.model ?? r.unit.variant.product.name,
        barcodeCode: r.unit.barcodeCode || r.unit.variant.barcodes[0]?.code || r.unit.variant.sku,
        warrantyNumber: r.unit.warrantyNumber ?? null,
        purchaseBatch: bId ? batchMap.get(bId) ?? null : null,
      };
    });
  }

  async updateServiceTicket(ctx: AuditContext, ticketId: string, dto: UpdateServiceTicketDto) {
    return this.prisma.$transaction(async (tx) => {
      const ticket = await tx.serviceTicket.findUnique({
        where: { id: ticketId },
        include: {
          unit: {
            include: {
              variant: {
                include: {
                  product: { select: { name: true } },
                  barcodes: { orderBy: { isPrimary: 'desc' }, take: 1 },
                  equivalenceGroup: { select: { altCode: true, status: true } },
                },
              },
            },
          },
        },
      });
      if (!ticket) throw new NotFoundException('Servis kaydı bulunamadı');
      if (ticket.status === 'RESOLVED' || ticket.status === 'SCRAP') {
        throw new BadRequestException('Kapatılmış servis kaydı güncellenemez');
      }

      const isClosing = dto.status === 'RESOLVED' || dto.status === 'SCRAP';
      const updatedTicket = await tx.serviceTicket.update({
        where: { id: ticketId },
        data: {
          status: dto.status,
          externalVendor: dto.externalVendor !== undefined ? dto.externalVendor.trim() || null : ticket.externalVendor,
          resolutionNotes: dto.resolutionNotes?.trim() || ticket.resolutionNotes,
          closedAt: isClosing ? new Date() : null,
        },
      });

      const unit = ticket.unit;
      const barcodeCode = unit.originalBarcodeCode ?? unit.barcodeCode ?? unit.variant.barcodes[0]?.code ?? unit.variant.sku;

      let nextUnitStatus: UnitStatus = unit.status;
      let nextLocationId = unit.locationId;
      let moveType: MovementType = 'TRANSFER';

      if (dto.status === 'AWAITING_PART') nextUnitStatus = 'AWAITING_PART';
      else if (dto.status === 'IN_PROGRESS') nextUnitStatus = 'IN_SERVICE';
      else if (dto.status === 'EXTERNAL_WAIT') {
        nextUnitStatus = 'EXTERNAL_SERVICE';
        const extLoc = await tx.location.findFirst({ where: { type: 'EXTERNAL_SERVICE', isActive: true } });
        if (extLoc) nextLocationId = extLoc.id;
      } else if (dto.status === 'RESOLVED') {
        // Servis bitti -> Tekrar QC'ye (QC_PENDING) döner
        nextUnitStatus = 'QC_PENDING';
        const stgLoc = await tx.location.findFirst({ where: { type: 'STAGING', isActive: true } });
        if (stgLoc) nextLocationId = stgLoc.id;
      } else if (dto.status === 'SCRAP') {
        nextUnitStatus = 'SCRAP';
        moveType = 'SCRAP';
        const scrapLoc = await tx.location.findFirst({ where: { type: 'SCRAP', isActive: true } });
        if (scrapLoc) nextLocationId = scrapLoc.id;
      }

      const updatedUnit = await tx.unit.update({
        where: { id: unit.id },
        data: {
          status: nextUnitStatus,
          locationId: nextLocationId,
        },
      });

      if (nextLocationId !== unit.locationId || dto.status === 'RESOLVED' || dto.status === 'SCRAP') {
        await tx.stockMovement.create({
          data: {
            unitId: unit.id,
            type: moveType,
            fromLocationId: unit.locationId,
            toLocationId: nextLocationId,
            userId: ctx.userId,
            refType: 'SERVICE_TICKET',
            refId: ticket.id,
            note: `Servis güncelleme (${dto.status})${dto.resolutionNotes ? ': ' + dto.resolutionNotes.trim() : ''}`,
          },
        });
      }

      await this.audit.log(
        ctx,
        'SERVICE_UPDATE',
        'ServiceTicket',
        ticket.id,
        { status: ticket.status },
        { status: dto.status },
        tx,
      );

      return {
        ticket: updatedTicket,
        unit: updatedUnit,
        relabelRequired: dto.status === 'RESOLVED',
        labelPayload: {
          unitId: updatedUnit.id,
          erpSerial: updatedUnit.erpSerial.trim(),
          barcodeCode,
          productName: unit.variant.product.name,
          grade: updatedUnit.qcGrade ?? undefined,
          altCode:
            unit.variant.equivalenceGroup?.status === 'ACTIVE' ? unit.variant.equivalenceGroup.altCode : undefined,
        },
      };
    });
  }

  // ── Sevk ve Bilet Numara Üreticileri (PostgreSQL Sequence) ──
  async makeServiceDispatchNo(tx: Tx): Promise<string> {
    const year = new Date().getFullYear();
    const res = await tx.$queryRawUnsafe<{ val: string }[]>(
      `SELECT nextval('service_dispatch_seq')::text AS val`,
    );
    const num = res?.[0]?.val ?? '1';
    const padded = String(num).padStart(6, '0');
    return `SVK-${year}-${padded}`;
  }

  async makeServiceTicketNo(tx: Tx): Promise<string> {
    const year = new Date().getFullYear();
    const res = await tx.$queryRawUnsafe<{ val: string }[]>(
      `SELECT nextval('service_ticket_seq')::text AS val`,
    );
    const num = res?.[0]?.val ?? '1';
    const padded = String(num).padStart(6, '0');
    return `SRV-${year}-${padded}`;
  }

  // ── Yetkili Servisler (Authorized Vendors) ──
  async listAuthorizedVendors(brand?: string) {
    return this.prisma.authorizedVendor.findMany({
      where: brand
        ? {
          brand: { equals: brand, mode: 'insensitive' },
          isActive: true,
        }
        : undefined,
      orderBy: [{ brand: 'asc' }, { name: 'asc' }],
    });
  }

  async createAuthorizedVendor(ctx: AuditContext, dto: CreateAuthorizedVendorDto) {
    const vendor = await this.prisma.authorizedVendor.create({
      data: {
        name: dto.name.trim(),
        brand: dto.brand.trim(),
        contactName: dto.contactName?.trim() || null,
        phone: dto.phone?.trim() || null,
        email: dto.email?.trim() || null,
        address: dto.address?.trim() || null,
        city: dto.city?.trim() || null,
        notes: dto.notes?.trim() || null,
      },
    });
    await this.audit.log(ctx, 'VENDOR_CREATE', 'AuthorizedVendor', vendor.id, null, vendor);
    return vendor;
  }

  async updateAuthorizedVendor(ctx: AuditContext, id: string, dto: UpdateAuthorizedVendorDto) {
    const existing = await this.prisma.authorizedVendor.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Yetkili servis bulunamadı');

    const updated = await this.prisma.authorizedVendor.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.brand !== undefined ? { brand: dto.brand.trim() } : {}),
        ...(dto.contactName !== undefined ? { contactName: dto.contactName.trim() || null } : {}),
        ...(dto.phone !== undefined ? { phone: dto.phone.trim() || null } : {}),
        ...(dto.email !== undefined ? { email: dto.email.trim() || null } : {}),
        ...(dto.address !== undefined ? { address: dto.address.trim() || null } : {}),
        ...(dto.city !== undefined ? { city: dto.city.trim() || null } : {}),
        ...(dto.notes !== undefined ? { notes: dto.notes.trim() || null } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
    });
    await this.audit.log(ctx, 'VENDOR_UPDATE', 'AuthorizedVendor', id, existing, updated);
    return updated;
  }

  // ── Servis Rafındaki Ürünler (Sevk Edilmeyi Bekleyenler) ──
  async listServiceShelfUnits(brand?: string) {
    const units = await this.prisma.unit.findMany({
      where: {
        status: 'IN_SERVICE',
        serviceDispatchItems: {
          none: {
            dispatch: {
              status: { in: ['PREPARED', 'IN_TRANSIT'] },
            },
          },
        },
        ...(brand
          ? {
            variant: {
              product: {
                brand: {
                  name: { equals: brand, mode: 'insensitive' },
                },
              },
            },
          }
          : {}),
      },
      orderBy: { createdAt: 'desc' },
      include: {
        location: { include: { warehouse: true } },
        serviceTickets: {
          orderBy: { createdAt: 'desc' },
          take: 1,
          include: { vendor: true },
        },
        variant: {
          include: {
            barcodes: { orderBy: { isPrimary: 'desc' }, take: 1 },
            product: {
              include: {
                brand: true,
                category: true,
              },
            },
          },
        },
      },
    });

    return units.map((u) => {
      const ticket = u.serviceTickets[0] ?? null;
      return {
        id: u.id,
        erpSerial: u.erpSerial.trim(),
        manufacturerSerial: u.manufacturerSerial?.trim() || null,
        warrantyNumber: u.warrantyNumber?.trim() || null,
        barcodeCode: u.barcodeCode || u.variant.barcodes[0]?.code || u.variant.sku,
        qcGrade: u.qcGrade,
        conditionTag: u.conditionTag,
        qcNotes: u.qcNotes,
        status: u.status,
        brand: u.variant.product.brand?.name ?? 'Diğer',
        model: u.variant.product.model ?? u.variant.name,
        productName: u.variant.product.name,
        sku: u.variant.sku,
        locationCode: u.location?.code ?? '-',
        warehouseName: u.location?.warehouse?.name ?? '-',
        serviceTicket: ticket
          ? {
            id: ticket.id,
            ticketNo: ticket.ticketNo,
            issueDescription: ticket.issueDescription,
            status: ticket.status,
            vendorId: ticket.vendorId,
            vendorName: ticket.vendor?.name ?? ticket.externalVendor,
          }
          : null,
      };
    });
  }

  // ── Servis Sevk Formları (Service Dispatches) ──
  async listServiceDispatches(brand?: string, status?: ServiceDispatchStatus) {
    const dispatches = await this.prisma.serviceDispatch.findMany({
      where: {
        ...(brand ? { brand: { equals: brand, mode: 'insensitive' } } : {}),
        ...(status ? { status } : {}),
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        vendor: true,
        _count: { select: { items: true } },
      },
    });

    const userIds = dispatches.flatMap((d) => [d.carrierId, d.warehouseManagerId]);
    const names = await this.resolveUserNames(userIds);

    return dispatches.map((d) => ({
      ...d,
      itemCount: d._count.items,
      carrierName: d.carrierId ? names.get(d.carrierId) ?? 'Bilinmeyen Personel' : null,
      warehouseManagerName: d.warehouseManagerId
        ? names.get(d.warehouseManagerId) ?? 'Bilinmeyen Personel'
        : null,
    }));
  }

  async getServiceDispatch(id: string, client?: Tx) {
    const db = client ?? this.prisma;
    const dispatch = await db.serviceDispatch.findUnique({
      where: { id },
      include: {
        vendor: true,
        items: {
          include: {
            serviceTicket: true,
            unit: {
              include: {
                location: { include: { warehouse: true } },
                variant: {
                  include: {
                    barcodes: { orderBy: { isPrimary: 'desc' }, take: 1 },
                    product: { include: { brand: true } },
                  },
                },
              },
            },
          },
          orderBy: { createdAt: 'asc' },
        },
      },
    });

    if (!dispatch) throw new NotFoundException('Servis sevk formu bulunamadı');

    const names = await this.resolveUserNames([dispatch.carrierId, dispatch.warehouseManagerId]);
    const carrierName = dispatch.carrierId ? names.get(dispatch.carrierId) ?? 'Bilinmeyen Personel' : null;
    const warehouseManagerName = dispatch.warehouseManagerId
      ? names.get(dispatch.warehouseManagerId) ?? 'Bilinmeyen Personel'
      : null;

    // Tablo satırlarını resimdeki form formatına uyarla:
    // No | Servis No | Marka | Model | Barkod | Pixa Seri | Orijinal Seri | Arıza
    const formattedItems = dispatch.items.map((item, index) => {
      const u = item.unit;
      return {
        id: item.id,
        index: index + 1,
        unitId: u.id,
        serviceNo: item.serviceTicket?.ticketNo ?? '-',
        brand: u.variant?.product?.brand?.name ?? dispatch.brand ?? '-',
        model: u.variant?.product?.model ?? u.variant?.name ?? '-',
        barcode: u.barcodeCode || u.variant?.barcodes?.[0]?.code || u.variant?.sku || '-',
        pixaSeri: u.erpSerial.trim(),
        originalSeri: u.manufacturerSerial?.trim() || '',
        warrantyNumber: u.warrantyNumber?.trim() || '',
        issueDescription:
          item.issueDescription ||
          item.serviceTicket?.issueDescription ||
          u.qcNotes ||
          'Arızalı / Parça Eksik',
        qcGrade: u.qcGrade,
        status: u.status,
      };
    });

    return {
      ...dispatch,
      carrier: dispatch.carrierId ? { id: dispatch.carrierId, fullName: carrierName } : null,
      warehouseManager: dispatch.warehouseManagerId
        ? { id: dispatch.warehouseManagerId, fullName: warehouseManagerName }
        : null,
      totalUnits: formattedItems.length,
      formattedItems,
    };
  }

  async createServiceDispatch(user: AuthUser, ctx: AuditContext, dto: CreateServiceDispatchDto) {
    if (!dto.unitIds || dto.unitIds.length === 0) {
      throw new BadRequestException('Sevk formu oluşturmak için en az 1 ürün seçilmelidir');
    }

    return this.prisma.$transaction(async (tx) => {
      const vendor = await tx.authorizedVendor.findUnique({
        where: { id: dto.vendorId },
      });
      if (!vendor || !vendor.isActive) {
        throw new BadRequestException('Seçilen yetkili servis bulunamadı veya pasif');
      }

      // Servise götürecek personel (carrier)
      const carrierId = dto.carrierId || user.id;
      const carrier = await tx.user.findUnique({ where: { id: carrierId } });
      if (!carrier || !carrier.isActive) {
        throw new BadRequestException('Servise götürecek personel bulunamadı veya pasif');
      }

      const warehouseManagerId = dto.warehouseManagerId || user.id;

      // Ürünleri ve biletleri getir
      const units = await tx.unit.findMany({
        where: { id: { in: dto.unitIds } },
        include: {
          variant: {
            include: {
              product: { include: { brand: true } },
              barcodes: { orderBy: { isPrimary: 'desc' }, take: 1 },
            },
          },
          serviceTickets: {
            where: { status: { in: ['OPEN', 'IN_PROGRESS', 'AWAITING_PART', 'EXTERNAL_WAIT'] } },
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
          serviceDispatchItems: {
            where: {
              dispatch: {
                status: { in: ['PREPARED', 'IN_TRANSIT'] },
              },
            },
          },
        },
      });

      if (units.length !== dto.unitIds.length) {
        throw new BadRequestException('Seçilen bazı ürünler veritabanında bulunamadı');
      }

      for (const u of units) {
        if (u.serviceDispatchItems.length > 0) {
          throw new BadRequestException(`${u.erpSerial.trim()} ürünü zaten aktif bir sevk formunda yer alıyor`);
        }
        // Marka kontrolü (Yetkili servis markası ile ürün markası uyumlu olmalı)
        const unitBrand = u.variant?.product?.brand?.name?.trim().toLowerCase();
        const vendorBrand = vendor.brand.trim().toLowerCase();
        if (unitBrand && !vendorBrand.includes(unitBrand) && !unitBrand.includes(vendorBrand)) {
          throw new BadRequestException(
            `"${u.erpSerial.trim()}" (${u.variant.product.brand?.name}) ürünü ${vendor.name} (${vendor.brand}) yetkili servisine sevk edilemez. Tüm ürünler ${vendor.brand} markasına ait olmalıdır!`,
          );
        }
      }

      const dispatchNo = await this.makeServiceDispatchNo(tx);

      const dispatch = await tx.serviceDispatch.create({
        data: {
          dispatchNo,
          status: 'PREPARED',
          vendorId: vendor.id,
          brand: vendor.brand,
          carrierId,
          warehouseManagerId,
          notes: dto.notes?.trim() || null,
        },
      });

      for (const u of units) {
        let ticket = u.serviceTickets[0];
        if (!ticket) {
          const ticketNo = await this.makeServiceTicketNo(tx);
          ticket = await tx.serviceTicket.create({
            data: {
              unitId: u.id,
              ticketNo,
              type: 'EXTERNAL',
              status: 'EXTERNAL_WAIT',
              issueDescription: u.qcNotes || 'Yetkili servis sevk',
              vendorId: vendor.id,
              externalVendor: vendor.name,
              createdById: user.id,
            },
          });
        } else {
          let ticketNo = ticket.ticketNo;
          if (!ticketNo) {
            ticketNo = await this.makeServiceTicketNo(tx);
          }
          ticket = await tx.serviceTicket.update({
            where: { id: ticket.id },
            data: {
              ticketNo,
              vendorId: vendor.id,
              externalVendor: vendor.name,
              type: 'EXTERNAL',
              status: 'EXTERNAL_WAIT',
            },
          });
        }

        await tx.serviceDispatchItem.create({
          data: {
            dispatchId: dispatch.id,
            unitId: u.id,
            serviceTicketId: ticket.id,
            issueDescription: ticket.issueDescription || u.qcNotes || 'Arızalı / Parça Eksik',
          },
        });

        await this.event(tx, {
          actorId: user.id,
          eventType: 'SERVICE_DISPATCH_ITEM_ADDED',
          unitId: u.id,
          serviceDispatchId: dispatch.id,
          note: `Sevk Formu #${dispatchNo} (${vendor.name}) içine eklendi`,
        });
      }

      await this.audit.log(
        ctx,
        'DISPATCH_CREATE',
        'ServiceDispatch',
        dispatch.id,
        null,
        {
          dispatchNo,
          vendorId: vendor.id,
          itemCount: units.length,
        },
        tx,
      );

      return this.getServiceDispatch(dispatch.id, tx);
    });
  }

  // Şirket İçi Teslim Onayı: Depo Yöneticisi -> Servis Personeli
  async handoverServiceDispatch(user: AuthUser, ctx: AuditContext, id: string, dto: HandoverServiceDispatchDto) {
    return this.prisma.$transaction(async (tx) => {
      const dispatch = await tx.serviceDispatch.findUnique({
        where: { id },
        include: { items: true },
      });
      if (!dispatch) throw new NotFoundException('Sevk formu bulunamadı');
      if (dispatch.status !== 'PREPARED') {
        throw new BadRequestException(`Sevk formu şirket içi teslim için uygun durumda değil (${dispatch.status})`);
      }

      const carrierId = dto.carrierId || dispatch.carrierId;
      const warehouseManagerId = dto.warehouseManagerId || dispatch.warehouseManagerId || user.id;

      await tx.serviceDispatch.update({
        where: { id },
        data: {
          status: 'IN_TRANSIT',
          internalHandoverAt: new Date(),
          carrierId,
          warehouseManagerId,
          notes: dto.notes?.trim() ? `${dispatch.notes ? dispatch.notes + ' | ' : ''}${dto.notes.trim()}` : dispatch.notes,
        },
      });

      for (const item of dispatch.items) {
        await this.event(tx, {
          actorId: user.id,
          eventType: 'SERVICE_DISPATCH_HANDOVER',
          unitId: item.unitId,
          serviceDispatchId: dispatch.id,
          note: 'Şirket içi teslim onaylandı -> Servis personeli araca yükledi',
        });
      }

      await this.audit.log(
        ctx,
        'DISPATCH_HANDOVER',
        'ServiceDispatch',
        id,
        { status: dispatch.status },
        { status: 'IN_TRANSIT' },
        tx,
      );

      return this.getServiceDispatch(id, tx);
    });
  }

  // Yetkili Servise Fiziki Teslimat Onayı: Servis Personeli -> Yetkili Servis Personeli
  async deliverServiceDispatch(user: AuthUser, ctx: AuditContext, id: string, dto: DeliverServiceDispatchDto) {
    return this.prisma.$transaction(async (tx) => {
      const dispatch = await tx.serviceDispatch.findUnique({
        where: { id },
        include: {
          vendor: true,
          items: { include: { unit: true } },
        },
      });
      if (!dispatch) throw new NotFoundException('Sevk formu bulunamadı');
      if (dispatch.status !== 'IN_TRANSIT' && dispatch.status !== 'PREPARED') {
        throw new BadRequestException(`Sevk formu yetkili servise teslimat için uygun durumda değil (${dispatch.status})`);
      }

      const extLoc = await tx.location.findFirst({ where: { type: 'EXTERNAL_SERVICE', isActive: true } });

      await tx.serviceDispatch.update({
        where: { id },
        data: {
          status: 'DELIVERED',
          deliveredAt: new Date(),
          deliveredToPerson: dto.deliveredToPerson.trim(),
          notes: dto.notes?.trim() ? `${dispatch.notes ? dispatch.notes + ' | ' : ''}${dto.notes.trim()}` : dispatch.notes,
        },
      });

      for (const item of dispatch.items) {
        const u = item.unit;
        const nextLocId = extLoc ? extLoc.id : u.locationId;

        await tx.unit.update({
          where: { id: u.id },
          data: {
            status: 'EXTERNAL_SERVICE',
            locationId: nextLocId,
          },
        });

        await tx.stockMovement.create({
          data: {
            unitId: u.id,
            type: 'TRANSFER',
            fromLocationId: u.locationId,
            toLocationId: nextLocId,
            userId: user.id,
            refType: 'SERVICE_DISPATCH',
            refId: dispatch.id,
            note: `Yetkili servise teslim edildi (${dispatch.vendor.name} · Teslim Alan: ${dto.deliveredToPerson})`,
          },
        });

        await this.event(tx, {
          actorId: user.id,
          eventType: 'SERVICE_DISPATCH_DELIVERED',
          unitId: u.id,
          serviceDispatchId: dispatch.id,
          note: `Yetkili servise (${dispatch.vendor.name}) teslim edildi. İmzalı Teslim Alan: ${dto.deliveredToPerson}`,
        });
      }

      await this.audit.log(
        ctx,
        'DISPATCH_DELIVER',
        'ServiceDispatch',
        id,
        { status: dispatch.status },
        { status: 'DELIVERED', deliveredToPerson: dto.deliveredToPerson },
        tx,
      );

      return this.getServiceDispatch(id, tx);
    });
  }

  // Yetkili Servisten Geri Gelen Ürünün Depoya Kabulü -> KK'ya Yönlendirilir
  async returnServiceUnit(user: AuthUser, ctx: AuditContext, dto: ReturnServiceUnitDto) {
    return this.prisma.$transaction(async (tx) => {
      const unit = await tx.unit.findUnique({
        where: { id: dto.unitId },
        include: {
          serviceTickets: {
            where: { status: { in: ['OPEN', 'IN_PROGRESS', 'AWAITING_PART', 'EXTERNAL_WAIT'] } },
            orderBy: { createdAt: 'desc' },
            take: 1,
          },
          serviceDispatchItems: {
            orderBy: { createdAt: 'desc' },
            take: 1,
            include: { dispatch: true },
          },
        },
      });
      if (!unit) throw new NotFoundException('Ürün bulunamadı');

      const ticket = unit.serviceTickets[0];
      const dispatchItem = unit.serviceDispatchItems[0];
      const stgLoc = await tx.location.findFirst({ where: { type: 'STAGING', isActive: true } });

      // Servisten dönen ürün tekrar kalite kontrol muayenesine gitmelidir
      const nextLocId = stgLoc ? stgLoc.id : unit.locationId;
      await tx.unit.update({
        where: { id: unit.id },
        data: {
          status: 'QC_PENDING',
          locationId: nextLocId,
        },
      });

      if (ticket) {
        await tx.serviceTicket.update({
          where: { id: ticket.id },
          data: {
            status: dto.isResolved === false ? 'AWAITING_PART' : 'RESOLVED',
            resolutionNotes:
              dto.resolutionNotes?.trim() ||
              'Yetkili servisten depoya geri teslim alındı -> KK yeniden muayene bekliyor',
            closedAt: dto.isResolved === false ? null : new Date(),
          },
        });
      }

      await tx.stockMovement.create({
        data: {
          unitId: unit.id,
          type: 'TRANSFER',
          fromLocationId: unit.locationId,
          toLocationId: nextLocId,
          userId: user.id,
          refType: 'SERVICE_RETURN',
          refId: ticket?.id ?? dispatchItem?.dispatchId ?? null,
          note: `Yetkili servisten depoya döndü -> KK Alanına alındı (${dto.resolutionNotes || 'Tamir/Tedarik tamamlandı'})`,
        },
      });

      await this.event(tx, {
        actorId: user.id,
        eventType: 'SERVICE_UNIT_RETURNED',
        unitId: unit.id,
        serviceDispatchId: dispatchItem?.dispatchId ?? null,
        note: 'Yetkili servisten depoya döndü -> Tekrar KK Giriş bekliyor',
      });

      if (dispatchItem?.dispatchId) {
        const remainingItems = await tx.serviceDispatchItem.count({
          where: {
            dispatchId: dispatchItem.dispatchId,
            unit: { status: 'EXTERNAL_SERVICE' },
          },
        });
        if (remainingItems === 0) {
          await tx.serviceDispatch.update({
            where: { id: dispatchItem.dispatchId },
            data: { status: 'COMPLETED' },
          });
        }
      }

      await this.audit.log(
        ctx,
        'SERVICE_RETURN',
        'Unit',
        unit.id,
        { status: unit.status },
        { status: 'QC_PENDING' },
        tx,
      );

      return {
        unitId: unit.id,
        erpSerial: unit.erpSerial.trim(),
        status: 'QC_PENDING',
        locationCode: stgLoc?.code ?? '-',
        message: 'Ürün yetkili servisten depoya kabul edildi ve KK yeniden muayene kuyruğuna alındı',
      };
    });
  }

  // ── 6. Kalite Kontrol Ürün Talepleri (KK Yöneticisi -> Depo Yöneticisi) ──

  /** Talebin ilişkili olduğu Alternatif Kod Grubu varsa gruptaki tüm varyant ID'lerini döndürür. */
  private async resolveRequestGroupVariantIds(
    db: any,
    r: { variantId?: string | null; productId?: string | null; barcodeCode?: string | null },
  ): Promise<string[] | null> {
    if (!db?.variant?.findMany) return null;

    if (r.variantId && typeof db.variant.findUnique === 'function') {
      const v = await db.variant.findUnique({
        where: { id: r.variantId },
        select: { equivalenceGroupId: true },
      });
      if (v?.equivalenceGroupId) {
        const members = await db.variant.findMany({
          where: { equivalenceGroupId: v.equivalenceGroupId },
          select: { id: true },
        });
        if (members?.length) return members.map((m: { id: string }) => m.id);
      }
    }

    if (r.productId) {
      const pVars = await db.variant.findMany({
        where: { productId: r.productId },
        select: { id: true, equivalenceGroupId: true },
      });
      const grpId = pVars?.find((x: { equivalenceGroupId?: string | null }) => x.equivalenceGroupId)?.equivalenceGroupId;
      if (grpId) {
        const members = await db.variant.findMany({
          where: { equivalenceGroupId: grpId },
          select: { id: true },
        });
        if (members?.length) return members.map((m: { id: string }) => m.id);
      }
    }

    if (r.barcodeCode && typeof db?.productEquivalenceGroup?.findFirst === 'function') {
      const upper = r.barcodeCode.trim().toUpperCase();
      if (/^TCH-ALT-\d+$/i.test(upper)) {
        const g = await db.productEquivalenceGroup.findFirst({
          where: { altCode: { equals: upper, mode: 'insensitive' }, status: 'ACTIVE' },
          include: { variants: { select: { id: true } } },
        });
        if (g?.variants?.length) return g.variants.map((v: { id: string }) => v.id);
      }
    }

    return null;
  }

  async createRequest(user: AuthUser, ctx: AuditContext, dto: CreateQcRequestDto) {
    const qty = Math.max(1, Number(dto.requestedQty) || 1);
    const productName = dto.productName?.trim();
    if (!productName) {
      throw new BadRequestException('Ürün adı veya tanımı zorunludur');
    }

    if (dto.assignedWarehouseUserId) {
      await this.requireStaffWithAnyPermission(
        dto.assignedWarehouseUserId,
        ['warehouse.manage', 'warehouse.handover', 'goods_receipt.write'],
        'Depo Sorumlusu',
      );
    }

    let resolvedVariantId = dto.variantId || null;
    let resolvedProductId = dto.productId || null;
    const rawBarcode = dto.barcodeCode?.trim() || null;

    if (!resolvedVariantId && rawBarcode && /^TCH-ALT-\d+$/i.test(rawBarcode) && (this.prisma as any).productEquivalenceGroup?.findFirst) {
      const g = await this.prisma.productEquivalenceGroup.findFirst({
        where: { altCode: { equals: rawBarcode.toUpperCase(), mode: 'insensitive' }, status: 'ACTIVE' },
        include: { variants: { take: 1, select: { id: true, productId: true } } },
      });
      if (g?.variants?.[0]) {
        resolvedVariantId = g.masterVariantId ?? g.variants[0].id;
        resolvedProductId = g.variants[0].productId;
      }
    }

    return this.prisma.$transaction(async (tx) => {
      const request = await tx.qcRequest.create({
        data: {
          requestNo: makeDocNo('QCR'),
          status: 'PENDING',
          requestedById: user.id,
          assignedWarehouseUserId: dto.assignedWarehouseUserId || null,
          productId: resolvedProductId,
          variantId: resolvedVariantId,
          barcodeCode: rawBarcode,
          productName,
          requestedQty: qty,
          note: dto.note?.trim() || null,
        },
        include: {
          product: true,
          variant: true,
        },
      });

      await this.event(tx, {
        actorId: user.id,
        targetUserId: dto.assignedWarehouseUserId || null,
        eventType: 'QC_REQUEST_CREATED',
        qcRequestId: request.id,
        note: `${user.fullName} (${qty} adet) "${productName}" için kalite kontrol talebi oluşturdu`,
        data: {
          requestNo: request.requestNo,
          productName,
          requestedQty: qty,
          barcodeCode: dto.barcodeCode,
        },
      });

      await this.audit.log(
        ctx,
        'QC_REQUEST_CREATE',
        'QcRequest',
        request.id,
        undefined,
        {
          requestNo: request.requestNo,
          productName,
          requestedQty: qty,
          assignedWarehouseUserId: dto.assignedWarehouseUserId,
        },
        tx,
      );

      return request;
    });
  }

  async listRequests(user: AuthUser, query?: { status?: QcRequestStatus; scope?: 'all' | 'me' }) {
    const isManager = user.permissions.includes('user.manage') || user.permissions.includes('qc.manage');
    const scopeMe = query?.scope === 'me' || (!isManager && !user.permissions.includes('warehouse.manage'));

    const where: Prisma.QcRequestWhereInput = {
      ...(query?.status ? { status: query.status } : {}),
      ...(scopeMe
        ? {
          OR: [
            { requestedById: user.id },
            { assignedWarehouseUserId: user.id },
          ],
        }
        : {}),
    };

    const requests = await this.prisma.qcRequest.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        product: { select: { id: true, name: true, model: true, imageUrl: true } },
        variant: { select: { id: true, name: true, sku: true } },
        qcTransfer: { select: { id: true, transferNo: true, status: true } },
      },
      take: 100,
    });

    const userIds = [
      ...requests.map((r) => r.requestedById),
      ...requests.map((r) => r.assignedWarehouseUserId),
      ...requests.map((r) => r.respondedById),
    ].filter((id): id is string => Boolean(id));

    const usersMap = await this.userNames(userIds);

    const results = await Promise.all(
      requests.map(async (r) => {
        let availableCount = 0;
        const groupVariantIds = await this.resolveRequestGroupVariantIds(this.prisma, r);
        if (groupVariantIds && groupVariantIds.length > 0) {
          availableCount = await this.prisma.unit.count({
            where: {
              variantId: { in: groupVariantIds },
              status: { in: ['STAGING', 'SELLABLE', 'SELLABLE_PENDING_PUTAWAY', 'RETURN_QUARANTINE'] },
              qcTransferItems: { none: { transfer: { status: 'PENDING_ACCEPTANCE' } } },
            },
          });
        } else if (r.variantId) {
          availableCount = await this.prisma.unit.count({
            where: {
              variantId: r.variantId,
              status: { in: ['STAGING', 'SELLABLE', 'SELLABLE_PENDING_PUTAWAY', 'RETURN_QUARANTINE'] },
              qcTransferItems: { none: { transfer: { status: 'PENDING_ACCEPTANCE' } } },
            },
          });
        } else if (r.productId) {
          availableCount = await this.prisma.unit.count({
            where: {
              variant: { productId: r.productId },
              status: { in: ['STAGING', 'SELLABLE', 'SELLABLE_PENDING_PUTAWAY', 'RETURN_QUARANTINE'] },
              qcTransferItems: { none: { transfer: { status: 'PENDING_ACCEPTANCE' } } },
            },
          });
        } else if (r.barcodeCode) {
          availableCount = await this.prisma.unit.count({
            where: {
              barcodeCode: r.barcodeCode,
              status: { in: ['STAGING', 'SELLABLE', 'SELLABLE_PENDING_PUTAWAY', 'RETURN_QUARANTINE'] },
              qcTransferItems: { none: { transfer: { status: 'PENDING_ACCEPTANCE' } } },
            },
          });
        }

        return {
          ...r,
          requestedByName: usersMap.get(r.requestedById) ?? 'KK Sorumlusu',
          assignedWarehouseUserName: r.assignedWarehouseUserId ? usersMap.get(r.assignedWarehouseUserId) ?? null : null,
          respondedByName: r.respondedById ? usersMap.get(r.respondedById) ?? null : null,
          availableCount,
        };
      }),
    );

    return results;
  }

  async getRequestCandidates(requestId: string) {
    const request = await this.prisma.qcRequest.findUnique({
      where: { id: requestId },
    });
    if (!request) throw new NotFoundException('Kalite kontrol talebi bulunamadı');

    const groupVariantIds = await this.resolveRequestGroupVariantIds(this.prisma, request);

    const whereClause: Prisma.UnitWhereInput = {
      status: { in: ['STAGING', 'SELLABLE', 'SELLABLE_PENDING_PUTAWAY', 'RETURN_QUARANTINE'] },
      qcTransferItems: { none: { transfer: { status: 'PENDING_ACCEPTANCE' } } },
      ...(groupVariantIds && groupVariantIds.length > 0
        ? { variantId: { in: groupVariantIds } }
        : request.variantId
          ? { variantId: request.variantId }
          : request.productId
            ? { variant: { productId: request.productId } }
            : request.barcodeCode
              ? { barcodeCode: request.barcodeCode }
              : {}),
    };

    const units = await this.prisma.unit.findMany({
      where: whereClause,
      include: {
        variant: { include: { product: true } },
        location: true,
      },
      take: 50,
      orderBy: { createdAt: 'asc' },
    });

    return {
      request,
      availableUnits: units.map((u) => ({
        id: u.id,
        erpSerial: u.erpSerial.trim(),
        productName: u.variant?.product?.name ?? request.productName,
        variantName: u.variant?.name ?? '-',
        barcodeCode: u.barcodeCode ?? '-',
        status: u.status,
        location: u.location ? `${u.location.code} (${u.location.type})` : 'Geçici / Giriş Alanı',
      })),
    };
  }

  async respondRequest(user: AuthUser, ctx: AuditContext, requestId: string, dto: RespondQcRequestDto) {
    return this.prisma.$transaction(async (tx) => {
      const request = await tx.qcRequest.findUnique({
        where: { id: requestId },
      });
      if (!request) throw new NotFoundException('Talep bulunamadı');
      if (request.status !== 'PENDING') {
        throw new BadRequestException(`Bu talep zaten "${request.status}" durumunda`);
      }

      const now = new Date();

      if (dto.decision === 'NOT_AVAILABLE') {
        const updated = await tx.qcRequest.update({
          where: { id: requestId },
          data: {
            status: 'NOT_AVAILABLE',
            responseNote: dto.responseNote?.trim() || 'Depo stoğunda uygun ürün bulunamadı.',
            respondedById: user.id,
            respondedAt: now,
            dismissedByRequester: false,
          },
        });

        await this.event(tx, {
          actorId: user.id,
          targetUserId: request.requestedById,
          eventType: 'QC_REQUEST_NOT_AVAILABLE',
          qcRequestId: request.id,
          note: `${user.fullName} talep edilen ürünün depoda olmadığını bildirdi: ${updated.responseNote}`,
          data: { requestNo: request.requestNo, productName: request.productName },
        });

        await this.audit.log(
          ctx,
          'QC_REQUEST_RESPOND',
          'QcRequest',
          request.id,
          { status: request.status },
          { status: 'NOT_AVAILABLE', responseNote: updated.responseNote },
          tx,
        );

        return {
          request: updated,
          transfer: null,
          message: 'Ürünün depoda olmadığı bildirimi KK yöneticisine iletildi.',
        };
      }

      // decision === 'ACCEPT'
      let targetUnitIds: string[] = [];

      if (dto.unitIds && dto.unitIds.length > 0) {
        targetUnitIds = [...new Set(dto.unitIds)];
        const units = await tx.unit.findMany({
          where: { id: { in: targetUnitIds } },
          include: {
            qcTransferItems: {
              where: { transfer: { status: 'PENDING_ACCEPTANCE' } },
            },
          },
        });
        if (units.length !== targetUnitIds.length) {
          throw new NotFoundException('Seçilen cihazlardan bazıları bulunamadı');
        }
        for (const u of units) {
          if (!canHandoverToQc(u.status)) {
            throw new BadRequestException(`${u.erpSerial.trim()} teslim fişine eklenemez (Durum: ${u.status})`);
          }
          if (u.qcTransferItems.length > 0) {
            throw new BadRequestException(`${u.erpSerial.trim()} zaten başka bir onay bekleyen fişte yer alıyor`);
          }
        }
      } else {
        const groupVariantIds = await this.resolveRequestGroupVariantIds(tx, request);
        const whereClause: Prisma.UnitWhereInput = {
          status: { in: ['STAGING', 'SELLABLE', 'SELLABLE_PENDING_PUTAWAY', 'RETURN_QUARANTINE'] },
          qcTransferItems: { none: { transfer: { status: 'PENDING_ACCEPTANCE' } } },
          ...(groupVariantIds && groupVariantIds.length > 0
            ? { variantId: { in: groupVariantIds } }
            : request.variantId
              ? { variantId: request.variantId }
              : request.productId
                ? { variant: { productId: request.productId } }
                : request.barcodeCode
                  ? { barcodeCode: request.barcodeCode }
                  : {}),
        };

        const matchingUnits = await tx.unit.findMany({
          where: whereClause,
          take: request.requestedQty,
          orderBy: { createdAt: 'asc' },
        });

        if (matchingUnits.length === 0) {
          throw new BadRequestException(
            'Depoda bu ürüne ait uygun birim bulunamadı. Lütfen "Depoda Ürün Yok" seçeneğini kullanın.',
          );
        }

        targetUnitIds = matchingUnits.map((u) => u.id);
      }

      const transfer = await tx.qcTransfer.create({
        data: {
          transferNo: makeDocNo('KKG'),
          status: 'PENDING_ACCEPTANCE',
          handedOverById: user.id,
          handedOverToId: request.requestedById,
          note: dto.responseNote?.trim() || `KK Talebi (${request.requestNo}) karşılığı depodan teslim edildi`,
          items: {
            create: targetUnitIds.map((unitId) => ({ unitId })),
          },
        },
        include: { items: true },
      });

      const updated = await tx.qcRequest.update({
        where: { id: requestId },
        data: {
          status: 'ACCEPTED',
          qcTransferId: transfer.id,
          responseNote: dto.responseNote?.trim() || `${targetUnitIds.length} adet cihaz KK'ya teslim fişine aktarıldı`,
          respondedById: user.id,
          respondedAt: now,
        },
      });

      await this.event(tx, {
        actorId: user.id,
        targetUserId: request.requestedById,
        eventType: 'QC_REQUEST_ACCEPTED',
        qcRequestId: request.id,
        qcTransferId: transfer.id,
        note: `${user.fullName} talebi kabul etti ve ${transfer.transferNo} nolu KK teslim fişini oluşturdu (${targetUnitIds.length} adet)`,
        data: { requestNo: request.requestNo, transferNo: transfer.transferNo, unitCount: targetUnitIds.length },
      });

      await this.audit.log(
        ctx,
        'QC_REQUEST_RESPOND',
        'QcRequest',
        request.id,
        { status: request.status },
        { status: 'ACCEPTED', qcTransferId: transfer.id, unitCount: targetUnitIds.length },
        tx,
      );

      return {
        request: updated,
        transfer,
        message: `${targetUnitIds.length} adet ürün seçildi ve ${transfer.transferNo} teslim fişi oluşturuldu.`,
      };
    });
  }

  async dismissRequestAlert(user: AuthUser, ctx: AuditContext, requestId: string) {
    const request = await this.prisma.qcRequest.findUnique({ where: { id: requestId } });
    if (!request) throw new NotFoundException('Talep bulunamadı');
    const updated = await this.prisma.qcRequest.update({
      where: { id: requestId },
      data: { dismissedByRequester: true },
    });
    return updated;
  }

  async cancelRequest(user: AuthUser, ctx: AuditContext, requestId: string) {
    const request = await this.prisma.qcRequest.findUnique({ where: { id: requestId } });
    if (!request) throw new NotFoundException('Talep bulunamadı');
    if (request.status !== 'PENDING') {
      throw new BadRequestException('Yalnızca onay bekleyen talepler iptal edilebilir');
    }
    const updated = await this.prisma.qcRequest.update({
      where: { id: requestId },
      data: { status: 'CANCELLED' },
    });
    return updated;
  }

  // ── Genel Sarf Malzeme & Personel Zimmet Sistemi ──

  async listConsumables() {
    const [items, users, transactions] = await Promise.all([
      this.prisma.consumableItem.findMany({
        where: { isActive: true },
        include: { staffInventories: true },
        orderBy: { name: 'asc' },
      }),
      this.prisma.user.findMany({
        where: { isActive: true },
        select: { id: true, fullName: true, email: true },
        orderBy: { fullName: 'asc' },
      }),
      this.prisma.consumableTransaction.findMany({
        take: 40,
        orderBy: { createdAt: 'desc' },
        include: { consumable: { select: { code: true, name: true, unit: true } } },
      }),
    ]);

    const userMap = new Map(users.map((u) => [u.id, u]));
    return {
      items: items.map((it) => ({
        ...it,
        staffInventories: it.staffInventories
          .filter((si) => si.quantityAvailable > 0)
          .map((si) => ({
            ...si,
            userName: userMap.get(si.userId)?.fullName ?? 'Personel',
            userEmail: userMap.get(si.userId)?.email ?? '',
          })),
      })),
      staffUsers: users,
      transactions: transactions.map((tx) => ({
        ...tx,
        userName: tx.userId ? (userMap.get(tx.userId)?.fullName ?? null) : null,
        performedByName: userMap.get(tx.performedById)?.fullName ?? 'Sistem',
      })),
    };
  }

  async getMyConsumables(user: AuthUser) {
    const rows = await this.prisma.staffConsumableInventory.findMany({
      where: { userId: user.id, consumable: { isActive: true } },
      include: { consumable: true },
      orderBy: { consumable: { name: 'asc' } },
    });
    return rows.map((r) => ({
      id: r.id,
      consumableId: r.consumableId,
      code: r.consumable.code,
      name: r.consumable.name,
      unit: r.consumable.unit,
      quantityAvailable: r.quantityAvailable,
      lowStockThreshold: r.consumable.lowStockThreshold,
    }));
  }

  async createOrRestockConsumable(
    user: AuthUser,
    body: { consumableId?: string; code?: string; name?: string; unit?: string; quantity?: number; lowStockThreshold?: number; note?: string },
  ) {
    const qty = Math.max(0, Math.floor(Number(body.quantity ?? 0)));
    return this.prisma.$transaction(async (tx) => {
      if (body.consumableId) {
        const existing = await tx.consumableItem.findUnique({ where: { id: body.consumableId } });
        if (!existing) throw new NotFoundException('Sarf malzeme bulunamadı');
        if (qty <= 0) throw new BadRequestException('Eklenecek miktar 0’dan büyük olmalıdır');
        const updated = await tx.consumableItem.update({
          where: { id: existing.id },
          data: { mainStockQty: { increment: qty } },
        });
        await tx.consumableTransaction.create({
          data: {
            consumableId: existing.id,
            transactionType: 'RESTOCK',
            quantity: qty,
            performedById: user.id,
            note: body.note?.trim() || 'Ana stok girişi',
          },
        });
        return updated;
      }

      const name = body.name?.trim();
      const code = (body.code?.trim() || name || '').toUpperCase().replace(/[^A-Z0-9_-]+/g, '_');
      if (!name || !code) {
        throw new BadRequestException('Sarf malzeme adı ve kodu zorunludur');
      }
      const created = await tx.consumableItem.create({
        data: {
          code,
          name,
          unit: body.unit?.trim() || 'ADET',
          mainStockQty: qty,
          lowStockThreshold: Math.max(0, Math.floor(Number(body.lowStockThreshold ?? 5))),
        },
      });
      if (qty > 0) {
        await tx.consumableTransaction.create({
          data: {
            consumableId: created.id,
            transactionType: 'RESTOCK',
            quantity: qty,
            performedById: user.id,
            note: body.note?.trim() || 'İlk stok girişi',
          },
        });
      }
      return created;
    });
  }

  async assignConsumableToStaff(
    user: AuthUser,
    body: { consumableId: string; targetUserId: string; quantity: number; note?: string },
  ) {
    const qty = Math.floor(Number(body.quantity ?? 0));
    if (!body.consumableId || !body.targetUserId || qty <= 0) {
      throw new BadRequestException('Malzeme, personel ve geçerli bir miktar seçilmelidir');
    }
    return this.prisma.$transaction(async (tx) => {
      const item = await tx.consumableItem.findUnique({ where: { id: body.consumableId } });
      if (!item) throw new NotFoundException('Sarf malzeme bulunamadı');
      if (item.mainStockQty < qty) {
        throw new BadRequestException(`Ana stok yetersiz (Mevcut: ${item.mainStockQty}, İstenen: ${qty})`);
      }
      await tx.consumableItem.update({
        where: { id: item.id },
        data: { mainStockQty: { decrement: qty } },
      });
      const inv = await tx.staffConsumableInventory.upsert({
        where: { userId_consumableId: { userId: body.targetUserId, consumableId: item.id } },
        create: { userId: body.targetUserId, consumableId: item.id, quantityAvailable: qty },
        update: { quantityAvailable: { increment: qty } },
      });
      await tx.consumableTransaction.create({
        data: {
          consumableId: item.id,
          transactionType: 'ASSIGN',
          quantity: qty,
          userId: body.targetUserId,
          performedById: user.id,
          note: body.note?.trim() || 'Personele zimmetlendi',
        },
      });
      return inv;
    });
  }

  async useMyConsumables(
    user: AuthUser,
    body: { unitId?: string; items: Array<{ consumableId: string; quantity: number }> },
  ) {
    const validItems = (body.items ?? [])
      .map((i) => ({ consumableId: i.consumableId, quantity: Math.floor(Number(i.quantity ?? 0)) }))
      .filter((i) => i.consumableId && i.quantity > 0);
    if (validItems.length === 0) return { usedCount: 0 };

    return this.prisma.$transaction(async (tx) => {
      for (const entry of validItems) {
        const inv = await tx.staffConsumableInventory.findUnique({
          where: { userId_consumableId: { userId: user.id, consumableId: entry.consumableId } },
          include: { consumable: true },
        });
        if (!inv || inv.quantityAvailable < entry.quantity) {
          throw new BadRequestException(
            `${inv?.consumable.name ?? 'Sarf malzeme'} için zimmetinizdeki stok yetersiz (Mevcut: ${inv?.quantityAvailable ?? 0})`,
          );
        }
        await tx.staffConsumableInventory.update({
          where: { id: inv.id },
          data: { quantityAvailable: { decrement: entry.quantity } },
        });
        await tx.consumableTransaction.create({
          data: {
            consumableId: entry.consumableId,
            transactionType: 'USE',
            quantity: entry.quantity,
            userId: user.id,
            unitId: body.unitId ?? null,
            performedById: user.id,
            note: body.unitId ? 'KK muayenesinde kullanıldı' : 'Manuel kullanım',
          },
        });
      }
      return { usedCount: validItems.length };
    });
  }

  /**
   * Giriş yapan KK personelinin kendi ortalama muayene süresini genel KK personel ortalamasıyla karşılaştırır.
   * Diğer personellere ait hiçbir kişisel bilgi döndürmez.
   */
  async getMyQcBenchmark(userId: string) {
    const [myAgg, teamAgg] = await Promise.all([
      this.prisma.qcInspection.aggregate({
        where: { inspectorId: userId, completedAt: { not: null }, durationSeconds: { not: null } },
        _avg: { durationSeconds: true },
        _count: { _all: true },
      }),
      this.prisma.qcInspection.aggregate({
        where: { completedAt: { not: null }, durationSeconds: { not: null } },
        _avg: { durationSeconds: true },
        _count: { _all: true },
      }),
    ]);

    return {
      myAvgSeconds: Math.round(myAgg._avg.durationSeconds ?? 0),
      myCompletedCount: myAgg._count._all,
      teamAvgSeconds: Math.round(teamAgg._avg.durationSeconds ?? 0),
      teamCompletedCount: teamAgg._count._all,
    };
  }
}
