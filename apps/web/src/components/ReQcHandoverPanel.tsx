import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { UNIT_STATUS_TR } from '../types';

interface StaffMember {
  id: string;
  fullName: string;
  roles: string[];
}

interface LookedUpUnit {
  id: string;
  erpSerial: string;
  barcodeCode: string | null;
  status: string;
  qcGrade: string | null;
  productName: string;
  locationCode: string | null;
}

interface ReQcHandoverPanelProps {
  onSent: (message: string) => void;
}

/**
 * Raftaki bir cihazı barkodla okutup KK personeline teslim fişi ile yeniden KK'ye gönderir.
 * Teslim, KK personelinin cihazları okutup onaylamasıyla tamamlanır (mevcut teslim akışı).
 */
export function ReQcHandoverPanel({ onSent }: ReQcHandoverPanelProps) {
  const qc = useQueryClient();
  const [code, setCode] = useState('');
  const [units, setUnits] = useState<LookedUpUnit[]>([]);
  const [handedOverToId, setHandedOverToId] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const managersQ = useQuery({
    queryKey: ['staff-qc-manage'],
    queryFn: () => api<StaffMember[]>('/workflow/staff?permission=qc.manage'),
  });

  const scan = async (e: FormEvent) => {
    e.preventDefault();
    const clean = code.trim();
    if (!clean) return;
    setError('');
    try {
      const unit = await api<LookedUpUnit>(`/qc/transfers/lookup-unit?code=${encodeURIComponent(clean)}`);
      if (units.some((u) => u.id === unit.id)) {
        setError(`${unit.erpSerial} zaten listede.`);
      } else {
        setUnits((prev) => [unit, ...prev]);
      }
      setCode('');
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!handedOverToId || units.length === 0) return;
    setBusy(true);
    setError('');
    try {
      const res = await api<{ transferNo: string }>('/qc/transfers', {
        method: 'POST',
        body: JSON.stringify({
          handedOverToId,
          unitIds: units.map((u) => u.id),
          note: note.trim() || undefined,
        }),
      });
      for (const key of ['units', 'qc-candidates', 'qc-transfers']) {
        qc.invalidateQueries({ queryKey: [key] });
      }
      setUnits([]);
      setNote('');
      onSent(
        `${res.transferNo} numaralı teslim fişi oluşturuldu. KK personeli cihazları okutup teslim aldığında yeniden KK kuyruğuna alınır.`,
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="card flush" style={{ marginBottom: 14 }}>
      <div className="card-header">
        <div>
          <h2 className="card-title">Yeniden Kalite Kontrole Gönder</h2>
          <p className="card-desc">
            Cihazın barkodunu okutun, KK personelini seçin ve teslim fişi oluşturun. Cihazı fiziksel olarak KK personeline
            verin; personel okutup teslim aldığında cihaz tekrar KK kuyruğuna girer.
          </p>
        </div>
        <span className="badge neutral">{units.length} cihaz</span>
      </div>

      <div style={{ padding: '16px 20px', display: 'grid', gap: 12 }}>
        <form onSubmit={scan} className="toolbar" style={{ marginBottom: 0 }}>
          <input
            placeholder="Cihaz barkodunu veya ERP seri numarasını okutun…"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            style={{ flex: 1, fontSize: 14, padding: '8px 12px' }}
            autoFocus
          />
          <button type="submit" disabled={!code.trim()}>
            Listeye Ekle
          </button>
        </form>

        {units.length > 0 && (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>ERP Seri No</th>
                  <th>Ürün</th>
                  <th>Durum</th>
                  <th>Derece</th>
                  <th>Lokasyon</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {units.map((u) => (
                  <tr key={u.id}>
                    <td>
                      <span className="code-pill">{u.erpSerial}</span>
                    </td>
                    <td>{u.productName}</td>
                    <td>{UNIT_STATUS_TR[u.status] ?? u.status}</td>
                    <td>{u.qcGrade ?? '—'}</td>
                    <td>{u.locationCode ?? '—'}</td>
                    <td>
                      <button
                        type="button"
                        className="sm"
                        onClick={() => setUnits((prev) => prev.filter((x) => x.id !== u.id))}
                      >
                        Kaldır
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <form onSubmit={submit} className="row" style={{ alignItems: 'flex-end' }}>
          <div className="field" style={{ marginBottom: 0 }}>
            <label>KK Personeli *</label>
            <select value={handedOverToId} onChange={(e) => setHandedOverToId(e.target.value)} required>
              <option value="">KK personeli seçin…</option>
              {managersQ.data?.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.fullName} ({s.roles.join(', ')})
                </option>
              ))}
            </select>
          </div>
          <div className="field" style={{ marginBottom: 0 }}>
            <label>Not (Opsiyonel)</label>
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Örn. Servis dönüşü, yeniden muayene…"
            />
          </div>
          <div>
            <button className="primary" disabled={busy || units.length === 0 || !handedOverToId}>
              Teslim Fişi Oluştur ({units.length})
            </button>
          </div>
        </form>

        {error && <div className="error">{error}</div>}
      </div>
    </div>
  );
}
