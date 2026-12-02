import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CellCondition, CellDecision, PartIssueStatus, SchemaPartType } from '../qcTypes';
import { playScanBeep, playScanTone } from '../utils/scanSound';
import {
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
  IconRecycle,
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
  isSalvageable: boolean;
}

interface CellInspectionStepperProps {
  parts: StepperSchemaPart[];
  imgElement: HTMLImageElement | null;
  imgLoaded: boolean;
  imgError: boolean;
  resolvedImgUrl: string;
  unitId?: string;
  unitGrade?: string | null;
  busy?: boolean;
  onPartStatusesChange?: (statuses: Record<string, PartIssueStatus>) => void;
  onMissingPartIdsChange?: (missingIds: string[]) => void;
  onProgressChange?: (info: { completed: number; total: number; allDone: boolean }) => void;
  onReportDeficiency?: (partId: string) => Promise<void>;
  onSalvageParts?: (partIds: string[]) => Promise<void>;
}

const PART_TYPE_META: Record<SchemaPartType, { label: string; badgeClass: string }> = {
  CHASSIS_ANGLE: { label: 'Dış Kasa Açısı', badgeClass: 'badge info' },
  ACCESSORY_CONSUMABLE: { label: 'Aksesuar / Sarf Malzeme', badgeClass: 'badge warn' },
  SPARE_PART: { label: 'Yedek Parça', badgeClass: 'badge ACTIVE' },
};

const CONDITION_LABEL_TR: Record<CellCondition, string> = {
  INTACT: 'Sağlam',
  SCRATCH: 'Çizik',
  CRACKED: 'Çatlak',
  DAMAGED: 'Kırık',
};

const ANTI_RUSH_LOCK_MS = 250;

export function CellInspectionStepper({
  parts,
  imgElement,
  imgLoaded,
  imgError,
  resolvedImgUrl,
  unitId,
  unitGrade,
  busy = false,
  onPartStatusesChange,
  onMissingPartIdsChange,
  onProgressChange,
  onReportDeficiency,
  onSalvageParts,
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
  const [cellEnteredAt, setCellEnteredAt] = useState<number>(() => Date.now());
  const [lockActive, setLockActive] = useState(false);
  const [fastPassWarn, setFastPassWarn] = useState(false);

  const [magnifierEnabled, setMagnifierEnabled] = useState(false);
  const [lensPos, setLensPos] = useState<{ x: number; y: number } | null>(null);
  const [sliceRect, setSliceRect] = useState<RenderedSliceRect | null>(null);

  const mainCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const lensCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const advanceTimerRef = useRef<number | null>(null);
  const lockTimerRef = useRef<number | null>(null);
  const onPartStatusesChangeRef = useRef(onPartStatusesChange);
  const onMissingPartIdsChangeRef = useRef(onMissingPartIdsChange);
  const onProgressChangeRef = useRef(onProgressChange);
  onPartStatusesChangeRef.current = onPartStatusesChange;
  onMissingPartIdsChangeRef.current = onMissingPartIdsChange;
  onProgressChangeRef.current = onProgressChange;

  const partIdsKey = useMemo(() => orderedParts.map((p) => p.id).join(','), [orderedParts]);

  useEffect(() => {
    setCurrentIndex(0);
    setDecisions({});
    setFastPassWarn(false);
    setLensPos(null);
    setCellEnteredAt(Date.now());
  }, [unitId, partIdsKey]);

  const activePart = orderedParts[currentIndex] ?? null;
  const activeDecision = activePart ? decisions[activePart.id] ?? null : null;
  const activePartType: SchemaPartType = activePart?.partType ?? 'SPARE_PART';
  const allowMissing = activePart ? activePartType !== 'CHASSIS_ANGLE' && activePart.allowMissing !== false : false;

  const triggerCellLock = useCallback(() => {
    setCellEnteredAt(Date.now());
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

  const isDecisionComplete = (dec: CellDecision | null, part?: StepperSchemaPart | null): boolean => {
    if (!dec || !part) return false;
    if (dec.presence === 'MISSING') return true;
    return dec.condition !== null;
  };

  const completedCount = useMemo(
    () => orderedParts.filter((p) => isDecisionComplete(decisions[p.id] ?? null, p)).length,
    [orderedParts, decisions],
  );
  const allDone = orderedParts.length === 0 || completedCount >= orderedParts.length;

  const defectiveCount = useMemo(
    () =>
      Object.values(decisions).filter(
        (d) => d.presence === 'PRESENT' && d.condition !== null && d.condition !== 'INTACT',
      ).length,
    [decisions],
  );

  const missingIds = useMemo(
    () => Object.values(decisions).filter((d) => d.presence === 'MISSING').map((d) => d.partId),
    [decisions],
  );

  useEffect(() => {
    const statusMap: Record<string, PartIssueStatus> = {};
    for (const d of Object.values(decisions)) {
      if (d.presence === 'MISSING') {
        statusMap[d.partId] = 'MISSING';
      } else if (d.condition && d.condition !== 'INTACT') {
        statusMap[d.partId] = d.condition;
      }
    }
    onPartStatusesChangeRef.current?.(statusMap);
    onMissingPartIdsChangeRef.current?.(missingIds);
    onProgressChangeRef.current?.({ completed: completedCount, total: orderedParts.length, allDone });
  }, [decisions, missingIds, completedCount, orderedParts.length, allDone]);

  // Render active cell onto high-DPI canvas whenever activePart, imgLoaded or window size changes
  const redrawActiveCanvas = useCallback(() => {
    if (!activePart || !imgElement || !imgLoaded || imgError || !mainCanvasRef.current) return;
    const box = normalizeCellBox(activePart);
    const rect = renderSlicedCellToCanvas(mainCanvasRef.current, imgElement, box);
    setSliceRect(rect);
  }, [activePart, imgElement, imgLoaded, imgError]);

  useEffect(() => {
    redrawActiveCanvas();
    const onResize = () => redrawActiveCanvas();
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [redrawActiveCanvas]);

  const goNext = useCallback(() => {
    if (!activePart || !isDecisionComplete(decisions[activePart.id] ?? null, activePart)) return;
    if (currentIndex < orderedParts.length - 1) {
      setCurrentIndex((i) => i + 1);
      setLensPos(null);
    }
  }, [activePart, decisions, currentIndex, orderedParts.length]);

  const scheduleAutoAdvance = useCallback(
    (nextDecisions: Record<string, CellDecision>) => {
      if (advanceTimerRef.current) window.clearTimeout(advanceTimerRef.current);
      if (currentIndex >= orderedParts.length - 1) return;

      // Ezbere hız kontrolü: tüm hücreler < 700ms ortalama ile art arda Sağlam geçilirse uyarı
      const vals = Object.values(nextDecisions);
      if (vals.length >= 3 && vals.every((d) => d.presence === 'PRESENT' && d.condition === 'INTACT')) {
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

  const selectPresence = useCallback(
    (presence: 'PRESENT' | 'MISSING') => {
      if (!activePart || lockActive) return;
      if (presence === 'MISSING' && !allowMissing) return;

      const prev = decisions[activePart.id];
      const nextDec: CellDecision = {
        partId: activePart.id,
        presence,
        condition: presence === 'MISSING' ? null : prev?.presence === 'PRESENT' ? prev.condition : null,
        decidedAt: Date.now(),
      };
      const nextDecisions = { ...decisions, [activePart.id]: nextDec };
      setDecisions(nextDecisions);

      if (presence === 'MISSING') {
        void playScanTone('warn');
        scheduleAutoAdvance(nextDecisions);
      } else {
        void playScanBeep(true);
      }
    },
    [activePart, lockActive, allowMissing, decisions, scheduleAutoAdvance],
  );

  const selectCondition = useCallback(
    (condition: CellCondition) => {
      if (!activePart || lockActive) return;
      if (allowMissing && activeDecision?.presence !== 'PRESENT') return;

      const nextDec: CellDecision = {
        partId: activePart.id,
        presence: 'PRESENT',
        condition,
        decidedAt: Date.now(),
      };
      const nextDecisions = { ...decisions, [activePart.id]: nextDec };
      setDecisions(nextDecisions);
      if (condition === 'INTACT') {
        void playScanBeep(true);
      } else {
        void playScanTone('warn');
      }
      scheduleAutoAdvance(nextDecisions);
    },
    [activePart, lockActive, allowMissing, activeDecision?.presence, decisions, scheduleAutoAdvance],
  );

  // Klavye kısayolları (yalnızca text input odağı dışındayken)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (!activePart) return;

      const key = e.key.toLowerCase();
      if (key === '1' && allowMissing) {
        e.preventDefault();
        selectPresence('PRESENT');
      } else if (key === '2' && allowMissing) {
        e.preventDefault();
        selectPresence('MISSING');
      } else if (key === 'q') {
        e.preventDefault();
        selectCondition('INTACT');
      } else if (key === 'w') {
        e.preventDefault();
        selectCondition('SCRATCH');
      } else if (key === 'e') {
        e.preventDefault();
        selectCondition('CRACKED');
      } else if (key === 'r') {
        e.preventDefault();
        selectCondition('DAMAGED');
      } else if (key === 'z') {
        e.preventDefault();
        setMagnifierEnabled((v) => !v);
        setLensPos(null);
      } else if (e.key === 'ArrowLeft' && currentIndex > 0) {
        e.preventDefault();
        setCurrentIndex((i) => Math.max(0, i - 1));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        goNext();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activePart, allowMissing, currentIndex, goNext, selectPresence, selectCondition]);

  if (!activePart) {
    return null;
  }

  const stage2Active = !allowMissing || activeDecision?.presence === 'PRESENT';
  const canGoNext = isDecisionComplete(activeDecision, activePart) && currentIndex < orderedParts.length - 1;
  const pct = orderedParts.length > 0 ? Math.round((completedCount / orderedParts.length) * 100) : 0;
  const typeMeta = PART_TYPE_META[activePartType];
  const activeBox = normalizeCellBox(activePart);

  // En yüksek tamamlanmış indeks (kullanıcı sadece daha önce karar verdiği hücrelere atlayabilir)
  const highestUnlockedIndex = orderedParts.reduce((maxIdx, p, idx) => {
    if (idx === 0) return 0;
    const prevComplete = isDecisionComplete(decisions[orderedParts[idx - 1].id] ?? null, orderedParts[idx - 1]);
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
          <strong style={{ fontSize: 14 }}>{activePart.partName}</strong>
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
        {/* SOL PANEL: Sanal Kırpılmış Hücre Odağı + Büyüteç + Mini-Harita */}
        <div className="cell-focus-col">
          <div className="cell-canvas-toolbar">
            <span className="muted" style={{ fontSize: 12 }}>
              Ana görselden sanal kesit ({activeBox.xmax - activeBox.xmin}×{activeBox.ymax - activeBox.ymin} birim)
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

          <div
            className="cell-canvas-wrap"
            style={{ cursor: magnifierEnabled ? 'zoom-in' : 'default' }}
            onPointerMove={(e) => {
              if (!magnifierEnabled || !imgElement || !sliceRect || !mainCanvasRef.current) return;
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
              <div className="skeleton-line" style={{ width: '100%', height: 300 }} />
            ) : (
              <canvas
                ref={mainCanvasRef}
                className="cell-focus-canvas"
                aria-label={`#${activePart.partCode} ${activePart.partName} odak görseli`}
              />
            )}

            <canvas
              ref={lensCanvasRef}
              className="cell-magnifier-lens"
              style={{
                display: magnifierEnabled && lensPos ? 'block' : 'none',
                left: lensPos ? Math.max(8, lensPos.x - 98) : 0,
                top: lensPos ? Math.max(8, lensPos.y - 210) : 0,
              }}
              aria-hidden="true"
            />
          </div>

          {/* Bağlam Mini-Haritası */}
          <div className="cell-minimap" aria-label="Hücre ilerleme mini haritası">
            <div className="cell-minimap-head">
              <span>Bağlam Mini-Haritası (Önceki hücrelere dönüp düzeltebilirsiniz)</span>
              <span className="muted">{orderedParts.length} hücre</span>
            </div>
            <div className="cell-minimap-pills">
              {orderedParts.map((pt, idx) => {
                const dec = decisions[pt.id] ?? null;
                const complete = isDecisionComplete(dec, pt);
                const isCur = idx === currentIndex;
                const isUnlocked = idx <= highestUnlockedIndex || complete;
                let stateCls = 'pending';
                if (dec?.presence === 'MISSING') stateCls = 'missing';
                else if (dec?.condition === 'INTACT') stateCls = 'ok';
                else if (dec?.condition === 'SCRATCH' || dec?.condition === 'CRACKED') stateCls = 'warn';
                else if (dec?.condition === 'DAMAGED') stateCls = 'danger';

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

        {/* SAĞ PANEL: Zorunlu 2 Aşamalı Karar Mekanizması */}
        <div className="cell-decision-col">
          {allowMissing ? (
            <div className="decision-stage-card">
              <div className="decision-stage-title">
                <span>1. Aşama — Kutu İçi Varlık Kontrolü</span>
                <span className={`badge ${activeDecision ? 'ok' : 'DRAFT'}`}>
                  {activeDecision?.presence === 'PRESENT'
                    ? 'Mevcut'
                    : activeDecision?.presence === 'MISSING'
                      ? 'Kutudan Çıkmadı'
                      : 'Seçim Zorunlu'}
                </span>
              </div>
              <p className="muted" style={{ fontSize: 12.5, margin: '4px 0 10px' }}>
                Bu parça/aksesuar kutunun içinden eksiksiz çıktı mı?
              </p>
              <div className="decision-btn-grid-2">
                <button
                  type="button"
                  disabled={lockActive}
                  aria-pressed={activeDecision?.presence === 'PRESENT'}
                  className={`decision-btn ${activeDecision?.presence === 'PRESENT' ? 'active-ok' : ''}`}
                  onClick={() => selectPresence('PRESENT')}
                >
                  <IconCheck size={16} />
                  <span>(1) Mevcut — Kutudan Çıktı</span>
                </button>
                <button
                  type="button"
                  disabled={lockActive}
                  aria-pressed={activeDecision?.presence === 'MISSING'}
                  className={`decision-btn ${activeDecision?.presence === 'MISSING' ? 'active-missing' : ''}`}
                  onClick={() => selectPresence('MISSING')}
                >
                  <IconAlert size={16} />
                  <span>(2) Yok — Kutudan Çıkmadı</span>
                </button>
              </div>
            </div>
          ) : (
            <div className="sub-card" style={{ padding: '10px 12px', fontSize: 12.5 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontWeight: 600 }}>
                <IconShield size={15} />
                <span>Ana Gövde / Dış Kasa İncelemesi</span>
              </div>
              <div className="muted" style={{ marginTop: 3 }}>
                Dış kasa açılarında &quot;Kutudan Çıkmadı (Yok)&quot; seçeneği kapalıdır; doğrudan fiziksel kondisyonu işaretleyin.
              </div>
            </div>
          )}

          <div className={`decision-stage-card ${!stage2Active ? 'locked' : ''}`}>
            <div className="decision-stage-title">
              <span>2. Aşama — Fiziksel Durum Kontrolü</span>
              <span className={`badge ${activeDecision?.condition ? 'ok' : 'neutral'}`}>
                {activeDecision?.condition ? CONDITION_LABEL_TR[activeDecision.condition] : stage2Active ? 'Seçim Bekliyor' : '1. Aşama Bekleniyor'}
              </span>
            </div>

            {activeDecision?.presence === 'MISSING' ? (
              <div className="muted" style={{ fontSize: 12.5, marginTop: 6 }}>
                Parça <strong>Kutudan Çıkmadı (Yok)</strong> olarak işaretlendi; fiziksel durum adımı atlandı ve eksik parça kaydına eklendi.
              </div>
            ) : (
              <div className="decision-btn-grid-2" style={{ marginTop: 10 }}>
                <button
                  type="button"
                  disabled={!stage2Active || lockActive}
                  aria-pressed={activeDecision?.condition === 'INTACT'}
                  className={`decision-btn ${activeDecision?.condition === 'INTACT' ? 'active-ok' : ''}`}
                  onClick={() => selectCondition('INTACT')}
                >
                  <IconCheck size={15} />
                  <span>(Q) Sağlam</span>
                </button>
                <button
                  type="button"
                  disabled={!stage2Active || lockActive}
                  aria-pressed={activeDecision?.condition === 'SCRATCH'}
                  className={`decision-btn ${activeDecision?.condition === 'SCRATCH' ? 'active-warn' : ''}`}
                  onClick={() => selectCondition('SCRATCH')}
                >
                  <span>(W) Çizik</span>
                </button>
                <button
                  type="button"
                  disabled={!stage2Active || lockActive}
                  aria-pressed={activeDecision?.condition === 'CRACKED'}
                  className={`decision-btn ${activeDecision?.condition === 'CRACKED' ? 'active-warn' : ''}`}
                  onClick={() => selectCondition('CRACKED')}
                >
                  <span>(E) Çatlak</span>
                </button>
                <button
                  type="button"
                  disabled={!stage2Active || lockActive}
                  aria-pressed={activeDecision?.condition === 'DAMAGED'}
                  className={`decision-btn ${activeDecision?.condition === 'DAMAGED' ? 'active-danger' : ''}`}
                  onClick={() => selectCondition('DAMAGED')}
                >
                  <IconAlert size={15} />
                  <span>(R) Kırık</span>
                </button>
              </div>
            )}
          </div>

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
              title={!isDecisionComplete(activeDecision, activePart) ? 'İlerlemek için bu hücrede karar vermelisiniz' : undefined}
              onClick={goNext}
            >
              <span>Sonraki Hücre</span>
              <IconChevronRight size={15} />
            </button>
          </div>

          {unitId && (missingIds.length > 0 || defectiveCount > 0) && (
            <div className="toolbar" style={{ paddingTop: 4 }}>
              {missingIds.length > 0 && onReportDeficiency && (
                <button
                  type="button"
                  className="sm warn"
                  disabled={busy}
                  onClick={() => void onReportDeficiency(missingIds[0])}
                >
                  <IconWrench size={14} />
                  <span>Eksik Parça Kaydı Aç ({missingIds.length})</span>
                </button>
              )}
              {unitGrade === 'E4' && onSalvageParts && (
                <button
                  type="button"
                  className="sm primary"
                  disabled={busy}
                  onClick={() =>
                    void onSalvageParts(
                      orderedParts
                        .filter((p) => p.isSalvageable && !missingIds.includes(p.id))
                        .map((p) => p.id),
                    )
                  }
                >
                  <IconRecycle size={14} />
                  <span>E4 Sağlam Parçaları Kurtar</span>
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
