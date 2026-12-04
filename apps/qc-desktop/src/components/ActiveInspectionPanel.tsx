import React from 'react';
import { gradeLockMessage, isGradeAllowedByLock, QcGradeLock } from '../qcGradeLock';
import { AuthMe } from '../api';
import {
  BoxDamageLevel,
  BoxStatus,
  checkUnitWarrantyRequired,
  DerivedCellFindings,
  fmtDateTime,
  formatDuration,
  PartIssueStatus,
  QC_GRADE_DESC,
  QC_MAIN_GRADES,
  QC_NOTE_MAX_CHARS,
  QC_SUB_GRADES,
  QcDecisionTree,
  QueueUnit,
} from '../qcTypes';
import {
  IconAlert,
  IconBox,
  IconCheck,
  IconClipboard,
  IconClock,
  IconLayers,
  IconPrinter,
  IconSwap,
  IconZap,
} from './Icons';
import { InteractivePartSchema } from './InteractivePartSchema';
import { PrintableLabel } from './LabelPrintModal';

interface ActiveInspectionPanelProps {
  me: AuthMe;
  unit: QueueUnit;
  canWriteQc: boolean;
  busy: boolean;
  elapsedSeconds: number;
  qcStep: 1 | 2 | 3;
  setQcStep: (step: 1 | 2 | 3) => void;
  boxStatus: BoxStatus | null;
  onSelectBoxStatus: (status: BoxStatus) => void;
  boxDamageLevel: BoxDamageLevel | null;
  onSelectBoxDamageLevel: (lvl: BoxDamageLevel) => void;
  schemaPartStatuses: Record<string, PartIssueStatus>;
  onPartStatusesChange: (statuses: Record<string, PartIssueStatus>) => void;
  onMissingPartIdsChange: (missingIds: string[]) => void;
  onDerivedFindingsChange?: (findings: DerivedCellFindings) => void;
  schemaProgress: { completed: number; total: number; allDone: boolean };
  onSchemaProgressChange: (info: { completed: number; total: number; allDone: boolean }) => void;
  scratchLevel: 'LIGHT' | 'DEEP';
  onScratchLevelChange: (level: 'LIGHT' | 'DEEP') => void;
  qcTree: QcDecisionTree;
  onTreeChange: (tree: QcDecisionTree) => void;
  isE4Scrap: boolean;
  onToggleE4Scrap: (val: boolean) => void;
  grade: string;
  onGradeChange: (grade: string) => void;
  /** Muayene bulgularından gelen derece kilidi */
  gradeLock: QcGradeLock;
  notes: string;
  onNotesChange: (notes: string) => void;
  gradeChangeReason: string;
  onGradeChangeReasonChange: (reason: string) => void;
  warrantyNumber: string;
  onWarrantyChange: (val: string) => void;
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
  onSubmit: (e: React.FormEvent) => void;
  onClose: () => void;
  onOpenCard: (erpSerial: string) => void;
  onOpenReassign: () => void;
  onOpenPrintPreview: (labels: PrintableLabel[]) => void;
}

/** Ana derece (A-E) seçimi; D ve E seçilince alt derece (D1-D5 / E1-E6) seçimi istenir. */
function QcGradeFields({ value, onChange, lock }: { value: string; onChange: (grade: string) => void; lock: QcGradeLock }) {
  const main = value.charAt(0);
  const subs = main === 'D' || main === 'E' ? QC_SUB_GRADES[main] : null;
  const exact = lock.mode === 'EXACT';
  // Ana derece, kendisi ya da alt derecelerinden biri kilide uygunsa seçilebilir.
  const mainAllowed = (g: string) =>
    isGradeAllowedByLock(lock, g) || (QC_SUB_GRADES[g as 'D' | 'E'] ?? []).some((s) => isGradeAllowedByLock(lock, s));
  return (
    <>
      <div className="field">
        <label htmlFor="qc-grade-select">Kalite Derecesi *{exact ? ' 🔒' : ''}</label>
        <select id="qc-grade-select" value={main} disabled={exact} onChange={(e) => onChange(e.target.value)}>
          {QC_MAIN_GRADES.map((g) => (
            <option key={g} value={g} disabled={!mainAllowed(g)}>
              {g} — {QC_GRADE_DESC[g] ?? g}
            </option>
          ))}
        </select>
      </div>
      {subs && (
        <div className="field">
          <label htmlFor="qc-sub-grade-select">{main} Alt Derecesi *</label>
          <select
            id="qc-sub-grade-select"
            value={subs.includes(value) ? value : ''}
            disabled={exact}
            onChange={(e) => onChange(e.target.value)}
          >
            <option value="" disabled>
              Alt derece seçin
            </option>
            {subs.map((g) => (
              <option key={g} value={g} disabled={!isGradeAllowedByLock(lock, g)}>
                {g} — {QC_GRADE_DESC[g] ?? g}
              </option>
            ))}
          </select>
        </div>
      )}
    </>
  );
}

export function ActiveInspectionPanel({
  me,
  unit,
  canWriteQc,
  busy,
  elapsedSeconds,
  qcStep,
  setQcStep,
  boxStatus,
  onSelectBoxStatus,
  boxDamageLevel,
  onSelectBoxDamageLevel,
  schemaPartStatuses,
  onPartStatusesChange,
  onMissingPartIdsChange,
  onDerivedFindingsChange,
  schemaProgress,
  onSchemaProgressChange,
  scratchLevel,
  onScratchLevelChange,
  qcTree,
  onTreeChange,
  isE4Scrap,
  onToggleE4Scrap,
  grade,
  onGradeChange,
  gradeLock,
  notes,
  onNotesChange,
  gradeChangeReason,
  onGradeChangeReasonChange,
  warrantyNumber,
  onWarrantyChange,
  onNotice,
  onError,
  onSubmit,
  onClose,
  onOpenCard,
  onOpenReassign,
  onOpenPrintPreview,
}: ActiveInspectionPanelProps) {
  const prodId = unit.variant?.product?.id ?? null;
  const statusVals = Object.values(schemaPartStatuses);
  const scratchCount = statusVals.filter((v) => v === 'SCRATCH').length;
  const damagedCount = statusVals.filter((v) => v === 'DAMAGED' || v === 'CRACKED').length;
  const missingCount = statusVals.filter((v) => v === 'MISSING').length;
  const markedCount = statusVals.length;
  const noteLength = notes.trim().length;
  const subGradeMissing = grade === 'D' || grade === 'E';
  const gradeChanged = Boolean(unit.qcGrade) && grade !== unit.qcGrade;
  const gradeReasonMissing = gradeChanged && !gradeChangeReason.trim();
  const warrantyReq = checkUnitWarrantyRequired(unit);
  const cellsRemaining = Math.max(0, schemaProgress.total - schemaProgress.completed);

  return (
    <form className="card flush card-active-inspection" onSubmit={onSubmit}>
      <div className="card-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <h2 className="card-title">
            <span>Aktif QC Muayenesi</span>
            <span className="code-pill">{unit.erpSerial}</span>
          </h2>
          {unit.isPriorityQc && <span className="badge priority">SİPARİŞİ VAR — ÖNCELİKLİ</span>}
          {unit.qcStartedAt && (
            <span className="badge info" style={{ gap: 5 }}>
              <IconClock size={12} />
              <span>Süre: {formatDuration(elapsedSeconds)}</span>
            </span>
          )}
        </div>

        <div className="toolbar">
          {canWriteQc && (
            <button
              type="button"
              className="sm warn"
              onClick={onOpenReassign}
              title="Kutu içinden farklı renk/model ürün çıktıysa ERP serisine bağlı EAN / SKU / ürünü zorunlu yorumla değiştirin"
            >
              <IconSwap size={14} />
              <span>Ürün / EAN / SKU Değiştir</span>
            </button>
          )}
          <button type="button" className="sm secondary" onClick={onClose}>
            Kapat
          </button>
        </div>
      </div>

      <div className="card-body">
        <div className="meta-grid" style={{ marginBottom: 16 }}>
          <div className="meta-item">
            <label>Ürün Adı</label>
            <div className="meta-value" style={{ fontWeight: 600 }}>
              {unit.variant.product.name}
            </div>
            {unit.categoryPath && unit.categoryPath.length > 0 && (
              <span className="category-path" style={{ marginTop: 4 }}>
                {unit.categoryPath.join(' › ')}
              </span>
            )}
          </div>

          <div className="meta-item">
            <label>SKU / Barkod</label>
            <div className="meta-value">
              <span className="code-pill">{unit.variant.sku}</span>{' '}
              <span className="code-pill">
                {unit.barcodeCode ?? unit.variant.barcodes[0]?.code ?? unit.variant.sku}
              </span>
            </div>
          </div>

          <div className="meta-item">
            <label>Muayeneyi Yapan KK Personeli</label>
            <div className="meta-value">
              <strong>{unit.inspectorName || me.fullName || 'Kalite Kontrol Personeli'}</strong>
            </div>
          </div>

          <div className="meta-item">
            <label>Teslim Alma Saati (KK Elemanı)</label>
            <div className="meta-value">{fmtDateTime(unit.qcStartedAt)}</div>
          </div>

          <div className="meta-item" style={{ gridColumn: '1 / -1' }}>
            <label>Depodan Teslim Eden ve KK Teslim Alan</label>
            <div className="meta-value" style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              {unit.latestTransfer ? (
                <>
                  <span>
                    Depo: <strong>{unit.latestTransfer.handedOverByName ?? 'Depo Sorumlusu'}</strong>
                  </span>
                  <span aria-hidden="true">→</span>
                  <span>
                    KK: <strong>{unit.latestTransfer.acceptedByName ?? 'KK Sorumlusu'}</strong>
                  </span>
                  <span className="muted">({unit.latestTransfer.transferNo})</span>
                </>
              ) : (
                <span className="muted">Teslim zinciri kaydı hazırlanıyor</span>
              )}
              <button
                type="button"
                className="sm secondary"
                style={{ marginLeft: 'auto' }}
                onClick={() => onOpenCard(unit.erpSerial)}
              >
                <IconClipboard size={14} />
                <span>Detaylı Muayene Kartı ve Zincir</span>
              </button>
            </div>
          </div>
        </div>

        <div className="qc-steps">
          <div
            className={`subquestion-box ${isE4Scrap ? 'danger' : 'neutral'}`}
            style={{ marginBottom: 4 }}
          >
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <IconAlert size={15} />
              <span>
                {isE4Scrap
                  ? 'Ürün E4 Hurda / Paramparça olarak sabitlendi — 2. adımda sağlam/kurtarılabilir parçaları sarf malzemeye ayırabilirsiniz.'
                  : 'Ürün bariz hurda / paramparça mı?'}
              </span>
            </span>
            <button
              type="button"
              aria-pressed={isE4Scrap}
              className={isE4Scrap ? 'sm danger' : 'sm warn'}
              onClick={() => onToggleE4Scrap(!isE4Scrap)}
            >
              {isE4Scrap ? '✓ E4 Sabitlendi (İptal)' : '⚠ E4 Hurda / Paramparça İşaretle'}
            </button>
          </div>

          <div className={`step-card ${qcStep === 1 ? 'open' : ''}`}>
            <button type="button" className="step-head" aria-expanded={qcStep === 1} onClick={() => setQcStep(1)}>
              <span className="step-head-title">
                <IconBox size={16} />
                <span>1. Kutu İncelemesi</span>
              </span>
              <span
                className={`badge ${
                  boxStatus === 'MISSING'
                    ? 'FAIL'
                    : boxStatus === 'DAMAGED'
                      ? 'WARNING'
                      : boxStatus === 'INTACT'
                        ? 'ACTIVE'
                        : 'DRAFT'
                }`}
              >
                {boxStatus === 'INTACT'
                  ? 'Kutu Sıfır'
                  : boxStatus === 'MISSING'
                    ? 'Kutu Yok (D)'
                    : boxStatus === 'DAMAGED'
                      ? `Kutu Hasarlı (${
                          boxDamageLevel === 'MINIMAL'
                            ? 'Çok Az - A'
                            : boxDamageLevel === 'HEAVY'
                              ? 'Ağır - C'
                              : boxDamageLevel === 'MODERATE'
                                ? 'Orta - B'
                                : 'Seviye Seçin'
                        })`
                      : 'Seçim Bekliyor'}
              </span>
            </button>
            {qcStep === 1 && (
              <div className="step-body">
                <div className="decision-row">
                  <span style={{ fontSize: 13.5, fontWeight: 500 }}>Kutu durumu nedir? *</span>
                  <div className="toolbar">
                    <button
                      type="button"
                      aria-pressed={boxStatus === 'INTACT'}
                      className={boxStatus === 'INTACT' ? 'btn primary' : 'btn'}
                      onClick={() => onSelectBoxStatus('INTACT')}
                    >
                      <IconCheck size={15} />
                      <span>Kutu Sıfır</span>
                    </button>
                    <button
                      type="button"
                      aria-pressed={boxStatus === 'DAMAGED'}
                      className={boxStatus === 'DAMAGED' ? 'btn danger' : 'btn'}
                      onClick={() => onSelectBoxStatus('DAMAGED')}
                    >
                      <IconAlert size={15} />
                      <span>Kutu Hasarlı</span>
                    </button>
                    <button
                      type="button"
                      aria-pressed={boxStatus === 'MISSING'}
                      className={boxStatus === 'MISSING' ? 'btn danger' : 'btn'}
                      onClick={() => onSelectBoxStatus('MISSING')}
                    >
                      <IconAlert size={15} />
                      <span>Kutu Yok (D)</span>
                    </button>
                  </div>
                </div>

                {boxStatus === 'DAMAGED' && (
                  <div className="subquestion-box neutral" style={{ marginTop: 10 }}>
                    <span>Kutu hasarı ne seviyede? *</span>
                    <div className="toolbar">
                      <button
                        type="button"
                        aria-pressed={boxDamageLevel === 'MINIMAL'}
                        className={boxDamageLevel === 'MINIMAL' ? 'sm primary' : 'sm'}
                        onClick={() => onSelectBoxDamageLevel('MINIMAL')}
                      >
                        Çok Az / Önemsiz (A)
                      </button>
                      <button
                        type="button"
                        aria-pressed={boxDamageLevel === 'MODERATE'}
                        className={boxDamageLevel === 'MODERATE' ? 'sm warn' : 'sm'}
                        onClick={() => onSelectBoxDamageLevel('MODERATE')}
                      >
                        Orta Hasarlı (B)
                      </button>
                      <button
                        type="button"
                        aria-pressed={boxDamageLevel === 'HEAVY'}
                        className={boxDamageLevel === 'HEAVY' ? 'sm danger' : 'sm'}
                        onClick={() => onSelectBoxDamageLevel('HEAVY')}
                      >
                        Ağır Hasarlı / Yırtık (C)
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className={`step-card ${qcStep === 2 ? 'open' : ''}`}>
            <button type="button" className="step-head" aria-expanded={qcStep === 2} onClick={() => setQcStep(2)}>
              <span className="step-head-title">
                <IconLayers size={16} />
                <span>2. Ürün İçeriği ve Parça İncelemesi</span>
              </span>
              <span className={`badge ${markedCount > 0 ? 'WARNING' : 'ACTIVE'}`}>
                {markedCount === 0 ? 'Tüm Parçalar Tam / Sıfır' : `${markedCount} Parça İşaretli`}
              </span>
            </button>
            <div className="step-body" style={{ display: qcStep === 2 ? undefined : 'none' }}>
                <div className="muted" style={{ fontSize: 12.5 }}>
                  Her hücreyi fiziksel ürünle karşılaştırarak <strong>Sıfır / Çizik / Çatlak / Kırık / Eksik (1-5)</strong> seçin; kusur veya eksikte açılan zorunlu alt soruyu <strong>(A/B)</strong> yanıtlayın.
                </div>

                {prodId && (
                  <InteractivePartSchema
                    key={`${unit.id}-${prodId}`}
                    productId={prodId}
                    unitId={unit.id}
                    unitGrade={isE4Scrap ? 'E4' : (unit.qcGrade ?? grade)}
                    onNotice={onNotice}
                    onError={onError}
                    onPartStatusesChange={onPartStatusesChange}
                    onMissingPartIdsChange={onMissingPartIdsChange}
                    onDerivedFindingsChange={onDerivedFindingsChange}
                    onProgressChange={onSchemaProgressChange}
                  />
                )}

                {schemaProgress.total > 0 ? (
                  (scratchCount > 0 || damagedCount > 0 || missingCount > 0) && (
                    <div className="info-banner" style={{ marginBottom: 0 }}>
                      <span>
                        <strong>Hücre Alt Soru Özeti:</strong>{' '}
                        {[
                          scratchCount > 0
                            ? `${scratchCount} Çizik (${scratchLevel === 'DEEP' ? 'Derin D' : 'Kılcal C'})`
                            : null,
                          damagedCount > 0
                            ? `${damagedCount} Kırık/Çatlak (${qcTree.damageBlocksFunction ? 'İşlevi Engelliyor E2' : 'Kozmetik D2'})`
                            : null,
                          missingCount > 0
                            ? `${missingCount} Eksik (${qcTree.missingBlocksFunction ? 'Kullanıma Engel E3' : 'Engel Değil D3'})`
                            : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </span>
                    </div>
                  )
                ) : (
                  <>
                    {scratchCount > 0 && (
                      <div className="subquestion-box warn">
                        <span>Çizik işaretlenen parça(lar) için çizik seviyesi nedir?</span>
                        <div className="toolbar">
                          <button
                            type="button"
                            aria-pressed={scratchLevel === 'LIGHT'}
                            className={scratchLevel === 'LIGHT' ? 'sm primary' : 'sm'}
                            onClick={() => onScratchLevelChange('LIGHT')}
                          >
                            Kılcal / Hafif (C)
                          </button>
                          <button
                            type="button"
                            aria-pressed={scratchLevel === 'DEEP'}
                            className={scratchLevel === 'DEEP' ? 'sm danger' : 'sm'}
                            onClick={() => onScratchLevelChange('DEEP')}
                          >
                            Derin / Belirgin (D)
                          </button>
                        </div>
                      </div>
                    )}

                    {damagedCount > 0 && (
                      <div className="subquestion-box danger">
                        <span>Kırık parçanın durumu ürünün çalışmasını / ana işlevini engelliyor mu?</span>
                        <div className="toolbar">
                          <button
                            type="button"
                            aria-pressed={!qcTree.damageBlocksFunction}
                            className={!qcTree.damageBlocksFunction ? 'sm primary' : 'sm'}
                            onClick={() => onTreeChange({ ...qcTree, damageBlocksFunction: false })}
                          >
                            Hayır, Kozmetik (D2)
                          </button>
                          <button
                            type="button"
                            aria-pressed={qcTree.damageBlocksFunction}
                            className={qcTree.damageBlocksFunction ? 'sm danger' : 'sm'}
                            onClick={() => onTreeChange({ ...qcTree, damageBlocksFunction: true })}
                          >
                            Evet, Engelliyor (E2)
                          </button>
                        </div>
                      </div>
                    )}

                    {missingCount > 0 && (
                      <div className="subquestion-box neutral">
                        <span>Eksik (Yok) parça ürünün kullanımını / çalışmasını engelliyor mu?</span>
                        <div className="toolbar">
                          <button
                            type="button"
                            aria-pressed={!qcTree.missingBlocksFunction}
                            className={!qcTree.missingBlocksFunction ? 'sm primary' : 'sm'}
                            onClick={() => onTreeChange({ ...qcTree, missingBlocksFunction: false })}
                          >
                            Hayır, Engel Değil (D3)
                          </button>
                          <button
                            type="button"
                            aria-pressed={qcTree.missingBlocksFunction}
                            className={qcTree.missingBlocksFunction ? 'sm danger' : 'sm'}
                            onClick={() => onTreeChange({ ...qcTree, missingBlocksFunction: true })}
                          >
                            Evet, Kullanıma Engel (E3)
                          </button>
                        </div>
                      </div>
                    )}
                  </>
                )}

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  {!schemaProgress.allDone ? (
                    <span className="muted" style={{ fontSize: 12.5 }}>
                      Fonksiyon testine geçmek için kalan <strong>{cellsRemaining}</strong> hücreyi incelemelisiniz.
                    </span>
                  ) : (
                    <span />
                  )}
                  <button
                    type="button"
                    className="btn primary"
                    disabled={!schemaProgress.allDone}
                    onClick={() => setQcStep(3)}
                  >
                    Bitti
                  </button>
                </div>
              </div>
          </div>

          <div className={`step-card ${qcStep === 3 ? 'open' : ''}`}>
            <button type="button" className="step-head" aria-expanded={qcStep === 3} onClick={() => setQcStep(3)}>
              <span className="step-head-title">
                <IconZap size={16} />
                <span>3. Fonksiyon Testi ve Kalite Derecesi</span>
              </span>
              <span className="badge ACTIVE">
                {gradeLock.mode === 'EXACT' ? `🔒 Kilitli Derece: ${grade}` : `Önerilen Derece: ${grade}`}
              </span>
            </button>
            {qcStep === 3 && (
              <div className="step-body">
                <div className="decision-row">
                  <strong style={{ fontSize: 13 }}>Ürün elektrik alıyor ve açılıyor mu?</strong>
                  <div className="toolbar">
                    <button
                      type="button"
                      aria-pressed={qcTree.powersOn}
                      className={qcTree.powersOn ? 'sm primary' : 'sm'}
                      onClick={() => onTreeChange({ ...qcTree, powersOn: true })}
                    >
                      Evet
                    </button>
                    <button
                      type="button"
                      aria-pressed={!qcTree.powersOn}
                      className={!qcTree.powersOn ? 'sm danger' : 'sm'}
                      onClick={() => onTreeChange({ ...qcTree, powersOn: false })}
                    >
                      Hayır (E1)
                    </button>
                  </div>
                </div>

                <div className="decision-row">
                  <strong style={{ fontSize: 13 }}>Ürün ana işlevini yerine getiriyor mu?</strong>
                  <div className="toolbar">
                    <button
                      type="button"
                      aria-pressed={qcTree.functionsProperly}
                      className={qcTree.functionsProperly ? 'sm primary' : 'sm'}
                      onClick={() => onTreeChange({ ...qcTree, functionsProperly: true })}
                    >
                      Evet
                    </button>
                    <button
                      type="button"
                      aria-pressed={!qcTree.functionsProperly}
                      className={!qcTree.functionsProperly ? 'sm danger' : 'sm'}
                      onClick={() => onTreeChange({ ...qcTree, functionsProperly: false })}
                    >
                      Hayır (E)
                    </button>
                  </div>
                </div>

                <div
                  style={{
                    padding: '9px 12px',
                    borderRadius: 8,
                    background: 'var(--ok-bg)',
                    border: '1px solid var(--ok-border)',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                  }}
                >
                  <span style={{ fontSize: 13, fontWeight: 600 }}>Hesaplanan Kalite Derecesi:</span>
                  <span className="badge ACTIVE" style={{ fontSize: 13 }}>
                    Derece {grade}
                  </span>
                </div>

                <div style={{ display: 'flex', justifyContent: 'flex-start', marginTop: 4 }}>
                  <button type="button" className="btn secondary" onClick={() => setQcStep(2)}>
                    ← 2. Adıma Dön (Parça Etiketini Değiştir)
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>

        {gradeLock.mode !== 'NONE' && (
          <div className={gradeLock.mode === 'EXACT' ? 'error' : 'info-banner'} role="status" style={{ marginBottom: 10, fontSize: 13 }}>
            {gradeLock.mode === 'EXACT' ? '🔒 ' : ''}
            {gradeLockMessage(gradeLock)}
          </div>
        )}
        <div className="row">
          <QcGradeFields value={grade} onChange={onGradeChange} lock={gradeLock} />

          <div className="field" style={{ flex: 2 }}>
            <label htmlFor="qc-notes-input" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>Açıklama * (Zorunlu, en fazla {QC_NOTE_MAX_CHARS} karakter)</span>
              <span
                style={{
                  fontSize: 11.5,
                  fontWeight: 700,
                  color: noteLength > QC_NOTE_MAX_CHARS ? 'var(--danger)' : 'var(--muted)',
                }}
              >
                {noteLength} / {QC_NOTE_MAX_CHARS} karakter
              </span>
            </label>
            <input
              id="qc-notes-input"
              required
              maxLength={QC_NOTE_MAX_CHARS}
              value={notes}
              onChange={(e) => onNotesChange(e.target.value)}
              placeholder="Kozmetik, kutu, aksesuar veya arıza/servis gözlemi…"
            />
            {noteLength > QC_NOTE_MAX_CHARS && (
              <div className="field-error">Açıklama {QC_NOTE_MAX_CHARS} karakter sınırını aşıyor.</div>
            )}
          </div>
        </div>

        {unit.qcGrade && (
          <div className="row" style={{ marginTop: 2 }}>
            <div className="field">
              <div className="muted" style={{ fontSize: 12 }}>
                Bu ürün daha önce Derece {unit.qcGrade} olarak derecelendirilmiş (yeniden muayene).
              </div>
            </div>
          </div>
        )}

        {gradeChanged && (
          <div className="row" style={{ marginTop: 2 }}>
            <div className="field" style={{ flex: 2 }}>
              <label htmlFor="qc-grade-change-reason" style={{ color: 'var(--warn)', fontWeight: 700 }}>
                Derece Değişikliği Gerekçesi * (Derece {unit.qcGrade} → {grade})
              </label>
              <input
                id="qc-grade-change-reason"
                required
                maxLength={500}
                value={gradeChangeReason}
                onChange={(e) => onGradeChangeReasonChange(e.target.value)}
                placeholder="Önceki dereceden neden farklı? (ör. servis onarımı sonrası kutu ve kozmetik kontrolü)"
                style={{ borderColor: 'var(--warn)', background: 'var(--warn-bg)' }}
              />
            </div>
          </div>
        )}

        <div className="row" style={{ marginTop: 2 }}>
          <div className="field" style={{ maxWidth: 540 }}>
            <label
              htmlFor="qc-warranty-input"
              style={{
                color: warrantyReq ? 'var(--warn)' : undefined,
                fontWeight: warrantyReq ? 700 : undefined,
              }}
            >
              Garanti Numarası {warrantyReq ? '* (Bu ürün grubu için zorunlu)' : '(Opsiyonel · Bu ERP seriye özel)'}
            </label>
            <input
              id="qc-warranty-input"
              className="mono"
              required={warrantyReq}
              value={warrantyNumber}
              onChange={(e) => onWarrantyChange(e.target.value)}
              placeholder={warrantyReq ? 'Garanti belgesi / seri numarasını okutun…' : 'Varsa garanti numarasını girin…'}
              style={warrantyReq ? { borderColor: 'var(--warn)', background: 'var(--warn-bg)' } : undefined}
            />
            {warrantyReq && (
              <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>
                Robot süpürge, mutfak ürünleri, kahve/espresso makineleri ve PC ürünlerinde zorunludur; muayene kartında ve serviste görünür.
              </div>
            )}
          </div>
        </div>

        <div className="toolbar" style={{ marginTop: 6 }}>
          <button
            type="submit"
            className="btn primary"
            disabled={
              busy || !schemaProgress.allDone || noteLength > QC_NOTE_MAX_CHARS || !notes.trim() || subGradeMissing || gradeReasonMissing
            }
            title={
              !schemaProgress.allDone
                ? `Önce kalan ${cellsRemaining} hücre kontrolünü tamamlayın`
                : subGradeMissing
                  ? 'Önce D/E alt kalite derecesini seçin'
                  : undefined
            }
          >
            <IconCheck size={16} />
            <span>{busy ? 'Kaydediliyor…' : `QC Tamamla ve Derece ${grade} Etiketi Bas`}</span>
          </button>
          <button
            type="button"
            className="btn secondary"
            onClick={() =>
              onOpenPrintPreview([
                {
                  unitId: unit.id,
                  erpSerial: unit.erpSerial,
                  barcodeCode: unit.barcodeCode ?? unit.variant.barcodes[0]?.code ?? unit.variant.sku,
                  productName: unit.variant.product.name,
                  grade,
                },
              ])
            }
          >
            <IconPrinter size={15} />
            <span>Etiketi Önizle (50×30 mm)</span>
          </button>
        </div>
      </div>
    </form>
  );
}
