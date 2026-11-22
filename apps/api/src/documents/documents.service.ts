import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { DocumentType, Prisma } from '@prisma/client';
import { createHash, randomUUID } from 'crypto';
import { createReadStream, existsSync } from 'fs';
import { mkdir, writeFile } from 'fs/promises';
import { basename, extname, join, resolve, sep } from 'path';
import { AuditContext, AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';

const ALLOWED_EXT: Record<string, string> = {
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel',
  '.csv': 'text/csv',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.txt': 'text/plain',
};

export function documentRoot(): string {
  return resolve(process.env.DOCUMENT_STORAGE_DIR ?? join(process.cwd(), 'storage', 'documents'));
}

/** Dosya adını disk için güvenli hale getirir (yol gezintisi / özel karakter engeli). */
export function safeFileName(name: string): string {
  const base = basename(name).normalize('NFKD').replace(/[^\w.\-]+/g, '_').replace(/^\.+/, '');
  return base.slice(-120) || 'dosya';
}

export function detectDocumentExtension(originalName: string): string | null {
  const ext = extname(originalName).toLowerCase();
  return ext in ALLOWED_EXT ? ext : null;
}

export interface UploadInput {
  type?: DocumentType;
  title?: string;
  note?: string;
  batchId?: string;
  tripId?: string;
}

@Injectable()
export class DocumentsService {
  constructor(private prisma: PrismaService, private audit: AuditService) {}

  async upload(ctx: AuditContext, file: Express.Multer.File | undefined, input: UploadInput) {
    if (!file) throw new BadRequestException('Dosya seçilmedi');
    // multer dosya adını latin1 okur; UTF-8 Türkçe karakterleri düzelt
    const originalName = Buffer.from(file.originalname, 'latin1').toString('utf8');
    const ext = detectDocumentExtension(originalName);
    if (!ext) {
      throw new BadRequestException(`Bu dosya türü arşive yüklenemez. İzin verilenler: ${Object.keys(ALLOWED_EXT).join(', ')}`);
    }
    if (file.size <= 0) throw new BadRequestException('Dosya boş');
    if (input.type && !(input.type in DocumentType)) throw new BadRequestException('Geçersiz belge türü');

    if (input.batchId && !(await this.prisma.purchaseBatch.findUnique({ where: { id: input.batchId }, select: { id: true } }))) {
      throw new BadRequestException('Bağlanmak istenen alım partisi bulunamadı');
    }
    if (input.tripId && !(await this.prisma.preAcceptTrip.findUnique({ where: { id: input.tripId }, select: { id: true } }))) {
      throw new BadRequestException('Bağlanmak istenen sefer bulunamadı');
    }

    const now = new Date();
    const rel = join(String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'), `${randomUUID()}-${safeFileName(originalName)}`);
    const root = documentRoot();
    const abs = resolve(root, rel);
    if (!abs.startsWith(root + sep)) throw new BadRequestException('Geçersiz dosya yolu');
    await mkdir(resolve(abs, '..'), { recursive: true });
    await writeFile(abs, file.buffer, { flag: 'wx' });

    const doc = await this.prisma.document.create({
      data: {
        type: input.type ?? this.guessType(ext),
        title: input.title?.trim() || originalName,
        originalName,
        mimeType: ALLOWED_EXT[ext],
        sizeBytes: file.size,
        storagePath: rel,
        sha256: createHash('sha256').update(file.buffer).digest('hex'),
        note: input.note?.trim() || null,
        batchId: input.batchId || null,
        tripId: input.tripId || null,
        uploadedById: ctx.userId,
      },
    });
    await this.audit.log(ctx, 'UPLOAD', 'Document', doc.id, undefined, { title: doc.title, type: doc.type, batchId: doc.batchId, tripId: doc.tripId });
    if (doc.batchId) {
      await this.prisma.processEvent.create({
        data: {
          actorId: ctx.userId,
          eventType: 'DOCUMENT_UPLOADED',
          batchId: doc.batchId,
          tripId: doc.tripId,
          note: doc.title,
          data: { documentId: doc.id, type: doc.type },
        },
      });
    }
    const { storagePath: _s, ...safe } = doc;
    return safe;
  }

  private guessType(ext: string): DocumentType {
    if (['.xlsx', '.xls', '.csv'].includes(ext)) return 'EXCEL';
    if (['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) return 'PHOTO';
    return 'OTHER';
  }

  async list(q: { type?: DocumentType; batchId?: string; tripId?: string; search?: string; page?: number }) {
    const search = q.search?.trim();
    const where: Prisma.DocumentWhereInput = {
      ...(q.type && { type: q.type }),
      ...(q.batchId && { batchId: q.batchId }),
      ...(q.tripId && { tripId: q.tripId }),
      ...(search && {
        OR: [
          { title: { contains: search, mode: 'insensitive' } },
          { originalName: { contains: search, mode: 'insensitive' } },
          { note: { contains: search, mode: 'insensitive' } },
          { batch: { referenceNo: { contains: search, mode: 'insensitive' } } },
          { batch: { supplierName: { contains: search, mode: 'insensitive' } } },
        ],
      }),
    };
    const page = q.page && q.page > 0 ? q.page : 1;
    const [rows, total] = await Promise.all([
      this.prisma.document.findMany({
        where,
        orderBy: { uploadedAt: 'desc' },
        take: 50,
        skip: (page - 1) * 50,
        include: { batch: { select: { id: true, referenceNo: true, supplierName: true } } },
      }),
      this.prisma.document.count({ where }),
    ]);
    const users = await this.prisma.user.findMany({
      where: { id: { in: [...new Set(rows.map((r) => r.uploadedById).filter((x): x is string => Boolean(x)))] } },
      select: { id: true, fullName: true },
    });
    const names = new Map(users.map((u) => [u.id, u.fullName]));
    return {
      total,
      page,
      pageSize: 50,
      items: rows.map(({ storagePath: _s, ...d }) => ({
        ...d,
        uploadedByName: d.uploadedById ? names.get(d.uploadedById) ?? 'Bilinmeyen Kullanıcı' : 'Sistem',
      })),
    };
  }

  async openForDownload(ctx: AuditContext, id: string) {
    const doc = await this.prisma.document.findUnique({ where: { id } });
    if (!doc) throw new NotFoundException('Belge bulunamadı');
    const root = documentRoot();
    const abs = resolve(root, doc.storagePath);
    if (!abs.startsWith(root + sep) || !existsSync(abs)) throw new NotFoundException('Belge dosyası sunucuda bulunamadı');
    await this.audit.log(ctx, 'DOWNLOAD', 'Document', doc.id, undefined, { title: doc.title });
    return { doc, stream: createReadStream(abs) };
  }
}
