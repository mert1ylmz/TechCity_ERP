import { BadRequestException } from '@nestjs/common';
import { QcService } from './qc.service';
import { AuthUser } from '../auth/decorators';

describe('QC Request Flow (Kalite Kontrol Ürün Talep Akışı)', () => {
  const qcManager: AuthUser = {
    id: 'user-qc-mgr',
    email: 'qc@techcity.com',
    fullName: 'KK Yöneticisi',
    roles: ['QC_MANAGER'],
    permissions: ['qc.read', 'qc.write', 'qc.manage'],
  };

  const warehouseManager: AuthUser = {
    id: 'user-wh-mgr',
    email: 'depo@techcity.com',
    fullName: 'Depo Yöneticisi',
    roles: ['WAREHOUSE_MANAGER'],
    permissions: ['warehouse.read', 'warehouse.manage', 'warehouse.handover'],
  };

  const auditCtx = {
    userId: 'user-qc-mgr',
    ip: '127.0.0.1',
    userAgent: 'test-agent',
  };

  let svc: QcService;
  let prismaMock: any;
  let auditMock: any;

  beforeEach(() => {
    auditMock = { log: jest.fn().mockResolvedValue(undefined) };
    prismaMock = {
      $transaction: jest.fn(async (cb: (tx: any) => Promise<any>) => cb(prismaMock)),
      qcRequest: {
        create: jest.fn(),
        findUnique: jest.fn(),
        findMany: jest.fn(),
        update: jest.fn(),
        count: jest.fn(),
      },
      qcTransfer: {
        create: jest.fn(),
      },
      unit: {
        findMany: jest.fn(),
        count: jest.fn(),
      },
      processEvent: {
        create: jest.fn(),
      },
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'user-qc-mgr', fullName: 'KK Yöneticisi' },
          { id: 'user-wh-mgr', fullName: 'Depo Yöneticisi' },
        ]),
        findUnique: jest.fn().mockResolvedValue({
          id: 'user-wh-mgr',
          roles: [{ role: { name: 'Depo Yöneticisi', permissions: ['warehouse.manage', 'warehouse.handover'] } }],
        }),
      },
    };

    svc = new QcService(prismaMock, auditMock);
  });

  it('KK yöneticisi bir ürün için kalite kontrol talebi oluşturabilmelidir', async () => {
    prismaMock.qcRequest.create.mockResolvedValue({
      id: 'req-1',
      requestNo: 'QCR-2026-TEST01',
      status: 'PENDING',
      requestedById: qcManager.id,
      productName: 'Samsung Galaxy S24',
      requestedQty: 2,
      note: 'Ekran testi yapılacak',
    });

    const res = await svc.createRequest(qcManager, auditCtx, {
      productName: 'Samsung Galaxy S24',
      requestedQty: 2,
      note: 'Ekran testi yapılacak',
    });

    expect(res.id).toBe('req-1');
    expect(res.status).toBe('PENDING');
    expect(prismaMock.qcRequest.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          requestedById: qcManager.id,
          productName: 'Samsung Galaxy S24',
          requestedQty: 2,
        }),
      }),
    );
    expect(auditMock.log).toHaveBeenCalledWith(
      auditCtx,
      'QC_REQUEST_CREATE',
      'QcRequest',
      'req-1',
      undefined,
      expect.any(Object),
      expect.anything(),
    );
  });

  it('Depo yöneticisi ürün depoda varsa talebi kabul edip teslim fişine (QcTransfer) dönüştürmelidir', async () => {
    prismaMock.qcRequest.findUnique.mockResolvedValue({
      id: 'req-1',
      requestNo: 'QCR-2026-TEST01',
      status: 'PENDING',
      requestedById: qcManager.id,
      productName: 'Samsung Galaxy S24',
      requestedQty: 1,
    });

    prismaMock.unit.findMany.mockResolvedValue([
      {
        id: 'unit-1',
        erpSerial: 'ERP-000101',
        status: 'SELLABLE',
      },
    ]);

    prismaMock.qcTransfer.create.mockResolvedValue({
      id: 'tr-1',
      transferNo: 'KKG-2026-000001',
      status: 'PENDING_ACCEPTANCE',
      handedOverById: warehouseManager.id,
      handedOverToId: qcManager.id,
      items: [{ unitId: 'unit-1' }],
    });

    prismaMock.qcRequest.update.mockResolvedValue({
      id: 'req-1',
      status: 'ACCEPTED',
      qcTransferId: 'tr-1',
    });

    const res = await svc.respondRequest(warehouseManager, auditCtx, 'req-1', {
      decision: 'ACCEPT' as any,
      responseNote: '1 adet raftan KK için çıkarıldı',
    });

    expect(res.request.status).toBe('ACCEPTED');
    expect(res.transfer?.id).toBe('tr-1');
    expect(prismaMock.qcTransfer.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          handedOverById: warehouseManager.id,
          handedOverToId: qcManager.id,
        }),
      }),
    );
  });

  it('Depo yöneticisi ürün depoda yoksa "NOT_AVAILABLE" işaretleyebilmeli ve KK yöneticisine bildirim gitmelidir', async () => {
    prismaMock.qcRequest.findUnique.mockResolvedValue({
      id: 'req-2',
      requestNo: 'QCR-2026-TEST02',
      status: 'PENDING',
      requestedById: qcManager.id,
      productName: 'Sony WH-1000XM5',
      requestedQty: 1,
    });

    prismaMock.qcRequest.update.mockResolvedValue({
      id: 'req-2',
      status: 'NOT_AVAILABLE',
      responseNote: 'Depo stoklarımızda bu üründen kalmamıştır',
      dismissedByRequester: false,
    });

    const res = await svc.respondRequest(warehouseManager, auditCtx, 'req-2', {
      decision: 'NOT_AVAILABLE' as any,
      responseNote: 'Depo stoklarımızda bu üründen kalmamıştır',
    });

    expect(res.request.status).toBe('NOT_AVAILABLE');
    expect(prismaMock.qcRequest.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'NOT_AVAILABLE',
          dismissedByRequester: false,
          responseNote: 'Depo stoklarımızda bu üründen kalmamıştır',
        }),
      }),
    );
  });

  it('Depoda ürün yokken kabul edilmeye çalışılırsa hata fırlatmalıdır', async () => {
    prismaMock.qcRequest.findUnique.mockResolvedValue({
      id: 'req-3',
      requestNo: 'QCR-2026-TEST03',
      status: 'PENDING',
      requestedById: qcManager.id,
      productName: 'Bulunmayan Ürün',
      requestedQty: 1,
    });

    prismaMock.unit.findMany.mockResolvedValue([]); // depoda 0 birim

    await expect(
      svc.respondRequest(warehouseManager, auditCtx, 'req-3', {
        decision: 'ACCEPT' as any,
      }),
    ).rejects.toThrow(BadRequestException);
  });
});
