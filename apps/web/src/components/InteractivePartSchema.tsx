import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';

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
  defaultImageUrl?: string | null;
  canManage?: boolean;
  onNotice?: (msg: string) => void;
  onError?: (msg: string) => void;
}

export function InteractivePartSchema({ productId, unitId, unitGrade, defaultImageUrl, canManage, onNotice, onError }: Props) {
  const qc = useQueryClient();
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
  const [showPins, setShowPins] = useState(false);
  const [showSimilarModal, setShowSimilarModal] = useState(false);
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
    if (!canManage) return null;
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
                if (!window.confirm('Bu parça şemasını ve bağlı pinlerini silmek istediğinize emin misiniz?')) return;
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

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(340px, 520px) 1fr', gap: 16, alignItems: 'stretch' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div
            style={{ position: 'relative', borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border)', background: '#fff', cursor: canManage ? 'crosshair' : 'default', userSelect: 'none' }}
          onPointerMove={(e) => {
            if (!draggingPin || !canManage) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const x = Math.min(98, Math.max(2, Number((((e.clientX - rect.left) / rect.width) * 100).toFixed(2))));
            const y = Math.min(98, Math.max(2, Number((((e.clientY - rect.top) / rect.height) * 100).toFixed(2))));
            setDraggingPin({ id: draggingPin.id, x, y });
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
          <img src={schema.baseImageUrl} alt="Parça Şeması" draggable={false} style={{ width: '100%', display: 'block', pointerEvents: 'none' }} />
          {showPins && (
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
          {showPins && schema.parts.map((pt) => {
            const isSel = selectedIds.includes(pt.id);
            const posX = draggingPin?.id === pt.id ? draggingPin.x : Number(pt.coordX);
            const posY = draggingPin?.id === pt.id ? draggingPin.y : Number(pt.coordY);
            return (
              <button
                key={pt.id}
                type="button"
                title={`${pt.partCode} — ${pt.partName}${canManage ? ' (Sürükleyerek taşıyabilirsiniz)' : ''}`}
                onPointerDown={(ev) => {
                  if (!canManage) return;
                  ev.stopPropagation();
                  setDraggingPin({ id: pt.id, x: Number(pt.coordX), y: Number(pt.coordY) });
                }}
                onClick={(ev) => {
                  ev.stopPropagation();
                  togglePart(pt.id);
                }}
                style={{
                  position: 'absolute',
                  left: `${posX}%`,
                  top: `${posY}%`,
                  transform: 'translate(-50%, -50%)',
                  width: 20,
                  height: 20,
                  padding: 0,
                  borderRadius: 999,
                  border: '1.5px solid #fff',
                  background: isSel ? '#dc2626' : 'rgba(234, 88, 12, 0.92)',
                  color: '#fff',
                  fontSize: 9.5,
                  fontWeight: 700,
                  lineHeight: '18px',
                  textAlign: 'center',
                  cursor: canManage ? 'grab' : 'pointer',
                  boxShadow: '0 1px 4px rgba(0,0,0,0.35)',
                }}
              >
                {pt.partCode}
              </button>
            );
          })}
          </div>

          {canManage && (
            <div style={{ padding: '10px 12px', borderRadius: 6, background: '#fff', border: '1px solid var(--border)' }}>
              <div style={{ fontWeight: 700, fontSize: 12.5, marginBottom: 8 }}>
                ✅ Bu Ürüne Özel KK Checkpointleri ({productCheckpointsQ.data?.length ?? 0})
              </div>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  if (!newProdCpTitle.trim()) return;
                  setBusy(true);
                  try {
                    await api('/qc/checkpoints', {
                      method: 'POST',
                      body: JSON.stringify({
                        title: newProdCpTitle.trim(),
                        productId,
                        status: schema.status === 'VERIFIED' ? 'ACTIVE' : 'DRAFT',
                      }),
                    });
                    setNewProdCpTitle('');
                    qc.invalidateQueries({ queryKey: ['qc-product-checkpoints', productId] });
                    qc.invalidateQueries({ queryKey: ['qc-checkpoints'] });
                  } catch (err) {
                    onError?.((err as Error).message);
                  } finally {
                    setBusy(false);
                  }
                }}
                style={{ display: 'flex', gap: 6, marginBottom: 8 }}
              >
                <input
                  placeholder="Yeni checkpoint ekle…"
                  value={newProdCpTitle}
                  onChange={(e) => setNewProdCpTitle(e.target.value)}
                  style={{ flex: 1 }}
                />
                <button type="submit" className="sm primary" disabled={busy || !newProdCpTitle.trim()}>
                  + Ekle
                </button>
              </form>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxHeight: 240, overflowY: 'auto', paddingRight: 4 }}>
                {(productCheckpointsQ.data ?? []).map((cp) => (
                  <div
                    key={cp.id}
                    style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '4px 8px', borderRadius: 4, background: 'var(--surface-subtle)', fontSize: 12 }}
                  >
                    <span>
                      {cp.title}{' '}
                      <span className={`badge ${cp.isActive ? 'ACTIVE' : 'DRAFT'}`} style={{ fontSize: 10 }}>
                        {cp.isActive ? 'Aktif' : 'Taslak'}
                      </span>
                    </span>
                    <div style={{ display: 'flex', gap: 4, flexShrink: 0 }}>
                      <button
                        type="button"
                        className="sm"
                        disabled={busy}
                        onClick={async () => {
                          const next = window.prompt('Checkpoint metni:', cp.title);
                          if (!next || !next.trim()) return;
                          setBusy(true);
                          try {
                            await api(`/qc/checkpoints/${cp.id}`, {
                              method: 'PATCH',
                              body: JSON.stringify({ title: next.trim() }),
                            });
                            qc.invalidateQueries({ queryKey: ['qc-product-checkpoints', productId] });
                            qc.invalidateQueries({ queryKey: ['qc-checkpoints'] });
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        Düzenle
                      </button>
                      <button
                        type="button"
                        className="sm danger"
                        disabled={busy}
                        onClick={async () => {
                          setBusy(true);
                          try {
                            await api(`/qc/checkpoints/${cp.id}`, { method: 'DELETE' });
                            qc.invalidateQueries({ queryKey: ['qc-product-checkpoints', productId] });
                            qc.invalidateQueries({ queryKey: ['qc-checkpoints'] });
                          } finally {
                            setBusy(false);
                          }
                        }}
                      >
                        ×
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <div style={{ marginTop: 10, padding: '8px 10px', borderRadius: 6, background: '#f8fafc', border: '1px solid #cbd5e1', fontSize: 11.5 }}>
                <div style={{ fontWeight: 700, marginBottom: 6 }}>
                  🌳 Karar Ağacı Akışı &amp; Derece Önizlemesi
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span><strong>1.</strong> Kutu içeriği tam mı?</span>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button type="button" className={previewBranch.q1 ? 'sm primary' : 'sm'} onClick={() => setPreviewBranch((p) => ({ ...p, q1: true }))}>Evet</button>
                      <button type="button" className={!previewBranch.q1 ? 'sm danger' : 'sm'} onClick={() => setPreviewBranch((p) => ({ ...p, q1: false }))}>Hayır</button>
                    </div>
                  </div>
                  {!previewBranch.q1 && (
                    <div style={{ paddingLeft: 10, color: '#991b1b', display: 'flex', flexDirection: 'column', gap: 3 }}>
                      <div>↳ Eksik parça nedir? (Şemadan seçilir)</div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span>↳ İşlevi engelliyor mu?</span>
                        <button type="button" className={previewBranch.q1Blk ? 'sm danger' : 'sm'} onClick={() => setPreviewBranch((p) => ({ ...p, q1Blk: true }))}>Evet → E3</button>
                        <button type="button" className={!previewBranch.q1Blk ? 'sm primary' : 'sm'} onClick={() => setPreviewBranch((p) => ({ ...p, q1Blk: false }))}>Hayır → D3</button>
                      </div>
                    </div>
                  )}

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span><strong>2.</strong> Kırık / çatlak / çizik var mı?</span>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button type="button" className={!previewBranch.q2 ? 'sm primary' : 'sm'} onClick={() => setPreviewBranch((p) => ({ ...p, q2: false }))}>Yok</button>
                      <button type="button" className={previewBranch.q2 ? 'sm danger' : 'sm'} onClick={() => setPreviewBranch((p) => ({ ...p, q2: true }))}>Var</button>
                    </div>
                  </div>
                  {previewBranch.q2 && (
                    <div style={{ paddingLeft: 10, color: '#991b1b', display: 'flex', flexDirection: 'column', gap: 3 }}>
                      <div>↳ Hangi parça hasarlı? (Şemadan seçilir)</div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span>↳ İşlevi engelliyor mu?</span>
                        <button type="button" className={previewBranch.q2Blk ? 'sm danger' : 'sm'} onClick={() => setPreviewBranch((p) => ({ ...p, q2Blk: true }))}>Evet → E2</button>
                        <button type="button" className={!previewBranch.q2Blk ? 'sm primary' : 'sm'} onClick={() => setPreviewBranch((p) => ({ ...p, q2Blk: false }))}>Hayır → D2</button>
                      </div>
                    </div>
                  )}

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span><strong>3.</strong> Elektrik alıyor ve açılıyor mu?</span>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button type="button" className={previewBranch.q3 ? 'sm primary' : 'sm'} onClick={() => setPreviewBranch((p) => ({ ...p, q3: true }))}>Evet</button>
                      <button type="button" className={!previewBranch.q3 ? 'sm danger' : 'sm'} onClick={() => setPreviewBranch((p) => ({ ...p, q3: false }))}>Hayır → E1</button>
                    </div>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <span><strong>4.</strong> Ana işlevini yerine getiriyor mu?</span>
                    <div style={{ display: 'flex', gap: 4 }}>
                      <button type="button" className={previewBranch.q4 ? 'sm primary' : 'sm'} onClick={() => setPreviewBranch((p) => ({ ...p, q4: true }))}>Evet</button>
                      <button type="button" className={!previewBranch.q4 ? 'sm danger' : 'sm'} onClick={() => setPreviewBranch((p) => ({ ...p, q4: false }))}>Hayır → E</button>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>

        <div>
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

          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 10, maxHeight: 640, overflowY: 'auto', paddingRight: 4 }}>
            {schema.parts.length === 0 ? (
              <div className="muted" style={{ fontSize: 12 }}>Henüz pin eklenmemiş. Görsel üzerine tıklayarak parça pini ekleyin.</div>
            ) : (
              schema.parts.map((pt) => {
                const isSel = selectedIds.includes(pt.id);
                const stockQty = pt.stocks.reduce((s, st) => s + st.quantityAvailable, 0);
                return (
                  <label
                    key={pt.id}
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 8,
                      padding: '6px 10px',
                      borderRadius: 6,
                      background: isSel ? '#fef2f2' : '#fff',
                      border: `1px solid ${isSel ? '#fca5a5' : 'var(--border)'}`,
                      cursor: 'pointer',
                      margin: 0,
                      fontSize: 12.5,
                    }}
                  >
                    <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <input type="checkbox" checked={isSel} onChange={() => togglePart(pt.id)} />
                      <strong>{pt.partCode}</strong> — {pt.partName}
                    </span>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <span className="badge neutral" style={{ fontSize: 11 }}>
                        Sarf Stok: {stockQty}
                        {(pt.compatibleStock ?? 0) > 0 ? ` (+${pt.compatibleStock} uyumlu)` : ''}
                      </span>
                      {canManage && (
                        <button
                          type="button"
                          className="sm danger"
                          style={{ padding: '1px 6px', fontSize: 11 }}
                          disabled={busy}
                          onClick={async (ev) => {
                            ev.preventDefault();
                            setBusy(true);
                            try {
                              await api(`/qc/schema-parts/${pt.id}`, { method: 'DELETE' });
                              qc.invalidateQueries({ queryKey: ['qc-product-schema', productId] });
                            } finally {
                              setBusy(false);
                            }
                          }}
                        >
                          ×
                        </button>
                      )}
                    </span>
                  </label>
                );
              })
            )}
          </div>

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
    </div>
  );
}
