import { FormEvent, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiForm, tokens } from '../api';
import type { Me } from '../App';
import { useTabItem } from '../context/TabContext';
import { DOCUMENT_TYPE_TR } from '../types';

interface AdminUser {
  id: string;
  email: string;
  fullName: string;
  isActive: boolean;
  lockedUntil: string | null;
  createdAt: string;
  roles: { id: string; name: string }[];
}

interface RoleItem {
  id: string;
  name: string;
  permissions: string[];
  userCount: number;
  locked: boolean;
  builtIn: boolean;
}

interface PermissionMeta {
  key: string;
  group: string;
  label: string;
}

interface DocRow {
  id: string;
  type: string;
  title: string;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  note: string | null;
  uploadedAt: string;
  uploadedByName: string;
  batch: { id: string; referenceNo: string; supplierName: string | null } | null;
}

function fmtSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function AdminPanel({ me }: { me: Me }) {
  const canManageUsers = me.permissions.includes('user.manage');
  const canReadDocs = me.permissions.includes('document.read');
  const canWriteDocs = me.permissions.includes('document.write');
  const [tab, setTab] = useState<'users' | 'roles' | 'docs' | 'audit'>(canManageUsers ? 'users' : 'docs');

  return (
    <>
      <div className="page-header">
        <div>
          <h1>Yönetim Paneli &amp; Denetim İzi</h1>
          <p className="page-subtitle">
            Şirket içi kullanıcı hesapları, rol/yetki atamaları, süreç logları ve yüklenen belgelerin arşivi
          </p>
        </div>
      </div>

      <div className="tabs">
        {canManageUsers && (
          <>
            <button className={`tab-btn ${tab === 'users' ? 'active' : ''}`} onClick={() => setTab('users')}>
              Kullanıcılar
            </button>
            <button className={`tab-btn ${tab === 'roles' ? 'active' : ''}`} onClick={() => setTab('roles')}>
              Roller &amp; Yetkiler
            </button>
            <button className={`tab-btn ${tab === 'audit' ? 'active' : ''}`} onClick={() => setTab('audit')}>
              📜 Denetim İzi &amp; Aktivite Logları
            </button>
          </>
        )}
        {canReadDocs && (
          <button className={`tab-btn ${tab === 'docs' ? 'active' : ''}`} onClick={() => setTab('docs')}>
            Belge Arşivi
          </button>
        )}
      </div>

      {tab === 'users' && canManageUsers && <UsersTab />}
      {tab === 'roles' && canManageUsers && <RolesTab />}
      {tab === 'docs' && canReadDocs && <DocumentsTab canWrite={canWriteDocs} />}
      {tab === 'audit' && canManageUsers && <AuditLogsTab />}
    </>
  );
}

function UsersTab() {
  const qc = useQueryClient();
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const [busy, setBusy] = useState(false);

  const [newOpen, setNewOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [roleIds, setRoleIds] = useState<string[]>([]);

  const [editing, setEditing] = useState<AdminUser | null>(null);
  const [editName, setEditName] = useState('');
  const [editActive, setEditActive] = useState(true);
  const [editRoles, setEditRoles] = useState<string[]>([]);
  const [editPassword, setEditPassword] = useState('');

  const usersQ = useQuery({ queryKey: ['admin-users'], queryFn: () => api<AdminUser[]>('/admin/users') });
  const rolesQ = useQuery({
    queryKey: ['admin-roles'],
    queryFn: () => api<{ roles: RoleItem[]; permissions: PermissionMeta[] }>('/admin/roles'),
  });

  const toggleArr = (arr: string[], id: string) => (arr.includes(id) ? arr.filter((x) => x !== id) : [...arr, id]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      await api('/admin/users', {
        method: 'POST',
        body: JSON.stringify({ email, fullName, password, roleIds }),
      });
      setNewOpen(false);
      setEmail('');
      setFullName('');
      setPassword('');
      setRoleIds([]);
      setSuccess('Kullanıcı oluşturuldu.');
      qc.invalidateQueries({ queryKey: ['admin-users'] });
      qc.invalidateQueries({ queryKey: ['admin-roles'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const openEdit = (u: AdminUser) => {
    setEditing(u);
    setEditName(u.fullName);
    setEditActive(u.isActive);
    setEditRoles(u.roles.map((r) => r.id));
    setEditPassword('');
    setError('');
  };

  const handleUpdate = async (e: FormEvent) => {
    e.preventDefault();
    if (!editing) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      await api(`/admin/users/${editing.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          fullName: editName,
          isActive: editActive,
          roleIds: editRoles,
          ...(editPassword.trim() ? { newPassword: editPassword } : {}),
        }),
      });
      setEditing(null);
      setSuccess('Kullanıcı bilgileri ve rolleri güncellendi.');
      qc.invalidateQueries({ queryKey: ['admin-users'] });
      qc.invalidateQueries({ queryKey: ['admin-roles'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const roles = rolesQ.data?.roles ?? [];

  return (
    <>
      {error && <div className="error">{error}</div>}
      {success && <div className="success">{success}</div>}

      <div className="toolbar">
        <span className="muted">{usersQ.data?.length ?? 0} kayıtlı kullanıcı</span>
        <span className="spacer" />
        <button className="primary" onClick={() => setNewOpen((v) => !v)}>
          {newOpen ? 'Kapat' : '+ Yeni Kullanıcı'}
        </button>
      </div>

      {newOpen && (
        <form className="card" onSubmit={handleCreate}>
          <h2 style={{ marginBottom: 12 }}>Yeni Kullanıcı Oluştur</h2>
          <div className="row">
            <div className="field">
              <label>Ad Soyad *</label>
              <input value={fullName} onChange={(e) => setFullName(e.target.value)} required placeholder="Örn. Ahmet Yılmaz" />
            </div>
            <div className="field">
              <label>E-posta *</label>
              <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required placeholder="ahmet@techcity.local" />
            </div>
            <div className="field">
              <label>Parola (en az 12 karakter) *</label>
              <input type="password" minLength={12} value={password} onChange={(e) => setPassword(e.target.value)} required />
            </div>
          </div>
          <div className="field">
            <label>Roller</label>
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
              {roles.map((r) => (
                <label key={r.id} className="check-inline">
                  <input type="checkbox" checked={roleIds.includes(r.id)} onChange={() => setRoleIds((p) => toggleArr(p, r.id))} />
                  {r.name}
                </label>
              ))}
            </div>
          </div>
          <button className="primary" disabled={busy}>
            {busy ? 'Kaydediliyor…' : 'Kullanıcı Oluştur'}
          </button>
        </form>
      )}

      <div className="card flush">
        <table>
          <thead>
            <tr>
              <th>Ad Soyad</th>
              <th>E-posta</th>
              <th>Roller</th>
              <th>Durum</th>
              <th>Oluşturulma</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {usersQ.data?.map((u) => (
              <tr key={u.id}>
                <td style={{ fontWeight: 600 }}>{u.fullName}</td>
                <td className="mono" style={{ fontSize: 12.5 }}>{u.email}</td>
                <td>
                  <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                    {u.roles.length === 0 ? (
                      <span className="muted">Rol yok</span>
                    ) : (
                      u.roles.map((r) => (
                        <span key={r.id} className="badge neutral">
                          {r.name}
                        </span>
                      ))
                    )}
                  </div>
                </td>
                <td>
                  <span className={`badge ${u.isActive ? 'ACTIVE' : 'PASSIVE'}`}>
                    {u.isActive ? 'Aktif' : 'Pasif'}
                  </span>
                </td>
                <td className="muted" style={{ fontSize: 12.5 }}>
                  {new Date(u.createdAt).toLocaleDateString('tr-TR')}
                </td>
                <td>
                  <button className="sm" onClick={() => openEdit(u)}>
                    Düzenle / Yetki Ata
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {editing && (
        <div className="modal-backdrop" onClick={() => setEditing(null)}>
          <form className="modal" style={{ maxWidth: 520 }} onClick={(e) => e.stopPropagation()} onSubmit={handleUpdate}>
            <h2>Kullanıcıyı Düzenle — {editing.fullName}</h2>
            <div className="field">
              <label>Ad Soyad</label>
              <input value={editName} onChange={(e) => setEditName(e.target.value)} required />
            </div>
            <div className="field">
              <label className="check-inline">
                <input type="checkbox" checked={editActive} onChange={(e) => setEditActive(e.target.checked)} />
                Hesap aktif
              </label>
            </div>
            <div className="field">
              <label>Atanan Roller</label>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                {roles.map((r) => (
                  <label key={r.id} className="check-inline">
                    <input type="checkbox" checked={editRoles.includes(r.id)} onChange={() => setEditRoles((p) => toggleArr(p, r.id))} />
                    {r.name}
                  </label>
                ))}
              </div>
            </div>
            <div className="field">
              <label>Yeni Parola (değiştirmek için doldurun, en az 12 karakter)</label>
              <input
                type="password"
                minLength={12}
                value={editPassword}
                onChange={(e) => setEditPassword(e.target.value)}
                placeholder="Boş bırakılırsa mevcut parola korunur"
              />
            </div>
            <div className="modal-actions">
              <button type="button" onClick={() => setEditing(null)}>
                İptal
              </button>
              <button className="primary" disabled={busy}>
                Kaydet
              </button>
            </div>
          </form>
        </div>
      )}
    </>
  );
}

function RolesTab() {
  const qc = useQueryClient();
  const [selectedId, setSelectedId] = useState<string>('');
  const [newName, setNewName] = useState('');
  const [draftPerms, setDraftPerms] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const q = useQuery({
    queryKey: ['admin-roles'],
    queryFn: () => api<{ roles: RoleItem[]; permissions: PermissionMeta[] }>('/admin/roles'),
  });

  const roles = q.data?.roles ?? [];
  const permissions = q.data?.permissions ?? [];
  const selected = roles.find((r) => r.id === selectedId) ?? roles[0];
  const activePerms = draftPerms ?? selected?.permissions ?? [];

  const groups = Array.from(new Set(permissions.map((p) => p.group)));

  const selectRole = (r: RoleItem) => {
    setSelectedId(r.id);
    setDraftPerms([...r.permissions]);
    setError('');
    setSuccess('');
  };

  const togglePerm = (key: string) => {
    if (!selected || selected.locked) return;
    const base = draftPerms ?? selected.permissions;
    setDraftPerms(base.includes(key) ? base.filter((p) => p !== key) : [...base, key]);
  };

  const saveRole = async () => {
    if (!selected || selected.locked) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      await api(`/admin/roles/${selected.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ permissions: activePerms }),
      });
      setSuccess(`"${selected.name}" rolünün yetkileri güncellendi.`);
      qc.invalidateQueries({ queryKey: ['admin-roles'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const createRole = async (e: FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const created = await api<{ id: string }>('/admin/roles', {
        method: 'POST',
        body: JSON.stringify({ name: newName.trim(), permissions: ['catalog.read'] }),
      });
      setNewName('');
      setSelectedId(created.id);
      setDraftPerms(['catalog.read']);
      setSuccess('Yeni rol oluşturuldu.');
      qc.invalidateQueries({ queryKey: ['admin-roles'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const deleteRole = async () => {
    if (!selected || selected.builtIn) return;
    setBusy(true);
    setError('');
    try {
      await api(`/admin/roles/${selected.id}`, { method: 'DELETE' });
      setSelectedId('');
      setDraftPerms(null);
      setSuccess('Rol silindi.');
      qc.invalidateQueries({ queryKey: ['admin-roles'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      {error && <div className="error">{error}</div>}
      {success && <div className="success">{success}</div>}

      <div style={{ display: 'grid', gridTemplateColumns: '280px 1fr', gap: 16, alignItems: 'start' }}>
        <div className="card flush">
          <div className="card-header">
            <h2>Roller</h2>
          </div>
          <div style={{ padding: 10, display: 'flex', flexDirection: 'column', gap: 4 }}>
            {roles.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => selectRole(r)}
                style={{
                  textAlign: 'left',
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  background: selected?.id === r.id ? 'var(--accent-soft)' : 'transparent',
                  borderColor: selected?.id === r.id ? '#93c5fd' : 'transparent',
                }}
              >
                <span style={{ fontWeight: selected?.id === r.id ? 600 : 500 }}>{r.name}</span>
                <span className="muted" style={{ fontSize: 12 }}>
                  {r.userCount} kişi
                </span>
              </button>
            ))}
          </div>
          <form onSubmit={createRole} style={{ padding: 12, borderTop: '1px solid var(--border)', display: 'flex', gap: 6 }}>
            <input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Yeni rol adı…"
              style={{ flex: 1, minWidth: 0 }}
            />
            <button className="sm" disabled={busy || !newName.trim()}>
              Ekle
            </button>
          </form>
        </div>

        {selected && (
          <div className="card flush">
            <div className="card-header">
              <div>
                <h2>{selected.name} Yetkileri</h2>
                <div className="muted" style={{ fontSize: 12 }}>
                  {selected.locked
                    ? 'Yönetici rolü sistemdeki tüm yetkilere sahiptir ve değiştirilemez.'
                    : `${activePerms.length} yetki seçili`}
                </div>
              </div>
              <div style={{ display: 'flex', gap: 8 }}>
                {!selected.builtIn && (
                  <button className="sm danger" disabled={busy} onClick={deleteRole}>
                    Rolü Sil
                  </button>
                )}
                {!selected.locked && (
                  <button className="primary" disabled={busy} onClick={saveRole}>
                    {busy ? 'Kaydediliyor…' : 'Yetkileri Kaydet'}
                  </button>
                )}
              </div>
            </div>
            <div style={{ padding: '16px 20px', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: 16 }}>
              {groups.map((grp) => (
                <div key={grp} style={{ border: '1px solid var(--border)', borderRadius: 6, padding: 12 }}>
                  <div style={{ fontWeight: 600, fontSize: 12.5, textTransform: 'uppercase', color: 'var(--muted)', marginBottom: 8 }}>
                    {grp}
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                    {permissions
                      .filter((p) => p.group === grp)
                      .map((p) => (
                        <label key={p.key} className="check-inline" style={{ alignItems: 'flex-start' }}>
                          <input
                            type="checkbox"
                            disabled={selected.locked}
                            checked={activePerms.includes(p.key)}
                            onChange={() => togglePerm(p.key)}
                            style={{ marginTop: 3 }}
                          />
                          <span>{p.label}</span>
                        </label>
                      ))}
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </>
  );
}

function DocumentsTab({ canWrite }: { canWrite: boolean }) {
  const qc = useQueryClient();
  const [typeFilter, setTypeFilter] = useState('');
  const [search, setSearch] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [docType, setDocType] = useState('WAYBILL');
  const [title, setTitle] = useState('');
  const [batchId, setBatchId] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');

  const docsQ = useQuery({
    queryKey: ['documents', typeFilter, search],
    queryFn: () => {
      const p = new URLSearchParams();
      if (typeFilter) p.set('type', typeFilter);
      if (search.trim()) p.set('search', search.trim());
      return api<{ items: DocRow[]; total: number }>(`/documents?${p.toString()}`);
    },
  });

  const batchesQ = useQuery({
    queryKey: ['workflow-batches'],
    queryFn: () => api<{ id: string; referenceNo: string; supplierName: string | null }[]>('/workflow/batches'),
  });

  const handleUpload = async (e: FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setBusy(true);
    setError('');
    setSuccess('');
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('type', docType);
      if (title.trim()) fd.append('title', title.trim());
      if (batchId) fd.append('batchId', batchId);
      if (note.trim()) fd.append('note', note.trim());
      await apiForm('/documents', fd);
      setFile(null);
      setTitle('');
      setNote('');
      setSuccess('Belge arşive yüklendi.');
      qc.invalidateQueries({ queryKey: ['documents'] });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const downloadDoc = async (d: DocRow) => {
    setError('');
    try {
      const res = await fetch(`/api/documents/${d.id}/download`, {
        headers: tokens.access ? { Authorization: `Bearer ${tokens.access}` } : {},
      });
      if (!res.ok) throw new Error('Belge indirilemedi');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = d.originalName;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <>
      {error && <div className="error">{error}</div>}
      {success && <div className="success">{success}</div>}

      {canWrite && (
        <form className="card" onSubmit={handleUpload}>
          <h2 style={{ marginBottom: 12 }}>Belge Yükle (Arşiv — Silinemez)</h2>
          <div className="row">
            <div className="field">
              <label>Belge Türü</label>
              <select value={docType} onChange={(e) => setDocType(e.target.value)}>
                {Object.entries(DOCUMENT_TYPE_TR).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Başlık (opsiyonel)</label>
              <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Örn. Tedarikçi İrsaliyesi #104" />
            </div>
            <div className="field">
              <label>İlgili Alım Partisi (opsiyonel)</label>
              <select value={batchId} onChange={(e) => setBatchId(e.target.value)}>
                <option value="">Bağlantısız</option>
                {batchesQ.data?.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.referenceNo} {b.supplierName ? `· ${b.supplierName}` : ''}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Dosya *</label>
              <input type="file" required onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
            </div>
          </div>
          <div className="field">
            <label>Not (opsiyonel)</label>
            <input value={note} onChange={(e) => setNote(e.target.value)} placeholder="Belge hakkında kısa açıklama…" />
          </div>
          <button className="primary" disabled={busy || !file}>
            {busy ? 'Yükleniyor…' : 'Arşive Yükle'}
          </button>
        </form>
      )}

      <div className="card" style={{ padding: '12px 16px' }}>
        <div className="toolbar" style={{ marginBottom: 0 }}>
          <input
            placeholder="Başlık, dosya adı, not veya alım partisi ara…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ width: 320, maxWidth: '100%' }}
          />
          <select value={typeFilter} onChange={(e) => setTypeFilter(e.target.value)}>
            <option value="">Tüm belge türleri</option>
            {Object.entries(DOCUMENT_TYPE_TR).map(([k, v]) => (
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
              <th>Tür</th>
              <th>Başlık / Dosya</th>
              <th>Alım Partisi</th>
              <th>Yükleyen</th>
              <th>Tarih</th>
              <th>Boyut</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {docsQ.data?.items.map((d) => (
              <tr key={d.id}>
                <td>
                  <span className="badge neutral">{DOCUMENT_TYPE_TR[d.type] ?? d.type}</span>
                </td>
                <td>
                  <div style={{ fontWeight: 600 }}>{d.title}</div>
                  <div className="muted" style={{ fontSize: 12 }}>
                    {d.originalName}
                    {d.note ? ` · ${d.note}` : ''}
                  </div>
                </td>
                <td>{d.batch ? <span className="code-pill">{d.batch.referenceNo}</span> : '—'}</td>
                <td>{d.uploadedByName}</td>
                <td className="muted" style={{ fontSize: 12.5 }}>
                  {new Date(d.uploadedAt).toLocaleString('tr-TR')}
                </td>
                <td className="muted" style={{ fontSize: 12.5 }}>
                  {fmtSize(d.sizeBytes)}
                </td>
                <td>
                  <button className="sm" onClick={() => downloadDoc(d)}>
                    İndir
                  </button>
                </td>
              </tr>
            ))}
            {docsQ.data?.items.length === 0 && (
              <tr>
                <td colSpan={7} className="muted">
                  Arşivde belge bulunamadı.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}

// ─────────────────────────────────────────────────────────────
// 📜 Sistem Denetim İzi & Aktivite Logları Sekmesi
// ─────────────────────────────────────────────────────────────

interface AuditLogUser {
  id: string;
  fullName: string;
  email: string;
  roles: string[];
}

interface AuditLogItem {
  id: string;
  at: string;
  action: string;
  entityType: string;
  entityId: string;
  oldValue: any;
  newValue: any;
  ip: string | null;
  userAgent: string | null;
  user: AuditLogUser | null;
}

interface AuditLogResponse {
  items: AuditLogItem[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

interface AuditStatsResponse {
  todayCount: number;
  totalLogs: number;
  criticalLogs: number;
}

function getActionMeta(action: string, entityType: string, newValue?: any) {
  switch (action) {
    case 'EXCEL_EXPORT':
      return { label: 'Excel İndirildi', badge: 'ACTIVE', desc: newValue?.fileName ? `Dosya: ${newValue.fileName} (${newValue.rowCount} satır)` : 'Karşılaştırma Excel\'i indirildi' };
    case 'EXCEL_TEMPLATE_DOWNLOAD':
      return { label: 'Şablon Excel İndirildi', badge: 'neutral', desc: `Şablon tipi: ${newValue?.type || 'Standart'}` };
    case 'IMPORT_EXCEL_ACTIVE':
      return { label: 'Excel ile Aktif Ürün Kartı Açıldı', badge: 'ACTIVE', desc: newValue?.name ? `Ürün: ${newValue.name} (SKU: ${newValue.sku})` : 'Aktif ürün kartı oluşturuldu' };
    case 'IMPORT_EXCEL_DRAFT':
      return { label: 'Excel ile Taslak Ürün Kartı Açıldı', badge: 'DRAFT', desc: newValue?.name ? `Taslak: ${newValue.name}` : 'Taslak ürün kartı oluşturuldu' };
    case 'CREATE':
      if (entityType === 'PurchaseBatch') {
        return { label: 'Alım Partisi Oluşturuldu', badge: 'ACTIVE', desc: newValue?.referenceNo ? `Referans: ${newValue.referenceNo} (${newValue.items} kalem)` : 'Yeni alım partisi açıldı' };
      }
      return { label: `${entityType} Oluşturuldu`, badge: 'ACTIVE', desc: `Yeni ${entityType} kaydı oluşturuldu` };
    case 'DELETE_BATCH':
      return { label: 'Alım Partisi Silindi', badge: 'FAIL', desc: 'Alım partisi ve ilişkili kayıtlar sistemden tamamen silindi' };
    case 'DELETE_BATCH_ITEM':
      return { label: 'Parti Kalemi Silindi', badge: 'FAIL', desc: 'Alım partisinden ürün kalemi kaldırıldı' };
    case 'UPDATE_BATCH_ITEM':
      return { label: 'Parti Kalemi Güncellendi', badge: 'neutral', desc: 'Parti kaleminin ürün veya barkod eşleşmesi değiştirildi' };
    case 'ASSIGN':
      return { label: 'Parti Personele Yönlendirildi', badge: 'DRAFT', desc: 'Kart hazırlığı için katalog personeline görev atandı' };
    case 'ASSIGNMENT_ACCEPTED':
      return { label: 'Parti Görevi Kabul Edildi', badge: 'ACTIVE', desc: 'Katalog personeli parti hazırlık görevini kabul etti' };
    case 'CARD_WORK_START':
      return { label: 'Kart Hazırlığı Başlatıldı', badge: 'DRAFT', desc: 'Katalog personeli ürün kartı hazırlığına başladı' };
    case 'CARD_WORK_COMPLETE':
      return { label: 'Kart Hazırlığı Tamamlandı', badge: 'ACTIVE', desc: 'Alım partisinin tüm ürün kartları tamamlandı' };
    case 'TRIP_TRANSITION':
      return { label: 'Dış Kabul Sefer Hareketi', badge: 'neutral', desc: newValue?.action ? `Sefer adımı: ${newValue.action} (Durum: ${newValue.status})` : 'Sefer durumu güncellendi' };
    case 'PRE_ACCEPT':
      return { label: 'Dış Kabulde Ürün Okutuldu', badge: 'neutral', desc: 'Tedarikçi sahasında ürün okutuldu' };
    case 'PRE_ACCEPT_EXTRA':
      return { label: 'Manuel Olarak Eklendi', badge: 'ACTIVE', desc: 'Beklenen liste dışındaki manuel eklenen ürün araca yüklendi' };
    case 'BIND_ALTERNATE_BARCODE':
      return { label: 'Alternatif Barkod Eşlendi', badge: 'neutral', desc: 'Farklı barkod mevcut ürün kartına bağlandı' };
    case 'MARK_SHORTAGE':
      return { label: 'Eksik Ürün Bildirildi', badge: 'FAIL', desc: 'Tedarikçi deposunda bulunamayan ürün eksik olarak işaretlendi' };
    case 'SUBSTITUTE_ITEM':
      return { label: 'İkame Ürün Kabul Edildi', badge: 'ACTIVE', desc: 'Eksik ürün yerine tedarikçiden ikame ürün alındı' };
    case 'GOODS_RECEIPT_SCAN':
      return { label: 'İç Kabulde ERP Seri Okutuldu', badge: 'ACTIVE', desc: 'Cihaz depoya kabul edildi' };
    case 'QC_REQUEST_CREATE':
      return { label: 'KK Ürün Talebi Oluşturuldu', badge: 'DRAFT', desc: newValue?.productName ? `Ürün: ${newValue.productName} (${newValue.requestedQty} adet)` : 'KK yöneticisi depodan ürün talep etti' };
    case 'QC_REQUEST_RESPOND':
      return {
        label: newValue?.status === 'NOT_AVAILABLE' ? 'Depoda Ürün Yok Bildirimi' : 'KK Talebi Kabul Edildi',
        badge: newValue?.status === 'NOT_AVAILABLE' ? 'FAIL' : 'ACTIVE',
        desc: newValue?.status === 'NOT_AVAILABLE' ? `Açıklama: ${newValue.responseNote || 'Depoda bulunamadı'}` : 'Talep onaylandı ve teslim fişi oluşturuldu',
      };
    case 'QC_TRANSFER_CREATE':
      return { label: 'KK Giriş Teslim Fişi Açıldı', badge: 'neutral', desc: newValue?.transferNo ? `Fiş: ${newValue.transferNo} (${newValue.unitIds?.length ?? 0} cihaz)` : 'Depodan KK\'ya teslim fişi oluşturuldu' };
    case 'QC_TRANSFER_ACCEPT':
      return { label: 'KK Teslim Fişi Onaylandı', badge: 'ACTIVE', desc: 'KK yöneticisi cihazları teslim aldı' };
    case 'QC_TRANSFER_CANCEL':
      return { label: 'KK Teslim Fişi İptal Edildi', badge: 'FAIL', desc: 'Teslim fişi iptal edildi' };
    case 'QC_INSPECT':
      return { label: 'KK Muayenesi Tamamlandı', badge: 'ACTIVE', desc: newValue?.grade ? `Kalite Derecesi: ${newValue.grade}` : 'Cihaz kalite kontrolünden geçti' };
    case 'QC_CORRECT':
      return { label: 'KK Derece Düzeltmesi (Yönetici)', badge: 'FAIL', desc: `Yönetici kalite derecesini değiştirdi (Gerekçe: ${newValue?.correctionReason || 'Belirtilmedi'})` };
    case 'QC_RELEASE_CREATE':
      return { label: 'KK Çıkış Fişi Açıldı', badge: 'neutral', desc: 'KK yöneticisi depoya çıkış fişi kesti' };
    case 'QC_RELEASE_ACCEPT':
      return { label: 'KK Çıkış Fişi Onaylandı', badge: 'ACTIVE', desc: 'Depo yöneticisi cihazları depoya kabul etti' };
    case 'PUTAWAY':
      return { label: 'Rafa Yerleştirildi', badge: 'ACTIVE', desc: 'Cihaz raf konumuna yerleştirildi' };
    case 'PRICE_UPDATE':
      return { label: 'Fiyat / KDV Değişikliği', badge: 'FAIL', desc: 'Ürün varyant fiyatı veya KDV oranı güncellendi' };
    case 'EQUIVALENCE_CREATE':
      return {
        label: 'Alternatif Kod Grubu Oluşturuldu',
        badge: 'ACTIVE',
        desc: newValue?.altCode ? `Çatı kod: ${newValue.altCode} (${newValue.canonicalName || ''})` : 'Yeni TCH-ALT çatı grubu açıldı',
      };
    case 'EQUIVALENCE_UPDATE':
      return {
        label: 'Alternatif Kod Grubu Güncellendi',
        badge: 'neutral',
        desc: newValue?.altCode ? `${newValue.altCode} çatı grup ayarları düzenlendi` : 'Alternatif kod grubu güncellendi',
      };
    case 'EQUIVALENCE_ADD_MEMBER':
      return {
        label: 'Alternatif Koda Ürün Bağlandı',
        badge: 'ACTIVE',
        desc: newValue?.altCode ? `${newValue.altCode} grubuna varyant eklendi` : 'Alternatif kod grubuna üye eklendi',
      };
    case 'EQUIVALENCE_REMOVE_MEMBER':
      return {
        label: 'Alternatif Koddan Üye Ayrıldı',
        badge: 'FAIL',
        desc: newValue?.altCode ? `${newValue.altCode} grubundan varyant ayrıldı` : 'Alternatif kod grubundan üye çıkarıldı',
      };
    case 'EQUIVALENCE_MERGE':
      return {
        label: 'Alternatif Kod Grupları Birleştirildi',
        badge: 'ACTIVE',
        desc: newValue?.sourceAltCode && newValue?.targetAltCode
          ? `${newValue.sourceAltCode} -> ${newValue.targetAltCode} çatısı altında birleştirildi (alias korundu)`
          : 'İki alternatif kod grubu birleştirildi',
      };
    case 'EQUIVALENCE_CHANNEL_MAP_UPDATE':
      return {
        label: 'Kanal Çıkış Barkod Eşlemesi Güncellendi',
        badge: 'neutral',
        desc: newValue?.channel ? `${newValue.channel} pazaryeri çıkış barkod / SKU kuralı kaydedildi` : 'Kanal barkod eşlemesi güncellendi',
      };
    case 'AUTO_ABSORB_SUPPLIER_EAN':
      return {
        label: 'Aynı Tedarikçi Yeni EAN Absorbe Edildi',
        badge: 'ACTIVE',
        desc: newValue?.absorbedCode
          ? `${newValue.supplierChannel || 'Tedarikçi'} kodu eşleşti; yeni barkod (${newValue.absorbedCode}) mevcut karta bağlandı`
          : 'Aynı tedarikçi ürününe yeni EAN otomatik bağlandı',
      };
    case 'DISPATCH_BY_ALT_CODE':
      return {
        label: 'Alternatif Kod / Kanal Çıkışı Yapıldı',
        badge: 'ACTIVE',
        desc: newValue?.salesChannel
          ? `${newValue.salesChannel} satışı (${newValue.qty || 1} adet) • İade/Fatura Fiziksel Barkod kaydedildi`
          : 'Alternatif kod grubu üzerinden satış çıkışı yapıldı',
      };
    case 'UPDATE':
      if (entityType === 'Product') {
        return { label: 'Ürün Bilgileri Güncellendi', badge: 'neutral', desc: newValue?.name ? `Ürün: ${newValue.name}` : 'Ürün kartı güncellendi' };
      }
      if (entityType === 'Variant') {
        return { label: 'Varyant / Fiyat Güncellendi', badge: 'neutral', desc: 'Varyant bilgileri değiştirildi' };
      }
      return { label: `${entityType} Güncellendi`, badge: 'neutral', desc: `${entityType} kaydı düzenlendi` };
    case 'DELETE':
      return { label: `${entityType} Silindi`, badge: 'FAIL', desc: `${entityType} kaydı silindi` };
    case 'LOGIN':
      return { label: 'Sisteme Başarılı Giriş', badge: 'neutral', desc: 'Kullanıcı oturum açtı' };
    case 'LOGIN_FAILED':
      return { label: 'Hatalı Parola Denemesi', badge: 'FAIL', desc: 'Başarısız oturum açma girişimi' };
    default:
      return { label: action, badge: 'neutral', desc: `${entityType} üzerinde işlem yapıldı` };
  }
}

function AuditLogsTab() {
  const { isActive } = useTabItem();
  const [selectedUserId, setSelectedUserId] = useState('');
  const [selectedCategory, setSelectedCategory] = useState('');
  const [search, setSearch] = useState('');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [page, setPage] = useState(1);
  const [selectedLogDiff, setSelectedLogDiff] = useState<AuditLogItem | null>(null);

  const usersQ = useQuery({
    queryKey: ['admin-users'],
    queryFn: () => api<AdminUser[]>('/admin/users'),
  });

  const statsQ = useQuery<AuditStatsResponse>({
    queryKey: ['audit-stats'],
    queryFn: () => api<AuditStatsResponse>('/admin/audit-logs/stats'),
    refetchInterval: isActive ? 30_000 : false,
  });

  const logsQ = useQuery<AuditLogResponse>({
    queryKey: ['audit-logs', selectedUserId, selectedCategory, search, startDate, endDate, page],
    queryFn: () => {
      const p = new URLSearchParams();
      if (selectedUserId) p.set('userId', selectedUserId);
      if (selectedCategory) p.set('category', selectedCategory);
      if (search.trim()) p.set('search', search.trim());
      if (startDate) p.set('startDate', startDate);
      if (endDate) p.set('endDate', endDate);
      p.set('page', String(page));
      p.set('limit', '50');
      return api<AuditLogResponse>(`/admin/audit-logs?${p.toString()}`);
    },
    refetchInterval: isActive ? 15_000 : false,
  });

  const handleResetFilters = () => {
    setSelectedUserId('');
    setSelectedCategory('');
    setSearch('');
    setStartDate('');
    setEndDate('');
    setPage(1);
  };

  return (
    <>
      {/* İstatistik Özet Kartları */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 14, marginBottom: 16 }}>
        <div className="card" style={{ padding: '14px 18px', marginBottom: 0 }}>
          <div className="muted" style={{ fontSize: 13, fontWeight: 500 }}>Bugün Yapılan İşlemler</div>
          <div style={{ fontSize: 24, fontWeight: 700, color: 'var(--accent)', marginTop: 4 }}>
            {statsQ.data?.todayCount ?? '—'} <span style={{ fontSize: 13, fontWeight: 400 }}>işlem</span>
          </div>
        </div>

        <div className="card" style={{ padding: '14px 18px', marginBottom: 0 }}>
          <div className="muted" style={{ fontSize: 13, fontWeight: 500 }}>Kritik / Hassas İşlemler (Bugün)</div>
          <div style={{ fontSize: 24, fontWeight: 700, color: '#dc2626', marginTop: 4 }}>
            {statsQ.data?.criticalLogs ?? '—'} <span style={{ fontSize: 13, fontWeight: 400 }}>kayıt</span>
          </div>
          <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>Parti silme, fiyat, QC düzeltme, hatalı şifre</div>
        </div>

        <div className="card" style={{ padding: '14px 18px', marginBottom: 0 }}>
          <div className="muted" style={{ fontSize: 13, fontWeight: 500 }}>Toplam Denetim Kaydı</div>
          <div style={{ fontSize: 24, fontWeight: 700, marginTop: 4 }}>
            {statsQ.data?.totalLogs ?? '—'} <span style={{ fontSize: 13, fontWeight: 400 }}>kayıt</span>
          </div>
          <div className="muted" style={{ fontSize: 11, marginTop: 2 }}>Değiştirilemez / Append-only trigger korumalı</div>
        </div>
      </div>

      {/* Filtre ve Arama Alanı */}
      <div className="card" style={{ padding: '16px 20px', marginBottom: 16, backgroundColor: '#fbfcfd' }}>
        <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <div style={{ flex: 1, minWidth: 200 }}>
            <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>İşlem Yapan Personel:</label>
            <select
              value={selectedUserId}
              onChange={(e) => { setSelectedUserId(e.target.value); setPage(1); }}
              style={{ width: '100%', fontSize: 13 }}
            >
              <option value="">Tüm Personeller (Hepsi)</option>
              {usersQ.data?.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.fullName} ({u.roles.map((r) => r.name).join(', ') || 'Rolsüz'})
                </option>
              ))}
            </select>
          </div>

          <div style={{ flex: 1, minWidth: 180 }}>
            <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>İşlem Kategorisi:</label>
            <select
              value={selectedCategory}
              onChange={(e) => { setSelectedCategory(e.target.value); setPage(1); }}
              style={{ width: '100%', fontSize: 13 }}
            >
              <option value="">Tüm Kategoriler</option>
              <option value="EXCEL">📥 Satın Alma &amp; Excel (Yükleme/İndirme)</option>
              <option value="BATCH">📦 Alım Partisi Süreci &amp; Görevler</option>
              <option value="TRIP">🚚 Dış Kabul Seferleri &amp; İkame/Manuel Eklenen</option>
              <option value="RECEIVING">📥 İç Kabul &amp; Depo Girişi</option>
              <option value="QC">🔬 Kalite Kontrol, Talep &amp; Muayene</option>
              <option value="WAREHOUSE">🏢 Depo &amp; Rafa Yerleştirme</option>
              <option value="PRODUCT">🏷️ Katalog, Ürün &amp; Fiyat Değişikliği</option>
              <option value="AUTH">🔐 Güvenlik &amp; Kullanıcı Girişleri</option>
              <option value="USER_ROLE">🛡️ Kullanıcı &amp; Rol Yönetimi</option>
            </select>
          </div>

          <div style={{ flex: 1, minWidth: 200 }}>
            <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 4 }}>Canlı Arama (Parti, Seri, IP):</label>
            <input
              type="text"
              placeholder="Referans no, ERP seri, IP veya işlem…"
              value={search}
              onChange={(e) => { setSearch(e.target.value); setPage(1); }}
              style={{ width: '100%', fontSize: 13 }}
            />
          </div>

          <div style={{ display: 'flex', gap: 6, alignItems: 'flex-end' }}>
            <div>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>Başlangıç:</label>
              <input
                type="date"
                value={startDate}
                onChange={(e) => { setStartDate(e.target.value); setPage(1); }}
                style={{ fontSize: 12, padding: '6px 8px' }}
              />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: 12, fontWeight: 600, marginBottom: 4 }}>Bitiş:</label>
              <input
                type="date"
                value={endDate}
                onChange={(e) => { setEndDate(e.target.value); setPage(1); }}
                style={{ fontSize: 12, padding: '6px 8px' }}
              />
            </div>
          </div>

          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="sm" onClick={handleResetFilters} title="Tüm filtreleri temizle">
              Temizle
            </button>
            <button type="button" className="sm primary" onClick={() => logsQ.refetch()}>
              🔄 Yenile
            </button>
          </div>
        </div>
      </div>

      {/* Log Tablosu */}
      <div className="card flush">
        <div className="card-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <h2 style={{ margin: 0 }}>Sistem Hareket &amp; Denetim Kayıtları</h2>
            <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
              Toplam <strong>{logsQ.data?.total ?? 0}</strong> işlem kayıt altında
            </div>
          </div>
          {logsQ.data && logsQ.data.totalPages > 1 && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <button
                type="button"
                className="sm"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                ← Önceki
              </button>
              <span style={{ fontSize: 12, fontWeight: 600 }}>
                Sayfa {logsQ.data.page} / {logsQ.data.totalPages}
              </span>
              <button
                type="button"
                className="sm"
                disabled={page >= logsQ.data.totalPages}
                onClick={() => setPage((p) => p + 1)}
              >
                Sonraki →
              </button>
            </div>
          )}
        </div>

        <table>
          <thead>
            <tr>
              <th style={{ width: 155 }}>Tarih &amp; Saat</th>
              <th style={{ width: 190 }}>İşlem Yapan Personel</th>
              <th style={{ width: 180 }}>İşlem Türü</th>
              <th style={{ width: 120 }}>Varlık</th>
              <th>İşlem Özeti / Değişiklik Detayı</th>
              <th style={{ width: 90 }}>Fark (Diff)</th>
            </tr>
          </thead>
          <tbody>
            {logsQ.data?.items.map((log) => {
              const meta = getActionMeta(log.action, log.entityType, log.newValue);
              const hasDiff = Boolean(log.oldValue || log.newValue);
              const isCritical =
                meta.badge === 'ARCHIVED' ||
                /^(DELETE_|PURGE_|CANCEL_|EQUIVALENCE_DELETE|LOGIN_FAILED)/.test(log.action) ||
                log.action.includes('REJECT');

              return (
                <tr
                  key={log.id}
                  style={
                    isCritical
                      ? { background: 'rgba(220, 38, 38, 0.08)', boxShadow: 'inset 3px 0 0 #dc2626' }
                      : undefined
                  }
                >
                  <td>
                    <div style={{ fontWeight: 600, fontSize: 12.5 }}>
                      {new Date(log.at).toLocaleDateString('tr-TR')}
                    </div>
                    <div className="muted" style={{ fontSize: 11 }}>
                      {new Date(log.at).toLocaleTimeString('tr-TR')}
                    </div>
                  </td>
                  <td>
                    {log.user ? (
                      <div>
                        <div style={{ fontWeight: 600 }}>{log.user.fullName}</div>
                        <div className="muted" style={{ fontSize: 11 }}>
                          {log.user.roles.join(', ') || 'Rolsüz'}
                        </div>
                      </div>
                    ) : (
                      <span className="muted">Sistem / Arka Plan</span>
                    )}
                    {log.ip && (
                      <div className="muted" style={{ fontSize: 10 }}>IP: {log.ip}</div>
                    )}
                  </td>
                  <td>
                    <span className={`badge ${meta.badge}`} style={{ fontSize: 11, display: 'inline-block' }}>
                      {meta.label}
                    </span>
                    <div className="muted" style={{ fontSize: 10, marginTop: 2 }}>
                      <code>{log.action}</code>
                    </div>
                  </td>
                  <td>
                    <span className="code-pill" style={{ fontSize: 11 }}>
                      {log.entityType}
                    </span>
                    <div className="muted" style={{ fontSize: 10, marginTop: 2, wordBreak: 'break-all' }}>
                      {log.entityId ? (log.entityId.length > 16 ? `${log.entityId.slice(0, 14)}…` : log.entityId) : '—'}
                    </div>
                  </td>
                  <td>
                    <div style={{ fontSize: 13, fontWeight: 500 }}>{meta.desc}</div>
                  </td>
                  <td style={{ textAlign: 'center' }}>
                    {hasDiff ? (
                      <button
                        type="button"
                        className="sm"
                        onClick={() => setSelectedLogDiff(log)}
                        title="İşlem öncesi ve sonrası değerleri inceleyin"
                      >
                        İncele 🔍
                      </button>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                </tr>
              );
            })}
            {logsQ.isLoading && (
              <tr>
                <td colSpan={6} className="muted">Denetim logları yükleniyor…</td>
              </tr>
            )}
            {!logsQ.isLoading && (logsQ.data?.items.length ?? 0) === 0 && (
              <tr>
                <td colSpan={6} className="muted">Seçili filtrelere uygun denetim kaydı bulunamadı.</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* ── MODAL: DIFF & LOG DETAYI ── */}
      {selectedLogDiff && (
        <div
          style={{
            position: 'fixed',
            inset: 0,
            backgroundColor: 'rgba(0,0,0,0.5)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            zIndex: 1000,
            padding: 16,
          }}
          onClick={() => setSelectedLogDiff(null)}
        >
          <div
            className="card"
            style={{
              width: '100%',
              maxWidth: 760,
              maxHeight: '90vh',
              overflowY: 'auto',
              background: '#fff',
              borderRadius: 12,
              padding: 24,
            }}
            onClick={(e) => e.stopPropagation()}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 14 }}>
              <div>
                <h3 style={{ margin: 0, fontSize: 17 }}>İşlem Denetim Detayı &amp; Fark (Diff)</h3>
                <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                  Kayıt ID: <strong>#{selectedLogDiff.id}</strong> · {new Date(selectedLogDiff.at).toLocaleString('tr-TR')}
                </div>
              </div>
              <button
                type="button"
                className="sm"
                onClick={() => setSelectedLogDiff(null)}
                style={{ border: 'none', background: 'transparent', fontSize: 18, cursor: 'pointer' }}
              >
                ✕
              </button>
            </div>

            {/* Bilgi Kutusu */}
            <div style={{ backgroundColor: '#f8fafc', padding: '12px 16px', borderRadius: 8, marginBottom: 16, border: '1px solid #e2e8f0', fontSize: 13 }}>
              <div><strong>Personel:</strong> {selectedLogDiff.user ? `${selectedLogDiff.user.fullName} (${selectedLogDiff.user.email})` : 'Sistem'}</div>
              <div style={{ marginTop: 4 }}><strong>İşlem / Eylem:</strong> <code>{selectedLogDiff.action}</code> ({selectedLogDiff.entityType})</div>
              <div style={{ marginTop: 4 }}><strong>Varlık ID:</strong> <code>{selectedLogDiff.entityId}</code></div>
              {selectedLogDiff.ip && <div style={{ marginTop: 4 }}><strong>IP / Tarayıcı:</strong> {selectedLogDiff.ip} · <span className="muted" style={{ fontSize: 11 }}>{selectedLogDiff.userAgent}</span></div>}
            </div>

            {/* Yan Yana Diff */}
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
              <div>
                <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6, color: '#b91c1c' }}>
                  ◀ Önceki Değer (Old Value):
                </div>
                <pre
                  style={{
                    backgroundColor: '#fff1f2',
                    border: '1px solid #fecdd3',
                    padding: 12,
                    borderRadius: 6,
                    fontSize: 12,
                    maxHeight: 320,
                    overflowY: 'auto',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-all',
                  }}
                >
                  {selectedLogDiff.oldValue ? JSON.stringify(selectedLogDiff.oldValue, null, 2) : '(Boş / Yeni Kayıt)'}
                </pre>
              </div>

              <div>
                <div style={{ fontWeight: 600, fontSize: 13, marginBottom: 6, color: '#15803d' }}>
                  ▶ Yeni Değer (New Value):
                </div>
                <pre
                  style={{
                    backgroundColor: '#f0fdf4',
                    border: '1px solid #bbf7d0',
                    padding: 12,
                    borderRadius: 6,
                    fontSize: 12,
                    maxHeight: 320,
                    overflowY: 'auto',
                    whiteSpace: 'pre-wrap',
                    wordBreak: 'break-all',
                  }}
                >
                  {selectedLogDiff.newValue ? JSON.stringify(selectedLogDiff.newValue, null, 2) : '(Boş / Silindi)'}
                </pre>
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 16 }}>
              <button type="button" className="primary" onClick={() => setSelectedLogDiff(null)}>
                Kapat
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
