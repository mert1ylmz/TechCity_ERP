import React, { useState } from 'react';
import { api } from '../../api';
import { useUiFeedback } from '../../context/UiFeedbackContext';
import { fmtDateTime, TransferRow } from '../../qcTypes';
import { playScanBeep } from '../../utils/scanSound';
import { IconCheck, IconInbox, IconScan } from '../Icons';

interface HandoverTabProps {
  transfers: TransferRow[];
  scanInputRef?: React.RefObject<HTMLInputElement>;
  onAccepted: () => Promise<void>;
  onGoToInspect: () => void;
}

export function HandoverTab({ transfers, scanInputRef, onAccepted, onGoToInspect }: HandoverTabProps) {
  const { toast } = useUiFeedback();
  const [handoverScans, setHandoverScans] = useState<Record<string, string[]>>({});
  const [handoverScanInputs, setHandoverScanInputs] = useState<Record<string, string>>({});
  const [busyId, setBusyId] = useState<string | null>(null);
  const [inlineError, setInlineError] = useState<string | null>(null);

  const handleScanHandoverSerial = (tr: TransferRow) => {
    const raw = (handoverScanInputs[tr.id] ?? '').trim();
    if (!raw) return;
    setInlineError(null);

    const matched = tr.items.find(
      (it) => it.erpSerial.trim().toLowerCase() === raw.toLowerCase(),
    );
    if (!matched) {
      void playScanBeep(false);
      const msg = `${raw} seri numarası ${tr.transferNo} teslimatında bulunmuyor.`;
      setInlineError(msg);
      toast(msg, 'error');
      return;
    }

    const cleanSerial = matched.erpSerial.trim();
    const existing = handoverScans[tr.id] ?? [];
    if (existing.some((s) => s.trim().toLowerCase() === cleanSerial.toLowerCase())) {
      void playScanBeep(false);
      const msg = `${cleanSerial} zaten okutuldu.`;
      setInlineError(msg);
      toast(msg, 'error');
      setHandoverScanInputs((prev) => ({ ...prev, [tr.id]: '' }));
      return;
    }

    void playScanBeep(true);
    setHandoverScans((prev) => ({
      ...prev,
      [tr.id]: [...existing, cleanSerial],
    }));
    setHandoverScanInputs((prev) => ({ ...prev, [tr.id]: '' }));
  };

  const handleAcceptTransfer = async (tr: TransferRow) => {
    const scanned = handoverScans[tr.id] ?? [];
    if (scanned.length < tr.items.length) {
      setInlineError(`Teslim almak için tüm ERP serilerini okutmalısınız (${scanned.length}/${tr.items.length}).`);
      return;
    }
    setBusyId(tr.id);
    setInlineError(null);
    try {
      await api(`/qc/transfers/${tr.id}/accept`, { method: 'POST', body: JSON.stringify({}) });
      void playScanBeep(true);
      toast(`${tr.transferNo} teslim alındı. Ürünler muayene kuyruğuna aktarıldı.`, 'success');
      setHandoverScans((prev) => {
        const next = { ...prev };
        delete next[tr.id];
        return next;
      });
      await onAccepted();
    } catch (err) {
      void playScanBeep(false);
      const msg = err instanceof Error ? err.message : 'Teslim alma başarısız';
      setInlineError(msg);
      toast(msg, 'error');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="card">
      <div className="card-header">
        <div>
          <h2 className="card-title">
            <IconInbox size={18} />
            <span>Depocudan Gelen Bekleyen Teslimatlar ({transfers.length})</span>
          </h2>
          <p className="card-desc">
            Teslim alabilmek için fişteki tüm ERP seri numaralarını barkod okuyucuyla doğrulayın.
          </p>
        </div>
      </div>

      {inlineError && (
        <div className="error" role="alert">
          {inlineError}
        </div>
      )}

      {transfers.length === 0 ? (
        <div className="empty-state-card">
          <div className="empty-state-icon">
            <IconInbox size={20} />
          </div>
          <div className="empty-state-title">Size atanmış bekleyen teslimat yok</div>
          <p className="empty-state-desc">
            Depo personeli yeni bir teslim fişi oluşturduğunda burada listelenecektir. Üzerinizdeki cihazları incelemek için muayene ekranına geçebilirsiniz.
          </p>
          <button type="button" className="btn primary" onClick={onGoToInspect}>
            <IconScan size={15} />
            <span>Muayene İstasyonuna Geç</span>
          </button>
        </div>
      ) : (
        <div style={{ display: 'grid', gap: 14 }}>
          {transfers.map((tr, index) => {
            const scannedList = handoverScans[tr.id] ?? [];
            const allScanned = tr.items.length > 0 && scannedList.length >= tr.items.length;
            const progressPct = tr.items.length > 0 ? Math.round((scannedList.length / tr.items.length) * 100) : 0;
            const senderName = tr.handedOverBy?.fullName || tr.handedOverBy?.name || 'Depo';
            const isBusy = busyId === tr.id;

            return (
              <div key={tr.id} className="sub-card">
                <div className="card-header" style={{ marginBottom: 10 }}>
                  <div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <strong className="code-pill">{tr.transferNo}</strong>
                      <span className={`badge ${allScanned ? 'ok' : 'warn'}`}>
                        Okutulan: {scannedList.length} / {tr.items.length}
                      </span>
                    </div>
                    <div className="muted" style={{ fontSize: 12.5, marginTop: 4 }}>
                      Depocu: <strong>{senderName}</strong> · Gönderim Saati: {fmtDateTime(tr.handedOverAt)}
                    </div>
                  </div>
                </div>

                <div className="progress-track" style={{ marginBottom: 12 }} aria-hidden="true">
                  <div
                    className={`progress-fill ${allScanned ? 'complete' : ''}`}
                    style={{ width: `${progressPct}%` }}
                  />
                </div>

                <form
                  className="toolbar"
                  style={{ marginBottom: 12 }}
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleScanHandoverSerial(tr);
                  }}
                >
                  <input
                    ref={index === 0 ? scanInputRef : undefined}
                    autoFocus={index === 0}
                    aria-label={`${tr.transferNo} teslimatı için ERP seri numarası okutun`}
                    placeholder="Teslim almak için ERP seri numarasını okutun…"
                    value={handoverScanInputs[tr.id] ?? ''}
                    onChange={(e) =>
                      setHandoverScanInputs((prev) => ({ ...prev, [tr.id]: e.target.value }))
                    }
                    style={{ flex: 1, minWidth: 240 }}
                    className="mono"
                  />
                  <button type="submit" className="btn" disabled={isBusy || !(handoverScanInputs[tr.id] ?? '').trim()}>
                    <IconScan size={15} />
                    <span>Seriyi Okut</span>
                  </button>
                  <button
                    type="button"
                    className="btn primary"
                    disabled={isBusy || !allScanned}
                    onClick={() => void handleAcceptTransfer(tr)}
                  >
                    <IconCheck size={15} />
                    <span>{isBusy ? 'Onaylanıyor…' : `Teslim Aldım (${scannedList.length}/${tr.items.length})`}</span>
                  </button>
                </form>

                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>ERP Seri</th>
                        <th>Barkod</th>
                        <th>Ürün</th>
                        <th>Doğrulama</th>
                      </tr>
                    </thead>
                    <tbody>
                      {tr.items.map((it) => {
                        const ok = scannedList.some(
                          (s) => s.trim().toLowerCase() === it.erpSerial.trim().toLowerCase(),
                        );
                        return (
                          <tr key={it.id} className={ok ? 'row-scanned' : undefined}>
                            <td>
                              <span className="code-pill">{it.erpSerial.trim()}</span>
                            </td>
                            <td className="mono">{it.barcodeCode}</td>
                            <td>{it.productName}</td>
                            <td>
                              <span className={`badge ${ok ? 'ok' : 'warn'}`}>
                                {ok ? 'Okutuldu' : 'Okutma Bekliyor'}
                              </span>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
