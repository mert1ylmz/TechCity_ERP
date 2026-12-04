import 'reflect-metadata';
import { PERMS_KEY } from '../auth/decorators';
import {
  extractDuplicateCellWarnings,
  GeminiSchemaVisionError,
  normalizeGeminiSchemaCells,
  requestGeminiSchemaVision,
} from './qc-schema-ai';
import { QcController } from './qc.controller';

describe('QC Schema AI Normalization & RBAC Guards', () => {
  it('normalizes Gemini Structured Output bounding boxes and enforces CHASSIS_ANGLE rules', () => {
    const cells = normalizeGeminiSchemaCells({
      schemaSummary: { detectedGridRows: 2, detectedGridCols: 2, imageQualityOk: true },
      cells: [
        {
          sequenceOrder: 2,
          partCode: 'c02',
          partName: 'Su Haznesi ve Mop Modülü',
          partType: 'SPARE_PART',
          consumableSubType: 'CONTAINER_TANK',
          isSalvageable: true,
          allowMissingSelection: true,
          box2d: { ymin: 100, xmin: 520, ymax: 480, xmax: 950 },
          confidence: 0.94,
        },
        {
          sequenceOrder: 1,
          partCode: 'c01',
          partName: 'Ana Gövde Üst Görünüm',
          partType: 'CHASSIS_ANGLE',
          consumableSubType: 'COVER_HOUSING',
          isSalvageable: true, // CHASSIS_ANGLE ise false'a zorlanmalı
          allowMissingSelection: false, // yok sayılmalı: Yok her hücrede açık
          box2d: { ymin: -20, xmin: 10, ymax: 490, xmax: 490 },
          confidence: 0.98,
        },
        {
          sequenceOrder: 3,
          partCode: 'c01', // mükerrer kod otomatik benzersizleştirilmeli
          partName: 'Güç Kablosu',
          partType: 'ACCESSORY_CONSUMABLE',
          consumableSubType: 'CABLE_ADAPTER',
          isSalvageable: false,
          allowMissingSelection: true,
          box2d: { ymin: 520, xmin: 20, ymax: 960, xmax: 480 },
          confidence: 0.91,
        },
      ],
    });

    expect(cells).toHaveLength(3);

    // sequenceOrder sırasına göre sıralanmalı
    expect(cells[0].sequenceOrder).toBe(1);
    expect(cells[0].partCode).toBe('C01');
    expect(cells[0].partType).toBe('CHASSIS_ANGLE');
    expect(cells[0].allowMissing).toBe(true); // Yok her hücrede seçilebilir
    expect(cells[0].isSalvageable).toBe(false);
    expect(cells[0].consumableSubType).toBe('NONE');
    expect(cells[0].bboxYmin).toBe(0); // clamp
    expect(cells[0].coordX).toBe(25);
    expect(cells[0].coordY).toBe(24.5);

    expect(cells[1].sequenceOrder).toBe(2);
    expect(cells[1].partCode).toBe('C02');
    expect(cells[1].allowMissing).toBe(true);
    expect(cells[1].isSalvageable).toBe(true);

    expect(cells[2].sequenceOrder).toBe(3);
    expect(cells[2].partCode).not.toBe('C01');
    expect(cells[2].partType).toBe('ACCESSORY_CONSUMABLE');
    expect(cells[2].allowMissing).toBe(true);

    // Açı adı parça adı olarak kalmamalı: açı viewLabel'a taşınır, varsayılan kontrol yüzeyi atanır
    expect(cells[0].viewLabel).toBe('Üst Görünüm');
    expect(cells[0].partName).toBe('Üst Kapak');
    expect(cells[0].targetX).toBe(25);
    expect(cells[1].viewLabel).toBeNull();
    expect(cells[1].targetX).toBeNull();
  });

  it('splits chassis view cells into named inspection targets with pins inside the cell', () => {
    const cells = normalizeGeminiSchemaCells({
      cells: [
        {
          sequenceOrder: 10,
          partCode: '10',
          partName: 'Dış Kasa (Sol Görünüm)',
          partType: 'CHASSIS_ANGLE',
          viewLabel: 'Sol Görünüm',
          inspectionTargets: [
            { partName: 'Sol Yan Panel', point: { x: 850, y: 500 } },
            { partName: 'Sol Tekerlek', point: { x: 2000, y: 640 } }, // hücre dışı → kutuya sıkıştırılmalı
            { partName: 'Sağ Görünüm', point: { x: 820, y: 500 } }, // açı adı hedef olamaz
          ],
          box2d: { ymin: 440, xmin: 790, ymax: 700, xmax: 970 },
          confidence: 0.9,
        },
      ],
    });

    expect(cells.map((c) => c.partCode)).toEqual(['10A', '10B']);
    expect(cells.map((c) => c.partName)).toEqual(['Sol Yan Panel', 'Sol Tekerlek']);
    expect(cells.every((c) => c.viewLabel === 'Sol Görünüm')).toBe(true);
    expect(cells.every((c) => c.bboxXmin === 790 && c.bboxXmax === 970)).toBe(true);
    expect(cells[0].targetX).toBe(85);
    expect(cells[1].targetX).toBe(97);
    expect(cells[1].targetY).toBe(64);
  });

  it('reclassifies legacy view-named spare parts as chassis angles and reports duplicate cells', () => {
    const parsed = {
      cells: [
        { sequenceOrder: 9, partCode: '9', partName: 'DIŞ KASA (SAĞ GÖRÜNÜM)', partType: 'SPARE_PART', box2d: { ymin: 440, xmin: 600, ymax: 700, xmax: 780 } },
        { sequenceOrder: 10, partCode: '10', partName: 'DIŞ KASA (SOL GÖRÜNÜM)', partType: 'SPARE_PART', duplicateOfSequence: 9, box2d: { ymin: 440, xmin: 790, ymax: 700, xmax: 970 } },
      ],
    };
    const cells = normalizeGeminiSchemaCells(parsed);
    expect(cells.map((c) => c.partType)).toEqual(['CHASSIS_ANGLE', 'CHASSIS_ANGLE']);
    expect(cells.map((c) => c.partName)).toEqual(['Sağ Yan Panel', 'Sol Yan Panel']);
    expect(cells.every((c) => !c.isSalvageable && c.allowMissing)).toBe(true);
    expect(extractDuplicateCellWarnings(parsed)).toEqual([{ sequenceOrder: 10, duplicateOfSequence: 9 }]);
  });

  describe('requestGeminiSchemaVision', () => {
    const okBody = (payload: unknown) =>
      ({ ok: true, status: 200, json: async () => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(payload) }] } }] }) }) as Response;
    const errBody = (status: number) => ({ ok: false, status, json: async () => ({}) }) as Response;
    const base = { apiKey: 'k', mimeType: 'image/jpeg', imageBase64: 'AAAA', userPrompt: 'p', sleep: async () => undefined };

    it('drops retired models (404) and retries overloaded ones (503) until a model answers', async () => {
      const calls: string[] = [];
      const responses: Record<string, Response[]> = {
        'm-retired': [errBody(404)],
        'm-busy': [errBody(503), okBody({ cells: [{ partName: 'Hortum' }] })],
      };
      const fetchImpl = (async (url: string) => {
        const model = /models\/([^:]+):/.exec(url)![1];
        calls.push(model);
        return responses[model].shift()!;
      }) as unknown as typeof fetch;

      const res = await requestGeminiSchemaVision({ ...base, models: ['m-retired', 'm-busy'], fetchImpl, retryDelaysMs: [1] });
      expect(res.model).toBe('m-busy');
      expect(res.parsed).toEqual({ cells: [{ partName: 'Hortum' }] });
      expect(calls).toEqual(['m-retired', 'm-busy', 'm-busy']);
    });

    it('throws an overload error with every attempt instead of returning fallback parts', async () => {
      const fetchImpl = (async () => errBody(503)) as unknown as typeof fetch;
      const err = await requestGeminiSchemaVision({ ...base, models: ['a', 'b'], fetchImpl, retryDelaysMs: [1] }).catch((e) => e);
      expect(err).toBeInstanceOf(GeminiSchemaVisionError);
      expect(err.overloaded).toBe(true);
      expect(err.attempts).toHaveLength(4);
      expect(err.message).toContain('Mevcut şema korunuyor');
    });
  });

  it('requires qc.manage permission on all product schema mutation endpoints', () => {
    const mutationMethods: Array<keyof QcController> = [
      'createProductSchema',
      'generateAiProductSchema',
      'uploadAndAnalyzeProductSchema',
      'verifyProductSchema',
      'deleteProductSchema',
      'addSchemaPart',
      'updateSchemaPart',
      'deleteSchemaPart',
    ];

    for (const methodName of mutationMethods) {
      const handler = QcController.prototype[methodName] as object;
      const perms = Reflect.getMetadata(PERMS_KEY, handler);
      expect(perms).toEqual(['qc.manage']);
    }

    const readHandler = QcController.prototype.getProductSchema as object;
    expect(Reflect.getMetadata(PERMS_KEY, readHandler)).toEqual(['qc.read']);
  });
});
