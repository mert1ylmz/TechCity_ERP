import { Fragment, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api } from '../api';
import { BARCODE_TYPE_TR, BATCH_STATUS_TR, PurchaseBatch, STATUS_TR } from '../types';

export function PurchaseBatches() {
  const [openId, setOpenId] = useState<string | null>(null);
  const q = useQuery({
    queryKey: ['purchase-batches'],
    queryFn: () => api<PurchaseBatch[]>('/catalog/import/batches'),
  });

  return (
    <>
      <div className="page-header">
        <div>
          <h1>Alım Partileri (Beklenen Stok Listeleri)</h1>
          <p className="page-subtitle">
            Excel içe aktarımlarından oluşturulan satın alma partileri ve mal kabul öncesi beklenen ürün kalemleri
          </p>
        </div>
        <Link to="/excel-aktarim">
          <button className="primary">+ Excel İçe Aktar</button>
        </Link>
      </div>

      <div className="card flush">
        <table>
          <thead>
            <tr>
              <th>Referans No</th>
              <th>Tedarikçi / Kaynak</th>
              <th>İrsaliye</th>
              <th>Kalem / Adet</th>
              <th>Durum</th>
              <th>Tarih</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {q.data?.map((b) => {
              const totalExpected = b.items.reduce((s, i) => s + i.expectedQty, 0);
              const totalReceived = b.items.reduce((s, i) => s + i.receivedQty, 0);
              const draftCount = b.items.filter((i) => i.variant.product.needsEnrichment).length;
              const isOpen = openId === b.id;

              return (
                <Fragment key={b.id}>
                  <tr>
                    <td>
                      <span className="code-pill">{b.referenceNo}</span>
                    </td>
                    <td>{b.supplierName ?? '—'}</td>
                    <td>{b.waybillNo ?? '—'}</td>
                    <td>
                      {b.items.length} kalem · <strong>{totalReceived}</strong> / {totalExpected} adet
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <span className="badge neutral">{BATCH_STATUS_TR[b.status] ?? b.status}</span>
                        {draftCount > 0 && <span className="badge DRAFT">{draftCount} taslak kart</span>}
                      </div>
                    </td>
                    <td className="muted">{new Date(b.createdAt).toLocaleString('tr-TR')}</td>
                    <td>
                      <button className="sm" onClick={() => setOpenId(isOpen ? null : b.id)}>
                        {isOpen ? 'Gizle' : 'Detay'}
                      </button>
                    </td>
                  </tr>
                  {isOpen && (
                    <tr key={`${b.id}-detail`}>
                      <td colSpan={7} style={{ background: 'var(--surface-subtle)', padding: '14px 20px' }}>
                        <table>
                          <thead>
                            <tr>
                              <th>Ürün Kartı</th>
                              <th>SKU</th>
                              <th>Kod Tipi</th>
                              <th>Barkod / Mağaza Kodu</th>
                              <th>Beklenen</th>
                              <th>Kabul Edilen</th>
                              <th>Kart Durumu</th>
                            </tr>
                          </thead>
                          <tbody>
                            {b.items.map((item) => (
                              <tr key={item.id}>
                                <td>
                                  <Link to={`/urunler/${item.variant.product.id}`}>{item.variant.product.name}</Link>
                                </td>
                                <td>
                                  <span className="code-pill">{item.variant.sku}</span>
                                </td>
                                <td>{BARCODE_TYPE_TR[item.codeType] ?? item.codeType}</td>
                                <td>
                                  <span className="code-pill">{item.barcodeCode}</span>
                                </td>
                                <td>{item.expectedQty}</td>
                                <td>{item.receivedQty}</td>
                                <td>
                                  <span className={`badge ${item.variant.product.status}`}>
                                    {STATUS_TR[item.variant.product.status]}
                                  </span>{' '}
                                  {item.variant.product.needsEnrichment && (
                                    <span className="badge DRAFT">Bilgi Tamamlanmalı</span>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
            {q.isLoading && (
              <tr>
                <td colSpan={7} className="muted">
                  Alım partileri yükleniyor…
                </td>
              </tr>
            )}
            {q.data?.length === 0 && (
              <tr>
                <td colSpan={7} className="muted">
                  Henüz Excel içe aktarımıyla açılmış alım partisi yok.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
