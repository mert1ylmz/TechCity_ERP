// ISO/IEC 15417 Code 128 (Auto C/B) encoder with 10-module quiet zones for reliable thermal scanning
const PATTERNS: string[] = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213', // 0-9
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132', // 10-19
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211', // 20-29
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313', // 30-39
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331', // 40-49
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111', // 50-59
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214', // 60-69
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111', // 70-79
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141', // 80-89
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141', // 90-99
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112', // 100=CodeB, 104=StartB, 105=StartC, 106=Stop
];

export interface BarcodeBar {
  x: number;
  w: number;
}

function countDigitsAt(text: string, idx: number): number {
  let n = 0;
  while (idx + n < text.length && text.charCodeAt(idx + n) >= 48 && text.charCodeAt(idx + n) <= 57) {
    n++;
  }
  return n;
}

/**
 * ISO/IEC 15417 Code 128 Auto (Code C + Code B):
 * - Rakam çiftlerini Code 128C ile kodlar (çubukları ~%35-50 daha kalın ve okunaklı yapar).
 * - Barkod okuyucuların zorunlu tuttuğu sol/sağ 10 modül beyaz sessiz bölge (quiet zone) ekler.
 */
export function encodeCode128(text: string): { bars: BarcodeBar[]; totalWidth: number } {
  const clean = text.trim();
  if (!clean) return { bars: [], totalWidth: 20 };

  const codes: number[] = [];
  let i = 0;
  const startDigits = countDigitsAt(clean, 0);
  let mode: 'B' | 'C' = startDigits >= 4 || (startDigits === clean.length && startDigits >= 2) ? 'C' : 'B';
  codes.push(mode === 'C' ? 105 : 104);

  while (i < clean.length) {
    if (mode === 'C') {
      const d = countDigitsAt(clean, i);
      if (d >= 2) {
        codes.push(Number(clean.slice(i, i + 2)));
        i += 2;
      } else {
        codes.push(100); // Switch to Code B
        mode = 'B';
      }
    } else {
      const d = countDigitsAt(clean, i);
      // 4+ ardışık rakam varsa (veya kalanın tamamı çift sayıda rakamsa) Code C'ye geç
      if (d >= 4 && (d % 2 === 0 || i + d < clean.length)) {
        if (d % 2 === 1) {
          // Tek rakamı Code B'de bas, kalan çift rakamları Code C'ye al
          const ch = clean.charCodeAt(i);
          codes.push(ch >= 32 && ch <= 126 ? ch - 32 : 0);
          i++;
        }
        codes.push(99); // Switch to Code C
        mode = 'C';
      } else {
        const ch = clean.charCodeAt(i);
        codes.push(ch >= 32 && ch <= 126 ? ch - 32 : 0);
        i++;
      }
    }
  }

  let checksum = codes[0];
  for (let idx = 1; idx < codes.length; idx++) {
    checksum += codes[idx] * idx;
  }
  codes.push(checksum % 103);
  codes.push(106); // Stop

  const QUIET_ZONE = 10;
  const bars: BarcodeBar[] = [];
  let x = QUIET_ZONE;
  for (const code of codes) {
    const pattern = PATTERNS[code] ?? PATTERNS[0];
    for (let p = 0; p < pattern.length; p++) {
      const w = Number(pattern[p]);
      if (p % 2 === 0) {
        bars.push({ x, w });
      }
      x += w;
    }
  }
  return { bars, totalWidth: x + QUIET_ZONE };
}

// Geriye dönük uyumluluk için alias
export const encodeCode128B = encodeCode128;
