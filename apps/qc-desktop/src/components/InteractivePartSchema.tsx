import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, resolveMediaUrl } from '../api';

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
  gridCols?: number;
  gridRows?: number;
  parts: SchemaPart[];
}

interface Props {
  productId: string;
  unitId?: string;
  unitGrade?: string | null;
  defaultImageUrl?: string | null;
  canManage?: boolean;
  onNotice?: (msg: string) => void;
  onError?: (msg: string) => void;
  onPartStatusesChange?: (statuses: Record<string, 'SCRATCH' | 'DAMAGED' | 'MISSING'>) => void;
}

export function InteractivePartSchema({ productId, unitId, unitGrade, defaultImageUrl, canManage, onNotice, onError, onPartStatusesChange }: Props) {
  const qc = useQueryClient();
  const [confirmState, setConfirmState] = useState<{
    title?: string;
    message: string;
    confirmLabel?: string;
    danger?: boolean;
    resolve: (ok: boolean) => void;
  } | null>(null);

  const confirm = (opts: { title?: string; message: string; confirmLabel?: string; danger?: boolean }) =>
    new Promise<boolean>((resolve) => {
      setConfirmState({ ...opts, resolve });
    });

  const closeConfirm = (accepted: boolean) => {
    setConfirmState((prev) => {
      if (prev) prev.resolve(accepted);
      return null;
    });
  };

  useEffect(() => {
    if (!confirmState) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeConfirm(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [confirmState]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [addingPin, setAddingPin] = useState<{ x: number; y: number; targetX?: number; targetY?: number } | null>(null);
  const [pendingTarget, setPendingTarget] = useState<{ x: number; y: number } | null>(null);
  const [pinCode, setPinCode] = useState('');
  const [pinName, setPinName] = useState('');
  const [busy, setBusy] = useState(false);
  const [generatingAi, setGeneratingAi] = useState(false);
  const [linkGroupId, setLinkGroupId] = useState('');
  const [movingPinId, setMovingPinId] = useState<string | null>(null);
  const [draggingPin, setDraggingPin] = useState<{ id: string; x: number; y: number } | null>(null);
  const [showPins, setShowPins] = useState(!canManage);
  const [partStatusMap, setPartStatusMap] = useState<Record<string, 'SCRATCH' | 'DAMAGED' | 'MISSING'>>({});
  const [magnifierEnabled, setMagnifierEnabled] = useState(false);
  const [magnifierPos, setMagnifierPos] = useState<{ pxX: number; pxY: number; w: number; h: number } | null>(null);
  const [imgError, setImgError] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const [showSimilarModal, setShowSimilarModal] = useState(false);

  useEffect(() => {
    setPartStatusMap({});
    setSelectedIds([]);
    setMagnifierPos(null);
    setImgError(false);
    setImgLoaded(false);
  }, [unitId, productId]);
  const [selectedSimilarIds, setSelectedSimilarIds] = useState<string[]>([]);
  const [newProdCpTitle, setNewProdCpTitle] = useState('');
  const [previewBranch, setPreviewBranch] = useState<{ q1: boolean; q1Blk: boolean; q2: boolean; q2Blk: boolean; q3: boolean; q4: boolean }>({
    q1: true,
    q1Blk: false,
    q2: false,
    q2Blk: false,
    q3: true,
    q4: true,
  });

  const similarProductsQ = useQuery({
    queryKey: ['qc-similar-products', productId],
    queryFn: () => api<{ id: string; name: string; model: string | null }[]>(`/qc/checkpoints/similar-products/${productId}`),
    enabled: Boolean(canManage && showSimilarModal),
  });

  const productCheckpointsQ = useQuery({
    queryKey: ['qc-product-checkpoints', productId],
    queryFn: () =>
      api<{ id: string; title: string; status: string; isActive: boolean; isRequired: boolean }[]>(
        `/qc/checkpoints?productId=${encodeURIComponent(productId)}`,
      ),
    enabled: Boolean(canManage && productId),
  });

  const schemaQ = useQuery({
    queryKey: ['qc-product-schema', productId],
    queryFn: () => api<ProductSchemaData | null>(`/qc/schemas/product/${productId}`),
    enabled: Boolean(productId),
  });

  const compatGroupsQ = useQuery({
    queryKey: ['qc-compat-groups'],
    queryFn: () => api<{ id: string; groupName: string }[]>('/qc/compatibility-groups'),
    enabled: Boolean(canManage),
  });

  const selectedSinglePartId = canManage && selectedIds.length === 1 ? selectedIds[0] : null;
  const suggestionsQ = useQuery({
    queryKey: ['qc-part-suggestions', selectedSinglePartId],
    queryFn: () =>
      api<{ partId: string; productName: string; partCode: string; partName: string; similarity: number }[]>(
        `/qc/schema-parts/${selectedSinglePartId}/suggest-compatible`,
      ),
    enabled: Boolean(selectedSinglePartId),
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

  const handleGenerateAi = async (forceNewVersion = false) => {
    setGeneratingAi(true);
    try {
      const res = await api<ProductSchemaData | null>('/qc/schemas/generate-ai', {
        method: 'POST',
        body: JSON.stringify({ productId, forceNewVersion }),
      });
      if (res) {
        onNotice?.(forceNewVersion ? '✓ Şema yeniden oluşturuldu (Taslak).' : '✓ AI parça şeması oluşturuldu (Taslak). Beğenirseniz kaydedip onaylayabilirsiniz.');
        qc.invalidateQueries({ queryKey: ['qc-product-schema', productId] });
      } else {
        onNotice?.('ℹ️ Bu ürün modüler değil olarak işaretlendi (şema gerekmiyor).');
      }
    } catch (err) {
      onError?.((err as Error).message);
    } finally {
      setGeneratingAi(false);
    }
  };

  const handleUploadSchemaFile = (file: File | undefined | null) => {
    if (!file) return;
    setGeneratingAi(true);
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const dataUrl = String(reader.result || '');
        await api('/qc/schemas/upload', {
          method: 'POST',
          body: JSON.stringify({
            productId,
            imageBase64: dataUrl,
            mimeType: file.type || 'image/png',
          }),
        });
        onNotice?.('✓ Şema görseli yüklendi, parçalar tanındı ve KK Checkpoint + Sarf Malzeme listesine kaydedildi.');
        qc.invalidateQueries({ queryKey: ['qc-product-schema', productId] });
        qc.invalidateQueries({ queryKey: ['qc-checkpoints'] });
        qc.invalidateQueries({ queryKey: ['qc-spare-parts'] });
      } catch (err) {
        onError?.((err as Error).message);
      } finally {
        setGeneratingAi(false);
      }
    };
    reader.readAsDataURL(file);
  };

  const togglePart = (id: string) => {
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  if (schemaQ.isLoading) {
    return (
      <div style={{ marginBottom: 14, padding: '10px 14px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface-subtle)', fontSize: 13 }}>
        Parça şeması yükleniyor…
      </div>
    );
  }

  if (!schema) {
    if (!canManage) {
      return (
        <div
          style={{
            marginBottom: 8,
            padding: '10px 14px',
            borderRadius: 8,
            border: '1px dashed var(--border-strong)',
            background: 'var(--surface-subtle)',
            fontSize: 12.5,
            color: 'var(--muted)',
          }}
        >
          <strong>🧩 İnteraktif Parça Şeması:</strong> Bu ürün için henüz parça şeması tanımlanmamış. Kutu içeriği ve parça gözlemlerinizi QC yorumuna yazıp 3. adıma geçebilirsiniz.
        </div>
      );
    }
    return (
      <div
        style={{
          marginBottom: 14,
          padding: '12px 14px',
          borderRadius: 8,
          border: '1px dashed var(--border)',
          background: 'var(--surface-subtle)',
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <div style={{ fontSize: 13 }}>
          <strong>🧩 İnteraktif Parça Şeması:</strong>{' '}
          <span className="muted">Bu ürün için henüz parça şeması oluşturulmamış.</span>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <label className="sm" style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4, margin: 0, padding: '5px 10px', border: '1px solid var(--border)', borderRadius: 6, background: '#fff' }}>
            📤 Şema Görseli Yükle
            <input
              type="file"
              accept="image/*"
              style={{ display: 'none' }}
              disabled={generatingAi}
              onChange={(e) => {
                handleUploadSchemaFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </label>
          <button
            type="button"
            className="sm primary"
            disabled={generatingAi}
            onClick={() => handleGenerateAi(false)}
          >
            {generatingAi ? '🤖 Şema Oluşturuluyor…' : '🤖 AI / Akıllı Şema Üret'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div style={{ marginBottom: 14, padding: '12px 14px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface-subtle)' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10, flexWrap: 'wrap', gap: 8 }}>
        <div>
          <strong style={{ fontSize: 13.5 }}>🧩 İnteraktif Parça Şeması (v{schema.version})</strong>
          <span className={`badge ${schema.status === 'VERIFIED' ? 'ACTIVE' : 'DRAFT'}`} style={{ marginLeft: 8, fontSize: 11 }}>
            {schema.status === 'VERIFIED' ? 'Onaylı' : 'Taslak'}
          </span>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' }}>
          <button
            type="button"
            className={`sm ${magnifierEnabled ? 'primary' : ''}`}
            onClick={() => {
              setMagnifierEnabled((v) => !v);
              setMagnifierPos(null);
            }}
          >
            {magnifierEnabled ? '🔍 Büyüteç Açık' : '🔍 Büyüteç'}
          </button>
          <button type="button" className="sm" onClick={() => setShowPins((v) => !v)}>
            {showPins ? '👁️ Pinleri Gizle' : '👁️ Pinleri Göster'}
          </button>
          {canManage && (
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            <label className="sm" style={{ cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4, margin: 0, padding: '4px 9px', border: '1px solid var(--border)', borderRadius: 6, background: '#fff', fontSize: 12 }}>
              📤 Şema Yükle
              <input
                type="file"
                accept="image/*"
                style={{ display: 'none' }}
                disabled={busy || generatingAi}
                onChange={(e) => {
                  handleUploadSchemaFile(e.target.files?.[0]);
                  e.target.value = '';
                }}
              />
            </label>
            <button
              type="button"
              className="sm"
              disabled={busy || generatingAi}
              onClick={() => handleGenerateAi(true)}
            >
              {generatingAi ? '🤖 Oluşturuluyor…' : '🔄 Yeniden Oluştur'}
            </button>
            {schema.status !== 'VERIFIED' && (
              <button
                type="button"
                className="sm primary"
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await api(`/qc/schemas/${schema.id}/verify`, { method: 'POST' });
                    onNotice?.('✓ Şema ve taslak checkpointler onaylandı.');
                    qc.invalidateQueries({ queryKey: ['qc-product-schema', productId] });
                    qc.invalidateQueries({ queryKey: ['qc-product-checkpoints', productId] });
                    qc.invalidateQueries({ queryKey: ['qc-checkpoints'] });
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                💾 Şemayı Kaydet / Onayla
              </button>
            )}
            {schema.status === 'VERIFIED' && (
              <button
                type="button"
                className="sm"
                onClick={() => setShowSimilarModal((v) => !v)}
              >
                📋 Benzer Ürünlere Checkpoint Uygula
              </button>
            )}
            <button
              type="button"
              className="sm danger"
              disabled={busy}
              onClick={async () => {
                const ok = await confirm({
                  title: '⚠️ Parça Şemasını Sil',
                  message: 'Bu parça şemasını ve bağlı pinlerini silmek istediğinize emin misiniz?',
                  confirmLabel: 'Şemayı Sil',
                  danger: true,
                });
                if (!ok) return;
                setBusy(true);
                try {
                  await api(`/qc/schemas/${schema.id}`, { method: 'DELETE' });
                  onNotice?.('✓ Şema silindi.');
                  qc.invalidateQueries({ queryKey: ['qc-product-schema', productId] });
                } catch (err) {
                  onError?.((err as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
            >
              🗑️ Şemayı Sil
            </button>
          </div>
        )}
        </div>
      </div>

      {showSimilarModal && canManage && (
        <div style={{ marginBottom: 12, padding: '10px 12px', borderRadius: 6, background: '#fff', border: '1px solid #93c5fd' }}>
          <div style={{ fontWeight: 700, fontSize: 12.5, marginBottom: 6 }}>
            📋 Aynı Kategori &amp; Markadaki Benzer Ürünlere Checkpoint Kopyala
          </div>
          {(similarProductsQ.data ?? []).length === 0 ? (
            <div className="muted" style={{ fontSize: 12 }}>Bu kategori ve markada başka ürün bulunamadı.</div>
          ) : (
            <>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 160, overflowY: 'auto', marginBottom: 8 }}>
                {(similarProductsQ.data ?? []).map((sp) => (
                  <label key={sp.id} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, margin: 0, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={selectedSimilarIds.includes(sp.id)}
                      onChange={(e) =>
                        setSelectedSimilarIds((prev) =>
                          e.target.checked ? [...prev, sp.id] : prev.filter((x) => x !== sp.id),
                        )
                      }
                    />
                    <span>{sp.name}</span>
                  </label>
                ))}
              </div>
              <button
                type="button"
                className="sm primary"
                disabled={busy || selectedSimilarIds.length === 0}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const res = await api<{ copiedCount: number; targetProductCount: number }>('/qc/checkpoints/copy-to-similar', {
                      method: 'POST',
                      body: JSON.stringify({ sourceProductId: productId, targetProductIds: selectedSimilarIds }),
                    });
                    onNotice?.(`✓ ${res.copiedCount} adet checkpoint ${res.targetProductCount} benzer ürüne kopyalandı.`);
                    setShowSimilarModal(false);
                    setSelectedSimilarIds([]);
                  } catch (err) {
                    onError?.((err as Error).message);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                Seçilenlere Kopyala ({selectedSimilarIds.length})
              </button>
            </>
          )}
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 16, alignItems: 'stretch' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: 980, width: '100%' }}>
          <div
            style={{ position: 'relative', width: '100%', lineHeight: 0, borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border)', background: '#fff', cursor: magnifierEnabled ? 'zoom-in' : canManage ? 'crosshair' : 'default', userSelect: 'none' }}
          onPointerMove={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            const pxX = Math.min(rect.width, Math.max(0, e.clientX - rect.left));
            const pxY = Math.min(rect.height, Math.max(0, e.clientY - rect.top));
            const x = Math.min(99, Math.max(1, Number(((pxX / rect.width) * 100).toFixed(2))));
            const y = Math.min(99, Math.max(1, Number(((pxY / rect.height) * 100).toFixed(2))));
            if (magnifierEnabled) {
              setMagnifierPos({ pxX, pxY, w: rect.width, h: rect.height });
            }
            if (!draggingPin || !canManage) return;
            setDraggingPin({ id: draggingPin.id, x: Math.min(98, Math.max(2, x)), y: Math.min(98, Math.max(2, y)) });
          }}
          onPointerLeave={() => {
            if (magnifierEnabled) setMagnifierPos(null);
          }}
          onPointerUp={async () => {
            if (!draggingPin || !canManage) return;
            const dropped = draggingPin;
            setDraggingPin(null);
            setBusy(true);
            try {
              await api(`/qc/schema-parts/${dropped.id}`, {
                method: 'PATCH',
                body: JSON.stringify({ coordX: dropped.x, coordY: dropped.y }),
              });
              onNotice?.('✓ Pin konumu güncellendi.');
              qc.invalidateQueries({ queryKey: ['qc-product-schema', productId] });
            } catch (err) {
              onError?.((err as Error).message);
            } finally {
              setBusy(false);
            }
          }}
          onClick={async (e) => {
            if (!canManage) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const x = Number((((e.clientX - rect.left) / rect.width) * 100).toFixed(2));
            const y = Number((((e.clientY - rect.top) / rect.height) * 100).toFixed(2));
            if (movingPinId) {
              setBusy(true);
              try {
                await api(`/qc/schema-parts/${movingPinId}`, {
                  method: 'PATCH',
                  body: JSON.stringify({ coordX: x, coordY: y }),
                });
                setMovingPinId(null);
                onNotice?.('✓ Pin konumu güncellendi.');
                qc.invalidateQueries({ queryKey: ['qc-product-schema', productId] });
              } catch (err) {
                onError?.((err as Error).message);
              } finally {
                setBusy(false);
              }
              return;
            }
            if (!pendingTarget) {
              setPendingTarget({ x, y });
              setAddingPin(null);
              return;
            }
            setAddingPin({ x, y, targetX: pendingTarget.x, targetY: pendingTarget.y });
            setPendingTarget(null);
          }}
        >
          {imgError ? (
            <div style={{ padding: '24px 16px', textAlign: 'center', color: 'var(--danger)', fontSize: 13, lineHeight: 1.4 }}>
              ⚠️ Şema görseli yüklenemedi (<code>{resolvedImgUrl}</code>). Sunucu bağlantısını kontrol edin.
            </div>
          ) : (
            <img
              ref={imgRef}
              src={resolvedImgUrl}
              alt="Parça Şeması"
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
          {imgLoaded && !imgError && showPins && canManage && (
            <svg
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none', zIndex: 2 }}
            >
              {schema.parts.map((pt) => {
                if (pt.targetX == null || pt.targetY == null) return null;
                const px = draggingPin?.id === pt.id ? draggingPin.x : Number(pt.coordX);
                const py = draggingPin?.id === pt.id ? draggingPin.y : Number(pt.coordY);
                const tx = Number(pt.targetX);
                const ty = Number(pt.targetY);
                const isSel = selectedIds.includes(pt.id);
                return (
                  <g key={`line-${pt.id}`}>
                    <line
                      x1={tx}
                      y1={ty}
                      x2={px}
                      y2={py}
                      stroke={isSel ? '#dc2626' : '#334155'}
                      strokeWidth="0.6"
                      strokeDasharray="1.5,1.2"
                    />
                    <circle cx={tx} cy={ty} r="1.0" fill={isSel ? '#dc2626' : '#ea580c'} stroke="#fff" strokeWidth="0.3" />
                  </g>
                );
              })}
              {pendingTarget && (
                <circle cx={pendingTarget.x} cy={pendingTarget.y} r="1.3" fill="#ea580c" stroke="#fff" strokeWidth="0.35" />
              )}
              {addingPin && addingPin.targetX != null && addingPin.targetY != null && (
                <g>
                  <line
                    x1={addingPin.targetX}
                    y1={addingPin.targetY}
                    x2={addingPin.x}
                    y2={addingPin.y}
                    stroke="#0284c7"
                    strokeWidth="0.65"
                    strokeDasharray="1.5,1.2"
                  />
                  <circle cx={addingPin.targetX} cy={addingPin.targetY} r="1.1" fill="#ea580c" stroke="#fff" strokeWidth="0.3" />
                  <circle cx={addingPin.x} cy={addingPin.y} r="1.5" fill="#0284c7" stroke="#fff" strokeWidth="0.35" />
                </g>
              )}
            </svg>
          )}
          {imgLoaded && !imgError && showPins && schema.parts.length > 0 && (() => {
            const n = schema.parts.length;
            const cols = n <= 4 ? 2 : n <= 9 ? 3 : n <= 12 ? 4 : 5;
            const rows = Math.ceil(n / cols);
            const sortedParts = [...schema.parts].sort((a, b) =>
              a.partCode.localeCompare(b.partCode, undefined, { numeric: true, sensitivity: 'base' }),
            );
            return (
              <div
                style={{
                  position: 'absolute',
                  top: '16%',
                  left: '2.5%',
                  right: '2.5%',
                  bottom: '2.5%',
                  display: 'grid',
                  gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`,
                  gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))`,
                  gap: 4,
                  pointerEvents: 'none',
                  zIndex: 5,
                }}
              >
                {sortedParts.map((pt) => {
                  const isSel = selectedIds.includes(pt.id);
                  const partStatus = partStatusMap[pt.id] ?? null;
                  const toggleCellStatus = (nextStatus: 'SCRATCH' | 'DAMAGED' | 'MISSING') => {
                    const nextMap = { ...partStatusMap };
                    if (partStatus === nextStatus) {
                      delete nextMap[pt.id];
                      if (isSel) togglePart(pt.id);
                    } else {
                      nextMap[pt.id] = nextStatus;
                      if (!isSel) togglePart(pt.id);
                    }
                    setPartStatusMap(nextMap);
                    onPartStatusesChange?.(nextMap);
                  };
                  return (
                    <div
                      key={pt.id}
                      style={{
                        minWidth: 0,
                        minHeight: 0,
                        display: 'flex',
                        alignItems: 'flex-start',
                        justifyContent: 'center',
                        paddingTop: 2,
                      }}
                    >
                      <div
                        title={`${pt.partCode} — ${pt.partName}`}
                        onClick={(ev) => ev.stopPropagation()}
                        style={{
                          pointerEvents: 'auto',
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                          gap: 2,
                          padding: '2px 4px',
                          borderRadius: 6,
                          border: `1.5px solid ${partStatus === 'DAMAGED' ? '#dc2626' : partStatus === 'SCRATCH' ? '#d97706' : partStatus === 'MISSING' ? '#475569' : '#cbd5e1'}`,
                          background: 'rgba(255, 255, 255, 0.94)',
                          boxShadow: '0 2px 6px rgba(0,0,0,0.28)',
                        }}
                      >
                        <span style={{ fontSize: 9.5, fontWeight: 800, color: '#0f172a', lineHeight: 1 }}>#{pt.partCode}</span>
                        <div style={{ display: 'flex', gap: 2 }}>
                          <button
                            type="button"
                            onClick={() => toggleCellStatus('SCRATCH')}
                            style={{
                              padding: '1px 4px',
                              fontSize: 8.5,
                              fontWeight: 700,
                              lineHeight: 1.2,
                              whiteSpace: 'nowrap',
                              borderRadius: 3,
                              border: '1px solid #d97706',
                              background: partStatus === 'SCRATCH' ? '#d97706' : '#fff',
                              color: partStatus === 'SCRATCH' ? '#fff' : '#d97706',
                              cursor: 'pointer',
                            }}
                          >
                            Çizik
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleCellStatus('DAMAGED')}
                            style={{
                              padding: '1px 4px',
                              fontSize: 8.5,
                              fontWeight: 700,
                              lineHeight: 1.2,
                              whiteSpace: 'nowrap',
                              borderRadius: 3,
                              border: '1px solid #dc2626',
                              background: partStatus === 'DAMAGED' ? '#dc2626' : '#fff',
                              color: partStatus === 'DAMAGED' ? '#fff' : '#dc2626',
                              cursor: 'pointer',
                            }}
                          >
                            Kırık
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleCellStatus('MISSING')}
                            style={{
                              padding: '1px 4px',
                              fontSize: 8.5,
                              fontWeight: 700,
                              lineHeight: 1.2,
                              whiteSpace: 'nowrap',
                              borderRadius: 3,
                              border: '1px solid #475569',
                              background: partStatus === 'MISSING' ? '#475569' : '#fff',
                              color: partStatus === 'MISSING' ? '#fff' : '#475569',
                              cursor: 'pointer',
                            }}
                          >
                            Yok
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            );
          })()}
          {magnifierEnabled && magnifierPos && (() => {
            const lensSize = 240;
            const zoom = 4;
            const left = Math.min(Math.max(8, magnifierPos.pxX - lensSize / 2), Math.max(8, magnifierPos.w - lensSize - 8));
            const top = magnifierPos.pxY > lensSize + 24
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
                  border: '3px solid #0284c7',
                  boxShadow: '0 10px 28px rgba(15, 23, 42, 0.42)',
                  backgroundImage: `url("${resolvedImgUrl}")`,
                  backgroundRepeat: 'no-repeat',
                  backgroundSize: `${magnifierPos.w * zoom}px ${magnifierPos.h * zoom}px`,
                  backgroundPosition: `${bgX}px ${bgY}px`,
                  backgroundColor: '#fff',
                  pointerEvents: 'none',
                  zIndex: 20,
                }}
              >
                <div
                  style={{
                    position: 'absolute',
                    left: '50%',
                    top: '50%',
                    width: 10,
                    height: 10,
                    transform: 'translate(-50%, -50%)',
                    borderRadius: '50%',
                    border: '1.5px solid rgba(2, 132, 199, 0.85)',
                    background: 'rgba(255, 255, 255, 0.35)',
                  }}
                />
              </div>
            );
          })()}
          </div>
        </div>

        <div>
          {Object.keys(partStatusMap).length > 0 && (
            <div
              style={{
                marginBottom: 10,
                padding: '8px 10px',
                borderRadius: 6,
                background: '#fff',
                border: '1px solid var(--border)',
                display: 'flex',
                gap: 6,
                flexWrap: 'wrap',
                alignItems: 'center',
              }}
            >
              <span style={{ fontSize: 12, fontWeight: 700, color: '#0f172a' }}>İşaretli Parçalar:</span>
              {Object.entries(partStatusMap).map(([partId, st]) => {
                const pt = schema.parts.find((p) => p.id === partId);
                if (!pt) return null;
                const labelTr = st === 'SCRATCH' ? 'Çizik' : st === 'DAMAGED' ? 'Kırık' : 'Yok';
                const color = st === 'DAMAGED' ? '#dc2626' : st === 'SCRATCH' ? '#d97706' : '#475569';
                const bg = st === 'DAMAGED' ? '#fef2f2' : st === 'SCRATCH' ? '#fffbeb' : '#f1f5f9';
                return (
                  <span
                    key={partId}
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      padding: '2px 8px',
                      borderRadius: 6,
                      fontSize: 11.5,
                      fontWeight: 600,
                      border: `1px solid ${color}`,
                      background: bg,
                      color,
                    }}
                  >
                    #{pt.partCode} {pt.partName}: {labelTr}
                    <button
                      type="button"
                      onClick={() => {
                        const nextMap = { ...partStatusMap };
                        delete nextMap[partId];
                        setPartStatusMap(nextMap);
                        setSelectedIds((prev) => prev.filter((id) => id !== partId));
                        onPartStatusesChange?.(nextMap);
                      }}
                      style={{
                        border: 'none',
                        background: 'transparent',
                        color,
                        cursor: 'pointer',
                        padding: 0,
                        marginLeft: 2,
                        fontWeight: 800,
                        fontSize: 13,
                        lineHeight: 1,
                      }}
                      title="İşareti kaldır"
                    >
                      ×
                    </button>
                  </span>
                );
              })}
            </div>
          )}
          {pendingTarget && canManage && (
            <div style={{ marginBottom: 8, padding: '6px 10px', borderRadius: 6, background: '#fff7ed', border: '1px solid #fdba74', fontSize: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span>📍 1. nokta (parça üzeri) işaretlendi. Şimdi numaranın duracağı yere tıklayın.</span>
              <button type="button" className="sm" onClick={() => setPendingTarget(null)}>İptal</button>
            </div>
          )}
          {addingPin && canManage && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                if (!pinCode.trim() || !pinName.trim()) return;
                setBusy(true);
                try {
                  await api(`/qc/schemas/${schema.id}/parts`, {
                    method: 'POST',
                    body: JSON.stringify({
                      partCode: pinCode.trim(),
                      partName: pinName.trim(),
                      coordX: addingPin.x,
                      coordY: addingPin.y,
                      targetX: addingPin.targetX ?? null,
                      targetY: addingPin.targetY ?? null,
                    }),
                  });
                  setAddingPin(null);
                  setPinCode('');
                  setPinName('');
                  qc.invalidateQueries({ queryKey: ['qc-product-schema', productId] });
                } catch (err) {
                  onError?.((err as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
              style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10, padding: 8, background: '#fff', borderRadius: 6, border: '1px solid #0284c7' }}
            >
              <input placeholder="Kod (A1)" value={pinCode} onChange={(e) => setPinCode(e.target.value)} style={{ width: 70 }} />
              <input placeholder="Parça Adı (Su Haznesi)" value={pinName} onChange={(e) => setPinName(e.target.value)} style={{ flex: 1, minWidth: 140 }} />
              <button type="submit" className="sm primary" disabled={busy}>Pin Ekle</button>
              <button type="button" className="sm" onClick={() => setAddingPin(null)}>İptal</button>
            </form>
          )}

          {unitId && selectedIds.length > 0 && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <button
                type="button"
                className="sm"
                style={{ background: '#fef3c7', borderColor: '#f59e0b', color: '#92400e', fontWeight: 600 }}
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
                        ? '✓ Eksik parça kaydedildi — Sarf stoğunda mevcut! Tamir için kullanılabilir.'
                        : '✓ Eksik parça kaydedildi (WAITING_FOR_PART). Parça kurtarıldığında otomatik eşleşecektir.',
                    );
                    setSelectedIds([]);
                  } catch (err) {
                    onError?.((err as Error).message);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                🔧 Eksik Parça Bildir (D3/E3)
              </button>
              <button
                type="button"
                className="sm primary"
                style={{ background: '#16a34a', borderColor: '#16a34a' }}
                disabled={busy || unitGrade !== 'E4'}
                title={unitGrade !== 'E4' ? 'Yalnızca E4 (Hurda) kalite derecesine sahip ürünler parçalarına ayrılabilir' : 'Seçili parçaları sarf stoğuna kurtar'}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const res = await api<{ salvagedCount: number; matchedDeficiencies: { id: string }[] }>('/qc/salvage', {
                      method: 'POST',
                      body: JSON.stringify({ unitId, schemaPartIds: selectedIds, grade: unitGrade }),
                    });
                    const matchTxt =
                      res.matchedDeficiencies.length > 0
                        ? ` 🔔 ${res.matchedDeficiencies.length} adet parça bekleyen ürünle otomatik eşleşti!`
                        : '';
                    onNotice?.(`♻️ ${res.salvagedCount} adet parça sarf stoğuna eklendi.${matchTxt}`);
                    setSelectedIds([]);
                    qc.invalidateQueries({ queryKey: ['qc-product-schema', productId] });
                  } catch (err) {
                    onError?.((err as Error).message);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                ♻️ E4 Parça Kurtar ({selectedIds.length})
              </button>
            </div>
          )}

          {canManage && selectedIds.length === 1 && (compatGroupsQ.data ?? []).length > 0 && (
            <div style={{ display: 'flex', gap: 6, marginTop: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              <select value={linkGroupId} onChange={(e) => setLinkGroupId(e.target.value)} style={{ minWidth: 180 }}>
                <option value="">Ortak parça grubuna bağla…</option>
                {(compatGroupsQ.data ?? []).map((g) => (
                  <option key={g.id} value={g.id}>{g.groupName}</option>
                ))}
              </select>
              <button
                type="button"
                className="sm"
                disabled={busy || !linkGroupId}
                onClick={async () => {
                  setBusy(true);
                  try {
                    await api(`/qc/compatibility-groups/${linkGroupId}/link-part`, {
                      method: 'POST',
                      body: JSON.stringify({ schemaPartId: selectedIds[0] }),
                    });
                    onNotice?.('✓ Parça ortak uyumluluk grubuna bağlandı.');
                    setLinkGroupId('');
                    qc.invalidateQueries({ queryKey: ['qc-compat-groups'] });
                  } catch (err) {
                    onError?.((err as Error).message);
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                🔗 Bağla
              </button>
              <button
                type="button"
                className={movingPinId === selectedIds[0] ? 'sm primary' : 'sm'}
                onClick={() => setMovingPinId(movingPinId === selectedIds[0] ? null : selectedIds[0])}
              >
                {movingPinId === selectedIds[0] ? 'Görsele Tıklayın…' : '📍 Konumu Taşı'}
              </button>
            </div>
          )}

          {canManage && selectedSinglePartId && (suggestionsQ.data ?? []).length > 0 && (
            <div style={{ marginTop: 8, padding: '8px 10px', borderRadius: 6, background: '#eff6ff', border: '1px solid #93c5fd', fontSize: 12 }}>
              <strong>🤖 Benzer / Uyumlu Parça Önerileri:</strong>
              <ul style={{ margin: '4px 0 0 16px', padding: 0 }}>
                {(suggestionsQ.data ?? []).map((s) => (
                  <li key={s.partId}>
                    {s.productName} — <strong>{s.partCode}</strong> ({s.partName}) · Benzerlik: %{Math.round(s.similarity * 100)}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>

      {confirmState && (
        <div className="modal-backdrop" onClick={() => closeConfirm(false)}>
          <div
            className="modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="qc-schema-confirm-title"
            style={{ maxWidth: 440 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-header">
              <h3 id="qc-schema-confirm-title" style={{ margin: 0, fontSize: 16 }}>
                {confirmState.title ?? (confirmState.danger ? 'İşlemi Onaylayın' : 'Onay Gerekiyor')}
              </h3>
              <button
                type="button"
                className="btn-icon"
                aria-label="Onay penceresini kapat"
                onClick={() => closeConfirm(false)}
              >
                ✕
              </button>
            </div>
            <div style={{ fontSize: 13.5, lineHeight: 1.5, color: 'var(--text)', whiteSpace: 'pre-line' }}>
              {confirmState.message}
            </div>
            <div className="modal-actions">
              <button type="button" onClick={() => closeConfirm(false)}>
                Vazgeç
              </button>
              <button
                type="button"
                autoFocus
                className={confirmState.danger ? 'danger' : 'primary'}
                onClick={() => closeConfirm(true)}
              >
                {confirmState.confirmLabel ?? 'Onayla'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
