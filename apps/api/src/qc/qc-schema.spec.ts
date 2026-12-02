import 'reflect-metadata';
import { PERMS_KEY } from '../auth/decorators';
import { normalizeGeminiSchemaCells } from './qc-schema-ai';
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
          allowMissingSelection: true, // CHASSIS_ANGLE ise false'a zorlanmalı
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
    expect(cells[0].allowMissing).toBe(false);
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
