import { AdminService } from './admin.service';

describe('AdminService - Audit Logs (Denetim İzi & Aktivite Logları)', () => {
  let svc: AdminService;
  let prismaMock: any;
  let auditMock: any;

  beforeEach(() => {
    auditMock = { log: jest.fn().mockResolvedValue(undefined) };
    prismaMock = {
      auditLog: {
        count: jest.fn().mockResolvedValue(10),
        findMany: jest.fn().mockResolvedValue([
          {
            id: BigInt(101),
            at: new Date('2026-11-21T00:00:00Z'),
            userId: 'user-1',
            action: 'EXCEL_EXPORT',
            entityType: 'CatalogImportComparison',
            entityId: 'comp-1',
            oldValue: null,
            newValue: { fileName: 'satin_alma_karsilastirma.xlsx', rowCount: 40 },
            ip: '127.0.0.1',
            userAgent: 'Mozilla/5.0',
          },
          {
            id: BigInt(102),
            at: new Date('2026-11-21T00:05:00Z'),
            userId: 'user-2',
            action: 'UPDATE',
            entityType: 'Product',
            entityId: 'prod-1',
            oldValue: { name: 'Eski Ürün Adı' },
            newValue: { name: 'Yeni Ürün Adı' },
            ip: '127.0.0.1',
            userAgent: 'Mozilla/5.0',
          },
        ]),
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'user-1', fullName: 'Satın Alma Sorumlusu', email: 'satinalma@techcity.com', roles: [{ role: { name: 'Satın Alma' } }] },
          { id: 'user-2', fullName: 'Katalog Personeli', email: 'katalog@techcity.com', roles: [{ role: { name: 'Katalog' } }] },
        ]),
      },
    };

    svc = new AdminService(prismaMock, auditMock);
  });

  it('Denetim loglarını sayfalanmış ve kullanıcı bilgileriyle birlikte listelemelidir', async () => {
    const res = await svc.listAuditLogs({ page: 1, limit: 10 });

    expect(res.total).toBe(10);
    expect(res.items.length).toBe(2);
    expect(res.items[0].id).toBe('101');
    expect(res.items[0].action).toBe('EXCEL_EXPORT');
    expect(res.items[0].user?.fullName).toBe('Satın Alma Sorumlusu');
    expect(res.items[1].user?.fullName).toBe('Katalog Personeli');
  });

  it('Kategori filtresi verildiğinde Prisma sorgusuna doğru filtreyi aktarmalıdır', async () => {
    await svc.listAuditLogs({ category: 'EXCEL' });

    expect(prismaMock.auditLog.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          OR: expect.arrayContaining([
            expect.objectContaining({ action: expect.any(Object) }),
            expect.objectContaining({ entityType: 'CatalogImportComparison' }),
          ]),
        }),
      }),
    );
  });

  it('İstatistik özetini hesaplayabilmelidir', async () => {
    prismaMock.auditLog.count
      .mockResolvedValueOnce(5)  // todayCount
      .mockResolvedValueOnce(150) // totalLogs
      .mockResolvedValueOnce(2);  // criticalLogs

    const stats = await svc.getAuditStats();

    expect(stats.todayCount).toBe(5);
    expect(stats.totalLogs).toBe(150);
    expect(stats.criticalLogs).toBe(2);
  });
});
