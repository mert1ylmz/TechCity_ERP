import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { AuthUser } from '../auth/decorators';
import { QcCustomerReturnsService } from './qc-customer-returns.service';

const user = { id: 'u1', permissions: ['qc.read', 'qc.write'] } as unknown as AuthUser;
const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

function makeService(prisma: Record<string, unknown>) {
  return new QcCustomerReturnsService(prisma as never);
}

describe('QcCustomerReturnsService', () => {
  let cwd: string;
  let tmp: string;
  beforeEach(() => {
    cwd = process.cwd();
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cr-'));
    process.chdir(tmp);
  });
  afterEach(() => {
    process.chdir(cwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it('lists only returns of units the user inspected and maps display fields', async () => {
    const findMany = jest.fn().mockResolvedValue([
      {
        id: 'ri1',
        returnId: 'r1',
        productName: 'Pazaryeri Adı',
        externalBarcode: 'EXT-1',
        externalSku: 'SKU-X',
        receivedAt: new Date('2026-12-01'),
        images: [{ id: 'img1', url: '/api/uploads/returns/a.png', createdAt: new Date() }],
        return: {
          externalClaimId: 'C-1',
          externalOrderId: 'O-1',
          status: 'RECEIVED_AT_WAREHOUSE',
          decision: 'PENDING',
          reasonCode: 'DEFECT',
          reasonText: 'Cihaz açılmıyor',
          decisionNote: null,
          createdAt: new Date('2026-11-30'),
          account: { storeName: 'Trendyol Mağaza', channel: 'TRENDYOL' },
        },
        unit: {
          erpSerial: '100245',
          barcodeCode: 'BC-77',
          originalBarcodeCode: null,
          status: 'RETURN_QUARANTINE',
          qcGrade: 'B',
          variant: { sku: 'SKU-1', product: { name: 'Kärcher SC 3' } },
        },
      },
    ]);
    const rows = await makeService({ marketplaceReturnItem: { findMany } }).listMine(user);

    const where = findMany.mock.calls[0][0].where;
    expect(where.unitId).toEqual({ not: null });
    expect(JSON.stringify(where.unit)).toContain('"inspectorId":"u1"');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      productName: 'Kärcher SC 3',
      barcode: 'BC-77',
      erpSerial: '100245',
      reasonText: 'Cihaz açılmıyor',
      channel: 'Trendyol Mağaza',
    });
    expect(rows[0].images).toHaveLength(1);
  });

  it('stores an attached image under uploads/returns and links it to the return item', async () => {
    const create = jest.fn().mockImplementation(async ({ data }) => ({ id: 'img1', url: data.url, createdAt: new Date() }));
    const svc = makeService({
      marketplaceReturnItem: { findFirst: jest.fn().mockResolvedValue({ id: 'ri1' }) },
      marketplaceReturnImage: { create },
    });
    const res = await svc.addImage(user, 'ri1', `data:image/png;base64,${PNG_B64}`, 'image/png');

    expect(res.url).toMatch(/^\/api\/uploads\/returns\/ri1-\d+\.png$/);
    expect(fs.existsSync(path.join(tmp, 'uploads', 'returns', path.basename(res.url)))).toBe(true);
    expect(create.mock.calls[0][0].data).toMatchObject({ returnItemId: 'ri1', uploadedById: 'u1' });
  });

  it('rejects images for returns the user did not inspect, unknown items and unsupported files', async () => {
    const notMine = makeService({
      marketplaceReturnItem: {
        findFirst: jest.fn().mockResolvedValue(null),
        findUnique: jest.fn().mockResolvedValue({ id: 'ri2' }),
      },
    });
    await expect(notMine.addImage(user, 'ri2', PNG_B64, 'image/png')).rejects.toBeInstanceOf(ForbiddenException);

    const missing = makeService({
      marketplaceReturnItem: { findFirst: jest.fn().mockResolvedValue(null), findUnique: jest.fn().mockResolvedValue(null) },
    });
    await expect(missing.addImage(user, 'nope', PNG_B64, 'image/png')).rejects.toBeInstanceOf(NotFoundException);

    const mine = makeService({ marketplaceReturnItem: { findFirst: jest.fn().mockResolvedValue({ id: 'ri1' }) } });
    await expect(mine.addImage(user, 'ri1', PNG_B64, 'application/pdf')).rejects.toBeInstanceOf(BadRequestException);
  });
});
