export type SchemaPartType = 'CHASSIS_ANGLE' | 'ACCESSORY_CONSUMABLE' | 'SPARE_PART';

export type ConsumableSubType =
  | 'CABLE_ADAPTER'
  | 'FILTER_BRUSH'
  | 'CONTAINER_TANK'
  | 'COVER_HOUSING'
  | 'MANUAL_ACCESSORY'
  | 'NONE';

export interface NormalizedSchemaCell {
  sequenceOrder: number;
  partCode: string;
  partName: string;
  partType: SchemaPartType;
  consumableSubType: ConsumableSubType | null;
  allowMissing: boolean;
  isSalvageable: boolean;
  coordX: number;
  coordY: number;
  bboxYmin: number;
  bboxXmin: number;
  bboxYmax: number;
  bboxXmax: number;
  aiConfidence: number | null;
}

export const GEMINI_SCHEMA_SYSTEM_PROMPT = `Sen TechCity ERP Kalite Kontrol ve Teknik Servis sisteminin uzman görsel analiz motorusun.
Sana tek bir ürünün tüm kutu içi parçalarını, aksesuarlarını ve dış kasa açılarını (ön, arka, yan, alt, üst vb.) düzenli bir ızgara (grid) veya hücreler halinde barındıran bir ana şema görseli verilecek.

GÖREVİN:
1. Görseldeki her bir bağımsız hücreyi (çerçeve/kutu veya ayrılmış bileşen alanını) soldan sağa, yukarıdan aşağıya okuma sırasıyla tespit et.
2. Her hücre için görselin tamamına göre 0-1000 aralığında normalize edilmiş sıkı (tight) bounding box koordinatlarını [ymin, xmin, ymax, xmax] olarak döndür:
   - 0 sol/üst kenar, 1000 sağ/alt kenardır.
   - Hücrenin dış sınır çizgilerini taşmadan, içindeki nesneyi ve varsa hücre etiketini kapsayacak şekilde çerçevele.
   - İki hücrenin bounding box'ı gereksiz yere örtüşmemelidir.
3. Her hücreye benzersiz artan sıra numarası (sequenceOrder: 1, 2, 3...) ve kısa kod (partCode: "C01", "C02" veya görselde basılı kod varsa "A1", "1" vb.) ata.
4. Parçayı 3 kategoriden birine kesin olarak sınıflandır:
   - "CHASSIS_ANGLE": Ürün ana gövdesinin dış kasa açısı (Örn: Ön Görünüm, Arka Panel, Ekran Yüzeyi, Alt Kapak). Bu hücrelerde "Kutudan Çıkmadı (Yok)" seçeneği kapalı olacaktır.
   - "ACCESSORY_CONSUMABLE": Kutudan çıkması gereken aksesuar veya sarf malzeme (Örn: Güç Kablosu, Şarj İstasyonu, Mop Bezi, HEPA Filtre, Kullanım Kılavuzu).
   - "SPARE_PART": Ürünün sökülebilir/değiştirilebilir modüler yedek parçası (Örn: Su Haznesi, Toz Haznesi, Ana Fırça, Batarya Kapağı).
5. Parça adını net, kısa ve Türkçe yaz (maksimum 60 karakter). Boş dekoratif başlık alanlarını hücre olarak ekleme.`;

export const GEMINI_SCHEMA_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  required: ['schemaSummary', 'cells'],
  properties: {
    schemaSummary: {
      type: 'OBJECT',
      required: ['detectedGridRows', 'detectedGridCols', 'imageQualityOk'],
      properties: {
        detectedGridRows: { type: 'INTEGER' },
        detectedGridCols: { type: 'INTEGER' },
        imageQualityOk: { type: 'BOOLEAN' },
        qualityWarning: { type: 'STRING' },
      },
    },
    cells: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        required: [
          'sequenceOrder',
          'partCode',
          'partName',
          'partType',
          'isSalvageable',
          'allowMissingSelection',
          'box2d',
          'confidence',
        ],
        properties: {
          sequenceOrder: { type: 'INTEGER' },
          partCode: { type: 'STRING' },
          partName: { type: 'STRING' },
          partType: {
            type: 'STRING',
            enum: ['CHASSIS_ANGLE', 'ACCESSORY_CONSUMABLE', 'SPARE_PART'],
          },
          consumableSubType: {
            type: 'STRING',
            enum: [
              'CABLE_ADAPTER',
              'FILTER_BRUSH',
              'CONTAINER_TANK',
              'COVER_HOUSING',
              'MANUAL_ACCESSORY',
              'NONE',
            ],
          },
          isSalvageable: { type: 'BOOLEAN' },
          allowMissingSelection: { type: 'BOOLEAN' },
          box2d: {
            type: 'OBJECT',
            required: ['ymin', 'xmin', 'ymax', 'xmax'],
            properties: {
              ymin: { type: 'INTEGER' },
              xmin: { type: 'INTEGER' },
              ymax: { type: 'INTEGER' },
              xmax: { type: 'INTEGER' },
            },
          },
          confidence: { type: 'NUMBER' },
        },
      },
    },
    suggestedFunctionalCheckpoints: {
      type: 'ARRAY',
      items: { type: 'STRING' },
    },
  },
} as const;

function clampInt(val: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(val)));
}

function normalizePartType(raw: unknown): SchemaPartType {
  if (raw === 'CHASSIS_ANGLE' || raw === 'ACCESSORY_CONSUMABLE' || raw === 'SPARE_PART') {
    return raw;
  }
  return 'SPARE_PART';
}

function normalizeSubType(raw: unknown): ConsumableSubType | null {
  if (
    raw === 'CABLE_ADAPTER' ||
    raw === 'FILTER_BRUSH' ||
    raw === 'CONTAINER_TANK' ||
    raw === 'COVER_HOUSING' ||
    raw === 'MANUAL_ACCESSORY' ||
    raw === 'NONE'
  ) {
    return raw;
  }
  return null;
}

/**
 * Gemini Structured Output yanıtını (veya legacy `parts` dizisini) doğrular,
 * 0..1000 bounding box sınırlarını clamp eder ve CHASSIS_ANGLE iş kuralını uygular.
 */
export function normalizeGeminiSchemaCells(parsed: unknown, maxCells = 60): NormalizedSchemaCell[] {
  if (!parsed || typeof parsed !== 'object') return [];
  const obj = parsed as Record<string, unknown>;
  const rawList = Array.isArray(obj.cells)
    ? obj.cells
    : Array.isArray(obj.parts)
      ? obj.parts
      : [];
  if (rawList.length === 0) return [];

  const total = Math.min(rawList.length, maxCells);
  const cols = total <= 4 ? 2 : total <= 9 ? 3 : total <= 12 ? 4 : 5;
  const rows = Math.ceil(total / cols);
  const seenCodes = new Set<string>();
  const out: NormalizedSchemaCell[] = [];

  for (let idx = 0; idx < total; idx++) {
    const item = rawList[idx];
    if (!item || typeof item !== 'object') continue;
    const p = item as Record<string, unknown>;

    const rawCode = String(p.partCode || `C${String(idx + 1).padStart(2, '0')}`)
      .trim()
      .toUpperCase()
      .slice(0, 10);
    let code = rawCode || `C${String(idx + 1).padStart(2, '0')}`;
    if (seenCodes.has(code)) {
      code = `${code.slice(0, 7)}_${idx + 1}`;
    }
    seenCodes.add(code);

    const partType = normalizePartType(p.partType);
    const consumableSubType = normalizeSubType(p.consumableSubType);
    const isChassis = partType === 'CHASSIS_ANGLE';

    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const fbXmin = clampInt((col / cols) * 1000, 0, 950);
    const fbXmax = clampInt(((col + 1) / cols) * 1000, fbXmin + 35, 1000);
    const fbYmin = clampInt((row / rows) * 1000, 0, 950);
    const fbYmax = clampInt(((row + 1) / rows) * 1000, fbYmin + 35, 1000);

    const box = p.box2d && typeof p.box2d === 'object' ? (p.box2d as Record<string, unknown>) : null;
    let ymin = fbYmin;
    let xmin = fbXmin;
    let ymax = fbYmax;
    let xmax = fbXmax;

    if (box) {
      const rYmin = Number(box.ymin);
      const rXmin = Number(box.xmin);
      const rYmax = Number(box.ymax);
      const rXmax = Number(box.xmax);
      const valid =
        Number.isFinite(rYmin) &&
        Number.isFinite(rXmin) &&
        Number.isFinite(rYmax) &&
        Number.isFinite(rXmax) &&
        rXmax - rXmin >= 35 &&
        rYmax - rYmin >= 35;

      if (valid) {
        xmin = clampInt(rXmin, 0, 965);
        ymin = clampInt(rYmin, 0, 965);
        xmax = clampInt(rXmax, xmin + 35, 1000);
        ymax = clampInt(rYmax, ymin + 35, 1000);
      }
    } else if (Number.isFinite(Number(p.coordX)) && Number.isFinite(Number(p.coordY))) {
      const cx = clampInt(Number(p.coordX) * 10, 80, 920);
      const cy = clampInt(Number(p.coordY) * 10, 80, 920);
      xmin = clampInt(cx - 120, 0, 900);
      xmax = clampInt(cx + 120, xmin + 35, 1000);
      ymin = clampInt(cy - 120, 0, 900);
      ymax = clampInt(cy + 120, ymin + 35, 1000);
    }

    const coordX = Number((((xmin + xmax) / 2) / 10).toFixed(2));
    const coordY = Number((((ymin + ymax) / 2) / 10).toFixed(2));
    const seqRaw = Number(p.sequenceOrder);
    const sequenceOrder = Number.isFinite(seqRaw) && seqRaw > 0 ? Math.round(seqRaw) : idx + 1;

    const confRaw = Number(p.confidence);
    const aiConfidence =
      Number.isFinite(confRaw) && confRaw >= 0 && confRaw <= 1
        ? Number(confRaw.toFixed(3))
        : null;

    out.push({
      sequenceOrder,
      partCode: code,
      partName: String(p.partName || `Parça ${code}`).trim().slice(0, 140),
      partType,
      consumableSubType: isChassis ? 'NONE' : consumableSubType,
      allowMissing: isChassis ? false : p.allowMissingSelection !== false,
      isSalvageable: isChassis ? false : p.isSalvageable !== false,
      coordX: Math.min(98, Math.max(2, coordX)),
      coordY: Math.min(98, Math.max(2, coordY)),
      bboxYmin: ymin,
      bboxXmin: xmin,
      bboxYmax: ymax,
      bboxXmax: xmax,
      aiConfidence,
    });
  }

  return out.sort((a, b) => a.sequenceOrder - b.sequenceOrder);
}
