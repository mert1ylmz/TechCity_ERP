import React, { useMemo, useRef, useState } from 'react';
import { api, resolveMediaUrl } from '../../api';
import { useUiFeedback } from '../../context/UiFeedbackContext';
import { CustomerReturnRow, fmtDateTime } from '../../qcTypes';
import { Modal } from '../Modal';
import { IconClipboard, IconInbox, IconReturn } from '../Icons';

interface CustomerReturnsTabProps {
  rows: CustomerReturnRow[];
  loading: boolean;
  error: string | null;
  searchRef?: React.RefObject<HTMLInputElement>;
  onOpenCard: (serial: string) => void;
  onChanged: () => Promise<void> | void;
}

const RETURN_STATUS_TR: Record<string, string> = {
  REQUESTED: 'İade Talebi',
  RECEIVED_AT_WAREHOUSE: 'Depoya Ulaştı',
  QC_IN_PROGRESS: 'KK İncelemesinde',
  DECIDED_APPROVED: 'Onaylandı',
  DECIDED_REJECTED: 'Reddedildi',
  CLOSED: 'Kapandı',
};

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Dosya okunamadı.'));
    reader.onload = () => resolve(String(reader.result || ''));
    reader.readAsDataURL(file);
  });
}

export function CustomerReturnsTab({ rows, loading, error, searchRef, onOpenCard, onChanged }: CustomerReturnsTabProps) {
  const { toast } = useUiFeedback();
  const [query, setQuery] = useState('');
  const [uploadingId, setUploadingId] = useState<string | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const uploadTargetRef = useRef<string | null>(null);

  const filtered = useMemo(() => {
    const q = query.trim().toLocaleLowerCase('tr-TR');
    if (!q) return rows;
    return rows.filter((r) =>
      [r.productName, r.barcode, r.erpSerial, r.sku, r.claimId, r.orderNo, r.reasonText]
        .filter(Boolean)
        .some((v) => String(v).toLocaleLowerCase('tr-TR').includes(q)),
    );
  }, [rows, query]);

  const pickImage = (itemId: string) => {
    uploadTargetRef.current = itemId;
    fileInputRef.current?.click();
  };

  const handleFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    const itemId = uploadTargetRef.current;
    e.target.value = '';
    if (!file || !itemId) return;
    if (!file.type.startsWith('image/')) {
      toast('Yalnızca görsel dosyası seçebilirsiniz.', 'error');
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      toast('Görsel en fazla 8 MB olabilir.', 'error');
      return;
    }
    setUploadingId(itemId);
    try {
      const dataUrl = await readAsDataUrl(file);
      await api(`/qc/customer-returns/${itemId}/images`, {
        method: 'POST',
        body: JSON.stringify({ imageBase64: dataUrl, mimeType: file.type }),
      });
      toast('Görsel iadeye eklendi.', 'success');
      await onChanged();
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Görsel yüklenemedi.', 'error');
    } finally {
      setUploadingId(null);
    }
  };

  return (
    <div>
      <input ref={fileInputRef} type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={(e) => void handleFile(e)} />

      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">
              <IconReturn size={18} />
              <span>Gelen İadeler ({rows.length})</span>
            </h2>
            <p className="card-desc">
              Muayene ettiğiniz cihazlardan müşteri iadesi gelenler. İade görseli sonradan da eklenebilir.
            </p>
          </div>
          <input
            ref={searchRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Ürün, barkod, ERP seri, sipariş ara…"
            aria-label="İadelerde ara"
            style={{ minWidth: 260, maxWidth: 360 }}
          />
        </div>

        {error && (
          <div className="error" role="alert">
            {error}
          </div>
        )}

        {loading ? (
          <div className="muted" style={{ padding: 16 }}>İadeler yükleniyor…</div>
        ) : rows.length === 0 ? (
          <div className="empty-state-card">
            <div className="empty-state-icon">
              <IconInbox size={20} />
            </div>
            <div className="empty-state-title">Muayene ettiğiniz ürünlerden gelen iade yok</div>
            <p className="empty-state-desc">
              Muayenesini yaptığınız bir cihaz müşteriden iade gelip depoda kabul edildiğinde burada görünür.
            </p>
          </div>
        ) : filtered.length === 0 ? (
          <div className="muted" style={{ padding: 16 }}>Aramanızla eşleşen iade bulunamadı.</div>
        ) : (
          <div style={{ display: 'grid', gap: 12, padding: '4px 0' }}>
            {filtered.map((r) => (
              <article
                key={r.id}
                style={{ border: '1px solid var(--border)', borderRadius: 10, padding: 14, background: 'var(--surface, #fff)', display: 'grid', gap: 10 }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', alignItems: 'flex-start' }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: 15 }}>{r.productName}</div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 6, alignItems: 'center' }}>
                      {r.erpSerial && (
                        <button
                          type="button"
                          className="code-pill"
                          title="Ürün kartını aç"
                          style={{ cursor: 'pointer', font: 'inherit', fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 12, fontWeight: 600 }}
                          onClick={() => onOpenCard(r.erpSerial as string)}
                        >
                          ERP {r.erpSerial}
                        </button>
                      )}
                      {r.barcode && <span className="code-pill">Barkod {r.barcode}</span>}
                      {r.qcGrade && <span className="badge info">Derece {r.qcGrade}</span>}
                      <span className="badge neutral">{RETURN_STATUS_TR[r.returnStatus] ?? r.returnStatus}</span>
                    </div>
                  </div>
                  <div className="muted" style={{ fontSize: 12, textAlign: 'right' }}>
                    <div>İade no: {r.claimId}</div>
                    {r.orderNo && <div>Sipariş: {r.orderNo}</div>}
                    {r.channel && <div>{r.channel}</div>}
                    <div>Depoya ulaşma: {fmtDateTime(r.receivedAt)}</div>
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                  <IconClipboard size={15} />
                  <div style={{ fontSize: 13 }}>
                    {r.reasonText || r.reasonCode ? (
                      <>
                        {r.reasonText ?? r.reasonCode}
                        {r.reasonText && r.reasonCode && <span className="muted"> ({r.reasonCode})</span>}
                      </>
                    ) : (
                      <span className="muted">İade açıklaması girilmemiş.</span>
                    )}
                    {r.decisionNote && <div className="muted" style={{ marginTop: 4 }}>Karar notu: {r.decisionNote}</div>}
                  </div>
                </div>

                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  {r.images.map((img) => (
                    <button
                      key={img.id}
                      type="button"
                      onClick={() => setPreview(resolveMediaUrl(img.url))}
                      title="Görseli büyüt"
                      style={{ padding: 0, border: '1px solid var(--border)', borderRadius: 8, overflow: 'hidden', width: 84, height: 84, background: '#fff', cursor: 'zoom-in' }}
                    >
                      <img src={resolveMediaUrl(img.url)} alt="İade görseli" style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }} />
                    </button>
                  ))}
                  <button type="button" className="btn sm secondary" disabled={uploadingId === r.id} onClick={() => pickImage(r.id)}>
                    {uploadingId === r.id ? 'Yükleniyor…' : r.images.length > 0 ? '+ Görsel Ekle' : '+ İadeye Görsel Ekle'}
                  </button>
                  {r.images.length === 0 && <span className="muted" style={{ fontSize: 12 }}>Henüz görsel yok</span>}
                </div>
              </article>
            ))}
          </div>
        )}
      </div>

      {preview && (
        <Modal onClose={() => setPreview(null)} title="İade Görseli" maxWidth={900}>
          <img src={preview} alt="İade görseli" style={{ maxWidth: '100%', maxHeight: '70vh', display: 'block', margin: '0 auto' }} />
        </Modal>
      )}
    </div>
  );
}
