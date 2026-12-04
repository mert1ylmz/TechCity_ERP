import { ReactNode, useState } from 'react';

export interface EanGroupUnit {
  id: string;
  erpSerial: string;
  qcGrade: string | null;
  qcNotes: string | null;
  locationCode: string | null;
  warehouseName: string | null;
  effectivePrice: number | null;
}

export interface EanGroup {
  ean: string;
  isSkuFallback: boolean;
  productName: string;
  sku: string;
  variantId: string;
  otherProductCount: number;
  count: number;
  grades: Array<{ grade: string; count: number }>;
  minPrice: number | null;
  maxPrice: number | null;
  units: EanGroupUnit[];
}

export interface EanStockSide {
  unitCount: number;
  truncated: boolean;
  groups: EanGroup[];
}

export interface EanStockResponse {
  store: EanStockSide | null;
  hq: EanStockSide | null;
}

const tryFmt = (n: number | null) =>
  n === null ? '—' : n.toLocaleString('tr-TR', { style: 'currency', currency: 'TRY', maximumFractionDigits: 0 });

function priceRange(g: EanGroup) {
  if (g.minPrice === null) return '—';
  return g.minPrice === g.maxPrice ? tryFmt(g.minPrice) : `${tryFmt(g.minPrice)} – ${tryFmt(g.maxPrice)}`;
}

/**
 * Stoku EAN barkoduna göre gruplu gösterir; satıra tıklanınca o EAN altındaki
 * ERP seri numaralı adetler açılır.
 */
export function EanStockTable({
  side,
  loading,
  emptyText,
  showWarehouse = false,
  renderAction,
  renderUnitAction,
}: {
  side: EanStockSide | null | undefined;
  loading?: boolean;
  emptyText: string;
  showWarehouse?: boolean;
  renderAction?: (g: EanGroup) => ReactNode;
  /** Açılan seri satırına eylem (ör. tek seriyi talebe ekleme). */
  renderUnitAction?: (u: EanGroupUnit, g: EanGroup) => ReactNode;
}) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const toggle = (key: string) =>
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  if (loading) return <p className="muted">Stok yükleniyor…</p>;
  if (!side || side.groups.length === 0) return <div className="store-empty">{emptyText}</div>;

  const colCount = renderAction ? 5 : 4;
  return (
    <>
      <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>
        {side.groups.length} EAN · {side.unitCount} adet
        {side.truncated ? ' (liste kısaltıldı, aramayı daraltın)' : ''}
      </div>
      <div className="table-wrap">
        <table className="ean-stock-table">
          <thead>
            <tr>
              <th>EAN / Ürün</th>
              <th style={{ textAlign: 'right' }}>Adet</th>
              <th>Kalite</th>
              <th style={{ textAlign: 'right' }}>Fiyat</th>
              {renderAction && <th style={{ textAlign: 'right' }}>İşlem</th>}
            </tr>
          </thead>
          <tbody>
            {side.groups.map((g) => {
              const key = `${g.isSkuFallback ? 'SKU' : 'EAN'}:${g.ean}`;
              const isOpen = open.has(key);
              return (
                <EanRows
                  key={key}
                  group={g}
                  isOpen={isOpen}
                  onToggle={() => toggle(key)}
                  colCount={colCount}
                  showWarehouse={showWarehouse}
                  action={renderAction?.(g)}
                  renderUnitAction={renderUnitAction}
                />
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}

function EanRows({
  group: g,
  isOpen,
  onToggle,
  colCount,
  showWarehouse,
  action,
  renderUnitAction,
}: {
  group: EanGroup;
  isOpen: boolean;
  onToggle: () => void;
  colCount: number;
  showWarehouse: boolean;
  action?: ReactNode;
  renderUnitAction?: (u: EanGroupUnit, g: EanGroup) => ReactNode;
}) {
  return (
    <>
      <tr className={`ean-row${isOpen ? ' open' : ''}`} onClick={onToggle} style={{ cursor: 'pointer' }}>
        <td>
          <button
            type="button"
            className="ean-toggle"
            aria-expanded={isOpen}
            aria-label={`${g.ean} seri numaralarını ${isOpen ? 'gizle' : 'göster'}`}
            onClick={(e) => {
              e.stopPropagation();
              onToggle();
            }}
          >
            <span aria-hidden="true" className="ean-chevron">▸</span>
            <span className="code-pill">{g.isSkuFallback ? `SKU ${g.ean}` : g.ean}</span>
          </button>
          <div style={{ fontWeight: 500, marginTop: 3 }}>
            {g.productName}
            {g.otherProductCount > 0 && <span className="muted" style={{ fontSize: 12 }}> (+{g.otherProductCount} ürün kartı)</span>}
          </div>
          <div className="muted" style={{ fontSize: 12 }}>
            SKU: {g.sku}
            {g.isSkuFallback ? ' · EAN tanımlı değil' : ''}
          </div>
        </td>
        <td className="store-num" style={{ textAlign: 'right', fontWeight: 700 }}>{g.count}</td>
        <td>
          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
            {g.grades.map((gr) => (
              <span key={gr.grade} className="badge">{gr.grade} × {gr.count}</span>
            ))}
          </div>
        </td>
        <td className="store-num" style={{ textAlign: 'right' }}>{priceRange(g)}</td>
        {action !== undefined && (
          <td style={{ textAlign: 'right' }} onClick={(e) => e.stopPropagation()}>
            {action}
          </td>
        )}
      </tr>
      {isOpen && (
        <tr className="ean-detail-row">
          <td colSpan={colCount} style={{ padding: 0 }}>
            <table className="ean-serial-table">
              <thead>
                <tr>
                  <th>ERP Seri</th>
                  <th>Kalite &amp; KK Notu</th>
                  <th>{showWarehouse ? 'Depo / Raf' : 'Raf'}</th>
                  <th style={{ textAlign: 'right' }}>Fiyat</th>
                  {renderUnitAction && <th />}
                </tr>
              </thead>
              <tbody>
                {g.units.map((u) => (
                  <tr key={u.id}>
                    <td><span className="code-pill">{u.erpSerial}</span></td>
                    <td>
                      <span className="badge">{u.qcGrade ?? '—'}</span>
                      <span className="muted" style={{ fontSize: 12, marginLeft: 6 }}>{u.qcNotes || 'KK notu yok'}</span>
                    </td>
                    <td>{showWarehouse ? `${u.warehouseName ?? '—'} · ${u.locationCode ?? '—'}` : (u.locationCode ?? '—')}</td>
                    <td className="store-num" style={{ textAlign: 'right' }}>{tryFmt(u.effectivePrice)}</td>
                    {renderUnitAction && <td style={{ textAlign: 'right' }}>{renderUnitAction(u, g)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </td>
        </tr>
      )}
    </>
  );
}
