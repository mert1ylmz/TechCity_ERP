import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, resolveMediaUrl } from '../api';
import type { PartIssueStatus } from '../qcTypes';
import { IconAlert, IconClose, IconEye, IconLayers, IconRecycle, IconWrench, IconZoom } from './Icons';

interface SchemaPart {
  id: string;
  partCode: string;
  partName: string;
  coordX: number | string;
  coordY: number | string;
  targetX?: number | string | null;
  targetY?: number | string | null;
  isSalvageable: boolean;
  compatibleStock?: number;
  stocks: { id: string; warehouseLocation: string; quantityAvailable: number }[];
}

interface ProductSchemaData {
  id: string;
  productId: string;
  version: number;
  baseImageUrl: string;
  status: string;
  parts: SchemaPart[];
}

interface Props {
  productId: string;
  unitId?: string;
  unitGrade?: string | null;
  onNotice?: (msg: string) => void;
  onError?: (msg: string) => void;
  onPartStatusesChange?: (statuses: Record<string, PartIssueStatus>) => void;
}

export function InteractivePartSchema({
  productId,
  unitId,
  unitGrade,
  onNotice,
  onError,
  onPartStatusesChange,
}: Props) {
  const qc = useQueryClient();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [focusedPartId, setFocusedPartId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [showPins, setShowPins] = useState(true);
  const [partStatusMap, setPartStatusMap] = useState<Record<string, PartIssueStatus>>({});
  const [magnifierEnabled, setMagnifierEnabled] = useState(false);
  const [magnifierPos, setMagnifierPos] = useState<{ pxX: number; pxY: number; w: number; h: number } | null>(null);
  const [imgError, setImgError] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const rowRefs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    setPartStatusMap({});
    setSelectedIds([]);
    setFocusedPartId(null);
    setMagnifierPos(null);
    setImgError(false);
    setImgLoaded(false);
  }, [unitId, productId]);

  const schemaQ = useQuery({
    queryKey: ['qc-product-schema', productId],
    queryFn: () => api<ProductSchemaData | null>(`/qc/schemas/product/${productId}`),
    enabled: Boolean(productId),
  });

  const schema = schemaQ.data;
  const resolvedImgUrl = schema ? resolveMediaUrl(schema.baseImageUrl) : '';

  useEffect(() => {
    setImgLoaded(false);
    setImgError(false);
    const el = imgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      setImgLoaded(true);
    }
  }, [resolvedImgUrl]);

  const sortedParts = useMemo(() => {
    if (!schema?.parts) return [];
    return [...schema.parts].sort((a, b) =>
      a.partCode.localeCompare(b.partCode, undefined, { numeric: true, sensitivity: 'base' }),
    );
  }, [schema?.parts]);

  const toggleCellStatus = (partId: string, nextStatus: PartIssueStatus) => {
    const current = partStatusMap[partId] ?? null;
    const nextMap = { ...partStatusMap };
    if (current === nextStatus) {
      delete nextMap[partId];
      setSelectedIds((prev) => prev.filter((id) => id !== partId));
    } else {
      nextMap[partId] = nextStatus;
      setSelectedIds((prev) => (prev.includes(partId) ? prev : [...prev, partId]));
    }
    setPartStatusMap(nextMap);
    onPartStatusesChange?.(nextMap);
  };

  const clearPartStatus = (partId: string) => {
    const nextMap = { ...partStatusMap };
    delete nextMap[partId];
    setPartStatusMap(nextMap);
    setSelectedIds((prev) => prev.filter((id) => id !== partId));
    onPartStatusesChange?.(nextMap);
  };

  const focusPartRow = (partId: string) => {
    setFocusedPartId(partId);
    const row = rowRefs.current[partId];
    row?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  if (schemaQ.isLoading) {
    return (
      <div className="schema-panel">
        <div className="skeleton-line" style={{ width: '40%', marginBottom: 10 }} />
        <div className="skeleton-line" style={{ width: '100%', height: 140 }} />
      </div>
    );
  }

  if (!schema) {
    return (
      <div
        className="sub-card muted"
        style={{
          borderStyle: 'dashed',
          fontSize: 12.5,
          display: 'flex',
          alignItems: 'center',
          gap: 8,
        }}
      >
        <IconLayers size={16} />
        <span>
          <strong>Parça Şeması:</strong> Bu ürün için henüz parça şeması tanımlanmamış. Kutu içeriği ve parça gözlemlerinizi QC yorumuna yazıp 3. adıma geçebilirsiniz.
        </span>
      </div>
    );
  }

  return (
    <div className="schema-panel">
      <div className="schema-header">
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <IconLayers size={16} />
          <strong style={{ fontSize: 13.5 }}>İnteraktif Parça Şeması (v{schema.version})</strong>
          <span className={`badge ${schema.status === 'VERIFIED' ? 'ACTIVE' : 'DRAFT'}`}>
            {schema.status === 'VERIFIED' ? 'Onaylı' : 'Taslak'}
          </span>
        </div>

        <div className="toolbar">
          <button
            type="button"
            className={`sm ${magnifierEnabled ? 'primary' : ''}`}
            aria-pressed={magnifierEnabled}
            onClick={() => {
              setMagnifierEnabled((v) => !v);
              setMagnifierPos(null);
            }}
          >
            <IconZoom size={14} />
            <span>{magnifierEnabled ? 'Büyüteç Açık' : 'Büyüteç (4x)'}</span>
          </button>
          <button
            type="button"
            className="sm"
            aria-pressed={showPins}
            onClick={() => setShowPins((v) => !v)}
          >
            <IconEye size={14} />
            <span>{showPins ? 'Pinleri Gizle' : 'Pinleri Göster'}</span>
          </button>
        </div>
      </div>

      <div className="schema-split">
        <div
          className="schema-canvas"
          style={{ cursor: magnifierEnabled ? 'zoom-in' : 'default' }}
          onPointerMove={(e) => {
            if (!magnifierEnabled) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const pxX = Math.min(rect.width, Math.max(0, e.clientX - rect.left));
            const pxY = Math.min(rect.height, Math.max(0, e.clientY - rect.top));
            setMagnifierPos({ pxX, pxY, w: rect.width, h: rect.height });
          }}
          onPointerLeave={() => {
            if (magnifierEnabled) setMagnifierPos(null);
          }}
        >
          {imgError ? (
            <div style={{ padding: '24px 16px', textAlign: 'center', color: 'var(--danger)', fontSize: 13 }}>
              <IconAlert size={18} />
              <div style={{ marginTop: 6 }}>
                Şema görseli yüklenemedi (<code className="code-pill">{resolvedImgUrl}</code>). Sunucu bağlantısını kontrol edin.
              </div>
            </div>
          ) : (
            <img
              ref={imgRef}
              src={resolvedImgUrl}
              alt="Ürün Parça Şeması"
              draggable={false}
              onError={() => {
                setImgError(true);
                setImgLoaded(false);
              }}
              onLoad={() => {
                setImgError(false);
                setImgLoaded(true);
              }}
              style={{ width: '100%', display: 'block', pointerEvents: 'none' }}
            />
          )}

          {imgLoaded && !imgError && showPins && sortedParts.length > 0 && (
            <>
              <svg
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
                style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none', zIndex: 2 }}
              >
                {sortedParts.map((pt) => {
                  if (pt.targetX == null || pt.targetY == null) return null;
                  const px = Number(pt.coordX);
                  const py = Number(pt.coordY);
                  const tx = Number(pt.targetX);
                  const ty = Number(pt.targetY);
                  if (Number.isNaN(px) || Number.isNaN(py) || Number.isNaN(tx) || Number.isNaN(ty)) return null;
                  const st = partStatusMap[pt.id];
                  return (
                    <g key={`line-${pt.id}`}>
                      <line
                        x1={tx}
                        y1={ty}
                        x2={px}
                        y2={py}
                        stroke={st === 'DAMAGED' ? '#b91c1c' : st === 'SCRATCH' ? '#b45309' : '#334155'}
                        strokeWidth="0.55"
                        strokeDasharray="1.4,1.1"
                      />
                      <circle cx={tx} cy={ty} r="0.9" fill="#1d4ed8" stroke="#ffffff" strokeWidth="0.28" />
                    </g>
                  );
                })}
              </svg>

              {sortedParts.map((pt) => {
                const x = Number(pt.coordX);
                const y = Number(pt.coordY);
                if (Number.isNaN(x) || Number.isNaN(y)) return null;
                const st = partStatusMap[pt.id];
                const isFocused = focusedPartId === pt.id;
                return (
                  <button
                    key={pt.id}
                    type="button"
                    className={`schema-pin ${st ?? ''} ${isFocused ? 'active' : ''}`}
                    style={{
                      left: `${Math.min(95, Math.max(5, x))}%`,
                      top: `${Math.min(95, Math.max(5, y))}%`,
                    }}
                    title={`${pt.partCode} — ${pt.partName}`}
                    aria-label={`Parça ${pt.partCode}: ${pt.partName}`}
                    onClick={() => focusPartRow(pt.id)}
                  >
                    #{pt.partCode}
                  </button>
                );
              })}
            </>
          )}

          {magnifierEnabled && magnifierPos && (() => {
            const lensSize = 220;
            const zoom = 4;
            const left = Math.min(Math.max(8, magnifierPos.pxX - lensSize / 2), Math.max(8, magnifierPos.w - lensSize - 8));
            const top =
              magnifierPos.pxY > lensSize + 24
                ? magnifierPos.pxY - lensSize - 16
                : Math.min(magnifierPos.pxY + 24, Math.max(8, magnifierPos.h - lensSize - 8));
            const bgX = -(magnifierPos.pxX * zoom - lensSize / 2);
            const bgY = -(magnifierPos.pxY * zoom - lensSize / 2);
            return (
              <div
                style={{
                  position: 'absolute',
                  left,
                  top,
                  width: lensSize,
                  height: lensSize,
                  borderRadius: '50%',
                  border: '3px solid var(--accent)',
                  boxShadow: '0 10px 28px rgba(15, 23, 42, 0.35)',
                  backgroundImage: `url("${resolvedImgUrl}")`,
                  backgroundRepeat: 'no-repeat',
                  backgroundSize: `${magnifierPos.w * zoom}px ${magnifierPos.h * zoom}px`,
                  backgroundPosition: `${bgX}px ${bgY}px`,
                  backgroundColor: '#ffffff',
                  pointerEvents: 'none',
                  zIndex: 20,
                }}
              />
            );
          })()}
        </div>

        <div>
          <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 8 }}>
            Parça Kontrol Listesi ({sortedParts.length} parça)
          </div>
          {sortedParts.length === 0 ? (
            <div className="muted" style={{ fontSize: 12.5 }}>
              Bu şemaya kayıtlı parça pini bulunmuyor.
            </div>
          ) : (
            <div className="schema-part-list">
              {sortedParts.map((pt) => {
                const status = partStatusMap[pt.id] ?? null;
                const isFocused = focusedPartId === pt.id;
                return (
                  <div
                    key={pt.id}
                    ref={(el) => {
                      rowRefs.current[pt.id] = el;
                    }}
                    className={`schema-part-row ${isFocused ? 'focused' : ''} ${status ? `status-${status}` : ''}`}
                  >
                    <div className="schema-part-title">
                      <span className="code-pill">#{pt.partCode}</span>
                      <span style={{ flex: 1, minWidth: 0 }}>{pt.partName}</span>
                    </div>
                    <div className="schema-toggle-group" role="group" aria-label={`${pt.partName} durumu`}>
                      <button
                        type="button"
                        className="part-toggle-btn scratch"
                        aria-pressed={status === 'SCRATCH'}
                        onClick={() => toggleCellStatus(pt.id, 'SCRATCH')}
                      >
                        Çizik
                      </button>
                      <button
                        type="button"
                        className="part-toggle-btn damaged"
                        aria-pressed={status === 'DAMAGED'}
                        onClick={() => toggleCellStatus(pt.id, 'DAMAGED')}
                      >
                        Kırık
                      </button>
                      <button
                        type="button"
                        className="part-toggle-btn missing"
                        aria-pressed={status === 'MISSING'}
                        onClick={() => toggleCellStatus(pt.id, 'MISSING')}
                      >
                        Yok
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {Object.keys(partStatusMap).length > 0 && (
        <div
          style={{
            marginTop: 12,
            padding: '8px 10px',
            borderRadius: 8,
            background: '#ffffff',
            border: '1px solid var(--border)',
            display: 'flex',
            gap: 6,
            flexWrap: 'wrap',
            alignItems: 'center',
          }}
        >
          <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text)' }}>İşaretli Parçalar:</span>
          {Object.entries(partStatusMap).map(([partId, st]) => {
            const pt = schema.parts.find((p) => p.id === partId);
            if (!pt) return null;
            const labelTr = st === 'SCRATCH' ? 'Çizik' : st === 'DAMAGED' ? 'Kırık' : 'Yok';
            const badgeCls = st === 'DAMAGED' ? 'FAIL' : st === 'SCRATCH' ? 'WARNING' : 'neutral';
            return (
              <span key={partId} className={`badge ${badgeCls}`} style={{ gap: 6 }}>
                <span>
                  #{pt.partCode} {pt.partName}: {labelTr}
                </span>
                <button
                  type="button"
                  onClick={() => clearPartStatus(partId)}
                  aria-label={`${pt.partName} işaretini kaldır`}
                  style={{
                    border: 0,
                    background: 'transparent',
                    color: 'inherit',
                    cursor: 'pointer',
                    padding: 0,
                    width: 24,
                    height: 24,
                    marginRight: -6,
                    borderRadius: 999,
                    display: 'inline-grid',
                    placeItems: 'center',
                  }}
                >
                  <IconClose size={13} />
                </button>
              </span>
            );
          })}
        </div>
      )}

      {unitId && selectedIds.length > 0 && (
        <div className="toolbar" style={{ marginTop: 12 }}>
          <button
            type="button"
            className="sm warn"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                const res = await api<{ availableInStock: boolean }>('/qc/deficiencies', {
                  method: 'POST',
                  body: JSON.stringify({ unitId, productId, missingSchemaPartId: selectedIds[0] }),
                });
                onNotice?.(
                  res.availableInStock
                    ? 'Eksik parça kaydedildi — Sarf stoğunda mevcut, tamir için kullanılabilir.'
                    : 'Eksik parça kaydedildi (Parça Bekliyor). Parça kurtarıldığında otomatik eşleşecektir.',
                );
                setSelectedIds([]);
              } catch (err) {
                onError?.((err as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <IconWrench size={14} />
            <span>Eksik Parça Bildir (D3/E3)</span>
          </button>

          <button
            type="button"
            className="sm primary"
            disabled={busy || unitGrade !== 'E4'}
            title={
              unitGrade !== 'E4'
                ? 'Yalnızca E4 (Hurda) kalite derecesine sahip ürünler parçalarına ayrılabilir'
                : 'Seçili parçaları sarf stoğuna kurtar'
            }
            onClick={async () => {
              setBusy(true);
              try {
                const res = await api<{ salvagedCount: number; matchedDeficiencies: { id: string }[] }>(
                  '/qc/salvage',
                  {
                    method: 'POST',
                    body: JSON.stringify({ unitId, schemaPartIds: selectedIds, grade: unitGrade }),
                  },
                );
                const matchTxt =
                  res.matchedDeficiencies.length > 0
                    ? ` (${res.matchedDeficiencies.length} adet parça bekleyen ürünle eşleşti)`
                    : '';
                onNotice?.(`${res.salvagedCount} adet parça sarf stoğuna eklendi.${matchTxt}`);
                setSelectedIds([]);
                await qc.invalidateQueries({ queryKey: ['qc-product-schema', productId] });
              } catch (err) {
                onError?.((err as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            <IconRecycle size={14} />
            <span>E4 Parça Kurtar ({selectedIds.length})</span>
          </button>
        </div>
      )}
    </div>
  );
}
