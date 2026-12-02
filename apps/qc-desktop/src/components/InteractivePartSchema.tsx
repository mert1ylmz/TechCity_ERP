import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, resolveMediaUrl } from '../api';
import type { DerivedCellFindings, PartIssueStatus, SchemaPartType } from '../qcTypes';
import { CellInspectionStepper, StepperSchemaPart } from './CellInspectionStepper';
import { IconLayers } from './Icons';

interface ProductSchemaData {
  id: string;
  productId: string;
  version: number;
  baseImageUrl: string;
  status: string;
  parts: Array<
    StepperSchemaPart & {
      partType?: SchemaPartType;
      stocks?: { id: string; warehouseLocation: string; quantityAvailable: number }[];
    }
  >;
}

interface Props {
  productId: string;
  unitId?: string;
  unitGrade?: string | null;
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
  onNotice,
  onError,
  onPartStatusesChange,
  onMissingPartIdsChange,
  onDerivedFindingsChange,
  onProgressChange,
}: Props) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [imgError, setImgError] = useState(false);
  const [imgLoaded, setImgLoaded] = useState(false);
  const [corsRestricted, setCorsRestricted] = useState(false);
  const imgRef = useRef<HTMLImageElement | null>(null);
  const onProgressChangeRef = useRef(onProgressChange);
  const onMissingPartIdsChangeRef = useRef(onMissingPartIdsChange);
  onProgressChangeRef.current = onProgressChange;
  onMissingPartIdsChangeRef.current = onMissingPartIdsChange;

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
    setCorsRestricted(false);
    const el = imgRef.current;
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

  if (schemaQ.isLoading) {
    return (
      <div className="schema-panel">
        <div className="skeleton-line" style={{ width: '40%', marginBottom: 10 }} />
        <div className="skeleton-line" style={{ width: '100%', height: 180 }} />
      </div>
    );
  }

  if (!schema || schema.parts.length === 0) {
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
          <strong style={{ fontSize: 13.5 }}>Sanal Dilimlemeli Parça &amp; Kasa Kontrolü (v{schema.version})</strong>
          <span className={`badge ${schema.status === 'VERIFIED' ? 'ACTIVE' : 'DRAFT'}`}>
            {schema.status === 'VERIFIED' ? 'Onaylı Şema' : 'Taslak Şema'}
          </span>
        </div>
      </div>

      {/* Ana şema görseli bellek içinde tek seferlik decode edilir; hücreler bu görselden sanal kırpılır */}
      <img
        ref={imgRef}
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
        imgElement={imgRef.current}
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
            onNotice?.(
              res.availableInStock
                ? 'Eksik parça kaydedildi — Sarf stoğunda mevcut, tamir için kullanılabilir.'
                : 'Eksik parça kaydedildi (Parça Bekliyor). Parça kurtarıldığında otomatik eşleşecektir.',
            );
          } catch (err) {
            onError?.((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
        onSalvageParts={async (partIds) => {
          if (!unitId || partIds.length === 0) return;
          setBusy(true);
          try {
            const res = await api<{ salvagedCount: number; matchedDeficiencies: { id: string }[] }>(
              '/qc/salvage',
              {
                method: 'POST',
                body: JSON.stringify({ unitId, schemaPartIds: partIds, grade: unitGrade }),
              },
            );
            const matchTxt =
              res.matchedDeficiencies.length > 0
                ? ` (${res.matchedDeficiencies.length} adet parça bekleyen ürünle eşleşti)`
                : '';
            onNotice?.(`${res.salvagedCount} adet parça sarf stoğuna eklendi.${matchTxt}`);
            await qc.invalidateQueries({ queryKey: ['qc-product-schema', productId] });
          } catch (err) {
            onError?.((err as Error).message);
          } finally {
            setBusy(false);
          }
        }}
      />
    </div>
  );
}
