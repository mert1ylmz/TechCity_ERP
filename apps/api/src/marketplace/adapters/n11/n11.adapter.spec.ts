import { ConfigService } from '@nestjs/config';
import { MarketplaceChannel } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { CredentialCryptoService } from '../../core/credential-crypto.service';
import { MarketplaceLogService } from '../../logging/marketplace-log.service';
import { MarketplaceOutboxService } from '../../queues/marketplace-outbox.service';
import { N11Adapter } from './n11.adapter';

describe('N11Adapter', () => {
  let cryptoSvc: CredentialCryptoService;
  let prisma: { marketplaceAccount: { findUnique: jest.Mock } };
  let logSvc: { record: jest.Mock };
  let outbox: {
    enqueue: jest.Mock;
    markSubmitted: jest.Mock;
    recordFailure: jest.Mock;
  };
  let adapter: N11Adapter;
  const fetchSpy = jest.spyOn(global, 'fetch');

  beforeEach(() => {
    const config = {
      get: jest.fn(() => '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),
    } as unknown as ConfigService;
    cryptoSvc = new CredentialCryptoService(config);
    const encrypted = cryptoSvc.encrypt({ appKey: 'my-n11-key', appSecret: 'my-n11-secret' });

    prisma = {
      marketplaceAccount: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'acc-n11',
          channel: MarketplaceChannel.N11,
          credentialsEncrypted: encrypted,
        }),
      },
    };
    logSvc = { record: jest.fn().mockResolvedValue(undefined) };
    outbox = {
      enqueue: jest.fn().mockResolvedValue({ job: { id: 'job-1' }, deduplicated: false }),
      markSubmitted: jest.fn().mockResolvedValue(undefined),
      recordFailure: jest.fn().mockResolvedValue(undefined),
    };

    adapter = new N11Adapter(
      prisma as unknown as PrismaService,
      cryptoSvc,
      logSvc as unknown as MarketplaceLogService,
      outbox as unknown as MarketplaceOutboxService,
    );
  });

  afterEach(() => {
    fetchSpy.mockReset();
  });

  it('validates connection with appKey & appSecret headers (no Authorization header)', async () => {
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ totalElements: 3, content: [] }),
    } as Response);

    const res = await adapter.validateConnection('acc-n11');
    expect(res.ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://api.n11.com/rest/delivery/v1/shipmentPackages?page=0&size=1',
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({
          appKey: 'my-n11-key',
          appSecret: 'my-n11-secret',
        }),
      }),
    );
    expect(logSvc.record).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: MarketplaceChannel.N11,
        httpStatus: 200,
      }),
    );
  });

  it('rejects price batch when listPrice is lower than salePrice', async () => {
    await expect(
      adapter.pushPriceBatch(
        'acc-n11',
        [{ externalSku: 'SKU-1', barcode: '123', salePrice: 200, listPrice: 150, currency: 'TRY' }],
        'idem-1',
      ),
    ).rejects.toThrow(/listPrice/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('submits stock batch and records taskId in outbox', async () => {
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ id: 987654 }),
    } as Response);

    const res = await adapter.pushStockBatch(
      'acc-n11',
      [{ externalSku: 'SKU-1', barcode: '123', quantity: 7 }],
      'idem-stock-1',
    );

    expect(res.status).toBe('SUBMITTED');
    expect(res.externalBatchId).toBe('987654');
    expect(outbox.markSubmitted).toHaveBeenCalledWith('job-1', '987654');
  });

  const jsonOk = (data: unknown = {}) =>
    ({ ok: true, status: 200, text: async () => JSON.stringify(data) }) as Response;
  const soapOk = (inner = '') =>
    ({
      ok: true,
      status: 200,
      text: async () => `<Envelope><Body><Resp><result><status>success</status></result>${inner}</Resp></Body></Envelope>`,
    }) as Response;
  const soapFail = (message: string) =>
    ({
      ok: true,
      status: 200,
      text: async () =>
        `<Envelope><Body><Resp><result><status>failure</status><errorMessage>${message}</errorMessage></result></Resp></Body></Envelope>`,
    }) as Response;
  const lastCall = () => {
    const [url, init] = fetchSpy.mock.calls[fetchSpy.mock.calls.length - 1] as [string, RequestInit];
    return { url, init, body: String(init.body ?? '') };
  };

  it('confirms order lines with Picking and skips INVOICED', async () => {
    fetchSpy.mockResolvedValue(jsonOk({ content: [{ lineId: 7, status: 'SUCCESS' }] }));
    await adapter.updatePackageStatus('acc-n11', {
      externalPackageId: 'P1',
      status: 'INVOICED',
      lines: [{ externalLineId: '7', quantity: 1 }],
      invoiceNumber: 'EA1',
    });
    expect(fetchSpy).not.toHaveBeenCalled();

    await adapter.updatePackageStatus('acc-n11', {
      externalPackageId: 'P1',
      status: 'PICKING',
      lines: [{ externalLineId: '7', quantity: 1 }],
    });
    const call = lastCall();
    expect(call.url).toContain('/rest/order/v1/update');
    expect(call.init.method).toBe('PUT');
    expect(JSON.parse(call.body)).toEqual({ lines: [{ lineId: 7 }], status: 'Picking' });
  });

  it('fails when a line is not confirmed', async () => {
    fetchSpy.mockResolvedValue(jsonOk({ content: [{ lineId: 7, status: 'FAILED', reasons: 'Kalem onaylanamaz' }] }));
    await expect(
      adapter.updatePackageStatus('acc-n11', {
        externalPackageId: 'P1',
        status: 'PICKING',
        lines: [{ externalLineId: '7', quantity: 1 }],
      }),
    ).rejects.toThrow(/Kalem onaylanamaz/);
  });

  it('lists claims through SOAP ClaimReturnList and pages by pageCount', async () => {
    fetchSpy.mockResolvedValue(
      soapOk(
        '<claimReturn><claimReturnId>88</claimReturnId><orderNumber>N-1</orderNumber><status>REQUESTED</status>' +
          '<productName>Telefon &amp; Kılıf</productName><quantity>2</quantity>' +
          '<returnReasonType>Hasarlı</returnReasonType></claimReturn>' +
          '<pagingData><pageCount>3</pageCount></pagingData>',
      ),
    );
    const res = await adapter.fetchReturns('acc-n11', { updatedAfter: new Date('2026-12-01T00:00:00Z') });
    expect(res.nextCursor).toBe('1');
    expect(res.returns[0]).toEqual(
      expect.objectContaining({
        externalClaimId: '88',
        externalOrderId: 'N-1',
        status: 'REQUESTED',
        reason: 'Hasarlı',
        items: [expect.objectContaining({ externalClaimItemId: '88', productName: 'Telefon & Kılıf', quantity: 2 })],
      }),
    );
    const call = lastCall();
    expect(call.url).toContain('/ws/returnService/');
    expect(call.body).toContain('<sch:ClaimReturnListRequest>');
    expect(call.body).toContain('<startDate>01/12/2026</startDate>');
    expect(call.body).toContain('<appKey>my-n11-key</appKey>');
  });

  it('masks credentials in SOAP request logs', async () => {
    fetchSpy.mockResolvedValue(soapOk());
    await adapter.approveReturn('acc-n11', '88');
    expect(logSvc.record).toHaveBeenCalled();
    const logged = JSON.stringify(logSvc.record.mock.calls);
    expect(logged).not.toContain('my-n11-key');
    expect(logged).not.toContain('my-n11-secret');
  });

  it('approves with claimReturnId and denies with numeric reason and note', async () => {
    fetchSpy.mockResolvedValue(soapOk());
    await adapter.approveReturn('acc-n11', '88');
    expect(lastCall().body).toContain('<claimReturnId>88</claimReturnId>');
    expect(lastCall().body).not.toContain('claimCancelId');

    await expect(adapter.rejectReturn('acc-n11', '88', [], 'abc', 'not')).rejects.toThrow(/sayısal/);
    await expect(adapter.rejectReturn('acc-n11', '88', [], '3', ' ')).rejects.toThrow(/açıklama/);
    await adapter.rejectReturn('acc-n11', '88', [], '3', 'Kullanım izi <var>');
    const body = lastCall().body;
    expect(body).toContain('<sch:ClaimReturnDenyRequest>');
    expect(body).toContain('<denyReasonId>3</denyReasonId>');
    expect(body).toContain('<denyReasonNote>Kullanım izi &lt;var&gt;</denyReasonNote>');
  });

  it('surfaces SOAP failures as errors', async () => {
    fetchSpy.mockResolvedValue(soapFail('Talep bulunamadı'));
    await expect(adapter.approveReturn('acc-n11', '99')).rejects.toThrow(/Talep bulunamadı/);
  });

  it('cancels lines partially, resolving the stock reason when none is given', async () => {
    fetchSpy
      .mockResolvedValueOnce(
        soapOk(
          '<cancelReasonTypeData><id>12</id><value>Müşteri isteği</value></cancelReasonTypeData>' +
            '<cancelReasonTypeData><id>15</id><value>Stok yetersiz</value></cancelReasonTypeData>',
        ),
      )
      .mockResolvedValueOnce(soapOk());
    await adapter.cancelOrderLines('acc-n11', {
      externalOrderId: 'N-1',
      lines: [{ externalLineId: '501', quantity: 2 }],
    });
    const body = lastCall().body;
    expect(lastCall().url).toContain('/ws/claimCancelService/');
    expect(body).toContain('<sch:ClaimCancelPartialRequest>');
    expect(body).toContain('<orderItemId>501</orderItemId>');
    expect(body).toContain('<cancelQuantity>2</cancelQuantity>');
    expect(body).toContain('<cancelReasonTypeId>15</cancelReasonTypeId>');
  });

  it('asks for an explicit reason when no stock reason exists', async () => {
    fetchSpy.mockResolvedValue(
      soapOk('<cancelReasonTypeData><id>12</id><value>Müşteri isteği</value></cancelReasonTypeData>'),
    );
    await expect(
      adapter.cancelOrderLines('acc-n11', { externalOrderId: 'N-1', lines: [{ externalLineId: '501', quantity: 1 }] }),
    ).rejects.toThrow(/12=Müşteri isteği/);
  });

  it('maps product-query to publish statuses', async () => {
    fetchSpy
      .mockResolvedValueOnce(jsonOk({ content: [{ status: 'Active', saleStatus: 'On_Sale' }] }))
      .mockResolvedValueOnce(jsonOk({ content: [{ status: 'CatalogRejected', rejectInfo: 'Görsel hatalı' }] }))
      .mockResolvedValueOnce(jsonOk({ content: [] }));
    const res = await adapter.getProductStatus('acc-n11', [
      { barcode: 'B1', externalSku: 'S1' },
      { barcode: 'B2', externalSku: 'S2' },
      { barcode: 'B3', externalSku: 'S3' },
      { barcode: 'B4' },
    ]);
    expect(res[0]).toEqual({ barcode: 'B1', status: 'APPROVED' });
    expect(res[1]).toEqual({ barcode: 'B2', status: 'REJECTED', reason: 'Görsel hatalı' });
    expect(res[2].status).toBe('UNKNOWN');
    expect(res[3]).toEqual(expect.objectContaining({ barcode: 'B4', status: 'UNKNOWN' }));
    expect((fetchSpy.mock.calls[0] as [string])[0]).toContain('/ms/product-query?stockCode=S1');
  });

  it('updates only the description through product-update and rejects empty content', async () => {
    fetchSpy.mockResolvedValue(jsonOk({ id: 2017, type: 'PRODUCT_UPDATE', status: 'IN_QUEUE', reasons: ['1 sku işlenmeye alındı.'] }));
    const res = await adapter.updateProductsBatch(
      'acc-n11',
      [{ externalProductId: '', externalSku: 'xyz-1', barcode: '111', title: 'Başlık', description: ' Yeni açıklama ', images: ['https://a/b.jpg'] }],
      'k1',
    );
    expect(res).toEqual(expect.objectContaining({ status: 'SUBMITTED', externalBatchId: '2017' }));
    const call = lastCall();
    expect(call.url).toContain('/ms/product/tasks/product-update');
    expect(JSON.parse(call.body).payload.skus).toEqual([{ stockCode: 'xyz-1', description: 'Yeni açıklama' }]);

    await expect(
      adapter.updateProductsBatch('acc-n11', [{ externalProductId: '', externalSku: 'xyz-1', barcode: '111', title: 'T', images: [] }], 'k2'),
    ).rejects.toThrow(/açıklama/);

    fetchSpy.mockResolvedValue(jsonOk({ id: 1, status: 'REJECT', reasons: ['stockCode bulunamadı'] }));
    const failed = await adapter.updateProductsBatch(
      'acc-n11',
      [{ externalProductId: '', externalSku: 'yok', barcode: '1', title: 'T', description: 'A', images: [] }],
      'k3',
    );
    expect(failed).toEqual(expect.objectContaining({ status: 'FAILED', errorMessage: 'stockCode bulunamadı' }));
  });
});
