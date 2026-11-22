import { FormEvent, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api, apiForm, tokens } from '../api';
import { DescriptionEditor } from '../components/RichDescription';
import { BARCODE_TYPE_TR, detectSupplierChannelClient, normalizeBarcode, STATUS_TR, SUPPLIER_CHANNEL_TR } from '../types';
import { resolveClientProductFallback } from '../utils/turkishCatalogFallback';

interface InspectResult {
  fileName: string;
  headers: string[];
  totalRows: number;
  sampleRows: Record<string, string>[];
  suggestedMapping: {
    nameCol?: string;
    codeCol?: string;
    qtyCol?: string;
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
  };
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

interface PotentialEquivalentCandidate {
  variantId: string;
  productId: string;
  productName: string;
  brandName: string;
  sku: string;
  primaryBarcode: string;
  sourceChannel: string | null;
  equivalenceGroupId: string | null;
  altCode: string | null;
  score: number;
}

interface PreviewRow {
  rowNumbers: number[];
  name: string;
  rawName?: string;
  code: string;
  originalCode?: string;
  codeType: string;
  qty: number;
  sku?: string;
  sku2?: string;
  supplierCode?: string;
  listPrice?: number;
  salePrice?: number;
  vatRate?: number;
  tags?: string[];
  brandName?: string;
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
  initialStatus?: 'DRAFT' | 'ACTIVE';
  approved?: boolean;
  status: 'MATCHED' | 'NEW_DRAFT' | 'SHARED_CONFLICT' | 'INVALID';
  action: 'USE_EXISTING' | 'CREATE_DRAFT';
  targetVariantId?: string;
  matchReason?: 'BARCODE' | 'SELLER_CODE' | 'SUPPLIER_ANCHOR';
  autoAbsorbNewBarcode?: boolean;
  matches: PreviewMatch[];
  potentialEquivalents?: PotentialEquivalentCandidate[];
  linkToEquivalenceGroupId?: string;
  linkToEquivalenceVariantId?: string;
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
    totalQty: number;
    effectiveChannel?: string;
  };
  rows: PreviewRow[];
}

interface CommitResult {
  createdProductsCount: number;
  linkedExistingCount: number;
  absorbedBarcodesCount?: number;
  linkedGroupsCount?: number;
  sharedBarcodeWarnings: { code: string; newProductName: string; sharedWith: string[] }[];
  createdProducts: { id: string; name: string; sku: string; code: string; codeType: string }[];
  batch?: { id: string; referenceNo: string; itemCount: number; totalExpectedQty: number };
}

export function CatalogImport() {
  const qc = useQueryClient();
  const [file, setFile] = useState<File | null>(null);
  const [inspect, setInspect] = useState<InspectResult | null>(null);
  const [mapping, setMapping] = useState({
    nameCol: '',
    codeCol: '',
    qtyCol: '',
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
  });
  const [preview, setPreview] = useState<PreviewResult | null>(null);
  const [rows, setRows] = useState<PreviewRow[]>([]);
  const [batchOpts, setBatchOpts] = useState({
    createBatch: true,
    referenceNo: '',
    supplierName: '',
    supplierChannel: 'OTHER',
    waybillNo: '',
    defaultSerialPolicy: 'REQUIRED',
    defaultNewStatus: 'DRAFT' as 'DRAFT' | 'ACTIVE',
  });
  const [result, setResult] = useState<CommitResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [enrichBusy, setEnrichBusy] = useState(false);
  const [enrichMode, setEnrichMode] = useState<'remaining' | 'fallback' | 'all' | 'trendyol_only'>('remaining');
  const [trendyolSummary, setTrendyolSummary] = useState<{
    total: number;
    found: number;
    notFound: number;
    notConfigured?: boolean;
  } | null>(null);
  const [hbLoading, setHbLoading] = useState(false);
  const [hbMsg, setHbMsg] = useState('');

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
  const [error, setError] = useState('');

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
      const res = await apiForm<InspectResult>('/catalog/import/inspect', fd);
      setInspect(res);
      setMapping({
        nameCol: res.suggestedMapping.nameCol ?? '',
        codeCol: res.suggestedMapping.codeCol ?? '',
        qtyCol: res.suggestedMapping.qtyCol ?? '',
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
      });
      if (res.suggestedSupplierChannel && res.suggestedSupplierChannel !== 'OTHER') {
        const defaultName =
          res.suggestedSupplierChannel === 'AMAZON'
            ? 'Amazon'
            : res.suggestedSupplierChannel === 'HEPSIBURADA'
              ? 'Hepsiburada'
              : res.suggestedSupplierChannel === 'TRENDYOL'
                ? 'Trendyol'
                : '';
        setBatchOpts((prev) => ({
          ...prev,
          supplierChannel: res.suggestedSupplierChannel!,
          supplierName: prev.supplierName.trim() ? prev.supplierName : defaultName,
        }));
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
      const fd = new FormData();
      fd.append('file', file);
      fd.append(
        'mapping',
        JSON.stringify({
          nameCol: mapping.nameCol,
          codeCol: mapping.codeCol || undefined,
          qtyCol: mapping.qtyCol,
          codeTypeCol: mapping.codeTypeCol || undefined,
          skuCol: mapping.skuCol || undefined,
          sku2Col: mapping.sku2Col || undefined,
          supplierCodeCol: mapping.supplierCodeCol || undefined,
          listPriceCol: mapping.listPriceCol || undefined,
          salePriceCol: mapping.salePriceCol || undefined,
          vatRateCol: mapping.vatRateCol || undefined,
          tagsCol: mapping.tagsCol || undefined,
          brandCol: mapping.brandCol || undefined,
          categoryCol: mapping.categoryCol || undefined,
        }),
      );
      if (batchOpts.supplierName.trim()) fd.append('supplierName', batchOpts.supplierName.trim());
      if (batchOpts.supplierChannel) fd.append('supplierChannel', batchOpts.supplierChannel);
      const res = await apiForm<PreviewResult>('/catalog/import/preview', fd);
      setPreview(res);
      setRows(
        res.rows.map((r) => {
          const fallback = resolveClientProductFallback({
            code: r.code || r.sku || r.supplierCode,
            rawName: r.name,
            brand: r.brandName,
            category: r.categoryName,
          });
          return {
            ...r,
            rawName: r.name,
            name: fallback?.name && (r.name.length <= 40 || fallback.name.length > r.name.length) ? fallback.name : r.name,
            brandName: fallback?.brand && fallback.brand !== 'Genel' ? fallback.brand : r.brandName,
            model: fallback?.model || r.model,
            categoryPath: fallback?.categoryPath || r.categoryPath,
            description: fallback?.description || r.description,
            originalCode: r.code,
            approved: r.status !== 'INVALID' && r.action === 'USE_EXISTING',
          };
        }),
      );
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const handleEnrichNewRows = async (mode: 'remaining' | 'fallback' | 'all' | 'trendyol_only' = 'remaining') => {
    const allDrafts = rows
      .map((r, idx) => ({ r, idx }))
      .filter(({ r }) => r.status !== 'INVALID' && r.action === 'CREATE_DRAFT');
    const pendingDrafts = allDrafts.filter(({ r }) => !r.enrichmentSource || r.enrichmentSource === 'Bulunamadı');
    const targets =
      mode === 'all'
        ? allDrafts
        : mode === 'trendyol_only'
          ? (pendingDrafts.length > 0 ? pendingDrafts : allDrafts)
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
              const rowHasNumericBarcode = /^\d{8,14}$/.test(normRowCode);
              const sameExceptLeadingZero =
                hitCode && hitCode.replace(/^0+/, '') === normRowCode.replace(/^0+/, '');
              // Excel'de zaten sayısal EAN barkodu varsa (özellikle satıcı stok kodundan bulunduğunda) barkodu değiştirme
              const nextCode =
                !rowHasNumericBarcode && hitCode && !sameExceptLeadingZero ? hitCode : normRowCode;
              const extraWarnings: string[] = [];
              if (hit.isForeignSource) {
                extraWarnings.push('Yabancı kaynak (İngilizce) — kontrol ve Türkçeleştirme önerilir');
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
                codeType: hit.barcode && /^\d{8,14}$/.test(nextCode) ? 'EAN' : row.codeType,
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
        const rowHasNumericBarcode = /^\d{8,14}$/.test(normRowCode);
        const nextCode = !rowHasNumericBarcode && hitCode ? hitCode : normRowCode;
        updateRow(idx, {
          name: hit.name || r.name,
          code: nextCode,
          codeType: hit.barcode && /^\d{8,14}$/.test(nextCode) ? 'EAN' : r.codeType,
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
      const nextCode = data.barcode && data.barcode.trim() ? normalizeBarcode(data.barcode) : normalizeBarcode(curRow.code);
      updateRow(urlModal.idx, {
        name: data.name || curRow.name,
        code: nextCode,
        codeType: data.barcode && /^\d{8,14}$/.test(nextCode) ? 'EAN' : curRow.codeType,
        description: data.description,
        imageUrl: data.imageUrl,
        images: data.images,
        sourceUrl: data.sourceUrl ?? urlModal.url,
        brandName: data.brandName || curRow.brandName,
        categoryPath: data.categoryPath,
        categoryName: data.categoryPath?.length ? data.categoryPath[data.categoryPath.length - 1] : curRow.categoryName,
        enrichmentSource: data.source,
        approved: true,
      });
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
    setBusy(true);
    setError('');
    try {
      const res = await api<CommitResult>('/catalog/import/commit', {
        method: 'POST',
        body: JSON.stringify({
          rows: validRows.map((r) => ({
            name: r.name,
            code: r.code,
            codeType: r.codeType,
            qty: r.qty,
            action: r.action,
            targetVariantId: r.action === 'USE_EXISTING' ? r.targetVariantId : undefined,
            sku: r.sku,
            sku2: r.sku2,
            supplierCode: r.supplierCode,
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
            enrichmentSource: r.enrichmentSource,
            intelReviewPending: Boolean(r.enrichmentSource?.includes('Türkçe Katalog Zekası')),
            linkToEquivalenceGroupId: r.linkToEquivalenceGroupId,
            linkToEquivalenceVariantId: r.linkToEquivalenceVariantId,
          })),
          createBatch: batchOpts.createBatch,
          referenceNo: batchOpts.referenceNo || undefined,
          supplierName: batchOpts.supplierName || undefined,
          supplierChannel: batchOpts.supplierChannel || undefined,
          waybillNo: batchOpts.waybillNo || undefined,
          sourceFile: file?.name,
          defaultSerialPolicy: batchOpts.defaultSerialPolicy,
          defaultNewStatus: batchOpts.defaultNewStatus,
        }),
      });
      setResult(res);
      qc.invalidateQueries({ queryKey: ['products'] });
      qc.invalidateQueries({ queryKey: ['purchase-batches'] });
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
        rows: rows.map((r) => ({
          rowNumbers: r.rowNumbers,
          rawName: r.rawName,
          name: r.name,
          code: r.code,
          qty: r.qty,
          sku: r.sku,
          brandName: r.brandName,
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
        })),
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

  const sortedPreviewRows = rows
    .map((r, originalIdx) => ({ r, originalIdx }))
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
          <h1>Excel / CSV İçe Aktarım</h1>
          <p className="page-subtitle">
            Satın alma listesinden taslak ürün kartları oluşturun, mağaza kodlarını eşleyin ve alım partisi açın
          </p>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button
            type="button"
            onClick={handleSyncHbCategories}
            disabled={hbLoading}
            title="Hepsiburada API'sinden kategori ağacını çeker ve sisteme eşitler"
            style={{ background: 'linear-gradient(135deg, #ff6000 0%, #e05300 100%)', color: '#fff', border: 'none' }}
          >
            {hbLoading ? '⏳ HB Ağacı Eşitleniyor…' : '🌳 HB Kategori Ağacını Eşitle'}
          </button>
          <button
            type="button"
            onClick={handleAssignHbCategories}
            disabled={hbLoading}
            title="Sistemdeki ürünlere Hepsiburada kategori ağacından yaprak kategorileri otomatik atar"
            style={{ background: '#2563eb', color: '#fff', border: 'none' }}
          >
            {hbLoading ? '⏳ Kategoriler Atanıyor…' : '🎯 Ürünlere HB Kategorisi Ata'}
          </button>
          <Link to="/urunler">
            <button type="button">← Ürün Kataloğu</button>
          </Link>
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

      {result && (
        <div className="card">
          <div className="ok-banner">
            <strong>İçe aktarım tamamlandı:</strong> {result.createdProductsCount} yeni taslak ürün kartı oluşturuldu,{' '}
            {result.linkedExistingCount} satır mevcut ürünlerle eşleştirildi
            {(result.absorbedBarcodesCount ?? 0) > 0 && `, ${result.absorbedBarcodesCount} farklı EAN aynı tedarikçi kartına otomatik eklendi`}
            {(result.linkedGroupsCount ?? 0) > 0 && `, ${result.linkedGroupsCount} satır Alternatif Kod (TCH-ALT) çatısına bağlandı`}.
            {result.batch && (
              <>
                {' '}
                Alım partisi açıldı: <strong>{result.batch.referenceNo}</strong> ({result.batch.totalExpectedQty} adet bekleniyor).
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

          <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
            <Link to="/urunler">
              <button className="primary">Ürün Kataloğuna Git</button>
            </Link>
            {result.batch && (
              <Link to="/alim-partileri">
                <button>Alım Partilerini Görüntüle</button>
              </Link>
            )}
          </div>
        </div>
      )}

      {!result && (
        <form className="card flush" onSubmit={handleInspect}>
          <div className="card-header">
            <h2>1. Dosya Seçimi (.xlsx veya .csv)</h2>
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
            <p className="muted" style={{ fontSize: 12.5, margin: '8px 0 0' }}>
              Baştaki sıfırlar (örn. 0195…) metin olarak korunur. Barkodu olmayan ürünlerde Amazon ASIN/FNSKU veya Hepsiburada kodu kullanılabilir.
            </p>
          </div>
        </form>
      )}

      {inspect && !result && (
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

      {preview && !result && (
        <>
          <div className="stats-grid">
            <div className="stat-box">
              <div className="stat-label">Toplam Kalem</div>
              <div className="stat-value">{preview.summary.totalRows}</div>
            </div>
            <div className="stat-box">
              <div className="stat-label">Mevcut Eşleşen</div>
              <div className="stat-value">{preview.summary.matchedCount}</div>
            </div>
            <div className="stat-box">
              <div className="stat-label">Yeni Taslak Kart</div>
              <div className="stat-value">{preview.summary.newDraftCount}</div>
            </div>
            <div className="stat-box">
              <div className="stat-label">Ortak Barkod</div>
              <div className="stat-value">{preview.summary.sharedConflictCount}</div>
            </div>
            <div className="stat-box">
              <div className="stat-label">Hatalı Satır</div>
              <div className="stat-value">{preview.summary.errorCount}</div>
            </div>
            <div className="stat-box">
              <div className="stat-label">Toplam Beklenen Adet</div>
              <div className="stat-value">{preview.summary.totalQty}</div>
            </div>
          </div>

          <div className="card flush">
            <div className="card-header">
              <h2>3. Alım Partisi ve Onay Ayarları</h2>
            </div>
            <div style={{ padding: '18px 20px' }}>
              <div style={{ marginBottom: 14 }}>
                <label className="check-inline">
                  <input
                    type="checkbox"
                    checked={batchOpts.createBatch}
                    onChange={(e) => setBatchOpts({ ...batchOpts, createBatch: e.target.checked })}
                  />
                  <strong>Alım Partisi (Beklenen Liste) Oluştur</strong> — stok adetleri beklenen kabul listesine yazılsın
                </label>
              </div>
              <div className="row">
                {batchOpts.createBatch && (
                  <>
                    <div className="field">
                      <label>Parti Referans No (Boş bırakılırsa otomatik üretilir)</label>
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
                      <label>İrsaliye No (Opsiyonel)</label>
                      <input
                        value={batchOpts.waybillNo}
                        onChange={(e) => setBatchOpts({ ...batchOpts, waybillNo: e.target.value })}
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
              <h2>Önizleme Tablosu</h2>
              {(() => {
                const draftRows = rows.filter((r) => r.status !== 'INVALID' && r.action === 'CREATE_DRAFT');
                const pendingRows = draftRows.filter((r) => !r.enrichmentSource || r.enrichmentSource === 'Bulunamadı');
                const fallbackRows = draftRows.filter(
                  (r) => r.enrichmentSource && r.enrichmentSource.includes('Türkçe Katalog Zekası'),
                );
                const doneCount = draftRows.length - pendingRows.length;
                return (
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    {draftRows.length > 0 && pendingRows.length > 0 && (
                      <button
                        type="button"
                        disabled={enrichBusy || busy}
                        onClick={() => handleEnrichNewRows('remaining')}
                      >
                        {enrichBusy && enrichMode !== 'trendyol_only'
                          ? `Kuyruk İşleniyor (${enrichProgress ? `${enrichProgress.done}/${enrichProgress.total}` : '…'})`
                          : doneCount > 0
                            ? `Kalan Ürünleri Getir (${pendingRows.length} / ${draftRows.length})`
                            : `Yeni Ürünleri Pazaryerinden Getir (${pendingRows.length})`}
                      </button>
                    )}
                    {enrichBusy && (
                      <button
                        type="button"
                        onClick={() => {
                          enrichPauseRef.current = true;
                        }}
                      >
                        Duraklat
                      </button>
                    )}
                    {!enrichBusy && draftRows.length > 0 && pendingRows.length === 0 && (
                      <>
                        <span className="badge ACTIVE" style={{ fontSize: 12 }}>
                          ✓ Tümü Getirildi ({draftRows.length})
                        </span>
                        {fallbackRows.length > 0 && (
                          <button
                            type="button"
                            className="sm"
                            disabled={busy}
                            onClick={() => handleEnrichNewRows('fallback')}
                            title="Türkçe Katalog Zekası ile doldurulan satırları pazaryerlerinden tekrar sorgula"
                          >
                            Zeka ile Doldurulanları Tekrar Tara ({fallbackRows.length})
                          </button>
                        )}
                        <button
                          type="button"
                          className="sm"
                          disabled={busy}
                          onClick={() => handleEnrichNewRows('all')}
                        >
                          Tümünü Yeniden Tara
                        </button>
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
                    <th style={{ width: '31%' }}>Ürün Bilgisi (Ad, Kategori, Görsel)</th>
                    <th style={{ width: '17%' }}>Kod &amp; Tip</th>
                    <th style={{ width: '7%' }}>Adet</th>
                    <th style={{ width: '22%' }}>İşlem / Eşleştirme</th>
                    <th style={{ width: '16%' }}>Durum &amp; Link</th>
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
                          <label style={{ display: 'flex', alignItems: 'center', gap: 4, cursor: 'pointer', fontSize: 12 }}>
                            <input
                              type="checkbox"
                              checked={Boolean(r.approved)}
                              onChange={(e) => updateRow(idx, { approved: e.target.checked })}
                            />
                            <span>{r.rowNumbers.join(',')}</span>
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
                                style={{ width: 52, height: 52, objectFit: 'contain', borderRadius: 6, border: '1px solid var(--border)', background: '#fff' }}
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
                          <div>
                            <div style={{ fontWeight: 500 }}>{r.name}</div>
                            {(r.categoryPath?.length || r.brandName || r.model) && (
                              <div className="muted" style={{ fontSize: 11.5, marginTop: 2 }}>
                                {r.brandName ? `${r.brandName} · ` : ''}
                                {r.model ? `Model: ${r.model} · ` : ''}
                                {r.categoryPath?.length ? r.categoryPath.join(' › ') : r.categoryName}
                              </div>
                            )}
                            {r.description && (
                              <div className="muted" style={{ fontSize: 11, marginTop: 2, lineHeight: 1.35 }}>
                                {r.description.slice(0, 160)}{r.description.length > 160 ? '…' : ''}
                              </div>
                            )}
                            {r.attributes && Object.keys(r.attributes).length > 0 && (
                              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginTop: 4 }}>
                                {Object.entries(r.attributes).slice(0, 8).map(([k, v]) => (
                                  <span key={k} className="badge neutral" style={{ fontSize: 10.5, padding: '1px 5px' }}>
                                    {k}: {v}
                                  </span>
                                ))}
                              </div>
                            )}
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
                        <strong>{r.qty}</strong>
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
                            {(r.potentialEquivalents?.length ?? 0) > 0 && (
                              <div
                                style={{
                                  padding: 6,
                                  borderRadius: 6,
                                  background: '#eef2ff',
                                  border: '1px solid #c7d2fe',
                                  fontSize: 11.5,
                                }}
                              >
                                <div style={{ fontWeight: 700, color: '#3730a3', marginBottom: 4 }}>
                                  🔗 Olası Aynı Ürün (Alternatif Kod Çatısı):
                                </div>
                                <select
                                  value={
                                    r.linkToEquivalenceGroupId
                                      ? `GRP:${r.linkToEquivalenceGroupId}`
                                      : r.linkToEquivalenceVariantId
                                        ? `VAR:${r.linkToEquivalenceVariantId}`
                                        : ''
                                  }
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    if (!val) {
                                      updateRow(idx, {
                                        linkToEquivalenceGroupId: undefined,
                                        linkToEquivalenceVariantId: undefined,
                                      });
                                    } else if (val.startsWith('GRP:')) {
                                      updateRow(idx, {
                                        linkToEquivalenceGroupId: val.slice(4),
                                        linkToEquivalenceVariantId: undefined,
                                        approved: true,
                                      });
                                    } else if (val.startsWith('VAR:')) {
                                      updateRow(idx, {
                                        linkToEquivalenceGroupId: undefined,
                                        linkToEquivalenceVariantId: val.slice(4),
                                        approved: true,
                                      });
                                    }
                                  }}
                                  style={{ fontSize: 11.5, width: '100%' }}
                                >
                                  <option value="">Ayrı ürün olarak kalsın (birleştirme)</option>
                                  {r.potentialEquivalents!.map((pe) => (
                                    <option
                                      key={pe.variantId}
                                      value={pe.equivalenceGroupId ? `GRP:${pe.equivalenceGroupId}` : `VAR:${pe.variantId}`}
                                    >
                                      {pe.altCode ? `[${pe.altCode}]` : '[Yeni TCH-ALT Aç]'} {pe.productName.slice(0, 32)} (
                                      {pe.sourceChannel ? SUPPLIER_CHANNEL_TR[pe.sourceChannel] : pe.primaryBarcode} · %{pe.score})
                                    </option>
                                  ))}
                                </select>
                              </div>
                            )}
                          </div>
                        )}
                      </td>
                      <td style={{ fontSize: 12, wordBreak: 'break-word' }}>
                        {r.enrichmentSource && (
                          <span
                            className={`badge ${r.confidence === 'HIGH' ? 'ACTIVE' : 'DRAFT'}`}
                            style={{ fontSize: 10.5, marginBottom: 4, display: 'inline-flex' }}
                            title={r.steps?.join('\n')}
                          >
                            {r.confidence === 'CONFLICT'
                              ? `Çakışma! (${r.enrichmentSource})`
                              : r.isForeignSource
                                ? `Yabancı (EN) · ${r.enrichmentSource}`
                                : r.enrichmentSource}
                          </span>
                        )}
                        {r.error && <div style={{ color: 'var(--danger)' }}>{r.error}</div>}
                        {r.warnings.map((w, wi) => (
                          <div key={wi} style={{ color: 'var(--warn)' }}>
                            {w}
                          </div>
                        ))}
                        {r.status !== 'INVALID' && r.action === 'CREATE_DRAFT' && (
                          <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap', marginTop: 4 }}>
                            <button
                              type="button"
                              className="sm"
                              onClick={() => setEditRowModal({ idx, row: { ...r }, attrKey: '', attrVal: '' })}
                            >
                              Detay / Düzenle
                            </button>
                            <button
                              type="button"
                              className="sm"
                              disabled={enrichBusy || busy}
                              onClick={() => handleEnrichSingleRow(idx)}
                              title="Bu satırı mevcut barkod veya ürün adıyla pazaryerinde tekrar ara"
                            >
                              Tekrar Ara
                            </button>
                            <button
                              type="button"
                              className="sm"
                              onClick={() => setUrlModal({ idx, url: r.sourceUrl ?? '' })}
                            >
                              Linkten Çek
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}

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
            {editRowModal.row.steps && editRowModal.row.steps.length > 0 && (
              <div style={{ marginBottom: 12, padding: '8px 10px', borderRadius: 6, background: 'var(--surface-subtle)', border: '1px solid var(--border)', fontSize: 12 }}>
                {editRowModal.row.steps.map((s, si) => (
                  <div key={si}>{s}</div>
                ))}
              </div>
            )}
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
                <input
                  value={
                    editRowModal.row.categoryPath?.length
                      ? editRowModal.row.categoryPath.join(' › ')
                      : editRowModal.row.categoryName ?? ''
                  }
                  onChange={(e) => {
                    const segs = e.target.value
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
    </>
  );
}
