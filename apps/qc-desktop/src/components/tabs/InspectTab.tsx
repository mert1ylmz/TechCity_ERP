import React, { useEffect, useMemo, useRef, useState } from 'react';
import { computeQcGradeLock, gradeLockMessage, isGradeAllowedByLock, QcStepFindings } from '../../qcGradeLock';
import { api, AuthMe } from '../../api';
import { useUiFeedback } from '../../context/UiFeedbackContext';
import {
  BoxDamageLevel,
  BoxStatus,
  CheckpointTemplate,
  checkUnitWarrantyRequired,
  computeGradeFromSteps,
  DEFAULT_QC_TREE,
  DerivedCellFindings,
  fmtDateTime,
  PartIssueStatus,
  QC_NOTE_MAX_CHARS,
  QcDecisionTree,
  QueueUnit,
  UNIT_STATUS_TR,
} from '../../qcTypes';
import { playScanBeep } from '../../utils/scanSound';
import { ActiveInspectionPanel } from '../ActiveInspectionPanel';
import { IconAlert, IconClipboard, IconScan, IconSearch } from '../Icons';
import { PrintableLabel, printLabelsDirectly } from '../LabelPrintModal';

interface CompleteRes {
  unit: QueueUnit;
  relabelRequired: boolean;
  labelPayload: PrintableLabel;
}

interface InspectTabProps {
  me: AuthMe;
  canWriteQc: boolean;
  inspectQueue: QueueUnit[];
  checkpoints: CheckpointTemplate[];
  activeUnit: QueueUnit | null;
  onActiveUnitChange: (unit: QueueUnit | null) => void;
  onDirtyChange: (dirty: boolean) => void;
  scanInputRef: React.RefObject<HTMLInputElement>;
  onWorkflowChanged: () => Promise<void>;
  onOpenCard: (erpSerial: string) => void;
  onOpenPrintPreview: (labels: PrintableLabel[]) => void;
  onOpenReassign: () => void;
}

type QueueFilter = 'all' | 'priority' | 'in_progress';

export function InspectTab({
  me,
  canWriteQc,
  inspectQueue,
  checkpoints,
  activeUnit,
  onActiveUnitChange,
  onDirtyChange,
  scanInputRef,
  onWorkflowChanged,
  onOpenCard,
  onOpenPrintPreview,
  onOpenReassign,
}: InspectTabProps) {
  const { toast, confirm } = useUiFeedback();
  const [scanInput, setScanInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);

  const [qcStep, setQcStep] = useState<1 | 2 | 3>(1);
  const [boxStatus, setBoxStatus] = useState<BoxStatus | null>(null);
  const [boxDamageLevel, setBoxDamageLevel] = useState<BoxDamageLevel | null>(null);
  const [schemaPartStatuses, setSchemaPartStatuses] = useState<Record<string, PartIssueStatus>>({});
  const [missingSchemaPartIds, setMissingSchemaPartIds] = useState<string[]>([]);
  const [schemaProgress, setSchemaProgress] = useState<{ completed: number; total: number; allDone: boolean }>({
    completed: 0,
    total: 0,
    allDone: true,
  });
  const [scratchLevel, setScratchLevel] = useState<'LIGHT' | 'DEEP'>('LIGHT');
  const [qcTree, setQcTree] = useState<QcDecisionTree>(DEFAULT_QC_TREE);
  const [isE4Scrap, setIsE4Scrap] = useState(false);
  const [grade, setGrade] = useState<string>('A');
  const [notes, setNotes] = useState('');
  const [gradeChangeReason, setGradeChangeReason] = useState('');
  const [warrantyNumber, setWarrantyNumber] = useState('');

  // Stale closure önlemek için adım verilerinin anlık ref kopyaları
  const latestBoxRef = useRef<BoxStatus | null>(null);
  const latestBoxDamageRef = useRef<BoxDamageLevel | null>(null);
  const latestStatusesRef = useRef<Record<string, PartIssueStatus>>({});
  const latestScratchRef = useRef<'LIGHT' | 'DEEP'>('LIGHT');
  const latestTreeRef = useRef<QcDecisionTree>(DEFAULT_QC_TREE);
  const latestE4Ref = useRef(false);
  latestBoxRef.current = boxStatus;
  latestBoxDamageRef.current = boxDamageLevel;
  latestStatusesRef.current = schemaPartStatuses;
  latestScratchRef.current = scratchLevel;
  latestTreeRef.current = qcTree;
  latestE4Ref.current = isE4Scrap;

  const [queueFilter, setQueueFilter] = useState<QueueFilter>('all');
  const [queueSearch, setQueueSearch] = useState('');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);

  const activeUnitId = activeUnit?.id ?? null;

  // Muayene adımlarındaki bulgulardan derece kilidi (sunucu da aynı kuralı uygular).
  const stepFindings = useMemo<QcStepFindings>(() => {
    const vals = Object.values(schemaPartStatuses);
    return {
      boxStatus,
      boxDamage: boxDamageLevel,
      scratch: vals.includes('SCRATCH') ? scratchLevel : 'NONE',
      damaged: vals.includes('DAMAGED') || vals.includes('CRACKED'),
      damageBlocksFunction: qcTree.damageBlocksFunction,
      missing: vals.includes('MISSING') || missingSchemaPartIds.length > 0,
      missingBlocksFunction: qcTree.missingBlocksFunction,
      powersOn: qcTree.powersOn,
      functionsProperly: qcTree.functionsProperly,
      e4Scrap: isE4Scrap,
    };
  }, [schemaPartStatuses, boxStatus, boxDamageLevel, scratchLevel, qcTree, missingSchemaPartIds, isE4Scrap]);
  const gradeLock = useMemo(() => computeQcGradeLock(stepFindings), [stepFindings]);

  const handleGradeChange = (next: string) => {
    if (!isGradeAllowedByLock(gradeLock, next)) {
      toast(gradeLockMessage(gradeLock), 'error');
      return;
    }
    setGrade(next);
  };

  useEffect(() => {
    if (!activeUnit) {
      setQcStep(1);
      setBoxStatus(null);
      setBoxDamageLevel(null);
      setSchemaPartStatuses({});
      setMissingSchemaPartIds([]);
      setSchemaProgress({ completed: 0, total: 0, allDone: true });
      setScratchLevel('LIGHT');
      setQcTree(DEFAULT_QC_TREE);
      setIsE4Scrap(false);
      setGrade('A');
      setNotes('');
      setGradeChangeReason('');
      setWarrantyNumber('');
      setInlineError(null);
      onDirtyChange(false);
      return;
    }

    setQcStep(1);
    setBoxStatus(null);
    setBoxDamageLevel(null);
    setSchemaPartStatuses({});
    setMissingSchemaPartIds([]);
    setSchemaProgress({ completed: 0, total: 0, allDone: true });
    setScratchLevel('LIGHT');
    setQcTree(DEFAULT_QC_TREE);
    setIsE4Scrap(activeUnit.qcGrade === 'E4');
    setGrade(activeUnit.qcGrade || 'A');
    setNotes(activeUnit.qcNotes ?? '');
    setGradeChangeReason('');
    setWarrantyNumber(activeUnit.warrantyNumber ?? '');
    setInlineError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeUnitId]);

  const isDirty = Boolean(
    activeUnit &&
      (boxStatus !== null ||
        Object.keys(schemaPartStatuses).length > 0 ||
        notes.trim().length > 0 ||
        warrantyNumber.trim().length > 0),
  );

  useEffect(() => {
    onDirtyChange(isDirty);
  }, [isDirty, onDirtyChange]);

  useEffect(() => {
    if (!activeUnit?.qcStartedAt) {
      setElapsedSeconds(0);
      return;
    }
    const startMs = Date.parse(activeUnit.qcStartedAt);
    if (Number.isNaN(startMs)) {
      setElapsedSeconds(0);
      return;
    }
    const update = () => setElapsedSeconds(Math.max(0, Math.floor((Date.now() - startMs) / 1000)));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [activeUnit?.qcStartedAt]);

  const recomputeGradeFromSteps = (
    nextTree: QcDecisionTree = latestTreeRef.current,
    nextBox: BoxStatus | null = latestBoxRef.current,
    nextStatuses: Record<string, PartIssueStatus> = latestStatusesRef.current,
    nextScratch: 'LIGHT' | 'DEEP' = latestScratchRef.current,
    nextBoxDamage: BoxDamageLevel | null = latestBoxDamageRef.current,
  ) => {
    latestTreeRef.current = nextTree;
    latestBoxRef.current = nextBox;
    latestBoxDamageRef.current = nextBoxDamage;
    latestStatusesRef.current = nextStatuses;
    latestScratchRef.current = nextScratch;
    const { syncedTree, grade: worstGrade } = computeGradeFromSteps(
      nextTree,
      nextBox,
      nextStatuses,
      nextScratch,
      nextBoxDamage,
    );
    latestTreeRef.current = syncedTree;
    setQcTree(syncedTree);
    setGrade(latestE4Ref.current ? 'E4' : worstGrade);
  };

  const handleToggleE4Scrap = (next: boolean) => {
    latestE4Ref.current = next;
    setIsE4Scrap(next);
    if (next) {
      if (latestBoxRef.current === null) {
        latestBoxRef.current = 'DAMAGED';
        latestBoxDamageRef.current = 'HEAVY';
        setBoxStatus('DAMAGED');
        setBoxDamageLevel('HEAVY');
      }
      setGrade('E4');
      setQcStep(2);
    } else {
      recomputeGradeFromSteps(
        latestTreeRef.current,
        latestBoxRef.current,
        latestStatusesRef.current,
        latestScratchRef.current,
        latestBoxDamageRef.current,
      );
    }
  };

  const handleDerivedFindingsChange = (findings: DerivedCellFindings) => {
    const nextTree: QcDecisionTree = {
      ...latestTreeRef.current,
      damageBlocksFunction: findings.damageBlocksFunction,
      missingBlocksFunction: findings.missingBlocksFunction,
    };
    setScratchLevel(findings.scratchLevel);
    recomputeGradeFromSteps(
      nextTree,
      latestBoxRef.current,
      latestStatusesRef.current,
      findings.scratchLevel,
      latestBoxDamageRef.current,
    );
  };

  const handleScanForQc = async (serialRaw?: string) => {
    const code = (serialRaw ?? scanInput).trim();
    if (!code) return;

    if (activeUnit && isDirty && activeUnit.erpSerial.toLowerCase() !== code.toLowerCase()) {
      const ok = await confirm({
        title: 'Aktif Muayeneyi Değiştir',
        message: `${activeUnit.erpSerial} için kaydedilmemiş muayene seçimleriniz var. Yeni seri (${code}) açılırsa mevcut form temizlenecektir. Devam edilsin mi?`,
        confirmLabel: 'Yeni Seriye Geç',
        danger: true,
      });
      if (!ok) return;
    }

    setBusy(true);
    setInlineError(null);
    try {
      const res = await api<QueueUnit | { unit: QueueUnit }>('/qc/scan', {
        method: 'POST',
        body: JSON.stringify({ erpSerial: code }),
      });
      const scannedUnit = 'unit' in res && res.unit ? res.unit : (res as QueueUnit);
      void playScanBeep(true);
      onActiveUnitChange(scannedUnit);
      setScanInput('');
      await onWorkflowChanged();
    } catch (err) {
      void playScanBeep(false);
      const msg = err instanceof Error ? err.message : 'Seri okutma başarısız';
      setInlineError(msg);
      toast(msg, 'error');
      scanInputRef.current?.focus();
    } finally {
      setBusy(false);
    }
  };

  const handleCloseActiveUnit = async () => {
    if (isDirty) {
      const ok = await confirm({
        title: 'Muayene Formunu Kapat',
        message: 'Henüz kaydedilmemiş muayene seçimleriniz ve notlarınız var. Formu kapatmak istediğinize emin misiniz?',
        confirmLabel: 'Formu Kapat',
        danger: true,
      });
      if (!ok) return;
    }
    onActiveUnitChange(null);
    setTimeout(() => scanInputRef.current?.focus(), 20);
  };

  const handleCompleteQc = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeUnit) return;

    if (boxStatus === null) {
      setQcStep(1);
      const msg = 'Lütfen 1. Adımda kutunun durumunu seçin.';
      setInlineError(msg);
      toast(msg, 'error');
      return;
    }

    if (boxStatus === 'DAMAGED' && boxDamageLevel === null) {
      setQcStep(1);
      const msg = 'Lütfen 1. Adımda kutu hasar seviyesini seçin.';
      setInlineError(msg);
      toast(msg, 'error');
      return;
    }

    if (!schemaProgress.allDone) {
      setQcStep(2);
      const remaining = Math.max(1, schemaProgress.total - schemaProgress.completed);
      const msg = `2. Adımda henüz incelenmemiş ${remaining} hücre bulunuyor. Tüm hücreleri tamamlamadan QC kaydı yapılamaz.`;
      setInlineError(msg);
      toast(msg, 'error');
      return;
    }

    const trimmedNotes = notes.trim();
    if (grade === 'D' || grade === 'E') {
      setInlineError('D veya E derecesi için alt kalite derecesini seçin (ör. D1, E2).');
      return;
    }
    if (!trimmedNotes) {
      setInlineError('Açıklama girilmesi zorunludur.');
      return;
    }
    const trimmedGradeReason = gradeChangeReason.trim();
    if (activeUnit.qcGrade && grade !== activeUnit.qcGrade && !trimmedGradeReason) {
      setInlineError(`Derece ${activeUnit.qcGrade} → ${grade} olarak değiştiriliyor. Derece değişikliği gerekçesini girin.`);
      return;
    }
    if (trimmedNotes.length > QC_NOTE_MAX_CHARS) {
      setInlineError(`Açıklama en fazla ${QC_NOTE_MAX_CHARS} karakter olabilir (şu an: ${trimmedNotes.length} karakter).`);
      return;
    }

    if (checkUnitWarrantyRequired(activeUnit) && !warrantyNumber.trim()) {
      setInlineError('Bu ürün grubu için garanti numarası girilmesi zorunludur (Robot Süpürge, Mutfak, Kahve/Espresso Makinesi, PC).');
      return;
    }

    setBusy(true);
    setInlineError(null);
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
          label: `Kutu durumu: ${
            boxStatus === 'INTACT'
              ? 'Kutu Sıfır'
              : boxStatus === 'MISSING'
                ? 'Kutu Yok (D)'
                : `Kutu Hasarlı (${
                    boxDamageLevel === 'MINIMAL'
                      ? 'Çok Az - A'
                      : boxDamageLevel === 'HEAVY'
                        ? 'Ağır - C'
                        : 'Orta - B'
                  })`
          }`,
          passed: boxStatus === 'INTACT' || (boxStatus === 'DAMAGED' && boxDamageLevel === 'MINIMAL'),
        },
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
          stepFindings,
          notes: trimmedNotes,
          ...(activeUnit.qcGrade && grade !== activeUnit.qcGrade ? { gradeChangeReason: trimmedGradeReason } : {}),
          warrantyNumber: warrantyNumber.trim() || undefined,
          checkpoints: [...treeCheckpoints, ...matchingCheckpoints],
          ...(missingSchemaPartIds.length > 0 ? { missingSchemaPartIds } : {}),
        }),
      });

      void playScanBeep(true);
      onActiveUnitChange(null);
      toast(
        `${res.labelPayload.erpSerial} (${res.labelPayload.productName}) için Derece ${grade} kaydedildi. Çıkış onayı bekliyor.`,
        'success',
      );
      await onWorkflowChanged();
      printLabelsDirectly(
        [res.labelPayload],
        () => {
          setTimeout(() => scanInputRef.current?.focus(), 40);
        },
        (fallbackMsg) => toast(fallbackMsg, 'info'),
      );
      setTimeout(() => scanInputRef.current?.focus(), 40);
    } catch (err) {
      void playScanBeep(false);
      const msg = err instanceof Error ? err.message : 'Muayene tamamlanamadı';
      setInlineError(msg);
      toast(msg, 'error');
    } finally {
      setBusy(false);
    }
  };

  const priorityCount = useMemo(() => inspectQueue.filter((u) => u.isPriorityQc).length, [inspectQueue]);
  const inProgressCount = useMemo(
    () => inspectQueue.filter((u) => u.status === 'QC_IN_PROGRESS').length,
    [inspectQueue],
  );

  const filteredQueue = useMemo(() => {
    const q = queueSearch.trim().toLowerCase();
    const list = inspectQueue.filter((u) => {
      if (queueFilter === 'priority' && !u.isPriorityQc) return false;
      if (queueFilter === 'in_progress' && u.status !== 'QC_IN_PROGRESS') return false;
      if (!q) return true;
      const barcode = (u.barcodeCode ?? u.variant.barcodes[0]?.code ?? '').toLowerCase();
      return (
        u.erpSerial.toLowerCase().includes(q) ||
        u.variant.product.name.toLowerCase().includes(q) ||
        u.variant.sku.toLowerCase().includes(q) ||
        barcode.includes(q)
      );
    });
    return [...list].sort((a, b) => Number(Boolean(b.isPriorityQc)) - Number(Boolean(a.isPriorityQc)));
  }, [inspectQueue, queueFilter, queueSearch]);

  return (
    <div>
      {canWriteQc && (
        <form
          className="card"
          onSubmit={(e) => {
            e.preventDefault();
            void handleScanForQc();
          }}
        >
          <div className="card-header" style={{ marginBottom: 10 }}>
            <div>
              <h2 className="card-title">
                <IconScan size={18} />
                <span>ERP Seri Numarası Okut (Teslim Al ve Muayene Başlat)</span>
              </h2>
              <p className="card-desc">
                Cihazın ERP serisini okuttuğunuzda teslim alma saati sunucu saatiyle kaydedilir. Odak için <code className="code-pill">F2</code> kullanabilirsiniz.
              </p>
            </div>
          </div>

          <div className="toolbar">
            <input
              ref={scanInputRef}
              autoFocus
              className="mono"
              aria-label="10 haneli ERP Seri Numarası"
              placeholder="10 haneli ERP Seri No okutun (ör. 1000000001)…"
              value={scanInput}
              onChange={(e) => setScanInput(e.target.value)}
              style={{ flex: 1, minWidth: 260, fontSize: 15, padding: '9px 12px' }}
            />
            <button type="submit" className="btn primary" disabled={busy || !scanInput.trim()}>
              <IconScan size={16} />
              <span>{busy ? 'Yükleniyor…' : 'Teslim Al ve Başlat'}</span>
            </button>
          </div>
        </form>
      )}

      {inlineError && (
        <div className="error" role="alert" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <IconAlert size={16} />
          <span>{inlineError}</span>
        </div>
      )}

      {activeUnit && (
        <ActiveInspectionPanel
          me={me}
          unit={activeUnit}
          canWriteQc={canWriteQc}
          busy={busy}
          elapsedSeconds={elapsedSeconds}
          qcStep={qcStep}
          setQcStep={setQcStep}
          boxStatus={boxStatus}
          onSelectBoxStatus={(nextBox) => {
            setBoxStatus(nextBox);
            setBoxDamageLevel(null);
            latestBoxDamageRef.current = null;
            setInlineError(null);
            recomputeGradeFromSteps(latestTreeRef.current, nextBox, latestStatusesRef.current, latestScratchRef.current, null);
            if (nextBox !== 'DAMAGED') {
              setQcStep(2);
            }
          }}
          boxDamageLevel={boxDamageLevel}
          onSelectBoxDamageLevel={(lvl) => {
            setBoxDamageLevel(lvl);
            latestBoxDamageRef.current = lvl;
            setInlineError(null);
            recomputeGradeFromSteps(latestTreeRef.current, latestBoxRef.current, latestStatusesRef.current, latestScratchRef.current, lvl);
            setQcStep(2);
          }}
          schemaPartStatuses={schemaPartStatuses}
          onPartStatusesChange={(nextStatuses) => {
            setSchemaPartStatuses(nextStatuses);
            recomputeGradeFromSteps(latestTreeRef.current, latestBoxRef.current, nextStatuses, latestScratchRef.current);
          }}
          onMissingPartIdsChange={setMissingSchemaPartIds}
          onDerivedFindingsChange={handleDerivedFindingsChange}
          schemaProgress={schemaProgress}
          onSchemaProgressChange={setSchemaProgress}
          scratchLevel={scratchLevel}
          onScratchLevelChange={(lvl) => {
            setScratchLevel(lvl);
            recomputeGradeFromSteps(latestTreeRef.current, latestBoxRef.current, latestStatusesRef.current, lvl);
          }}
          qcTree={qcTree}
          onTreeChange={(nextTree) =>
            recomputeGradeFromSteps(nextTree, latestBoxRef.current, latestStatusesRef.current, latestScratchRef.current)
          }
          isE4Scrap={isE4Scrap}
          onToggleE4Scrap={handleToggleE4Scrap}
          grade={grade}
          onGradeChange={handleGradeChange}
          gradeLock={gradeLock}
          notes={notes}
          onNotesChange={setNotes}
          gradeChangeReason={gradeChangeReason}
          onGradeChangeReasonChange={setGradeChangeReason}
          warrantyNumber={warrantyNumber}
          onWarrantyChange={setWarrantyNumber}
          onNotice={(m) => toast(m, 'success')}
          onError={(m) => toast(m, 'error')}
          onSubmit={handleCompleteQc}
          onClose={() => void handleCloseActiveUnit()}
          onOpenCard={onOpenCard}
          onOpenReassign={onOpenReassign}
          onOpenPrintPreview={onOpenPrintPreview}
        />
      )}

      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">QC Bekleyen ve İşlemdeki Cihazlar ({inspectQueue.length})</h2>
            <p className="card-desc">
              Yalnızca size zimmetlenen cihazlar listelenir; sipariş öncelikli cihazlar en üstte gösterilir.
            </p>
          </div>

          <div className="toolbar">
            <div className="filter-pills" role="group" aria-label="Kuyruk filtresi">
              <button
                type="button"
                className="filter-pill"
                aria-pressed={queueFilter === 'all'}
                onClick={() => setQueueFilter('all')}
              >
                Tümü ({inspectQueue.length})
              </button>
              <button
                type="button"
                className="filter-pill"
                aria-pressed={queueFilter === 'priority'}
                onClick={() => setQueueFilter('priority')}
              >
                Öncelikli ({priorityCount})
              </button>
              <button
                type="button"
                className="filter-pill"
                aria-pressed={queueFilter === 'in_progress'}
                onClick={() => setQueueFilter('in_progress')}
              >
                Devam Eden ({inProgressCount})
              </button>
            </div>

            <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
              <span style={{ position: 'absolute', left: 9, color: 'var(--muted)', display: 'inline-flex', pointerEvents: 'none' }}>
                <IconSearch size={14} />
              </span>
              <input
                aria-label="Kuyrukta seri, barkod veya ürün ara"
                placeholder="Seri, barkod veya ürün ara…"
                value={queueSearch}
                onChange={(e) => setQueueSearch(e.target.value)}
                style={{ width: 210, paddingLeft: 30, paddingTop: 5, paddingBottom: 5, fontSize: 12.5 }}
              />
            </div>
          </div>
        </div>

        {filteredQueue.length === 0 ? (
          <div className="empty-state-card">
            <div className="empty-state-icon">
              <IconScan size={20} />
            </div>
            <div className="empty-state-title">
              {inspectQueue.length === 0
                ? 'Muayene bekleyen cihazınız bulunmuyor'
                : 'Filtre veya aramaya uygun cihaz bulunamadı'}
            </div>
            <p className="empty-state-desc">
              {inspectQueue.length === 0
                ? 'Depocudan teslim aldığınız cihazlar burada muayene sırasına girecektir.'
                : 'Arama metnini temizleyerek tüm zimmetli cihazlarınızı görüntüleyebilirsiniz.'}
            </p>
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>ERP Seri No</th>
                  <th>Ürün ve Kategori</th>
                  <th className="col-hide-tablet">Barkod</th>
                  <th className="col-hide-tablet">Teslim Zinciri</th>
                  <th>Alım Saati</th>
                  <th>Durum</th>
                  <th>İşlem</th>
                </tr>
              </thead>
              <tbody>
                {filteredQueue.map((u) => {
                  const barcode = u.barcodeCode ?? u.variant.barcodes[0]?.code ?? u.variant.sku;
                  return (
                    <tr key={u.id} className={u.isPriorityQc ? 'row-priority' : undefined}>
                      <td>
                        <span className="code-pill">{u.erpSerial}</span>
                        {u.isPriorityQc && (
                          <div style={{ marginTop: 4 }}>
                            <span className="badge priority">ÖNCELİKLİ</span>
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
                        <div className="mobile-row-meta">
                          Barkod: <span className="mono">{barcode}</span>
                          {u.latestTransfer ? ` · ${u.latestTransfer.handedOverByName ?? 'Depo'} → ${u.latestTransfer.acceptedByName ?? 'KK'}` : ''}
                        </div>
                      </td>
                      <td className="col-hide-tablet">
                        <span className="code-pill">{barcode}</span>
                      </td>
                      <td className="col-hide-tablet" style={{ fontSize: 12 }}>
                        {u.latestTransfer ? (
                          <div>
                            <strong>{u.latestTransfer.handedOverByName ?? 'Depo'}</strong> →{' '}
                            <strong>{u.latestTransfer.acceptedByName ?? 'KK'}</strong>
                            <div className="muted" style={{ fontSize: 11 }}>
                              {u.latestTransfer.transferNo}
                            </div>
                          </div>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="muted" style={{ fontSize: 12 }}>
                        {fmtDateTime(u.qcStartedAt)}
                        {u.qcStartedBy ? ` · ${u.qcStartedBy.name}` : ''}
                      </td>
                      <td>
                        <span className={`badge ${u.status === 'QC_IN_PROGRESS' ? 'info' : 'DRAFT'}`}>
                          {UNIT_STATUS_TR[u.status] ?? u.status}
                        </span>
                      </td>
                      <td>
                        <div className="toolbar">
                          <button
                            type="button"
                            className="sm primary"
                            disabled={busy}
                            onClick={() => void handleScanForQc(u.erpSerial)}
                          >
                            {u.status === 'QC_IN_PROGRESS' ? 'Devam Et' : 'Başlat'}
                          </button>
                          <button
                            type="button"
                            className="sm secondary"
                            onClick={() => onOpenCard(u.erpSerial)}
                            title="Muayene Kartı ve Teslim Zinciri"
                          >
                            <IconClipboard size={13} />
                            <span>Kart</span>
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
}
