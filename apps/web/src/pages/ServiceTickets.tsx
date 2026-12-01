import { FormEvent, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { LabelPrintModal, PrintableLabel } from '../components/LabelPrintModal';
import {
  DispatchPrintData,
  ServiceDispatchPrintModal,
} from '../components/ServiceDispatchPrintModal';
import { SERVICE_STATUS_TR } from '../types';

interface ServiceTicketRow {
  id: string;
  ticketNo?: string | null;
  type: 'INTERNAL' | 'EXTERNAL';
  status: string;
  issueDescription: string;
  externalVendor: string | null;
  resolutionNotes: string | null;
  staffName?: string;
  brandName?: string;
  modelName?: string;
  barcodeCode?: string;
  warrantyNumber?: string | null;
  purchaseBatch?: {
    id: string;
    referenceNo: string;
    supplierName: string | null;
    documents: { id: string; type: string; title: string; originalName: string }[];
  } | null;
  createdAt: string;
  closedAt: string | null;
  unit: {
    id: string;
    erpSerial: string;
    barcodeCode: string | null;
    warrantyNumber?: string | null;
  purchaseBatch?: {
    id: string;
    referenceNo: string;
    supplierName: string | null;
    documents: { id: string; type: string; title: string; originalName: string }[];
  } | null;
    qcGrade?: string | null;
    variant: {
      sku: string;
      product: { id: string; name: string };
      barcodes: { code: string }[];
    };
  };
}

interface ServiceShelfUnit {
  id: string;
  erpSerial: string;
  manufacturerSerial: string | null;
  warrantyNumber?: string | null;
  purchaseBatch?: {
    id: string;
    referenceNo: string;
    supplierName: string | null;
    documents: { id: string; type: string; title: string; originalName: string }[];
  } | null;
  barcodeCode: string;
  qcGrade: string | null;
  conditionTag: string | null;
  qcNotes: string | null;
  status: string;
  brand: string;
  model: string;
  productName: string;
  sku: string;
  locationCode: string;
  warehouseName: string;
  serviceTicket: {
    id: string;
    ticketNo: string | null;
    issueDescription: string;
    status: string;
    vendorId: string | null;
    vendorName: string | null;
  } | null;
}

interface AuthorizedVendor {
  id: string;
  name: string;
  brand: string;
  contactName: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  city: string | null;
  notes: string | null;
  isActive: boolean;
}

interface ServiceDispatchSummary {
  id: string;
  dispatchNo: string;
  status: 'PREPARED' | 'IN_TRANSIT' | 'DELIVERED' | 'COMPLETED' | 'CANCELLED';
  vendorId: string;
  brand: string | null;
  carrierId: string | null;
  warehouseManagerId: string | null;
  internalHandoverAt: string | null;
  deliveredAt: string | null;
  deliveredToPerson: string | null;
  notes: string | null;
  createdAt: string;
  itemCount: number;
  carrierName: string | null;
  warehouseManagerName: string | null;
  vendor: AuthorizedVendor;
}

interface StaffMember {
  id: string;
  fullName: string;
  roleName?: string;
}

type TabKey = 'shelf' | 'dispatches' | 'returns' | 'vendors' | 'tickets';

const DISPATCH_STATUS_TR: Record<string, { label: string; cls: string }> = {
  PREPARED: { label: 'Hazırlandı (Şirket İçi Teslim Bekliyor)', cls: 'DRAFT' },
  IN_TRANSIT: { label: 'Yolda (Arabaya Yüklendi)', cls: 'ACTIVE' },
  DELIVERED: { label: 'Yetkili Servise Teslim Edildi', cls: 'ACTIVE' },
  COMPLETED: { label: 'Tamamlandı (Depoya Döndü)', cls: 'ACTIVE' },
  CANCELLED: { label: 'İptal Edildi', cls: 'REJECTED' },
};

export function ServiceTickets() {
  const qc = useQueryClient();
  const [tab, setTab] = useState<TabKey>('shelf');

  // Bildirim ve durumlar
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  // ── Servis Rafı & Sevk Formu Oluşturma State'leri ──
  const [shelfBrandFilter, setShelfBrandFilter] = useState('');
  const [selectedUnitIds, setSelectedUnitIds] = useState<string[]>([]);
  const [selectedVendorId, setSelectedVendorId] = useState('');
  const [selectedCarrierId, setSelectedCarrierId] = useState('');
  const [dispatchNotes, setDispatchNotes] = useState('');

  // ── Yazdırma Modalı ──
  const [printDispatchData, setPrintDispatchData] = useState<DispatchPrintData | null>(null);
  const [printLabels, setPrintLabels] = useState<PrintableLabel[] | null>(null);

  // ── Şirket İçi Teslim ve Servis Teslimatı Modal State'leri ──
  const [handoverModalDispatch, setHandoverModalDispatch] = useState<ServiceDispatchSummary | null>(null);
  const [deliverModalDispatch, setDeliverModalDispatch] = useState<ServiceDispatchSummary | null>(null);
  const [deliveredToPersonInput, setDeliveredToPersonInput] = useState('');
  const [modalNotesInput, setModalNotesInput] = useState('');

  // ── Servisten Geri Kabul Modalı ──
  const [returnModalUnit, setReturnModalUnit] = useState<ServiceShelfUnit | null>(null);
  const [returnNotes, setReturnNotes] = useState('');

  // ── Yetkili Servis Tanımı Modal ──
  const [vendorModalOpen, setVendorModalOpen] = useState(false);
  const [vendorEditing, setVendorEditing] = useState<AuthorizedVendor | null>(null);
  const [vendorForm, setVendorForm] = useState({
    name: '',
    brand: '',
    contactName: '',
    phone: '',
    email: '',
    address: '',
    city: '',
    notes: '',
  });

  // ── Eski Bilet Düzenleme (Tüm Servis Kayıtları Sekmesi) ──
  const [ticketStatusFilter, setTicketStatusFilter] = useState('');
  const [editingTicket, setEditingTicket] = useState<ServiceTicketRow | null>(null);
  const [ticketNextStatus, setTicketNextStatus] = useState('IN_PROGRESS');
  const [ticketExternalVendor, setTicketExternalVendor] = useState('');
  const [ticketResolutionNotes, setTicketResolutionNotes] = useState('');

  // ── QUERIES ──
  // 1. Servis Rafındaki Ürünler
  const shelfQ = useQuery({
    queryKey: ['service-shelf', shelfBrandFilter],
    queryFn: () => {
      const qs = shelfBrandFilter ? `?brand=${encodeURIComponent(shelfBrandFilter)}` : '';
      return api<ServiceShelfUnit[]>(`/qc/service-shelf${qs}`);
    },
    enabled: tab === 'shelf',
  });

  // 2. Yetkili Servisler
  const vendorsQ = useQuery({
    queryKey: ['authorized-vendors'],
    queryFn: () => api<AuthorizedVendor[]>('/qc/authorized-vendors'),
  });

  // 3. Servis Sevk Formları
  const dispatchesQ = useQuery({
    queryKey: ['service-dispatches'],
    queryFn: () => api<ServiceDispatchSummary[]>('/qc/service-dispatches'),
    enabled: tab === 'dispatches',
  });

  // 4. Yetkili Servisteki Ürünler (Geri Kabul Bekleyenler)
  const externalUnitsQ = useQuery({
    queryKey: ['service-external-units'],
    queryFn: () => api<ServiceTicketRow[]>('/qc/service-tickets?status=EXTERNAL_WAIT'),
    enabled: tab === 'returns',
  });

  // 5. Tüm Servis Biletleri
  const ticketsQ = useQuery({
    queryKey: ['service-tickets', ticketStatusFilter],
    queryFn: () => {
      const qs = ticketStatusFilter ? `?status=${ticketStatusFilter}` : '';
      return api<ServiceTicketRow[]>(`/qc/service-tickets${qs}`);
    },
    enabled: tab === 'tickets',
  });

  // 6. Personel Listesi
  const staffQ = useQuery({
    queryKey: ['staff-list'],
    queryFn: () => api<StaffMember[]>('/workflow/staff'),
  });

  // Servis rafındaki benzersiz markalar
  const shelfBrands = useMemo(() => {
    if (!shelfQ.data) return [];
    return [...new Set(shelfQ.data.map((u) => u.brand))].filter(Boolean);
  }, [shelfQ.data]);

  // Seçilen ürünlerin markaları
  const selectedUnits = useMemo(() => {
    if (!shelfQ.data) return [];
    const set = new Set(selectedUnitIds);
    return shelfQ.data.filter((u) => set.has(u.id));
  }, [shelfQ.data, selectedUnitIds]);

  const selectedBrands = useMemo(() => {
    return [...new Set(selectedUnits.map((u) => u.brand))];
  }, [selectedUnits]);

  const isBrandConsistent = selectedBrands.length <= 1;
  const currentBrand = selectedBrands[0] || '';

  // Seçilen markaya uygun yetkili servisler
  const matchingVendors = useMemo(() => {
    if (!vendorsQ.data) return [];
    if (!currentBrand) return vendorsQ.data.filter((v) => v.isActive);
    return vendorsQ.data.filter(
      (v) => v.isActive && v.brand.toLowerCase() === currentBrand.toLowerCase(),
    );
  }, [vendorsQ.data, currentBrand]);

  // Otomatik uygun servis seçimi
  const handleToggleSelectUnit = (unitId: string) => {
    setSelectedUnitIds((prev) => {
      const next = prev.includes(unitId) ? prev.filter((id) => id !== unitId) : [...prev, unitId];
      return next;
    });
  };

  const handleSelectAllFiltered = () => {
    if (!shelfQ.data) return;
    if (selectedUnitIds.length === shelfQ.data.length) {
      setSelectedUnitIds([]);
    } else {
      setSelectedUnitIds(shelfQ.data.map((u) => u.id));
    }
  };

  const handleSelectBrand = (brand: string) => {
    setShelfBrandFilter(brand);
    setSelectedUnitIds([]);
  };

  // ── 1. SEVK FORMU OLUŞTURMA İŞLEMİ ──
  const handleCreateDispatch = async (e: FormEvent) => {
    e.preventDefault();
    if (selectedUnitIds.length === 0) {
      setError('Lütfen sevk edilecek en az 1 ürün seçin');
      return;
    }
    if (!isBrandConsistent) {
      setError('Tek bir sevk formunda yalnızca aynı markaya ait ürünler yer alabilir!');
      return;
    }
    if (!selectedVendorId) {
      setError('Lütfen ürünlerin teslim edileceği Yetkili Servisi seçin');
      return;
    }

    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const res = await api<DispatchPrintData>('/qc/service-dispatches', {
        method: 'POST',
        body: JSON.stringify({
          vendorId: selectedVendorId,
          carrierId: selectedCarrierId || undefined,
          unitIds: selectedUnitIds,
          notes: dispatchNotes || undefined,
        }),
      });

      setSuccess(`Sevk formu başarıyla oluşturuldu: ${res.dispatchNo} (${res.totalUnits} ürün)`);
      setSelectedUnitIds([]);
      setDispatchNotes('');
      qc.invalidateQueries({ queryKey: ['service-shelf'] });
      qc.invalidateQueries({ queryKey: ['service-dispatches'] });

      // Otomatik yazdırma modalını aç
      setPrintDispatchData(res);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // ── 2. SEVK FORMU YAZDIRMA İÇİN VERİ ÇEKME ──
  const handleOpenPrintModal = async (dispatchId: string) => {
    try {
      setBusy(true);
      const data = await api<DispatchPrintData>(`/qc/service-dispatches/${dispatchId}`);
      setPrintDispatchData(data);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // ── 3. ŞİRKET İÇİ TESLİM ONAYI ──
  const handleConfirmHandover = async (e: FormEvent) => {
    e.preventDefault();
    if (!handoverModalDispatch) return;
    setBusy(true);
    setError('');
    try {
      await api(`/qc/service-dispatches/${handoverModalDispatch.id}/handover`, {
        method: 'POST',
        body: JSON.stringify({
          notes: modalNotesInput || undefined,
        }),
      });
      setSuccess(`${handoverModalDispatch.dispatchNo} için şirket içi teslim onaylandı. Ürünler araca yüklendi ve yola çıktı.`);
      setHandoverModalDispatch(null);
      setModalNotesInput('');
      qc.invalidateQueries({ queryKey: ['service-dispatches'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // ── 4. YETKİLİ SERVİSE TESLİMAT ONAYI ──
  const handleConfirmDeliver = async (e: FormEvent) => {
    e.preventDefault();
    if (!deliverModalDispatch) return;
    if (!deliveredToPersonInput.trim()) {
      setError('Lütfen yetkili serviste teslim alan görevlinin adını yazın');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await api(`/qc/service-dispatches/${deliverModalDispatch.id}/deliver`, {
        method: 'POST',
        body: JSON.stringify({
          deliveredToPerson: deliveredToPersonInput.trim(),
          notes: modalNotesInput || undefined,
        }),
      });
      setSuccess(`${deliverModalDispatch.dispatchNo} başarıyla yetkili servise teslim edildi (${deliveredToPersonInput.trim()}).`);
      setDeliverModalDispatch(null);
      setDeliveredToPersonInput('');
      setModalNotesInput('');
      qc.invalidateQueries({ queryKey: ['service-dispatches'] });
      qc.invalidateQueries({ queryKey: ['service-external-units'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // ── 5. SERVİSTEN DÖNEN ÜRÜNÜ DEPOYA KABUL ETME ──
  const handleConfirmReturn = async (e: FormEvent) => {
    e.preventDefault();
    if (!returnModalUnit) return;
    setBusy(true);
    setError('');
    try {
      const res = await api<{ message: string; erpSerial: string }>('/qc/service-dispatches/return-unit', {
        method: 'POST',
        body: JSON.stringify({
          unitId: returnModalUnit.id,
          resolutionNotes: returnNotes.trim() || undefined,
          isResolved: true,
        }),
      });
      setSuccess(`${res.erpSerial}: ${res.message}`);
      setReturnModalUnit(null);
      setReturnNotes('');
      qc.invalidateQueries({ queryKey: ['service-external-units'] });
      qc.invalidateQueries({ queryKey: ['service-shelf'] });
      qc.invalidateQueries({ queryKey: ['service-dispatches'] });
      qc.invalidateQueries({ queryKey: ['service-tickets'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // ── 6. YETKİLİ SERVİS TANIMI EKLEME / GÜNCELLEME ──
  const openNewVendorModal = () => {
    setVendorEditing(null);
    setVendorForm({
      name: '',
      brand: '',
      contactName: '',
      phone: '',
      email: '',
      address: '',
      city: '',
      notes: '',
    });
    setVendorModalOpen(true);
  };

  const openEditVendorModal = (v: AuthorizedVendor) => {
    setVendorEditing(v);
    setVendorForm({
      name: v.name,
      brand: v.brand,
      contactName: v.contactName || '',
      phone: v.phone || '',
      email: v.email || '',
      address: v.address || '',
      city: v.city || '',
      notes: v.notes || '',
    });
    setVendorModalOpen(true);
  };

  const handleSaveVendor = async (e: FormEvent) => {
    e.preventDefault();
    if (!vendorForm.name.trim() || !vendorForm.brand.trim()) {
      setError('Servis adı ve marka zorunludur');
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (vendorEditing) {
        await api(`/qc/authorized-vendors/${vendorEditing.id}`, {
          method: 'PATCH',
          body: JSON.stringify(vendorForm),
        });
        setSuccess(`${vendorForm.name} başarıyla güncellendi`);
      } else {
        await api('/qc/authorized-vendors', {
          method: 'POST',
          body: JSON.stringify(vendorForm),
        });
        setSuccess(`${vendorForm.name} yetkili servisi kaydedildi`);
      }
      setVendorModalOpen(false);
      qc.invalidateQueries({ queryKey: ['authorized-vendors'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // ── 7. ESKİ SERVİS BİLETİ GÜNCELLEME ──
  const openTicketUpdate = (t: ServiceTicketRow) => {
    setEditingTicket(t);
    setTicketNextStatus(t.status === 'OPEN' ? 'IN_PROGRESS' : 'RESOLVED');
    setTicketExternalVendor(t.externalVendor ?? '');
    setTicketResolutionNotes(t.resolutionNotes ?? '');
    setError('');
  };

  const handleUpdateTicket = async (e: FormEvent) => {
    e.preventDefault();
    if (!editingTicket) return;
    setBusy(true);
    setError('');
    try {
      const res = await api<{ relabelRequired: boolean; labelPayload: PrintableLabel }>(
        `/qc/service-tickets/${editingTicket.id}`,
        {
          method: 'PATCH',
          body: JSON.stringify({
            status: ticketNextStatus,
            externalVendor: ticketExternalVendor || undefined,
            resolutionNotes: ticketResolutionNotes || undefined,
          }),
        },
      );
      setEditingTicket(null);
      setSuccess(`${res.labelPayload.erpSerial} servis kaydı güncellendi.`);
      qc.invalidateQueries({ queryKey: ['service-tickets'] });
      if (res.relabelRequired) setPrintLabels([res.labelPayload]);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="page-header">
        <div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <h1>Yetkili Servis &amp; Sevk Yönetimi</h1>
            <span className="badge ACTIVE" style={{ fontSize: 12 }}>
              Teknik Servis = Yetkili Servis
            </span>
          </div>
          <p className="page-subtitle">
            Kalite kontrolde servis derecesi alan ürünlerin servis rafı, marka bazlı sevk formları (SVK), şirket içi teslim,
            yetkili servis fiziki teslimi (2 Nüsha) ve depoya geri kabul süreçleri.
          </p>
        </div>
        <Link to="/kalite-kontrol">
          <button>← Kalite Kontrol İstasyonu</button>
        </Link>
      </div>

      {/* Sekmeler */}
      <div style={{ display: 'flex', gap: 8, marginBottom: 16, borderBottom: '1px solid #e2e8f0', paddingBottom: 8, flexWrap: 'wrap' }}>
        <button
          className={tab === 'shelf' ? 'primary' : ''}
          onClick={() => { setTab('shelf'); setError(''); setSuccess(''); }}
        >
          📦 Servis Rafı &amp; Sevk Oluştur ({shelfQ.data?.length ?? 0})
        </button>
        <button
          className={tab === 'dispatches' ? 'primary' : ''}
          onClick={() => { setTab('dispatches'); setError(''); setSuccess(''); }}
        >
          📋 Servis Sevk Formları &amp; Seferler ({dispatchesQ.data?.length ?? 0})
        </button>
        <button
          className={tab === 'returns' ? 'primary' : ''}
          onClick={() => { setTab('returns'); setError(''); setSuccess(''); }}
        >
          🔄 Servisten Geri Kabul ({externalUnitsQ.data?.length ?? 0})
        </button>
        <button
          className={tab === 'vendors' ? 'primary' : ''}
          onClick={() => { setTab('vendors'); setError(''); setSuccess(''); }}
        >
          🏢 Yetkili Servisler (Tanımlar) ({vendorsQ.data?.length ?? 0})
        </button>
        <button
          className={tab === 'tickets' ? 'primary' : ''}
          onClick={() => { setTab('tickets'); setError(''); setSuccess(''); }}
        >
          📜 Tüm Servis Kayıtları
        </button>
      </div>

      {error && <div className="error" style={{ marginBottom: 12 }}>{error}</div>}
      {success && <div className="success" style={{ marginBottom: 12 }}>{success}</div>}

      {/* ────────────────────────────────────────────────────────────────────────── */}
      {/* SEKME 1: SERVİS RAFI VE SEVK FORMU OLUŞTUR */}
      {/* ────────────────────────────────────────────────────────────────────────── */}
      {tab === 'shelf' && (
        <>
          <div className="card" style={{ padding: '14px 18px', marginBottom: 16 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
                <strong>Marka Filtresi:</strong>
                <button
                  className={shelfBrandFilter === '' ? 'primary sm' : 'sm'}
                  onClick={() => handleSelectBrand('')}
                >
                  Tümü ({shelfQ.data?.length ?? 0})
                </button>
                {shelfBrands.map((b) => {
                  const cnt = shelfQ.data?.filter((u) => u.brand === b).length ?? 0;
                  return (
                    <button
                      key={b}
                      className={shelfBrandFilter === b ? 'primary sm' : 'sm'}
                      onClick={() => handleSelectBrand(b)}
                    >
                      {b} ({cnt})
                    </button>
                  );
                })}
              </div>

              <div style={{ fontSize: 13, color: '#64748b' }}>
                Konum: <span className="code-pill">SERVIS-01 (Servis Rafı)</span>
              </div>
            </div>
          </div>

          {/* Sevk Formu Oluşturma Eylem Çubuğu */}
          <div
            className="card"
            style={{
              padding: '16px 20px',
              marginBottom: 16,
              background: selectedUnitIds.length > 0 ? '#f0fdf4' : '#f8fafc',
              borderColor: selectedUnitIds.length > 0 ? '#86efac' : '#e2e8f0',
            }}
          >
            <form onSubmit={handleCreateDispatch}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 16 }}>
                <div>
                  <div style={{ fontSize: 15, fontWeight: 700, color: '#1e293b' }}>
                    Sevk Formu Hazırlama (Toplu Gönderim)
                  </div>
                  <div style={{ fontSize: 13, color: '#64748b', marginTop: 2 }}>
                    Seçilen Ürün: <strong>{selectedUnitIds.length} adet</strong>
                    {currentBrand && (
                      <span style={{ marginLeft: 8 }} className="code-pill">
                        Marka: {currentBrand}
                      </span>
                    )}
                    {!isBrandConsistent && (
                      <span style={{ color: '#dc2626', fontWeight: 600, marginLeft: 8 }}>
                        ⚠️ Uyarı: Farklı markalar seçilemez! (Resimdeki gibi sevk formu tek marka olmalıdır)
                      </span>
                    )}
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                  {/* Yetkili Servis Seçimi */}
                  <div>
                    <select
                      value={selectedVendorId}
                      onChange={(e) => setSelectedVendorId(e.target.value)}
                      disabled={selectedUnitIds.length === 0 || !isBrandConsistent}
                      style={{ minWidth: 240, padding: '8px 10px', fontSize: 13 }}
                      required
                    >
                      <option value="">-- Yetkili Servis Seçin --</option>
                      {matchingVendors.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.name} ({v.brand}) {v.city ? `- ${v.city}` : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Servise Götürecek Personel */}
                  <div>
                    <select
                      value={selectedCarrierId}
                      onChange={(e) => setSelectedCarrierId(e.target.value)}
                      disabled={selectedUnitIds.length === 0}
                      style={{ minWidth: 200, padding: '8px 10px', fontSize: 13 }}
                    >
                      <option value="">-- Servis Personeli (Şoför) --</option>
                      {staffQ.data?.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.fullName} {s.roleName ? `(${s.roleName})` : ''}
                        </option>
                      ))}
                    </select>
                  </div>

                  <button
                    type="submit"
                    className="primary"
                    disabled={selectedUnitIds.length === 0 || !isBrandConsistent || !selectedVendorId || busy}
                    style={{ padding: '8px 16px', fontWeight: 700 }}
                  >
                    📄 Sevk Formu Oluştur (SVK) &amp; Yazdır
                  </button>
                </div>
              </div>
            </form>
          </div>

          {/* Servis Rafındaki Ürünler Tablosu */}
          <div className="card flush">
            <table>
              <thead>
                <tr>
                  <th style={{ width: 40, textAlign: 'center' }}>
                    <input
                      type="checkbox"
                      checked={
                        Boolean(shelfQ.data?.length) &&
                        selectedUnitIds.length === (shelfQ.data?.length ?? 0)
                      }
                      onChange={handleSelectAllFiltered}
                    />
                  </th>
                  <th>Servis No</th>
                  <th>Marka</th>
                  <th>Model</th>
                  <th>ERP Seri No (Pixa)</th>
                  <th>Orijinal Seri</th>
                  <th>Barkod</th>
                  <th>Arıza / Servis Nedeni</th>
                  <th>KK Derecesi</th>
                  <th>Raf Kodu</th>
                </tr>
              </thead>
              <tbody>
                {shelfQ.data?.map((u) => {
                  const isSelected = selectedUnitIds.includes(u.id);
                  return (
                    <tr
                      key={u.id}
                      style={{
                        backgroundColor: isSelected ? '#f0fdf4' : undefined,
                        cursor: 'pointer',
                      }}
                      onClick={() => handleToggleSelectUnit(u.id)}
                    >
                      <td style={{ textAlign: 'center' }} onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => handleToggleSelectUnit(u.id)}
                        />
                      </td>
                      <td>
                        <span className="code-pill" style={{ fontWeight: 700, color: '#1e40af' }}>
                          {u.serviceTicket?.ticketNo ?? 'Bekliyor'}
                        </span>
                      </td>
                      <td><strong>{u.brand}</strong></td>
                      <td><strong>{u.model}</strong></td>
                      <td><span className="code-pill">{u.erpSerial}</span></td>
                      <td className="muted">
                        <div>{u.manufacturerSerial || '—'}</div>
                        {u.warrantyNumber && (
                          <div style={{ fontSize: 11, color: '#1d4ed8', fontWeight: 700, marginTop: 2 }}>
                            🛡️ Garanti: {u.warrantyNumber}
                          </div>
                        )}
                      </td>
                      <td><span className="code-pill">{u.barcodeCode}</span></td>
                      <td style={{ fontSize: 13, color: '#b91c1c', fontWeight: 500 }}>
                        {u.serviceTicket?.issueDescription || u.qcNotes || 'Arıza bildirimi'}
                      </td>
                      <td>
                        <span className="badge DRAFT" style={{ fontWeight: 700 }}>
                          {u.qcGrade ?? 'SERVİS'}
                        </span>
                      </td>
                      <td><span className="code-pill">{u.locationCode}</span></td>
                    </tr>
                  );
                })}

                {shelfQ.isLoading && (
                  <tr>
                    <td colSpan={10} className="muted">Servis rafındaki ürünler yükleniyor…</td>
                  </tr>
                )}
                {!shelfQ.isLoading && shelfQ.data?.length === 0 && (
                  <tr>
                    <td colSpan={10} className="muted" style={{ padding: 24, textAlign: 'center' }}>
                      Servis rafında sevk bekleyen ürün bulunmuyor. Kalite kontrolde servis derecesi alan ürünler burada listelenir.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* ────────────────────────────────────────────────────────────────────────── */}
      {/* SEKME 2: SERVİS SEVK FORMLARI & SEFERLER (SVK-YYYY-XXXXXX) */}
      {/* ────────────────────────────────────────────────────────────────────────── */}
      {tab === 'dispatches' && (
        <div className="card flush">
          <table>
            <thead>
              <tr>
                <th>Sevk No</th>
                <th>Yetkili Servis</th>
                <th>Marka</th>
                <th>Ürün Sayısı</th>
                <th>Durum</th>
                <th>Tarih</th>
                <th>Şirket İçi Teslim</th>
                <th>Yetkili Servis Teslimatı</th>
                <th>İşlemler</th>
              </tr>
            </thead>
            <tbody>
              {dispatchesQ.data?.map((d) => {
                const statusMeta = DISPATCH_STATUS_TR[d.status] || { label: d.status, cls: 'DRAFT' };
                return (
                  <tr key={d.id}>
                    <td>
                      <span className="code-pill" style={{ fontWeight: 700, color: '#1d4ed8', fontSize: 13 }}>
                        {d.dispatchNo}
                      </span>
                    </td>
                    <td>
                      <strong>{d.vendor.name}</strong>
                      {d.vendor.phone && <div className="muted" style={{ fontSize: 12 }}>{d.vendor.phone}</div>}
                    </td>
                    <td><strong>{d.brand || d.vendor.brand}</strong></td>
                    <td style={{ textAlign: 'center', fontWeight: 700, fontSize: 13 }}>
                      {d.itemCount} adet
                    </td>
                    <td>
                      <span className={`badge ${statusMeta.cls}`}>
                        {statusMeta.label}
                      </span>
                    </td>
                    <td className="muted" style={{ fontSize: 12 }}>
                      {new Date(d.createdAt).toLocaleString('tr-TR')}
                    </td>
                    <td style={{ fontSize: 12 }}>
                      {d.internalHandoverAt ? (
                        <div>
                          <span style={{ color: '#16a34a', fontWeight: 600 }}>✓ Teslim Edildi</span>
                          <div className="muted">{d.carrierName || 'Servisçi'} ({new Date(d.internalHandoverAt).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })})</div>
                        </div>
                      ) : (
                        <span className="muted">Bekliyor</span>
                      )}
                    </td>
                    <td style={{ fontSize: 12 }}>
                      {d.deliveredAt ? (
                        <div>
                          <span style={{ color: '#16a34a', fontWeight: 600 }}>✓ İmzalı Teslim</span>
                          <div className="muted">{d.deliveredToPerson || 'Yetkili'} ({new Date(d.deliveredAt).toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' })})</div>
                        </div>
                      ) : (
                        <span className="muted">Teslim Edilmedi</span>
                      )}
                    </td>
                    <td>
                      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                        <button
                          className="sm primary"
                          onClick={() => handleOpenPrintModal(d.id)}
                          title="Görseldeki gibi 2 nüsha Sevk Formunu Yazdır"
                        >
                          🖨️ Yazdır (2 Nüsha)
                        </button>

                        {d.status === 'PREPARED' && (
                          <button
                            className="sm"
                            onClick={() => {
                              setHandoverModalDispatch(d);
                              setModalNotesInput('');
                            }}
                          >
                            📦 Şirket İçi Teslimi Onayla
                          </button>
                        )}

                        {d.status === 'IN_TRANSIT' && (
                          <button
                            className="sm"
                            style={{ background: '#10b981', color: '#fff', borderColor: '#059669' }}
                            onClick={() => {
                              setDeliverModalDispatch(d);
                              setDeliveredToPersonInput(d.vendor.contactName || '');
                              setModalNotesInput('');
                            }}
                          >
                            ✍️ Servise Teslim Et
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}

              {dispatchesQ.isLoading && (
                <tr>
                  <td colSpan={9} className="muted">Sevk formları yükleniyor…</td>
                </tr>
              )}
              {!dispatchesQ.isLoading && dispatchesQ.data?.length === 0 && (
                <tr>
                  <td colSpan={9} className="muted" style={{ padding: 24, textAlign: 'center' }}>
                    Henüz oluşturulmuş servis sevk formu bulunmuyor. "Servis Rafı" sekmesinden ürün seçip yeni sevk formu oluşturabilirsiniz.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* ────────────────────────────────────────────────────────────────────────── */}
      {/* SEKME 3: SERVİSTEN GERİ KABUL (DEPO GİRİŞİ & TEKRAR KK KUYRUĞU) */}
      {/* ────────────────────────────────────────────────────────────────────────── */}
      {tab === 'returns' && (
        <>
          <div className="card" style={{ padding: '14px 18px', marginBottom: 16 }}>
            <p className="page-subtitle" style={{ margin: 0 }}>
              Yetkili servise teslim edilmiş ve tamiri/tedariği beklenen cihazlar. Ürün servisten geldiğinde depoya kabul edilir
              ve doğrudan rafa kaldırılmayıp <strong>zorunlu Kalite Kontrol (QC_PENDING)</strong> kuyruğuna alınır.
            </p>
          </div>

          <div className="card flush">
            <table>
              <thead>
                <tr>
                  <th>ERP Seri No</th>
                  <th>Ürün Adı</th>
                  <th>Barkod</th>
                  <th>Yetkili Servis</th>
                  <th>Arıza Nedeni</th>
                  <th>Sevk Tarihi</th>
                  <th>İşlem</th>
                </tr>
              </thead>
              <tbody>
                {externalUnitsQ.data?.map((t) => {
                  const bc = t.unit.barcodeCode ?? t.unit.variant.barcodes[0]?.code ?? t.unit.variant.sku;
                  return (
                    <tr key={t.id}>
                      <td><span className="code-pill">{t.unit.erpSerial.trim()}</span></td>
                      <td>
                        <strong>{t.unit.variant.product.name}</strong>
                        {(t.warrantyNumber ?? t.unit.warrantyNumber) && (
                          <div style={{ fontSize: 11.5, color: '#1d4ed8', fontWeight: 700, marginTop: 2 }}>
                            🛡️ Garanti No: {t.warrantyNumber ?? t.unit.warrantyNumber}
                          </div>
                        )}
                        {t.purchaseBatch && (
                          <div style={{ fontSize: 11.5, marginTop: 3, color: t.unit.qcGrade === 'E5' ? '#b45309' : '#475569' }}>
                            {t.unit.qcGrade === 'E5' ? '🔒 E5 Kilitli — ' : '📦 '}
                            Sipariş / Parti: <strong>{t.purchaseBatch.referenceNo}</strong>
                            {t.purchaseBatch.supplierName ? ` (${t.purchaseBatch.supplierName})` : ''}
                            {t.purchaseBatch.documents.length > 0 && (
                              <span style={{ marginLeft: 6 }}>
                                · 📄 {t.purchaseBatch.documents.map((d) => d.title || d.originalName).join(', ')}
                              </span>
                            )}
                          </div>
                        )}
                      </td>
                      <td><span className="code-pill">{bc}</span></td>
                      <td><strong>{t.externalVendor || 'Yetkili Servis'}</strong></td>
                      <td style={{ fontSize: 13 }}>{t.issueDescription}</td>
                      <td className="muted" style={{ fontSize: 12 }}>
                        {new Date(t.createdAt).toLocaleString('tr-TR')}
                      </td>
                      <td>
                        <button
                          className="sm primary"
                          onClick={() => {
                            setReturnModalUnit({
                              id: t.unit.id,
                              erpSerial: t.unit.erpSerial,
                              manufacturerSerial: null,
                              barcodeCode: bc,
                              qcGrade: t.unit.qcGrade ?? null,
                              conditionTag: null,
                              qcNotes: null,
                              status: 'EXTERNAL_SERVICE',
                              brand: t.brandName ?? '',
                              model: t.modelName ?? '',
                              productName: t.unit.variant.product.name,
                              sku: t.unit.variant.sku,
                              locationCode: 'DIS-SERVIS',
                              warehouseName: 'Dış Servis',
                              serviceTicket: {
                                id: t.id,
                                ticketNo: t.ticketNo ?? null,
                                issueDescription: t.issueDescription,
                                status: t.status,
                                vendorId: null,
                                vendorName: t.externalVendor,
                              },
                            });
                            setReturnNotes('Yetkili serviste parça tamiri/tedariği tamamlandı. Depoya teslim alındı.');
                          }}
                        >
                          📥 Depoya Geri Kabul Et → KK'ya Gönder
                        </button>
                      </td>
                    </tr>
                  );
                })}

                {externalUnitsQ.isLoading && (
                  <tr>
                    <td colSpan={7} className="muted">Dış servisteki cihazlar yükleniyor…</td>
                  </tr>
                )}
                {!externalUnitsQ.isLoading && externalUnitsQ.data?.length === 0 && (
                  <tr>
                    <td colSpan={7} className="muted" style={{ padding: 24, textAlign: 'center' }}>
                      Şu anda yetkili serviste bekleyen cihaz bulunmuyor.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* ────────────────────────────────────────────────────────────────────────── */}
      {/* SEKME 4: YETKİLİ SERVİS TANIMLARI (AUTHORIZED VENDORS) */}
      {/* ────────────────────────────────────────────────────────────────────────── */}
      {tab === 'vendors' && (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
            <div className="muted" style={{ fontSize: 13 }}>
              Sisteme kayıtlı yetkili teknik servisler (Philips kahve makineleri, Dyson vb. anlaşmalı yetkili servisler).
            </div>
            <button className="primary" onClick={openNewVendorModal}>
              + Yeni Yetkili Servis Tanımla
            </button>
          </div>

          <div className="card flush">
            <table>
              <thead>
                <tr>
                  <th>Yetkili Servis Adı</th>
                  <th>Hizmet Verdiği Marka</th>
                  <th>Yetkili Kişi</th>
                  <th>Telefon</th>
                  <th>Şehir / İlçe</th>
                  <th>Adres</th>
                  <th>Durum</th>
                  <th>İşlem</th>
                </tr>
              </thead>
              <tbody>
                {vendorsQ.data?.map((v) => (
                  <tr key={v.id}>
                    <td><strong>{v.name}</strong></td>
                    <td>
                      <span className="code-pill" style={{ fontWeight: 700, color: '#1d4ed8' }}>
                        {v.brand}
                      </span>
                    </td>
                    <td>{v.contactName || '—'}</td>
                    <td>{v.phone || '—'}</td>
                    <td>{v.city || '—'}</td>
                    <td style={{ fontSize: 12 }} className="muted">{v.address || '—'}</td>
                    <td>
                      <span className={`badge ${v.isActive ? 'ACTIVE' : 'DRAFT'}`}>
                        {v.isActive ? 'Aktif' : 'Pasif'}
                      </span>
                    </td>
                    <td>
                      <button className="sm" onClick={() => openEditVendorModal(v)}>
                        Düzenle
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* ────────────────────────────────────────────────────────────────────────── */}
      {/* SEKME 5: TÜM SERVİS KAYITLARI & GEÇMİŞ BİLETLER */}
      {/* ────────────────────────────────────────────────────────────────────────── */}
      {tab === 'tickets' && (
        <>
          <div className="card" style={{ padding: '12px 16px', marginBottom: 16 }}>
            <div className="toolbar" style={{ marginBottom: 0 }}>
              <select value={ticketStatusFilter} onChange={(e) => setTicketStatusFilter(e.target.value)}>
                <option value="">Tüm servis kayıtları</option>
                {Object.entries(SERVICE_STATUS_TR).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="card flush">
            <table>
              <thead>
                <tr>
                  <th>Servis No</th>
                  <th>ERP Seri No</th>
                  <th>Ürün Adı</th>
                  <th>Barkod</th>
                  <th>Arıza / Kusur</th>
                  <th>Yetkili Servis</th>
                  <th>Giriş Tarihi</th>
                  <th>Çıkış Tarihi</th>
                  <th>Personel</th>
                  <th>Durum</th>
                  <th>İşlem</th>
                </tr>
              </thead>
              <tbody>
                {ticketsQ.data?.map((t) => {
                  const closed = t.status === 'RESOLVED' || t.status === 'SCRAP';
                  const bc = t.unit.barcodeCode ?? t.unit.variant.barcodes[0]?.code ?? t.unit.variant.sku;
                  return (
                    <tr key={t.id}>
                      <td>
                        <span className="code-pill" style={{ fontWeight: 700, color: '#1d4ed8' }}>
                          {t.ticketNo || '—'}
                        </span>
                      </td>
                      <td><span className="code-pill">{t.unit.erpSerial.trim()}</span></td>
                      <td>
                        <Link to={`/urunler/${t.unit.variant.product.id}`}>{t.unit.variant.product.name}</Link>
                        {(t.warrantyNumber ?? t.unit.warrantyNumber) && (
                          <div style={{ fontSize: 11.5, color: '#1d4ed8', fontWeight: 700, marginTop: 2 }}>
                            🛡️ Garanti No: {t.warrantyNumber ?? t.unit.warrantyNumber}
                          </div>
                        )}
                        {t.purchaseBatch && (
                          <div style={{ fontSize: 11.5, marginTop: 3, color: t.unit.qcGrade === 'E5' ? '#b45309' : '#475569' }}>
                            {t.unit.qcGrade === 'E5' ? '🔒 E5 Kilitli — ' : '📦 '}
                            Sipariş / Parti: <strong>{t.purchaseBatch.referenceNo}</strong>
                            {t.purchaseBatch.supplierName ? ` (${t.purchaseBatch.supplierName})` : ''}
                            {t.purchaseBatch.documents.length > 0 && (
                              <span style={{ marginLeft: 6 }}>
                                · 📄 {t.purchaseBatch.documents.map((d) => d.title || d.originalName).join(', ')}
                              </span>
                            )}
                          </div>
                        )}
                      </td>
                      <td><span className="code-pill">{bc}</span></td>
                      <td style={{ fontSize: 13 }}>{t.issueDescription}</td>
                      <td><strong>{t.externalVendor ?? '—'}</strong></td>
                      <td className="muted" style={{ fontSize: 12 }}>{new Date(t.createdAt).toLocaleString('tr-TR')}</td>
                      <td className="muted" style={{ fontSize: 12 }}>{t.closedAt ? new Date(t.closedAt).toLocaleString('tr-TR') : '—'}</td>
                      <td><strong>{t.staffName ?? '—'}</strong></td>
                      <td>
                        <span className={`badge ${t.status === 'RESOLVED' ? 'ACTIVE' : 'DRAFT'}`}>
                          {SERVICE_STATUS_TR[t.status] ?? t.status}
                        </span>
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 6 }}>
                          {!closed && (
                            <button className="sm primary" onClick={() => openTicketUpdate(t)}>
                              Güncelle
                            </button>
                          )}
                          <button
                            className="sm"
                            onClick={() =>
                              setPrintLabels([
                                {
                                  unitId: t.unit.id,
                                  erpSerial: t.unit.erpSerial.trim(),
                                  barcodeCode: bc,
                                  productName: t.unit.variant.product.name,
                                  grade: t.unit.qcGrade ?? undefined,
                                },
                              ])
                            }
                          >
                            Etiket
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      {/* ────────────────────────────────────────────────────────────────────────── */}
      {/* MODALLAR */}
      {/* ────────────────────────────────────────────────────────────────────────── */}

      {/* 1. Şirket İçi Teslim Onay Modalı */}
      {handoverModalDispatch && (
        <div className="modal-backdrop" onClick={() => setHandoverModalDispatch(null)}>
          <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={handleConfirmHandover}>
            <h2>Şirket İçi Teslim Onayı &mdash; {handoverModalDispatch.dispatchNo}</h2>
            <p className="muted" style={{ marginTop: 0 }}>
              Depo yöneticisinden servise götürecek personele ({handoverModalDispatch.carrierName || 'Servisçi'}) teslim onayı.
              Ürünler araca yüklenecek ve durum <strong>Yolda (IN_TRANSIT)</strong> olarak güncellenecektir.
            </p>
            <div className="field">
              <label>Teslim Notu (İsteğe bağlı)</label>
              <input
                value={modalNotesInput}
                onChange={(e) => setModalNotesInput(e.target.value)}
                placeholder="Örnek: Araç plakası 34 TC 2026, 9 adet Philips ürün tam teslim edildi."
              />
            </div>
            <div className="modal-actions">
              <button type="button" onClick={() => setHandoverModalDispatch(null)}>İptal</button>
              <button className="primary" disabled={busy}>✓ Teslimi Onayla ve Yola Çıkar</button>
            </div>
          </form>
        </div>
      )}

      {/* 2. Yetkili Servise Fiziki Teslimat Modalı */}
      {deliverModalDispatch && (
        <div className="modal-backdrop" onClick={() => setDeliverModalDispatch(null)}>
          <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={handleConfirmDeliver}>
            <h2>Yetkili Servise Teslimat &mdash; {deliverModalDispatch.dispatchNo}</h2>
            <p className="muted" style={{ marginTop: 0 }}>
              Ürünler yetkili servise fiziki olarak teslim edilirken 2 nüsha form imzalatılır (1 nüsha servise bırakılır).
            </p>
            <div className="field">
              <label>Yetkili Serviste Teslim Alan Görevlinin Adı Soyadı *</label>
              <input
                required
                value={deliveredToPersonInput}
                onChange={(e) => setDeliveredToPersonInput(e.target.value)}
                placeholder="Örnek: Ahmet Usta (Servis Teknisyeni)"
              />
            </div>
            <div className="field">
              <label>Teslimat Notu (İsteğe bağlı)</label>
              <input
                value={modalNotesInput}
                onChange={(e) => setModalNotesInput(e.target.value)}
                placeholder="Örnek: 2 nüsha form imzalandı, 1 nüsha yetkili servise teslim edildi."
              />
            </div>
            <div className="modal-actions">
              <button type="button" onClick={() => setDeliverModalDispatch(null)}>İptal</button>
              <button className="primary" disabled={busy}>✓ Fiziki Teslimatı Onayla</button>
            </div>
          </form>
        </div>
      )}

      {/* 3. Servisten Geri Kabul Modalı */}
      {returnModalUnit && (
        <div className="modal-backdrop" onClick={() => setReturnModalUnit(null)}>
          <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={handleConfirmReturn}>
            <h2>Depoya Geri Kabul &mdash; {returnModalUnit.erpSerial}</h2>
            <p className="muted" style={{ marginTop: 0 }}>
              {returnModalUnit.productName} ({returnModalUnit.brand})
            </p>
            <div className="field">
              <label>Yetkili Servis İşlem Açıklaması / Notu</label>
              <textarea
                rows={3}
                value={returnNotes}
                onChange={(e) => setReturnNotes(e.target.value)}
                placeholder="Yapılan onarım, değişen veya tedarik edilen parçalar..."
              />
            </div>
            <div style={{ background: '#eff6ff', padding: 12, borderRadius: 6, fontSize: 13, color: '#1e40af', marginBottom: 12 }}>
              ℹ️ <strong>Kalite Güvencesi:</strong> Servisten dönen ürün otomatik olarak depoda <strong>STAGING</strong> rafına kabul edilecek ve <strong>QC_PENDING</strong> durumunda kalite kontrol personeli tarafından yeniden muayene edilecektir.
            </div>
            <div className="modal-actions">
              <button type="button" onClick={() => setReturnModalUnit(null)}>Vazgeç</button>
              <button className="primary" disabled={busy}>Depoya Kabul Et → KK'ya Gönder</button>
            </div>
          </form>
        </div>
      )}

      {/* 4. Yetkili Servis Tanımı Ekle / Düzenle Modalı */}
      {vendorModalOpen && (
        <div className="modal-backdrop" onClick={() => setVendorModalOpen(false)}>
          <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={handleSaveVendor}>
            <h2>{vendorEditing ? 'Yetkili Servis Düzenle' : 'Yeni Yetkili Servis Ekle'}</h2>
            <div className="field">
              <label>Yetkili Servis Adı *</label>
              <input
                required
                value={vendorForm.name}
                onChange={(e) => setVendorForm({ ...vendorForm, name: e.target.value })}
                placeholder="Ör. Philips Yetkili Servisi - Kadıköy"
              />
            </div>
            <div className="field">
              <label>Hizmet Verdiği Marka *</label>
              <input
                required
                value={vendorForm.brand}
                onChange={(e) => setVendorForm({ ...vendorForm, brand: e.target.value })}
                placeholder="Ör. Philips, Dyson, DeLonghi..."
              />
            </div>
            <div className="field">
              <label>Yetkili Kişi</label>
              <input
                value={vendorForm.contactName}
                onChange={(e) => setVendorForm({ ...vendorForm, contactName: e.target.value })}
                placeholder="Ör. Ahmet Usta"
              />
            </div>
            <div className="field">
              <label>Telefon</label>
              <input
                value={vendorForm.phone}
                onChange={(e) => setVendorForm({ ...vendorForm, phone: e.target.value })}
                placeholder="Ör. 0216 555 12 34"
              />
            </div>
            <div className="field">
              <label>Şehir / İlçe</label>
              <input
                value={vendorForm.city}
                onChange={(e) => setVendorForm({ ...vendorForm, city: e.target.value })}
                placeholder="Ör. İstanbul / Kadıköy"
              />
            </div>
            <div className="field">
              <label>Açık Adres</label>
              <input
                value={vendorForm.address}
                onChange={(e) => setVendorForm({ ...vendorForm, address: e.target.value })}
                placeholder="Adres bilgisi..."
              />
            </div>
            <div className="field">
              <label>Notlar</label>
              <input
                value={vendorForm.notes}
                onChange={(e) => setVendorForm({ ...vendorForm, notes: e.target.value })}
                placeholder="Çalışma saatleri, kargo kodu vb."
              />
            </div>
            <div className="modal-actions">
              <button type="button" onClick={() => setVendorModalOpen(false)}>İptal</button>
              <button className="primary" disabled={busy}>Kaydet</button>
            </div>
          </form>
        </div>
      )}

      {/* 5. Eski Bilet Güncelleme Modalı */}
      {editingTicket && (
        <div className="modal-backdrop" onClick={() => setEditingTicket(null)}>
          <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={handleUpdateTicket}>
            <h2>Servis Kaydı Güncelle — {editingTicket.unit.erpSerial.trim()}</h2>
            <p className="muted" style={{ marginTop: 0, fontSize: 13 }}>
              {editingTicket.unit.variant.product.name}
            </p>
            <div className="field">
              <label>Yeni Servis Durumu</label>
              <select value={ticketNextStatus} onChange={(e) => setTicketNextStatus(e.target.value)}>
                <option value="IN_PROGRESS">İşlemde</option>
                <option value="AWAITING_PART">Parça Bekliyor</option>
                <option value="EXTERNAL_WAIT">Yetkili Serviste Bekliyor</option>
                <option value="RESOLVED">Onarıldı → Tekrar QC'ye Gönder</option>
                <option value="SCRAP">Onarılamaz → Hurdaya Ayır</option>
              </select>
            </div>
            <div className="field">
              <label>Yetkili Servis Firması</label>
              <input value={ticketExternalVendor} onChange={(e) => setTicketExternalVendor(e.target.value)} />
            </div>
            <div className="field">
              <label>Yapılan İşlem / Çözüm Notu</label>
              <textarea rows={3} value={ticketResolutionNotes} onChange={(e) => setTicketResolutionNotes(e.target.value)} />
            </div>
            <div className="modal-actions">
              <button type="button" onClick={() => setEditingTicket(null)}>Vazgeç</button>
              <button className="primary" disabled={busy}>Kaydet</button>
            </div>
          </form>
        </div>
      )}

      {/* 6. Yazdırma Modalları */}
      {printDispatchData && (
        <ServiceDispatchPrintModal
          data={printDispatchData}
          onClose={() => setPrintDispatchData(null)}
        />
      )}

      {printLabels && <LabelPrintModal labels={printLabels} onClose={() => setPrintLabels(null)} />}
    </>
  );
}
