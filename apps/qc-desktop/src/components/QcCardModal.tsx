import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { fmtShortDate, GRADE_STYLE_MAP, UNIT_STATUS_TR } from '../qcTypes';
import { IconClipboard, IconPrinter, IconShield, IconSwap } from './Icons';
import { LabelPrintModal, PrintableLabel } from './LabelPrintModal';
import { Modal } from './Modal';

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
  identifier: string;
  onClose: () => void;
}

const STEP_STATUS_BADGE: Record<HandoverStep['status'], { label: string; className: string }> = {
  COMPLETED: { label: 'Tamamlandı', className: 'badge ok' },
  IN_PROGRESS: { label: 'Muayene Sürüyor', className: 'badge info' },
  WAITING: { label: 'Onay Bekliyor', className: 'badge warn' },
  PENDING: { label: 'Henüz Başlamadı', className: 'badge neutral' },
};

export function QcCardModal({ identifier, onClose }: QcCardModalProps) {
  const [printLabels, setPrintLabels] = useState<PrintableLabel[] | null>(null);

  const { data, isLoading, error } = useQuery<QcCardData>({
    queryKey: ['qc-card', identifier],
    queryFn: () => api<QcCardData>(`/qc/units/${encodeURIComponent(identifier)}/card`),
  });

  return (
    <>
      <Modal
        onClose={onClose}
        maxWidth={860}
        width="95%"
        closeButtonLabel="Muayene kartını kapat"
        title={
          <>
            <IconClipboard size={18} />
            <span>Kalite Kontrol Muayene Kartı</span>
            <span className="code-pill">{identifier}</span>
          </>
        }
        subtitle="Cihaz kabul, muayene, derece kararı ve depo teslimat zinciri kaydı"
      >
        {isLoading && <div className="sub-card muted">Muayene kartı ve teslim zinciri yükleniyor…</div>}

        {error && (
          <div className="error" role="alert">
            Muayene kartı yüklenemedi: {(error as Error).message}
          </div>
        )}

        {data && (
          <>
            <div className="sub-card" style={{ marginBottom: 16 }}>
              <div className="meta-grid" style={{ rowGap: 12 }}>
                <div className="meta-item">
                  <label>Ürün Adı</label>
                  <div className="meta-value" style={{ fontWeight: 600 }}>
                    {data.unit.variant.product.name}
                  </div>
                  {data.unit.categoryPath && data.unit.categoryPath.length > 0 && (
                    <span className="category-path" style={{ marginTop: 4 }}>
                      {data.unit.categoryPath.join(' › ')}
                    </span>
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
                          fontSize: 13.5,
                          backgroundColor: GRADE_STYLE_MAP[data.unit.qcGrade]?.bg ?? '#f1f5f9',
                          color: GRADE_STYLE_MAP[data.unit.qcGrade]?.color ?? '#334155',
                          border: `1.5px solid ${GRADE_STYLE_MAP[data.unit.qcGrade]?.border ?? '#cbd5e1'}`,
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
                  <label>Cihaz Durumu ve Konumu</label>
                  <div className="meta-value" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span className="badge neutral">{UNIT_STATUS_TR[data.unit.status] ?? data.unit.status}</span>
                    {data.unit.location && (
                      <span className="muted" style={{ fontSize: 12.5 }}>
                        {data.unit.location.warehouse?.name ?? 'Depo'} / {data.unit.location.code}
                      </span>
                    )}
                  </div>
                </div>

                <div className="meta-item" style={{ gridColumn: '1 / -1' }}>
                  <label>KK Yorumu ve Kozmetik / Fonksiyonel Not</label>
                  <div className="meta-value" style={{ fontStyle: data.unit.qcNotes ? 'normal' : 'italic' }}>
                    {data.unit.qcNotes || <span className="muted">Muayene notu girilmemiş.</span>}
                  </div>
                </div>

                {data.unit.warrantyNumber && (
                  <div className="meta-item">
                    <label>Garanti Numarası (Bu ERP Seriye Özel)</label>
                    <div className="meta-value">
                      <span
                        className="code-pill"
                        style={{
                          background: 'var(--accent-soft)',
                          color: 'var(--accent)',
                          borderColor: '#bfdbfe',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 5,
                        }}
                      >
                        <IconShield size={13} />
                        <span>{data.unit.warrantyNumber}</span>
                      </span>
                    </div>
                  </div>
                )}
              </div>
            </div>

            {data.variantChanges && data.variantChanges.length > 0 && (
              <div
                className="sub-card"
                style={{
                  marginBottom: 16,
                  borderColor: 'var(--warn-border)',
                  background: 'var(--warn-bg)',
                }}
              >
                <h3
                  style={{
                    margin: '0 0 10px',
                    fontSize: 14,
                    color: 'var(--warn)',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <IconSwap size={15} />
                  <span>Ürün / EAN / SKU Değişim Geçmişi ({data.variantChanges.length} kayıt)</span>
                </h3>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {data.variantChanges.map((vc) => (
                    <div
                      key={vc.id}
                      style={{
                        padding: '8px 12px',
                        borderRadius: 6,
                        background: '#ffffff',
                        border: '1px solid var(--warn-border)',
                        fontSize: 13,
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, marginBottom: 4 }}>
                        <strong>{vc.actorName}</strong>
                        <span className="muted" style={{ fontSize: 12 }}>
                          {fmtShortDate(vc.at)}
                        </span>
                      </div>
                      <div style={{ color: 'var(--text-secondary)' }}>{vc.note || '—'}</div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="card" style={{ marginBottom: 16 }}>
              <div className="card-header">
                <h3 className="card-title">Depo ve Kalite Kontrol Teslimat Zinciri</h3>
                <span className="muted" style={{ fontSize: 12 }}>
                  Kronolojik Süreç Takibi
                </span>
              </div>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                {data.handoverChain.map((step) => {
                  const badge = STEP_STATUS_BADGE[step.status];
                  return (
                    <div
                      key={step.step}
                      style={{
                        display: 'flex',
                        alignItems: 'flex-start',
                        gap: 12,
                        padding: '12px 14px',
                        borderRadius: 8,
                        border: `1px solid ${
                          step.status === 'IN_PROGRESS' ? '#bfdbfe' : 'var(--border)'
                        }`,
                        backgroundColor:
                          step.status === 'IN_PROGRESS'
                            ? 'var(--accent-soft)'
                            : step.status === 'COMPLETED'
                              ? 'var(--surface-subtle)'
                              : '#ffffff',
                      }}
                    >
                      <div
                        style={{
                          width: 28,
                          height: 28,
                          borderRadius: '50%',
                          display: 'grid',
                          placeItems: 'center',
                          fontSize: 12.5,
                          fontWeight: 700,
                          backgroundColor:
                            step.status === 'COMPLETED'
                              ? 'var(--ok)'
                              : step.status === 'IN_PROGRESS'
                                ? 'var(--accent)'
                                : '#cbd5e1',
                          color: step.status === 'PENDING' ? '#0f172a' : '#ffffff',
                          flexShrink: 0,
                          marginTop: 2,
                        }}
                      >
                        {step.step}
                      </div>

                      <div style={{ flex: 1, minWidth: 200 }}>
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            flexWrap: 'wrap',
                            gap: 8,
                            marginBottom: 4,
                          }}
                        >
                          <span style={{ fontWeight: 600, fontSize: 13.5, color: 'var(--text)' }}>
                            {step.title}
                          </span>
                          <span className={badge.className}>{badge.label}</span>
                        </div>

                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 14,
                            flexWrap: 'wrap',
                            fontSize: 13,
                            color: 'var(--text-secondary)',
                          }}
                        >
                          <div>
                            <span className="muted" style={{ fontSize: 12 }}>
                              {step.roleLabel}:
                            </span>{' '}
                            <strong>{step.personName || <span className="muted">Henüz atanmadı</span>}</strong>
                          </div>

                          {step.date && (
                            <div>
                              <span className="muted" style={{ fontSize: 12 }}>
                                Tarih:
                              </span>{' '}
                              <span>{fmtShortDate(step.date)}</span>
                            </div>
                          )}

                          {step.docNo && (
                            <div>
                              <span className="muted" style={{ fontSize: 12 }}>
                                Belge No:
                              </span>{' '}
                              <span className="code-pill">{step.docNo}</span>
                            </div>
                          )}

                          {step.grade && (
                            <div>
                              <span className="muted" style={{ fontSize: 12 }}>
                                Derece:
                              </span>{' '}
                              <strong>Derece {step.grade}</strong>
                            </div>
                          )}

                          {step.locationCode && (
                            <div>
                              <span className="muted" style={{ fontSize: 12 }}>
                                Hedef Raf:
                              </span>{' '}
                              <strong>
                                {step.warehouseName ? `${step.warehouseName} / ` : ''}
                                {step.locationCode}
                              </strong>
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

            {data.inspections.length > 0 && (
              <div className="card" style={{ marginBottom: 16 }}>
                <div className="card-header">
                  <h3 className="card-title">
                    Muayene ve Yönetici Düzeltme Tarihçesi ({data.inspections.length} kayıt)
                  </h3>
                </div>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Tarih</th>
                        <th>Muayene Eden</th>
                        <th>Derece</th>
                        <th>Tür</th>
                        <th>QC Yorumu ve Gerekçe</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.inspections.map((ins) => (
                        <tr key={ins.id}>
                          <td className="muted" style={{ fontSize: 12 }}>
                            {fmtShortDate(ins.completedAt || ins.startedAt)}
                          </td>
                          <td>
                            <strong>{ins.inspectorName}</strong>
                          </td>
                          <td>
                            <strong>{ins.grade ? `Derece ${ins.grade}` : '—'}</strong>
                          </td>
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
                              <div style={{ color: 'var(--warn)', fontWeight: 600, marginBottom: 2 }}>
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
              </div>
            )}

            <div className="modal-actions" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
              <button
                type="button"
                className="btn secondary"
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
                <IconPrinter size={15} />
                <span>QC Barkod Etiketi Bas (50×30 mm)</span>
              </button>

              <button type="button" className="btn primary" onClick={onClose}>
                Kapat
              </button>
            </div>
          </>
        )}
      </Modal>

      {printLabels && <LabelPrintModal labels={printLabels} onClose={() => setPrintLabels(null)} />}
    </>
  );
}
