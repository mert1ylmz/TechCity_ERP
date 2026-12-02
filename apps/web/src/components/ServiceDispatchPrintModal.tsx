import { useState } from 'react';
import { useUiFeedback } from '../context/UiFeedbackContext';

export interface DispatchPrintItem {
  id: string;
  index: number;
  serviceNo: string;
  brand: string;
  model: string;
  barcode: string;
  pixaSeri: string;
  originalSeri: string;
  issueDescription: string;
}

export interface DispatchPrintData {
  id: string;
  dispatchNo: string;
  createdAt: string;
  brand?: string | null;
  totalUnits: number;
  status: string;
  notes?: string | null;
  deliveredToPerson?: string | null;
  deliveredAt?: string | null;
  internalHandoverAt?: string | null;
  vendor: {
    id: string;
    name: string;
    brand: string;
    contactName?: string | null;
    phone?: string | null;
    address?: string | null;
    city?: string | null;
  };
  carrier?: {
    id: string;
    fullName: string;
  } | null;
  warehouseManager?: {
    id: string;
    fullName: string;
  } | null;
  formattedItems: DispatchPrintItem[];
}

interface Props {
  data: DispatchPrintData;
  onClose: () => void;
}

function escapeHtml(s: string) {
  return (s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatDate(iso?: string | null): string {
  if (!iso) return new Date().toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  const d = new Date(iso);
  return d.toLocaleString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

// Otantik QR Kod Görünümü (Köşe bulucuları ve veri desenleri)
function QrCodeSvg({ text, size = 68 }: { text: string; size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 68 68" fill="none" xmlns="http://www.w3.org/2000/svg" aria-label={text}>
      <rect width="68" height="68" fill="white" />
      {/* Sol Üst Bulucu */}
      <rect x="4" y="4" width="20" height="20" stroke="#1e293b" strokeWidth="2.5" fill="white" />
      <rect x="8.5" y="8.5" width="11" height="11" fill="#1e293b" />
      {/* Sağ Üst Bulucu */}
      <rect x="44" y="4" width="20" height="20" stroke="#1e293b" strokeWidth="2.5" fill="white" />
      <rect x="48.5" y="8.5" width="11" height="11" fill="#1e293b" />
      {/* Sol Alt Bulucu */}
      <rect x="4" y="44" width="20" height="20" stroke="#1e293b" strokeWidth="2.5" fill="white" />
      <rect x="8.5" y="8.5" width="11" height="11" fill="#1e293b" />
      <rect x="8.5" y="48.5" width="11" height="11" fill="#1e293b" />
      {/* Zamanlama ve Veri Hücreleri */}
      <rect x="27" y="6" width="3" height="3" fill="#1e293b" />
      <rect x="33" y="6" width="3" height="3" fill="#1e293b" />
      <rect x="39" y="6" width="3" height="3" fill="#1e293b" />
      <rect x="27" y="12" width="3" height="3" fill="#1e293b" />
      <rect x="39" y="12" width="3" height="3" fill="#1e293b" />
      <rect x="27" y="18" width="3" height="3" fill="#1e293b" />
      <rect x="33" y="18" width="3" height="3" fill="#1e293b" />
      <rect x="39" y="18" width="3" height="3" fill="#1e293b" />
      {/* Orta desenler */}
      <rect x="6" y="27" width="3" height="3" fill="#1e293b" />
      <rect x="12" y="27" width="3" height="3" fill="#1e293b" />
      <rect x="18" y="27" width="3" height="3" fill="#1e293b" />
      <rect x="27" y="27" width="4" height="4" fill="#1e293b" />
      <rect x="35" y="27" width="4" height="4" fill="#1e293b" />
      <rect x="43" y="27" width="4" height="4" fill="#1e293b" />
      <rect x="51" y="27" width="4" height="4" fill="#1e293b" />
      <rect x="59" y="27" width="4" height="4" fill="#1e293b" />
      {/* Alt Veri Blokları */}
      <rect x="27" y="35" width="3" height="3" fill="#1e293b" />
      <rect x="35" y="35" width="3" height="3" fill="#1e293b" />
      <rect x="43" y="35" width="3" height="3" fill="#1e293b" />
      <rect x="51" y="35" width="3" height="3" fill="#1e293b" />
      <rect x="59" y="35" width="3" height="3" fill="#1e293b" />
      <rect x="27" y="43" width="4" height="4" fill="#1e293b" />
      <rect x="35" y="43" width="4" height="4" fill="#1e293b" />
      <rect x="43" y="43" width="4" height="4" fill="#1e293b" />
      <rect x="51" y="43" width="4" height="4" fill="#1e293b" />
      <rect x="27" y="51" width="3" height="3" fill="#1e293b" />
      <rect x="33" y="51" width="3" height="3" fill="#1e293b" />
      <rect x="45" y="51" width="4" height="4" fill="#1e293b" />
      <rect x="55" y="51" width="3" height="3" fill="#1e293b" />
      <rect x="27" y="59" width="3" height="3" fill="#1e293b" />
      <rect x="39" y="59" width="4" height="4" fill="#1e293b" />
      <rect x="49" y="59" width="3" height="3" fill="#1e293b" />
      <rect x="59" y="59" width="3" height="3" fill="#1e293b" />
    </svg>
  );
}

function renderFormPage(data: DispatchPrintData, copyLabel: string): string {
  const dateFormatted = formatDate(data.createdAt);
  const rowsHtml = data.formattedItems
    .map(
      (item) => `
    <tr>
      <td style="text-align: center; font-weight: 500; font-size: 11px;">${item.index}</td>
      <td style="text-align: center; font-weight: 700; font-family: monospace; font-size: 11px; white-space: nowrap;">${escapeHtml(item.serviceNo)}</td>
      <td style="text-align: center; font-size: 11px;">${escapeHtml(item.brand)}</td>
      <td style="text-align: center; font-weight: 600; font-size: 11px;">${escapeHtml(item.model)}</td>
      <td style="text-align: center; font-family: monospace; font-size: 11px;">${escapeHtml(item.barcode)}</td>
      <td style="text-align: center; font-family: monospace; font-weight: 600; font-size: 11px;">${escapeHtml(item.pixaSeri)}</td>
      <td style="text-align: center; font-family: monospace; font-size: 11px;">${escapeHtml(item.originalSeri || '')}</td>
      <td style="text-align: left; font-size: 10.5px; padding-left: 8px;">${escapeHtml(item.issueDescription)}</td>
    </tr>
  `,
    )
    .join('');

  return `
    <div class="print-page">
      <!-- Nüsha Bilgisi Üst Şerit -->
      <div class="copy-badge">${escapeHtml(copyLabel)}</div>

      <!-- Başlık Bölümü -->
      <div class="header-container">
        <div class="header-left">
          <div class="company-name">Techcity</div>
          <div class="company-sub">Bilişim Teknolojileri</div>
        </div>
        <div class="header-center">
          <div class="doc-title">SERVİS SEVK FORMU</div>
        </div>
        <div class="header-right">
          <div class="qr-box">
            <svg width="60" height="60" viewBox="0 0 68 68" fill="none">
              <rect width="68" height="68" fill="white" />
              <rect x="4" y="4" width="20" height="20" stroke="#1e293b" stroke-width="2.5" fill="white" />
              <rect x="8.5" y="8.5" width="11" height="11" fill="#1e293b" />
              <rect x="44" y="4" width="20" height="20" stroke="#1e293b" stroke-width="2.5" fill="white" />
              <rect x="48.5" y="8.5" width="11" height="11" fill="#1e293b" />
              <rect x="4" y="44" width="20" height="20" stroke="#1e293b" stroke-width="2.5" fill="white" />
              <rect x="8.5" y="48.5" width="11" height="11" fill="#1e293b" />
              <rect x="27" y="6" width="3" height="3" fill="#1e293b" />
              <rect x="33" y="6" width="3" height="3" fill="#1e293b" />
              <rect x="27" y="27" width="4" height="4" fill="#1e293b" />
              <rect x="43" y="27" width="4" height="4" fill="#1e293b" />
              <rect x="27" y="43" width="4" height="4" fill="#1e293b" />
              <rect x="43" y="43" width="4" height="4" fill="#1e293b" />
              <rect x="27" y="59" width="3" height="3" fill="#1e293b" />
              <rect x="49" y="59" width="3" height="3" fill="#1e293b" />
            </svg>
          </div>
        </div>
      </div>

      <!-- Bilgi Tablosu (Üst Izgara) -->
      <table class="meta-table">
        <tbody>
          <tr>
            <td class="meta-lbl" style="width: 14%;">Sevk No</td>
            <td class="meta-val highlight" style="width: 36%; font-size: 13px; font-weight: 700;">${escapeHtml(data.dispatchNo)}</td>
            <td class="meta-lbl" style="width: 16%;">Sevk Tarihi</td>
            <td class="meta-val" style="width: 34%;">${escapeHtml(dateFormatted)}</td>
          </tr>
          <tr>
            <td class="meta-lbl">Toplam Ürün</td>
            <td class="meta-val" style="font-weight: 700;">${data.totalUnits}</td>
            <td class="meta-lbl">Belge Türü</td>
            <td class="meta-val">Servis Sevk Formu</td>
          </tr>
        </tbody>
      </table>

      <!-- Ürün Tablosu (Birebir Resimdeki Düzen) -->
      <table class="items-table">
        <thead>
          <tr>
            <th style="width: 30px; text-align: center;">No</th>
            <th style="width: 110px; text-align: center;">Servis No</th>
            <th style="width: 80px; text-align: center;">Marka</th>
            <th style="width: 100px; text-align: center;">Model</th>
            <th style="width: 125px; text-align: center;">Barkod</th>
            <th style="width: 125px; text-align: center;">Pixa Seri</th>
            <th style="width: 85px; text-align: center;">Orijinal Seri</th>
            <th style="text-align: left; padding-left: 8px;">Arıza</th>
          </tr>
        </thead>
        <tbody>
          ${rowsHtml}
        </tbody>
      </table>

      <!-- İmza ve Onay Bölümü (Görseldeki Birebir Düzen) -->
      <div class="signature-section" style="display: flex; justify-content: space-between; align-items: flex-end; margin-top: 24px; margin-bottom: 20px;">
        <!-- Sol Kutu: Şirket İçi Teslim -->
        <div style="width: 34%;">
          <table style="width: 100%; border-collapse: collapse; border: 1.5px solid #475569; font-size: 11px;">
            <thead>
              <tr>
                <th colspan="2" style="background: #f8fafc; border: 1px solid #64748b; font-weight: 700; text-align: center; padding: 4px 6px; font-size: 11.5px;">
                  Şirket İçi Teslim
                </th>
              </tr>
              <tr>
                <th style="border: 1px solid #64748b; padding: 4px 6px; text-align: center; width: 50%; font-weight: 600;">Teslim Eden</th>
                <th style="border: 1px solid #64748b; padding: 4px 6px; text-align: center; width: 50%; font-weight: 600;">Teslim Alan</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td style="border: 1px solid #64748b; height: 55px; text-align: center; vertical-align: top; padding: 6px 4px;">
                  <div style="font-weight: 600; font-size: 10.5px;">${escapeHtml(data.warehouseManager?.fullName || '')}</div>
                </td>
                <td style="border: 1px solid #64748b; height: 55px; text-align: center; vertical-align: top; padding: 6px 4px;">
                  <div style="font-weight: 600; font-size: 10.5px;">${escapeHtml(data.carrier?.fullName || '')}</div>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <!-- Sağ Taraf: Teslim Eden / Teslim Alan Açık İmza Çizgileri -->
        <div style="width: 58%; display: flex; justify-content: space-around; align-items: flex-end; padding-bottom: 4px;">
          <div style="text-align: center; width: 44%;">
            <div style="font-weight: 700; font-size: 11.5px; margin-bottom: 34px;">Teslim Eden</div>
            <div style="border-top: 1px solid #334155; padding-top: 4px; font-size: 10.5px; color: #475569; width: 90%; margin: 0 auto;">İmza</div>
          </div>
          <div style="text-align: center; width: 44%;">
            <div style="font-weight: 700; font-size: 11.5px; margin-bottom: 34px;">Teslim Alan</div>
            <div style="border-top: 1px solid #334155; padding-top: 4px; font-size: 10.5px; color: #475569; width: 90%; margin: 0 auto;">İmza</div>
          </div>
        </div>
      </div>

      <!-- Dipnot Bilgisi -->
      <div class="footer-note">
        Bu belge Techcity Bilişim Teknolojileri Servis Takip Sistemi tarafından otomatik oluşturulmuştur.
      </div>
    </div>
  `;
}

function buildPrintHtml(data: DispatchPrintData, twoCopies: boolean): string {
  const page1 = renderFormPage(data, 'NÜSHA 1 &mdash; TECHCITY ARŞİVİ');
  const page2 = twoCopies ? renderFormPage(data, 'NÜSHA 2 &mdash; YETKİLİ SERVİS NÜSHASI') : '';

  return `<!doctype html>
<html lang="tr">
<head>
<meta charset="utf-8" />
<title>Servis Sevk Formu &mdash; ${escapeHtml(data.dispatchNo)}</title>
<style>
  @page {
    size: A4 portrait;
    margin: 8mm 10mm 8mm 10mm;
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body {
    font-family: Arial, Helvetica, sans-serif;
    color: #1e293b;
    background: #ffffff;
    font-size: 11px;
    line-height: 1.3;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }

  .print-page {
    width: 100%;
    page-break-after: always;
    padding-bottom: 10px;
    position: relative;
  }
  .print-page:last-child {
    page-break-after: auto;
  }

  .copy-badge {
    position: absolute;
    top: -4px;
    right: 0;
    font-size: 9px;
    font-weight: 700;
    color: #64748b;
    text-transform: uppercase;
    letter-spacing: 0.5px;
    background: #f1f5f9;
    padding: 2px 8px;
    border-radius: 4px;
    border: 1px solid #cbd5e1;
  }

  .header-container {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding-bottom: 12px;
    border-bottom: 2px solid #2563eb;
    margin-bottom: 8px;
  }
  .header-left .company-name {
    font-size: 24px;
    font-weight: 800;
    color: #0f172a;
    letter-spacing: -0.5px;
  }
  .header-left .company-sub {
    font-size: 11px;
    color: #64748b;
    font-weight: 500;
  }
  .header-center {
    text-align: center;
    flex: 1;
  }
  .header-center .doc-title {
    font-size: 20px;
    font-weight: 800;
    color: #1d4ed8;
    letter-spacing: 0.5px;
  }
  .header-right {
    display: flex;
    justify-content: flex-end;
  }
  .qr-box {
    border: 1px solid #cbd5e1;
    padding: 2px;
    background: #fff;
  }

  .meta-table {
    width: 100%;
    border-collapse: collapse;
    margin-bottom: 10px;
    border: 1px solid #94a3b8;
  }
  .meta-table td {
    padding: 4px 8px;
    border: 1px solid #94a3b8;
    font-size: 11px;
  }
  .meta-lbl {
    background: #f8fafc;
    font-weight: 600;
    color: #334155;
  }
  .meta-val {
    color: #0f172a;
  }
  .meta-val.highlight {
    color: #1d4ed8;
  }

  .items-table {
    width: 100%;
    border-collapse: collapse;
    margin-bottom: 14px;
    border: 1px solid #64748b;
  }
  .items-table th {
    background: #f1f5f9;
    border: 1px solid #64748b;
    padding: 6px 4px;
    font-size: 11px;
    font-weight: 700;
    color: #1e293b;
  }
  .items-table td {
    border: 1px solid #cbd5e1;
    padding: 5px 4px;
    vertical-align: middle;
  }
  .items-table tbody tr:nth-child(even) {
    background-color: #fafbfc;
  }

  .signature-section {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 16px;
    margin-top: 14px;
    margin-bottom: 8px;
  }
  .sig-box-wrapper {
    border: 1px solid #64748b;
    border-radius: 2px;
    overflow: hidden;
  }
  .sig-box-title {
    background: #f1f5f9;
    font-weight: 700;
    font-size: 11px;
    text-align: center;
    padding: 4px 8px;
    border-bottom: 1px solid #64748b;
    color: #1e293b;
  }
  .sig-table {
    width: 100%;
    border-collapse: collapse;
  }
  .sig-table th {
    font-size: 10.5px;
    font-weight: 700;
    padding: 4px;
    border-bottom: 1px solid #cbd5e1;
    background: #fff;
    text-align: center;
  }
  .sig-cell {
    padding: 8px 6px;
    text-align: center;
    vertical-align: top;
    height: 70px;
    border-right: 1px solid #cbd5e1;
  }
  .sig-cell:last-child {
    border-right: none;
  }
  .sig-name {
    font-weight: 600;
    font-size: 11px;
    margin-bottom: 2px;
  }
  .sig-role {
    font-size: 9.5px;
    color: #64748b;
    margin-bottom: 18px;
  }
  .sig-line {
    font-size: 10px;
    color: #94a3b8;
    border-top: 1px dashed #94a3b8;
    padding-top: 3px;
    width: 80%;
    margin: 0 auto;
  }

  .footer-note {
    text-align: center;
    font-size: 9.5px;
    color: #64748b;
    margin-top: 10px;
    font-style: italic;
  }
</style>
</head>
<body>
  ${page1}
  ${page2}
</body>
</html>`;
}

export function ServiceDispatchPrintModal({ data, onClose }: Props) {
  const { toast } = useUiFeedback();
  const [twoCopies, setTwoCopies] = useState(true);

  const handlePrint = () => {
    const html = buildPrintHtml(data, twoCopies);
    const win = window.open('', '_blank', 'width=900,height=750');
    if (!win) {
      toast('Yazdırma penceresi açılamadı. Lütfen tarayıcı açılır pencere (popup) engelleyicisini kapatın.', 'error');
      return;
    }
    win.document.open();
    win.document.write(html);
    win.document.close();
    win.focus();
    setTimeout(() => {
      win.print();
    }, 350);
  };

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-label={`Servis Sevk Formu ${data.dispatchNo}`}
        onClick={(e) => e.stopPropagation()}
        style={{ maxWidth: 960, width: '95vw', maxHeight: '92vh', display: 'flex', flexDirection: 'column' }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <div>
            <h2 style={{ margin: 0, fontSize: 18, color: '#1e40af' }}>
              Servis Sevk Formu &mdash; {data.dispatchNo}
            </h2>
            <div style={{ fontSize: 12, color: '#64748b' }}>
              Yetkili Servis: <strong>{data.vendor.name}</strong> ({data.brand || data.vendor.brand}) &middot; Toplam {data.totalUnits} Ürün
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, cursor: 'pointer', margin: 0 }}>
              <input
                type="checkbox"
                checked={twoCopies}
                onChange={(e) => setTwoCopies(e.target.checked)}
              />
              <strong>2 Nüsha Bas (Techcity + Yetkili Servis)</strong>
            </label>
            <button className="primary" onClick={handlePrint}>
              🖨️ Yazdır / PDF Kaydet
            </button>
            <button onClick={onClose}>&times;</button>
          </div>
        </div>

        {/* Modal İçi Gerçek Belge Önizlemesi */}
        <div
          style={{
            flex: 1,
            overflowY: 'auto',
            background: '#f8fafc',
            padding: 16,
            borderRadius: 6,
            border: '1px solid #e2e8f0',
          }}
        >
          <div
            style={{
              background: '#ffffff',
              padding: 24,
              boxShadow: '0 2px 10px rgba(0,0,0,0.06)',
              borderRadius: 4,
              maxWidth: 820,
              margin: '0 auto',
              border: '1px solid #cbd5e1',
            }}
          >
            {/* Form Başlığı */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                paddingBottom: 10,
                borderBottom: '2px solid #2563eb',
                marginBottom: 10,
              }}
            >
              <div>
                <div style={{ fontSize: 24, fontWeight: 800, color: '#0f172a' }}>Techcity</div>
                <div style={{ fontSize: 11, color: '#64748b', fontWeight: 500 }}>Bilişim Teknolojileri</div>
              </div>
              <div style={{ textAlign: 'center' }}>
                <div style={{ fontSize: 20, fontWeight: 800, color: '#1d4ed8', letterSpacing: '0.5px' }}>
                  SERVİS SEVK FORMU
                </div>
                {twoCopies && (
                  <span style={{ fontSize: 10, background: '#eff6ff', color: '#1d4ed8', padding: '2px 8px', borderRadius: 4, fontWeight: 600 }}>
                    2 Nüsha Olarak Basılacak
                  </span>
                )}
              </div>
              <div>
                <QrCodeSvg text={data.dispatchNo} size={56} />
              </div>
            </div>

            {/* Meta Izgara */}
            <table
              style={{
                width: '100%',
                borderCollapse: 'collapse',
                marginBottom: 12,
                border: '1px solid #94a3b8',
                fontSize: 12,
              }}
            >
              <tbody>
                <tr>
                  <td style={{ background: '#f8fafc', fontWeight: 600, padding: '4px 8px', width: '15%', border: '1px solid #94a3b8' }}>Sevk No</td>
                  <td style={{ padding: '4px 8px', width: '35%', color: '#1d4ed8', fontWeight: 700, border: '1px solid #94a3b8' }}>{data.dispatchNo}</td>
                  <td style={{ background: '#f8fafc', fontWeight: 600, padding: '4px 8px', width: '18%', border: '1px solid #94a3b8' }}>Sevk Tarihi</td>
                  <td style={{ padding: '4px 8px', width: '32%', border: '1px solid #94a3b8' }}>{formatDate(data.createdAt)}</td>
                </tr>
                <tr>
                  <td style={{ background: '#f8fafc', fontWeight: 600, padding: '4px 8px', border: '1px solid #94a3b8' }}>Toplam Ürün</td>
                  <td style={{ padding: '4px 8px', fontWeight: 700, border: '1px solid #94a3b8' }}>{data.totalUnits}</td>
                  <td style={{ background: '#f8fafc', fontWeight: 600, padding: '4px 8px', border: '1px solid #94a3b8' }}>Belge Türü</td>
                  <td style={{ padding: '4px 8px', border: '1px solid #94a3b8' }}>Servis Sevk Formu</td>
                </tr>
              </tbody>
            </table>

            {/* Kalemler Tablosu */}
            <table
              style={{
                width: '100%',
                borderCollapse: 'collapse',
                marginBottom: 16,
                border: '1px solid #64748b',
                fontSize: 11,
              }}
            >
              <thead>
                <tr style={{ background: '#f1f5f9' }}>
                  <th style={{ border: '1px solid #64748b', padding: 6, textAlign: 'center', width: 32 }}>No</th>
                  <th style={{ border: '1px solid #64748b', padding: 6, textAlign: 'center', width: 110 }}>Servis No</th>
                  <th style={{ border: '1px solid #64748b', padding: 6, textAlign: 'center', width: 80 }}>Marka</th>
                  <th style={{ border: '1px solid #64748b', padding: 6, textAlign: 'center', width: 100 }}>Model</th>
                  <th style={{ border: '1px solid #64748b', padding: 6, textAlign: 'center', width: 120 }}>Barkod</th>
                  <th style={{ border: '1px solid #64748b', padding: 6, textAlign: 'center', width: 120 }}>Pixa Seri</th>
                  <th style={{ border: '1px solid #64748b', padding: 6, textAlign: 'center', width: 80 }}>Orijinal Seri</th>
                  <th style={{ border: '1px solid #64748b', padding: 6, textAlign: 'left', paddingLeft: 8 }}>Arıza</th>
                </tr>
              </thead>
              <tbody>
                {data.formattedItems.map((item) => (
                  <tr key={item.id} style={{ borderBottom: '1px solid #cbd5e1' }}>
                    <td style={{ border: '1px solid #cbd5e1', padding: '5px 4px', textAlign: 'center', fontWeight: 600 }}>{item.index}</td>
                    <td style={{ border: '1px solid #cbd5e1', padding: '5px 4px', textAlign: 'center', fontFamily: 'monospace', fontWeight: 700 }}>{item.serviceNo}</td>
                    <td style={{ border: '1px solid #cbd5e1', padding: '5px 4px', textAlign: 'center' }}>{item.brand}</td>
                    <td style={{ border: '1px solid #cbd5e1', padding: '5px 4px', textAlign: 'center', fontWeight: 600 }}>{item.model}</td>
                    <td style={{ border: '1px solid #cbd5e1', padding: '5px 4px', textAlign: 'center', fontFamily: 'monospace' }}>{item.barcode}</td>
                    <td style={{ border: '1px solid #cbd5e1', padding: '5px 4px', textAlign: 'center', fontFamily: 'monospace', fontWeight: 600 }}>{item.pixaSeri}</td>
                    <td style={{ border: '1px solid #cbd5e1', padding: '5px 4px', textAlign: 'center', fontFamily: 'monospace' }}>{item.originalSeri || '—'}</td>
                    <td style={{ border: '1px solid #cbd5e1', padding: '5px 8px', textAlign: 'left', fontSize: 11 }}>{item.issueDescription}</td>
                  </tr>
                ))}
              </tbody>
            </table>

            {/* İmzalar (Görseldeki Birebir Düzen) */}
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', marginTop: 24, marginBottom: 20 }}>
              {/* Sol Kutu: Şirket İçi Teslim */}
              <div style={{ width: '34%' }}>
                <table style={{ width: '100%', borderCollapse: 'collapse', border: '1.5px solid #475569', fontSize: 11 }}>
                  <thead>
                    <tr>
                      <th colSpan={2} style={{ background: '#f8fafc', border: '1px solid #64748b', fontWeight: 700, textAlign: 'center', padding: '4px 6px', fontSize: 11.5 }}>
                        Şirket İçi Teslim
                      </th>
                    </tr>
                    <tr>
                      <th style={{ border: '1px solid #64748b', padding: '4px 6px', textAlign: 'center', width: '50%', fontWeight: 600 }}>Teslim Eden</th>
                      <th style={{ border: '1px solid #64748b', padding: '4px 6px', textAlign: 'center', width: '50%', fontWeight: 600 }}>Teslim Alan</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td style={{ border: '1px solid #64748b', height: 55, textAlign: 'center', verticalAlign: 'top', padding: '6px 4px' }}>
                        <div style={{ fontWeight: 600, fontSize: 10.5 }}>{data.warehouseManager?.fullName || ''}</div>
                      </td>
                      <td style={{ border: '1px solid #64748b', height: 55, textAlign: 'center', verticalAlign: 'top', padding: '6px 4px' }}>
                        <div style={{ fontWeight: 600, fontSize: 10.5 }}>{data.carrier?.fullName || ''}</div>
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              {/* Sağ Taraf: Teslim Eden / Teslim Alan Açık İmza Çizgileri */}
              <div style={{ width: '58%', display: 'flex', justifyContent: 'space-around', alignItems: 'flex-end', paddingBottom: 4 }}>
                <div style={{ textAlign: 'center', width: '44%' }}>
                  <div style={{ fontWeight: 700, fontSize: 11.5, marginBottom: 34 }}>Teslim Eden</div>
                  <div style={{ borderTop: '1px solid #334155', paddingTop: 4, fontSize: 10.5, color: '#475569', width: '90%', margin: '0 auto' }}>İmza</div>
                </div>
                <div style={{ textAlign: 'center', width: '44%' }}>
                  <div style={{ fontWeight: 700, fontSize: 11.5, marginBottom: 34 }}>Teslim Alan</div>
                  <div style={{ borderTop: '1px solid #334155', paddingTop: 4, fontSize: 10.5, color: '#475569', width: '90%', margin: '0 auto' }}>İmza</div>
                </div>
              </div>
            </div>

            <div style={{ textAlign: 'center', fontSize: 10, color: '#64748b', fontStyle: 'italic' }}>
              Bu belge Techcity Bilişim Teknolojileri Servis Takip Sistemi tarafından otomatik oluşturulmuştur.
            </div>
          </div>
        </div>

        <div className="modal-actions" style={{ marginTop: 12 }}>
          <button onClick={onClose}>Kapat</button>
          <button className="primary" onClick={handlePrint}>
            🖨️ Yazdır (A4)
          </button>
        </div>
      </div>
    </div>
  );
}
