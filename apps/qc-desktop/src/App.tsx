import React, { useEffect, useMemo, useState } from 'react';
import { api, AuthMe, getApiBaseUrl, getToken, setApiBaseUrl, setToken } from './api';

interface TransferRow {
  id: string;
  transferNo: string;
  status: string;
  handedOverAt?: string | null;
  acceptedAt?: string | null;
  handedOverToId?: string | null;
  handedOverBy?: { id?: string; fullName?: string; name?: string } | null;
  items: Array<{
    id: string;
    unitId: string;
    erpSerial: string;
    barcodeCode: string;
    productName: string;
  }>;
}

interface QueueUnit {
  id: string;
  erpSerial: string;
  barcodeCode: string | null;
  status: string;
  isPriorityQc?: boolean;
  qcGrade: string | null;
  qcNotes: string | null;
  qcStartedAt?: string | null;
  qcCompletedAt?: string | null;
  warrantyNumber?: string | null;
  qcStartedBy?: { id: string; name: string } | null;
  qcCompletedBy?: { id: string; name: string } | null;
  latestTransfer?: {
    id: string;
    transferNo: string;
    handedOverAt?: string | null;
    acceptedAt?: string | null;
    handedOverByName?: string | null;
    acceptedByName?: string | null;
  } | null;
  pendingRelease?: {
    id: string;
    releaseNo: string;
    releasedAt?: string | null;
    releasedByName?: string | null;
    receivedByName?: string | null;
  } | null;
  variant: {
    sku: string;
    product: { id: string; name: string };
    barcodes: Array<{ code: string }>;
  };
}

interface ReleaseRow {
  id: string;
  releaseNo: string;
  status: string;
  releasedAt: string;
  acceptedAt?: string | null;
  note?: string | null;
  releasedBy?: { id: string; name: string } | null;
  receivedBy?: { id: string; name: string } | null;
  itemCount: number;
}

interface ReturnRow {
  id: string;
  transferNo: string;
  status: string;
  note?: string | null;
  createdAt: string;
  acceptedAt?: string | null;
  fromName: string;
  toName: string;
  items: Array<{ unitId: string; erpSerial: string; productName: string }>;
}

interface StaffMember {
  id: string;
  fullName: string;
  roles: string[];
}

interface QcBenchmark {
  myAvgSeconds: number;
  myCompletedCount: number;
  teamAvgSeconds: number;
  teamCompletedCount: number;
}

type PartIssueStatus = 'SCRATCH' | 'DAMAGED' | 'MISSING';

interface SchemaPart {
  id: string;
  partCode: string;
  partName: string;
  coordX: number | string;
  coordY: number | string;
}

interface ProductSchemaData {
  id: string;
  productId: string;
  version: number;
  baseImageUrl: string;
  status: string;
  parts: SchemaPart[];
}

function resolveMediaUrl(url: string): string {
  if (!url) return '';
  if (url.startsWith('http://') || url.startsWith('https://') || url.startsWith('data:')) {
    return url;
  }
  const base = getApiBaseUrl().replace(/\/api$/, '');
  return `${base}${url.startsWith('/') ? '' : '/'}${url}`;
}

type TabKey = 'handover' | 'inspect' | 'release' | 'eod_return';

function formatDuration(sec: number): string {
  if (!sec || sec <= 0) return '—';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m} dk ${s} sn` : `${s} sn`;
}

function fmtDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('tr-TR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

const STATUS_TR: Record<string, string> = {
  PENDING_ACCEPTANCE: 'Teslim Onayı Bekliyor',
  ACCEPTED: 'Teslim Alındı',
  CANCELLED: 'İptal Edildi',
  QC_PENDING: 'Muayene Bekliyor',
  QC_IN_PROGRESS: 'Muayene Sürüyor',
  QC_DONE_AWAITING_RELEASE: 'Depoya Çıkış Bekliyor',
};

export function App() {
  const [me, setMe] = useState<AuthMe | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [apiUrl, setApiUrl] = useState(getApiBaseUrl());
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [tab, setTab] = useState<TabKey>('handover');

  const [transfers, setTransfers] = useState<TransferRow[]>([]);
  const [queue, setQueue] = useState<QueueUnit[]>([]);
  const [releases, setReleases] = useState<ReleaseRow[]>([]);
  const [returns, setReturns] = useState<ReturnRow[]>([]);
  const [whStaff, setWhStaff] = useState<StaffMember[]>([]);
  const [benchmark, setBenchmark] = useState<QcBenchmark | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Handover mandatory serial scan state
  const [handoverScans, setHandoverScans] = useState<Record<string, string[]>>({});
  const [handoverScanInputs, setHandoverScanInputs] = useState<Record<string, string>>({});

  // 3-step inspection state (ERP Aktif QC Muayenesi parity)
  const [scanInput, setScanInput] = useState('');
  const [activeUnit, setActiveUnit] = useState<QueueUnit | null>(null);
  const [openStep, setOpenStep] = useState<1 | 2 | 3>(1);
  const [boxCondition, setBoxCondition] = useState<'NONE' | 'MINT' | 'DAMAGED' | 'NO_BOX'>('NONE');
  const [partsCondition, setPartsCondition] = useState<'NONE' | 'COMPLETE' | 'DEFECTIVE'>('NONE');
  const [powerOn, setPowerOn] = useState<'NONE' | 'YES' | 'NO'>('NONE');
  const [mainFunction, setMainFunction] = useState<'NONE' | 'YES' | 'NO'>('NONE');
  const [grade, setGrade] = useState<'A' | 'B' | 'C' | 'D' | 'E' | 'E1'>('A');
  const [notes, setNotes] = useState('');
  const [warrantyNumber, setWarrantyNumber] = useState('');

  // Interactive BOM Part Schema state
  const [productSchema, setProductSchema] = useState<ProductSchemaData | null>(null);
  const [schemaLoading, setSchemaLoading] = useState(false);
  const [partStatusMap, setPartStatusMap] = useState<Record<string, PartIssueStatus>>({});
  const [showPins, setShowPins] = useState(true);

  // Warehouse Release state
  const [selectedReleaseIds, setSelectedReleaseIds] = useState<string[]>([]);
  const [releaseReceiverId, setReleaseReceiverId] = useState('');
  const [releaseNote, setReleaseNote] = useState('');

  // End-of-day Return state
  const [selectedEodIds, setSelectedEodIds] = useState<string[]>([]);
  const [eodReceiverId, setEodReceiverId] = useState('');
  const [eodNote, setEodNote] = useState('Gün sonu kalan ürün iadesi');

  const loadData = async () => {
    try {
      const [trRes, qRes, relRes, retRes, staffRes, bmRes] = await Promise.all([
        api<TransferRow[]>('/qc/transfers'),
        api<QueueUnit[]>('/qc/queue'),
        api<ReleaseRow[]>('/qc/releases').catch(() => [] as ReleaseRow[]),
        api<ReturnRow[]>('/qc/returns').catch(() => [] as ReturnRow[]),
        api<StaffMember[]>('/workflow/staff?permission=warehouse.handover').catch(() => [] as StaffMember[]),
        api<QcBenchmark>('/qc/my-benchmark').catch(() => null),
      ]);
      setTransfers(trRes);
      setQueue(qRes);
      setReleases(relRes);
      setReturns(retRes);
      setWhStaff(staffRes);
      if (staffRes.length > 0) {
        setReleaseReceiverId((prev) => prev || staffRes[0].id);
        setEodReceiverId((prev) => prev || staffRes[0].id);
      }
      if (bmRes) setBenchmark(bmRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Veriler yüklenemedi');
    }
  };

  useEffect(() => {
    const token = getToken();
    if (!token) {
      setAuthLoading(false);
      return;
    }
    api<AuthMe>('/auth/me')
      .then((user) => {
        setMe(user);
        return loadData();
      })
      .catch(() => {
        setToken(null, null);
        setMe(null);
      })
      .finally(() => setAuthLoading(false));
  }, []);

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      setApiBaseUrl(apiUrl.trim());
      const res = await api<{ accessToken: string; refreshToken?: string }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email: email.trim(), password }),
      });
      setToken(res.accessToken, res.refreshToken ?? null);
      const user = await api<AuthMe>('/auth/me');
      setMe(user);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Giriş başarısız');
    } finally {
      setBusy(false);
    }
  };

  const handleLogout = () => {
    setToken(null, null);
    setMe(null);
    setTransfers([]);
    setQueue([]);
    setReleases([]);
    setReturns([]);
    setActiveUnit(null);
  };

  const myPendingTransfers = useMemo(
    () =>
      transfers.filter(
        (t) =>
          t.status === 'PENDING_ACCEPTANCE' &&
          (!t.handedOverToId || t.handedOverToId === me?.id),
      ),
    [transfers, me?.id],
  );

  const myInspectQueue = useMemo(
    () =>
      queue.filter(
        (u) =>
          (u.status === 'QC_PENDING' || u.status === 'QC_IN_PROGRESS') &&
          (!u.qcStartedBy || u.qcStartedBy.id === me?.id),
      ),
    [queue, me?.id],
  );

  const myReleaseQueue = useMemo(
    () => queue.filter((u) => u.status === 'QC_DONE_AWAITING_RELEASE' && !u.pendingRelease),
    [queue],
  );

  const myEodHoldings = useMemo(
    () =>
      queue.filter(
        (u) =>
          (u.status === 'QC_PENDING' || u.status === 'QC_IN_PROGRESS') &&
          (!u.qcStartedBy || u.qcStartedBy.id === me?.id),
      ),
    [queue, me?.id],
  );

  const handleScanHandoverSerial = (tr: TransferRow) => {
    const raw = (handoverScanInputs[tr.id] ?? '').trim();
    if (!raw) return;
    setError(null);
    const matched = tr.items.find(
      (it) => it.erpSerial.trim().toLowerCase() === raw.toLowerCase(),
    );
    if (!matched) {
      setError(`${raw} seri numarası ${tr.transferNo} teslimatında bulunmuyor.`);
      return;
    }
    const existing = handoverScans[tr.id] ?? [];
    if (existing.includes(matched.erpSerial)) {
      setError(`${matched.erpSerial} zaten okutuldu.`);
      setHandoverScanInputs((prev) => ({ ...prev, [tr.id]: '' }));
      return;
    }
    setHandoverScans((prev) => ({
      ...prev,
      [tr.id]: [...existing, matched.erpSerial],
    }));
    setHandoverScanInputs((prev) => ({ ...prev, [tr.id]: '' }));
  };

  const handleAcceptTransfer = async (tr: TransferRow) => {
    const scanned = handoverScans[tr.id] ?? [];
    if (scanned.length < tr.items.length) {
      setError(`Teslim almak için tüm ERP serilerini okutmalısınız (${scanned.length}/${tr.items.length}).`);
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api(`/qc/transfers/${tr.id}/accept`, { method: 'POST', body: JSON.stringify({}) });
      setNotice(`${tr.transferNo} teslim alındı. Ürünler muayene kuyruğuna aktarıldı.`);
      setHandoverScans((prev) => {
        const next = { ...prev };
        delete next[tr.id];
        return next;
      });
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Teslim alma başarısız');
    } finally {
      setBusy(false);
    }
  };

  const handleScanForQc = async (serialRaw?: string) => {
    const code = (serialRaw ?? scanInput).trim();
    if (!code) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await api<QueueUnit | { unit: QueueUnit }>('/qc/scan', {
        method: 'POST',
        body: JSON.stringify({ erpSerial: code }),
      });
      const scannedUnit = 'unit' in res && res.unit ? res.unit : (res as QueueUnit);
      setActiveUnit(scannedUnit);
      setOpenStep(1);
      setBoxCondition('NONE');
      setPartsCondition('NONE');
      setPowerOn('NONE');
      setMainFunction('NONE');
      setGrade('A');
      setNotes(scannedUnit.qcNotes ?? '');
      setWarrantyNumber(scannedUnit.warrantyNumber ?? '');
      setScanInput('');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Seri okutma başarısız');
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteQc = async () => {
    if (!activeUnit) return;
    if (!notes.trim()) {
      setError('QC Yorumu zorunludur.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api(`/qc/units/${activeUnit.id}/complete`, {
        method: 'POST',
        body: JSON.stringify({
          grade,
          notes: notes.trim(),
          warrantyNumber: warrantyNumber.trim() || undefined,
        }),
      });
      setNotice(`${activeUnit.erpSerial} için Derece ${grade} kaydedildi.`);
      setActiveUnit(null);
      setOpenStep(1);
      setNotes('');
      setWarrantyNumber('');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Muayene tamamlanamadı');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateRelease = async () => {
    if (selectedReleaseIds.length === 0 || !releaseReceiverId) {
      setError('Teslim edilecek ürünleri ve teslim alan depocuyu seçmelisiniz.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api('/qc/releases', {
        method: 'POST',
        body: JSON.stringify({
          receivedById: releaseReceiverId,
          items: selectedReleaseIds.map((unitId) => ({ unitId })),
          note: releaseNote.trim() || undefined,
        }),
      });
      setNotice(`${selectedReleaseIds.length} ürün depocuya teslim edilmek üzere çıkış fişine eklendi.`);
      setSelectedReleaseIds([]);
      setReleaseNote('');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Depoya teslim fişi oluşturulamadı');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateEodReturn = async () => {
    if (selectedEodIds.length === 0 || !eodReceiverId) {
      setError('Gün sonu iadesi için ürün ve teslim alacak depocuyu seçmelisiniz.');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api('/qc/returns', {
        method: 'POST',
        body: JSON.stringify({
          toUserId: eodReceiverId,
          unitIds: selectedEodIds,
          note: eodNote.trim() || 'Gün sonu kalan ürün iadesi',
        }),
      });
      setNotice(`${selectedEodIds.length} adet kontrolden geçmemiş ürün için gün sonu depo iade fişi oluşturuldu.`);
      setSelectedEodIds([]);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Gün sonu iade fişi oluşturulamadı');
    } finally {
      setBusy(false);
    }
  };

  // Load interactive BOM part schema when activeUnit changes
  useEffect(() => {
    const prodId = activeUnit?.variant?.product?.id;
    setPartStatusMap({});
    if (!prodId) {
      setProductSchema(null);
      return;
    }
    let cancelled = false;
    setSchemaLoading(true);
    api<ProductSchemaData | null>(`/qc/schemas/product/${prodId}`)
      .then((schema) => {
        if (!cancelled) {
          setProductSchema(schema);
          if (schema) setPartsCondition('COMPLETE');
        }
      })
      .catch(() => {
        if (!cancelled) setProductSchema(null);
      })
      .finally(() => {
        if (!cancelled) setSchemaLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeUnit?.variant?.product?.id]);

  // Auto-sync partsCondition & recommended grade from 3-step answers & BOM part issues
  useEffect(() => {
    const statuses = Object.values(partStatusMap);
    const hasMissingOrDamaged = statuses.some((s) => s === 'MISSING' || s === 'DAMAGED');
    const hasScratch = statuses.some((s) => s === 'SCRATCH');

    if (statuses.length > 0) {
      setPartsCondition(hasMissingOrDamaged ? 'DEFECTIVE' : 'COMPLETE');
    } else if (productSchema) {
      setPartsCondition('COMPLETE');
    }

    if (powerOn === 'NO') {
      setGrade('E1');
    } else if (mainFunction === 'NO') {
      setGrade('E');
    } else if (hasMissingOrDamaged || partsCondition === 'DEFECTIVE') {
      setGrade('D');
    } else if (hasScratch || boxCondition === 'DAMAGED' || boxCondition === 'NO_BOX') {
      setGrade('C');
    } else if (boxCondition === 'MINT' && partsCondition === 'COMPLETE' && powerOn === 'YES' && mainFunction === 'YES') {
      setGrade('A');
    }
  }, [boxCondition, partsCondition, powerOn, mainFunction, partStatusMap, productSchema]);

  const togglePartIssue = (partId: string, status: PartIssueStatus) => {
    setPartStatusMap((prev) => {
      const next = { ...prev };
      if (next[partId] === status) {
        delete next[partId];
      } else {
        next[partId] = status;
      }
      return next;
    });
  };

  const wordCount = notes.trim() ? notes.trim().split(/\s+/).length : 0;

  if (authLoading) {
    return (
      <div className="login-shell">
        <div className="login-card" style={{ textAlign: 'center' }}>
          <strong>TechCity Kalite Kontrol İstasyonu yükleniyor...</strong>
        </div>
      </div>
    );
  }

  if (!me) {
    return (
      <div className="login-shell">
        <div className="login-card">
          <h2 style={{ margin: '0 0 6px', fontSize: 20 }}>TechCity Kalite Kontrol</h2>
          <p style={{ margin: '0 0 18px', color: '#64748b', fontSize: 13 }}>
            KK Personel Masaüstü İstasyonu — ERP hesabınızla giriş yapın.
          </p>
          {error && <div className="banner-err">{error}</div>}
          <form onSubmit={handleLogin} style={{ display: 'grid', gap: 14 }}>
            <div>
              <label>Sunucu API Adresi</label>
              <input value={apiUrl} onChange={(e) => setApiUrl(e.target.value)} required />
            </div>
            <div>
              <label>E-posta</label>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </div>
            <div>
              <label>Şifre</label>
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            </div>
            <button type="submit" className="btn primary" style={{ width: '100%', padding: '10px 14px' }} disabled={busy}>
              {busy ? 'Giriş yapılıyor...' : 'Giriş Yap'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  const sectionMeta: Record<TabKey, { title: string; subtitle: string }> = {
    handover: {
      title: '1. Depocudan Teslim Al',
      subtitle: 'Depo personelinin zimmetlediği ürünlerin tamamının ERP serisini okutarak teslim alın.',
    },
    inspect: {
      title: '2. 3 Adımlı Kalite Kontrol Muayenesi',
      subtitle: 'Kutu, parça ve fonksiyon kontrollerini tamamlayıp kalite derecesini atayın.',
    },
    release: {
      title: '3. Depocuya Teslim Et (Çıkış)',
      subtitle: 'Muayenesi tamamlanan ürünleri teslim alan depocuyu seçerek depoya iade/çıkış yapın.',
    },
    eod_return: {
      title: '4. Gün Sonu Kalan Ürün İadesi',
      subtitle: 'Gün sonunda kontrolü tamamlanmayan ve elinizde kalan cihazları depoya geri teslim edin.',
    },
  };

  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand-box">
          <div className="brand-title">TechCity Kalite Kontrol</div>
          <div className="brand-sub">Personel Masaüstü İstasyonu</div>
        </div>

        <nav className="nav-list">
          <button
            type="button"
            className={`nav-item ${tab === 'handover' ? 'active' : ''}`}
            onClick={() => setTab('handover')}
          >
            <span>1. Depocudan Teslim Al</span>
            <span className="nav-count">{myPendingTransfers.length}</span>
          </button>
          <button
            type="button"
            className={`nav-item ${tab === 'inspect' ? 'active' : ''}`}
            onClick={() => setTab('inspect')}
          >
            <span>2. 3 Adımlı Muayene</span>
            <span className="nav-count">{myInspectQueue.length}</span>
          </button>
          <button
            type="button"
            className={`nav-item ${tab === 'release' ? 'active' : ''}`}
            onClick={() => setTab('release')}
          >
            <span>3. Depocuya Teslim Et</span>
            <span className="nav-count">{myReleaseQueue.length}</span>
          </button>
          <button
            type="button"
            className={`nav-item ${tab === 'eod_return' ? 'active' : ''}`}
            onClick={() => setTab('eod_return')}
          >
            <span>4. Gün Sonu İade</span>
            <span className="nav-count">{myEodHoldings.length}</span>
          </button>
        </nav>

        <div className="sidebar-footer">
          <div className="user-card">
            <div className="user-name">{me.fullName}</div>
            <div className="user-role">{me.roles.join(', ')}</div>
          </div>
          <button type="button" className="btn ghost-dark" onClick={handleLogout}>
            Güvenli Çıkış
          </button>
        </div>
      </aside>

      <div className="main-area">
        <header className="topbar">
          <div>
            <div className="topbar-heading">{sectionMeta[tab].title}</div>
            <div className="topbar-sub">{sectionMeta[tab].subtitle}</div>
          </div>
          <button type="button" className="btn" onClick={loadData} disabled={busy}>
            Verileri Yenile
          </button>
        </header>

        <main className="workspace">
          {notice && <div className="banner-ok">{notice}</div>}
          {error && <div className="banner-err">{error}</div>}

          <div className="kpi-grid">
            <div className="kpi-card">
              <div className="kpi-label">Kendi Ortalaman</div>
              <div className="kpi-value">{benchmark ? formatDuration(benchmark.myAvgSeconds) : '—'}</div>
              <div className="kpi-meta">{benchmark ? `${benchmark.myCompletedCount} tamamlanan ürün` : 'Hesaplanıyor'}</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">KK Personel Ortalaması</div>
              <div className="kpi-value">{benchmark ? formatDuration(benchmark.teamAvgSeconds) : '—'}</div>
              <div className="kpi-meta">Genel ekip hızı</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Performans Durumu</div>
              <div
                className="kpi-value"
                style={{
                  fontSize: 16,
                  color:
                    benchmark && benchmark.myAvgSeconds > 0 && benchmark.teamAvgSeconds > 0
                      ? benchmark.myAvgSeconds <= benchmark.teamAvgSeconds
                        ? 'var(--ok)'
                        : 'var(--danger)'
                      : 'var(--muted)',
                }}
              >
                {benchmark && benchmark.myAvgSeconds > 0 && benchmark.teamAvgSeconds > 0
                  ? benchmark.myAvgSeconds <= benchmark.teamAvgSeconds
                    ? `Ortalamadan %${Math.round(((benchmark.teamAvgSeconds - benchmark.myAvgSeconds) / benchmark.teamAvgSeconds) * 100)} daha hızlı`
                    : `Ortalamadan %${Math.round(((benchmark.myAvgSeconds - benchmark.teamAvgSeconds) / benchmark.teamAvgSeconds) * 100)} daha yavaş`
                  : 'Veri bekleniyor'}
              </div>
              <div className="kpi-meta">Yalnızca kişisel karşılaştırma</div>
            </div>
            <div className="kpi-card">
              <div className="kpi-label">Elimdeki Aktif Cihaz</div>
              <div className="kpi-value">{myInspectQueue.length}</div>
              <div className="kpi-meta">{myReleaseQueue.length} adet depo çıkışı bekliyor</div>
            </div>
          </div>

          {tab === 'handover' && (
            <div className="card">
              <div className="card-header">
                <div>
                  <h3 className="card-title">Depocudan Gelen Bekleyen Teslimatlar</h3>
                  <p className="card-desc">Teslim alabilmek için fişteki tüm ERP seri numaralarını okutmanız gerekir.</p>
                </div>
              </div>
              {myPendingTransfers.length === 0 ? (
                <p style={{ color: 'var(--muted)', margin: 0 }}>Size atanmış bekleyen teslimat yok.</p>
              ) : (
                <div style={{ display: 'grid', gap: 14 }}>
                  {myPendingTransfers.map((tr) => {
                    const scannedList = handoverScans[tr.id] ?? [];
                    const allScanned = tr.items.length > 0 && scannedList.length >= tr.items.length;
                    const senderName = tr.handedOverBy?.fullName || tr.handedOverBy?.name || 'Depo';
                    return (
                      <div
                        key={tr.id}
                        style={{
                          border: '1px solid var(--border)',
                          borderRadius: 10,
                          padding: 16,
                          background: 'var(--surface-subtle)',
                        }}
                      >
                        <div className="card-header" style={{ marginBottom: 12 }}>
                          <div>
                            <strong style={{ fontSize: 14 }}>{tr.transferNo}</strong>
                            <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2 }}>
                              Depocu: <strong>{senderName}</strong> · Gönderim Saati: {fmtDateTime(tr.handedOverAt)}
                            </div>
                          </div>
                          <span className={`badge ${allScanned ? 'ok' : 'warn'}`}>
                            Okutulan: {scannedList.length} / {tr.items.length}
                          </span>
                        </div>

                        <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
                          <input
                            placeholder="Teslim almak için ERP seri numarasını okutun..."
                            value={handoverScanInputs[tr.id] ?? ''}
                            onChange={(e) =>
                              setHandoverScanInputs((prev) => ({ ...prev, [tr.id]: e.target.value }))
                            }
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') handleScanHandoverSerial(tr);
                            }}
                          />
                          <button type="button" className="btn" onClick={() => handleScanHandoverSerial(tr)}>
                            Seriyi Okut
                          </button>
                          <button
                            type="button"
                            className="btn primary"
                            disabled={busy || !allScanned}
                            onClick={() => handleAcceptTransfer(tr)}
                          >
                            Teslim Aldım ({scannedList.length}/{tr.items.length})
                          </button>
                        </div>

                        <div className="table-wrap">
                          <table>
                            <thead>
                              <tr>
                                <th>ERP Seri</th>
                                <th>Barkod</th>
                                <th>Ürün</th>
                                <th>Durum</th>
                              </tr>
                            </thead>
                            <tbody>
                              {tr.items.map((it) => {
                                const ok = scannedList.includes(it.erpSerial);
                                return (
                                  <tr key={it.id} style={ok ? { background: 'var(--ok-bg)' } : undefined}>
                                    <td><span className="code-pill">{it.erpSerial}</span></td>
                                    <td>{it.barcodeCode}</td>
                                    <td>{it.productName}</td>
                                    <td>
                                      <span className={`badge ${ok ? 'ok' : 'warn'}`}>
                                        {ok ? 'Okutuldu' : 'Okutma Bekliyor'}
                                      </span>
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {tab === 'inspect' && (
            <div>
              <div className="card">
                <div style={{ display: 'flex', gap: 8, marginBottom: activeUnit ? 16 : 0 }}>
                  <input
                    autoFocus
                    placeholder="Muayene başlatmak için 10 haneli ERP seri no okutun..."
                    value={scanInput}
                    onChange={(e) => setScanInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleScanForQc();
                    }}
                  />
                  <button type="button" className="btn primary" disabled={busy} onClick={() => handleScanForQc()}>
                    Teslim Al &amp; Başlat
                  </button>
                </div>

                {activeUnit && (
                  <div style={{ display: 'grid', gap: 14, borderTop: '1px solid var(--border)', paddingTop: 16 }}>
                    <div className="card-header" style={{ marginBottom: 0 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                        <strong style={{ fontSize: 16 }}>Aktif QC Muayenesi — {activeUnit.erpSerial}</strong>
                        {activeUnit.isPriorityQc && (
                          <span className="badge priority">SİPARİŞİ VAR — ÖNCELİKLİ KK</span>
                        )}
                      </div>
                      <button type="button" className="btn" onClick={() => setActiveUnit(null)}>
                        Kapat
                      </button>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 12 }}>
                      <div>
                        <div className="timeline-item-label">Ürün Adı</div>
                        <div className="timeline-item-value">{activeUnit.variant.product.name}</div>
                      </div>
                      <div>
                        <div className="timeline-item-label">SKU / Barkod</div>
                        <div className="timeline-item-value">
                          {activeUnit.barcodeCode ?? activeUnit.variant.barcodes[0]?.code ?? activeUnit.variant.sku}
                        </div>
                      </div>
                      <div>
                        <div className="timeline-item-label">Muayeneyi Yapan KK Personeli</div>
                        <div className="timeline-item-value">{me.fullName}</div>
                      </div>
                    </div>

                    {/* Teslim ve Zaman Zinciri */}
                    <div className="timeline-strip">
                      <div>
                        <div className="timeline-item-label">Teslim Alınan Depocu</div>
                        <div className="timeline-item-value">
                          {activeUnit.latestTransfer?.handedOverByName ?? 'Depo'}
                        </div>
                        <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                          {fmtDateTime(activeUnit.latestTransfer?.acceptedAt ?? activeUnit.latestTransfer?.handedOverAt)}
                        </div>
                      </div>
                      <div>
                        <div className="timeline-item-label">Muayene Başlangıç</div>
                        <div className="timeline-item-value">{fmtDateTime(activeUnit.qcStartedAt)}</div>
                      </div>
                      <div>
                        <div className="timeline-item-label">Muayene Bitiş</div>
                        <div className="timeline-item-value">
                          {activeUnit.qcCompletedAt ? fmtDateTime(activeUnit.qcCompletedAt) : 'Devam Ediyor'}
                        </div>
                      </div>
                      <div>
                        <div className="timeline-item-label">Depoya Teslim</div>
                        <div className="timeline-item-value">
                          {activeUnit.pendingRelease?.releasedAt
                            ? fmtDateTime(activeUnit.pendingRelease.releasedAt)
                            : 'Bekliyor'}
                        </div>
                      </div>
                    </div>

                    {/* 1. Kutu İncelemesi */}
                    <div className={`step-card ${openStep === 1 ? 'open' : ''}`}>
                      <div className="step-head" onClick={() => setOpenStep(1)}>
                        <strong>1. Kutu İncelemesi</strong>
                        <span className={`badge ${boxCondition === 'NONE' ? 'warn' : 'ok'}`}>
                          {boxCondition === 'NONE'
                            ? 'Bekliyor'
                            : boxCondition === 'MINT'
                              ? 'Sıfır Kutu'
                              : boxCondition === 'DAMAGED'
                                ? 'Hasarlı Kutu'
                                : 'Kutusuz'}
                        </span>
                      </div>
                      {openStep === 1 && (
                        <div className="step-body" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className={`btn ${boxCondition === 'MINT' ? 'primary' : ''}`}
                            onClick={() => {
                              setBoxCondition('MINT');
                              setOpenStep(2);
                            }}
                          >
                            Sıfır Kutu
                          </button>
                          <button
                            type="button"
                            className={`btn ${boxCondition === 'DAMAGED' ? 'primary' : ''}`}
                            onClick={() => {
                              setBoxCondition('DAMAGED');
                              setOpenStep(2);
                            }}
                          >
                            Hasarlı Kutu
                          </button>
                          <button
                            type="button"
                            className={`btn ${boxCondition === 'NO_BOX' ? 'primary' : ''}`}
                            onClick={() => {
                              setBoxCondition('NO_BOX');
                              setOpenStep(2);
                            }}
                          >
                            Kutusuz
                          </button>
                        </div>
                      )}
                    </div>

                    {/* 2. Ürün İçeriği & Parça İncelemesi */}
                    <div className={`step-card ${openStep === 2 ? 'open' : ''}`}>
                      <div className="step-head" onClick={() => setOpenStep(2)}>
                        <strong>2. Ürün İçeriği &amp; Parça İncelemesi</strong>
                        <span
                          className={`badge ${
                            Object.keys(partStatusMap).length > 0 || partsCondition === 'DEFECTIVE'
                              ? 'warn'
                              : partsCondition === 'NONE'
                                ? 'warn'
                                : 'ok'
                          }`}
                        >
                          {Object.keys(partStatusMap).length > 0
                            ? `${Object.keys(partStatusMap).length} Parçada Sorun İşaretli`
                            : partsCondition === 'NONE'
                              ? 'Bekliyor'
                              : partsCondition === 'COMPLETE'
                                ? 'Tüm Parçalar Tam / Sağlam'
                                : 'Eksik / Kırık Parça'}
                        </span>
                      </div>
                      {openStep === 2 && (
                        <div className="step-body" style={{ display: 'grid', gap: 12 }}>
                          {schemaLoading && (
                            <div style={{ color: 'var(--muted)', fontSize: 13 }}>Parça şeması yükleniyor...</div>
                          )}

                          {!schemaLoading && productSchema && (
                            <div style={{ display: 'grid', gap: 10 }}>
                              <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
                                Görsel üzerindeki parçalarda sorun varsa <strong>Çizik</strong>, <strong>Kırık</strong> veya{' '}
                                <strong>Yok</strong> olarak işaretleyin.
                              </div>
                              <div
                                style={{
                                  border: '1px solid var(--border)',
                                  borderRadius: 10,
                                  padding: 12,
                                  background: '#ffffff',
                                }}
                              >
                                <div
                                  style={{
                                    display: 'flex',
                                    justifyContent: 'space-between',
                                    alignItems: 'center',
                                    marginBottom: 10,
                                    gap: 8,
                                  }}
                                >
                                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                    <strong style={{ fontSize: 13 }}>
                                      İnteraktif Parça Şeması (v{productSchema.version})
                                    </strong>
                                    <span className="badge">{productSchema.status}</span>
                                  </div>
                                  <button
                                    type="button"
                                    className="btn"
                                    onClick={() => setShowPins((p) => !p)}
                                  >
                                    {showPins ? 'Pinleri Gizle' : 'Pinleri Göster'}
                                  </button>
                                </div>

                                <div style={{ position: 'relative', width: '100%', overflow: 'hidden', borderRadius: 8 }}>
                                  <img
                                    src={resolveMediaUrl(productSchema.baseImageUrl)}
                                    alt="Ürün Parça Şeması"
                                    style={{ width: '100%', display: 'block', userSelect: 'none' }}
                                  />
                                  {showPins &&
                                    productSchema.parts.map((part) => {
                                      const st = partStatusMap[part.id];
                                      return (
                                        <div
                                          key={part.id}
                                          title={part.partName}
                                          style={{
                                            position: 'absolute',
                                            left: `${Number(part.coordX)}%`,
                                            top: `${Number(part.coordY)}%`,
                                            transform: 'translate(-50%, -50%)',
                                            background: st ? '#fef2f2' : 'rgba(255, 255, 255, 0.96)',
                                            border: st ? '1.5px solid #dc2626' : '1px solid #cbd5e1',
                                            borderRadius: 6,
                                            padding: '3px 5px',
                                            boxShadow: '0 2px 6px rgba(15, 23, 42, 0.14)',
                                            textAlign: 'center',
                                            zIndex: 3,
                                          }}
                                        >
                                          <div style={{ fontSize: 10, fontWeight: 700, color: '#0f172a', marginBottom: 2 }}>
                                            #{part.partCode}
                                          </div>
                                          <div style={{ display: 'flex', gap: 2 }}>
                                            {(
                                              [
                                                ['SCRATCH', 'Çizik', '#d97706'],
                                                ['DAMAGED', 'Kırık', '#dc2626'],
                                                ['MISSING', 'Yok', '#991b1b'],
                                              ] as const
                                            ).map(([key, label, activeColor]) => {
                                              const isActive = st === key;
                                              return (
                                                <button
                                                  key={key}
                                                  type="button"
                                                  onClick={() => togglePartIssue(part.id, key)}
                                                  style={{
                                                    fontSize: 9.5,
                                                    fontWeight: 700,
                                                    padding: '2px 4px',
                                                    borderRadius: 4,
                                                    border: `1px solid ${isActive ? activeColor : '#cbd5e1'}`,
                                                    background: isActive ? activeColor : '#ffffff',
                                                    color: isActive ? '#ffffff' : '#334155',
                                                    cursor: 'pointer',
                                                  }}
                                                >
                                                  {label}
                                                </button>
                                              );
                                            })}
                                          </div>
                                        </div>
                                      );
                                    })}
                                </div>
                              </div>

                              {Object.keys(partStatusMap).length > 0 && (
                                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                                  {productSchema.parts
                                    .filter((p) => partStatusMap[p.id])
                                    .map((p) => {
                                      const st = partStatusMap[p.id];
                                      const tr = st === 'SCRATCH' ? 'Çizik' : st === 'DAMAGED' ? 'Kırık' : 'Yok';
                                      return (
                                        <span key={p.id} className="badge warn">
                                          #{p.partCode} {p.partName}: {tr}
                                        </span>
                                      );
                                    })}
                                </div>
                              )}
                            </div>
                          )}

                          {!schemaLoading && !productSchema && (
                            <div style={{ display: 'grid', gap: 10 }}>
                              <div style={{ fontSize: 12.5, color: 'var(--muted)' }}>
                                Bu ürün için tanımlı parça şeması bulunmuyor. Parça durumunu manuel seçin:
                              </div>
                              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                                <button
                                  type="button"
                                  className={`btn ${partsCondition === 'COMPLETE' ? 'primary' : ''}`}
                                  onClick={() => {
                                    setPartsCondition('COMPLETE');
                                    setOpenStep(3);
                                  }}
                                >
                                  Tüm Parçalar Tam / Sağlam
                                </button>
                                <button
                                  type="button"
                                  className={`btn ${partsCondition === 'DEFECTIVE' ? 'danger' : ''}`}
                                  onClick={() => {
                                    setPartsCondition('DEFECTIVE');
                                    setOpenStep(3);
                                  }}
                                >
                                  Eksik veya Kırık Parça Var
                                </button>
                              </div>
                            </div>
                          )}

                          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                            <button
                              type="button"
                              className="btn primary"
                              onClick={() => setOpenStep(3)}
                            >
                              2. Adımı Tamamla &amp; Fonksiyon Testine Geç
                            </button>
                          </div>
                        </div>
                      )}
                    </div>

                    {/* 3. Fonksiyon Testi & Kalite Derecesi */}
                    <div className={`step-card ${openStep === 3 ? 'open' : ''}`}>
                      <div className="step-head" onClick={() => setOpenStep(3)}>
                        <strong>3. Fonksiyon Testi &amp; Kalite Derecesi</strong>
                        <span className="badge ok">Önerilen Derece: {grade}</span>
                      </div>
                      {openStep === 3 && (
                        <div className="step-body" style={{ display: 'grid', gap: 10 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span>Ürün elektrik alıyor ve açılıyor mu?</span>
                            <div style={{ display: 'flex', gap: 6 }}>
                              <button
                                type="button"
                                className={`btn ${powerOn === 'YES' ? 'primary' : ''}`}
                                onClick={() => setPowerOn('YES')}
                              >
                                Evet
                              </button>
                              <button
                                type="button"
                                className={`btn ${powerOn === 'NO' ? 'danger' : ''}`}
                                onClick={() => setPowerOn('NO')}
                              >
                                Hayır (E1)
                              </button>
                            </div>
                          </div>

                          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                            <span>Ürün ana işlevini yerine getiriyor mu?</span>
                            <div style={{ display: 'flex', gap: 6 }}>
                              <button
                                type="button"
                                className={`btn ${mainFunction === 'YES' ? 'primary' : ''}`}
                                onClick={() => setMainFunction('YES')}
                              >
                                Evet
                              </button>
                              <button
                                type="button"
                                className={`btn ${mainFunction === 'NO' ? 'danger' : ''}`}
                                onClick={() => setMainFunction('NO')}
                              >
                                Hayır (E)
                              </button>
                            </div>
                          </div>

                          <div
                            style={{
                              padding: '9px 12px',
                              borderRadius: 8,
                              background: 'var(--ok-bg)',
                              border: '1px solid var(--ok-border)',
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              fontWeight: 700,
                              color: 'var(--ok)',
                            }}
                          >
                            <span>Hesaplanan Kalite Derecesi:</span>
                            <span>{grade}</span>
                          </div>
                        </div>
                      )}
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                      <div>
                        <label>Kalite Derecesi *</label>
                        <select
                          value={grade}
                          onChange={(e) => setGrade(e.target.value as 'A' | 'B' | 'C' | 'D' | 'E' | 'E1')}
                        >
                          <option value="A">A — Sıfır kutu, her şey sıfır</option>
                          <option value="B">B — Çok İyi</option>
                          <option value="C">C — Outlet / Kozmetik kusurlu</option>
                          <option value="D">D — Eksik parça / Yetkili onaylı</option>
                          <option value="E">E — Arızalı / Hurda</option>
                          <option value="E1">E1 — Elektrik almıyor</option>
                        </select>
                      </div>
                      <div>
                        <label>QC Yorumu * (En fazla 30 kelime — {wordCount}/30)</label>
                        <input
                          placeholder="Kozmetik, kutu, aksesuar veya arıza gözlemi..."
                          value={notes}
                          onChange={(e) => setNotes(e.target.value)}
                        />
                      </div>
                    </div>

                    <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 12, alignItems: 'end' }}>
                      <div>
                        <label>Garanti Numarası (Opsiyonel)</label>
                        <input
                          placeholder="Varsa garanti numarasını girin..."
                          value={warrantyNumber}
                          onChange={(e) => setWarrantyNumber(e.target.value)}
                        />
                      </div>
                      <button
                        type="button"
                        className="btn primary"
                        disabled={busy || wordCount > 30 || !notes.trim()}
                        onClick={handleCompleteQc}
                      >
                        QC Tamamla &amp; Derece {grade} Kaydet
                      </button>
                    </div>
                  </div>
                )}
              </div>

              <div className="card">
                <div className="card-header">
                  <div>
                    <h3 className="card-title">Muayene Kuyruğum ({myInspectQueue.length})</h3>
                    <p className="card-desc">Yalnızca size zimmetlenen cihazlar burada listelenir.</p>
                  </div>
                </div>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>ERP Seri</th>
                        <th>Ürün</th>
                        <th>Depocu &amp; Teslim Alım</th>
                        <th>Muayene Başlangıç</th>
                        <th>Durum</th>
                        <th>İşlem</th>
                      </tr>
                    </thead>
                    <tbody>
                      {myInspectQueue.map((u) => (
                        <tr key={u.id} style={u.isPriorityQc ? { background: 'var(--danger-bg)' } : undefined}>
                          <td>
                            <span className="code-pill">{u.erpSerial}</span>
                            {u.isPriorityQc && (
                              <div style={{ marginTop: 4 }}>
                                <span className="badge priority">SİPARİŞİ VAR — ÖNCELİKLİ KK</span>
                              </div>
                            )}
                          </td>
                          <td>{u.variant.product.name}</td>
                          <td>
                            <div><strong>{u.latestTransfer?.handedOverByName ?? 'Depo'}</strong></div>
                            <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                              {fmtDateTime(u.latestTransfer?.acceptedAt ?? u.latestTransfer?.handedOverAt)}
                            </div>
                          </td>
                          <td>{fmtDateTime(u.qcStartedAt)}</td>
                          <td><span className="badge">{STATUS_TR[u.status] ?? u.status}</span></td>
                          <td>
                            <button
                              type="button"
                              className="btn primary"
                              disabled={busy}
                              onClick={() => handleScanForQc(u.erpSerial)}
                            >
                              {u.status === 'QC_IN_PROGRESS' ? 'Devam Et' : 'Okut & Başla'}
                            </button>
                          </td>
                        </tr>
                      ))}
                      {myInspectQueue.length === 0 && (
                        <tr>
                          <td colSpan={6} style={{ textAlign: 'center', color: 'var(--muted)' }}>
                            Muayene bekleyen cihazınız bulunmuyor.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {tab === 'release' && (
            <div>
              <div className="card">
                <div className="card-header">
                  <div>
                    <h3 className="card-title">Depocuya Teslim Bekleyenler ({myReleaseQueue.length})</h3>
                    <p className="card-desc">Muayenesi biten ürünleri depocu seçerek depoya geri teslim edin.</p>
                  </div>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 12, alignItems: 'end', marginBottom: 14 }}>
                  <div>
                    <label>Teslim Alan Depocu *</label>
                    <select value={releaseReceiverId} onChange={(e) => setReleaseReceiverId(e.target.value)}>
                      <option value="">Depocu seçin...</option>
                      {whStaff.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.fullName} ({s.roles.join(', ')})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label>Çıkış Notu (Opsiyonel)</label>
                    <input
                      placeholder="Örn. Muayenesi tamamlanan ürünler"
                      value={releaseNote}
                      onChange={(e) => setReleaseNote(e.target.value)}
                    />
                  </div>
                  <button
                    type="button"
                    className="btn primary"
                    disabled={busy || selectedReleaseIds.length === 0 || !releaseReceiverId}
                    onClick={handleCreateRelease}
                  >
                    Seçilenleri Depoya Teslim Et ({selectedReleaseIds.length})
                  </button>
                </div>

                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Seç</th>
                        <th>ERP Seri</th>
                        <th>Ürün</th>
                        <th>Derece</th>
                        <th>Depocudan Alım</th>
                        <th>Başlangıç / Bitiş</th>
                      </tr>
                    </thead>
                    <tbody>
                      {myReleaseQueue.map((u) => {
                        const checked = selectedReleaseIds.includes(u.id);
                        return (
                          <tr key={u.id}>
                            <td>
                              <input
                                type="checkbox"
                                style={{ width: 'auto' }}
                                checked={checked}
                                onChange={() =>
                                  setSelectedReleaseIds((prev) =>
                                    checked ? prev.filter((id) => id !== u.id) : [...prev, u.id],
                                  )
                                }
                              />
                            </td>
                            <td><span className="code-pill">{u.erpSerial}</span></td>
                            <td>{u.variant.product.name}</td>
                            <td><span className="badge ok">{u.qcGrade ?? '—'}</span></td>
                            <td>
                              <div>{u.latestTransfer?.handedOverByName ?? 'Depo'}</div>
                              <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                                {fmtDateTime(u.latestTransfer?.acceptedAt ?? u.latestTransfer?.handedOverAt)}
                              </div>
                            </td>
                            <td style={{ fontSize: 11.5 }}>
                              <div>Baş: {fmtDateTime(u.qcStartedAt)}</div>
                              <div>Bit: {fmtDateTime(u.qcCompletedAt)}</div>
                            </td>
                          </tr>
                        );
                      })}
                      {myReleaseQueue.length === 0 && (
                        <tr>
                          <td colSpan={6} style={{ textAlign: 'center', color: 'var(--muted)' }}>
                            Depoya çıkış bekleyen tamamlanmış ürün yok.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="card">
                <div className="card-header">
                  <h3 className="card-title">Son Depo Çıkış Fişleri</h3>
                </div>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Çıkış Fişi No</th>
                        <th>Teslim Alan Depocu</th>
                        <th>Teslim Edilme</th>
                        <th>Depo Onayı</th>
                        <th>Adet</th>
                        <th>Durum</th>
                      </tr>
                    </thead>
                    <tbody>
                      {releases.slice(0, 15).map((r) => (
                        <tr key={r.id}>
                          <td><span className="code-pill">{r.releaseNo}</span></td>
                          <td>{r.receivedBy?.name ?? 'Depo'}</td>
                          <td>{fmtDateTime(r.releasedAt)}</td>
                          <td>{fmtDateTime(r.acceptedAt)}</td>
                          <td>{r.itemCount} adet</td>
                          <td><span className={`badge ${r.status === 'ACCEPTED' ? 'ok' : 'warn'}`}>{STATUS_TR[r.status] ?? r.status}</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {tab === 'eod_return' && (
            <div>
              <div className="card">
                <div className="card-header">
                  <div>
                    <h3 className="card-title">Gün Sonu Kalan Kontrol Ürünlerini Depoya İade Et</h3>
                    <p className="card-desc">
                      Gün sonunda muayenesi henüz tamamlanmayan ürünleri depocuya geri teslim ederek zimmetten düşürün.
                    </p>
                  </div>
                  <button
                    type="button"
                    className="btn"
                    onClick={() =>
                      setSelectedEodIds(
                        selectedEodIds.length === myEodHoldings.length ? [] : myEodHoldings.map((u) => u.id),
                      )
                    }
                  >
                    {selectedEodIds.length === myEodHoldings.length && myEodHoldings.length > 0
                      ? 'Seçimi Temizle'
                      : 'Tümünü Seç'}
                  </button>
                </div>

                <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr auto', gap: 12, alignItems: 'end', marginBottom: 14 }}>
                  <div>
                    <label>Teslim Alan Depocu *</label>
                    <select value={eodReceiverId} onChange={(e) => setEodReceiverId(e.target.value)}>
                      <option value="">Depocu seçin...</option>
                      {whStaff.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.fullName} ({s.roles.join(', ')})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label>Gün Sonu İade Notu</label>
                    <input value={eodNote} onChange={(e) => setEodNote(e.target.value)} />
                  </div>
                  <button
                    type="button"
                    className="btn primary"
                    disabled={busy || selectedEodIds.length === 0 || !eodReceiverId}
                    onClick={handleCreateEodReturn}
                  >
                    Gün Sonu Depoya İade Et ({selectedEodIds.length})
                  </button>
                </div>

                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Seç</th>
                        <th>ERP Seri</th>
                        <th>Ürün</th>
                        <th>Depocudan Alım</th>
                        <th>Başlangıç Saati</th>
                        <th>Durum</th>
                      </tr>
                    </thead>
                    <tbody>
                      {myEodHoldings.map((u) => {
                        const checked = selectedEodIds.includes(u.id);
                        return (
                          <tr key={u.id}>
                            <td>
                              <input
                                type="checkbox"
                                style={{ width: 'auto' }}
                                checked={checked}
                                onChange={() =>
                                  setSelectedEodIds((prev) =>
                                    checked ? prev.filter((id) => id !== u.id) : [...prev, u.id],
                                  )
                                }
                              />
                            </td>
                            <td><span className="code-pill">{u.erpSerial}</span></td>
                            <td>{u.variant.product.name}</td>
                            <td>
                              <div>{u.latestTransfer?.handedOverByName ?? 'Depo'}</div>
                              <div style={{ fontSize: 11, color: 'var(--muted)' }}>
                                {fmtDateTime(u.latestTransfer?.acceptedAt ?? u.latestTransfer?.handedOverAt)}
                              </div>
                            </td>
                            <td>{fmtDateTime(u.qcStartedAt)}</td>
                            <td><span className="badge">{STATUS_TR[u.status] ?? u.status}</span></td>
                          </tr>
                        );
                      })}
                      {myEodHoldings.length === 0 && (
                        <tr>
                          <td colSpan={6} style={{ textAlign: 'center', color: 'var(--muted)' }}>
                            Elinizde gün sonu iade bekleyen kontrol edilmemiş cihaz yok.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="card">
                <div className="card-header">
                  <h3 className="card-title">Gün Sonu İade Geçmişi</h3>
                </div>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th>İade Fişi No</th>
                        <th>Gönderen KK</th>
                        <th>Teslim Alan Depocu</th>
                        <th>Oluşturma</th>
                        <th>Depo Onayı</th>
                        <th>Adet</th>
                        <th>Durum</th>
                      </tr>
                    </thead>
                    <tbody>
                      {returns.slice(0, 15).map((ret) => (
                        <tr key={ret.id}>
                          <td><span className="code-pill">{ret.transferNo}</span></td>
                          <td>{ret.fromName}</td>
                          <td>{ret.toName}</td>
                          <td>{fmtDateTime(ret.createdAt)}</td>
                          <td>{fmtDateTime(ret.acceptedAt)}</td>
                          <td>{ret.items.length} adet</td>
                          <td><span className={`badge ${ret.status === 'ACCEPTED' ? 'ok' : 'warn'}`}>{STATUS_TR[ret.status] ?? ret.status}</span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
