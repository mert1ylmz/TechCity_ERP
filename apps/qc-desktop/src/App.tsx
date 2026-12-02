import React, { useEffect, useMemo, useState } from 'react';
import { api, AuthMe, getApiBaseUrl, getToken, resolveMediaUrl, setApiBaseUrl, setToken } from './api';
import { InteractivePartSchema } from './components/InteractivePartSchema';
import {
  DirectPrinterSettingsModal,
  LabelPrintModal,
  PrintableLabel,
  printLabelsDirectly,
} from './components/LabelPrintModal';
import { QcCardModal } from './components/QcCardModal';
import {
  checkUnitWarrantyRequired,
  computeGradeFromSteps,
  countQcWords,
  DEFAULT_QC_TREE,
  PartIssueStatus,
  QC_GRADE_DESC,
  QC_GRADES,
  QC_NOTE_MAX_WORDS,
  QC_RELEASE_STATUS_TR,
  QcDecisionTree,
  UNIT_STATUS_TR,
} from './qcTypes';
import { playScanBeep } from './utils/scanSound';

interface PersonRef {
  id: string;
  name: string;
  fullName?: string;
}

interface TransferRow {
  id: string;
  transferNo: string;
  status: string;
  handedOverAt?: string | null;
  acceptedAt?: string | null;
  handedOverBy?: PersonRef | null;
  handedOverTo?: PersonRef | null;
  items: Array<{
    id: string;
    unitId: string;
    erpSerial: string;
    barcodeCode: string;
    productName: string;
  }>;
}

interface QueueUnit {
  id: string;
  erpSerial: string;
  barcodeCode: string | null;
  status: string;
  isPriorityQc?: boolean;
  qcGrade: string | null;
  qcNotes: string | null;
  qcStartedAt?: string | null;
  qcCompletedAt?: string | null;
  warrantyNumber?: string | null;
  warrantyRequired?: boolean;
  inspectorName?: string | null;
  categoryPath?: string[];
  qcStartedBy?: { id: string; name: string } | null;
  qcCompletedBy?: { id: string; name: string } | null;
  latestTransfer?: {
    id: string;
    transferNo: string;
    handedOverAt?: string | null;
    acceptedAt?: string | null;
    handedOverByName?: string | null;
    acceptedByName?: string | null;
  } | null;
  pendingRelease?: {
    id: string;
    releaseNo: string;
    releasedAt?: string | null;
    releasedByName?: string | null;
    receivedByName?: string | null;
  } | null;
  variant: {
    sku: string;
    product: { id: string; name: string; model?: string | null; categoryId?: string | null; brandId?: string | null };
    barcodes: Array<{ code: string }>;
  };
}

interface ReleaseRow {
  id: string;
  releaseNo: string;
  status: string;
  releasedAt: string;
  acceptedAt?: string | null;
  note?: string | null;
  releasedBy?: { id: string; name: string } | null;
  receivedBy?: { id: string; name: string } | null;
  itemCount: number;
}

interface ReturnRow {
  id: string;
  transferNo: string;
  status: string;
  note?: string | null;
  createdAt: string;
  acceptedAt?: string | null;
  fromUserId?: string;
  toUserId?: string;
  fromName: string;
  toName: string;
  items: Array<{ unitId: string; erpSerial: string; unitStatus?: string; productName: string; locationCode?: string | null }>;
}

interface CheckpointTemplate {
  id: string;
  title: string;
  productId?: string | null;
  categoryId: string | null;
  brandId: string | null;
  isActive: boolean;
}

interface ReassignVariantHit {
  variantId: string;
  sku: string;
  productId: string;
  productName: string;
  model: string | null;
  imageUrl: string | null;
  primaryBarcode: string;
  barcodes: string[];
}

interface StaffMember {
  id: string;
  fullName: string;
  roles: string[];
}

interface QcBenchmark {
  myAvgSeconds: number;
  myCompletedCount: number;
  teamAvgSeconds: number;
  teamCompletedCount: number;
}

interface CompleteRes {
  unit: QueueUnit;
  relabelRequired: boolean;
  labelPayload: PrintableLabel;
}

type TabKey = 'handover' | 'inspect' | 'release' | 'eod_return';

function formatDuration(sec: number): string {
  if (!sec || sec <= 0) return '—';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m} dk ${s} sn` : `${s} sn`;
}

function fmtDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('tr-TR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

export function App() {
  const [me, setMe] = useState<AuthMe | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [apiUrl, setApiUrl] = useState(getApiBaseUrl());
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [tab, setTab] = useState<TabKey>('inspect');

  const [transfers, setTransfers] = useState<TransferRow[]>([]);
  const [queue, setQueue] = useState<QueueUnit[]>([]);
  const [releases, setReleases] = useState<ReleaseRow[]>([]);
  const [returns, setReturns] = useState<ReturnRow[]>([]);
  const [whStaff, setWhStaff] = useState<StaffMember[]>([]);
  const [checkpoints, setCheckpoints] = useState<CheckpointTemplate[]>([]);
  const [benchmark, setBenchmark] = useState<QcBenchmark | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Modals
  const [printLabels, setPrintLabels] = useState<PrintableLabel[] | null>(null);
  const [printerSettingsOpen, setPrinterSettingsOpen] = useState(false);
  const [selectedCardSerial, setSelectedCardSerial] = useState<string | null>(null);

  // Handover mandatory serial scan state
  const [handoverScans, setHandoverScans] = useState<Record<string, string[]>>({});
  const [handoverScanInputs, setHandoverScanInputs] = useState<Record<string, string>>({});

  // Tab 2: Web QualityControl Tab 2 ile birebir muayene state'i
  const [scanInput, setScanInput] = useState('');
  const [activeUnit, setActiveUnit] = useState<QueueUnit | null>(null);
  const [qcStep, setQcStep] = useState<1 | 2 | 3>(1);
  const [boxStatus, setBoxStatus] = useState<'INTACT' | 'DAMAGED' | null>(null);
  const [schemaPartStatuses, setSchemaPartStatuses] = useState<Record<string, PartIssueStatus>>({});
  const [scratchLevel, setScratchLevel] = useState<'LIGHT' | 'DEEP'>('LIGHT');
  const [qcTree, setQcTree] = useState<QcDecisionTree>(DEFAULT_QC_TREE);
  const [grade, setGrade] = useState<string>('A');
  const [notes, setNotes] = useState('');
  const [warrantyNumber, setWarrantyNumber] = useState('');

  // Tab 2: Ürün / EAN / SKU Değiştirme Modalı
  const [reassignOpen, setReassignOpen] = useState(false);
  const [reassignQuery, setReassignQuery] = useState('');
  const [reassignSearching, setReassignSearching] = useState(false);
  const [reassignResults, setReassignResults] = useState<ReassignVariantHit[]>([]);
  const [selectedTargetVariant, setSelectedTargetVariant] = useState<ReassignVariantHit | null>(null);
  const [reassignReason, setReassignReason] = useState('');
  const [reassignBusy, setReassignBusy] = useState(false);

  // Warehouse Release state
  const [selectedReleaseIds, setSelectedReleaseIds] = useState<string[]>([]);
  const [releaseReceiverId, setReleaseReceiverId] = useState('');
  const [releaseNote, setReleaseNote] = useState('');

  // End-of-day Return state
  const [selectedEodIds, setSelectedEodIds] = useState<string[]>([]);
  const [eodScanInput, setEodScanInput] = useState('');
  const [eodReceiverId, setEodReceiverId] = useState('');
  const [eodNote, setEodNote] = useState('Gün sonu kalan ürün iadesi');
  const [returnScanMap, setReturnScanMap] = useState<Record<string, string[]>>({});
  const [returnAcceptInput, setReturnAcceptInput] = useState<Record<string, string>>({});

  const perms = useMemo(() => new Set(me?.permissions ?? []), [me?.permissions]);
  const canHandover = perms.has('warehouse.handover') || perms.has('user.manage');
  const canWriteQc = perms.has('qc.write') || perms.has('user.manage');

  const loadData = async () => {
    try {
      const [trRes, qRes, relRes, retRes, staffRes, bmRes, cpRes] = await Promise.all([
        api<TransferRow[]>('/qc/transfers'),
        api<QueueUnit[]>('/qc/queue'),
        api<ReleaseRow[]>('/qc/releases').catch(() => [] as ReleaseRow[]),
        api<ReturnRow[]>('/qc/returns').catch(() => [] as ReturnRow[]),
        api<StaffMember[]>('/workflow/staff?permission=warehouse.handover').catch(() => [] as StaffMember[]),
        api<QcBenchmark>('/qc/my-benchmark').catch(() => null),
        api<CheckpointTemplate[]>('/qc/checkpoints').catch(() => [] as CheckpointTemplate[]),
      ]);
      setTransfers(trRes);
      setQueue(qRes);
      setReleases(relRes);
      setReturns(retRes);
      setWhStaff(staffRes);
      setCheckpoints(cpRes);
      if (staffRes.length > 0) {
        setReleaseReceiverId((prev) => prev || staffRes[0].id);
        setEodReceiverId((prev) => prev || staffRes[0].id);
      }
      if (bmRes) setBenchmark(bmRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Veriler yüklenemedi');
    }
  };

  useEffect(() => {
    const token = getToken();
    if (!token) {
      setAuthLoading(false);
      return;
    }
    api<AuthMe>('/auth/me')
      .then((user) => {
        setMe(user);
        return loadData();
      })
      .catch(() => {
        setToken(null, null);
        setMe(null);
      })
      .finally(() => setAuthLoading(false));
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      setApiBaseUrl(apiUrl.trim());
      const res = await api<{ accessToken: string; refreshToken?: string }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim(), password }),
      });
      setToken(res.accessToken, res.refreshToken ?? null);
      const user = await api<AuthMe>('/auth/me');
      setMe(user);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Giriş başarısız');
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = () => {
    setToken(null, null);
    setMe(null);
    setTransfers([]);
    setQueue([]);
    setReleases([]);
    setReturns([]);
    setCheckpoints([]);
    setActiveUnit(null);
  };

  const myPendingTransfers = useMemo(
    () =>
      transfers.filter(
        (t) =>
          t.status === 'PENDING_ACCEPTANCE' &&
          !t.transferNo.startsWith('IADE-') &&
          (!t.handedOverTo?.id || t.handedOverTo.id === me?.id),
      ),
    [transfers, me?.id],
  );

  const myInspectQueue = useMemo(
    () =>
      queue.filter(
        (u) =>
          (u.status === 'QC_PENDING' || u.status === 'QC_IN_PROGRESS') &&
          (!u.qcStartedBy || u.qcStartedBy.id === me?.id),
      ),
    [queue, me?.id],
  );

  const myReleaseQueue = useMemo(
    () => queue.filter((u) => u.status === 'QC_DONE_AWAITING_RELEASE' && !u.pendingRelease),
    [queue],
  );

  const pendingReturnUnitIds = useMemo(() => {
    const ids = new Set<string>();
    for (const r of returns) {
      if (r.status === 'PENDING_ACCEPTANCE') {
        for (const it of r.items) ids.add(it.unitId);
      }
    }
    return ids;
  }, [returns]);

  const myEodHoldings = useMemo(
    () =>
      queue.filter(
        (u) =>
          (u.status === 'QC_PENDING' || u.status === 'QC_IN_PROGRESS') &&
          (!u.qcStartedBy || u.qcStartedBy.id === me?.id),
      ),
    [queue, me?.id],
  );

  const recomputeGradeFromSteps = (
    nextTree: QcDecisionTree,
    nextBox: 'INTACT' | 'DAMAGED' | null = boxStatus,
    nextStatuses: Record<string, PartIssueStatus> = schemaPartStatuses,
    nextScratch: 'LIGHT' | 'DEEP' = scratchLevel,
  ) => {
    const { syncedTree, grade: worstGrade } = computeGradeFromSteps(
      nextTree,
      nextBox,
      nextStatuses,
      nextScratch,
    );
    setQcTree(syncedTree);
    setGrade(worstGrade);
  };

  const applyTreeAndSuggestGrade = (nextTree: QcDecisionTree) => {
    recomputeGradeFromSteps(nextTree);
  };

  const handleScanHandoverSerial = (tr: TransferRow) => {
    const raw = (handoverScanInputs[tr.id] ?? '').trim();
    if (!raw) return;
    setError(null);
    const matched = tr.items.find(
      (it) => it.erpSerial.trim().toLowerCase() === raw.toLowerCase(),
    );
    if (!matched) {
      void playScanBeep(false);
      setError(`${raw} seri numarası ${tr.transferNo} teslimatında bulunmuyor.`);
      return;
    }
    const cleanSerial = matched.erpSerial.trim();
    const existing = handoverScans[tr.id] ?? [];
    if (existing.some((s) => s.trim().toLowerCase() === cleanSerial.toLowerCase())) {
      void playScanBeep(false);
      setError(`${cleanSerial} zaten okutuldu.`);
      setHandoverScanInputs((prev) => ({ ...prev, [tr.id]: '' }));
      return;
    }
    void playScanBeep(true);
    setHandoverScans((prev) => ({
      ...prev,
      [tr.id]: [...existing, cleanSerial],
    }));
    setHandoverScanInputs((prev) => ({ ...prev, [tr.id]: '' }));
  };

  const handleAcceptTransfer = async (tr: TransferRow) => {
    const scanned = handoverScans[tr.id] ?? [];
    if (scanned.length < tr.items.length) {
      setError(`Teslim almak için tüm ERP serilerini okutmalısınız (${scanned.length}/${tr.items.length}).`);
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api(`/qc/transfers/${tr.id}/accept`, { method: 'POST', body: JSON.stringify({}) });
      void playScanBeep(true);
      setNotice(`${tr.transferNo} teslim alındı. Ürünler muayene kuyruğuna aktarıldı.`);
      setHandoverScans((prev) => {
        const next = { ...prev };
        delete next[tr.id];
        return next;
      });
      await loadData();
    } catch (err) {
      void playScanBeep(false);
      setError(err instanceof Error ? err.message : 'Teslim alma başarısız');
    } finally {
      setBusy(false);
    }
  };

  const handleScanForQc = async (serialRaw?: string) => {
    const code = (serialRaw ?? scanInput).trim();
    if (!code) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api<QueueUnit | { unit: QueueUnit }>('/qc/scan', {
        method: 'POST',
        body: JSON.stringify({ erpSerial: code }),
      });
      const scannedUnit = 'unit' in res && res.unit ? res.unit : (res as QueueUnit);
      void playScanBeep(true);
      setActiveUnit(scannedUnit);
      setQcStep(1);
      setBoxStatus(null);
      setSchemaPartStatuses({});
      setScratchLevel('LIGHT');
      setQcTree(DEFAULT_QC_TREE);
      setGrade(scannedUnit.qcGrade || 'A');
      setNotes(scannedUnit.qcNotes ?? '');
      setWarrantyNumber(scannedUnit.warrantyNumber ?? '');
      setScanInput('');
      await loadData();
    } catch (err) {
      void playScanBeep(false);
      setError(err instanceof Error ? err.message : 'Seri okutma başarısız');
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteQc = async (e?: React.FormEvent) => {
    e?.preventDefault();
    if (!activeUnit) return;
    const trimmedNotes = notes.trim();
    const wc = countQcWords(trimmedNotes);
    if (!trimmedNotes) {
      setError('Kalite kontrol yorumu girilmesi zorunludur.');
      return;
    }
    if (wc > QC_NOTE_MAX_WORDS) {
      setError(`Kalite kontrol yorumu en fazla ${QC_NOTE_MAX_WORDS} kelime olabilir (şu an: ${wc} kelime).`);
      return;
    }
    const wReq = checkUnitWarrantyRequired(activeUnit);
    if (wReq && !warrantyNumber.trim()) {
      setError('Bu ürün grubu için garanti numarası girilmesi zorunludur (Robot Süpürge, Mutfak, Kahve/Espresso Makinesi, PC).');
      return;
    }

    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const unitProdId = activeUnit.variant?.product?.id ?? null;
      const unitCatId = activeUnit.variant?.product?.categoryId ?? null;
      const unitBrandId = activeUnit.variant?.product?.brandId ?? null;
      const matchingCheckpoints = checkpoints
        .filter((c) => {
          if (!c.isActive) return false;
          if (c.productId && c.productId !== unitProdId) return false;
          if (c.categoryId && unitCatId && c.categoryId !== unitCatId) return false;
          if (c.categoryId && !unitCatId) return false;
          if (c.brandId && unitBrandId && c.brandId !== unitBrandId) return false;
          if (c.brandId && !unitBrandId) return false;
          return true;
        })
        .map((c) => ({
          templateId: c.id,
          label: c.title,
          passed: true,
        }));

      const treeCheckpoints = [
        {
          label: `Kutu içeriği tam mı?${!qcTree.contentsComplete ? ` (Eksik: ${qcTree.missingPartNote || '-'} | İşlevi engelliyor mu: ${qcTree.missingBlocksFunction ? 'Evet' : 'Hayır'})` : ''}`,
          passed: qcTree.contentsComplete,
        },
        {
          label: `Kırık / eksik / çizik var mı?${qcTree.hasDamage ? ` (Hasarlı: ${qcTree.damagedPartNote || '-'} | İşlevi engelliyor mu: ${qcTree.damageBlocksFunction ? 'Evet' : 'Hayır'})` : ''}`,
          passed: !qcTree.hasDamage,
        },
        { label: 'Ürün elektrik alıyor mu?', passed: qcTree.powersOn },
        { label: 'Ürün işlevini yerine getiriyor mu?', passed: qcTree.functionsProperly },
      ];

      const res = await api<CompleteRes>(`/qc/units/${activeUnit.id}/complete`, {
        method: 'POST',
        body: JSON.stringify({
          grade,
          notes: trimmedNotes,
          warrantyNumber: warrantyNumber.trim() || undefined,
          checkpoints: [...treeCheckpoints, ...matchingCheckpoints],
        }),
      });
      void playScanBeep(true);
      setActiveUnit(null);
      setQcStep(1);
      setBoxStatus(null);
      setSchemaPartStatuses({});
      setScratchLevel('LIGHT');
      setQcTree(DEFAULT_QC_TREE);
      setNotes('');
      setWarrantyNumber('');
      setNotice(
        `${res.labelPayload.erpSerial} (${res.labelPayload.productName}) için Derece ${grade} kaydedildi. Çıkış onayı bekliyor.`,
      );
      await loadData();
      printLabelsDirectly([res.labelPayload]);
    } catch (err) {
      void playScanBeep(false);
      setError(err instanceof Error ? err.message : 'Muayene tamamlanamadı');
    } finally {
      setBusy(false);
    }
  };

  // Ürün / EAN / SKU Değiştirme Modalı
  const openReassignModal = () => {
    setReassignOpen(true);
    setReassignQuery('');
    setReassignResults([]);
    setSelectedTargetVariant(null);
    setReassignReason('');
  };

  const searchReassignVariants = async (queryText: string) => {
    setReassignQuery(queryText);
    const trimmed = queryText.trim();
    if (trimmed.length < 2) {
      setReassignResults([]);
      return;
    }
    setReassignSearching(true);
    try {
      const hits = await api<ReassignVariantHit[]>(
        `/qc/variants/search?q=${encodeURIComponent(trimmed)}`,
      );
      setReassignResults(hits);
      if (
        hits.length === 1 &&
        (hits[0].primaryBarcode.toLowerCase() === trimmed.toLowerCase() ||
          hits[0].sku.toLowerCase() === trimmed.toLowerCase() ||
          hits[0].barcodes.some((b) => b.toLowerCase() === trimmed.toLowerCase()))
      ) {
        setSelectedTargetVariant(hits[0]);
      }
    } catch {
      setReassignResults([]);
    } finally {
      setReassignSearching(false);
    }
  };

  const submitReassignVariant = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeUnit) return;
    const reason = reassignReason.trim();
    if (reason.length < 5) {
      setError('Ürün / EAN / SKU değişikliği için en az 5 karakterlik zorunlu yorum girilmelidir.');
      return;
    }
    const targetCode = reassignQuery.trim();
    if (!selectedTargetVariant && targetCode.length < 2) {
      setError('Lütfen katalogdan yeni ürünü seçin veya geçerli bir EAN / SKU okutun.');
      return;
    }
    setReassignBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api<{
        unit: QueueUnit;
        changeNote: string;
        labelPayload: PrintableLabel;
      }>(`/qc/units/${activeUnit.id}/reassign-variant`, {
        method: 'POST',
        body: JSON.stringify({
          ...(selectedTargetVariant ? { targetVariantId: selectedTargetVariant.variantId } : { targetCode }),
          reason,
        }),
      });
      void playScanBeep(true);
      setActiveUnit(res.unit);
      setSchemaPartStatuses({});
      setReassignOpen(false);
      setNotice(
        `✓ ${res.unit.erpSerial} seri numarasının ürün/barkod eşleşmesi güncellendi: ${res.unit.variant.product.name} (${res.labelPayload.barcodeCode})`,
      );
      await loadData();
    } catch (err) {
      void playScanBeep(false);
      setError(err instanceof Error ? err.message : 'Ürün/barkod değiştirilemedi');
    } finally {
      setReassignBusy(false);
    }
  };

  const handleCreateRelease = async () => {
    if (selectedReleaseIds.length === 0 || !releaseReceiverId) {
      setError('Teslim edilecek ürünleri ve teslim alan depocuyu seçmelisiniz.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api('/qc/releases', {
        method: 'POST',
        body: JSON.stringify({
          receivedById: releaseReceiverId,
          items: selectedReleaseIds.map((unitId) => ({ unitId })),
          note: releaseNote.trim() || undefined,
        }),
      });
      setNotice(`${selectedReleaseIds.length} ürün depocuya teslim edilmek üzere çıkış fişine eklendi.`);
      setSelectedReleaseIds([]);
      setReleaseNote('');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Depoya teslim fişi oluşturulamadı');
    } finally {
      setBusy(false);
    }
  };

  const handleScanEodSerial = (e: React.FormEvent) => {
    e.preventDefault();
    const code = eodScanInput.trim().toUpperCase();
    if (!code) return;
    setError(null);
    const matched = myEodHoldings.find((u) => u.erpSerial.trim().toUpperCase() === code);
    if (!matched) {
      void playScanBeep(false);
      setError(`${code} elinizdeki kontrol edilmemiş cihazlar arasında bulunamadı.`);
      return;
    }
    if (pendingReturnUnitIds.has(matched.id)) {
      void playScanBeep(false);
      setError(`${matched.erpSerial} zaten onay bekleyen bir gün sonu iade fişinde yer alıyor.`);
      setEodScanInput('');
      return;
    }
    void playScanBeep(true);
    setSelectedEodIds((prev) => (prev.includes(matched.id) ? prev : [...prev, matched.id]));
    setEodScanInput('');
  };

  const handleCreateEodReturn = async () => {
    if (selectedEodIds.length === 0 || !eodReceiverId) {
      setError('Gün sonu iadesi için ürün ve teslim alacak depocuyu seçmelisiniz.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api('/qc/returns', {
        method: 'POST',
        body: JSON.stringify({
          toUserId: eodReceiverId,
          unitIds: selectedEodIds,
          note: eodNote.trim() || 'Gün sonu kalan ürün iadesi',
        }),
      });
      void playScanBeep(true);
      setNotice(`${selectedEodIds.length} adet kontrolden geçmemiş ürün için gün sonu depo iade fişi oluşturuldu.`);
      setSelectedEodIds([]);
      await loadData();
    } catch (err) {
      void playScanBeep(false);
      setError(err instanceof Error ? err.message : 'Gün sonu iade fişi oluşturulamadı');
    } finally {
      setBusy(false);
    }
  };

  const handleAcceptReturn = async (ret: ReturnRow) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api(`/qc/returns/${ret.id}/accept`, { method: 'POST', body: JSON.stringify({}) });
      void playScanBeep(true);
      setReturnScanMap((prev) => {
        const next = { ...prev };
        delete next[ret.id];
        return next;
      });
      setNotice(`✓ ${ret.transferNo} gün sonu iade fişindeki tüm ürünler İç Kabul Deposuna (STAGING) geri alındı!`);
      await loadData();
    } catch (err) {
      void playScanBeep(false);
      setError(err instanceof Error ? err.message : 'İade onaylanamadı');
    } finally {
      setBusy(false);
    }
  };

  const wordCount = countQcWords(notes);

  if (authLoading) {
    return (
      <div className="login-shell">
        <div className="login-card" style={{ textAlign: 'center' }}>
          <strong>TechCity Kalite Kontrol İstasyonu yükleniyor...</strong>
        </div>
      </div>
    );
  }

  if (!me) {
    return (
      <div className="login-shell">
        <div className="login-card">
          <h2 style={{ margin: '0 0 6px', fontSize: 20 }}>TechCity Kalite Kontrol</h2>
          <p style={{ margin: '0 0 18px', color: '#64748b', fontSize: 13 }}>
            KK Personel Masaüstü İstasyonu — ERP hesabınızla giriş yapın.
          </p>
          {error && <div className="banner-err">{error}</div>}
          <form onSubmit={handleLogin} style={{ display: 'grid', gap: 14 }}>
            <div>
              <label>Sunucu API Adresi</label>
              <input value={apiUrl} onChange={(e) => setApiUrl(e.target.value)} required />
            </div>
            <div>
              <label>E-posta</label>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </div>
            <div>
              <label>Şifre</label>
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            </div>
            <button type="submit" className="btn primary" style={{ width: '100%', padding: '10px 14px' }} disabled={busy}>
              {busy ? 'Giriş yapılıyor...' : 'Giriş Yap'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const sectionMeta: Record<TabKey, { title: string; subtitle: string }> = {
    handover: {
      title: '1. Depocudan Teslim Al',
      subtitle: 'Depo personelinin zimmetlediği ürünlerin tamamının ERP serisini okutarak teslim alın.',
    },
    inspect: {
      title: '2. KK Muayene İstasyonu (Eleman)',
      subtitle: 'Web 2. sekme ile birebir: ERP seri okutma, parça şeması incelemesi, 3 adımlı karar ağacı, derece & etiket baskısı.',
    },
    release: {
      title: '3. Depocuya Teslim Et (Çıkış)',
      subtitle: 'Muayenesi tamamlanan ürünleri teslim alan depocuyu seçerek depoya iade/çıkış yapın.',
    },
    eod_return: {
      title: '4. Gün Sonu Kalan Ürün İadesi',
      subtitle: 'Gün sonunda kontrolü tamamlanmayan ve elinizde kalan cihazları depoya geri teslim edin.',
    },
  };

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand-box">
          <div className="brand-title">TechCity Kalite Kontrol</div>
          <div className="brand-sub">Personel Masaüstü İstasyonu</div>
        </div>

        <nav className="nav-list">
          <button
            type="button"
            className={`nav-item ${tab === 'handover' ? 'active' : ''}`}
            onClick={() => setTab('handover')}
          >
            <span>1. Depocudan Teslim Al</span>
            <span className="nav-count">{myPendingTransfers.length}</span>
          </button>
          <button
            type="button"
            className={`nav-item ${tab === 'inspect' ? 'active' : ''}`}
            onClick={() => setTab('inspect')}
          >
            <span>2. KK Muayene</span>
            <span className="nav-count">{myInspectQueue.length}</span>
          </button>
          <button
            type="button"
            className={`nav-item ${tab === 'release' ? 'active' : ''}`}
            onClick={() => setTab('release')}
          >
            <span>3. Depocuya Teslim Et</span>
            <span className="nav-count">{myReleaseQueue.length}</span>
          </button>
          <button
            type="button"
            className={`nav-item ${tab === 'eod_return' ? 'active' : ''}`}
            onClick={() => setTab('eod_return')}
          >
            <span>4. Gün Sonu İade</span>
            <span className="nav-count">{myEodHoldings.length}</span>
          </button>
        </nav>

        <div className="sidebar-footer">
          <div className="user-card">
            <div className="user-name">{me.fullName}</div>
            <div className="user-role">{me.roles.join(', ')}</div>
          </div>
          <button type="button" className="btn ghost-dark" onClick={handleLogout}>
            Güvenli Çıkış
          </button>
        </div>
      </aside>

      <div className="main-area">
        <header className="topbar">
          <div>
            <div className="topbar-heading">{sectionMeta[tab].title}</div>
            <div className="topbar-sub">{sectionMeta[tab].subtitle}</div>
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" className="btn" onClick={() => setPrinterSettingsOpen(true)}>
              🖨️ Yazıcı Ayarları
            </button>
            <button type="button" className="btn" onClick={loadData} disabled={busy}>
              Verileri Yenile
            </button>
          </div>
        </header>

        <main className="workspace">
          {notice && <div className="banner-ok">{notice}</div>}
          {error && <div className="banner-err">{error}</div>}

          <div className="kpi-grid">
            <div className="kpi-card">
              <div className="kpi-label">Kendi Ortalaman</div>
              <div className="kpi-value">{benchmark ? formatDuration(benchmark.myAvgSeconds) : '—'}</div>
              <div className="kpi-meta">{benchmark ? `${benchmark.myCompletedCount} tamamlanan ürün` : 'Hesaplanıyor'}</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">KK Personel Ortalaması</div>
              <div className="kpi-value">{benchmark ? formatDuration(benchmark.teamAvgSeconds) : '—'}</div>
              <div className="kpi-meta">Genel ekip hızı</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Performans Durumu</div>
              <div
                className="kpi-value"
                style={{
                  fontSize: 16,
                  color:
                    benchmark && benchmark.myAvgSeconds > 0 && benchmark.teamAvgSeconds > 0
                      ? benchmark.myAvgSeconds <= benchmark.teamAvgSeconds
                        ? 'var(--ok)'
                        : 'var(--danger)'
                      : 'var(--muted)',
                }}
              >
                {benchmark && benchmark.myAvgSeconds > 0 && benchmark.teamAvgSeconds > 0
                  ? benchmark.myAvgSeconds <= benchmark.teamAvgSeconds
                    ? `Ortalamadan %${Math.round(((benchmark.teamAvgSeconds - benchmark.myAvgSeconds) / benchmark.teamAvgSeconds) * 100)} daha hızlı`
                    : `Ortalamadan %${Math.round(((benchmark.myAvgSeconds - benchmark.teamAvgSeconds) / benchmark.teamAvgSeconds) * 100)} daha yavaş`
                  : 'Veri bekleniyor'}
              </div>
              <div className="kpi-meta">Yalnızca kişisel karşılaştırma</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Elimdeki Aktif Cihaz</div>
              <div className="kpi-value">{myInspectQueue.length}</div>
              <div className="kpi-meta">{myReleaseQueue.length} adet depo çıkışı bekliyor</div>
            </div>
          </div>

          {tab === 'handover' && (
            <div className="card">
              <div className="card-header">
                <div>
                  <h3 className="card-title">Depocudan Gelen Bekleyen Teslimatlar</h3>
                  <p className="card-desc">Teslim alabilmek için fişteki tüm ERP seri numaralarını okutmanız gerekir.</p>
                </div>
              </div>
              {myPendingTransfers.length === 0 ? (
                <p style={{ color: 'var(--muted)', margin: 0 }}>Size atanmış bekleyen teslimat yok.</p>
              ) : (
                <div style={{ display: 'grid', gap: 14 }}>
                  {myPendingTransfers.map((tr) => {
                    const scannedList = handoverScans[tr.id] ?? [];
                    const allScanned = tr.items.length > 0 && scannedList.length >= tr.items.length;
                    const senderName = tr.handedOverBy?.fullName || tr.handedOverBy?.name || 'Depo';
                    return (
                      <div
                        key={tr.id}
                        style={{
                          border: '1px solid var(--border)',
                          borderRadius: 10,
                          padding: 16,
                          background: 'var(--surface-subtle)',
                        }}
                      >
                        <div className="card-header" style={{ marginBottom: 12 }}>
                          <div>
                            <strong style={{ fontSize: 14 }}>{tr.transferNo}</strong>
                            <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>
                              Depocu: <strong>{senderName}</strong> · Gönderim Saati: {fmtDateTime(tr.handedOverAt)}
                            </div>
                          </div>
                          <span className={`badge ${allScanned ? 'ok' : 'warn'}`}>
                            Okutulan: {scannedList.length} / {tr.items.length}
                          </span>
                        </div>

                        <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
                          <input
                            placeholder="Teslim almak için ERP seri numarasını okutun..."
                            value={handoverScanInputs[tr.id] ?? ''}
                            onChange={(e) =>
                              setHandoverScanInputs((prev) => ({ ...prev, [tr.id]: e.target.value }))
                            }
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') handleScanHandoverSerial(tr);
                            }}
                          />
                          <button type="button" className="btn" onClick={() => handleScanHandoverSerial(tr)}>
                            Seriyi Okut
                          </button>
                          <button
                            type="button"
                            className="btn primary"
                            disabled={busy || !allScanned}
                            onClick={() => handleAcceptTransfer(tr)}
                          >
                            Teslim Aldım ({scannedList.length}/{tr.items.length})
                          </button>
                        </div>

                        <div className="table-wrap">
                          <table>
                            <thead>
                              <tr>
                                <th>ERP Seri</th>
                                <th>Barkod</th>
                                <th>Ürün</th>
                                <th>Durum</th>
                              </tr>
                            </thead>
                            <tbody>
                              {tr.items.map((it) => {
                                const ok = scannedList.some(
                                  (s) => s.trim().toLowerCase() === it.erpSerial.trim().toLowerCase(),
                                );
                                return (
                                  <tr key={it.id} style={ok ? { background: 'var(--ok-bg)' } : undefined}>
                                    <td><span className="code-pill">{it.erpSerial.trim()}</span></td>
                                    <td>{it.barcodeCode}</td>
                                    <td>{it.productName}</td>
                                    <td>
                                      <span className={`badge ${ok ? 'ok' : 'warn'}`}>
                                        {ok ? 'Okutuldu' : 'Okutma Bekliyor'}
                                      </span>
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* ═══════════════ TAB 2: WEB 2. SEKME İLE BİREBİR MUAYENE ═══════════════ */}
          {tab === 'inspect' && (
            <div>
              {canWriteQc && (
                <form
                  className="card"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void handleScanForQc();
                  }}
                >
                  <h2 style={{ margin: '0 0 6px', fontSize: 16 }}>ERP Seri Numarası Okut (Teslim Al &amp; Muayene Başlat)</h2>
                  <p className="muted" style={{ margin: '0 0 12px', fontSize: 13 }}>
                    KK elemanı cihazın ERP serisini okuttuğunda teslim alma saati sunucu saatiyle kaydedilir.
                  </p>
                  <div className="toolbar" style={{ marginBottom: 0 }}>
                    <input
                      autoFocus
                      placeholder="10 haneli ERP Seri No okutun (ör. 1000000001)…"
                      value={scanInput}
                      onChange={(e) => setScanInput(e.target.value)}
                      style={{ flex: 1, fontSize: 15, padding: '10px 12px' }}
                    />
                    <button type="submit" className="btn primary" disabled={busy || !scanInput.trim()}>
                      Teslim Al &amp; Başlat
                    </button>
                  </div>
                </form>
              )}

              {activeUnit && (
                <form
                  className="card"
                  onSubmit={handleCompleteQc}
                  style={{ borderLeft: '4px solid var(--primary)', padding: 0, overflow: 'hidden' }}
                >
                  <div
                    className="card-header"
                    style={{ padding: '14px 20px', marginBottom: 0, borderBottom: '1px solid var(--border)' }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <h2 style={{ margin: 0, fontSize: 16 }}>
                        Aktif QC Muayenesi — <span className="code-pill">{activeUnit.erpSerial}</span>
                      </h2>
                      {activeUnit.isPriorityQc && (
                        <span className="badge priority">SİPARİŞİ VAR — ÖNCELİKLİ KK</span>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      {canWriteQc && (
                        <button
                          type="button"
                          className="sm"
                          style={{ borderColor: '#f59e0b', background: '#fffbeb', color: '#92400e', fontWeight: 600 }}
                          onClick={openReassignModal}
                          title="Kutu içinden farklı renk/model ürün çıktıysa ERP serisine bağlı EAN / SKU / ürünü zorunlu yorumla değiştirin"
                        >
                          🔄 Ürün / EAN / SKU Değiştir
                        </button>
                      )}
                      <button type="button" className="sm" onClick={() => setActiveUnit(null)}>
                        Kapat
                      </button>
                    </div>
                  </div>

                  <div style={{ padding: '18px 20px' }}>
                    <div className="meta-grid" style={{ marginBottom: 16 }}>
                      <div className="meta-item">
                        <label>Ürün Adı</label>
                        <div className="meta-value" style={{ fontWeight: 600 }}>
                          {activeUnit.variant.product.name}
                        </div>
                        {activeUnit.categoryPath && activeUnit.categoryPath.length > 0 && (
                          <span className="category-path" style={{ marginTop: 4 }}>
                            {activeUnit.categoryPath.join(' › ')}
                          </span>
                        )}
                      </div>
                      <div className="meta-item">
                        <label>SKU / Barkod</label>
                        <div className="meta-value">
                          <span className="code-pill">{activeUnit.variant.sku}</span>{' '}
                          <span className="code-pill">
                            {activeUnit.barcodeCode ?? activeUnit.variant.barcodes[0]?.code ?? activeUnit.variant.sku}
                          </span>
                        </div>
                      </div>
                      <div className="meta-item">
                        <label>Muayeneyi Yapan KK Personeli</label>
                        <div className="meta-value">
                          <strong>{activeUnit.inspectorName || me.fullName || 'Kalite Kontrol Personeli'}</strong>
                        </div>
                      </div>
                      <div className="meta-item">
                        <label>Teslim Alma Saati (KK Elemanı)</label>
                        <div className="meta-value">{fmtDateTime(activeUnit.qcStartedAt)}</div>
                      </div>

                      <div className="meta-item" style={{ gridColumn: '1 / -1' }}>
                        <label>Depodan Teslim Eden → KK Teslim Alan</label>
                        <div className="meta-value" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                          {activeUnit.latestTransfer ? (
                            <>
                              <span>👤 Depo: <strong>{activeUnit.latestTransfer.handedOverByName ?? 'Depo Sorumlusu'}</strong></span>
                              <span>➔</span>
                              <span>👤 KK: <strong>{activeUnit.latestTransfer.acceptedByName ?? 'KK Sorumlusu'}</strong></span>
                              <span className="muted">({activeUnit.latestTransfer.transferNo})</span>
                            </>
                          ) : (
                            <span className="muted">Teslim zinciri kaydı hazırlanıyor</span>
                          )}
                          <button
                            type="button"
                            className="sm secondary"
                            style={{ marginLeft: 'auto' }}
                            onClick={() => setSelectedCardSerial(activeUnit.erpSerial)}
                          >
                            📋 Detaylı Muayene Kartı &amp; Teslim Zinciri
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* 3 Adımlı Açılır/Kapanır Kalite Kontrol Akışı (Web ile birebir) */}
                    {(() => {
                      const prodId = activeUnit.variant?.product?.id ?? null;
                      const statusVals = Object.values(schemaPartStatuses);
                      const scratchCount = statusVals.filter((v) => v === 'SCRATCH').length;
                      const damagedCount = statusVals.filter((v) => v === 'DAMAGED').length;
                      const missingCount = statusVals.filter((v) => v === 'MISSING').length;
                      const markedCount = statusVals.length;

                      return (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 14 }}>
                          {/* 1. ADIM: Kutu İncelemesi */}
                          <div style={{ borderRadius: 8, border: '1.5px solid #cbd5e1', background: '#fff', overflow: 'hidden' }}>
                            <button
                              type="button"
                              onClick={() => setQcStep(1)}
                              style={{
                                width: '100%',
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                padding: '10px 14px',
                                background: qcStep === 1 ? '#eff6ff' : '#f8fafc',
                                border: 'none',
                                cursor: 'pointer',
                                textAlign: 'left',
                              }}
                            >
                              <strong style={{ fontSize: 13.5, color: '#0f172a' }}>1. 📦 Kutu İncelemesi</strong>
                              <span
                                className={`badge ${boxStatus === 'DAMAGED' ? 'WARNING' : boxStatus === 'INTACT' ? 'ACTIVE' : 'DRAFT'}`}
                                style={{ fontSize: 11 }}
                              >
                                {boxStatus === 'INTACT' ? '✓ Kutu Sağlam' : boxStatus === 'DAMAGED' ? '⚠️ Kutu Hasarlı' : 'Bekliyor'}
                              </span>
                            </button>
                            {qcStep === 1 && (
                              <div
                                style={{
                                  padding: '12px 14px',
                                  borderTop: '1px solid #e2e8f0',
                                  display: 'flex',
                                  justifyContent: 'space-between',
                                  alignItems: 'center',
                                  gap: 10,
                                  flexWrap: 'wrap',
                                }}
                              >
                                <span style={{ fontSize: 13 }}>Kutu sağlam mı, hasar almış mı?</span>
                                <div style={{ display: 'flex', gap: 8 }}>
                                  <button
                                    type="button"
                                    className={boxStatus === 'INTACT' ? 'sm primary' : 'sm'}
                                    onClick={() => {
                                      setBoxStatus('INTACT');
                                      recomputeGradeFromSteps(qcTree, 'INTACT');
                                      setQcStep(2);
                                    }}
                                  >
                                    ✓ Kutu Sağlam
                                  </button>
                                  <button
                                    type="button"
                                    className={boxStatus === 'DAMAGED' ? 'sm danger' : 'sm'}
                                    onClick={() => {
                                      setBoxStatus('DAMAGED');
                                      recomputeGradeFromSteps(qcTree, 'DAMAGED');
                                      setQcStep(2);
                                    }}
                                  >
                                    ⚠️ Kutu Hasar Almış
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>

                          {/* 2. ADIM: Ürün İçeriği & Parça İncelemesi (Şema) */}
                          <div style={{ borderRadius: 8, border: '1.5px solid #cbd5e1', background: '#fff', overflow: 'hidden' }}>
                            <button
                              type="button"
                              onClick={() => setQcStep(2)}
                              style={{
                                width: '100%',
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                padding: '10px 14px',
                                background: qcStep === 2 ? '#eff6ff' : '#f8fafc',
                                border: 'none',
                                cursor: 'pointer',
                                textAlign: 'left',
                              }}
                            >
                              <strong style={{ fontSize: 13.5, color: '#0f172a' }}>2. 🧩 Ürün İçeriği &amp; Parça İncelemesi</strong>
                              <span className={`badge ${markedCount > 0 ? 'WARNING' : 'ACTIVE'}`} style={{ fontSize: 11 }}>
                                {markedCount === 0 ? '✓ Tüm Parçalar Tam / Sağlam' : `⚠️ ${markedCount} Parça İşaretli`}
                              </span>
                            </button>
                            {qcStep === 2 && (
                              <div style={{ padding: '12px 14px', borderTop: '1px solid #e2e8f0', display: 'flex', flexDirection: 'column', gap: 10 }}>
                                <div className="muted" style={{ fontSize: 12 }}>
                                  Görsel üzerindeki parçalarda sorun varsa <strong>Çizik</strong>, <strong>Kırık</strong> veya <strong>Yok</strong> olarak işaretleyin. Ufak parçalar için <strong>🔍 Büyüteç</strong> kullanabilirsiniz.
                                </div>
                                {prodId && (
                                  <InteractivePartSchema
                                    key={`${activeUnit.id}-${prodId}`}
                                    productId={prodId}
                                    unitId={activeUnit.id}
                                    unitGrade={activeUnit.qcGrade ?? grade}
                                    canManage={false}
                                    onNotice={(m) => setNotice(m)}
                                    onError={(m) => setError(m)}
                                    onPartStatusesChange={(nextStatuses) => {
                                      setSchemaPartStatuses(nextStatuses);
                                      recomputeGradeFromSteps(qcTree, boxStatus, nextStatuses);
                                    }}
                                  />
                                )}

                                {/* İşaretlenen duruma göre dinamik alt sorular */}
                                {scratchCount > 0 && (
                                  <div style={{ padding: '8px 10px', borderRadius: 6, background: '#fffbeb', border: '1px solid #fcd34d', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                    <span style={{ fontSize: 12.5, fontWeight: 600 }}>↳ Çizik işaretlenen parça(lar) için çizik seviyesi nedir?</span>
                                    <div style={{ display: 'flex', gap: 6 }}>
                                      <button
                                        type="button"
                                        className={scratchLevel === 'LIGHT' ? 'sm primary' : 'sm'}
                                        onClick={() => {
                                          setScratchLevel('LIGHT');
                                          recomputeGradeFromSteps(qcTree, boxStatus, schemaPartStatuses, 'LIGHT');
                                        }}
                                      >
                                        Kılcal / Hafif (C)
                                      </button>
                                      <button
                                        type="button"
                                        className={scratchLevel === 'DEEP' ? 'sm danger' : 'sm'}
                                        onClick={() => {
                                          setScratchLevel('DEEP');
                                          recomputeGradeFromSteps(qcTree, boxStatus, schemaPartStatuses, 'DEEP');
                                        }}
                                      >
                                        Derin / Belirgin (D)
                                      </button>
                                    </div>
                                  </div>
                                )}

                                {damagedCount > 0 && (
                                  <div style={{ padding: '8px 10px', borderRadius: 6, background: '#fef2f2', border: '1px solid #fca5a5', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                    <span style={{ fontSize: 12.5, fontWeight: 600 }}>↳ Kırık parçanın durumu ürünün çalışmasını / ana işlevini engelliyor mu?</span>
                                    <div style={{ display: 'flex', gap: 6 }}>
                                      <button
                                        type="button"
                                        className={!qcTree.damageBlocksFunction ? 'sm primary' : 'sm'}
                                        onClick={() => applyTreeAndSuggestGrade({ ...qcTree, damageBlocksFunction: false })}
                                      >
                                        Hayır, Kozmetik (D2)
                                      </button>
                                      <button
                                        type="button"
                                        className={qcTree.damageBlocksFunction ? 'sm danger' : 'sm'}
                                        onClick={() => applyTreeAndSuggestGrade({ ...qcTree, damageBlocksFunction: true })}
                                      >
                                        Evet, Engelliyor (E2)
                                      </button>
                                    </div>
                                  </div>
                                )}

                                {missingCount > 0 && (
                                  <div style={{ padding: '8px 10px', borderRadius: 6, background: '#f8fafc', border: '1px solid #94a3b8', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                    <span style={{ fontSize: 12.5, fontWeight: 600 }}>↳ Eksik (Yok) parça ürünün kullanımını / çalışmasını engelliyor mu?</span>
                                    <div style={{ display: 'flex', gap: 6 }}>
                                      <button
                                        type="button"
                                        className={!qcTree.missingBlocksFunction ? 'sm primary' : 'sm'}
                                        onClick={() => applyTreeAndSuggestGrade({ ...qcTree, missingBlocksFunction: false })}
                                      >
                                        Hayır, Engel Değil (D3)
                                      </button>
                                      <button
                                        type="button"
                                        className={qcTree.missingBlocksFunction ? 'sm danger' : 'sm'}
                                        onClick={() => applyTreeAndSuggestGrade({ ...qcTree, missingBlocksFunction: true })}
                                      >
                                        Evet, Kullanıma Engel (E3)
                                      </button>
                                    </div>
                                  </div>
                                )}

                                <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                                  <button type="button" className="sm primary" onClick={() => setQcStep(3)}>
                                    2. Adımı Tamamla &amp; Fonksiyon Testine Geç →
                                  </button>
                                </div>
                              </div>
                            )}
                          </div>

                          {/* 3. ADIM: Fonksiyon Testi & Otomatik Derece */}
                          <div style={{ borderRadius: 8, border: '1.5px solid #cbd5e1', background: '#fff', overflow: 'hidden' }}>
                            <button
                              type="button"
                              onClick={() => setQcStep(3)}
                              style={{
                                width: '100%',
                                display: 'flex',
                                justifyContent: 'space-between',
                                alignItems: 'center',
                                padding: '10px 14px',
                                background: qcStep === 3 ? '#eff6ff' : '#f8fafc',
                                border: 'none',
                                cursor: 'pointer',
                                textAlign: 'left',
                              }}
                            >
                              <strong style={{ fontSize: 13.5, color: '#0f172a' }}>3. ⚡ Fonksiyon Testi &amp; Kalite Derecesi</strong>
                              <span className="badge ACTIVE" style={{ fontSize: 11 }}>
                                Önerilen Derece: {grade}
                              </span>
                            </button>
                            {qcStep === 3 && (
                              <div style={{ padding: '12px 14px', borderTop: '1px solid #e2e8f0', display: 'flex', flexDirection: 'column', gap: 10 }}>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                  <strong style={{ fontSize: 13 }}>Ürün elektrik alıyor ve açılıyor mu?</strong>
                                  <div style={{ display: 'flex', gap: 6 }}>
                                    <button
                                      type="button"
                                      className={qcTree.powersOn ? 'sm primary' : 'sm'}
                                      onClick={() => applyTreeAndSuggestGrade({ ...qcTree, powersOn: true })}
                                    >
                                      Evet
                                    </button>
                                    <button
                                      type="button"
                                      className={!qcTree.powersOn ? 'sm danger' : 'sm'}
                                      onClick={() => applyTreeAndSuggestGrade({ ...qcTree, powersOn: false })}
                                    >
                                      Hayır (E1)
                                    </button>
                                  </div>
                                </div>
                                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                  <strong style={{ fontSize: 13 }}>Ürün ana işlevini yerine getiriyor mu?</strong>
                                  <div style={{ display: 'flex', gap: 6 }}>
                                    <button
                                      type="button"
                                      className={qcTree.functionsProperly ? 'sm primary' : 'sm'}
                                      onClick={() => applyTreeAndSuggestGrade({ ...qcTree, functionsProperly: true })}
                                    >
                                      Evet
                                    </button>
                                    <button
                                      type="button"
                                      className={!qcTree.functionsProperly ? 'sm danger' : 'sm'}
                                      onClick={() => applyTreeAndSuggestGrade({ ...qcTree, functionsProperly: false })}
                                    >
                                      Hayır (E)
                                    </button>
                                  </div>
                                </div>
                                <div style={{ padding: '8px 12px', borderRadius: 6, background: '#f0fdf4', border: '1px solid #86efac', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                                  <span style={{ fontSize: 12.5, fontWeight: 600 }}>Hesaplanan Kalite Derecesi:</span>
                                  <span className="badge ACTIVE" style={{ fontSize: 13, padding: '3px 10px' }}>{grade}</span>
                                </div>
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })()}

                    <div className="row">
                      <div className="field">
                        <label>Kalite Derecesi *</label>
                        <select value={grade} onChange={(e) => setGrade(e.target.value)}>
                          {QC_GRADES.map((g) => (
                            <option key={g} value={g}>
                              {g} — {QC_GRADE_DESC[g] ?? g}
                            </option>
                          ))}
                        </select>
                      </div>
                      <div className="field" style={{ flex: 2 }}>
                        <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <span>QC Yorumu * (Zorunlu, En fazla {QC_NOTE_MAX_WORDS} kelime)</span>
                          <span
                            style={{
                              fontSize: 11.5,
                              fontWeight: 700,
                              color: wordCount > QC_NOTE_MAX_WORDS ? '#dc2626' : '#475569',
                            }}
                          >
                            {wordCount} / {QC_NOTE_MAX_WORDS} kelime
                          </span>
                        </label>
                        <input
                          required
                          value={notes}
                          onChange={(e) => setNotes(e.target.value)}
                          placeholder="Kozmetik, kutu, aksesuar veya arıza/servis gözlemi (en fazla 30 kelime)…"
                        />
                      </div>
                    </div>

                    {(() => {
                      const warrantyReq = checkUnitWarrantyRequired(activeUnit);
                      return (
                        <div className="row" style={{ marginTop: 4 }}>
                          <div className="field" style={{ maxWidth: 440 }}>
                            <label style={{ color: warrantyReq ? '#b45309' : undefined, fontWeight: warrantyReq ? 700 : undefined }}>
                              Garanti Numarası {warrantyReq ? '* (Bu ERP seri no için zorunlu)' : '(Opsiyonel · Bu ERP seri noya özel)'}
                            </label>
                            <input
                              className="mono"
                              required={warrantyReq}
                              value={warrantyNumber}
                              onChange={(e) => setWarrantyNumber(e.target.value)}
                              placeholder={
                                warrantyReq
                                  ? 'Zorunlu: Garanti belgesi / seri numarasını girin veya okutun…'
                                  : 'Varsa garanti numarasını girin…'
                              }
                              style={warrantyReq ? { borderColor: '#f59e0b', background: '#fffbeb' } : undefined}
                            />
                            {warrantyReq && (
                              <div className="muted" style={{ fontSize: 11.5, marginTop: 3 }}>
                                Robot süpürge, mutfak ürünleri, kahve/espresso makineleri ve PC ürünlerinde zorunludur; muayene kartında ve serviste görünür.
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })()}

                    <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                      <button
                        type="submit"
                        className="btn primary"
                        disabled={busy || wordCount > QC_NOTE_MAX_WORDS || !notes.trim()}
                      >
                        {busy ? 'Kaydediliyor…' : `QC Tamamla & Derece ${grade} Etiketi Bas`}
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={() =>
                          setPrintLabels([
                            {
                              unitId: activeUnit.id,
                              erpSerial: activeUnit.erpSerial,
                              barcodeCode:
                                activeUnit.barcodeCode ?? activeUnit.variant.barcodes[0]?.code ?? activeUnit.variant.sku,
                              productName: activeUnit.variant.product.name,
                              grade,
                            },
                          ])
                        }
                      >
                        Etiketi Önizle (50×30 mm)
                      </button>
                    </div>
                  </div>
                </form>
              )}

              <div className="card">
                <div className="card-header">
                  <div>
                    <h3 className="card-title">QC Bekleyen / İşlemdeki Cihazlar ({myInspectQueue.length})</h3>
                    <p className="card-desc">Yalnızca size zimmetlenen cihazlar burada listelenir.</p>
                  </div>
                </div>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>ERP Seri No</th>
                        <th>Ürün &amp; Kategori</th>
                        <th>Barkod</th>
                        <th>Teslim Eden → Alan</th>
                        <th>Teslim Alma Saati</th>
                        <th>Durum</th>
                        <th>İşlem</th>
                      </tr>
                    </thead>
                    <tbody>
                      {myInspectQueue.map((u) => (
                        <tr key={u.id} style={u.isPriorityQc ? { background: 'var(--danger-bg)' } : undefined}>
                          <td>
                            <span className="code-pill">{u.erpSerial}</span>
                            {u.isPriorityQc && (
                              <div style={{ marginTop: 4 }}>
                                <span className="badge priority">SİPARİŞİ VAR — ÖNCELİKLİ KK</span>
                              </div>
                            )}
                          </td>
                          <td>
                            <div style={{ fontWeight: 600 }}>{u.variant.product.name}</div>
                            {u.categoryPath && u.categoryPath.length > 0 && (
                              <span className="category-path" style={{ marginTop: 2 }}>
                                {u.categoryPath.join(' › ')}
                              </span>
                            )}
                          </td>
                          <td>
                            <span className="code-pill">
                              {u.barcodeCode ?? u.variant.barcodes[0]?.code ?? u.variant.sku}
                            </span>
                          </td>
                          <td style={{ fontSize: 12 }}>
                            {u.latestTransfer ? (
                              <div>
                                <strong>{u.latestTransfer.handedOverByName ?? 'Depo'}</strong> ➔{' '}
                                <strong>{u.latestTransfer.acceptedByName ?? 'KK'}</strong>
                                <div className="muted" style={{ fontSize: 11 }}>{u.latestTransfer.transferNo}</div>
                              </div>
                            ) : (
                              '—'
                            )}
                          </td>
                          <td className="muted" style={{ fontSize: 12 }}>
                            {fmtDateTime(u.qcStartedAt)}
                            {u.qcStartedBy ? ` · ${u.qcStartedBy.name}` : ''}
                          </td>
                          <td><span className="badge DRAFT">{UNIT_STATUS_TR[u.status] ?? u.status}</span></td>
                          <td>
                            <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                              <button
                                type="button"
                                className="sm primary"
                                disabled={busy}
                                onClick={() => void handleScanForQc(u.erpSerial)}
                              >
                                {u.status === 'QC_IN_PROGRESS' ? 'Muayeneye Devam Et' : 'Okut & Başla'}
                              </button>
                              <button
                                type="button"
                                className="sm secondary"
                                onClick={() => setSelectedCardSerial(u.erpSerial)}
                                title="Muayene Kartı & Teslim Zinciri"
                              >
                                📋 Kart
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))}
                      {myInspectQueue.length === 0 && (
                        <tr>
                          <td colSpan={7} style={{ textAlign: 'center', color: 'var(--muted)' }}>
                            Muayene bekleyen cihazınız bulunmuyor.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {tab === 'release' && (
            <div>
              <div className="card">
                <div className="card-header">
                  <div>
                    <h3 className="card-title">Depocuya Teslim Bekleyenler ({myReleaseQueue.length})</h3>
                    <p className="card-desc">Muayenesi biten ürünleri depocu seçerek depoya geri teslim edin.</p>
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 12, alignItems: 'end', marginBottom: 14 }}>
                  <div>
                    <label>Teslim Alan Depocu *</label>
                    <select value={releaseReceiverId} onChange={(e) => setReleaseReceiverId(e.target.value)}>
                      <option value="">Depocu seçin...</option>
                      {whStaff.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.fullName} ({s.roles.join(', ')})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label>Çıkış Notu (Opsiyonel)</label>
                    <input
                      placeholder="Örn. Muayenesi tamamlanan ürünler"
                      value={releaseNote}
                      onChange={(e) => setReleaseNote(e.target.value)}
                    />
                  </div>
                  <button
                    type="button"
                    className="btn primary"
                    disabled={busy || selectedReleaseIds.length === 0 || !releaseReceiverId}
                    onClick={handleCreateRelease}
                  >
                    Seçilenleri Depoya Teslim Et ({selectedReleaseIds.length})
                  </button>
                </div>

                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Seç</th>
                        <th>ERP Seri</th>
                        <th>Ürün</th>
                        <th>Derece</th>
                        <th>Depocudan Alım</th>
                        <th>Başlangıç / Bitiş</th>
                      </tr>
                    </thead>
                    <tbody>
                      {myReleaseQueue.map((u) => {
                        const checked = selectedReleaseIds.includes(u.id);
                        return (
                          <tr key={u.id}>
                            <td>
                              <input
                                type="checkbox"
                                style={{ width: 'auto' }}
                                checked={checked}
                                onChange={() =>
                                  setSelectedReleaseIds((prev) =>
                                    checked ? prev.filter((id) => id !== u.id) : [...prev, u.id],
                                  )
                                }
                              />
                            </td>
                            <td><span className="code-pill">{u.erpSerial}</span></td>
                            <td>{u.variant.product.name}</td>
                            <td><span className="badge ok">{u.qcGrade ?? '—'}</span></td>
                            <td>
                              <div>{u.latestTransfer?.handedOverByName ?? 'Depo'}</div>
                              <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                                {fmtDateTime(u.latestTransfer?.acceptedAt ?? u.latestTransfer?.handedOverAt)}
                              </div>
                            </td>
                            <td style={{ fontSize: 11.5 }}>
                              <div>Baş: {fmtDateTime(u.qcStartedAt)}</div>
                              <div>Bit: {fmtDateTime(u.qcCompletedAt)}</div>
                            </td>
                          </tr>
                        );
                      })}
                      {myReleaseQueue.length === 0 && (
                        <tr>
                          <td colSpan={6} style={{ textAlign: 'center', color: 'var(--muted)' }}>
                            Depoya çıkış bekleyen tamamlanmış ürün yok.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="card">
                <div className="card-header">
                  <h3 className="card-title">Son Depo Çıkış Fişleri</h3>
                </div>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Çıkış Fişi No</th>
                        <th>Teslim Alan Depocu</th>
                        <th>Teslim Edilme</th>
                        <th>Depo Onayı</th>
                        <th>Adet</th>
                        <th>Durum</th>
                      </tr>
                    </thead>
                    <tbody>
                      {releases.slice(0, 15).map((r) => (
                        <tr key={r.id}>
                          <td><span className="code-pill">{r.releaseNo}</span></td>
                          <td>{r.receivedBy?.name ?? 'Depo'}</td>
                          <td>{fmtDateTime(r.releasedAt)}</td>
                          <td>{fmtDateTime(r.acceptedAt)}</td>
                          <td>{r.itemCount} adet</td>
                          <td>
                            <span className={`badge ${r.status === 'ACCEPTED' ? 'ok' : 'warn'}`}>
                              {QC_RELEASE_STATUS_TR[r.status] ?? UNIT_STATUS_TR[r.status] ?? r.status}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {tab === 'eod_return' && (
            <div>
              <div className="card">
                <div className="card-header">
                  <div>
                    <h3 className="card-title">Gün Sonu Kalan Kontrol Ürünlerini Depoya İade Et</h3>
                    <p className="card-desc">
                      Gün sonunda muayenesi henüz tamamlanmayan ürünleri depocuya geri teslim ederek zimmetten düşürün.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => {
                      const eligibleIds = myEodHoldings
                        .filter((u) => !pendingReturnUnitIds.has(u.id))
                        .map((u) => u.id);
                      setSelectedEodIds(
                        selectedEodIds.length === eligibleIds.length ? [] : eligibleIds,
                      );
                    }}
                  >
                    {selectedEodIds.length > 0 ? 'Seçimi Temizle' : 'Uygunların Tümünü Seç'}
                  </button>
                </div>

                <form onSubmit={handleScanEodSerial} className="toolbar" style={{ marginBottom: 14 }}>
                  <input
                    placeholder="İade listesine eklemek için ERP seri okutun…"
                    value={eodScanInput}
                    onChange={(e) => setEodScanInput(e.target.value)}
                    style={{ flex: 1, fontFamily: 'monospace' }}
                  />
                  <button type="submit" className="btn" disabled={!eodScanInput.trim()}>
                    Seriyi Ekle
                  </button>
                </form>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 12, alignItems: 'end', marginBottom: 14 }}>
                  <div>
                    <label>Teslim Alan Depocu *</label>
                    <select value={eodReceiverId} onChange={(e) => setEodReceiverId(e.target.value)}>
                      <option value="">Depocu seçin...</option>
                      {whStaff.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.fullName} ({s.roles.join(', ')})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label>Gün Sonu İade Notu</label>
                    <input value={eodNote} onChange={(e) => setEodNote(e.target.value)} />
                  </div>
                  <button
                    type="button"
                    className="btn primary"
                    disabled={busy || selectedEodIds.length === 0 || !eodReceiverId}
                    onClick={handleCreateEodReturn}
                  >
                    Gün Sonu Depoya İade Et ({selectedEodIds.length})
                  </button>
                </div>

                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Seç</th>
                        <th>ERP Seri</th>
                        <th>Ürün</th>
                        <th>Depocudan Alım</th>
                        <th>Başlangıç Saati</th>
                        <th>Durum</th>
                      </tr>
                    </thead>
                    <tbody>
                      {myEodHoldings.map((u) => {
                        const alreadyInReturn = pendingReturnUnitIds.has(u.id);
                        const checked = selectedEodIds.includes(u.id);
                        return (
                          <tr key={u.id}>
                            <td>
                              <input
                                type="checkbox"
                                style={{ width: 'auto' }}
                                disabled={alreadyInReturn}
                                checked={checked}
                                onChange={() =>
                                  setSelectedEodIds((prev) =>
                                    checked ? prev.filter((id) => id !== u.id) : [...prev, u.id],
                                  )
                                }
                              />
                            </td>
                            <td><span className="code-pill">{u.erpSerial}</span></td>
                            <td>{u.variant.product.name}</td>
                            <td>
                              <div>{u.latestTransfer?.handedOverByName ?? 'Depo'}</div>
                              <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                                {fmtDateTime(u.latestTransfer?.acceptedAt ?? u.latestTransfer?.handedOverAt)}
                              </div>
                            </td>
                            <td>{fmtDateTime(u.qcStartedAt)}</td>
                            <td>
                              {alreadyInReturn ? (
                                <span className="badge warn">İade Onayı Bekliyor</span>
                              ) : (
                                <span className="badge">{UNIT_STATUS_TR[u.status] ?? u.status}</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                      {myEodHoldings.length === 0 && (
                        <tr>
                          <td colSpan={6} style={{ textAlign: 'center', color: 'var(--muted)' }}>
                            Elinizde gün sonu iade bekleyen kontrol edilmemiş cihaz yok.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="card">
                <div className="card-header">
                  <h3 className="card-title">Gün Sonu İade Geçmişi</h3>
                </div>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>İade Fişi No</th>
                        <th>Gönderen KK</th>
                        <th>Teslim Alan Depocu</th>
                        <th>Ürünler (ERP Seri)</th>
                        <th>Oluşturma / Onay</th>
                        <th>Durum</th>
                        {canHandover && <th>Depo Teslim Alma</th>}
                      </tr>
                    </thead>
                    <tbody>
                      {returns.slice(0, 15).map((ret) => {
                        const scanned = returnScanMap[ret.id] ?? [];
                        const allScanned = ret.items.length > 0 && scanned.length >= ret.items.length;
                        return (
                          <tr key={ret.id}>
                            <td><span className="code-pill">{ret.transferNo}</span></td>
                            <td>{ret.fromName}</td>
                            <td>{ret.toName}</td>
                            <td>
                              <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                                {ret.items.map((it) => {
                                  const cleanSerial = it.erpSerial.trim();
                                  const isDone =
                                    ret.status === 'ACCEPTED' ||
                                    scanned.some((s) => s.trim().toUpperCase() === cleanSerial.toUpperCase());
                                  return (
                                    <span
                                      key={it.unitId}
                                      className="code-pill"
                                      style={{
                                        background: isDone ? 'var(--ok-bg)' : undefined,
                                        color: isDone ? 'var(--ok)' : undefined,
                                        borderColor: isDone ? 'var(--ok-border)' : undefined,
                                      }}
                                    >
                                      {isDone ? '✓ ' : ''}
                                      {cleanSerial}
                                    </span>
                                  );
                                })}
                              </div>
                            </td>
                            <td style={{ fontSize: 11.5 }}>
                              <div>Oluş: {fmtDateTime(ret.createdAt)}</div>
                              <div>Onay: {fmtDateTime(ret.acceptedAt)}</div>
                            </td>
                            <td>
                              <span className={`badge ${ret.status === 'ACCEPTED' ? 'ok' : 'warn'}`}>
                                {ret.status === 'ACCEPTED'
                                  ? 'Depoya Alındı'
                                  : `Onay Bekliyor (${scanned.length}/${ret.items.length})`}
                              </span>
                            </td>
                            {canHandover && (
                              <td>
                                {ret.status === 'PENDING_ACCEPTANCE' ? (
                                  <form
                                    onSubmit={(e) => {
                                      e.preventDefault();
                                      const code = (returnAcceptInput[ret.id] ?? '').trim().toUpperCase();
                                      if (!code) return;
                                      const matched = ret.items.find(
                                        (it) => it.erpSerial.trim().toUpperCase() === code,
                                      );
                                      if (!matched) {
                                        void playScanBeep(false);
                                        setError(`"${code}" bu iade fişinde yer almıyor.`);
                                        return;
                                      }
                                      const cleanSerial = matched.erpSerial.trim();
                                      if (scanned.some((s) => s.trim().toUpperCase() === cleanSerial.toUpperCase())) {
                                        void playScanBeep(false);
                                        setError(`${cleanSerial} zaten okutuldu.`);
                                        setReturnAcceptInput((prev) => ({ ...prev, [ret.id]: '' }));
                                        return;
                                      }
                                      void playScanBeep(true);
                                      setError(null);
                                      const next = [...scanned, cleanSerial];
                                      setReturnScanMap((prev) => ({ ...prev, [ret.id]: next }));
                                      setReturnAcceptInput((prev) => ({ ...prev, [ret.id]: '' }));
                                      if (next.length >= ret.items.length) {
                                        void handleAcceptReturn(ret);
                                      }
                                    }}
                                    style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}
                                  >
                                    <input
                                      placeholder="ERP seri okutun…"
                                      value={returnAcceptInput[ret.id] ?? ''}
                                      onChange={(e) =>
                                        setReturnAcceptInput((prev) => ({ ...prev, [ret.id]: e.target.value }))
                                      }
                                      style={{ width: 145, fontFamily: 'monospace', padding: '5px 8px' }}
                                    />
                                    <button type="submit" className="sm primary" disabled={busy}>
                                      Okut
                                    </button>
                                    <button
                                      type="button"
                                      className="sm primary"
                                      disabled={busy || !allScanned}
                                      onClick={() => void handleAcceptReturn(ret)}
                                    >
                                      İadeyi Onayla ({scanned.length}/{ret.items.length})
                                    </button>
                                  </form>
                                ) : (
                                  <span className="muted" style={{ fontSize: 12 }}>Tamamlandı</span>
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
            </div>
          )}
        </main>
      </div>

      {printLabels && <LabelPrintModal labels={printLabels} onClose={() => setPrintLabels(null)} />}
      {printerSettingsOpen && <DirectPrinterSettingsModal onClose={() => setPrinterSettingsOpen(false)} />}
      {selectedCardSerial && (
        <QcCardModal identifier={selectedCardSerial} onClose={() => setSelectedCardSerial(null)} />
      )}

      {reassignOpen && activeUnit && (
        <div className="modal-backdrop" onClick={() => !reassignBusy && setReassignOpen(false)}>
          <form
            className="modal-card"
            style={{ maxWidth: 640 }}
            onSubmit={submitReassignVariant}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <h3 style={{ margin: 0, fontSize: 16 }}>
                🔄 Ürün / EAN / SKU Değiştir — <span className="code-pill">{activeUnit.erpSerial}</span>
              </h3>
              <button
                type="button"
                className="btn-icon"
                onClick={() => !reassignBusy && setReassignOpen(false)}
              >
                ✕
              </button>
            </div>
            <p className="muted" style={{ fontSize: 12.5, marginTop: 0 }}>
              Kutu içinden farklı renk/model ürün çıkarsa doğru kutuya bu ERP seri etiketini yapıştırıp yeni EAN/SKU ile eşleştirin. ERP seri no aynı kalır; değişiklik ve yorum kayıt altına alınır.
            </p>
            <div
              style={{
                padding: '8px 12px',
                borderRadius: 6,
                background: 'var(--surface-subtle)',
                border: '1px solid var(--border)',
                marginBottom: 12,
                fontSize: 12.5,
              }}
            >
              <strong>Mevcut Kayıt:</strong> {activeUnit.variant.product.name} ·{' '}
              <span className="code-pill">{activeUnit.variant.sku}</span> /{' '}
              <span className="code-pill">
                {activeUnit.barcodeCode ?? activeUnit.variant.barcodes[0]?.code ?? activeUnit.variant.sku}
              </span>
            </div>

            <div className="field">
              <label>Yeni Ürün EAN / Barkod, SKU veya Ürün Adı Ara *</label>
              <input
                autoFocus
                value={reassignQuery}
                onChange={(e) => {
                  setSelectedTargetVariant(null);
                  void searchReassignVariants(e.target.value);
                }}
                placeholder="Örn. yeni EAN barkodu okutun, SKU veya 'Huawei Siyah' yazın…"
              />
              {reassignSearching && <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>Katalogda aranıyor…</div>}
              {reassignResults.length > 0 && (
                <div
                  style={{
                    marginTop: 6,
                    maxHeight: 200,
                    overflowY: 'auto',
                    border: '1px solid var(--border)',
                    borderRadius: 6,
                  }}
                >
                  {reassignResults.map((v) => {
                    const isSel = selectedTargetVariant?.variantId === v.variantId;
                    return (
                      <button
                        key={v.variantId}
                        type="button"
                        onClick={() => setSelectedTargetVariant(v)}
                        style={{
                          width: '100%',
                          textAlign: 'left',
                          display: 'flex',
                          alignItems: 'center',
                          gap: 10,
                          padding: '8px 10px',
                          border: 'none',
                          borderBottom: '1px solid var(--border)',
                          background: isSel ? '#eff6ff' : '#fff',
                          cursor: 'pointer',
                        }}
                      >
                        {v.imageUrl && (
                          <img
                            src={resolveMediaUrl(v.imageUrl)}
                            alt={v.productName}
                            style={{ width: 32, height: 32, objectFit: 'contain', borderRadius: 4, border: '1px solid var(--border)', background: '#fff' }}
                          />
                        )}
                        <div style={{ flex: 1 }}>
                          <div style={{ fontWeight: 600, fontSize: 13 }}>{v.productName}</div>
                          <div className="muted" style={{ fontSize: 11.5 }}>
                            SKU: <span className="code-pill">{v.sku}</span> · Barkod: <span className="code-pill">{v.primaryBarcode}</span>
                          </div>
                        </div>
                        {isSel && <span className="badge ACTIVE">Seçildi</span>}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            {selectedTargetVariant && (
              <div
                style={{
                  padding: '8px 12px',
                  borderRadius: 6,
                  background: '#ecfdf5',
                  border: '1px solid #86efac',
                  marginBottom: 12,
                  fontSize: 12.5,
                }}
              >
                <strong>Yeni Eşleşme:</strong> {selectedTargetVariant.productName} ·{' '}
                <span className="code-pill">{selectedTargetVariant.sku}</span> /{' '}
                <span className="code-pill">{selectedTargetVariant.primaryBarcode}</span>
              </div>
            )}

            <div className="field">
              <label>Değişiklik Yorumu * (Zorunlu, En az 5 karakter)</label>
              <textarea
                required
                minLength={5}
                rows={3}
                value={reassignReason}
                onChange={(e) => setReassignReason(e.target.value)}
                placeholder="Örn. Beyaz kutu açıldı, içinden siyah kulaklık çıktı. Siyah kutuya alınıp ERP etiketi yapıştırıldı ve siyah EAN ile eşleştirildi."
              />
            </div>

            <div className="modal-actions">
              <button type="button" className="btn" onClick={() => setReassignOpen(false)} disabled={reassignBusy}>
                Vazgeç
              </button>
              <button
                type="submit"
                className="btn primary"
                disabled={
                  reassignBusy ||
                  reassignReason.trim().length < 5 ||
                  (!selectedTargetVariant && reassignQuery.trim().length < 2)
                }
              >
                {reassignBusy ? 'Kaydediliyor…' : '✓ EAN / SKU & Ürünü Güncelle'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
