import { useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { CategoryNode } from '../types';
import { SearchableCategorySelect } from './SearchableCategorySelect';

export type MappingChannel = 'TRENDYOL' | 'HEPSIBURADA' | 'N11' | 'IDEFIX' | 'AMAZON';

export interface MappingAccountSummary {
  id: string;
  channel: MappingChannel;
  storeName: string;
  isActive?: boolean;
}

interface ExternalCategoryRow {
  externalCategoryId: string;
  name: string;
  path: string;
  isLeaf: boolean;
}

interface ExternalAttributeRow {
  externalAttributeId: string;
  name: string;
  isRequired: boolean;
  allowCustomValue?: boolean;
  values?: Array<{ id: string; name: string }>;
}

interface CategoryMappingRow {
  id: string;
  channel: MappingChannel;
  categoryId: string;
  externalCategoryId: string;
  externalCategoryPath: string;
  shipmentTemplate?: string | null;
  preparingDay: number;
  category: { id: string; name: string };
  attributeMappings: Array<{
    id: string;
    externalAttributeId: string;
    externalAttributeName: string;
    isRequired: boolean;
    erpAttributeKey?: string | null;
    defaultValue?: string | null;
  }>;
}

interface AttrDraft {
  erpAttributeKey: string;
  defaultValue: string;
}

interface Props {
  accounts: MappingAccountSummary[];
  canManage: boolean;
  onSuccess: (message: string) => void;
  onError: (message: string) => void;
}

export function MarketplaceCategoryMappingStudio({
  accounts,
  canManage,
  onSuccess,
  onError,
}: Props) {
  const qc = useQueryClient();
  const studioTopRef = useRef<HTMLDivElement>(null);

  const [selectedAccountId, setSelectedAccountId] = useState('');
  const [erpCategoryId, setErpCategoryId] = useState('');
  const [extCatSearch, setExtCatSearch] = useState('');
  const [extCatQueryTrigger, setExtCatQueryTrigger] = useState('');
  const [onlyLeafCategories, setOnlyLeafCategories] = useState(false);
  const [selectedExtCat, setSelectedExtCat] = useState<ExternalCategoryRow | null>(null);

  const [shipmentTemplate, setShipmentTemplate] = useState('1');
  const [preparingDay, setPreparingDay] = useState('3');
  const [attrDraftById, setAttrDraftById] = useState<Record<string, AttrDraft>>({});
  const [attrViewFilter, setAttrViewFilter] = useState<'required' | 'all'>('required');
  const [attrSearch, setAttrSearch] = useState('');

  const [savedSearch, setSavedSearch] = useState('');
  const [savedChannelFilter, setSavedChannelFilter] = useState('');

  const effectiveAccountId = selectedAccountId || accounts[0]?.id || '';
  const selectedAccount = accounts.find((a) => a.id === effectiveAccountId) ?? null;

  const erpCategoriesQ = useQuery({
    queryKey: ['mp-erp-categories'],
    queryFn: () => api<CategoryNode[]>('/catalog/categories'),
  });

  const categoryMappingsQ = useQuery({
    queryKey: ['mp-category-mappings'],
    queryFn: () => api<CategoryMappingRow[]>('/marketplace/mappings/categories'),
  });

  const extCategoriesQ = useQuery({
    queryKey: ['mp-ext-categories', effectiveAccountId, extCatQueryTrigger],
    queryFn: () =>
      api<ExternalCategoryRow[]>(
        `/marketplace/accounts/${effectiveAccountId}/external-categories${
          extCatQueryTrigger ? `?search=${encodeURIComponent(extCatQueryTrigger)}` : ''
        }`,
      ),
    enabled: Boolean(effectiveAccountId) && Boolean(extCatQueryTrigger),
  });

  const extAttrsQ = useQuery({
    queryKey: ['mp-ext-attrs', effectiveAccountId, selectedExtCat?.externalCategoryId],
    queryFn: () =>
      api<ExternalAttributeRow[]>(
        `/marketplace/accounts/${effectiveAccountId}/external-categories/${encodeURIComponent(
          selectedExtCat!.externalCategoryId,
        )}/attributes`,
      ),
    enabled: Boolean(effectiveAccountId) && Boolean(selectedExtCat),
  });

  const erpCategoriesById = useMemo(() => {
    const map = new Map<string, CategoryNode>();
    for (const c of erpCategoriesQ.data ?? []) {
      map.set(c.id, c);
    }
    return map;
  }, [erpCategoriesQ.data]);

  const existingMappingForSelection = useMemo(() => {
    if (!selectedAccount || !erpCategoryId) return null;
    return (
      (categoryMappingsQ.data ?? []).find(
        (m) => m.channel === selectedAccount.channel && m.categoryId === erpCategoryId,
      ) ?? null
    );
  }, [categoryMappingsQ.data, selectedAccount, erpCategoryId]);

  const filteredExtCategories = useMemo(() => {
    const raw = extCategoriesQ.data ?? [];
    return onlyLeafCategories ? raw.filter((c) => c.isLeaf) : raw;
  }, [extCategoriesQ.data, onlyLeafCategories]);

  const requiredAttrs = useMemo(
    () => (extAttrsQ.data ?? []).filter((a) => a.isRequired),
    [extAttrsQ.data],
  );

  const requiredReadyCount = useMemo(() => {
    return requiredAttrs.filter((a) => {
      const d = attrDraftById[a.externalAttributeId];
      return Boolean(d?.erpAttributeKey?.trim() || d?.defaultValue?.trim());
    }).length;
  }, [requiredAttrs, attrDraftById]);

  const visibleAttrs = useMemo(() => {
    const all = extAttrsQ.data ?? [];
    const base = attrViewFilter === 'required' ? all.filter((a) => a.isRequired) : all;
    const q = attrSearch.trim().toLocaleLowerCase('tr-TR');
    if (!q) return base;
    return base.filter(
      (a) =>
        a.name.toLocaleLowerCase('tr-TR').includes(q) ||
        a.externalAttributeId.toLowerCase().includes(q),
    );
  }, [extAttrsQ.data, attrViewFilter, attrSearch]);

  const filteredSavedMappings = useMemo(() => {
    const q = savedSearch.trim().toLocaleLowerCase('tr-TR');
    return (categoryMappingsQ.data ?? []).filter((cm) => {
      if (savedChannelFilter && cm.channel !== savedChannelFilter) return false;
      if (!q) return true;
      return (
        cm.category.name.toLocaleLowerCase('tr-TR').includes(q) ||
        cm.externalCategoryPath.toLocaleLowerCase('tr-TR').includes(q) ||
        cm.externalCategoryId.toLowerCase().includes(q) ||
        cm.channel.toLowerCase().includes(q)
      );
    });
  }, [categoryMappingsQ.data, savedSearch, savedChannelFilter]);

  function handleSelectErpCategory(nextId: string) {
    setErpCategoryId(nextId);
    const cat = erpCategoriesById.get(nextId);
    if (cat?.name) {
      setExtCatSearch(cat.name);
    }
  }

  function loadMappingIntoEditor(cm: CategoryMappingRow) {
    const matchingAccount = accounts.find((a) => a.channel === cm.channel);
    if (matchingAccount) {
      setSelectedAccountId(matchingAccount.id);
    }
    setErpCategoryId(cm.categoryId);
    setSelectedExtCat({
      externalCategoryId: cm.externalCategoryId,
      name: cm.externalCategoryPath.split('>').pop()?.trim() || cm.externalCategoryPath,
      path: cm.externalCategoryPath,
      isLeaf: true,
    });
    setExtCatSearch(cm.category.name);
    setShipmentTemplate(cm.shipmentTemplate || '1');
    setPreparingDay(String(cm.preparingDay || 3));
    const drafts: Record<string, AttrDraft> = {};
    for (const am of cm.attributeMappings) {
      drafts[am.externalAttributeId] = {
        erpAttributeKey: am.erpAttributeKey || '',
        defaultValue: am.defaultValue || '',
      };
    }
    setAttrDraftById(drafts);
    setAttrSearch('');
    studioTopRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  const saveCategoryMappingMut = useMutation({
    mutationFn: async () => {
      if (!selectedAccount || !erpCategoryId || !selectedExtCat) {
        throw new Error('Mağaza, ERP kategorisi ve pazaryeri kategorisi seçilmelidir.');
      }
      const savedCat = await api<CategoryMappingRow>('/marketplace/mappings/categories', {
        method: 'POST',
        body: JSON.stringify({
          channel: selectedAccount.channel,
          categoryId: erpCategoryId,
          externalCategoryId: selectedExtCat.externalCategoryId,
          externalCategoryPath: selectedExtCat.path,
          shipmentTemplate: shipmentTemplate.trim() || undefined,
          preparingDay: Number(preparingDay) || 3,
        }),
      });
      if (extAttrsQ.data && extAttrsQ.data.length > 0) {
        await api(`/marketplace/mappings/categories/${savedCat.id}/attributes`, {
          method: 'PUT',
          body: JSON.stringify({
            items: extAttrsQ.data.map((a) => {
              const draft = attrDraftById[a.externalAttributeId];
              const rawDefault = draft?.defaultValue?.trim() || '';
              let normalizedDefault = rawDefault || undefined;
              let valueMapJson: Record<string, string> | undefined;
              if (rawDefault && a.values && a.values.length > 0) {
                const matched = a.values.find(
                  (v) => v.name.trim().toLocaleLowerCase('tr-TR') === rawDefault.toLocaleLowerCase('tr-TR'),
                );
                if (matched) {
                  normalizedDefault = matched.name;
                  valueMapJson = { [matched.name]: String(matched.id) };
                }
              }
              return {
                externalAttributeId: a.externalAttributeId,
                externalAttributeName: a.name,
                isRequired: a.isRequired,
                erpAttributeKey: draft?.erpAttributeKey?.trim() || undefined,
                defaultValue: normalizedDefault,
                valueMapJson,
              };
            }),
          }),
        });
      }
      return savedCat;
    },
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['mp-category-mappings'] });
      onSuccess('Kategori ve özellik eşleştirmesi kaydedildi.');
    },
    onError: (e: Error) => onError(e.message),
  });

  const step1Done = Boolean(effectiveAccountId && erpCategoryId);
  const step2Done = Boolean(selectedExtCat);
  const step3Ready =
    step1Done &&
    step2Done &&
    (requiredAttrs.length === 0 || requiredReadyCount === requiredAttrs.length);

  return (
    <div style={{ display: 'grid', gap: 16 }}>
      <div
        ref={studioTopRef}
        className="card"
        style={{ marginBottom: 0, overflow: 'visible' }}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'flex-start',
            flexWrap: 'wrap',
            gap: 12,
            marginBottom: 16,
          }}
        >
          <div>
            <h3 style={{ margin: 0 }}>ERP Kategorisi → Pazaryeri Kategori &amp; Özellik Eşleştirme</h3>
            <p className="muted" style={{ fontSize: 12.5, margin: '4px 0 0' }}>
              3 adımda ERP kategorisini kanal kategorisine bağlayın; Mod B ürün açılışında otomatik kullanılır.
            </p>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <span className={`badge ${step1Done ? 'ok' : 'neutral'}`}>
              1. Kanal &amp; ERP {step1Done ? '✓' : ''}
            </span>
            <span className={`badge ${step2Done ? 'ok' : 'neutral'}`}>
              2. Pazaryeri Kategorisi {step2Done ? '✓' : ''}
            </span>
            <span
              className={`badge ${
                !step2Done
                  ? 'neutral'
                  : requiredAttrs.length === 0 || requiredReadyCount === requiredAttrs.length
                    ? 'ok'
                    : 'warn'
              }`}
            >
              3. Zorunlu Özellik ({requiredReadyCount}/{requiredAttrs.length})
            </span>
          </div>
        </div>

        {/* ADIM 1 */}
        <div className="sub-card" style={{ marginBottom: 14, overflow: 'visible' }}>
          <div style={{ fontWeight: 600, fontSize: 13.5, marginBottom: 10 }}>
            Adım 1 · Mağaza ve ERP Kategorisi Seçimi
          </div>
          <div className="row" style={{ alignItems: 'start' }}>
            <div className="field" style={{ marginBottom: 0 }}>
              <label>Mağaza / Kanal *</label>
              <select
                value={effectiveAccountId}
                onChange={(e) => {
                  setSelectedAccountId(e.target.value);
                  setSelectedExtCat(null);
                  setExtCatQueryTrigger('');
                }}
              >
                {accounts.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.channel} — {a.storeName}
                  </option>
                ))}
              </select>
            </div>
            <div className="field" style={{ marginBottom: 0 }}>
              <label>ERP Kategorisi (Yazarak Ara) *</label>
              <SearchableCategorySelect
                categories={erpCategoriesQ.data ?? []}
                value={erpCategoryId}
                onChange={handleSelectErpCategory}
                disabled={erpCategoriesQ.isLoading}
              />
            </div>
          </div>

          {existingMappingForSelection && (
            <div
              style={{
                marginTop: 12,
                padding: '8px 12px',
                borderRadius: 8,
                background: 'var(--accent-soft)',
                border: '1px solid #bfdbfe',
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                flexWrap: 'wrap',
                gap: 8,
                fontSize: 12.5,
              }}
            >
              <span>
                Bu ERP kategorisi <strong>{existingMappingForSelection.channel}</strong> kanalında{' '}
                <code>{existingMappingForSelection.externalCategoryId}</code> (
                {existingMappingForSelection.externalCategoryPath}) ile eşleştirilmiş.
              </span>
              <button
                type="button"
                className="sm"
                onClick={() => loadMappingIntoEditor(existingMappingForSelection)}
              >
                Mevcut Eşleştirmeyi Yükle
              </button>
            </div>
          )}
        </div>

        {/* ADIM 2 */}
        <div className="sub-card" style={{ marginBottom: 14 }}>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 8,
              marginBottom: 10,
            }}
          >
            <div style={{ fontWeight: 600, fontSize: 13.5 }}>
              Adım 2 · Pazaryeri Kategorisi Ara &amp; Seç
            </div>
            <label className="check-inline" style={{ margin: 0, fontSize: 12.5, fontWeight: 500 }}>
              <input
                type="checkbox"
                checked={onlyLeafCategories}
                onChange={(e) => setOnlyLeafCategories(e.target.checked)}
              />
              <span>Sadece Yaprak Kategoriler (✓)</span>
            </label>
          </div>

          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <input
              value={extCatSearch}
              onChange={(e) => setExtCatSearch(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && effectiveAccountId && !extCategoriesQ.isFetching) {
                  e.preventDefault();
                  setExtCatQueryTrigger(extCatSearch.trim() || ' ');
                }
              }}
              placeholder="Örn. Kulaklık, Telefon, Akıllı Saat yazıp Enter veya Ara'ya basın…"
              style={{ flex: 1, minWidth: 240 }}
            />
            <button
              type="button"
              className="primary"
              disabled={!effectiveAccountId || extCategoriesQ.isFetching}
              onClick={() => setExtCatQueryTrigger(extCatSearch.trim() || ' ')}
            >
              {extCategoriesQ.isFetching ? 'Aranıyor…' : 'Pazaryerinden Ara'}
            </button>
          </div>

          {extCategoriesQ.isError && (
            <div className="error" style={{ marginTop: 10, fontSize: 12.5 }}>
              {(extCategoriesQ.error as Error)?.message || 'Pazaryeri kategorileri çekilemedi.'}
            </div>
          )}

          {extCategoriesQ.data && (
            <div style={{ marginTop: 10 }}>
              <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>
                Bulunan Kategoriler: <strong>{filteredExtCategories.length}</strong>
                {onlyLeafCategories && extCategoriesQ.data.length !== filteredExtCategories.length
                  ? ` (toplam ${extCategoriesQ.data.length})`
                  : ''}
              </div>
              <div
                style={{
                  maxHeight: 210,
                  overflowY: 'auto',
                  border: '1px solid var(--border)',
                  borderRadius: 8,
                  background: 'var(--surface)',
                  padding: 4,
                  display: 'grid',
                  gap: 2,
                }}
              >
                {filteredExtCategories.map((ec) => {
                  const isSelected = selectedExtCat?.externalCategoryId === ec.externalCategoryId;
                  return (
                    <button
                      key={ec.externalCategoryId}
                      type="button"
                      onClick={() => {
                        setSelectedExtCat(ec);
                        setAttrSearch('');
                      }}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                        width: '100%',
                        textAlign: 'left',
                        padding: '7px 10px',
                        borderRadius: 6,
                        border: isSelected ? '1px solid var(--accent)' : '1px solid transparent',
                        background: isSelected ? 'var(--accent-soft)' : 'transparent',
                        color: 'var(--text)',
                        fontSize: 12.5,
                        fontWeight: isSelected ? 600 : 400,
                      }}
                    >
                      <span>
                        <code>{ec.externalCategoryId}</code> — {ec.path}
                      </span>
                      <span className={`badge ${ec.isLeaf ? 'ok' : 'neutral'}`}>
                        {ec.isLeaf ? 'Yaprak ✓' : 'Üst Dal'}
                      </span>
                    </button>
                  );
                })}
                {filteredExtCategories.length === 0 && (
                  <div className="muted" style={{ padding: '10px 8px', fontSize: 12.5 }}>
                    Sonuç bulunamadı. Farklı bir anahtar kelime deneyin.
                  </div>
                )}
              </div>
            </div>
          )}
        </div>

        {/* ADIM 3 */}
        <div className="sub-card">
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 8,
              marginBottom: 10,
            }}
          >
            <div style={{ fontWeight: 600, fontSize: 13.5 }}>
              Adım 3 · Kategori Özellikleri, Kargo Şablonu &amp; Kayıt
            </div>
            {selectedExtCat && (
              <span className="badge info">
                Hedef: {selectedExtCat.externalCategoryId} · {selectedExtCat.name}
              </span>
            )}
          </div>

          {!selectedExtCat ? (
            <div className="muted" style={{ fontSize: 12.5 }}>
              Özellikleri yüklemek için Adım 2&apos;den bir pazaryeri kategorisi seçin.
            </div>
          ) : (
            <>
              <div
                style={{
                  padding: '8px 10px',
                  borderRadius: 6,
                  background: 'var(--surface)',
                  border: '1px solid var(--border)',
                  fontSize: 12.5,
                  marginBottom: 12,
                }}
              >
                <strong>Seçili Kategori Yolu:</strong> <code>{selectedExtCat.externalCategoryId}</code> —{' '}
                {selectedExtCat.path}
              </div>

              <div className="row" style={{ marginBottom: 12 }}>
                <div className="field" style={{ marginBottom: 0 }}>
                  <label>Kargo Şablonu (shipmentTemplate)</label>
                  <input
                    value={shipmentTemplate}
                    onChange={(e) => setShipmentTemplate(e.target.value)}
                  />
                </div>
                <div className="field" style={{ marginBottom: 0 }}>
                  <label>Hazırlık Süresi (Gün)</label>
                  <input
                    type="number"
                    min={1}
                    value={preparingDay}
                    onChange={(e) => setPreparingDay(e.target.value)}
                  />
                </div>
              </div>

              {extAttrsQ.isLoading && (
                <div className="muted" style={{ fontSize: 12.5 }}>
                  Kategori özellikleri pazaryerinden çekiliyor…
                </div>
              )}

              {extAttrsQ.data && (
                <div>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: 10,
                      marginBottom: 8,
                    }}
                  >
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className={`sm ${attrViewFilter === 'required' ? 'primary' : ''}`}
                        onClick={() => setAttrViewFilter('required')}
                      >
                        Sadece Zorunlular ({requiredAttrs.length})
                      </button>
                      <button
                        type="button"
                        className={`sm ${attrViewFilter === 'all' ? 'primary' : ''}`}
                        onClick={() => setAttrViewFilter('all')}
                      >
                        Tüm Özellikler ({extAttrsQ.data.length})
                      </button>
                    </div>
                    <input
                      value={attrSearch}
                      onChange={(e) => setAttrSearch(e.target.value)}
                      placeholder="Özellik adı veya ID ara…"
                      style={{ maxWidth: 260 }}
                    />
                  </div>

                  {attrViewFilter === 'required' && requiredAttrs.length === 0 ? (
                    <div className="muted" style={{ fontSize: 12.5, padding: '8px 0' }}>
                      Bu kategoride zorunlu özellik bulunmuyor. İsterseniz{' '}
                      <button
                        type="button"
                        className="sm"
                        onClick={() => setAttrViewFilter('all')}
                      >
                        Tüm Özellikleri Göster
                      </button>{' '}
                      ile opsiyonel özellikleri doldurabilirsiniz.
                    </div>
                  ) : (
                    <div className="table-scroll" style={{ maxHeight: 340, overflowY: 'auto' }}>
                      <table>
                        <thead>
                          <tr>
                            <th>Özellik Adı</th>
                            <th>Durum</th>
                            <th>ERP Varyant Anahtarı (`Variant.attributes`)</th>
                            <th>Varsayılan Değer / İzinli Liste</th>
                          </tr>
                        </thead>
                        <tbody>
                          {visibleAttrs.map((attr) => {
                            const draft = attrDraftById[attr.externalAttributeId] || {
                              erpAttributeKey: '',
                              defaultValue: '',
                            };
                            const datalistId = `mp-attr-vals-${attr.externalAttributeId}`;
                            const hasOptions = Boolean(attr.values && attr.values.length > 0);
                            return (
                              <tr key={attr.externalAttributeId}>
                                <td>
                                  <div style={{ fontWeight: 500 }}>{attr.name}</div>
                                  <code className="muted" style={{ fontSize: 11.5 }}>
                                    #{attr.externalAttributeId}
                                  </code>
                                </td>
                                <td>
                                  {attr.isRequired ? (
                                    <span className="badge danger">Zorunlu</span>
                                  ) : (
                                    <span className="badge neutral">Opsiyonel</span>
                                  )}
                                </td>
                                <td>
                                  <input
                                    value={draft.erpAttributeKey}
                                    onChange={(e) =>
                                      setAttrDraftById((prev) => ({
                                        ...prev,
                                        [attr.externalAttributeId]: {
                                          erpAttributeKey: e.target.value,
                                          defaultValue: prev[attr.externalAttributeId]?.defaultValue || '',
                                        },
                                      }))
                                    }
                                    placeholder="Örn. renk, model, garanti"
                                  />
                                </td>
                                <td>
                                  <input
                                    list={hasOptions ? datalistId : undefined}
                                    value={draft.defaultValue}
                                    onChange={(e) =>
                                      setAttrDraftById((prev) => ({
                                        ...prev,
                                        [attr.externalAttributeId]: {
                                          erpAttributeKey: prev[attr.externalAttributeId]?.erpAttributeKey || '',
                                          defaultValue: e.target.value,
                                        },
                                      }))
                                    }
                                    placeholder={
                                      hasOptions
                                        ? `${attr.values!.length} değerden yazıp seçin (Örn. ${attr.values![0].name})`
                                        : 'Varsayılan sabit değer'
                                    }
                                  />
                                  {hasOptions && (
                                    <datalist id={datalistId}>
                                      {attr.values!.slice(0, 200).map((v) => (
                                        <option key={v.id} value={v.name} />
                                      ))}
                                    </datalist>
                                  )}
                                </td>
                              </tr>
                            );
                          })}
                          {visibleAttrs.length === 0 && (
                            <tr>
                              <td colSpan={4} className="muted">
                                Filtreyle eşleşen özellik bulunamadı.
                              </td>
                            </tr>
                          )}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              )}

              {canManage && (
                <div
                  style={{
                    marginTop: 14,
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 10,
                  }}
                >
                  <div className="muted" style={{ fontSize: 12.5 }}>
                    {step3Ready
                      ? 'Tüm zorunlu özellikler hazır — kaydedebilirsiniz.'
                      : 'Bazı zorunlu özellikler henüz doldurulmadı; yine de kaydedip daha sonra güncelleyebilirsiniz.'}
                  </div>
                  <button
                    type="button"
                    className="primary"
                    disabled={saveCategoryMappingMut.isPending || !erpCategoryId}
                    onClick={() => saveCategoryMappingMut.mutate()}
                  >
                    {saveCategoryMappingMut.isPending
                      ? 'Kaydediliyor…'
                      : 'Kategori & Özellik Eşleştirmesini Kaydet'}
                  </button>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* KAYITLI EŞLEŞTİRMELER */}
      <div className="card flush">
        <div
          className="card-header"
          style={{ flexWrap: 'wrap', gap: 10 }}
        >
          <div>
            <strong>Kayıtlı Kategori Eşleştirmeleri ({filteredSavedMappings.length})</strong>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <select
              className="sm"
              value={savedChannelFilter}
              onChange={(e) => setSavedChannelFilter(e.target.value)}
              style={{ width: 160 }}
            >
              <option value="">Tüm Kanallar</option>
              <option value="TRENDYOL">TRENDYOL</option>
              <option value="HEPSIBURADA">HEPSIBURADA</option>
              <option value="N11">N11</option>
              <option value="AMAZON">AMAZON</option>
              <option value="IDEFIX">IDEFIX</option>
            </select>
            <input
              value={savedSearch}
              onChange={(e) => setSavedSearch(e.target.value)}
              placeholder="ERP veya pazaryeri kategorisi ara…"
              style={{ width: 250, minHeight: 32, padding: '5px 10px', fontSize: 13 }}
            />
          </div>
        </div>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Kanal</th>
                <th>ERP Kategorisi</th>
                <th>Pazaryeri Kategorisi</th>
                <th>Zorunlu Özellik Hazırlığı</th>
                <th>Kargo / Hazırlık</th>
                <th style={{ width: 100 }}>İşlem</th>
              </tr>
            </thead>
            <tbody>
              {filteredSavedMappings.map((cm) => {
                const reqAll = cm.attributeMappings.filter((a) => a.isRequired);
                const reqFilled = reqAll.filter(
                  (a) => Boolean(a.erpAttributeKey?.trim() || a.defaultValue?.trim()),
                );
                const allReqReady = reqAll.length === 0 || reqFilled.length === reqAll.length;
                return (
                  <tr key={cm.id}>
                    <td>
                      <span className="badge info">{cm.channel}</span>
                    </td>
                    <td>
                      <strong>{cm.category.name}</strong>
                    </td>
                    <td>
                      <code>{cm.externalCategoryId}</code> · {cm.externalCategoryPath}
                    </td>
                    <td>
                      <span className={`badge ${allReqReady ? 'ok' : 'warn'}`}>
                        Zorunlu {reqFilled.length}/{reqAll.length}
                      </span>{' '}
                      <span className="muted" style={{ fontSize: 12 }}>
                        (toplam {cm.attributeMappings.length})
                      </span>
                    </td>
                    <td style={{ fontSize: 12 }}>
                      Şablon: {cm.shipmentTemplate || '—'} · {cm.preparingDay} gün
                    </td>
                    <td>
                      <button
                        type="button"
                        className="sm"
                        onClick={() => loadMappingIntoEditor(cm)}
                      >
                        Düzenle
                      </button>
                    </td>
                  </tr>
                );
              })}
              {!categoryMappingsQ.isLoading && filteredSavedMappings.length === 0 && (
                <tr>
                  <td colSpan={6} className="muted">
                    Eşleşen kategori kaydı bulunamadı.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
