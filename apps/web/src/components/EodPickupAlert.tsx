import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { useUiFeedback } from '../context/UiFeedbackContext';

interface EodPickupAlertData {
  active: boolean;
  dayKey: string;
  shiftEnd: string | null;
  minutesLeft: number | null;
  staff: Array<{ userId: string; fullName: string; units: Array<{ erpSerial: string; productName: string }> }>;
}

const SEEN_KEY = 'tc_eod_pickup_seen_day';

/**
 * Depo görevlileri için: KK mesaisinin bitimine 10 dk kala, elinde ürün kalan KK personelini
 * toplamaları için uyarır. İlk görünümde toast + ses; ürünler toplanana kadar üstte banner kalır.
 */
export function EodPickupAlert() {
  const { toast } = useUiFeedback();
  const navigate = useNavigate();
  const [dismissedDay, setDismissedDay] = useState<string | null>(null);
  const notifiedRef = useRef(false);

  const alertQ = useQuery({
    queryKey: ['qc-eod-pickup-alert'],
    queryFn: () => api<EodPickupAlertData>('/qc/eod-pickup-alert'),
    refetchInterval: 30_000,
    refetchIntervalInBackground: true,
  });
  const data = alertQ.data;

  useEffect(() => {
    if (!data?.active || notifiedRef.current) return;
    let alreadySeen = false;
    try {
      alreadySeen = localStorage.getItem(SEEN_KEY) === data.dayKey;
    } catch {
      /* depolama kapalı: bildirim her oturumda bir kez gösterilir */
    }
    notifiedRef.current = true;
    if (alreadySeen) return;
    try {
      localStorage.setItem(SEEN_KEY, data.dayKey);
    } catch {
      /* yoksay */
    }
    const total = data.staff.reduce((n, s) => n + s.units.length, 0);
    toast(`Mesai bitimine ${data.minutesLeft} dk kaldı: KK personelinde ${total} ürün var, toplamanız gerekiyor.`, 'info');
    try {
      const ctx = new AudioContext();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = 880;
      gain.gain.value = 0.08;
      osc.connect(gain).connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.35);
      osc.onended = () => void ctx.close();
    } catch {
      /* ses çalınamadı */
    }
  }, [data, toast]);

  if (!data?.active || dismissedDay === data.dayKey) return null;
  const total = data.staff.reduce((n, s) => n + s.units.length, 0);
  const left = data.minutesLeft ?? 0;

  return (
    <div className="eod-pickup-alert" role="alert">
      <div style={{ minWidth: 0 }}>
        <strong>
          {left > 0 ? `Mesai bitimine ${left} dk kaldı.` : 'Mesai bitti.'} KK personelinin elinde {total} ürün var — toplayıp rafa alın.
        </strong>
        <ul className="eod-pickup-list">
          {data.staff.map((s) => (
            <li key={s.userId}>
              <span>{s.fullName}</span>
              <span className="muted"> · {s.units.length} ürün</span>
              <span className="mono eod-pickup-serials"> {s.units.map((u) => u.erpSerial).join(', ')}</span>
            </li>
          ))}
        </ul>
      </div>
      <div style={{ display: 'flex', gap: 8, flexShrink: 0 }}>
        <button type="button" className="sm primary" onClick={() => navigate('/kalite-kontrol')}>
          Kalite Kontrol&apos;e git
        </button>
        <button type="button" className="sm secondary" onClick={() => setDismissedDay(data.dayKey)}>
          Gizle
        </button>
      </div>
    </div>
  );
}
