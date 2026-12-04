import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { CategoryPath } from './CategoryPath';
import { LabelPrintModal, PrintableLabel } from './LabelPrintModal';
import { UNIT_STATUS_TR } from '../types';

export interface HandoverStep {
  step: number;
  key: string;
  title: string;
  roleLabel: string;
  personId: string | null;
  personName: string | null;
  date: string | null;
  docNo?: string | null;
  decision?: string | null;
  status: 'COMPLETED' | 'IN_PROGRESS' | 'WAITING' | 'PENDING';
  note?: string | null;
  locationCode?: string | null;
  warehouseName?: string | null;
  startedAt?: string | null;
  completedAt?: string | null;
  grade?: string | null;
}

export interface InspectionHistoryItem {
  id: string;
  inspectorId: string | null;
  inspectorName: string;
  grade: string | null;
  conditionTag?: string;
  passed: boolean;
  notes: string | null;
  startedAt: string;
  completedAt: string | null;
  isCorrection: boolean;
  correctionReason: string | null;
  isReinspection: boolean;
  previousGrade: string | null;
  gradeChangeReason: string | null;
}

export interface QcCardData {
  unit: {
    id: string;
    erpSerial: string;
    barcodeCode: string | null;
    manufacturerSerial: string | null;
    warrantyNumber?: string | null;
    status: string;
    qcGrade: string | null;
    qcNotes: string | null;
    conditionTag?: string;
    qcStartedAt: string | null;
    qcCompletedAt: string | null;
    categoryPath?: string[];
    location?: {
      code: string;
      warehouse?: { name: string } | null;
    } | null;
    variant: {
      sku: string;
      product: { id: string; name: string; model?: string | null };
      barcodes: { code: string; isPrimary?: boolean }[];
    };
  };
  inspectorName: string | null;
  handoverChain: HandoverStep[];
  inspections: InspectionHistoryItem[];
  variantChanges?: { id: string; at: string; actorName: string; note: string | null }[];
}

interface QcCardModalProps {
  identifier: string; // ERP Serial or Unit ID
  onClose: () => void;
}

function fmtDate(iso?: string | null) {
  if (!iso) return '—';
  return new Date(iso).toLocaleString('tr-TR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

const STEP_STATUS_BADGE: Record<HandoverStep['status'], { label: string; bg: string; color: string; border: string }> = {
  COMPLETED: { label: 'Tamamlandı', bg: '#ecfdf5', color: '#059669', border: '#a7f3d0' },
  IN_PROGRESS: { label: 'Muayene Sürüyor', bg: '#eff6ff', color: '#2563eb', border: '#bfdbfe' },
  WAITING: { label: 'Onay Bekliyor', bg: '#fffbeb', color: '#d97706', border: '#fde68a' },
  PENDING: { label: 'Henüz Başlamadı', bg: '#f8fafc', color: '#64748b', border: '#e2e8f0' },
};

const GRADE_COLORS: Record<string, { bg: string; color: string; border: string }> = {
  A: { bg: '#ecfdf5', color: '#047857', border: '#10b981' },
  B: { bg: '#eff6ff', color: '#1d4ed8', border: '#3b82f6' },
  C: { bg: '#fefce8', color: '#a16207', border: '#eab308' },
  D1: { bg: '#fff7ed', color: '#c2410c', border: '#f97316' },
  D2: { bg: '#fff7ed', color: '#c2410c', border: '#f97316' },
  D3: { bg: '#fff7ed', color: '#c2410c', border: '#f97316' },
  E1: { bg: '#fef2f2', color: '#b91c1c', border: '#ef4444' },
  E2: { bg: '#fef2f2', color: '#b91c1c', border: '#ef4444' },
  E3: { bg: '#fef2f2', color: '#b91c1c', border: '#ef4444' },
};

export function QcCardModal({ identifier, onClose }: QcCardModalProps) {
  const [printLabels, setPrintLabels] = useState<PrintableLabel[] | null>(null);

  const { data, isLoading, error } = useQuery<QcCardData>({
    queryKey: ['qc-card', identifier],
    queryFn: () => api<QcCardData>(`/qc/units/${encodeURIComponent(identifier)}/card`),
  });

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={`Kalite Kontrol Muayene Kartı ${identifier}`}
        onClick={(e) => e.stopPropagation()}
        style={{ maxWidth: 860, width: '95%', maxHeight: '90vh', overflowY: 'auto' }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 18, display: 'flex', alignItems: 'center', gap: 10 }}>
              <span>📋 Kalite Kontrol Muayene Kartı</span>
              <span className="code-pill" style={{ fontSize: 15, padding: '3px 8px' }}>
                {identifier}
              </span>
            </h2>
            <p className="muted" style={{ margin: '4px 0 0', fontSize: 13 }}>
              Cihaz kabul, muayene, derece kararı ve depo teslimat zinciri kaydı
            </p>
          </div>
          <button
            type="button"
            className="btn-icon"
            aria-label="Muayene kartını kapat"
            onClick={onClose}
            style={{ fontSize: 18, border: 'none', background: 'none', cursor: 'pointer' }}
          >
            ✕
          </button>
        </div>

        {isLoading && <div className="card muted">Muayene kartı ve teslim zinciri yükleniyor…</div>}

        {error && (
          <div className="error" style={{ marginBottom: 16 }}>
            Muayene kartı yüklenemedi: {(error as Error).message}
          </div>
        )}

        {data && (
          <>
            {/* Ürün & Cihaz Bilgi Kartı */}
            <div className="card flush" style={{ padding: '16px 18px', marginBottom: 16, backgroundColor: '#fbfcfd' }}>
              <div className="meta-grid" style={{ rowGap: 12 }}>
                <div className="meta-item">
                  <label>Ürün Adı</label>
                  <div className="meta-value" style={{ fontWeight: 600 }}>
                    {data.unit.variant.product.name}
                  </div>
                  {data.unit.categoryPath && data.unit.categoryPath.length > 0 && (
                    <CategoryPath categoryPath={data.unit.categoryPath} style={{ marginTop: 4 }} />
                  )}
                </div>

                <div className="meta-item">
                  <label>Kalite Kontrol Derecesi</label>
                  <div className="meta-value">
                    {data.unit.qcGrade ? (
                      <span
                        style={{
                          display: 'inline-block',
                          padding: '4px 12px',
                          borderRadius: 6,
                          fontWeight: 700,
                          fontSize: 14,
                          backgroundColor: GRADE_COLORS[data.unit.qcGrade]?.bg ?? '#f1f5f9',
                          color: GRADE_COLORS[data.unit.qcGrade]?.color ?? '#334155',
                          border: `1.5px solid ${GRADE_COLORS[data.unit.qcGrade]?.border ?? '#cbd5e1'}`,
                        }}
                      >
                        Derece {data.unit.qcGrade}
                      </span>
                    ) : (
                      <span className="badge DRAFT">Henüz Derecelendirilmedi</span>
                    )}
                  </div>
                </div>

                <div className="meta-item">
                  <label>SKU / Barkod</label>
                  <div className="meta-value">
                    <span className="code-pill">{data.unit.variant.sku}</span>{' '}
                    <span className="code-pill">
                      {data.unit.barcodeCode ?? data.unit.variant.barcodes[0]?.code ?? data.unit.variant.sku}
                    </span>
                  </div>
                </div>

                <div className="meta-item">
                  <label>Cihaz Durumu &amp; Konumu</label>
                  <div className="meta-value">
                    <span className="badge neutral">{UNIT_STATUS_TR[data.unit.status] ?? data.unit.status}</span>
                    {data.unit.location && (
                      <span className="muted" style={{ fontSize: 12.5, marginLeft: 8 }}>
                        📍 {data.unit.location.warehouse?.name ?? 'Depo'} / {data.unit.location.code}
                      </span>
                    )}
                  </div>
                </div>

                <div className="meta-item" style={{ gridColumn: '1 / -1' }}>
                  <label>KK Yorumu / Kozmetik &amp; Fonksiyonel Not</label>
                  <div className="meta-value" style={{ fontSize: 13.5, fontStyle: data.unit.qcNotes ? 'normal' : 'italic' }}>
                    {data.unit.qcNotes || <span className="muted">Muayene notu girilmemiş.</span>}
                  </div>
                </div>

                {data.unit.warrantyNumber && (
                  <div className="meta-item">
                    <label>Garanti Numarası (Bu ERP Seriye Özel)</label>
                    <div className="meta-value">
                      <span className="code-pill" style={{ background: '#eff6ff', color: '#1d4ed8', fontWeight: 700 }}>
                        🛡️ {data.unit.warrantyNumber}
                      </span>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Ürün / EAN / SKU Değişim Geçmişi */}
            {data.variantChanges && data.variantChanges.length > 0 && (
              <div
                className="card flush"
                style={{ padding: '14px 18px', marginBottom: 16, borderLeft: '4px solid #f59e0b', background: '#fffbeb' }}
              >
                <h3 style={{ margin: '0 0 10px', fontSize: 14, color: '#92400e' }}>
                  🔄 Ürün / EAN / SKU Değişim Geçmişi ({data.variantChanges.length} kayıt)
                </h3>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {data.variantChanges.map((vc) => (
                    <div
                      key={vc.id}
                      style={{
                        padding: '8px 12px',
                        borderRadius: 6,
                        background: '#fff',
                        border: '1px solid #fde68a',
                        fontSize: 13,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginBottom: 4 }}>
                        <strong>👤 {vc.actorName}</strong>
                        <span className="muted" style={{ fontSize: 12 }}>{fmtDate(vc.at)}</span>
                      </div>
                      <div style={{ color: '#1e293b' }}>{vc.note || '—'}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Kronolojik Personel ve Teslimat Zinciri */}
            <div className="card flush" style={{ padding: '18px 20px', marginBottom: 16 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
                <h3 style={{ margin: 0, fontSize: 15, display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span>⛓️ Depo ⇄ Kalite Kontrol Personel &amp; Teslimat Zinciri</span>
                </h3>
                <span className="muted" style={{ fontSize: 12 }}>
                  Kronolojik Süreç Takibi
                </span>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {data.handoverChain.map((step) => {
                  const badgeStyle = STEP_STATUS_BADGE[step.status];
                  return (
                    <div
                      key={step.step}
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 14,
                        padding: '12px 14px',
                        borderRadius: 8,
                        border: `1px solid ${step.status === 'COMPLETED' ? '#e2e8f0' : step.status === 'IN_PROGRESS' ? '#bfdbfe' : '#f1f5f9'}`,
                        backgroundColor: step.status === 'IN_PROGRESS' ? '#f8faff' : step.status === 'COMPLETED' ? '#fafbfc' : '#fff',
                      }}
                    >
                      <div
                        style={{
                          width: 28,
                          height: 28,
                          borderRadius: '50%',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          fontSize: 13,
                          fontWeight: 700,
                          backgroundColor: step.status === 'COMPLETED' ? '#10b981' : step.status === 'IN_PROGRESS' ? '#2563eb' : '#cbd5e1',
                          color: '#fff',
                          flexShrink: 0,
                          marginTop: 2,
                        }}
                      >
                        {step.step}
                      </div>

                      <div style={{ flex: 1, minWidth: 200 }}>
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8, marginBottom: 4 }}>
                          <span style={{ fontWeight: 600, fontSize: 14, color: '#1e293b' }}>
                            {step.title}
                          </span>
                          <span
                            style={{
                              fontSize: 11.5,
                              fontWeight: 600,
                              padding: '2px 8px',
                              borderRadius: 4,
                              backgroundColor: badgeStyle.bg,
                              color: badgeStyle.color,
                              border: `1px solid ${badgeStyle.border}`,
                            }}
                          >
                            {badgeStyle.label}
                          </span>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: 14, flexWrap: 'wrap', fontSize: 13, color: '#475569' }}>
                          <div>
                            <span className="muted" style={{ fontSize: 12 }}>{step.roleLabel}:</span>{' '}
                            <strong>{step.personName || <span className="muted">Henüz atanmadı</span>}</strong>
                          </div>

                          {step.date && (
                            <div>
                              <span className="muted" style={{ fontSize: 12 }}>Tarih:</span>{' '}
                              <span>{fmtDate(step.date)}</span>
                            </div>
                          )}

                          {step.docNo && (
                            <div>
                              <span className="muted" style={{ fontSize: 12 }}>Belge No:</span>{' '}
                              <span className="code-pill">{step.docNo}</span>
                            </div>
                          )}

                          {step.grade && (
                            <div>
                              <span className="muted" style={{ fontSize: 12 }}>Derece:</span>{' '}
                              <strong>Derece {step.grade}</strong>
                            </div>
                          )}

                          {step.locationCode && (
                            <div>
                              <span className="muted" style={{ fontSize: 12 }}>Hedef Raf:</span>{' '}
                              <strong>{step.warehouseName ? `${step.warehouseName} / ` : ''}{step.locationCode}</strong>
                            </div>
                          )}
                        </div>

                        {step.note && (
                          <div className="muted" style={{ fontSize: 12.5, marginTop: 4, fontStyle: 'italic' }}>
                            Not: {step.note}
                          </div>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Muayene ve Düzeltme Tarihçesi */}
            {data.inspections.length > 0 && (
              <div className="card flush" style={{ padding: '16px 18px', marginBottom: 16 }}>
                <h3 style={{ margin: '0 0 12px', fontSize: 14 }}>Muayene &amp; Yönetici Düzeltme Tarihçesi ({data.inspections.length} kayıt)</h3>
                <table>
                  <thead>
                    <tr>
                      <th>Tarih</th>
                      <th>Muayene Eden Personel</th>
                      <th>Derece</th>
                      <th>Tür</th>
                      <th>QC Yorumu &amp; Gerekçe</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.inspections.map((ins) => (
                      <tr key={ins.id}>
                        <td className="muted" style={{ fontSize: 12 }}>{fmtDate(ins.completedAt || ins.startedAt)}</td>
                        <td><strong>{ins.inspectorName}</strong></td>
                        <td><strong>{ins.grade ? `Derece ${ins.grade}` : '—'}</strong></td>
                        <td>
                          {ins.isCorrection ? (
                            <span className="badge DRAFT">Yönetici Düzeltmesi</span>
                          ) : ins.isReinspection ? (
                            <span className="badge DRAFT">Yeniden Muayene</span>
                          ) : (
                            <span className="badge ACTIVE">İlk Muayene</span>
                          )}
                          {ins.previousGrade && ins.grade !== ins.previousGrade && (
                            <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>Önceki: Derece {ins.previousGrade}</div>
                          )}
                        </td>
                        <td style={{ fontSize: 12.5 }}>
                          {(ins.gradeChangeReason ?? ins.correctionReason) && (
                            <div style={{ color: 'var(--warn)', fontWeight: 500, marginBottom: 2 }}>
                              Gerekçe: {ins.gradeChangeReason ?? ins.correctionReason}
                            </div>
                          )}
                          <div>{ins.notes || <span className="muted">—</span>}</div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Alt İşlem Butonları */}
            <div className="modal-actions" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
              <button
                type="button"
                className="secondary"
                onClick={() =>
                  setPrintLabels([
                    {
                      unitId: data.unit.id,
                      erpSerial: data.unit.erpSerial,
                      barcodeCode:
                        data.unit.barcodeCode ??
                        data.unit.variant.barcodes[0]?.code ??
                        data.unit.variant.sku,
                      productName: data.unit.variant.product.name,
                      grade: data.unit.qcGrade ?? 'A',
                    },
                  ])
                }
              >
                🖨️ QC Barkod Etiketi Bas (50×30 mm)
              </button>

              <button type="button" className="primary" onClick={onClose}>
                Kapat
              </button>
            </div>
          </>
        )}
      </div>

      {printLabels && <LabelPrintModal labels={printLabels} onClose={() => setPrintLabels(null)} />}
    </div>
  );
}
