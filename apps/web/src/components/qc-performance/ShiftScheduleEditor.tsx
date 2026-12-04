import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api';
import { formatDateTime } from './format';
import type { QcDayDef, QcWeekDef } from './types';

const DAY_NAMES = ['Pazar', 'Pazartesi', 'Salı', 'Çarşamba', 'Perşembe', 'Cuma', 'Cumartesi'];
const DAY_ORDER = ['1', '2', '3', '4', '5', '6', '0'];

interface ShiftScheduleResponse {
  current: { week: QcWeekDef; effectiveFrom: string | null; isDefault: boolean };
  upcoming: Array<{ week: QcWeekDef; effectiveFrom: string }>;
  history: Array<{ id: string; effectiveFrom: string; note: string | null; createdAt: string; createdByName: string | null }>;
}

/** İstanbul (UTC+3) yerel gün anahtarı. */
function localDayKey(ms: number): string {
  return new Date(ms + 3 * 3_600_000).toISOString().slice(0, 10);
}

function todayKey(): string {
  return localDayKey(Date.now());
}

export function ShiftScheduleEditor({ onSaved }: { onSaved: (msg: string) => void }) {
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['qc-shift-schedule'],
    queryFn: () => api<ShiftScheduleResponse>('/qc/analytics/shift-schedule'),
  });
  const [week, setWeek] = useState<QcWeekDef | null>(null);
  const [effectiveFrom, setEffectiveFrom] = useState(todayKey());
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (q.data && !week) setWeek(JSON.parse(JSON.stringify(q.data.current.week)) as QcWeekDef);
  }, [q.data, week]);

  const saveMut = useMutation({
    mutationFn: () =>
      api('/qc/analytics/shift-schedule', {
        method: 'PUT',
        body: JSON.stringify({ week, effectiveFrom, note: note || undefined }),
      }),
    onSuccess: () => {
      setError(null);
      setNote('');
      qc.invalidateQueries({ queryKey: ['qc-shift-schedule'] });
      qc.invalidateQueries({ queryKey: ['qc-analytics-performance'] });
      onSaved(`Mesai takvimi ${effectiveFrom} tarihinden itibaren geçerli olacak şekilde kaydedildi.`);
    },
    onError: (e: Error) => setError(e.message),
  });

  if (!week) return <div className="muted">Mesai takvimi yükleniyor…</div>;

  const setDay = (key: string, day: QcDayDef | null) => setWeek({ ...week, [key]: day });

  return (
    <div style={{ display: 'grid', gap: 12 }}>
      {q.data?.current.isDefault && (
        <div className="muted" style={{ fontSize: 12 }}>
          Henüz kaydedilmiş takvim yok; varsayılan takvim kullanılıyor. Mesai başlangıç saati (09:00) varsayımdır — gerçek saati girip kaydedin.
        </div>
      )}
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Gün</th>
              <th>Çalışılır</th>
              <th>Mesai başlangıç</th>
              <th>Paydos</th>
              <th>Molalar (başlangıç–bitiş · açıklama)</th>
            </tr>
          </thead>
          <tbody>
            {DAY_ORDER.map((key) => {
              const day = week[key];
              return (
                <tr key={key}>
                  <td><strong>{DAY_NAMES[Number(key)]}</strong></td>
                  <td>
                    <input
                      type="checkbox"
                      checked={!!day}
                      aria-label={`${DAY_NAMES[Number(key)]} çalışılır`}
                      onChange={(e) => setDay(key, e.target.checked ? { start: '09:00', end: '18:05', breaks: [] } : null)}
                    />
                  </td>
                  <td>
                    {day && (
                      <input type="time" value={day.start} onChange={(e) => setDay(key, { ...day, start: e.target.value })} style={{ width: 110 }} />
                    )}
                  </td>
                  <td>
                    {day && (
                      <input type="time" value={day.end} onChange={(e) => setDay(key, { ...day, end: e.target.value })} style={{ width: 110 }} />
                    )}
                  </td>
                  <td>
                    {day && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        {day.breaks.map((b, i) => (
                          <div key={i} style={{ display: 'flex', gap: 4, alignItems: 'center', flexWrap: 'wrap' }}>
                            <input
                              type="time"
                              value={b.start}
                              style={{ width: 100 }}
                              onChange={(e) => setDay(key, { ...day, breaks: day.breaks.map((x, j) => (j === i ? { ...x, start: e.target.value } : x)) })}
                            />
                            <span>–</span>
                            <input
                              type="time"
                              value={b.end}
                              style={{ width: 100 }}
                              onChange={(e) => setDay(key, { ...day, breaks: day.breaks.map((x, j) => (j === i ? { ...x, end: e.target.value } : x)) })}
                            />
                            <input
                              placeholder="Çay / Öğle"
                              value={b.label ?? ''}
                              style={{ width: 110 }}
                              onChange={(e) => setDay(key, { ...day, breaks: day.breaks.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })}
                            />
                            <button type="button" className="sm" onClick={() => setDay(key, { ...day, breaks: day.breaks.filter((_, j) => j !== i) })}>
                              Sil
                            </button>
                          </div>
                        ))}
                        <div>
                          <button type="button" className="sm" onClick={() => setDay(key, { ...day, breaks: [...day.breaks, { start: '12:00', end: '12:10', label: '' }] })}>
                            + Mola ekle
                          </button>
                        </div>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <label style={{ fontSize: 12.5 }}>
          Geçerlilik başlangıcı{' '}
          <input type="date" value={effectiveFrom} min={todayKey()} onChange={(e) => setEffectiveFrom(e.target.value)} />
        </label>
        <input placeholder="Not (ör. Ramazan mesaisi)" value={note} onChange={(e) => setNote(e.target.value)} style={{ flex: '1 1 200px', maxWidth: 320 }} />
        <button type="button" className="primary" disabled={saveMut.isPending} onClick={() => saveMut.mutate()}>
          {saveMut.isPending ? 'Kaydediliyor…' : 'Takvimi Kaydet'}
        </button>
      </div>
      <div className="muted" style={{ fontSize: 12 }}>
        Değişiklik yeni bir sürüm olarak kaydedilir; geçmiş günler kendi tarihlerindeki takvimle hesaplanmaya devam eder.
      </div>
      {error && <div className="error">{error}</div>}
      {(q.data?.history.length ?? 0) > 0 && (
        <div>
          <h4 style={{ margin: '6px 0' }}>Takvim değişiklik geçmişi</h4>
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 12.5 }}>
            {q.data!.history.map((h) => (
              <li key={h.id}>
                {localDayKey(Date.parse(h.effectiveFrom))} itibarıyla · {h.createdByName ?? '—'} ({formatDateTime(h.createdAt)}){h.note ? ` · ${h.note}` : ''}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
