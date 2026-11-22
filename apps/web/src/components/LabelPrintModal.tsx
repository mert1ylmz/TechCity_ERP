import { useState } from 'react';
import { tokens } from '../api';
import { encodeCode128B } from '../utils/code128';

export interface PrintableLabel {
  unitId: string;
  erpSerial: string;
  barcodeCode: string;
  productName: string;
  grade?: string;
  altCode?: string;
}

function BarcodeSvg({ value, height = '6.5mm' }: { value: string; height?: string }) {
  const { bars, totalWidth } = encodeCode128B(value);
  return (
    <svg
      viewBox={`0 0 ${totalWidth} 40`}
      preserveAspectRatio="none"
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

      if (l.altCode) {
        const bAlt = encodeCode128B(l.altCode);
        const rectsAlt = bAlt.bars.map((b) => `<rect x="${b.x}" y="0" width="${b.w}" height="40" fill="#000"/>`).join('');
        return `
          <div class="label label-3">
            <div class="top-row">
              <div class="name name-compact">${escapeHtml(l.productName)}</div>
              ${gradeHtml}
            </div>
            <div class="bc-row">
              <div class="svg-wrap svg-compact"><svg viewBox="0 0 ${bAlt.totalWidth} 40" preserveAspectRatio="none">${rectsAlt}</svg></div>
              <span class="tag tag-compact">A</span>
            </div>
            <div class="num num-compact">${escapeHtml(l.altCode)}</div>
            <div class="bc-row">
              <div class="svg-wrap svg-compact"><svg viewBox="0 0 ${b1.totalWidth} 40" preserveAspectRatio="none">${rects1}</svg></div>
              <span class="tag tag-compact">B</span>
            </div>
            <div class="num num-compact">${escapeHtml(l.barcodeCode)}</div>
            <div class="bc-row">
              <div class="svg-wrap svg-compact"><svg viewBox="0 0 ${b2.totalWidth} 40" preserveAspectRatio="none">${rects2}</svg></div>
              <span class="tag tag-compact">S</span>
            </div>
            <div class="serial serial-compact">${escapeHtml(l.erpSerial)}</div>
          </div>
        `;
      }

      return `
        <div class="label">
          <div class="top-row">
            <div class="name">${escapeHtml(l.productName)}</div>
            ${gradeHtml}
          </div>
          <div class="bc-row">
            <div class="svg-wrap"><svg viewBox="0 0 ${b1.totalWidth} 40" preserveAspectRatio="none">${rects1}</svg></div>
            <span class="tag">B</span>
          </div>
          <div class="num">${escapeHtml(l.barcodeCode)}</div>
          <div class="bc-row">
            <div class="svg-wrap"><svg viewBox="0 0 ${b2.totalWidth} 40" preserveAspectRatio="none">${rects2}</svg></div>
            <span class="tag">S</span>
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
    align-items: flex-start;
    justify-content: space-between;
    gap: 1mm;
  }
  .name {
    flex: 1;
    font-size: 5.8pt;
    font-weight: 700;
    line-height: 1.1;
    max-width: 100%;
    word-break: break-word;
  }
  .grade-box {
    background: #000;
    color: #fff;
    font-size: 8.5pt;
    font-weight: 800;
    line-height: 1;
    padding: 0.7mm 1.4mm;
    border-radius: 0.6mm;
    flex-shrink: 0;
  }
  .bc-row {
    width: 100%;
    display: flex;
    align-items: center;
    gap: 1.5mm;
  }
  .svg-wrap { flex: 1; height: 5.2mm; }
  .svg-wrap svg { width: 100%; height: 100%; display: block; }
  .tag {
    font-size: 8pt;
    font-weight: 800;
    width: 3.5mm;
    text-align: center;
  }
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
  .label-3 { padding: 0.6mm 1.5mm; }
  .name-compact { font-size: 5.2pt; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .svg-compact { height: 3.3mm; }
  .tag-compact { font-size: 6.5pt; width: 3mm; }
  .num-compact { font-size: 5.4pt; }
  .serial-compact { font-size: 6.5pt; }
</style>
</head>
<body>${pages}</body>
</html>`;
}

export function LabelPrintModal({ labels, onClose }: { labels: PrintableLabel[]; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  // Pixa benzeri akış: Gizli iframe üzerinden doğrudan Google Chrome yazdırma önizlemesini açar
  const handleBrowserPrint = () => {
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
      setErr('Yazdırma penceresi başlatılamadı.');
      return;
    }

    doc.open();
    doc.write(buildPrintHtml(labels));
    doc.close();

    setTimeout(() => {
      iframe.contentWindow?.focus();
      iframe.contentWindow?.print();
      setTimeout(() => {
        if (document.body.contains(iframe)) document.body.removeChild(iframe);
      }, 1000);
    }, 150);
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
      <div className="modal" style={{ width: 'min(640px, 95vw)', maxHeight: '90vh', overflowY: 'auto' }} onClick={(e) => e.stopPropagation()}>
        <h2>50×30 mm Etiket Baskısı ({labels.length} adet)</h2>
        <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
          <strong>Yazdır (Önizleme)</strong> butonu doğrudan tarayıcı yazdırma ekranını açar; buradan USB ile bağlı{' '}
          <strong>Zebra ZD421</strong> veya <strong>Zjiang POS-9210</strong> yazıcısını seçebilirsiniz.
        </p>

        {err && <div className="error">{err}</div>}

        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 16 }}>
          <button className="primary" onClick={handleBrowserPrint}>
            Yazdır (50×30 mm Önizleme)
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
              <div style={{ width: '100%', display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 4 }}>
                <div
                  style={{
                    flex: 1,
                    fontSize: l.altCode ? 7 : 8,
                    fontWeight: 700,
                    lineHeight: 1.08,
                    wordBreak: 'break-word',
                    ...(l.altCode ? { whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' } : {}),
                  }}
                >
                  {l.productName}
                </div>
                {l.grade && (
                  <span
                    style={{
                      background: '#000',
                      color: '#fff',
                      fontSize: l.altCode ? 8.5 : 10,
                      fontWeight: 800,
                      lineHeight: 1,
                      padding: l.altCode ? '1.5px 4px' : '2px 5px',
                      borderRadius: 2,
                      flexShrink: 0,
                    }}
                  >
                    {l.grade.toUpperCase()}
                  </span>
                )}
              </div>
              {l.altCode && (
                <>
                  <div style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 4 }}>
                    <div style={{ flex: 1 }}>
                      <BarcodeSvg value={l.altCode} height="3.2mm" />
                    </div>
                    <span style={{ fontSize: 8.5, fontWeight: 800, width: 12 }}>A</span>
                  </div>
                  <div style={{ fontSize: 7.5, fontWeight: 700, fontFamily: 'monospace', lineHeight: 1 }}>
                    {l.altCode}
                  </div>
                </>
              )}
              <div style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 4 }}>
                <div style={{ flex: 1 }}>
                  <BarcodeSvg value={l.barcodeCode || '-'} height={l.altCode ? '3.2mm' : '5mm'} />
                </div>
                <span style={{ fontSize: l.altCode ? 8.5 : 10, fontWeight: 800, width: 12 }}>B</span>
              </div>
              <div style={{ fontSize: l.altCode ? 7.2 : 8.5, fontWeight: 600, fontFamily: 'monospace', lineHeight: 1 }}>
                {l.barcodeCode}
              </div>
              <div style={{ width: '100%', display: 'flex', alignItems: 'center', gap: 4 }}>
                <div style={{ flex: 1 }}>
                  <BarcodeSvg value={l.erpSerial} height={l.altCode ? '3.5mm' : '5.5mm'} />
                </div>
                <span style={{ fontSize: l.altCode ? 8.5 : 10, fontWeight: 800, width: 12 }}>S</span>
              </div>
              <div style={{ fontSize: l.altCode ? 8.2 : 10, fontWeight: 700, fontFamily: 'monospace', letterSpacing: 0.5, lineHeight: 1 }}>
                {l.erpSerial}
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
