import { FormEvent, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiForm, ApiError, tokens } from '../api';
import type { Me } from '../App';
import { CategoryPath } from '../components/CategoryPath';
import { BARCODE_TYPE_TR, BATCH_ITEM_RESOLUTION_TR, BATCH_STAGE_TR, DOCUMENT_TYPE_TR, PersonRef, STATUS_TR, TRIP_STATUS_TR, UNIT_STATUS_TR } from '../types';

interface StaffOption {
  id: string;
  fullName: string;
  roles: string[];
}

interface BatchDetail {
  id: string;
  referenceNo: string;
  supplierName: string | null;
  waybillNo: string | null;
  sourceFile: string | null;
  status: string;
  stage: string;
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
    needsProductCard: boolean;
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
  }[];
  trips: {
    id: string;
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
    receiverAcceptedAt: string | null;
    goodsReceiveCompletedAt: string | null;
    completionNote: string | null;
    assignedTo: PersonRef | null;
    assignedBy: PersonRef | null;
    handedOverTo: PersonRef | null;
    counts: { preAccepted: number; goodsReceived: number; waitingGoodsReceipt: number };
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
  PRE_ACCEPT_EXTRA: 'Dış kabulde fazlalık ürün (+) eklendi',
  PRE_ACCEPT_ALT_BARCODE: 'Dış kabulde alternatif barkod eşleştirildi',
  TRIP_ITEM_SHORTAGE: 'Dış kabulde ürün eksik / alınamadı bildirildi',
  TRIP_SUBSTITUTION_REJECTED: 'Tedarikçi muadil ürün teklifi reddedildi',
  TRIP_ITEM_SUBSTITUTED: 'Eksik ürün yerine muadil / ikame ürün alındı',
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

  const canAssign = me.permissions.includes('batch.assign') || me.permissions.includes('user.manage');
  const canEditCatalog = me.permissions.includes('catalog.write');
  const canWriteDocs = me.permissions.includes('document.write');

  const nav = useNavigate();

  const handleDeleteBatch = async () => {
    if (!b) return;
    const ok = window.confirm(
      `"${b.referenceNo}" numaralı alım partisini tamamen silmek istediğinize emin misiniz?\n\nBu işlem partiye ait kalemleri ve kayıtları silecektir.`,
    );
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
  });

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

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['workflow-batch', id] });
    qc.invalidateQueries({ queryKey: ['workflow-batches'] });
    qc.invalidateQueries({ queryKey: ['my-tasks'] });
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
  const isAssignee = b.assignedTo?.id === me.id || me.permissions.includes('user.manage');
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

  const steps = [
    { label: '1. Satın Alma', sub: b.purchasedBy?.name ?? '—', done: true, active: sIdx === 0 },
    { label: '2. Yönlendirme', sub: b.assignedTo?.name ?? 'Bekliyor', done: sIdx >= 2, active: sIdx === 1 },
    {
      label: '3. Ürün Kartları',
      sub: b.cardWorkCompletedAt ? 'Tamamlandı' : b.cardWorkStartedAt ? 'Hazırlanıyor' : 'Bekliyor',
      done: sIdx >= 3,
      active: sIdx === 2,
    },
    { label: '4. Dış Kabul', sub: `${b.trips.length} sefer`, done: sIdx >= 5, active: sIdx === 3 || sIdx === 4 },
    { label: '5. Yolda', sub: sIdx >= 5 ? 'Araçta / Depoya ulaştı' : 'Bekliyor', done: sIdx >= 6, active: sIdx === 5 },
    { label: '6. İç Kabul', sub: sIdx === 7 ? 'Depoda' : 'Bekliyor', done: sIdx === 7, active: sIdx === 6 },
  ];

  const plannedItems = b.items.filter((i) => !i.replacesItemId);
  const totalExpected = b.summaryCounts?.plannedExpected ?? plannedItems.reduce((s, i) => s + i.expectedQty, 0);
  const totalPre = b.summaryCounts?.plannedReceived ?? plannedItems.reduce((s, i) => s + i.receivedQty, 0);
  const totalGoods = b.summaryCounts?.plannedGoodsReceived ?? plannedItems.reduce((s, i) => s + i.goodsReceivedQty, 0);
  const totalShortage = b.summaryCounts?.plannedShortage ?? plannedItems.reduce((s, i) => s + (i.shortageQty ?? 0), 0);
  const extraCount = b.summaryCounts?.extraCount ?? (b.extraUnits?.length ?? 0);
  const subCount = b.summaryCounts?.substituteCount ?? 0;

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

  const handleDeleteBatchItem = async (itemId: string, name: string) => {
    if (!id) return;
    if (!window.confirm(`"${name}" kalemini listeden silmek istediğinize emin misiniz?`)) return;
    await runAction(
      () => api(`/workflow/batches/${id}/items/${itemId}`, { method: 'DELETE' }),
      'Parti kalemi listeden silindi.',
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
            {extraCount > 0 ? ` · +${extraCount} fazlalık` : ''}
          </p>
        </div>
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
              <label>Belgenin Yönlendirildiği Kişi</label>
              <div className="meta-value">{b.assignedTo?.name ?? 'Henüz yönlendirilmedi'}</div>
              <div className="muted" style={{ fontSize: 12 }}>
                {b.assignedAt ? `Yönlendirme: ${fmt(b.assignedAt)}` : ''}
                {b.assignmentAcceptedAt ? ` · Kabul: ${fmt(b.assignmentAcceptedAt)}` : ''}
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

      {/* Dış Kabul & Teslimat Bilgilendirme Banner'ı */}
      {b.stage === 'CARDS_DONE' && totalPre < totalExpected && (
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
                <button
                  className="primary"
                  onClick={() => {
                    setDestinationName(b.supplierName ? `${b.supplierName} Deposu` : '');
                    setTripOpen(true);
                  }}
                >
                  🚚 Dış Kabul Seferi Aç
                </button>
                <button
                  onClick={() => {
                    setDestinationName('Tech City İç Kabul Deposu (Kapıda Teslim)');
                    setTripOpen(true);
                  }}
                >
                  📥 Doğrudan İç Kabul Yap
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
          {canAssign && b.cardWorkCompletedAt && totalPre < totalExpected && (
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                className="primary"
                onClick={() => {
                  setDestinationName(b.supplierName ? `${b.supplierName} Deposu` : '');
                  setTripOpen((v) => !v);
                }}
              >
                {tripOpen ? 'Kapat' : '+ Dış Kabul Seferi Görevlendir'}
              </button>
              <button
                onClick={() => {
                  setDestinationName('Tech City İç Kabul Deposu (Kapıda Teslim)');
                  setTripOpen(true);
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
          <table>
            <thead>
              <tr>
                <th>Görevli &amp; Gidilen Yer</th>
                <th>Zaman Kayıtları</th>
                <th>Ürün Sayısı</th>
                <th>Depo Teslimi</th>
                <th>Durum</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {b.trips.map((t) => (
                <tr key={t.id}>
                  <td>
                    <div style={{ fontWeight: 600 }}>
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
                    <div>Dış kabul: {fmt(t.preAcceptStartedAt)} → {fmt(t.preAcceptCompletedAt)}</div>
                    <div>Depoya geliş: <strong>{fmt(t.arrivedAtWarehouseAt)}</strong></div>
                  </td>
                  <td style={{ fontSize: 12.5 }}>
                    <div>{t.counts.preAccepted} dış kabul</div>
                    <div className="muted">{t.counts.goodsReceived} iç kabul</div>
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
        )}
      </div>

      {/* Parti Kalemleri */}
      <div className="card flush">
        <div className="card-header">
          <h2>Alım Listesi Kalemleri ({plannedItems.length} planlanan{b.items.length > plannedItems.length ? ` + ${b.items.length - plannedItems.length} ikame` : ''})</h2>
        </div>
        <table>
          <thead>
            <tr>
              <th>Ürün Kartı &amp; Kategori</th>
              <th>SKU</th>
              <th>Barkod</th>
              <th>Beklenen</th>
              <th>Dış Kabul / Eksik</th>
              <th>İç Kabul</th>
              <th>Durum / İkame</th>
              {canEditCatalog && <th>İşlem</th>}
            </tr>
          </thead>
          <tbody>
            {b.items.map((item) => {
              const canEditLine = canEditCatalog && item.goodsReceivedQty === 0;
              return (
                <tr key={item.id} style={item.replacesItemId ? { background: '#eff6ff' } : item.shortageQty > 0 ? { background: '#fff7ed' } : undefined}>
                  <td>
                    <Link to={`/urunler/${item.variant.product.id}`}>{item.variant.product.name}</Link>
                    <CategoryPath categoryPath={item.variant.product.categoryPath} style={{ marginTop: 2 }} />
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
                            {s.priceDiff !== null && ` · Fark: ${s.priceDiff >= 0 ? '+' : ''}${s.priceDiff.toLocaleString('tr-TR')} ₺`}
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
                    <strong>{item.receivedQty}</strong>
                    {item.shortageQty > 0 && (
                      <div style={{ fontSize: 11.5, color: '#b91c1c', fontWeight: 600 }}>
                        Alınamadı: {item.shortageQty}
                      </div>
                    )}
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
                            disabled={busy}
                            onClick={() => handleDeleteBatchItem(item.id, item.variant.product.name)}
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

      {/* Fazlalık Ürünler (40/40 sayacından ayrı) */}
      {b.extraUnits && b.extraUnits.length > 0 && (
        <div className="card flush">
          <div className="card-header">
            <h2>Dış Kabulde Gelen Fazlalık Ürünler (+{b.extraUnits.length} · Planlanan {totalExpected} sayacından ayrı)</h2>
          </div>
          <table>
            <thead>
              <tr>
                <th>ERP Seri No</th>
                <th>Barkod</th>
                <th>Ürün Kartı</th>
                <th>Not</th>
                <th>Durum</th>
              </tr>
            </thead>
            <tbody>
              {b.extraUnits.map((u) => (
                <tr key={u.id}>
                  <td><span className="code-pill">{u.erpSerial}</span></td>
                  <td><span className="code-pill">{u.barcodeCode ?? u.sku}</span></td>
                  <td><Link to={`/urunler/${u.productId}`}>{u.productName}</Link></td>
                  <td className="muted" style={{ fontSize: 12.5 }}>{u.extraNote ?? '—'}</td>
                  <td><span className="badge DRAFT">{UNIT_STATUS_TR[u.status] ?? u.status}</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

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
                <div className="field" style={{ flex: 1 }}>
                  <label>Beklenen Birim Fiyat (₺)</label>
                  <input
                    type="number"
                    step="0.01"
                    min={0}
                    value={editItemModal.expectedUnitPrice}
                    onChange={(e) => setEditItemModal({ ...editItemModal, expectedUnitPrice: e.target.value })}
                    placeholder="Örn. 1499.90"
                  />
                </div>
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
    </>
  );
}
