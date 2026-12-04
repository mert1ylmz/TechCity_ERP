import { FormEvent, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api';
import {
  formatDateTime,
  REASON_LABELS,
  RESPONSIBILITY_LABELS,
  SOURCE_LABELS,
  VERIFICATION_LABELS,
} from './format';
import type { ReworkRow } from './types';

interface ReturnRow {
  unitId: string;
  erpSerial: string;
  productName: string;
  status: string;
  qcGrade: string | null;
  inspectorName: string;
  returnReason: string;
  blameType: 'CUSTOMER_PREFERENCE' | 'QC_OVERSIGHT' | 'OTHER';
  returnedAt: string;
}

const VERIFICATION_BADGE: Record<string, string> = { PENDING: 'warning', VERIFIED: 'success', REJECTED: 'neutral' };

export function ReworkPanel({ days, onMessage }: { days: string; onMessage: (kind: 'ok' | 'err', text: string) => void }) {
  const qc = useQueryClient();
  const [onlyPending, setOnlyPending] = useState(false);
  const [form, setForm] = useState({ erpSerial: '', reason: 'UNREPORTED_DEFECT', responsibilityType: 'UNDETERMINED', note: '' });

  const reworksQ = useQuery({
    queryKey: ['qc-reworks', days],
    queryFn: () => api<ReworkRow[]>(`/qc/analytics/reworks?days=${days}`),
  });
  const returnsQ = useQuery({
    queryKey: ['qc-returns-analysis'],
    queryFn: () => api<ReturnRow[]>('/qc/returns-analysis'),
  });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['qc-reworks'] });
    qc.invalidateQueries({ queryKey: ['qc-returns-analysis'] });
    qc.invalidateQueries({ queryKey: ['qc-analytics-performance'] });
  };

  const updateMut = useMutation({
    mutationFn: ({ id, body }: { id: string; body: Record<string, unknown> }) =>
      api(`/qc/analytics/reworks/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
    onSuccess: () => {
      refresh();
      onMessage('ok', 'Tekrar işlem kaydı güncellendi.');
    },
    onError: (e: Error) => onMessage('err', e.message),
  });

  const createMut = useMutation({
    mutationFn: () =>
      api('/qc/analytics/reworks', {
        method: 'POST',
        body: JSON.stringify({ ...form, note: form.note || undefined }),
      }),
    onSuccess: () => {
      refresh();
      setForm({ ...form, erpSerial: '', note: '' });
      onMessage('ok', 'Tekrar işlem kaydı oluşturuldu (doğrulama bekliyor).');
    },
    onError: (e: Error) => onMessage('err', e.message),
  });

  const classifyMut = useMutation({
    mutationFn: ({ unitId, blameType }: { unitId: string; blameType: ReturnRow['blameType'] }) =>
      api(`/qc/returns-analysis/${unitId}/classify`, { method: 'PATCH', body: JSON.stringify({ blameType }) }),
    onSuccess: () => {
      refresh();
      onMessage('ok', 'İade sınıflandırıldı; tekrar işlem kaydı doğrulama bekliyor.');
    },
    onError: (e: Error) => onMessage('err', e.message),
  });

  const rows = (reworksQ.data ?? []).filter((r) => !onlyPending || r.verification === 'PENDING');
  const unclassified = (returnsQ.data ?? []).filter((r) => r.blameType === 'OTHER');

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (form.erpSerial.trim()) createMut.mutate();
  };

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div className="card flush" style={{ minWidth: 0, marginBottom: 0 }}>
        <div className="card-header" style={{ flexWrap: 'wrap', gap: 10 }}>
          <div style={{ minWidth: 0, flex: '1 1 300px' }}>
            <h2>Tekrar İşlem &amp; Sorumluluk Kayıtları ({rows.length})</h2>
            <div className="muted" style={{ fontSize: 12 }}>
              Personel hatası oranına yalnızca sorumluluğu <strong>Personel</strong> olan ve <strong>doğrulanmış</strong> kayıtlar girer. Derece düzeltmeleri ve iadeler otomatik olarak burada açılır.
            </div>
          </div>
          <label style={{ fontSize: 12.5, display: 'inline-flex', gap: 6, alignItems: 'center' }}>
            <input type="checkbox" checked={onlyPending} onChange={(e) => setOnlyPending(e.target.checked)} />
            Yalnızca doğrulama bekleyenler
          </label>
        </div>
        <form onSubmit={submit} style={{ display: 'flex', gap: 6, flexWrap: 'wrap', padding: '0 16px 12px' }}>
          <input placeholder="ERP seri no" value={form.erpSerial} onChange={(e) => setForm({ ...form, erpSerial: e.target.value })} style={{ width: 140 }} />
          <select value={form.reason} onChange={(e) => setForm({ ...form, reason: e.target.value })} aria-label="Tekrar işlem nedeni">
            {Object.entries(REASON_LABELS).map(([k, v]) => (
              <option key={k} value={k}>{v}</option>
            ))}
          </select>
          <select value={form.responsibilityType} onChange={(e) => setForm({ ...form, responsibilityType: e.target.value })} aria-label="Sorumluluk">
            {Object.entries(RESPONSIBILITY_LABELS).map(([k, v]) => (
              <option key={k} value={k}>Sorumluluk: {v}</option>
            ))}
          </select>
          <input placeholder="Açıklama / kanıt notu" value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} style={{ flex: '1 1 200px' }} />
          <button type="submit" className="sm primary" disabled={!form.erpSerial.trim() || createMut.isPending}>
            Tekrar işlem kaydı aç
          </button>
        </form>
        <div className="table-scroll" style={{ maxHeight: 520, overflowY: 'auto' }}>
          <table>
            <thead>
              <tr>
                <th>Tarih</th>
                <th>ERP Seri / Ürün</th>
                <th>Kaynak &amp; Neden</th>
                <th>İlk işlem</th>
                <th>Yeniden kontrol</th>
                <th>Sorumluluk</th>
                <th>Doğrulama</th>
                <th>Not</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id}>
                  <td style={{ whiteSpace: 'nowrap' }}>{formatDateTime(r.reworkAt)}</td>
                  <td>
                    <span className="code-pill">{r.erpSerial}</span>
                    <div style={{ fontSize: 12 }}>{r.productName}</div>
                  </td>
                  <td>
                    <div className="muted" style={{ fontSize: 11 }}>{SOURCE_LABELS[r.source]}</div>
                    <select
                      value={r.reason}
                      aria-label="Neden"
                      onChange={(e) => updateMut.mutate({ id: r.id, body: { reason: e.target.value } })}
                      style={{ maxWidth: 190 }}
                    >
                      {Object.entries(REASON_LABELS).map(([k, v]) => (
                        <option key={k} value={k}>{v}</option>
                      ))}
                    </select>
                  </td>
                  <td>
                    <strong>{r.originalInspectorName ?? '—'}</strong>
                    <div className="muted" style={{ fontSize: 11 }}>
                      Derece: {r.originalGrade ?? '—'} · {formatDateTime(r.originalCompletedAt)}
                    </div>
                  </td>
                  <td>
                    {r.reworkInspectorName ?? '—'}
                    {r.reworkGrade && <div className="muted" style={{ fontSize: 11 }}>Yeni derece: {r.reworkGrade}</div>}
                  </td>
                  <td>
                    <select
                      value={r.responsibilityType}
                      aria-label="Sorumluluk"
                      onChange={(e) => updateMut.mutate({ id: r.id, body: { responsibilityType: e.target.value } })}
                    >
                      {Object.entries(RESPONSIBILITY_LABELS).map(([k, v]) => (
                        <option key={k} value={k}>{v}</option>
                      ))}
                    </select>
                    {r.responsibilityType === 'STAFF' && (
                      <div className="muted" style={{ fontSize: 11 }}>Aday: {r.responsibleUserName ?? 'belirlenemedi'}</div>
                    )}
                  </td>
                  <td>
                    <span className={`badge ${VERIFICATION_BADGE[r.verification]}`}>{VERIFICATION_LABELS[r.verification]}</span>
                    {r.verifiedByName && (
                      <div className="muted" style={{ fontSize: 11 }}>{r.verifiedByName} · {formatDateTime(r.verifiedAt)}</div>
                    )}
                    {r.verification === 'PENDING' ? (
                      <div style={{ display: 'flex', gap: 4, marginTop: 4 }}>
                        <button type="button" className="sm primary" onClick={() => updateMut.mutate({ id: r.id, body: { verification: 'VERIFIED' } })}>
                          Doğrula
                        </button>
                        <button type="button" className="sm" onClick={() => updateMut.mutate({ id: r.id, body: { verification: 'REJECTED' } })}>
                          Reddet
                        </button>
                      </div>
                    ) : (
                      <button type="button" className="sm" style={{ marginTop: 4 }} onClick={() => updateMut.mutate({ id: r.id, body: { verification: 'PENDING' } })}>
                        Geri al
                      </button>
                    )}
                  </td>
                  <td style={{ fontSize: 12, maxWidth: 220 }}>{r.note ?? '—'}</td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr>
                  <td colSpan={8} className="muted" style={{ textAlign: 'center', padding: 18 }}>
                    {reworksQ.isLoading ? 'Yükleniyor…' : 'Seçili dönemde tekrar işlem kaydı yok.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      <div className="card flush" style={{ minWidth: 0, marginBottom: 0 }}>
        <div className="card-header">
          <div>
            <h2>Sınıflandırılmamış İadeler ({unclassified.length})</h2>
            <div className="muted" style={{ fontSize: 12 }}>
              İade gelen ürünlerde ilk sınıflandırmayı yapın; personel hatası seçimi doğrulama için yukarıdaki listeye düşer.
            </div>
          </div>
        </div>
        <div className="table-scroll" style={{ maxHeight: 320, overflowY: 'auto' }}>
          <table>
            <thead>
              <tr>
                <th>ERP Seri</th>
                <th>Ürün</th>
                <th>Yenileyen KK Personeli</th>
                <th>Derece</th>
                <th>İade notu</th>
                <th>Sınıflandır</th>
              </tr>
            </thead>
            <tbody>
              {unclassified.map((r) => (
                <tr key={r.unitId}>
                  <td className="mono"><strong>{r.erpSerial}</strong></td>
                  <td>{r.productName}</td>
                  <td>{r.inspectorName}</td>
                  <td>{r.qcGrade ?? '—'}</td>
                  <td style={{ fontSize: 12 }}>{r.returnReason}</td>
                  <td>
                    <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                      <button type="button" className="sm" onClick={() => classifyMut.mutate({ unitId: r.unitId, blameType: 'CUSTOMER_PREFERENCE' })}>
                        Müşteri
                      </button>
                      <button type="button" className="sm danger" onClick={() => classifyMut.mutate({ unitId: r.unitId, blameType: 'QC_OVERSIGHT' })}>
                        Personel hatası (doğrulanacak)
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {unclassified.length === 0 && (
                <tr>
                  <td colSpan={6} className="muted" style={{ textAlign: 'center', padding: 14 }}>
                    {returnsQ.isLoading ? 'Yükleniyor…' : 'Sınıflandırılmayı bekleyen iade yok.'}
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
