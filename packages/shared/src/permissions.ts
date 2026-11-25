export const PERMISSIONS = {
  USER_MANAGE: 'user.manage',
  CATALOG_READ: 'catalog.read',
  CATALOG_WRITE: 'catalog.write',
  CATALOG_ACTIVATE: 'catalog.activate',
  RECEIVING_READ: 'receiving.read',
  RECEIVING_WRITE: 'receiving.write',
  /** Satın alma belgesini oluşturma / sorumlu kişiye yönlendirme / ön kabul seferi görevlendirme */
  BATCH_ASSIGN: 'batch.assign',
  /** Ön Kabul (tedarikçi deposu): görevli personel */
  PREACCEPT_WRITE: 'preaccept.write',
  /** Mal Kabul (Tech City deposu): depo personeli */
  GOODS_RECEIPT_WRITE: 'goods_receipt.write',
  DOCUMENT_READ: 'document.read',
  DOCUMENT_WRITE: 'document.write',
  QC_READ: 'qc.read',
  QC_WRITE: 'qc.write',
  /** KK Yöneticisi: teslim alma onayı, derece/yorum düzeltme, depoya çıkış fişi */
  QC_MANAGE: 'qc.manage',
  /** Depo Yöneticisi: KK'ya teslim / KK'dan geri teslim alma ve onaylama */
  WAREHOUSE_HANDOVER: 'warehouse.handover',
  SERVICE_READ: 'service.read',
  SERVICE_WRITE: 'service.write',
  WAREHOUSE_MANAGE: 'warehouse.manage',
  FINANCE_VIEW_COST: 'finance.view_cost',
  AUDIT_READ: 'audit.read',
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const ALL_PERMISSIONS = Object.values(PERMISSIONS);

/** Yönetim panelinde izin kutucuklarının Türkçe açıklaması ve gruplaması. */
export const PERMISSION_META: Record<Permission, { group: string; label: string }> = {
  'user.manage': { group: 'Yönetim', label: 'Kullanıcı, rol ve yetki yönetimi' },
  'audit.read': { group: 'Yönetim', label: 'Denetim izini görüntüleme' },
  'document.read': { group: 'Yönetim', label: 'Belge arşivini görüntüleme / indirme' },
  'document.write': { group: 'Yönetim', label: 'Belge arşivine yükleme' },
  'catalog.read': { group: 'Katalog', label: 'Ürün kataloğunu görüntüleme' },
  'catalog.write': { group: 'Katalog', label: 'Ürün kartı oluşturma / düzenleme, Excel içe aktarım' },
  'catalog.activate': { group: 'Katalog', label: 'Ürün kartını aktif etme' },
  'batch.assign': { group: 'Satın Alma & Kabul', label: 'Satın alma belgesini yönlendirme, ön kabul seferi görevlendirme' },
  'preaccept.write': { group: 'Satın Alma & Kabul', label: 'Ön Kabul yapma (tedarikçi deposunda okutma)' },
  'goods_receipt.write': { group: 'Satın Alma & Kabul', label: 'Mal Kabul yapma (Tech City deposu)' },
  'receiving.read': { group: 'Satın Alma & Kabul', label: 'Alım partileri, cihazlar ve seri listesini görüntüleme' },
  'receiving.write': { group: 'Satın Alma & Kabul', label: 'Başlangıç seri ayarı ve ek kabul işlemleri' },
  'qc.read': { group: 'Kalite & Servis', label: 'Kalite kontrol kayıtlarını görüntüleme' },
  'qc.write': { group: 'Kalite & Servis', label: 'Kalite kontrol muayenesi (seri okutma, derece + yorum)' },
  'qc.manage': { group: 'Kalite & Servis', label: 'KK Yöneticisi: teslim alma onayı, kayıt düzeltme ve depoya çıkış' },
  'warehouse.handover': { group: 'Depo', label: 'KK teslim / geri teslim alma ve onaylama' },
  'service.read': { group: 'Kalite & Servis', label: 'Teknik servis kayıtlarını görüntüleme' },
  'service.write': { group: 'Kalite & Servis', label: 'Teknik servis işlemleri' },
  'warehouse.manage': { group: 'Depo', label: 'Depo ve raf yönetimi' },
  'finance.view_cost': { group: 'Finans', label: 'Alış fiyatı / maliyet görüntüleme' },
};

export const DEFAULT_ROLES: Record<string, Permission[]> = {
  Yönetici: ALL_PERMISSIONS,
  'Finans/Ticari': ['catalog.read', 'audit.read'],
  'Satın Alma': [
    'catalog.read',
    'catalog.write',
    'receiving.read',
    'batch.assign',
    'finance.view_cost',
    'document.read',
    'document.write',
  ],
  'Katalog Sorumlusu': ['catalog.read', 'catalog.write', 'catalog.activate', 'receiving.read', 'document.read'],
  'Ön Kabul Görevlisi': ['receiving.read', 'preaccept.write', 'document.read', 'document.write'],
  'Dış Kabul Görevlisi': ['receiving.read', 'preaccept.write', 'document.read', 'document.write'],
  'Depo Yöneticisi': [
    'catalog.read',
    'receiving.read',
    'receiving.write',
    'batch.assign',
    'preaccept.write',
    'goods_receipt.write',
    'warehouse.handover',
    'qc.read',
    'service.read',
    'service.write',
    'warehouse.manage',
    'document.read',
    'document.write',
  ],
  'Depo Elemanı': ['catalog.read', 'receiving.read', 'goods_receipt.write', 'qc.read', 'document.read'],
  Depo: [
    'catalog.read',
    'receiving.read',
    'receiving.write',
    'goods_receipt.write',
    'warehouse.handover',
    'qc.read',
    'warehouse.manage',
  ],
  'KK Yöneticisi': [
    'catalog.read',
    'receiving.read',
    'qc.read',
    'qc.write',
    'qc.manage',
    'service.read',
    'service.write',
    'document.read',
  ],
  'KK Elemanı': ['catalog.read', 'receiving.read', 'qc.read', 'qc.write', 'service.read'],
  'Kalite Kontrol': ['catalog.read', 'receiving.read', 'qc.read', 'qc.write', 'service.read'],
  'Teknik Servis': ['catalog.read', 'receiving.read', 'qc.read', 'service.read', 'service.write'],
  Denetçi: ['catalog.read', 'receiving.read', 'qc.read', 'service.read', 'audit.read', 'document.read'],
};
