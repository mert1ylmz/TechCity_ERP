import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CellDecision,
  CellStatus,
  DerivedCellFindings,
  PartIssueStatus,
  SchemaPartType,
} from '../qcTypes';
import { playScanBeep, playScanTone } from '../utils/scanSound';
import {
  computeCssSliceStyle,
  normalizeCellBox,
  RenderedSliceRect,
  renderMagnifierToCanvas,
  renderSlicedCellToCanvas,
} from '../utils/virtualSlicer';
import {
  IconAlert,
  IconCheck,
  IconChevronRight,
  IconClock,
  IconReturn,
  IconShield,
  IconWrench,
  IconZoom,
} from './Icons';

export interface StepperSchemaPart {
  id: string;
  sequenceOrder?: number;
  partCode: string;
  partName: string;
  partType?: SchemaPartType;
  allowMissing?: boolean;
  coordX: number | string;
  coordY: number | string;
  bboxYmin?: number | null;
  bboxXmin?: number | null;
  bboxYmax?: number | null;
  bboxXmax?: number | null;
  viewLabel?: string | null;
  targetX?: number | string | null;
  targetY?: number | string | null;
  isSalvageable: boolean;
  stocks?: { id: string; warehouseLocation: string; quantityAvailable: number }[];
  compatibleStock?: number;
}

interface CellInspectionStepperProps {
  parts: StepperSchemaPart[];
  imgElement: HTMLImageElement | null;
  imgLoaded: boolean;
  imgError: boolean;
  corsRestricted?: boolean;
  resolvedImgUrl: string;
  unitId?: string;
  unitGrade?: string | null;
  busy?: boolean;
  onPartStatusesChange?: (statuses: Record<string, PartIssueStatus>) => void;
  onMissingPartIdsChange?: (missingIds: string[]) => void;
  onDerivedFindingsChange?: (findings: DerivedCellFindings) => void;
  onProgressChange?: (info: { completed: number; total: number; allDone: boolean }) => void;
  onReportDeficiency?: (partId: string) => Promise<void>;
}

const PART_TYPE_META: Record<SchemaPartType, { label: string; badgeClass: string }> = {
  CHASSIS_ANGLE: { label: 'Dış Kasa Açısı', badgeClass: 'badge info' },
  ACCESSORY_CONSUMABLE: { label: 'Aksesuar / Sarf Malzeme', badgeClass: 'badge warn' },
  SPARE_PART: { label: 'Yedek Parça', badgeClass: 'badge ACTIVE' },
};

const STATUS_LABEL_TR: Record<CellStatus, string> = {
  INTACT: 'Sıfır',
  SCRATCH: 'Çizik',
  CRACKED: 'Çatlak',
  DAMAGED: 'Kırık',
  MISSING: 'Eksik',
};

const SUBQUESTION_META: Record<
  Exclude<CellStatus, 'INTACT'>,
  {
    kind: 'scratch' | 'blocks';
    question: string;
    optA: string;
    optB: string;
  }
> = {
  SCRATCH: {
    kind: 'scratch',
    question: 'Çizik seviyesi nedir?',
    optA: '(A) Kılcal / Hafif Çizik (C)',
    optB: '(B) Derin / Belirgin Çizik (D)',
  },
  CRACKED: {
    kind: 'blocks',
    question: 'Çatlak ürünün çalışmasını / ana işlevini engelliyor mu?',
    optA: '(A) Hayır, Kozmetik (D2)',
    optB: '(B) Evet, İşlevi Engelliyor (E2)',
  },
  DAMAGED: {
    kind: 'blocks',
    question: 'Kırık ürünün çalışmasını / ana işlevini engelliyor mu?',
    optA: '(A) Hayır, Kozmetik (D2)',
    optB: '(B) Evet, İşlevi Engelliyor (E2)',
  },
  MISSING: {
    kind: 'blocks',
    question: 'Eksik parça ürünün kullanımını / çalışmasını engelliyor mu?',
    optA: '(A) Hayır, Kullanıma Engel Değil (D3)',
    optB: '(B) Evet, Kullanıma Engel (E3)',
  },
};

const ANTI_RUSH_LOCK_MS = 250;

function isDecisionComplete(dec: CellDecision | null): boolean {
  if (!dec) return false;
  if (dec.status === 'INTACT') return true;
  if (dec.status === 'SCRATCH') {
    return dec.scratchLevel === 'LIGHT' || dec.scratchLevel === 'DEEP';
  }
  return typeof dec.blocksFunction === 'boolean';
}

function formatSubAnswerLabel(dec: CellDecision | null): string {
  if (!dec || dec.status === 'INTACT') return '';
  if (dec.status === 'SCRATCH') {
    if (dec.scratchLevel === 'LIGHT') return 'Kılcal (C)';
    if (dec.scratchLevel === 'DEEP') return 'Derin (D)';
    return 'Alt Soru Bekliyor';
  }
  if (dec.blocksFunction === false) {
    return dec.status === 'MISSING' ? 'Engel Değil (D3)' : 'Kozmetik (D2)';
  }
  if (dec.blocksFunction === true) {
    return dec.status === 'MISSING' ? 'Kullanıma Engel (E3)' : 'İşlevi Engelliyor (E2)';
  }
  return 'Alt Soru Bekliyor';
}

export function CellInspectionStepper({
  parts,
  imgElement,
  imgLoaded,
  imgError,
  corsRestricted = false,
  resolvedImgUrl,
  unitId,
  busy = false,
  onPartStatusesChange,
  onMissingPartIdsChange,
  onDerivedFindingsChange,
  onProgressChange,
  onReportDeficiency,
}: CellInspectionStepperProps) {
  const orderedParts = useMemo(
    () =>
      [...parts].sort((a, b) => {
        const seqDiff = (a.sequenceOrder ?? 0) - (b.sequenceOrder ?? 0);
        if (seqDiff !== 0) return seqDiff;
        return a.partCode.localeCompare(b.partCode, undefined, { numeric: true, sensitivity: 'base' });
      }),
    [parts],
  );

  const [currentIndex, setCurrentIndex] = useState(0);
  const [decisions, setDecisions] = useState<Record<string, CellDecision>>({});
  const [lockActive, setLockActive] = useState(false);
  const [fastPassWarn, setFastPassWarn] = useState(false);

  const [magnifierEnabled, setMagnifierEnabled] = useState(false);
  const [lensPos, setLensPos] = useState<{ x: number; y: number } | null>(null);
  const [sliceRect, setSliceRect] = useState<RenderedSliceRect | null>(null);
  const [wrapSize, setWrapSize] = useState<{ width: number; height: number }>({ width: 640, height: 460 });

  const canvasWrapRef = useRef<HTMLDivElement | null>(null);
  const mainCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const lensCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const advanceTimerRef = useRef<number | null>(null);
  const lockTimerRef = useRef<number | null>(null);
  const onPartStatusesChangeRef = useRef(onPartStatusesChange);
  const onMissingPartIdsChangeRef = useRef(onMissingPartIdsChange);
  const onDerivedFindingsChangeRef = useRef(onDerivedFindingsChange);
  const onProgressChangeRef = useRef(onProgressChange);
  onPartStatusesChangeRef.current = onPartStatusesChange;
  onMissingPartIdsChangeRef.current = onMissingPartIdsChange;
  onDerivedFindingsChangeRef.current = onDerivedFindingsChange;
  onProgressChangeRef.current = onProgressChange;

  const partIdsKey = useMemo(() => orderedParts.map((p) => p.id).join(','), [orderedParts]);

  useEffect(() => {
    setCurrentIndex(0);
    setDecisions({});
    setFastPassWarn(false);
    setLensPos(null);
  }, [unitId, partIdsKey]);

  const activePart = orderedParts[currentIndex] ?? null;
  const activeDecision = activePart ? decisions[activePart.id] ?? null : null;
  const activePartType: SchemaPartType = activePart?.partType ?? 'SPARE_PART';
  // "Eksik / Yok" her hücrede seçilebilir (dış kasa yüzeyleri dahil)
  const allowMissing = Boolean(activePart);

  const triggerCellLock = useCallback(() => {
    setLockActive(true);
    if (lockTimerRef.current) window.clearTimeout(lockTimerRef.current);
    lockTimerRef.current = window.setTimeout(() => setLockActive(false), ANTI_RUSH_LOCK_MS);
  }, []);

  useEffect(() => {
    triggerCellLock();
    return () => {
      if (lockTimerRef.current) window.clearTimeout(lockTimerRef.current);
      if (advanceTimerRef.current) window.clearTimeout(advanceTimerRef.current);
    };
  }, [currentIndex, triggerCellLock]);

  const completedCount = useMemo(
    () => orderedParts.filter((p) => isDecisionComplete(decisions[p.id] ?? null)).length,
    [orderedParts, decisions],
  );
  const allDone = orderedParts.length === 0 || completedCount >= orderedParts.length;

  const defectiveCount = useMemo(
    () =>
      Object.values(decisions).filter(
        (d) => d.status === 'SCRATCH' || d.status === 'CRACKED' || d.status === 'DAMAGED',
      ).length,
    [decisions],
  );

  const missingIds = useMemo(
    () => Object.values(decisions).filter((d) => d.status === 'MISSING').map((d) => d.partId),
    [decisions],
  );

  useEffect(() => {
    const statusMap: Record<string, PartIssueStatus> = {};
    let hasDeepScratch = false;
    let damageBlocksFunction = false;
    let missingBlocksFunction = false;

    for (const d of Object.values(decisions)) {
      if (d.status !== 'INTACT') {
        statusMap[d.partId] = d.status;
      }
      if (d.status === 'SCRATCH' && d.scratchLevel === 'DEEP') {
        hasDeepScratch = true;
      }
      if ((d.status === 'CRACKED' || d.status === 'DAMAGED') && d.blocksFunction === true) {
        damageBlocksFunction = true;
      }
      if (d.status === 'MISSING' && d.blocksFunction === true) {
        missingBlocksFunction = true;
      }
    }

    onDerivedFindingsChangeRef.current?.({
      scratchLevel: hasDeepScratch ? 'DEEP' : 'LIGHT',
      damageBlocksFunction,
      missingBlocksFunction,
    });
    onPartStatusesChangeRef.current?.(statusMap);
    onMissingPartIdsChangeRef.current?.(missingIds);
    onProgressChangeRef.current?.({ completed: completedCount, total: orderedParts.length, allDone });
  }, [decisions, missingIds, completedCount, orderedParts.length, allDone]);

  const orderedPartsRef = useRef(orderedParts);
  orderedPartsRef.current = orderedParts;

  const redrawActiveCanvas = useCallback(() => {
    if (corsRestricted || !activePart || !imgElement || !imgLoaded || imgError || !mainCanvasRef.current) return;
    const box = normalizeCellBox(activePart, orderedPartsRef.current);
    const rect = renderSlicedCellToCanvas(mainCanvasRef.current, imgElement, box);
    setSliceRect(rect);
  }, [corsRestricted, activePart, imgElement, imgLoaded, imgError]);

  useEffect(() => {
    redrawActiveCanvas();
    const wrap = canvasWrapRef.current;
    if (wrap && typeof ResizeObserver !== 'undefined') {
      const ro = new ResizeObserver((entries) => {
        const cr = entries[0]?.contentRect;
        if (cr && cr.width > 0 && cr.height > 0) {
          setWrapSize({ width: Math.round(cr.width), height: Math.round(cr.height) });
        }
        redrawActiveCanvas();
      });
      ro.observe(wrap);
      return () => ro.disconnect();
    }
    const onResize = () => redrawActiveCanvas();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [redrawActiveCanvas]);

  const goNext = useCallback(() => {
    if (!activePart || !isDecisionComplete(decisions[activePart.id] ?? null)) return;
    if (currentIndex < orderedParts.length - 1) {
      setCurrentIndex((i) => i + 1);
      setLensPos(null);
    }
  }, [activePart, decisions, currentIndex, orderedParts.length]);

  const scheduleAutoAdvance = useCallback(
    (nextDecisions: Record<string, CellDecision>) => {
      if (advanceTimerRef.current) window.clearTimeout(advanceTimerRef.current);
      if (currentIndex >= orderedParts.length - 1) return;

      const vals = Object.values(nextDecisions);
      if (vals.length >= 3 && vals.every((d) => d.status === 'INTACT')) {
        const sorted = [...vals].sort((a, b) => a.decidedAt - b.decidedAt);
        const avgSpan = (sorted[sorted.length - 1].decidedAt - sorted[0].decidedAt) / Math.max(1, sorted.length - 1);
        if (avgSpan < 700) {
          setFastPassWarn(true);
        }
      }

      advanceTimerRef.current = window.setTimeout(() => {
        setCurrentIndex((i) => Math.min(orderedParts.length - 1, i + 1));
        setLensPos(null);
      }, 280);
    },
    [currentIndex, orderedParts.length],
  );

  const selectStatus = useCallback(
    (status: CellStatus) => {
      if (!activePart || lockActive) return;
      if (status === 'MISSING' && !allowMissing) return;
      if (advanceTimerRef.current) {
        window.clearTimeout(advanceTimerRef.current);
        advanceTimerRef.current = null;
      }

      const prev = decisions[activePart.id];
      const keepSameSub = prev?.status === status;
      const nextDec: CellDecision = {
        partId: activePart.id,
        status,
        scratchLevel: status === 'SCRATCH' && keepSameSub ? prev?.scratchLevel ?? null : null,
        blocksFunction:
          (status === 'CRACKED' || status === 'DAMAGED' || status === 'MISSING') && keepSameSub
            ? prev?.blocksFunction ?? null
            : null,
        decidedAt: Date.now(),
      };
      const nextDecisions = { ...decisions, [activePart.id]: nextDec };
      setDecisions(nextDecisions);

      if (status === 'INTACT') {
        void playScanBeep(true);
        scheduleAutoAdvance(nextDecisions);
      } else {
        void playScanTone('warn');
      }
    },
    [activePart, lockActive, allowMissing, decisions, scheduleAutoAdvance],
  );

  const selectScratchLevel = useCallback(
    (level: 'LIGHT' | 'DEEP') => {
      if (!activePart || lockActive) return;
      const prev = decisions[activePart.id];
      if (!prev || prev.status !== 'SCRATCH') return;

      const nextDec: CellDecision = {
        ...prev,
        scratchLevel: level,
        decidedAt: Date.now(),
      };
      const nextDecisions = { ...decisions, [activePart.id]: nextDec };
      setDecisions(nextDecisions);
      void playScanBeep(true);
      scheduleAutoAdvance(nextDecisions);
    },
    [activePart, lockActive, decisions, scheduleAutoAdvance],
  );

  const selectBlocksFunction = useCallback(
    (blocks: boolean) => {
      if (!activePart || lockActive) return;
      const prev = decisions[activePart.id];
      if (!prev || (prev.status !== 'CRACKED' && prev.status !== 'DAMAGED' && prev.status !== 'MISSING')) return;

      const nextDec: CellDecision = {
        ...prev,
        blocksFunction: blocks,
        decidedAt: Date.now(),
      };
      const nextDecisions = { ...decisions, [activePart.id]: nextDec };
      setDecisions(nextDecisions);
      void playScanTone(blocks ? 'warn' : 'ok');
      scheduleAutoAdvance(nextDecisions);
    },
    [activePart, lockActive, decisions, scheduleAutoAdvance],
  );

  // Klavye kısayolları (yalnızca text input odağı dışındayken)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (!activePart) return;

      const key = e.key.toLowerCase();
      if (key === '1') {
        e.preventDefault();
        selectStatus('INTACT');
      } else if (key === '2') {
        e.preventDefault();
        selectStatus('SCRATCH');
      } else if (key === '3') {
        e.preventDefault();
        selectStatus('CRACKED');
      } else if (key === '4') {
        e.preventDefault();
        selectStatus('DAMAGED');
      } else if (key === '5' && allowMissing) {
        e.preventDefault();
        selectStatus('MISSING');
      } else if (key === 'a' && activeDecision && activeDecision.status !== 'INTACT') {
        e.preventDefault();
        if (activeDecision.status === 'SCRATCH') selectScratchLevel('LIGHT');
        else selectBlocksFunction(false);
      } else if (key === 'b' && activeDecision && activeDecision.status !== 'INTACT') {
        e.preventDefault();
        if (activeDecision.status === 'SCRATCH') selectScratchLevel('DEEP');
        else selectBlocksFunction(true);
      } else if (key === 'z') {
        e.preventDefault();
        setMagnifierEnabled((v) => !v);
        setLensPos(null);
      } else if (e.key === 'ArrowLeft' && currentIndex > 0) {
        e.preventDefault();
        setCurrentIndex((i) => Math.max(0, i - 1));
        setLensPos(null);
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        goNext();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activePart,
    activeDecision,
    allowMissing,
    currentIndex,
    goNext,
    selectStatus,
    selectScratchLevel,
    selectBlocksFunction,
  ]);

  if (!activePart) {
    return null;
  }

  const activeComplete = isDecisionComplete(activeDecision);
  const canGoNext = activeComplete && currentIndex < orderedParts.length - 1;
  const pct = orderedParts.length > 0 ? Math.round((completedCount / orderedParts.length) * 100) : 0;
  const typeMeta = PART_TYPE_META[activePartType];
  const activeBox = normalizeCellBox(activePart, orderedParts);
  const cssSliceStyle =
    corsRestricted && imgLoaded && !imgError && imgElement
      ? computeCssSliceStyle(activeBox, imgElement.naturalWidth, imgElement.naturalHeight, wrapSize.width, wrapSize.height)
      : null;
  // Dış kasa açılarında kontrol edilecek yüzeyin hücre içindeki göreli konumu (0..1)
  const targetRel = (() => {
    if (activePart.targetX == null || activePart.targetY == null) return null;
    const tx = Number(activePart.targetX) * 10;
    const ty = Number(activePart.targetY) * 10;
    if (!Number.isFinite(tx) || !Number.isFinite(ty)) return null;
    const rx = (tx - activeBox.xmin) / Math.max(1, activeBox.xmax - activeBox.xmin);
    const ry = (ty - activeBox.ymin) / Math.max(1, activeBox.ymax - activeBox.ymin);
    return rx >= 0 && rx <= 1 && ry >= 0 && ry <= 1 ? { rx, ry, tx, ty } : null;
  })();
  const targetPinLabel = activePart.partName;
  const subMeta = activeDecision && activeDecision.status !== 'INTACT' ? SUBQUESTION_META[activeDecision.status] : null;
  const awaitingSubAnswer = Boolean(subMeta && !activeComplete);

  const highestUnlockedIndex = orderedParts.reduce((maxIdx, _p, idx) => {
    if (idx === 0) return 0;
    const prevComplete = isDecisionComplete(decisions[orderedParts[idx - 1].id] ?? null);
    return prevComplete && maxIdx === idx - 1 ? idx : maxIdx;
  }, 0);

  return (
    <div className="cell-stepper">
      <div className="cell-stepper-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <span className="badge info">
            Hücre {currentIndex + 1} / {orderedParts.length}
          </span>
          <span className="code-pill">#{activePart.partCode}</span>
          <strong style={{ fontSize: 15 }}>{activePart.partName}</strong>
          {activePart.viewLabel && <span className="muted" style={{ fontSize: 13 }}>· {activePart.viewLabel}</span>}
          <span className={typeMeta.badgeClass}>{typeMeta.label}</span>
        </div>

        <div className="cell-stepper-stats" aria-live="polite">
          <span>
            Tamamlanan: <strong>{completedCount}/{orderedParts.length}</strong>
          </span>
          <span>
            Kusurlu: <strong style={{ color: defectiveCount > 0 ? 'var(--warn)' : undefined }}>{defectiveCount}</strong>
          </span>
          <span>
            Eksik: <strong style={{ color: missingIds.length > 0 ? 'var(--danger)' : undefined }}>{missingIds.length}</strong>
          </span>
        </div>
      </div>

      <div className="progress-track" style={{ marginBottom: 12 }} aria-hidden="true">
        <div className={`progress-fill ${allDone ? 'complete' : ''}`} style={{ width: `${pct}%` }} />
      </div>

      {fastPassWarn && (
        <div className="info-banner" role="status" style={{ marginBottom: 12 }}>
          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
            <IconClock size={15} />
            <span>Çok hızlı ardışık onay algılandı — lütfen her hücreyi fiziksel ürünle birebir karşılaştırdığınızdan emin olun.</span>
          </span>
          <button type="button" className="sm secondary" onClick={() => setFastPassWarn(false)}>
            Anladım
          </button>
        </div>
      )}

      <div className="cell-stepper-grid">
        {/* SOL PANEL: Dev Boyutlu Sanal Kırpılmış Hücre Odağı + Büyüteç + Mini-Harita */}
        <div className="cell-focus-col">
          <div className="cell-canvas-toolbar">
            <span className="muted" style={{ fontSize: 12 }}>
              Hücre odağı ({activeBox.xmax - activeBox.xmin}×{activeBox.ymax - activeBox.ymin} birim)
            </span>
            <button
              type="button"
              className={`sm ${magnifierEnabled ? 'primary' : 'secondary'}`}
              aria-pressed={magnifierEnabled}
              onClick={() => {
                setMagnifierEnabled((v) => !v);
                setLensPos(null);
              }}
            >
              <IconZoom size={14} />
              <span>{magnifierEnabled ? '4x Büyüteç Açık (Z)' : '4x Büyüteç (Z)'}</span>
            </button>
          </div>

          {activePartType === 'CHASSIS_ANGLE' && (
            <div className="cell-target-hint" role="note">
              {activePart.viewLabel ? `${activePart.viewLabel} üzerinde ` : ''}
              {targetRel ? 'işaretli ' : ''}
              <strong>{activePart.partName}</strong> yüzeyini çizik / çatlak / kırık açısından kontrol edin.
            </div>
          )}

          <div
            ref={canvasWrapRef}
            className="cell-canvas-wrap"
            style={{ cursor: magnifierEnabled && !corsRestricted ? 'zoom-in' : 'default' }}
            onPointerMove={(e) => {
              if (corsRestricted || !magnifierEnabled || !imgElement || !sliceRect || !mainCanvasRef.current) return;
              const rect = mainCanvasRef.current.getBoundingClientRect();
              const x = e.clientX - rect.left;
              const y = e.clientY - rect.top;
              if (lensCanvasRef.current) {
                const inside = renderMagnifierToCanvas(lensCanvasRef.current, imgElement, sliceRect, x, y, 4);
                setLensPos(inside ? { x, y } : null);
              }
            }}
            onPointerLeave={() => {
              if (magnifierEnabled) setLensPos(null);
            }}
          >
            {imgError ? (
              <div className="error" style={{ margin: 16 }}>
                Şema görseli yüklenemedi (<code className="code-pill">{resolvedImgUrl}</code>).
              </div>
            ) : !imgLoaded ? (
              <div className="skeleton-line" style={{ width: '100%', height: 460 }} />
            ) : corsRestricted && cssSliceStyle ? (
              <div className="cell-css-slice-stage">
                <img
                  src={resolvedImgUrl}
                  alt={`#${activePart.partCode} ${activePart.partName} odak görseli`}
                  style={{
                    position: 'absolute',
                    width: `${cssSliceStyle.width}px`,
                    height: `${cssSliceStyle.height}px`,
                    left: `${cssSliceStyle.left}px`,
                    top: `${cssSliceStyle.top}px`,
                    maxWidth: 'none',
                    pointerEvents: 'none',
                    userSelect: 'none',
                  }}
                />
                {targetRel && (
                  <div
                    className="cell-target-pin"
                    data-flip={targetRel.ry > 0.8 || undefined}
                    aria-hidden="true"
                    style={{
                      left: cssSliceStyle.left + (targetRel.tx / 1000) * cssSliceStyle.width,
                      top: cssSliceStyle.top + (targetRel.ty / 1000) * cssSliceStyle.height,
                    }}
                  >
                    <span>{targetPinLabel}</span>
                  </div>
                )}
              </div>
            ) : (
              <canvas
                ref={mainCanvasRef}
                className="cell-focus-canvas"
                aria-label={`#${activePart.partCode} ${activePart.partName} odak görseli`}
              />
            )}

            {!corsRestricted && imgLoaded && !imgError && targetRel && sliceRect && mainCanvasRef.current && (
              <div
                className="cell-target-pin"
                data-flip={targetRel.ry > 0.8 || undefined}
                aria-hidden="true"
                style={{
                  left: mainCanvasRef.current.offsetLeft + sliceRect.dstX + targetRel.rx * sliceRect.dstW,
                  top: mainCanvasRef.current.offsetTop + sliceRect.dstY + targetRel.ry * sliceRect.dstH,
                }}
              >
                <span>{targetPinLabel}</span>
              </div>
            )}

            <canvas
              ref={lensCanvasRef}
              className="cell-magnifier-lens"
              style={{
                display: !corsRestricted && magnifierEnabled && lensPos ? 'block' : 'none',
                left: lensPos ? Math.max(8, lensPos.x - 98) : 0,
                top: lensPos ? Math.max(8, lensPos.y - 210) : 0,
              }}
              aria-hidden="true"
            />
          </div>

          {/* Bağlam Mini-Haritası */}
          <div className="cell-minimap" aria-label="Hücre ilerleme mini haritası">
            <div className="cell-minimap-head">
              <span>Hücre Sırası (Önceki hücrelere tıklayıp düzeltebilirsiniz)</span>
              <span className="muted">{orderedParts.length} hücre</span>
            </div>
            <div className="cell-minimap-pills">
              {orderedParts.map((pt, idx) => {
                const dec = decisions[pt.id] ?? null;
                const complete = isDecisionComplete(dec);
                const isCur = idx === currentIndex;
                const isUnlocked = idx <= highestUnlockedIndex || complete;
                let stateCls = 'pending';
                if (dec?.status === 'MISSING') stateCls = 'missing';
                else if (dec?.status === 'INTACT') stateCls = 'ok';
                else if (dec?.status === 'SCRATCH' || dec?.status === 'CRACKED') stateCls = 'warn';
                else if (dec?.status === 'DAMAGED') stateCls = 'danger';

                return (
                  <button
                    key={pt.id}
                    type="button"
                    disabled={!isUnlocked}
                    className={`minimap-pill ${stateCls} ${isCur ? 'current' : ''}`}
                    title={`#${pt.partCode} ${pt.partName}`}
                    onClick={() => {
                      if (!isUnlocked) return;
                      setCurrentIndex(idx);
                      setLensPos(null);
                    }}
                  >
                    <span>#{pt.partCode}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* SAĞ PANEL: 5 Seçenekli Hücre Kararı + Seçime Göre Zorunlu Alt Soru */}
        <div className="cell-decision-col">
          <div className="decision-stage-card">
            <div className="decision-stage-title">
              <span>Hücre Durumu Seçimi</span>
              <span className={`badge ${activeDecision ? (activeComplete ? 'ok' : 'warn') : 'DRAFT'}`}>
                {activeDecision ? STATUS_LABEL_TR[activeDecision.status] : 'Seçim Zorunlu'}
              </span>
            </div>

            <div className="decision-btn-grid-5" style={{ marginTop: 10 }}>
              <button
                type="button"
                disabled={lockActive}
                aria-pressed={activeDecision?.status === 'INTACT'}
                className={`decision-btn decision-btn-wide ${activeDecision?.status === 'INTACT' ? 'active-ok' : ''}`}
                onClick={() => selectStatus('INTACT')}
              >
                <IconCheck size={16} />
                <span>(1) Sıfır</span>
              </button>
              <button
                type="button"
                disabled={lockActive}
                aria-pressed={activeDecision?.status === 'SCRATCH'}
                className={`decision-btn ${activeDecision?.status === 'SCRATCH' ? 'active-warn' : ''}`}
                onClick={() => selectStatus('SCRATCH')}
              >
                <span>(2) Çizik</span>
              </button>
              <button
                type="button"
                disabled={lockActive}
                aria-pressed={activeDecision?.status === 'CRACKED'}
                className={`decision-btn ${activeDecision?.status === 'CRACKED' ? 'active-warn' : ''}`}
                onClick={() => selectStatus('CRACKED')}
              >
                <span>(3) Çatlak</span>
              </button>
              <button
                type="button"
                disabled={lockActive}
                aria-pressed={activeDecision?.status === 'DAMAGED'}
                className={`decision-btn ${activeDecision?.status === 'DAMAGED' ? 'active-danger' : ''}`}
                onClick={() => selectStatus('DAMAGED')}
              >
                <IconAlert size={15} />
                <span>(4) Kırık</span>
              </button>
              <button
                type="button"
                disabled={lockActive || !allowMissing}
                aria-pressed={activeDecision?.status === 'MISSING'}
                className={`decision-btn ${activeDecision?.status === 'MISSING' ? 'active-missing' : ''}`}
                onClick={() => selectStatus('MISSING')}
              >
                <IconAlert size={15} />
                <span>(5) Eksik</span>
              </button>
            </div>
          </div>

          {subMeta && activeDecision && (
            <div className={`decision-stage-card subquestion-stage-card ${awaitingSubAnswer ? 'awaiting' : ''}`}>
              <div className="decision-stage-title">
                <span>Alt Soru ({STATUS_LABEL_TR[activeDecision.status]})</span>
                <span className={`badge ${activeComplete ? 'ok' : 'FAIL'}`}>
                  {activeComplete ? formatSubAnswerLabel(activeDecision) : 'Yanıt Zorunlu'}
                </span>
              </div>
              {activeDecision.status === 'MISSING' && (() => {
                const directRows = (activePart.stocks ?? []).filter((s) => s.quantityAvailable > 0);
                const directStock = directRows.reduce((s, x) => s + x.quantityAvailable, 0);
                const compatStock = activePart.compatibleStock ?? 0;
                const totalStock = directStock + compatStock;
                const locLabel = directRows.map((s) => `${s.warehouseLocation} (${s.quantityAvailable})`).join(', ');
                return (
                  <div
                    style={{
                      marginTop: 8,
                      padding: '8px 10px',
                      borderRadius: 8,
                      fontSize: 12.5,
                      border: `1px solid ${totalStock > 0 ? '#86efac' : '#fcd34d'}`,
                      background: totalStock > 0 ? '#f0fdf4' : '#fffbeb',
                      color: totalStock > 0 ? '#166534' : '#92400e',
                      fontWeight: 600,
                    }}
                  >
                    {totalStock > 0 ? (
                      <>
                        ✓ Sarf Stoğunda Mevcut: <strong>{totalStock} adet</strong>
                        {locLabel ? ` · Raf: ${locLabel}` : ''}
                        {compatStock > 0 ? ` · (${compatStock} uyumlu muadil dahil)` : ''}
                      </>
                    ) : (
                      <>⚠ Sarf Stoğunda Yok (0 adet) — Kayıt açılırsa Depo &quot;Eksik Parçalılar&quot; ekranına düşecektir.</>
                    )}
                  </div>
                );
              })()}
              <p style={{ fontSize: 13, fontWeight: 600, margin: '8px 0 10px', color: 'var(--text)' }}>
                {subMeta.question}
              </p>

              {subMeta.kind === 'scratch' ? (
                <div className="decision-btn-grid-1">
                  <button
                    type="button"
                    disabled={lockActive}
                    aria-pressed={activeDecision.scratchLevel === 'LIGHT'}
                    className={`decision-btn ${activeDecision.scratchLevel === 'LIGHT' ? 'active-warn' : ''}`}
                    onClick={() => selectScratchLevel('LIGHT')}
                  >
                    <span>{subMeta.optA}</span>
                  </button>
                  <button
                    type="button"
                    disabled={lockActive}
                    aria-pressed={activeDecision.scratchLevel === 'DEEP'}
                    className={`decision-btn ${activeDecision.scratchLevel === 'DEEP' ? 'active-danger' : ''}`}
                    onClick={() => selectScratchLevel('DEEP')}
                  >
                    <span>{subMeta.optB}</span>
                  </button>
                </div>
              ) : (
                <div className="decision-btn-grid-1">
                  <button
                    type="button"
                    disabled={lockActive}
                    aria-pressed={activeDecision.blocksFunction === false}
                    className={`decision-btn ${activeDecision.blocksFunction === false ? 'active-warn' : ''}`}
                    onClick={() => selectBlocksFunction(false)}
                  >
                    <span>{subMeta.optA}</span>
                  </button>
                  <button
                    type="button"
                    disabled={lockActive}
                    aria-pressed={activeDecision.blocksFunction === true}
                    className={`decision-btn ${activeDecision.blocksFunction === true ? 'active-danger' : ''}`}
                    onClick={() => selectBlocksFunction(true)}
                  >
                    <span>{subMeta.optB}</span>
                  </button>
                </div>
              )}
            </div>
          )}

          <div className="cell-nav-footer">
            <button
              type="button"
              className="btn secondary"
              disabled={currentIndex === 0}
              onClick={() => setCurrentIndex((i) => Math.max(0, i - 1))}
            >
              <IconReturn size={15} />
              <span>Önceki Hücre</span>
            </button>

            <button
              type="button"
              className="btn primary"
              disabled={!canGoNext}
              title={
                !activeComplete
                  ? awaitingSubAnswer
                    ? 'İlerlemek için alt soruyu yanıtlamalısınız'
                    : 'İlerlemek için bu hücrede karar vermelisiniz'
                  : undefined
              }
              onClick={goNext}
            >
              <span>Sonraki Hücre</span>
              <IconChevronRight size={15} />
            </button>
          </div>

          {unitId && missingIds.length > 0 && onReportDeficiency && (
            <div className="toolbar" style={{ paddingTop: 4 }}>
              <button
                type="button"
                className="sm warn"
                disabled={busy}
                onClick={() => void onReportDeficiency(missingIds[0])}
              >
                <IconWrench size={14} />
                <span>Eksik Parça Kaydı Aç ({missingIds.length})</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
