import { FormEvent, Fragment, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { Me } from '../App';
import { useUiFeedback } from '../context/UiFeedbackContext';
import { CategoryPath } from '../components/CategoryPath';
import { LabelPrintModal, PrintableLabel } from '../components/LabelPrintModal';
import { LOCATION_TYPE_TR, QC_GRADES, SALES_CHANNEL_TR, UNIT_STATUS_TR, WAREHOUSE_CATEGORY_TR } from '../types';
import { playScanTone, ScanToneType } from '../utils/scanSound';

type BeepType = ScanToneType;

function playTone(type: BeepType) {
  void playScanTone(type);
}

interface WarehouseLoc {
  id: string;
  code: string;
  type: string;
  capacity?: number | null;
  targetGrade?: string | null;
  _count?: { units: number };
}

interface Warehouse {
  id: string;
  code: string | null;
  name: string;
  category: string;
  locations: WarehouseLoc[];
}

interface PutawayUnit {
  id: string;
  erpSerial: string;
  barcodeCode: string | null;
  originalBarcodeCode?: string | null;
  altCode?: string | null;
  suggestedShelves?: { warehouseName: string; warehouseCategory: string; locationCode: string; count: number }[];
  qcGrade: string | null;
  sourceType?: 'GOODS_RECEIPT_BATCH' | 'QC_RELEASE';
  qcNotes: string | null;
  suggestedWarehouseCategory: string;
  categoryPath?: string[];
  latestRelease?: { releaseNo: string; acceptedAt: string | null } | null;
  variant: {
    sku: string;
    product: { id: string; name: string };
    barcodes: { code: string }[];
  };
}

interface UnitRow {
  id: string;
  erpSerial: string;
  barcodeCode: string | null;
  status: string;
  qcGrade: string | null;
  sourceType?: 'GOODS_RECEIPT_BATCH' | 'QC_RELEASE';
  qcNotes?: string | null;
  location: { id: string; code: string; warehouse: { code: string | null; name: string } } | null;
  variant: {
    sku: string;
    product: { id: string; name: string };
    barcodes: { code: string }[];
  };
}

interface SessionPlacedItem {
  unitId: string;
  erpSerial: string;
  barcodeCode: string | null;
  qcGrade: string | null;
  sourceType?: 'GOODS_RECEIPT_BATCH' | 'QC_RELEASE';
  productName: string;
  productId: string;
  sku: string;
  altCode: string | null;
  locationId: string;
  locationCode: string;
  warehouseName: string;
  wasRelocated: boolean;
  previousLocationCode: string | null;
  placedAt: string;
  seq: number;
}

interface PendingGradeConfirmation {
  targetLocationId: string;
  scannedBarcode: string;
  mismatchReason: string;
  expectedGrade: string | null;
  actualGrade: string | null;
  unit: {
    id: string;
    erpSerial: string;
    qcGrade: string | null;
  sourceType?: 'GOODS_RECEIPT_BATCH' | 'QC_RELEASE';
    productName: string;
    sku: string;
    previousLocationCode: string | null;
  };
  location: {
    id: string;
    code: string;
    warehouseName: string;
  };
}

interface AuditForeignItem {
  id: string;
  erpSerial: string;
  barcodeCode: string | null;
  status: string;
  qcGrade: string | null;
  sourceType?: 'GOODS_RECEIPT_BATCH' | 'QC_RELEASE';
  productName: string;
  productId: string;
  sku: string;
  locationId: string | null;
  locationCode: string | null;
  warehouseName: string | null;
}

type SelectedScope =
  | { type: 'warehouse'; id: string; label: string }
  | { type: 'location'; id: string; label: string }
  | null;

const SUGGESTED_CAT_TR: Record<string, string> = {
  SELLABLE: 'Sağlam Ürün Deposu',
  OUTLET: 'Outlet / İkinci Kalite Deposu',
  DAMAGED_BOX: 'Kutu Hasarlı Deposu',
  SERVICE: 'Servis Rafı',
};

function inferShelfGrade(code: string, targetGrade?: string | null): string | null {
  if (targetGrade && targetGrade.trim()) return targetGrade.trim().toUpperCase();
  const m = (code || '').trim().toUpperCase().match(/(?:^|[-_])([ABC]|D[123]|E[123])[-_]?\d+$/);
  return m ? m[1] : null;
}

export function Warehouses({ me }: { me: Me }) {
  const qc = useQueryClient();
  const { confirm } = useUiFeedback();
  const perms = new Set(me.permissions);
  const canManageWh = perms.has('warehouse.manage') || perms.has('user.manage');
  const canPutaway =
    canManageWh ||
    perms.has('goods_receipt.write') ||
    perms.has('warehouse.handover');
  const canSalvageOrDeficiency = canManageWh || perms.has('warehouse.handover');
  const [searchParams, setSearchParams] = useSearchParams();

  const [whCode, setWhCode] = useState('');
  const [whName, setWhName] = useState('');
  const [whCategory, setWhCategory] = useState('SELLABLE');
  const [locTargetWh, setLocTargetWh] = useState('');
  const [locCode, setLocCode] = useState('');
  const [locType, setLocType] = useState('SELLABLE_SHELF');
  const [locCapacity, setLocCapacity] = useState('10');
  const [locTargetGrade, setLocTargetGrade] = useState('');
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [warningBanner, setWarningBanner] = useState('');

  // Raf kapasite düzenleme modalı / satır içi
  const [editingLocId, setEditingLocId] = useState<string | null>(null);
  const [editCapacityVal, setEditCapacityVal] = useState('');
  const [editGradeVal, setEditGradeVal] = useState('');

  // Klasik Tablo Seçimli Rafa Yerleştirme
  const [putawaySerial, setPutawaySerial] = useState('');
  const [selectedPutawayIds, setSelectedPutawayIds] = useState<string[]>([]);
  const [putawayLocationId, setPutawayLocationId] = useState('');
  const [putawayNote, setPutawayNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [printLabels, setPrintLabels] = useState<PrintableLabel[] | null>(null);

  // ── YENİ: HEDEF RAF ODAKLI SERİ YERLEŞTİRME & KAPASİTE / TRANSFER İSTASYONU ──
  const [stationMode, setStationMode] = useState<'RAPID_PUTAWAY' | 'SHELF_AUDIT'>('RAPID_PUTAWAY');
  const [lockedLocationId, setLockedLocationId] = useState<string>('');
  const [shelfLockInput, setShelfLockInput] = useState('');
  const [rapidScanInput, setRapidScanInput] = useState('');
  const [sessionPlaced, setSessionPlaced] = useState<SessionPlacedItem[]>([]);
  const [selectedSessionUnitIds, setSelectedSessionUnitIds] = useState<string[]>([]);
  const [relocateTargetShelfInput, setRelocateTargetShelfInput] = useState('');
  const [relocateTargetLocationId, setRelocateTargetLocationId] = useState('');

  const shelfLockInputRef = useRef<HTMLInputElement>(null);
  const rapidScanInputRef = useRef<HTMLInputElement>(null);

  // ── RAF İÇİ HIZLI SAYIM / DOĞRULAMA MODU ──
  const [auditLocationId, setAuditLocationId] = useState<string>('');
  const [auditShelfInput, setAuditShelfInput] = useState('');
  const [auditScanInput, setAuditScanInput] = useState('');
  const [auditVerifiedIds, setAuditVerifiedIds] = useState<string[]>([]);
  const [auditForeignUnits, setAuditForeignUnits] = useState<AuditForeignItem[]>([]);
  const [auditNotFoundCodes, setAuditNotFoundCodes] = useState<string[]>([]);
  const auditScanInputRef = useRef<HTMLInputElement>(null);

  const [scope, setScope] = useState<SelectedScope>(null);
  const [search, setSearch] = useState('');
  const [gradeFilter, setGradeFilter] = useState('');
  const [scopeSelectedUnitIds, setScopeSelectedUnitIds] = useState<string[]>([]);
  const [scopeRelocateTargetId, setScopeRelocateTargetId] = useState('');

  const [mainTab, setMainTab] = useState<'warehouses' | 'dispatch' | 'salvage'>(() =>
    searchParams.get('tab') === 'salvage' ? 'salvage' : 'warehouses',
  );
  useEffect(() => {
    const t = searchParams.get('tab');
    if (t === 'salvage' && canSalvageOrDeficiency) {
      setMainTab('salvage');
    } else if (!t || t === 'warehouses') {
      setMainTab((prev) => (prev === 'salvage' ? 'warehouses' : prev));
    }
  }, [searchParams, canSalvageOrDeficiency]);

  const [salvageSelectedByUnit, setSalvageSelectedByUnit] = useState<Record<string, string[]>>({});
  const [salvageLocByUnit, setSalvageLocByUnit] = useState<Record<string, string>>({});
  const [dispatchForm, setDispatchForm] = useState({
    code: '',
    salesChannel: 'HEPSIBURADA',
    warehouseCategory: 'SELLABLE',
    qcGrade: '',
    qty: '1',
    erpSerial: '',
    mode: 'SELL' as 'SELL' | 'RESERVE',
    orderRef: '',
    note: '',
  });
  const [dispatchBusy, setDispatchBusy] = useState(false);
  const [scannerInput, setScannerInput] = useState('');
  const [scanAutoDispatch, setScanAutoDispatch] = useState(false);
  const [scanQueue, setScanQueue] = useState<Array<{ id: string; code: string; erpSerial?: string; qty: number }>>([]);
  const scannerInputRef = useRef<HTMLInputElement>(null);
  const [dispatchResult, setDispatchResult] = useState<{
    altCode: string | null;
    canonicalName: string | null;
    mode: 'SELL' | 'RESERVE';
    channelListing: {
      channelLabel: string;
      listingBarcode: string | null;
      listingSku: string | null;
      warning: string | null;
    };
    dispatchedUnits: {
      unitId: string;
      erpSerial: string;
      sourceProductName: string;
      brandName?: string | null;
      originCountry?: string;
      sourceChannel: string | null;
      customerShippedBarcode: string;
      warehouseName: string | null;
      warehouseCategory: string | null;
      locationCode: string | null;
      qcGrade: string | null;
  sourceType?: 'GOODS_RECEIPT_BATCH' | 'QC_RELEASE';
      newStatus: string;
    }[];
    remainingGroupSellable: number;
  } | null>(null);

  const q = useQuery({
    queryKey: ['qc-warehouses'],
    queryFn: () => api<Warehouse[]>('/qc/warehouses'),
  });

  const putawayQ = useQuery({
    queryKey: ['qc-putaway'],
    queryFn: () => api<PutawayUnit[]>('/qc/putaway/queue'),
  });

  const e4UnitsQ = useQuery({
    queryKey: ['qc-e4-units'],
    enabled: canSalvageOrDeficiency,
    queryFn: () =>
      api<
        Array<{
          id: string;
          erpSerial: string;
          status: string;
          qcGrade: string | null;
          qcNotes: string | null;
          updatedAt: string;
          productId: string;
          productName: string;
          variantSku: string;
          location: { id: string; code: string; warehouseName: string; warehouseCode: string | null } | null;
          schemaParts: Array<{ id: string; partCode: string; partName: string; partType: string; isSalvageable: boolean }>;
          alreadySalvagedPartIds: string[];
          remainingSalvageableCount: number;
        }>
      >('/qc/e4-units'),
  });

  const sparePartsQ = useQuery({
    queryKey: ['qc-spare-parts'],
    enabled: canSalvageOrDeficiency,
    queryFn: () =>
      api<{
        stocks: Array<{
          id: string;
          schemaPartId: string;
          warehouseLocation: string;
          quantityAvailable: number;
          schemaPart: {
            partCode: string;
            partName: string;
            schema: { product: { name: string } };
          };
        }>;
        deficiencies: Array<{
          id: string;
          unitId: string;
          unitErpSerial: string;
          unitStatus: string | null;
          unitGrade: string | null;
          unitLocationLabel: string | null;
          missingSchemaPartId: string;
          note: string | null;
          createdAt: string;
          totalAvailableStock: number;
          missingPart: { partCode: string; partName: string };
        }>;
      }>('/qc/spare-parts'),
  });

  const salvageMut = useMutation({
    mutationFn: (payload: { unitId: string; schemaPartIds: string[]; warehouseLocation: string }) =>
      api<{ salvagedCount: number; matchedDeficiencies: Array<{ id: string; unitId: string }> }>('/qc/salvage', {
        method: 'POST',
        body: JSON.stringify({ ...payload, grade: 'E4' }),
      }),
    onSuccess: (res, vars) => {
      playTone('ok');
      setError('');
      setSalvageSelectedByUnit((prev) => ({ ...prev, [vars.unitId]: [] }));
      const matchMsg =
        res.matchedDeficiencies.length > 0
          ? ` — Eksik parça bekleyen ${res.matchedDeficiencies.length} ürünle eşleşti! Aşağıdan KK'ya gönderebilirsiniz.`
          : '';
      setSuccess(`${res.salvagedCount} parça E4 üründen ayrılıp ${vars.warehouseLocation || 'SARF-GENEL'} rafına eklendi.${matchMsg}`);
      void qc.invalidateQueries({ queryKey: ['qc-e4-units'] });
      void qc.invalidateQueries({ queryKey: ['qc-spare-parts'] });
    },
    onError: (e: Error) => {
      playTone('error');
      setError(e.message);
    },
  });

  const fulfillDeficiencyMut = useMutation({
    mutationFn: (payload: { deficiencyId: string; externalPartArrived?: boolean }) =>
      api<{ id: string; sentToQc: boolean }>(`/qc/deficiencies/${payload.deficiencyId}/fulfill`, {
        method: 'POST',
        body: JSON.stringify({
          sendToQc: true,
          externalPartArrived: Boolean(payload.externalPartArrived),
        }),
      }),
    onSuccess: (res) => {
      playTone('ok');
      setError('');
      setSuccess(
        res.sentToQc
          ? "Eksik parça tamamlandı ve ürün parçayla birlikte Kalite Kontrol (KK) kuyruğuna gönderildi."
          : 'Eksik parça tamamlandı.',
      );
      void qc.invalidateQueries({ queryKey: ['qc-spare-parts'] });
      void qc.invalidateQueries({ queryKey: ['qc-warehouses'] });
    },
    onError: (e: Error) => {
      playTone('error');
      setError(e.message);
    },
  });

  const unitsQ = useQuery({
    queryKey: ['warehouse-units', scope?.type, scope?.id, search, gradeFilter],
    enabled: Boolean(scope),
    queryFn: () => {
      const p = new URLSearchParams();
      if (scope?.type === 'warehouse') p.set('warehouseId', scope.id);
      if (scope?.type === 'location') p.set('locationId', scope.id);
      if (search) p.set('search', search);
      if (gradeFilter) p.set('qcGrade', gradeFilter);
      return api<{ items: UnitRow[]; total: number }>(`/receiving/units?${p.toString()}`);
    },
  });

  // Seçili (kilitli) rafın içindeki mevcut ürünleri de çekelim ki kapasite aşımında raftaki tüm cihazlardan da seçim yapılabilsin
  const lockedShelfUnitsQ = useQuery({
    queryKey: ['warehouse-units', 'locked-shelf', lockedLocationId],
    enabled: Boolean(lockedLocationId),
    queryFn: () => api<{ items: UnitRow[]; total: number }>(`/receiving/units?locationId=${lockedLocationId}`),
  });

  // Raf sayım modundaki rafın sistemdeki cihazları
  const auditShelfUnitsQ = useQuery({
    queryKey: ['warehouse-units', 'audit-shelf', auditLocationId],
    enabled: Boolean(auditLocationId) && stationMode === 'SHELF_AUDIT',
    queryFn: () => api<{ items: UnitRow[]; total: number }>(`/receiving/units?locationId=${auditLocationId}`),
  });

  const allLocationsFlat = (q.data ?? []).flatMap((w) =>
    w.locations.map((l) => ({
      ...l,
      warehouseId: w.id,
      warehouseName: w.name,
      warehouseCode: w.code,
      warehouseCategory: w.category,
      inferredGrade: inferShelfGrade(l.code, l.targetGrade),
      currentCount: l._count?.units ?? 0,
    })),
  );

  const allTargetLocations = allLocationsFlat
    .map((l) => ({
      ...l,
      label: `${l.warehouseCode ?? l.warehouseName} → Raf: ${l.code} (${l.currentCount}${l.capacity ? `/${l.capacity}` : ''} adet)${l.inferredGrade ? ` [Derece ${l.inferredGrade}]` : ''}`,
    }));

  const lockedLocation = allLocationsFlat.find((l) => l.id === lockedLocationId) ?? null;
  const auditLocation = allLocationsFlat.find((l) => l.id === auditLocationId) ?? null;

  const findLocationByScannedCode = (rawCode: string) => {
    const clean = rawCode.trim().toUpperCase();
    if (!clean) return undefined;
    return allLocationsFlat.find(
      (l) =>
        l.code.trim().toUpperCase() === clean ||
        l.id.toUpperCase() === clean ||
        (l.code.includes('-') && l.code.split('-').pop()?.toUpperCase() === clean),
    );
  };

  const invalidateAllWarehouseQueries = () => {
    qc.invalidateQueries({ queryKey: ['qc-putaway'] });
    qc.invalidateQueries({ queryKey: ['qc-warehouses'] });
    qc.invalidateQueries({ queryKey: ['warehouse-units'] });
    qc.invalidateQueries({ queryKey: ['my-tasks'] });
    qc.invalidateQueries({ queryKey: ['units'] });
  };

  // Kilitli raf değiştiğinde seçili oturum cihazlarını sıfırla ve ürün okutma kutusuna odaklan
  useEffect(() => {
    if (lockedLocationId) {
      setTimeout(() => rapidScanInputRef.current?.focus(), 60);
    }
  }, [lockedLocationId]);

  const handleLockShelfByBarcode = (e: FormEvent) => {
    e.preventDefault();
    const clean = shelfLockInput.trim().replace(/\*/g, '-');
    if (!clean) return;
    setError('');
    setSuccess('');
    setWarningBanner('');

    const found = findLocationByScannedCode(clean);
    if (!found) {
      playTone('error');
      setError(`"${clean}" koduna sahip bir raf bulunamadı. Lütfen raf kodunu kontrol edin (örn. A01, B01, SGL-RAF-A01).`);
      return;
    }

    playTone('shelf');
    setLockedLocationId(found.id);
    setShelfLockInput('');
    setSuccess(
      `🎯 Hedef raf "${found.warehouseCode ?? found.warehouseName} / ${found.code}" olarak kilitlendi. Şimdi bu rafa gelecek ürünlerin barkodlarını peş peşe okutabilirsiniz!`,
    );
    setTimeout(() => rapidScanInputRef.current?.focus(), 60);
  };

  const executeRapidUnitScan = async (
    targetLocId: string,
    barcode: string,
  ) => {
    setBusy(true);
    setError('');
    try {
      const res = await api<{
        ok: boolean;
        scannedBarcode?: string;
        wasRelocated?: boolean;
        previousLocationCode?: string | null;
        previousWarehouseName?: string | null;
        unit: {
          id: string;
          erpSerial: string;
          barcodeCode: string | null;
          qcGrade: string | null;
  sourceType?: 'GOODS_RECEIPT_BATCH' | 'QC_RELEASE';
          productName: string;
          productId: string;
          sku: string;
          altCode: string | null;
          previousLocationCode?: string | null;
        };
        location: {
          id: string;
          code: string;
          warehouseName: string;
          warehouseCode: string | null;
          capacity: number | null;
          targetGrade: string | null;
          currentOccupancy?: number;
          isAtCapacity?: boolean;
          isOverCapacity?: boolean;
          overflowCount?: number;
        };
      }>('/qc/putaway/scan', {
        method: 'POST',
        body: JSON.stringify({
          targetLocationId: targetLocId,
          barcode,
        }),
      });

      setRapidScanInput('');

      const newItem: SessionPlacedItem = {
        unitId: res.unit.id,
        erpSerial: res.unit.erpSerial,
        barcodeCode: res.unit.barcodeCode,
        qcGrade: res.unit.qcGrade,
        productName: res.unit.productName,
        productId: res.unit.productId,
        sku: res.unit.sku,
        altCode: res.unit.altCode,
        locationId: res.location.id,
        locationCode: res.location.code,
        warehouseName: res.location.warehouseName,
        wasRelocated: Boolean(res.wasRelocated),
        previousLocationCode: res.previousLocationCode ?? null,
        placedAt: new Date().toLocaleTimeString('tr-TR'),
        seq: sessionPlaced.length + 1,
      };

      setSessionPlaced((prev) => {
        const filtered = prev.filter((p) => p.unitId !== newItem.unitId);
        return [newItem, ...filtered];
      });

      if (res.location.isOverCapacity) {
        playTone('warn');
        setWarningBanner(
          `⚠️ KAPASİTE AŞIMI: ${res.location.code} rafının kapasitesi ${res.location.capacity} adet, ancak şu an ${res.location.currentOccupancy} adet ürün yerleştirildi (+${res.location.overflowCount} fazla ürün)! Fiziksel olarak sığmayan ürünleri aşağıdaki listeden seçip veya yeni raf okutarak aktarabilirsiniz.`,
        );
      } else if (res.location.isAtCapacity) {
        playTone('shelf');
        setWarningBanner(
          `🔔 ${res.location.code} rafı tam kapasiteye (${res.location.currentOccupancy} / ${res.location.capacity}) ulaştı.`,
        );
      } else {
        playTone('ok');
        setWarningBanner('');
      }

      const occText = res.location.capacity
        ? `(${res.location.currentOccupancy}/${res.location.capacity})`
        : `(${res.location.currentOccupancy} adet)`;

      if (res.wasRelocated) {
        setSuccess(
          `🔄 TAŞINDI: ${res.unit.erpSerial} (${res.unit.productName}) "${res.previousLocationCode}" rafından alındı → "${res.location.code}" rafına aktarıldı ${occText}`,
        );
      } else {
        setSuccess(
          `✓ YERLEŞTİRİLDİ: ${res.unit.erpSerial} (${res.unit.productName} · Derece ${res.unit.qcGrade ?? 'A'}) → "${res.location.code}" ${occText}`,
        );
      }

      invalidateAllWarehouseQueries();
      setTimeout(() => rapidScanInputRef.current?.focus(), 40);
    } catch (err) {
      playTone('error');
      setError((err as Error).message);
      setTimeout(() => rapidScanInputRef.current?.select(), 40);
    } finally {
      setBusy(false);
    }
  };

  const handleRapidScanSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!lockedLocation) return;
    const clean = rapidScanInput.trim().replace(/\*/g, '-');
    if (!clean) return;

    // Akıllı 'Raf Değiştir' Komutu: Ürün kutusuna doğrudan başka bir raf kodu okutulduysa hedef rafı değiştir!
    const matchedShelf = findLocationByScannedCode(clean);
    if (matchedShelf) {
      playTone('shelf');
      setLockedLocationId(matchedShelf.id);
      setRapidScanInput('');
      setWarningBanner('');
      setSuccess(
        `🎯 Hedef raf "${matchedShelf.warehouseCode ?? matchedShelf.warehouseName} / ${matchedShelf.code}" olarak değiştirildi! Şimdi ${matchedShelf.code} rafına gelecek (veya taşınacak) ürünleri okutabilirsiniz.`,
      );
      setTimeout(() => rapidScanInputRef.current?.focus(), 50);
      return;
    }

    await executeRapidUnitScan(lockedLocation.id, clean);
  };

  // Son okutulan (veya seçilen) ürünleri geri al -> yerleştirme kuyruğuna döndür
  const handleUndoUnits = async (unitIds: string[]) => {
    if (unitIds.length === 0) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const res = await api<{ count: number }>('/qc/putaway/undo', {
        method: 'POST',
        body: JSON.stringify({ unitIds }),
      });
      playTone('ok');
      setSessionPlaced((prev) => prev.filter((item) => !unitIds.includes(item.unitId)));
      setSelectedSessionUnitIds((prev) => prev.filter((id) => !unitIds.includes(id)));
      setWarningBanner('');
      setSuccess(`↩ ${res.count} adet cihaz raftan çıkarıldı ve tekrar Rafa Yerleştirme Kuyruğuna geri alındı.`);
      invalidateAllWarehouseQueries();
      setTimeout(() => rapidScanInputRef.current?.focus(), 50);
    } catch (err) {
      playTone('error');
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const executePutawayWithConfirm = async (payload: {
    unitIds: string[];
    targetLocationId: string;
    note?: string;
  }) => {
    const res = await api<{
      ok?: boolean;
      count?: number;
      warehouseName: string;
      locationCode: string;
      currentOccupancy?: number;
      capacity?: number | null;
    }>('/qc/putaway', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    return res;
  };

  // Kapasite aşımında veya manuel seçimde seçili ürünleri başka bir rafa toplu taşı
  const handleRelocateSelected = async (e: FormEvent) => {
    e.preventDefault();
    if (selectedSessionUnitIds.length === 0) return;

    let targetLocId = relocateTargetLocationId;
    if (!targetLocId && relocateTargetShelfInput.trim()) {
      const found = findLocationByScannedCode(relocateTargetShelfInput);
      if (!found) {
        playTone('error');
        setError(`Taşınacak hedef raf bulunamadı: "${relocateTargetShelfInput}"`);
        return;
      }
      targetLocId = found.id;
    }

    if (!targetLocId) {
      playTone('error');
      setError('Lütfen ürünlerin taşınacağı yeni hedef rafı seçin veya barkodunu okutun.');
      return;
    }

    if (targetLocId === lockedLocationId) {
      playTone('error');
      setError('Seçili ürünler zaten bu rafta bulunuyor. Lütfen farklı bir hedef raf seçin (örn. B02).');
      return;
    }

    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const res = await executePutawayWithConfirm({
        unitIds: selectedSessionUnitIds,
        targetLocationId: targetLocId,
        note: `Kapasite aşımı / hızlı raf transferi ile ${lockedLocation?.code ?? 'eski raftan'} → yeni rafa taşındı`,
      });
      if (!res) return;

      playTone('shelf');
      setSessionPlaced((prev) =>
        prev.map((item) =>
          selectedSessionUnitIds.includes(item.unitId)
            ? {
                ...item,
                previousLocationCode: item.locationCode,
                locationId: targetLocId,
                locationCode: res.locationCode,
                warehouseName: res.warehouseName,
                wasRelocated: true,
              }
            : item,
        ),
      );
      setSelectedSessionUnitIds([]);
      setRelocateTargetShelfInput('');
      setWarningBanner('');
      setSuccess(
        `✓ ${res.count} adet sığmayan / seçili ürün başarıyla "${res.warehouseName} / ${res.locationCode}" rafına taşındı!`,
      );
      invalidateAllWarehouseQueries();
      setTimeout(() => rapidScanInputRef.current?.focus(), 60);
    } catch (err) {
      playTone('error');
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // Kilitli raftaki son X ürünü otomatik seç (Örn: 10 kapasiteli rafa 15 ürün okutulduysa son 5 ürünü tek tuşla seç)
  const selectLastNPlacedOnLockedShelf = (count: number) => {
    if (!lockedLocation) return;
    const onThisShelf = sessionPlaced.filter((p) => p.locationId === lockedLocation.id);
    if (onThisShelf.length >= count) {
      setSelectedSessionUnitIds(onThisShelf.slice(0, count).map((p) => p.unitId));
      return;
    }
    // Oturum listesinde yeterli yoksa raftaki mevcut ürünlerden tamamla
    const shelfItems = lockedShelfUnitsQ.data?.items ?? [];
    const combinedIds = [
      ...onThisShelf.map((p) => p.unitId),
      ...shelfItems.map((u) => u.id).filter((id) => !onThisShelf.some((p) => p.unitId === id)),
    ];
    setSelectedSessionUnitIds(combinedIds.slice(0, count));
  };

  // ── RAF İÇİ HIZLI SAYIM / DOĞRULAMA İŞLEMLERİ ──
  const handleSelectAuditShelfByBarcode = (e: FormEvent) => {
    e.preventDefault();
    const clean = auditShelfInput.trim();
    if (!clean) return;
    const found = findLocationByScannedCode(clean);
    if (!found) {
      playTone('error');
      setError(`Sayım yapılacak raf kodu bulunamadı: "${clean}"`);
      return;
    }
    playTone('shelf');
    setAuditLocationId(found.id);
    setAuditShelfInput('');
    setAuditVerifiedIds([]);
    setAuditForeignUnits([]);
    setAuditNotFoundCodes([]);
    setError('');
    setSuccess(`📋 "${found.code}" rafı sayım/doğrulama için seçildi. Şimdi raftaki ürünleri tek tek okutun.`);
    setTimeout(() => auditScanInputRef.current?.focus(), 60);
  };

  const handleAuditUnitScan = async (e: FormEvent) => {
    e.preventDefault();
    if (!auditLocation) return;
    const clean = auditScanInput.trim();
    if (!clean) return;
    setAuditScanInput('');
    setError('');

    // Başka bir raf okutulduysa sayım rafını değiştir
    const matchedShelf = findLocationByScannedCode(clean);
    if (matchedShelf) {
      playTone('shelf');
      setAuditLocationId(matchedShelf.id);
      setAuditVerifiedIds([]);
      setAuditForeignUnits([]);
      setAuditNotFoundCodes([]);
      setSuccess(`📋 Sayım rafı "${matchedShelf.code}" olarak değiştirildi.`);
      return;
    }

    const expectedUnits = auditShelfUnitsQ.data?.items ?? [];
    const upper = clean.toUpperCase();
    const matchInShelf = expectedUnits.find(
      (u) =>
        u.erpSerial.trim().toUpperCase() === upper ||
        u.barcodeCode?.trim().toUpperCase() === upper ||
        u.variant.barcodes.some((b) => b.code.trim().toUpperCase() === upper),
    );

    if (matchInShelf) {
      playTone('ok');
      if (!auditVerifiedIds.includes(matchInShelf.id)) {
        setAuditVerifiedIds((prev) => [matchInShelf.id, ...prev]);
      }
      return;
    }

    // Bu rafta değilse sistem genelinde sorgula (başka raftan karışmış mı?)
    try {
      const lookup = await api<{ found: boolean; unit: AuditForeignItem | null }>(
        `/qc/putaway/lookup?code=${encodeURIComponent(clean)}`,
      );
      playTone('warn');
      if (lookup.found && lookup.unit) {
        setAuditForeignUnits((prev) => {
          if (prev.some((x) => x.id === lookup.unit!.id)) return prev;
          return [lookup.unit!, ...prev];
        });
      } else {
        setAuditNotFoundCodes((prev) => (prev.includes(clean) ? prev : [clean, ...prev]));
      }
    } catch {
      playTone('error');
      setAuditNotFoundCodes((prev) => (prev.includes(clean) ? prev : [clean, ...prev]));
    }
  };

  const handleMoveForeignUnitToAuditShelf = async (unitId: string) => {
    if (!auditLocation) return;
    setBusy(true);
    try {
      await api('/qc/putaway', {
        method: 'POST',
        body: JSON.stringify({
          unitIds: [unitId],
          targetLocationId: auditLocation.id,
          note: `Raf sayımı sırasında ${auditLocation.code} rafında bulundu ve bu rafa aktarıldı`,
        }),
      });
      playTone('ok');
      setAuditForeignUnits((prev) => prev.filter((u) => u.id !== unitId));
      setAuditVerifiedIds((prev) => [unitId, ...prev]);
      invalidateAllWarehouseQueries();
      setSuccess(`✓ Cihaz ${auditLocation.code} rafına taşındı ve doğrulandı.`);
    } catch (err) {
      playTone('error');
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleDispatch = async (e: FormEvent) => {
    e.preventDefault();
    if (!dispatchForm.code.trim()) return;
    setDispatchBusy(true);
    setError('');
    setSuccess('');
    try {
      const res = await api<NonNullable<typeof dispatchResult>>('/catalog/identity/dispatch', {
        method: 'POST',
        body: JSON.stringify({
          code: dispatchForm.code.trim(),
          salesChannel: dispatchForm.salesChannel,
          warehouseCategory: dispatchForm.warehouseCategory || undefined,
          qcGrade: dispatchForm.qcGrade || undefined,
          qty: dispatchForm.erpSerial.trim() ? 1 : Number(dispatchForm.qty) || 1,
          erpSerial: dispatchForm.erpSerial.trim() || undefined,
          mode: dispatchForm.mode,
          orderRef: dispatchForm.orderRef.trim() || undefined,
          note: dispatchForm.note.trim() || undefined,
        }),
      });
      setDispatchResult(res);
      playTone('ok');
      qc.invalidateQueries({ queryKey: ['qc-warehouses'] });
      qc.invalidateQueries({ queryKey: ['warehouse-units'] });
      qc.invalidateQueries({ queryKey: ['equivalence-groups'] });
      qc.invalidateQueries({ queryKey: ['equivalence-detail'] });
      qc.invalidateQueries({ queryKey: ['products'] });
      setSuccess(
        `✓ ${res.dispatchedUnits.length} cihaz (${res.mode === 'SELL' ? 'Satış Çıkışı' : 'Rezervasyon'}) işlendi. Kalan satılabilir grup stoğu: ${res.remainingGroupSellable}`,
      );
    } catch (err) {
      playTone('error');
      setError((err as Error).message);
    } finally {
      setDispatchBusy(false);
    }
  };

  const executeSingleDispatch = async (item: { code: string; erpSerial?: string; qty: number }) => {
    const res = await api<NonNullable<typeof dispatchResult>>('/catalog/identity/dispatch', {
      method: 'POST',
      body: JSON.stringify({
        code: item.code,
        salesChannel: dispatchForm.salesChannel,
        warehouseCategory: dispatchForm.warehouseCategory || undefined,
        qcGrade: dispatchForm.qcGrade || undefined,
        qty: item.erpSerial ? 1 : item.qty || 1,
        erpSerial: item.erpSerial || undefined,
        mode: dispatchForm.mode,
        orderRef: dispatchForm.orderRef.trim() || undefined,
        note: dispatchForm.note.trim() || undefined,
      }),
    });
    setDispatchResult(res);
    return res;
  };

  const handleBarcodeScanSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const clean = scannerInput.trim();
    if (!clean) return;
    setError('');
    setSuccess('');

    const isErpSerial = /^\d{10}$/.test(clean);
    const item = isErpSerial
      ? {
          id: `${clean}-${Date.now()}`,
          code: dispatchForm.code.trim() || clean,
          erpSerial: clean,
          qty: 1,
        }
      : {
          id: `${clean}-${Date.now()}`,
          code: clean,
          qty: Math.max(1, Number(dispatchForm.qty) || 1),
        };

    if (!isErpSerial) {
      setDispatchForm((prev) => ({ ...prev, code: clean }));
    }

    if (scanAutoDispatch) {
      setDispatchBusy(true);
      try {
        const res = await executeSingleDispatch(item);
        playTone('ok');
        qc.invalidateQueries({ queryKey: ['qc-warehouses'] });
        qc.invalidateQueries({ queryKey: ['warehouse-units'] });
        qc.invalidateQueries({ queryKey: ['equivalence-groups'] });
        qc.invalidateQueries({ queryKey: ['products'] });
        setSuccess(
          `✓ ${res.dispatchedUnits.length} cihaz (${res.mode === 'SELL' ? 'Satış Çıkışı' : 'Rezervasyon'}) anında işlendi.`,
        );
      } catch (err) {
        playTone('error');
        setError((err as Error).message);
      } finally {
        setDispatchBusy(false);
        setScannerInput('');
        scannerInputRef.current?.focus();
      }
      return;
    }

    if (isErpSerial && scanQueue.some((q) => q.erpSerial === clean)) {
      playTone('error');
      setError(`Bu ERP Seri Numarası (${clean}) zaten çıkış kuyruğunda.`);
      setScannerInput('');
      scannerInputRef.current?.focus();
      return;
    }

    setScanQueue((prev) => [...prev, item]);
    playTone('ok');
    setScannerInput('');
    scannerInputRef.current?.focus();
  };

  const handleDispatchQueue = async () => {
    if (scanQueue.length === 0) return;
    setDispatchBusy(true);
    setError('');
    setSuccess('');
    let totalDispatched = 0;
    const failed: Array<{ item: (typeof scanQueue)[number]; reason: string }> = [];

    for (const item of scanQueue) {
      try {
        const res = await executeSingleDispatch(item);
        totalDispatched += res.dispatchedUnits.length;
      } catch (err) {
        failed.push({ item, reason: (err as Error).message });
      }
    }

    qc.invalidateQueries({ queryKey: ['qc-warehouses'] });
    qc.invalidateQueries({ queryKey: ['warehouse-units'] });
    qc.invalidateQueries({ queryKey: ['equivalence-groups'] });
    qc.invalidateQueries({ queryKey: ['equivalence-detail'] });
    qc.invalidateQueries({ queryKey: ['products'] });

    setScanQueue(failed.map((f) => f.item));
    if (failed.length > 0) {
      playTone('error');
      setError(`${failed.length} kalem çıkış yapılamadı: ${failed.map((f) => `${f.item.erpSerial || f.item.code} (${f.reason})`).join('; ')}`);
    } else {
      playTone('ok');
    }
    if (totalDispatched > 0) {
      setSuccess(`✓ Toplu çıkış tamamlandı: ${totalDispatched} cihaz (${dispatchForm.mode === 'SELL' ? 'Satış Çıkışı' : 'Rezervasyon'}) işlendi.`);
    }
    setDispatchBusy(false);
    scannerInputRef.current?.focus();
  };

  const addPutawayBySerial = (e: FormEvent) => {
    e.preventDefault();
    const clean = putawaySerial.trim();
    if (!clean) return;
    setError('');
    const found = putawayQ.data?.find((u) => u.erpSerial.trim() === clean);
    if (!found) {
      setError(`Rafa yerleştirme bekleyen cihazlar arasında bu ERP seri bulunamadı: ${clean}`);
      return;
    }
    if (!selectedPutawayIds.includes(found.id)) {
      setSelectedPutawayIds((prev) => [found.id, ...prev]);
    }
    setPutawaySerial('');
  };

  const togglePutaway = (id: string) => {
    setSelectedPutawayIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const submitPutaway = async (e: FormEvent) => {
    e.preventDefault();
    const targetId = putawayLocationId || lockedLocationId;
    if (selectedPutawayIds.length === 0 || !targetId) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const res = await executePutawayWithConfirm({
        unitIds: selectedPutawayIds,
        targetLocationId: targetId,
        note: putawayNote || undefined,
      });
      if (!res) return;
      setSelectedPutawayIds([]);
      setPutawayNote('');
      setSuccess(`${res.count} adet cihaz ${res.warehouseName} / ${res.locationCode} rafına yerleştirildi.`);
      invalidateAllWarehouseQueries();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleScopeRelocate = async (e: FormEvent) => {
    e.preventDefault();
    if (scopeSelectedUnitIds.length === 0 || !scopeRelocateTargetId) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const res = await executePutawayWithConfirm({
        unitIds: scopeSelectedUnitIds,
        targetLocationId: scopeRelocateTargetId,
        note: `Raf içeriği ekranından toplu raf transferi`,
      });
      if (!res) return;
      playTone('shelf');
      setScopeSelectedUnitIds([]);
      setSuccess(`✓ ${res.count} adet cihaz "${res.warehouseName} / ${res.locationCode}" rafına taşındı.`);
      invalidateAllWarehouseQueries();
    } catch (err) {
      playTone('error');
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const createWh = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    setSuccess('');
    try {
      await api('/qc/warehouses', {
        method: 'POST',
        body: JSON.stringify({ code: whCode, name: whName, category: whCategory }),
      });
      setWhCode('');
      setWhName('');
      setSuccess('Yeni depo oluşturuldu.');
      qc.invalidateQueries({ queryKey: ['qc-warehouses'] });
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const createLoc = async (e: FormEvent) => {
    e.preventDefault();
    if (!locTargetWh) return;
    setError('');
    setSuccess('');
    try {
      await api(`/qc/warehouses/${locTargetWh}/locations`, {
        method: 'POST',
        body: JSON.stringify({
          code: locCode,
          type: locType,
          capacity: locCapacity ? Number(locCapacity) : undefined,
          targetGrade: locTargetGrade || undefined,
        }),
      });
      setLocCode('');
      setSuccess('Yeni raf / lokasyon kodu (kapasite ve derece ayarlarıyla) eklendi.');
      qc.invalidateQueries({ queryKey: ['qc-warehouses'] });
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const saveLocationSettings = async (locId: string) => {
    setBusy(true);
    setError('');
    try {
      await api(`/qc/locations/${locId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          capacity: editCapacityVal.trim() === '' ? 0 : Number(editCapacityVal),
          targetGrade: editGradeVal || null,
        }),
      });
      setEditingLocId(null);
      setSuccess('Raf kapasite ve hedef kalite derecesi güncellendi.');
      qc.invalidateQueries({ queryKey: ['qc-warehouses'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // Kilitli rafın doluluk ve kapasite hesaplamaları
  const lockedOccupancy = lockedLocation?.currentCount ?? 0;
  const lockedCapacity = lockedLocation?.capacity ?? null;
  const lockedOverflowCount =
    lockedCapacity != null && lockedOccupancy > lockedCapacity ? lockedOccupancy - lockedCapacity : 0;
  const lockedPercent =
    lockedCapacity && lockedCapacity > 0 ? Math.min(100, Math.round((lockedOccupancy / lockedCapacity) * 100)) : 0;

  const sessionItemsForLockedShelf = lockedLocation
    ? sessionPlaced.filter((p) => p.locationId === lockedLocation.id)
    : sessionPlaced;

  return (
    <>
      <div className="page-header">
        <div>
          <h1>Depolar, Raflar &amp; Hızlı Rafa Yerleştirme</h1>
          <p className="page-subtitle">
            Önce hedef rafı okutun, ardından o rafa gelecek ürünlerin barkodlarını peş peşe seri okutun. Kapasite aşımında sığmayan ürünleri anında başka rafa aktarın.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <Link to="/kalite-kontrol">
            <button>← Kalite Kontrol</button>
          </Link>
          <Link to="/cihazlar">
            <button>Tüm Cihazlar</button>
          </Link>
        </div>
      </div>

      {error && <div className="error">{error}</div>}
      {warningBanner && (
        <div
          style={{
            padding: '12px 16px',
            marginBottom: 14,
            borderRadius: 8,
            backgroundColor: '#fffbeb',
            border: '2px solid #f59e0b',
            color: '#92400e',
            fontWeight: 600,
            fontSize: 13.5,
          }}
        >
          {warningBanner}
        </div>
      )}
      {success && <div className="success">{success}</div>}

      <div className="tabs" style={{ marginBottom: 14 }}>
        <button
          type="button"
          className={`tab-btn ${mainTab === 'warehouses' ? 'active' : ''}`}
          onClick={() => {
            setMainTab('warehouses');
            setSearchParams({});
          }}
        >
          🏢 Depolar, Raflar &amp; Seri Rafa Yerleştirme
        </button>
        {canSalvageOrDeficiency && (
          <button
            type="button"
            className={`tab-btn ${mainTab === 'salvage' ? 'active' : ''}`}
            onClick={() => {
              setMainTab('salvage');
              setSearchParams({ tab: 'salvage' });
            }}
          >
            🧩 E4 Ayırma &amp; Eksik Parçalılar ({(e4UnitsQ.data?.filter((u) => u.remainingSalvageableCount > 0).length ?? 0)} E4 /{' '}
            {sparePartsQ.data?.deficiencies.length ?? 0} Eksik)
          </button>
        )}
        <button
          type="button"
          className={`tab-btn ${mainTab === 'dispatch' ? 'active' : ''}`}
          onClick={() => {
            setMainTab('dispatch');
            setSearchParams({});
          }}
        >
          Satış / Kanal Çıkışı (Alternatif Kod)
        </button>
      </div>

      {mainTab === 'salvage' && canSalvageOrDeficiency && (
        <div style={{ display: 'grid', gap: 16 }}>
          {/* 1) Eksik Parçalı Ürünler (Parça Gelince / Çıkınca KK'ya Gönder) */}
          <div className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
              <div>
                <h2 style={{ margin: 0 }}>⚠️ Eksik Parçalı Ürünler</h2>
                <p className="muted" style={{ margin: '4px 0 0', fontSize: 13 }}>
                  Eksik parçası dışarıdan geldiğinde veya başka bir E4 üründen ayrılıp sarf stoğuna eklendiğinde, ürünü parçayla birlikte Kalite Kontrol (KK) birimine gönderin.
                </p>
              </div>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => void sparePartsQ.refetch()}
                disabled={sparePartsQ.isFetching}
              >
                🔄 Yenile
              </button>
            </div>
            {(sparePartsQ.data?.deficiencies.length ?? 0) === 0 ? (
              <div className="muted" style={{ padding: '16px 0' }}>
                Şu anda eksik parça bekleyen ürün bulunmuyor.
              </div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table className="table">
                  <thead>
                    <tr>
                      <th>ERP Seri</th>
                      <th>Eksik Parça</th>
                      <th>Durum / Raf</th>
                      <th>Sarf Stoğu</th>
                      <th>Not</th>
                      <th style={{ textAlign: 'right' }}>İşlem</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(sparePartsQ.data?.deficiencies ?? []).map((d) => {
                      const hasStock = d.totalAvailableStock > 0;
                      return (
                        <tr key={d.id}>
                          <td>
                            <strong className="mono">{d.unitErpSerial}</strong>
                            {d.unitGrade && <span className="badge neutral" style={{ marginLeft: 6 }}>{d.unitGrade}</span>}
                          </td>
                          <td>
                            <strong>{d.missingPart.partCode}</strong> — {d.missingPart.partName}
                          </td>
                          <td className="muted">
                            {d.unitStatus ? UNIT_STATUS_TR[d.unitStatus] ?? d.unitStatus : '—'}
                            {d.unitLocationLabel ? ` · ${d.unitLocationLabel}` : ''}
                          </td>
                          <td>
                            {hasStock ? (
                              <span className="badge ACTIVE">{d.totalAvailableStock} adet hazır</span>
                            ) : (
                              <span className="badge" style={{ background: '#fef3c7', color: '#92400e' }}>
                                Stokta Yok (0 adet)
                              </span>
                            )}
                          </td>
                          <td className="muted" style={{ fontSize: 12.5 }}>{d.note || '—'}</td>
                          <td style={{ textAlign: 'right' }}>
                            <div style={{ display: 'inline-flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                              {hasStock ? (
                                <button
                                  type="button"
                                  className="btn-primary"
                                  disabled={fulfillDeficiencyMut.isPending}
                                  onClick={() => fulfillDeficiencyMut.mutate({ deficiencyId: d.id })}
                                >
                                  📤 Parçayla Birlikte KK&apos;ya Gönder
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  className="btn-secondary"
                                  disabled={fulfillDeficiencyMut.isPending}
                                  onClick={async () => {
                                    const ok = await confirm({
                                      title: 'Dışarıdan Gelen Parçayla KK Sevki',
                                      message: `${d.unitErpSerial} seri numaralı ürün için eksik parça (${d.missingPart.partCode} - ${d.missingPart.partName}) depoya ulaştı mı? Parçayı ürünle birleştirip Kalite Kontrole göndermek istiyor musunuz?`,
                                      confirmLabel: "KK'ya Gönder",
                                      cancelLabel: 'İptal',
                                    });
                                    if (ok) {
                                      fulfillDeficiencyMut.mutate({ deficiencyId: d.id, externalPartArrived: true });
                                    }
                                  }}
                                >
                                  📦 Parça Geldi → KK&apos;ya Gönder
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* 2) E4 Hurda Ürünlerden Parça Ayırma */}
          <div className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 10 }}>
              <div>
                <h2 style={{ margin: 0 }}>🧩 E4 Ürünleri Parçalarına Ayır &amp; Rafa Ekle</h2>
                <p className="muted" style={{ margin: '4px 0 0', fontSize: 13 }}>
                  Kalite Kontrol tarafından <strong>E4</strong> derecesi verilen ürünleri parçalarına ayırıp seçtiğiniz sarf malzeme rafına ekleyin.
                </p>
              </div>
              <button
                type="button"
                className="btn-secondary"
                onClick={() => void e4UnitsQ.refetch()}
                disabled={e4UnitsQ.isFetching}
              >
                🔄 Yenile
              </button>
            </div>
            {(e4UnitsQ.data?.length ?? 0) === 0 ? (
              <div className="muted" style={{ padding: '16px 0' }}>
                E4 kalite derecesinde bekleyen ürün bulunmuyor.
              </div>
            ) : (
              <div style={{ display: 'grid', gap: 12 }}>
                {(e4UnitsQ.data ?? []).map((u) => {
                  const selectedIds = salvageSelectedByUnit[u.id] ?? [];
                  const availableParts = u.schemaParts.filter((p) => !u.alreadySalvagedPartIds.includes(p.id));
                  const allLocations = (q.data ?? []).flatMap((w) =>
                    w.locations.map((l) => ({
                      label: `${w.code ?? w.name} / ${l.code}`,
                      code: `${w.code ?? w.name}-${l.code}`,
                    })),
                  );
                  const chosenLoc = salvageLocByUnit[u.id] ?? 'SARF-GENEL';
                  return (
                    <div
                      key={u.id}
                      style={{
                        border: '1px solid var(--border)',
                        borderRadius: 10,
                        padding: 14,
                        background: 'var(--surface-subtle)',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
                        <div>
                          <strong className="mono">{u.erpSerial}</strong> — <strong>{u.productName}</strong>{' '}
                          <span className="muted mono" style={{ fontSize: 12 }}>({u.variantSku})</span>
                          <span className="badge" style={{ marginLeft: 8, background: '#fee2e2', color: '#991b1b' }}>
                            Derece: E4
                          </span>
                          {u.location && (
                            <span className="badge neutral" style={{ marginLeft: 6 }}>
                              Raf: {u.location.warehouseCode ?? u.location.warehouseName} / {u.location.code}
                            </span>
                          )}
                        </div>
                        <span className="muted" style={{ fontSize: 12 }}>
                          Ayrılabilir Kalan Parça: <strong>{availableParts.length}</strong> / {u.schemaParts.length}
                        </span>
                      </div>

                      {u.qcNotes && (
                        <div className="muted" style={{ fontSize: 12.5, marginBottom: 8 }}>
                          KK Notu: {u.qcNotes}
                        </div>
                      )}

                      {u.schemaParts.length === 0 ? (
                        <div className="muted" style={{ fontSize: 12.5 }}>
                          Bu ürünün şemasında ayrılabilir sarf parça tanımlı değil.
                        </div>
                      ) : availableParts.length === 0 ? (
                        <div style={{ fontSize: 12.5, color: '#15803d', fontWeight: 600 }}>
                          ✓ Bu E4 ürününün tüm ayrılabilir parçaları sarf stoğuna eklendi.
                        </div>
                      ) : (
                        <>
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 10 }}>
                            {u.schemaParts.map((p) => {
                              const already = u.alreadySalvagedPartIds.includes(p.id);
                              const checked = selectedIds.includes(p.id);
                              return (
                                <label
                                  key={p.id}
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 6,
                                    padding: '5px 10px',
                                    borderRadius: 6,
                                    border: `1px solid ${already ? '#cbd5e1' : checked ? '#2563eb' : '#d1d5db'}`,
                                    background: already ? '#f1f5f9' : checked ? '#eff6ff' : '#fff',
                                    opacity: already ? 0.65 : 1,
                                    cursor: already ? 'not-allowed' : 'pointer',
                                    fontSize: 12.5,
                                  }}
                                >
                                  <input
                                    type="checkbox"
                                    disabled={already}
                                    checked={already || checked}
                                    onChange={() => {
                                      setSalvageSelectedByUnit((prev) => {
                                        const cur = prev[u.id] ?? [];
                                        return {
                                          ...prev,
                                          [u.id]: cur.includes(p.id) ? cur.filter((x) => x !== p.id) : [...cur, p.id],
                                        };
                                      });
                                    }}
                                  />
                                  <span>
                                    <strong>{p.partCode}</strong> {p.partName} {already ? '(Eklendi)' : ''}
                                  </span>
                                </label>
                              );
                            })}
                          </div>
                          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                            <label style={{ fontSize: 12.5, fontWeight: 600 }}>Hedef Raf:</label>
                            <select
                              value={allLocations.some((l) => l.code === chosenLoc) ? chosenLoc : '__CUSTOM__'}
                              onChange={(e) => {
                                const v = e.target.value;
                                if (v !== '__CUSTOM__') {
                                  setSalvageLocByUnit((prev) => ({ ...prev, [u.id]: v }));
                                }
                              }}
                              style={{ minWidth: 180 }}
                            >
                              <option value="SARF-GENEL">SARF-GENEL (Varsayılan)</option>
                              {allLocations.map((l) => (
                                <option key={l.code} value={l.code}>
                                  {l.label}
                                </option>
                              ))}
                              {!allLocations.some((l) => l.code === chosenLoc) && chosenLoc !== 'SARF-GENEL' && (
                                <option value="__CUSTOM__">Özel Raf ({chosenLoc})</option>
                              )}
                            </select>
                            <input
                              type="text"
                              value={chosenLoc}
                              onChange={(e) => setSalvageLocByUnit((prev) => ({ ...prev, [u.id]: e.target.value }))}
                              placeholder="Örn: SARF-RAF-A1"
                              style={{ width: 160 }}
                            />
                            <button
                              type="button"
                              className="btn-secondary"
                              onClick={() =>
                                setSalvageSelectedByUnit((prev) => ({
                                  ...prev,
                                  [u.id]: availableParts.map((p) => p.id),
                                }))
                              }
                            >
                              Tümünü Seç
                            </button>
                            <button
                              type="button"
                              className="btn-primary"
                              disabled={selectedIds.length === 0 || salvageMut.isPending}
                              onClick={() =>
                                salvageMut.mutate({
                                  unitId: u.id,
                                  schemaPartIds: selectedIds,
                                  warehouseLocation: chosenLoc || 'SARF-GENEL',
                                })
                              }
                            >
                              🧩 Seçilenleri Ayır &amp; Rafa Ekle ({selectedIds.length})
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* 3) Sarf Malzeme Stok Özeti */}
          <div className="card">
            <h2 style={{ marginTop: 0 }}>📦 Raflardaki Sarf Malzeme Stoğu</h2>
            {(sparePartsQ.data?.stocks.length ?? 0) === 0 ? (
              <div className="muted">Henüz sarf stoğu kaydı yok.</div>
            ) : (
              <div style={{ overflowX: 'auto' }}>
                <table className="table">
                  <thead>
                    <tr>
                      <th>Ürün</th>
                      <th>Parça</th>
                      <th>Depo / Raf</th>
                      <th>Müsait Adet</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(sparePartsQ.data?.stocks ?? []).map((st) => (
                      <tr key={st.id}>
                        <td>{st.schemaPart.schema.product.name}</td>
                        <td>
                          <strong>{st.schemaPart.partCode}</strong> — {st.schemaPart.partName}
                        </td>
                        <td className="mono">{st.warehouseLocation}</td>
                        <td>
                          <span className={`badge ${st.quantityAvailable > 0 ? 'ACTIVE' : 'neutral'}`}>
                            {st.quantityAvailable} adet
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {mainTab === 'dispatch' && (
        <div className="card">
          <h2 style={{ marginTop: 0 }}>Alternatif Kod ve Çapraz Kanal Satış / Çıkış İstasyonu</h2>
          <p className="muted" style={{ fontSize: 13, marginTop: 6, marginBottom: 14 }}>
            Kanal ve depo kategorisine göre fiziksel cihaz tahsisi yapar. Barkod okuyucu ile 10 haneli ERP seri, EAN veya <code>TCH-ALT</code> okutarak seri çıkış yapabilirsiniz.
          </p>

          <form
            onSubmit={handleBarcodeScanSubmit}
            style={{
              display: 'flex',
              gap: 10,
              alignItems: 'center',
              flexWrap: 'wrap',
              padding: '10px 12px',
              marginBottom: 14,
              borderRadius: 8,
              border: '1.5px solid var(--accent)',
              background: 'var(--accent-soft)',
            }}
          >
            <strong style={{ fontSize: 13 }}>Barkod Okuyucu</strong>
            <input
              ref={scannerInputRef}
              autoFocus
              aria-label="Barkod okuyucu girişi"
              value={scannerInput}
              onChange={(e) => setScannerInput(e.target.value)}
              placeholder="10 haneli ERP Seri, EAN veya TCH-ALT okutun (Enter)…"
              style={{ flex: 1, minWidth: 260, background: '#fff' }}
            />
            <label className="check-inline" style={{ fontSize: 12.5, margin: 0 }}>
              <input
                type="checkbox"
                checked={scanAutoDispatch}
                onChange={(e) => setScanAutoDispatch(e.target.checked)}
              />
              <span>Okutunca Anında Çıkış Yap</span>
            </label>
            <button type="submit" className="sm primary" disabled={dispatchBusy || !scannerInput.trim()}>
              {scanAutoDispatch ? 'Anında Çık' : '+ Kuyruğa Ekle'}
            </button>
          </form>

          <form onSubmit={handleDispatch} className="row" style={{ alignItems: 'flex-end' }}>
            <div className="field">
              <label>Alternatif Kod / Barkod *</label>
              <input
                value={dispatchForm.code}
                onChange={(e) => setDispatchForm({ ...dispatchForm, code: e.target.value })}
                placeholder="TCH-ALT-001 veya EAN"
                required
              />
            </div>
            <div className="field">
              <label>Satış Kanalı *</label>
              <select
                value={dispatchForm.salesChannel}
                onChange={(e) => setDispatchForm({ ...dispatchForm, salesChannel: e.target.value })}
              >
                {Object.entries(SALES_CHANNEL_TR).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Depo / Raf Kategorisi (KK &amp; Raf Bazlı)</label>
              <select
                value={dispatchForm.warehouseCategory}
                onChange={(e) => setDispatchForm({ ...dispatchForm, warehouseCategory: e.target.value })}
              >
                <option value="">Tüm Satılabilir Raflar</option>
                <option value="SELLABLE">Sağlam Ürün Deposu (Normal)</option>
                <option value="OUTLET">Outlet Deposu</option>
                <option value="DAMAGED_BOX">Kutu Hasarlı Deposu</option>
                <option value="PHYSICAL_STORE">Fiziksel Mağaza Deposu</option>
              </select>
            </div>
            <div className="field">
              <label>Kalite Derecesi (Opsiyonel)</label>
              <select
                value={dispatchForm.qcGrade}
                onChange={(e) => setDispatchForm({ ...dispatchForm, qcGrade: e.target.value })}
              >
                <option value="">Fark etmez</option>
                {QC_GRADES.map((g) => (
                  <option key={g} value={g}>
                    Derece {g}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Spesifik ERP Seri (Okutulursa adet = 1)</label>
              <input
                value={dispatchForm.erpSerial}
                onChange={(e) => setDispatchForm({ ...dispatchForm, erpSerial: e.target.value })}
                placeholder="Opsiyonel: 1000000042"
              />
            </div>
            <div className="field" style={{ maxWidth: 140 }}>
              <label>Adet</label>
              <input
                type="number"
                min={1}
                disabled={Boolean(dispatchForm.erpSerial.trim())}
                value={dispatchForm.erpSerial.trim() ? '1' : dispatchForm.qty}
                onChange={(e) => setDispatchForm({ ...dispatchForm, qty: e.target.value })}
              />
            </div>
            <div className="field">
              <label>İşlem Tipi</label>
              <select
                value={dispatchForm.mode}
                onChange={(e) => setDispatchForm({ ...dispatchForm, mode: e.target.value as 'SELL' | 'RESERVE' })}
              >
                <option value="SELL">Satış Çıkışı Yap (SOLD)</option>
                <option value="RESERVE">Siparişe Rezerve Et (RESERVED)</option>
              </select>
            </div>
            <div className="field">
              <label>Sipariş No / Not</label>
              <input
                value={dispatchForm.orderRef}
                onChange={(e) => setDispatchForm({ ...dispatchForm, orderRef: e.target.value })}
                placeholder="Örn. HB-123456"
              />
            </div>
            <div>
              <button type="submit" className="primary" disabled={dispatchBusy}>
                {dispatchBusy ? 'İşleniyor…' : 'Çıkışı / Tahsisi Onayla'}
              </button>
            </div>
          </form>

          {scanQueue.length > 0 && (
            <div
              style={{
                marginTop: 14,
                padding: 12,
                borderRadius: 8,
                border: '1px solid var(--border-strong)',
                background: 'var(--surface-subtle)',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8, marginBottom: 8 }}>
                <strong>Okutulan Çıkış Kuyruğu ({scanQueue.length} kalem)</strong>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button type="button" className="sm" disabled={dispatchBusy} onClick={() => setScanQueue([])}>
                    Temizle
                  </button>
                  <button type="button" className="sm primary" disabled={dispatchBusy} onClick={() => void handleDispatchQueue()}>
                    {dispatchBusy ? 'İşleniyor…' : `Tüm Kuyruğu Onayla (${scanQueue.length})`}
                  </button>
                </div>
              </div>
              <table>
                <thead>
                  <tr>
                    <th>#</th>
                    <th>Kod / Barkod</th>
                    <th>ERP Seri No</th>
                    <th>Adet</th>
                    <th style={{ textAlign: 'right' }}>İşlem</th>
                  </tr>
                </thead>
                <tbody>
                  {scanQueue.map((item, idx) => (
                    <tr key={item.id}>
                      <td>{idx + 1}</td>
                      <td><code>{item.code}</code></td>
                      <td>{item.erpSerial ? <span className="code-pill">{item.erpSerial}</span> : 'FIFO / Strateji'}</td>
                      <td>{item.qty}</td>
                      <td style={{ textAlign: 'right' }}>
                        <button
                          type="button"
                          className="sm danger"
                          disabled={dispatchBusy}
                          onClick={() => setScanQueue((prev) => prev.filter((q) => q.id !== item.id))}
                        >
                          Kaldır
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {dispatchResult && (
            <div
              style={{
                marginTop: 16,
                padding: 14,
                borderRadius: 8,
                background: '#f0fdf4',
                border: '1px solid #86efac',
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', flexWrap: 'wrap', gap: 10, marginBottom: 10 }}>
                <div>
                  <strong>✓ İşlem Başarılı</strong>
                  {dispatchResult.altCode && (
                    <span className="code-pill" style={{ marginLeft: 8 }}>{dispatchResult.altCode}</span>
                  )}{' '}
                  <span>{dispatchResult.canonicalName}</span>
                </div>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <div className="badge neutral">
                    Kalan Satılabilir Grup Stoğu: {dispatchResult.remainingGroupSellable} (Grup Kalıcı Aktif)
                  </div>
                  <button
                    type="button"
                    className="sm primary"
                    onClick={() => {
                      const isPhysicalStore =
                        dispatchForm.salesChannel === 'PHYSICAL_STORE' ||
                        dispatchResult.channelListing.channelLabel === 'Fiziksel Mağaza';
                      setPrintLabels(
                        dispatchResult.dispatchedUnits.map((du) => ({
                          unitId: du.unitId,
                          erpSerial: du.erpSerial,
                          barcodeCode: du.customerShippedBarcode,
                          productName: du.sourceProductName,
                          brandName: du.brandName ?? undefined,
                          grade: du.qcGrade ?? undefined,
                          ...(isPhysicalStore
                            ? {
                                originCountry: du.originCountry?.trim() || 'Çin',
                                channelLabel: dispatchResult.channelListing.channelLabel,
                              }
                            : {}),
                        })),
                      );
                    }}
                  >
                    Mağaza / Sevkiyat Etiketi Yazdır ({dispatchResult.dispatchedUnits.length})
                  </button>
                </div>
              </div>

              <div
                style={{
                  padding: '8px 12px',
                  borderRadius: 6,
                  background: '#fffbeb',
                  border: '1px solid #fde68a',
                  marginBottom: 10,
                  fontSize: 12.5,
                }}
              >
                <strong>Pazaryerine ({dispatchResult.channelListing.channelLabel}) Bildirilen Listeleme Kodu:</strong>{' '}
                EAN: <code>{dispatchResult.channelListing.listingBarcode ?? '—'}</code> · SKU:{' '}
                <code>{dispatchResult.channelListing.listingSku ?? '—'}</code>
                {dispatchResult.channelListing.warning && (
                  <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>{dispatchResult.channelListing.warning}</div>
                )}
              </div>

              <table>
                <thead>
                  <tr>
                    <th>ERP Seri No</th>
                    <th>Fiziksel Kaynak</th>
                    <th>Müşteriye Giden Sevkiyat EAN Barkodu</th>
                    <th>Çıktığı Depo / Raf</th>
                    <th>Derece</th>
                    <th>Yeni Durum</th>
                  </tr>
                </thead>
                <tbody>
                  {dispatchResult.dispatchedUnits.map((du) => (
                    <tr key={du.unitId}>
                      <td><span className="code-pill">{du.erpSerial}</span></td>
                      <td>
                        {du.sourceChannel ? SALES_CHANNEL_TR[du.sourceChannel] ?? du.sourceChannel : '—'}
                        <div className="muted" style={{ fontSize: 11.5 }}>{du.sourceProductName}</div>
                      </td>
                      <td>
                        <span className="code-pill" style={{ fontWeight: 700, background: '#dcfce7', color: '#166534' }}>
                          {du.customerShippedBarcode}
                        </span>
                      </td>
                      <td style={{ fontSize: 12 }}>
                        {du.warehouseName ? `${du.warehouseName} / ${du.locationCode}` : '—'}{' '}
                        {du.warehouseCategory && `(${WAREHOUSE_CATEGORY_TR[du.warehouseCategory] ?? du.warehouseCategory})`}
                      </td>
                      <td>{du.qcGrade ?? '—'}</td>
                      <td><span className="badge ACTIVE">{UNIT_STATUS_TR[du.newStatus] ?? du.newStatus}</span></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {mainTab === 'warehouses' && (
        <>
          {/* ── HEDEF RAF ODAKLI SERİ YERLEŞTİRME, TAŞIMA & SAYIM İSTASYONU ── */}
          {canPutaway && (
            <div className="card flush" style={{ borderLeft: '4px solid var(--accent)' }}>
              <div className="card-header" style={{ flexWrap: 'wrap', gap: 10 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  <h2 style={{ margin: 0 }}>⚡ Akıllı Raf Yerleştirme, Transfer &amp; Sayım İstasyonu</h2>
                  <span className="badge neutral">Kuyrukta Bekleyen: {putawayQ.data?.length ?? 0} cihaz</span>
                  <span className="badge neutral">Sesli İkaz Aktif 🔔</span>
                </div>
                <div style={{ display: 'flex', gap: 6 }}>
                  <button
                    type="button"
                    className={`sm ${stationMode === 'RAPID_PUTAWAY' ? 'primary' : ''}`}
                    onClick={() => setStationMode('RAPID_PUTAWAY')}
                  >
                    🎯 Hedef Raf Odaklı Seri Yerleştirme &amp; Transfer
                  </button>
                  <button
                    type="button"
                    className={`sm ${stationMode === 'SHELF_AUDIT' ? 'primary' : ''}`}
                    onClick={() => setStationMode('SHELF_AUDIT')}
                  >
                    📋 Raf İçi Hızlı Sayım / Doğrulama
                  </button>
                </div>
              </div>

              <div style={{ padding: '16px 20px' }}>
                {stationMode === 'RAPID_PUTAWAY' ? (
                  <>
                    {/* 1. ADIM: HEDEF RAF SEÇİMİ / BARKOD OKUTMA VE CANLI DOLULUK PANELİ */}
                    <div
                      style={{
                        backgroundColor: lockedLocation
                          ? lockedOverflowCount > 0
                            ? '#fef2f2'
                            : '#f0fdf4'
                          : '#f8fafc',
                        border: `2px solid ${
                          lockedLocation
                            ? lockedOverflowCount > 0
                              ? '#ef4444'
                              : '#22c55e'
                            : '#cbd5e1'
                        }`,
                        borderRadius: 10,
                        padding: '16px 20px',
                        marginBottom: 18,
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'flex-start',
                          flexWrap: 'wrap',
                          gap: 12,
                          marginBottom: 14,
                        }}
                      >
                        <div>
                          <div style={{ fontSize: 12, fontWeight: 700, textTransform: 'uppercase', color: 'var(--muted)' }}>
                            1. ADIM: HEDEF RAFI OKUTUN VEYA SEÇİN (ÖRN: A01, B01)
                          </div>
                          <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 2 }}>
                            Önce yerleştireceğiniz rafı okutarak kilitleyin; ardından raf okutmaya gerek kalmadan ürün barkodlarını peş peşe okutun.
                          </div>
                        </div>

                        {lockedLocation && (
                          <button
                            type="button"
                            className="sm"
                            onClick={() => {
                              setLockedLocationId('');
                              setWarningBanner('');
                              setTimeout(() => shelfLockInputRef.current?.focus(), 50);
                            }}
                          >
                            🔓 Raf Kilidini Kaldır / Raf Değiştir
                          </button>
                        )}
                      </div>

                      <div className="row" style={{ alignItems: 'flex-end', marginBottom: lockedLocation ? 16 : 0 }}>
                        <form onSubmit={handleLockShelfByBarcode} style={{ display: 'flex', gap: 8, flex: 1.3 }}>
                          <div className="field" style={{ flex: 1, marginBottom: 0 }}>
                            <label>Raf Barkodu Okut (Örn: A01, B01, SGL-RAF-A01)</label>
                            <input
                              ref={shelfLockInputRef}
                              autoFocus={!lockedLocationId}
                              value={shelfLockInput}
                              onChange={(e) => setShelfLockInput(e.target.value)}
                              placeholder="Hedef raf etiketini okutun ve Enter'a basın…"
                              style={{ fontWeight: 600 }}
                            />
                          </div>
                          <button type="submit" className="primary" style={{ alignSelf: 'flex-end' }} disabled={!shelfLockInput.trim()}>
                            🎯 Rafı Kilitle
                          </button>
                        </form>

                        <div className="field" style={{ flex: 1, marginBottom: 0 }}>
                          <label>Veya Listeden Hedef Raf Seçin</label>
                          <select
                            value={lockedLocationId}
                            onChange={(e) => {
                              setLockedLocationId(e.target.value);
                              setWarningBanner('');
                            }}
                          >
                            <option value="">— Hedef Raf Seçiniz —</option>
                            {allTargetLocations.map((l) => (
                              <option key={l.id} value={l.id}>
                                {l.label}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      {/* KİLİTLİ RAF CANLI DOLULUK & KAPASİTE GÖSTERGESİ */}
                      {lockedLocation && (
                        <div
                          style={{
                            backgroundColor: '#ffffff',
                            border: '1px solid var(--border-strong)',
                            borderRadius: 8,
                            padding: '14px 16px',
                            marginTop: 12,
                          }}
                        >
                          <div
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              flexWrap: 'wrap',
                              gap: 12,
                              marginBottom: 10,
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                              <span
                                className="code-pill"
                                style={{
                                  fontSize: 17,
                                  fontWeight: 800,
                                  padding: '4px 12px',
                                  background: '#1e293b',
                                  color: '#ffffff',
                                }}
                              >
                                🎯 RAF: {lockedLocation.code}
                              </span>
                              <span style={{ fontWeight: 600, fontSize: 14 }}>
                                {lockedLocation.warehouseName}
                              </span>
                              {lockedLocation.inferredGrade && (
                                <span
                                  className="badge ACTIVE"
                                  style={{ fontSize: 12.5, padding: '3px 10px' }}
                                >
                                  Hedef Kalite: Derece {lockedLocation.inferredGrade}
                                </span>
                              )}
                              <button
                                type="button"
                                className="sm"
                                onClick={() => {
                                  setEditingLocId(editingLocId === lockedLocation.id ? null : lockedLocation.id);
                                  setEditCapacityVal(lockedLocation.capacity ? String(lockedLocation.capacity) : '');
                                  setEditGradeVal(lockedLocation.targetGrade ?? lockedLocation.inferredGrade ?? '');
                                }}
                              >
                                ⚙ Kapasite / Derece Ayarla
                              </button>
                            </div>

                            <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                              <div
                                style={{
                                  fontSize: 16,
                                  fontWeight: 800,
                                  color:
                                    lockedOverflowCount > 0
                                      ? '#dc2626'
                                      : lockedCapacity && lockedOccupancy >= lockedCapacity
                                        ? '#d97706'
                                        : '#15803d',
                                }}
                              >
                                Doluluk: {lockedOccupancy} / {lockedCapacity ?? '∞'} Adet
                                {lockedCapacity ? ` (%${Math.round((lockedOccupancy / lockedCapacity) * 100)})` : ''}
                              </div>
                              {lockedOverflowCount > 0 && (
                                <span
                                  className="badge"
                                  style={{
                                    backgroundColor: '#dc2626',
                                    color: '#fff',
                                    fontWeight: 700,
                                    fontSize: 12.5,
                                    padding: '4px 10px',
                                  }}
                                >
                                  +{lockedOverflowCount} Sığmayan / Fazla!
                                </span>
                              )}
                            </div>
                          </div>

                          {/* Kapasite İlerleme Çubuğu */}
                          {lockedCapacity && lockedCapacity > 0 ? (
                            <div
                              style={{
                                width: '100%',
                                height: 12,
                                backgroundColor: '#e2e8f0',
                                borderRadius: 999,
                                overflow: 'hidden',
                              }}
                            >
                              <div
                                style={{
                                  width: `${lockedPercent}%`,
                                  height: '100%',
                                  backgroundColor:
                                    lockedOverflowCount > 0
                                      ? '#dc2626'
                                      : lockedOccupancy >= lockedCapacity
                                        ? '#f59e0b'
                                        : '#16a34a',
                                  transition: 'width 0.2s ease',
                                }}
                              />
                            </div>
                          ) : (
                            <div className="muted" style={{ fontSize: 12 }}>
                              💡 Bu raf için henüz maksimum ürün kapasitesi tanımlanmamış (Örn. 10 adet sınırı koymak için "⚙ Kapasite / Derece Ayarla" butonunu kullanın).
                            </div>
                          )}

                          {/* Satır İçi Raf Kapasitesi & Hedef Derece Düzenleme */}
                          {editingLocId === lockedLocation.id && (
                            <div
                              style={{
                                marginTop: 12,
                                padding: 12,
                                borderRadius: 6,
                                backgroundColor: '#f8fafc',
                                border: '1px solid var(--border)',
                                display: 'flex',
                                alignItems: 'flex-end',
                                gap: 10,
                                flexWrap: 'wrap',
                              }}
                            >
                              <div className="field" style={{ marginBottom: 0, width: 170 }}>
                                <label>Raf Kapasitesi (Adet)</label>
                                <input
                                  type="number"
                                  min={0}
                                  placeholder="Örn: 10 (0 = Sınırsız)"
                                  value={editCapacityVal}
                                  onChange={(e) => setEditCapacityVal(e.target.value)}
                                />
                              </div>
                              <div className="field" style={{ marginBottom: 0, width: 170 }}>
                                <label>Hedef Kalite Derecesi</label>
                                <select value={editGradeVal} onChange={(e) => setEditGradeVal(e.target.value)}>
                                  <option value="">Otomatik / Serbest</option>
                                  {QC_GRADES.map((g) => (
                                    <option key={g} value={g}>
                                      Derece {g}
                                    </option>
                                  ))}
                                </select>
                              </div>
                              <button
                                type="button"
                                className="primary sm"
                                disabled={busy}
                                onClick={() => saveLocationSettings(lockedLocation.id)}
                              >
                                Kaydet
                              </button>
                              <button type="button" className="sm" onClick={() => setEditingLocId(null)}>
                                İptal
                              </button>
                            </div>
                          )}

                          {/* 2. ADIM: SERİ ÜRÜN BARKODU OKUTMA KUTUSU */}
                          <div style={{ marginTop: 14 }}>
                            <div
                              style={{
                                fontSize: 12,
                                fontWeight: 700,
                                textTransform: 'uppercase',
                                color: '#15803d',
                                marginBottom: 6,
                              }}
                            >
                              2. ADIM: {lockedLocation.code} RAFINA GELECEK (VEYA TAŞINACAK) ÜRÜNLERİN BARKODUNU PEŞ PEŞE OKUTUN
                            </div>
                            <form onSubmit={handleRapidScanSubmit} style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                              <input
                                ref={rapidScanInputRef}
                                autoFocus
                                value={rapidScanInput}
                                onChange={(e) => setRapidScanInput(e.target.value)}
                                placeholder={`[${lockedLocation.code} KİLİTLİ] Ürün ERP seri / EAN barkodunu peş peşe okutun (veya yeni RAF kodu okutarak raf değiştirin)…`}
                                style={{
                                  flex: 1,
                                  minWidth: 260,
                                  padding: '12px 14px',
                                  fontSize: 15,
                                  fontWeight: 600,
                                  borderColor: '#16a34a',
                                  backgroundColor: '#f0fdf4',
                                }}
                              />
                              <button
                                type="submit"
                                className="primary"
                                style={{
                                  backgroundColor: '#16a34a',
                                  borderColor: '#16a34a',
                                  padding: '0 20px',
                                  fontSize: 14.5,
                                }}
                                disabled={busy || !rapidScanInput.trim()}
                              >
                                {busy ? 'İşleniyor…' : `⚡ ${lockedLocation.code} Rafına Okut / Taşı`}
                              </button>
                            </form>
                            <div className="muted" style={{ fontSize: 12, marginTop: 5 }}>
                              💡 <strong>İpucu 1:</strong> Başka bir rafa geçmek için fare kullanmanıza gerek yoktur; doğrudan yeni rafın barkodunu (örn. <code>B02</code>) bu kutuya okutmanız yeterlidir.
                              <br />
                              💡 <strong>İpucu 2 (Sığmayan Ürünleri Barkodla Taşıma):</strong> Örn. <code>B01</code> rafına 15 ürün okuttunuz ama 5 tanesi sığmadıysa; doğrudan bu kutuya yeni rafı (<code>B02</code>) okutup elinizde kalan 5 ürünün barkodunu okutarak otomatik olarak <code>B01 → B02</code> transferi yapabilirsiniz!
                            </div>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* ── KAPASİTE AŞIMI / SIĞMAYAN ÜRÜNLERİ & SON OKUTULANLARI YÖNETME VE TRANSFER PANELİ ── */}
                    {(sessionPlaced.length > 0 || lockedOverflowCount > 0) && (
                      <div
                        style={{
                          backgroundColor: lockedOverflowCount > 0 ? '#fff1f2' : '#f8fafc',
                          border: `2px solid ${lockedOverflowCount > 0 ? '#f43f5e' : '#cbd5e1'}`,
                          borderRadius: 10,
                          padding: '16px 20px',
                          marginBottom: 20,
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            flexWrap: 'wrap',
                            gap: 10,
                            marginBottom: 12,
                          }}
                        >
                          <div>
                            <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
                              <span>
                                {lockedOverflowCount > 0
                                  ? `🚨 Rafa Sığmayan / Fazla Ürünleri (${lockedOverflowCount} Adet) Başka Rafa Aktarma & Son Okutulanlar`
                                  : `🕒 Bu Oturumda Okutulan Ürünler (${sessionPlaced.length} Adet) — Hızlı Yer Değiştirme & Geri Alma`}
                              </span>
                            </h3>
                            <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>
                              Rafa fiziksel olarak sığmayan veya yanlış okutulan ürünleri tek tuşla seçip başka rafa (örn. B02) aktarabilir ya da yerleştirme kuyruğuna geri alabilirsiniz.
                            </div>
                          </div>

                          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                            {lockedOverflowCount > 0 && (
                              <button
                                type="button"
                                className="primary sm"
                                style={{ backgroundColor: '#e11d48', borderColor: '#e11d48' }}
                                onClick={() => selectLastNPlacedOnLockedShelf(lockedOverflowCount)}
                              >
                                ⚡ Kapasiteyi Aşan Son {lockedOverflowCount} Ürünü Otomatik Seç
                              </button>
                            )}
                            {sessionItemsForLockedShelf.length >= 5 && lockedOverflowCount === 0 && (
                              <button
                                type="button"
                                className="sm"
                                onClick={() => selectLastNPlacedOnLockedShelf(5)}
                              >
                                Son 5 Ürünü Seç
                              </button>
                            )}
                            {sessionPlaced.length > 0 && (
                              <button
                                type="button"
                                className="sm"
                                disabled={busy}
                                onClick={() => handleUndoUnits([sessionPlaced[0].unitId])}
                              >
                                ↩ Son Okutulanı Geri Al ({sessionPlaced[0].erpSerial})
                              </button>
                            )}
                            {selectedSessionUnitIds.length > 0 && (
                              <button
                                type="button"
                                className="sm"
                                disabled={busy}
                                onClick={() => handleUndoUnits(selectedSessionUnitIds)}
                              >
                                ↩ Seçilileri Kuyruğa Geri Al ({selectedSessionUnitIds.length})
                              </button>
                            )}
                          </div>
                        </div>

                        {/* Seçili Ürünleri Yeni Rafa Aktarma Formu */}
                        <form
                          onSubmit={handleRelocateSelected}
                          style={{
                            display: 'flex',
                            gap: 10,
                            alignItems: 'flex-end',
                            flexWrap: 'wrap',
                            padding: '12px 14px',
                            borderRadius: 8,
                            backgroundColor: '#ffffff',
                            border: '1px solid var(--border-strong)',
                            marginBottom: 12,
                          }}
                        >
                          <div style={{ fontWeight: 700, fontSize: 13.5, alignSelf: 'center', marginRight: 4 }}>
                            Seçili: <span className="badge ACTIVE">{selectedSessionUnitIds.length} ürün</span>
                          </div>
                          <div className="field" style={{ flex: 1, minWidth: 200, marginBottom: 0 }}>
                            <label>Yeni Hedef Raf Barkodu Okut (Örn: B02)</label>
                            <input
                              value={relocateTargetShelfInput}
                              onChange={(e) => {
                                setRelocateTargetShelfInput(e.target.value);
                                setRelocateTargetLocationId('');
                              }}
                              placeholder="Taşınacak yeni raf kodunu okutun veya yazın…"
                            />
                          </div>
                          <div className="field" style={{ flex: 1, minWidth: 220, marginBottom: 0 }}>
                            <label>Veya Listeden Yeni Hedef Raf Seçin</label>
                            <select
                              value={relocateTargetLocationId}
                              onChange={(e) => {
                                setRelocateTargetLocationId(e.target.value);
                                setRelocateTargetShelfInput('');
                              }}
                            >
                              <option value="">— Taşınacak Yeni Rafı Seçin —</option>
                              {allTargetLocations
                                .filter((l) => l.id !== lockedLocationId)
                                .map((l) => (
                                  <option key={l.id} value={l.id}>
                                    {l.label}
                                  </option>
                                ))}
                            </select>
                          </div>
                          <button
                            type="submit"
                            className="primary"
                            disabled={
                              busy ||
                              selectedSessionUnitIds.length === 0 ||
                              (!relocateTargetLocationId && !relocateTargetShelfInput.trim())
                            }
                          >
                            ➔ Seçili {selectedSessionUnitIds.length} Ürünü Yeni Rafa Taşı
                          </button>
                        </form>

                        {/* Bu Oturumda Okutulanlar Tablosu */}
                        {sessionPlaced.length > 0 && (
                          <table>
                            <thead>
                              <tr>
                                <th style={{ width: 34 }}>
                                  <input
                                    type="checkbox"
                                    checked={
                                      sessionPlaced.length > 0 &&
                                      selectedSessionUnitIds.length === sessionPlaced.length
                                    }
                                    onChange={(e) =>
                                      setSelectedSessionUnitIds(
                                        e.target.checked ? sessionPlaced.map((x) => x.unitId) : [],
                                      )
                                    }
                                  />
                                </th>
                                <th>Sıra</th>
                                <th>ERP Seri</th>
                                <th>Ürün Adı</th>
                                <th>Derece</th>
                                <th>Yerleştiği Raf</th>
                                <th>İşlem Durumu</th>
                                <th>Saat</th>
                                <th>Hızlı İşlem</th>
                              </tr>
                            </thead>
                            <tbody>
                              {sessionPlaced.map((item, idx) => {
                                const isOverflowItem =
                                  lockedLocation &&
                                  item.locationId === lockedLocation.id &&
                                  lockedOverflowCount > 0 &&
                                  idx < lockedOverflowCount;
                                return (
                                  <tr
                                    key={item.unitId}
                                    style={{
                                      backgroundColor: isOverflowItem ? '#ffe4e6' : undefined,
                                    }}
                                  >
                                    <td>
                                      <input
                                        type="checkbox"
                                        checked={selectedSessionUnitIds.includes(item.unitId)}
                                        onChange={() =>
                                          setSelectedSessionUnitIds((prev) =>
                                            prev.includes(item.unitId)
                                              ? prev.filter((id) => id !== item.unitId)
                                              : [...prev, item.unitId],
                                          )
                                        }
                                      />
                                    </td>
                                    <td>
                                      <strong>#{item.seq}</strong>
                                      {isOverflowItem && (
                                        <span
                                          className="badge"
                                          style={{
                                            marginLeft: 6,
                                            backgroundColor: '#e11d48',
                                            color: '#fff',
                                            fontSize: 10.5,
                                          }}
                                        >
                                          Kapasite Fazlası
                                        </span>
                                      )}
                                    </td>
                                    <td>
                                      <span className="code-pill">{item.erpSerial}</span>
                                    </td>
                                    <td>
                                      <Link to={`/urunler/${item.productId}`}>{item.productName}</Link>
                                      {item.altCode && (
                                        <span className="code-pill" style={{ marginLeft: 6, fontSize: 11 }}>
                                          {item.altCode}
                                        </span>
                                      )}
                                    </td>
                                    <td>
                                      <span className="badge ACTIVE">{item.qcGrade ?? '—'}</span>
                                    </td>
                                    <td>
                                      <span className="code-pill" style={{ fontWeight: 700 }}>
                                        {item.locationCode}
                                      </span>
                                    </td>
                                    <td style={{ fontSize: 12 }}>
                                      {item.wasRelocated ? (
                                        <span style={{ color: '#0369a1', fontWeight: 600 }}>
                                          🔄 {item.previousLocationCode} → {item.locationCode} taşındı
                                        </span>
                                      ) : (
                                        <span style={{ color: '#15803d', fontWeight: 600 }}>
                                          ✓ Rafa yerleştirildi
                                        </span>
                                      )}
                                    </td>
                                    <td className="muted" style={{ fontSize: 12 }}>
                                      {item.placedAt}
                                    </td>
                                    <td>
                                      <button
                                        type="button"
                                        className="sm"
                                        disabled={busy}
                                        onClick={() => handleUndoUnits([item.unitId])}
                                        title="Bu ürünü raftan çıkarıp tekrar yerleştirme kuyruğuna geri al"
                                      >
                                        ↩ Geri Al
                                      </button>
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        )}
                      </div>
                    )}
                  </>
                ) : (
                  /* ── MOD 2: RAF İÇİ HIZLI SAYIM / DOĞRULAMA MODU ── */
                  <div
                    style={{
                      backgroundColor: '#f8fafc',
                      border: '2px solid #cbd5e1',
                      borderRadius: 10,
                      padding: '16px 20px',
                      marginBottom: 18,
                    }}
                  >
                    <h3 style={{ marginTop: 0, marginBottom: 4 }}>
                      📋 Raf İçi Hızlı Sayım &amp; Fiziksel Doğrulama İstasyonu
                    </h3>
                    <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
                      Bir rafı okutun, ardından o rafta duran fiziksel ürünlerin barkodlarını peş peşe okutun. Sistemde o rafta olup fiziksel olarak eksik olanları veya başka raftan karışmış fazla ürünleri anında tespit edin.
                    </p>

                    <div className="row" style={{ alignItems: 'flex-end', marginBottom: 14 }}>
                      <form onSubmit={handleSelectAuditShelfByBarcode} style={{ display: 'flex', gap: 8, flex: 1 }}>
                        <div className="field" style={{ flex: 1, marginBottom: 0 }}>
                          <label>Sayım Yapılacak Raf Barkodunu Okutun</label>
                          <input
                            value={auditShelfInput}
                            onChange={(e) => setAuditShelfInput(e.target.value)}
                            placeholder="Örn: A01, B01…"
                          />
                        </div>
                        <button type="submit" className="primary" style={{ alignSelf: 'flex-end' }}>
                          Rafı Seç
                        </button>
                      </form>

                      <div className="field" style={{ flex: 1, marginBottom: 0 }}>
                        <label>Veya Listeden Raf Seçin</label>
                        <select
                          value={auditLocationId}
                          onChange={(e) => {
                            setAuditLocationId(e.target.value);
                            setAuditVerifiedIds([]);
                            setAuditForeignUnits([]);
                            setAuditNotFoundCodes([]);
                          }}
                        >
                          <option value="">— Sayım Yapılacak Rafı Seçin —</option>
                          {allTargetLocations.map((l) => (
                            <option key={l.id} value={l.id}>
                              {l.label}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    {auditLocation && (
                      <>
                        <form onSubmit={handleAuditUnitScan} style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
                          <input
                            ref={auditScanInputRef}
                            autoFocus
                            value={auditScanInput}
                            onChange={(e) => setAuditScanInput(e.target.value)}
                            placeholder={`[${auditLocation.code} SAYIMI] Raftaki fiziksel ürünlerin barkodunu / ERP serisini tek tek okutun…`}
                            style={{
                              flex: 1,
                              padding: '10px 14px',
                              fontSize: 15,
                              fontWeight: 600,
                              borderColor: 'var(--accent)',
                            }}
                          />
                          <button type="submit" className="primary" disabled={!auditScanInput.trim()}>
                            ✓ Sayımda Doğrula
                          </button>
                        </form>

                        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
                          <span className="badge ACTIVE" style={{ fontSize: 13 }}>
                            ✓ Doğrulanan: {auditVerifiedIds.length} / {auditShelfUnitsQ.data?.items.length ?? 0}
                          </span>
                          <span className="badge DRAFT" style={{ fontSize: 13 }}>
                            ⏳ Henüz Okutulmayan (Eksik):{' '}
                            {Math.max(0, (auditShelfUnitsQ.data?.items.length ?? 0) - auditVerifiedIds.length)}
                          </span>
                          {auditForeignUnits.length > 0 && (
                            <span
                              className="badge"
                              style={{ backgroundColor: '#dc2626', color: '#fff', fontSize: 13 }}
                            >
                              ⚠️ Başka Raftan Karışan (Fazla): {auditForeignUnits.length}
                            </span>
                          )}
                        </div>

                        {auditForeignUnits.length > 0 && (
                          <div
                            style={{
                              padding: 12,
                              borderRadius: 8,
                              backgroundColor: '#fef2f2',
                              border: '1px solid #fecaca',
                              marginBottom: 14,
                            }}
                          >
                            <strong style={{ color: '#b91c1c', fontSize: 13.5 }}>
                              ⚠️ Fiziksel Olarak Bu Raftan Çıkan Ama Sistemde Başka Yerde Kayıtlı Ürünler:
                            </strong>
                            <table style={{ marginTop: 8 }}>
                              <thead>
                                <tr>
                                  <th>ERP Seri</th>
                                  <th>Ürün</th>
                                  <th>Derece</th>
                                  <th>Sistemdeki Kayıtlı Yeri</th>
                                  <th>Hızlı Düzeltme</th>
                                </tr>
                              </thead>
                              <tbody>
                                {auditForeignUnits.map((fu) => (
                                  <tr key={fu.id}>
                                    <td><span className="code-pill">{fu.erpSerial}</span></td>
                                    <td>{fu.productName}</td>
                                    <td><span className="badge ACTIVE">{fu.qcGrade ?? '—'}</span></td>
                                    <td>
                                      <span className="code-pill">
                                        {fu.locationCode ? `${fu.warehouseName} / ${fu.locationCode}` : UNIT_STATUS_TR[fu.status] ?? fu.status}
                                      </span>
                                    </td>
                                    <td>
                                      <button
                                        type="button"
                                        className="primary sm"
                                        disabled={busy}
                                        onClick={() => handleMoveForeignUnitToAuditShelf(fu.id)}
                                      >
                                        ➔ Bu Rafa ({auditLocation.code}) Taşı ve Düzelt
                                      </button>
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        )}

                        <table>
                          <thead>
                            <tr>
                              <th>Sayım Durumu</th>
                              <th>ERP Seri</th>
                              <th>Ürün Adı</th>
                              <th>Derece</th>
                              <th>Hızlı İşlem</th>
                            </tr>
                          </thead>
                          <tbody>
                            {(auditShelfUnitsQ.data?.items ?? []).map((u) => {
                              const verified = auditVerifiedIds.includes(u.id);
                              return (
                                <tr
                                  key={u.id}
                                  style={{ backgroundColor: verified ? '#f0fdf4' : undefined }}
                                >
                                  <td>
                                    {verified ? (
                                      <span className="badge ACTIVE">✓ Fiziksel Doğrulandı</span>
                                    ) : (
                                      <span className="badge DRAFT">⏳ Bekliyor</span>
                                    )}
                                  </td>
                                  <td><span className="code-pill">{u.erpSerial.trim()}</span></td>
                                  <td><Link to={`/urunler/${u.variant.product.id}`}>{u.variant.product.name}</Link></td>
                                  <td><strong>{u.qcGrade ?? '—'}</strong></td>
                                  <td>
                                    <button
                                      type="button"
                                      className="sm"
                                      disabled={busy}
                                      onClick={() => handleUndoUnits([u.id])}
                                    >
                                      ↩ Raftan Çıkar (Kuyruğa Al)
                                    </button>
                                  </td>
                                </tr>
                              );
                            })}
                            {!auditShelfUnitsQ.isLoading && (auditShelfUnitsQ.data?.items.length ?? 0) === 0 && (
                              <tr>
                                <td colSpan={5} className="muted">Bu rafta kayıtlı cihaz bulunmuyor.</td>
                              </tr>
                            )}
                          </tbody>
                        </table>
                      </>
                    )}
                  </div>
                )}

                {/* ── BEKLEYEN YERLEŞTİRME KUYRUĞU LİSTESİ (ÇOKLU SEÇİM DESTEKLİ) ── */}
                <details open={(putawayQ.data?.length ?? 0) > 0}>
                  <summary style={{ cursor: 'pointer', fontWeight: 700, fontSize: 14, marginBottom: 10 }}>
                    📦 Rafa Yerleştirme Bekleyen Cihaz Kuyruğu ({putawayQ.data?.length ?? 0} adet) — Manuel Seçimle Toplu Yerleştirme
                  </summary>

                  <form onSubmit={addPutawayBySerial} className="toolbar" style={{ marginBottom: 12 }}>
                    <input
                      placeholder="ERP Seri No okutarak aşağıdaki seçim listesine ekle…"
                      value={putawaySerial}
                      onChange={(e) => setPutawaySerial(e.target.value)}
                      style={{ flex: 1 }}
                    />
                    <button type="submit" disabled={!putawaySerial.trim()}>
                      Listede İşaretle
                    </button>
                  </form>

                  <form onSubmit={submitPutaway} className="row" style={{ alignItems: 'flex-end', marginBottom: 14 }}>
                    <div className="field" style={{ flex: 2, marginBottom: 0 }}>
                      <label>Hedef Depo &amp; Raf Kodu *</label>
                      <select
                        value={putawayLocationId || lockedLocationId}
                        onChange={(e) => setPutawayLocationId(e.target.value)}
                        required
                      >
                        <option value="">Hedef raf seçiniz…</option>
                        {allTargetLocations.map((l) => (
                          <option key={l.id} value={l.id}>
                            {l.label}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="field" style={{ marginBottom: 0 }}>
                      <label>Yerleştirme Notu (Opsiyonel)</label>
                      <input value={putawayNote} onChange={(e) => setPutawayNote(e.target.value)} placeholder="Raf notu…" />
                    </div>
                    <div>
                      <button
                        className="primary"
                        disabled={busy || selectedPutawayIds.length === 0 || !(putawayLocationId || lockedLocationId)}
                        onClick={() => {
                          if (!putawayLocationId && lockedLocationId) {
                            setPutawayLocationId(lockedLocationId);
                          }
                        }}
                      >
                        Seçili Cihazları Rafa Yerleştir ({selectedPutawayIds.length})
                      </button>
                    </div>
                  </form>

                  <table>
                    <thead>
                      <tr>
                        <th style={{ width: 34 }}>
                          <input
                            type="checkbox"
                            checked={
                              (putawayQ.data?.length ?? 0) > 0 &&
                              selectedPutawayIds.length === (putawayQ.data?.length ?? 0)
                            }
                            onChange={(e) =>
                              setSelectedPutawayIds(e.target.checked ? (putawayQ.data ?? []).map((u) => u.id) : [])
                            }
                          />
                        </th>
                        <th>ERP Seri</th>
                        <th>Ürün &amp; Kategori</th>
                        <th>Derece</th>
                        <th>QC Yorumu</th>
                        <th>Önerilen Depo</th>
                        <th>Çıkış Fişi</th>
                      </tr>
                    </thead>
                    <tbody>
                      {putawayQ.data?.map((u) => (
                        <tr key={u.id}>
                          <td>
                            <input
                              type="checkbox"
                              checked={selectedPutawayIds.includes(u.id)}
                              onChange={() => togglePutaway(u.id)}
                            />
                          </td>
                          <td><span className="code-pill">{u.erpSerial}</span></td>
                          <td>
                            <Link to={`/urunler/${u.variant.product.id}`}>{u.variant.product.name}</Link>
                            {u.altCode && (
                              <span className="code-pill" style={{ marginLeft: 6, fontSize: 11, background: '#eef2ff', color: '#3730a3' }}>
                                🔗 {u.altCode}
                              </span>
                            )}
                            {u.categoryPath && u.categoryPath.length > 0 && (
                              <CategoryPath categoryPath={u.categoryPath} style={{ marginTop: 2 }} />
                            )}
                            {u.suggestedShelves && u.suggestedShelves.length > 0 && (
                              <div style={{ fontSize: 11, color: '#1e40af', marginTop: 2 }}>
                                💡 Aynı gruptakiler: {u.suggestedShelves.map((s) => `${s.locationCode} (${s.count})`).join(', ')}
                              </div>
                            )}
                          </td>
                          <td><span className="badge ACTIVE">{u.qcGrade ?? '—'}</span></td>
                          <td style={{ fontSize: 12.5 }}>{u.qcNotes || <span className="muted">—</span>}</td>
                          <td>
                            <span className="badge neutral">
                              {SUGGESTED_CAT_TR[u.suggestedWarehouseCategory] ?? u.suggestedWarehouseCategory}
                            </span>
                          </td>
                          <td>{u.latestRelease ? <span className="code-pill">{u.latestRelease.releaseNo}</span> : '—'}</td>
                        </tr>
                      ))}
                      {!putawayQ.isLoading && (putawayQ.data?.length ?? 0) === 0 && (
                        <tr>
                          <td colSpan={7} className="muted">Rafa yerleştirme bekleyen cihaz yok.</td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </details>
              </div>
            </div>
          )}

          {/* ── SEÇİLİ DEPO İÇERİĞİ (TOPLU RAF DEĞİŞTİRME DESTEKLİ; RAF İÇERİKLERİ TIKLANAN RAFIN ALTINDA AÇILIR) ── */}
          {scope && scope.type === 'warehouse' && (
            <div className="card flush" style={{ borderLeft: '4px solid var(--accent)' }}>
              <div className="card-header">
                <h2>
                  Depo İçeriği: {scope.label}{' '}
                  {unitsQ.data && <span className="badge neutral" style={{ marginLeft: 8 }}>{unitsQ.data.total} cihaz</span>}
                </h2>
                <button
                  type="button"
                  className="sm"
                  onClick={() => {
                    setScope(null);
                    setScopeSelectedUnitIds([]);
                  }}
                >
                  Kapat
                </button>
              </div>
              <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)' }}>
                <div className="toolbar" style={{ marginBottom: canPutaway ? 10 : 0, flexWrap: 'wrap' }}>
                  <input
                    placeholder="ERP seri no, barkod, SKU veya ürün adı ara…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                    style={{ width: 280 }}
                  />
                  <select value={gradeFilter} onChange={(e) => setGradeFilter(e.target.value)}>
                    <option value="">Tüm dereceler</option>
                    {QC_GRADES.map((g) => (
                      <option key={g} value={g}>
                        Derece {g}
                      </option>
                    ))}
                  </select>
                  {(search || gradeFilter) && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearch('');
                        setGradeFilter('');
                      }}
                    >
                      Filtreleri Temizle
                    </button>
                  )}
                </div>

                {canPutaway && (
                  <form
                    onSubmit={handleScopeRelocate}
                    style={{
                      display: 'flex',
                      gap: 8,
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      padding: '8px 12px',
                      backgroundColor: '#f8fafc',
                      borderRadius: 6,
                      border: '1px solid var(--border)',
                    }}
                  >
                    <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                      Seçili ({scopeSelectedUnitIds.length}) ürünü başka rafa taşı:
                    </span>
                    <select
                      value={scopeRelocateTargetId}
                      onChange={(e) => setScopeRelocateTargetId(e.target.value)}
                      style={{ minWidth: 220 }}
                    >
                      <option value="">— Yeni Hedef Raf Seçin —</option>
                      {allTargetLocations.map((l) => (
                        <option key={l.id} value={l.id}>
                          {l.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="submit"
                      className="primary sm"
                      disabled={busy || scopeSelectedUnitIds.length === 0 || !scopeRelocateTargetId}
                    >
                      ➔ Yeni Rafa Aktar
                    </button>
                    {scopeSelectedUnitIds.length > 0 && (
                      <button
                        type="button"
                        className="sm"
                        disabled={busy}
                        onClick={() => {
                          handleUndoUnits(scopeSelectedUnitIds);
                          setScopeSelectedUnitIds([]);
                        }}
                      >
                        ↩ Kuyruğa Geri Al
                      </button>
                    )}
                  </form>
                )}
              </div>
              <div style={{ maxHeight: 420, overflowY: 'auto', overflowX: 'auto' }}>
              <table>
                <thead>
                  <tr>
                    {canPutaway && (
                      <th style={{ width: 34, position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>
                        <input
                          type="checkbox"
                          checked={
                            (unitsQ.data?.items.length ?? 0) > 0 &&
                            scopeSelectedUnitIds.length === (unitsQ.data?.items.length ?? 0)
                          }
                          onChange={(e) =>
                            setScopeSelectedUnitIds(
                              e.target.checked ? (unitsQ.data?.items ?? []).map((u) => u.id) : [],
                            )
                          }
                        />
                      </th>
                    )}
                    <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>ERP Seri No</th>
                    <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Ürün Adı</th>
                    <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Barkod</th>
                    <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Raf Kodu</th>
                    <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Derece</th>
                    <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>QC Yorumu</th>
                    <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Durum</th>
                  </tr>
                </thead>
                <tbody>
                  {unitsQ.data?.items.map((u) => (
                    <tr key={u.id}>
                      {canPutaway && (
                        <td>
                          <input
                            type="checkbox"
                            checked={scopeSelectedUnitIds.includes(u.id)}
                            onChange={() =>
                              setScopeSelectedUnitIds((prev) =>
                                prev.includes(u.id) ? prev.filter((id) => id !== u.id) : [...prev, u.id],
                              )
                            }
                          />
                        </td>
                      )}
                      <td><span className="code-pill">{u.erpSerial.trim()}</span></td>
                      <td><Link to={`/urunler/${u.variant.product.id}`}>{u.variant.product.name}</Link></td>
                      <td><span className="code-pill">{u.barcodeCode ?? u.variant.barcodes[0]?.code ?? u.variant.sku}</span></td>
                      <td><span className="code-pill">{u.location?.code ?? '—'}</span></td>
                      <td>{u.qcGrade ? <strong>{u.qcGrade}</strong> : '—'}</td>
                      <td style={{ fontSize: 12.5 }}>{u.qcNotes || <span className="muted">—</span>}</td>
                      <td><span className={`badge ${u.status === 'SELLABLE' ? 'ACTIVE' : 'DRAFT'}`}>{UNIT_STATUS_TR[u.status] ?? u.status}</span></td>
                    </tr>
                  ))}
                  {unitsQ.isLoading && (
                    <tr>
                      <td colSpan={canPutaway ? 8 : 7} className="muted">Cihazlar yükleniyor…</td>
                    </tr>
                  )}
                  {!unitsQ.isLoading && unitsQ.data?.items.length === 0 && (
                    <tr>
                      <td colSpan={canPutaway ? 8 : 7} className="muted">Bu konumda/filtrede kayıtlı cihaz bulunamadı.</td>
                    </tr>
                  )}
                </tbody>
              </table>
              </div>
            </div>
          )}

          {canManageWh && (
            <div className="responsive-split-grid">
              <form className="card" style={{ marginBottom: 0 }} onSubmit={createWh}>
                <h2 style={{ marginTop: 0 }}>Yeni Depo Tanımla</h2>
                <div className="row">
                  <div className="field">
                    <label>Depo Kodu *</label>
                    <input value={whCode} onChange={(e) => setWhCode(e.target.value)} placeholder="Örn. SAGLAM-2" required />
                  </div>
                  <div className="field">
                    <label>Depo Adı *</label>
                    <input value={whName} onChange={(e) => setWhName(e.target.value)} placeholder="Örn. Ek Sağlam Depo" required />
                  </div>
                </div>
                <div className="field">
                  <label>Depo Kategorisi</label>
                  <select value={whCategory} onChange={(e) => setWhCategory(e.target.value)}>
                    <option value="SELLABLE">Sağlam Ürün Deposu</option>
                    <option value="OUTLET">Outlet / İkinci Kalite Deposu</option>
                    <option value="DAMAGED_BOX">Kutu Hasarlı Deposu</option>
                    <option value="GENERAL">Genel / Operasyon</option>
                  </select>
                </div>
                <button className="primary">Depo Oluştur</button>
              </form>

              <form className="card" style={{ marginBottom: 0 }} onSubmit={createLoc}>
                <h2 style={{ marginTop: 0 }}>Depoya Raf / Göz Kodu &amp; Kapasite Ekle</h2>
                <div className="field">
                  <label>Hedef Depo *</label>
                  <select value={locTargetWh} onChange={(e) => setLocTargetWh(e.target.value)} required>
                    <option value="">Seçiniz…</option>
                    {q.data?.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.code ?? w.name} — {w.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="row">
                  <div className="field">
                    <label>Özgün Raf Kodu *</label>
                    <input value={locCode} onChange={(e) => setLocCode(e.target.value)} placeholder="Örn. A01, B01, SGL-RAF-C01" required />
                  </div>
                  <div className="field">
                    <label>Lokasyon Türü</label>
                    <select value={locType} onChange={(e) => setLocType(e.target.value)}>
                      {Object.entries(LOCATION_TYPE_TR).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <div className="row">
                  <div className="field">
                    <label>Raf Kapasitesi (Maks. Ürün Adedi)</label>
                    <input
                      type="number"
                      min={1}
                      value={locCapacity}
                      onChange={(e) => setLocCapacity(e.target.value)}
                      placeholder="Örn: 10 (Boş = Sınırsız)"
                    />
                  </div>
                  <div className="field">
                    <label>Hedef Kalite Derecesi (Opsiyonel)</label>
                    <select value={locTargetGrade} onChange={(e) => setLocTargetGrade(e.target.value)}>
                      <option value="">Raf Kodundan Otomatik / Serbest</option>
                      {QC_GRADES.map((g) => (
                        <option key={g} value={g}>
                          Derece {g}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
                <button className="primary">Raf Kodu Ekle</button>
              </form>
            </div>
          )}

          {q.data?.map((w) => {
            const totalInWh = w.locations.reduce((s, l) => s + (l._count?.units ?? 0), 0);
            return (
              <div key={w.id} className="card flush">
                <div className="card-header">
                  <h2
                    style={{ cursor: 'pointer' }}
                    onClick={() => setScope({ type: 'warehouse', id: w.id, label: `${w.code ?? w.name} — ${w.name}` })}
                  >
                    <span className="code-pill" style={{ marginRight: 8 }}>{w.code ?? 'DEPO'}</span>
                    {w.name}
                  </h2>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    <span className="badge neutral">{w.locations.length} raf · {totalInWh} cihaz</span>
                    <button
                      type="button"
                      className="sm"
                      onClick={() =>
                        setPrintLabels([
                          {
                            unitId: w.id,
                            erpSerial: w.code ?? w.name,
                            barcodeCode: w.code ?? w.name,
                            productName: `DEPO: ${w.name}`,
                          },
                        ])
                      }
                    >
                      🏷️ Depo Barkodu
                    </button>
                    <button
                      type="button"
                      className="sm primary"
                      onClick={() => setScope({ type: 'warehouse', id: w.id, label: `${w.code ?? w.name} — ${w.name}` })}
                    >
                      Depodaki Ürünleri Gör
                    </button>
                  </div>
                </div>
                <table>
                  <thead>
                    <tr>
                      <th>Raf / Lokasyon Kodu</th>
                      <th>Tür &amp; Hedef Derece</th>
                      <th>Doluluk / Kapasite Durumu</th>
                      <th>İşlem</th>
                    </tr>
                  </thead>
                  <tbody>
                    {w.locations.map((l) => {
                      const count = l._count?.units ?? 0;
                      const cap = l.capacity ?? null;
                      const over = cap != null && count > cap ? count - cap : 0;
                      const pct = cap && cap > 0 ? Math.min(100, Math.round((count / cap) * 100)) : 0;
                      const grade = inferShelfGrade(l.code, l.targetGrade);
                      const isLocked = lockedLocationId === l.id;
                      const isExpanded = scope?.type === 'location' && scope.id === l.id;
                      const toggleLocation = () => {
                        setScopeSelectedUnitIds([]);
                        setScope((prev) =>
                          prev?.type === 'location' && prev.id === l.id
                            ? null
                            : { type: 'location', id: l.id, label: `${w.code ?? w.name} / ${l.code}` },
                        );
                      };

                      return (
                        <Fragment key={l.id}>
                        <tr
                          style={{
                            cursor: 'pointer',
                            backgroundColor: isExpanded ? '#eff6ff' : isLocked ? '#f0fdf4' : over > 0 ? '#fff1f2' : undefined,
                          }}
                          onClick={toggleLocation}
                        >
                          <td>
                            <span className="code-pill" style={{ fontWeight: 700 }}>{l.code}</span>
                            {isLocked && (
                              <span className="badge ACTIVE" style={{ marginLeft: 6 }}>
                                🎯 Aktif Hedef Raf
                              </span>
                            )}
                          </td>
                          <td>
                            {LOCATION_TYPE_TR[l.type] ?? l.type}
                            {grade && (
                              <span className="badge neutral" style={{ marginLeft: 8 }}>
                                Derece {grade}
                              </span>
                            )}
                          </td>
                          <td onClick={(e) => e.stopPropagation()}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                              <strong
                                style={{
                                  color: over > 0 ? '#dc2626' : cap && count >= cap ? '#d97706' : 'var(--text)',
                                }}
                              >
                                {count} {cap ? `/ ${cap}` : ''} adet
                              </strong>
                              {cap && (
                                <div
                                  style={{
                                    width: 90,
                                    height: 8,
                                    backgroundColor: '#e2e8f0',
                                    borderRadius: 999,
                                    overflow: 'hidden',
                                  }}
                                >
                                  <div
                                    style={{
                                      width: `${pct}%`,
                                      height: '100%',
                                      backgroundColor:
                                        over > 0 ? '#dc2626' : count >= cap ? '#f59e0b' : '#16a34a',
                                    }}
                                  />
                                </div>
                              )}
                              {over > 0 && (
                                <span
                                  className="badge"
                                  style={{ backgroundColor: '#dc2626', color: '#fff', fontSize: 11 }}
                                >
                                  +{over} Fazla!
                                </span>
                              )}
                            </div>
                          </td>
                          <td onClick={(e) => e.stopPropagation()}>
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                className="sm"
                                onClick={() =>
                                  setPrintLabels([
                                    {
                                      unitId: l.id,
                                      erpSerial: l.code,
                                      barcodeCode: `${w.code ?? w.name}-${l.code}`,
                                      productName: `${w.name} / ${l.code} (${LOCATION_TYPE_TR[l.type] ?? l.type})`,
                                    },
                                  ])
                                }
                              >
                                🏷️ Barkod
                              </button>
                              {canPutaway && (
                                <button
                                  type="button"
                                  className={`sm ${isLocked ? 'primary' : ''}`}
                                  onClick={() => {
                                    setStationMode('RAPID_PUTAWAY');
                                    setLockedLocationId(l.id);
                                    window.scrollTo({ top: 0, behavior: 'smooth' });
                                  }}
                                >
                                  🎯 Bu Rafa Seri Yerleştir
                                </button>
                              )}
                              <button
                                type="button"
                                className={`sm ${isExpanded ? 'primary' : ''}`}
                                onClick={toggleLocation}
                              >
                                {isExpanded ? '▲ Ürünleri Gizle' : '▼ Raftaki Ürünler'}
                              </button>
                            </div>
                          </td>
                        </tr>
                        {isExpanded && (
                          <tr key={`${l.id}-units`}>
                            <td colSpan={4} style={{ padding: 0, background: '#f8fafc' }}>
                              <div style={{ margin: '10px 14px', border: '1px solid #bfdbfe', borderLeft: '4px solid var(--accent)', borderRadius: 8, background: '#fff', overflow: 'hidden' }}>
                                <div
                                  style={{
                                    display: 'flex',
                                    justifyContent: 'space-between',
                                    alignItems: 'center',
                                    padding: '10px 14px',
                                    borderBottom: '1px solid var(--border)',
                                    background: '#eff6ff',
                                    flexWrap: 'wrap',
                                    gap: 8,
                                  }}
                                >
                                  <div style={{ fontWeight: 700, fontSize: 13.5 }}>
                                    📦 {w.code ?? w.name} / {l.code} Raftaki Ürünler{' '}
                                    {unitsQ.data && (
                                      <span className="badge neutral" style={{ marginLeft: 6 }}>
                                        {unitsQ.data.total} cihaz
                                      </span>
                                    )}
                                  </div>
                                  <button
                                    type="button"
                                    className="sm"
                                    onClick={() => {
                                      setScope(null);
                                      setScopeSelectedUnitIds([]);
                                    }}
                                  >
                                    Kapat ✕
                                  </button>
                                </div>
                                <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)' }}>
                                  <div className="toolbar" style={{ marginBottom: canPutaway ? 8 : 0, flexWrap: 'wrap' }}>
                                    <input
                                      placeholder="🔍 Barkod, ERP seri no, SKU veya ürün adı ara…"
                                      value={search}
                                      onChange={(e) => setSearch(e.target.value)}
                                      style={{ width: 300 }}
                                    />
                                    <select value={gradeFilter} onChange={(e) => setGradeFilter(e.target.value)}>
                                      <option value="">Tüm dereceler</option>
                                      {QC_GRADES.map((g) => (
                                        <option key={g} value={g}>
                                          Derece {g}
                                        </option>
                                      ))}
                                    </select>
                                    {(search || gradeFilter) && (
                                      <button
                                        type="button"
                                        className="sm"
                                        onClick={() => {
                                          setSearch('');
                                          setGradeFilter('');
                                        }}
                                      >
                                        Filtreleri Temizle
                                      </button>
                                    )}
                                  </div>
                                  {canPutaway && (
                                    <form
                                      onSubmit={handleScopeRelocate}
                                      style={{
                                        display: 'flex',
                                        gap: 8,
                                        alignItems: 'center',
                                        flexWrap: 'wrap',
                                        padding: '6px 10px',
                                        backgroundColor: '#f8fafc',
                                        borderRadius: 6,
                                        border: '1px solid var(--border)',
                                      }}
                                    >
                                      <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                                        Seçili ({scopeSelectedUnitIds.length}) ürünü başka rafa taşı:
                                      </span>
                                      <select
                                        value={scopeRelocateTargetId}
                                        onChange={(e) => setScopeRelocateTargetId(e.target.value)}
                                        style={{ minWidth: 210 }}
                                      >
                                        <option value="">— Yeni Hedef Raf Seçin —</option>
                                        {allTargetLocations.map((locOpt) => (
                                          <option key={locOpt.id} value={locOpt.id}>
                                            {locOpt.label}
                                          </option>
                                        ))}
                                      </select>
                                      <button
                                        type="submit"
                                        className="primary sm"
                                        disabled={busy || scopeSelectedUnitIds.length === 0 || !scopeRelocateTargetId}
                                      >
                                        ➔ Yeni Rafa Aktar
                                      </button>
                                      {scopeSelectedUnitIds.length > 0 && (
                                        <button
                                          type="button"
                                          className="sm"
                                          disabled={busy}
                                          onClick={() => {
                                            handleUndoUnits(scopeSelectedUnitIds);
                                            setScopeSelectedUnitIds([]);
                                          }}
                                        >
                                          ↩ Kuyruğa Geri Al
                                        </button>
                                      )}
                                    </form>
                                  )}
                                </div>
                                <div style={{ maxHeight: 340, overflowY: 'auto', overflowX: 'auto' }}>
                                  <table>
                                    <thead>
                                      <tr>
                                        {canPutaway && (
                                          <th style={{ width: 34, position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>
                                            <input
                                              type="checkbox"
                                              checked={
                                                (unitsQ.data?.items.length ?? 0) > 0 &&
                                                scopeSelectedUnitIds.length === (unitsQ.data?.items.length ?? 0)
                                              }
                                              onChange={(e) =>
                                                setScopeSelectedUnitIds(
                                                  e.target.checked ? (unitsQ.data?.items ?? []).map((u) => u.id) : [],
                                                )
                                              }
                                            />
                                          </th>
                                        )}
                                        <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>ERP Seri No</th>
                                        <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Ürün Adı</th>
                                        <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Barkod</th>
                                        <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Derece</th>
                                        <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>QC Yorumu</th>
                                        <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Durum</th>
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {unitsQ.data?.items.map((u) => (
                                        <tr key={u.id}>
                                          {canPutaway && (
                                            <td>
                                              <input
                                                type="checkbox"
                                                checked={scopeSelectedUnitIds.includes(u.id)}
                                                onChange={() =>
                                                  setScopeSelectedUnitIds((prev) =>
                                                    prev.includes(u.id) ? prev.filter((id) => id !== u.id) : [...prev, u.id],
                                                  )
                                                }
                                              />
                                            </td>
                                          )}
                                          <td><span className="code-pill">{u.erpSerial.trim()}</span></td>
                                          <td><Link to={`/urunler/${u.variant.product.id}`}>{u.variant.product.name}</Link></td>
                                          <td><span className="code-pill">{u.barcodeCode ?? u.variant.barcodes[0]?.code ?? u.variant.sku}</span></td>
                                          <td>{u.qcGrade ? <strong>{u.qcGrade}</strong> : '—'}</td>
                                          <td style={{ fontSize: 12.5 }}>{u.qcNotes || <span className="muted">—</span>}</td>
                                          <td><span className={`badge ${u.status === 'SELLABLE' ? 'ACTIVE' : 'DRAFT'}`}>{UNIT_STATUS_TR[u.status] ?? u.status}</span></td>
                                        </tr>
                                      ))}
                                      {unitsQ.isLoading && (
                                        <tr>
                                          <td colSpan={canPutaway ? 7 : 6} className="muted">Cihazlar yükleniyor…</td>
                                        </tr>
                                      )}
                                      {!unitsQ.isLoading && unitsQ.data?.items.length === 0 && (
                                        <tr>
                                          <td colSpan={canPutaway ? 7 : 6} className="muted">Bu rafta/aramada cihaz bulunamadı.</td>
                                        </tr>
                                      )}
                                    </tbody>
                                  </table>
                                </div>
                              </div>
                            </td>
                          </tr>
                        )}
                        </Fragment>
                      );
                    })}
                    {w.locations.length === 0 && (
                      <tr>
                        <td colSpan={4} className="muted">Henüz raf kodu eklenmemiş.</td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            );
          })}
        </>
      )}

      {printLabels && <LabelPrintModal labels={printLabels} onClose={() => setPrintLabels(null)} />}
    </>
  );
}
