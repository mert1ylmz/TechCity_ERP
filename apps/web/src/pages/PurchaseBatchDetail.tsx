import { FormEvent, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiForm, ApiError, tokens } from '../api';
import type { Me } from '../App';
import { AmazonReconciliationPanel } from '../components/AmazonReconciliationPanel';
import { CategoryPath } from '../components/CategoryPath';
import { LabelPrintModal, PrintableLabel } from '../components/LabelPrintModal';
import { useTabItem } from '../context/TabContext';
import { useUiFeedback } from '../context/UiFeedbackContext';
import { BARCODE_TYPE_TR, BATCH_ITEM_RESOLUTION_TR, BATCH_STAGE_TR, DOCUMENT_TYPE_TR, PersonRef, STATUS_TR, TRIP_STATUS_TR, UNIT_RECEIPT_KIND_TR, UNIT_STATUS_TR } from '../types';

interface StaffOption {
  id: string;
  fullName: string;
  roles: string[];
}

interface BatchDetail {
  id: string;
  referenceNo: string;
  supplierName: string | null;
  supplierChannel?: string;
  waybillNo: string | null;
  sourceFile: string | null;
  status: string;
  stage: string;
  canViewCost?: boolean;
  isPurchased?: boolean;
  purchasedAt?: string | null;
  createdAt: string;
  assignedAt: string | null;
  assignmentAcceptedAt: string | null;
  cardWorkStartedAt: string | null;
  cardWorkCompletedAt: string | null;
  purchasedBy: PersonRef | null;
  assignedTo: PersonRef | null;
  assignedBy: PersonRef | null;
  cardWorkStartedBy: PersonRef | null;
  cardWorkCompletedBy: PersonRef | null;
  items: {
    id: string;
    variantId: string;
    barcodeCode: string;
    codeType: string;
    expectedQty: number;
    receivedQty: number;
    goodsReceivedQty: number;
    shortageQty: number;
    resolutionStatus: string;
    resolutionNote: string | null;
    expectedUnitPrice: number | null;
    replacesItemId: string | null;
    itemKind?: 'PLANNED' | 'EXTRA' | 'SUBSTITUTE';
    isManualAdded?: boolean;
    isBarcodeCorrected?: boolean;
    barcodeCorrectedCount?: number;
    barcodeCorrections?: {
      wrongBarcode: string;
      wrongBarcodeType: string | null;
      reason: string | null;
      at: string;
      actorName: string | null;
    }[];
    extraUnitCount?: number;
    needsProductCard: boolean;
    isCancelled?: boolean;
    substitutions: {
      id: string;
      offeredBarcode: string;
      offeredName: string;
      originalPrice: number | null;
      offeredPrice: number | null;
      priceDiff: number | null;
      qty: number;
      decision: 'OFFERED' | 'REJECTED' | 'ACCEPTED';
      note: string | null;
      decidedAt: string;
    }[];
    variant: {
      id: string;
      sku: string;
      listPrice?: number | null;
      salePrice?: number | null;
      product: {
        id: string;
        name: string;
        status: string;
        needsEnrichment: boolean;
        categoryPath?: string[];
      };
    };
  }[];
  summaryCounts?: {
    plannedExpected: number;
    plannedReceived: number;
    plannedShortage: number;
    plannedGoodsReceived: number;
    extraCount: number;
    substituteCount: number;
  };
  extraUnits?: {
    id: string;
    erpSerial: string;
    barcodeCode: string | null;
    extraNote: string | null;
    status: string;
    preAcceptedAt: string | null;
    goodsReceivedAt: string | null;
    productId: string;
    productName: string;
    sku: string;
    productStatus?: string;
    needsEnrichment?: boolean;
    cardAssignedToName?: string | null;
  }[];
  notFoundScans?: {
    id: string;
    at: string;
    tripId: string | null;
    barcode: string;
    reason: string;
    actor: PersonRef | null;
    productId?: string | null;
    productName?: string | null;
    imageUrl?: string | null;
  }[];
  lastScannedPlannedUnit?: {
    id: string;
    erpSerial: string;
    barcodeCode: string | null;
    receiptKind: string;
    preAcceptedAt: string | null;
    preAcceptedBy: PersonRef | null;
    productId: string;
    productName: string;
    imageUrl: string | null;
    sku: string;
    batchItemId: string | null;
    itemExpectedQty: number | null;
    itemReceivedQty: number | null;
  } | null;
  trips: {
    id: string;
    status: string;
    statusLabel: string;
    deliveryMode?: string;
    purchaserApprovedAt?: string | null;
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
    receiverAcceptedAt: string | null;
    goodsReceiveCompletedAt: string | null;
    completionNote: string | null;
    assignedTo: PersonRef | null;
    assignedBy: PersonRef | null;
    handedOverTo: PersonRef | null;
    counts: { preAccepted: number; goodsReceived: number; waitingGoodsReceipt: number; unserializedCount?: number };
  }[];
  documents: {
    id: string;
    type: string;
    title: string;
    originalName: string;
    uploadedAt: string;
    uploadedBy: PersonRef | null;
  }[];
  timeline: {
    id: string;
    at: string;
    eventType: string;
    tripId: string | null;
    note: string | null;
    data: Record<string, unknown> | null;
    actor: PersonRef | null;
    target: PersonRef | null;
  }[];
}

const EVENT_LABELS: Record<string, string> = {
  BATCH_CREATED: 'Satın alma belgesi (Excel) oluşturuldu',
  BATCH_PURCHASER_SET: 'Satın almayı yapan kişi güncellendi',
  BATCH_ASSIGNED: 'Belge ürün kartları için yönlendirildi',
  BATCH_ASSIGNMENT_ACCEPTED: 'Yönlendirilen kişi görevi kabul etti',
  CARD_WORK_STARTED: 'Ürün kartı oluşturma başlatıldı',
  CARD_WORK_COMPLETED: 'Ürün kartı oluşturma tamamlandı',
  TRIP_CREATED: 'Dış kabul seferi görevlendirildi',
  TRIP_ACCEPT: 'Dış kabul görevi kabul edildi',
  TRIP_DEPART: 'Dış kabul için yola çıkıldı',
  TRIP_ARRIVE_SUPPLIER: 'Tedarikçi deposuna varıldı',
  TRIP_START_PRE_ACCEPT: 'Dış kabul okutması başlatıldı',
  PRE_ACCEPT_SCAN: 'Dış kabulde ürünler okutulup ERP seri üretildi',
  TRIP_FINISH_PRE_ACCEPT: 'Dış kabul tamamlandı',
  TRIP_LOAD_AND_LEAVE: 'Ürünler araca yüklendi, Tech City deposuna yola çıkıldı',
  TRIP_ARRIVE_WAREHOUSE: 'Tech City deposuna ulaştı, depo elemanına teslim edildi',
  TRIP_RECEIVER_ACCEPT: 'Depo elemanı teslimatı onayladı',
  GOODS_RECEIPT_STARTED: 'İç kabul (ERP seri okutma) başlatıldı',
  TRIP_FINISH_GOODS_RECEIPT: 'İç kabul tamamlandı (İç Kabul Deposuna alındı)',
  TRIP_CANCEL: 'Dış kabul seferi iptal edildi',
  DOCUMENT_UPLOADED: 'Belge arşive yüklendi',
  BATCH_ITEM_UPDATED: 'Parti kalemi / ürün kartı güncellendi',
  BATCH_ITEM_DELETED: 'Parti kalemi listeden silindi',
  PRE_ACCEPT_EXTRA: 'Manuel olarak eklendi',
  PRE_ACCEPT_ALT_BARCODE: 'Dış kabulde alternatif barkod eşleştirildi',
  TRIP_ITEM_SHORTAGE: 'Dış kabulde ürün eksik / alınamadı bildirildi',
  TRIP_SUBSTITUTION_REJECTED: 'Tedarikçi muadil ürün teklifi reddedildi',
  TRIP_ITEM_SUBSTITUTED: 'Eksik ürün yerine muadil / ikame ürün alındı',
  PRE_ACCEPT_SCAN_NOT_FOUND: 'Dış kabulde tanımsız / eşleşmeyen barkod okutuldu',
  BATCH_WAYBILL_UPDATED: 'İrsaliye bilgisi güncellendi',
  EXTRA_INCLUDED_IN_WAYBILL: 'Manuel olarak eklendi (irsaliyeye dahil)',
  EXTRA_CARD_ASSIGNED: 'Manuel eklenen ürün için yeni kart görevi atandı',
  DIRECT_SERIALS_PREPARED: 'Doğrudan iç kabul için ERP seri numaraları hazırlandı',
};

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

export function PurchaseBatchDetail({ me }: { me: Me }) {
  const { id } = useParams();
  const qc = useQueryClient();

  const [assigneeId, setAssigneeId] = useState('');
  const [assignNote, setAssignNote] = useState('');
  const [purchaserId, setPurchaserId] = useState('');
  const [incompleteProblems, setIncompleteProblems] = useState<string[] | null>(null);

  // Yeni sefer formu
  const [tripOpen, setTripOpen] = useState(false);
  const [tripAssigneeIds, setTripAssigneeIds] = useState<string[]>([]);
  const [destinationName, setDestinationName] = useState('');
  const [destinationNote, setDestinationNote] = useState('');
  const [vehiclePlate, setVehiclePlate] = useState('');
  const [driverName, setDriverName] = useState('');

  // Kart Tamamlama ve Sonraki Adım Modalı
  const [completeModalOpen, setCompleteModalOpen] = useState(false);
  const [nextStepChoice, setNextStepChoice] = useState<'PRE_ACCEPT' | 'DIRECT' | 'LATER'>('PRE_ACCEPT');
  const [modalTripStaffIds, setModalTripStaffIds] = useState<string[]>([]);
  const [modalDestination, setModalDestination] = useState('');
  const [modalPlate, setModalPlate] = useState('');
  const [modalDriver, setModalDriver] = useState('');
  const [modalConfirmIncomplete, setModalConfirmIncomplete] = useState(false);

  // Belge yükleme
  const [docFile, setDocFile] = useState<File | null>(null);
  const [docType, setDocType] = useState('WAYBILL');
  const [docTitle, setDocTitle] = useState('');

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // Parti kalemi düzenleme / kart değiştirme modalı (İç kabul öncesi)
  const [editItemModal, setEditItemModal] = useState<{
    itemId: string;
    currentProductName: string;
    variantId: string;
    barcodeCode: string;
    expectedQty: number;
    expectedUnitPrice: string;
  } | null>(null);
  const [variantSearch, setVariantSearch] = useState('');
  const [variantResults, setVariantResults] = useState<
    { variantId: string; productId: string; productName: string; sku: string; barcode: string }[]
  >([]);

  // Doğrudan İç Kabul + ERP Seri Hazırlama Modalı
  const [directModalOpen, setDirectModalOpen] = useState(false);
  const [directReceiverIds, setDirectReceiverIds] = useState<string[]>([]);
  const [prepareSerialsNow, setPrepareSerialsNow] = useState(true);
  const [directNote, setDirectNote] = useState('');
  const [directPrintLabels, setDirectPrintLabels] = useState<PrintableLabel[] | null>(null);

  // İrsaliye düzenleme modalı
  const [waybillModalOpen, setWaybillModalOpen] = useState(false);
  const [waybillInput, setWaybillInput] = useState('');
  const [waybillNote, setWaybillNote] = useState('');

  // Satın alma dış kabul mutabakat modalları (alternatif barkod, ikame onay, +1 fazlalık çözüm)
  const [altBarcodeModal, setAltBarcodeModal] = useState<{
    itemId: string;
    productName: string;
    barcode: string;
    note: string;
  } | null>(null);
  const [approveSubModal, setApproveSubModal] = useState<{
    itemId: string;
    productName: string;
    offeredBarcode: string;
    offeredName: string;
    offeredPrice: string;
    qty: number;
    note: string;
  } | null>(null);
  const [extraResolveModal, setExtraResolveModal] = useState<{
    unitId: string;
    erpSerial: string;
    barcodeCode: string | null;
    productName: string;
    action: 'INCLUDE_IN_WAYBILL' | 'LINK_AS_ALTERNATE' | 'LINK_AS_SUBSTITUTE' | 'ASSIGN_CARD_WORK';
    targetItemId: string;
    assigneeId: string;
    waybillNo: string;
    costPrice: string;
    note: string;
  } | null>(null);
  const [manualAddModal, setManualAddModal] = useState<{
    barcode: string;
    tripId?: string | null;
    productName?: string | null;
    qty: string;
    costPrice: string;
    note: string;
  } | null>(null);
  const [subFromNotFoundModal, setSubFromNotFoundModal] = useState<{
    barcode: string;
    productName: string | null;
    originalItemId: string;
    qty: string;
    offeredPrice: string;
    note: string;
  } | null>(null);
  const [overageSubModal, setOverageSubModal] = useState<{
    sourceItemId: string;
    sourceName: string;
    sourceBarcode: string;
    overageQty: number;
    targetItemId: string;
    qty: string;
    note: string;
  } | null>(null);

  const canAssign = me.permissions.includes('batch.assign') || me.permissions.includes('user.manage');
  const canEditCatalog = me.permissions.includes('catalog.write');
  const canWriteDocs = me.permissions.includes('document.write');

  const nav = useNavigate();
  const { confirm, prompt } = useUiFeedback();

  const handleDeleteBatch = async () => {
    if (!b) return;
    const ok = await confirm({
      title: '⚠️ Alım Partisini Sil',
      message: `"${b.referenceNo}" numaralı alım partisini tamamen silmek istediğinize emin misiniz?\n\nBu işlem partiye ait kalemleri ve kayıtları silecektir.`,
      confirmLabel: 'Partiyi Sil',
      danger: true,
    });
    if (!ok) return;
    setBusy(true);
    setError('');
    try {
      await api(`/workflow/batches/${id}`, { method: 'DELETE' });
      nav('/alim-partileri');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const q = useQuery({
    queryKey: ['workflow-batch', id],
    queryFn: () => api<BatchDetail>(`/workflow/batches/${id}`),
    enabled: Boolean(id),
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!data) return false;
      const hasLivePreAccept = data.trips.some((t) =>
        ['ASSIGNED', 'ACCEPTED', 'DEPARTED', 'AT_SUPPLIER', 'PRE_ACCEPTING'].includes(t.status),
      );
      return hasLivePreAccept ? 4000 : false;
    },
  });

  const { setTitle } = useTabItem();
  useEffect(() => {
    if (q.data?.referenceNo) {
      setTitle(`Parti · ${q.data.referenceNo}`);
    }
  }, [q.data?.referenceNo, setTitle]);

  const allStaffQ = useQuery({
    queryKey: ['staff-all'],
    queryFn: () => api<StaffOption[]>('/workflow/staff'),
    enabled: canAssign,
  });

  const cardStaffQ = useQuery({
    queryKey: ['staff-catalog'],
    queryFn: () => api<StaffOption[]>('/workflow/staff?permission=catalog.write'),
    enabled: canAssign,
  });

  const preAcceptStaffQ = useQuery({
    queryKey: ['staff-preaccept'],
    queryFn: () => api<StaffOption[]>('/workflow/staff?permission=preaccept.write'),
    enabled: canAssign || Boolean(id),
  });

  const receiversQ = useQuery({
    queryKey: ['staff-goods-receipt'],
    queryFn: () => api<StaffOption[]>('/workflow/staff?permission=goods_receipt.write'),
    enabled: canAssign,
  });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['workflow-batch', id] });
    qc.invalidateQueries({ queryKey: ['workflow-batches'] });
    qc.invalidateQueries({ queryKey: ['my-tasks'] });
  };

  const handleCreateDirectReceipt = async (e: FormEvent) => {
    e.preventDefault();
    if (!id || directReceiverIds.length === 0) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const res = await api<{
        trip: { id: string };
        preparedSerialCount: number;
        createdUnits: {
          id: string;
          erpSerial: string;
          barcodeCode: string | null;
          altCode?: string;
          productName: string;
          variantSku: string;
        }[];
      }>(`/workflow/batches/${id}/direct-receipt`, {
        method: 'POST',
        body: JSON.stringify({
          receiverIds: directReceiverIds,
          prepareSerialsNow,
          note: directNote.trim() || undefined,
        }),
      });
      setDirectModalOpen(false);
      setDirectNote('');
      if (res.createdUnits?.length > 0) {
        setDirectPrintLabels(
          res.createdUnits.map((u) => ({
            unitId: u.id,
            erpSerial: u.erpSerial,
            barcodeCode: u.barcodeCode ?? u.variantSku ?? u.erpSerial,
            productName: u.productName,
            altCode: u.altCode || undefined,
          })),
        );
        setSuccess(
          `✓ Doğrudan İç Kabul başlatıldı ve ${res.preparedSerialCount} adet ERP seri numarası hazırlandı! Etiketleri yazdırabilirsiniz.`,
        );
      } else {
        setSuccess('✓ Doğrudan İç Kabul görevi depo personeline atandı. İç kabulde barkod okutulunca ERP seri üretilecektir.');
      }
      refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateWaybill = async (e: FormEvent) => {
    e.preventDefault();
    if (!id) return;
    await runAction(async () => {
      await api(`/workflow/batches/${id}/waybill`, {
        method: 'PATCH',
        body: JSON.stringify({
          waybillNo: waybillInput.trim() || undefined,
          note: waybillNote.trim() || undefined,
        }),
      });
      setWaybillModalOpen(false);
      setWaybillNote('');
    }, 'İrsaliye bilgisi güncellendi.');
  };

  const handleBindAltBarcode = async (e: FormEvent) => {
    e.preventDefault();
    if (!id || !altBarcodeModal || !altBarcodeModal.barcode.trim()) return;
    await runAction(async () => {
      await api(`/workflow/batches/${id}/items/${altBarcodeModal.itemId}/bind-barcode`, {
        method: 'POST',
        body: JSON.stringify({
          barcode: altBarcodeModal.barcode.trim(),
          note: altBarcodeModal.note.trim() || undefined,
        }),
      });
      setAltBarcodeModal(null);
    }, 'Alternatif barkod kaleme bağlandı; dış kabulde okutulabilir.');
  };

  const handleApproveSubstitution = async (e: FormEvent) => {
    e.preventDefault();
    if (!id || !approveSubModal || !approveSubModal.offeredBarcode.trim()) return;
    await runAction(async () => {
      await api(`/workflow/batches/${id}/items/${approveSubModal.itemId}/approve-substitution`, {
        method: 'POST',
        body: JSON.stringify({
          offeredBarcode: approveSubModal.offeredBarcode.trim(),
          offeredName: approveSubModal.offeredName.trim() || undefined,
          offeredPrice:
            approveSubModal.offeredPrice.trim() !== '' ? Number(approveSubModal.offeredPrice) : undefined,
          qty: approveSubModal.qty,
          note: approveSubModal.note.trim() || undefined,
        }),
      });
      setApproveSubModal(null);
    }, 'İkame ürün satın alma onayı ile tanımlandı; dış kabulcü okutabilir.');
  };

  const handleResolveExtraUnit = async (e: FormEvent) => {
    e.preventDefault();
    if (!id || !extraResolveModal) return;
    await runAction(async () => {
      await api(`/workflow/batches/${id}/extra-units/${extraResolveModal.unitId}/resolve`, {
        method: 'POST',
        body: JSON.stringify({
          action: extraResolveModal.action,
          targetItemId: extraResolveModal.targetItemId || undefined,
          assigneeId: extraResolveModal.assigneeId || undefined,
          waybillNo: extraResolveModal.waybillNo.trim() || undefined,
          costPrice: extraResolveModal.costPrice.trim() !== '' ? Number(extraResolveModal.costPrice) : undefined,
          note: extraResolveModal.note.trim() || undefined,
        }),
      });
      setExtraResolveModal(null);
    }, 'Manuel olarak eklendi.');
  };

  const confirmPurchase = async () => {
    if (!id) return;
    const ok = await confirm({
      title: '✓ Satın Alındı Olarak İşaretle',
      message:
        'Bu belgedeki aktif ürünlerin satın alındığını onaylıyor musunuz? Onay sonrası Dış Kabul Seferi oluşturulabilir hale gelecektir.',
      confirmLabel: 'Evet, Satın Alındı',
    });
    if (!ok) return;

    setBusy(true);
    setError('');
    setSuccess('');
    try {
      await api(`/workflow/batches/${id}/confirm-purchase`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setSuccess('✓ Alım partisi "Satın Alındı" olarak işaretlendi. Artık Dış Kabul Seferi açılabilir.');
      refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const toggleItemCancel = async (itemId: string, isCancelled: boolean) => {
    if (!id) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      await api(`/workflow/batches/${id}/items/${itemId}/cancel`, {
        method: 'POST',
        body: JSON.stringify({ isCancelled }),
      });
      setSuccess(
        isCancelled
          ? 'Ürün kalemi alımdan çıkarıldı (iptal edildi).'
          : 'Ürün kalemi tekrar alıma dahil edildi.',
      );
      refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const runAction = async (fn: () => Promise<unknown>, okMsg: string) => {
    setBusy(true);
    setError('');
    setSuccess('');
    setIncompleteProblems(null);
    try {
      await fn();
      setSuccess(okMsg);
      refresh();
    } catch (err) {
      if (err instanceof ApiError && err.problems?.length) {
        setIncompleteProblems(err.problems);
      }
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleAssign = (e: FormEvent) => {
    e.preventDefault();
    if (!assigneeId) return;
    runAction(
      () =>
        api(`/workflow/batches/${id}/assign`, {
          method: 'POST',
          body: JSON.stringify({ assigneeId, note: assignNote || undefined }),
        }),
      'Satın alma belgesi yönlendirildi.',
    );
    setAssignNote('');
  };

  const handleSetPurchaser = (e: FormEvent) => {
    e.preventDefault();
    if (!purchaserId) return;
    runAction(
      () =>
        api(`/workflow/batches/${id}/purchaser`, {
          method: 'PUT',
          body: JSON.stringify({ purchasedById: purchaserId }),
        }),
      'Satın almayı yapan kişi güncellendi.',
    );
  };

  const handleCreateTrip = (e: FormEvent) => {
    e.preventDefault();
    if (tripAssigneeIds.length === 0 || !destinationName.trim()) return;
    runAction(
      async () => {
        await api(`/workflow/batches/${id}/trips`, {
          method: 'POST',
          body: JSON.stringify({
            assigneeId: tripAssigneeIds[0],
            assigneeIds: tripAssigneeIds,
            destinationName,
            destinationNote: destinationNote || undefined,
            vehiclePlate: vehiclePlate || undefined,
            driverName: driverName || undefined,
          }),
        });
        setTripOpen(false);
        setTripAssigneeIds([]);
        setDestinationName('');
        setDestinationNote('');
        setVehiclePlate('');
        setDriverName('');
      },
      'Dış kabul seferi görevlendirildi.',
    );
  };

  const handleCompleteWithNextStep = async (e: FormEvent) => {
    e.preventDefault();
    const body: Record<string, unknown> = {
      confirmIncomplete: modalConfirmIncomplete,
    };
    if (nextStepChoice === 'PRE_ACCEPT') {
      if (modalTripStaffIds.length === 0) {
        setError('Lütfen dış kabule gidecek en az bir personel seçin.');
        return;
      }
      body.tripAssigneeId = modalTripStaffIds[0];
      body.tripAssigneeIds = modalTripStaffIds;
      body.destinationName = modalDestination || q.data?.supplierName || 'Tedarikçi Deposu';
      body.vehiclePlate = modalPlate || undefined;
      body.driverName = modalDriver || undefined;
      body.deliveryMode = 'SUPPLIER_PICKUP';
    } else if (nextStepChoice === 'DIRECT') {
      if (modalTripStaffIds.length === 0) {
        setError('Lütfen iç kabulü yapacak en az bir depo personeli seçin.');
        return;
      }
      body.tripAssigneeId = modalTripStaffIds[0];
      body.tripAssigneeIds = modalTripStaffIds;
      body.destinationName = 'Tech City İç Kabul Deposu (Kapıda Teslim)';
      body.deliveryMode = 'DIRECT_WAREHOUSE';
    }

    setCompleteModalOpen(false);
    runAction(
      () =>
        api(`/workflow/batches/${id}/card-work/complete`, {
          method: 'POST',
          body: JSON.stringify(body),
        }),
      nextStepChoice === 'PRE_ACCEPT'
        ? 'Kart hazırlığı tamamlandı ve Dış Kabul Seferi görevliye yönlendirildi!'
        : nextStepChoice === 'DIRECT'
        ? 'Kart hazırlığı tamamlandı ve Doğrudan İç Kabul süreci başlatıldı!'
        : 'Ürün kartı hazırlığı tamamlandı.',
    );
  };

  const handleDocUpload = (e: FormEvent) => {
    e.preventDefault();
    if (!docFile || !id) return;
    runAction(
      async () => {
        const fd = new FormData();
        fd.append('file', docFile);
        fd.append('type', docType);
        if (docTitle.trim()) fd.append('title', docTitle.trim());
        fd.append('batchId', id);
        await apiForm('/documents', fd);
        setDocFile(null);
        setDocTitle('');
      },
      'Belge arşive yüklendi ve bu alım partisine bağlandı.',
    );
  };

  const downloadDoc = async (docId: string, name: string) => {
    const res = await fetch(`/api/documents/${docId}/download`, {
      headers: tokens.access ? { Authorization: `Bearer ${tokens.access}` } : {},
    });
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (q.isLoading) return <div className="muted">Yükleniyor…</div>;
  if (!q.data) return <div className="error">Alım partisi bulunamadı.</div>;

  const b = q.data;
  const canViewCost = Boolean(b.canViewCost) && (me.permissions.includes('finance.view_cost') || me.permissions.includes('user.manage'));
  const isAssignee = b.assignedTo?.id === me.id || me.permissions.includes('user.manage');
  const canGoodsReceive = me.permissions.includes('goods_receipt.write') || me.permissions.includes('user.manage');
  const stageOrder = [
    'IMPORTED',
    'ASSIGNED',
    'CARD_WORK',
    'CARDS_DONE',
    'PRE_ACCEPT',
    'IN_TRANSIT',
    'GOODS_RECEIVING',
    'GOODS_RECEIVED',
  ];
  const sIdx = stageOrder.indexOf(b.stage);

  const isDirectWarehouse = b.trips.some((t) => t.deliveryMode === 'DIRECT_WAREHOUSE');
  const steps = isDirectWarehouse
    ? [
        { label: '1. Satın Alma Siparişi', sub: b.purchasedBy?.name ?? '—', done: true, active: sIdx === 0 },
        {
          label: '2. Ürün Kartları',
          sub: b.cardWorkCompletedAt ? 'Tamamlandı' : 'Hazır',
          done: sIdx >= 3,
          active: sIdx === 2,
        },
        {
          label: '3. Doğrudan İç Kabul',
          sub: sIdx === 7 ? 'Tamamlandı' : 'Depo Teslimi / Seri',
          done: sIdx === 7,
          active: sIdx >= 3 && sIdx < 7,
        },
        { label: '4. İç Kabul Tamamlandı', sub: sIdx === 7 ? 'Depoda' : 'Bekliyor', done: sIdx === 7, active: false },
      ]
    : [
        { label: '1. Satın Alma Siparişi', sub: b.purchasedBy?.name ?? '—', done: true, active: sIdx === 0 },
        {
          label: '2. Ürün Kartları',
          sub: b.cardWorkCompletedAt ? 'Tamamlandı' : 'Hazır',
          done: sIdx >= 3,
          active: sIdx === 2,
        },
        { label: '3. Dış Kabul (Kör Mod)', sub: `${b.trips.length} sefer`, done: sIdx >= 5, active: sIdx === 3 || sIdx === 4 },
        { label: '4. Yolda', sub: sIdx >= 5 ? 'Araçta / Depoya ulaştı' : 'Bekliyor', done: sIdx >= 6, active: sIdx === 5 },
        { label: '5. İç Kabul', sub: sIdx === 7 ? 'Depoda' : 'Bekliyor', done: sIdx === 7, active: sIdx === 6 },
      ];

  const extraBatchItems = b.items.filter((i) => !i.replacesItemId && i.itemKind === 'EXTRA');
  const substituteBatchItems = b.items.filter((i) => Boolean(i.replacesItemId) || i.itemKind === 'SUBSTITUTE');
  const plannedItems = b.items.filter((i) => !i.replacesItemId && i.itemKind !== 'EXTRA');
  const totalExpected = b.summaryCounts?.plannedExpected ?? plannedItems.reduce((s, i) => s + i.expectedQty, 0);
  const totalPre = b.summaryCounts?.plannedReceived ?? plannedItems.reduce((s, i) => s + i.receivedQty, 0);
  const totalGoods = b.summaryCounts?.plannedGoodsReceived ?? plannedItems.reduce((s, i) => s + i.goodsReceivedQty, 0);
  const totalShortage = b.summaryCounts?.plannedShortage ?? plannedItems.reduce((s, i) => s + (i.shortageQty ?? 0), 0);
  const extraCount = b.summaryCounts?.extraCount ?? (b.extraUnits?.length ?? 0);
  const subCount = b.summaryCounts?.substituteCount ?? 0;
  const totalBatchCost = canViewCost
    ? plannedItems.reduce((sum, i) => sum + Number(i.expectedUnitPrice ?? 0) * i.expectedQty, 0)
    : 0;
  const hasLivePreAccept = b.trips.some((t) =>
    ['ASSIGNED', 'ACCEPTED', 'DEPARTED', 'AT_SUPPLIER', 'PRE_ACCEPTING'].includes(t.status),
  );
  const unscannedItems = plannedItems
    .map((item) => {
      const acceptedSubQty = (item.substitutions ?? [])
        .filter((s) => s.decision === 'ACCEPTED')
        .reduce((sum, s) => sum + s.qty, 0);
      const remaining = Math.max(0, item.expectedQty - item.receivedQty - acceptedSubQty - item.shortageQty);
      return { ...item, remaining, acceptedSubQty };
    })
    .filter((i) => !i.isCancelled && i.remaining > 0);

  const searchCatalogVariants = async (queryText: string) => {
    setVariantSearch(queryText);
    if (queryText.trim().length < 2) {
      setVariantResults([]);
      return;
    }
    try {
      const res = await api<{
        items: {
          id: string;
          name: string;
          variants: { id: string; sku: string; barcodes: { code: string }[] }[];
        }[];
      }>(`/catalog/products?search=${encodeURIComponent(queryText.trim())}`);
      const flat = res.items.flatMap((p) =>
        p.variants.map((v) => ({
          variantId: v.id,
          productId: p.id,
          productName: p.name,
          sku: v.sku,
          barcode: v.barcodes[0]?.code ?? '',
        })),
      );
      setVariantResults(flat.slice(0, 12));
    } catch {
      setVariantResults([]);
    }
  };

  const handleSaveBatchItem = async (e: FormEvent) => {
    e.preventDefault();
    if (!editItemModal || !id) return;
    await runAction(
      () =>
        api(`/workflow/batches/${id}/items/${editItemModal.itemId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            variantId: editItemModal.variantId,
            barcodeCode: editItemModal.barcodeCode,
            expectedQty: editItemModal.expectedQty,
            ...(editItemModal.expectedUnitPrice.trim() !== ''
              ? { expectedUnitPrice: Number(editItemModal.expectedUnitPrice) }
              : {}),
          }),
        }),
      'Parti kalemi ve bağlı dış kabul kayıtları güncellendi.',
    );
    setEditItemModal(null);
  };

  const handleDeleteBatchItem = async (itemId: string, name: string, expectedQty?: number, receivedQty?: number) => {
    if (!id) return;
    if (expectedQty !== undefined && receivedQty !== undefined && receivedQty <= expectedQty) {
      return;
    }
    const ok = await confirm({
      title: 'Fazla Adeti Sil',
      message: `"${name}" kaleminde beklenenden fazla gelen adetten 1 adet silmek istediğinize emin misiniz?`,
      confirmLabel: '1 Adet Sil',
      danger: true,
    });
    if (!ok) return;
    await runAction(
      () =>
        api(`/workflow/batches/${id}/items/${itemId}`, {
          method: 'PATCH',
          body: JSON.stringify({ expectedQty: Math.max(0, (receivedQty ?? 1) - 1) }),
        }),
      'Fazla gelen ürün adeti 1 azaltıldı.',
    );
  };

  return (
    <>
      <div className="breadcrumb">
        <Link to="/alim-partileri">Alım Partileri</Link> / {b.referenceNo}
      </div>

      <div className="page-header">
        <div>
          <h1 style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            {b.referenceNo}
            <span className={`badge ${b.stage === 'GOODS_RECEIVED' ? 'ACTIVE' : 'DRAFT'}`}>
              {BATCH_STAGE_TR[b.stage] ?? b.stage}
            </span>
          </h1>
          <p className="page-subtitle">
            {b.supplierName ?? 'Tedarikçi belirtilmemiş'}
            {b.waybillNo ? ` · İrsaliye: ${b.waybillNo}` : ''}
            {b.sourceFile ? ` · Dosya: ${b.sourceFile}` : ''}
            {` · Planlanan: ${totalPre}/${totalExpected} dış kabul · ${totalGoods}/${totalExpected} iç kabul`}
            {totalShortage > 0 ? ` · ${totalShortage} alınamadı (eksik)` : ''}
            {subCount > 0 ? ` · ${subCount} ikame` : ''}
            {extraCount > 0 ? ` · ${extraCount} manuel olarak eklendi` : ''}
            {canViewCost && totalBatchCost > 0
              ? ` · Toplam Maliyet: ${totalBatchCost.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₺`
              : ''}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {canGoodsReceive && b.status !== 'CANCELLED' && b.supplierChannel === 'AMAZON' && (
            <button
              type="button"
              className="primary"
              disabled={busy}
              style={{ background: '#0f766e', borderColor: '#0f766e', fontWeight: 700 }}
              onClick={async () => {
                setBusy(true);
                setError('');
                try {
                  const res = await api<{ tripId: string }>(`/workflow/batches/${b.id}/start-partial-receipt`, {
                    method: 'POST',
                  });
                  nav(`/mal-kabul/${res.tripId}`);
                } catch (err) {
                  setError((err as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
              title="Gelen palet/kolilerin bir kısmını İç Kabul ekranında Package ID + LPN + EAN ile okutmaya başla"
            >
              📦 Bu Siparişin Bir Parçasını Okut
            </button>
          )}
          <button type="button" onClick={refresh} disabled={busy} title="Dış kabul durumunu anlık yeniler">
            🔄 Canlı Yenile{hasLivePreAccept ? ' (Aktif)' : ''}
          </button>
          {canAssign && (
            <button
              type="button"
              onClick={() => {
                setWaybillInput(b.waybillNo ?? '');
                setWaybillNote('');
                setWaybillModalOpen(true);
              }}
              disabled={busy}
            >
              🧾 İrsaliye Düzenle
            </button>
          )}
          {canAssign && (
            <button
              type="button"
              onClick={handleDeleteBatch}
              disabled={busy}
              style={{ color: '#dc2626', borderColor: '#fca5a5' }}
              title="Alım partisini tamamen siler"
            >
              🗑️ Alım Partisini Sil
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="error">
          <div>{error}</div>
          {incompleteProblems && (
            <>
              <ul>
                {incompleteProblems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
              <div style={{ marginTop: 10 }}>
                <button
                  className="sm primary"
                  disabled={busy}
                  onClick={() =>
                    runAction(
                      () =>
                        api(`/workflow/batches/${id}/card-work/complete`, {
                          method: 'POST',
                          body: JSON.stringify({ confirmIncomplete: true }),
                        }),
                      'Ürün kartı hazırlığı (taslaklar dahil) tamamlandı olarak işaretlendi.',
                    )
                  }
                >
                  Taslak Kartlarla Yine de Tamamla
                </button>
              </div>
            </>
          )}
        </div>
      )}
      {success && <div className="success">{success}</div>}

      {/* Amazon Hızlı Özet & Başlat Kartı */}
      {b.supplierChannel === 'AMAZON' && b.status !== 'CANCELLED' && (
        <div
          style={{
            background: '#f0fdfa',
            border: '2px solid #0d9488',
            borderRadius: 10,
            padding: '14px 18px',
            marginBottom: 16,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 12,
          }}
        >
          <div>
            <strong style={{ fontSize: 15, color: '#134e4a' }}>
              📦 Amazon Kısmi Teslimat Durumu
            </strong>
            <div style={{ fontSize: 13.5, color: '#115e59', marginTop: 4 }}>
              Beklenen: <strong>{totalExpected.toLocaleString('tr-TR')}</strong> · Teslim Alınan:{' '}
              <strong style={{ color: '#059669' }}>{totalGoods.toLocaleString('tr-TR')}</strong> · Kalan:{' '}
              <strong style={{ color: '#2563eb' }}>{Math.max(0, totalExpected - totalGoods).toLocaleString('tr-TR')}</strong>
            </div>
          </div>
          {canGoodsReceive && (
            <button
              type="button"
              className="primary"
              disabled={busy}
              style={{ background: '#0f766e', borderColor: '#0f766e', fontWeight: 700 }}
              onClick={async () => {
                setBusy(true);
                setError('');
                try {
                  const res = await api<{ tripId: string }>(`/workflow/batches/${b.id}/start-partial-receipt`, {
                    method: 'POST',
                  });
                  nav(`/mal-kabul/${res.tripId}`);
                } catch (err) {
                  setError((err as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              📦 Koli Okutmaya Başla
            </button>
          )}
        </div>
      )}

      {/* Adım Çubuğu */}
      <div className="stepper">
        {steps.map((st) => (
          <div key={st.label} className={`step-item ${st.active ? 'active' : st.done ? 'done' : ''}`}>
            <div className="step-num">{st.done && !st.active ? '✓ Tamam' : st.active ? 'Şu an' : 'Sırada'}</div>
            <div className="step-title">{st.label}</div>
            <div className="step-sub">{st.sub}</div>
          </div>
        ))}
      </div>

      {/* Satın Alma & Ürün Kartı Hazırlığı */}
      <div className="card flush">
        <div className="card-header">
          <h2>Satın Alma Belgesi &amp; Ürün Kartı Süreci</h2>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {isAssignee && b.stage === 'ASSIGNED' && !b.assignmentAcceptedAt && (
              <button
                disabled={busy}
                onClick={() =>
                  runAction(
                    () => api(`/workflow/batches/${id}/accept-assignment`, { method: 'POST' }),
                    'Görev kabul edildi.',
                  )
                }
              >
                Görevi Kabul Et
              </button>
            )}
            {isAssignee && b.stage === 'ASSIGNED' && (
              <button
                className="primary"
                disabled={busy}
                onClick={() =>
                  runAction(
                    () => api(`/workflow/batches/${id}/card-work/start`, { method: 'POST' }),
                    'Ürün kartı hazırlığı başlatıldı.',
                  )
                }
              >
                Kart Hazırlığını Başlat
              </button>
            )}
            {isAssignee && b.stage === 'CARD_WORK' && (
              <button
                className="primary"
                disabled={busy}
                onClick={() => {
                  setModalDestination(b.supplierName ? `${b.supplierName} Deposu` : '');
                  setCompleteModalOpen(true);
                }}
              >
                Kartları Tamamladım &amp; Sonraki Adım
              </button>
            )}
          </div>
        </div>
        <div style={{ padding: '16px 20px' }}>
          <div className="meta-grid" style={{ marginBottom: canAssign ? 16 : 0 }}>
            <div className="meta-item">
              <label>Satın Almayı Yapan</label>
              <div className="meta-value">{b.purchasedBy?.name ?? '—'}</div>
              <div className="muted" style={{ fontSize: 12 }}>{fmt(b.createdAt)}</div>
            </div>
            <div className="meta-item">
              <label>{b.assignedTo ? 'Belgenin Yönlendirildiği Kişi' : 'Tedarikçi & İrsaliye'}</label>
              <div className="meta-value">
                {b.assignedTo ? b.assignedTo.name : b.supplierName ?? 'Tedarikçi belirtilmemiş'}
              </div>
              <div className="muted" style={{ fontSize: 12 }}>
                {b.assignedTo
                  ? `${b.assignedAt ? `Yönlendirme: ${fmt(b.assignedAt)}` : ''}${b.assignmentAcceptedAt ? ` · Kabul: ${fmt(b.assignmentAcceptedAt)}` : ''}`
                  : b.waybillNo
                    ? `İrsaliye: ${b.waybillNo}`
                    : 'İrsaliye no girilmedi'}
              </div>
            </div>
            <div className="meta-item">
              <label>Kart Oluşturma Başlangıcı</label>
              <div className="meta-value">{fmt(b.cardWorkStartedAt)}</div>
              <div className="muted" style={{ fontSize: 12 }}>{b.cardWorkStartedBy?.name ?? ''}</div>
            </div>
            <div className="meta-item">
              <label>Kart Oluşturma Bitişi</label>
              <div className="meta-value">{fmt(b.cardWorkCompletedAt)}</div>
              <div className="muted" style={{ fontSize: 12 }}>{b.cardWorkCompletedBy?.name ?? ''}</div>
            </div>
          </div>

          {canAssign && (
            <div
              style={{
                paddingTop: 14,
                borderTop: '1px solid var(--border)',
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))',
                gap: 16,
              }}
            >
              {!b.cardWorkCompletedAt && (
                <form onSubmit={handleAssign} style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                  <div className="field" style={{ marginBottom: 0, flex: 1, minWidth: 180 }}>
                    <label>{b.assignedTo ? 'Başka Kişiye Yönlendir' : 'Belgeyi Yönlendir (Kart Oluşturacak Kişi)'}</label>
                    <select value={assigneeId} onChange={(e) => setAssigneeId(e.target.value)} required>
                      <option value="">Personel seçin…</option>
                      {cardStaffQ.data?.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.fullName} ({u.roles.join(', ')})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field" style={{ marginBottom: 0, minWidth: 140 }}>
                    <label>Not (opsiyonel)</label>
                    <input value={assignNote} onChange={(e) => setAssignNote(e.target.value)} placeholder="Öncelikli…" />
                  </div>
                  <button className="primary" disabled={busy || !assigneeId}>
                    Yönlendir
                  </button>
                </form>
              )}

              <form onSubmit={handleSetPurchaser} style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                <div className="field" style={{ marginBottom: 0, flex: 1, minWidth: 180 }}>
                  <label>Satın Almayı Yapan Kişi (Değiştir)</label>
                  <select value={purchaserId} onChange={(e) => setPurchaserId(e.target.value)} required>
                    <option value="">Personel seçin…</option>
                    {allStaffQ.data?.map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.fullName}
                      </option>
                    ))}
                  </select>
                </div>
                <button disabled={busy || !purchaserId}>Güncelle</button>
              </form>
            </div>
          )}
        </div>
      </div>

      {/* Satın Alma Onay Banner'ı */}
      {!b.isPurchased && b.status !== 'CANCELLED' && (
        <div
          style={{
            background: '#eff6ff',
            border: '2px solid #93c5fd',
            padding: '14px 18px',
            borderRadius: 8,
            marginBottom: 16,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <strong style={{ color: '#1e3a8a', fontSize: 14.5 }}>
                ⏳ Satın Alma Bekliyor (Taslak / Katalog Hazırlık Aşaması)
              </strong>
              <div style={{ color: '#1e40af', fontSize: 12.5, marginTop: 3 }}>
                Bu belgedeki ürünler henüz satın alındı olarak işaretlenmedi. Katalog personeli kartları hazırlayabilir, ancak{' '}
                <strong>Dış Kabul</strong> süreci başlatılamaz. Alım kesinleştiğinde aşağıdaki butona basın; alınmayacak kalemleri tablodan çıkarabilirsiniz.
              </div>
            </div>
            {canAssign && (
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={confirmPurchase}
                style={{ backgroundColor: '#16a34a', borderColor: '#16a34a', fontWeight: 600 }}
              >
                ✓ Satın Alındı Olarak İşaretle (Dış Kabule Aç)
              </button>
            )}
          </div>
        </div>
      )}

      {/* Dış Kabul & Teslimat Bilgilendirme Banner'ı */}
      {b.supplierChannel !== 'AMAZON' && b.isPurchased && b.stage === 'CARDS_DONE' && totalPre < totalExpected && (
        <div style={{ background: '#fef3c7', border: '1px solid #fde68a', padding: '14px 18px', borderRadius: 8, marginBottom: 16 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
            <div>
              <strong style={{ color: '#92400e', fontSize: 14 }}>🚀 Ürün Kartları Tamamlandı · Teslimat Bekleniyor</strong>
              <div style={{ color: '#b45309', fontSize: 12.5, marginTop: 2 }}>
                Ürünlerin dış kabule gidip gitmeyeceğine karar verin: Bizim kuryemiz gidecekse "Dış Kabul Seferi" açın; tedarikçi kendisi getiriyorsa "Doğrudan İç Kabul" ile karşılayın.
              </div>
            </div>
            {canAssign && (
              <div style={{ display: 'flex', gap: 8 }}>
                {b.supplierChannel !== 'AMAZON' && (
                  <button
                    className="primary"
                    onClick={() => {
                      setDestinationName(b.supplierName ? `${b.supplierName} Deposu` : '');
                      setTripOpen(true);
                    }}
                  >
                    🚚 Dış Kabul Seferi Aç
                  </button>
                )}
                <button
                  className={b.supplierChannel === 'AMAZON' ? 'primary' : undefined}
                  onClick={() => {
                    setDirectReceiverIds([]);
                    setPrepareSerialsNow(true);
                    setDirectNote('');
                    setDirectModalOpen(true);
                  }}
                >
                  📥 Doğrudan İç Kabul Başlat (ERP Seri Hazırla)
                </button>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Dış Kabul Seferleri */}
      <div className="card flush">
        <div className="card-header">
          <h2>Dış Kabul Seferleri &amp; Teslimatlar ({b.trips.length})</h2>
          {canAssign && b.isPurchased && b.cardWorkCompletedAt && totalPre < totalExpected && (
            <div style={{ display: 'flex', gap: 8 }}>
              {b.supplierChannel !== 'AMAZON' && (
                <button
                  className="primary"
                  onClick={() => {
                    setDestinationName(b.supplierName ? `${b.supplierName} Deposu` : '');
                    setTripOpen((v) => !v);
                  }}
                >
                  {tripOpen ? 'Kapat' : '+ Dış Kabul Seferi Görevlendir'}
                </button>
              )}
              <button
                className={b.supplierChannel === 'AMAZON' ? 'primary' : undefined}
                onClick={() => {
                  setDirectReceiverIds([]);
                  setPrepareSerialsNow(true);
                  setDirectNote('');
                  setDirectModalOpen(true);
                }}
              >
                📥 Doğrudan İç Kabul (Kapıda Teslim)
              </button>
            </div>
          )}
        </div>

        {!b.cardWorkCompletedAt && (
          <div style={{ padding: '12px 20px' }} className="muted">
            Dış kabul seferi görevlendirmek için önce ürün kartı hazırlığının tamamlanması gerekir.
          </div>
        )}

        {tripOpen && (
          <form onSubmit={handleCreateTrip} style={{ padding: '16px 20px', borderBottom: '1px solid var(--border)', background: 'var(--surface-subtle)' }}>
            <div className="row">
              <div className="field">
                <label>Dış Kabule Gidecek Personel(ler) *</label>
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
                  {preAcceptStaffQ.data?.map((u) => {
                    const checked = tripAssigneeIds.includes(u.id);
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
                            setTripAssigneeIds((prev) =>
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
              <div className="field">
                <label>Gidilecek Yer (Tedarikçi / Depo Adı) *</label>
                <input
                  value={destinationName}
                  onChange={(e) => setDestinationName(e.target.value)}
                  placeholder="Örn. ABC Teknoloji İkitelli Deposu"
                  required
                />
              </div>
              <div className="field">
                <label>Adres / Not (opsiyonel)</label>
                <input value={destinationNote} onChange={(e) => setDestinationNote(e.target.value)} placeholder="Kat, kapı, iletişim…" />
              </div>
              <div className="field">
                <label>Araç Plakası / Şoför (opsiyonel)</label>
                <div style={{ display: 'flex', gap: 8 }}>
                  <input value={vehiclePlate} onChange={(e) => setVehiclePlate(e.target.value)} placeholder="34 ABC 123" />
                  <input value={driverName} onChange={(e) => setDriverName(e.target.value)} placeholder="Şoför adı" />
                </div>
              </div>
            </div>
            <button className="primary" disabled={busy || tripAssigneeIds.length === 0}>
              Seferi Oluştur ve Görevlendir
            </button>
          </form>
        )}

        {b.trips.length > 0 && (
          <div style={{ maxHeight: 360, overflowY: 'auto', overflowX: 'auto' }}>
          <table>
            <thead>
              <tr>
                <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Görevli &amp; Gidilen Yer</th>
                <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Zaman Kayıtları</th>
                <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Ürün Sayısı</th>
                <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Depo Teslimi</th>
                <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Durum</th>
                <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}></th>
              </tr>
            </thead>
            <tbody>
              {b.trips.map((t) => (
                <tr key={t.id}>
                  <td>
                    <div style={{ fontWeight: 600 }}>
                      {t.deliveryMode === 'DIRECT_WAREHOUSE' && (
                        <span className="badge ACTIVE" style={{ marginRight: 6, fontSize: 10.5 }}>
                          📥 Doğrudan İç Kabul
                        </span>
                      )}
                      {(t as { assignees?: { id: string; name: string }[] }).assignees?.length
                        ? (t as { assignees?: { id: string; name: string }[] }).assignees!.map((a) => a.name).join(', ')
                        : t.assignedTo?.name ?? '—'}
                    </div>
                    <div style={{ fontSize: 12.5 }}>{t.destinationName}</div>
                    {t.destinationNote && <div className="muted" style={{ fontSize: 11.5 }}>{t.destinationNote}</div>}
                    {(t.vehiclePlate || t.driverName) && (
                      <div className="muted" style={{ fontSize: 11.5 }}>
                        Araç: {[t.vehiclePlate, t.driverName].filter(Boolean).join(' · ')}
                      </div>
                    )}
                  </td>
                  <td style={{ fontSize: 12 }}>
                    <div>Yola çıkış: <strong>{fmt(t.departedAt)}</strong></div>
                    <div>Tedarikçiye Varış / Dış Kabul: {fmt(t.arrivedAtSupplierAt ?? t.preAcceptStartedAt)} → {fmt(t.preAcceptCompletedAt)}</div>
                    <div>Depoya geliş: <strong>{fmt(t.arrivedAtWarehouseAt)}</strong></div>
                  </td>
                  <td style={{ fontSize: 12.5 }}>
                    <div>{t.counts.preAccepted} dış kabul</div>
                    <div className="muted">{t.counts.goodsReceived} iç kabul</div>
                    {(t.counts.unserializedCount ?? 0) > 0 && (
                      <div style={{ fontSize: 11, color: '#1d4ed8', fontWeight: 600 }}>
                        {t.counts.unserializedCount} seri bekliyor
                      </div>
                    )}
                  </td>
                  <td style={{ fontSize: 12.5 }}>
                    <div>{t.handedOverTo?.name ?? '—'}</div>
                    <div className="muted">{t.receiverAcceptedAt ? `Onay: ${fmt(t.receiverAcceptedAt)}` : ''}</div>
                  </td>
                  <td>
                    <span className={`badge ${t.status === 'COMPLETED' ? 'ACTIVE' : 'DRAFT'}`}>
                      {t.statusLabel}
                    </span>
                  </td>
                  <td>
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      <Link to={`/on-kabul/${t.id}`}>
                        <button className="sm">Dış Kabul</button>
                      </Link>
                      {canAssign && t.status === 'PRE_ACCEPT_DONE' && !t.purchaserApprovedAt && (
                        <>
                          <button
                            type="button"
                            className="sm primary"
                            disabled={busy}
                            onClick={() =>
                              runAction(
                                () => api(`/workflow/trips/${t.id}/approve-pre-accept`, { method: 'POST' }),
                                'Dış kabul sayımı onaylandı! Dış kabulcü ürünleri araca yükleyip yola çıkabilir.',
                              )
                            }
                          >
                            ✓ Dış Kabulu Onayla
                          </button>
                          <button
                            type="button"
                            className="sm"
                            style={{ background: 'rgba(217, 119, 6, 0.14)', color: '#b45309', borderColor: 'rgba(217, 119, 6, 0.4)' }}
                            disabled={busy}
                            onClick={async () => {
                              const ok = await confirm({
                                title: '⚠️ Eksik Kabul Onayı',
                                message:
                                  'Eksik kalan ürünleri "Alınamadı / Faturadan Düşülecek" olarak işaretleyip dış kabulü kapatmak istediğinize emin misiniz?',
                                confirmLabel: 'Eksik Kabul Et',
                                danger: true,
                              });
                              if (!ok) return;
                              await runAction(
                                () => api(`/workflow/trips/${t.id}/short-close-pre-accept`, { method: 'POST' }),
                                'Eksik kabul onaylandı! Alınamayan ürünler faturadan düşülmek üzere işaretlendi.',
                              );
                            }}
                          >
                            ⚠️ Eksik Kabul Et
                          </button>
                          <button
                            type="button"
                            className="sm danger"
                            disabled={busy}
                            onClick={async () => {
                              const note = await prompt({
                                title: 'Dış Kabulu Reddet',
                                message: 'Dış kabulü neden reddediyorsunuz? (Opsiyonel — dış kabulcüye iletilir)',
                                defaultValue: 'Ürün kontrolü / yeniden okutma gerekli',
                                required: false,
                                confirmLabel: 'Reddet',
                                danger: true,
                              });
                              if (note === null) return;
                              await runAction(
                                () =>
                                  api(`/workflow/trips/${t.id}/reject-pre-accept`, {
                                    method: 'POST',
                                    body: JSON.stringify({ note }),
                                  }),
                                'Dış kabul reddedildi — Dış kabulcü yeniden okutma ekranına döndürüldü.',
                              );
                            }}
                          >
                            ✗ Dış Kabulu Reddet
                          </button>
                        </>
                      )}
                      {t.status === 'PRE_ACCEPT_DONE' && t.purchaserApprovedAt && (
                        <span className="badge ACTIVE" style={{ fontSize: 11 }}>✓ Onaylandı</span>
                      )}
                      {['IN_TRANSIT', 'HANDED_OVER', 'RECEIVING', 'COMPLETED'].includes(t.status) && (
                        <Link to={`/mal-kabul/${t.id}`}>
                          <button className="sm">İç Kabul</button>
                        </Link>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        )}
      </div>

      {/* Canlı Kör Dış Kabul Mutabakat & Satın Alma Takip Paneli */}
      {(b.trips.length > 0 || (b.notFoundScans?.length ?? 0) > 0 || extraCount > 0 || Boolean(b.lastScannedPlannedUnit)) && (
        <div
          className="card flush"
          style={{
            borderLeft: `4px solid ${unscannedItems.length === 0 && extraCount === 0 ? '#16a34a' : '#d97706'}`,
          }}
        >
          <div className="card-header">
            <div>
              <h2>
                📡 Canlı Dış Kabul Mutabakatı ({totalPre}/{totalExpected}
                {extraCount > 0 ? ` + ${extraCount} Manuel Olarak Eklendi` : ''})
              </h2>
              <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>
                Dış kabul personeli ürün listesini ve maliyetleri göremez (Kör Mod). Kutu bittiğinde veya fark çıktığında buradan okutulmayan ürünleri, kenara ayrılanları ve manuel eklenen ürünleri yönetebilirsiniz.
              </div>
            </div>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              {unscannedItems.length === 0 && extraCount === 0 && totalPre >= totalExpected ? (
                <span className="badge ACTIVE">✓ {totalPre}/{totalExpected} Tamam — Kapatıp Yola Çıkabilir</span>
              ) : (
                <span className="badge DRAFT" style={{ background: '#fef3c7', color: '#92400e' }}>
                  Okutulmayan: {unscannedItems.reduce((s, i) => s + i.remaining, 0)} adet · Manuel Eklenen: {extraCount}
                </span>
              )}
            </div>
          </div>

          <div style={{ padding: '14px 20px', display: 'grid', gap: 14 }}>
            {b.lastScannedPlannedUnit && (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 12,
                  flexWrap: 'wrap',
                  padding: '10px 14px',
                  borderRadius: 8,
                  background: '#ecfdf5',
                  border: '1px solid #86efac',
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  {b.lastScannedPlannedUnit.imageUrl && (
                    <img
                      src={b.lastScannedPlannedUnit.imageUrl}
                      alt={b.lastScannedPlannedUnit.productName}
                      style={{
                        width: 40,
                        height: 40,
                        objectFit: 'contain',
                        borderRadius: 6,
                        border: '1px solid #bbf7d0',
                        background: '#fff',
                        flexShrink: 0,
                      }}
                    />
                  )}
                  <div>
                    <div style={{ fontSize: 11.5, fontWeight: 700, color: '#166534' }}>
                      ⚡ Dış Kabul Personelinin Listeden Son Okuttuğu Ürün
                    </div>
                    <div style={{ fontSize: 14, fontWeight: 700 }}>
                      <Link to={`/urunler/${b.lastScannedPlannedUnit.productId}`}>
                        {b.lastScannedPlannedUnit.productName}
                      </Link>
                    </div>
                    <div className="muted" style={{ fontSize: 12 }}>
                      Barkod: <span className="code-pill">{b.lastScannedPlannedUnit.barcodeCode ?? b.lastScannedPlannedUnit.sku}</span> ·{' '}
                      ERP Seri: <span className="code-pill">{b.lastScannedPlannedUnit.erpSerial}</span>
                      {b.lastScannedPlannedUnit.itemExpectedQty !== null && (
                        <>
                          {' '}· İlerleme:{' '}
                          <strong>
                            {b.lastScannedPlannedUnit.itemReceivedQty ?? 0} / {b.lastScannedPlannedUnit.itemExpectedQty}
                          </strong>
                        </>
                      )}
                    </div>
                  </div>
                </div>
                <div style={{ textAlign: 'right', fontSize: 12 }}>
                  <span
                    className="badge DRAFT"
                    style={
                      b.lastScannedPlannedUnit.receiptKind === 'SUBSTITUTE'
                        ? { background: '#dbeafe', color: '#1e40af', fontWeight: 700 }
                        : { background: '#dcfce7', color: '#166534', fontWeight: 700 }
                    }
                  >
                    {UNIT_RECEIPT_KIND_TR[b.lastScannedPlannedUnit.receiptKind] ?? 'Planlanan'}
                  </span>
                  <div className="muted" style={{ marginTop: 4 }}>
                    {b.lastScannedPlannedUnit.preAcceptedBy?.name ?? '—'} · {fmt(b.lastScannedPlannedUnit.preAcceptedAt)}
                  </div>
                </div>
              </div>
            )}

            {unscannedItems.length > 0 && (
              <div>
                <div style={{ fontWeight: 700, fontSize: 13.5, color: '#92400e', marginBottom: 8 }}>
                  ⏳ Henüz Okutulmayan Ürünler ({unscannedItems.reduce((s, i) => s + i.remaining, 0)} adet · {unscannedItems.length} kalem)
                </div>
                <div style={{ maxHeight: 360, overflowY: 'auto', overflowX: 'auto', border: '1px solid var(--border)', borderRadius: 6 }}>
                <table>
                  <thead>
                    <tr>
                      <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Ürün Adı</th>
                      <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>SKU</th>
                      <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>EAN / Barkod</th>
                      <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Beklenen / Okutulan</th>
                      <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Kalan</th>
                      {canAssign && <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Satın Alma Aksiyonu</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {unscannedItems.map((item) => (
                      <tr key={item.id}>
                        <td>
                          <strong>{item.variant.product.name}</strong>
                        </td>
                        <td>
                    {/^IMP-/i.test(item.variant.sku) ? (
                      <span className="muted">—</span>
                    ) : (
                      <span className="code-pill">{item.variant.sku}</span>
                    )}
                  </td>
                        <td><span className="code-pill">{item.barcodeCode}</span></td>
                        <td className="muted" style={{ fontSize: 12.5 }}>
                          {item.receivedQty + item.acceptedSubQty} / {item.expectedQty}
                        </td>
                        <td>
                          <strong style={{ color: '#b91c1c' }}>{item.remaining} adet</strong>
                        </td>
                        {canAssign && (
                          <td>
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                className="sm"
                                onClick={() =>
                                  setAltBarcodeModal({
                                    itemId: item.id,
                                    productName: item.variant.product.name,
                                    barcode: '',
                                    note: '',
                                  })
                                }
                              >
                                + Alternatif Barkod Bağla
                              </button>
                              <button
                                type="button"
                                className="sm primary"
                                onClick={() =>
                                  setApproveSubModal({
                                    itemId: item.id,
                                    productName: item.variant.product.name,
                                    offeredBarcode: '',
                                    offeredName: '',
                                    offeredPrice: '',
                                    qty: item.remaining,
                                    note: 'Satın alma onayı ile ikame ürün',
                                  })
                                }
                              >
                                ↔ İkame Onayla
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
                </div>
              </div>
            )}

            {b.notFoundScans && b.notFoundScans.length > 0 && (() => {
              const groupedMap = new Map<string, {
                id: string;
                barcode: string;
                count: number;
                at: string;
                reason?: string;
                actor?: { id: string; name: string } | null;
                tripId?: string | null;
                productId?: string | null;
                productName?: string | null;
                imageUrl?: string | null;
              }>();
              for (const scan of b.notFoundScans) {
                const key = (scan.barcode || '').trim().toLowerCase();
                const existing = groupedMap.get(key);
                if (!existing) {
                  groupedMap.set(key, {
                    id: scan.id,
                    barcode: scan.barcode,
                    count: 1,
                    at: scan.at,
                    reason: scan.reason,
                    actor: scan.actor,
                    tripId: scan.tripId,
                    productId: scan.productId,
                    productName: scan.productName,
                    imageUrl: scan.imageUrl,
                  });
                } else {
                  existing.count += 1;
                  if (scan.at && (!existing.at || scan.at > existing.at)) {
                    existing.at = scan.at;
                    existing.reason = scan.reason;
                    existing.actor = scan.actor;
                    existing.tripId = scan.tripId ?? existing.tripId;
                  }
                  if (!existing.productId && scan.productId) existing.productId = scan.productId;
                  if (!existing.productName && scan.productName) existing.productName = scan.productName;
                  if (!existing.imageUrl && scan.imageUrl) existing.imageUrl = scan.imageUrl;
                  if (!existing.tripId && scan.tripId) existing.tripId = scan.tripId;
                }
              }
              const groupedNotFound = Array.from(groupedMap.values());
              return (
              <div>
                <div style={{ fontWeight: 700, fontSize: 13.5, color: '#991b1b', marginBottom: 8 }}>
                  Kenara Ayrılanlar ({groupedNotFound.length})
                </div>
                <div style={{ maxHeight: 320, overflowY: 'auto', overflowX: 'auto', border: '1px solid var(--border)', borderRadius: 6 }}>
                <table>
                  <thead>
                    <tr>
                      <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Okutulan Barkod</th>
                      <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Katalogdaki Ürün</th>
                      <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Neden</th>
                      <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Okutan</th>
                      <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Saat</th>
                      {canAssign && (
                        <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>İşlem</th>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {groupedNotFound.map((scan) => (
                      <tr key={scan.barcode}>
                        <td>
                          <span className="code-pill">{scan.barcode}</span>
                          {scan.count > 1 && (
                            <span className="badge neutral" style={{ marginLeft: 6 }}>×{scan.count}</span>
                          )}
                        </td>
                        <td>
                          {scan.productName ? (
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              {scan.imageUrl && (
                                <img
                                  src={scan.imageUrl}
                                  alt={scan.productName}
                                  style={{
                                    width: 32,
                                    height: 32,
                                    objectFit: 'contain',
                                    borderRadius: 6,
                                    border: '1px solid var(--border)',
                                    background: '#fff',
                                    flexShrink: 0,
                                  }}
                                />
                              )}
                              {scan.productId ? (
                                <Link to={`/urunler/${scan.productId}`} style={{ fontSize: 12.5, fontWeight: 600 }}>
                                  {scan.productName}
                                </Link>
                              ) : (
                                <span style={{ fontSize: 12.5, fontWeight: 600 }}>{scan.productName}</span>
                              )}
                            </div>
                          ) : (
                            <span className="muted" style={{ fontSize: 12 }}>—</span>
                          )}
                        </td>
                        <td style={{ fontSize: 12.5, color: '#991b1b' }}>
                          {scan.reason === 'NOT_IN_BATCH'
                            ? 'Sipariş listesinde bulunamadı'
                            : scan.reason === 'QUOTA_FULL'
                              ? 'Sipariş adedi doldu (fazla okutma)'
                              : scan.reason || 'Listede eşleşme bulunamadı / kota dolu'}
                        </td>
                        <td className="muted" style={{ fontSize: 12.5 }}>{scan.actor?.name ?? '—'}</td>
                        <td className="muted" style={{ fontSize: 12.5 }}>{fmt(scan.at)}</td>
                        {canAssign && (
                          <td>
                            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                              <button
                                type="button"
                                className="sm primary"
                                disabled={busy}
                                onClick={() =>
                                  setManualAddModal({
                                    barcode: scan.barcode,
                                    tripId: scan.tripId ?? null,
                                    productName: scan.productName ?? null,
                                    qty: '1',
                                    costPrice: '',
                                    note: '',
                                  })
                                }
                              >
                                + Manuel Ekle
                              </button>
                              <button
                                type="button"
                                className="sm"
                                disabled={busy}
                                onClick={() => {
                                  const openTargets = b.items.filter(
                                    (i) =>
                                      !i.isCancelled &&
                                      i.itemKind !== 'SUBSTITUTE' &&
                                      Math.max(0, i.expectedQty - i.receivedQty) > 0,
                                  );
                                  setSubFromNotFoundModal({
                                    barcode: scan.barcode,
                                    productName: scan.productName ?? null,
                                    originalItemId: openTargets[0]?.id ?? '',
                                    qty: '1',
                                    offeredPrice: '',
                                    note: '',
                                  });
                                }}
                              >
                                ⇄ İkame Al
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
                </div>
              </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* Parti Kalemleri */}
      <div className="card flush">
        <div className="card-header">
          <h2>
            Alım Listesi Kalemleri ({plannedItems.length} planlanan
            {extraBatchItems.length > 0 ? ` + ${extraBatchItems.length} manuel olarak eklendi` : ''}
            {substituteBatchItems.length > 0 ? ` + ${substituteBatchItems.length} ikame` : ''})
          </h2>
        </div>
        <div style={{ maxHeight: 460, overflowY: 'auto', overflowX: 'auto' }}>
        <table>
          <thead>
            <tr>
              <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Tür</th>
              <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Ürün Kartı &amp; Kategori</th>
              <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>SKU</th>
              <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Barkod</th>
              {canViewCost && <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Birim Maliyet</th>}
              <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Beklenen</th>
              <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Dış Kabul / Eksik</th>
              <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>İç Kabul</th>
              <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Durum / İkame</th>
              {canEditCatalog && <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>İşlem</th>}
            </tr>
          </thead>
          <tbody>
            {b.items.map((item) => {
              const canEditLine = canEditCatalog && item.goodsReceivedQty === 0;
              const isManualAdded = Boolean(
                item.isManualAdded || item.resolutionNote?.includes('[MANUEL_EKLENDI]'),
              );
              const isBarcodeCorrected = Boolean(item.isBarcodeCorrected);
              const rowKind = item.itemKind ?? (item.replacesItemId ? 'SUBSTITUTE' : 'PLANNED');
              return (
                <tr
                  key={item.id}
                  style={
                    item.isCancelled
                      ? { background: '#fef2f2', opacity: 0.65, textDecoration: 'line-through' }
                      : isBarcodeCorrected
                        ? { background: '#f3e8ff' }
                        : isManualAdded
                          ? { background: '#eff6ff' }
                          : rowKind === 'EXTRA'
                            ? { background: '#fffbeb' }
                            : item.replacesItemId
                              ? { background: '#eff6ff' }
                              : item.shortageQty > 0
                                ? { background: '#fff7ed' }
                                : undefined
                  }
                >
                  <td>
                    <span
                      className="badge DRAFT"
                      style={
                        isManualAdded
                          ? { background: '#eff6ff', color: '#1d4ed8', fontWeight: 700 }
                          : rowKind === 'EXTRA'
                            ? { background: '#fef3c7', color: '#92400e', fontWeight: 700 }
                            : rowKind === 'SUBSTITUTE'
                              ? { background: '#dbeafe', color: '#1e40af', fontWeight: 700 }
                              : { background: '#dcfce7', color: '#166534' }
                      }
                    >
                      {isManualAdded
                        ? 'Manuel olarak eklendi'
                        : (UNIT_RECEIPT_KIND_TR[rowKind] ?? 'Planlanan')}
                    </span>
                    {isBarcodeCorrected && (
                      <div style={{ marginTop: 3 }}>
                        <span
                          className="badge"
                          style={{
                            background: '#ede9fe',
                            color: '#6d28d9',
                            border: '1px solid #c4b5fd',
                            fontSize: 10.5,
                            fontWeight: 700,
                          }}
                        >
                          🔄 Yeniden Okutuldu{(item.barcodeCorrectedCount ?? 0) > 1 ? ` (${item.barcodeCorrectedCount})` : ''}
                        </span>
                      </div>
                    )}
                    {rowKind === 'PLANNED' && (item.extraUnitCount ?? 0) > 0 && (
                      <div style={{ marginTop: 3 }}>
                        <span
                          className="badge DRAFT"
                          style={{ background: '#eff6ff', color: '#1d4ed8', fontSize: 10.5, fontWeight: 700 }}
                        >
                          Manuel olarak eklendi ({item.extraUnitCount})
                        </span>
                      </div>
                    )}
                  </td>
                  <td>
                    <Link to={`/urunler/${item.variant.product.id}`}>{item.variant.product.name}</Link>
                    <CategoryPath categoryPath={item.variant.product.categoryPath} style={{ marginTop: 2 }} />
                    {!item.replacesItemId && item.resolutionNote && /fazlalık|\+\d+/i.test(item.resolutionNote) && (
                      <div style={{ marginTop: 3 }}>
                        <span
                          className="badge"
                          style={{
                            background: '#eff6ff',
                            color: '#1d4ed8',
                            border: '1px solid #bfdbfe',
                            fontSize: 11,
                            fontWeight: 700,
                          }}
                        >
                          Manuel olarak eklendi
                        </span>
                      </div>
                    )}
                    {item.replacesItemId && (
                      <div style={{ fontSize: 11.5, color: '#1d4ed8', marginTop: 2 }}>
                        ↳ İkame ürün · {item.resolutionNote ?? ''}
                        {item.needsProductCard ? ' · Kart tamamlanmalı' : ''}
                      </div>
                    )}
                    {item.substitutions.length > 0 && (
                      <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 2 }}>
                        {item.substitutions.map((s) => (
                          <div key={s.id} style={{ fontSize: 11.5, color: s.decision === 'ACCEPTED' ? '#15803d' : '#b45309' }}>
                            {s.decision === 'ACCEPTED' ? '✓ Kabul:' : '✗ Red:'} {s.offeredName} ({s.offeredBarcode})
                            {canViewCost && s.priceDiff !== null && ` · Fark: ${s.priceDiff >= 0 ? '+' : ''}${s.priceDiff.toLocaleString('tr-TR')} ₺`}
                          </div>
                        ))}
                      </div>
                    )}
                    {item.barcodeCorrections && item.barcodeCorrections.length > 0 && (
                      <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 2 }}>
                        {item.barcodeCorrections.map((c, idx) => (
                          <div key={idx} style={{ fontSize: 11.5, color: '#6d28d9' }}>
                            🔄 Yeniden okutma: Yanlış barkod <span className="code-pill">{c.wrongBarcode}</span>
                            {c.wrongBarcodeType ? ` (${c.wrongBarcodeType})` : ''}
                            {c.reason ? ` — Neden: ${c.reason}` : ''}
                            {c.actorName ? ` · ${c.actorName}` : ''}
                          </div>
                        ))}
                      </div>
                    )}
                  </td>
                  <td>
                    {/^IMP-/i.test(item.variant.sku) ? (
                      <span className="muted">—</span>
                    ) : (
                      <span className="code-pill">{item.variant.sku}</span>
                    )}
                  </td>
                  <td>
                    <span className="code-pill">{item.barcodeCode}</span>
                    <div className="muted" style={{ fontSize: 11 }}>{BARCODE_TYPE_TR[item.codeType] ?? item.codeType}</div>
                  </td>
                  {canViewCost && (
                    <td style={{ whiteSpace: 'nowrap' }}>
                      {item.expectedUnitPrice !== null ? (
                        <div>
                          <strong>{Number(item.expectedUnitPrice).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₺</strong>
                          <div className="muted" style={{ fontSize: 11 }}>
                            Top: {(Number(item.expectedUnitPrice) * item.expectedQty).toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₺
                          </div>
                        </div>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                  )}
                  <td>{item.expectedQty}</td>
                  <td>
                    {(() => {
                      const acceptedSubQty = (item.substitutions ?? [])
                        .filter((s) => s.decision === 'ACCEPTED')
                        .reduce((sum, s) => sum + s.qty, 0);
                      const effectiveReceived = item.receivedQty + acceptedSubQty;
                      return (
                        <>
                          <strong>{effectiveReceived}</strong>
                          {acceptedSubQty > 0 && (
                            <div style={{ fontSize: 11, color: '#1d4ed8', fontWeight: 600 }}>
                              İkame: {acceptedSubQty}
                            </div>
                          )}
                          {item.shortageQty > 0 && (
                            <div style={{ fontSize: 11.5, color: '#b91c1c', fontWeight: 600 }}>
                              Alınamadı: {item.shortageQty}
                            </div>
                          )}
                          {canAssign && item.receivedQty > item.expectedQty && (
                            <div style={{ marginTop: 4 }}>
                              <button
                                type="button"
                                className="sm"
                                disabled={busy}
                                onClick={() => {
                                  const openTargets = b.items.filter(
                                    (i) =>
                                      i.id !== item.id &&
                                      !i.isCancelled &&
                                      i.itemKind !== 'SUBSTITUTE' &&
                                      Math.max(0, i.expectedQty - i.receivedQty) > 0,
                                  );
                                  setOverageSubModal({
                                    sourceItemId: item.id,
                                    sourceName: item.variant.product.name,
                                    sourceBarcode: item.barcodeCode,
                                    overageQty: item.receivedQty - item.expectedQty,
                                    targetItemId: openTargets[0]?.id ?? '',
                                    qty: '1',
                                    note: '',
                                  });
                                }}
                              >
                                ⇄ Fazlayı İkame Ata
                              </button>
                            </div>
                          )}
                        </>
                      );
                    })()}
                  </td>
                  <td><strong>{item.goodsReceivedQty}</strong></td>
                  <td>
                    <span className={`badge ${item.variant.product.status}`}>
                      {STATUS_TR[item.variant.product.status]}
                    </span>{' '}
                    {item.resolutionStatus !== 'OPEN' && item.resolutionStatus !== 'COMPLETED' && (
                      <span className="badge DRAFT" style={{ background: '#fee2e2', color: '#991b1b' }}>
                        {BATCH_ITEM_RESOLUTION_TR[item.resolutionStatus] ?? item.resolutionStatus}
                      </span>
                    )}{' '}
                    {(item.variant.product.needsEnrichment || item.needsProductCard) && (
                      <span className="badge DRAFT">Kart Tamamlanmalı</span>
                    )}
                  </td>
                  {canEditCatalog && (
                    <td>
                      {canEditLine ? (
                        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="sm"
                            disabled={busy}
                            onClick={() => {
                              setVariantSearch('');
                              setVariantResults([]);
                              setEditItemModal({
                                itemId: item.id,
                                currentProductName: item.variant.product.name,
                                variantId: item.variantId,
                                barcodeCode: item.barcodeCode,
                                expectedQty: item.expectedQty,
                                expectedUnitPrice:
                                  item.expectedUnitPrice !== null
                                    ? String(item.expectedUnitPrice)
                                    : item.variant.salePrice != null
                                      ? String(item.variant.salePrice)
                                      : '',
                              });
                            }}
                          >
                            Düzenle / Değiştir
                          </button>
                          <button
                            type="button"
                            className="sm danger"
                            disabled={busy || item.receivedQty <= item.expectedQty}
                            title={
                              item.receivedQty <= item.expectedQty
                                ? 'Sadece beklenenden fazla gelen ürünlerde fazla adeti silmek için kullanılabilir'
                                : 'Fazla gelen adeti 1 azalt'
                            }
                            onClick={() => handleDeleteBatchItem(item.id, item.variant.product.name, item.expectedQty, item.receivedQty)}
                          >
                            Sil
                          </button>
                        </div>
                      ) : (
                        <span className="muted" style={{ fontSize: 11.5 }}>İç kabulde kilitli</span>
                      )}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
        </div>
      </div>

      {/* Manuel Olarak Eklenen Ürünler */}
      {b.extraUnits && b.extraUnits.length > 0 && (
        <div className="card flush" style={{ borderLeft: '4px solid #3b82f6' }}>
          <div className="card-header">
            <div>
              <h2>Manuel Olarak Eklenen Ürünler ({b.extraUnits.length} adet)</h2>
              <div className="muted" style={{ fontSize: 12.5, marginTop: 2 }}>
                Bu ürünler için irsaliyeye dahil etme, eksik kaleme bağlama veya yeni kart görevi atama işlemlerini yapabilirsiniz.
              </div>
            </div>
          </div>
          <div style={{ maxHeight: 360, overflowY: 'auto', overflowX: 'auto' }}>
          <table>
            <thead>
              <tr>
                <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>ERP Seri No</th>
                <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Tür</th>
                <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Barkod</th>
                <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Ürün Kartı &amp; Kart Durumu</th>
                <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Not</th>
                <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Durum</th>
                {canAssign && <th style={{ position: 'sticky', top: 0, zIndex: 1, background: 'var(--surface)' }}>Satın Alma İşlemi</th>}
              </tr>
            </thead>
            <tbody>
              {b.extraUnits.map((u) => (
                <tr key={u.id}>
                  <td><span className="code-pill">{u.erpSerial}</span></td>
                  <td>
                    <span className="badge DRAFT" style={{ background: '#fef3c7', color: '#92400e', fontWeight: 700 }}>
                      {UNIT_RECEIPT_KIND_TR.EXTRA}
                    </span>
                  </td>
                  <td><span className="code-pill">{u.barcodeCode ?? u.sku}</span></td>
                  <td>
                    <Link to={`/urunler/${u.productId}`}>{u.productName}</Link>
                    <div style={{ fontSize: 11.5, marginTop: 2 }}>
                      {u.needsEnrichment ? (
                        <span className="badge DRAFT" style={{ fontSize: 10.5 }}>
                          Kart Tamamlanmalı{u.cardAssignedToName ? ` · Atanan: ${u.cardAssignedToName}` : ''}
                        </span>
                      ) : (
                        <span className="badge ACTIVE" style={{ fontSize: 10.5 }}>Kart Hazır</span>
                      )}
                    </div>
                  </td>
                  <td className="muted" style={{ fontSize: 12.5 }}>{u.extraNote ?? '—'}</td>
                  <td><span className="badge DRAFT">{UNIT_STATUS_TR[u.status] ?? u.status}</span></td>
                  {canAssign && (
                    <td>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          className="sm primary"
                          onClick={() =>
                            setExtraResolveModal({
                              unitId: u.id,
                              erpSerial: u.erpSerial,
                              barcodeCode: u.barcodeCode,
                              productName: u.productName,
                              action: 'INCLUDE_IN_WAYBILL',
                              targetItemId: unscannedItems[0]?.id ?? plannedItems[0]?.id ?? '',
                              assigneeId: '',
                              waybillNo: b.waybillNo ?? '',
                              costPrice: '',
                              note: '',
                            })
                          }
                        >
                          İrsaliye / Çözümle
                        </button>
                        {u.needsEnrichment && (
                          <button
                            type="button"
                            className="sm"
                            onClick={() =>
                              setExtraResolveModal({
                                unitId: u.id,
                                erpSerial: u.erpSerial,
                                barcodeCode: u.barcodeCode,
                                productName: u.productName,
                                action: 'ASSIGN_CARD_WORK',
                                targetItemId: '',
                                assigneeId: cardStaffQ.data?.[0]?.id ?? '',
                                waybillNo: '',
                                costPrice: '',
                                note: 'Dış kabulde gelen +1 ürün için kart tamamlanması',
                              })
                            }
                          >
                            Kart Görevi Ata
                          </button>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </div>
      )}

      {/* Maliyet & Eksik Ürün Karşılaştırması (Belge 1 vs Belge 2) */}
      {(() => {
        const expectedCost = plannedItems.reduce((s, i) => s + i.expectedQty * (i.expectedUnitPrice ?? 0), 0);
        const shortageCost = plannedItems.reduce((s, i) => s + (i.shortageQty ?? 0) * (i.expectedUnitPrice ?? 0), 0);
        const netCost = Math.max(0, expectedCost - shortageCost);
        const hasDoc2 = b.documents.some((d) => d.type === 'INVOICE') || b.documents.length >= 2;
        if (expectedCost <= 0 && shortageCost <= 0) return null;
        return (
          <div className="card" style={{ marginBottom: 16 }}>
            <div className="card-header">
              <h2>💰 Maliyet &amp; Eksik Ürün Karşılaştırması</h2>
              <span className="badge neutral">{hasDoc2 ? 'Belge 2 Yüklendi' : 'Belge 2 Bekleniyor'}</span>
            </div>
            <div style={{ padding: '14px 20px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12 }}>
              <div className="meta-item">
                <label>Beklenen Toplam Maliyet (Belge 1)</label>
                <div className="meta-value" style={{ fontSize: 16, fontWeight: 700 }}>
                  {expectedCost.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₺
                </div>
              </div>
              <div className="meta-item">
                <label>Eksik Alınan Ürün Maliyeti (Düşülecek)</label>
                <div className="meta-value" style={{ fontSize: 16, fontWeight: 700, color: shortageCost > 0 ? '#dc2626' : 'var(--text)' }}>
                  -{shortageCost.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₺
                </div>
              </div>
              <div className="meta-item">
                <label>{hasDoc2 ? 'Belge 2 Karşılaştırma / Net Maliyet' : 'Net Ödenecek Tahmini Tutar'}</label>
                <div className="meta-value" style={{ fontSize: 16, fontWeight: 700, color: '#16a34a' }}>
                  {netCost.toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ₺
                </div>
              </div>
            </div>
          </div>
        );
      })()}

      {/* Belgeler */}
      <div className="card flush">
        <div className="card-header">
          <h2>Bu Belgeye Bağlı Dosyalar ({b.documents.length})</h2>
        </div>
        <div style={{ padding: '14px 20px' }}>
          {canWriteDocs && (
            <form onSubmit={handleDocUpload} style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: 14 }}>
              <div className="field" style={{ marginBottom: 0 }}>
                <label>Tür</label>
                <select value={docType} onChange={(e) => setDocType(e.target.value)}>
                  {Object.entries(DOCUMENT_TYPE_TR).map(([k, v]) => (
                    <option key={k} value={k}>{v}</option>
                  ))}
                </select>
              </div>
              <div className="field" style={{ marginBottom: 0, minWidth: 180 }}>
                <label>Başlık</label>
                <input value={docTitle} onChange={(e) => setDocTitle(e.target.value)} placeholder="İrsaliye / fatura…" />
              </div>
              <div className="field" style={{ marginBottom: 0 }}>
                <label>Dosya</label>
                <input type="file" onChange={(e) => setDocFile(e.target.files?.[0] ?? null)} />
              </div>
              <button className="sm primary" disabled={busy || !docFile}>Yükle</button>
            </form>
          )}
          {b.documents.length === 0 ? (
            <div className="muted" style={{ fontSize: 13 }}>Bu alım partisine bağlı belge yüklenmemiş.</div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              {b.documents.map((d) => (
                <div key={d.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                  <div>
                    <span className="badge neutral" style={{ marginRight: 8 }}>{DOCUMENT_TYPE_TR[d.type] ?? d.type}</span>
                    <strong>{d.title}</strong>{' '}
                    <span className="muted" style={{ fontSize: 12 }}>
                      ({d.originalName} · {d.uploadedBy?.name ?? 'Sistem'} · {fmt(d.uploadedAt)})
                    </span>
                  </div>
                  <button className="sm" onClick={() => downloadDoc(d.id, d.originalName)}>İndir</button>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      <AmazonReconciliationPanel
        batchId={b.id}
        canAssign={canAssign}
        isSystemAdmin={me.permissions.includes('user.manage')}
      />

      {/* Süreç Zaman Çizelgesi */}
      <div className="card flush">
        <div className="card-header">
          <h2>Süreç Geçmişi (Kim / Ne Zaman / Kime)</h2>
        </div>
        <div style={{ padding: '10px 20px' }}>
          <div className="timeline">
            {b.timeline.map((ev) => (
              <div key={ev.id} className="timeline-row">
                <div className="timeline-time">{fmt(ev.at)}</div>
                <div className="timeline-dot" />
                <div>
                  <div className="timeline-title">{EVENT_LABELS[ev.eventType] ?? ev.eventType}</div>
                  <div className="timeline-meta">
                    {ev.actor ? <>Yapan: <strong>{ev.actor.name}</strong></> : 'Sistem'}
                    {ev.target ? <> → Hedef / Teslim Alan: <strong>{ev.target.name}</strong></> : null}
                    {ev.note ? <> · Not: {ev.note}</> : null}
                    {ev.data && typeof ev.data.destinationName === 'string' ? <> · Yer: {ev.data.destinationName}</> : null}
                    {ev.data && typeof ev.data.count === 'number' ? <> · {ev.data.count} adet</> : null}
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Kart Tamamlama ve Sonraki Adım Yönlendirme Modalı */}
      {completeModalOpen && (
        <div className="modal-backdrop" onClick={() => setCompleteModalOpen(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 580 }}>
            <div className="modal-header">
              <h3 style={{ margin: 0, fontSize: 16 }}>Kart Hazırlığını Tamamla &amp; Teslimat Yolu</h3>
              <button
                type="button"
                className="btn-icon"
                style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18 }}
                onClick={() => setCompleteModalOpen(false)}
              >
                ✕
              </button>
            </div>

            <form onSubmit={handleCompleteWithNextStep} style={{ marginTop: 16 }}>
              <p style={{ margin: '0 0 16px', fontSize: 13, color: 'var(--muted)' }}>
                Bu partideki <strong>{b.items.length} kalem / {totalExpected} adet</strong> ürün için kart hazırlığı tamamlanıyor. Ürünlerin depoya gelişi için bir sonraki adımı belirleyin:
              </p>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 16 }}>
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 10,
                    padding: 12,
                    border: '1.5px solid',
                    borderColor: nextStepChoice === 'PRE_ACCEPT' ? 'var(--accent)' : 'var(--border)',
                    borderRadius: 6,
                    background: nextStepChoice === 'PRE_ACCEPT' ? '#f0fdf4' : 'var(--surface)',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="radio"
                    name="nextStep"
                    checked={nextStepChoice === 'PRE_ACCEPT'}
                    onChange={() => setNextStepChoice('PRE_ACCEPT')}
                    style={{ marginTop: 3 }}
                  />
                  <div>
                    <strong style={{ display: 'block', fontSize: 13, color: 'var(--text)' }}>
                      🚚 Dış Kabul Seferi Görevlendir (Tedarikçi Deposuna Git)
                    </strong>
                    <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                      Bizim kuryemiz / şoförümüz tedarikçi deposuna gidip ürünleri kapıda okutur, ERP serilerini üretir ve depomuza getirir.
                    </span>
                  </div>
                </label>

                <label
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 10,
                    padding: 12,
                    border: '1.5px solid',
                    borderColor: nextStepChoice === 'DIRECT' ? 'var(--accent)' : 'var(--border)',
                    borderRadius: 6,
                    background: nextStepChoice === 'DIRECT' ? '#eff6ff' : 'var(--surface)',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="radio"
                    name="nextStep"
                    checked={nextStepChoice === 'DIRECT'}
                    onChange={() => setNextStepChoice('DIRECT')}
                    style={{ marginTop: 3 }}
                  />
                  <div>
                    <strong style={{ display: 'block', fontSize: 13, color: 'var(--text)' }}>
                      📥 Doğrudan İç Kabul (Tedarikçi Kendisi Depomuza Getiriyor)
                    </strong>
                    <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                      Tedarikçi malları doğrudan Tech City ana deposuna gönderir. Saha seferine gerek kalmaz; ürünler doğrudan İç Kabul Deposu masasında karşılanır.
                    </span>
                  </div>
                </label>

                <label
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 10,
                    padding: 12,
                    border: '1.5px solid',
                    borderColor: nextStepChoice === 'LATER' ? 'var(--accent)' : 'var(--border)',
                    borderRadius: 6,
                    background: nextStepChoice === 'LATER' ? '#f8fafc' : 'var(--surface)',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="radio"
                    name="nextStep"
                    checked={nextStepChoice === 'LATER'}
                    onChange={() => setNextStepChoice('LATER')}
                    style={{ marginTop: 3 }}
                  />
                  <div>
                    <strong style={{ display: 'block', fontSize: 13, color: 'var(--text)' }}>
                      📑 Satın Alma / Yönetici Planlasın
                    </strong>
                    <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                      Kartlar tamamlandı olarak kaydedilir; Dış Kabul seferi veya İç Kabul planlamasını Satın Alma sorumlusu yapar.
                    </span>
                  </div>
                </label>
              </div>

              {/* Dış Kabul Seferi Detayları */}
              {nextStepChoice === 'PRE_ACCEPT' && (
                <div style={{ background: 'var(--surface-subtle)', padding: 14, borderRadius: 6, marginBottom: 16 }}>
                  <div className="field">
                    <label>Dış Kabule Gidecek Personel(ler) *</label>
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
                      {preAcceptStaffQ.data?.map((u) => {
                        const checked = modalTripStaffIds.includes(u.id);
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
                                setModalTripStaffIds((prev) =>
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
                  <div className="field">
                    <label>Gidilecek Yer (Tedarikçi / Depo Adı) *</label>
                    <input
                      value={modalDestination}
                      onChange={(e) => setModalDestination(e.target.value)}
                      placeholder={b.supplierName || 'Örn. ABC Deposu'}
                      required
                    />
                  </div>
                  <div className="row" style={{ marginTop: 8 }}>
                    <div className="field" style={{ flex: 1 }}>
                      <label>Araç Plakası (opsiyonel)</label>
                      <input
                        value={modalPlate}
                        onChange={(e) => setModalPlate(e.target.value)}
                        placeholder="34 ABC 123"
                      />
                    </div>
                    <div className="field" style={{ flex: 1 }}>
                      <label>Şoför (opsiyonel)</label>
                      <input
                        value={modalDriver}
                        onChange={(e) => setModalDriver(e.target.value)}
                        placeholder="Şoför adı"
                      />
                    </div>
                  </div>
                </div>
              )}

              {/* Doğrudan İç Kabul Detayları */}
              {nextStepChoice === 'DIRECT' && (
                <div style={{ background: 'var(--surface-subtle)', padding: 14, borderRadius: 6, marginBottom: 16 }}>
                  <div className="field">
                    <label>İç Kabulü Karşılayacak Depo Personeli(leri) *</label>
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
                      {preAcceptStaffQ.data?.map((u) => {
                        const checked = modalTripStaffIds.includes(u.id);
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
                                setModalTripStaffIds((prev) =>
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
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                    📍 Ürünler Tech City İç Kabul Masasında doğrudan barkodla okutulup ERP serisi basılacaktır.
                  </div>
                </div>
              )}

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button type="button" onClick={() => setCompleteModalOpen(false)}>
                  Vazgeç
                </button>
                <button type="submit" className="primary" disabled={busy}>
                  {busy ? 'Kaydediliyor…' : 'Kartları Tamamla &amp; Süreci İlerlet'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Parti Kalemi Düzenleme / Ürün Kartı Değiştirme Modalı */}
      {editItemModal && (
        <div className="modal-backdrop" onClick={() => setEditItemModal(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 560 }}>
            <div className="modal-header">
              <h3 style={{ margin: 0, fontSize: 16 }}>Parti Kalemi Düzenle / Ürün Kartını Değiştir</h3>
              <button
                type="button"
                className="btn-icon"
                style={{ background: 'none', border: 'none', cursor: 'pointer', fontSize: 18 }}
                onClick={() => setEditItemModal(null)}
              >
                ✕
              </button>
            </div>
            <form onSubmit={handleSaveBatchItem} style={{ marginTop: 14 }}>
              <div className="muted" style={{ fontSize: 12.5, marginBottom: 12 }}>
                Mevcut Kart: <strong>{editItemModal.currentProductName}</strong>
              </div>
              <div className="field">
                <label>Farklı Ürün Kartıyla Değiştir (opsiyonel katalog arama)</label>
                <input
                  value={variantSearch}
                  onChange={(e) => searchCatalogVariants(e.target.value)}
                  placeholder="Ürün adı, SKU veya barkod yazarak arayın…"
                />
                {variantResults.length > 0 && (
                  <div style={{ maxHeight: 160, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 6, marginTop: 6 }}>
                    {variantResults.map((v) => (
                      <div
                        key={v.variantId}
                        onClick={() =>
                          setEditItemModal((prev) =>
                            prev
                              ? {
                                  ...prev,
                                  variantId: v.variantId,
                                  currentProductName: v.productName,
                                  barcodeCode: v.barcode || prev.barcodeCode,
                                }
                              : prev,
                          )
                        }
                        style={{
                          padding: '6px 10px',
                          cursor: 'pointer',
                          fontSize: 12.5,
                          background: editItemModal.variantId === v.variantId ? '#eff6ff' : 'transparent',
                          borderBottom: '1px solid var(--border)',
                        }}
                      >
                        <strong>{v.productName}</strong> · <span className="code-pill">{v.sku}</span>
                        {v.barcode ? ` · ${v.barcode}` : ''}
                      </div>
                    ))}
                  </div>
                )}
              </div>
              <div className="field">
                <label>Barkod</label>
                <input
                  value={editItemModal.barcodeCode}
                  onChange={(e) => setEditItemModal({ ...editItemModal, barcodeCode: e.target.value })}
                  required
                />
              </div>
              <div style={{ display: 'flex', gap: 10 }}>
                <div className="field" style={{ flex: 1 }}>
                  <label>Beklenen Adet</label>
                  <input
                    type="number"
                    min={1}
                    value={editItemModal.expectedQty}
                    onChange={(e) => setEditItemModal({ ...editItemModal, expectedQty: Math.max(1, Number(e.target.value) || 1) })}
                    required
                  />
                </div>
                {canViewCost && (
                  <div className="field" style={{ flex: 1 }}>
                    <label>Birim Maliyet (₺)</label>
                    <input
                      type="number"
                      step="0.01"
                      min={0}
                      value={editItemModal.expectedUnitPrice}
                      onChange={(e) => setEditItemModal({ ...editItemModal, expectedUnitPrice: e.target.value })}
                      placeholder="Örn. 1499.90"
                    />
                  </div>
                )}
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
                <button type="button" onClick={() => setEditItemModal(null)}>Vazgeç</button>
                <button type="submit" className="primary" disabled={busy}>
                  {busy ? 'Kaydediliyor…' : 'Değişiklikleri Kaydet'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Doğrudan İç Kabul Modalı */}
      {directModalOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.55)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: 16,
          }}
        >
          <div className="card" style={{ maxWidth: 540, width: '100%' }}>
            <h2 style={{ marginTop: 0 }}>📥 Doğrudan İç Kabul Başlat (Kapıda Teslim)</h2>
            <p className="muted" style={{ fontSize: 13 }}>
              Tedarikçi ürünleri doğrudan Tech City deposuna getirdiyse, dış kabul seferi açmadan iç kabul personeline atayabilir ve bu aşamada ERP seri numaralarını hemen hazırlayabilirsiniz.
            </p>
            <form onSubmit={handleCreateDirectReceipt}>
              <div className="field">
                <label>İç Kabul Yapacak Depo Personeli(leri) *</label>
                <div
                  style={{
                    border: '1px solid var(--border)',
                    borderRadius: 6,
                    padding: '8px 10px',
                    maxHeight: 160,
                    overflowY: 'auto',
                    background: 'var(--surface)',
                  }}
                >
                  {(receiversQ.data ?? allStaffQ.data ?? []).map((u) => {
                    const checked = directReceiverIds.includes(u.id);
                    return (
                      <label key={u.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '3px 0', cursor: 'pointer', fontSize: 13 }}>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() =>
                            setDirectReceiverIds((prev) =>
                              checked ? prev.filter((x) => x !== u.id) : [...prev, u.id],
                            )
                          }
                        />
                        <span>{u.fullName}</span>
                        <span className="muted" style={{ fontSize: 11.5 }}>({u.roles.join(', ')})</span>
                      </label>
                    );
                  })}
                </div>
              </div>
              <div className="field">
                <label style={{ display: 'flex', alignItems: 'center', gap: 8, cursor: 'pointer' }}>
                  <input
                    type="checkbox"
                    checked={prepareSerialsNow}
                    onChange={(e) => setPrepareSerialsNow(e.target.checked)}
                  />
                  <span>
                    <strong>ERP seri numaralarını şimdi hazırla</strong> (beklenen tüm ürünler için 10 haneli ERP seri üretir ve etiket yazdırma penceresini açar)
                  </span>
                </label>
              </div>
              <div className="field">
                <label>Not (opsiyonel)</label>
                <input
                  value={directNote}
                  onChange={(e) => setDirectNote(e.target.value)}
                  placeholder="Örn. Tedarikçi kargosu kapıda teslim alındı…"
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 14 }}>
                <button type="button" onClick={() => setDirectModalOpen(false)}>Vazgeç</button>
                <button type="submit" className="primary" disabled={busy || directReceiverIds.length === 0}>
                  {busy ? 'Başlatılıyor…' : 'Doğrudan İç Kabulu Başlat'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* İrsaliye Düzenleme Modalı */}
      {waybillModalOpen && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.55)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: 16,
          }}
        >
          <div className="card" style={{ maxWidth: 460, width: '100%' }}>
            <h2 style={{ marginTop: 0 }}>🧾 İrsaliye Bilgisi Düzenle</h2>
            <form onSubmit={handleUpdateWaybill}>
              <div className="field">
                <label>İrsaliye Numarası</label>
                <input
                  value={waybillInput}
                  onChange={(e) => setWaybillInput(e.target.value)}
                  placeholder="Örn. IRS-2026-0042"
                />
              </div>
              <div className="field">
                <label>Düzenleme Notu</label>
                <input
                  value={waybillNote}
                  onChange={(e) => setWaybillNote(e.target.value)}
                  placeholder="Örn. Manuel eklenen ürün irsaliyeye eklendi"
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
                <button type="button" onClick={() => setWaybillModalOpen(false)}>Vazgeç</button>
                <button type="submit" className="primary" disabled={busy}>Kaydet</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Alternatif Barkod Bağlama Modalı */}
      {altBarcodeModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.55)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: 16,
          }}
        >
          <div className="card" style={{ maxWidth: 480, width: '100%' }}>
            <h2 style={{ marginTop: 0 }}>+ Alternatif Barkod Bağla</h2>
            <p className="muted" style={{ fontSize: 13 }}>
              <strong>{altBarcodeModal.productName}</strong> kaleminin varyantına yeni bir EAN / barkod tanımlayarak dış kabulcünün okuttuğu ürünün eşleşmesini sağlayın.
            </p>
            <form onSubmit={handleBindAltBarcode}>
              <div className="field">
                <label>Yeni / Alternatif Barkod *</label>
                <input
                  value={altBarcodeModal.barcode}
                  onChange={(e) => setAltBarcodeModal({ ...altBarcodeModal, barcode: e.target.value })}
                  placeholder="Dış kabulcünün okuttuğu barkod…"
                  required
                />
              </div>
              <div className="field">
                <label>Not (opsiyonel)</label>
                <input
                  value={altBarcodeModal.note}
                  onChange={(e) => setAltBarcodeModal({ ...altBarcodeModal, note: e.target.value })}
                  placeholder="Örn. Yeni parti ambalaj barkodu"
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
                <button type="button" onClick={() => setAltBarcodeModal(null)}>Vazgeç</button>
                <button type="submit" className="primary" disabled={busy || !altBarcodeModal.barcode.trim()}>
                  Barkodu Bağla
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Satın Alma İkame Onay Modalı */}
      {approveSubModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.55)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: 16,
          }}
        >
          <div className="card" style={{ maxWidth: 500, width: '100%' }}>
            <h2 style={{ marginTop: 0 }}>↔ Eksik Kalem İçin İkame Onayla</h2>
            <p className="muted" style={{ fontSize: 13 }}>
              <strong>{approveSubModal.productName}</strong> yerine dış kabulcünün ikame ürün alabilmesi için barkod ve detayları onaylayın.
            </p>
            <form onSubmit={handleApproveSubstitution}>
              <div className="field">
                <label>İkame Ürün Barkodu *</label>
                <input
                  value={approveSubModal.offeredBarcode}
                  onChange={(e) => setApproveSubModal({ ...approveSubModal, offeredBarcode: e.target.value })}
                  placeholder="İkame ürünün EAN / barkodu"
                  required
                />
              </div>
              <div className="field">
                <label>İkame Ürün Adı</label>
                <input
                  value={approveSubModal.offeredName}
                  onChange={(e) => setApproveSubModal({ ...approveSubModal, offeredName: e.target.value })}
                  placeholder="Katalogda yoksa geçici ürün adı"
                />
              </div>
              <div style={{ display: 'flex', gap: 10 }}>
                <div className="field" style={{ flex: 1 }}>
                  <label>Adet *</label>
                  <input
                    type="number"
                    min={1}
                    value={approveSubModal.qty}
                    onChange={(e) => setApproveSubModal({ ...approveSubModal, qty: Math.max(1, Number(e.target.value) || 1) })}
                    required
                  />
                </div>
                {canViewCost && (
                  <div className="field" style={{ flex: 1 }}>
                    <label>İkame Birim Maliyet (₺)</label>
                    <input
                      type="number"
                      step="0.01"
                      min={0}
                      value={approveSubModal.offeredPrice}
                      onChange={(e) => setApproveSubModal({ ...approveSubModal, offeredPrice: e.target.value })}
                      placeholder="Opsiyonel"
                    />
                  </div>
                )}
              </div>
              <div className="field">
                <label>Satın Alma Notu</label>
                <input
                  value={approveSubModal.note}
                  onChange={(e) => setApproveSubModal({ ...approveSubModal, note: e.target.value })}
                />
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
                <button type="button" onClick={() => setApproveSubModal(null)}>Vazgeç</button>
                <button type="submit" className="primary" disabled={busy || !approveSubModal.offeredBarcode.trim()}>
                  İkameyi Onayla
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* +1 Fazlalık Ürün Çözümleme Modalı */}
      {extraResolveModal && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            background: 'rgba(15, 23, 42, 0.55)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 9999,
            padding: 16,
          }}
        >
          <div className="card" style={{ maxWidth: 520, width: '100%' }}>
            <h2 style={{ marginTop: 0 }}>Manuel Olarak Eklenen Ürünü Çözümle</h2>
            <p className="muted" style={{ fontSize: 13 }}>
              <span className="code-pill">{extraResolveModal.erpSerial}</span> ·{' '}
              <strong>{extraResolveModal.productName}</strong>
              {extraResolveModal.barcodeCode ? ` (${extraResolveModal.barcodeCode})` : ''}
            </p>
            <form onSubmit={handleResolveExtraUnit}>
              <div className="field">
                <label>Yapılacak İşlem *</label>
                <select
                  value={extraResolveModal.action}
                  onChange={(e) =>
                    setExtraResolveModal({
                      ...extraResolveModal,
                      action: e.target.value as 'INCLUDE_IN_WAYBILL' | 'LINK_AS_ALTERNATE' | 'LINK_AS_SUBSTITUTE' | 'ASSIGN_CARD_WORK',
                    })
                  }
                >
                  <option value="INCLUDE_IN_WAYBILL">İrsaliyeye +1 Olarak Dahil Et (Alım Kalemi Ekle / Güncelle)</option>
                  <option value="LINK_AS_ALTERNATE">Eksik Kaleme Alternatif Barkod Olarak Bağla</option>
                  <option value="LINK_AS_SUBSTITUTE">Eksik Kalem Yerine İkame Olarak Onayla</option>
                  <option value="ASSIGN_CARD_WORK">Yeni Ürün Kartı Tamamlama Görevi Ata</option>
                </select>
              </div>

              {(extraResolveModal.action === 'LINK_AS_ALTERNATE' || extraResolveModal.action === 'LINK_AS_SUBSTITUTE') && (
                <div className="field">
                  <label>Bağlanacak Kalem *</label>
                  <select
                    value={extraResolveModal.targetItemId}
                    onChange={(e) => setExtraResolveModal({ ...extraResolveModal, targetItemId: e.target.value })}
                    required
                  >
                    <option value="">Kalem seçin…</option>
                    {plannedItems.map((i) => (
                      <option key={i.id} value={i.id}>
                        {i.variant.product.name} ({i.variant.sku}) · Okutulan: {i.receivedQty}/{i.expectedQty}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {extraResolveModal.action === 'INCLUDE_IN_WAYBILL' && (
                <>
                  <div className="field">
                    <label>İrsaliye No</label>
                    <input
                      value={extraResolveModal.waybillNo}
                      onChange={(e) => setExtraResolveModal({ ...extraResolveModal, waybillNo: e.target.value })}
                      placeholder="Örn. IRS-2026-0042"
                    />
                  </div>
                  {canViewCost && (
                    <div className="field">
                      <label>Birim Maliyet (₺)</label>
                      <input
                        type="number"
                        step="0.01"
                        min={0}
                        value={extraResolveModal.costPrice}
                        onChange={(e) => setExtraResolveModal({ ...extraResolveModal, costPrice: e.target.value })}
                        placeholder="Varsayılan veya yeni birim maliyet"
                      />
                    </div>
                  )}
                </>
              )}

              {extraResolveModal.action === 'ASSIGN_CARD_WORK' && (
                <div className="field">
                  <label>Kartı Tamamlayacak Personel</label>
                  <select
                    value={extraResolveModal.assigneeId}
                    onChange={(e) => setExtraResolveModal({ ...extraResolveModal, assigneeId: e.target.value })}
                  >
                    <option value="">Katalog havuzu / seçiniz…</option>
                    {(cardStaffQ.data ?? []).map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.fullName}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="field">
                <label>Açıklama / Not</label>
                <input
                  value={extraResolveModal.note}
                  onChange={(e) => setExtraResolveModal({ ...extraResolveModal, note: e.target.value })}
                  placeholder="İşlem açıklaması…"
                />
              </div>

              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, marginTop: 12 }}>
                <button type="button" onClick={() => setExtraResolveModal(null)}>Vazgeç</button>
                <button type="submit" className="primary" disabled={busy}>
                  {busy ? 'Kaydediliyor…' : 'İşlemi Uygula'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {manualAddModal && (
        <div className="modal-backdrop" onClick={() => setManualAddModal(null)}>
          <div className="modal" style={{ maxWidth: 460, width: '95%' }} onClick={(e) => e.stopPropagation()}>
            <h2>Siparişe Manuel Ürün Ekle</h2>
            <p className="muted" style={{ fontSize: 12.5 }}>
              Kenara ayrılan bu ürün sipariş kalemi olarak partiye eklenir (Manuel olarak eklendi).
            </p>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                runAction(async () => {
                  await api<{ productName: string; addedQty: number }>(
                    `/workflow/batches/${b.id}/manual-add-item`,
                    {
                      method: 'POST',
                      body: JSON.stringify({
                        barcode: manualAddModal.barcode,
                        tripId: manualAddModal.tripId || undefined,
                        qty: Number(manualAddModal.qty) || 1,
                        costPrice: manualAddModal.costPrice.trim()
                          ? Number(manualAddModal.costPrice)
                          : undefined,
                        note: manualAddModal.note.trim() || undefined,
                      }),
                    },
                  );
                  setManualAddModal(null);
                }, 'Ürün siparişe manuel olarak eklendi.');
              }}
            >
              <div className="field">
                <label>Barkod</label>
                <input
                  className="mono"
                  readOnly
                  value={manualAddModal.barcode}
                  style={{ background: 'var(--surface-subtle)' }}
                />
              </div>
              {manualAddModal.productName && (
                <div className="field">
                  <label>Katalogdaki Ürün Kartı</label>
                  <div style={{ fontWeight: 600, fontSize: 13 }}>{manualAddModal.productName}</div>
                </div>
              )}
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                <div className="field">
                  <label>Eklenecek Adet *</label>
                  <input
                    type="number"
                    min={1}
                    required
                    value={manualAddModal.qty}
                    onChange={(e) => setManualAddModal({ ...manualAddModal, qty: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label>Birim Maliyet (TL, Opsiyonel)</label>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={manualAddModal.costPrice}
                    onChange={(e) =>
                      setManualAddModal({ ...manualAddModal, costPrice: e.target.value })
                    }
                    placeholder="Örn: 1250"
                  />
                </div>
              </div>
              <div className="field">
                <label>Açıklama / Not</label>
                <input
                  value={manualAddModal.note}
                  onChange={(e) => setManualAddModal({ ...manualAddModal, note: e.target.value })}
                  placeholder="Siparişe dahil edilme notu…"
                />
              </div>
              <div className="modal-actions">
                <button type="button" onClick={() => setManualAddModal(null)}>
                  Vazgeç
                </button>
                <button type="submit" className="primary" disabled={busy}>
                  {busy ? 'Ekleniyor…' : '+ Siparişe Ekle'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {subFromNotFoundModal && (() => {
        const openTargets = b.items.filter(
          (i) => !i.isCancelled && i.itemKind !== 'SUBSTITUTE' && Math.max(0, i.expectedQty - i.receivedQty) > 0,
        );
        const selectedTarget = openTargets.find((i) => i.id === subFromNotFoundModal.originalItemId) ?? openTargets[0];
        const maxQty = selectedTarget ? Math.max(1, selectedTarget.expectedQty - selectedTarget.receivedQty) : 1;
        return (
          <div className="modal-backdrop" onClick={() => setSubFromNotFoundModal(null)}>
            <div className="modal" style={{ maxWidth: 500, width: '95%' }} onClick={(e) => e.stopPropagation()}>
              <h2>Kenara Ayrılan Ürünü İkame Olarak Al</h2>
              <p className="muted" style={{ fontSize: 12.5 }}>
                Sipariş listesinde gelmeyen/eksik bir kalem yerine bu kenara ayrılan ürünü ikame olarak seçip partiye dahil edin.
              </p>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!subFromNotFoundModal.originalItemId) return;
                  runAction(async () => {
                    await api(`/workflow/batches/${b.id}/items/${subFromNotFoundModal.originalItemId}/approve-substitution`, {
                      method: 'POST',
                      body: JSON.stringify({
                        offeredBarcode: subFromNotFoundModal.barcode,
                        offeredName: subFromNotFoundModal.productName || undefined,
                        qty: Number(subFromNotFoundModal.qty) || 1,
                        offeredPrice: subFromNotFoundModal.offeredPrice.trim()
                          ? Number(subFromNotFoundModal.offeredPrice)
                          : undefined,
                        note: subFromNotFoundModal.note.trim() || undefined,
                      }),
                    });
                    setSubFromNotFoundModal(null);
                  }, 'İkame ürün onaylandı ve siparişe eklendi.');
                }}
              >
                <div className="field">
                  <label>Kenara Ayrılan Ürün Barkodu</label>
                  <input
                    className="mono"
                    readOnly
                    value={subFromNotFoundModal.barcode}
                    style={{ background: 'var(--surface-subtle)' }}
                  />
                </div>
                {subFromNotFoundModal.productName && (
                  <div className="field">
                    <label>Katalogdaki Ürün</label>
                    <div style={{ fontWeight: 600, fontSize: 13 }}>{subFromNotFoundModal.productName}</div>
                  </div>
                )}
                <div className="field">
                  <label>Yerine Alınacak Sipariş Kalemi (Bulunamayan / Eksik Ürün) *</label>
                  {openTargets.length === 0 ? (
                    <div className="alert error" style={{ fontSize: 12.5 }}>
                      Bu partide henüz teslim alınmamış (bekleyen/eksik) sipariş kalemi kalmadı.
                    </div>
                  ) : (
                    <select
                      required
                      value={subFromNotFoundModal.originalItemId}
                      onChange={(e) =>
                        setSubFromNotFoundModal({ ...subFromNotFoundModal, originalItemId: e.target.value })
                      }
                    >
                      {openTargets.map((i) => (
                        <option key={i.id} value={i.id}>
                          {i.variant.product.name} ({i.barcodeCode}) — Kalan: {Math.max(0, i.expectedQty - i.receivedQty)} / {i.expectedQty}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
                  <div className="field">
                    <label>İkame Adedi *</label>
                    <input
                      type="number"
                      min={1}
                      max={maxQty}
                      required
                      value={subFromNotFoundModal.qty}
                      onChange={(e) => setSubFromNotFoundModal({ ...subFromNotFoundModal, qty: e.target.value })}
                    />
                  </div>
                  <div className="field">
                    <label>İkame Birim Fiyatı (TL, Opsiyonel)</label>
                    <input
                      type="number"
                      min={0}
                      step="0.01"
                      value={subFromNotFoundModal.offeredPrice}
                      onChange={(e) =>
                        setSubFromNotFoundModal({ ...subFromNotFoundModal, offeredPrice: e.target.value })
                      }
                      placeholder="Örn: 1250"
                    />
                  </div>
                </div>
                <div className="field">
                  <label>Not (Opsiyonel)</label>
                  <input
                    value={subFromNotFoundModal.note}
                    onChange={(e) => setSubFromNotFoundModal({ ...subFromNotFoundModal, note: e.target.value })}
                    placeholder="İkame onay açıklaması…"
                  />
                </div>
                <div className="modal-actions">
                  <button type="button" onClick={() => setSubFromNotFoundModal(null)}>
                    Vazgeç
                  </button>
                  <button
                    type="submit"
                    className="primary"
                    disabled={busy || openTargets.length === 0 || !subFromNotFoundModal.originalItemId}
                  >
                    {busy ? 'Kaydediliyor…' : '⇄ İkameyi Onayla'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}

      {overageSubModal && (() => {
        const openTargets = b.items.filter(
          (i) =>
            i.id !== overageSubModal.sourceItemId &&
            !i.isCancelled &&
            i.itemKind !== 'SUBSTITUTE' &&
            Math.max(0, i.expectedQty - i.receivedQty) > 0,
        );
        const selectedTarget = openTargets.find((i) => i.id === overageSubModal.targetItemId) ?? openTargets[0];
        const maxQty = Math.min(
          overageSubModal.overageQty,
          selectedTarget ? Math.max(1, selectedTarget.expectedQty - selectedTarget.receivedQty) : 1,
        );
        return (
          <div className="modal-backdrop" onClick={() => setOverageSubModal(null)}>
            <div className="modal" style={{ maxWidth: 500, width: '95%' }} onClick={(e) => e.stopPropagation()}>
              <h2>Fazla Gelen Ürünü İkame Olarak Ata</h2>
              <p className="muted" style={{ fontSize: 12.5 }}>
                <strong>{overageSubModal.sourceName}</strong> ({overageSubModal.sourceBarcode}) kaleminden{' '}
                <strong>{overageSubModal.overageQty} adet</strong> fazla teslim alındı. Eksik/alınamayan bir kalemin yerine ikame olarak atayabilirsiniz.
              </p>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!overageSubModal.targetItemId) return;
                  runAction(async () => {
                    await api(
                      `/workflow/batches/${b.id}/items/${overageSubModal.sourceItemId}/assign-overage-substitute`,
                      {
                        method: 'POST',
                        body: JSON.stringify({
                          targetItemId: overageSubModal.targetItemId,
                          qty: Number(overageSubModal.qty) || 1,
                          note: overageSubModal.note.trim() || undefined,
                        }),
                      },
                    );
                    setOverageSubModal(null);
                  }, 'Fazla gelen ürün eksik kaleme ikame olarak atandı.');
                }}
              >
                <div className="field">
                  <label>Yerine Atanacak Eksik / Alınamayan Kalem *</label>
                  {openTargets.length === 0 ? (
                    <div className="alert error" style={{ fontSize: 12.5 }}>
                      Bu partide henüz teslim alınmamış (eksik) başka bir kalem kalmadı.
                    </div>
                  ) : (
                    <select
                      required
                      value={overageSubModal.targetItemId}
                      onChange={(e) =>
                        setOverageSubModal({ ...overageSubModal, targetItemId: e.target.value })
                      }
                    >
                      {openTargets.map((i) => (
                        <option key={i.id} value={i.id}>
                          {i.variant.product.name} ({i.barcodeCode}) — Kalan: {Math.max(0, i.expectedQty - i.receivedQty)} / {i.expectedQty}
                        </option>
                      ))}
                    </select>
                  )}
                </div>
                <div className="field">
                  <label>Atanacak Adet *</label>
                  <input
                    type="number"
                    min={1}
                    max={maxQty}
                    required
                    value={overageSubModal.qty}
                    onChange={(e) => setOverageSubModal({ ...overageSubModal, qty: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label>Not (Opsiyonel)</label>
                  <input
                    value={overageSubModal.note}
                    onChange={(e) => setOverageSubModal({ ...overageSubModal, note: e.target.value })}
                    placeholder="İkame atama notu…"
                  />
                </div>
                <div className="modal-actions">
                  <button type="button" onClick={() => setOverageSubModal(null)}>
                    Vazgeç
                  </button>
                  <button
                    type="submit"
                    className="primary"
                    disabled={busy || openTargets.length === 0 || !overageSubModal.targetItemId}
                  >
                    {busy ? 'Atanıyor…' : '⇄ İkame Olarak Ata'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        );
      })()}

      {directPrintLabels && (
        <LabelPrintModal
          labels={directPrintLabels}
          onClose={() => setDirectPrintLabels(null)}
        />
      )}
    </>
  );
}
