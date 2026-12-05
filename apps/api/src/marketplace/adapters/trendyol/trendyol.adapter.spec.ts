import { ConfigService } from '@nestjs/config';
import { MarketplaceChannel } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { CredentialCryptoService } from '../../core/credential-crypto.service';
import { MarketplaceLogService } from '../../logging/marketplace-log.service';
import { MarketplaceOutboxService } from '../../queues/marketplace-outbox.service';
import { TrendyolAdapter } from './trendyol.adapter';

describe('TrendyolAdapter', () => {
  let cryptoSvc: CredentialCryptoService;
  let prisma: { marketplaceAccount: { findUnique: jest.Mock } };
  let logSvc: { record: jest.Mock };
  let outbox: { enqueue: jest.Mock; markSubmitted: jest.Mock; recordFailure: jest.Mock };
  let adapter: TrendyolAdapter;
  const fetchSpy = jest.spyOn(global, 'fetch');

  beforeEach(() => {
    const config = {
      get: jest.fn(() => '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),
    } as unknown as ConfigService;
    cryptoSvc = new CredentialCryptoService(config);
    const encrypted = cryptoSvc.encrypt({
      supplierId: '123456',
      apiKey: 'ty-key',
      apiSecret: 'ty-secret',
      userAgent: 'özel entegratör # comment',
    });

    prisma = {
      marketplaceAccount: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'acc-ty',
          channel: MarketplaceChannel.TRENDYOL,
          credentialsEncrypted: encrypted,
        }),
      },
    };
    logSvc = { record: jest.fn().mockResolvedValue(undefined) };
    outbox = {
      enqueue: jest.fn().mockResolvedValue({ job: { id: 'job-ty-1' }, deduplicated: false }),
      markSubmitted: jest.fn().mockResolvedValue(undefined),
      recordFailure: jest.fn().mockResolvedValue(undefined),
    };
    adapter = new TrendyolAdapter(
      prisma as unknown as PrismaService,
      cryptoSvc,
      logSvc as unknown as MarketplaceLogService,
      outbox as unknown as MarketplaceOutboxService,
    );
  });

  afterEach(() => {
    fetchSpy.mockReset();
  });

  it('validates connection with Basic Auth and ASCII-sanitized User-Agent', async () => {
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ totalElements: 42, content: [] }),
    } as Response);

    const res = await adapter.validateConnection('acc-ty');
    expect(res.ok).toBe(true);
    expect(res.message).toContain('42');
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://apigw.trendyol.com/integration/product/sellers/123456/products/approved?page=0&size=1',
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: `Basic ${Buffer.from('ty-key:ty-secret').toString('base64')}`,
          'User-Agent': '123456 - ozel entegrator',
        }),
      }),
    );
  });

  it('pushes stock batch to Trendyol inventory endpoint', async () => {
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ batchRequestId: 'ty-batch-99' }),
    } as Response);

    const res = await adapter.pushStockBatch(
      'acc-ty',
      [{ externalSku: 'SKU-1', barcode: '8690001', quantity: 5 }],
      'idem-ty-1',
    );
    expect(res.status).toBe('SUBMITTED');
    expect(res.externalBatchId).toBe('ty-batch-99');
    expect(outbox.markSubmitted).toHaveBeenCalledWith('job-ty-1', 'ty-batch-99');
  });

  const ok = (data: unknown = {}) =>
    ({ ok: true, status: 200, text: async () => JSON.stringify(data) }) as Response;
  const lastCall = () => {
    const [url, init] = fetchSpy.mock.calls[fetchSpy.mock.calls.length - 1] as [string, RequestInit];
    return { url, method: init.method, body: init.body ? JSON.parse(String(init.body)) : undefined };
  };

  it('feeds Picking and Invoiced to the shipment package', async () => {
    fetchSpy.mockResolvedValue(ok());
    await expect(
      adapter.updatePackageStatus('acc-ty', { externalPackageId: '900', status: 'INVOICED', lines: [] }),
    ).rejects.toThrow(/fatura numarası/);

    await adapter.updatePackageStatus('acc-ty', {
      externalPackageId: '900',
      status: 'INVOICED',
      lines: [{ externalLineId: '11', quantity: 1 }],
      invoiceNumber: 'EA1',
    });
    let call = lastCall();
    expect(call.method).toBe('PUT');
    expect(call.url).toContain('/integration/order/sellers/123456/shipment-packages/900');
    expect(call.body).toEqual({
      lines: [{ lineId: 11, quantity: 1 }],
      params: { invoiceNumber: 'EA1' },
      status: 'Invoiced',
    });

    await adapter.updatePackageStatus('acc-ty', {
      externalPackageId: '900',
      status: 'PICKING',
      lines: [{ externalLineId: '11', quantity: 1 }],
    });
    call = lastCall();
    expect(call.body).toEqual({ lines: [{ lineId: 11, quantity: 1 }], params: {}, status: 'Picking' });
  });

  it('reports unsupplied lines with default reason 500', async () => {
    fetchSpy.mockResolvedValue(ok());
    await expect(
      adapter.cancelOrderLines('acc-ty', { externalOrderId: 'O1', lines: [{ externalLineId: '11', quantity: 1 }] }),
    ).rejects.toThrow(/shipmentPackageId/);

    await adapter.cancelOrderLines('acc-ty', {
      externalOrderId: 'O1',
      externalPackageId: '900',
      lines: [{ externalLineId: '11', quantity: 1 }],
    });
    const call = lastCall();
    expect(call.url).toContain('/shipment-packages/900/items/unsupplied');
    expect(call.body).toEqual({ lines: [{ lineId: 11, quantity: 1 }], reasonId: 500 });

    await expect(
      adapter.cancelOrderLines('acc-ty', {
        externalOrderId: 'O1',
        externalPackageId: '900',
        lines: [{ externalLineId: '11', quantity: 1 }],
        reasonCode: 'x',
      }),
    ).rejects.toThrow(/sayısal/);
  });

  it('reads claim item ids and order lines from getClaims', async () => {
    fetchSpy.mockResolvedValue(
      ok({
        content: [
          {
            claimId: 'CL-1',
            orderNumber: 'ORD-5',
            items: [
              {
                orderLine: { id: 11, merchantSku: 'SKU-1', barcode: '8690', productName: 'Telefon' },
                claimItems: [
                  {
                    id: 'cli-1',
                    claimItemStatus: { name: 'WaitingInAction' },
                    customerClaimItemReason: { name: 'Beğenmedim' },
                  },
                  { id: 'cli-2' },
                ],
              },
            ],
          },
        ],
      }),
    );
    const res = await adapter.fetchReturns('acc-ty', { updatedAfter: new Date('2026-12-01T00:00:00Z') });
    expect(res.returns[0]).toEqual(
      expect.objectContaining({
        externalClaimId: 'CL-1',
        externalOrderId: 'ORD-5',
        status: 'WaitingInAction',
        reason: 'Beğenmedim',
      }),
    );
    expect(res.returns[0].items).toEqual([
      expect.objectContaining({ externalClaimItemId: 'cli-1', externalLineId: '11', externalSku: 'SKU-1', barcode: '8690' }),
      expect.objectContaining({ externalClaimItemId: 'cli-2', externalLineId: '11' }),
    ]);
  });

  it('queries more than 40 barcodes without truncating', async () => {
    fetchSpy.mockResolvedValue(ok({ content: [{ variants: [{ onSale: true }] }] }));
    const items = Array.from({ length: 42 }, (_, i) => ({ barcode: `BC${i}`, externalSku: `S${i}` }));
    const res = await adapter.getProductStatus('acc-ty', items);
    expect(res).toHaveLength(42);
    expect(fetchSpy).toHaveBeenCalledTimes(42);
    expect(res[0].status).toBe('APPROVED');
  });

  it('reports rejected products with the platform reason', async () => {
    fetchSpy.mockResolvedValue(
      ok({
        content: [
          {
            approved: false,
            rejected: true,
            rejectReasonDetails: [{ rejectReason: 'Görsel', rejectReasonDetail: 'Düşük çözünürlük' }],
          },
        ],
      }),
    );
    const res = await adapter.getProductStatus('acc-ty', [{ barcode: 'BC1' }]);
    expect(res[0]).toEqual({ barcode: 'BC1', status: 'REJECTED', reason: 'Görsel: Düşük çözünürlük' });
  });

  it('reads barcode, stock code, price and stock from product variants', async () => {
    fetchSpy.mockResolvedValue(
      ok({
        totalElements: 1,
        content: [
          {
            contentId: 1262202320,
            productMainId: 'B0CKBZHG18',
            title: 'Nolan Kask',
            variants: [
              {
                variantId: 1771744295,
                barcode: '8054945010282',
                stockCode: 'B0CKBZHG18',
                price: { listPrice: 25999, salePrice: 24999 },
                stock: { quantity: 3 },
                onSale: true,
              },
              { variantId: 2, barcode: '111', stockCode: 'S2', price: { salePrice: 10 }, stock: { quantity: 0 }, docNeeded: true },
              { variantId: 3, barcode: '222', stockCode: 'S3', blacklisted: true },
            ],
          },
        ],
      }),
    );
    const res = await adapter.fetchStoreProducts('acc-ty', { page: 0, size: 100 });
    expect(res.products).toHaveLength(3);
    expect(res.products[0]).toEqual(
      expect.objectContaining({
        externalProductId: '1262202320',
        barcode: '8054945010282',
        stockCode: 'B0CKBZHG18',
        salePrice: 24999,
        listPrice: 25999,
        quantity: 3,
        status: 'ON_SALE',
      }),
    );
    expect(res.products[1]).toEqual(expect.objectContaining({ barcode: '111', status: 'REJECTED_DOCUMENT_NEEDED' }));
    expect(res.products[2]).toEqual(expect.objectContaining({ barcode: '222', status: 'BLACKLISTED' }));
  });

  it('reads status flags from the matching variant', async () => {
    fetchSpy.mockResolvedValue(
      ok({
        content: [
          {
            variants: [
              { barcode: 'A', onSale: true },
              { barcode: 'B', onSale: false, docNeeded: true },
            ],
          },
        ],
      }),
    );
    const live = await adapter.getProductStatus('acc-ty', [{ barcode: 'A' }]);
    expect(live[0]).toEqual({ barcode: 'A', status: 'APPROVED' });

    fetchSpy.mockResolvedValue(ok({ content: [{ variants: [{ barcode: 'B', onSale: false, docNeeded: true }] }] }));
    const doc = await adapter.getProductStatus('acc-ty', [{ barcode: 'B' }]);
    expect(doc[0]).toEqual(expect.objectContaining({ status: 'REJECTED', reason: expect.stringContaining('belge') }));
  });

  it('uses Product v2 approved/unapproved endpoints, never the deprecated /products?barcode', async () => {
    fetchSpy
      .mockResolvedValueOnce(ok({ content: [{ variants: [{ barcode: 'A', onSale: true, stock: { quantity: 1 } }] }] }))
      .mockResolvedValueOnce(ok({ content: [{ variants: [{ barcode: 'B', onSale: false }] }] }))
      .mockResolvedValueOnce(ok({ content: [] }))
      .mockResolvedValueOnce(ok({ content: [{ variants: [{ barcode: 'C' }] }] }))
      .mockResolvedValueOnce(ok({ content: [] }))
      .mockResolvedValueOnce(ok({ content: [] }));
    const res = await adapter.getProductStatus('acc-ty', [{ barcode: 'A' }, { barcode: 'B' }, { barcode: 'C' }, { barcode: 'D' }]);
    expect(res[0]).toEqual({ barcode: 'A', status: 'APPROVED' });
    expect(res[1]).toEqual(expect.objectContaining({ barcode: 'B', status: 'PAUSED' }));
    expect(res[2]).toEqual(expect.objectContaining({ barcode: 'C', status: 'PENDING' }));
    expect(res[3]).toEqual(expect.objectContaining({ barcode: 'D', status: 'UNKNOWN' }));
    const urls = fetchSpy.mock.calls.map((c) => String((c as [string])[0]));
    expect(urls.every((u) => /\/products\/(approved|unapproved)\?barcode=/.test(u))).toBe(true);
    expect(urls[3]).toContain('/products/unapproved?barcode=C');
  });

  it('sends content updates to content-bulk-update with contentId, trimmed title and at most 8 images', async () => {
    fetchSpy.mockResolvedValue(ok({ batchRequestId: 'batch-content-1' }));
    const images = Array.from({ length: 10 }, (_, i) => `https://img.example/${i}.jpg`);
    const res = await adapter.updateProductsBatch(
      'acc-ty',
      [
        {
          externalProductId: '1262202320',
          externalSku: 'SKU-1',
          barcode: '8054945010282',
          title: ` ${'A'.repeat(120)} `,
          description: 'Yeni açıklama',
          images,
        },
      ],
      'idem-1',
    );
    expect(res).toEqual(expect.objectContaining({ status: 'SUBMITTED', externalBatchId: 'batch-content-1' }));
    const call = lastCall();
    expect(call.method).toBe('POST');
    expect(call.url).toContain('/integration/product/sellers/123456/products/content-bulk-update');
    expect(call.body.items).toHaveLength(1);
    expect(call.body.items[0].contentId).toBe(1262202320);
    expect(call.body.items[0].title).toHaveLength(100);
    expect(call.body.items[0].description).toBe('Yeni açıklama');
    expect(call.body.items[0].images).toHaveLength(8);
    expect(call.body.items[0].images[0]).toEqual({ url: 'https://img.example/0.jpg' });
    expect(call.body.items[0].attributes).toBeUndefined();
  });

  it('refuses content updates without a numeric contentId', async () => {
    await expect(
      adapter.updateProductsBatch(
        'acc-ty',
        [{ externalProductId: 'abc', externalSku: 'S', barcode: 'B', title: 'T', images: [] }],
        'idem-2',
      ),
    ).rejects.toThrow(/contentId/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('sends category attributes with content updates only when they are provided', async () => {
    fetchSpy.mockResolvedValue(ok({ batchRequestId: 'b-attr' }));
    await adapter.updateProductsBatch(
      'acc-ty',
      [
        {
          externalProductId: '1262202320',
          externalSku: 'S',
          barcode: 'B',
          title: 'T',
          images: [],
          attributes: [
            { attributeId: '338', valueId: '1215104' },
            { attributeId: '47', customValue: 'Siyah' },
          ],
        },
      ],
      'k-attr',
    );
    expect(lastCall().body.items[0].attributes).toEqual([
      { attributeId: 338, attributeValueId: 1215104 },
      { attributeId: 47, customAttributeValue: 'Siyah' },
    ]);
  });
});
