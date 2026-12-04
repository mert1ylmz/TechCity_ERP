import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as fs from 'fs';
import * as path from 'path';
import { AuthUser } from '../auth/decorators';
import { PrismaService } from '../prisma/prisma.service';

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const IMAGE_EXT: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
};

/** Personelin kendi muayene ettiği cihazlara ait müşteri iadeleri (KK masaüstü "İadeler" sayfası) */
@Injectable()
export class QcCustomerReturnsService {
  constructor(private prisma: PrismaService) {}

  /** Personelin muayene ettiği (iptal edilmemiş) cihazlar */
  private inspectedByUser(userId: string): Prisma.UnitWhereInput {
    return {
      OR: [
        { qcCompletedById: userId },
        { qcStartedById: userId },
        { inspections: { some: { inspectorId: userId, cancelledAt: null } } },
      ],
    };
  }

  async listMine(user: AuthUser) {
    const items = await this.prisma.marketplaceReturnItem.findMany({
      where: { unitId: { not: null }, unit: this.inspectedByUser(user.id) },
      orderBy: [{ receivedAt: 'desc' }, { createdAt: 'desc' }],
      take: 200,
      include: {
        images: { orderBy: { createdAt: 'asc' }, select: { id: true, url: true, createdAt: true } },
        return: {
          select: {
            id: true,
            externalClaimId: true,
            externalOrderId: true,
            status: true,
            decision: true,
            reasonCode: true,
            reasonText: true,
            decisionNote: true,
            createdAt: true,
            account: { select: { storeName: true, channel: true } },
          },
        },
        unit: {
          select: {
            id: true,
            erpSerial: true,
            barcodeCode: true,
            originalBarcodeCode: true,
            status: true,
            qcGrade: true,
            variant: { select: { sku: true, product: { select: { name: true } } } },
          },
        },
      },
    });

    return items.map((it) => ({
      id: it.id,
      returnId: it.returnId,
      productName: it.unit?.variant.product.name ?? it.productName ?? '—',
      barcode: it.unit?.barcodeCode ?? it.unit?.originalBarcodeCode ?? it.externalBarcode ?? null,
      erpSerial: it.unit?.erpSerial ?? null,
      sku: it.unit?.variant.sku ?? it.externalSku ?? null,
      unitStatus: it.unit?.status ?? null,
      qcGrade: it.unit?.qcGrade ?? null,
      claimId: it.return.externalClaimId,
      orderNo: it.return.externalOrderId,
      channel: it.return.account?.storeName ?? it.return.account?.channel ?? null,
      reasonCode: it.return.reasonCode,
      reasonText: it.return.reasonText,
      decisionNote: it.return.decisionNote,
      returnStatus: it.return.status,
      decision: it.return.decision,
      receivedAt: it.receivedAt,
      createdAt: it.return.createdAt,
      images: it.images,
    }));
  }

  /** İade kalemine sonradan görsel iliştirir; yalnızca cihazı muayene eden personel ekleyebilir */
  async addImage(user: AuthUser, returnItemId: string, imageBase64: string, mimeType: string) {
    const item = await this.prisma.marketplaceReturnItem.findFirst({
      where: { id: returnItemId, unitId: { not: null }, unit: this.inspectedByUser(user.id) },
      select: { id: true },
    });
    if (!item) {
      const exists = await this.prisma.marketplaceReturnItem.findUnique({ where: { id: returnItemId }, select: { id: true } });
      if (!exists) throw new NotFoundException('İade kalemi bulunamadı');
      throw new ForbiddenException('Bu iade, muayene ettiğiniz bir cihaza ait değil');
    }

    const ext = IMAGE_EXT[mimeType.toLowerCase()];
    if (!ext) throw new BadRequestException('Yalnızca PNG, JPEG veya WEBP görsel yüklenebilir');
    const clean = imageBase64.replace(/^data:[^;]+;base64,/, '').trim();
    if (!clean) throw new BadRequestException('Görsel boş olamaz');
    const buf = Buffer.from(clean, 'base64');
    if (buf.length === 0) throw new BadRequestException('Görsel okunamadı');
    if (buf.length > MAX_IMAGE_BYTES) throw new BadRequestException('Görsel en fazla 8 MB olabilir');

    const dir = path.join(process.cwd(), 'uploads', 'returns');
    fs.mkdirSync(dir, { recursive: true });
    const fileName = `${returnItemId}-${Date.now()}.${ext}`;
    fs.writeFileSync(path.join(dir, fileName), buf);

    return this.prisma.marketplaceReturnImage.create({
      data: { returnItemId, url: `/api/uploads/returns/${fileName}`, uploadedById: user.id },
      select: { id: true, url: true, createdAt: true },
    });
  }
}
