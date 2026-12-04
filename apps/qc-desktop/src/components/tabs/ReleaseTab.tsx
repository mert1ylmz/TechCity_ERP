import React, { useEffect, useMemo, useState } from 'react';
import { api } from '../../api';
import { useUiFeedback } from '../../context/UiFeedbackContext';
import { fmtDateTime, QC_RELEASE_STATUS_TR, QueueUnit, ReleaseRow, StaffMember, UNIT_STATUS_TR } from '../../qcTypes';
import { playScanBeep } from '../../utils/scanSound';
import { IconCheck, IconScan, IconSend } from '../Icons';

interface ReleaseTabProps {
  releaseQueue: QueueUnit[];
  releases: ReleaseRow[];
  whStaff: StaffMember[];
  scanInputRef?: React.RefObject<HTMLInputElement>;
  onReleased: () => Promise<void>;
}

export function ReleaseTab({
  releaseQueue,
  releases,
  whStaff,
  scanInputRef,
  onReleased,
}: ReleaseTabProps) {
  const { toast } = useUiFeedback();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [receiverId, setReceiverId] = useState(() => whStaff[0]?.id ?? '');
  const [note, setNote] = useState('');
  const [scanSerial, setScanSerial] = useState('');
  const [busy, setBusy] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);

  useEffect(() => {
    if (whStaff.length > 0 && !receiverId) {
      setReceiverId(whStaff[0].id);
    }
  }, [whStaff, receiverId]);

  const queueIds = useMemo(() => releaseQueue.map((u) => u.id), [releaseQueue]);
  const allSelected = queueIds.length > 0 && selectedIds.length === queueIds.length;

  const handleScanToSelect = (e: React.FormEvent) => {
    e.preventDefault();
    const code = scanSerial.trim().toUpperCase();
    if (!code) return;
    setInlineError(null);

    const matched = releaseQueue.find((u) => u.erpSerial.trim().toUpperCase() === code);
    if (!matched) {
      void playScanBeep(false);
      const msg = `${code} çıkış bekleyen tamamlanmış ürünler arasında bulunamadı.`;
      setInlineError(msg);
      toast(msg, 'error');
      return;
    }

    void playScanBeep(true);
    setSelectedIds((prev) => (prev.includes(matched.id) ? prev : [...prev, matched.id]));
    setScanSerial('');
  };

  const handleCreateRelease = async () => {
    if (selectedIds.length === 0 || !receiverId) {
      setInlineError('Teslim edilecek ürünleri ve teslim alan depocuyu seçmelisiniz.');
      return;
    }
    setBusy(true);
    setInlineError(null);
    try {
      const count = selectedIds.length;
      await api('/qc/releases', {
        method: 'POST',
        body: JSON.stringify({
          receivedById: receiverId,
          items: selectedIds.map((unitId) => ({ unitId })),
          note: note.trim() || undefined,
        }),
      });
      void playScanBeep(true);
      toast(`${count} ürün depocuya teslim edilmek üzere çıkış fişine eklendi.`, 'success');
      setSelectedIds([]);
      setNote('');
      await onReleased();
    } catch (err) {
      void playScanBeep(false);
      const msg = err instanceof Error ? err.message : 'Depoya teslim fişi oluşturulamadı';
      setInlineError(msg);
      toast(msg, 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="card">
        <div className="card-header">
          <div>
            <h2 className="card-title">
              <IconSend size={18} />
              <span>Depocuya Teslim Bekleyenler ({releaseQueue.length})</span>
            </h2>
            <p className="card-desc">
              Muayenesi biten ürünleri ERP seri okutarak veya listeden seçip depocuya çıkış fişi oluşturun.
            </p>
          </div>
          {releaseQueue.length > 0 && (
            <button
              type="button"
              className="btn sm secondary"
              onClick={() => setSelectedIds(allSelected ? [] : queueIds)}
            >
              {allSelected ? 'Seçimi Temizle' : 'Tümünü Seç'}
            </button>
          )}
        </div>

        {inlineError && (
          <div className="error" role="alert">
            {inlineError}
          </div>
        )}

        {releaseQueue.length > 0 && (
          <>
            <form onSubmit={handleScanToSelect} className="toolbar" style={{ marginBottom: 14 }}>
              <input
                ref={scanInputRef}
                className="mono"
                aria-label="Çıkış listesine eklemek için ERP seri okutun"
                placeholder="Çıkış fişine eklemek için ERP seri okutun…"
                value={scanSerial}
                onChange={(e) => setScanSerial(e.target.value)}
                style={{ flex: 1, minWidth: 240 }}
              />
              <button type="submit" className="btn" disabled={!scanSerial.trim()}>
                <IconScan size={15} />
                <span>Seriyi Seç</span>
              </button>
            </form>

            <div className="form-grid-3" style={{ marginBottom: 14 }}>
              <div>
                <label htmlFor="qc-release-receiver">Teslim Alan Depocu *</label>
                <select
                  id="qc-release-receiver"
                  value={receiverId}
                  onChange={(e) => setReceiverId(e.target.value)}
                >
                  <option value="">Depocu seçin…</option>
                  {whStaff.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.fullName} ({s.roles.join(', ')})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor="qc-release-note">Çıkış Notu (Opsiyonel)</label>
                <input
                  id="qc-release-note"
                  placeholder="Örn. Muayenesi tamamlanan ürünler"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                />
              </div>
              <button
                type="button"
                className="btn primary"
                disabled={busy || selectedIds.length === 0 || !receiverId}
                onClick={() => void handleCreateRelease()}
              >
                <IconCheck size={15} />
                <span>{busy ? 'Gönderiliyor…' : `Seçilenleri Depoya Teslim Et (${selectedIds.length})`}</span>
              </button>
            </div>
          </>
        )}

        {releaseQueue.length === 0 ? (
          <div className="empty-state-card">
            <div className="empty-state-icon">
              <IconSend size={20} />
            </div>
            <div className="empty-state-title">Depoya çıkış bekleyen tamamlanmış ürün yok</div>
            <p className="empty-state-desc">
              Muayenesi tamamlanıp derecelendirilen cihazlar burada listelenir.
            </p>
          </div>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th style={{ width: 42 }}>
                    <input
                      type="checkbox"
                      aria-label="Tüm çıkış bekleyen ürünleri seç"
                      checked={allSelected}
                      onChange={() => setSelectedIds(allSelected ? [] : queueIds)}
                    />
                  </th>
                  <th>ERP Seri</th>
                  <th>Ürün</th>
                  <th>Derece</th>
                  <th>Depocudan Alım</th>
                  <th>Başlangıç / Bitiş</th>
                </tr>
              </thead>
              <tbody>
                {releaseQueue.map((u) => {
                  const checked = selectedIds.includes(u.id);
                  return (
                    <tr key={u.id} className={checked ? 'row-scanned' : undefined}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`${u.erpSerial} ürününü seç`}
                          checked={checked}
                          onChange={() =>
                            setSelectedIds((prev) =>
                              checked ? prev.filter((id) => id !== u.id) : [...prev, u.id],
                            )
                          }
                        />
                      </td>
                      <td>
                        <span className="code-pill">{u.erpSerial}</span>
                      </td>
                      <td style={{ fontWeight: 500 }}>{u.variant.product.name}</td>
                      <td>
                        <span className="badge ok">{u.qcGrade ?? '—'}</span>
                      </td>
                      <td>
                        <div>{u.latestTransfer?.handedOverByName ?? 'Depo'}</div>
                        <div className="muted" style={{ fontSize: 11.5 }}>
                          {fmtDateTime(u.latestTransfer?.acceptedAt ?? u.latestTransfer?.handedOverAt)}
                        </div>
                      </td>
                      <td style={{ fontSize: 12 }}>
                        <div>Baş: {fmtDateTime(u.qcStartedAt)}</div>
                        <div>Bit: {fmtDateTime(u.qcCompletedAt)}</div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {selectedIds.length > 0 && (
        <div className="bulk-action-bar" role="region" aria-label="Toplu çıkış işlemi">
          <div className="bulk-count">
            <span>{selectedIds.length} ürün çıkış fişi için seçildi</span>
          </div>
          <div className="bulk-actions">
            <button type="button" className="btn sm" onClick={() => setSelectedIds([])}>
              Seçimi Temizle
            </button>
            <button
              type="button"
              className="btn sm primary"
              disabled={busy || !receiverId}
              onClick={() => void handleCreateRelease()}
            >
              <IconCheck size={14} />
              <span>Depoya Teslim Et ({selectedIds.length})</span>
            </button>
          </div>
        </div>
      )}

      <div className="card" style={{ marginTop: 16 }}>
        <div className="card-header">
          <h3 className="card-title">Son Depo Çıkışları</h3>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Ürünler (ERP Seri)</th>
                <th>Teslim Alan Depocu</th>
                <th>Teslim Edilme</th>
                <th>Depo Onayı</th>
                <th>Adet</th>
                <th>Durum</th>
              </tr>
            </thead>
            <tbody>
              {releases.slice(0, 15).map((r) => (
                <tr key={r.id}>
                  <td>
                    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                      {(r.items ?? []).map((it) => (
                        <span key={it.id} className="code-pill" title={it.productName}>
                          {it.erpSerial}
                        </span>
                      ))}
                    </div>
                  </td>
                  <td>{r.receivedBy?.name ?? 'Depo'}</td>
                  <td>{fmtDateTime(r.releasedAt)}</td>
                  <td>{fmtDateTime(r.acceptedAt)}</td>
                  <td>{r.itemCount} adet</td>
                  <td>
                    <span className={`badge ${r.status === 'ACCEPTED' ? 'ok' : 'warn'}`}>
                      {QC_RELEASE_STATUS_TR[r.status] ?? UNIT_STATUS_TR[r.status] ?? r.status}
                    </span>
                  </td>
                </tr>
              ))}
              {releases.length === 0 && (
                <tr>
                  <td colSpan={6} className="muted" style={{ textAlign: 'center', padding: 20 }}>
                    Henüz depoya çıkış yapılmamış.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
