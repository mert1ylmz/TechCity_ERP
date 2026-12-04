/**
 * Eski şemalarda "Dış Kasa (Sol Görünüm)" gibi kamera açısı adıyla kaydedilmiş hücreleri yeni yapıya taşır:
 *  - partType → CHASSIS_ANGLE (yanlışlıkla yedek parça sayılanlar dahil)
 *  - viewLabel ← açı adı, partName ← o açıda kontrol edilecek yüzey (Sol Yan Panel vb.)
 *  - targetX/Y ← hücre merkezi (yönetici ürün kartından düzeltebilir)
 *  - stoğu olmayan dış kasa satırları sarf listesinden silinir
 *
 * Kullanım: node --env-file=../../.env ../../node_modules/ts-node/dist/bin.js prisma/backfill-schema-view-labels.ts [--apply]
 * --apply verilmezse yalnızca yapılacak değişiklikleri listeler.
 */
import { PrismaClient } from '@prisma/client';
import { defaultTargetNameForView, extractViewLabel, isViewOnlyName } from '../src/qc/qc-schema-ai';

const prisma = new PrismaClient();
const apply = process.argv.includes('--apply');

async function main() {
  const parts = await prisma.schemaPart.findMany({
    where: { viewLabel: null },
    include: {
      schema: { select: { version: true, isActive: true, product: { select: { name: true } } } },
      stocks: { select: { id: true, quantityAvailable: true, quantityReserved: true } },
    },
  });

  let changed = 0;
  for (const pt of parts) {
    if (!isViewOnlyName(pt.partName)) continue;
    const viewLabel = extractViewLabel(pt.partName);
    const partName = defaultTargetNameForView(viewLabel);
    const hasBox = pt.bboxXmin != null && pt.bboxXmax != null && pt.bboxYmin != null && pt.bboxYmax != null;
    const targetX = hasBox ? Number((((pt.bboxXmin! + pt.bboxXmax!) / 2) / 10).toFixed(2)) : Number(pt.coordX);
    const targetY = hasBox ? Number((((pt.bboxYmin! + pt.bboxYmax!) / 2) / 10).toFixed(2)) : Number(pt.coordY);
    const emptyStocks = pt.stocks.filter((s) => s.quantityAvailable === 0 && s.quantityReserved === 0);

    changed += 1;
    console.log(
      `${pt.schema.isActive ? '[AKTİF]' : '[pasif]'} ${pt.schema.product.name} v${pt.schema.version} #${pt.partCode}: ` +
        `"${pt.partName}" (${pt.partType}) → "${partName}" · ${viewLabel ?? '-'}` +
        (emptyStocks.length ? ` · ${emptyStocks.length} boş sarf satırı silinecek` : ''),
    );
    if (!apply) continue;

    await prisma.$transaction([
      prisma.schemaPart.update({
        where: { id: pt.id },
        data: {
          partType: 'CHASSIS_ANGLE',
          consumableSubType: 'NONE',
          allowMissing: false,
          isSalvageable: false,
          viewLabel,
          partName,
          ...(pt.targetX == null || pt.targetY == null ? { targetX, targetY } : {}),
        },
      }),
      prisma.sparePartInventory.deleteMany({ where: { id: { in: emptyStocks.map((s) => s.id) } } }),
    ]);
  }

  console.log(`\n${changed} hücre ${apply ? 'güncellendi' : 'güncellenecek (uygulamak için --apply)'}.`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
