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
  viewLabel: string | null;
  consumableSubType: ConsumableSubType | null;
  allowMissing: boolean;
  isSalvageable: boolean;
  coordX: number;
  coordY: number;
  targetX: number | null;
  targetY: number | null;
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
   - "CHASSIS_ANGLE": Ürün ana gövdesinin bir açıdan çekilmiş dış kasa görüntüsü (sağ/sol/ön/arka/üst/alt/perspektif görünüm).
   - "ACCESSORY_CONSUMABLE": Kutudan çıkması gereken aksesuar veya sarf malzeme (Örn: Güç Kablosu, Şarj İstasyonu, Mop Bezi, HEPA Filtre, Kullanım Kılavuzu).
   - "SPARE_PART": Ürünün sökülebilir/değiştirilebilir modüler yedek parçası (Örn: Su Haznesi, Toz Haznesi, Ana Fırça, Batarya Kapağı).
5. Parça adını net, kısa ve Türkçe yaz (maksimum 60 karakter). Boş dekoratif başlık alanlarını hücre olarak ekleme.
6. CHASSIS_ANGLE hücreleri için KRİTİK KURAL — açı adı parça adı DEĞİLDİR:
   - "viewLabel" alanına kamera açısını yaz (Örn: "Sol Görünüm", "Üst Görünüm"). Açıyı hücre etiketinden değil, görselde gerçekte görünen yönden belirle.
   - "inspectionTargets" alanına bu açıda görünen ve personelin çizik/çatlak/kırık kontrolü yapacağı 1-3 fiziksel yüzey/parçayı yaz (Örn: "Sol Yan Panel", "Sol Tekerlek", "Üst Kapak ve Taşıma Kolu", "Alt Taban", "Arka Panel ve Kablo Girişi").
     Her hedef için o yüzeyin görsel üzerindeki merkez noktasını 0-1000 aralığında "point": { "x", "y" } olarak ver (nokta mutlaka hücrenin bounding box'ı içinde olmalı).
   - "partName" alanına ilk (ana) hedefin adını yaz. "Sağ Görünüm", "Sol Görünüm", "Dış Kasa (Ön Görünüm)" gibi açı isimlerini ASLA partName veya hedef adı olarak kullanma.
7. Aynı fotoğrafın veya aynı açının birden fazla hücrede tekrar kullanıldığını fark edersen (Örn: "Sağ Görünüm" ve "Sol Görünüm" etiketli iki hücre aynı yönü gösteriyorsa), sonraki hücrenin "duplicateOfSequence" alanına ilk hücrenin sequenceOrder değerini yaz. Tekrar yoksa bu alanı boş bırak.`;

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
          viewLabel: { type: 'STRING', nullable: true },
          inspectionTargets: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              required: ['partName', 'point'],
              properties: {
                partName: { type: 'STRING' },
                point: {
                  type: 'OBJECT',
                  required: ['x', 'y'],
                  properties: {
                    x: { type: 'INTEGER' },
                    y: { type: 'INTEGER' },
                  },
                },
              },
            },
          },
          duplicateOfSequence: { type: 'INTEGER', nullable: true },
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

// JS \b Türkçe harflerde (ü, ğ, ö) çalışmadığı için Unicode harf sınırı kullanılır
const word = (w: string) => new RegExp(`(^|[^\\p{L}])${w}($|[^\\p{L}])`, 'u');

const VIEW_KEYWORDS: Array<{ re: RegExp; view: string; target: string }> = [
  { re: word('sol'), view: 'Sol Görünüm', target: 'Sol Yan Panel' },
  { re: word('sağ'), view: 'Sağ Görünüm', target: 'Sağ Yan Panel' },
  { re: word('ön'), view: 'Ön Görünüm', target: 'Ön Panel' },
  { re: word('arka'), view: 'Arka Görünüm', target: 'Arka Panel' },
  { re: word('üst'), view: 'Üst Görünüm', target: 'Üst Kapak' },
  { re: word('alt'), view: 'Alt Görünüm', target: 'Alt Taban' },
  { re: /perspektif|izometrik|genel/u, view: 'Perspektif Görünüm', target: 'Genel Gövde Yüzeyi' },
];

const VIEW_NAME_RE = /görünüm|görünüş|(^|[^\p{L}])(view|açısı|açı)($|[^\p{L}])/u;

/** "Dış Kasa (Sol Görünüm)" gibi parça adı yerine yazılmış kamera açısı isimlerini yakalar */
export function isViewOnlyName(name: string): boolean {
  return VIEW_NAME_RE.test(name.toLocaleLowerCase('tr-TR'));
}

/** Serbest metinden standart açı etiketini ("Sol Görünüm") çıkarır */
export function extractViewLabel(text: string): string | null {
  const lower = text.toLocaleLowerCase('tr-TR');
  for (const k of VIEW_KEYWORDS) {
    if (k.re.test(lower)) return k.view;
  }
  return isViewOnlyName(text) ? text.replace(/^.*\(([^)]+)\).*$/, '$1').trim().slice(0, 60) : null;
}

/** Açı etiketinden, o açıda kontrol edilecek varsayılan yüzey adını türetir */
export function defaultTargetNameForView(viewLabel: string | null): string {
  const lower = (viewLabel ?? '').toLocaleLowerCase('tr-TR');
  for (const k of VIEW_KEYWORDS) {
    if (k.re.test(lower)) return k.target;
  }
  return 'Dış Kasa Yüzeyi';
}

/** Gemini'nin "aynı görsel tekrar kullanılmış" işaretlerini (duplicateOfSequence) okunabilir uyarıya çevirir */
export function extractDuplicateCellWarnings(parsed: unknown): Array<{ sequenceOrder: number; duplicateOfSequence: number }> {
  if (!parsed || typeof parsed !== 'object') return [];
  const list = (parsed as Record<string, unknown>).cells;
  if (!Array.isArray(list)) return [];
  const out: Array<{ sequenceOrder: number; duplicateOfSequence: number }> = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const p = item as Record<string, unknown>;
    const seq = Number(p.sequenceOrder);
    const dup = Number(p.duplicateOfSequence);
    if (Number.isFinite(seq) && Number.isFinite(dup) && dup > 0 && dup !== seq) {
      out.push({ sequenceOrder: Math.round(seq), duplicateOfSequence: Math.round(dup) });
    }
  }
  return out;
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
    const code = rawCode || `C${String(idx + 1).padStart(2, '0')}`;
    const claimCode = (candidate: string): string => {
      let c = candidate;
      if (seenCodes.has(c)) c = `${c.slice(0, 7)}_${idx + 1}`;
      seenCodes.add(c);
      return c;
    };

    const rawName = String(p.partName || '').trim();
    // Eski/yanlış sınıflanmış yanıtlarda "Dış Kasa (Sol Görünüm)" yedek parça olarak gelebiliyor
    const partType: SchemaPartType =
      rawName && isViewOnlyName(rawName) ? 'CHASSIS_ANGLE' : normalizePartType(p.partType);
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

    const base = {
      sequenceOrder,
      partType,
      consumableSubType: isChassis ? ('NONE' as const) : consumableSubType,
      // KK personeli her hücreyi (dış kasa yüzeyleri dahil) "Yok" olarak işaretleyebilir
      allowMissing: true,
      isSalvageable: isChassis ? false : p.isSalvageable !== false,
      coordX: Math.min(98, Math.max(2, coordX)),
      coordY: Math.min(98, Math.max(2, coordY)),
      bboxYmin: ymin,
      bboxXmin: xmin,
      bboxYmax: ymax,
      bboxXmax: xmax,
      aiConfidence,
    };

    if (!isChassis) {
      out.push({
        ...base,
        partCode: claimCode(code),
        partName: (rawName || `Parça ${code}`).slice(0, 140),
        viewLabel: null,
        targetX: null,
        targetY: null,
      });
      continue;
    }

    // Dış kasa hücresi: açı etiketi ayrı tutulur, kontrol edilecek her yüzey kendi hedef noktasıyla ayrı satır olur
    const rawView = typeof p.viewLabel === 'string' ? p.viewLabel.trim() : '';
    const viewLabel = (rawView ? extractViewLabel(rawView) ?? rawView.slice(0, 60) : null) ?? extractViewLabel(rawName);
    const targets: Array<{ name: string; x: number; y: number }> = [];
    if (Array.isArray(p.inspectionTargets)) {
      for (const t of p.inspectionTargets.slice(0, 3)) {
        if (!t || typeof t !== 'object') continue;
        const tr = t as Record<string, unknown>;
        const name = String(tr.partName || '').trim().slice(0, 140);
        if (!name || isViewOnlyName(name)) continue;
        const pt = tr.point && typeof tr.point === 'object' ? (tr.point as Record<string, unknown>) : {};
        const px = Number(pt.x);
        const py = Number(pt.y);
        targets.push({
          name,
          x: Number.isFinite(px) ? clampInt(px, xmin, xmax) : (xmin + xmax) / 2,
          y: Number.isFinite(py) ? clampInt(py, ymin, ymax) : (ymin + ymax) / 2,
        });
      }
    }
    if (targets.length === 0) {
      const name = rawName && !isViewOnlyName(rawName) ? rawName.slice(0, 140) : defaultTargetNameForView(viewLabel);
      targets.push({ name, x: (xmin + xmax) / 2, y: (ymin + ymax) / 2 });
    }

    targets.forEach((t, tIdx) => {
      out.push({
        ...base,
        partCode: claimCode(targets.length > 1 ? `${code.slice(0, 8)}${String.fromCharCode(65 + tIdx)}` : code),
        partName: t.name,
        viewLabel,
        targetX: Number((t.x / 10).toFixed(2)),
        targetY: Number((t.y / 10).toFixed(2)),
      });
    });
  }

  return out.sort((a, b) => a.sequenceOrder - b.sequenceOrder);
}

// gemini-2.5-flash yeni kullanıcılara kapatıldı (404); sıra = önce en hızlı/güncel model
export const GEMINI_SCHEMA_MODELS = ['gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-3-flash-preview'];

export class GeminiSchemaVisionError extends Error {
  constructor(
    message: string,
    readonly attempts: string[],
    readonly overloaded: boolean,
  ) {
    super(message);
  }
}

interface GeminiSchemaVisionOptions {
  apiKey: string;
  mimeType: string;
  imageBase64: string;
  userPrompt: string;
  models?: string[];
  /** Tek istek zaman aşımı (15+ hücreli görsellerde yapılandırılmış çıktı 20 sn'yi aşabiliyor) */
  requestTimeoutMs?: number;
  /** Yoğunluk (503/429) durumunda turlar arası bekleme süreleri */
  retryDelaysMs?: number[];
  /** Tüm denemeler için üst süre sınırı */
  totalBudgetMs?: number;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Şema görselini Gemini Vision'a gönderir. Kalıcı hatalarda (404/400) modeli listeden çıkarır,
 * geçici hatalarda (503/429/zaman aşımı) bekleyip tekrar dener. Hiçbir model yanıt vermezse
 * nedenleri toplayan GeminiSchemaVisionError fırlatır — çağıran taraf sahte şema üretmemelidir.
 */
export async function requestGeminiSchemaVision(opts: GeminiSchemaVisionOptions): Promise<{ parsed: unknown; model: string }> {
  const fetchFn = opts.fetchImpl ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const requestTimeoutMs = opts.requestTimeoutMs ?? 75000;
  const retryDelays = opts.retryDelaysMs ?? [5000, 12000];
  const deadline = Date.now() + (opts.totalBudgetMs ?? 170000);
  let models = [...(opts.models ?? GEMINI_SCHEMA_MODELS)];
  const attempts: string[] = [];
  let overloaded = false;

  const body = JSON.stringify({
    systemInstruction: { parts: [{ text: GEMINI_SCHEMA_SYSTEM_PROMPT }] },
    contents: [{ parts: [{ inlineData: { mimeType: opts.mimeType, data: opts.imageBase64 } }, { text: opts.userPrompt }] }],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: 'application/json',
      responseSchema: GEMINI_SCHEMA_RESPONSE_SCHEMA,
    },
  });

  for (let round = 0; round <= retryDelays.length && models.length > 0; round++) {
    if (round > 0) {
      const wait = retryDelays[round - 1];
      if (Date.now() + wait >= deadline) break;
      await sleep(wait);
    }
    for (const model of [...models]) {
      const remaining = deadline - Date.now();
      if (remaining <= 1000) break;
      try {
        const res = await fetchFn(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(opts.apiKey)}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body,
            signal: AbortSignal.timeout(Math.min(requestTimeoutMs, remaining)),
          },
        );
        if (!res.ok) {
          attempts.push(`${model}: HTTP ${res.status}`);
          if (res.status === 503 || res.status === 429) overloaded = true;
          else if (res.status === 404 || res.status === 400 || res.status === 403) models = models.filter((m) => m !== model);
          continue;
        }
        const json: any = await res.json();
        const txt = json?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (!txt) {
          attempts.push(`${model}: boş yanıt`);
          continue;
        }
        return { parsed: JSON.parse(txt), model };
      } catch (err) {
        const e = err as Error;
        const timedOut = e.name === 'TimeoutError' || e.name === 'AbortError';
        if (timedOut) overloaded = true;
        attempts.push(`${model}: ${timedOut ? 'zaman aşımı' : e.message}`);
      }
    }
  }

  throw new GeminiSchemaVisionError(
    overloaded
      ? 'Gemini şu an yoğunluk nedeniyle yanıt vermiyor; şema tanınamadı. Mevcut şema korunuyor, birkaç dakika sonra tekrar yükleyin.'
      : 'Gemini şema görselini analiz edemedi; şema tanınamadı. Mevcut şema korunuyor.',
    attempts,
    overloaded,
  );
}
