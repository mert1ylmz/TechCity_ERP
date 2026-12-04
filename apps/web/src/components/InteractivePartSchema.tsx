import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { useUiFeedback } from '../context/UiFeedbackContext';
import { findDuplicateSchemaCells } from '../utils/schemaCellSimilarity';
import {
  CellInspectionStepper,
  DerivedCellFindings,
  PartIssueStatus,
  SchemaPartType,
} from './CellInspectionStepper';

interface SchemaPart {
  id: string;
  sequenceOrder?: number;
  partCode: string;
  partName: string;
  partType?: SchemaPartType;
  viewLabel?: string | null;
  consumableSubType?: string | null;
  allowMissing?: boolean;
  coordX: number | string;
  coordY: number | string;
  targetX?: number | string | null;
  targetY?: number | string | null;
  bboxYmin?: number | null;
  bboxXmin?: number | null;
  bboxYmax?: number | null;
  bboxXmax?: number | null;
  aiConfidence?: number | string | null;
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
  aiMetadata?: { duplicateCells?: Array<{ sequenceOrder: number; duplicateOfSequence: number }> } | null;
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
  onPartStatusesChange?: (statuses: Record<string, PartIssueStatus>) => void;
  onMissingPartIdsChange?: (missingIds: string[]) => void;
  onDerivedFindingsChange?: (findings: DerivedCellFindings) => void;
  onProgressChange?: (info: { completed: number; total: number; allDone: boolean }) => void;
}

export function InteractivePartSchema({
  productId,
  unitId,
  unitGrade,
  defaultImageUrl,
  canManage,
  onNotice,
  onError,
  onPartStatusesChange,
  onMissingPartIdsChange,
  onDerivedFindingsChange,
  onProgressChange,
}: Props) {
  const qc = useQueryClient();
  const { confirm, toast } = useUiFeedback();
  const [inlineError, setInlineError] = useState<string | null>(null);
  const [imgLoaded, setImgLoaded] = useState(false);
  const [imgError, setImgError] = useState(false);
  const [corsRestricted, setCorsRestricted] = useState(false);
  const inspectorImgRef = useRef<HTMLImageElement | null>(null);
  const onProgressChangeRef = useRef(onProgressChange);
  const onMissingPartIdsChangeRef = useRef(onMissingPartIdsChange);
  onProgressChangeRef.current = onProgressChange;
  onMissingPartIdsChangeRef.current = onMissingPartIdsChange;
  const notifySuccess = (msg: string) => {
    setInlineError(null);
    if (onNotice) onNotice(msg);
    else toast(msg, 'success');
  };
  const notifyError = (msg: string) => {
    const clean = msg || 'İşlem sırasında beklenmeyen bir hata oluştu.';
    setInlineError(clean);
    if (onError) onError(clean);
    else toast(clean, 'error');
  };
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [addingPin, setAddingPin] = useState<{ x: number; y: number; targetX?: number; targetY?: number } | null>(null);
  const [pendingTarget, setPendingTarget] = useState<{ x: number; y: number } | null>(null);
  const [pinCode, setPinCode] = useState('');
  const [pinName, setPinName] = useState('');
  const [editingCellId, setEditingCellId] = useState<string | null>(null);
  const [cellForm, setCellForm] = useState<{
    partName: string;
    partType: SchemaPartType;
    viewLabel: string;
    targetX: number | null;
    targetY: number | null;
    bboxYmin: number;
    bboxXmin: number;
    bboxYmax: number;
    bboxXmax: number;
  } | null>(null);
  const [pickingTarget, setPickingTarget] = useState(false);
  const editFormRef = useRef<HTMLFormElement | null>(null);
  const [schemaImgEl, setSchemaImgEl] = useState<HTMLImageElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [generatingAi, setGeneratingAi] = useState(false);
  const [linkGroupId, setLinkGroupId] = useState('');
  const [movingPinId, setMovingPinId] = useState<string | null>(null);
  const [draggingPin, setDraggingPin] = useState<{ id: string; x: number; y: number } | null>(null);
  const [showPins, setShowPins] = useState(false);
  const [partStatusMap, setPartStatusMap] = useState<Record<string, PartIssueStatus>>({});
  const [magnifierEnabled, setMagnifierEnabled] = useState(false);
  const [magnifierPos, setMagnifierPos] = useState<{ pxX: number; pxY: number; w: number; h: number } | null>(null);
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

  // Aynı fotoğrafın birden fazla hücrede kullanılması: tarayıcıda piksel karşılaştırması + AI işaretleri
  const duplicateCellWarnings = useMemo(() => {
    if (!schema || !canManage) return [] as string[];
    const msgs = new Set<string>();
    if (schemaImgEl) {
      for (const pair of findDuplicateSchemaCells(schemaImgEl, schema.parts)) {
        msgs.add(`#${pair.a.partCode} ve #${pair.b.partCode}`);
      }
    }
    for (const d of schema.aiMetadata?.duplicateCells ?? []) {
      const a = schema.parts.find((pt) => pt.sequenceOrder === d.duplicateOfSequence);
      const b = schema.parts.find((pt) => pt.sequenceOrder === d.sequenceOrder);
      if (a && b) msgs.add(`#${a.partCode} ve #${b.partCode}`);
    }
    return [...msgs];
  }, [schema, schemaImgEl, canManage]);
  const resolvedImgUrl = schema?.baseImageUrl || '';
  const isInspectorMode = Boolean(unitId) && !canManage;

  useEffect(() => {
    setImgLoaded(false);
    setImgError(false);
    setCorsRestricted(false);
    const el = inspectorImgRef.current;
    if (el && el.complete && el.naturalWidth > 0) {
      setImgLoaded(true);
    }
  }, [resolvedImgUrl]);

  useEffect(() => {
    if (schemaQ.isLoading) return;
    if (!schema || !schema.parts || schema.parts.length === 0) {
      onProgressChangeRef.current?.({ completed: 0, total: 0, allDone: true });
      onMissingPartIdsChangeRef.current?.([]);
    }
  }, [schemaQ.isLoading, schema]);

  const handleGenerateAi = async (forceNewVersion = false) => {
    setInlineError(null);
    setGeneratingAi(true);
    try {
      const res = await api<ProductSchemaData | null>('/qc/schemas/generate-ai', {
        method: 'POST',
        body: JSON.stringify({ productId, forceNewVersion }),
      });
      if (res) {
        notifySuccess(forceNewVersion ? '✓ Şema yeniden oluşturuldu (Taslak).' : '✓ AI parça şeması oluşturuldu (Taslak). Beğenirseniz kaydedip onaylayabilirsiniz.');
        qc.invalidateQueries({ queryKey: ['qc-product-schema', productId] });
      } else {
        notifySuccess('ℹ️ Bu ürün modüler değil olarak işaretlendi (şema gerekmiyor).');
      }
    } catch (err) {
      notifyError((err as Error).message);
    } finally {
      setGeneratingAi(false);
    }
  };

  const handleUploadSchemaFile = (file: File | undefined | null) => {
    if (!file) return;
    setInlineError(null);
    setGeneratingAi(true);
    const reader = new FileReader();
    reader.onerror = () => {
      setGeneratingAi(false);
      notifyError('Dosya okunamadı. Lütfen geçerli bir görsel seçin.');
    };
    reader.onload = async () => {
      try {
        const dataUrl = String(reader.result || '');
        if (!dataUrl) {
          throw new Error('Seçilen görsel verisi okunamadı.');
        }
        await api('/qc/schemas/upload', {
          method: 'POST',
          body: JSON.stringify({
            productId,
            imageBase64: dataUrl,
            mimeType: file.type || 'image/png',
          }),
        });
        notifySuccess('✓ Şema görseli yüklendi, parçalar tanındı ve KK Checkpoint + Sarf Malzeme listesine kaydedildi.');
        qc.invalidateQueries({ queryKey: ['qc-product-schema', productId] });
        qc.invalidateQueries({ queryKey: ['qc-product-checkpoints', productId] });
        qc.invalidateQueries({ queryKey: ['qc-checkpoints'] });
        qc.invalidateQueries({ queryKey: ['qc-spare-parts'] });
      } catch (err) {
        notifyError((err as Error).message);
      } finally {
        setGeneratingAi(false);
      }
    };
    reader.readAsDataURL(file);
  };

  const openCellEditor = (pt: SchemaPart) => {
    const pType = pt.partType ?? 'SPARE_PART';
    setEditingCellId(pt.id);
    setSelectedIds([pt.id]);
    setPickingTarget(false);
    setCellForm({
      partName: pt.partName,
      partType: pType,
      viewLabel: pt.viewLabel ?? '',
      targetX: pt.targetX != null ? Number(pt.targetX) : null,
      targetY: pt.targetY != null ? Number(pt.targetY) : null,
      bboxYmin: pt.bboxYmin ?? 0,
      bboxXmin: pt.bboxXmin ?? 0,
      bboxYmax: pt.bboxYmax ?? 1000,
      bboxXmax: pt.bboxXmax ?? 1000,
    });
  };

  // Aynı açı hücresine ikinci bir kontrol yüzeyi ekler (Örn: Sol Görünüm → Sol Yan Panel + Sol Tekerlek)
  const addSurfaceToCell = async (source: SchemaPart) => {
    if (!schema) return;
    const baseCode = source.partCode.replace(/[A-Z]$/, '');
    const used = new Set(schema.parts.map((pt) => pt.partCode));
    let nextCode = '';
    for (let i = 0; i < 26 && !nextCode; i++) {
      const candidate = `${baseCode}${String.fromCharCode(65 + i)}`;
      if (!used.has(candidate)) nextCode = candidate;
    }
    if (!nextCode) return;
    setBusy(true);
    try {
      if (!/[A-Z]$/.test(source.partCode)) {
        // İlk satır da harf alsın ki aynı hücredeki yüzeyler 9A, 9B diye okunsun
        const firstCode = `${baseCode}A`;
        if (!used.has(firstCode)) {
          await api(`/qc/schema-parts/${source.id}`, { method: 'PATCH', body: JSON.stringify({ partCode: firstCode }) });
          used.add(firstCode);
          if (nextCode === firstCode) nextCode = `${baseCode}B`;
        }
      }
      const created = await api<SchemaPart>(`/qc/schemas/${schema.id}/parts`, {
        method: 'POST',
        body: JSON.stringify({
          partCode: nextCode,
          partName: 'Yeni Kontrol Yüzeyi',
          partType: 'CHASSIS_ANGLE',
          viewLabel: source.viewLabel ?? null,
          sequenceOrder: source.sequenceOrder ?? 0,
          coordX: Number(source.coordX),
          coordY: Number(source.coordY),
          targetX: Number(source.coordX),
          targetY: Number(source.coordY),
          bboxYmin: source.bboxYmin ?? null,
          bboxXmin: source.bboxXmin ?? null,
          bboxYmax: source.bboxYmax ?? null,
          bboxXmax: source.bboxXmax ?? null,
        }),
      });
      await qc.invalidateQueries({ queryKey: ['qc-product-schema', productId] });
      openCellEditor({ ...created, stocks: [] });
      setPickingTarget(true);
      notifySuccess(`✓ #${nextCode} eklendi. Adını yazın ve görsel üzerinde kontrol noktasına tıklayın.`);
    } catch (err) {
      notifyError((err as Error).message);
    } finally {
      setBusy(false);
    }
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

  if (schemaQ.isError) {
    return (
      <div
        role="alert"
        style={{
          marginBottom: 14,
          padding: '10px 14px',
          borderRadius: 8,
          border: '1px solid #fca5a5',
          background: '#fef2f2',
          color: '#991b1b',
          fontSize: 13,
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 10,
          flexWrap: 'wrap',
        }}
      >
        <span>⚠️ Parça şeması yüklenemedi: {(schemaQ.error as Error)?.message || 'Bilinmeyen hata'}</span>
        <button type="button" className="sm" onClick={() => schemaQ.refetch()}>
          Tekrar Dene
        </button>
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
          flexDirection: 'column',
          gap: 10,
        }}
      >
        <div
          style={{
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
            <label
              className="sm"
              style={{
                cursor: generatingAi ? 'wait' : 'pointer',
                opacity: generatingAi ? 0.65 : 1,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                margin: 0,
                padding: '5px 10px',
                border: '1px solid var(--border)',
                borderRadius: 6,
                background: '#fff',
              }}
            >
              {generatingAi ? '⏳ Gemini analiz ediyor (1-3 dk)…' : '📤 Şema Görseli Yükle'}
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
        {inlineError && (
          <div
            role="alert"
            style={{
              padding: '8px 10px',
              borderRadius: 6,
              border: '1px solid #fca5a5',
              background: '#fef2f2',
              color: '#991b1b',
              fontSize: 12.5,
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <span>⚠️ {inlineError}</span>
            <button type="button" className="sm" onClick={() => setInlineError(null)}>Kapat</button>
          </div>
        )}
      </div>
    );
  }

  if (isInspectorMode && schema.parts.length > 0) {
    return (
      <div style={{ marginBottom: 14 }}>
        {inlineError && (
          <div
            role="alert"
            style={{
              marginBottom: 10,
              padding: '8px 10px',
              borderRadius: 6,
              border: '1px solid #fca5a5',
              background: '#fef2f2',
              color: '#991b1b',
              fontSize: 12.5,
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 8,
            }}
          >
            <span>⚠️ {inlineError}</span>
            <button type="button" className="sm" onClick={() => setInlineError(null)}>Kapat</button>
          </div>
        )}
        <img
          ref={inspectorImgRef}
          src={resolvedImgUrl}
          alt=""
          aria-hidden="true"
          crossOrigin={corsRestricted ? undefined : 'anonymous'}
          style={{ position: 'absolute', width: 1, height: 1, opacity: 0, pointerEvents: 'none' }}
          onLoad={() => {
            setImgError(false);
            setImgLoaded(true);
          }}
          onError={() => {
            if (!corsRestricted) {
              setCorsRestricted(true);
              setImgLoaded(false);
            } else {
              setImgError(true);
              setImgLoaded(false);
            }
          }}
        />
        <CellInspectionStepper
          parts={schema.parts}
          imgElement={inspectorImgRef.current}
          imgLoaded={imgLoaded}
          imgError={imgError}
          corsRestricted={corsRestricted}
          resolvedImgUrl={resolvedImgUrl}
          unitId={unitId}
          unitGrade={unitGrade}
          busy={busy}
          onPartStatusesChange={onPartStatusesChange}
          onMissingPartIdsChange={onMissingPartIdsChange}
          onDerivedFindingsChange={onDerivedFindingsChange}
          onProgressChange={onProgressChange}
          onReportDeficiency={async (missingPartId) => {
            if (!unitId) return;
            setBusy(true);
            try {
              const res = await api<{ availableInStock: boolean }>('/qc/deficiencies', {
                method: 'POST',
                body: JSON.stringify({ unitId, productId, missingSchemaPartId: missingPartId }),
              });
              notifySuccess(
                res.availableInStock
                  ? '✓ Eksik parça kaydedildi — Sarf stoğunda mevcut! Tamir için kullanılabilir.'
                  : '✓ Eksik parça kaydedildi (WAITING_FOR_PART). Parça kurtarıldığında otomatik eşleşecektir.',
              );
            } catch (err) {
              notifyError((err as Error).message);
            } finally {
              setBusy(false);
            }
          }}
        />
      </div>
    );
  }

  return (
    <div style={{ marginBottom: 14, padding: '12px 14px', borderRadius: 8, border: '1px solid var(--border)', background: 'var(--surface-subtle)' }}>
      {inlineError && (
        <div
          role="alert"
          style={{
            marginBottom: 10,
            padding: '8px 10px',
            borderRadius: 6,
            border: '1px solid #fca5a5',
            background: '#fef2f2',
            color: '#991b1b',
            fontSize: 12.5,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <span>⚠️ {inlineError}</span>
          <button type="button" className="sm" onClick={() => setInlineError(null)}>Kapat</button>
        </div>
      )}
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
            <label
              className="sm"
              style={{
                cursor: busy || generatingAi ? 'wait' : 'pointer',
                opacity: busy || generatingAi ? 0.65 : 1,
                display: 'inline-flex',
                alignItems: 'center',
                gap: 4,
                margin: 0,
                padding: '4px 9px',
                border: '1px solid var(--border)',
                borderRadius: 6,
                background: '#fff',
                fontSize: 12,
              }}
            >
              {generatingAi ? '⏳ Analiz ediliyor (1-3 dk)…' : '📤 Şema Yükle'}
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
                    notifySuccess('✓ Şema ve taslak checkpointler onaylandı.');
                    qc.invalidateQueries({ queryKey: ['qc-product-schema', productId] });
                    qc.invalidateQueries({ queryKey: ['qc-product-checkpoints', productId] });
                    qc.invalidateQueries({ queryKey: ['qc-checkpoints'] });
                  } catch (err) {
                    notifyError((err as Error).message);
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
                  notifySuccess('✓ Şema silindi.');
                  qc.invalidateQueries({ queryKey: ['qc-product-schema', productId] });
                } catch (err) {
                  notifyError((err as Error).message);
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
                    notifySuccess(`✓ ${res.copiedCount} adet checkpoint ${res.targetProductCount} benzer ürüne kopyalandı.`);
                    setShowSimilarModal(false);
                    setSelectedSimilarIds([]);
                  } catch (err) {
                    notifyError((err as Error).message);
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

      {canManage && duplicateCellWarnings.length > 0 && (
        <div className="error" role="alert" style={{ marginBottom: 12, fontSize: 13 }}>
          ⚠️ Şemada aynı görseli kullanan hücreler var: <strong>{duplicateCellWarnings.join(', ')}</strong>. Bu hücrelerde personel farklı
          yüzeyleri göremez (Örn: sağ ve sol görünüm aynı fotoğraf). Şema görselini her açı için farklı fotoğrafla yeniden hazırlayıp yükleyin.
        </div>
      )}

      <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 16, alignItems: 'stretch' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12, maxWidth: canManage ? 980 : '100%', width: '100%' }}>
          <div
            style={{ position: 'relative', borderRadius: 8, overflow: 'hidden', border: '1px solid var(--border)', background: '#fff', cursor: magnifierEnabled ? 'zoom-in' : canManage ? 'crosshair' : 'default', userSelect: 'none' }}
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
              notifySuccess('✓ Pin konumu güncellendi.');
              qc.invalidateQueries({ queryKey: ['qc-product-schema', productId] });
            } catch (err) {
              notifyError((err as Error).message);
            } finally {
              setBusy(false);
            }
          }}
          onClick={async (e) => {
            if (!canManage) return;
            const rect = e.currentTarget.getBoundingClientRect();
            const x = Number((((e.clientX - rect.left) / rect.width) * 100).toFixed(2));
            const y = Number((((e.clientY - rect.top) / rect.height) * 100).toFixed(2));
            if (pickingTarget && cellForm) {
              setCellForm({ ...cellForm, targetX: x, targetY: y });
              setPickingTarget(false);
              return;
            }
            if (movingPinId) {
              setBusy(true);
              try {
                await api(`/qc/schema-parts/${movingPinId}`, {
                  method: 'PATCH',
                  body: JSON.stringify({ coordX: x, coordY: y }),
                });
                setMovingPinId(null);
                notifySuccess('✓ Pin konumu güncellendi.');
                qc.invalidateQueries({ queryKey: ['qc-product-schema', productId] });
              } catch (err) {
                notifyError((err as Error).message);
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
          <img
            src={schema.baseImageUrl}
            alt="Parça Şeması"
            draggable={false}
            onLoad={(e) => setSchemaImgEl(e.currentTarget)}
            style={{ width: '100%', display: 'block', pointerEvents: 'none' }}
          />
          {canManage && schema.parts.some((pt) => pt.bboxYmin != null && pt.bboxXmin != null && pt.bboxYmax != null && pt.bboxXmax != null) && (
            <div style={{ position: 'absolute', inset: 0, pointerEvents: 'none', zIndex: 3 }}>
              {/* Dış kasa açılarında kontrol edilecek yüzey noktaları (aynı hücreyi paylaşan satırları ayrı seçebilmek için) */}
              {schema.parts.map((pt) => {
                if (pt.partType !== 'CHASSIS_ANGLE' || pt.targetX == null || pt.targetY == null) return null;
                const isEditing = editingCellId === pt.id;
                const tx = isEditing && cellForm?.targetX != null ? cellForm.targetX : Number(pt.targetX);
                const ty = isEditing && cellForm?.targetY != null ? cellForm.targetY : Number(pt.targetY);
                return (
                  <button
                    key={`target-${pt.id}`}
                    type="button"
                    title={`#${pt.partCode} ${pt.partName}${pt.viewLabel ? ` (${pt.viewLabel})` : ''}`}
                    aria-label={`#${pt.partCode} ${pt.partName} kontrol noktası`}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      openCellEditor(pt);
                    }}
                    style={{
                      position: 'absolute',
                      left: `${tx}%`,
                      top: `${ty}%`,
                      width: 16,
                      height: 16,
                      margin: '-8px 0 0 -8px',
                      borderRadius: '50%',
                      border: '2px solid #fff',
                      background: isEditing ? '#dc2626' : '#e5484d',
                      boxShadow: '0 1px 4px rgba(0,0,0,0.45)',
                      padding: 0,
                      zIndex: 4,
                      pointerEvents: pickingTarget ? 'none' : 'auto',
                      cursor: 'pointer',
                    }}
                  />
                );
              })}
              {schema.parts.map((pt) => {
                if (pt.bboxYmin == null || pt.bboxXmin == null || pt.bboxYmax == null || pt.bboxXmax == null) return null;
                const isEditing = editingCellId === pt.id;
                const pType = pt.partType ?? 'SPARE_PART';
                const strokeColor =
                  pType === 'CHASSIS_ANGLE' ? '#1d4ed8' : pType === 'ACCESSORY_CONSUMABLE' ? '#d97706' : '#15803d';
                return (
                  <button
                    key={`bbox-${pt.id}`}
                    type="button"
                    title={`#${pt.partCode} ${pt.partName} (${pType})`}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      openCellEditor(pt);
                    }}
                    style={{
                      position: 'absolute',
                      top: `${pt.bboxYmin / 10}%`,
                      left: `${pt.bboxXmin / 10}%`,
                      width: `${Math.max(2, (pt.bboxXmax - pt.bboxXmin) / 10)}%`,
                      height: `${Math.max(2, (pt.bboxYmax - pt.bboxYmin) / 10)}%`,
                      border: `${isEditing ? '2.5px' : '1.5px'} dashed ${strokeColor}`,
                      background: isEditing ? 'rgba(29, 78, 216, 0.14)' : 'rgba(255, 255, 255, 0.06)',
                      borderRadius: 4,
                      pointerEvents: pickingTarget ? 'none' : 'auto',
                      cursor: 'pointer',
                      padding: 0,
                      display: 'flex',
                      alignItems: 'flex-start',
                      justifyContent: 'flex-start',
                    }}
                  >
                    <span
                      style={{
                        background: strokeColor,
                        color: '#fff',
                        fontSize: 10,
                        fontWeight: 700,
                        padding: '1px 5px',
                        borderRadius: '3px 0 4px 0',
                        lineHeight: 1.3,
                      }}
                    >
                      #{pt.partCode}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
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
          {(showPins || !canManage) && schema.parts.length > 0 && (() => {
            const n = schema.parts.length;
            const cols = n <= 4 ? 2 : n <= 9 ? 3 : n <= 12 ? 4 : 5;
            const rows = Math.ceil(n / cols);
            const sortedParts = [...schema.parts].sort((a, b) => (Number(a.partCode) || 0) - (Number(b.partCode) || 0));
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
                  backgroundImage: `url(${schema.baseImageUrl})`,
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
          {canManage && editingCellId && cellForm && (
            <form
              ref={editFormRef}
              onSubmit={async (e) => {
                e.preventDefault();
                setBusy(true);
                try {
                  const isChassis = cellForm.partType === 'CHASSIS_ANGLE';
                  await api(`/qc/schema-parts/${editingCellId}`, {
                    method: 'PATCH',
                    body: JSON.stringify({
                      partName: cellForm.partName,
                      partType: cellForm.partType,
                      viewLabel: isChassis ? cellForm.viewLabel.trim() || null : null,
                      ...(isChassis ? { targetX: cellForm.targetX, targetY: cellForm.targetY } : {}),
                      bboxYmin: cellForm.bboxYmin,
                      bboxXmin: cellForm.bboxXmin,
                      bboxYmax: cellForm.bboxYmax,
                      bboxXmax: cellForm.bboxXmax,
                      coordX: Number((((cellForm.bboxXmin + cellForm.bboxXmax) / 2) / 10).toFixed(2)),
                      coordY: Number((((cellForm.bboxYmin + cellForm.bboxYmax) / 2) / 10).toFixed(2)),
                    }),
                  });
                  notifySuccess('✓ Hücre koordinatı ve parça tipi güncellendi.');
                  setEditingCellId(null);
                  setCellForm(null);
                  setPickingTarget(false);
                  qc.invalidateQueries({ queryKey: ['qc-product-schema', productId] });
                } catch (err) {
                  notifyError((err as Error).message);
                } finally {
                  setBusy(false);
                }
              }}
              style={{
                marginBottom: 12,
                padding: '10px 12px',
                borderRadius: 8,
                background: '#fff',
                border: '1.5px solid var(--accent)',
                display: 'grid',
                gap: 8,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: 13 }}>Hücre Düzenleme (Virtual Slicing &amp; RBAC)</strong>
                <button
                  type="button"
                  className="sm"
                  onClick={() => {
                    setEditingCellId(null);
                    setCellForm(null);
                    setPickingTarget(false);
                  }}
                >
                  Kapat
                </button>
              </div>
              <div className="row" style={{ gap: 8 }}>
                <div className="field" style={{ marginBottom: 0 }}>
                  <label>{cellForm.partType === 'CHASSIS_ANGLE' ? 'Kontrol Edilecek Yüzey / Parça' : 'Parça Adı'}</label>
                  <input
                    required
                    value={cellForm.partName}
                    onChange={(e) => setCellForm({ ...cellForm, partName: e.target.value })}
                  />
                </div>
                <div className="field" style={{ marginBottom: 0 }}>
                  <label>Hücre Sınıflandırması</label>
                  <select
                    value={cellForm.partType}
                    onChange={(e) => {
                      const nextType = e.target.value as SchemaPartType;
                      setCellForm({ ...cellForm, partType: nextType });
                    }}
                  >
                    <option value="SPARE_PART">Yedek Parça (Sarf Stok)</option>
                    <option value="ACCESSORY_CONSUMABLE">Aksesuar / Sarf Malzeme</option>
                    <option value="CHASSIS_ANGLE">Dış Kasa Açısı / Yüzeyi</option>
                  </select>
                </div>
              </div>
              {cellForm.partType === 'CHASSIS_ANGLE' && (
                <div style={{ display: 'grid', gap: 6, padding: '8px 10px', borderRadius: 6, background: 'var(--surface-subtle)', border: '1px solid var(--border)' }}>
                  <div className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
                    <div className="field" style={{ marginBottom: 0 }}>
                      <label>Görünüm (Kamera Açısı)</label>
                      <input
                        placeholder="Sol Görünüm"
                        value={cellForm.viewLabel}
                        onChange={(e) => setCellForm({ ...cellForm, viewLabel: e.target.value })}
                      />
                    </div>
                    <button
                      type="button"
                      className={`sm ${pickingTarget ? 'primary' : 'secondary'}`}
                      onClick={() => setPickingTarget((v) => !v)}
                    >
                      {pickingTarget ? 'Görselde noktaya tıklayın…' : cellForm.targetX != null ? '📍 Kontrol Noktasını Değiştir' : '📍 Kontrol Noktası Seç'}
                    </button>
                  </div>
                  <span className="muted" style={{ fontSize: 11 }}>
                    Personel bu hücrede yalnızca kırmızı noktayla işaretlenen yüzeyi değerlendirir. Aynı açıda başka bir yüzey de kontrol edilecekse yeni yüzey ekleyin.
                  </span>
                  {(() => {
                    const editingPart = schema.parts.find((pt) => pt.id === editingCellId);
                    return editingPart ? (
                      <button type="button" className="sm" disabled={busy} onClick={() => addSurfaceToCell(editingPart)} style={{ justifySelf: 'start' }}>
                        + Bu Açıya Kontrol Yüzeyi Ekle
                      </button>
                    ) : null;
                  })()}
                </div>
              )}
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 6 }}>
                <div>
                  <label style={{ fontSize: 11 }}>Ymin (0-1000)</label>
                  <input
                    type="number"
                    min={0}
                    max={965}
                    value={cellForm.bboxYmin}
                    onChange={(e) => setCellForm({ ...cellForm, bboxYmin: Number(e.target.value) })}
                  />
                </div>
                <div>
                  <label style={{ fontSize: 11 }}>Xmin (0-1000)</label>
                  <input
                    type="number"
                    min={0}
                    max={965}
                    value={cellForm.bboxXmin}
                    onChange={(e) => setCellForm({ ...cellForm, bboxXmin: Number(e.target.value) })}
                  />
                </div>
                <div>
                  <label style={{ fontSize: 11 }}>Ymax (0-1000)</label>
                  <input
                    type="number"
                    min={35}
                    max={1000}
                    value={cellForm.bboxYmax}
                    onChange={(e) => setCellForm({ ...cellForm, bboxYmax: Number(e.target.value) })}
                  />
                </div>
                <div>
                  <label style={{ fontSize: 11 }}>Xmax (0-1000)</label>
                  <input
                    type="number"
                    min={35}
                    max={1000}
                    value={cellForm.bboxXmax}
                    onChange={(e) => setCellForm({ ...cellForm, bboxXmax: Number(e.target.value) })}
                  />
                </div>
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <button type="submit" className="sm primary" disabled={busy}>
                  Hücreyi Kaydet
                </button>
              </div>
            </form>
          )}
          {canManage && schema.parts.length > 0 && (
            <div style={{ marginBottom: 12, padding: '10px 12px', borderRadius: 8, background: '#fff', border: '1px solid var(--border)' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, flexWrap: 'wrap', marginBottom: 6 }}>
                <strong style={{ fontSize: 13 }}>Hücreler &amp; Kontrol Noktaları ({schema.parts.length})</strong>
                <span className="muted" style={{ fontSize: 11 }}>
                  Adı, görünümü, türü ve kontrol noktasını düzenlemek için satırdaki Düzenle&apos;ye ya da görseldeki kırmızı noktaya tıklayın.
                </span>
              </div>
              <div className="table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Kontrol Edilecek Parça / Yüzey</th>
                      <th>Görünüm</th>
                      <th>Tür</th>
                      <th>Nokta</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {[...schema.parts]
                      .sort(
                        (a, b) =>
                          (a.sequenceOrder ?? 0) - (b.sequenceOrder ?? 0) ||
                          a.partCode.localeCompare(b.partCode, undefined, { numeric: true, sensitivity: 'base' }),
                      )
                      .map((pt) => {
                        const pType = pt.partType ?? 'SPARE_PART';
                        const isEditing = editingCellId === pt.id;
                        return (
                          <tr key={`row-${pt.id}`} style={isEditing ? { background: 'rgba(29, 78, 216, 0.08)' } : undefined}>
                            <td><span className="code-pill">#{pt.partCode}</span></td>
                            <td>{pt.partName}</td>
                            <td className="muted">{pt.viewLabel || '—'}</td>
                            <td className="muted">
                              {pType === 'CHASSIS_ANGLE' ? 'Dış Kasa' : pType === 'ACCESSORY_CONSUMABLE' ? 'Aksesuar / Sarf' : 'Yedek Parça'}
                            </td>
                            <td>
                              {pType === 'CHASSIS_ANGLE' ? (pt.targetX != null ? '📍' : <span style={{ color: 'var(--warn)' }}>Seçilmedi</span>) : '—'}
                            </td>
                            <td style={{ textAlign: 'right' }}>
                              <button
                                type="button"
                                className={`sm ${isEditing ? 'primary' : 'secondary'}`}
                                onClick={() => {
                                  openCellEditor(pt);
                                  requestAnimationFrame(() => editFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' }));
                                }}
                              >
                                Düzenle
                              </button>
                            </td>
                          </tr>
                        );
                      })}
                  </tbody>
                </table>
              </div>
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
                  notifyError((err as Error).message);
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
                    notifySuccess(
                      res.availableInStock
                        ? '✓ Eksik parça kaydedildi — Sarf stoğunda mevcut! Tamir için kullanılabilir.'
                        : '✓ Eksik parça kaydedildi (WAITING_FOR_PART). Parça kurtarıldığında otomatik eşleşecektir.',
                    );
                    setSelectedIds([]);
                  } catch (err) {
                    notifyError((err as Error).message);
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
                    notifySuccess(`♻️ ${res.salvagedCount} adet parça sarf stoğuna eklendi.${matchTxt}`);
                    setSelectedIds([]);
                    qc.invalidateQueries({ queryKey: ['qc-product-schema', productId] });
                  } catch (err) {
                    notifyError((err as Error).message);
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
                    notifySuccess('✓ Parça ortak uyumluluk grubuna bağlandı.');
                    setLinkGroupId('');
                    qc.invalidateQueries({ queryKey: ['qc-compat-groups'] });
                  } catch (err) {
                    notifyError((err as Error).message);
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
