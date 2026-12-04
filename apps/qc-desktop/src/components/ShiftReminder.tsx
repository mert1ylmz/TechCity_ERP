import { useEffect, useState } from 'react';
import { MyPerformance } from '../qcTypes';

const REMIND_BEFORE_MS = 30 * 60_000;

/**
 * Ürün gün aşırı personelde kalamaz: önceki günden kalan ürün varsa kırmızı uyarı,
 * paydosa 30 dk kala elinde açık ürün varsa hatırlatma gösterir.
 */
export function ShiftReminder({
  today,
  onGoInventory,
}: {
  today: MyPerformance['today'] | undefined;
  onGoInventory: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(t);
  }, []);

  if (!today) return null;

  if (today.overnightUnits.length > 0) {
    const serials = today.overnightUnits.map((u) => u.erpSerial).join(', ');
    return (
      <div className="shift-reminder danger" role="alert">
        <div>
          <strong>Önceki günden elinde kalan {today.overnightUnits.length} ürün var.</strong> Ürünler gün sonunda depoya iade
          edilmelidir: <span className="mono">{serials}</span>
        </div>
        <button type="button" className="btn sm danger" onClick={onGoInventory}>
          Envanterime git
        </button>
      </div>
    );
  }

  const shiftEnd = today.shiftEnd ? Date.parse(today.shiftEnd) : null;
  if (shiftEnd && today.openUnitCount > 0 && now >= shiftEnd - REMIND_BEFORE_MS && now < shiftEnd + 2 * 3_600_000) {
    const mins = Math.max(0, Math.round((shiftEnd - now) / 60_000));
    return (
      <div className="shift-reminder warn" role="status">
        <div>
          <strong>{mins > 0 ? `Paydosa ${mins} dk kaldı.` : 'Paydos saati geçti.'}</strong> Elindeki {today.openUnitCount} ürünü
          bitir veya gün sonunda depoya iade et.
        </div>
        <button type="button" className="btn sm warn" onClick={onGoInventory}>
          Gün sonu iade
        </button>
      </div>
    );
  }
  return null;
}
