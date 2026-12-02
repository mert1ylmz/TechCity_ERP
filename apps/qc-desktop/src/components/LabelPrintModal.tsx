import { useEffect, useState } from 'react';
import { getApiBaseUrl, getToken } from '../api';
import { encodeCode128B } from '../utils/code128';
import {
  DirectPrinterConfig,
  formatClientLabelName,
  getDirectPrinterConfig,
  sendLabelsToLocalPrinter,
} from '../utils/directPrint';
import { DirectPrinterSettingsPanel } from './DirectPrinterSettingsPanel';
import { IconDownload, IconPrinter, IconZap } from './Icons';
import { Modal } from './Modal';

export interface PrintableLabel {
  unitId: string;
  erpSerial: string;
  barcodeCode: string;
  productName: string;
  brandName?: string;
  model?: string;
  color?: string;
  grade?: string;
  altCode?: string;
}

function BarcodeSvg({ value, height = '5mm' }: { value: string; height?: string }) {
  const { bars, totalWidth } = encodeCode128B(value);
  return (
    <svg
      viewBox={`0 0 ${totalWidth} 40`}
      preserveAspectRatio="none"
      shapeRendering="crispEdges"
      style={{ width: '100%', height, display: 'block' }}
      aria-label={value}
    >
      <rect x="0" y="0" width={totalWidth} height="40" fill="#ffffff" />
      {bars.map((b, i) => (
        <rect key={i} x={b.x} y="0" width={b.w} height="40" fill="#000000" />
      ))}
    </svg>
  );
}

function escapeHtml(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function buildPrintHtml(labels: PrintableLabel[]): string {
  const pages = labels
    .map((l) => {
      const b1 = encodeCode128B(l.barcodeCode || '-');
      const b2 = encodeCode128B(l.erpSerial);
      const rects1 = b1.bars.map((b) => `<rect x="${b.x}" y="0" width="${b.w}" height="40" fill="#000"/>`).join('');
      const rects2 = b2.bars.map((b) => `<rect x="${b.x}" y="0" width="${b.w}" height="40" fill="#000"/>`).join('');
      const gradeHtml = l.grade ? `<span class="grade-box">${escapeHtml(l.grade.toUpperCase())}</span>` : '';
      const shortName = formatClientLabelName(l, l.grade ? 54 : 64);

      return `
        <div class="label">
          <div class="num">${escapeHtml(l.barcodeCode)}</div>
          <div class="bc-row">
            <div class="svg-wrap"><svg viewBox="0 0 ${b1.totalWidth} 40" preserveAspectRatio="none" shape-rendering="crispEdges"><rect x="0" y="0" width="${b1.totalWidth}" height="40" fill="#fff"/>${rects1}</svg></div>
          </div>
          <div class="top-row">
            <div class="name">${escapeHtml(shortName)}</div>
            ${gradeHtml}
          </div>
          <div class="bc-row">
            <div class="svg-wrap"><svg viewBox="0 0 ${b2.totalWidth} 40" preserveAspectRatio="none" shape-rendering="crispEdges"><rect x="0" y="0" width="${b2.totalWidth}" height="40" fill="#fff"/>${rects2}</svg></div>
          </div>
          <div class="serial">${escapeHtml(l.erpSerial)}</div>
        </div>
      `;
    })
    .join('');

  return `<!doctype html>
<html lang="tr">
<head>
<meta charset="utf-8" />
<title>50x30 mm Etiket Yazdır</title>
<style>
  @page { size: 50mm 30mm; margin: 0; }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: 'Liberation Sans', 'Noto Sans', system-ui, sans-serif; color: #000; background: #fff; }
  .label {
    width: 50mm; height: 30mm; padding: 1mm 1.8mm;
    display: flex; flex-direction: column; align-items: center; justify-content: space-between;
    text-align: center; page-break-after: always; overflow: hidden;
  }
  .label:last-child { page-break-after: auto; }
  .top-row { width: 100%; display: flex; align-items: center; justify-content: center; gap: 1mm; }
  .name { flex: 1; font-size: 7.2pt; font-weight: 700; line-height: 1.1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .grade-box { background: #000; color: #fff; font-size: 8pt; font-weight: 800; line-height: 1; padding: 0.6mm 1.2mm; border-radius: 0.6mm; flex-shrink: 0; }
  .bc-row { width: 100%; display: flex; align-items: center; justify-content: center; }
  .svg-wrap { width: 92%; max-width: 45mm; height: 5.4mm; }
  .svg-wrap svg { width: 100%; height: 100%; display: block; shape-rendering: crispEdges; }
  .num { font-size: 6.5pt; font-weight: 600; font-family: ui-monospace, monospace; line-height: 1; }
  .serial { font-size: 8pt; font-weight: 700; font-family: ui-monospace, monospace; letter-spacing: 0.5px; line-height: 1; }
</style>
</head>
<body>${pages}</body>
</html>`;
}

function triggerBrowserPrint(labels: PrintableLabel[], onAfterPrint?: () => void): boolean {
  if (!labels.length) return false;
  const iframe = document.createElement('iframe');
  iframe.style.position = 'fixed';
  iframe.style.right = '0';
  iframe.style.bottom = '0';
  iframe.style.width = '0';
  iframe.style.height = '0';
  iframe.style.border = '0';
  document.body.appendChild(iframe);

  const doc = iframe.contentWindow?.document;
  if (!doc || !iframe.contentWindow) {
    document.body.removeChild(iframe);
    return false;
  }

  doc.open();
  doc.write(buildPrintHtml(labels));
  doc.close();

  const restoreFocus = () => {
    window.focus();
    onAfterPrint?.();
  };

  iframe.contentWindow.addEventListener('afterprint', restoreFocus, { once: true });

  setTimeout(() => {
    iframe.contentWindow?.focus();
    iframe.contentWindow?.print();
    setTimeout(() => {
      if (document.body.contains(iframe)) document.body.removeChild(iframe);
      restoreFocus();
    }, 1000);
  }, 150);
  return true;
}

export function printLabelsDirectly(
  labels: PrintableLabel[],
  onAfterPrint?: () => void,
  onFallbackNotice?: (reason: string) => void,
): boolean {
  if (!labels.length) return false;
  const cfg = getDirectPrinterConfig();
  if (cfg.enabled && cfg.printerName) {
    void sendLabelsToLocalPrinter(labels, cfg)
      .then(() => {
        window.focus();
        onAfterPrint?.();
      })
      .catch((err) => {
        const reason = err instanceof Error ? err.message : 'Yazıcı köprüsü yanıt vermedi';
        onFallbackNotice?.(`Direkt USB yazdırma başarısız (${reason}). Sistem yazdırma penceresi açılıyor.`);
        triggerBrowserPrint(labels, onAfterPrint);
      });
    return true;
  }
  return triggerBrowserPrint(labels, onAfterPrint);
}

export function DirectPrinterSettingsModal({ onClose }: { onClose: () => void }) {
  return (
    <Modal
      onClose={onClose}
      maxWidth={640}
      width="95%"
      title={
        <>
          <IconPrinter size={18} />
          <span>USB Etiket Yazıcısı Ayarları</span>
        </>
      }
      subtitle="Yerel print-agent köprüsü üzerinden sessiz 50×30 mm barkod baskısı"
    >
      <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
        Bilgisayarda <code className="code-pill">tools/print-agent/start-windows.bat</code> (Windows) veya{' '}
        <code className="code-pill">start-linux-mac.sh</code> (macOS/Linux) köprüsünü çalıştırın. Aktif olduğunda tamamladığınız her muayene etiketi yazdırma penceresi açılmadan doğrudan seçili USB yazıcıya gider.
      </p>
      <DirectPrinterSettingsPanel compact />
      <div className="modal-actions">
        <button type="button" className="btn primary" onClick={onClose}>
          Tamam
        </button>
      </div>
    </Modal>
  );
}

export function LabelPrintModal({ labels, onClose }: { labels: PrintableLabel[]; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [directMsg, setDirectMsg] = useState('');
  const [cfg, setCfg] = useState<DirectPrinterConfig>(() => getDirectPrinterConfig());

  useEffect(() => {
    const sync = () => setCfg(getDirectPrinterConfig());
    window.addEventListener('techcity:printer-config-changed', sync);
    return () => window.removeEventListener('techcity:printer-config-changed', sync);
  }, []);

  const handleBrowserPrint = () => {
    if (!triggerBrowserPrint(labels)) {
      setErr('Yazdırma penceresi başlatılamadı.');
    }
  };

  const handleDirectUsbPrint = async () => {
    setBusy(true);
    setErr('');
    setDirectMsg('');
    try {
      await sendLabelsToLocalPrinter(labels, cfg);
      setDirectMsg(`${labels.length} etiket doğrudan "${cfg.printerName}" yazıcısına gönderildi.`);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const downloadRaw = async (kind: 'zpl' | 'tspl') => {
    setBusy(true);
    setErr('');
    try {
      const token = getToken();
      const res = await fetch(`${getApiBaseUrl()}/receiving/labels/${kind}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ unitIds: labels.map((l) => l.unitId) }),
      });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        const msg = Array.isArray(body.message) ? body.message.join(', ') : body.message;
        throw new Error(msg ? `Etiket verisi oluşturulamadı (${res.status}: ${msg})` : `Etiket verisi oluşturulamadı (HTTP ${res.status})`);
      }
      const text = await res.text();
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `techcity-${kind}-${labels.length}adet.txt`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      onClose={onClose}
      maxWidth={680}
      width="95%"
      title={
        <>
          <IconPrinter size={18} />
          <span>50×30 mm Etiket Baskısı ({labels.length} adet)</span>
        </>
      }
      subtitle="Zebra ZD421 (ZPL) veya Zjiang POS-9210 (TSPL) için yazdırma veya ham komut indirme"
    >
      {err && <div className="error" role="alert">{err}</div>}
      {directMsg && <div className="success">{directMsg}</div>}

      <DirectPrinterSettingsPanel />

      <div className="toolbar" style={{ marginBottom: 16 }}>
        {cfg.printerName && (
          <button type="button" className="btn primary" disabled={busy} onClick={() => void handleDirectUsbPrint()}>
            <IconZap size={15} />
            <span>Direkt USB Yazdır ({cfg.printerName} · {cfg.protocol.toUpperCase()})</span>
          </button>
        )}
        <button type="button" className={cfg.printerName ? 'btn' : 'btn primary'} onClick={handleBrowserPrint}>
          <IconPrinter size={15} />
          <span>Yazdırma Önizleme (50×30 mm)</span>
        </button>
        <button type="button" className="btn secondary" disabled={busy} onClick={() => void downloadRaw('zpl')}>
          <IconDownload size={15} />
          <span>ZPL (.txt)</span>
        </button>
        <button type="button" className="btn secondary" disabled={busy} onClick={() => void downloadRaw('tspl')}>
          <IconDownload size={15} />
          <span>TSPL (.txt)</span>
        </button>
      </div>

      <label style={{ marginBottom: 8 }}>Etiket Önizleme (İlk {Math.min(labels.length, 6)} adet)</label>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(195px, 1fr))', gap: 12 }}>
        {labels.slice(0, 6).map((l) => (
          <div
            key={l.unitId}
            style={{
              width: '50mm',
              height: '30mm',
              padding: '1mm 1.8mm',
              border: '1px dashed var(--border-strong)',
              borderRadius: 4,
              background: '#ffffff',
              color: '#000000',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'space-between',
              textAlign: 'center',
              overflow: 'hidden',
            }}
          >
            <div style={{ fontSize: 8.5, fontWeight: 600, fontFamily: 'monospace', lineHeight: 1 }}>
              {l.barcodeCode}
            </div>
            <div style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <div style={{ width: '92%', maxWidth: '45mm' }}>
                <BarcodeSvg value={l.barcodeCode || '-'} height="5.4mm" />
              </div>
            </div>
            <div style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4 }}>
              <div
                style={{
                  flex: 1,
                  fontSize: 9.5,
                  fontWeight: 700,
                  lineHeight: 1.1,
                  whiteSpace: 'nowrap',
                  overflow: 'hidden',
                  textOverflow: 'ellipsis',
                }}
              >
                {formatClientLabelName(l, l.grade ? 28 : 34)}
              </div>
              {l.grade && (
                <span
                  style={{
                    background: '#000000',
                    color: '#ffffff',
                    fontSize: 9.5,
                    fontWeight: 800,
                    lineHeight: 1,
                    padding: '2px 4px',
                    borderRadius: 2,
                    flexShrink: 0,
                  }}
                >
                  {l.grade.toUpperCase()}
                </span>
              )}
            </div>
            <div style={{ width: '100%', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
              <div style={{ width: '92%', maxWidth: '45mm' }}>
                <BarcodeSvg value={l.erpSerial} height="5.4mm" />
              </div>
            </div>
            <div style={{ fontSize: 10, fontWeight: 700, fontFamily: 'monospace', letterSpacing: 0.5, lineHeight: 1 }}>
              {l.erpSerial}
            </div>
          </div>
        ))}
      </div>

      <div className="modal-actions">
        <button type="button" className="btn" onClick={onClose}>
          Kapat
        </button>
      </div>
    </Modal>
  );
}
