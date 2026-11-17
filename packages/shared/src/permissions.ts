export const PERMISSIONS = {
  USER_MANAGE: 'user.manage',
  CATALOG_READ: 'catalog.read',
  CATALOG_WRITE: 'catalog.write',
  CATALOG_ACTIVATE: 'catalog.activate',
  FINANCE_VIEW_COST: 'finance.view_cost',
  AUDIT_READ: 'audit.read',
} as const;

export type Permission = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const ALL_PERMISSIONS = Object.values(PERMISSIONS);

export const DEFAULT_ROLES: Record<string, Permission[]> = {
  Yönetici: ALL_PERMISSIONS,
  'Finans/Ticari': ['catalog.read', 'finance.view_cost', 'audit.read'],
  'Katalog Sorumlusu': ['catalog.read', 'catalog.write', 'catalog.activate'],
  Depo: ['catalog.read'],
  'Kalite Kontrol': ['catalog.read'],
  'Teknik Servis': ['catalog.read'],
  Denetçi: ['catalog.read', 'audit.read'],
};
