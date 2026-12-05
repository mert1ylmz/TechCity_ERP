import { ConfigService } from '@nestjs/config';
import { MarketplaceChannel } from '@prisma/client';
import { PrismaService } from '../../../prisma/prisma.service';
import { CredentialCryptoService } from '../../core/credential-crypto.service';
import { MarketplaceLogService } from '../../logging/marketplace-log.service';
import { MarketplaceOutboxService } from '../../queues/marketplace-outbox.service';
import { IdefixAdapter } from './idefix.adapter';

describe('IdefixAdapter', () => {
  let cryptoSvc: CredentialCryptoService;
  let prisma: { marketplaceAccount: { findUnique: jest.Mock } };
  let logSvc: { record: jest.Mock };
  let outbox: { enqueue: jest.Mock; markSubmitted: jest.Mock; recordFailure: jest.Mock };
  let adapter: IdefixAdapter;
  const fetchSpy = jest.spyOn(global, 'fetch');

  beforeEach(() => {
    const config = {
      get: jest.fn(() => '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'),
    } as unknown as ConfigService;
    cryptoSvc = new CredentialCryptoService(config);
    const encrypted = cryptoSvc.encrypt({
      vendorId: '4001',
      apiKey: 'idx-key',
      apiSecret: 'idx-secret',
    });

    prisma = {
      marketplaceAccount: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'acc-idx',
          channel: MarketplaceChannel.IDEFIX,
          credentialsEncrypted: encrypted,
        }),
      },
    };
    logSvc = { record: jest.fn().mockResolvedValue(undefined) };
    outbox = {
      enqueue: jest.fn().mockResolvedValue({ job: { id: 'job-idx-1' }, deduplicated: false }),
      markSubmitted: jest.fn().mockResolvedValue(undefined),
      recordFailure: jest.fn().mockResolvedValue(undefined),
    };
    adapter = new IdefixAdapter(
      prisma as unknown as PrismaService,
      cryptoSvc,
      logSvc as unknown as MarketplaceLogService,
      outbox as unknown as MarketplaceOutboxService,
    );
  });

  afterEach(() => {
    fetchSpy.mockReset();
  });

  it('validates connection with X-API-KEY Base64 token', async () => {
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ products: [] }),
    } as Response);

    const res = await adapter.validateConnection('acc-idx');
    expect(res.ok).toBe(true);
    expect(fetchSpy).toHaveBeenCalledWith(
      'https://merchantapi.idefix.com/pim/pool/4001/list?page=0&limit=1',
      expect.objectContaining({
        headers: expect.objectContaining({
          'X-API-KEY': Buffer.from('idx-key:idx-secret').toString('base64'),
        }),
      }),
    );
  });

  it('submits Mod A fast-listing offer via attachOfferToCatalog', async () => {
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ batchRequestId: 'idx-fast-77' }),
    } as Response);

    const res = await adapter.attachOfferToCatalog(
      'acc-idx',
      {
        externalProductId: '10',
        externalSku: 'SKU-IDX-1',
        barcode: '8690001234567',
        salePrice: 1299.9,
        listPrice: 1499.9,
        quantity: 4,
      },
      'idem-idx-1',
    );
    expect(res.status).toBe('SUBMITTED');
    expect(res.externalBatchId).toBe('idx-fast-77');
    expect(outbox.markSubmitted).toHaveBeenCalledWith('job-idx-1', 'idx-fast-77');
  });

  const ok = (data: unknown = {}) =>
    ({ ok: true, status: 200, text: async () => JSON.stringify(data) }) as Response;
  const lastCall = () => {
    const [url, init] = fetchSpy.mock.calls[fetchSpy.mock.calls.length - 1] as [string, RequestInit];
    return { url, method: init.method, body: init.body ? JSON.parse(String(init.body)) : undefined };
  };

  it('requires an invoice number for invoiced and sends lowercase status', async () => {
    fetchSpy.mockResolvedValue(ok());
    await expect(
      adapter.updatePackageStatus('acc-idx', { externalPackageId: 'S1', status: 'INVOICED', lines: [] }),
    ).rejects.toThrow(/fatura numarası/);

    await adapter.updatePackageStatus('acc-idx', {
      externalPackageId: 'S1',
      status: 'INVOICED',
      lines: [],
      invoiceNumber: 'EA1',
    });
    let call = lastCall();
    expect(call.url).toContain('/oms/4001/S1/update-shipment-status');
    expect(call.body).toEqual({ status: 'invoiced', invoiceNumber: 'EA1' });

    await adapter.updatePackageStatus('acc-idx', { externalPackageId: 'S1', status: 'PICKING', lines: [] });
    call = lastCall();
    expect(call.body).toEqual({ status: 'picking' });
  });

  it('skips tracking notification for platform carrier and sends it for own carrier', async () => {
    fetchSpy.mockResolvedValue(ok());
    const platform = await adapter.notifyShipment('acc-idx', {
      externalPackageId: 'S1',
      shippedAt: new Date(),
    });
    expect(platform.notified).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();

    const own = await adapter.notifyShipment('acc-idx', {
      externalPackageId: 'S1',
      shippedAt: new Date(),
      trackingNumber: 'TRK1',
      trackingUrl: 'https://kargo.example/TRK1',
    });
    expect(own).toEqual({ notified: true });
    const call = lastCall();
    expect(call.url).toContain('/oms/4001/S1/update-tracking-number');
    expect(call.body).toEqual({ trackingUrl: 'https://kargo.example/TRK1', trackingNumber: 'TRK1' });
  });

  it('cancels lines through unsupplied with numeric ids and default reason 500', async () => {
    fetchSpy.mockResolvedValue(ok());
    await expect(
      adapter.cancelOrderLines('acc-idx', { externalOrderId: 'O1', lines: [{ externalLineId: '11', quantity: 1 }] }),
    ).rejects.toThrow(/shipment ID/);

    await adapter.cancelOrderLines('acc-idx', {
      externalOrderId: 'O1',
      externalPackageId: 'S1',
      lines: [{ externalLineId: '11', quantity: 1 }],
    });
    const call = lastCall();
    expect(call.url).toContain('/oms/4001/S1/unsupplied');
    expect(call.body).toEqual({ items: [{ id: 11, reasonId: 500 }] });
  });

  it('maps claim lines and moves to the next page', async () => {
    fetchSpy.mockResolvedValue(
      ok({
        currentPage: 1,
        pageCount: 3,
        items: [
          {
            id: 55,
            orderNumber: 'O1',
            items: [{ id: 901, orderLineId: 11, barcode: '869001', productName: 'Telefon', state: 'created', customerReason: 'Beğenmedim' }],
          },
        ],
      }),
    );
    const res = await adapter.fetchReturns('acc-idx', { updatedAfter: new Date('2026-12-01T00:00:00Z') });
    expect(res.nextCursor).toBe('2');
    expect(res.returns[0]).toEqual(
      expect.objectContaining({
        externalClaimId: '55',
        status: 'created',
        reason: 'Beğenmedim',
        items: [expect.objectContaining({ externalClaimItemId: '901', externalLineId: '11', barcode: '869001' })],
      }),
    );
    expect(lastCall().url).toContain('/oms/4001/claim-list?lastUpdatedAt=');
  });

  it('approves and declines claims with claim item ids', async () => {
    fetchSpy.mockResolvedValue(ok());
    await expect(adapter.approveReturn('acc-idx', '55', [])).rejects.toThrow(/kalem/);
    await adapter.approveReturn('acc-idx', '55', ['901']);
    expect(lastCall().body).toEqual({ claimLineIds: [901] });
    expect(lastCall().url).toContain('/55/claim-approve');

    await expect(adapter.rejectReturn('acc-idx', '55', ['901'], 'abc', 'not')).rejects.toThrow(/sayısal/);
    await adapter.rejectReturn('acc-idx', '55', ['901'], '7', 'Ürün kullanılmış');
    const call = lastCall();
    expect(call.url).toContain('/55/claim-decline-request');
    expect(call.body).toEqual({
      claimLines: [{ id: 901, claimDeclineReasonId: 7, description: 'Ürün kullanılmış' }],
    });
  });

  it('reads fast-listing results per item (completed vs decline with error code)', async () => {
    fetchSpy.mockResolvedValue(
      ok({
        status: 'COMPLETED',
        items: [
          { barcode: '111', vendorStockCode: 'S1', status: 'completed', poolState: 'waiting_vendor_approve' },
          { barcode: '222', vendorStockCode: 'S2', status: 'decline', errorCode: 'PRODUCT_BARCODE_NOT_EXIST' },
        ],
      }),
    );
    const res = await adapter.getBatchStatus('acc-idx', '4b-63d27748b716c');
    expect(res.status).toBe('COMPLETED');
    expect(res.itemResults).toEqual([
      { barcode: '111', success: true },
      { barcode: '222', success: false, errorMessage: 'PRODUCT_BARCODE_NOT_EXIST' },
    ]);
    const call = lastCall();
    expect(call.method).toBe('POST');
    expect(call.url).toContain('/pim/catalog/4001/fast-listing-result/4b-63d27748b716c');
  });
});
