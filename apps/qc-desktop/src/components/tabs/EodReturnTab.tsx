import React, { useEffect, useMemo, useState } from 'react';
import { api } from '../../api';
import { useUiFeedback } from '../../context/UiFeedbackContext';
import { fmtDateTime, QueueUnit, ReturnRow, StaffMember, UNIT_STATUS_TR } from '../../qcTypes';
import { playScanBeep } from '../../utils/scanSound';
import { IconCheck, IconReturn, IconScan } from '../Icons';

interface EodReturnTabProps {
  myId: string;
  canHandover: boolean;
  holdings: QueueUnit[];
  returns: ReturnRow[];
  whStaff: StaffMember[];
  scanInputRef?: React.RefObject<HTMLInputElement>;
  onUpdated: () => Promise<void>;
}

export function EodReturnTab({
  myId,
  canHandover,
  holdings,
  returns,
  whStaff,
  scanInputRef,
  onUpdated,
}: EodReturnTabProps) {
  const { toast } = useUiFeedback();
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [scanInput, setScanInput] = useState('');
  const [receiverId, setReceiverId] = useState(() => whStaff[0]?.id ?? '');
  const [note, setNote] = useState('Gün sonu kalan ürün iadesi');
  const [returnScanMap, setReturnScanMap] = useState<Record<string, string[]>>({});
  const [returnAcceptInput, setReturnAcceptInput] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [inlineError, setInlineError] = useState<string | null>(null);

  useEffect(() => {
    if (whStaff.length > 0 && !receiverId) {
      setReceiverId(whStaff[0].id);
    }
  }, [whStaff, receiverId]);

  const pendingReturnUnitIds = useMemo(() => {
    const ids = new Set<string>();
    for (const r of returns) {
      if (r.status === 'PENDING_ACCEPTANCE') {
        for (const it of r.items) ids.add(it.unitId);
      }
    }
    return ids;
  }, [returns]);

  const eligibleIds = useMemo(
    () => holdings.filter((u) => !pendingReturnUnitIds.has(u.id)).map((u) => u.id),
    [holdings, pendingReturnUnitIds],
  );
  const allEligibleSelected = eligibleIds.length > 0 && selectedIds.length === eligibleIds.length;

  const handleScanEodSerial = (e: React.FormEvent) => {
    e.preventDefault();
    const code = scanInput.trim().toUpperCase();
    if (!code) return;
    setInlineError(null);

    const matched = holdings.find((u) => u.erpSerial.trim().toUpperCase() === code);
    if (!matched) {
      void playScanBeep(false);
      const msg = `${code} elinizdeki kontrol edilmemiş cihazlar arasında bulunamadı.`;
      setInlineError(msg);
      toast(msg, 'error');
      return;
    }
    if (pendingReturnUnitIds.has(matched.id)) {
      void playScanBeep(false);
      const msg = `${matched.erpSerial} zaten onay bekleyen bir gün sonu iade fişinde yer alıyor.`;
      setInlineError(msg);
      toast(msg, 'error');
      setScanInput('');
      return;
    }

    void playScanBeep(true);
    setSelectedIds((prev) => (prev.includes(matched.id) ? prev : [...prev, matched.id]));
    setScanInput('');
  };

  const handleCreateEodReturn = async () => {
    if (selectedIds.length === 0 || !receiverId) {
      setInlineError('Gün sonu iadesi için ürün ve teslim alacak depocuyu seçmelisiniz.');
      return;
    }
    setBusy(true);
    setInlineError(null);
    try {
      const count = selectedIds.length;
      await api('/qc/returns', {
        method: 'POST',
        body: JSON.stringify({
          toUserId: receiverId,
          unitIds: selectedIds,
          note: note.trim() || 'Gün sonu kalan ürün iadesi',
        }),
      });
      void playScanBeep(true);
      toast(`${count} adet kontrolden geçmemiş ürün için gün sonu depo iade fişi oluşturuldu.`, 'success');
      setSelectedIds([]);
      await onUpdated();
    } catch (err) {
      void playScanBeep(false);
      const msg = err instanceof Error ? err.message : 'Gün sonu iade fişi oluşturulamadı';
      setInlineError(msg);
      toast(msg, 'error');
    } finally {
      setBusy(false);
    }
  };

  const handleAcceptReturn = async (ret: ReturnRow) => {
    setBusy(true);
    setInlineError(null);
    try {
      await api(`/qc/returns/${ret.id}/accept`, { method: 'POST', body: JSON.stringify({}) });
      void playScanBeep(true);
      setReturnScanMap((prev) => {
        const next = { ...prev };
        delete next[ret.id];
        return next;
      });
      toast(`${ret.transferNo} gün sonu iade fişindeki tüm ürünler İç Kabul Deposuna geri alındı.`, 'success');
      await onUpdated();
    } catch (err) {
      void playScanBeep(false);
      const msg = err instanceof Error ? err.message : 'İade onaylanamadı';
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
              <IconReturn size={18} />
              <span>Gün Sonu Kalan Kontrol Ürünlerini Depoya İade Et ({holdings.length})</span>
            </h2>
            <p className="card-desc">
              Gün sonunda muayenesi tamamlanmayan ürünleri depocuya geri teslim ederek zimmetten düşürün.
            </p>
          </div>
          {eligibleIds.length > 0 && (
            <button
              type="button"
              className="btn sm secondary"
              onClick={() => setSelectedIds(allEligibleSelected ? [] : eligibleIds)}
            >
              {allEligibleSelected ? 'Seçimi Temizle' : 'Uygunların Tümünü Seç'}
            </button>
          )}
        </div>

        {inlineError && (
          <div className="error" role="alert">
            {inlineError}
          </div>
        )}

        {holdings.length > 0 && (
          <>
            <form onSubmit={handleScanEodSerial} className="toolbar" style={{ marginBottom: 14 }}>
              <input
                ref={scanInputRef}
                className="mono"
                aria-label="İade listesine eklemek için ERP seri okutun"
                placeholder="İade listesine eklemek için ERP seri okutun…"
                value={scanInput}
                onChange={(e) => setScanInput(e.target.value)}
                style={{ flex: 1, minWidth: 240 }}
              />
              <button type="submit" className="btn" disabled={!scanInput.trim()}>
                <IconScan size={15} />
                <span>Seriyi Ekle</span>
              </button>
            </form>

            <div className="form-grid-3" style={{ marginBottom: 14 }}>
              <div>
                <label htmlFor="qc-eod-receiver">Teslim Alan Depocu *</label>
                <select
                  id="qc-eod-receiver"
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
                <label htmlFor="qc-eod-note">Gün Sonu İade Notu</label>
                <input id="qc-eod-note" value={note} onChange={(e) => setNote(e.target.value)} />
              </div>
              <button
                type="button"
                className="btn primary"
                disabled={busy || selectedIds.length === 0 || !receiverId}
                onClick={() => void handleCreateEodReturn()}
              >
                <IconReturn size={15} />
                <span>{busy ? 'Gönderiliyor…' : `Gün Sonu Depoya İade Et (${selectedIds.length})`}</span>
              </button>
            </div>
          </>
        )}

        {holdings.length === 0 ? (
          <div className="empty-state-card">
            <div className="empty-state-icon">
              <IconCheck size={20} />
            </div>
            <div className="empty-state-title">Elinizde gün sonu iade bekleyen cihaz yok</div>
            <p className="empty-state-desc">
              Üzerinizde açık kalmış tüm muayeneler tamamlandığında veya depoya iade edildiğinde zimmetiniz temizlenir.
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
                      aria-label="Uygun tüm cihazları seç"
                      checked={allEligibleSelected}
                      disabled={eligibleIds.length === 0}
                      onChange={() => setSelectedIds(allEligibleSelected ? [] : eligibleIds)}
                    />
                  </th>
                  <th>ERP Seri</th>
                  <th>Ürün</th>
                  <th>Depocudan Alım</th>
                  <th>Başlangıç Saati</th>
                  <th>Durum</th>
                </tr>
              </thead>
              <tbody>
                {holdings.map((u) => {
                  const alreadyInReturn = pendingReturnUnitIds.has(u.id);
                  const checked = selectedIds.includes(u.id);
                  return (
                    <tr key={u.id} className={checked ? 'row-scanned' : undefined}>
                      <td>
                        <input
                          type="checkbox"
                          aria-label={`${u.erpSerial} cihazını iade için seç`}
                          disabled={alreadyInReturn}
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
                        <div>{u.latestTransfer?.handedOverByName ?? 'Depo'}</div>
                        <div className="muted" style={{ fontSize: 11.5 }}>
                          {fmtDateTime(u.latestTransfer?.acceptedAt ?? u.latestTransfer?.handedOverAt)}
                        </div>
                      </td>
                      <td>{fmtDateTime(u.qcStartedAt)}</td>
                      <td>
                        {alreadyInReturn ? (
                          <span className="badge warn">İade Onayı Bekliyor</span>
                        ) : (
                          <span className="badge neutral">{UNIT_STATUS_TR[u.status] ?? u.status}</span>
                        )}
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
        <div className="bulk-action-bar" role="region" aria-label="Toplu gün sonu iadesi">
          <div className="bulk-count">
            <span>{selectedIds.length} cihaz gün sonu iadesi için seçildi</span>
          </div>
          <div className="bulk-actions">
            <button type="button" className="btn sm" onClick={() => setSelectedIds([])}>
              Seçimi Temizle
            </button>
            <button
              type="button"
              className="btn sm primary"
              disabled={busy || !receiverId}
              onClick={() => void handleCreateEodReturn()}
            >
              <IconReturn size={14} />
              <span>Depoya İade Et ({selectedIds.length})</span>
            </button>
          </div>
        </div>
      )}

      <div className="card" style={{ marginTop: 16 }}>
        <div className="card-header">
          <h3 className="card-title">Gün Sonu İade Geçmişi</h3>
        </div>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>İade Fişi No</th>
                <th>Gönderen KK</th>
                <th>Teslim Alan Depocu</th>
                <th>Ürünler (ERP Seri)</th>
                <th>Oluşturma / Onay</th>
                <th>Durum</th>
                {canHandover && <th>Depo Teslim Alma</th>}
              </tr>
            </thead>
            <tbody>
              {returns.slice(0, 15).map((ret) => {
                const scanned = returnScanMap[ret.id] ?? [];
                const allScanned = ret.items.length > 0 && scanned.length >= ret.items.length;
                return (
                  <tr key={ret.id}>
                    <td>
                      <span className="code-pill">{ret.transferNo}</span>
                    </td>
                    <td>{ret.fromName}</td>
                    <td>{ret.toName}</td>
                    <td>
                      <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                        {ret.items.map((it) => {
                          const cleanSerial = it.erpSerial.trim();
                          const isDone =
                            ret.status === 'ACCEPTED' ||
                            scanned.some((s) => s.trim().toUpperCase() === cleanSerial.toUpperCase());
                          return (
                            <span
                              key={it.unitId}
                              className="code-pill"
                              style={
                                isDone
                                  ? {
                                      background: 'var(--ok-bg)',
                                      color: 'var(--ok)',
                                      borderColor: 'var(--ok-border)',
                                    }
                                  : undefined
                              }
                            >
                              {cleanSerial}
                            </span>
                          );
                        })}
                      </div>
                    </td>
                    <td style={{ fontSize: 12 }}>
                      <div>Oluş: {fmtDateTime(ret.createdAt)}</div>
                      <div>Onay: {fmtDateTime(ret.acceptedAt)}</div>
                    </td>
                    <td>
                      <span className={`badge ${ret.status === 'ACCEPTED' ? 'ok' : 'warn'}`}>
                        {ret.status === 'ACCEPTED'
                          ? 'Depoya Alındı'
                          : `Onay Bekliyor (${scanned.length}/${ret.items.length})`}
                      </span>
                    </td>
                    {canHandover && (
                      <td>
                        {ret.status === 'PENDING_ACCEPTANCE' && ret.toUserId === myId ? (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              const code = (returnAcceptInput[ret.id] ?? '').trim().toUpperCase();
                              if (!code) return;
                              const matched = ret.items.find(
                                (it) => it.erpSerial.trim().toUpperCase() === code,
                              );
                              if (!matched) {
                                void playScanBeep(false);
                                toast(`"${code}" bu iade fişinde yer almıyor.`, 'error');
                                return;
                              }
                              const cleanSerial = matched.erpSerial.trim();
                              if (scanned.some((s) => s.trim().toUpperCase() === cleanSerial.toUpperCase())) {
                                void playScanBeep(false);
                                toast(`${cleanSerial} zaten okutuldu.`, 'error');
                                setReturnAcceptInput((prev) => ({ ...prev, [ret.id]: '' }));
                                return;
                              }
                              void playScanBeep(true);
                              const next = [...scanned, cleanSerial];
                              setReturnScanMap((prev) => ({ ...prev, [ret.id]: next }));
                              setReturnAcceptInput((prev) => ({ ...prev, [ret.id]: '' }));
                              if (next.length >= ret.items.length) {
                                void handleAcceptReturn(ret);
                              }
                            }}
                            className="toolbar"
                          >
                            <input
                              className="mono"
                              aria-label={`${ret.transferNo} iadesi için ERP seri okutun`}
                              placeholder="ERP seri okutun…"
                              value={returnAcceptInput[ret.id] ?? ''}
                              onChange={(e) =>
                                setReturnAcceptInput((prev) => ({ ...prev, [ret.id]: e.target.value }))
                              }
                              style={{ width: 145, padding: '5px 8px' }}
                            />
                            <button type="submit" className="sm primary" disabled={busy}>
                              Okut
                            </button>
                            <button
                              type="button"
                              className="sm primary"
                              disabled={busy || !allScanned}
                              onClick={() => void handleAcceptReturn(ret)}
                            >
                              Onayla ({scanned.length}/{ret.items.length})
                            </button>
                          </form>
                        ) : (
                          <span className="muted" style={{ fontSize: 12 }}>
                            Tamamlandı
                          </span>
                        )}
                      </td>
                    )}
                  </tr>
                );
              })}
              {returns.length === 0 && (
                <tr>
                  <td colSpan={canHandover ? 7 : 6} className="muted" style={{ textAlign: 'center', padding: 20 }}>
                    Henüz gün sonu iade fişi oluşturulmamış.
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
