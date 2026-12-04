import { BadRequestException } from '@nestjs/common';
import { AuthUser } from '../auth/decorators';
import { isWarrantyNumberRequired, QcService, validateQcNotes } from './qc.service';

describe('QcService (teslim → muayene → düzeltme → kısmi çıkış → rafa yerleştirme)', () => {
  const ctx = { userId: 'u-mgr' };
  const whManager: AuthUser = {
    id: 'u-wh',
    email: 'wh@test.local',
    fullName: 'İbrahim (Depo)',
    permissions: ['warehouse.handover', 'goods_receipt.write', 'qc.read'],
  };
  const qcManager: AuthUser = {
    id: 'u-qcm',
    email: 'qcm@test.local',
    fullName: 'Tuana (KK Yönetici)',
    permissions: ['qc.read', 'qc.write', 'qc.manage'],
  };
  const qcStaff: AuthUser = {
    id: 'u-qcs',
    email: 'qcs@test.local',
    fullName: 'Ali (KK Eleman)',
    permissions: ['qc.read', 'qc.write'],
  };

  function makePrismaMock() {
    const audit = { log: jest.fn().mockResolvedValue(undefined) };
    const tx: any = {
      unit: {
        findMany: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      qcTransfer: {
        create: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      qcTransferItem: {
        findFirst: jest.fn().mockResolvedValue(null),
      },
      qcInspection: {
        create: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
      qcRelease: {
        create: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
      },
      qcReleaseItem: {
        update: jest.fn(),
      },
      serviceTicket: {
        create: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
        findMany: jest.fn(),
      },
      authorizedVendor: {
        create: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
        findMany: jest.fn(),
        findFirst: jest.fn(),
      },
      serviceDispatch: {
        create: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
        findMany: jest.fn(),
      },
      serviceDispatchItem: {
        create: jest.fn(),
        count: jest.fn(),
      },
      user: {
        findUnique: jest.fn(),
      },
      location: {
        findFirst: jest.fn(),
        findUnique: jest.fn(),
      },
      stockMovement: {
        create: jest.fn(),
      },
      processEvent: {
        create: jest.fn(),
      },
      $queryRawUnsafe: jest.fn(),
    };
    const prisma: any = {
      user: { findUnique: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
      category: { findMany: jest.fn().mockResolvedValue([]) },
      unit: { findUnique: jest.fn(), findFirst: jest.fn(), findMany: jest.fn().mockResolvedValue([]) },
      authorizedVendor: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      serviceDispatch: {
        findMany: jest.fn().mockResolvedValue([]),
        findUnique: jest.fn(),
      },
      $transaction: jest.fn(async (fn: any) => fn(tx)),
    };
    return { prisma, tx, audit };
  }

  it('STAGING cihazı teslim fişi onaylanmadan KK elemanı okutamaz', async () => {
    const { prisma, tx, audit } = makePrismaMock();
    prisma.unit.findUnique.mockResolvedValue({ id: 'unit-1' });
    tx.unit.findUnique.mockResolvedValue({
      id: 'unit-1',
      erpSerial: '1000000001',
      status: 'STAGING',
      variant: { product: { id: 'p1', name: 'Test PC', model: null, categoryId: 'c1' }, barcodes: [] },
      inspections: [],
    });

    const svc = new QcService(prisma, audit as any);
    await expect(svc.scanForQc(qcStaff, ctx, '1000000001')).rejects.toThrow(BadRequestException);
  });

  it('KK elemanı seri okutunca startedAt kaydedilir, completeQc derece + yorumla QC_DONE_AWAITING_RELEASE yapar ve derece etiketi döner', async () => {
    const { prisma, tx, audit } = makePrismaMock();
    prisma.unit.findUnique.mockResolvedValue({ id: 'unit-1' });
    tx.unit.findUnique
      .mockResolvedValueOnce({
        id: 'unit-1',
        erpSerial: '1000000001',
        status: 'QC_PENDING',
        barcodeCode: '6942103155000',
        variant: { product: { id: 'p1', name: 'Test PC', model: null, categoryId: 'c1' }, barcodes: [] },
        inspections: [],
      })
      .mockResolvedValueOnce({
        id: 'unit-1',
        erpSerial: '1000000001',
        status: 'QC_IN_PROGRESS',
        barcodeCode: '6942103155000',
        qcGrade: null,
        qcNotes: null,
        qcStartedAt: new Date(),
        variant: { product: { id: 'p1', name: 'Test PC' }, barcodes: [{ code: '6942103155000' }] },
        inspections: [{ id: 'ins-1', startedAt: new Date() }],
      });

    tx.unit.update
      .mockResolvedValueOnce({
        id: 'unit-1',
        erpSerial: '1000000001',
        status: 'QC_IN_PROGRESS',
        variant: { product: { id: 'p1', name: 'Test PC', model: null, categoryId: 'c1' }, barcodes: [] },
        inspections: [],
      })
      .mockResolvedValueOnce({
        id: 'unit-1',
        erpSerial: '1000000001',
        status: 'QC_DONE_AWAITING_RELEASE',
        barcodeCode: '6942103155000',
        qcGrade: 'D2',
        qcNotes: 'Kasa köşesinde hafif çizik',
        variant: { product: { id: 'p1', name: 'Test PC' }, barcodes: [] },
      });

    const svc = new QcService(prisma, audit as any);
    const scanned = await svc.scanForQc(qcStaff, ctx, '1000000001');
    expect(scanned.status).toBe('QC_IN_PROGRESS');
    expect(tx.qcInspection.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ unitId: 'unit-1', inspectorId: qcStaff.id }) }),
    );

    const completed = await svc.completeQc(qcStaff, ctx, 'unit-1', {
      grade: 'D2',
      notes: 'Kasa köşesinde hafif çizik',
      warrantyNumber: 'GRN-PC-1001',
    });
    expect(completed.unit.status).toBe('QC_DONE_AWAITING_RELEASE');
    expect(completed.labelPayload).toEqual({
      unitId: 'unit-1',
      erpSerial: '1000000001',
      barcodeCode: '6942103155000',
      productName: 'Test PC',
      grade: 'D2',
    });
    expect(completed.labelPayload.barcodeCode).toBe('6942103155000'); // V/K soneki yok
  });

  it('KK yöneticisi kaydı güncellediğinde eski kaydı silmeden yeni düzeltme kaydı açar', async () => {
    const { prisma, tx, audit } = makePrismaMock();
    tx.unit.findUnique.mockResolvedValue({
      id: 'unit-1',
      erpSerial: '1000000001',
      status: 'QC_DONE_AWAITING_RELEASE',
      barcodeCode: '6942103155000',
      qcGrade: 'D2',
      qcNotes: 'Eski yorum',
      qcStartedAt: new Date('2026-11-18T10:00:00Z'),
      variant: { product: { id: 'p1', name: 'Test PC' }, barcodes: [] },
      inspections: [{ id: 'ins-1', startedAt: new Date('2026-11-18T10:00:00Z') }],
      qcReleaseItems: [],
    });
    tx.unit.update.mockResolvedValue({
      id: 'unit-1',
      erpSerial: '1000000001',
      barcodeCode: '6942103155000',
      qcGrade: 'B',
      qcNotes: 'Temizlik sonrası derece B',
      variant: { product: { id: 'p1', name: 'Test PC', categoryId: 'cat-pc' }, barcodes: [] },
    });

    const svc = new QcService(prisma, audit as any);
    const res = await svc.correctQc(qcManager, ctx, 'unit-1', {
      grade: 'B',
      notes: 'Temizlik sonrası derece B',
      warrantyNumber: 'GRN-PC-9901',
      correctionReason: 'Yeniden kontrol',
    });

    expect(tx.qcInspection.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          isCorrection: true,
          previousInspectionId: 'ins-1',
          grade: 'B',
        }),
      }),
    );
    expect(res.gradeChanged).toBe(true);
    expect(res.labelPayload.grade).toBe('B');
  });

  it('Yeniden muayenede derece değişirse gerekçe zorunludur; gerekçeyle birlikte önceki derece kaydedilir', async () => {
    const start = new Date('2026-12-01T09:00:00Z');
    const completedUnit = {
      id: 'unit-1',
      erpSerial: '1000000001',
      status: 'QC_DONE_AWAITING_RELEASE',
      barcodeCode: '6942103155000',
      qcGrade: 'B',
      qcNotes: 'Servisten döndü',
      variant: { product: { id: 'p1', name: 'Test PC' }, barcodes: [] },
    };

    const withoutReason = makePrismaMock();
    withoutReason.tx.unit.findUnique.mockResolvedValue({
      id: 'unit-1',
      erpSerial: '1000000001',
      status: 'QC_IN_PROGRESS',
      qcGrade: 'D2',
      qcStartedAt: start,
      variant: { product: { id: 'p1', name: 'Test PC', categoryId: 'c1' }, barcodes: [] },
      inspections: [{ id: 'ins-2', startedAt: start }],
    });
    const svcNoReason = new QcService(withoutReason.prisma, withoutReason.audit as any);
    await expect(
      svcNoReason.completeQc(qcStaff, ctx, 'unit-1', { grade: 'B', notes: 'Servisten döndü', warrantyNumber: 'GRN-PC-1' }),
    ).rejects.toThrow('Değişiklik gerekçesini girmelisiniz');
    expect(withoutReason.tx.qcInspection.update).not.toHaveBeenCalled();

    const withReason = makePrismaMock();
    const { tx, prisma, audit } = withReason;
    tx.unit.findUnique.mockResolvedValue({
      id: 'unit-1',
      erpSerial: '1000000001',
      status: 'QC_IN_PROGRESS',
      qcGrade: 'D2',
      qcStartedAt: start,
      variant: { product: { id: 'p1', name: 'Test PC', categoryId: 'c1' }, barcodes: [] },
      inspections: [{ id: 'ins-2', startedAt: start }],
    });
    tx.unit.update.mockResolvedValue(completedUnit);
    const svc = new QcService(prisma, audit as any);
    await svc.completeQc(qcStaff, ctx, 'unit-1', {
      grade: 'B',
      notes: 'Servisten döndü',
      warrantyNumber: 'GRN-PC-1',
      gradeChangeReason: 'Servis onarımı sonrası kutu ve çizik kontrolü yapıldı',
    });
    expect(tx.qcInspection.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          grade: 'B',
          isReinspection: true,
          previousGrade: 'D2',
          gradeChangeReason: 'Servis onarımı sonrası kutu ve çizik kontrolü yapıldı',
        }),
      }),
    );
  });

  it('Derece kilidi: kullanıma engel eksik parça (E3) bulgusuyla başka derece kaydedilemez, eksik parça E3 değilse D3 altı seçilemez', async () => {
    const { prisma, audit } = makePrismaMock();
    const svc = new QcService(prisma, audit as any);
    await expect(
      svc.completeQc(qcStaff, ctx, 'unit-1', {
        grade: 'D3',
        notes: 'Pil kapağı yok',
        stepFindings: { missing: true, missingBlocksFunction: true },
      }),
    ).rejects.toThrow('E3 olarak kilitlendi');
    await expect(
      svc.completeQc(qcStaff, ctx, 'unit-1', {
        grade: 'C',
        notes: 'Kapak yok',
        missingSchemaPartIds: ['00000000-0000-4000-8000-000000000001'],
      }),
    ).rejects.toThrow('en az D3');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('Düzeltmede derece değişiyorsa gerekçe zorunludur', async () => {
    const { prisma, tx, audit } = makePrismaMock();
    (prisma as any).category = { findMany: jest.fn().mockResolvedValue([]) };
    tx.unit.findUnique.mockResolvedValue({
      id: 'unit-1',
      erpSerial: '1000000001',
      status: 'QC_DONE_AWAITING_RELEASE',
      qcGrade: 'D2',
      qcNotes: 'Eski yorum',
      qcStartedAt: new Date('2026-11-18T10:00:00Z'),
      variant: { product: { id: 'p1', name: 'Test PC' }, barcodes: [] },
      inspections: [{ id: 'ins-1', startedAt: new Date('2026-11-18T10:00:00Z') }],
      qcReleaseItems: [],
    });
    const svc = new QcService(prisma, audit as any);
    await expect(
      svc.correctQc(qcManager, ctx, 'unit-1', {
        grade: 'B',
        notes: 'Yeni yorum',
        warrantyNumber: 'GRN-PC-9901',
        correctionReason: '  ',
      }),
    ).rejects.toThrow('Düzeltme gerekçesini girmelisiniz');
    expect(tx.qcInspection.create).not.toHaveBeenCalled();
  });

  it('Depo yöneticisi çıkışı onaylar ve depo personeli rafa yerleştirir', async () => {
    const { prisma, tx, audit } = makePrismaMock();
    tx.qcRelease.findUnique.mockResolvedValue({
      id: 'rel-1',
      releaseNo: 'KKC-20261118-1001',
      status: 'PENDING_ACCEPTANCE',
      note: null,
      items: [
        {
          id: 'ri-1',
          unitId: 'unit-1',
          grade: 'B',
          decision: 'PUTAWAY',
          issueDescription: null,
          externalVendor: null,
          unit: { id: 'unit-1', erpSerial: '1000000001', status: 'QC_DONE_AWAITING_RELEASE', locationId: 'loc-mk', qcNotes: null },
        },
      ],
    });
    tx.location.findFirst.mockResolvedValue(null);
    tx.qcRelease.update.mockResolvedValue({ id: 'rel-1', status: 'ACCEPTED' });

    const svc = new QcService(prisma, audit as any);
    await svc.acceptRelease(whManager, ctx, 'rel-1', {});
    expect(tx.unit.update).toHaveBeenCalledWith({
      where: { id: 'unit-1' },
      data: { status: 'SELLABLE_PENDING_PUTAWAY', locationId: 'loc-mk' },
    });

    // Putaway
    tx.location.findUnique.mockResolvedValue({
      id: 'loc-sgl',
      code: 'SGL-RAF-A01',
      type: 'SELLABLE_SHELF',
      isActive: true,
      warehouse: { code: 'SAGLAM', name: 'Sağlam Ürün Deposu' },
    });
    tx.unit.findMany.mockResolvedValue([
      { id: 'unit-1', erpSerial: '1000000001', status: 'SELLABLE_PENDING_PUTAWAY', locationId: 'loc-mk', qcGrade: 'B' },
    ]);

    await expect(
      svc.putawayUnits(whManager, ctx, {
        unitIds: ['unit-1'],
        targetLocationId: 'loc-sgl',
      }),
    ).rejects.toThrow(BadRequestException);

    // Dereceler uyuştuğunda yerleştirmeye izin verilmelidir
    tx.unit.findMany.mockResolvedValue([
      { id: 'unit-1', erpSerial: '1000000001', status: 'SELLABLE_PENDING_PUTAWAY', locationId: 'loc-mk', qcGrade: 'A' },
    ]);
    const putRes = await svc.putawayUnits(whManager, ctx, {
      unitIds: ['unit-1'],
      targetLocationId: 'loc-sgl',
    });
    expect(putRes.nextStatus).toBe('SELLABLE');
    expect(tx.unit.update).toHaveBeenCalledWith({
      where: { id: 'unit-1' },
      data: { status: 'SELLABLE', locationId: 'loc-sgl' },
    });
  });

  it('QC yorum zorunluluğu + max 30 kelime sınırı ve garanti numarası gereken ürün grupları doğru kontrol edilir', () => {
    expect(() => validateQcNotes('')).toThrow(BadRequestException);
    expect(() => validateQcNotes('   ')).toThrow(BadRequestException);
    const thirtyOneWords = Array.from({ length: 31 }, (_, i) => `kelime${i + 1}`).join(' ');
    expect(() => validateQcNotes(thirtyOneWords)).toThrow(BadRequestException);
    const thirtyWords = Array.from({ length: 30 }, (_, i) => `kelime${i + 1}`).join(' ');
    expect(validateQcNotes(thirtyWords)).toBe(thirtyWords);

    expect(isWarrantyNumberRequired('Roborock Q8 Max Akıllı Robot Süpürge', ['Ev Aletleri'])).toBe(true);
    expect(isWarrantyNumberRequired('Delonghi Magnifica Evo Espresso Makinesi', [])).toBe(true);
    expect(isWarrantyNumberRequired('Arzum Kahve Makinesi Siyah', ['Mutfak Ürünleri'])).toBe(true);
    expect(isWarrantyNumberRequired('Philips Blender Seti', ['Küçük Ev Aletleri', 'Mutfak'])).toBe(true);
    expect(isWarrantyNumberRequired('Lenovo ThinkPad E16 Laptop Bilgisayar', [])).toBe(true);
    expect(isWarrantyNumberRequired('Anker Soundcore R50i Kulaklık Siyah', ['Elektronik', 'Kulaklık'])).toBe(false);
  });

  it('getUnitQcCard: Cihaz muayene kartında 5 adımlı personel ve teslimat zincirini eksiksiz döner', async () => {
    const { prisma, audit } = makePrismaMock();

    const mockUnit = {
      id: 'unit-qc-100',
      erpSerial: '1000000005',
      status: 'SELLABLE',
      qcGrade: 'A',
      qcNotes: 'Kozmetik kusursuz, ekran temiz',
      conditionTag: 'NORMAL',
      qcStartedAt: new Date('2026-11-19T10:10:00Z'),
      qcStartedById: qcStaff.id,
      qcCompletedAt: new Date('2026-11-19T10:15:00Z'),
      qcCompletedById: qcStaff.id,
      location: { code: 'RAF-A-01', warehouse: { name: 'Satılabilir Ana Depo' } },
      variant: {
        product: { id: 'prod-1', name: 'Apple iPhone 15 Pro', model: 'A3102', categoryId: 'cat-1' },
        barcodes: [{ isPrimary: true, code: '195949038241' }],
      },
      inspections: [
        {
          id: 'ins-1',
          inspectorId: qcStaff.id,
          grade: 'A',
          notes: 'Kozmetik kusursuz, ekran temiz',
          conditionTag: 'NORMAL',
          passed: true,
          startedAt: new Date('2026-11-19T10:10:00Z'),
          completedAt: new Date('2026-11-19T10:15:00Z'),
          isCorrection: false,
          correctionReason: null,
          createdAt: new Date('2026-11-19T10:10:00Z'),
        },
      ],
      qcTransferItems: [
        {
          transfer: {
            id: 'tr-1',
            transferNo: 'TR-20261119-001',
            status: 'ACCEPTED',
            handedOverById: whManager.id,
            handedOverToId: qcManager.id,
            acceptedById: qcManager.id,
            handedOverAt: new Date('2026-11-19T09:30:00Z'),
            acceptedAt: new Date('2026-11-19T09:35:00Z'),
            note: 'Mal kabulden gelen cihazlar',
            createdAt: new Date('2026-11-19T09:30:00Z'),
          },
        },
      ],
      qcReleaseItems: [
        {
          decision: 'PUTAWAY',
          notes: 'Satışa hazır',
          release: {
            id: 'rel-1',
            releaseNo: 'REL-20261119-001',
            status: 'ACCEPTED',
            releasedById: qcManager.id,
            receivedById: whManager.id,
            acceptedById: whManager.id,
            releasedAt: new Date('2026-11-19T11:00:00Z'),
            acceptedAt: new Date('2026-11-19T11:10:00Z'),
            note: 'Sağlam ürün deposuna sevk',
            createdAt: new Date('2026-11-19T11:00:00Z'),
          },
        },
      ],
    };

    prisma.unit.findFirst.mockResolvedValue(mockUnit);
    prisma.user.findMany.mockResolvedValue([
      { id: whManager.id, fullName: whManager.fullName },
      { id: qcManager.id, fullName: qcManager.fullName },
      { id: qcStaff.id, fullName: qcStaff.fullName },
    ]);
    prisma.category.findMany.mockResolvedValue([]);

    const svc = new QcService(prisma, audit as any);
    const card = await svc.getUnitQcCard('1000000005');

    expect(card.unit.erpSerial).toBe('1000000005');
    expect(card.inspectorName).toBe('Ali (KK Eleman)');
    expect(card.handoverChain).toHaveLength(5);

    // 1. Depodan KK'ya Teslim Eden
    expect(card.handoverChain[0].key).toBe('DEPOT_HANDOVER');
    expect(card.handoverChain[0].personName).toBe('İbrahim (Depo)');
    expect(card.handoverChain[0].docNo).toBe('TR-20261119-001');
    expect(card.handoverChain[0].status).toBe('COMPLETED');

    // 2. KK Giriş Teslim Alan
    expect(card.handoverChain[1].key).toBe('QC_ACCEPT');
    expect(card.handoverChain[1].personName).toBe('Tuana (KK Yönetici)');
    expect(card.handoverChain[1].status).toBe('COMPLETED');

    // 3. KK Muayene Eden
    expect(card.handoverChain[2].key).toBe('QC_INSPECTION');
    expect(card.handoverChain[2].personName).toBe('Ali (KK Eleman)');
    expect(card.handoverChain[2].grade).toBe('A');
    expect(card.handoverChain[2].status).toBe('COMPLETED');

    // 4. KK'dan Depoya Çıkış Yapan
    expect(card.handoverChain[3].key).toBe('QC_RELEASE');
    expect(card.handoverChain[3].personName).toBe('Tuana (KK Yönetici)');
    expect(card.handoverChain[3].docNo).toBe('REL-20261119-001');
    expect(card.handoverChain[3].decision).toBe('PUTAWAY');
    expect(card.handoverChain[3].status).toBe('COMPLETED');

    // 5. Depoda Geri Teslim Alan
    expect(card.handoverChain[4].key).toBe('DEPOT_RECEIVE');
    expect(card.handoverChain[4].personName).toBe('İbrahim (Depo)');
    expect(card.handoverChain[4].status).toBe('COMPLETED');
  });

  describe('Yetkili Servis & Sevk Yönetimi (ServiceDispatch & AuthorizedVendors)', () => {
    it('Yetkili servis tanımı oluşturulabilir ve listelenebilir', async () => {
      const { prisma, audit } = makePrismaMock();
      const mockVendor = {
        id: 'v-philips',
        name: 'Philips Yetkili Servisi - Kadıköy',
        brand: 'Philips',
        contactName: 'Ahmet Usta',
        phone: '0216 555 12 34',
        email: 'kadikoy@philipsservis.com',
        address: 'Osmanağa Mah. Söğütlüçeşme Cad. No:45',
        city: 'İstanbul / Kadıköy',
        notes: 'Hafta içi 09:00 - 18:00',
        isActive: true,
      };
      prisma.authorizedVendor.create.mockResolvedValue(mockVendor);
      prisma.authorizedVendor.findMany.mockResolvedValue([mockVendor]);

      const svc = new QcService(prisma, audit as any);
      const created = await svc.createAuthorizedVendor(ctx, {
        name: 'Philips Yetkili Servisi - Kadıköy',
        brand: 'Philips',
        contactName: 'Ahmet Usta',
        phone: '0216 555 12 34',
        email: 'kadikoy@philipsservis.com',
        address: 'Osmanağa Mah. Söğütlüçeşme Cad. No:45',
        city: 'İstanbul / Kadıköy',
        notes: 'Hafta içi 09:00 - 18:00',
      });

      expect(created.id).toBe('v-philips');
      expect(created.brand).toBe('Philips');
      expect(audit.log).toHaveBeenCalledWith(ctx, 'VENDOR_CREATE', 'AuthorizedVendor', 'v-philips', null, mockVendor);

      const list = await svc.listAuthorizedVendors('Philips');
      expect(list).toHaveLength(1);
      expect(list[0].name).toBe('Philips Yetkili Servisi - Kadıköy');
    });

    it('Farklı marka ürün yetkili servise sevk edilemez (Marka uyumsuzluğu hatası verir)', async () => {
      const { prisma, tx, audit } = makePrismaMock();
      tx.authorizedVendor.findUnique.mockResolvedValue({
        id: 'v-philips',
        name: 'Philips Yetkili Servisi',
        brand: 'Philips',
        isActive: true,
      });
      tx.user.findUnique.mockResolvedValue({ id: 'u-carrier', isActive: true });
      tx.unit.findMany.mockResolvedValue([
        {
          id: 'u-dyson',
          erpSerial: '1000000099',
          variant: { product: { brand: { name: 'Dyson' } }, barcodes: [] },
          serviceTickets: [],
          serviceDispatchItems: [],
        },
      ]);

      const svc = new QcService(prisma, audit as any);
      await expect(
        svc.createServiceDispatch(whManager, ctx, {
          vendorId: 'v-philips',
          carrierId: 'u-carrier',
          unitIds: ['u-dyson'],
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('Aynı marka ürünler için SVK ve SRV numaralı Servis Sevk Formu oluşturulabilir', async () => {
      const { prisma, tx, audit } = makePrismaMock();
      tx.authorizedVendor.findUnique.mockResolvedValue({
        id: 'v-philips',
        name: 'Philips Yetkili Servisi - Kadıköy',
        brand: 'Philips',
        isActive: true,
      });
      tx.user.findUnique.mockResolvedValue({ id: 'u-carrier', isActive: true });

      tx.$queryRawUnsafe
        .mockResolvedValueOnce([{ val: '32' }]) // SVK seq
        .mockResolvedValueOnce([{ val: '55' }]); // SRV seq

      const mockUnit = {
        id: 'u-1',
        erpSerial: '141636643621',
        manufacturerSerial: '',
        barcodeCode: '8710103472636',
        qcNotes: 'Urun bozuk calismiyorr',
        qcGrade: 'D',
        status: 'IN_SERVICE',
        variant: {
          name: 'SCF870/22',
          sku: 'SKU-SCF870',
          product: { name: 'Philips Avent', model: 'SCF870/22', brand: { name: 'Philips' } },
          barcodes: [{ code: '8710103472636', isPrimary: true }],
        },
        serviceTickets: [],
        serviceDispatchItems: [],
      };

      tx.unit.findMany.mockResolvedValue([mockUnit]);
      tx.serviceDispatch.create.mockResolvedValue({
        id: 'disp-32',
        dispatchNo: 'SVK-2026-000032',
        status: 'PREPARED',
        vendorId: 'v-philips',
        brand: 'Philips',
        carrierId: 'u-carrier',
        warehouseManagerId: whManager.id,
      });

      tx.serviceTicket.create.mockResolvedValue({
        id: 'ticket-55',
        ticketNo: 'SRV-2026-000055',
        unitId: 'u-1',
        issueDescription: 'Urun bozuk calismiyorr',
      });

      tx.serviceDispatchItem.create.mockResolvedValue({
        id: 'item-1',
        dispatchId: 'disp-32',
        unitId: 'u-1',
      });

      tx.serviceDispatch.findUnique.mockResolvedValue({
        id: 'disp-32',
        dispatchNo: 'SVK-2026-000032',
        status: 'PREPARED',
        vendorId: 'v-philips',
        brand: 'Philips',
        carrierId: 'u-carrier',
        warehouseManagerId: whManager.id,
        vendor: { id: 'v-philips', name: 'Philips Yetkili Servisi - Kadıköy', brand: 'Philips' },
        items: [
          {
            id: 'item-1',
            serviceTicket: { ticketNo: 'SRV-2026-000055', issueDescription: 'Urun bozuk calismiyorr' },
            unit: mockUnit,
          },
        ],
      });

      prisma.user.findMany.mockResolvedValue([
        { id: 'u-carrier', fullName: 'Cem Kurye' },
        { id: whManager.id, fullName: whManager.fullName },
      ]);

      const svc = new QcService(prisma, audit as any);
      const res = await svc.createServiceDispatch(whManager, ctx, {
        vendorId: 'v-philips',
        carrierId: 'u-carrier',
        unitIds: ['u-1'],
      });

      expect(res.dispatchNo).toBe('SVK-2026-000032');
      expect(res.totalUnits).toBe(1);
      expect(res.formattedItems[0].serviceNo).toBe('SRV-2026-000055');
      expect(res.formattedItems[0].brand).toBe('Philips');
      expect(res.formattedItems[0].model).toBe('SCF870/22');
      expect(res.formattedItems[0].barcode).toBe('8710103472636');
      expect(res.formattedItems[0].pixaSeri).toBe('141636643621');
    });

    it('Şirket içi teslim (Depo yöneticisinden taşıyıcı personele) IN_TRANSIT durumuna geçirir', async () => {
      const { prisma, tx, audit } = makePrismaMock();
      tx.serviceDispatch.findUnique.mockResolvedValue({
        id: 'disp-32',
        dispatchNo: 'SVK-2026-000032',
        status: 'PREPARED',
        carrierId: 'u-carrier',
        warehouseManagerId: whManager.id,
        items: [{ unitId: 'u-1' }],
      });
      tx.serviceDispatch.update.mockResolvedValue({ id: 'disp-32', status: 'IN_TRANSIT' });

      const svc = new QcService(prisma, audit as any);
      jest.spyOn(svc, 'getServiceDispatch').mockResolvedValue({ id: 'disp-32', status: 'IN_TRANSIT' } as any);

      const res = await svc.handoverServiceDispatch(whManager, ctx, 'disp-32', {
        carrierId: 'u-carrier',
        notes: 'Araca yüklendi',
      });

      expect(tx.serviceDispatch.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'IN_TRANSIT' }),
        }),
      );
      expect(res.status).toBe('IN_TRANSIT');
    });

    it('Yetkili servise teslimat DELIVERED durumuna geçirir ve cihazları EXTERNAL_SERVICE yapar', async () => {
      const { prisma, tx, audit } = makePrismaMock();
      tx.serviceDispatch.findUnique.mockResolvedValue({
        id: 'disp-32',
        status: 'IN_TRANSIT',
        vendor: { name: 'Philips Yetkili Servisi' },
        items: [{ unitId: 'u-1', unit: { id: 'u-1', locationId: 'loc-servis' } }],
      });
      tx.location.findFirst.mockResolvedValue({ id: 'loc-external-service' });

      const svc = new QcService(prisma, audit as any);
      jest.spyOn(svc, 'getServiceDispatch').mockResolvedValue({ id: 'disp-32', status: 'DELIVERED' } as any);

      const res = await svc.deliverServiceDispatch(whManager, ctx, 'disp-32', {
        deliveredToPerson: 'Mehmet Yetkili',
        notes: '2 nüsha form imzalatıldı, 1 nüsha servise bırakıldı',
      });

      expect(tx.serviceDispatch.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            status: 'DELIVERED',
            deliveredToPerson: 'Mehmet Yetkili',
          }),
        }),
      );
      expect(tx.unit.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'u-1' },
          data: expect.objectContaining({ status: 'EXTERNAL_SERVICE', locationId: 'loc-external-service' }),
        }),
      );
      expect(res.status).toBe('DELIVERED');
    });

    it('Yetkili servisten dönen ürün depoya kabul edildiğinde tekrar KK_PENDING durumuna alınır', async () => {
      const { prisma, tx, audit } = makePrismaMock();
      tx.unit.findUnique.mockResolvedValue({
        id: 'u-1',
        erpSerial: '141636643621',
        status: 'EXTERNAL_SERVICE',
        locationId: 'loc-external',
        serviceTickets: [{ id: 'ticket-55', status: 'EXTERNAL_WAIT' }],
        serviceDispatchItems: [{ dispatchId: 'disp-32' }],
      });
      tx.location.findFirst.mockResolvedValue({ id: 'loc-staging', code: 'STAGING-01' });
      tx.serviceDispatchItem.count.mockResolvedValue(0); // tüm ürünler döndü

      const svc = new QcService(prisma, audit as any);
      const res = await svc.returnServiceUnit(whManager, ctx, {
        unitId: 'u-1',
        resolutionNotes: 'Bıçak değişti, motor tamir edildi',
        isResolved: true,
      });

      expect(tx.unit.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'u-1' },
          data: expect.objectContaining({ status: 'QC_PENDING', locationId: 'loc-staging' }),
        }),
      );
      expect(tx.serviceTicket.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'ticket-55' },
          data: expect.objectContaining({ status: 'RESOLVED' }),
        }),
      );
      expect(tx.serviceDispatch.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'disp-32' },
          data: expect.objectContaining({ status: 'COMPLETED' }),
        }),
      );
      expect(res.status).toBe('QC_PENDING');
    });
  });

  describe('QC Ürün / EAN / SKU Değişimi (reassignUnitVariant)', () => {
    it('Zorunlu yorum 5 karakterden kısaysa BadRequestException fırlatır', async () => {
      const { prisma, audit } = makePrismaMock();
      const svc = new QcService(prisma, audit as any);
      await expect(
        svc.reassignUnitVariant(qcStaff, ctx, 'u-1', {
          targetVariantId: 'var-black',
          reason: 'kısa',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('Kalite kontrol aşamasında olmayan cihazda BadRequestException fırlatır', async () => {
      const { prisma, tx, audit } = makePrismaMock();
      tx.unit.findUnique.mockResolvedValue({
        id: 'u-1',
        erpSerial: '1000000077',
        status: 'SELLABLE',
        variantId: 'var-white',
        barcodeCode: '6942103155001',
        variant: {
          sku: 'HW-WHT',
          product: { id: 'p-w', name: 'Huawei FreeBuds Beyaz', model: 'FreeBuds', categoryId: 'cat-1' },
          barcodes: [{ code: '6942103155001', isPrimary: true }],
        },
      });
      const svc = new QcService(prisma, audit as any);
      await expect(
        svc.reassignUnitVariant(qcStaff, ctx, 'u-1', {
          targetVariantId: 'var-black',
          reason: 'Kutu beyaz ama içi siyah kulaklık',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('QC_IN_PROGRESS sırasında ERP seriyi koruyarak varyant + EAN + originalBarcodeCode değerini günceller ve yorumu kaydeder', async () => {
      const { prisma, tx, audit } = makePrismaMock();
      tx.variant = {
        findFirst: jest.fn().mockResolvedValue({
          id: 'var-black',
          sku: 'HW-BLK',
          product: { id: 'p-b', name: 'Huawei FreeBuds Siyah', model: 'FreeBuds', categoryId: 'cat-1', imageUrl: null },
          barcodes: [{ code: '6942103155999', isPrimary: true }],
          equivalenceGroup: null,
        }),
      };
      tx.category = { findMany: jest.fn().mockResolvedValue([]) };
      tx.unit.findUnique.mockResolvedValue({
        id: 'u-1',
        erpSerial: '1000000077',
        status: 'QC_IN_PROGRESS',
        locationId: 'loc-qc',
        purchaseBatchId: 'batch-1',
        variantId: 'var-white',
        barcodeCode: '6942103155001',
        originalBarcodeCode: '6942103155001',
        qcGrade: null,
        variant: {
          sku: 'HW-WHT',
          product: { id: 'p-w', name: 'Huawei FreeBuds Beyaz', model: 'FreeBuds', categoryId: 'cat-1' },
          barcodes: [{ code: '6942103155001', isPrimary: true }],
        },
      });
      tx.unit.update.mockResolvedValue({
        id: 'u-1',
        erpSerial: '1000000077',
        status: 'QC_IN_PROGRESS',
        variantId: 'var-black',
        barcodeCode: '6942103155999',
        originalBarcodeCode: '6942103155999',
        qcGrade: null,
        qcStartedAt: new Date(),
        location: null,
        variant: {
          id: 'var-black',
          sku: 'HW-BLK',
          product: { id: 'p-b', name: 'Huawei FreeBuds Siyah', model: 'FreeBuds', categoryId: 'cat-1' },
          barcodes: [{ code: '6942103155999', isPrimary: true }],
          equivalenceGroup: null,
        },
        inspections: [],
        qcTransferItems: [],
        qcReleaseItems: [],
      });

      const svc = new QcService(prisma, audit as any);
      const res = await svc.reassignUnitVariant(qcStaff, ctx, 'u-1', {
        targetVariantId: 'var-black',
        reason: 'Beyaz kutudan siyah kulaklık çıktı, siyah kutuya alınıp ERP etiketi yapıştırıldı',
      });

      expect(tx.unit.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'u-1' },
          data: {
            variantId: 'var-black',
            barcodeCode: '6942103155999',
            originalBarcodeCode: '6942103155999',
          },
        }),
      );
      expect(tx.stockMovement.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            unitId: 'u-1',
            type: 'ADJUSTMENT',
            refType: 'QC_VARIANT_REASSIGN',
          }),
        }),
      );
      expect(tx.processEvent.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            eventType: 'QC_VARIANT_REASSIGN',
            unitId: 'u-1',
          }),
        }),
      );
      expect(audit.log).toHaveBeenCalledWith(
        ctx,
        'QC_VARIANT_REASSIGN',
        'Unit',
        'u-1',
        expect.objectContaining({ barcodeCode: '6942103155001', sku: 'HW-WHT' }),
        expect.objectContaining({ barcodeCode: '6942103155999', sku: 'HW-BLK' }),
        tx,
      );
      expect(res.labelPayload.barcodeCode).toBe('6942103155999');
      expect(res.unit.variant.product.name).toBe('Huawei FreeBuds Siyah');
    });

    it('putawayUnits sonrasında pazaryeri stok senkronizasyonunu bloklamadan tetikler', async () => {
      const { prisma, tx, audit } = makePrismaMock();
      prisma.variant = {
        findMany: jest.fn().mockResolvedValue([{ id: 'var-1', equivalenceGroupId: 'grp-1' }]),
      };
      tx.location.findUnique.mockResolvedValue({
        id: 'loc-sell-a',
        code: 'A1-01',
        type: 'SELLABLE_SHELF',
        targetGrade: 'A',
        capacity: 20,
        isActive: true,
        warehouse: { id: 'wh-1', code: 'DEP1', name: 'Ana Depo', category: 'SELLABLE' },
      });
      tx.unit.findMany.mockResolvedValue([
        {
          id: 'u-sell-1',
          erpSerial: '1000000099',
          variantId: 'var-1',
          qcGrade: 'A',
          status: 'SELLABLE_PENDING_PUTAWAY',
          locationId: 'loc-stg',
        },
      ]);
      const marketplaceStock = {
        syncAffectedListings: jest.fn().mockRejectedValue(new Error('Marketplace API offline')),
      };

      const svc = new QcService(prisma, audit as any, marketplaceStock as any);
      const res = await svc.putawayUnits(whManager, ctx, {
        unitIds: ['u-sell-1'],
        targetLocationId: 'loc-sell-a',
      });

      expect(res.ok).toBe(true);
      expect(res.nextStatus).toBe('SELLABLE');
      expect(marketplaceStock.syncAffectedListings).toHaveBeenCalledWith('var-1', 'grp-1', ctx);
    });
  });

  describe('Gün Sonu Depoya İade (createReturnToWarehouse & acceptReturnToWarehouse)', () => {
    it('acceptReturnToWarehouse: IADE- fişini ACCEPTED yapar, ürünleri STAGING durumuna döndürür ve açık muayeneyi temizler', async () => {
      const { prisma, tx, audit } = makePrismaMock();
      tx.qcTransfer.findUnique.mockResolvedValue({
        id: 'ret-1',
        transferNo: 'IADE-20261202-0001',
        status: 'PENDING_ACCEPTANCE',
        handedOverToId: whManager.id,
        items: [{ unitId: 'u-1' }, { unitId: 'u-2' }],
      });
      tx.qcTransfer.update.mockResolvedValue({ id: 'ret-1', status: 'ACCEPTED' });
      tx.unit.updateMany.mockResolvedValue({ count: 2 });

      const svc = new QcService(prisma, audit as any);
      const res = await svc.acceptReturnToWarehouse(whManager, ctx, 'ret-1');

      expect(res.accepted).toBe(true);
      expect(res.count).toBe(2);
      expect(tx.qcTransfer.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'ret-1' },
          data: expect.objectContaining({ status: 'ACCEPTED', acceptedById: whManager.id }),
        }),
      );
      expect(tx.unit.updateMany).toHaveBeenCalledWith({
        where: { id: { in: ['u-1', 'u-2'] }, status: { in: ['QC_PENDING', 'QC_IN_PROGRESS'] } },
        data: { status: 'STAGING', qcStartedAt: null, qcStartedById: null },
      });
      expect(tx.qcInspection.updateMany).toHaveBeenCalledWith({
        where: { unitId: { in: ['u-1', 'u-2'] }, completedAt: null, cancelledAt: null },
        data: expect.objectContaining({ cancelReason: 'EOD_RETURN' }),
      });
      expect(tx.processEvent.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ eventType: 'QC_RETURN_ACCEPTED', qcTransferId: 'ret-1' }),
        }),
      );
    });

    it('acceptReturnToWarehouse: IADE- olmayan normal KKG transfer fişini reddeder', async () => {
      const { prisma, tx, audit } = makePrismaMock();
      tx.qcTransfer.findUnique.mockResolvedValue({
        id: 'tr-1',
        transferNo: 'KKG-20261202-0001',
        status: 'PENDING_ACCEPTANCE',
        items: [{ unitId: 'u-1' }],
      });

      const svc = new QcService(prisma, audit as any);
      await expect(svc.acceptReturnToWarehouse(whManager, ctx, 'tr-1')).rejects.toThrow(BadRequestException);
    });

    it('acceptReturnToWarehouse: fişteki alıcı depocu dışındaki kullanıcının (ör. KK yöneticisi) onayını reddeder', async () => {
      const { prisma, tx, audit } = makePrismaMock();
      tx.qcTransfer.findUnique.mockResolvedValue({
        id: 'ret-1',
        transferNo: 'IADE-20261202-0001',
        status: 'PENDING_ACCEPTANCE',
        handedOverToId: whManager.id,
        items: [{ unitId: 'u-1' }],
      });

      const svc = new QcService(prisma, audit as any);
      await expect(svc.acceptReturnToWarehouse(qcManager, ctx, 'ret-1')).rejects.toThrow(
        'Bu iade fişini yalnızca teslim alacak depocu onaylayabilir.',
      );
    });

    it('acceptTransfer: IADE- gün sonu iade fişini KK teslim alma akışında reddeder', async () => {
      const { prisma, tx, audit } = makePrismaMock();
      tx.qcTransfer.findUnique.mockResolvedValue({
        id: 'ret-1',
        transferNo: 'IADE-20261202-0001',
        status: 'PENDING_ACCEPTANCE',
        items: [],
      });

      const svc = new QcService(prisma, audit as any);
      await expect(svc.acceptTransfer(qcManager, ctx, 'ret-1')).rejects.toThrow(BadRequestException);
    });

    it('createReturnToWarehouse: zaten onay bekleyen IADE- fişindeki ürünü tekrar iadeye eklemez', async () => {
      const { prisma, tx, audit } = makePrismaMock();
      prisma.user.findUnique.mockResolvedValue({
        id: whManager.id,
        fullName: whManager.fullName,
        isActive: true,
        roles: [{ role: { permissions: [{ permission: { code: 'warehouse.handover' } }] } }],
      });
      tx.unit.findMany.mockResolvedValue([
        {
          id: 'u-1',
          erpSerial: '1000000001',
          status: 'QC_PENDING',
          qcTransferItems: [{ id: 'existing-item' }],
        },
      ]);

      const svc = new QcService(prisma, audit as any);
      await expect(
        svc.createReturnToWarehouse(qcStaff, ctx, { toUserId: whManager.id, unitIds: ['u-1'] }),
      ).rejects.toThrow(BadRequestException);
    });

    it('createReturnToWarehouse: depo yetkisi (warehouse.handover) olmayan kullanıcıya iade fişi açılmasını reddeder', async () => {
      const { prisma, audit } = makePrismaMock();
      prisma.user.findUnique.mockResolvedValue({
        id: qcManager.id,
        fullName: qcManager.fullName,
        isActive: true,
        roles: [{ role: { permissions: ['qc.read', 'qc.write', 'qc.manage', 'user.manage'] } }],
      });

      const svc = new QcService(prisma, audit as any);
      await expect(
        svc.createReturnToWarehouse(qcStaff, ctx, { toUserId: qcManager.id, unitIds: ['u-1'] }),
      ).rejects.toThrow('Gün sonu iade ürünleri yalnızca depo elemanlarına (depoculara) teslim edilebilir.');
    });
  });

  describe('lookupUnitForHandover', () => {
    function makeLookupService(units: any[], pendingItem: any = null) {
      const prisma: any = {
        unit: { findMany: jest.fn().mockResolvedValue(units) },
        qcTransferItem: { findFirst: jest.fn().mockResolvedValue(pendingItem) },
      };
      return new QcService(prisma, { log: jest.fn() } as any);
    }

    const shelfUnit = {
      id: 'u-shelf',
      erpSerial: '100000123 ',
      barcodeCode: 'BC-1',
      originalBarcodeCode: null,
      status: 'SELLABLE',
      qcGrade: 'B',
      variant: { product: { name: 'Test Laptop' } },
      location: { code: 'A01' },
    };

    it('raftaki cihazı barkod veya seri no ile bulur', async () => {
      const svc = makeLookupService([shelfUnit]);

      const result = await svc.lookupUnitForHandover(' BC-1 ');

      expect(result).toMatchObject({ id: 'u-shelf', erpSerial: '100000123', qcGrade: 'B', locationCode: 'A01' });
    });

    it('birden fazla eşleşmede belirsizlik hatası verir', async () => {
      const svc = makeLookupService([shelfUnit, { ...shelfUnit, id: 'u-2' }]);

      await expect(svc.lookupUnitForHandover('BC-1')).rejects.toThrow('birden fazla cihazla eşleşti');
    });

    it('KK sürecinde olan cihazı reddeder', async () => {
      const svc = makeLookupService([{ ...shelfUnit, status: 'QC_IN_PROGRESS' }]);

      await expect(svc.lookupUnitForHandover('BC-1')).rejects.toThrow('KK\'ye gönderilemez');
    });

    it('onay bekleyen teslim fişindeki cihazı reddeder', async () => {
      const svc = makeLookupService([shelfUnit], { id: 'ti-1' });

      await expect(svc.lookupUnitForHandover('BC-1')).rejects.toThrow('onay bekleyen bir KK teslim fişinde');
    });
  });
});
