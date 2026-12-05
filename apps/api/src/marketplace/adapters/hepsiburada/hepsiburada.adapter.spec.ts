import { ConfigService } from '@nestjs/config';
import { MarketplaceChannel } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { CredentialCryptoService } from '../../core/credential-crypto.service';
import { MarketplaceLogService } from '../../logging/marketplace-log.service';
import { MarketplaceOutboxService } from '../../queues/marketplace-outbox.service';
import { HepsiburadaAdapter } from './hepsiburada.adapter';

describe('HepsiburadaAdapter', () => {
  let cryptoSvc: CredentialCryptoService;
  let prisma: { marketplaceAccount: { findUnique: jest.Mock } };
  let logSvc: { record: jest.Mock };
  let outbox: { enqueue: jest.Mock; markSubmitted: jest.Mock; markCompleted: jest.Mock; recordFailure: jest.Mock };
  let adapter: HepsiburadaAdapter;
  const fetchSpy = jest.spyOn(global, 'fetch');

  beforeEach(() => {
    const config = {
      get: jest.fn(() => '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),
    } as unknown as ConfigService;
    cryptoSvc = new CredentialCryptoService(config);
    const encrypted = cryptoSvc.encrypt({
      merchantId: 'hb-merch-1',
      serviceKey: 'hb-secret-1',
      userAgent: 'usersdot_dev',
    });

    prisma = {
      marketplaceAccount: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'acc-hb',
          channel: MarketplaceChannel.HEPSIBURADA,
          credentialsEncrypted: encrypted,
        }),
      },
    };
    logSvc = { record: jest.fn().mockResolvedValue(undefined) };
    outbox = {
      enqueue: jest.fn().mockResolvedValue({ job: { id: 'job-hb-1' }, deduplicated: false }),
      markSubmitted: jest.fn().mockResolvedValue(undefined),
      markCompleted: jest.fn().mockResolvedValue(undefined),
      recordFailure: jest.fn().mockResolvedValue(undefined),
    };
    adapter = new HepsiburadaAdapter(
      prisma as unknown as PrismaService,
      cryptoSvc,
      logSvc as unknown as MarketplaceLogService,
      outbox as unknown as MarketplaceOutboxService,
    );
  });

  afterEach(() => {
    fetchSpy.mockReset();
  });

  it('validates connection against MPOP with Basic Auth and User-Agent', async () => {
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ totalElements: 18, data: [] }),
    } as Response);

    const res = await adapter.validateConnection('acc-hb');
    expect(res.ok).toBe(true);
    expect(res.message).toContain('18');
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://mpop.hepsiburada.com/product/api/products/all-products-of-merchant/hb-merch-1?page=0&size=1',
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: `Basic ${Buffer.from('hb-merch-1:hb-secret-1').toString('base64')}`,
          'User-Agent': 'usersdot_dev',
        }),
      }),
    );
  });

  it('pushes stock batch to Hepsiburada listing inventory-uploads', async () => {
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ id: 'hb-up-55' }),
    } as Response);

    const res = await adapter.pushStockBatch(
      'acc-hb',
      [{ externalSku: 'HB-SKU-1', barcode: '8690002', quantity: 9 }],
      'idem-hb-1',
    );
    expect(res.status).toBe('SUBMITTED');
    expect(res.externalBatchId).toBe('hb-up-55');
    expect(outbox.markSubmitted).toHaveBeenCalledWith('job-hb-1', 'hb-up-55');
  });

  it('parses Turkish comma-decimal prices and baseAttributes stock from MPOP products', async () => {
    fetchSpy.mockImplementation(async (url) => {
      if (String(url).includes('/listings/merchantid/')) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ listings: [], totalCount: 0 }) } as Response;
      }
      return {
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          totalElements: 1,
          data: [
            {
              merchantSku: 'SKU-HB-1',
              barcode: '8690001',
              hbSku: 'HBCV001',
              productName: 'Örnek Cihaz',
              price: '175999,00',
              status: 'MATCHED',
              baseAttributes: [{ name: 'stock', value: '3' }],
            },
          ],
        }),
      } as Response;
    });

    const res = await adapter.fetchStoreProducts('acc-hb', { page: 0, size: 1 });
    expect(res.products[0]).toEqual(
      expect.objectContaining({
        externalProductId: 'HBCV001',
        salePrice: 175999,
        quantity: 3,
        // Katalogda eşleşmiş ama envanterde satış teklifi yok: satışta sayılmaz.
        status: 'NOT_LISTED',
      }),
    );
  });

  const ok = (data: unknown = {}) =>
    ({ ok: true, status: 200, text: async () => JSON.stringify(data) }) as Response;
  const fail = (status: number, data: unknown) =>
    ({ ok: false, status, text: async () => JSON.stringify(data) }) as Response;
  const lastCall = () => {
    const [url, init] = fetchSpy.mock.calls[fetchSpy.mock.calls.length - 1] as [string, RequestInit];
    return { url, method: init.method, body: init.body ? JSON.parse(String(init.body)) : undefined };
  };

  it('notifies intransit with shippedDate and tracking info', async () => {
    fetchSpy.mockResolvedValue(ok());
    const shippedAt = new Date('2026-12-05T09:30:00Z');
    const res = await adapter.notifyShipment('acc-hb', {
      externalPackageId: 'PKG-77',
      shippedAt,
      trackingNumber: ' TRK123 ',
      trackingUrl: 'https://kargo.example/trk123',
    });
    expect(res).toEqual({ notified: true });
    const call = lastCall();
    expect(call.method).toBe('POST');
    expect(call.url).toContain('/packages/merchantid/hb-merch-1/packagenumber/PKG-77/intransit');
    expect(call.body).toEqual({
      shippedDate: shippedAt.toISOString(),
      trackingNumber: 'TRK123',
      trackingUrl: 'https://kargo.example/trk123',
    });
  });

  it('throws when intransit notification is rejected', async () => {
    fetchSpy.mockResolvedValue(fail(400, { message: 'Paket bulunamadı' }));
    await expect(
      adapter.notifyShipment('acc-hb', { externalPackageId: 'X', shippedAt: new Date() }),
    ).rejects.toThrow();
  });

  it('cancels each line with the default reason and aggregates failures', async () => {
    fetchSpy.mockResolvedValueOnce(ok()).mockResolvedValueOnce(fail(409, { message: 'Paketlenmiş' }));
    await expect(
      adapter.cancelOrderLines('acc-hb', {
        externalOrderId: 'ORD-1',
        lines: [
          { externalLineId: 'L1', quantity: 1 },
          { externalLineId: 'L2', quantity: 1 },
        ],
      }),
    ).rejects.toThrow(/L2/);
    const first = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(first[0]).toContain('/lineitems/merchantid/hb-merch-1/id/L1/cancelbymerchant');
    expect(JSON.parse(String(first[1].body))).toEqual({ reasonId: 83 });
  });

  it('maps claims to single-item returns and pages by offset', async () => {
    fetchSpy.mockResolvedValue(
      ok({
        data: [
          {
            claimNumber: 'CLM-1',
            orderNumber: 'ORD-9',
            lineItemId: 'L9',
            merchantSku: 'SKU-9',
            hbSku: 'HBCV9',
            quantity: 2,
            status: 'NewRequest',
            reason: 'Ürün hasarlı',
          },
        ],
      }),
    );
    const res = await adapter.fetchReturns('acc-hb', { updatedAfter: new Date('2026-12-01T00:00:00Z') });
    expect(res.nextCursor).toBeUndefined();
    expect(res.returns[0]).toEqual(
      expect.objectContaining({
        externalClaimId: 'CLM-1',
        externalOrderId: 'ORD-9',
        reason: 'Ürün hasarlı',
        items: [expect.objectContaining({ externalLineId: 'L9', externalSku: 'SKU-9', quantity: 2 })],
      }),
    );
    const call = lastCall();
    expect(call.method).toBe('GET');
    expect(call.url).toContain('/claims/merchantId/hb-merch-1?');
    expect(call.url).toContain('offset=0');
  });

  it('accepts a claim and requires a statement to reject one', async () => {
    fetchSpy.mockResolvedValue(ok());
    await adapter.approveReturn('acc-hb', 'CLM-1');
    expect(lastCall().url).toContain('/claims/number/CLM-1/accept');

    await expect(adapter.rejectReturn('acc-hb', 'CLM-1', [], 'R1', '  ')).rejects.toThrow(/zorunlu/);
    await adapter.rejectReturn('acc-hb', 'CLM-1', [], 'R1', 'Ürün kullanılmış');
    const call = lastCall();
    expect(call.url).toContain('/claims/number/CLM-1/reject');
    expect(call.body).toEqual({ ClaimRejectionReason: 'R1', MerchantStatement: 'Ürün kullanılmış' });
  });

  it('treats only inventory listings as on sale and surfaces rejected products with reasons', async () => {
    fetchSpy.mockImplementation(async (url) => {
      const u = String(url);
      const body = u.includes('/listings/merchantid/')
        ? {
            totalCount: 2,
            listings: [
              { hepsiburadaSku: 'HBCV1', merchantSku: '111', availableStock: 5, price: 100, isSalable: true },
              { hepsiburadaSku: 'HBCV2', merchantSku: '222', availableStock: 0, price: 100, isSalable: false },
            ],
          }
        : {
            totalPages: 1,
            data: [
              { barcode: '111', merchantSku: '111', status: 'MATCHED', rejectReasons: [] },
              { barcode: '333', merchantSku: '333', status: 'MATCHED', rejectReasons: [] },
              { barcode: '444', merchantSku: '444', status: 'REJECTED', rejectReasons: ['Orijinallik belgesi eksik'] },
            ],
          };
      return { ok: true, status: 200, text: async () => JSON.stringify(body) } as Response;
    });

    const res = await adapter.getProductStatus('acc-hb', [
      { barcode: '111' },
      { barcode: '222' },
      { barcode: '333' },
      { barcode: '444' },
      { barcode: '555' },
    ]);
    expect(res[0]).toEqual({ barcode: '111', status: 'APPROVED' });
    expect(res[1]).toEqual(expect.objectContaining({ barcode: '222', status: 'PAUSED' }));
    expect(res[2]).toEqual(expect.objectContaining({ barcode: '333', status: 'NOT_LISTED' }));
    expect(res[3]).toEqual(
      expect.objectContaining({ barcode: '444', status: 'REJECTED', reason: 'Orijinallik belgesi eksik' }),
    );
    expect(res[4].status).toBe('UNKNOWN');
  });

  it('reads fastlisting import failures by tracking id', async () => {
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          data: [
            {
              merchantSku: 'B0CKBZHG18',
              barcode: null,
              importStatus: 'FAILED',
              importMessages: [{ severity: 'ERROR', message: 'HB product not found by barcode: 8054945010282' }],
              rejectReasonsMessages: null,
            },
            { merchantSku: 'OK-1', barcode: '999', importStatus: 'SUCCESS', importMessages: [], rejectReasonsMessages: [] },
          ],
        }),
    } as Response);

    const res = await adapter.getBatchStatus('acc-hb', '8b34a104-308b-47ff-b6a6-71b6886e9c68');
    expect(res.status).toBe('COMPLETED');
    expect(res.itemResults[0]).toEqual({
      barcode: 'B0CKBZHG18',
      success: false,
      errorMessage: 'HB product not found by barcode: 8054945010282',
    });
    expect(res.itemResults[1].success).toBe(true);
    expect(String((fetchSpy.mock.calls[0] as [string])[0])).toContain('/product/api/products/status/8b34a104');
  });

  it('sends only the Hepsiburada SKU in stock and price uploads when it is known (no MismatchingSkusSpecified)', async () => {
    (prisma as unknown as { marketplaceListing: unknown }).marketplaceListing = {
      findMany: jest.fn().mockResolvedValue([
        { externalSku: 'B0CKBZHG18', externalProductId: 'HBCV000065MNN5', lastSyncedPrice: 100, lastSyncedStock: 2 },
        { externalSku: '8690001', externalProductId: '8690001', lastSyncedPrice: 50, lastSyncedStock: 1 },
      ]),
    };
    fetchSpy.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ id: 'up-1' }) } as Response);

    await adapter.pushStockBatch(
      'acc-hb',
      [
        { externalSku: 'B0CKBZHG18', barcode: '8054945010282', quantity: 3 },
        { externalSku: '8690001', barcode: '8690001', quantity: 4 },
      ],
      'k1',
    );
    const stockBody = JSON.parse(String((fetchSpy.mock.calls[0] as [string, RequestInit])[1].body));
    expect(stockBody[0]).toEqual(expect.objectContaining({ hepsiburadaSku: 'HBCV000065MNN5', availableStock: 3 }));
    expect(stockBody[0].merchantSku).toBeUndefined();
    // Barkodu HB SKU sanılmaz: HB SKU biçiminde olmayan kimlik varsa merchantSku kullanılır.
    expect(stockBody[1]).toEqual(expect.objectContaining({ merchantSku: '8690001', availableStock: 4 }));
    expect(stockBody[1].hepsiburadaSku).toBeUndefined();

    await adapter.pushPriceBatch(
      'acc-hb',
      [{ externalSku: 'B0CKBZHG18', barcode: '8054945010282', salePrice: 25999, listPrice: 25999, currency: 'TRY' }],
      'k2',
    );
    const priceBody = JSON.parse(String((fetchSpy.mock.calls[1] as [string, RequestInit])[1].body));
    expect(priceBody[0]).toEqual(expect.objectContaining({ hepsiburadaSku: 'HBCV000065MNN5', price: 25999 }));
    expect(priceBody[0].merchantSku).toBeUndefined();
  });

  it('finds the inventory listing through the Hepsiburada SKU even when barcode and merchant SKU differ', async () => {
    fetchSpy.mockImplementation(async (url) => {
      const body = String(url).includes('/listings/merchantid/')
        ? {
            totalCount: 1,
            listings: [{ hepsiburadaSku: 'HBCV000065MNN5', merchantSku: 'HBCV000065MNN5', availableStock: 1, price: 25999, isSalable: true }],
          }
        : { totalPages: 1, data: [{ barcode: '8054945010305', merchantSku: 'B0CKBZHG18', hbSku: 'HBCV000065MNN5', status: 'MATCHED', rejectReasons: [] }] };
      return { ok: true, status: 200, text: async () => JSON.stringify(body) } as Response;
    });
    const res = await adapter.getProductStatus('acc-hb', [
      { barcode: '8054945010305', externalSku: 'B0CKBZHG18', externalProductId: 'HBCV000065MNN5' },
    ]);
    expect(res[0]).toEqual({ barcode: '8054945010305', status: 'APPROVED' });
  });

  it('uploads product updates as a multipart JSON file with hbSku, name, description and numbered images', async () => {
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ success: true, code: 0, data: { trackingId: 'trk-update-1' } }),
    } as Response);
    const images = Array.from({ length: 12 }, (_, i) => `https://img.example/${i}.jpg`);
    const res = await adapter.updateProductsBatch(
      'acc-hb',
      [
        {
          externalProductId: 'HBCV000065MNN5',
          externalSku: 'HBCV000065MNN5',
          barcode: '8054945010305',
          title: ' Yeni Başlık ',
          description: 'Yeni açıklama',
          images,
        },
      ],
      'k-upd',
    );
    expect(res).toEqual(expect.objectContaining({ status: 'SUBMITTED', externalBatchId: 'trk-update-1' }));
    expect(outbox.markSubmitted).not.toHaveBeenCalled();
    expect(outbox.markCompleted).toHaveBeenCalledWith('job-hb-1', { trackingId: 'trk-update-1' });

    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/ticket-api/api/integrator/import?version=1');
    expect((init.headers as Record<string, string>)['Content-Type']).toBeUndefined();
    const form = init.body as FormData;
    const file = form.get('file') as Blob;
    const payload = JSON.parse(await file.text());
    expect(payload.merchantId).toBe('hb-merch-1');
    expect(payload.items).toHaveLength(1);
    expect(payload.items[0]).toEqual(
      expect.objectContaining({
        hbSku: 'HBCV000065MNN5',
        productName: 'Yeni Başlık',
        productDescription: 'Yeni açıklama',
        image1: 'https://img.example/0.jpg',
        image10: 'https://img.example/9.jpg',
      }),
    );
    expect(payload.items[0].image11).toBeUndefined();
  });

  it('refuses product updates without a Hepsiburada SKU and reports API failures', async () => {
    await expect(
      adapter.updateProductsBatch(
        'acc-hb',
        [{ externalProductId: '8054945010282', externalSku: 'S', barcode: 'B', title: 'T', images: [] }],
        'k',
      ),
    ).rejects.toThrow(/Hepsiburada SKU/);
    expect(fetchSpy).not.toHaveBeenCalled();

    fetchSpy.mockResolvedValue({
      ok: false,
      status: 400,
      text: async () => JSON.stringify({ success: false, code: 4001, message: 'Hb Sku Bulunamadı' }),
    } as Response);
    const failed = await adapter.updateProductsBatch(
      'acc-hb',
      [{ externalProductId: 'HBCV000065MNN5', externalSku: 'S', barcode: 'B', title: 'T', images: [] }],
      'k2',
    );
    expect(failed).toEqual(expect.objectContaining({ status: 'FAILED', errorMessage: 'Hb Sku Bulunamadı' }));
  });

  it('approves pre-matched catalog products and explains PRE_MATCHED in the status reason', async () => {
    fetchSpy.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ success: true, message: 'ok' }) } as Response);
    const res = await adapter.approvePreMatch('acc-hb', [' SKU-1 ', 'SKU-1', 'SKU-2']);
    expect(res.approved).toBe(2);
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/product/api/products/approve-prematch');
    expect(JSON.parse(String(init.body))).toEqual([{ merchant: 'hb-merch-1', merchantSkuList: ['SKU-1', 'SKU-2'] }]);
    await expect(adapter.approvePreMatch('acc-hb', ['  '])).rejects.toThrow(/merchantSku/);

    fetchSpy.mockReset();
    fetchSpy.mockImplementation(async (u) => {
      const body = String(u).includes('/listings/merchantid/')
        ? { totalCount: 0, listings: [] }
        : { totalPages: 1, data: [{ barcode: '555', merchantSku: '555', status: 'PRE_MATCHED', rejectReasons: [] }] };
      return { ok: true, status: 200, text: async () => JSON.stringify(body) } as Response;
    });
    const status = await adapter.getProductStatus('acc-hb', [{ barcode: '555' }]);
    expect(status[0]).toEqual(expect.objectContaining({ status: 'NOT_LISTED', reason: expect.stringContaining('onayınızı bekliyor') }));
  });

  it('creates a new catalog product as a multipart JSON file with category, brand, images and attributes', async () => {
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ success: true, data: { trackingId: 'trk-create-1' } }),
    } as Response);
    const res = await adapter.createProductsBatch(
      'acc-hb',
      [
        {
          externalSku: 'sku 1',
          productMainId: 'prod-1',
          barcode: '8054945010282',
          title: 'Nolan Kask',
          description: 'Açıklama',
          externalCategoryId: '60003844',
          brandName: 'Nolan',
          warrantyMonths: 12,
          salePrice: 25999.5,
          quantity: 2,
          vatRate: 20,
          images: ['https://img/1.jpg', 'https://img/2.jpg'],
          attributes: [
            { attributeId: 'renk_variant_property', customValue: 'Siyah' },
            { attributeId: 'beden', valueId: 'L' },
          ],
        },
      ],
      'k-create',
    );
    expect(res).toEqual(expect.objectContaining({ status: 'SUBMITTED', externalBatchId: 'trk-create-1' }));
    expect(outbox.markSubmitted).toHaveBeenCalledWith('job-hb-1', 'trk-create-1');
    const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
    expect(url).toContain('/product/api/products/import');
    const items = JSON.parse(await ((init.body as FormData).get('file') as Blob).text());
    expect(items).toHaveLength(1);
    expect(items[0]).toEqual(expect.objectContaining({ categoryId: 60003844, merchant: 'hb-merch-1' }));
    expect(items[0].attributes).toEqual(
      expect.objectContaining({
        merchantSku: 'SKU1',
        VaryantGroupID: 'prod-1',
        Barcode: '8054945010282',
        UrunAdi: 'Nolan Kask',
        Marka: 'Nolan',
        GarantiSuresi: 12,
        price: '25999,50',
        stock: '2',
        Image1: 'https://img/1.jpg',
        Image2: 'https://img/2.jpg',
        renk_variant_property: 'Siyah',
        beden: 'L',
      }),
    );
  });

  it('refuses product creation without brand name, barcode, images or a numeric category', async () => {
    const base = {
      externalSku: 'S', barcode: '111', title: 'T', externalCategoryId: '10', brandName: 'B',
      salePrice: 1, quantity: 1, images: ['https://i/1.jpg'], attributes: [],
    };
    await expect(adapter.createProductsBatch('acc-hb', [{ ...base, brandName: '' }], 'k')).rejects.toThrow(/marka/);
    await expect(adapter.createProductsBatch('acc-hb', [{ ...base, barcode: '' }], 'k')).rejects.toThrow(/barkod/);
    await expect(adapter.createProductsBatch('acc-hb', [{ ...base, images: [] }], 'k')).rejects.toThrow(/görsel/);
    await expect(adapter.createProductsBatch('acc-hb', [{ ...base, externalCategoryId: 'x' }], 'k')).rejects.toThrow(/kategori/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
