export interface CellBoxInput {
  id: string;
  partCode: string;
  bboxYmin?: number | null;
  bboxXmin?: number | null;
  bboxYmax?: number | null;
  bboxXmax?: number | null;
}

export interface DuplicateCellPair {
  a: CellBoxInput;
  b: CellBoxInput;
  /** -1..1 gri ton korelasyonu; 1'e yakın = neredeyse aynı fotoğraf */
  correlation: number;
}

const SAMPLE = 48;
// Hücre alt bandındaki etiket yazısı ("SAĞ GÖRÜNÜM" / "SOL GÖRÜNÜM") karşılaştırmayı bozmasın diye üst kısım örneklenir
const LABEL_BAND_RATIO = 0.8;
// Beyaz zemin eşiği (r+g+b); ön plan farkı yalnızca nesne pikselleri üzerinden ölçülür
const BACKGROUND_SUM = 705;
// v12 Kärcher şemasıyla kalibre edildi: aynı fotoğraf 0.92, benzer ama farklı açı ≤ 0.89, beyaz bez/kılıf 0.58
const STRONG_CORRELATION = 0.9;
const SOFT_CORRELATION = 0.85;
const SOFT_MAX_FOREGROUND_DIFF = 30;

interface CellSample {
  rgb: Uint8ClampedArray;
  gray: Float32Array;
}

function sampleCell(img: HTMLImageElement, p: CellBoxInput, ctx: CanvasRenderingContext2D): CellSample {
  const natW = img.naturalWidth;
  const natH = img.naturalHeight;
  const sx = ((p.bboxXmin as number) / 1000) * natW;
  const sy = ((p.bboxYmin as number) / 1000) * natH;
  const sw = (((p.bboxXmax as number) - (p.bboxXmin as number)) / 1000) * natW;
  const sh = (((p.bboxYmax as number) - (p.bboxYmin as number)) / 1000) * natH * LABEL_BAND_RATIO;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, SAMPLE, SAMPLE);
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, SAMPLE, SAMPLE);
  const rgb = ctx.getImageData(0, 0, SAMPLE, SAMPLE).data;
  const gray = new Float32Array(SAMPLE * SAMPLE);
  for (let i = 0; i < gray.length; i++) gray[i] = rgb[i * 4] + rgb[i * 4 + 1] + rgb[i * 4 + 2];
  return { rgb, gray };
}

function correlation(x: Float32Array, y: Float32Array): number {
  const n = x.length;
  let mx = 0;
  let my = 0;
  for (let i = 0; i < n; i++) {
    mx += x[i];
    my += y[i];
  }
  mx /= n;
  my /= n;
  let sxy = 0;
  let sx = 0;
  let sy = 0;
  for (let i = 0; i < n; i++) {
    const a = x[i] - mx;
    const b = y[i] - my;
    sxy += a * b;
    sx += a * a;
    sy += b * b;
  }
  return sxy / Math.sqrt(sx * sy + 1e-9);
}

function foregroundDiff(a: CellSample, b: CellSample): number {
  let total = 0;
  let count = 0;
  for (let i = 0; i < a.gray.length; i++) {
    if (a.gray[i] >= BACKGROUND_SUM && b.gray[i] >= BACKGROUND_SUM) continue;
    const o = i * 4;
    total += (Math.abs(a.rgb[o] - b.rgb[o]) + Math.abs(a.rgb[o + 1] - b.rgb[o + 1]) + Math.abs(a.rgb[o + 2] - b.rgb[o + 2])) / 3;
    count += 1;
  }
  return count ? total / count : 0;
}

/**
 * Şema görselindeki hücreleri küçük örneklere indirip karşılaştırır ve aynı fotoğrafın
 * tekrar kullanıldığı hücre çiftlerini döndürür. Aynı bbox'ı paylaşan satırlar
 * (bir açıdaki birden fazla kontrol yüzeyi) tek hücre sayılır.
 */
export function findDuplicateSchemaCells(img: HTMLImageElement, parts: CellBoxInput[]): DuplicateCellPair[] {
  if (!img.naturalWidth || !img.naturalHeight) return [];
  const canvas = document.createElement('canvas');
  canvas.width = SAMPLE;
  canvas.height = SAMPLE;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return [];

  const cells: Array<{ part: CellBoxInput; sample: CellSample }> = [];
  const seenBoxes = new Set<string>();
  try {
    for (const p of parts) {
      if (p.bboxYmin == null || p.bboxXmin == null || p.bboxYmax == null || p.bboxXmax == null) continue;
      const key = `${p.bboxYmin}:${p.bboxXmin}:${p.bboxYmax}:${p.bboxXmax}`;
      if (seenBoxes.has(key)) continue;
      seenBoxes.add(key);
      cells.push({ part: p, sample: sampleCell(img, p, ctx) });
    }
  } catch {
    // CORS ile kirlenmiş (tainted) canvas: piksel okunamıyorsa kontrol atlanır
    return [];
  }

  const pairs: DuplicateCellPair[] = [];
  for (let i = 0; i < cells.length; i++) {
    for (let j = i + 1; j < cells.length; j++) {
      const corr = correlation(cells[i].sample.gray, cells[j].sample.gray);
      const isDuplicate =
        corr >= STRONG_CORRELATION ||
        (corr >= SOFT_CORRELATION && foregroundDiff(cells[i].sample, cells[j].sample) <= SOFT_MAX_FOREGROUND_DIFF);
      if (isDuplicate) {
        pairs.push({ a: cells[i].part, b: cells[j].part, correlation: Number(corr.toFixed(3)) });
      }
    }
  }
  return pairs;
}
