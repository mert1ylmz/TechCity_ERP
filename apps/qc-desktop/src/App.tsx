import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { api, AuthMe, checkApiHealth, getToken, setToken } from './api';
import { AppShell } from './components/AppShell';
import { DirectPrinterSettingsModal, LabelPrintModal, PrintableLabel } from './components/LabelPrintModal';
import { LoginView } from './components/LoginView';
import { MyPerformancePanel } from './components/MyPerformancePanel';
import { QcCardModal } from './components/QcCardModal';
import { ReassignVariantModal } from './components/ReassignVariantModal';
import { ShiftReminder } from './components/ShiftReminder';
import { InspectTab } from './components/tabs/InspectTab';
import { CustomerReturnsTab } from './components/tabs/CustomerReturnsTab';
import { InventoryTab } from './components/tabs/InventoryTab';
import { useUiFeedback } from './context/UiFeedbackContext';
import {
  useInvalidateQcWorkflow,
  useMyPerformance,
  useQcCheckpoints,
  useQcConsumables,
  useQcCustomerReturns,
  useQcMyRequests,
  useQcQueue,
  useQcReleases,
  useQcReturns,
  useQcTransfers,
  useWarehouseStaff,
} from './hooks/useQcQueries';
import { QueueUnit, TabKey } from './qcTypes';
import { getDirectPrinterConfig } from './utils/directPrint';

const DENSITY_KEY = 'qc_desktop_density';
const PERF_DAYS_KEY = 'qc_desktop_perf_days';

export function App() {
  const qc = useQueryClient();
  const { toast, confirm } = useUiFeedback();
  const invalidateWorkflow = useInvalidateQcWorkflow();

  const [me, setMe] = useState<AuthMe | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [tab, setTab] = useState<TabKey>('inspect');
  const [perfDays, setPerfDays] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem(PERF_DAYS_KEY));
      return [7, 30, 90].includes(v) ? v : 30;
    } catch {
      return 30;
    }
  });
  const [compactMode, setCompactMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem(DENSITY_KEY) === 'compact';
    } catch {
      return false;
    }
  });

  const [apiOnline, setApiOnline] = useState<boolean | null>(null);
  const [printerCfg, setPrinterCfg] = useState(() => getDirectPrinterConfig());
  const [activeUnit, setActiveUnit] = useState<QueueUnit | null>(null);
  const [inspectDirty, setInspectDirty] = useState(false);

  // Modals
  const [printLabels, setPrintLabels] = useState<PrintableLabel[] | null>(null);
  const [printerSettingsOpen, setPrinterSettingsOpen] = useState(false);
  const [selectedCardSerial, setSelectedCardSerial] = useState<string | null>(null);
  const [reassignOpen, setReassignOpen] = useState(false);

  // Scan field refs per tab for F2 / Ctrl+K focus shortcut
  const handoverScanRef = useRef<HTMLInputElement>(null);
  const customerReturnsFocusRef = useRef<HTMLInputElement>(null);
  const inspectScanRef = useRef<HTMLInputElement>(null);
  const releaseScanRef = useRef<HTMLInputElement>(null);
  const eodScanRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    document.documentElement.dataset.density = compactMode ? 'compact' : 'comfortable';
    try {
      localStorage.setItem(DENSITY_KEY, compactMode ? 'compact' : 'comfortable');
    } catch {
      // sessiz geç
    }
  }, [compactMode]);

  useEffect(() => {
    const syncPrinter = () => setPrinterCfg(getDirectPrinterConfig());
    window.addEventListener('techcity:printer-config-changed', syncPrinter);
    return () => window.removeEventListener('techcity:printer-config-changed', syncPrinter);
  }, []);

  useEffect(() => {
    const onExpired = () => {
      setMe(null);
      setActiveUnit(null);
      qc.clear();
      toast('Oturum süreniz doldu. Lütfen yeniden giriş yapın.', 'error');
    };
    window.addEventListener('techcity:auth-expired', onExpired);
    return () => window.removeEventListener('techcity:auth-expired', onExpired);
  }, [qc, toast]);

  useEffect(() => {
    const token = getToken();
    if (!token) {
      setAuthLoading(false);
      return;
    }
    api<AuthMe>('/auth/me')
      .then((user) => setMe(user))
      .catch(() => {
        setToken(null, null);
        setMe(null);
      })
      .finally(() => setAuthLoading(false));
  }, []);

  const enabled = Boolean(me);
  const transfersQ = useQcTransfers(enabled);
  const queueQ = useQcQueue(enabled);
  const releasesQ = useQcReleases(enabled);
  const returnsQ = useQcReturns(enabled);
  const whStaffQ = useWarehouseStaff(enabled);
  const perfQ = useMyPerformance(enabled, perfDays);
  const checkpointsQ = useQcCheckpoints(enabled);
  const requestsQ = useQcMyRequests(enabled);
  const consumablesQ = useQcConsumables(enabled);
  const customerReturnsQ = useQcCustomerReturns(enabled);

  useEffect(() => {
    if (!enabled) {
      setApiOnline(null);
      return;
    }
    let mounted = true;
    const probe = async () => {
      const health = await checkApiHealth();
      if (mounted) setApiOnline(health.ok);
    };
    void probe();
    const timer = window.setInterval(() => void probe(), 45_000);
    return () => {
      mounted = false;
      window.clearInterval(timer);
    };
  }, [enabled]);

  const perms = useMemo(() => new Set(me?.permissions ?? []), [me?.permissions]);
  const canHandover = perms.has('warehouse.handover') || perms.has('user.manage');
  const canWriteQc = perms.has('qc.write') || perms.has('user.manage');

  const transfers = transfersQ.data ?? [];
  const queue = queueQ.data ?? [];
  const releases = releasesQ.data ?? [];
  const returns = returnsQ.data ?? [];
  const whStaff = whStaffQ.data ?? [];
  const checkpoints = checkpointsQ.data ?? [];
  const requests = requestsQ.data ?? [];
  const consumables = consumablesQ.data ?? [];

  const myPendingTransfers = useMemo(
    () =>
      transfers.filter(
        (t) =>
          t.status === 'PENDING_ACCEPTANCE' &&
          !t.transferNo.startsWith('IADE-') &&
          (!t.handedOverTo?.id || t.handedOverTo.id === me?.id),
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

  const myEodHoldings = myInspectQueue;

  const focusActiveTabScanner = (targetTab: TabKey = tab) => {
    const refMap: Record<TabKey, React.RefObject<HTMLInputElement>> = {
      inspect: inspectScanRef,
      inventory: handoverScanRef,
      customerReturns: customerReturnsFocusRef,
    };
    setTimeout(() => {
      refMap[targetTab].current?.focus();
    }, 30);
  };

  const handleTabChange = async (next: TabKey) => {
    if (next === tab) return;
    if (tab === 'inspect' && inspectDirty && activeUnit) {
      const ok = await confirm({
        title: 'Devam Eden Muayene Var',
        message: `${activeUnit.erpSerial} cihazı için kaydedilmemiş muayene seçimleriniz bulunuyor. Sekme değiştirirseniz form açık kalacaktır; devam edilsin mi?`,
        confirmLabel: 'Sekmeye Geç',
      });
      if (!ok) return;
    }
    setTab(next);
    focusActiveTabScanner(next);
  };

  useEffect(() => {
    if (!me) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F2' || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k')) {
        e.preventDefault();
        focusActiveTabScanner(tab);
      } else if (e.altKey && !e.ctrlKey && !e.metaKey) {
        if (e.key === '1') void handleTabChange('inspect');
        else if (e.key === '2') void handleTabChange('inventory');
        else if (e.key === '3') void handleTabChange('customerReturns');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me, tab, inspectDirty, activeUnit]);

  const handleLogout = async () => {
    if (inspectDirty && activeUnit) {
      const ok = await confirm({
        title: 'Güvenli Çıkış',
        message: `${activeUnit.erpSerial} için kaydedilmemiş muayene verileriniz var. Yine de çıkış yapmak istiyor musunuz?`,
        confirmLabel: 'Çıkış Yap',
        danger: true,
      });
      if (!ok) return;
    }
    setToken(null, null);
    setMe(null);
    setActiveUnit(null);
    setInspectDirty(false);
    qc.clear();
  };

  const handleManualRefresh = async () => {
    await invalidateWorkflow('all');
    const health = await checkApiHealth();
    setApiOnline(health.ok);
    toast('Veriler güncellendi.', 'info');
  };

  if (authLoading) {
    return (
      <div className="login-page">
        <div className="login-card" style={{ textAlign: 'center' }}>
          <div className="brand-mark" style={{ margin: '0 auto 12px' }}>TC</div>
          <div style={{ fontWeight: 600 }}>Tech City Kalite Kontrol İstasyonu yükleniyor…</div>
        </div>
      </div>
    );
  }

  if (!me) {
    return (
      <LoginView
        onSuccess={(user) => {
          setMe(user);
          setApiOnline(true);
        }}
      />
    );
  }

  const refreshing =
    transfersQ.isFetching ||
    queueQ.isFetching ||
    releasesQ.isFetching ||
    returnsQ.isFetching ||
    requestsQ.isFetching ||
    customerReturnsQ.isFetching;

  const inventoryBadgeCount =
    myPendingTransfers.length + myInspectQueue.length + myReleaseQueue.length;

  return (
    <AppShell
      me={me}
      tab={tab}
      onTabChange={(next) => void handleTabChange(next)}
      counts={{
        inspect: myInspectQueue.length,
        inventory: inventoryBadgeCount,
        customerReturns: customerReturnsQ.data?.length ?? 0,
      }}
      compactMode={compactMode}
      onToggleCompact={() => setCompactMode((v) => !v)}
      apiOnline={apiOnline}
      printerReady={Boolean(printerCfg.enabled && printerCfg.printerName)}
      printerName={printerCfg.printerName}
      refreshing={refreshing}
      onRefresh={() => void handleManualRefresh()}
      onOpenPrinterSettings={() => setPrinterSettingsOpen(true)}
      onLogout={() => void handleLogout()}
    >
      <ShiftReminder today={perfQ.data?.today} onGoInventory={() => void handleTabChange('inventory')} />

      <MyPerformancePanel
        data={perfQ.data}
        isLoading={perfQ.isLoading}
        error={perfQ.error as Error | null}
        days={perfDays}
        onDaysChange={(d) => {
          setPerfDays(d);
          try {
            localStorage.setItem(PERF_DAYS_KEY, String(d));
          } catch {
            /* tercih kaydedilemezse varsayılan kullanılır */
          }
        }}
      />

      {tab === 'inspect' && (
        <InspectTab
          me={me}
          canWriteQc={canWriteQc}
          inspectQueue={myInspectQueue}
          checkpoints={checkpoints}
          activeUnit={activeUnit}
          onActiveUnitChange={setActiveUnit}
          onDirtyChange={setInspectDirty}
          scanInputRef={inspectScanRef}
          onWorkflowChanged={() => invalidateWorkflow('inspect')}
          onOpenCard={(serial) => setSelectedCardSerial(serial)}
          onOpenPrintPreview={(labels) => setPrintLabels(labels)}
          onOpenReassign={() => setReassignOpen(true)}
        />
      )}

      {tab === 'inventory' && (
        <InventoryTab
          myId={me.id}
          canHandover={canHandover}
          transfers={myPendingTransfers}
          holdings={myEodHoldings}
          releaseQueue={myReleaseQueue}
          releases={releases}
          returns={returns}
          whStaff={whStaff}
          requests={requests}
          consumables={consumables}
          handoverScanRef={handoverScanRef}
          releaseScanRef={releaseScanRef}
          eodScanRef={eodScanRef}
          onSelectUnitForInspect={(u) => {
            setActiveUnit(u);
            setTab('inspect');
          }}
          onOpenCard={(serial) => setSelectedCardSerial(serial)}
          onWorkflowChanged={(scope) => invalidateWorkflow(scope ?? 'all')}
        />
      )}

      {tab === 'customerReturns' && (
        <CustomerReturnsTab
          rows={customerReturnsQ.data ?? []}
          loading={customerReturnsQ.isLoading}
          error={customerReturnsQ.isError ? (customerReturnsQ.error as Error).message : null}
          searchRef={customerReturnsFocusRef}
          onOpenCard={(serial) => setSelectedCardSerial(serial)}
          onChanged={() => invalidateWorkflow('customer_returns')}
        />
      )}

      {printLabels && <LabelPrintModal labels={printLabels} onClose={() => setPrintLabels(null)} />}
      {printerSettingsOpen && <DirectPrinterSettingsModal onClose={() => setPrinterSettingsOpen(false)} />}
      {selectedCardSerial && (
        <QcCardModal identifier={selectedCardSerial} onClose={() => setSelectedCardSerial(null)} />
      )}
      {reassignOpen && activeUnit && (
        <ReassignVariantModal
          unit={activeUnit}
          onClose={() => setReassignOpen(false)}
          onUpdated={async (res) => {
            setActiveUnit(res.unit);
            setReassignOpen(false);
            toast(
              `${res.unit.erpSerial} seri numarasının ürün/barkod eşleşmesi güncellendi: ${res.unit.variant.product.name} (${res.labelPayload.barcodeCode})`,
              'success',
            );
            await invalidateWorkflow('inspect');
          }}
        />
      )}
    </AppShell>
  );
}
