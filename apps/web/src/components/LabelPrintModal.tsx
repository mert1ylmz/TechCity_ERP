import { useEffect, useState } from 'react';
import { tokens } from '../api';
import { encodeCode128B } from '../utils/code128';
import {
  AgentPrinterInfo,
  checkPrintAgentHealth,
  DirectPrinterConfig,
  fetchAgentPrinters,
  formatClientLabelName,
  getDirectPrinterConfig,
  PrinterProtocol,
  saveDirectPrinterConfig,
  sendLabelsToLocalPrinter,
} from '../utils/directPrint';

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
  originCountry?: string;
  channelLabel?: string;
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
          <div class="serial">${escapeHtml(l.erpSerial)}${l.originCountry ? ` · Menşei: ${escapeHtml(l.originCountry)}` : ''}${l.channelLabel ? ` · ${escapeHtml(l.channelLabel)}` : ''}</div>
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
  body { font-family: Arial, Helvetica, sans-serif; color: #000; background: #fff; }
  .label {
    width: 50mm;
    height: 30mm;
    padding: 1mm 1.8mm;
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: space-between;
    text-align: center;
    page-break-after: always;
    overflow: hidden;
  }
  .label:last-child { page-break-after: auto; }
  .top-row {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 1mm;
  }
  .name {
    flex: 1;
    font-size: 7.2pt;
    font-weight: 700;
    line-height: 1.1;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .grade-box {
    background: #000;
    color: #fff;
    font-size: 8pt;
    font-weight: 800;
    line-height: 1;
    padding: 0.6mm 1.2mm;
    border-radius: 0.6mm;
    flex-shrink: 0;
  }
  .bc-row {
    width: 100%;
    display: flex;
    align-items: center;
    justify-content: center;
  }
  .svg-wrap { width: 92%; max-width: 45mm; height: 5.4mm; }
  .svg-wrap svg { width: 100%; height: 100%; display: block; shape-rendering: crispEdges; }
  .num {
    font-size: 6.5pt;
    font-weight: 600;
    font-family: ui-monospace, monospace;
    line-height: 1;
  }
  .serial {
    font-size: 8pt;
    font-weight: 700;
    font-family: ui-monospace, monospace;
    letter-spacing: 0.5px;
    line-height: 1;
  }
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

export function printLabelsDirectly(labels: PrintableLabel[], onAfterPrint?: () => void): boolean {
  if (!labels.length) return false;
  const cfg = getDirectPrinterConfig();
  if (cfg.enabled && cfg.printerName) {
    void sendLabelsToLocalPrinter(labels, cfg)
      .then(() => {
        window.focus();
        onAfterPrint?.();
      })
      .catch((err) => {
        console.warn('[Direkt USB Yazıcı] Köprüye gönderilemedi, tarayıcı önizlemeye düşülüyor:', err);
        triggerBrowserPrint(labels, onAfterPrint);
      });
    return true;
  }
  return triggerBrowserPrint(labels, onAfterPrint);
}

export function DirectPrinterSettingsPanel({ compact = false }: { compact?: boolean }) {
  const [cfg, setCfg] = useState<DirectPrinterConfig>(() => getDirectPrinterConfig());
  const [agentOnline, setAgentOnline] = useState<boolean | null>(null);
  const [agentPlatform, setAgentPlatform] = useState<string>('');
  const [printers, setPrinters] = useState<AgentPrinterInfo[]>([]);
  const [scanning, setScanning] = useState(false);
  const [testing, setTesting] = useState(false);
  const [msg, setMsg] = useState('');
  const [err, setErr] = useState('');

  const scanPrinters = async (urlOverride?: string) => {
    setScanning(true);
    setErr('');
    setMsg('');
    const targetUrl = urlOverride ?? cfg.agentUrl;
    const health = await checkPrintAgentHealth(targetUrl);
    setAgentOnline(health.ok);
    setAgentPlatform(health.platform || '');
    if (!health.ok) {
      setScanning(false);
      setErr('Yerel Yazıcı Köprüsü (tools/print-agent) çalışmıyor. Bilgisayarda start-windows.bat / start-linux-mac.sh başlatın.');
      return;
    }
    const res = await fetchAgentPrinters(targetUrl);
    setScanning(false);
    if (!res.ok) {
      setErr(res.error || 'Yazıcılar okunamadı.');
      return;
    }
    setPrinters(res.printers);
    if (res.printers.length === 0) {
      setMsg('Köprü açık ancak sistemde kurulu yazıcı bulunamadı.');
      return;
    }
    // Eğer henüz yazıcı seçilmemişse ilk uygun Zjiang / Zebra veya varsayılan yazıcıyı otomatik öner
    if (!cfg.printerName) {
      const preferred =
        res.printers.find((p) => /zjiang|pos-?9210|zebra|zd421/i.test(p.name)) ||
        res.printers.find((p) => p.isDefault) ||
        res.printers[0];
      if (preferred) {
        const next = saveDirectPrinterConfig({
          ...cfg,
          printerName: preferred.name,
          protocol: preferred.suggestedProtocol,
        });
        setCfg(next);
      }
    }
    setMsg(`${res.printers.length} yazıcı bulundu.`);
  };

  useEffect(() => {
    void scanPrinters();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const updateCfg = (patch: Partial<DirectPrinterConfig>) => {
    const next = saveDirectPrinterConfig({ ...cfg, ...patch });
    setCfg(next);
  };

  const handleTestPrint = async () => {
    setTesting(true);
    setErr('');
    setMsg('');
    try {
      await sendLabelsToLocalPrinter(
        [
          {
            unitId: 'test-label',
            erpSerial: '1000099999',
            barcodeCode: '8690000123456',
            productName: 'TechCity USB Direkt Test Etiketi',
          },
        ],
        cfg,
      );
      setMsg(`Test etiketi doğrudan "${cfg.printerName}" (${cfg.protocol.toUpperCase()}) yazıcısına gönderildi.`);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setTesting(false);
    }
  };

  return (
    <div
      style={{
        marginBottom: compact ? 0 : 14,
        padding: '10px 12px',
        borderRadius: 8,
        border: '1px solid var(--border)',
        background: 'var(--surface-subtle)',
      }}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 8 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <strong>🖨️ Direkt USB Sessiz Yazdırma</strong>
          <span
            className="badge"
            style={{
              background: agentOnline ? '#dcfce7' : '#fee2e2',
              color: agentOnline ? '#166534' : '#991b1b',
              fontSize: 11,
            }}
          >
            {agentOnline === null ? 'Kontrol ediliyor…' : agentOnline ? `Köprü Açık (${agentPlatform || 'OK'})` : 'Köprü Kapalı'}
          </span>
        </div>
        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, margin: 0, cursor: 'pointer', fontSize: 12.5, fontWeight: 600 }}>
          <input
            type="checkbox"
            checked={cfg.enabled}
            onChange={(e) => updateCfg({ enabled: e.target.checked })}
          />
          Google Print ekranını atla (Direkt USB Bas)
        </label>
      </div>

      {err && <div className="error" style={{ marginBottom: 8, fontSize: 12 }}>{err}</div>}
      {msg && <div style={{ marginBottom: 8, fontSize: 12, color: '#15803d', fontWeight: 600 }}>{msg}</div>}

      <div className="row" style={{ gap: 8 }}>
        <div className="field" style={{ marginBottom: 0 }}>
          <label>Hedef USB Yazıcı</label>
          {printers.length > 0 ? (
            <select
              value={cfg.printerName}
              onChange={(e) => {
                const selectedName = e.target.value;
                const found = printers.find((p) => p.name === selectedName);
                updateCfg({
                  printerName: selectedName,
                  ...(found ? { protocol: found.suggestedProtocol } : {}),
                });
              }}
            >
              <option value="">-- Yazıcı seçin --</option>
              {printers.map((p) => (
                <option key={p.name} value={p.name}>
                  {p.name} {p.isDefault ? '(Varsayılan)' : ''} [{p.suggestedProtocol.toUpperCase()}]
                </option>
              ))}
            </select>
          ) : (
            <input
              value={cfg.printerName}
              placeholder="Örn. Zjiang POS-9210 veya ZDesigner ZD421"
              onChange={(e) => updateCfg({ printerName: e.target.value })}
            />
          )}
        </div>
        <div className="field" style={{ marginBottom: 0 }}>
          <label>Yazıcı Dili / Modeli</label>
          <select
            value={cfg.protocol}
            onChange={(e) => updateCfg({ protocol: e.target.value as PrinterProtocol })}
          >
            <option value="tspl">Zjiang POS-9210 (TSPL)</option>
            <option value="zpl">Zebra ZD421 (ZPL)</option>
          </select>
        </div>
        <div className="field" style={{ marginBottom: 0 }}>
          <label>Köprü Adresi</label>
          <input
            className="mono"
            value={cfg.agentUrl}
            onChange={(e) => updateCfg({ agentUrl: e.target.value })}
          />
        </div>
      </div>

      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 10 }}>
        <button type="button" className="sm" disabled={scanning} onClick={() => scanPrinters()}>
          {scanning ? 'Taranıyor…' : '🔄 Yazıcıları Tara'}
        </button>
        <button type="button" className="sm primary" disabled={testing || !cfg.printerName || !agentOnline} onClick={handleTestPrint}>
          {testing ? 'Gönderiliyor…' : '🏷️ Test Etiketi Bas (50×30 mm)'}
        </button>
      </div>
    </div>
  );
}

export function DirectPrinterSettingsModal({ onClose }: { onClose: () => void }) {
  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label="USB Etiket Yazıcısı Ayarları"
        style={{ width: 'min(620px, 95vw)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <h2>USB Etiket Yazıcısı Ayarları (Google Print Olmadan)</h2>
        <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
          Depo bilgisayarında <code>tools/print-agent/start-windows.bat</code> (Windows) veya{' '}
          <code>start-linux-mac.sh</code> (Linux) köprüsünü çalıştırın. Aktif olduğunda okuttuğunuz her barkod tarayıcı yazdırma penceresi açılmadan doğrudan seçili USB yazıcıya gider.
        </p>
        <DirectPrinterSettingsPanel compact />
        <div className="modal-actions">
          <button type="button" className="primary" onClick={onClose}>
            Tamam
          </button>
        </div>
      </div>
    </div>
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

  // Pixa benzeri akış: Direkt USB açıksa yerel köprüye basar, değilse tarayıcı yazdırma önizlemesini açar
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
      const res = await fetch(`/api/receiving/labels/${kind}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(tokens.access ? { Authorization: `Bearer ${tokens.access}` } : {}),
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
      // Windows'ta .zpl medya dosyası olarak açıldığı için .txt olarak indirilir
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
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label="Etiket Yazdır"
        style={{ width: 'min(640px, 95vw)', maxHeight: '90vh', overflowY: 'auto' }}
        onClick={(e) => e.stopPropagation()}
      >
        <h2>50×30 mm Etiket Baskısı ({labels.length} adet)</h2>
        <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
          <strong>Yazdır (Önizleme)</strong> butonu doğrudan tarayıcı yazdırma ekranını açar; buradan USB ile bağlı{' '}
          <strong>Zebra ZD421</strong> veya <strong>Zjiang POS-9210</strong> yazıcısını seçebilirsiniz.
        </p>

        {err && <div className="error">{err}</div>}
        {directMsg && <div className="success" style={{ marginBottom: 12 }}>{directMsg}</div>}

        <DirectPrinterSettingsPanel />

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
          {cfg.printerName && (
            <button type="button" className="primary" disabled={busy} onClick={handleDirectUsbPrint}>
              ⚡ Direkt USB Yazdır ({cfg.printerName} · {cfg.protocol.toUpperCase()})
            </button>
          )}
          <button type="button" className={cfg.printerName ? '' : 'primary'} onClick={handleBrowserPrint}>
            Tarayıcı Önizleme (Google Print 50×30 mm)
          </button>
          <button disabled={busy} onClick={() => downloadRaw('zpl')}>
            Zebra ZD421 ZPL (.txt İndir)
          </button>
          <button disabled={busy} onClick={() => downloadRaw('tspl')}>
            Zjiang POS-9210 TSPL (.txt İndir)
          </button>
        </div>

        <label style={{ marginBottom: 8 }}>Etiket Önizleme (İlk {Math.min(labels.length, 6)} adet)</label>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(185px, 1fr))', gap: 12 }}>
          {labels.slice(0, 6).map((l) => (
            <div
              key={l.unitId}
              style={{
                width: '50mm',
                height: '30mm',
                padding: '1mm 1.8mm',
                border: '1px dashed var(--border-strong)',
                borderRadius: 4,
                background: '#fff',
                color: '#000',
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
                      background: '#000',
                      color: '#fff',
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
              <div style={{ fontSize: 9.5, fontWeight: 700, fontFamily: 'monospace', letterSpacing: 0.3, lineHeight: 1 }}>
                {l.erpSerial}
                {l.originCountry ? ` · Menşei: ${l.originCountry}` : ''}
                {l.channelLabel ? ` · ${l.channelLabel}` : ''}
              </div>
            </div>
          ))}
        </div>

        <div className="modal-actions">
          <button type="button" onClick={onClose}>
            Kapat
          </button>
        </div>
      </div>
    </div>
  );
}
