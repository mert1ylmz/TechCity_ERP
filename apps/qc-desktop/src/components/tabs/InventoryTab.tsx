import React, { useState } from 'react';
import { api } from '../../api';
import { useUiFeedback } from '../../context/UiFeedbackContext';
import {
  fmtDateTime,
  GRADE_STYLE_MAP,
  QcConsumableItem,
  QcMaterialRequestRow,
  QueueUnit,
  ReleaseRow,
  ReturnRow,
  StaffMember,
  TransferRow,
  UNIT_STATUS_TR,
} from '../../qcTypes';
import {
  IconCheck,
  IconClipboard,
  IconInbox,
  IconLayers,
  IconReturn,
  IconScan,
  IconSend,
  IconWrench,
} from '../Icons';
import { EodReturnTab } from './EodReturnTab';
import { HandoverTab } from './HandoverTab';
import { ReleaseTab } from './ReleaseTab';

export type InventorySubTab = 'incoming' | 'in_hand' | 'completed' | 'outgoing' | 'requests';

interface InventoryTabProps {
  myId: string;
  canHandover: boolean;
  transfers: TransferRow[];
  holdings: QueueUnit[];
  releaseQueue: QueueUnit[];
  releases: ReleaseRow[];
  returns: ReturnRow[];
  whStaff: StaffMember[];
  requests: QcMaterialRequestRow[];
  consumables: QcConsumableItem[];
  handoverScanRef: React.RefObject<HTMLInputElement>;
  releaseScanRef: React.RefObject<HTMLInputElement>;
  eodScanRef: React.RefObject<HTMLInputElement>;
  onSelectUnitForInspect: (unit: QueueUnit) => void;
  onOpenCard: (erpSerial: string) => void;
  onWorkflowChanged: (
    scope?: 'all' | 'handover' | 'inspect' | 'release' | 'eod_return' | 'requests',
  ) => Promise<void>;
}

const REQUEST_STATUS_TR: Record<string, { label: string; cls: string }> = {
  PENDING: { label: 'Bekliyor', cls: 'DRAFT' },
  FULFILLED: { label: 'Karşılandı', cls: 'ACTIVE' },
  NOT_AVAILABLE: { label: 'Depoda Yok', cls: 'FAIL' },
  CANCELLED: { label: 'İptal', cls: 'WARNING' },
};

export function InventoryTab({
  myId,
  canHandover,
  transfers,
  holdings,
  releaseQueue,
  releases,
  returns,
  whStaff,
  requests,
  consumables,
  handoverScanRef,
  releaseScanRef,
  eodScanRef,
  onSelectUnitForInspect,
  onOpenCard,
  onWorkflowChanged,
}: InventoryTabProps) {
  const { toast } = useUiFeedback();
  const [subTab, setSubTab] = useState<InventorySubTab>(
    transfers.length > 0 ? 'incoming' : 'in_hand',
  );

  // Sarf & Eksik Malzeme Talebi formu
  const [reqKind, setReqKind] = useState<'CONSUMABLE' | 'MISSING_PART'>('CONSUMABLE');
  const [selectedConsumableId, setSelectedConsumableId] = useState('');
  const [productName, setProductName] = useState('');
  const [barcodeCode, setBarcodeCode] = useState('');
  const [requestedQty, setRequestedQty] = useState('1');
  const [warehouseUserId, setWarehouseUserId] = useState('');
  const [reqNote, setReqNote] = useState('');
  const [reqBusy, setReqBusy] = useState(false);

  const pendingReqCount = requests.filter((r) => r.status === 'PENDING').length;

  const subTabs: Array<{
    key: InventorySubTab;
    label: string;
    count: number;
    icon: React.ReactNode;
  }> = [
    {
      key: 'incoming',
      label: 'Depocudan Teslim Alınacaklar',
      count: transfers.length,
      icon: <IconInbox size={14} />,
    },
    {
      key: 'in_hand',
      label: 'Elimdeki Cihazlar',
      count: holdings.length,
      icon: <IconLayers size={14} />,
    },
    {
      key: 'completed',
      label: 'Biten Cihazlar',
      count: releaseQueue.length,
      icon: <IconCheck size={14} />,
    },
    {
      key: 'outgoing',
      label: 'Depocuya Teslim Edilecekler',
      count: releaseQueue.length,
      icon: <IconSend size={14} />,
    },
    {
      key: 'requests',
      label: 'Sarf & Eksik Malzeme Talebi',
      count: pendingReqCount,
      icon: <IconWrench size={14} />,
    },
  ];

  const handleSubmitRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = productName.trim();
    if (!cleanName) {
      toast('Lütfen talep edilen sarf malzeme veya eksik parça adını girin.', 'error');
      return;
    }
    const qty = Math.max(1, Math.floor(Number(requestedQty) || 1));
    const kindPrefix = reqKind === 'CONSUMABLE' ? '[Sarf Malzeme]' : '[Eksik Parça]';
    const fullNote = reqNote.trim() ? `${kindPrefix} ${reqNote.trim()}` : kindPrefix;

    setReqBusy(true);
    try {
      await api('/qc/requests', {
        method: 'POST',
        body: JSON.stringify({
          productName: cleanName,
          barcodeCode: barcodeCode.trim() || undefined,
          requestedQty: qty,
          warehouseUserId: warehouseUserId || undefined,
          note: fullNote,
        }),
      });
      toast('Talep depoya iletildi.', 'success');
      setSelectedConsumableId('');
      setProductName('');
      setBarcodeCode('');
      setRequestedQty('1');
      setReqNote('');
      await onWorkflowChanged('requests');
    } catch (err) {
      toast(err instanceof Error ? err.message : 'Talep gönderilemedi', 'error');
    } finally {
      setReqBusy(false);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
      <div className="card" style={{ padding: '12px 14px' }}>
        <div className="filter-pills" role="tablist" aria-label="Envanterim alt sekmeleri" style={{ flexWrap: 'wrap' }}>
          {subTabs.map((item) => (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={subTab === item.key}
              className={`filter-pill ${subTab === item.key ? 'active' : ''}`}
              onClick={() => setSubTab(item.key)}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
            >
              {item.icon}
              <span>{item.label}</span>
              <span
                className="badge neutral"
                style={{ fontSize: 11, padding: '1px 6px', minHeight: 18 }}
              >
                {item.count}
              </span>
            </button>
          ))}
        </div>
      </div>

      {subTab === 'incoming' && (
        <HandoverTab
          transfers={transfers}
          scanInputRef={handoverScanRef}
          onAccepted={() => onWorkflowChanged('handover')}
          onGoToInspect={() => setSubTab('in_hand')}
        />
      )}

      {subTab === 'in_hand' && (
        <>
          <div className="card">
            <div className="card-header">
              <div>
                <h2 className="card-title">
                  <IconLayers size={18} />
                  <span>Elimdeki Cihazlar ({holdings.length})</span>
                </h2>
                <p className="card-desc">
                  Üzerinizde zimmetli ve muayenesi devam eden / bekleyen cihazlar. Doğrudan muayeneye geçebilir veya gün sonunda iade edebilirsiniz.
                </p>
              </div>
            </div>

            {holdings.length === 0 ? (
              <div className="empty-state" style={{ marginTop: 12 }}>
                Elinizde muayene bekleyen veya yarım kalmış cihaz bulunmuyor.
              </div>
            ) : (
              <div className="table-wrap" style={{ marginTop: 12 }}>
                <table>
                  <thead>
                    <tr>
                      <th>ERP Seri No</th>
                      <th>Ürün</th>
                      <th>Barkod / SKU</th>
                      <th>Durum</th>
                      <th>Alım Saati</th>
                      <th style={{ width: 190 }}>İşlem</th>
                    </tr>
                  </thead>
                  <tbody>
                    {holdings.map((u) => (
                      <tr key={u.id}>
                        <td>
                          <span className="code-pill">{u.erpSerial}</span>
                          {u.isPriorityQc && (
                            <span className="badge priority" style={{ marginLeft: 6 }}>
                              ÖNCELİKLİ
                            </span>
                          )}
                        </td>
                        <td>
                          <strong>{u.variant.product.name}</strong>
                        </td>
                        <td className="mono">{u.barcodeCode ?? u.variant.barcodes[0]?.code ?? u.variant.sku}</td>
                        <td>
                          <span className="badge info">{UNIT_STATUS_TR[u.status] ?? u.status}</span>
                        </td>
                        <td>{fmtDateTime(u.qcStartedAt ?? u.latestTransfer?.acceptedAt)}</td>
                        <td>
                          <div className="toolbar">
                            <button
                              type="button"
                              className="sm primary"
                              onClick={() => onSelectUnitForInspect(u)}
                            >
                              <IconScan size={13} />
                              <span>Muayeneye Geç</span>
                            </button>
                            <button
                              type="button"
                              className="sm secondary"
                              onClick={() => onOpenCard(u.erpSerial)}
                            >
                              <IconClipboard size={13} />
                              <span>Kart</span>
                            </button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <EodReturnTab
            myId={myId}
            canHandover={canHandover}
            holdings={holdings}
            returns={returns}
            whStaff={whStaff}
            scanInputRef={eodScanRef}
            onUpdated={() => onWorkflowChanged('eod_return')}
          />
        </>
      )}

      {subTab === 'completed' && (
        <div className="card">
          <div className="card-header">
            <div>
              <h2 className="card-title">
                <IconCheck size={18} />
                <span>Muayenesi Biten Cihazlar ({releaseQueue.length})</span>
              </h2>
              <p className="card-desc">
                Kalite kontrolü tamamlanıp kalite derecesi verilmiş ve depocuya teslim edilmeyi bekleyen cihazlar.
              </p>
            </div>
            {releaseQueue.length > 0 && (
              <button
                type="button"
                className="btn primary sm"
                onClick={() => setSubTab('outgoing')}
              >
                <IconReturn size={14} />
                <span>Depocuya Teslim Et ({releaseQueue.length})</span>
              </button>
            )}
          </div>

          {releaseQueue.length === 0 ? (
            <div className="empty-state" style={{ marginTop: 12 }}>
              Muayenesi bitmiş ve çıkış bekleyen cihaz bulunmuyor.
            </div>
          ) : (
            <div className="table-wrap" style={{ marginTop: 12 }}>
              <table>
                <thead>
                  <tr>
                    <th>ERP Seri No</th>
                    <th>Ürün</th>
                    <th>Barkod</th>
                    <th>Kalite Derecesi</th>
                    <th>Bitiş Zamanı</th>
                    <th style={{ width: 90 }}>İşlem</th>
                  </tr>
                </thead>
                <tbody>
                  {releaseQueue.map((u) => {
                    const st = u.qcGrade ? GRADE_STYLE_MAP[u.qcGrade] : undefined;
                    return (
                      <tr key={u.id}>
                        <td>
                          <span className="code-pill">{u.erpSerial}</span>
                        </td>
                        <td>
                          <strong>{u.variant.product.name}</strong>
                        </td>
                        <td className="mono">{u.barcodeCode ?? u.variant.barcodes[0]?.code ?? u.variant.sku}</td>
                        <td>
                          {u.qcGrade ? (
                            <span
                              className="badge"
                              style={
                                st
                                  ? { background: st.bg, color: st.color, borderColor: st.border }
                                  : undefined
                              }
                            >
                              Derece {u.qcGrade}
                            </span>
                          ) : (
                            '—'
                          )}
                        </td>
                        <td>{fmtDateTime(u.qcCompletedAt)}</td>
                        <td>
                          <button
                            type="button"
                            className="sm secondary"
                            onClick={() => onOpenCard(u.erpSerial)}
                          >
                            Kart
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {subTab === 'outgoing' && (
        <ReleaseTab
          releaseQueue={releaseQueue}
          releases={releases}
          whStaff={whStaff}
          scanInputRef={releaseScanRef}
          onReleased={() => onWorkflowChanged('release')}
        />
      )}

      {subTab === 'requests' && (
        <>
          <form className="card" onSubmit={(e) => void handleSubmitRequest(e)}>
            <div className="card-header" style={{ marginBottom: 12 }}>
              <div>
                <h2 className="card-title">
                  <IconWrench size={18} />
                  <span>Sarf Malzeme ve Eksik Parça Talebi Oluştur</span>
                </h2>
                <p className="card-desc">
                  Kalite kontrol ve yenileme sürecinde ihtiyaç duyduğunuz sarf malzemeleri veya cihazdan eksik çıkan parçaları depodan talep edin.
                </p>
              </div>
              <div className="filter-pills">
                <button
                  type="button"
                  className={`filter-pill ${reqKind === 'CONSUMABLE' ? 'active' : ''}`}
                  onClick={() => setReqKind('CONSUMABLE')}
                >
                  Sarf Malzemesi Talebi
                </button>
                <button
                  type="button"
                  className={`filter-pill ${reqKind === 'MISSING_PART' ? 'active' : ''}`}
                  onClick={() => setReqKind('MISSING_PART')}
                >
                  Eksik Malzeme / Parça Talebi
                </button>
              </div>
            </div>

            <div className="row" style={{ marginBottom: 10 }}>
              {reqKind === 'CONSUMABLE' && consumables.length > 0 && (
                <div className="field">
                  <label>Kayıtlı Sarf Malzemeden Seç (Opsiyonel)</label>
                  <select
                    value={selectedConsumableId}
                    onChange={(e) => {
                      const val = e.target.value;
                      setSelectedConsumableId(val);
                      const found = consumables.find((c) => c.id === val);
                      if (found) {
                        setProductName(`${found.name} (${found.code})`);
                      }
                    }}
                  >
                    <option value="">Listeden seçin veya elle yazın…</option>
                    {consumables.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name} ({c.code}) — Depo Stok: {c.quantity} {c.unit}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div className="field">
                <label>
                  {reqKind === 'CONSUMABLE' ? 'Sarf Malzeme Adı *' : 'Eksik Malzeme / Parça Adı *'}
                </label>
                <input
                  required
                  value={productName}
                  onChange={(e) => setProductName(e.target.value)}
                  placeholder={
                    reqKind === 'CONSUMABLE'
                      ? 'Örn. Mikrofiber Temizlik Bezi, Batarya Etiketi…'
                      : 'Örn. Karcher SC3 Buhar Tabancası, Güç Adaptörü…'
                  }
                />
              </div>

              <div className="field" style={{ maxWidth: 110 }}>
                <label>Adet *</label>
                <input
                  type="number"
                  min={1}
                  max={1000}
                  value={requestedQty}
                  onChange={(e) => setRequestedQty(e.target.value)}
                />
              </div>
            </div>

            <div className="row" style={{ marginBottom: 12 }}>
              <div className="field">
                <label>İlgili ERP Seri / Barkod (Opsiyonel)</label>
                <input
                  className="mono"
                  value={barcodeCode}
                  onChange={(e) => setBarcodeCode(e.target.value)}
                  placeholder="Örn. 1000000042 veya EAN"
                />
              </div>

              <div className="field">
                <label>Hedef Depo Sorumlusu (Opsiyonel)</label>
                <select value={warehouseUserId} onChange={(e) => setWarehouseUserId(e.target.value)}>
                  <option value="">Tüm Depo Yetkilileri</option>
                  {whStaff.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.fullName}
                    </option>
                  ))}
                </select>
              </div>

              <div className="field">
                <label>Açıklama / Aciliyet Notu (Opsiyonel)</label>
                <input
                  value={reqNote}
                  onChange={(e) => setReqNote(e.target.value)}
                  placeholder="Örn. Kutudan çıkmadı, müşteriye çıkış bekliyor…"
                />
              </div>
            </div>

            <button type="submit" className="btn primary" disabled={reqBusy || !productName.trim()}>
              <IconSend size={15} />
              <span>{reqBusy ? 'Gönderiliyor…' : 'Depoya Talep Gönder'}</span>
            </button>
          </form>

          <div className="card">
            <div className="card-header">
              <div>
                <h2 className="card-title">Açtığım Malzeme &amp; Parça Talepleri ({requests.length})</h2>
                <p className="card-desc">Depo yanıtları anlık olarak güncellenir.</p>
              </div>
            </div>

            {requests.length === 0 ? (
              <div className="empty-state" style={{ marginTop: 12 }}>
                Henüz açılmış bir sarf veya eksik malzeme talebiniz bulunmuyor.
              </div>
            ) : (
              <div className="table-wrap" style={{ marginTop: 12 }}>
                <table>
                  <thead>
                    <tr>
                      <th>Tarih</th>
                      <th>Talep Edilen Malzeme / Parça</th>
                      <th>Barkod / Seri</th>
                      <th>Adet</th>
                      <th>Durum</th>
                      <th>Not / Depo Yanıtı</th>
                    </tr>
                  </thead>
                  <tbody>
                    {requests.map((r) => {
                      const stMeta = REQUEST_STATUS_TR[r.status] ?? { label: r.status, cls: 'info' };
                      return (
                        <tr key={r.id}>
                          <td>{fmtDateTime(r.createdAt)}</td>
                          <td>
                            <strong>{r.productName}</strong>
                          </td>
                          <td className="mono">{r.barcodeCode || '—'}</td>
                          <td>
                            <strong>{r.requestedQty}</strong>
                          </td>
                          <td>
                            <span className={`badge ${stMeta.cls}`}>{stMeta.label}</span>
                          </td>
                          <td>
                            <div>{r.note || '—'}</div>
                            {r.responseNote && (
                              <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                                Depo: {r.responseNote}
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
