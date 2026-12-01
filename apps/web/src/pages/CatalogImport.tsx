import { FormEvent, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiForm, tokens } from '../api';
import type { Me } from '../App';
import { DescriptionEditor } from '../components/RichDescription';
import { PixaSourcePanel } from '../components/PixaSourcePanel';
import { SearchableCategoryPathInput } from '../components/SearchableCategorySelect';
import type { CategoryNode } from '../types';
import { BARCODE_TYPE_TR, detectSupplierChannelClient, normalizeBarcode, STATUS_TR, SUPPLIER_CHANNEL_TR } from '../types';
import { resolveClientProductFallback } from '../utils/turkishCatalogFallback';

type ImportMode = 'CATALOG_ONLY' | 'PURCHASE_ORDER';

interface InspectResult {
  fileName: string;
  headers: string[];
  totalRows: number;
  sampleRows: Record<string, string>[];
  suggestedMapping: {
    nameCol?: string;
    codeCol?: string;
    qtyCol?: string;
    costCol?: string;
    codeTypeCol?: string;
    skuCol?: string;
    sku2Col?: string;
    supplierCodeCol?: string;
    listPriceCol?: string;
    salePriceCol?: string;
    vatRateCol?: string;
    tagsCol?: string;
    brandCol?: string;
    categoryCol?: string;
    variantNameCol?: string;
    allBarcodesCol?: string;
    sourceChannelCol?: string;
    modelCol?: string;
    descriptionCol?: string;
    imageUrlCol?: string;
    imagesCol?: string;
    sourceUrlCol?: string;
    attributesCol?: string;
    statusCol?: string;
    serialPolicyCol?: string;
    altCodeCol?: string;
    altNameCol?: string;
  };
  isStandardFormat?: boolean;
  suggestedSupplierChannel?: string;
}

interface PreviewMatch {
  barcodeId: string;
  variantId: string;
  sku: string;
  productId: string;
  productName: string;
  productStatus: string;
  codeType: string;
  sourceChannel?: string | null;
  equivalenceGroupId?: string | null;
  altCode?: string | null;
}

interface PreviewRow {
  rowNumbers: number[];
  name: string;
  variantName?: string;
  rawName?: string;
  code: string;
  originalCode?: string;
  codeType: string;
  extraBarcodes?: { code: string; codeType: string }[];
  qty: number;
  sku?: string;
  sku2?: string;
  supplierCode?: string;
  sourceChannel?: string;
  costPrice?: number;
  listPrice?: number;
  salePrice?: number;
  vatRate?: number;
  tags?: string[];
  brandName?: string;
  isNewBrand?: boolean;
  isSellerPrefixedBrand?: boolean;
  suggestedBrand?: string;
  brandWarning?: string;
  categoryName?: string;
  categoryPath?: string[];
  description?: string;
  imageUrl?: string;
  images?: string[];
  sourceUrl?: string;
  model?: string;
  attributes?: Record<string, string>;
  enrichmentSource?: string;
  confidence?: string;
  isForeignSource?: boolean;
  steps?: string[];
  conflict?: {
    reason: string;
    eanTitle?: string;
    hbTitle?: string;
    hbBarcode?: string;
  };
  initialStatus?: 'DRAFT' | 'ACTIVE' | 'PASSIVE';
  serialPolicy?: 'REQUIRED' | 'OPTIONAL' | 'NONE';
  altCode?: string;
  altCanonicalName?: string;
  approved?: boolean;
  status: 'MATCHED' | 'NEW_DRAFT' | 'SHARED_CONFLICT' | 'INVALID';
  action: 'USE_EXISTING' | 'CREATE_DRAFT';
  targetVariantId?: string;
  matchReason?: 'BARCODE' | 'SELLER_CODE' | 'SUPPLIER_ANCHOR';
  autoAbsorbNewBarcode?: boolean;
  matches: PreviewMatch[];
  linkToEquivalenceGroupId?: string;
  linkToEquivalenceVariantId?: string;
  linkToEquivalenceRowNumber?: number;
  warnings: string[];
  error?: string;
}

interface PreviewResult {
  fileName: string;
  summary: {
    totalRows: number;
    matchedCount: number;
    newDraftCount: number;
    sharedConflictCount: number;
    errorCount: number;
    newBrandCount?: number;
    totalQty: number;
    effectiveChannel?: string;
  };
  rows: PreviewRow[];
}

interface CommitResult {
  importMode?: ImportMode;
  createdProductsCount: number;
  linkedExistingCount: number;
  enrichedExistingCount?: number;
  absorbedBarcodesCount?: number;
  linkedGroupsCount?: number;
  sharedBarcodeWarnings: { code: string; newProductName: string; sharedWith: string[] }[];
  createdProducts: { id: string; name: string; sku: string; code: string; codeType: string }[];
  batch?: { id: string; referenceNo: string; itemCount: number; totalExpectedQty: number };
}

type PipelineStageStatus = 'hit' | 'miss' | 'warn' | 'idle';

function buildLookupPipelineSummary(
  steps?: string[],
  enrichmentSource?: string,
): Array<{ key: string; label: string; status: PipelineStageStatus }> {
  const list = steps ?? [];
  const detect = (matchers: RegExp[], sourceHit?: boolean): PipelineStageStatus => {
    const matched = list.filter((s) => matchers.some((rx) => rx.test(s)));
    if (matched.some((s) => s.trim().startsWith('✓'))) return 'hit';
    if (matched.some((s) => s.trim().startsWith('⚠'))) return 'warn';
    if (matched.some((s) => s.trim().startsWith('–') || s.trim().startsWith('—'))) return 'miss';
    if (sourceHit) return 'hit';
    return 'idle';
  };

  return [
    {
      key: 'hb_ean',
      label: '1. HB Barkod',
      status: detect(
        [/\[HB Barkod\]/i, /\[Sadece HB · Barkod\]/i],
        Boolean(enrichmentSource?.includes('Hepsiburada') && !enrichmentSource?.includes('Satıcı')),
      ),
    },
    {
      key: 'hb_sku',
      label: '2. HB Stok Kodu',
      status: detect([/\[HB Satıcı Stok Kodu\]/i, /\[Sadece HB · Stok Kodu\]/i]),
    },
    {
      key: 'trendyol',
      label: '3. Trendyol API',
      status: detect([/\[Trendyol/i], Boolean(enrichmentSource?.includes('Trendyol'))),
    },
    {
      key: 'amazon',
      label: '4. Amazon',
      status: detect([/\[Amazon/i], Boolean(enrichmentSource?.includes('Amazon'))),
    },
    {
      key: 'icecat',
      label: '5a. Open Icecat',
      status: detect([/Open Icecat/i, /\[Icecat/i], Boolean(enrichmentSource?.includes('Icecat'))),
    },
    {
      key: 'serper_web',
      label: '5b. Serper / Web',
      status: detect(
        [/Serper\.dev/i, /DuckDuckGo/i, /\[İnternet Araması\]/i, /\[Sadece Web · (?:Serper|DuckDuckGo)/i, /^✓ \[Sadece Web\]:/i],
        Boolean(enrichmentSource?.includes('İnternet Web Araması')),
      ),
    },
    {
      key: 'global_ean',
      label: '5c. Global EAN',
      status: detect(
        [/Global Barkod DB/i, /İnternet & Global Barkod/i, /Harici global barkod/i],
        Boolean(enrichmentSource?.includes('Harici barkod')),
      ),
    },
    {
      key: 'pixa',
      label: '5.5. Pixa Deposu',
      status: detect([/\[Pixa/i, /\[Sadece Pixa/i], Boolean(enrichmentSource?.includes('Pixa'))),
    },
    {
      key: 'hb_name',
      label: '6. HB İsim',
      status: detect([/\[Pazaryeri İsim Eşleşmesi\]/i]),
    },
    {
      key: 'intel',
      label: '7. Katalog Zekası',
      status: detect(
        [/\[Türkçe Katalog Zekası\]/i, /\[Katalog Zekası\]/i],
        Boolean(enrichmentSource?.includes('Katalog Zekası')),
      ),
    },
  ];
}

export function CatalogImport({ me: propMe }: { me?: Me }) {
  const qc = useQueryClient();
  const meQ = useQuery<Me>({
    queryKey: ['me'],
    queryFn: () => api<Me>('/auth/me'),
    enabled: !propMe,
  });
  const catsQ = useQuery<CategoryNode[]>({
    queryKey: ['cats'],
    queryFn: () => api<CategoryNode[]>('/catalog/categories'),
  });
  const currentMe = propMe ?? meQ.data;
  const canPurchaseOrder = Boolean(
    currentMe?.permissions?.includes('finance.view_cost') || currentMe?.permissions?.includes('user.manage'),
  );
  const isAdmin = Boolean(currentMe?.permissions?.includes('user.manage'));

  const [importMode, setImportMode] = useState<ImportMode>('CATALOG_ONLY');
  const [detailedMappingTab, setDetailedMappingTab] = useState(false);
  const [showPixaSource, setShowPixaSource] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [inspect, setInspect] = useState<InspectResult | null>(null);
  const [mapping, setMapping] = useState({
    nameCol: '',
    codeCol: '',
    qtyCol: '',
    costCol: '',
    codeTypeCol: '',
    skuCol: '',
    sku2Col: '',
    supplierCodeCol: '',
    listPriceCol: '',
    salePriceCol: '',
    vatRateCol: '',
    tagsCol: '',
    brandCol: '',
    categoryCol: '',
    variantNameCol: '',
    allBarcodesCol: '',
    sourceChannelCol: '',
    modelCol: '',
    descriptionCol: '',
    imageUrlCol: '',
    imagesCol: '',
    sourceUrlCol: '',
    attributesCol: '',
    statusCol: '',
    serialPolicyCol: '',
    altCodeCol: '',
    altNameCol: '',
  });
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [rows, setRows] = useState<PreviewRow[]>([]);
  const [previewStatusFilter, setPreviewStatusFilter] = useState<
    'ALL' | 'MATCHED' | 'NEW_DRAFT' | 'SHARED_CONFLICT' | 'INVALID' | 'NEW_BRAND'
  >('ALL');
  const [batchOpts, setBatchOpts] = useState({
    createBatch: false,
    referenceNo: '',
    supplierName: '',
    supplierChannel: 'OTHER',
    waybillNo: '',
    waybillMissing: false,
    defaultSerialPolicy: 'REQUIRED',
    defaultNewStatus: 'ACTIVE' as 'DRAFT' | 'ACTIVE',
  });
  const [result, setResult] = useState<CommitResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [enrichBusy, setEnrichBusy] = useState(false);
  const [enrichMode, setEnrichMode] = useState<'remaining' | 'fallback' | 'all' | 'trendyol_only' | 'amazon_only' | 'hb_only' | 'web_only'>('remaining');
  const [trendyolSummary, setTrendyolSummary] = useState<{
    total: number;
    found: number;
    notFound: number;
    notConfigured?: boolean;
  } | null>(null);
  const [hbLoading, setHbLoading] = useState(false);
  const [hbMsg, setHbMsg] = useState('');
  const [toolsOpen, setToolsOpen] = useState(false);
  const [previewToolsOpen, setPreviewToolsOpen] = useState(false);

  const handleSyncHbCategories = async () => {
    try {
      setHbLoading(true);
      setHbMsg('');
      const res = await api<{ message: string }>('/catalog/categories/sync-hb', { method: 'POST' });
      setHbMsg(res.message);
      qc.invalidateQueries({ queryKey: ['cats'] });
    } catch (e) {
      setHbMsg(`Hata: ${(e as Error).message}`);
    } finally {
      setHbLoading(false);
    }
  };

  const handleAssignHbCategories = async () => {
    try {
      setHbLoading(true);
      setHbMsg('');
      const res = await api<{ message: string }>('/catalog/categories/assign-to-products', {
        method: 'POST',
        body: JSON.stringify({ force: false }),
      });
      setHbMsg(res.message);
      qc.invalidateQueries({ queryKey: ['products'] });
    } catch (e) {
      setHbMsg(`Hata: ${(e as Error).message}`);
    } finally {
      setHbLoading(false);
    }
  };
  const [enrichProgress, setEnrichProgress] = useState<{
    done: number;
    total: number;
    currentBatch: number;
    totalBatches: number;
    failedChunks: number;
  } | null>(null);
  const enrichPauseRef = useRef(false);
  const [urlModal, setUrlModal] = useState<{ idx: number; url: string } | null>(null);
  const [sortBy, setSortBy] = useState<
    'NOT_FOUND_FIRST' | 'DEFAULT' | 'NEW_DRAFT_FIRST' | 'MATCHED_FIRST' | 'NAME_ASC' | 'NAME_DESC' | 'QTY_DESC' | 'QTY_ASC' | 'CODE_ASC'
  >('NOT_FOUND_FIRST');
  const [exportingXlsx, setExportingXlsx] = useState(false);
  const [editRowModal, setEditRowModal] = useState<{
    idx: number;
    row: PreviewRow;
    attrKey: string;
    attrVal: string;
  } | null>(null);
  const [manualMergeModal, setManualMergeModal] = useState<{
    idx: number;
    row: PreviewRow;
    tab: 'BATCH' | 'CATALOG';
    batchQuery: string;
    catalogQuery: string;
  } | null>(null);
  const [catalogSearchResults, setCatalogSearchResults] = useState<
    {
      productId: string;
      productName: string;
      brandName: string;
      variantId: string;
      sku: string;
      barcode: string;
      equivalenceGroupId: string | null;
      altCode: string | null;
    }[]
  >([]);
  const [catalogSearchBusy, setCatalogSearchBusy] = useState(false);
  const [hoveredInfoIdx, setHoveredInfoIdx] = useState<number | null>(null);
  const [error, setError] = useState('');

  const brandsQ = useQuery({
    queryKey: ['catalog-brands-list'],
    queryFn: () => api<{ id: string; name: string }[]>('/catalog/brands'),
    staleTime: 60_000,
  });

  const normalizeBrandKeyClient = (s: string) =>
    s.trim().replace(/\s+/g, ' ').replace(/[İIı]/g, 'i').toLocaleLowerCase('tr-TR');

  const canonicalizeBrandClient = (s: string) =>
    s.trim().replace(/\s+/g, ' ').replace(/[iİ]/g, 'I').toLocaleUpperCase('tr-TR');

  const knownBrandMap = (() => {
    const m = new Map<string, string>();
    for (const b of brandsQ.data ?? []) {
      const k = normalizeBrandKeyClient(b.name);
      if (k && !['tanimsiz', 'genel', 'diger', 'diğer'].includes(k)) {
        m.set(k, canonicalizeBrandClient(b.name));
      }
    }
    return m;
  })();

  const resolveBrandNotice = (r: PreviewRow): { isNewBrand: boolean; suggestedBrand?: string; label: string } => {
    const raw = (r.brandName ?? '').trim();
    const rawNorm = normalizeBrandKeyClient(raw);
    const isPlaceholder = !raw || ['tanimsiz', 'genel', 'diger', 'diğer'].includes(rawNorm);

    if (knownBrandMap.size > 0 && raw && !isPlaceholder) {
      if (knownBrandMap.has(rawNorm)) {
        return { isNewBrand: false, label: knownBrandMap.get(rawNorm)! };
      }
      const tokens = raw.split(/[\s,/|+-]+/).map((t) => t.trim()).filter(Boolean);
      const embedded =
        tokens.length >= 2
          ? tokens.map((t) => knownBrandMap.get(normalizeBrandKeyClient(t))).find(Boolean)
          : undefined;
      const titleHit = (r.name || '')
        .split(/[\s,/|()[\]+-]+/)
        .map((t) => knownBrandMap.get(normalizeBrandKeyClient(t)))
        .find(Boolean);
      return {
        isNewBrand: true,
        suggestedBrand: r.suggestedBrand ?? embedded ?? titleHit,
        label: canonicalizeBrandClient(raw),
      };
    }

    return {
      isNewBrand: Boolean(r.isNewBrand),
      suggestedBrand: r.suggestedBrand,
      label: raw ? canonicalizeBrandClient(raw) : raw,
    };
  };

  const searchCatalogForMerge = async (qText: string) => {
    if (qText.trim().length < 2) {
      setCatalogSearchResults([]);
      return;
    }
    setCatalogSearchBusy(true);
    try {
      const res = await api<{
        items: {
          id: string;
          name: string;
          brand?: { name: string };
          variants: {
            id: string;
            sku: string;
            barcodes?: { code: string }[];
            equivalenceGroup?: { id: string; altCode: string } | null;
          }[];
        }[];
      }>(`/catalog/products?search=${encodeURIComponent(qText.trim())}`);
      const flat = res.items.flatMap((p) =>
        p.variants.map((v) => ({
          productId: p.id,
          productName: p.name,
          brandName: p.brand?.name ?? '',
          variantId: v.id,
          sku: v.sku,
          barcode: v.barcodes?.[0]?.code ?? '',
          equivalenceGroupId: v.equivalenceGroup?.id ?? null,
          altCode: v.equivalenceGroup?.altCode ?? null,
        })),
      );
      setCatalogSearchResults(flat.slice(0, 20));
    } catch {
      setCatalogSearchResults([]);
    } finally {
      setCatalogSearchBusy(false);
    }
  };

  const switchMode = (nextMode: ImportMode) => {
    setImportMode(nextMode);
    setInspect(null);
    setPreview(null);
    setResult(null);
    setError('');
    setBatchOpts((prev) => ({
      ...prev,
      createBatch: nextMode === 'PURCHASE_ORDER',
      defaultNewStatus: nextMode === 'CATALOG_ONLY' ? 'ACTIVE' : 'DRAFT',
    }));
  };

  const downloadStandardTemplate = async () => {
    setError('');
    try {
      let token = tokens.access || '';
      const type = importMode === 'PURCHASE_ORDER' ? 'purchase' : 'catalog';
      let resp = await fetch(`/api/catalog/import/template?type=${type}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (resp.status === 401 && tokens.refresh) {
        const r = await fetch('/api/auth/refresh', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refreshToken: tokens.refresh }),
        });
        if (r.ok) {
          const d = await r.json();
          tokens.set(d.accessToken, d.refreshToken);
          token = d.accessToken;
          resp = await fetch(`/api/catalog/import/template?type=${type}`, {
            headers: { Authorization: `Bearer ${token}` },
          });
        }
      }
      if (!resp.ok) throw new Error(`Şablon indirilemedi (HTTP ${resp.status})`);
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download =
        type === 'purchase'
          ? 'TechCity_Satin_Alma_Siparisi_Sablonu.xlsx'
          : 'TechCity_Katalog_Urun_Karti_Sablonu.xlsx';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const runPreview = async (
    targetFile: File,
    colMap: typeof mapping,
    supplierMeta?: { supplierName?: string; supplierChannel?: string; mode?: ImportMode },
  ) => {
    const mode = supplierMeta?.mode ?? importMode;
    const fd = new FormData();
    fd.append('file', targetFile);
    fd.append('mode', mode);
    fd.append(
      'mapping',
      JSON.stringify({
        nameCol: colMap.nameCol,
        codeCol: colMap.codeCol || undefined,
        qtyCol: colMap.qtyCol || undefined,
        costCol: colMap.costCol || undefined,
        codeTypeCol: colMap.codeTypeCol || undefined,
        skuCol: colMap.skuCol || undefined,
        sku2Col: colMap.sku2Col || undefined,
        supplierCodeCol: colMap.supplierCodeCol || undefined,
        listPriceCol: colMap.listPriceCol || undefined,
        salePriceCol: colMap.salePriceCol || undefined,
        vatRateCol: colMap.vatRateCol || undefined,
        tagsCol: colMap.tagsCol || undefined,
        brandCol: colMap.brandCol || undefined,
        categoryCol: colMap.categoryCol || undefined,
        variantNameCol: colMap.variantNameCol || undefined,
        allBarcodesCol: colMap.allBarcodesCol || undefined,
        sourceChannelCol: colMap.sourceChannelCol || undefined,
        modelCol: colMap.modelCol || undefined,
        descriptionCol: colMap.descriptionCol || undefined,
        imageUrlCol: colMap.imageUrlCol || undefined,
        imagesCol: colMap.imagesCol || undefined,
        sourceUrlCol: colMap.sourceUrlCol || undefined,
        attributesCol: colMap.attributesCol || undefined,
        statusCol: colMap.statusCol || undefined,
        serialPolicyCol: colMap.serialPolicyCol || undefined,
        altCodeCol: colMap.altCodeCol || undefined,
        altNameCol: colMap.altNameCol || undefined,
      }),
    );
    const sName = (supplierMeta?.supplierName ?? batchOpts.supplierName).trim();
    const sChannel = supplierMeta?.supplierChannel ?? batchOpts.supplierChannel;
    if (sName) fd.append('supplierName', sName);
    if (sChannel) fd.append('supplierChannel', sChannel);

    const res = await apiForm<PreviewResult>('/catalog/import/preview', fd);
    setPreview(res);
    setPreviewStatusFilter('ALL');
    setRows(
      res.rows.map((r) => {
        const hasExcelCatalogMeta = r.enrichmentSource === 'Excel Tam Katalog';
        const fallback = hasExcelCatalogMeta
          ? null
          : resolveClientProductFallback({
              code: r.code || r.sku || r.supplierCode,
              rawName: r.name,
              brand: r.brandName,
              category: r.categoryName,
            });
        const hasValidCost = r.costPrice !== undefined && r.costPrice !== null && r.costPrice >= 0;
        const autoApprove =
          r.status !== 'INVALID' &&
          (mode === 'PURCHASE_ORDER' ? hasValidCost : r.status !== 'SHARED_CONFLICT');
        return {
          ...r,
          rawName: r.name,
          name: fallback?.name && (r.name.length <= 40 || fallback.name.length > r.name.length) ? fallback.name : r.name,
          brandName: fallback?.brand && fallback.brand !== 'Genel' && !r.brandName ? fallback.brand : r.brandName,
          model: r.model || fallback?.model,
          categoryPath: r.categoryPath?.length ? r.categoryPath : fallback?.categoryPath,
          description: r.description || fallback?.description,
          originalCode: r.code,
          approved: autoApprove,
        };
      }),
    );
  };

  const handleInspect = async (e: FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setBusy(true);
    setError('');
    setPreview(null);
    setResult(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('mode', importMode);
      const res = await apiForm<InspectResult>('/catalog/import/inspect', fd);
      setInspect(res);
      const nextMapping = {
        nameCol: res.suggestedMapping.nameCol ?? '',
        codeCol: res.suggestedMapping.codeCol ?? '',
        qtyCol: res.suggestedMapping.qtyCol ?? '',
        costCol: res.suggestedMapping.costCol ?? '',
        codeTypeCol: res.suggestedMapping.codeTypeCol ?? '',
        skuCol: res.suggestedMapping.skuCol ?? '',
        sku2Col: res.suggestedMapping.sku2Col ?? '',
        supplierCodeCol: res.suggestedMapping.supplierCodeCol ?? '',
        listPriceCol: res.suggestedMapping.listPriceCol ?? '',
        salePriceCol: res.suggestedMapping.salePriceCol ?? '',
        vatRateCol: res.suggestedMapping.vatRateCol ?? '',
        tagsCol: res.suggestedMapping.tagsCol ?? '',
        brandCol: res.suggestedMapping.brandCol ?? '',
        categoryCol: res.suggestedMapping.categoryCol ?? '',
        variantNameCol: res.suggestedMapping.variantNameCol ?? '',
        allBarcodesCol: res.suggestedMapping.allBarcodesCol ?? '',
        sourceChannelCol: res.suggestedMapping.sourceChannelCol ?? '',
        modelCol: res.suggestedMapping.modelCol ?? '',
        descriptionCol: res.suggestedMapping.descriptionCol ?? '',
        imageUrlCol: res.suggestedMapping.imageUrlCol ?? '',
        imagesCol: res.suggestedMapping.imagesCol ?? '',
        sourceUrlCol: res.suggestedMapping.sourceUrlCol ?? '',
        attributesCol: res.suggestedMapping.attributesCol ?? '',
        statusCol: res.suggestedMapping.statusCol ?? '',
        serialPolicyCol: res.suggestedMapping.serialPolicyCol ?? '',
        altCodeCol: res.suggestedMapping.altCodeCol ?? '',
        altNameCol: res.suggestedMapping.altNameCol ?? '',
      };
      setMapping(nextMapping);

      let nextSupplierName = batchOpts.supplierName;
      let nextSupplierChannel = batchOpts.supplierChannel;
      if (res.suggestedSupplierChannel && res.suggestedSupplierChannel !== 'OTHER') {
        const defaultName =
          res.suggestedSupplierChannel === 'AMAZON'
            ? 'Amazon'
            : res.suggestedSupplierChannel === 'HEPSIBURADA'
              ? 'Hepsiburada'
              : res.suggestedSupplierChannel === 'TRENDYOL'
                ? 'Trendyol'
                : '';
        nextSupplierChannel = res.suggestedSupplierChannel;
        nextSupplierName = batchOpts.supplierName.trim() ? batchOpts.supplierName : defaultName;
        setBatchOpts((prev) => ({
          ...prev,
          supplierChannel: nextSupplierChannel,
          supplierName: prev.supplierName.trim() ? prev.supplierName : defaultName,
        }));
      }

      // Belge 2 (PURCHASE_ORDER) sabit formatlıdır: sütun eşleştirme ekranı gösterilmez, doğrudan Önizleme'ye geçer
      if (importMode === 'PURCHASE_ORDER') {
        if (!nextMapping.nameCol || !nextMapping.qtyCol || !nextMapping.costCol) {
          setInspect(null);
          setError(
            'Belge 2 formatında zorunlu sütunlar (Ürün Adı, Adet, Birim Maliyet) bulunamadı. Lütfen Belge 2 şablonunu kullanın.',
          );
          return;
        }
        await runPreview(file, nextMapping, {
          supplierName: nextSupplierName,
          supplierChannel: nextSupplierChannel,
          mode: importMode,
        });
        return;
      }

      // Standart format veya zorunlu sütunlar otomatik tanındıysa manuel eşleştirme adımını atlayıp direkt Önizleme'ye geç
      // (Ancak Detaylı Katalog / Sütun Eşleştirme sekmesinde her zaman sütun başlıklarını seçme ekranı açılır)
      const autoPreviewReady = !detailedMappingTab && Boolean(res.isStandardFormat && nextMapping.nameCol);
      if (autoPreviewReady) {
        await runPreview(file, nextMapping, {
          supplierName: nextSupplierName,
          supplierChannel: nextSupplierChannel,
          mode: importMode,
        });
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handlePreview = async (e: FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setBusy(true);
    setError('');
    try {
      await runPreview(file, mapping);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleEnrichNewRows = async (
    mode: 'remaining' | 'fallback' | 'all' | 'trendyol_only' | 'amazon_only' | 'hb_only' | 'web_only' = 'remaining',
  ) => {
    const allDrafts = rows
      .map((r, idx) => ({ r, idx }))
      .filter(({ r }) => r.status !== 'INVALID' && r.action === 'CREATE_DRAFT');
    const isRowUnresolved = (r: (typeof rows)[number]) =>
      !r.imageUrl ||
      r.imageUrl.startsWith('data:image/svg+xml') ||
      !r.enrichmentSource ||
      r.enrichmentSource === 'Bulunamadı';
    const pendingDrafts = allDrafts.filter(({ r }) => !r.enrichmentSource || r.enrichmentSource === 'Bulunamadı');
    const unresolvedDrafts = allDrafts.filter(({ r }) => isRowUnresolved(r));
    const targets =
      mode === 'all'
        ? allDrafts
        : mode === 'amazon_only' || mode === 'hb_only' || mode === 'web_only' || mode === 'trendyol_only'
          ? unresolvedDrafts
          : mode === 'fallback'
            ? allDrafts.filter(
                ({ r }) =>
                  !r.enrichmentSource ||
                  r.enrichmentSource === 'Bulunamadı' ||
                  r.enrichmentSource.includes('Türkçe Katalog Zekası'),
              )
            : pendingDrafts;
    if (targets.length === 0) return;

    const ENRICH_CHUNK_SIZE = 15;
    const totalBatches = Math.ceil(targets.length / ENRICH_CHUNK_SIZE);

    enrichPauseRef.current = false;
    setEnrichMode(mode);
    setTrendyolSummary(null);
    setEnrichBusy(true);
    setError('');

    let failedChunks = 0;
    let tyFoundCount = 0;
    let tyNotFoundCount = 0;
    let tyNotConfigured = false;

    try {
      for (let start = 0; start < targets.length; start += ENRICH_CHUNK_SIZE) {
        if (enrichPauseRef.current) break;

        const batch = targets.slice(start, start + ENRICH_CHUNK_SIZE);
        const currentBatch = Math.floor(start / ENRICH_CHUNK_SIZE) + 1;
        setEnrichProgress({
          done: start,
          total: targets.length,
          currentBatch,
          totalBatches,
          failedChunks,
        });

        try {
          const res = await api<{
            results: Record<
              string,
              {
                found: boolean;
                source: string;
                confidence?: string;
                matchedVia?: 'BARCODE' | 'SELLER_CODE';
                matchedByName?: boolean;
                hbSku?: string;
                isForeignSource?: boolean;
                steps?: string[];
                conflict?: {
                  reason: string;
                  eanTitle?: string;
                  hbTitle?: string;
                  hbBarcode?: string;
                };
                name?: string;
                model?: string;
                description?: string;
                barcode?: string;
                imageUrl?: string;
                images?: string[];
                sourceUrl?: string;
                brandName?: string;
                categoryPath?: string[];
                attributes?: Record<string, string>;
                existingMatch?: {
                  productId: string;
                  productName: string;
                  productStatus: string;
                  variantId: string;
                  sku: string;
                  matchedCode: string;
                } | null;
              }
            >;
          }>('/catalog/import/enrich-preview', {
            method: 'POST',
            body: JSON.stringify({
              onlyTrendyol: mode === 'trendyol_only',
              onlyAmazon: mode === 'amazon_only',
              onlyHepsiburada: mode === 'hb_only',
              onlyWeb: mode === 'web_only',
              supplierChannel: batchOpts.supplierChannel,
              items: batch.map(({ r, idx }) => ({
                key: String(idx),
                code: r.code,
                sku: r.sku,
                sku2: r.sku2,
                supplierCode: r.supplierCode,
                hintName: r.rawName || r.name,
                brand: r.brandName,
                category: r.categoryName,
              })),
            }),
          });

          if (mode === 'trendyol_only') {
            for (const { idx } of batch) {
              const hit = res.results[String(idx)];
              if (!hit) continue;
              if (hit.source === 'Trendyol API Tanımlı Değil') {
                tyNotConfigured = true;
              }
              if (hit.found) tyFoundCount += 1;
              else tyNotFoundCount += 1;
            }
          }

          setRows((prev) =>
            prev.map((row, idx) => {
              const hit = res.results[String(idx)];
              if (!hit) return row;
              if (!hit.found) {
                return {
                  ...row,
                  confidence: 'NONE',
                  steps: hit.steps,
                  enrichmentSource: 'Bulunamadı',
                  warnings: row.warnings.includes('Otomatik ürün bilgisi bulunamadı — manuel doldurun veya Linkten Çek kullanın')
                    ? row.warnings
                    : [...row.warnings, 'Otomatik ürün bilgisi bulunamadı — manuel doldurun veya Linkten Çek kullanın'],
                };
              }
              const hitCode = hit.barcode ? normalizeBarcode(hit.barcode) : '';
              const normRowCode = normalizeBarcode(row.code);
              const sameExceptLeadingZero =
                hitCode && normRowCode && hitCode.replace(/^0+/, '') === normRowCode.replace(/^0+/, '');
              // Excel'den gelen mevcut barkod/ürün kodu (_son vb. dahil) ASLA ezilmez;
              // yalnızca satır kodu boşsa doldurulur, farklı barkod dönerse ekstra barkod olarak eklenir.
              const nextCode = normRowCode || hitCode;
              const nextExtraBarcodes =
                normRowCode && hitCode && !sameExceptLeadingZero
                  ? [
                      ...(row.extraBarcodes ?? []),
                      ...((row.extraBarcodes ?? []).some((eb) => normalizeBarcode(eb.code) === hitCode)
                        ? []
                        : [{ code: hitCode, codeType: /^\d{8,14}$/.test(hitCode) ? 'EAN' : 'INTERNAL' }]),
                    ]
                  : row.extraBarcodes;
              const extraWarnings: string[] = [];
              if (hit.isForeignSource) {
                extraWarnings.push('Yabancı kaynaktan çekildi ve otomatik Türkçeye çevrildi — kontrol önerilir');
              }
              if (hit.confidence === 'CONFLICT' && hit.conflict?.reason) {
                extraWarnings.push(hit.conflict.reason);
              }
              const newMatches = hit.existingMatch
                ? row.matches.some((m) => m.variantId === hit.existingMatch!.variantId)
                  ? row.matches
                  : [
                      {
                        barcodeId: `enriched:${hit.existingMatch.variantId}`,
                        variantId: hit.existingMatch.variantId,
                        sku: hit.existingMatch.sku,
                        productId: hit.existingMatch.productId,
                        productName: hit.existingMatch.productName,
                        productStatus: hit.existingMatch.productStatus,
                        codeType: row.codeType,
                      },
                      ...row.matches,
                    ]
                : row.matches;
              return {
                ...row,
                name:
                  hit.name && (row.name.length <= 40 || hit.name.length > row.name.length || !row.name)
                    ? hit.name
                    : (hit.name || row.name),
                code: nextCode,
                extraBarcodes: nextExtraBarcodes,
                codeType: !normRowCode && hit.barcode && /^\d{8,14}$/.test(nextCode) ? 'EAN' : row.codeType,
                status: hit.existingMatch ? ('MATCHED' as const) : row.status,
                action: hit.existingMatch ? ('USE_EXISTING' as const) : row.action,
                targetVariantId: hit.existingMatch ? hit.existingMatch.variantId : row.targetVariantId,
                approved: hit.existingMatch ? true : row.approved,
                matches: newMatches,
                // Barkoddan bulunduysa satış yeri stok koduna gerek yok; satış yeri kodundan bulunduysa barkod araştırması için kodu sakla
                sku: hit.matchedVia === 'SELLER_CODE' && hit.hbSku ? row.sku || hit.hbSku : row.sku,
                supplierCode:
                  hit.matchedVia === 'SELLER_CODE' && hit.hbSku ? row.supplierCode || hit.hbSku : row.supplierCode,
                model: hit.model ?? row.model,
                attributes: hit.attributes ? { ...(row.attributes ?? {}), ...hit.attributes } : row.attributes,
                description: hit.description ?? row.description,
                imageUrl: hit.imageUrl ?? row.imageUrl,
                images: hit.images ?? row.images,
                sourceUrl: hit.sourceUrl ?? row.sourceUrl,
                brandName: hit.brandName ?? row.brandName,
                categoryPath: hit.categoryPath ?? row.categoryPath,
                categoryName: hit.categoryPath?.length
                  ? hit.categoryPath[hit.categoryPath.length - 1]
                  : row.categoryName,
                enrichmentSource: hit.source,
                confidence: hit.confidence,
                isForeignSource: hit.isForeignSource,
                steps: hit.steps,
                conflict: hit.conflict,
                warnings: [...new Set([...row.warnings, ...extraWarnings])],
              };
            }),
          );
        } catch {
          failedChunks += 1;
        }

        if (start + ENRICH_CHUNK_SIZE < targets.length && !enrichPauseRef.current) {
          await new Promise((r) => setTimeout(r, 350));
        }
      }

      if (mode === 'trendyol_only') {
        setTrendyolSummary({
          total: tyFoundCount + tyNotFoundCount,
          found: tyFoundCount,
          notFound: tyNotFoundCount,
          notConfigured: tyNotConfigured,
        });
      }

      if (failedChunks > 0) {
        setError(`${failedChunks} paket işlenirken ağ hatası oluştu; kalan ürünleri tekrar "Kalanları Getir" butonuyla tamamlayabilirsiniz.`);
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setEnrichBusy(false);
      setEnrichProgress(null);
    }
  };

  const handleEnrichSingleRow = async (idx: number) => {
    const r = rows[idx];
    if (!r || enrichBusy || busy) return;
    setEnrichBusy(true);
    setError('');
    try {
      const res = await api<{
        results: Record<
          string,
          {
            found: boolean;
            source: string;
            confidence?: string;
            matchedVia?: 'BARCODE' | 'SELLER_CODE';
            matchedByName?: boolean;
            hbSku?: string;
            isForeignSource?: boolean;
            steps?: string[];
            conflict?: { reason: string; eanTitle?: string; hbTitle?: string; hbBarcode?: string };
            name?: string;
            model?: string;
            description?: string;
            barcode?: string;
            imageUrl?: string;
            images?: string[];
            sourceUrl?: string;
            brandName?: string;
            categoryPath?: string[];
            attributes?: Record<string, string>;
          }
        >;
      }>('/catalog/import/enrich-preview', {
        method: 'POST',
        body: JSON.stringify({
          supplierChannel: batchOpts.supplierChannel,
          items: [
            {
              key: String(idx),
              code: r.code || '',
              sku: r.sku,
              sku2: r.sku2,
              supplierCode: r.supplierCode,
              hintName: r.name || r.rawName,
              brand: r.brandName,
              category: r.categoryName,
            },
          ],
        }),
      });
      const hit = res.results[String(idx)];
      if (!hit) return;
      if (!hit.found) {
        updateRow(idx, {
          confidence: 'NONE',
          steps: hit.steps,
          enrichmentSource: 'Bulunamadı',
        });
      } else {
        const hitCode = hit.barcode ? normalizeBarcode(hit.barcode) : '';
        const normRowCode = normalizeBarcode(r.code);
        const sameExceptLeadingZero =
          hitCode && normRowCode && hitCode.replace(/^0+/, '') === normRowCode.replace(/^0+/, '');
        const nextCode = normRowCode || hitCode;
        const nextExtraBarcodes =
          normRowCode && hitCode && !sameExceptLeadingZero
            ? [
                ...(r.extraBarcodes ?? []),
                ...((r.extraBarcodes ?? []).some((eb) => normalizeBarcode(eb.code) === hitCode)
                  ? []
                  : [{ code: hitCode, codeType: /^\d{8,14}$/.test(hitCode) ? 'EAN' : 'INTERNAL' }]),
              ]
            : r.extraBarcodes;
        updateRow(idx, {
          name: hit.name || r.name,
          code: nextCode,
          extraBarcodes: nextExtraBarcodes,
          codeType: !normRowCode && hit.barcode && /^\d{8,14}$/.test(nextCode) ? 'EAN' : r.codeType,
          model: hit.model ?? r.model,
          attributes: hit.attributes ? { ...(r.attributes ?? {}), ...hit.attributes } : r.attributes,
          description: hit.description ?? r.description,
          imageUrl: hit.imageUrl ?? r.imageUrl,
          images: hit.images ?? r.images,
          sourceUrl: hit.sourceUrl ?? r.sourceUrl,
          brandName: hit.brandName ?? r.brandName,
          categoryPath: hit.categoryPath ?? r.categoryPath,
          categoryName: hit.categoryPath?.length ? hit.categoryPath[hit.categoryPath.length - 1] : r.categoryName,
          enrichmentSource: hit.source,
          confidence: hit.confidence,
          isForeignSource: hit.isForeignSource,
          steps: hit.steps,
          conflict: hit.conflict,
        });
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setEnrichBusy(false);
    }
  };

  const handleFetchRowFromUrl = async (e: FormEvent) => {
    e.preventDefault();
    if (!urlModal) return;
    setEnrichBusy(true);
    setError('');
    try {
      const data = await api<{
        name?: string;
        description?: string;
        barcode?: string;
        imageUrl?: string;
        images?: string[];
        brandName?: string;
        categoryPath?: string[];
        sourceUrl?: string;
        source: string;
      }>('/catalog/products/fetch-from-url', {
        method: 'POST',
        body: JSON.stringify({ url: urlModal.url }),
      });

      const curRow = rows[urlModal.idx];
      const normRowCode = normalizeBarcode(curRow.code);
      const fetchedCode = data.barcode && data.barcode.trim() ? normalizeBarcode(data.barcode) : '';
      const sameExceptLeadingZero =
        fetchedCode && normRowCode && fetchedCode.replace(/^0+/, '') === normRowCode.replace(/^0+/, '');
      const nextCode = normRowCode || fetchedCode;
      const nextExtraBarcodes =
        normRowCode && fetchedCode && !sameExceptLeadingZero
          ? [
              ...(curRow.extraBarcodes ?? []),
              ...((curRow.extraBarcodes ?? []).some((eb) => normalizeBarcode(eb.code) === fetchedCode)
                ? []
                : [{ code: fetchedCode, codeType: /^\d{8,14}$/.test(fetchedCode) ? 'EAN' : 'INTERNAL' }]),
            ]
          : curRow.extraBarcodes;
      const curGroupId = curRow.linkToEquivalenceGroupId || curRow.matches?.[0]?.equivalenceGroupId;
      const curVariantId = curRow.linkToEquivalenceVariantId || curRow.targetVariantId;
      const curRowNum = curRow.rowNumbers?.[0];
      const curTargetRowNum = curRow.linkToEquivalenceRowNumber;
      const curAltCode = curRow.altCode;

      const isSameEquivalenceGroup = (other: PreviewRow, otherIdx: number) => {
        if (otherIdx === urlModal.idx) return false;
        if (
          curGroupId &&
          (other.linkToEquivalenceGroupId === curGroupId ||
            other.matches?.some((m) => m.equivalenceGroupId === curGroupId))
        ) {
          return true;
        }
        if (curVariantId && (other.linkToEquivalenceVariantId === curVariantId || other.targetVariantId === curVariantId)) {
          return true;
        }
        if (curRowNum !== undefined && other.linkToEquivalenceRowNumber === curRowNum) return true;
        if (
          curTargetRowNum !== undefined &&
          (other.rowNumbers?.[0] === curTargetRowNum || other.linkToEquivalenceRowNumber === curTargetRowNum)
        ) {
          return true;
        }
        if (curAltCode && other.altCode === curAltCode) return true;
        return false;
      };

      setRows((prev) =>
        prev.map((row, rIdx) => {
          if (rIdx === urlModal.idx) {
            return {
              ...row,
              name: data.name || row.name,
              code: nextCode,
              extraBarcodes: nextExtraBarcodes,
              codeType: !normRowCode && data.barcode && /^\d{8,14}$/.test(nextCode) ? 'EAN' : row.codeType,
              description: data.description,
              imageUrl: data.imageUrl,
              images: data.images,
              sourceUrl: data.sourceUrl ?? urlModal.url,
              brandName: data.brandName || row.brandName,
              categoryPath: data.categoryPath,
              categoryName: data.categoryPath?.length ? data.categoryPath[data.categoryPath.length - 1] : row.categoryName,
              enrichmentSource: data.source,
              approved: true,
            };
          }
          if (!isSameEquivalenceGroup(row, rIdx)) return row;

          // Aynı alternatif kod çatısındaki bilgileri eksik kardeş satırları da doldur (dolu alanlara dokunma)
          const hasRealImg = Boolean(row.imageUrl && !row.imageUrl.startsWith('data:image/svg+xml'));
          const isPlaceholderBrand = !row.brandName || ['Tanımsız', 'Genel', 'Diğer'].includes(row.brandName);
          const isPlaceholderCat = !row.categoryName || row.categoryName === 'Tamamlanacak';
          const needsEnrich = !hasRealImg || !row.description || !row.categoryPath?.length;
          if (!needsEnrich) return row;

          return {
            ...row,
            description: row.description || data.description,
            imageUrl: hasRealImg ? row.imageUrl : (data.imageUrl ?? row.imageUrl),
            images: row.images?.length ? row.images : data.images,
            sourceUrl: row.sourceUrl || (data.sourceUrl ?? urlModal.url),
            brandName: isPlaceholderBrand && data.brandName ? data.brandName : row.brandName,
            categoryPath: row.categoryPath?.length ? row.categoryPath : data.categoryPath,
            categoryName:
              isPlaceholderCat && data.categoryPath?.length
                ? data.categoryPath[data.categoryPath.length - 1]
                : row.categoryName,
            enrichmentSource:
              !row.enrichmentSource || row.enrichmentSource === 'Bulunamadı'
                ? `${data.source} (Çatıdan Aktarıldı)`
                : row.enrichmentSource,
            approved: true,
          };
        }),
      );
      setUrlModal(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setEnrichBusy(false);
    }
  };

  const handleCommit = async () => {
    const validRows = rows.filter((r) => r.status !== 'INVALID' && r.approved);
    if (validRows.length === 0) return;
    if (importMode === 'PURCHASE_ORDER') {
      const missingCostRows = validRows.filter(
        (r) => r.costPrice === undefined || r.costPrice === null || !Number.isFinite(r.costPrice) || r.costPrice < 0,
      );
      if (missingCostRows.length > 0) {
        setError(
          `${missingCostRows.length} onaylı satırda birim maliyet eksik (${missingCostRows
            .slice(0, 3)
            .map((r) => r.name)
            .join(', ')}). Satın alma belgesi için maliyet zorunludur.`,
        );
        return;
      }
    }
    setBusy(true);
    setError('');
    try {
      const res = await api<CommitResult>('/catalog/import/commit', {
        method: 'POST',
        body: JSON.stringify({
          importMode,
          rows: validRows.map((r) => ({
            name: r.name,
            variantName: r.variantName,
            code: r.code,
            originalCode: r.originalCode && r.originalCode !== r.code ? r.originalCode : undefined,
            codeType: r.codeType,
            extraBarcodes: r.extraBarcodes,
            qty: importMode === 'CATALOG_ONLY' ? 1 : r.qty,
            costPrice: importMode === 'PURCHASE_ORDER' ? r.costPrice : undefined,
            action: r.action,
            targetVariantId: r.action === 'USE_EXISTING' ? r.targetVariantId : undefined,
            sku: r.sku,
            sku2: r.sku2,
            supplierCode: r.supplierCode,
            sourceChannel: r.sourceChannel,
            listPrice: r.listPrice,
            salePrice: r.salePrice,
            vatRate: r.vatRate,
            tags: r.tags,
            brandName: r.brandName,
            categoryName: r.categoryName,
            categoryPath: r.categoryPath,
            description: r.description,
            imageUrl: r.imageUrl,
            images: r.images,
            sourceUrl: r.sourceUrl,
            model: r.model,
            attributes: r.attributes,
            initialStatus: r.initialStatus,
            serialPolicy: r.serialPolicy,
            altCode: r.altCode,
            altCanonicalName: r.altCanonicalName,
            enrichmentSource: r.enrichmentSource,
            intelReviewPending: Boolean(r.enrichmentSource?.includes('Türkçe Katalog Zekası')),
            pixaReviewPending: Boolean(r.enrichmentSource?.includes('Pixa Dahili Kataloğu')),
            linkToEquivalenceGroupId: r.linkToEquivalenceGroupId,
            linkToEquivalenceVariantId: r.linkToEquivalenceVariantId,
            rowNumber: r.rowNumbers[0],
            linkToEquivalenceRowNumber: r.linkToEquivalenceRowNumber,
          })),
          createBatch: importMode === 'PURCHASE_ORDER',
          referenceNo: importMode === 'PURCHASE_ORDER' ? batchOpts.referenceNo || undefined : undefined,
          supplierName: importMode === 'PURCHASE_ORDER' ? batchOpts.supplierName || undefined : undefined,
          supplierChannel: batchOpts.supplierChannel || undefined,
          waybillNo:
            importMode === 'PURCHASE_ORDER'
              ? batchOpts.waybillMissing
                ? 'IRSALIYESIZ'
                : batchOpts.waybillNo.trim() || undefined
              : undefined,
          sourceFile: file?.name,
          defaultSerialPolicy: batchOpts.defaultSerialPolicy,
          defaultNewStatus: importMode === 'CATALOG_ONLY' ? 'ACTIVE' : batchOpts.defaultNewStatus,
        }),
      });
      setResult(res);
      qc.invalidateQueries({ queryKey: ['products'] });
      qc.invalidateQueries({ queryKey: ['purchase-batches'] });
      qc.invalidateQueries({ queryKey: ['workflow-batches'] });
      qc.invalidateQueries({ queryKey: ['my-tasks'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const updateRow = (idx: number, patch: Partial<PreviewRow>) => {
    setRows((prev) => prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)));
  };

  const handleDownloadComparisonXlsx = async () => {
    if (!preview || rows.length === 0) return;
    setExportingXlsx(true);
    setError('');
    try {
      const payload = {
        fileName: preview.fileName,
        rows: rows.map((r) => {
          const brandNotice = resolveBrandNotice(r);
          return {
            rowNumbers: r.rowNumbers,
            rawName: r.rawName,
            name: r.name,
            code: r.code,
            qty: r.qty,
            sku: r.sku,
            brandName: r.brandName,
            isNewBrand: brandNotice.isNewBrand,
            suggestedBrand: brandNotice.suggestedBrand,
            categoryName: r.categoryPath?.length ? r.categoryPath.join(' › ') : r.categoryName,
            listPrice: r.listPrice ?? null,
            salePrice: r.salePrice ?? null,
            status: r.status,
            action: r.action,
            enrichmentSource: r.enrichmentSource,
            matches: r.matches.map((m) => ({
              sku: m.sku,
              productName: m.productName,
              productStatus: m.productStatus,
            })),
            warnings: r.warnings,
            error: r.error,
          };
        }),
      };
      const res = await fetch('/api/catalog/import/export-comparison', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(tokens.access ? { Authorization: `Bearer ${tokens.access}` } : {}),
        },
        body: JSON.stringify(payload),
      });
      if (!res.ok) throw new Error('Karşılaştırma Excel dosyası oluşturulamadı');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const baseName = preview.fileName.replace(/\.[^.]+$/, '');
      a.href = url;
      a.download = `${baseName}_karsilastirma.xlsx`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setExportingXlsx(false);
    }
  };

  const matchesPreviewFilter = (r: PreviewRow) => {
    if (previewStatusFilter === 'ALL') return true;
    if (previewStatusFilter === 'MATCHED') return r.action === 'USE_EXISTING' && r.status !== 'INVALID';
    if (previewStatusFilter === 'NEW_DRAFT') return r.action === 'CREATE_DRAFT' && r.status !== 'INVALID';
    if (previewStatusFilter === 'SHARED_CONFLICT') return r.status === 'SHARED_CONFLICT';
    if (previewStatusFilter === 'INVALID') return r.status === 'INVALID';
    if (previewStatusFilter === 'NEW_BRAND') return resolveBrandNotice(r).isNewBrand;
    return true;
  };

  const sortedPreviewRows = rows
    .map((r, originalIdx) => ({ r, originalIdx }))
    .filter(({ r }) => matchesPreviewFilter(r))
    .sort((a, b) => {
      const ra = a.r;
      const rb = b.r;
      if (sortBy === 'DEFAULT') return a.originalIdx - b.originalIdx;
      if (sortBy === 'NOT_FOUND_FIRST') {
        const rank = (row: PreviewRow) => {
          if (row.enrichmentSource === 'Bulunamadı' || row.confidence === 'NONE') return 0;
          if (row.status === 'INVALID') return 1;
          if (row.status === 'SHARED_CONFLICT') return 2;
          if (row.confidence === 'CONFLICT') return 3;
          return 4;
        };
        const diff = rank(ra) - rank(rb);
        return diff !== 0 ? diff : a.originalIdx - b.originalIdx;
      }
      if (sortBy === 'NEW_DRAFT_FIRST') {
        const raNew = ra.action === 'CREATE_DRAFT' && ra.status !== 'INVALID' ? 0 : 1;
        const rbNew = rb.action === 'CREATE_DRAFT' && rb.status !== 'INVALID' ? 0 : 1;
        return raNew !== rbNew ? raNew - rbNew : a.originalIdx - b.originalIdx;
      }
      if (sortBy === 'MATCHED_FIRST') {
        const raM = ra.status === 'MATCHED' ? 0 : 1;
        const rbM = rb.status === 'MATCHED' ? 0 : 1;
        return raM !== rbM ? raM - rbM : a.originalIdx - b.originalIdx;
      }
      if (sortBy === 'NAME_ASC') return ra.name.localeCompare(rb.name, 'tr');
      if (sortBy === 'NAME_DESC') return rb.name.localeCompare(ra.name, 'tr');
      if (sortBy === 'QTY_DESC') return (rb.qty ?? 0) - (ra.qty ?? 0);
      if (sortBy === 'QTY_ASC') return (ra.qty ?? 0) - (rb.qty ?? 0);
      if (sortBy === 'CODE_ASC') return ra.code.localeCompare(rb.code, 'tr');
      return a.originalIdx - b.originalIdx;
    });

  return (
    <>
      <div className="page-header">
        <div>
          <h1>Excel / CSV İçe Aktarım (İki Belgeli Akış)</h1>
          <p className="page-subtitle">
            {importMode === 'CATALOG_ONLY'
              ? 'Belge 1: Yalnızca tamamlanmış ürün kartları oluşturup kataloğa kaydedin (departman yönlendirmesi veya sipariş açmaz).'
              : 'Belge 2: Maliyetli satın alma sipariş belgesini yükleyin; eşleşen kartları bağlayın, olmayanlar için otomatik kart açıp kabule başlatın.'}
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <Link to="/urunler">
            <button type="button">← Ürün Kataloğu</button>
          </Link>
          <div className="action-dropdown">
            <button
              type="button"
              onClick={() => setToolsOpen((v) => !v)}
              disabled={hbLoading || enrichBusy || busy}
            >
              {hbLoading || enrichBusy ? '⏳ İşleniyor…' : '⚙️ Katalog Araçları ▾'}
            </button>
            {toolsOpen && (
              <div className="action-dropdown-menu" onMouseLeave={() => setToolsOpen(false)}>
                {preview && !result && (
                  <>
                    <button
                      type="button"
                      className="action-dropdown-item"
                      disabled={enrichBusy || busy}
                      onClick={() => {
                        setToolsOpen(false);
                        handleEnrichNewRows('remaining');
                      }}
                    >
                      🛒 Yeni Ürünleri Pazaryerinden (HB / Amazon) Getir
                    </button>
                    <button
                      type="button"
                      className="action-dropdown-item"
                      disabled={enrichBusy || busy}
                      onClick={() => {
                        setToolsOpen(false);
                        handleEnrichNewRows('fallback');
                      }}
                    >
                      🔄 Zeka ile Doldurulanları Pazaryerinden Tekrar Tara
                    </button>
                    <button
                      type="button"
                      className="action-dropdown-item"
                      disabled={enrichBusy || busy}
                      onClick={() => {
                        setToolsOpen(false);
                        handleEnrichNewRows('all');
                      }}
                    >
                      🔁 Tüm Taslak Satırları Pazaryerinden Yeniden Çek
                    </button>
                    <div style={{ height: 1, background: 'var(--border)', margin: '4px 0' }} />
                  </>
                )}
                <button
                  type="button"
                  className="action-dropdown-item"
                  disabled={hbLoading}
                  onClick={() => {
                    setToolsOpen(false);
                    handleAssignHbCategories();
                  }}
                >
                  🎯 Ürünlere HB Kategorisi Ata
                </button>
                <button
                  type="button"
                  className="action-dropdown-item"
                  disabled={hbLoading}
                  onClick={() => {
                    setToolsOpen(false);
                    handleSyncHbCategories();
                  }}
                >
                  🌳 HB Kategori Ağacını Eşitle
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {hbMsg && (
        <div
          className={hbMsg.startsWith('Hata') ? 'error' : 'success'}
          style={{ marginBottom: 12, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}
        >
          <span>{hbMsg}</span>
          <button className="sm" onClick={() => setHbMsg('')} style={{ background: 'transparent', border: 'none' }}>
            ✕
          </button>
        </div>
      )}

      {error && <div className="error">{error}</div>}

      {/* İki Belgeli Mod Seçici (+ Detaylı Sütun Eşleştirme + Yöneticiye Özel Pixa Dahili Kaynağı) */}
      <div className="tabs" style={{ marginBottom: 14 }}>
        <button
          type="button"
          className={`tab-btn ${!showPixaSource && !detailedMappingTab && importMode === 'CATALOG_ONLY' ? 'active' : ''}`}
          onClick={() => {
            setShowPixaSource(false);
            setDetailedMappingTab(false);
            switchMode('CATALOG_ONLY');
          }}
        >
          📄 Belge 1: Katalog / Ürün Kartı Oluşturma (EAN · SKU · Ad)
        </button>
        {canPurchaseOrder && (
          <button
            type="button"
            className={`tab-btn ${!showPixaSource && !detailedMappingTab && importMode === 'PURCHASE_ORDER' ? 'active' : ''}`}
            onClick={() => {
              setShowPixaSource(false);
              setDetailedMappingTab(false);
              switchMode('PURCHASE_ORDER');
            }}
          >
            🧾 Belge 2: Satın Alma Sipariş Belgesi (Zorunlu Maliyetli)
          </button>
        )}
        <button
          type="button"
          className={`tab-btn ${!showPixaSource && detailedMappingTab ? 'active' : ''}`}
          onClick={() => {
            setShowPixaSource(false);
            setDetailedMappingTab(true);
            switchMode('CATALOG_ONLY');
          }}
        >
          📦 Detaylı Katalog (Sütun Eşleştirmeli)
        </button>
        {isAdmin && (
          <button
            type="button"
            className={`tab-btn ${showPixaSource ? 'active' : ''}`}
            onClick={() => {
              setDetailedMappingTab(false);
              setShowPixaSource(true);
            }}
          >
            🗄️ Pixa Dahili Veri Kaynağı (Yönetici)
          </button>
        )}
      </div>

      {isAdmin && showPixaSource ? (
        <PixaSourcePanel />
      ) : (
        <>

      {!canPurchaseOrder && (
        <div className="info-banner" style={{ marginBottom: 14, fontSize: 12.5 }}>
          <span>
            🔒 <strong>Belge 1 Modu:</strong> Ürün kartlarını doğrudan kataloğa eklemek için bu ekranı kullanabilirsiniz. Maliyetli <strong>Satın Alma Sipariş Belgesi (Belge 2)</strong> yalnızca Yönetici ve Satın Alma yetkisine açıktır.
          </span>
        </div>
      )}

      {result && (
        <div className="card">
          <div className="ok-banner">
            <strong>
              {result.importMode === 'CATALOG_ONLY' ? 'Katalog Kartları Kaydedildi:' : 'Sipariş Belgesi Oluşturuldu:'}
            </strong>{' '}
            {result.createdProductsCount} yeni ürün kartı oluşturuldu,{' '}
            {result.linkedExistingCount} satır mevcut ürünlerle eşleştirildi
            {(result.enrichedExistingCount ?? 0) > 0 && ` (${result.enrichedExistingCount} mevcut kartın eksik alanları tamamlandı)`}
            {(result.absorbedBarcodesCount ?? 0) > 0 && `, ${result.absorbedBarcodesCount} farklı barkod mevcut karta otomatik eklendi`}
            {(result.linkedGroupsCount ?? 0) > 0 && `, ${result.linkedGroupsCount} satır Alternatif Kod (TCH-ALT) çatısına bağlandı`}.
            {result.importMode === 'CATALOG_ONLY' && (
              <> Ürün kartları tamamlanmış olarak kataloğa kaydedildi — hiçbir departmana yönlendirme yapılmadı.</>
            )}
            {result.batch && (
              <>
                {' '}
                Satın alma siparişi açıldı: <strong>{result.batch.referenceNo}</strong> ({result.batch.totalExpectedQty} adet bekleniyor · Dış Kabul / Doğrudan İç Kabule hazır).
              </>
            )}
          </div>

          {result.sharedBarcodeWarnings.length > 0 && (
            <div className="warn">
              <strong>Ortak Barkod Bildirimi:</strong> Aşağıdaki yeni kartlar mevcut ürünlerle aynı barkodu/kodu paylaşıyor:
              <ul style={{ margin: '6px 0 0', paddingLeft: 18 }}>
                {result.sharedBarcodeWarnings.map((w, idx) => (
                  <li key={idx}>
                    <span className="code-pill">{w.code}</span> — <strong>{w.newProductName}</strong> (ortak olduğu:{' '}
                    {w.sharedWith.join(', ')})
                  </li>
                ))}
              </ul>
            </div>
          )}

          {result.createdProducts.length > 0 && (
            <div style={{ marginTop: 10 }}>
              <h2>Oluşturulan Taslak Ürün Kartları (Bilgi Tamamlanması Bekleniyor)</h2>
              <p className="muted" style={{ fontSize: 13, margin: '4px 0 10px' }}>
                Bu kartlar iç kabulde kullanılabilir; satışa/rafa çıkabilmeleri için marka, kategori ve barkod onaylarının tamamlanması gerekir.
              </p>
              <table>
                <thead>
                  <tr>
                    <th>Ürün Adı</th>
                    <th>SKU</th>
                    <th>Kod Tipi</th>
                    <th>Barkod / Mağaza Kodu</th>
                  </tr>
                </thead>
                <tbody>
                  {result.createdProducts.slice(0, 20).map((cp) => (
                    <tr key={cp.id}>
                      <td>
                        <Link to={`/urunler/${cp.id}`}>{cp.name}</Link>
                      </td>
                      <td>
                        <span className="code-pill">{cp.sku}</span>
                      </td>
                      <td>{BARCODE_TYPE_TR[cp.codeType] ?? cp.codeType}</td>
                      <td>
                        <span className="code-pill">{cp.code}</span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <div style={{ display: 'flex', gap: 8, marginTop: 14, flexWrap: 'wrap' }}>
            <Link to="/urunler">
              <button className={result.batch ? '' : 'primary'}>Ürün Kataloğuna Git</button>
            </Link>
            {result.batch && (
              <>
                <Link to="/siparis-durumlari">
                  <button className="primary">📊 Sipariş Durumlarını Gör</button>
                </Link>
                <Link to={`/alim-partileri/${result.batch.id}`}>
                  <button>Sipariş Belgesi &amp; Kabule Git ({result.batch.referenceNo}) →</button>
                </Link>
              </>
            )}
            <button type="button" onClick={() => switchMode(importMode)}>
              Yeni Belge Yükle
            </button>
          </div>
        </div>
      )}

      {!result && (
        <form className="card flush" onSubmit={handleInspect}>
          <div className="card-header" style={{ flexWrap: 'wrap', gap: 10 }}>
            <h2>
              1. Dosya Seçimi (.xlsx veya .csv) —{' '}
              {importMode === 'CATALOG_ONLY' ? 'Belge 1 (Katalog Kartı)' : 'Belge 2 (Satın Alma Siparişi)'}
            </h2>
            <button
              type="button"
              className="sm"
              onClick={downloadStandardTemplate}
              title={
                importMode === 'PURCHASE_ORDER'
                  ? 'EAN, SKU, Ürün Adı, Adet ve Birim Maliyet sütunlarından oluşan sipariş şablonunu indirir'
                  : 'EAN, SKU ve Ürün Adı sütunlarından oluşan 3 sütunlu katalog kartı şablonunu indirir'
              }
            >
              {importMode === 'PURCHASE_ORDER'
                ? '📥 Sipariş Şablonu İndir (EAN · SKU · Ürün Adı · Adet · Birim Maliyet)'
                : '📥 Katalog Şablonu İndir (EAN · SKU · Ürün Adı)'}
            </button>
          </div>
          <div style={{ padding: '18px 20px' }}>
            <div className="toolbar" style={{ marginBottom: 0 }}>
              <input
                type="file"
                accept=".xlsx,.csv"
                onChange={(e) => {
                  setFile(e.target.files?.[0] ?? null);
                  setInspect(null);
                  setPreview(null);
                }}
                required
              />
              <button className="primary" disabled={!file || busy}>
                {busy ? 'Okunuyor…' : 'Dosyayı Oku'}
              </button>
            </div>
            <div
              style={{
                marginTop: 10,
                padding: '8px 12px',
                borderRadius: 6,
                background: importMode === 'PURCHASE_ORDER' ? '#eff6ff' : '#f0fdf4',
                border: importMode === 'PURCHASE_ORDER' ? '1px solid #bfdbfe' : '1px solid #bbf7d0',
                fontSize: 12.5,
                color: importMode === 'PURCHASE_ORDER' ? '#1e40af' : '#166534',
              }}
            >
              {importMode === 'CATALOG_ONLY' ? (
                <>
                  <strong>Belge 1 (Katalog Kartı Formatı):</strong> Dosyanızda <code>EAN</code>, <code>SKU</code> ve <code>Ürün Adı</code> sütunları varsa sistem otomatik olarak doğrudan <strong>Önizleme</strong> ekranına geçer. Bu adımdan sonra departman yönlendirmesi yapılmaz; kartlar tamamlanmış olarak kataloğa kaydedilir.
                </>
              ) : (
                <>
                  <strong>Belge 2 (Satın Alma Sipariş Formatı):</strong> Dosyanızda <code>EAN</code>, <code>SKU</code>, <code>Ürün Adı</code>, <code>Adet</code> ve <strong><code>Birim Maliyet</code></strong> sütunları zorunludur. Eşleşen ürünler bağlanır, eşleşmeyenler için otomatik yeni ürün kartı açılır ve dış kabul / doğrudan iç kabul başlatılabilir.
                </>
              )}
            </div>
          </div>
        </form>
      )}

      {inspect && !preview && !result && (
        <form className="card flush" onSubmit={handlePreview}>
          <div className="card-header">
            <h2>2. Sütun Eşleştirme ({inspect.totalRows} satır bulundu)</h2>
          </div>
          <div style={{ padding: '18px 20px' }}>
            <div
              style={{
                padding: '10px 14px',
                borderRadius: 8,
                background: '#f8fafc',
                border: '1px solid var(--border)',
                marginBottom: 14,
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
                gap: 12,
              }}
            >
              <div className="field" style={{ margin: 0 }}>
                <label>Tedarikçi Kanalı (Aynı tedarikçi eşleştirmesi için önerilir)</label>
                <select
                  value={batchOpts.supplierChannel}
                  onChange={(e) => setBatchOpts({ ...batchOpts, supplierChannel: e.target.value })}
                >
                  {Object.entries(SUPPLIER_CHANNEL_TR).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field" style={{ margin: 0 }}>
                <label>Tedarikçi / Kaynak Adı (Opsiyonel)</label>
                <input
                  value={batchOpts.supplierName}
                  onChange={(e) => {
                    const name = e.target.value;
                    const detected = detectSupplierChannelClient(name);
                    setBatchOpts({
                      ...batchOpts,
                      supplierName: name,
                      ...(detected !== 'OTHER' ? { supplierChannel: detected } : {}),
                    });
                  }}
                  placeholder="Örn. Hepsiburada, Amazon Tasfiye..."
                />
              </div>
            </div>
            <div className="row">
              <div className="field">
                <label>Ürün Adı Sütunu *</label>
                <select value={mapping.nameCol} onChange={(e) => setMapping({ ...mapping, nameCol: e.target.value })} required>
                  <option value="">Seçiniz</option>
                  {inspect.headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Barkod / Mağaza Kodu Sütunu (opsiyonel)</label>
                <select value={mapping.codeCol} onChange={(e) => setMapping({ ...mapping, codeCol: e.target.value })}>
                  <option value="">Seçiniz / Yok</option>
                  {inspect.headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>
              {importMode === 'PURCHASE_ORDER' && (
                <>
                  <div className="field">
                    <label>Stok Adedi Sütunu *</label>
                    <select value={mapping.qtyCol} onChange={(e) => setMapping({ ...mapping, qtyCol: e.target.value })} required>
                      <option value="">Seçiniz</option>
                      {inspect.headers.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label>Birim Maliyet / Fiyat Sütunu *</label>
                    <select value={mapping.costCol} onChange={(e) => setMapping({ ...mapping, costCol: e.target.value })} required>
                      <option value="">Seçiniz</option>
                      {inspect.headers.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>
                </>
              )}
              <div className="field">
                <label>Kod Tipi Sütunu (Opsiyonel)</label>
                <select value={mapping.codeTypeCol} onChange={(e) => setMapping({ ...mapping, codeTypeCol: e.target.value })}>
                  <option value="">Otomatik tahmin et</option>
                  {inspect.headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>SKU Sütunu (Opsiyonel)</label>
                <select value={mapping.skuCol} onChange={(e) => setMapping({ ...mapping, skuCol: e.target.value })}>
                  <option value="">Otomatik üret</option>
                  {inspect.headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Marka Sütunu (Opsiyonel)</label>
                <select value={mapping.brandCol} onChange={(e) => setMapping({ ...mapping, brandCol: e.target.value })}>
                  <option value="">Yok (Tanımsız olarak açılır)</option>
                  {inspect.headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Kategori Sütunu (Opsiyonel)</label>
                <select value={mapping.categoryCol} onChange={(e) => setMapping({ ...mapping, categoryCol: e.target.value })}>
                  <option value="">Yok (Tamamlanacak olarak açılır)</option>
                  {inspect.headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Stok Kodu 2 Sütunu (Opsiyonel)</label>
                <select value={mapping.sku2Col} onChange={(e) => setMapping({ ...mapping, sku2Col: e.target.value })}>
                  <option value="">Yok</option>
                  {inspect.headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Tedarikçi Kodu Sütunu (Opsiyonel)</label>
                <select value={mapping.supplierCodeCol} onChange={(e) => setMapping({ ...mapping, supplierCodeCol: e.target.value })}>
                  <option value="">Yok</option>
                  {inspect.headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Liste Fiyatı Sütunu (Opsiyonel)</label>
                <select value={mapping.listPriceCol} onChange={(e) => setMapping({ ...mapping, listPriceCol: e.target.value })}>
                  <option value="">Yok</option>
                  {inspect.headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Satış Fiyatı Sütunu (Opsiyonel)</label>
                <select value={mapping.salePriceCol} onChange={(e) => setMapping({ ...mapping, salePriceCol: e.target.value })}>
                  <option value="">Yok (Liste fiyatından otomatik)</option>
                  {inspect.headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>KDV Oranı Sütunu (Opsiyonel)</label>
                <select value={mapping.vatRateCol} onChange={(e) => setMapping({ ...mapping, vatRateCol: e.target.value })}>
                  <option value="">Yok (Varsayılan %20)</option>
                  {inspect.headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Etiketler Sütunu (Opsiyonel)</label>
                <select value={mapping.tagsCol} onChange={(e) => setMapping({ ...mapping, tagsCol: e.target.value })}>
                  <option value="">Yok</option>
                  {inspect.headers.map((h) => (
                    <option key={h} value={h}>
                      {h}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <details open={detailedMappingTab} style={{ marginTop: 8, marginBottom: 12 }}>
              <summary style={{ cursor: 'pointer', fontSize: 13, fontWeight: 600 }}>
                📦 Detaylı Katalog Sütunları (İnternetsiz Tam Katalog Yükleme — Opsiyonel)
              </summary>
              <div className="row" style={{ marginTop: 10 }}>
                {[
                  { key: 'allBarcodesCol', label: 'Tüm Barkodlar Sütunu' },
                  { key: 'variantNameCol', label: 'Varyant Adı Sütunu' },
                  { key: 'modelCol', label: 'Model Sütunu' },
                  { key: 'descriptionCol', label: 'Açıklama Sütunu' },
                  { key: 'imageUrlCol', label: 'Ana Görsel URL Sütunu' },
                  { key: 'imagesCol', label: 'Ek Görseller Sütunu' },
                  { key: 'sourceUrlCol', label: 'Kaynak URL Sütunu' },
                  { key: 'attributesCol', label: 'Teknik Özellikler Sütunu' },
                  { key: 'sourceChannelCol', label: 'Tedarikçi Kanalı Sütunu' },
                  { key: 'statusCol', label: 'Durum (ACTIVE/DRAFT) Sütunu' },
                  { key: 'serialPolicyCol', label: 'Seri Takip Politikası Sütunu' },
                  { key: 'altCodeCol', label: 'Alternatif Çatı Kodu (TCH-ALT)' },
                  { key: 'altNameCol', label: 'Alternatif Çatı Adı' },
                ].map((f) => (
                  <div className="field" key={f.key}>
                    <label>{f.label}</label>
                    <select
                      value={(mapping as Record<string, string>)[f.key] ?? ''}
                      onChange={(e) => setMapping({ ...mapping, [f.key]: e.target.value })}
                    >
                      <option value="">Yok</option>
                      {inspect.headers.map((h) => (
                        <option key={h} value={h}>
                          {h}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            </details>

            {inspect.sampleRows.length > 0 && (
              <div style={{ marginTop: 8, marginBottom: 14, overflowX: 'auto' }}>
                <label>İlk {inspect.sampleRows.length} Satır Örneği</label>
                <table>
                  <thead>
                    <tr>
                      {inspect.headers.map((h) => (
                        <th key={h}>{h}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {inspect.sampleRows.map((sr, idx) => (
                      <tr key={idx}>
                        {inspect.headers.map((h) => (
                          <td key={h}>{sr[h] || '—'}</td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <button className="primary" disabled={busy}>
              {busy ? 'Hazırlanıyor…' : 'Önizle ve Doğrula'}
            </button>
          </div>
        </form>
      )}

      {preview && !result && (() => {
        const liveMatchedCount = rows.filter((r) => r.action === 'USE_EXISTING' && r.status !== 'INVALID').length;
        const liveNewDraftCount = rows.filter((r) => r.action === 'CREATE_DRAFT' && r.status !== 'INVALID').length;
        const liveConflictCount = rows.filter((r) => r.status === 'SHARED_CONFLICT').length;
        const liveInvalidCount = rows.filter((r) => r.status === 'INVALID').length;
        const liveNewBrandCount = rows.filter((r) => resolveBrandNotice(r).isNewBrand).length;
        const toggleFilter = (key: typeof previewStatusFilter) =>
          setPreviewStatusFilter((prev) => (prev === key ? 'ALL' : key));
        const activeStatStyle = {
          outline: '2px solid #2563eb',
          boxShadow: '0 0 0 3px rgba(37,99,235,0.14)',
        };
        return (
        <>
          <div className="stats-grid">
            <div
              className="stat-box"
              role="button"
              tabIndex={0}
              onClick={() => setPreviewStatusFilter('ALL')}
              onKeyDown={(e) => e.key === 'Enter' && setPreviewStatusFilter('ALL')}
              style={{
                cursor: 'pointer',
                ...(previewStatusFilter === 'ALL' ? activeStatStyle : {}),
              }}
              title="Tüm satırları göster"
            >
              <div className="stat-label">Toplam Kalem</div>
              <div className="stat-value">{rows.length}</div>
            </div>
            <div
              className="stat-box"
              role="button"
              tabIndex={0}
              onClick={() => toggleFilter('MATCHED')}
              onKeyDown={(e) => e.key === 'Enter' && toggleFilter('MATCHED')}
              style={{
                cursor: 'pointer',
                ...(previewStatusFilter === 'MATCHED' ? activeStatStyle : {}),
              }}
              title="Tıklayarak yalnızca katalogda mevcut olan ürünleri filtrele"
            >
              <div className="stat-label">Mevcut Eşleşen</div>
              <div className="stat-value">{liveMatchedCount}</div>
            </div>
            <div
              className="stat-box"
              role="button"
              tabIndex={0}
              onClick={() => toggleFilter('NEW_DRAFT')}
              onKeyDown={(e) => e.key === 'Enter' && toggleFilter('NEW_DRAFT')}
              style={{
                cursor: 'pointer',
                ...(previewStatusFilter === 'NEW_DRAFT' ? activeStatStyle : {}),
              }}
              title="Tıklayarak yalnızca yeni ürün kartı açılacak satırları filtrele"
            >
              <div className="stat-label">{importMode === 'CATALOG_ONLY' ? 'Yeni Kart Açılacak' : 'Yeni Ürün Kartı'}</div>
              <div className="stat-value">{liveNewDraftCount}</div>
            </div>
            <div
              className="stat-box"
              role="button"
              tabIndex={0}
              onClick={() => toggleFilter('SHARED_CONFLICT')}
              onKeyDown={(e) => e.key === 'Enter' && toggleFilter('SHARED_CONFLICT')}
              style={{
                cursor: 'pointer',
                ...(previewStatusFilter === 'SHARED_CONFLICT' ? activeStatStyle : {}),
              }}
              title="Tıklayarak yalnızca ortak barkod uyarılı satırları filtrele"
            >
              <div className="stat-label">Ortak Barkod</div>
              <div className="stat-value">{liveConflictCount}</div>
            </div>
            <div
              className="stat-box"
              role="button"
              tabIndex={0}
              onClick={() => toggleFilter('INVALID')}
              onKeyDown={(e) => e.key === 'Enter' && toggleFilter('INVALID')}
              style={{
                cursor: 'pointer',
                ...(previewStatusFilter === 'INVALID' ? activeStatStyle : {}),
              }}
              title="Tıklayarak yalnızca hatalı satırları filtrele"
            >
              <div className="stat-label">Hatalı Satır</div>
              <div className="stat-value">{liveInvalidCount}</div>
            </div>
            {liveNewBrandCount > 0 && (
              <div
                className="stat-box"
                role="button"
                tabIndex={0}
                onClick={() => toggleFilter('NEW_BRAND')}
                onKeyDown={(e) => e.key === 'Enter' && toggleFilter('NEW_BRAND')}
                style={{
                  background: '#fef08a',
                  borderColor: '#f59e0b',
                  cursor: 'pointer',
                  ...(previewStatusFilter === 'NEW_BRAND' ? activeStatStyle : {}),
                }}
                title="Tıklayarak yeni marka uyarısı olan satırları filtrele"
              >
                <div className="stat-label" style={{ color: '#991b1b', fontWeight: 700 }}>🏷️ Yeni Marka Uyarısı</div>
                <div className="stat-value" style={{ color: '#991b1b' }}>
                  {liveNewBrandCount}
                </div>
              </div>
            )}
            {importMode === 'PURCHASE_ORDER' && (
              <>
                <div className="stat-box">
                  <div className="stat-label">Toplam Beklenen Adet</div>
                  <div className="stat-value">{preview.summary.totalQty}</div>
                </div>
                <div className="stat-box">
                  <div className="stat-label">Toplam Sipariş Maliyeti</div>
                  <div className="stat-value">
                    {rows
                      .filter((r) => r.status !== 'INVALID' && r.approved && r.costPrice !== undefined)
                      .reduce((acc, r) => acc + (r.costPrice ?? 0) * (r.qty ?? 1), 0)
                      .toLocaleString('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}{' '}
                    ₺
                  </div>
                </div>
              </>
            )}
          </div>

          <div className="card flush">
            <div className="card-header">
              <h2>
                {importMode === 'CATALOG_ONLY'
                  ? '3. Katalog Kayıt Ayarları (Departman Yönlendirmesi Yok)'
                  : '3. Satın Alma Siparişi ve Onay Ayarları'}
              </h2>
            </div>
            <div style={{ padding: '18px 20px' }}>
              {importMode === 'CATALOG_ONLY' ? (
                <div className="info-banner" style={{ marginBottom: 12 }}>
                  <span>
                    ✓ <strong>Belge 1 — Saf Katalog Oluşturma:</strong> Bu belgedeki yeni ürünler tamamlanmış (<strong>Aktif</strong>) ürün kartı olarak kataloğa kaydedilir. Alım partisi oluşturulmaz ve başka bir departmana yönlendirme yapılmaz.
                  </span>
                </div>
              ) : null}
              <div className="row">
                {importMode === 'PURCHASE_ORDER' && (
                  <>
                    <div className="field">
                      <label>Sipariş / Parti Referans No (Boş bırakılırsa otomatik üretilir)</label>
                      <input
                        value={batchOpts.referenceNo}
                        onChange={(e) => setBatchOpts({ ...batchOpts, referenceNo: e.target.value })}
                        placeholder="Örn. ALIM-2026-001"
                      />
                    </div>
                    <div className="field">
                      <label>Tedarikçi Kanalı</label>
                      <select
                        value={batchOpts.supplierChannel}
                        onChange={(e) => setBatchOpts({ ...batchOpts, supplierChannel: e.target.value })}
                      >
                        {Object.entries(SUPPLIER_CHANNEL_TR).map(([k, v]) => (
                          <option key={k} value={k}>
                            {v}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="field">
                      <label>Tedarikçi / Kaynak</label>
                      <input
                        value={batchOpts.supplierName}
                        onChange={(e) => {
                          const name = e.target.value;
                          const detected = detectSupplierChannelClient(name);
                          setBatchOpts({
                            ...batchOpts,
                            supplierName: name,
                            ...(detected !== 'OTHER' ? { supplierChannel: detected } : {}),
                          });
                        }}
                        placeholder="Örn. Amazon Tasfiye / Hepsiburada"
                      />
                    </div>
                    <div className="field">
                      <label>İrsaliye No (Opsiyonel — ürünler teslim edildikten sonra girilir)</label>
                      <input
                        placeholder="Örn. AMZ2026000001 (Teslimatta da girilebilir)"
                        value={batchOpts.waybillNo}
                        onChange={(e) => setBatchOpts({ ...batchOpts, waybillNo: e.target.value, waybillMissing: false })}
                      />
                    </div>
                  </>
                )}
                <div className="field">
                  <label>Seri Takip Politikası</label>
                  <div style={{ padding: '7px 10px', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--surface-subtle)' }}>
                    <span className="badge ACTIVE">Zorunlu Seri Takipli</span>
                  </div>
                </div>
                <div className="field">
                  <label>Yeni Açılacak Ürün Kartları</label>
                  <select
                    value={batchOpts.defaultNewStatus}
                    onChange={(e) =>
                      setBatchOpts({ ...batchOpts, defaultNewStatus: e.target.value as 'DRAFT' | 'ACTIVE' })
                    }
                  >
                    <option value="DRAFT">Taslak Olarak Aç (Sonradan Onaylanır)</option>
                    <option value="ACTIVE">Direkt Aktif Ürün Olarak Ekle</option>
                  </select>
                </div>
              </div>
            </div>
          </div>

          <div className="card flush">
            <div className="card-header" style={{ flexWrap: 'wrap', gap: 8 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                <h2 style={{ margin: 0 }}>
                  Önizleme Tablosu ({sortedPreviewRows.length}/{rows.length})
                </h2>
                {previewStatusFilter !== 'ALL' && (
                  <button
                    type="button"
                    className="sm"
                    onClick={() => setPreviewStatusFilter('ALL')}
                    style={{ background: '#eff6ff', color: '#1d4ed8', borderColor: '#93c5fd', fontWeight: 600 }}
                  >
                    Filtre:{' '}
                    {previewStatusFilter === 'MATCHED'
                      ? 'Mevcut Eşleşen'
                      : previewStatusFilter === 'NEW_DRAFT'
                        ? importMode === 'CATALOG_ONLY'
                          ? 'Yeni Kart Açılacak'
                          : 'Yeni Ürün Kartı'
                        : previewStatusFilter === 'SHARED_CONFLICT'
                          ? 'Ortak Barkod'
                          : previewStatusFilter === 'INVALID'
                            ? 'Hatalı Satır'
                            : 'Yeni Marka'}{' '}
                    ×
                  </button>
                )}
                {inspect && (
                  <button
                    type="button"
                    className="sm"
                    onClick={() => setPreview(null)}
                    title="Otomatik algılanan sütun eşleştirmesini manuel düzenlemek için Adım 2'ye dön"
                  >
                    ⚙ Sütun Eşleştirmesini Düzenle
                  </button>
                )}
              </div>
              {(() => {
                const draftRows = rows.filter((r) => r.status !== 'INVALID' && r.action === 'CREATE_DRAFT');
                const pendingRows = draftRows.filter((r) => !r.enrichmentSource || r.enrichmentSource === 'Bulunamadı');
                const unresolvedRows = draftRows.filter(
                  (r) =>
                    !r.imageUrl ||
                    r.imageUrl.startsWith('data:image/svg+xml') ||
                    !r.enrichmentSource ||
                    r.enrichmentSource === 'Bulunamadı',
                );
                const fallbackRows = draftRows.filter(
                  (r) => r.enrichmentSource && r.enrichmentSource.includes('Türkçe Katalog Zekası'),
                );
                const doneCount = draftRows.length - pendingRows.length;
                return (
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    {enrichBusy && (
                      <>
                        <span className="badge DRAFT" style={{ fontSize: 12 }}>
                          ⏳ Kuyruk İşleniyor ({enrichProgress ? `${enrichProgress.done}/${enrichProgress.total}` : '…'})
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            enrichPauseRef.current = true;
                          }}
                        >
                          Duraklat
                        </button>
                      </>
                    )}
                    {!enrichBusy && draftRows.length > 0 && pendingRows.length === 0 && (
                      <span className="badge ACTIVE" style={{ fontSize: 12 }}>
                        ✓ Tümü Getirildi ({draftRows.length})
                      </span>
                    )}
                    {draftRows.length > 0 && (
                      <>
                        <button
                          type="button"
                          onClick={() => handleEnrichNewRows('amazon_only')}
                          disabled={enrichBusy || busy || hbLoading || unresolvedRows.length === 0}
                          title="Yalnızca eksik/görselsiz satırları Amazon SP-API ve Amazon kaynaklarından çeker"
                        >
                          🟠 Sadece Amazon&apos;dan Çek ({unresolvedRows.length})
                        </button>
                        <button
                          type="button"
                          onClick={() => handleEnrichNewRows('hb_only')}
                          disabled={enrichBusy || busy || hbLoading || unresolvedRows.length === 0}
                          title="Yalnızca eksik/görselsiz satırları Hepsiburada Merchant API ve HB web kataloğundan çeker"
                        >
                          🟣 Sadece HB&apos;den Çek ({unresolvedRows.length})
                        </button>
                        <button
                          type="button"
                          onClick={() => handleEnrichNewRows('trendyol_only')}
                          disabled={enrichBusy || busy || hbLoading || unresolvedRows.length === 0}
                          title="Yalnızca eksik/görselsiz satırları Trendyol Satıcı API üzerinden çeker"
                        >
                          🔵 Sadece Trendyol&apos;dan Çek ({unresolvedRows.length})
                        </button>
                        <button
                          type="button"
                          onClick={() => handleEnrichNewRows('web_only')}
                          disabled={enrichBusy || busy || hbLoading || unresolvedRows.length === 0}
                          title="Yalnızca eksik/görselsiz satırları Open Icecat, Serper.dev (Google TR) web araması ve global barkod veritabanından çeker"
                        >
                          🌐 Sadece Web&apos;i Ara ({unresolvedRows.length})
                        </button>
                        <div className="action-dropdown">
                        <button
                          type="button"
                          onClick={() => setPreviewToolsOpen((v) => !v)}
                          disabled={enrichBusy || busy || hbLoading}
                        >
                          ⚙️ Katalog &amp; HB Ürün Çekme Araçları ▾
                        </button>
                        {previewToolsOpen && (
                          <div className="action-dropdown-menu" onMouseLeave={() => setPreviewToolsOpen(false)}>
                            {pendingRows.length > 0 && (
                              <button
                                type="button"
                                className="action-dropdown-item"
                                disabled={enrichBusy || busy}
                                onClick={() => {
                                  setPreviewToolsOpen(false);
                                  handleEnrichNewRows('remaining');
                                }}
                              >
                                🛒{' '}
                                {doneCount > 0
                                  ? `Kalan Ürünleri Pazaryerinden Getir (${pendingRows.length} / ${draftRows.length})`
                                  : `Yeni Ürünleri Pazaryerinden (HB/Amazon) Getir (${pendingRows.length})`}
                              </button>
                            )}
                            {fallbackRows.length > 0 && (
                              <button
                                type="button"
                                className="action-dropdown-item"
                                disabled={enrichBusy || busy}
                                onClick={() => {
                                  setPreviewToolsOpen(false);
                                  handleEnrichNewRows('fallback');
                                }}
                              >
                                🔄 Zeka ile Doldurulanları Tekrar Tara ({fallbackRows.length})
                              </button>
                            )}
                            <button
                              type="button"
                              className="action-dropdown-item"
                              disabled={enrichBusy || busy}
                              onClick={() => {
                                setPreviewToolsOpen(false);
                                handleEnrichNewRows('all');
                              }}
                            >
                              🔁 Tümünü Pazaryerinden Yeniden Tara ({draftRows.length})
                            </button>
                            <div style={{ height: 1, background: 'var(--border)', margin: '4px 0' }} />
                            <button
                              type="button"
                              className="action-dropdown-item"
                              disabled={hbLoading}
                              onClick={() => {
                                setPreviewToolsOpen(false);
                                handleAssignHbCategories();
                              }}
                            >
                              🎯 Ürünlere HB Kategorisi Ata
                            </button>
                            <button
                              type="button"
                              className="action-dropdown-item"
                              disabled={hbLoading}
                              onClick={() => {
                                setPreviewToolsOpen(false);
                                handleSyncHbCategories();
                              }}
                            >
                              🌳 HB Kategori Ağacını Eşitle
                            </button>
                          </div>
                        )}
                      </div>
                      </>
                    )}
                    <select
                      value={sortBy}
                      onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
                      aria-label="Önizleme Sıralama"
                      style={{ fontSize: 12.5 }}
                    >
                      <option value="NOT_FOUND_FIRST">Sırala: Bulunamayanlar &amp; Sorunlular Önce</option>
                      <option value="DEFAULT">Sırala: Excel Dosya Sırası</option>
                      <option value="NEW_DRAFT_FIRST">Sırala: Ürün Kartı Olmayanlar Önce</option>
                      <option value="MATCHED_FIRST">Sırala: Katalogda Mevcut Olanlar Önce</option>
                      <option value="NAME_ASC">Sırala: Ürün Adı (A → Z)</option>
                      <option value="NAME_DESC">Sırala: Ürün Adı (Z → A)</option>
                      <option value="QTY_DESC">Sırala: Adet (Çoktan Aza)</option>
                      <option value="QTY_ASC">Sırala: Adet (Azdan Çoğa)</option>
                      <option value="CODE_ASC">Sırala: Barkod / Kod</option>
                    </select>
                    <button
                      type="button"
                      disabled={exportingXlsx || rows.length === 0}
                      onClick={handleDownloadComparisonXlsx}
                      title="Orijinal Excel listesi ile katalogdaki mevcut ürün kartlarını karşılaştıran .xlsx raporunu indir"
                    >
                      {exportingXlsx ? 'Hazırlanıyor…' : 'Karşılaştırma Excel İndir (.xlsx)'}
                    </button>
                    <button
                      type="button"
                      disabled={busy || enrichBusy}
                      onClick={() =>
                        setRows((prev) => prev.map((r) => (r.status !== 'INVALID' ? { ...r, approved: true } : r)))
                      }
                    >
                      Tümünü Onayla
                    </button>
                    <button
                      className="primary"
                      disabled={busy || enrichBusy || rows.filter((r) => r.status !== 'INVALID' && r.approved).length === 0}
                      onClick={handleCommit}
                    >
                      {busy
                        ? 'Kaydediliyor…'
                        : importMode === 'PURCHASE_ORDER'
                          ? `Satın Alma Siparişini Oluştur (${rows.filter((r) => r.status !== 'INVALID' && r.approved).length})`
                          : `Onaylananları Kataloğa Kaydet (${rows.filter((r) => r.status !== 'INVALID' && r.approved).length})`}
                    </button>
                  </div>
                );
              })()}
            </div>
            {enrichProgress && (
              <div style={{ padding: '10px 20px', background: 'var(--surface-subtle)', borderBottom: '1px solid var(--border)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12.5, marginBottom: 6 }}>
                  <span>
                    <strong>{enrichMode === 'trendyol_only' ? 'Sadece Trendyol API Testi Çalışıyor:' : 'Sıralı Kuyruk Çalışıyor:'}</strong> Paket {enrichProgress.currentBatch} / {enrichProgress.totalBatches} (15&apos;erli grup)
                  </span>
                  <span>
                    {enrichProgress.done} / {enrichProgress.total} ürün (%{Math.round((enrichProgress.done / enrichProgress.total) * 100)})
                  </span>
                </div>
                <div style={{ width: '100%', height: 8, background: '#e2e8f0', borderRadius: 999, overflow: 'hidden' }}>
                  <div
                    style={{
                      width: `${Math.min(100, Math.round((enrichProgress.done / enrichProgress.total) * 100))}%`,
                      height: '100%',
                      background: enrichMode === 'trendyol_only' ? '#ea580c' : '#2563eb',
                      transition: 'width 0.3s ease',
                    }}
                  />
                </div>
              </div>
            )}
            {trendyolSummary && !enrichProgress && (
              <div
                style={{
                  padding: '10px 20px',
                  background: trendyolSummary.notConfigured ? '#fef2f2' : '#fff7ed',
                  borderBottom: '1px solid #fed7aa',
                  fontSize: 12.5,
                  color: trendyolSummary.notConfigured ? '#991b1b' : '#9a3412',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 12,
                }}
              >
                <span>
                  {trendyolSummary.notConfigured ? (
                    <>
                      <strong>Trendyol API Tanımlı Değil:</strong> <code>.env</code> içinde{' '}
                      <code>TRENDYOL_SUPPLIER_ID</code>, <code>TRENDYOL_API_KEY</code> ve{' '}
                      <code>TRENDYOL_API_SECRET</code> değerlerini kontrol edin.
                    </>
                  ) : (
                    <>
                      <strong>Sadece Trendyol API Testi Tamamlandı:</strong> {trendyolSummary.total} ürün sorgulandı —{' '}
                      <strong>{trendyolSummary.found}</strong> bulundu, <strong>{trendyolSummary.notFound}</strong> bulunamadı.
                    </>
                  )}
                </span>
                <button
                  type="button"
                  className="sm"
                  onClick={() => setTrendyolSummary(null)}
                  style={{ fontSize: 11 }}
                >
                  Kapat
                </button>
              </div>
            )}
            <div>
              <table style={{ tableLayout: 'fixed', width: '100%' }}>
                <thead>
                  <tr>
                    <th style={{ width: '7%' }}>Onay</th>
                    <th style={{ width: importMode === 'PURCHASE_ORDER' ? '26%' : '31%' }}>Ürün Bilgisi (Ad, Kategori, Görsel)</th>
                    <th style={{ width: '16%' }}>Kod &amp; Tip</th>
                    <th style={{ width: importMode === 'PURCHASE_ORDER' ? '15%' : '9%' }}>
                      {importMode === 'PURCHASE_ORDER' ? 'Adet / Maliyet (₺)' : 'KDV'}
                    </th>
                    <th style={{ width: '21%' }}>İşlem / Eşleştirme</th>
                    <th style={{ width: '15%' }}>Durum &amp; Link</th>
                  </tr>
                </thead>
                <tbody>
                  {sortedPreviewRows.map(({ r, originalIdx: idx }) => (
                    <tr
                      key={idx}
                      style={
                        r.enrichmentSource === 'Bulunamadı' || r.confidence === 'NONE'
                          ? { background: '#fff7ed' }
                          : undefined
                      }
                    >
                      <td>
                        {r.status === 'INVALID' ? (
                          <span className="muted">—</span>
                        ) : (
                          <label style={{ display: 'inline-flex', alignItems: 'center', gap: 5, cursor: 'pointer', fontSize: 12, whiteSpace: 'nowrap' }}>
                            <input
                              type="checkbox"
                              checked={Boolean(r.approved)}
                              onChange={(e) => updateRow(idx, { approved: e.target.checked })}
                            />
                            <span style={{ fontSize: 12, fontWeight: 600 }}>#{r.rowNumbers[0]}</span>
                            {r.rowNumbers.length > 1 && (
                              <span
                                className="badge neutral"
                                title={`Birleştirilen ${r.rowNumbers.length} satır: #${r.rowNumbers.join(', #')}`}
                                style={{
                                  fontSize: 10,
                                  padding: '1px 5px',
                                  fontWeight: 700,
                                  background: '#e0e7ff',
                                  color: '#3730a3',
                                  cursor: 'help',
                                }}
                              >
                                ×{r.rowNumbers.length}
                              </span>
                            )}
                          </label>
                        )}
                      </td>
                      <td style={{ wordBreak: 'break-word' }}>
                        <div style={{ display: 'flex', gap: 10, alignItems: 'flex-start' }}>
                          {r.imageUrl && (
                            <div style={{ position: 'relative', flexShrink: 0 }}>
                              <img
                                src={r.imageUrl}
                                alt=""
                                style={{ width: 40, height: 40, objectFit: 'contain', borderRadius: 6, border: '1px solid var(--border)', background: '#fff' }}
                              />
                              {r.images && r.images.length > 1 && (
                                <span
                                  style={{
                                    position: 'absolute',
                                    bottom: -4,
                                    right: -4,
                                    background: '#0f172a',
                                    color: '#fff',
                                    fontSize: 9.5,
                                    padding: '1px 4px',
                                    borderRadius: 4,
                                    fontWeight: 600,
                                  }}
                                >
                                  +{r.images.length - 1}
                                </span>
                              )}
                            </div>
                          )}
                          <div style={{ minWidth: 0, flex: 1 }}>
                            <div style={{ fontWeight: 500, wordBreak: 'break-word' }}>{r.name}</div>
                            {(() => {
                              const mc = r.matches.find((m) => m.variantId === r.targetVariantId) ?? r.matches[0];
                              const ch = r.sourceChannel || mc?.sourceChannel || preview?.summary?.effectiveChannel;
                              if (!ch || ch === 'OTHER') return null;
                              return (
                                <div style={{ marginTop: 3 }}>
                                  <span
                                    className="badge"
                                    style={{ background: '#eff6ff', color: '#1d4ed8', border: '1px solid #bfdbfe', fontSize: 11, fontWeight: 700 }}
                                  >
                                    🛒 {SUPPLIER_CHANNEL_TR[ch] ?? ch}
                                  </span>
                                </div>
                              );
                            })()}
                            {r.action === 'USE_EXISTING' && r.matches.length > 0 && (() => {
                              const mc = r.matches.find((m) => m.variantId === r.targetVariantId) ?? r.matches[0];
                              if (!mc) return null;
                              return (
                                <div
                                  style={{
                                    marginTop: 4,
                                    padding: '4px 8px',
                                    borderRadius: 6,
                                    background: '#f0fdf4',
                                    border: '1px solid #bbf7d0',
                                    fontSize: 11.5,
                                    color: '#166534',
                                  }}
                                >
                                  ✓ Eşleşen Kart:{' '}
                                  <Link to={`/urunler/${mc.productId}`} style={{ fontWeight: 700, color: '#15803d' }}>
                                    {mc.productName}
                                  </Link>
                                  {mc.sku ? ` · SKU: ${mc.sku}` : ''}
                                  {mc.productStatus ? ` · ${mc.productStatus}` : ''}
                                </div>
                              );
                            })()}
                            {(() => {
                              const bn = resolveBrandNotice(r);
                              if (!bn.isNewBrand) return null;
                              return (
                                <div
                                  style={{
                                    display: 'inline-flex',
                                    alignItems: 'center',
                                    gap: 6,
                                    flexWrap: 'wrap',
                                    marginTop: 4,
                                    padding: '3px 8px',
                                    borderRadius: 6,
                                    background: '#fef08a',
                                    border: '1px solid #f59e0b',
                                    color: '#991b1b',
                                    fontSize: 11.5,
                                    fontWeight: 600,
                                  }}
                                >
                                  <span>🏷️ Yeni Marka{bn.label ? `: ${bn.label}` : ''}</span>
                                  {bn.suggestedBrand && (
                                    <button
                                      type="button"
                                      className="sm"
                                      style={{
                                        padding: '1px 6px',
                                        fontSize: 11,
                                        background: '#fff',
                                        borderColor: '#d97706',
                                        color: '#92400e',
                                      }}
                                      onClick={() =>
                                        updateRow(idx, {
                                          brandName: bn.suggestedBrand,
                                          isNewBrand: false,
                                          isSellerPrefixedBrand: false,
                                          suggestedBrand: undefined,
                                        })
                                      }
                                    >
                                      → {bn.suggestedBrand} Yap
                                    </button>
                                  )}
                                </div>
                              );
                            })()}
                          </div>
                        </div>
                      </td>
                      <td>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                          {r.originalCode && r.originalCode !== r.code && (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                              <span className="muted" style={{ fontSize: 11, textDecoration: 'line-through', wordBreak: 'break-all' }}>
                                {r.originalCode}
                              </span>
                              <span className="badge ACTIVE" style={{ fontSize: 10, width: 'fit-content' }}>
                                Barkod Güncellendi
                              </span>
                            </div>
                          )}
                          {r.status !== 'INVALID' && r.action === 'CREATE_DRAFT' ? (
                            <>
                              {!r.code && (
                                <span className="badge DRAFT" style={{ fontSize: 10.5, background: '#fffbeb', color: '#92400e', width: 'fit-content' }}>
                                  Barkod Yok (Manuel Girilebilir)
                                </span>
                              )}
                              <input
                                className="mono"
                                value={r.code}
                                onChange={(e) => updateRow(idx, { code: e.target.value })}
                                placeholder="Barkod / Kod girin…"
                                style={{ fontSize: 12, padding: '3px 6px', width: '100%' }}
                                title="Barkod / kodu düzenleyebilirsiniz"
                              />
                              <select
                                value={r.codeType}
                                onChange={(e) => updateRow(idx, { codeType: e.target.value })}
                                style={{ fontSize: 12, padding: '3px 6px', width: '100%' }}
                              >
                                {Object.entries(BARCODE_TYPE_TR).map(([k, v]) => (
                                  <option key={k} value={k}>
                                    {v}
                                  </option>
                                ))}
                              </select>
                            </>
                          ) : (
                            <>
                              <span className="code-pill" style={{ wordBreak: 'break-all' }}>{r.code || '—'}</span>
                              <span className="muted" style={{ fontSize: 12 }}>
                                {BARCODE_TYPE_TR[r.codeType] ?? r.codeType}
                              </span>
                            </>
                          )}
                        </div>
                      </td>
                      <td>
                        {importMode === 'PURCHASE_ORDER' && (
                          <>
                            <div style={{ marginBottom: 4 }}>
                              <strong>{r.qty} adet</strong>
                            </div>
                            <input
                              type="number"
                              step="0.01"
                              min={0}
                              value={r.costPrice ?? ''}
                              placeholder="Maliyet *"
                              onChange={(e) => {
                                const raw = e.target.value;
                                const parsed = raw === '' ? undefined : Number(raw);
                                updateRow(idx, {
                                  costPrice: parsed !== undefined && Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined,
                                });
                              }}
                              style={{
                                fontSize: 12,
                                padding: '3px 6px',
                                width: '100%',
                                borderColor: r.costPrice === undefined ? '#dc2626' : undefined,
                                background: r.costPrice === undefined ? '#fef2f2' : undefined,
                              }}
                              title="Birim Maliyet (Zorunlu)"
                            />
                          </>
                        )}
                        <select
                          value={r.vatRate ?? 20}
                          onChange={(e) => updateRow(idx, { vatRate: Number(e.target.value) })}
                          title="KDV Oranı (%)"
                          style={{ fontSize: 11, padding: '2px 4px', marginTop: 4, width: '100%' }}
                        >
                          <option value={20}>KDV %20</option>
                          <option value={10}>KDV %10</option>
                          <option value={1}>KDV %1</option>
                          <option value={0}>KDV %0</option>
                        </select>
                      </td>
                      <td>
                        {r.status === 'INVALID' ? (
                          <span className="badge" style={{ color: 'var(--danger)' }}>
                            Atlanacak
                          </span>
                        ) : (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                            <select
                              value={r.action === 'CREATE_DRAFT' ? '__CREATE_DRAFT__' : r.targetVariantId ?? ''}
                              onChange={(e) => {
                                const val = e.target.value;
                                if (val === '__CREATE_DRAFT__') {
                                  updateRow(idx, { action: 'CREATE_DRAFT', targetVariantId: undefined, approved: false });
                                } else {
                                  updateRow(idx, { action: 'USE_EXISTING', targetVariantId: val, approved: true });
                                }
                              }}
                              style={{ fontSize: 12, padding: '4px 6px', width: '100%' }}
                            >
                              {r.matches.map((m) => (
                                <option key={m.variantId} value={m.variantId}>
                                  Mevcut: {m.productName} ({m.sku} · {STATUS_TR[m.productStatus]})
                                </option>
                              ))}
                              <option value="__CREATE_DRAFT__">
                                {r.matches.length > 0 ? '+ Ortak Barkodlu Yeni Taslak Kart Aç' : '+ Yeni Taslak Kart Oluştur'}
                              </option>
                            </select>
                            {r.action === 'CREATE_DRAFT' && r.matches.length > 0 && (
                              <span className="badge DRAFT" style={{ fontSize: 11 }}>Ortak barkodla yeni açılacak</span>
                            )}
                            {r.matchReason === 'SUPPLIER_ANCHOR' && (
                              <span className="badge ACTIVE" style={{ fontSize: 11 }}>
                                {r.autoAbsorbNewBarcode
                                  ? '✓ Aynı Tedarikçi · Farklı EAN eklenecek'
                                  : '✓ Aynı Tedarikçi Kodu Eşleşti'}
                              </span>
                            )}
                            {r.matches[0]?.altCode && (
                              <span
                                className="badge ACTIVE"
                                style={{ fontSize: 11, background: '#eef2ff', color: '#3730a3', borderColor: '#818cf8' }}
                              >
                                🔗 Çatı: {r.matches[0].altCode}
                              </span>
                            )}
                            {(r.linkToEquivalenceRowNumber !== undefined ||
                              r.linkToEquivalenceGroupId ||
                              r.linkToEquivalenceVariantId) && (
                              <div
                                style={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: 6,
                                  flexWrap: 'wrap',
                                  padding: '4px 8px',
                                  borderRadius: 6,
                                  background: '#eef2ff',
                                  border: '1px solid #818cf8',
                                  fontSize: 11.5,
                                  color: '#3730a3',
                                }}
                              >
                                <strong>
                                  🔗 Birleştirildi:{' '}
                                  {r.linkToEquivalenceRowNumber !== undefined
                                    ? `Satır #${r.linkToEquivalenceRowNumber}`
                                    : 'Mevcut Katalog Kartı'}
                                </strong>
                                <button
                                  type="button"
                                  className="sm"
                                  style={{ padding: '1px 5px', fontSize: 10.5 }}
                                  onClick={() =>
                                    updateRow(idx, {
                                      linkToEquivalenceGroupId: undefined,
                                      linkToEquivalenceVariantId: undefined,
                                      linkToEquivalenceRowNumber: undefined,
                                    })
                                  }
                                >
                                  Kaldır
                                </button>
                              </div>
                            )}
                            <div>
                              <button
                                type="button"
                                className="sm"
                                style={{ fontSize: 11 }}
                                onClick={() => {
                                  setCatalogSearchResults([]);
                                  setManualMergeModal({
                                    idx,
                                    row: r,
                                    tab: 'BATCH',
                                    batchQuery: '',
                                    catalogQuery: '',
                                  });
                                }}
                                title="Bu ürünün aynı fiziksel ürün olduğunu kesin biliyorsanız listedeki başka bir satırla veya katalogdaki ürünle manuel birleştirin"
                              >
                                🔗 Aynı Ürünle Birleştir
                              </button>
                            </div>
                          </div>
                        )}
                      </td>
                      <td style={{ fontSize: 12, position: 'relative', paddingRight: 40, verticalAlign: 'top' }}>
                        {r.enrichmentSource?.includes('Pixa Dahili Kataloğu') && (
                          <div style={{ marginBottom: 4 }}>
                            <span
                              className="badge"
                              style={{
                                background: '#fef3c7',
                                color: '#92400e',
                                border: '1px solid #f59e0b',
                                fontSize: 11,
                              }}
                            >
                              ⚠ Pixa kataloğundan çekildi
                            </span>
                          </div>
                        )}
                        {(r.enrichmentSource || r.error || r.warnings.length > 0) && (() => {
                          const hasError = Boolean(r.error);
                          const warnCount = r.warnings.length + (hasError ? 1 : 0);
                          const bg = hasError
                            ? '#fee2e2'
                            : warnCount > 0
                              ? '#fef3c7'
                              : r.confidence === 'HIGH'
                                ? '#dcfce7'
                                : '#e0f2fe';
                          const fg = hasError
                            ? '#991b1b'
                            : warnCount > 0
                              ? '#92400e'
                              : r.confidence === 'HIGH'
                                ? '#166534'
                                : '#075985';
                          const border = hasError
                            ? '#fca5a5'
                            : warnCount > 0
                              ? '#f59e0b'
                              : r.confidence === 'HIGH'
                                ? '#86efac'
                                : '#7dd3fc';
                          return (
                            <div
                              style={{ position: 'absolute', top: 8, right: 8, display: 'inline-flex', alignItems: 'center' }}
                              onMouseEnter={() => setHoveredInfoIdx(idx)}
                              onMouseLeave={() => setHoveredInfoIdx((cur) => (cur === idx ? null : cur))}
                            >
                              <span
                                style={{
                                  position: 'relative',
                                  display: 'inline-flex',
                                  alignItems: 'center',
                                  justifyContent: 'center',
                                  width: 24,
                                  height: 24,
                                  borderRadius: '50%',
                                  background: bg,
                                  color: fg,
                                  border: `1.5px solid ${border}`,
                                  fontWeight: 800,
                                  fontSize: 12,
                                  fontFamily: 'Georgia, serif',
                                  cursor: 'help',
                                  userSelect: 'none',
                                  boxShadow: '0 1px 2px rgba(15,23,42,0.08)',
                                }}
                              >
                                i
                                {warnCount > 0 && (
                                  <span
                                    style={{
                                      position: 'absolute',
                                      top: -5,
                                      right: -6,
                                      minWidth: 14,
                                      height: 14,
                                      padding: '0 3px',
                                      borderRadius: '50%',
                                      background: hasError ? '#dc2626' : '#d97706',
                                      color: '#fff',
                                      fontSize: 9.5,
                                      fontFamily: 'system-ui, sans-serif',
                                      fontWeight: 700,
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      justifyContent: 'center',
                                      lineHeight: 1,
                                    }}
                                  >
                                    {warnCount}
                                  </span>
                                )}
                              </span>
                              {hoveredInfoIdx === idx && (
                                <div
                                  style={{
                                    position: 'absolute',
                                    right: 0,
                                    top: 'calc(100% + 6px)',
                                    width: 340,
                                    padding: '10px 12px',
                                    borderRadius: 8,
                                    background: '#0f172a',
                                    color: '#f8fafc',
                                    boxShadow: '0 10px 25px rgba(15,23,42,0.28)',
                                    zIndex: 50,
                                    fontSize: 12,
                                    lineHeight: 1.45,
                                    pointerEvents: 'none',
                                  }}
                                >
                                  {r.enrichmentSource && (
                                    <div style={{ fontWeight: 700, color: '#93c5fd', marginBottom: r.error || r.warnings.length || r.steps?.length ? 6 : 0 }}>
                                      {r.confidence === 'CONFLICT'
                                        ? `⚠ Çakışma (${r.enrichmentSource})`
                                        : r.isForeignSource
                                          ? `🌐 ${r.enrichmentSource}`
                                          : `✓ ${r.enrichmentSource}`}
                                    </div>
                                  )}
                                  {r.error && (
                                    <div style={{ color: '#fca5a5', marginBottom: r.warnings.length || r.steps?.length ? 4 : 0 }}>
                                      ✖ {r.error}
                                    </div>
                                  )}
                                  {r.warnings.map((w, wi) => (
                                    <div key={wi} style={{ color: '#fde68a', marginTop: wi > 0 ? 3 : 0 }}>
                                      • {w}
                                    </div>
                                  ))}
                                  {r.steps && r.steps.length > 0 && (
                                    <div
                                      style={{
                                        marginTop: 8,
                                        paddingTop: 6,
                                        borderTop: '1px solid rgba(148,163,184,0.25)',
                                        fontSize: 11,
                                      }}
                                    >
                                      <div style={{ fontWeight: 700, color: '#cbd5e1', marginBottom: 4 }}>
                                        Arama Adımları ({r.steps.length})
                                      </div>
                                      {r.steps.map((s, si) => {
                                        const trimmed = s.trim();
                                        const color = trimmed.startsWith('✓')
                                          ? '#86efac'
                                          : trimmed.startsWith('⚠')
                                            ? '#fde68a'
                                            : '#94a3b8';
                                        return (
                                          <div key={si} style={{ color, marginTop: si > 0 ? 2 : 0 }}>
                                            {s}
                                          </div>
                                        );
                                      })}
                                    </div>
                                  )}
                                </div>
                              )}
                            </div>
                          );
                        })()}
                        {r.status !== 'INVALID' && r.action === 'CREATE_DRAFT' && (
                          <details style={{ marginTop: 4 }}>
                            <summary
                              className="sm"
                              style={{
                                cursor: 'pointer',
                                fontSize: 11.5,
                                fontWeight: 600,
                                color: 'var(--accent, #2563eb)',
                                userSelect: 'none',
                                listStyle: 'none',
                                display: 'inline-flex',
                                alignItems: 'center',
                                gap: 4,
                                padding: '2px 8px',
                                border: '1px solid var(--border)',
                                borderRadius: 6,
                                background: 'var(--surface-subtle)',
                              }}
                            >
                              ⚙️ İşlemler ▾
                            </summary>
                            <div
                              style={{
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 4,
                                marginTop: 6,
                                padding: 6,
                                borderRadius: 6,
                                border: '1px solid var(--border)',
                                background: 'var(--surface-subtle)',
                              }}
                            >
                              <button
                                type="button"
                                className="sm"
                                onClick={() => setEditRowModal({ idx, row: { ...r }, attrKey: '', attrVal: '' })}
                              >
                                ✏️ Detay / Düzenle
                              </button>
                              <button
                                type="button"
                                className="sm"
                                disabled={enrichBusy || busy}
                                onClick={() => handleEnrichSingleRow(idx)}
                                title="Bu satırı mevcut barkod veya ürün adıyla pazaryerinde tekrar ara"
                              >
                                🔍 Tekrar Ara
                              </button>
                              <button
                                type="button"
                                className="sm"
                                onClick={() => setUrlModal({ idx, url: r.sourceUrl ?? '' })}
                              >
                                🔗 Linkten Çek
                              </button>
                            </div>
                          </details>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
        );
      })()}

      {urlModal && (
        <div className="modal-backdrop" onClick={() => setUrlModal(null)}>
          <form className="modal" onClick={(e) => e.stopPropagation()} onSubmit={handleFetchRowFromUrl}>
            <h2>Pazaryeri Linkinden Ürün Bilgisi Çek</h2>
            <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
              Ürüne ait Hepsiburada, Trendyol veya Amazon ürün sayfası linkini yapıştırın; ürün adı, açıklama, görsel, marka ve en alt kategoriye kadar tüm bilgiler otomatik çekilecektir.
            </p>
            <div className="field">
              <label>Ürün Sayfası Linki (URL) *</label>
              <input
                type="url"
                required
                autoFocus
                placeholder="https://www.hepsiburada.com/...-p-HBCV..."
                value={urlModal.url}
                onChange={(e) => setUrlModal({ ...urlModal, url: e.target.value })}
              />
            </div>
            <div className="modal-actions">
              <button type="button" onClick={() => setUrlModal(null)}>
                Vazgeç
              </button>
              <button className="primary" disabled={enrichBusy}>
                {enrichBusy ? 'Çekiliyor…' : 'Bilgileri Çek ve Satıra Aktar'}
              </button>
            </div>
          </form>
        </div>
      )}

      {editRowModal && (
        <div className="modal-backdrop" onClick={() => setEditRowModal(null)}>
          <form
            className="modal"
            style={{
              maxWidth: 760,
              width: '95%',
              maxHeight: '90vh',
              overflowY: 'auto',
              scrollBehavior: 'smooth',
            }}
            onClick={(e) => e.stopPropagation()}
            onSubmit={(e) => {
              e.preventDefault();
              updateRow(editRowModal.idx, { ...editRowModal.row, approved: true });
              setEditRowModal(null);
            }}
          >
            <h2>Ürün Detayı &amp; Düzenleme</h2>
            {(() => {
              const pipelineStages = buildLookupPipelineSummary(
                editRowModal.row.steps,
                editRowModal.row.enrichmentSource,
              );
              const hasSteps = Boolean(editRowModal.row.steps && editRowModal.row.steps.length > 0);
              return (
                <div
                  style={{
                    marginBottom: 14,
                    padding: '10px 12px',
                    borderRadius: 8,
                    background: 'var(--surface-subtle)',
                    border: '1px solid var(--border)',
                    fontSize: 12,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 8,
                      flexWrap: 'wrap',
                      marginBottom: 8,
                    }}
                  >
                    <strong style={{ fontSize: 12.5 }}>Arama Akışı &amp; Pazaryeri Geçmişi</strong>
                    {editRowModal.row.enrichmentSource && (
                      <span
                        className="badge"
                        style={{
                          background: '#e0f2fe',
                          color: '#0369a1',
                          fontSize: 11,
                        }}
                      >
                        Kaynak: {editRowModal.row.enrichmentSource}
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, marginBottom: 8 }}>
                    {pipelineStages.map((st) => {
                      const styles =
                        st.status === 'hit'
                          ? { bg: '#dcfce7', fg: '#166534', border: '#86efac', icon: '✓' }
                          : st.status === 'warn'
                            ? { bg: '#fef3c7', fg: '#92400e', border: '#fcd34d', icon: '⚠' }
                            : st.status === 'miss'
                              ? { bg: '#fee2e2', fg: '#991b1b', border: '#fca5a5', icon: '–' }
                              : { bg: '#f1f5f9', fg: '#64748b', border: '#cbd5e1', icon: '○' };
                      return (
                        <span
                          key={st.key}
                          style={{
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: 4,
                            padding: '2px 7px',
                            borderRadius: 999,
                            fontSize: 11,
                            fontWeight: st.status === 'hit' ? 700 : 500,
                            background: styles.bg,
                            color: styles.fg,
                            border: `1px solid ${styles.border}`,
                          }}
                        >
                          <span>{styles.icon}</span>
                          <span>{st.label}</span>
                        </span>
                      );
                    })}
                  </div>
                  {hasSteps ? (
                    <div
                      style={{
                        borderTop: '1px solid var(--border)',
                        paddingTop: 6,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 3,
                      }}
                    >
                      {editRowModal.row.steps!.map((s, si) => {
                        const trimmed = s.trim();
                        const color = trimmed.startsWith('✓')
                          ? '#15803d'
                          : trimmed.startsWith('⚠')
                            ? '#b45309'
                            : '#475569';
                        return (
                          <div key={si} style={{ color, fontWeight: trimmed.startsWith('✓') ? 600 : 400 }}>
                            {s}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                      Henüz pazaryeri araması çalıştırılmadı. &ldquo;Pazaryerinden Getir&rdquo; veya &ldquo;Tekrar Ara&rdquo; sonrasında ürünün geçtiği adımlar burada detaylı olarak listelenir.
                    </div>
                  )}
                </div>
              );
            })()}
            <div className="row">
              <div className="field" style={{ gridColumn: '1 / -1' }}>
                <label>Ürün Adı *</label>
                <input
                  required
                  value={editRowModal.row.name}
                  onChange={(e) =>
                    setEditRowModal({ ...editRowModal, row: { ...editRowModal.row, name: e.target.value } })
                  }
                />
              </div>
              <div className="field">
                <label>Barkod / Kod (boş bırakılabilir)</label>
                <input
                  className="mono"
                  value={editRowModal.row.code}
                  placeholder="Örn. EAN barkod veya boş bırakın"
                  onChange={(e) =>
                    setEditRowModal({ ...editRowModal, row: { ...editRowModal.row, code: e.target.value } })
                  }
                />
              </div>
              <div className="field">
                <label>Kod Tipi</label>
                <select
                  value={editRowModal.row.codeType}
                  onChange={(e) =>
                    setEditRowModal({ ...editRowModal, row: { ...editRowModal.row, codeType: e.target.value } })
                  }
                >
                  {Object.entries(BARCODE_TYPE_TR).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field">
                <label>Marka</label>
                <input
                  value={editRowModal.row.brandName ?? ''}
                  onChange={(e) =>
                    setEditRowModal({ ...editRowModal, row: { ...editRowModal.row, brandName: e.target.value } })
                  }
                />
              </div>
              <div className="field">
                <label>Kategori Yolu (› ile ayırın)</label>
                <SearchableCategoryPathInput
                  categories={catsQ.data ?? []}
                  value={
                    editRowModal.row.categoryPath?.length
                      ? editRowModal.row.categoryPath.join(' › ')
                      : editRowModal.row.categoryName ?? ''
                  }
                  onChange={(nextVal) => {
                    const segs = nextVal
                      .split(/[>›/]/)
                      .map((s) => s.trim())
                      .filter(Boolean);
                    setEditRowModal({
                      ...editRowModal,
                      row: {
                        ...editRowModal.row,
                        categoryPath: segs.length ? segs : undefined,
                        categoryName: segs[segs.length - 1] ?? '',
                      },
                    });
                  }}
                />
              </div>
              <div className="field">
                <label>Model Kodu</label>
                <input
                  value={editRowModal.row.model ?? ''}
                  onChange={(e) =>
                    setEditRowModal({ ...editRowModal, row: { ...editRowModal.row, model: e.target.value } })
                  }
                />
              </div>
              <div className="field">
                <label>Satış Yeri / Tedarikçi SKU</label>
                <input
                  className="mono"
                  value={editRowModal.row.supplierCode ?? editRowModal.row.sku ?? ''}
                  onChange={(e) =>
                    setEditRowModal({
                      ...editRowModal,
                      row: { ...editRowModal.row, supplierCode: e.target.value, sku: e.target.value },
                    })
                  }
                />
              </div>
              <div className="field">
                <label>Görsel URL</label>
                <input
                  value={editRowModal.row.imageUrl ?? ''}
                  onChange={(e) =>
                    setEditRowModal({ ...editRowModal, row: { ...editRowModal.row, imageUrl: e.target.value } })
                  }
                />
              </div>
              <div className="field">
                <label>Bu Satır İçin Kayıt Tipi</label>
                <select
                  value={editRowModal.row.initialStatus ?? batchOpts.defaultNewStatus}
                  onChange={(e) =>
                    setEditRowModal({
                      ...editRowModal,
                      row: { ...editRowModal.row, initialStatus: e.target.value as 'DRAFT' | 'ACTIVE' },
                    })
                  }
                >
                  <option value="DRAFT">Taslak (DRAFT)</option>
                  <option value="ACTIVE">Direkt Aktif Ürün (ACTIVE)</option>
                </select>
              </div>
              <div className="field" style={{ gridColumn: '1 / -1' }}>
                <label>Açıklama &amp; Açıklama Görselleri</label>
                <DescriptionEditor
                  rows={5}
                  value={editRowModal.row.description ?? ''}
                  onChange={(next) =>
                    setEditRowModal({ ...editRowModal, row: { ...editRowModal.row, description: next } })
                  }
                />
              </div>
            </div>
            <div style={{ marginTop: 8, padding: '8px 10px', border: '1px solid var(--border)', borderRadius: 6, background: 'var(--surface-subtle)' }}>
              <label style={{ display: 'block', marginBottom: 6 }}>Tanımlayıcı Özellikler</label>
              {editRowModal.row.attributes && Object.keys(editRowModal.row.attributes).length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                  {Object.entries(editRowModal.row.attributes).map(([k, v]) => (
                    <span key={k} className="badge" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
                      <strong>{k}:</strong> {v}
                      <button
                        type="button"
                        onClick={() => {
                          const next = { ...(editRowModal.row.attributes ?? {}) };
                          delete next[k];
                          setEditRowModal({ ...editRowModal, row: { ...editRowModal.row, attributes: next } });
                        }}
                        style={{ border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', fontSize: 13 }}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <input
                  value={editRowModal.attrKey}
                  onChange={(e) => setEditRowModal({ ...editRowModal, attrKey: e.target.value })}
                  placeholder="Özellik (ör. Renk)"
                  style={{ width: 160 }}
                />
                <input
                  value={editRowModal.attrVal}
                  onChange={(e) => setEditRowModal({ ...editRowModal, attrVal: e.target.value })}
                  placeholder="Değer (ör. Siyah)"
                  style={{ width: 180 }}
                />
                <button
                  type="button"
                  className="sm"
                  onClick={() => {
                    if (!editRowModal.attrKey.trim() || !editRowModal.attrVal.trim()) return;
                    setEditRowModal({
                      ...editRowModal,
                      attrKey: '',
                      attrVal: '',
                      row: {
                        ...editRowModal.row,
                        attributes: {
                          ...(editRowModal.row.attributes ?? {}),
                          [editRowModal.attrKey.trim()]: editRowModal.attrVal.trim(),
                        },
                      },
                    });
                  }}
                >
                  + Ekle
                </button>
              </div>
            </div>
            <div
              className="modal-actions"
              style={{
                position: 'sticky',
                bottom: -24,
                backgroundColor: 'var(--surface, #fff)',
                paddingTop: 12,
                paddingBottom: 4,
                marginTop: 16,
                borderTop: '1px solid var(--border)',
                zIndex: 2,
              }}
            >
              <button type="button" onClick={() => setEditRowModal(null)}>
                Vazgeç
              </button>
              <button className="primary">Değişiklikleri Satıra Kaydet</button>
            </div>
          </form>
        </div>
      )}

      {manualMergeModal && (
        <div className="modal-backdrop" onClick={() => setManualMergeModal(null)}>
          <div className="modal" style={{ maxWidth: 680 }} onClick={(e) => e.stopPropagation()}>
            <h2>🔗 Bilinen Aynı Ürünü Manuel Birleştir</h2>
            <p className="muted" style={{ fontSize: 13, marginTop: 0 }}>
              <strong>Seçili Satır #{manualMergeModal.row.rowNumbers[0]}:</strong> {manualMergeModal.row.name}{' '}
              ({manualMergeModal.row.code || manualMergeModal.row.sku || '—'})
            </p>
            <div
              style={{
                padding: '8px 12px',
                borderRadius: 6,
                background: '#fffbeb',
                border: '1px solid #fde68a',
                color: '#92400e',
                fontSize: 12.5,
                marginBottom: 12,
              }}
            >
              Otomatik isim tahmini devre dışıdır. Yalnızca iki ürünün birebir aynı fiziksel ürün olduğundan{' '}
              <strong>kesin eminseniz</strong> buradan aynı Alternatif Kod Çatısına (<code>TCH-ALT</code>) bağlayın.
            </div>

            <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
              <button
                type="button"
                className={manualMergeModal.tab === 'BATCH' ? 'primary sm' : 'sm'}
                onClick={() => setManualMergeModal({ ...manualMergeModal, tab: 'BATCH' })}
              >
                Bu Excel Listesindeki Başka Satırla Birleştir
              </button>
              <button
                type="button"
                className={manualMergeModal.tab === 'CATALOG' ? 'primary sm' : 'sm'}
                onClick={() => setManualMergeModal({ ...manualMergeModal, tab: 'CATALOG' })}
              >
                Mevcut Katalog Ürünü / Çatısı ile Birleştir
              </button>
            </div>

            {manualMergeModal.tab === 'BATCH' && (
              <div>
                <div className="field">
                  <label>Listede Ara (Satır no, ürün adı, EAN veya SKU)</label>
                  <input
                    autoFocus
                    value={manualMergeModal.batchQuery}
                    onChange={(e) => setManualMergeModal({ ...manualMergeModal, batchQuery: e.target.value })}
                    placeholder="Örn. FreeBuds veya 6925..."
                  />
                </div>
                <div style={{ maxHeight: 280, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 6 }}>
                  {rows
                    .map((cand, cIdx) => ({ cand, cIdx }))
                    .filter(({ cand, cIdx }) => {
                      if (cIdx === manualMergeModal.idx || cand.status === 'INVALID') return false;
                      const q = manualMergeModal.batchQuery.trim().toLowerCase();
                      if (!q) return true;
                      return (
                        cand.name.toLowerCase().includes(q) ||
                        cand.code.toLowerCase().includes(q) ||
                        (cand.sku ?? '').toLowerCase().includes(q) ||
                        cand.rowNumbers.some((n) => String(n).includes(q))
                      );
                    })
                    .slice(0, 40)
                    .map(({ cand }) => {
                      const targetRowNo = cand.rowNumbers[0];
                      return (
                        <div
                          key={`${targetRowNo}-${cand.name}`}
                          style={{
                            padding: '8px 12px',
                            borderBottom: '1px solid var(--border)',
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 10,
                          }}
                        >
                          <div style={{ fontSize: 12.5 }}>
                            <strong>#{targetRowNo}</strong> · {cand.name}
                            <div className="muted" style={{ fontSize: 11.5 }}>
                              EAN: {cand.code || '—'} · SKU: {cand.sku || '—'}
                              {cand.brandName ? ` · ${cand.brandName}` : ''}
                            </div>
                          </div>
                          <button
                            type="button"
                            className="sm primary"
                            onClick={() => {
                              setRows((prev) =>
                                prev.map((rowItem, i) => {
                                  if (i === manualMergeModal.idx) {
                                    return {
                                      ...rowItem,
                                      linkToEquivalenceGroupId: undefined,
                                      linkToEquivalenceVariantId: undefined,
                                      linkToEquivalenceRowNumber: targetRowNo,
                                      approved: true,
                                    };
                                  }
                                  if (rowItem.rowNumbers.includes(targetRowNo) && rowItem.status !== 'INVALID') {
                                    return { ...rowItem, approved: true };
                                  }
                                  return rowItem;
                                }),
                              );
                              setManualMergeModal(null);
                            }}
                          >
                            Bu Satırla Birleştir
                          </button>
                        </div>
                      );
                    })}
                </div>
              </div>
            )}

            {manualMergeModal.tab === 'CATALOG' && (
              <div>
                <div className="field">
                  <label>Katalogda Ara (Ürün adı, SKU veya Barkod)</label>
                  <input
                    autoFocus
                    value={manualMergeModal.catalogQuery}
                    onChange={(e) => {
                      const val = e.target.value;
                      setManualMergeModal({ ...manualMergeModal, catalogQuery: val });
                      searchCatalogForMerge(val);
                    }}
                    placeholder="En az 2 karakter yazın…"
                  />
                </div>
                {catalogSearchBusy && <div className="muted" style={{ fontSize: 12 }}>Aranıyor…</div>}
                <div style={{ maxHeight: 280, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 6 }}>
                  {catalogSearchResults.length === 0 ? (
                    <div className="muted" style={{ padding: 12, fontSize: 12.5 }}>
                      {manualMergeModal.catalogQuery.trim().length < 2
                        ? 'Katalogdaki bir ürünle birleştirmek için arama yapın.'
                        : 'Eşleşen katalog ürünü bulunamadı.'}
                    </div>
                  ) : (
                    catalogSearchResults.map((c) => (
                      <div
                        key={c.variantId}
                        style={{
                          padding: '8px 12px',
                          borderBottom: '1px solid var(--border)',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 10,
                        }}
                      >
                        <div style={{ fontSize: 12.5 }}>
                          <strong>{c.productName}</strong>
                          <div className="muted" style={{ fontSize: 11.5 }}>
                            {c.brandName ? `${c.brandName} · ` : ''}SKU: {c.sku}
                            {c.barcode ? ` · Barkod: ${c.barcode}` : ''}
                            {c.altCode ? ` · Çatı: ${c.altCode}` : ''}
                          </div>
                        </div>
                        <button
                          type="button"
                          className="sm primary"
                          onClick={() => {
                            updateRow(manualMergeModal.idx, {
                              linkToEquivalenceGroupId: c.equivalenceGroupId ?? undefined,
                              linkToEquivalenceVariantId: c.equivalenceGroupId ? undefined : c.variantId,
                              linkToEquivalenceRowNumber: undefined,
                              approved: true,
                            });
                            setManualMergeModal(null);
                          }}
                        >
                          {c.altCode ? `${c.altCode} Çatısına Bağla` : 'Bu Ürünle Birleştir'}
                        </button>
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            <div className="modal-actions" style={{ marginTop: 14 }}>
              <button type="button" onClick={() => setManualMergeModal(null)}>
                Kapat
              </button>
            </div>
          </div>
        </div>
      )}
        </>
      )}
    </>
  );
}
