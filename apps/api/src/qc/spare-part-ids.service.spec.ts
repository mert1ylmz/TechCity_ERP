import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { AuthUser } from '../auth/decorators';
import { productEan, SparePartIdsService } from './spare-part-ids.service';

describe('SparePartIdsService (parça ID birleştirme)', () => {
  const ctx = { userId: 'u1', ip: '127.0.0.1', userAgent: 'jest' };
  const depo: AuthUser = { id: 'u1', email: 'd@t', fullName: 'Depo', permissions: ['warehouse.manage'] };
  const handover: AuthUser = { id: 'u2', email: 'h@t', fullName: 'Teslim', permissions: ['warehouse.handover'] };

  let prisma: any;
  let svc: SparePartIdsService;

  beforeEach(() => {
    prisma = {
      schemaPart: { findMany: jest.fn(), updateMany: jest.fn() },
      partCompatibilityGroup: { create: jest.fn().mockResolvedValue({ id: 'g1' }), deleteMany: jest.fn() },
      schemaPartCompatibility: { createMany: jest.fn() },
      partIdMerge: { create: jest.fn(async (a: any) => ({ id: 'm1', ...a.data })), findUnique: jest.fn(), update: jest.fn(async (a: any) => a.data) },
      $queryRawUnsafe: jest.fn().mockResolvedValue([{ val: '7' }]),
      $transaction: jest.fn(async (cb: (tx: any) => Promise<any>) => cb(prisma)),
    };
    svc = new SparePartIdsService(prisma, { log: jest.fn() } as any);
  });

  it('EAN: birincil EAN öncelikli, EAN olmayan barkodlar yok sayılır', () => {
    expect(
      productEan([{ barcodes: [{ code: 'ASIN', codeType: 'AMAZON_ASIN', isPrimary: true }, { code: '111', codeType: 'EAN', isPrimary: false }, { code: '222', codeType: 'EAN', isPrimary: true }] }]),
    ).toBe('222');
    expect(productEan([{ barcodes: [] }])).toBeNull();
  });

  it('iki parçayı ortak yeni ID altında birleştirir, eski ID’leri saklar ve uyumluluk grubu kurar', async () => {
    prisma.schemaPart.findMany.mockResolvedValue([
      { id: 'p1', partNo: 'PRC-000001', currentPartNo: null },
      { id: 'p2', partNo: 'PRC-000050', currentPartNo: null },
    ]);
    const r = await svc.merge(depo, ctx, { partIds: ['prc-000001', ' PRC-000050 '] });
    expect(r.mergedPartNo).toBe('PRC-M-000007');
    expect(prisma.partIdMerge.create.mock.calls[0][0].data.members.create).toEqual([
      { schemaPartId: 'p1', previousPartNo: 'PRC-000001' },
      { schemaPartId: 'p2', previousPartNo: 'PRC-000050' },
    ]);
    expect(prisma.schemaPart.updateMany).toHaveBeenCalledWith({ where: { id: { in: ['p1', 'p2'] } }, data: { currentPartNo: 'PRC-M-000007' } });
    expect(prisma.schemaPartCompatibility.createMany.mock.calls[0][0].data).toHaveLength(2);
  });

  it('tek ID veya bilinmeyen ID ile birleştirme yapılmaz', async () => {
    await expect(svc.merge(depo, ctx, { partIds: ['PRC-000001', 'PRC-000001'] })).rejects.toThrow('en az 2');
    prisma.schemaPart.findMany.mockResolvedValue([{ id: 'p1', partNo: 'PRC-000001', currentPartNo: null }]);
    await expect(svc.merge(depo, ctx, { partIds: ['PRC-000001', 'PRC-999999'] })).rejects.toBeInstanceOf(NotFoundException);
  });

  it('zaten birleştirilmiş parça yeniden birleştirilemez', async () => {
    prisma.schemaPart.findMany.mockResolvedValue([
      { id: 'p1', partNo: 'PRC-000001', currentPartNo: 'PRC-M-000002' },
      { id: 'p2', partNo: 'PRC-000050', currentPartNo: null },
    ]);
    await expect(svc.merge(depo, ctx, { partIds: ['PRC-000001', 'PRC-000050'] })).rejects.toBeInstanceOf(ConflictException);
  });

  it('teslim yetkili personel birleştiremez', async () => {
    await expect(svc.merge(handover, ctx, { partIds: ['A', 'B'] })).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('ayırma parçaları eski ID’lerine döndürür ve uyumluluk grubunu kaldırır', async () => {
    prisma.partIdMerge.findUnique.mockResolvedValue({ id: 'm1', status: 'ACTIVE', mergedPartNo: 'PRC-M-000007', groupId: 'g1', members: [{ schemaPartId: 'p1' }, { schemaPartId: 'p2' }] });
    await svc.split(depo, ctx, 'm1', { reason: 'Uyumsuz çıktı' });
    expect(prisma.schemaPart.updateMany).toHaveBeenCalledTimes(2);
    expect(prisma.schemaPart.updateMany.mock.calls[0][0]).toEqual({ where: { id: 'p1', currentPartNo: 'PRC-M-000007' }, data: { currentPartNo: null } });
    expect(prisma.partCompatibilityGroup.deleteMany).toHaveBeenCalledWith({ where: { id: 'g1' } });
    expect(prisma.partIdMerge.update.mock.calls[0][0].data).toMatchObject({ status: 'SPLIT', splitReason: 'Uyumsuz çıktı' });
  });

  it('ayrılmış birleştirme tekrar ayrılamaz', async () => {
    prisma.partIdMerge.findUnique.mockResolvedValue({ id: 'm1', status: 'SPLIT', members: [] });
    await expect(svc.split(depo, ctx, 'm1', { reason: 'tekrar' })).rejects.toBeInstanceOf(ConflictException);
  });
});
