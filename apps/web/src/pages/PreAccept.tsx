import { FormEvent, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import type { Me } from '../App';
import { CategoryPath } from '../components/CategoryPath';
import {
  DirectPrinterSettingsModal,
  LabelPrintModal,
  PrintableLabel,
  printLabelsDirectly,
} from '../components/LabelPrintModal';
import { DirectPrinterConfig, getDirectPrinterConfig } from '../utils/directPrint';
import { playScanBeep as playBeep, unlockScanAudio } from '../utils/scanSound';
import { useUiFeedback } from '../context/UiFeedbackContext';
import { BARCODE_TYPE_TR, BATCH_ITEM_RESOLUTION_TR, PersonRef, UNIT_RECEIPT_KIND_TR, UNIT_STATUS_TR } from '../types';

interface TripSummary {
  id: string;
  status: string;
  statusLabel: string;
  destinationName: string;
  referenceNo: string;
  supplierName: string | null;
  assignedTo: PersonRef | null;
  assignees?: PersonRef[];
  assignedAt: string;
}

interface TripDetail {
  id: string;
  batchId: string;
  deliveryMode?: string;
  blindMode?: boolean;
  canViewCost?: boolean;
  purchaserApprovedAt?: string | null;
  status: string;
  statusLabel: string;
  destinationName: string;
  destinationNote: string | null;
  vehiclePlate: string | null;
  driverName: string | null;
  assignedAt: string;
  acceptedAt: string | null;
  departedAt: string | null;
  arrivedAtSupplierAt: string | null;
  preAcceptStartedAt: string | null;
  preAcceptCompletedAt: string | null;
  loadedAt: string | null;
  arrivedAtWarehouseAt: string | null;
  handedOverAt: string | null;
  assignedTo: PersonRef | null;
  assignees?: PersonRef[];
  handedOverTo: PersonRef | null;
  receivers?: PersonRef[];
  counts: {
    preAccepted: number;
    goodsReceived: number;
    waitingGoodsReceipt: number;
    scannedCount?: number;
    extra?: number;
    substitute?: number;
    plannedExpected?: number;
    plannedReceived?: number;
    plannedShortage?: number;
  };
  notFoundScans?: {
    id: string;
    at: string;
    barcode: string;
    productName?: string | null;
    imageUrl?: string | null;
  }[];
  batch: {
    id: string;
    referenceNo: string;
    supplierName: string | null;
    items: {
      id: string;
      variantId: string;
      barcodeCode: string;
      codeType: string;
      expectedQty: number;
      receivedQty: number;
      shortageQty?: number;
      resolutionStatus?: string;
      resolutionNote?: string | null;
      expectedUnitPrice?: number | null;
      replacesItemId?: string | null;
      itemKind?: 'PLANNED' | 'EXTRA' | 'SUBSTITUTE';
      extraUnitCount?: number;
      needsProductCard?: boolean;
      substitutions?: {
        id: string;
        offeredBarcode: string;
        offeredName: string;
        originalPrice: number | null;
        offeredPrice: number | null;
        priceDiff: number | null;
        qty: number;
        decision: 'OFFERED' | 'REJECTED' | 'ACCEPTED';
        note: string | null;
      }[];
      variant: {
        id: string;
        sku: string;
        listPrice?: number | null;
        salePrice?: number | null;
        product: { id: string; name: string; status: string; categoryPath?: string[] };
        barcodes?: { code: string }[];
      };
    }[];
  };
  units: {
    id: string;
    erpSerial: string;
    barcodeCode: string | null;
    altCode?: string | null;
    receiptKind?: string;
    extraNote?: string | null;
    status: string;
    preAcceptedAt: string | null;
    productName: string;
    sku: string;
  }[];
}

interface PreAcceptRes {
  createdCount: number;
  createdUnits: {
    id: string;
    erpSerial: string;
    barcodeCode: string;
    altCode?: string | null;
    productName: string;
    variantSku: string;
    status: string;
    createdAt: string;
  }[];
}

interface CartLine {
  batchItemId: string;
  productName: string;
  sku: string;
  barcodeCode: string;
  qty: number;
}

interface StaffOption {
  id: string;
  fullName: string;
  roles: string[];
}

function fmt(iso?: string | null) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('tr-TR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function PreAccept({ me, isActiveTab = true }: { me: Me; isActiveTab?: boolean }) {
  const { tripId } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const { prompt } = useUiFeedback();

  const [mode, setMode] = useState<'CART' | 'INSTANT'>('CART');
  const [scanCode, setScanCode] = useState('');
  const [cart, setCart] = useState<CartLine[]>([]);
  const [lastCreated, setLastCreated] = useState<PreAcceptRes['createdUnits']>([]);
  const [instantLog, setInstantLog] = useState<(PreAcceptRes['createdUnits'][number] & { time: string })[]>([]);
  const [printLabels, setPrintLabels] = useState<PrintableLabel[] | null>(null);
  const [tripSearch, setTripSearch] = useState('');
  const [notFoundSearch, setNotFoundSearch] = useState('');
  const [receiverIds, setReceiverIds] = useState<string[]>([]);
  const [handoverNote, setHandoverNote] = useState('');
  const [editingSeq, setEditingSeq] = useState(false);
  const [nextSerialInput, setNextSerialInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [blindFeedback, setBlindFeedback] = useState<{
    kind: 'FOUND' | 'NOT_FOUND' | 'EXTRA_CREATED';
    message: string;
    barcode?: string;
    erpSerial?: string;
    productName?: string;
    imageUrl?: string | null;
  } | null>(null);
  const [printMode, setPrintMode] = useState<'INSTANT' | 'ACCUMULATE'>('INSTANT');
  const [zoomImageUrl, setZoomImageUrl] = useState<{ url: string; title?: string } | null>(null);
  const [showPrinterModal, setShowPrinterModal] = useState(false);
  const [directPrinterCfg, setDirectPrinterCfg] = useState<DirectPrinterConfig>(() => getDirectPrinterConfig());
  const scanInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const sync = () => setDirectPrinterCfg(getDirectPrinterConfig());
    window.addEventListener('techcity:printer-config-changed', sync);
    return () => window.removeEventListener('techcity:printer-config-changed', sync);
  }, []);
  const lastScanGuardRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });

  // Bilinmeyen barkod / alternatif barkod / fazlalık karar modalı
  const [unknownScanModal, setUnknownScanModal] = useState<{
    code: string;
    catalogMatches: {
      variantId: string;
      productId: string;
      productName: string;
      brandName: string | null;
      sku: string;
      salePrice: number | null;
      listPrice: number | null;
    }[];
    pendingItems: {
      id: string;
      productName: string;
      sku: string;
      barcodeCode: string;
      remainingQty: number;
    }[];
    search: string;
    extraNote: string;
    saveAlias: boolean;
  } | null>(null);

  // Eksik ürün & Muadil / İkame fiyat karşılaştırma modalı
  const [substitutionModal, setSubstitutionModal] = useState<{
    item: TripDetail['batch']['items'][number];
    scanCode: string;
    lookup: {
      original: { itemId: string; productName: string; barcodeCode: string; price: number | null; remainingForShortage: number };
      candidate: {
        foundInCatalog: boolean;
        variantId: string | null;
        productName?: string | null;
        name: string | null;
        brandName: string | null;
        sku: string | null;
        barcode: string;
        price: number | null;
      };
      priceDiff: number | null;
    } | null;
    offeredName: string;
    offeredPrice: string;
    qty: number;
    note: string;
  } | null>(null);

  const tripsQ = useQuery({
    queryKey: ['pre-accept-trips'],
    queryFn: () => api<TripSummary[]>('/workflow/trips/pre-accept'),
  });

  const activeTripId = tripId ?? '';
  const tripQ = useQuery({
    queryKey: ['trip', activeTripId],
    queryFn: () => api<TripDetail>(`/workflow/trips/${activeTripId}`),
    enabled: Boolean(activeTripId),
  });

  const seqQ = useQuery({
    queryKey: ['receiving-serial-seq'],
    queryFn: () => api<{ nextSerial: string }>('/receiving/serial-sequence'),
  });

  const receiversQ = useQuery({
    queryKey: ['staff-goods-receipt'],
    queryFn: () => api<StaffOption[]>('/workflow/staff?permission=goods_receipt.write'),
  });

  useEffect(() => {
    if (!tripId && tripsQ.data && tripsQ.data.length > 0) {
      const preferred =
        tripsQ.data.find((t) => !['COMPLETED', 'CANCELLED', 'HANDED_OVER', 'RECEIVING'].includes(t.status)) ??
        tripsQ.data[0];
      nav(`/on-kabul/${preferred.id}`, { replace: true });
    }
  }, [tripId, tripsQ.data, nav]);

  useEffect(() => {
    setCart([]);
    setError('');
    setSuccess('');
  }, [activeTripId]);

  const trip = tripQ.data;
  const canSeeExpectedList = me.permissions.includes('batch.assign') || me.permissions.includes('user.manage');
  const isBlindMode = Boolean(trip?.blindMode) || !canSeeExpectedList;
  const canViewCost = Boolean(trip?.canViewCost) && (me.permissions.includes('finance.view_cost') || me.permissions.includes('user.manage'));
  const canScan = trip?.status === 'AT_SUPPLIER' || trip?.status === 'PRE_ACCEPTING';
  const totalCartQty = cart.reduce((s, c) => s + c.qty, 0);

  const refreshAll = () => {
    qc.invalidateQueries({ queryKey: ['pre-accept-trips'] });
    qc.invalidateQueries({ queryKey: ['trip', activeTripId] });
    qc.invalidateQueries({ queryKey: ['receiving-serial-seq'] });
    qc.invalidateQueries({ queryKey: ['workflow-batches'] });
    qc.invalidateQueries({ queryKey: ['my-tasks'] });
    qc.invalidateQueries({ queryKey: ['units'] });
  };

  const transition = async (
    action: string,
    extra?: { handedOverToId?: string; receiverIds?: string[]; note?: string },
    okMsg?: string,
  ) => {
    if (!trip) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      await api(`/workflow/trips/${trip.id}/transition`, {
        method: 'POST',
        body: JSON.stringify({ action, ...extra }),
      });
      if (okMsg) setSuccess(okMsg);
      refreshAll();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSeq = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const res = await api<{ nextSerial: string }>('/receiving/serial-sequence', {
        method: 'POST',
        body: JSON.stringify({ nextSerial: nextSerialInput }),
      });
      setEditingSeq(false);
      setSuccess(`Sıradaki başlangıç ERP seri numarası ${res.nextSerial} olarak ayarlandı.`);
      qc.invalidateQueries({ queryKey: ['receiving-serial-seq'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const addToCart = (item: TripDetail['batch']['items'][number], addQty = 1) => {
    setError('');
    const inCart = cart.find((c) => c.batchItemId === item.id)?.qty ?? 0;
    const remaining = item.expectedQty - item.receivedQty - (item.shortageQty ?? 0) - inCart;
    if (remaining <= 0) {
      playBeep(false);
      setError(`${item.variant.product.name} (${item.barcodeCode}) için beklenen tüm adetler zaten sepette/dış kabulde.`);
      return;
    }
    const actualAdd = Math.min(addQty, remaining);
    setCart((prev) => {
      const existing = prev.find((c) => c.batchItemId === item.id);
      if (existing) return prev.map((c) => (c.batchItemId === item.id ? { ...c, qty: c.qty + actualAdd } : c));
      return [
        ...prev,
        {
          batchItemId: item.id,
          productName: item.variant.product.name,
          sku: item.variant.sku,
          barcodeCode: item.barcodeCode,
          qty: actualAdd,
        },
      ];
    });
  };

  const updateCartQty = (batchItemId: string, delta: number) => {
    if (!trip) return;
    const item = trip.batch.items.find((i) => i.id === batchItemId);
    if (!item) return;
    const maxAllowed = item.expectedQty - item.receivedQty - (item.shortageQty ?? 0);
    setCart((prev) =>
      prev
        .map((c) => (c.batchItemId === batchItemId ? { ...c, qty: Math.min(maxAllowed, c.qty + delta) } : c))
        .filter((c) => c.qty > 0),
    );
  };

  const commitPreAccept = async (items: { batchItemId: string; qty: number }[], note?: string) => {
    if (!trip) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const res = await api<PreAcceptRes>(`/workflow/trips/${trip.id}/pre-accept`, {
        method: 'POST',
        body: JSON.stringify({ items, note }),
      });
      setCart([]);
      setLastCreated(res.createdUnits);
      if (mode === 'INSTANT') {
        const time = new Date().toLocaleTimeString('tr-TR');
        setInstantLog((prev) => [...res.createdUnits.map((u) => ({ ...u, time })), ...prev].slice(0, 30));
      }
      setSuccess(`${res.createdCount} adet ürün dış kabul edildi ve 10 haneli ERP seri numarası üretildi.`);
      refreshAll();
      printLabelsDirectly(
        res.createdUnits.map((u) => ({
          unitId: u.id,
          erpSerial: u.erpSerial,
          barcodeCode: u.barcodeCode,
          productName: u.productName,
          altCode: u.altCode ?? undefined,
        })),
      );
    } catch (err) {
      playBeep(false);
      setError((err as Error).message);
    } finally {
      setBusy(false);
      scanInputRef.current?.focus();
    }
  };

  const openUnknownBarcodeDialog = async (code: string) => {
    if (!trip) return;
    setBusy(true);
    try {
      const res = await api<{
        code: string;
        directItemId: string | null;
        catalogMatches: {
          variantId: string;
          productId: string;
          productName: string;
          brandName: string | null;
          sku: string;
          salePrice: number | null;
          listPrice: number | null;
        }[];
        pendingItems: {
          id: string;
          productName: string;
          sku: string;
          barcodeCode: string;
          remainingQty: number;
        }[];
      }>(`/workflow/trips/${trip.id}/lookup-barcode?code=${encodeURIComponent(code)}`);

      if (res.directItemId) {
        const directItem = trip.batch.items.find((i) => i.id === res.directItemId);
        if (directItem) {
          playBeep(true);
          if (mode === 'CART') addToCart(directItem, 1);
          else await commitPreAccept([{ batchItemId: directItem.id, qty: 1 }], `Anlık dış kabul (${code})`);
          return;
        }
      }

      playBeep(false);
      setUnknownScanModal({
        code: res.code,
        catalogMatches: res.catalogMatches,
        pendingItems: res.pendingItems,
        search: '',
        extraNote: '',
        saveAlias: true,
      });
    } catch (err) {
      playBeep(false);
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const runBlindScan = async (code: string, confirmExtra = false) => {
    if (!trip || !code.trim()) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const res = await api<{
        outcome: 'FOUND' | 'NOT_FOUND' | 'EXTRA_CREATED';
        message: string;
        barcode?: string;
        createdUnit?: PreAcceptRes['createdUnits'][number];
      }>(`/workflow/trips/${trip.id}/blind-scan`, {
        method: 'POST',
        body: JSON.stringify({ barcode: code.trim(), confirmExtra }),
      });
      if (res.outcome === 'NOT_FOUND') {
        playBeep(false);
        setBlindFeedback({
          kind: 'NOT_FOUND',
          message: res.message,
          barcode: res.barcode ?? code.trim(),
        });
        refreshAll();
      } else if (res.createdUnit) {
        playBeep(true);
        const u = res.createdUnit as PreAcceptRes['createdUnits'][number] & { imageUrl?: string | null };
        setBlindFeedback({
          kind: res.outcome,
          message: res.message,
          barcode: u.barcodeCode,
          erpSerial: u.erpSerial,
          productName: u.productName,
          imageUrl: u.imageUrl ?? null,
        });
        setInstantLog((prev) => [{ ...u, time: new Date().toLocaleTimeString('tr-TR') }, ...prev].slice(0, 30));
        setSuccess(`${res.message} · ERP Seri: ${u.erpSerial}`);
        refreshAll();
        if (printMode === 'INSTANT') {
          setLastCreated([u]);
          printLabelsDirectly(
            [
              {
                unitId: u.id,
                erpSerial: u.erpSerial,
                barcodeCode: u.barcodeCode,
                productName: u.productName,
                altCode: u.altCode ?? undefined,
              },
            ],
            () => scanInputRef.current?.focus(),
          );
        } else {
          setLastCreated((prev) => [u, ...prev.filter((x) => x.id !== u.id)]);
        }
      }
    } catch (err) {
      playBeep(false);
      setError((err as Error).message);
    } finally {
      setBusy(false);
      scanInputRef.current?.focus();
    }
  };

  const processBarcode = async (code: string) => {
    if (!trip) return;
    const norm = code.trim().toLowerCase();
    const now = Date.now();
    if (norm && lastScanGuardRef.current.code === norm && now - lastScanGuardRef.current.at < 1800) {
      return;
    }
    lastScanGuardRef.current = { code: norm, at: now };
    const trimmed = code.trim();
    const matchedErp =
      trip.units.find((u) => u.erpSerial.trim() === trimmed) ??
      lastCreated.find((u) => u.erpSerial.trim() === trimmed) ??
      instantLog.find((u) => u.erpSerial.trim() === trimmed);
    if (matchedErp) {
      playBeep(false);
      setError(
        `ERP seri etiketi okutuldu (${trimmed} — ${matchedErp.productName}). Dış kabulde ERP etiketi değil, ürünün kutu barkodunu okutun.`,
      );
      return;
    }
    if (isBlindMode) {
      await runBlindScan(code, false);
      return;
    }
    const matched = trip.batch.items.find(
      (i) =>
        i.barcodeCode.toLowerCase() === code.toLowerCase() ||
        i.variant.sku.toLowerCase() === code.toLowerCase() ||
        i.variant.barcodes?.some((b) => b.code.toLowerCase() === code.toLowerCase()),
    );
    if (!matched) {
      await openUnknownBarcodeDialog(code);
      return;
    }
    playBeep(true);
    if (mode === 'CART') addToCart(matched, 1);
    else await commitPreAccept([{ batchItemId: matched.id, qty: 1 }], `Anlık dış kabul (${code})`);
  };

  const handleBindAlternateBarcode = async (batchItemId: string) => {
    if (!trip || !unknownScanModal) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const res = await api<PreAcceptRes & { aliasSaved: boolean }>(
        `/workflow/trips/${trip.id}/bind-alternate-barcode`,
        {
          method: 'POST',
          body: JSON.stringify({
            batchItemId,
            scannedBarcode: unknownScanModal.code,
            saveAlias: unknownScanModal.saveAlias,
            qty: 1,
          }),
        },
      );
      setUnknownScanModal(null);
      setLastCreated(res.createdUnits);
      setSuccess(
        `Alternatif barkod (${unknownScanModal.code}) beklenen ürünle eşleştirildi ve 40/40 listesi içinde ERP seri üretildi.${res.aliasSaved ? ' Sonraki okutmalar otomatik tanınacaktır.' : ''}`,
      );
      refreshAll();
      printLabelsDirectly(
        res.createdUnits.map((u) => ({
          unitId: u.id,
          erpSerial: u.erpSerial,
          barcodeCode: u.barcodeCode,
          productName: u.productName,
          altCode: u.altCode ?? undefined,
        })),
      );
    } catch (err) {
      playBeep(false);
      setError((err as Error).message);
    } finally {
      setBusy(false);
      scanInputRef.current?.focus();
    }
  };

  const handlePreAcceptExtra = async (code: string, note: string, variantId?: string) => {
    if (!trip) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const res = await api<PreAcceptRes>(`/workflow/trips/${trip.id}/pre-accept-extra`, {
        method: 'POST',
        body: JSON.stringify({
          barcode: code,
          qty: 1,
          note: note.trim() || undefined,
          variantId,
        }),
      });
      setUnknownScanModal(null);
      setLastCreated(res.createdUnits);
      setSuccess(`Fazlalık ürün (+1) ERP seri üretilerek işlendi (planlanan alım sayacı bozulmadı).`);
      refreshAll();
      printLabelsDirectly(
        res.createdUnits.map((u) => ({
          unitId: u.id,
          erpSerial: u.erpSerial,
          barcodeCode: u.barcodeCode,
          productName: u.productName,
          altCode: u.altCode ?? undefined,
        })),
      );
    } catch (err) {
      playBeep(false);
      setError((err as Error).message);
    } finally {
      setBusy(false);
      scanInputRef.current?.focus();
    }
  };

  const handleMarkShortage = async (item: TripDetail['batch']['items'][number]) => {
    if (!trip) return;
    const acceptedSubQty = (item.substitutions ?? [])
      .filter((s) => s.decision === 'ACCEPTED')
      .reduce((sum, s) => sum + s.qty, 0);
    const remaining = Math.max(0, item.expectedQty - item.receivedQty - acceptedSubQty - (item.shortageQty ?? 0));
    if (remaining <= 0) return;
    const note = await prompt({
      title: 'Eksik / Alınamadı Bildirimi',
      message: `"${item.variant.product.name}" ürünü için alınamayan (eksik) adet: ${remaining}.\nVarsa açıklama girin (veya varsayılan açıklamayla onaylayın):`,
      defaultValue: 'Tedarikçi deposunda bulunamadı',
      confirmLabel: 'Eksik Olarak İşaretle',
      danger: true,
    });
    if (note === null) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      await api(`/workflow/trips/${trip.id}/items/${item.id}/mark-shortage`, {
        method: 'POST',
        body: JSON.stringify({ shortageQty: remaining, note: note.trim() || undefined }),
      });
      setSuccess(`"${item.variant.product.name}" sistemde alınamadı (Eksik: ${remaining}) olarak işaretlendi.`);
      refreshAll();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const openSubstitutionModal = (item: TripDetail['batch']['items'][number], initialCode = '') => {
    setSubstitutionModal({
      item,
      scanCode: initialCode,
      lookup: null,
      offeredName: '',
      offeredPrice: '',
      qty: 1,
      note: '',
    });
  };

  const handleLookupSubstitution = async (e?: FormEvent) => {
    if (e) e.preventDefault();
    if (!trip || !substitutionModal || !substitutionModal.scanCode.trim()) return;
    setBusy(true);
    setError('');
    try {
      const lookup = await api<NonNullable<typeof substitutionModal>['lookup']>(
        `/workflow/trips/${trip.id}/substitution-lookup?originalItemId=${encodeURIComponent(substitutionModal.item.id)}&code=${encodeURIComponent(substitutionModal.scanCode.trim())}`,
      );
      setSubstitutionModal((prev) =>
        prev && lookup
          ? {
              ...prev,
              lookup,
              offeredName: lookup.candidate.name ?? prev.offeredName,
              offeredPrice: lookup.candidate.price !== null ? String(lookup.candidate.price) : prev.offeredPrice,
            }
          : prev,
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleSubstitutionDecision = async (decision: 'REJECTED' | 'ACCEPTED') => {
    if (!trip || !substitutionModal) return;
    const code = substitutionModal.scanCode.trim();
    if (!code) {
      setError('Lütfen teklif edilen ürünün barkodunu girin.');
      return;
    }
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const res = await api<{
        decision: 'REJECTED' | 'ACCEPTED';
        needsProductCard?: boolean;
        createdUnits?: PreAcceptRes['createdUnits'];
      }>(`/workflow/trips/${trip.id}/items/${substitutionModal.item.id}/substitute`, {
        method: 'POST',
        body: JSON.stringify({
          offeredBarcode: code,
          offeredName: substitutionModal.offeredName.trim() || undefined,
          offeredVariantId: substitutionModal.lookup?.candidate.variantId ?? undefined,
          offeredPrice:
            substitutionModal.offeredPrice.trim() !== '' ? Number(substitutionModal.offeredPrice) : undefined,
          qty: substitutionModal.qty,
          decision,
          note: substitutionModal.note.trim() || undefined,
        }),
      });
      refreshAll();
      if (decision === 'REJECTED') {
        setSuccess(`Teklif edilen ürün (${code}) reddedildi. Tedarikçiden alternatif başka ürün (ör. D) okutabilirsiniz.`);
        setSubstitutionModal((prev) =>
          prev
            ? {
                ...prev,
                scanCode: '',
                lookup: null,
                offeredName: '',
                offeredPrice: '',
                note: '',
              }
            : null,
        );
      } else {
        setSubstitutionModal(null);
        const created = res.createdUnits ?? [];
        setLastCreated(created);
        setSuccess(
          `İkame ürün onaylandı ve ERP seri üretildi.${res.needsProductCard ? ' Ürün kartı katalogda Taslak olarak açıldı (tamamlanacak).' : ''}`,
        );
        if (created.length > 0) {
          printLabelsDirectly(
            created.map((u) => ({
              unitId: u.id,
              erpSerial: u.erpSerial,
              barcodeCode: u.barcodeCode,
              productName: u.productName,
              altCode: u.altCode ?? undefined,
            })),
          );
        }
      }
    } catch (err) {
      playBeep(false);
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleScanSubmit = (e: FormEvent) => {
    e.preventDefault();
    unlockScanAudio();
    if (!canScan || !scanCode.trim()) return;
    const code = scanCode.trim();
    setScanCode('');
    setError('');
    processBarcode(code);
    scanInputRef.current?.focus();
  };

  const scanBufferRef = useRef({ text: '', lastTime: 0 });
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!isActiveTab || !canScan || busy || printLabels || editingSeq || unknownScanModal || substitutionModal) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      const now = Date.now();
      if (now - scanBufferRef.current.lastTime > 120) scanBufferRef.current.text = '';
      scanBufferRef.current.lastTime = now;
      if (e.key === 'Enter') {
        const code = scanBufferRef.current.text.trim();
        scanBufferRef.current.text = '';
        if (code.length >= 3) {
          e.preventDefault();
          processBarcode(code);
        }
      } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        scanBufferRef.current.text += e.key;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const handleReceiveRemaining = async () => {
    if (!trip) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const res = await api<PreAcceptRes>(`/workflow/trips/${trip.id}/pre-accept-remaining`, { method: 'POST' });
      setCart([]);
      setLastCreated(res.createdUnits);
      setSuccess(`${res.createdCount} adet kalan ürün dış kabul edildi ve serileştirildi.`);
      refreshAll();
      printLabelsDirectly(
        res.createdUnits.map((u) => ({
          unitId: u.id,
          erpSerial: u.erpSerial,
          barcodeCode: u.barcodeCode,
          productName: u.productName,
          altCode: u.altCode ?? undefined,
        })),
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="page-header">
        <div>
          <h1>Dış Kabul (Tedarikçi Deposu)</h1>
          <p className="page-subtitle">
            Alım listesindeki ürünleri barkod okuyucu ile okutarak dış kabul edin, 10 haneli ERP seri üretip etiketleyin ve araca yükleyin
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
          {seqQ.data && !editingSeq && me.permissions.includes('receiving.write') && (
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, background: 'var(--surface-subtle)', padding: '6px 10px', borderRadius: 6, border: '1px solid var(--border)' }}>
              <span className="muted" style={{ fontSize: 12 }}>Sıradaki Seri:</span>
              <span className="code-pill">{seqQ.data.nextSerial}</span>
              <button
                type="button"
                className="sm"
                onClick={() => {
                  setNextSerialInput(seqQ.data!.nextSerial);
                  setEditingSeq(true);
                }}
              >
                Başlangıç Ayarla
              </button>
            </div>
          )}
          <button
            type="button"
            className="sm"
            onClick={() => {
              unlockScanAudio();
              void playBeep(true);
            }}
            title="Bilgisayar hoparlöründen barkod okutma onay sesini test et (Windows / Mac)"
          >
            🔊 Ses Testi
          </button>
          <button
            type="button"
            className="sm"
            onClick={() => setShowPrinterModal(true)}
            style={
              directPrinterCfg.enabled && directPrinterCfg.printerName
                ? { background: '#dcfce7', color: '#166534', borderColor: '#86efac', fontWeight: 600 }
                : undefined
            }
            title="USB yazıcıyı (Zjiang POS-9210 / Zebra ZD421) seçerek Google Print ekranı olmadan otomatik basın"
          >
            {directPrinterCfg.enabled && directPrinterCfg.printerName
              ? `🖨️ Direkt USB: ${directPrinterCfg.printerName} (${directPrinterCfg.protocol.toUpperCase()})`
              : '🖨️ USB Yazıcı Ayarla'}
          </button>
          <Link to="/gorevlerim">
            <button>Görevlerim</button>
          </Link>
        </div>
      </div>

      {editingSeq && (
        <form className="card" style={{ display: 'flex', gap: 10, alignItems: 'flex-end', flexWrap: 'wrap' }} onSubmit={handleSaveSeq}>
          <div className="field" style={{ marginBottom: 0, minWidth: 260 }}>
            <label>Yeni Başlangıç ERP Seri Numarası (10 haneli)</label>
            <input
              value={nextSerialInput}
              onChange={(e) => setNextSerialInput(e.target.value)}
              placeholder="Örn. 1000045000"
              pattern="\d{10}"
              required
            />
          </div>
          <button className="primary" disabled={busy}>Kaydet</button>
          <button type="button" onClick={() => setEditingSeq(false)}>Vazgeç</button>
        </form>
      )}

      {/* Sefer Seçici */}
      <div className="card">
        <div className="toolbar" style={{ marginBottom: 0, gap: 12, flexWrap: 'wrap' }}>
          <div className="field" style={{ marginBottom: 0, minWidth: 230, maxWidth: 280 }}>
            <label>Sefer / Parti No ile Filtrele</label>
            <input
              value={tripSearch}
              onChange={(e) => setTripSearch(e.target.value)}
              placeholder="Parti no, tedarikçi veya yer ara…"
            />
          </div>
          <div className="field" style={{ marginBottom: 0, minWidth: 320, flex: 1 }}>
            <label>Dış Kabul Seferi</label>
            <select
              value={activeTripId}
              onChange={(e) => e.target.value && nav(`/on-kabul/${e.target.value}`)}
            >
              <option value="">Sefer seçin…</option>
              {tripsQ.data
                ?.filter((t) => {
                  const q = tripSearch.trim().toLowerCase();
                  if (!q) return true;
                  return (
                    t.referenceNo.toLowerCase().includes(q) ||
                    t.destinationName.toLowerCase().includes(q) ||
                    (t.supplierName ?? '').toLowerCase().includes(q)
                  );
                })
                .map((t) => {
                  const staffText = t.assignees?.length
                    ? t.assignees.map((a) => a.name).join(', ')
                    : t.assignedTo?.name ?? '—';
                  return (
                    <option key={t.id} value={t.id}>
                      {t.referenceNo} · {t.destinationName} ({staffText}) — {t.statusLabel}
                    </option>
                  );
                })}
            </select>
          </div>
          {canScan && !isBlindMode && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
              <button type="button" className={mode === 'CART' ? 'primary' : ''} onClick={() => setMode('CART')}>
                Kabul Sepeti (Biriktir &amp; Bas)
              </button>
              <button type="button" className={mode === 'INSTANT' ? 'primary' : ''} onClick={() => setMode('INSTANT')}>
                Anlık Tekli Kabul
              </button>
            </div>
          )}
        </div>
      </div>

      {error && <div className="error">{error}</div>}
      {success && <div className="success">{success}</div>}

      {tripsQ.isLoading && (
        <div className="skeleton-card">
          <div className="skeleton-line" style={{ width: '35%', marginBottom: 10 }} />
          <div className="skeleton-line" style={{ width: '60%', height: 16 }} />
        </div>
      )}

      {!trip && !tripsQ.isLoading && (
        <div className="empty-state-card">
          <div className="empty-state-icon">🚚</div>
          <div className="empty-state-title">Aktif dış kabul seferi bulunmuyor</div>
          <div className="empty-state-desc">
            Size atanmış bir dış kabul seferi yok veya yukarıdan henüz sefer seçmediniz. Yönetici veya satın alma sorumlusu yeni sefer görevlendirebilir.
          </div>
          {canSeeExpectedList && (
            <Link to="/alim-partileri">
              <button type="button" className="primary">Alım Partilerine Git →</button>
            </Link>
          )}
        </div>
      )}

      {trip && (
        <>
          {/* Sefer Durum & Zaman Damgası Paneli */}
          <div className="card flush" style={{ borderLeft: '4px solid var(--accent)' }}>
            <div className="card-header">
              <div>
                <h2>
                  {trip.destinationName}{' '}
                  <span className={`badge ${trip.status === 'COMPLETED' ? 'ACTIVE' : 'DRAFT'}`} style={{ marginLeft: 8 }}>
                    {trip.statusLabel}
                  </span>
                  {isBlindMode && (
                    <span className="badge neutral" style={{ marginLeft: 6, fontSize: 11 }}>
                      🔒 Liste Gizli Mod
                    </span>
                  )}
                </h2>
                <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>
                  Parti:{' '}
                  {canSeeExpectedList ? (
                    <Link to={`/alim-partileri/${trip.batchId}`}>{trip.batch.referenceNo}</Link>
                  ) : (
                    <strong>{trip.batch.referenceNo}</strong>
                  )}
                  {trip.assignees?.length
                    ? ` · Görevliler: ${trip.assignees.map((a) => a.name).join(', ')}`
                    : trip.assignedTo
                      ? ` · Görevli: ${trip.assignedTo.name}`
                      : ''}
                  {trip.vehiclePlate ? ` · Plaka: ${trip.vehiclePlate}` : ''}
                  {trip.destinationNote ? ` · ${trip.destinationNote}` : ''}
                </div>
                {isBlindMode ? (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                    <span className="badge ACTIVE" style={{ fontSize: 12 }}>
                      Okutulan &amp; Seri Basılan: {trip.counts.preAccepted} adet
                    </span>
                    <span className="badge neutral" style={{ fontSize: 12 }}>
                      Kutu bitince Satın Alma&apos;yı arayarak sayımı teyit edin
                    </span>
                  </div>
                ) : (
                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 6 }}>
                    <span className="badge ACTIVE" style={{ fontSize: 12 }}>
                      Planlanan: {trip.counts.plannedReceived ?? 0} / {trip.counts.plannedExpected ?? 0}
                    </span>
                    {(trip.counts.plannedShortage ?? 0) > 0 && (
                      <span className="badge DRAFT" style={{ fontSize: 12, background: '#fee2e2', color: '#991b1b' }}>
                        Alınamadı (Eksik): {trip.counts.plannedShortage}
                      </span>
                    )}
                    {(trip.counts.substitute ?? 0) > 0 && (
                      <span className="badge DRAFT" style={{ fontSize: 12, background: '#dbeafe', color: '#1e40af' }}>
                        İkame Alınan: {trip.counts.substitute}
                      </span>
                    )}
                    {(trip.counts.extra ?? 0) > 0 && (
                      <span className="badge DRAFT" style={{ fontSize: 12, background: '#fef3c7', color: '#92400e' }}>
                        +{trip.counts.extra} Fazlalık (Ekstra)
                      </span>
                    )}
                  </div>
                )}
              </div>

              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {trip.status === 'ASSIGNED' && (
                  <button className="primary" disabled={busy} onClick={() => transition('ACCEPT', undefined, 'Görev kabul edildi.')}>
                    Görevi Kabul Et
                  </button>
                )}
                {trip.status === 'ACCEPTED' && (
                  <button className="primary" disabled={busy} onClick={() => transition('DEPART', undefined, 'Yola çıkış saati kaydedildi.')}>
                    Tedarikçi Deposuna Yola Çıktım
                  </button>
                )}
                {trip.status === 'EN_ROUTE' && (
                  <button className="primary" disabled={busy} onClick={() => transition('ARRIVE_SUPPLIER', undefined, 'Tedarikçi deposuna varış kaydedildi.')}>
                    Tedarikçi Deposuna Vardım
                  </button>
                )}
                {trip.status === 'AT_SUPPLIER' && (
                  <button className="primary" disabled={busy} onClick={() => transition('START_PRE_ACCEPT', undefined, 'Dış kabul başlatıldı.')}>
                    Dış Kabule Başla
                  </button>
                )}
                {trip.status === 'PRE_ACCEPTING' && (
                  <button
                    className="primary"
                    disabled={busy || trip.counts.preAccepted === 0}
                    onClick={() => transition('FINISH_PRE_ACCEPT', undefined, 'Dış kabul tamamlandı.')}
                  >
                    Dış Kabulü Bitir ({trip.counts.preAccepted} ürün)
                  </button>
                )}
                {trip.status === 'PRE_ACCEPT_DONE' && (
                  isBlindMode && !trip.purchaserApprovedAt ? (
                    <span
                      className="badge DRAFT"
                      style={{ fontSize: 13, padding: '6px 12px', background: '#fef3c7', color: '#92400e', border: '1px solid #f59e0b' }}
                    >
                      ⏳ Satın Alma Onayı Bekleniyor
                    </span>
                  ) : (
                    <button
                      className="primary"
                      disabled={busy}
                      onClick={() => transition('LOAD_AND_LEAVE', undefined, 'Ürünler araca yüklendi, yola çıkıldı.')}
                    >
                      Ürünleri Araca Yükledim, Yola Çıktım
                    </button>
                  )
                )}
              </div>
            </div>

            <div style={{ padding: '14px 20px' }}>
              <div className="meta-grid">
                <div className="meta-item">
                  <label>Görev Kabul / Yola Çıkış</label>
                  <div className="meta-value" style={{ fontSize: 13 }}>
                    {fmt(trip.acceptedAt)} / {fmt(trip.departedAt)}
                  </div>
                </div>
                <div className="meta-item">
                  <label>Tedarikçiye Varış</label>
                  <div className="meta-value" style={{ fontSize: 13 }}>{fmt(trip.arrivedAtSupplierAt)}</div>
                </div>
                <div className="meta-item">
                  <label>Dış Kabul Başlama / Bitiş</label>
                  <div className="meta-value" style={{ fontSize: 13 }}>
                    {fmt(trip.preAcceptStartedAt)} → {fmt(trip.preAcceptCompletedAt)}
                  </div>
                </div>
                <div className="meta-item">
                  <label>Araca Yükleme / Depoya Geliş</label>
                  <div className="meta-value" style={{ fontSize: 13 }}>
                    {fmt(trip.loadedAt)} / {fmt(trip.arrivedAtWarehouseAt)}
                  </div>
                </div>
              </div>

              {trip.status === 'IN_TRANSIT' && (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (receiverIds.length === 0) return;
                    transition(
                      'ARRIVE_WAREHOUSE',
                      { handedOverToId: receiverIds[0], receiverIds, note: handoverNote || undefined },
                      'Tech City deposuna geliş ve depo elemanına teslim kaydedildi.',
                    );
                  }}
                  style={{
                    marginTop: 14,
                    paddingTop: 14,
                    borderTop: '1px solid var(--border)',
                    display: 'flex',
                    gap: 10,
                    alignItems: 'flex-end',
                    flexWrap: 'wrap',
                  }}
                >
                  <div className="field" style={{ marginBottom: 0, minWidth: 260, flex: 1 }}>
                    <label>Tech City Deposunda Teslim Edilecek Depo Elemanı(ları) *</label>
                    <div
                      style={{
                        border: '1px solid var(--border)',
                        borderRadius: 6,
                        padding: '6px 10px',
                        maxHeight: 130,
                        overflowY: 'auto',
                        background: '#fff',
                      }}
                    >
                      {receiversQ.data?.map((u) => {
                        const checked = receiverIds.includes(u.id);
                        return (
                          <label
                            key={u.id}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              gap: 8,
                              fontWeight: 400,
                              fontSize: 13,
                              marginBottom: 4,
                              cursor: 'pointer',
                            }}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={(e) =>
                                setReceiverIds((prev) =>
                                  e.target.checked ? [...prev, u.id] : prev.filter((id) => id !== u.id),
                                )
                              }
                            />
                            <span>
                              {u.fullName} <span className="muted">({u.roles.join(', ')})</span>
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>
                  <div className="field" style={{ marginBottom: 0, minWidth: 200, flex: 1 }}>
                    <label>Teslim Notu (opsiyonel)</label>
                    <input value={handoverNote} onChange={(e) => setHandoverNote(e.target.value)} placeholder="Koli sayısı, hasar notu…" />
                  </div>
                  <button className="primary" disabled={busy || receiverIds.length === 0}>
                    Depoya Ulaştım &amp; Teslim Ettim
                  </button>
                </form>
              )}

              {(trip.handedOverTo || (trip.receivers?.length ?? 0) > 0) && (
                <div className="info-banner" style={{ marginTop: 12, marginBottom: 0 }}>
                  <span>
                    Teslim edilen depo elemanı:{' '}
                    <strong>
                      {trip.receivers?.length
                        ? trip.receivers.map((r) => r.name).join(', ')
                        : trip.handedOverTo?.name ?? '—'}
                    </strong>{' '}
                    ({fmt(trip.handedOverAt)})
                  </span>
                  {!isBlindMode &&
                    (me.permissions.includes('goods_receipt.write') || me.permissions.includes('user.manage')) && (
                      <Link to={`/mal-kabul/${trip.id}`}>
                        <button className="sm">İç Kabul Ekranına Git →</button>
                      </Link>
                    )}
                </div>
              )}
            </div>
          </div>

          {/* Okutma Paneli */}
          {canScan && isBlindMode && (() => {
            const erpSerialSet = new Set(
              [
                ...trip.units.map((u) => u.erpSerial.trim()),
                ...lastCreated.map((u) => u.erpSerial.trim()),
                ...instantLog.map((u) => u.erpSerial.trim()),
              ].filter(Boolean),
            );
            // Kenara ayrılanlar: son 200 bulunamayan okutmayı barkoda göre grupla (ERP seri kodlarını hariç tut)
            const groupedNotFound = Object.values(
              (trip.notFoundScans ?? []).reduce<
                Record<string, { barcode: string; count: number; lastAt: string; productName?: string | null; imageUrl?: string | null }>
              >(
                (acc, ev) => {
                  const code = ev.barcode?.trim();
                  if (!code || erpSerialSet.has(code)) return acc;
                  if (!acc[code]) {
                    acc[code] = {
                      barcode: code,
                      count: 0,
                      lastAt: ev.at,
                      productName: ev.productName ?? null,
                      imageUrl: ev.imageUrl ?? null,
                    };
                  }
                  if (!acc[code].productName && ev.productName) acc[code].productName = ev.productName;
                  if (!acc[code].imageUrl && ev.imageUrl) acc[code].imageUrl = ev.imageUrl;
                  acc[code].count += 1;
                  return acc;
                },
                {},
              ),
            );
            const notFoundQuery = notFoundSearch.trim().toLowerCase();
            const filteredNotFound = notFoundQuery
              ? groupedNotFound.filter(
                  (nf) =>
                    nf.barcode.toLowerCase().includes(notFoundQuery) ||
                    (nf.productName ?? '').toLowerCase().includes(notFoundQuery),
                )
              : groupedNotFound;
            const exactNotFoundHit = notFoundQuery
              ? groupedNotFound.find((nf) => nf.barcode.toLowerCase() === notFoundQuery) ??
                (filteredNotFound.length === 1 ? filteredNotFound[0] : undefined)
              : undefined;
            return (
              <div className="responsive-split-grid">
                <form className="card" style={{ marginBottom: 0 }} onSubmit={handleScanSubmit}>
                  <h2 style={{ marginTop: 0 }}>📦 Barkod Okut (Kör Dış Kabul)</h2>
                  <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
                    Kutudaki ürünlerin barkodunu tek tek okutun. Eşleşen ürünler için <strong>10 haneli ERP seri</strong> üretilir. Bulunamayan ürünleri kenara ayırıp kutu bitince tekrar okutun ve Satın Alma ile görüşün.
                  </p>
                  <div style={{ display: 'flex', gap: 8, marginBottom: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                    <span className="muted" style={{ fontSize: 12, fontWeight: 600 }}>Etiket Modu:</span>
                    <button
                      type="button"
                      className={printMode === 'INSTANT' ? 'sm primary' : 'sm'}
                      onClick={() => setPrintMode('INSTANT')}
                    >
                      🖨️ Anlık Etiket Bas
                    </button>
                    <button
                      type="button"
                      className={printMode === 'ACCUMULATE' ? 'sm primary' : 'sm'}
                      onClick={() => setPrintMode('ACCUMULATE')}
                    >
                      📥 Biriktir &amp; İstenildiğinde Bas
                    </button>
                  </div>
                  <div className="toolbar" style={{ marginBottom: 12 }}>
                    <input
                      ref={scanInputRef}
                      autoFocus
                      disabled={Boolean(printLabels)}
                      placeholder="Ürün barkodunu okutun…"
                      value={scanCode}
                      onChange={(e) => setScanCode(e.target.value)}
                      style={{ flex: 1, fontSize: 16, padding: '10px 12px', fontFamily: 'monospace' }}
                    />
                    <button
                      className="primary"
                      disabled={busy || !scanCode.trim() || Boolean(printLabels)}
                    >
                      Okut
                    </button>
                  </div>

                  {blindFeedback && (
                    <div
                      style={{
                        padding: '12px 14px',
                        borderRadius: 8,
                        border: '1.5px solid',
                        borderColor: blindFeedback.kind === 'NOT_FOUND' ? '#ef4444' : '#16a34a',
                        background: blindFeedback.kind === 'NOT_FOUND' ? '#fef2f2' : '#f0fdf4',
                        color: blindFeedback.kind === 'NOT_FOUND' ? '#991b1b' : '#166534',
                      }}
                    >
                      <div style={{ fontWeight: 700, fontSize: 14.5 }}>
                        {blindFeedback.kind === 'NOT_FOUND'
                          ? `⚠ Ürün Bulunamadı (${blindFeedback.barcode})`
                          : blindFeedback.kind === 'EXTRA_CREATED'
                            ? `➕ +1 Fazlalık Kaydedildi (${blindFeedback.erpSerial})`
                            : `✓ Ürün Bulundu (${blindFeedback.erpSerial})`}
                      </div>
                      <div style={{ fontSize: 13, marginTop: 4 }}>{blindFeedback.message}</div>
                      {blindFeedback.productName && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginTop: 8 }}>
                          {blindFeedback.imageUrl && (
                            <img
                              src={blindFeedback.imageUrl}
                              alt={blindFeedback.productName}
                              onClick={() =>
                                setZoomImageUrl({
                                  url: blindFeedback.imageUrl!,
                                  title: blindFeedback.productName,
                                })
                              }
                              title="Görseli büyütmek için tıklayın"
                              style={{
                                width: 52,
                                height: 52,
                                objectFit: 'contain',
                                borderRadius: 6,
                                border: '1px solid var(--border)',
                                background: '#fff',
                                cursor: 'zoom-in',
                                flexShrink: 0,
                              }}
                            />
                          )}
                          <div style={{ fontSize: 12.5 }}>
                            <strong>{blindFeedback.productName}</strong>
                            {blindFeedback.imageUrl && (
                              <div className="muted" style={{ fontSize: 11 }}>Görseli büyütmek için tıklayın</div>
                            )}
                          </div>
                        </div>
                      )}
                      {blindFeedback.kind === 'NOT_FOUND' && blindFeedback.barcode && (
                        <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="sm"
                            disabled={busy}
                            onClick={() => runBlindScan(blindFeedback.barcode!, false)}
                          >
                            🔄 Tekrar Okut
                          </button>
                          <button
                            type="button"
                            className="sm"
                            style={{ background: '#f59e0b', color: '#fff', borderColor: '#d97706' }}
                            disabled={busy}
                            onClick={() => runBlindScan(blindFeedback.barcode!, true)}
                          >
                            +1 Fazlalık Olarak Kaydet &amp; Seri Bas
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </form>

                <div className="card flush" style={{ marginBottom: 0 }}>
                  <div className="card-header" style={{ flexWrap: 'wrap', gap: 8 }}>
                    <h2>
                      Kenara Ayrılanlar / Bulunamayan Okutmalar ({filteredNotFound.length}
                      {notFoundQuery ? ` / ${groupedNotFound.length}` : ''})
                    </h2>
                  </div>
                  <div style={{ padding: '10px 14px', borderBottom: '1px solid var(--border)', background: 'var(--surface-subtle)' }}>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                      <input
                        className="mono"
                        value={notFoundSearch}
                        onChange={(e) => setNotFoundSearch(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            e.currentTarget.select();
                          }
                        }}
                        placeholder="🔍 Barkod okuyucu ile okutun veya barkod yazın…"
                        style={{ flex: 1, fontSize: 13, padding: '6px 10px' }}
                        aria-label="Bulunamayan okutmalarda ara veya okut"
                      />
                      {notFoundSearch && (
                        <button
                          type="button"
                          className="sm"
                          onClick={() => setNotFoundSearch('')}
                          title="Aramayı temizle"
                        >
                          Temizle ×
                        </button>
                      )}
                    </div>
                    {notFoundQuery && exactNotFoundHit && (
                      <div
                        style={{
                          marginTop: 8,
                          padding: '8px 10px',
                          borderRadius: 6,
                          background: '#eff6ff',
                          border: '1px solid #93c5fd',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          flexWrap: 'wrap',
                          gap: 8,
                          fontSize: 12.5,
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                          {exactNotFoundHit.imageUrl && (
                            <img
                              src={exactNotFoundHit.imageUrl}
                              alt={exactNotFoundHit.productName ?? exactNotFoundHit.barcode}
                              onClick={() =>
                                setZoomImageUrl({
                                  url: exactNotFoundHit.imageUrl!,
                                  title: exactNotFoundHit.productName ?? exactNotFoundHit.barcode,
                                })
                              }
                              style={{
                                width: 38,
                                height: 38,
                                objectFit: 'contain',
                                borderRadius: 6,
                                border: '1px solid #bfdbfe',
                                background: '#fff',
                                cursor: 'zoom-in',
                                flexShrink: 0,
                              }}
                            />
                          )}
                          <div>
                            <strong>Eşleşen Kayıt:</strong>{' '}
                            <span className="code-pill">{exactNotFoundHit.barcode}</span> ·{' '}
                            <span>{exactNotFoundHit.count} deneme</span> ·{' '}
                            <span className="muted">Son: {fmt(exactNotFoundHit.lastAt)}</span>
                            {exactNotFoundHit.productName && (
                              <div style={{ marginTop: 2, fontWeight: 600, color: '#1e3a8a' }}>
                                📦 {exactNotFoundHit.productName}
                              </div>
                            )}
                          </div>
                        </div>
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="sm"
                            disabled={busy}
                            onClick={() => runBlindScan(exactNotFoundHit.barcode, false)}
                          >
                            🔄 Tekrar Okut
                          </button>
                          <button
                            type="button"
                            className="sm"
                            style={{ background: '#f59e0b', color: '#fff', borderColor: '#d97706' }}
                            disabled={busy}
                            onClick={() => runBlindScan(exactNotFoundHit.barcode, true)}
                          >
                            +1 Fazlalık Olarak Kaydet &amp; Seri Bas
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                  {groupedNotFound.length === 0 ? (
                    <div className="muted" style={{ padding: '16px 20px', fontSize: 13 }}>
                      &quot;Ürün bulunamadı&quot; uyarısı veren barkodlar burada toplanır. Kutu bitince tekrar okutabilir veya Satın Alma onayıyla +1 Fazlalık olarak işleyebilirsiniz.
                    </div>
                  ) : filteredNotFound.length === 0 ? (
                    <div className="muted" style={{ padding: '16px 20px', fontSize: 13 }}>
                      Aranan barkod (<span className="code-pill">{notFoundSearch.trim()}</span>) Kenara Ayrılanlar listesinde bulunamadı.
                    </div>
                  ) : (
                    <div style={{ maxHeight: 340, overflowY: 'auto', overflowX: 'auto' }}>
                      <table>
                        <thead>
                          <tr>
                            <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Okutulan Barkod</th>
                            <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Katalogdaki Ürün</th>
                            <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Deneme</th>
                            <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Son Saat</th>
                            <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>İşlem</th>
                          </tr>
                        </thead>
                        <tbody>
                          {filteredNotFound.map((nf) => {
                            const isExact = Boolean(notFoundQuery && nf.barcode.toLowerCase() === notFoundQuery);
                            return (
                              <tr key={nf.barcode} style={isExact ? { background: '#eff6ff' } : undefined}>
                                <td><span className="code-pill">{nf.barcode}</span></td>
                                <td>
                                  {nf.productName || nf.imageUrl ? (
                                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                      {nf.imageUrl && (
                                        <img
                                          src={nf.imageUrl}
                                          alt={nf.productName ?? nf.barcode}
                                          onClick={() =>
                                            setZoomImageUrl({
                                              url: nf.imageUrl!,
                                              title: nf.productName ?? nf.barcode,
                                            })
                                          }
                                          title="Görseli büyütmek için tıklayın"
                                          style={{
                                            width: 34,
                                            height: 34,
                                            objectFit: 'contain',
                                            borderRadius: 6,
                                            border: '1px solid var(--border)',
                                            background: '#fff',
                                            cursor: 'zoom-in',
                                            flexShrink: 0,
                                          }}
                                        />
                                      )}
                                      <span style={{ fontSize: 12.5, fontWeight: 600 }}>{nf.productName ?? '—'}</span>
                                    </div>
                                  ) : (
                                    <span className="muted" style={{ fontSize: 12 }}>—</span>
                                  )}
                                </td>
                                <td>{nf.count}</td>
                                <td className="muted" style={{ fontSize: 12 }}>{fmt(nf.lastAt)}</td>
                                <td>
                                  <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                                    <button
                                      type="button"
                                      className="sm"
                                      disabled={busy}
                                      onClick={() => runBlindScan(nf.barcode, false)}
                                    >
                                      🔄 Tekrar Okut
                                    </button>
                                    <button
                                      type="button"
                                      className="sm"
                                      style={{ background: '#f59e0b', color: '#fff', borderColor: '#d97706' }}
                                      disabled={busy}
                                      onClick={() => runBlindScan(nf.barcode, true)}
                                    >
                                      +1 Fazlalık
                                    </button>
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
              </div>
            );
          })()}

          {canScan && !isBlindMode && (
            <div className="responsive-split-grid">
              <form className="card" style={{ marginBottom: 0 }} onSubmit={handleScanSubmit}>
                <h2 style={{ marginTop: 0 }}>
                  {mode === 'CART' ? 'Barkod Okut (Sepete Ekle)' : 'Barkod Okut (Anlık ERP Seri Üret)'}
                </h2>
                <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
                  {mode === 'CART'
                    ? 'Aynı veya farklı ürünleri barkod okuyucu ile okutun. "Serileri Üret & Etiket Bas" dediğinizde ERP serileri üretilir.'
                    : 'Okutulan her ürün için anında 10 haneli ERP seri numarası üretilir ve etiket yazdırılır.'}
                </p>
                <div className="toolbar" style={{ marginBottom: 0 }}>
                  <input
                    ref={scanInputRef}
                    autoFocus
                    disabled={Boolean(unknownScanModal || substitutionModal || printLabels)}
                    placeholder="Ürün barkodu, mağaza kodu veya SKU okutun…"
                    value={scanCode}
                    onChange={(e) => setScanCode(e.target.value)}
                    style={{ flex: 1, fontSize: 15, padding: '10px 12px' }}
                  />
                  <button
                    className="primary"
                    disabled={busy || !scanCode.trim() || Boolean(unknownScanModal || substitutionModal || printLabels)}
                  >
                    {mode === 'CART' ? 'Sepete Ekle' : 'Seri Üret'}
                  </button>
                </div>
              </form>

              {mode === 'INSTANT' ? (
                <div className="card flush" style={{ marginBottom: 0 }}>
                  <div className="card-header">
                    <h2>Anlık Dış Kabul Logu ({instantLog.length})</h2>
                    {instantLog.length > 0 && (
                      <button type="button" className="sm" onClick={() => setInstantLog([])}>
                        Temizle
                      </button>
                    )}
                  </div>
                  {instantLog.length === 0 ? (
                    <div className="muted" style={{ padding: '16px 20px', fontSize: 13 }}>
                      Barkod okutun veya aşağıdaki tablodan &quot;+1 Anlık Üret&quot; butonuna basın.
                    </div>
                  ) : (
                    <div style={{ maxHeight: 340, overflowY: 'auto', overflowX: 'auto' }}>
                      <table>
                        <thead>
                          <tr>
                            <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Saat</th>
                            <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Ürün</th>
                            <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>ERP Seri</th>
                            <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}></th>
                          </tr>
                        </thead>
                        <tbody>
                          {instantLog.slice(0, 50).map((u) => (
                            <tr key={u.id}>
                              <td className="muted" style={{ fontSize: 12 }}>{u.time}</td>
                              <td style={{ fontSize: 13 }}>
                                {u.productName}
                                {u.altCode && (
                                  <span
                                    className="badge"
                                    style={{ marginLeft: 6, background: '#ede9fe', color: '#5b21b6', fontWeight: 700, fontSize: 10.5 }}
                                  >
                                    🔗 {u.altCode}
                                  </span>
                                )}
                              </td>
                              <td><span className="code-pill">{u.erpSerial}</span></td>
                              <td>
                                <button
                                  type="button"
                                  className="sm"
                                  onClick={() => setPrintLabels([{ unitId: u.id, erpSerial: u.erpSerial, barcodeCode: u.barcodeCode, productName: u.productName, altCode: u.altCode ?? undefined }])}
                                >
                                  Etiket
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              ) : (
                <div className="card flush" style={{ marginBottom: 0 }}>
                  <div className="card-header">
                    <h2>Dış Kabul Sepeti ({totalCartQty} cihaz)</h2>
                    <div style={{ display: 'flex', gap: 8 }}>
                      {cart.length > 0 && (
                        <button type="button" className="sm" onClick={() => setCart([])}>
                          Temizle
                        </button>
                      )}
                      <button
                        type="button"
                        className="sm primary"
                        disabled={busy || totalCartQty === 0}
                        onClick={() =>
                          commitPreAccept(
                            cart.map((c) => ({ batchItemId: c.batchItemId, qty: c.qty })),
                            `Sepet dış kabul (${totalCartQty} cihaz)`,
                          )
                        }
                      >
                        {busy ? 'Üretiliyor…' : `Serileri Üret & Etiket Bas (${totalCartQty})`}
                      </button>
                    </div>
                  </div>
                  {cart.length === 0 ? (
                    <div className="muted" style={{ padding: '16px 20px', fontSize: 13 }}>
                      Sepet boş. Barkod okutun veya aşağıdaki tablodan &quot;+1 Sepete&quot; kullanın.
                    </div>
                  ) : (
                    <div style={{ maxHeight: 340, overflowY: 'auto', overflowX: 'auto' }}>
                      <table>
                        <thead>
                          <tr>
                            <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Ürün</th>
                            <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Barkod</th>
                            <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Adet</th>
                            <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}></th>
                          </tr>
                        </thead>
                        <tbody>
                          {cart.map((c) => (
                            <tr key={c.batchItemId}>
                              <td style={{ fontSize: 13 }}>{c.productName}</td>
                              <td><span className="code-pill">{c.barcodeCode}</span></td>
                              <td>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                  <button type="button" className="sm" onClick={() => updateCartQty(c.batchItemId, -1)}>-</button>
                                  <strong>{c.qty}</strong>
                                  <button type="button" className="sm" onClick={() => updateCartQty(c.batchItemId, 1)}>+</button>
                                </div>
                              </td>
                              <td>
                                <button
                                  type="button"
                                  className="sm danger"
                                  onClick={() => setCart((prev) => prev.filter((x) => x.batchItemId !== c.batchItemId))}
                                >
                                  Sil
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {lastCreated.length > 0 && (
            <div className="card flush">
              <div className="card-header">
                <h2>Son Üretilen ERP Serileri ({lastCreated.length} adet)</h2>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    className="sm primary"
                    onClick={() =>
                      setPrintLabels(
                        lastCreated.map((u) => ({
                          unitId: u.id,
                          erpSerial: u.erpSerial,
                          barcodeCode: u.barcodeCode,
                          productName: u.productName,
                          altCode: u.altCode ?? undefined,
                        })),
                      )
                    }
                  >
                    Etiketleri Yazdır ({lastCreated.length})
                  </button>
                  <button type="button" className="sm" onClick={() => setLastCreated([])}>Gizle</button>
                </div>
              </div>
              <div style={{ maxHeight: 340, overflowY: 'auto', overflowX: 'auto' }}>
                <table>
                  <thead>
                    <tr>
                      <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Ürün</th>
                      <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Barkod</th>
                      <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>10 Haneli ERP Seri No</th>
                      <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Etiket</th>
                    </tr>
                  </thead>
                <tbody>
                  {lastCreated.map((u) => (
                    <tr key={u.id}>
                      <td>
                        {u.productName}
                        {u.altCode && (
                          <span
                            className="badge"
                            style={{ marginLeft: 6, background: '#ede9fe', color: '#5b21b6', fontWeight: 700, fontSize: 10.5 }}
                          >
                            🔗 {u.altCode}
                          </span>
                        )}
                      </td>
                      <td><span className="code-pill">{u.barcodeCode}</span></td>
                      <td><span className="code-pill" style={{ fontWeight: 700, color: 'var(--ok)' }}>{u.erpSerial}</span></td>
                      <td>
                        <button
                          type="button"
                          className="sm"
                          onClick={() => setPrintLabels([{ unitId: u.id, erpSerial: u.erpSerial, barcodeCode: u.barcodeCode, productName: u.productName, altCode: u.altCode ?? undefined }])}
                        >
                          Yazdır
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              </div>
            </div>
          )}

          {/* Parti Kalemleri (Yalnızca Yönetici / Satın Alma görür; Dış Kabulcü kör modda göremez) */}
          {!isBlindMode && (
          <div className="card flush">
            <div className="card-header">
              <div>
                <h2 style={{ margin: 0 }}>
                  Alım Listesi Kalemleri — {trip.batch.referenceNo}{' '}
                  <span className="muted" style={{ fontSize: 13, fontWeight: 500 }}>
                    (Planlanan: {trip.counts.plannedReceived ?? 0} / {trip.counts.plannedExpected ?? 0})
                  </span>
                </h2>
              </div>
              {canScan && trip.batch.items.some((i) => !i.replacesItemId && i.itemKind !== 'EXTRA' && i.expectedQty - i.receivedQty - (i.shortageQty ?? 0) > 0) && (
                <button className="primary" disabled={busy} onClick={handleReceiveRemaining}>
                  Tüm Kalanları Dış Kabul Et
                </button>
              )}
            </div>
            <div style={{ maxHeight: 440, overflowY: 'auto', overflowX: 'auto' }}>
            <table>
              <thead>
                <tr>
                  <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Tür</th>
                  <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Ürün Adı &amp; Kategori</th>
                  <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>SKU</th>
                  <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Barkod</th>
                  <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Beklenen</th>
                  <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Dış Kabul / Eksik</th>
                  <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Kalan</th>
                  <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Durum</th>
                  {canScan && <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>İşlem</th>}
                </tr>
              </thead>
              <tbody>
                {trip.batch.items.map((item) => {
                  const inCart = cart.find((c) => c.batchItemId === item.id)?.qty ?? 0;
                  const shortage = item.shortageQty ?? 0;
                  const acceptedSubQty = (item.substitutions ?? [])
                    .filter((s) => s.decision === 'ACCEPTED')
                    .reduce((sum, s) => sum + s.qty, 0);
                  const effectiveReceived = item.receivedQty + acceptedSubQty;
                  const remaining = Math.max(0, item.expectedQty - effectiveReceived - shortage);
                  const rowKind = item.itemKind ?? (item.replacesItemId ? 'SUBSTITUTE' : 'PLANNED');
                  return (
                    <tr
                      key={item.id}
                      style={
                        rowKind === 'EXTRA'
                          ? { background: '#fffbeb' }
                          : item.replacesItemId
                            ? { background: '#eff6ff' }
                            : shortage > 0
                              ? { background: '#fff7ed' }
                              : undefined
                      }
                    >
                      <td>
                        <span
                          className="badge DRAFT"
                          style={
                            rowKind === 'EXTRA'
                              ? { background: '#fef3c7', color: '#92400e', fontWeight: 700 }
                              : rowKind === 'SUBSTITUTE'
                                ? { background: '#dbeafe', color: '#1e40af', fontWeight: 700 }
                                : { background: '#dcfce7', color: '#166534' }
                          }
                        >
                          {UNIT_RECEIPT_KIND_TR[rowKind] ?? 'Planlanan'}
                        </span>
                        {rowKind === 'PLANNED' && (item.extraUnitCount ?? 0) > 0 && (
                          <div style={{ marginTop: 3 }}>
                            <span
                              className="badge DRAFT"
                              style={{ background: '#fef3c7', color: '#92400e', fontSize: 10.5, fontWeight: 700 }}
                            >
                              +{item.extraUnitCount} Fazlalık (+1)
                            </span>
                          </div>
                        )}
                      </td>
                      <td>
                        <Link to={`/urunler/${item.variant.product.id}`}>{item.variant.product.name}</Link>
                        <CategoryPath categoryPath={item.variant.product.categoryPath} style={{ marginTop: 2 }} />
                        {item.replacesItemId && (
                          <div style={{ fontSize: 11.5, color: '#1d4ed8', marginTop: 2 }}>
                            ↳ İkame Ürün · {item.resolutionNote ?? ''}
                            {item.needsProductCard ? ' · Kart tamamlanmalı' : ''}
                          </div>
                        )}
                        {item.substitutions && item.substitutions.length > 0 && (
                          <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 2 }}>
                            {item.substitutions.map((s) => (
                              <div
                                key={s.id}
                                style={{ fontSize: 11.5, color: s.decision === 'ACCEPTED' ? '#15803d' : '#b45309' }}
                              >
                                {s.decision === 'ACCEPTED' ? '✓ İkame Kabul:' : '✗ Reddedilen Teklif:'} {s.offeredName} (
                                {s.offeredBarcode})
                                {s.priceDiff !== null &&
                                  ` · Fark: ${s.priceDiff >= 0 ? '+' : ''}${s.priceDiff.toLocaleString('tr-TR')} ₺`}
                              </div>
                            ))}
                          </div>
                        )}
                      </td>
                      <td><span className="code-pill">{item.variant.sku}</span></td>
                      <td>
                        <span className="code-pill">{item.barcodeCode}</span>
                        <div className="muted" style={{ fontSize: 11 }}>{BARCODE_TYPE_TR[item.codeType] ?? item.codeType}</div>
                      </td>
                      <td>{item.expectedQty}</td>
                      <td>
                        <strong>{effectiveReceived}</strong>
                        {acceptedSubQty > 0 && (
                          <div style={{ fontSize: 11, color: '#1d4ed8', fontWeight: 600 }}>
                            İkame: {acceptedSubQty}
                          </div>
                        )}
                        {shortage > 0 && (
                          <div style={{ fontSize: 11.5, color: '#b91c1c', fontWeight: 600 }}>
                            Alınamadı: {shortage}
                          </div>
                        )}
                      </td>
                      <td>
                        <strong style={{ color: remaining > 0 ? 'var(--warn)' : 'var(--ok)' }}>{remaining}</strong>
                        {inCart > 0 && <span className="muted" style={{ fontSize: 12 }}> ({inCart} sepette)</span>}
                      </td>
                      <td>
                        <span
                          className={`badge ${
                            item.resolutionStatus === 'SHORTAGE' || item.resolutionStatus === 'SUBSTITUTED'
                              ? 'DRAFT'
                              : remaining === 0
                                ? 'ACTIVE'
                                : 'DRAFT'
                          }`}
                          style={
                            item.resolutionStatus === 'SHORTAGE'
                              ? { background: '#fee2e2', color: '#991b1b' }
                              : item.resolutionStatus === 'SUBSTITUTED'
                                ? { background: '#dbeafe', color: '#1e40af' }
                                : undefined
                          }
                        >
                          {BATCH_ITEM_RESOLUTION_TR[item.resolutionStatus ?? 'OPEN'] ??
                            (remaining === 0 ? 'Tamamlandı' : 'Bekliyor')}
                        </span>
                      </td>
                      {canScan && (
                        <td>
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            {remaining > 0 && (
                              mode === 'INSTANT' ? (
                                <button
                                  type="button"
                                  className="sm primary"
                                  disabled={busy}
                                  onClick={() =>
                                    commitPreAccept([{ batchItemId: item.id, qty: 1 }], `Anlık dış kabul (${item.barcodeCode})`)
                                  }
                                >
                                  +1 Anlık
                                </button>
                              ) : (
                                <>
                                  <button
                                    type="button"
                                    className="sm"
                                    disabled={busy || remaining - inCart <= 0}
                                    onClick={() => addToCart(item, 1)}
                                  >
                                    +1 Sepete
                                  </button>
                                  {remaining - inCart > 1 && (
                                    <button
                                      type="button"
                                      className="sm"
                                      disabled={busy}
                                      onClick={() => addToCart(item, remaining - inCart)}
                                    >
                                      Kalanı ({remaining - inCart})
                                    </button>
                                  )}
                                </>
                              )
                            )}
                            {!item.replacesItemId && remaining > 0 && (
                              <button
                                type="button"
                                className="sm"
                                style={{ borderColor: '#f59e0b', color: '#92400e', background: '#fffbeb' }}
                                disabled={busy}
                                onClick={() => handleMarkShortage(item)}
                                title="Tedarikçide bulunamayan bu ürünü sistemde alınamadı (eksik) olarak işaretle"
                              >
                                Eksik / Yok
                              </button>
                            )}
                            {!item.replacesItemId && (remaining > 0 || shortage > 0) && (
                              <button
                                type="button"
                                className="sm"
                                style={{ borderColor: '#2563eb', color: '#1d4ed8', background: '#eff6ff' }}
                                disabled={busy}
                                onClick={() => openSubstitutionModal(item)}
                                title="Tedarikçinin teklif ettiği muadil ürünü fiyat farkı ile karşılaştırıp kabul veya reddet"
                              >
                                Muadil (B→C/D)
                              </button>
                            )}
                            {remaining === 0 && shortage === 0 && !item.replacesItemId && (
                              <span className="badge ACTIVE">Tamamlandı</span>
                            )}
                          </div>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
            </div>
          </div>
          )}

          {/* Bu Seferde Etiketlenen Cihazlar (Kör modda yalnızca son 3 ürün gösterilir) */}
          {trip.units.length > 0 && (
            <div className="card flush">
              <div className="card-header">
                <h2>{isBlindMode ? 'Son Okutulan 3 Ürün' : `Bu Seferde Dış Kabul Edilen Cihazlar (${trip.counts.preAccepted})`}</h2>
                {!isBlindMode && (
                  <button
                    type="button"
                    className="sm primary"
                    onClick={() =>
                      setPrintLabels(
                        trip.units.map((u) => ({
                          unitId: u.id,
                          erpSerial: u.erpSerial,
                          barcodeCode: u.barcodeCode ?? u.sku,
                          productName: u.productName,
                          altCode: u.altCode ?? undefined,
                        })),
                      )
                    }
                  >
                    Tüm Etiketleri Yazdır ({trip.units.length})
                  </button>
                )}
              </div>
              <div style={{ maxHeight: isBlindMode ? undefined : 440, overflowY: isBlindMode ? undefined : 'auto', overflowX: 'auto' }}>
              <table>
                <thead>
                  <tr>
                    <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>ERP Seri No</th>
                    <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Tür</th>
                    <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Ürün</th>
                    <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Barkod</th>
                    <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Durum</th>
                    <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Dış Kabul Zamanı</th>
                    <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Etiket</th>
                  </tr>
                </thead>
                <tbody>
                  {(isBlindMode ? trip.units.slice(0, 3) : trip.units.slice(0, 250)).map((u) => {
                    const rk =
                      u.receiptKind === 'EXTRA' || u.receiptKind === 'SUBSTITUTE'
                        ? u.receiptKind
                        : /fazlalık|\+1/i.test(u.extraNote ?? '')
                          ? 'EXTRA'
                          : u.receiptKind || 'PLANNED';
                    return (
                    <tr key={u.id}>
                      <td><span className="code-pill">{u.erpSerial}</span></td>
                      <td>
                        <span
                          className="badge DRAFT"
                          style={
                            rk === 'EXTRA'
                              ? { background: '#fef3c7', color: '#92400e', fontWeight: 700 }
                              : rk === 'SUBSTITUTE'
                                ? { background: '#dbeafe', color: '#1e40af', fontWeight: 700 }
                                : { background: '#dcfce7', color: '#166534' }
                          }
                        >
                          {UNIT_RECEIPT_KIND_TR[rk] ?? rk}
                        </span>
                      </td>
                      <td>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                          {(u as { imageUrl?: string | null }).imageUrl && (
                            <img
                              src={(u as { imageUrl?: string | null }).imageUrl!}
                              alt={u.productName}
                              onClick={() =>
                                setZoomImageUrl({
                                  url: (u as { imageUrl?: string | null }).imageUrl!,
                                  title: u.productName,
                                })
                              }
                              title="Görseli büyütmek için tıklayın"
                              style={{
                                width: 38,
                                height: 38,
                                objectFit: 'contain',
                                borderRadius: 6,
                                border: '1px solid var(--border)',
                                background: '#fff',
                                cursor: 'zoom-in',
                                flexShrink: 0,
                              }}
                            />
                          )}
                          <div>
                            {u.productName}
                            {u.altCode && (
                              <span
                                className="badge"
                                style={{ marginLeft: 6, background: '#ede9fe', color: '#5b21b6', fontWeight: 700, fontSize: 10.5 }}
                              >
                                🔗 {u.altCode}
                              </span>
                            )}
                            {u.extraNote && <div className="muted" style={{ fontSize: 11.5 }}>{u.extraNote}</div>}
                          </div>
                        </div>
                      </td>
                      <td><span className="code-pill">{u.barcodeCode ?? u.sku}</span></td>
                      <td>
                        <span
                          className={`badge ${
                            u.status === 'GOODS_RECEIVED' || trip.status === 'HANDED_OVER' || trip.status === 'RECEIVING'
                              ? 'ACTIVE'
                              : 'DRAFT'
                          }`}
                        >
                          {u.status === 'PRE_ACCEPTED' && trip.status === 'HANDED_OVER'
                            ? 'İç Kabulde (Teslim Edildi)'
                            : u.status === 'PRE_ACCEPTED' && trip.status === 'RECEIVING'
                              ? 'İç Kabulde (Okutuluyor)'
                              : UNIT_STATUS_TR[u.status] ?? u.status}
                        </span>
                      </td>
                      <td className="muted" style={{ fontSize: 12.5 }}>{fmt(u.preAcceptedAt)}</td>
                      <td>
                        <button
                          type="button"
                          className="sm"
                          onClick={() =>
                            setPrintLabels([{ unitId: u.id, erpSerial: u.erpSerial, barcodeCode: u.barcodeCode ?? u.sku, productName: u.productName, altCode: u.altCode ?? undefined }])
                          }
                        >
                          Yazdır
                        </button>
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
              </div>
            </div>
          )}
        </>
      )}

      {/* Bilinmeyen Barkod Karar Modalı (Alternatif Barkod vs Fazlalık +1 vs İkame) */}
      {unknownScanModal && (
        <div className="modal-backdrop" onClick={() => setUnknownScanModal(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 680 }}>
            <div className="modal-header">
              <h3 style={{ margin: 0, fontSize: 16 }}>
                Okutulan Barkod Listede Doğrudan Eşleşmedi: <span className="code-pill">{unknownScanModal.code}</span>
              </h3>
              <button
                type="button"
                className="btn-icon"
                style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18 }}
                onClick={() => setUnknownScanModal(null)}
              >
                ✕
              </button>
            </div>

            {unknownScanModal.catalogMatches.length > 0 && (
              <div className="info-banner" style={{ marginTop: 12, fontSize: 12.5 }}>
                <span>
                  <strong>Katalogda Bulundu:</strong> {unknownScanModal.catalogMatches[0].productName} (SKU:{' '}
                  {unknownScanModal.catalogMatches[0].sku})
                </span>
              </div>
            )}

            <div style={{ marginTop: 14, padding: 12, border: '1px solid #bfdbfe', background: '#eff6ff', borderRadius: 6 }}>
              <strong style={{ display: 'block', marginBottom: 6, color: '#1e40af' }}>
                1. Listedeki Bekleyen Bir Ürünün Farklı Barkodu mu? (40/40 içinde sayılır)
              </strong>
              <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12.5, marginBottom: 8, cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={unknownScanModal.saveAlias}
                  onChange={(e) => setUnknownScanModal({ ...unknownScanModal, saveAlias: e.target.checked })}
                />
                Bu barkodu seçilen ürüne alternatif barkod olarak kaydet (sonraki okutmalarda otomatik tanır)
              </label>
              <input
                value={unknownScanModal.search}
                onChange={(e) => setUnknownScanModal({ ...unknownScanModal, search: e.target.value })}
                placeholder="Listedeki bekleyen ürünlerde ara…"
                style={{ width: '100%', marginBottom: 8 }}
              />
              {unknownScanModal.pendingItems.length === 0 ? (
                <div className="muted" style={{ fontSize: 12.5 }}>Listede bekleyen eksik/kalan ürün kalmadı.</div>
              ) : (
                <div style={{ maxHeight: 170, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 6 }}>
                  {unknownScanModal.pendingItems
                    .filter(
                      (p) =>
                        !unknownScanModal.search.trim() ||
                        p.productName.toLowerCase().includes(unknownScanModal.search.toLowerCase()) ||
                        p.barcodeCode.toLowerCase().includes(unknownScanModal.search.toLowerCase()) ||
                        p.sku.toLowerCase().includes(unknownScanModal.search.toLowerCase()),
                    )
                    .map((p) => (
                      <div
                        key={p.id}
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          gap: 8,
                          padding: '6px 10px',
                          background: '#fff',
                          borderRadius: 6,
                          border: '1px solid var(--border)',
                        }}
                      >
                        <div style={{ fontSize: 12.5 }}>
                          <strong>{p.productName}</strong>{' '}
                          <span className="muted">
                            (Liste Barkod: {p.barcodeCode} · Kalan: {p.remainingQty})
                          </span>
                        </div>
                        <button
                          type="button"
                          className="sm primary"
                          disabled={busy}
                          onClick={() => handleBindAlternateBarcode(p.id)}
                        >
                          Bu Ürün Olarak İşle
                        </button>
                      </div>
                    ))}
                </div>
              )}
            </div>

            <div style={{ marginTop: 12, padding: 12, border: '1px solid #fde68a', background: '#fffbeb', borderRadius: 6 }}>
              <strong style={{ display: 'block', marginBottom: 6, color: '#92400e' }}>
                2. Tedarikçinin Ekstra Kattığı Fazlalık Ürün mü? (+1 Ekstra · 40/40 sayacını bozmaz)
              </strong>
              <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                <input
                  value={unknownScanModal.extraNote}
                  onChange={(e) => setUnknownScanModal({ ...unknownScanModal, extraNote: e.target.value })}
                  placeholder="İsteğe bağlı not / ürün adı (boş bırakılabilir)…"
                  style={{ flex: 1, minWidth: 220 }}
                />
                <button
                  type="button"
                  className="sm"
                  style={{ background: '#f59e0b', color: '#fff', borderColor: '#d97706' }}
                  disabled={busy}
                  onClick={() =>
                    handlePreAcceptExtra(
                      unknownScanModal.code,
                      unknownScanModal.extraNote,
                      unknownScanModal.catalogMatches[0]?.variantId,
                    )
                  }
                >
                  Fazlalık (+1) Olarak Al &amp; Etiket Bas
                </button>
              </div>
            </div>

            {unknownScanModal.pendingItems.length > 0 && (
              <div style={{ marginTop: 12, padding: 12, border: '1px solid var(--border)', borderRadius: 6 }}>
                <strong style={{ display: 'block', marginBottom: 6 }}>
                  3. Eksik Bir Ürünün Yerine Muadil / İkame Teklif Edilen Ürün mü?
                </strong>
                <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                  {unknownScanModal.pendingItems.slice(0, 6).map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      className="sm"
                      onClick={() => {
                        const orig = trip?.batch.items.find((x) => x.id === p.id);
                        const scanned = unknownScanModal.code;
                        setUnknownScanModal(null);
                        if (orig) openSubstitutionModal(orig, scanned);
                      }}
                    >
                      {p.productName.slice(0, 32)} yerine Fiyat Karşılaştır →
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Eksik Ürün & Muadil / İkame Fiyat Karşılaştırma Modalı */}
      {substitutionModal && (
        <div className="modal-backdrop" onClick={() => setSubstitutionModal(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 660 }}>
            <div className="modal-header">
              <h3 style={{ margin: 0, fontSize: 16 }}>Eksik Ürün Yerine Muadil / İkame Karşılaştırması</h3>
              <button
                type="button"
                className="btn-icon"
                style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18 }}
                onClick={() => setSubstitutionModal(null)}
              >
                ✕
              </button>
            </div>

            <div style={{ marginTop: 12, padding: 10, background: '#fff7ed', border: '1px solid #fed7aa', borderRadius: 6, fontSize: 13 }}>
              <div>
                <strong>Beklenen (Eksik) Ürün B:</strong> {substitutionModal.item.variant.product.name}{' '}
                <span className="code-pill">{substitutionModal.item.barcodeCode}</span>
              </div>
              {canViewCost && (
                <div className="muted" style={{ marginTop: 2 }}>
                  Referans Birim Fiyat:{' '}
                  <strong>
                    {(
                      substitutionModal.item.expectedUnitPrice ??
                      substitutionModal.item.variant.salePrice ??
                      substitutionModal.item.variant.listPrice
                    ) !== null &&
                    (
                      substitutionModal.item.expectedUnitPrice ??
                      substitutionModal.item.variant.salePrice ??
                      substitutionModal.item.variant.listPrice
                    ) !== undefined
                      ? `${Number(
                          substitutionModal.item.expectedUnitPrice ??
                            substitutionModal.item.variant.salePrice ??
                            substitutionModal.item.variant.listPrice,
                        ).toLocaleString('tr-TR')} ₺`
                      : 'Tanımlı fiyat yok'}
                  </strong>
                </div>
              )}
            </div>

            <form onSubmit={handleLookupSubstitution} style={{ display: 'flex', gap: 8, marginTop: 12 }}>
              <input
                value={substitutionModal.scanCode}
                onChange={(e) => setSubstitutionModal({ ...substitutionModal, scanCode: e.target.value })}
                placeholder="Tedarikçinin teklif ettiği C veya D ürününün barkodunu okutun…"
                style={{ flex: 1 }}
                required
              />
              <button type="submit" className="primary" disabled={busy}>
                {canViewCost ? 'Sorgula & Fiyat Karşılaştır' : 'Ürünü Sorgula'}
              </button>
            </form>

            {substitutionModal.lookup && (
              <div style={{ marginTop: 12, padding: 12, border: '1px solid var(--border)', borderRadius: 6, background: 'var(--surface-subtle)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <strong>
                    {substitutionModal.lookup.candidate.foundInCatalog
                      ? `✓ Katalogda Bulundu: ${substitutionModal.lookup.candidate.name}`
                      : '⚠ Katalogda Kayıtlı Değil (Onaylanırsa Taslak Kart Açılacak)'}
                  </strong>
                </div>
                {canViewCost && (() => {
                  const origP = substitutionModal.lookup.original.price;
                  const candP =
                    substitutionModal.offeredPrice.trim() !== ''
                      ? Number(substitutionModal.offeredPrice)
                      : substitutionModal.lookup.candidate.price;
                  if (origP !== null && candP !== null && !Number.isNaN(candP)) {
                    const diff = candP - origP;
                    return (
                      <div
                        style={{
                          padding: '8px 10px',
                          borderRadius: 6,
                          fontSize: 13,
                          fontWeight: 600,
                          background: diff < 0 ? '#fef2f2' : '#f0fdf4',
                          color: diff < 0 ? '#991b1b' : '#166534',
                          border: `1px solid ${diff < 0 ? '#fecaca' : '#bbf7d0'}`,
                        }}
                      >
                        {diff < 0
                          ? `⚠ Dikkat: Teklif edilen ürün B ürününden ${Math.abs(diff).toLocaleString('tr-TR')} ₺ daha düşük değerli!`
                          : `✓ Teklif edilen ürün B ürününden ${diff.toLocaleString('tr-TR')} ₺ daha yüksek / denk değerli.`}
                      </div>
                    );
                  }
                  return null;
                })()}
              </div>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: canViewCost ? '1fr 130px 90px' : '1fr 90px', gap: 10, marginTop: 12 }}>
              <div className="field" style={{ marginBottom: 0 }}>
                <label>Teklif Edilen Ürün Adı (C / D)</label>
                <input
                  value={substitutionModal.offeredName}
                  onChange={(e) => setSubstitutionModal({ ...substitutionModal, offeredName: e.target.value })}
                  placeholder="Katalogda yoksa ürün adını yazın…"
                />
              </div>
              {canViewCost && (
                <div className="field" style={{ marginBottom: 0 }}>
                  <label>Teklif Fiyatı (₺)</label>
                  <input
                    type="number"
                    step="0.01"
                    min={0}
                    value={substitutionModal.offeredPrice}
                    onChange={(e) => setSubstitutionModal({ ...substitutionModal, offeredPrice: e.target.value })}
                    placeholder="Örn. 1250"
                  />
                </div>
              )}
              <div className="field" style={{ marginBottom: 0 }}>
                <label>Adet</label>
                <input
                  type="number"
                  min={1}
                  max={Math.max(1, substitutionModal.item.expectedQty - substitutionModal.item.receivedQty)}
                  value={substitutionModal.qty}
                  onChange={(e) =>
                    setSubstitutionModal({ ...substitutionModal, qty: Math.max(1, Number(e.target.value) || 1) })
                  }
                />
              </div>
            </div>

            <div className="field" style={{ marginTop: 10 }}>
              <label>Karar Notu</label>
              <input
                value={substitutionModal.note}
                onChange={(e) => setSubstitutionModal({ ...substitutionModal, note: e.target.value })}
                placeholder="Örn. C ürünü B'den ucuz olduğu için reddedildi; yerine D alındı…"
              />
            </div>

            {substitutionModal.item.substitutions && substitutionModal.item.substitutions.length > 0 && (
              <div style={{ marginTop: 10, fontSize: 12 }}>
                <strong>Bu Kalem İçin Önceki Teklifler:</strong>
                {substitutionModal.item.substitutions.map((s) => (
                  <div key={s.id} className="muted">
                    • {s.decision === 'ACCEPTED' ? '✓ Kabul' : '✗ Red'}: {s.offeredName} ({s.offeredBarcode})
                    {canViewCost && s.priceDiff !== null ? ` · Fark: ${s.priceDiff >= 0 ? '+' : ''}${s.priceDiff} ₺` : ''}
                  </div>
                ))}
              </div>
            )}

            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
              <button type="button" onClick={() => setSubstitutionModal(null)}>Kapat</button>
              <div style={{ display: 'flex', gap: 8 }}>
                <button
                  type="button"
                  className="danger"
                  disabled={busy || !substitutionModal.scanCode.trim()}
                  onClick={() => handleSubstitutionDecision('REJECTED')}
                >
                  Teklifi Reddet (C&apos;yi Alma)
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={busy || !substitutionModal.scanCode.trim()}
                  onClick={() => handleSubstitutionDecision('ACCEPTED')}
                >
                  İkameyi Onayla &amp; ERP Seri Üret
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showPrinterModal && <DirectPrinterSettingsModal onClose={() => setShowPrinterModal(false)} />}

      {printLabels && <LabelPrintModal labels={printLabels} onClose={() => setPrintLabels(null)} />}

      {zoomImageUrl && (
        <div
          className="modal-backdrop"
          onClick={() => setZoomImageUrl(null)}
          style={{ zIndex: 10000, cursor: 'zoom-out' }}
        >
          <div
            className="card"
            onClick={(e) => e.stopPropagation()}
            style={{
              maxWidth: '90vw',
              maxHeight: '90vh',
              padding: 16,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 10,
            }}
          >
            {zoomImageUrl.title && (
              <div style={{ fontWeight: 700, fontSize: 14, textAlign: 'center' }}>{zoomImageUrl.title}</div>
            )}
            <img
              src={zoomImageUrl.url}
              alt={zoomImageUrl.title ?? 'Ürün Görseli'}
              style={{ maxWidth: '80vw', maxHeight: '72vh', objectFit: 'contain', borderRadius: 8, background: '#fff' }}
            />
            <button type="button" className="sm" onClick={() => setZoomImageUrl(null)}>
              Kapat
            </button>
          </div>
        </div>
      )}
    </>
  );
}
