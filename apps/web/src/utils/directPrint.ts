import { tokens } from '../api';
import type { PrintableLabel } from '../components/LabelPrintModal';

export type PrinterProtocol = 'tspl' | 'zpl';

export interface DirectPrinterConfig {
  enabled: boolean;
  agentUrl: string;
  printerName: string;
  protocol: PrinterProtocol;
}

export interface AgentPrinterInfo {
  name: string;
  isDefault: boolean;
  driverName?: string;
  portName?: string;
  suggestedProtocol: PrinterProtocol;
}

const STORAGE_KEY = 'techcity_direct_printer_cfg';
const DEFAULT_CONFIG: DirectPrinterConfig = {
  enabled: false,
  agentUrl: 'http://127.0.0.1:9191',
  printerName: '',
  protocol: 'tspl',
};

export function getDirectPrinterConfig(): DirectPrinterConfig {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CONFIG };
    const parsed = JSON.parse(raw) as Partial<DirectPrinterConfig>;
    return {
      enabled: Boolean(parsed.enabled),
      agentUrl: (parsed.agentUrl || DEFAULT_CONFIG.agentUrl).trim().replace(/\/+$/, ''),
      printerName: (parsed.printerName || '').trim(),
      protocol: parsed.protocol === 'zpl' ? 'zpl' : 'tspl',
    };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveDirectPrinterConfig(cfg: DirectPrinterConfig) {
  const normalized: DirectPrinterConfig = {
    enabled: Boolean(cfg.enabled),
    agentUrl: (cfg.agentUrl || DEFAULT_CONFIG.agentUrl).trim().replace(/\/+$/, ''),
    printerName: (cfg.printerName || '').trim(),
    protocol: cfg.protocol === 'zpl' ? 'zpl' : 'tspl',
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(normalized));
  window.dispatchEvent(new CustomEvent('techcity:printer-config-changed', { detail: normalized }));
  return normalized;
}

export async function checkPrintAgentHealth(agentUrl = getDirectPrinterConfig().agentUrl): Promise<{
  ok: boolean;
  platform?: string;
  version?: string;
}> {
  try {
    const base = agentUrl.trim().replace(/\/+$/, '');
    const res = await fetch(`${base}/health`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return { ok: false };
    return (await res.json()) as { ok: boolean; platform?: string; version?: string };
  } catch {
    return { ok: false };
  }
}

export async function fetchAgentPrinters(agentUrl = getDirectPrinterConfig().agentUrl): Promise<{
  ok: boolean;
  platform?: string;
  printers: AgentPrinterInfo[];
  error?: string;
}> {
  try {
    const base = agentUrl.trim().replace(/\/+$/, '');
    const res = await fetch(`${base}/printers`, { signal: AbortSignal.timeout(8000) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, printers: [], error: data.message || `HTTP ${res.status}` };
    }
    return {
      ok: true,
      platform: data.platform,
      printers: Array.isArray(data.printers) ? data.printers : [],
    };
  } catch {
    return {
      ok: false,
      printers: [],
      error: 'Yerel Yazıcı Köprüsü (print-agent) çalışmıyor veya erişilemiyor.',
    };
  }
}

function transliterateAscii(text: string): string {
  return text
    .replace(/ğ/g, 'g')
    .replace(/Ğ/g, 'G')
    .replace(/ü/g, 'u')
    .replace(/Ü/g, 'U')
    .replace(/ş/g, 's')
    .replace(/Ş/g, 'S')
    .replace(/ı/g, 'i')
    .replace(/İ/g, 'I')
    .replace(/ö/g, 'o')
    .replace(/Ö/g, 'O')
    .replace(/ç/g, 'c')
    .replace(/Ç/g, 'C')
    .replace(/…/g, '...');
}

const PLACEHOLDER_BRAND_RE = /^(tanımsız|tanimsiz|bilinmiyor|unknown|none|yok|markasız|markasiz|genel|diğer|diger|-)$/i;

const COLOR_PHRASES = [
  'uzay grisi',
  'gece yarısı',
  'yıldız ışığı',
  'rose gold',
  'gül kurusu',
  'gümüş gri',
  'koyu mavi',
  'açık mavi',
  'buz mavisi',
  'gece mavisi',
  'lacivert',
  'titanyum',
  'şampanya',
  'sampanya',
  'turkuaz',
  'kırmızı',
  'kirmizi',
  'eflatun',
  'antrasit',
  'mercan',
  'füme',
  'fume',
  'siyah',
  'beyaz',
  'mavi',
  'yeşil',
  'yesil',
  'mor',
  'lila',
  'pembe',
  'sarı',
  'sari',
  'turuncu',
  'gümüş',
  'gumus',
  'altın',
  'altin',
  'bronz',
  'bakır',
  'bakir',
  'bej',
  'krem',
  'kahverengi',
  'bordo',
  'haki',
  'gri',
  'black',
  'white',
  'blue',
  'silver',
  'gold',
  'pink',
  'green',
  'red',
  'purple',
  'grey',
  'gray',
  'orange',
  'yellow',
  'navy',
  'beige',
  'brown',
  'titanium',
];

const WB = '(?<![a-zA-Z0-9çğıöşüÇĞİÖŞÜ])';
const WE = '(?![a-zA-Z0-9çğıöşüÇĞİÖŞÜ])';

const FILLER_PHRASE_PATTERNS: RegExp[] = [
  /\(\s*(?:türkiye|tr|resmi|resmî|ithalatçı|distribütör)?\s*garantili\s*\)/gi,
  new RegExp(`${WB}türkiye\\s+distribütör\\s+garantili${WE}`, 'gi'),
  new RegExp(`${WB}resm[iî]\\s+distribütör\\s+garantili${WE}`, 'gi'),
  new RegExp(`${WB}türkiye\\s+garantili${WE}`, 'gi'),
  new RegExp(`${WB}ile\\s+uyumlu${WE}`, 'gi'),
  new RegExp(`${WB}kulak\\s*[iİı]ç[iİı]${WE}`, 'gi'),
  new RegExp(`${WB}kulak\\s*[üu]st[üu]${WE}`, 'gi'),
  new RegExp(`${WB}kulak[iİı]c[iİı]${WE}`, 'gi'),
  new RegExp(`${WB}kulak[üu]st[üu]${WE}`, 'gi'),
  new RegExp(`${WB}bluetooth${WE}`, 'gi'),
  new RegExp(`${WB}kablosuz${WE}`, 'gi'),
  new RegExp(`${WB}wir?eless${WE}`, 'gi'),
  new RegExp(`${WB}tws${WE}`, 'gi'),
  new RegExp(`${WB}kulakl[ıiİ]k${WE}`, 'gi'),
  new RegExp(`${WB}garantili${WE}`, 'gi'),
  new RegExp(`${WB}orijinal${WE}`, 'gi'),
  new RegExp(`${WB}orjinal${WE}`, 'gi'),
  new RegExp(`${WB}adet${WE}`, 'gi'),
];

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeCmp(s: string): string {
  return s.toLocaleLowerCase('tr-TR').replace(/\s+/g, ' ').trim();
}

function detectColorFromName(name: string): string {
  const lower = normalizeCmp(name);
  for (const phrase of COLOR_PHRASES) {
    const rx = new RegExp(`(?:^|[\\s\\-/(,+])${escapeRegExp(phrase)}(?:$|[\\s\\-/),+])`, 'i');
    if (rx.test(lower)) {
      return phrase
        .split(' ')
        .map((w) => w.charAt(0).toLocaleUpperCase('tr-TR') + w.slice(1))
        .join(' ');
    }
  }
  return '';
}

function truncateClientName(name: string, maxChars = 36): string {
  const clean = (name || '').trim().replace(/\s+/g, ' ');
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, maxChars - 1).trimEnd()}…`;
}

export function formatClientLabelName(
  item: Pick<PrintableLabel, 'productName' | 'brandName' | 'model' | 'color'>,
  maxLen: number,
): string {
  const rawName = (item.productName || '').replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  const brandRaw = (item.brandName || '').trim();
  const brand = brandRaw && !PLACEHOLDER_BRAND_RE.test(brandRaw) ? brandRaw : '';
  const model = (item.model || '').trim();
  const explicitColor = (item.color || '').trim();
  const detectedColor = explicitColor || detectColorFromName(rawName);

  let core = rawName;
  for (const rx of FILLER_PHRASE_PATTERNS) {
    core = core.replace(rx, ' ');
  }
  core = core.replace(/\(\s*\)/g, ' ').replace(/\s*[-–—|/+,]+\s*$/g, '').replace(/\s+/g, ' ').trim();
  if (core.length < 3) core = rawName;

  if (detectedColor) {
    const colorRx = new RegExp(`(?:^|\\s|[-(/])${escapeRegExp(detectedColor)}(?=$|\\s|[)-/])`, 'gi');
    core = core.replace(colorRx, ' ').replace(/\s+/g, ' ').replace(/\s*[-–—|/+,]+\s*$/g, '').trim();
  }
  if (brand && !normalizeCmp(core).includes(normalizeCmp(brand))) {
    core = core ? `${brand} ${core}` : brand;
  }
  if (model && !normalizeCmp(core).includes(normalizeCmp(model))) {
    core = core ? `${core} ${model}` : model;
  }
  if (!detectedColor) return truncateClientName(core, maxLen);

  const full = core ? `${core} ${detectedColor}` : detectedColor;
  if (full.length <= maxLen) return full;

  const colorSuffix = ` ${detectedColor}`;
  if (colorSuffix.length + 6 <= maxLen) {
    const trimmedCore = truncateClientName(core, maxLen - colorSuffix.length).replace(/…$/, '').trimEnd();
    return `${trimmedCore}${colorSuffix}`;
  }
  return truncateClientName(full, maxLen);
}

function computeCode128Layout(value: string, labelDots = 400): { narrow: number; x: number } {
  const clean = value || '-';
  let modules = 35;
  let i = 0;
  let inCodeC = /^\d{4,}/.test(clean);
  while (i < clean.length) {
    const twoDigits = /^\d\d/.test(clean.slice(i, i + 2));
    if (inCodeC && twoDigits) {
      modules += 11;
      i += 2;
    } else if (!inCodeC && /^\d{4}/.test(clean.slice(i, i + 4))) {
      modules += 11;
      inCodeC = true;
    } else {
      if (inCodeC) {
        modules += 11;
        inCodeC = false;
      }
      modules += 11;
      i += 1;
    }
  }
  let narrow = 1;
  if (modules * 3 <= labelDots - 24) narrow = 3;
  else if (modules * 2 <= labelDots - 20) narrow = 2;
  const x = Math.max(10, Math.floor((labelDots - modules * narrow) / 2));
  return { narrow, x };
}

export function buildClientRawLabel(labels: PrintableLabel[], protocol: PrinterProtocol): string {
  return labels
    .map((l) => {
      if (l.unitId === 'test-label') {
        if (protocol === 'zpl') {
          return (
            [
              '^XA',
              '^CI28',
              '^PW400',
              '^LL240',
              '^LH0,0',
              '^FO10,85^A0N,52,52^FB380,1,0,C^FDTEST ETİKETİ^FS',
              '^XZ',
            ].join('\r\n') + '\r\n'
          );
        }
        return (
          [
            'SIZE 50 mm, 30 mm',
            'GAP 2 mm, 0 mm',
            'DIRECTION 1',
            'CLS',
            'TEXT 35,90,"4",0,2,2,"TEST ETIKETI"',
            'PRINT 1,1',
          ].join('\r\n') + '\r\n'
        );
      }

      const barcode = (l.barcodeCode || '-').replace(/[\r\n"^~]+/g, ' ').trim().slice(0, 28);
      const serial = (l.erpSerial || '-').replace(/[\r\n"^~]+/g, ' ').trim();
      const grade = l.grade ? l.grade.trim().toUpperCase().replace(/[\r\n"^~]+/g, ' ') : '';
      const formattedName = formatClientLabelName(l, protocol === 'zpl' ? (grade ? 28 : 34) : (grade ? 27 : 31));
      const bcLayout = computeCode128Layout(barcode);
      const serLayout = computeCode128Layout(serial);

      if (protocol === 'zpl') {
        const name = formattedName.replace(/[\^~]/g, ' ');
        const nameRow = grade
          ? [
              `^FO12,96^A0N,22,22^FB324,1,0,L^FD${name}^FS`,
              '^FO344,94^GB44,24,24,B,0^FS',
              `^FO344,98^A0N,17,17^FR^FB44,1,0,C^FD${grade}^FS`,
            ]
          : [`^FO10,96^A0N,22,22^FB380,1,0,C^FD${name}^FS`];
        return (
          [
            '^XA',
            '^CI28',
            '^PW400',
            '^LL240',
            '^LH0,0',
            `^FO10,8^A0N,20,20^FB380,1,0,C^FD${barcode}^FS`,
            `^FO${bcLayout.x},32^BY${bcLayout.narrow},2,54^BCN,54,N,N,N,A^FD${barcode}^FS`,
            ...nameRow,
            `^FO${serLayout.x},130^BY${serLayout.narrow},2,54^BCN,54,N,N,N,A^FD${serial}^FS`,
            `^FO10,194^A0N,26,26^FB380,1,0,C^FD${serial}^FS`,
            '^XZ',
          ].join('\r\n') + '\r\n'
        );
      }

      const nameAscii = transliterateAscii(formattedName).replace(/"/g, "'");
      const barcodeAscii = transliterateAscii(barcode).replace(/"/g, "'");
      const serialAscii = transliterateAscii(serial).replace(/"/g, "'");
      const nameX = grade ? 12 : Math.max(10, Math.floor((400 - nameAscii.length * 12) / 2));
      const barcodeNumX = Math.max(10, Math.floor((400 - barcodeAscii.length * 12) / 2));
      const serialNumX = Math.max(10, Math.floor((400 - serialAscii.length * 16) / 2));
      const gradeBoxW = 46;
      const gradeBoxX = 342;
      const gradeTextX = gradeBoxX + Math.max(4, Math.floor((gradeBoxW - grade.length * 12) / 2));
      const gradeCmds = grade
        ? [
            `TEXT ${gradeTextX},97,"2",0,1,1,"${grade}"`,
            `REVERSE ${gradeBoxX},93,${gradeBoxW},26`,
          ]
        : [];
      return (
        [
          'SIZE 50 mm, 30 mm',
          'GAP 2 mm, 0 mm',
          'DIRECTION 1',
          'CLS',
          `TEXT ${barcodeNumX},8,"2",0,1,1,"${barcodeAscii}"`,
          `BARCODE ${bcLayout.x},32,"128",54,0,0,${bcLayout.narrow},${bcLayout.narrow * 2},"${barcodeAscii}"`,
          `TEXT ${nameX},96,"2",0,1,1,"${nameAscii}"`,
          ...gradeCmds,
          `BARCODE ${serLayout.x},130,"128",54,0,0,${serLayout.narrow},${serLayout.narrow * 2},"${serialAscii}"`,
          `TEXT ${serialNumX},194,"3",0,1,1,"${serialAscii}"`,
          'PRINT 1,1',
        ].join('\r\n') + '\r\n'
      );
    })
    .join('');
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function sendLabelsToLocalPrinter(
  labels: PrintableLabel[],
  cfg: DirectPrinterConfig = getDirectPrinterConfig(),
): Promise<void> {
  if (!cfg.printerName) {
    throw new Error('Önce hedef yazıcıyı seçin');
  }

  let rawData = '';
  const unitIds = labels.map((l) => l.unitId).filter((id) => UUID_REGEX.test(id));
  if (unitIds.length === labels.length && unitIds.length > 0) {
    const apiRes = await fetch(`/api/receiving/labels/${cfg.protocol}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(tokens.access ? { Authorization: `Bearer ${tokens.access}` } : {}),
      },
      body: JSON.stringify({ unitIds }),
    });
    if (!apiRes.ok) {
      const body = await apiRes.json().catch(() => ({}));
      const msg = Array.isArray(body.message) ? body.message.join(', ') : body.message;
      throw new Error(msg ? `Etiket komutu oluşturulamadı (${apiRes.status}: ${msg})` : `Etiket komutu oluşturulamadı (HTTP ${apiRes.status})`);
    }
    rawData = await apiRes.text();
  } else {
    rawData = buildClientRawLabel(labels, cfg.protocol);
  }

  const base = cfg.agentUrl.trim().replace(/\/+$/, '');
  const printRes = await fetch(`${base}/print`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      printerName: cfg.printerName,
      protocol: cfg.protocol,
      rawData,
    }),
    signal: AbortSignal.timeout(10000),
  });
  const printJson = await printRes.json().catch(() => ({}));
  if (!printRes.ok || !printJson.ok) {
    throw new Error(printJson.message || `Yazıcı köprüsü hatası (HTTP ${printRes.status})`);
  }
}
