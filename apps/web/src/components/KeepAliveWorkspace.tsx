import React, { Suspense } from 'react';
import { NavigationType, UNSAFE_LocationContext, UNSAFE_RouteContext } from 'react-router-dom';
import type { Me } from '../App';
import { resolveRoute, TabItemContext, useTabs } from '../context/TabContext';
import { TabErrorBoundary } from './TabErrorBoundary';

// Sayfaların React.lazy ile asenkron yüklenmesi (Code-Splitting)
const AdminPanel = React.lazy(() => import('../pages/AdminPanel').then((m) => ({ default: m.AdminPanel })));
const Brands = React.lazy(() => import('../pages/Brands').then((m) => ({ default: m.Brands })));
const CatalogImport = React.lazy(() => import('../pages/CatalogImport').then((m) => ({ default: m.CatalogImport })));
const EquivalenceGroups = React.lazy(() => import('../pages/EquivalenceGroups').then((m) => ({ default: m.EquivalenceGroups })));
const GoodsReceipt = React.lazy(() => import('../pages/GoodsReceipt').then((m) => ({ default: m.GoodsReceipt })));
const MyTasks = React.lazy(() => import('../pages/MyTasks').then((m) => ({ default: m.MyTasks })));
const OrderStatuses = React.lazy(() => import('../pages/OrderStatuses').then((m) => ({ default: m.OrderStatuses })));
const PreAccept = React.lazy(() => import('../pages/PreAccept').then((m) => ({ default: m.PreAccept })));
const ProductDetail = React.lazy(() => import('../pages/ProductDetail').then((m) => ({ default: m.ProductDetail })));
const QcStaffTracking = React.lazy(() => import('../pages/QcStaffTracking').then((m) => ({ default: m.QcStaffTracking })));
const ProductList = React.lazy(() => import('../pages/ProductList').then((m) => ({ default: m.ProductList })));
const PurchaseBatchDetail = React.lazy(() => import('../pages/PurchaseBatchDetail').then((m) => ({ default: m.PurchaseBatchDetail })));
const PurchaseBatches = React.lazy(() => import('../pages/PurchaseBatches').then((m) => ({ default: m.PurchaseBatches })));
const QualityControl = React.lazy(() => import('../pages/QualityControl').then((m) => ({ default: m.QualityControl })));
const ServiceTickets = React.lazy(() => import('../pages/ServiceTickets').then((m) => ({ default: m.ServiceTickets })));
const Units = React.lazy(() => import('../pages/Units').then((m) => ({ default: m.Units })));
const Warehouses = React.lazy(() => import('../pages/Warehouses').then((m) => ({ default: m.Warehouses })));
const PhysicalStore = React.lazy(() => import('../pages/PhysicalStore').then((m) => ({ default: m.PhysicalStore })));
const MarketplacePanel = React.lazy(() => import('../pages/MarketplacePanel').then((m) => ({ default: m.MarketplacePanel })));

interface KeepAliveWorkspaceProps {
  me: Me;
}

function renderComponentByPattern(pattern: string, isActive: boolean, me: Me) {
  switch (pattern) {
    case '/gorevlerim':
      return <MyTasks me={me} />;
    case '/urunler':
      return <ProductList me={me} />;
    case '/alternatif-kodlar':
      return <EquivalenceGroups me={me} />;
    case '/markalar':
      return <Brands me={me} />;
    case '/urunler/:id':
      return <ProductDetail me={me} />;
    case '/excel-aktarim':
      return <CatalogImport me={me} />;
    case '/siparis-durumlari':
      return <OrderStatuses me={me} />;
    case '/alim-partileri':
      return <PurchaseBatches me={me} />;
    case '/alim-partileri/:id':
      return <PurchaseBatchDetail me={me} />;
    case '/on-kabul':
    case '/on-kabul/:tripId':
      return <PreAccept me={me} isActiveTab={isActive} />;
    case '/mal-kabul':
    case '/mal-kabul/:tripId':
      return <GoodsReceipt isActiveTab={isActive} />;
    case '/cihazlar':
      return <Units me={me} />;
    case '/kalite-kontrol':
      return <QualityControl me={me} />;
    case '/kk-personel-takip':
      return <QcStaffTracking me={me} />;
    case '/teknik-servis':
      return <ServiceTickets />;
    case '/depolar':
      return <Warehouses me={me} />;
    case '/fiziksel-magaza':
      return <PhysicalStore me={me} />;
    case '/pazaryeri':
      return <MarketplacePanel me={me} />;
    case '/yonetim':
      return <AdminPanel me={me} />;
    default:
      return <MyTasks me={me} />;
  }
}

interface TabPanelItemProps {
  tab: { id: string; path: string; search?: string; title: string };
  isActive: boolean;
  me: Me;
  setTabTitle: (tabId: string, title: string) => void;
  setTabDirty: (tabId: string, dirty: boolean) => void;
}

const TabPanelItem = React.memo(
  function TabPanelItem({ tab, isActive, me, setTabTitle, setTabDirty }: TabPanelItemProps) {
    // Lazy mount: Sekme ilk kez aktif olana kadar gereksiz yükleme/render yapmaz
    const [hasBeenActive, setHasBeenActive] = React.useState(isActive);

    React.useEffect(() => {
      if (isActive && !hasBeenActive) {
        setHasBeenActive(true);
      }
    }, [isActive, hasBeenActive]);

    const resolved = resolveRoute(tab.path);
    const pattern = resolved?.route.pattern ?? '/gorevlerim';
    const params = resolved?.params ?? {};

    // Context değerlerinin memoize edilmesi: Diğer sekmeler değiştiğinde bu sekmenin alt ağacı re-render olmaz
    const locationValue = React.useMemo(
      () => ({
        location: {
          pathname: tab.path,
          search: tab.search || '',
          hash: '',
          state: null,
          key: tab.id,
        },
        navigationType: NavigationType.Push,
      }),
      [tab.path, tab.search, tab.id],
    );

    const routeValue = React.useMemo(
      () => ({
        outlet: null,
        matches: [
          {
            params,
            pathname: tab.path,
            pathnameBase: tab.path,
            route: { id: tab.id, path: pattern },
          },
        ],
        isDataRoute: false,
      }),
      // eslint-disable-next-line react-hooks/exhaustive-deps
      [JSON.stringify(params), tab.path, pattern, tab.id],
    );

    const tabItemValue = React.useMemo(
      () => ({
        tabId: tab.id,
        isActive,
        path: tab.path,
        setTitle: (title: string) => setTabTitle(tab.id, title),
        setDirty: (dirty: boolean) => setTabDirty(tab.id, dirty),
      }),
      [tab.id, isActive, tab.path, setTabTitle, setTabDirty],
    );

    if (!hasBeenActive) {
      return null;
    }

    const content = renderComponentByPattern(pattern, isActive, me);

    return (
      <div
        data-tab-id={tab.id}
        data-tab-path={tab.path}
        className={`tab-workspace-panel ${isActive ? 'active' : 'hidden'}`}
        style={{
          display: isActive ? 'block' : 'none',
          width: '100%',
          height: '100%',
        }}
      >
        <UNSAFE_LocationContext.Provider value={locationValue}>
          <UNSAFE_RouteContext.Provider value={routeValue}>
            <TabItemContext.Provider value={tabItemValue}>
              <TabErrorBoundary tabTitle={tab.title}>
                <Suspense fallback={<div className="loading" style={{ padding: 32 }}>Sayfa yükleniyor...</div>}>
                  {content}
                </Suspense>
              </TabErrorBoundary>
            </TabItemContext.Provider>
          </UNSAFE_RouteContext.Provider>
        </UNSAFE_LocationContext.Provider>
      </div>
    );
  },
  (prev, next) => {
    // Yalnızca bu sekmenin kendi aktiflik veya yol bilgisi değiştiğinde re-render edilir
    return (
      prev.isActive === next.isActive &&
      prev.tab.id === next.tab.id &&
      prev.tab.path === next.tab.path &&
      prev.tab.search === next.tab.search &&
      prev.tab.title === next.tab.title &&
      prev.me.id === next.me.id
    );
  },
);

export function KeepAliveWorkspace({ me }: KeepAliveWorkspaceProps) {
  const { tabs, activeTabId, setTabTitle, setTabDirty } = useTabs();

  return (
    <div className="keep-alive-workspace" style={{ position: 'relative', width: '100%', minHeight: 'calc(100vh - 100px)' }}>
      {tabs.map((tab) => (
        <TabPanelItem
          key={tab.id}
          tab={tab}
          isActive={tab.id === activeTabId}
          me={me}
          setTabTitle={setTabTitle}
          setTabDirty={setTabDirty}
        />
      ))}
    </div>
  );
}
