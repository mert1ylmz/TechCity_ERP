import React, { useEffect, useMemo, useState } from 'react';
import { api, AuthMe, getApiBaseUrl, getToken, setApiBaseUrl, setToken } from './api';

interface TransferRow {
  id: string;
  transferNo: string;
  status: string;
  handedOverToId?: string | null;
  handedOverBy?: { fullName: string } | null;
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
  warrantyNumber?: string | null;
  qcStartedBy?: { id: string; name: string } | null;
  variant: {
    sku: string;
    product: { id: string; name: string };
    barcodes: Array<{ code: string }>;
  };
}

type TabKey = 'handover' | 'inspect' | 'release';

interface QcBenchmark {
  myAvgSeconds: number;
  myCompletedCount: number;
  teamAvgSeconds: number;
  teamCompletedCount: number;
}

function formatDuration(sec: number): string {
  if (!sec || sec <= 0) return '—';
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return m > 0 ? `${m} dk ${s} sn` : `${s} sn`;
}

export function App() {
  const [me, setMe] = useState<AuthMe | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [apiUrl, setApiUrl] = useState(getApiBaseUrl());
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [tab, setTab] = useState<TabKey>('handover');

  const [transfers, setTransfers] = useState<TransferRow[]>([]);
  const [queue, setQueue] = useState<QueueUnit[]>([]);
  const [benchmark, setBenchmark] = useState<QcBenchmark | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // 3-step inspection state (matching ERP Aktif QC Muayenesi)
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

  // Handover scan state: transferId -> scanned erpSerials
  const [handoverScans, setHandoverScans] = useState<Record<string, string[]>>({});
  const [handoverScanInputs, setHandoverScanInputs] = useState<Record<string, string>>({});

  // Release selection
  const [selectedReleaseIds, setSelectedReleaseIds] = useState<string[]>([]);

  const loadData = async () => {
    try {
      const [trRes, qRes, bmRes] = await Promise.all([
        api<TransferRow[]>('/qc/transfers'),
        api<QueueUnit[]>('/qc/queue'),
        api<QcBenchmark>('/qc/my-benchmark').catch(() => null),
      ]);
      setTransfers(trRes);
      setQueue(qRes);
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
        setToken(null);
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
    () => queue.filter((u) => u.status === 'QC_DONE_AWAITING_RELEASE'),
    [queue],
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
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api(`/qc/units/${activeUnit.id}/complete`, {
        method: 'POST',
        body: JSON.stringify({
          grade,
          notes: notes.trim() || undefined,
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
    if (selectedReleaseIds.length === 0) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await api('/qc/releases', {
        method: 'POST',
        body: JSON.stringify({ unitIds: selectedReleaseIds }),
      });
      setNotice(`${selectedReleaseIds.length} ürün depocuya teslim edilmek üzere çıkış fişine eklendi.`);
      setSelectedReleaseIds([]);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Depoya teslim fişi oluşturulamadı');
    } finally {
      setBusy(false);
    }
  };

  if (authLoading) {
    return <div className="container">Yükleniyor...</div>;
  }

  if (!me) {
    // Auto-calculate recommended grade from 3-step answers
  useEffect(() => {
    if (powerOn === 'NO') {
      setGrade('E1');
    } else if (mainFunction === 'NO') {
      setGrade('E');
    } else if (partsCondition === 'DEFECTIVE') {
      setGrade('D');
    } else if (boxCondition === 'DAMAGED' || boxCondition === 'NO_BOX') {
      setGrade('C');
    } else if (boxCondition === 'MINT' && partsCondition === 'COMPLETE' && powerOn === 'YES' && mainFunction === 'YES') {
      setGrade('A');
    }
  }, [boxCondition, partsCondition, powerOn, mainFunction]);

  const wordCount = notes.trim() ? notes.trim().split(/\s+/).length : 0;

  return (
      <div className="container" style={{ maxWidth: 440, marginTop: 60 }}>
        <div className="card">
          <h2 style={{ marginTop: 0 }}>TechCity Kalite Kontrol</h2>
          <p style={{ color: '#667085', fontSize: 13 }}>
            Personel masaüstü uygulamasına giriş yapın.
          </p>
          {error && <div className="banner-err">{error}</div>}
          <form onSubmit={handleLogin} style={{ display: 'grid', gap: 12 }}>
            <div>
              <label style={{ fontSize: 12, fontWeight: 600 }}>Sunucu API Adresi</label>
              <input value={apiUrl} onChange={(e) => setApiUrl(e.target.value)} required />
            </div>
            <div>
              <label style={{ fontSize: 12, fontWeight: 600 }}>E-posta</label>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
            </div>
            <div>
              <label style={{ fontSize: 12, fontWeight: 600 }}>Şifre</label>
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            </div>
            <button type="submit" className="btn primary" disabled={busy}>
              {busy ? 'Giriş yapılıyor...' : 'Giriş Yap'}
            </button>
          </form>
        </div>
      </div>
    );
  }

  // Auto-calculate recommended grade from 3-step answers
  useEffect(() => {
    if (powerOn === 'NO') {
      setGrade('E1');
    } else if (mainFunction === 'NO') {
      setGrade('E');
    } else if (partsCondition === 'DEFECTIVE') {
      setGrade('D');
    } else if (boxCondition === 'DAMAGED' || boxCondition === 'NO_BOX') {
      setGrade('C');
    } else if (boxCondition === 'MINT' && partsCondition === 'COMPLETE' && powerOn === 'YES' && mainFunction === 'YES') {
      setGrade('A');
    }
  }, [boxCondition, partsCondition, powerOn, mainFunction]);

  const wordCount = notes.trim() ? notes.trim().split(/\s+/).length : 0;

  return (
    <div>
      <div className="topbar">
        <div>
          <div className="topbar-title">TechCity Kalite Kontrol İstasyonu</div>
          <div className="topbar-sub">Personel: {me.fullName}</div>
        </div>
        <div style={{ display: 'flex', gap: 8 }}>
          <button type="button" className="btn" onClick={loadData} disabled={busy}>
            Yenile
          </button>
          <button type="button" className="btn" onClick={handleLogout}>
            Çıkış Yap
          </button>
        </div>
      </div>

      <div className="container">
        {notice && <div className="banner-ok">{notice}</div>}
        {error && <div className="banner-err">{error}</div>}

        {benchmark && (
          <div
            className="card"
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(3, minmax(0, 1fr))',
              gap: 12,
              padding: '12px 16px',
              marginBottom: 14,
            }}
          >
            <div>
              <div style={{ fontSize: 11.5, color: '#667085', fontWeight: 600 }}>Kendi Ortalaman</div>
              <div style={{ fontSize: 16, fontWeight: 700, color: '#101828', marginTop: 2 }}>
                {formatDuration(benchmark.myAvgSeconds)}{' '}
                <span style={{ fontSize: 12, fontWeight: 500, color: '#667085' }}>
                  ({benchmark.myCompletedCount} ürün)
                </span>
              </div>
            </div>
            <div>
              <div style={{ fontSize: 11.5, color: '#667085', fontWeight: 600 }}>KK Personel Ortalaması</div>
              <div style={{ fontSize: 16, fontWeight: 700, color: '#101828', marginTop: 2 }}>
                {formatDuration(benchmark.teamAvgSeconds)}
              </div>
            </div>
            <div>
              <div style={{ fontSize: 11.5, color: '#667085', fontWeight: 600 }}>Karşılaştırma</div>
              <div
                style={{
                  fontSize: 14,
                  fontWeight: 700,
                  marginTop: 4,
                  color:
                    benchmark.myAvgSeconds > 0 && benchmark.teamAvgSeconds > 0
                      ? benchmark.myAvgSeconds <= benchmark.teamAvgSeconds
                        ? '#067647'
                        : '#b42318'
                      : '#475467',
                }}
              >
                {benchmark.myAvgSeconds > 0 && benchmark.teamAvgSeconds > 0
                  ? benchmark.myAvgSeconds <= benchmark.teamAvgSeconds
                    ? `Ortalamadan %${Math.round(((benchmark.teamAvgSeconds - benchmark.myAvgSeconds) / benchmark.teamAvgSeconds) * 100)} daha hızlı`
                    : `Ortalamadan %${Math.round(((benchmark.myAvgSeconds - benchmark.teamAvgSeconds) / benchmark.teamAvgSeconds) * 100)} daha yavaş`
                  : 'Karşılaştırma için veri bekleniyor'}
              </div>
            </div>
          </div>
        )}

        <div className="tabs">
          <button
            type="button"
            className={`tab-btn ${tab === 'handover' ? 'active' : ''}`}
            onClick={() => setTab('handover')}
          >
            1. Depocudan Teslim Al ({myPendingTransfers.length})
          </button>
          <button
            type="button"
            className={`tab-btn ${tab === 'inspect' ? 'active' : ''}`}
            onClick={() => setTab('inspect')}
          >
            2. 3 Adımlı Muayene ({myInspectQueue.length})
          </button>
          <button
            type="button"
            className={`tab-btn ${tab === 'release' ? 'active' : ''}`}
            onClick={() => setTab('release')}
          >
            3. Depocuya Teslim Et ({myReleaseQueue.length})
          </button>
        </div>

        {tab === 'handover' && (
          <div className="card">
            <h3 style={{ marginTop: 0 }}>Depocudan Gelen Teslimatlar</h3>
            {myPendingTransfers.length === 0 ? (
              <p style={{ color: '#667085' }}>Size atanmış bekleyen teslimat yok.</p>
            ) : (
              <div style={{ display: 'grid', gap: 14 }}>
                {myPendingTransfers.map((tr) => {
                  const scannedList = handoverScans[tr.id] ?? [];
                  const allScanned = tr.items.length > 0 && scannedList.length >= tr.items.length;
                  // Auto-calculate recommended grade from 3-step answers
  useEffect(() => {
    if (powerOn === 'NO') {
      setGrade('E1');
    } else if (mainFunction === 'NO') {
      setGrade('E');
    } else if (partsCondition === 'DEFECTIVE') {
      setGrade('D');
    } else if (boxCondition === 'DAMAGED' || boxCondition === 'NO_BOX') {
      setGrade('C');
    } else if (boxCondition === 'MINT' && partsCondition === 'COMPLETE' && powerOn === 'YES' && mainFunction === 'YES') {
      setGrade('A');
    }
  }, [boxCondition, partsCondition, powerOn, mainFunction]);

  const wordCount = notes.trim() ? notes.trim().split(/\s+/).length : 0;

  return (
                    <div
                      key={tr.id}
                      style={{
                        border: '1px solid #eaecf0',
                        borderRadius: 10,
                        padding: 14,
                        background: '#fafafa',
                      }}
                    >
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          marginBottom: 10,
                          gap: 8,
                          flexWrap: 'wrap',
                        }}
                      >
                        <div>
                          <strong>{tr.transferNo}</strong> — Gönderen: {tr.handedOverBy?.fullName ?? 'Depo'}
                        </div>
                        <span className="badge">
                          Okutulan: {scannedList.length} / {tr.items.length}
                        </span>
                      </div>

                      <div style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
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
                        <button
                          type="button"
                          className="btn"
                          onClick={() => handleScanHandoverSerial(tr)}
                        >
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

                      <table>
                        <thead>
                          <tr>
                            <th>ERP Seri</th>
                            <th>Ürün</th>
                            <th>Durum</th>
                          </tr>
                        </thead>
                        <tbody>
                          {tr.items.map((it) => {
                            const ok = scannedList.includes(it.erpSerial);
                            // Auto-calculate recommended grade from 3-step answers
  useEffect(() => {
    if (powerOn === 'NO') {
      setGrade('E1');
    } else if (mainFunction === 'NO') {
      setGrade('E');
    } else if (partsCondition === 'DEFECTIVE') {
      setGrade('D');
    } else if (boxCondition === 'DAMAGED' || boxCondition === 'NO_BOX') {
      setGrade('C');
    } else if (boxCondition === 'MINT' && partsCondition === 'COMPLETE' && powerOn === 'YES' && mainFunction === 'YES') {
      setGrade('A');
    }
  }, [boxCondition, partsCondition, powerOn, mainFunction]);

  const wordCount = notes.trim() ? notes.trim().split(/\s+/).length : 0;

  return (
                              <tr key={it.id} style={ok ? { background: '#ecfdf3' } : undefined}>
                                <td><strong>{it.erpSerial}</strong></td>
                                <td>{it.productName}</td>
                                <td>
                                  <span className="badge">
                                    {ok ? 'Okutuldu' : 'Okutma Bekliyor'}
                                  </span>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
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
              <div style={{ display: 'flex', gap: 8, marginBottom: activeUnit ? 14 : 0 }}>
                <input
                  autoFocus
                  placeholder="ERP seri numarası okutun..."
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
                <div style={{ display: 'grid', gap: 14, borderTop: '1px solid #eaecf0', paddingTop: 14 }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                      <strong style={{ fontSize: 15 }}>Aktif QC Muayenesi — {activeUnit.erpSerial}</strong>
                      {activeUnit.isPriorityQc && (
                        <span className="badge priority">SİPARİŞİ VAR — ÖNCELİKLİ KK</span>
                      )}
                    </div>
                    <button type="button" className="btn" onClick={() => setActiveUnit(null)}>
                      Kapat
                    </button>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 12, fontSize: 13 }}>
                    <div>
                      <div style={{ fontSize: 11, color: '#667085' }}>Ürün Adı</div>
                      <strong>{activeUnit.variant.product.name}</strong>
                    </div>
                    <div>
                      <div style={{ fontSize: 11, color: '#667085' }}>SKU / Barkod</div>
                      <strong>{activeUnit.barcodeCode ?? activeUnit.variant.barcodes[0]?.code ?? activeUnit.variant.sku}</strong>
                    </div>
                    <div>
                      <div style={{ fontSize: 11, color: '#667085' }}>Muayeneyi Yapan KK Personeli</div>
                      <strong>{me.fullName}</strong>
                    </div>
                  </div>

                  {/* 1. Kutu İncelemesi */}
                  <div style={{ border: '1px solid #eaecf0', borderRadius: 10, padding: 12 }}>
                    <div
                      onClick={() => setOpenStep(1)}
                      style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' }}
                    >
                      <strong>1. Kutu İncelemesi</strong>
                      <span className="badge">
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
                      <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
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
                  <div style={{ border: '1px solid #eaecf0', borderRadius: 10, padding: 12 }}>
                    <div
                      onClick={() => setOpenStep(2)}
                      style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' }}
                    >
                      <strong>2. Ürün İçeriği &amp; Parça İncelemesi</strong>
                      <span className="badge">
                        {partsCondition === 'NONE'
                          ? 'Bekliyor'
                          : partsCondition === 'COMPLETE'
                            ? 'Tüm Parçalar Tam / Sağlam'
                            : 'Eksik / Kırık Parça'}
                      </span>
                    </div>
                    {openStep === 2 && (
                      <div style={{ display: 'flex', gap: 8, marginTop: 10, flexWrap: 'wrap' }}>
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
                    )}
                  </div>

                  {/* 3. Fonksiyon Testi & Kalite Derecesi */}
                  <div style={{ border: '1px solid #eaecf0', borderRadius: 10, padding: 12 }}>
                    <div
                      onClick={() => setOpenStep(3)}
                      style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', cursor: 'pointer' }}
                    >
                      <strong>3. Fonksiyon Testi &amp; Kalite Derecesi</strong>
                      <span className="badge">Önerilen Derece: {grade}</span>
                    </div>
                    {openStep === 3 && (
                      <div style={{ display: 'grid', gap: 10, marginTop: 10 }}>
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
                            padding: '8px 12px',
                            borderRadius: 8,
                            background: '#ecfdf3',
                            border: '1px solid #abefc6',
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            fontWeight: 700,
                            color: '#067647',
                          }}
                        >
                          <span>Hesaplanan Kalite Derecesi:</span>
                          <span>{grade}</span>
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Alt alan: Kalite Derecesi, QC Yorumu, Garanti Numarası */}
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
                    <div>
                      <label style={{ fontSize: 12, fontWeight: 600 }}>Kalite Derecesi *</label>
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
                      <label style={{ fontSize: 12, fontWeight: 600 }}>
                        QC Yorumu * (En fazla 30 kelime — {wordCount}/30)
                      </label>
                      <input
                        placeholder="Kozmetik, kutu, aksesuar veya arıza/servis gözlemi..."
                        value={notes}
                        onChange={(e) => setNotes(e.target.value)}
                      />
                    </div>
                  </div>

                  <div style={{ display: 'grid', gridTemplateColumns: '1fr auto', gap: 12, alignItems: 'end' }}>
                    <div>
                      <label style={{ fontSize: 12, fontWeight: 600 }}>Garanti Numarası (Opsiyonel)</label>
                      <input
                        placeholder="Varsa garanti numarasını girin..."
                        value={warrantyNumber}
                        onChange={(e) => setWarrantyNumber(e.target.value)}
                      />
                    </div>
                    <button
                      type="button"
                      className="btn primary"
                      disabled={busy || wordCount > 30}
                      onClick={handleCompleteQc}
                    >
                      QC Tamamla &amp; Derece {grade} Kaydet
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="card">
              <h3 style={{ marginTop: 0 }}>Muayene Kuyruğum</h3>
              <table>
                <thead>
                  <tr>
                    <th>ERP Seri</th>
                    <th>Ürün</th>
                    <th>Barkod</th>
                    <th>Durum</th>
                    <th>İşlem</th>
                  </tr>
                </thead>
                <tbody>
                  {myInspectQueue.map((u) => (
                    <tr key={u.id} style={u.isPriorityQc ? { background: '#fef2f2' } : undefined}>
                      <td>
                        <strong>{u.erpSerial}</strong>
                        {u.isPriorityQc && (
                          <div style={{ marginTop: 4 }}>
                            <span className="badge priority">SİPARİŞİ VAR — ÖNCELİKLİ KK</span>
                          </div>
                        )}
                      </td>
                      <td>{u.variant.product.name}</td>
                      <td>{u.barcodeCode ?? u.variant.barcodes[0]?.code ?? u.variant.sku}</td>
                      <td><span className="badge">{u.status}</span></td>
                      <td>
                        <button
                          type="button"
                          className="btn primary"
                          disabled={busy}
                          onClick={() => handleScanForQc(u.erpSerial)}
                        >
                          Okut / Başla
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {tab === 'release' && (
          <div className="card">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
              <h3 style={{ margin: 0 }}>Depocuya Teslim Bekleyenler</h3>
              <button
                type="button"
                className="btn primary"
                disabled={busy || selectedReleaseIds.length === 0}
                onClick={handleCreateRelease}
              >
                Seçilenleri Depocuya Teslim Et ({selectedReleaseIds.length})
              </button>
            </div>
            <table>
              <thead>
                <tr>
                  <th>Seç</th>
                  <th>ERP Seri</th>
                  <th>Ürün</th>
                  <th>Derece</th>
                </tr>
              </thead>
              <tbody>
                {myReleaseQueue.map((u) => {
                  const checked = selectedReleaseIds.includes(u.id);
                  // Auto-calculate recommended grade from 3-step answers
  useEffect(() => {
    if (powerOn === 'NO') {
      setGrade('E1');
    } else if (mainFunction === 'NO') {
      setGrade('E');
    } else if (partsCondition === 'DEFECTIVE') {
      setGrade('D');
    } else if (boxCondition === 'DAMAGED' || boxCondition === 'NO_BOX') {
      setGrade('C');
    } else if (boxCondition === 'MINT' && partsCondition === 'COMPLETE' && powerOn === 'YES' && mainFunction === 'YES') {
      setGrade('A');
    }
  }, [boxCondition, partsCondition, powerOn, mainFunction]);

  const wordCount = notes.trim() ? notes.trim().split(/\s+/).length : 0;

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
                      <td><strong>{u.erpSerial}</strong></td>
                      <td>{u.variant.product.name}</td>
                      <td><span className="badge">{u.qcGrade ?? '-'}</span></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
