import React, { useEffect, useRef, useState } from 'react';
import { api, resolveMediaUrl } from '../api';
import { QueueUnit, ReassignVariantHit } from '../qcTypes';
import { playScanBeep } from '../utils/scanSound';
import { IconAlert, IconCheck, IconSearch, IconSwap } from './Icons';
import { Modal } from './Modal';
import type { PrintableLabel } from './LabelPrintModal';

interface ReassignVariantModalProps {
  unit: QueueUnit;
  onClose: () => void;
  onUpdated: (res: { unit: QueueUnit; changeNote: string; labelPayload: PrintableLabel }) => void;
}

export function ReassignVariantModal({ unit, onClose, onUpdated }: ReassignVariantModalProps) {
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<ReassignVariantHit[]>([]);
  const [selected, setSelected] = useState<ReassignVariantHit | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestSeqRef = useRef(0);

  useEffect(() => {
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setResults([]);
      setSearching(false);
      return;
    }

    const seq = ++requestSeqRef.current;
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const hits = await api<ReassignVariantHit[]>(
          `/qc/variants/search?q=${encodeURIComponent(trimmed)}`,
        );
        if (seq !== requestSeqRef.current) return;
        setResults(hits);
        if (
          hits.length === 1 &&
          (hits[0].primaryBarcode.toLowerCase() === trimmed.toLowerCase() ||
            hits[0].sku.toLowerCase() === trimmed.toLowerCase() ||
            hits[0].barcodes.some((b) => b.toLowerCase() === trimmed.toLowerCase()))
        ) {
          setSelected(hits[0]);
        }
      } catch {
        if (seq === requestSeqRef.current) {
          setResults([]);
        }
      } finally {
        if (seq === requestSeqRef.current) {
          setSearching(false);
        }
      }
    }, 250);

    return () => clearTimeout(timer);
  }, [query]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanReason = reason.trim();
    if (cleanReason.length < 5) {
      setError('Ürün / EAN / SKU değişikliği için en az 5 karakterlik zorunlu yorum girilmelidir.');
      return;
    }
    const targetCode = query.trim();
    if (!selected && targetCode.length < 2) {
      setError('Lütfen katalogdan yeni ürünü seçin veya geçerli bir EAN / SKU okutun.');
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const res = await api<{
        unit: QueueUnit;
        changeNote: string;
        labelPayload: PrintableLabel;
      }>(`/qc/units/${unit.id}/reassign-variant`, {
        method: 'POST',
        body: JSON.stringify({
          ...(selected ? { targetVariantId: selected.variantId } : { targetCode }),
          reason: cleanReason,
        }),
      });
      void playScanBeep(true);
      onUpdated(res);
    } catch (err) {
      void playScanBeep(false);
      setError(err instanceof Error ? err.message : 'Ürün/barkod değiştirilemedi');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      onClose={onClose}
      closeDisabled={busy}
      maxWidth={640}
      width="95%"
      title={
        <>
          <IconSwap size={18} />
          <span>Ürün / EAN / SKU Değiştir</span>
          <span className="code-pill">{unit.erpSerial}</span>
        </>
      }
      subtitle="Kutu içinden farklı renk veya model ürün çıkarsa ERP serisini doğru ürünle eşleştirin"
    >
      <form onSubmit={handleSubmit}>
        {error && (
          <div className="error" role="alert" style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
            <IconAlert size={16} />
            <span>{error}</span>
          </div>
        )}

        <div className="sub-card" style={{ marginBottom: 14, padding: '10px 12px', fontSize: 13 }}>
          <strong>Mevcut Kayıt:</strong> {unit.variant.product.name} ·{' '}
          <span className="code-pill">{unit.variant.sku}</span> /{' '}
          <span className="code-pill">
            {unit.barcodeCode ?? unit.variant.barcodes[0]?.code ?? unit.variant.sku}
          </span>
        </div>

        <div className="field">
          <label htmlFor="qc-reassign-search">Yeni Ürün EAN / Barkod, SKU veya Ürün Adı Ara *</label>
          <div style={{ position: 'relative', display: 'flex', alignItems: 'center' }}>
            <span style={{ position: 'absolute', left: 10, color: 'var(--muted)', display: 'inline-flex', pointerEvents: 'none' }}>
              <IconSearch size={15} />
            </span>
            <input
              id="qc-reassign-search"
              autoFocus
              value={query}
              onChange={(e) => {
                setSelected(null);
                setQuery(e.target.value);
              }}
              placeholder="Örn. yeni EAN barkodu okutun, SKU veya 'Huawei Siyah' yazın…"
              style={{ paddingLeft: 34 }}
            />
          </div>
          {searching && <div className="muted" style={{ fontSize: 12, marginTop: 4 }}>Katalogda aranıyor…</div>}

          {results.length > 0 && (
            <div
              style={{
                marginTop: 8,
                maxHeight: 220,
                overflowY: 'auto',
                border: '1px solid var(--border-strong)',
                borderRadius: 8,
              }}
            >
              {results.map((v) => {
                const isSel = selected?.variantId === v.variantId;
                return (
                  <button
                    key={v.variantId}
                    type="button"
                    onClick={() => setSelected(v)}
                    style={{
                      width: '100%',
                      textAlign: 'left',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      padding: '9px 12px',
                      border: 0,
                      borderBottom: '1px solid var(--border)',
                      background: isSel ? 'var(--accent-soft)' : '#ffffff',
                      cursor: 'pointer',
                      fontFamily: 'inherit',
                    }}
                  >
                    {v.imageUrl && (
                      <img
                        src={resolveMediaUrl(v.imageUrl)}
                        alt={v.productName}
                        style={{
                          width: 34,
                          height: 34,
                          objectFit: 'contain',
                          borderRadius: 4,
                          border: '1px solid var(--border)',
                          background: '#ffffff',
                          flexShrink: 0,
                        }}
                      />
                    )}
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={{ fontWeight: 600, fontSize: 13, color: 'var(--text)' }}>{v.productName}</div>
                      <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                        SKU: <span className="code-pill">{v.sku}</span> · Barkod:{' '}
                        <span className="code-pill">{v.primaryBarcode}</span>
                      </div>
                    </div>
                    {isSel && <span className="badge ACTIVE">Seçildi</span>}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {selected && (
          <div className="success" style={{ marginBottom: 12 }}>
            <strong>Yeni Eşleşme:</strong> {selected.productName} ·{' '}
            <span className="code-pill">{selected.sku}</span> /{' '}
            <span className="code-pill">{selected.primaryBarcode}</span>
          </div>
        )}

        <div className="field">
          <label htmlFor="qc-reassign-reason">Değişiklik Yorumu * (Zorunlu, En az 5 karakter)</label>
          <textarea
            id="qc-reassign-reason"
            required
            minLength={5}
            rows={3}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Örn. Beyaz kutu açıldı, içinden siyah kulaklık çıktı. Siyah kutuya alınıp ERP etiketi yapıştırıldı ve siyah EAN ile eşleştirildi."
          />
        </div>

        <div className="modal-actions">
          <button type="button" className="btn" onClick={onClose} disabled={busy}>
            Vazgeç
          </button>
          <button
            type="submit"
            className="btn primary"
            disabled={busy || reason.trim().length < 5 || (!selected && query.trim().length < 2)}
          >
            <IconCheck size={15} />
            <span>{busy ? 'Kaydediliyor…' : 'EAN / SKU ve Ürünü Güncelle'}</span>
          </button>
        </div>
      </form>
    </Modal>
  );
}
