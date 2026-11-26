import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import * as argon2 from 'argon2';
import { ALL_PERMISSIONS, DEFAULT_ROLES, PERMISSION_META } from '@techcity/shared';
import { AuditContext, AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { CreateRoleDto, CreateUserDto, UpdateRoleDto, UpdateUserDto } from './dto';
import { invalidateUserAuthCache } from '../auth/jwt-auth.guard';

const ADMIN_ROLE = 'Yönetici';

@Injectable()
export class AdminService {
  constructor(private prisma: PrismaService, private audit: AuditService) {}

  // ───────── Kullanıcılar ─────────
  async listUsers() {
    const users = await this.prisma.user.findMany({
      orderBy: { fullName: 'asc' },
      include: { roles: { include: { role: { select: { id: true, name: true } } } } },
    });
    return users.map((u) => ({
      id: u.id,
      email: u.email,
      fullName: u.fullName,
      isActive: u.isActive,
      lockedUntil: u.lockedUntil,
      createdAt: u.createdAt,
      roles: u.roles.map((r) => r.role),
    }));
  }

  private async validateRoleIds(roleIds: string[]) {
    if (roleIds.length === 0) return;
    const found = await this.prisma.role.count({ where: { id: { in: roleIds } } });
    if (found !== roleIds.length) throw new BadRequestException('Seçilen rollerden biri bulunamadı');
  }

  async createUser(ctx: AuditContext, dto: CreateUserDto) {
    const email = dto.email.trim().toLowerCase();
    if (await this.prisma.user.findUnique({ where: { email } })) throw new ConflictException('Bu e-posta ile kayıtlı kullanıcı zaten var');
    await this.validateRoleIds(dto.roleIds);
    const passwordHash = await argon2.hash(dto.password, { type: argon2.argon2id });
    return this.prisma.$transaction(async (tx) => {
      const user = await tx.user.create({
        data: {
          email,
          fullName: dto.fullName.trim(),
          passwordHash,
          roles: { create: dto.roleIds.map((roleId) => ({ roleId })) },
        },
      });
      await this.audit.log(ctx, 'CREATE', 'User', user.id, undefined, { email, fullName: user.fullName, roleIds: dto.roleIds }, tx);
      return { id: user.id, email: user.email, fullName: user.fullName };
    });
  }

  /** Sistemde en az bir aktif yönetici kalmasını garanti eder. */
  private async assertAdminRemains(excludeUserId: string, willBeAdmin: boolean, willBeActive: boolean) {
    if (willBeAdmin && willBeActive) return;
    const others = await this.prisma.user.count({
      where: { id: { not: excludeUserId }, isActive: true, roles: { some: { role: { name: ADMIN_ROLE } } } },
    });
    if (others === 0) throw new BadRequestException('Sistemde en az bir aktif Yönetici kalmalıdır');
  }

  async updateUser(ctx: AuditContext, id: string, dto: UpdateUserDto) {
    const user = await this.prisma.user.findUnique({ where: { id }, include: { roles: { include: { role: true } } } });
    if (!user) throw new NotFoundException('Kullanıcı bulunamadı');
    if (dto.roleIds) await this.validateRoleIds(dto.roleIds);

    const wasAdmin = user.roles.some((r) => r.role.name === ADMIN_ROLE);
    let willBeAdmin = wasAdmin;
    if (dto.roleIds) {
      const adminRole = await this.prisma.role.findUnique({ where: { name: ADMIN_ROLE } });
      willBeAdmin = !!adminRole && dto.roleIds.includes(adminRole.id);
    }
    const willBeActive = dto.isActive ?? user.isActive;
    if (wasAdmin && (!willBeAdmin || !willBeActive)) await this.assertAdminRemains(id, willBeAdmin, willBeActive);
    if (id === ctx.userId && dto.isActive === false) throw new BadRequestException('Kendi hesabınızı pasifleştiremezsiniz');

    const passwordHash = dto.newPassword ? await argon2.hash(dto.newPassword, { type: argon2.argon2id }) : undefined;
    return this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id },
        data: {
          fullName: dto.fullName?.trim(),
          isActive: dto.isActive,
          ...(passwordHash ? { passwordHash, failedLogins: 0, lockedUntil: null } : {}),
        },
      });
      if (dto.roleIds) {
        await tx.userRole.deleteMany({ where: { userId: id } });
        await tx.userRole.createMany({ data: dto.roleIds.map((roleId) => ({ userId: id, roleId })) });
      }
      // Pasifleştirilen veya parolası değişen kullanıcının oturumları kapatılır.
      if (dto.isActive === false || passwordHash) {
        await tx.session.updateMany({ where: { userId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      }
      await this.audit.log(
        ctx,
        'UPDATE',
        'User',
        id,
        { fullName: user.fullName, isActive: user.isActive, roleIds: user.roles.map((r) => r.roleId) },
        {
          fullName: dto.fullName?.trim() ?? user.fullName,
          isActive: willBeActive,
          roleIds: dto.roleIds ?? user.roles.map((r) => r.roleId),
          passwordChanged: Boolean(passwordHash),
        },
        tx,
      );
      invalidateUserAuthCache(id);
      return { ok: true };
    });
  }

  // ───────── Roller ve yetkiler ─────────
  async listRoles() {
    const roles = await this.prisma.role.findMany({ orderBy: { name: 'asc' }, include: { _count: { select: { users: true } } } });
    return {
      roles: roles.map((r) => ({
        id: r.id,
        name: r.name,
        permissions: r.name === ADMIN_ROLE ? [...ALL_PERMISSIONS] : r.permissions,
        userCount: r._count.users,
        locked: r.name === ADMIN_ROLE,
        builtIn: r.name in DEFAULT_ROLES,
      })),
      permissions: ALL_PERMISSIONS.map((key) => ({ key, ...PERMISSION_META[key] })),
    };
  }

  private validatePermissions(perms: string[]) {
    const unknown = perms.filter((p) => !(ALL_PERMISSIONS as readonly string[]).includes(p));
    if (unknown.length) throw new BadRequestException(`Bilinmeyen yetki: ${unknown.join(', ')}`);
  }

  async createRole(ctx: AuditContext, dto: CreateRoleDto) {
    this.validatePermissions(dto.permissions);
    const name = dto.name.trim();
    if (await this.prisma.role.findUnique({ where: { name } })) throw new ConflictException('Bu isimde bir rol zaten var');
    const role = await this.prisma.role.create({ data: { name, permissions: dto.permissions } });
    await this.audit.log(ctx, 'CREATE', 'Role', role.id, undefined, role);
    return role;
  }

  async updateRole(ctx: AuditContext, id: string, dto: UpdateRoleDto) {
    const role = await this.prisma.role.findUnique({ where: { id } });
    if (!role) throw new NotFoundException('Rol bulunamadı');
    if (role.name === ADMIN_ROLE) throw new BadRequestException('Yönetici rolünün yetkileri değiştirilemez (tüm yetkilere sahiptir)');
    this.validatePermissions(dto.permissions);
    const name = dto.name?.trim();
    if (name && name !== role.name) {
      if (role.name in DEFAULT_ROLES) throw new BadRequestException('Hazır rollerin adı değiştirilemez');
      if (await this.prisma.role.findUnique({ where: { name } })) throw new ConflictException('Bu isimde bir rol zaten var');
    }
    const updated = await this.prisma.role.update({ where: { id }, data: { name: name || undefined, permissions: dto.permissions } });
    await this.audit.log(ctx, 'UPDATE', 'Role', id, { name: role.name, permissions: role.permissions }, { name: updated.name, permissions: updated.permissions });
    invalidateUserAuthCache();
    return updated;
  }

  async deleteRole(ctx: AuditContext, id: string) {
    const role = await this.prisma.role.findUnique({ where: { id }, include: { _count: { select: { users: true } } } });
    if (!role) throw new NotFoundException('Rol bulunamadı');
    if (role.name in DEFAULT_ROLES) throw new BadRequestException('Hazır roller silinemez');
    if (role._count.users > 0) throw new BadRequestException('Bu role atanmış kullanıcılar var; önce kullanıcıların rolünü değiştirin');
    await this.prisma.role.delete({ where: { id } });
    await this.audit.log(ctx, 'DELETE', 'Role', id, { name: role.name, permissions: role.permissions }, undefined);
    invalidateUserAuthCache();
    return { ok: true };
  }

  // ───────── Denetim İzi & Aktivite Logları ─────────
  async listAuditLogs(query?: {
    userId?: string;
    category?: string;
    action?: string;
    startDate?: string;
    endDate?: string;
    search?: string;
    page?: number;
    limit?: number;
  }) {
    const page = Math.max(1, Number(query?.page) || 1);
    const limit = Math.min(100, Math.max(10, Number(query?.limit) || 50));
    const skip = (page - 1) * limit;

    const where: any = {};

    if (query?.userId) {
      where.userId = query.userId;
    }

    if (query?.action) {
      where.action = query.action;
    }

    if (query?.category) {
      const cat = query.category.toUpperCase();
      if (cat === 'EXCEL') {
        where.OR = [
          { action: { in: ['EXCEL_EXPORT', 'EXCEL_TEMPLATE_DOWNLOAD', 'IMPORT_EXCEL_ACTIVE', 'IMPORT_EXCEL_DRAFT'] } },
          { entityType: 'CatalogImportComparison' },
        ];
      } else if (cat === 'BATCH') {
        where.entityType = { in: ['PurchaseBatch', 'PurchaseBatchItem'] };
      } else if (cat === 'TRIP') {
        where.OR = [
          { entityType: { in: ['PreAcceptTrip', 'BatchSubstitution'] } },
          { action: { in: ['TRIP_TRANSITION', 'PRE_ACCEPT', 'PRE_ACCEPT_EXTRA', 'BIND_ALTERNATE_BARCODE', 'MARK_SHORTAGE', 'SUBSTITUTE_ITEM'] } },
        ];
      } else if (cat === 'QC') {
        where.OR = [
          { entityType: { in: ['QcRequest', 'QcTransfer', 'QcRelease', 'QcInspection'] } },
          { action: { startsWith: 'QC_' } },
        ];
      } else if (cat === 'WAREHOUSE') {
        where.OR = [
          { action: { in: ['PUTAWAY', 'CREATE_LOCATION', 'CREATE_WAREHOUSE'] } },
          { entityType: { in: ['Warehouse', 'Location', 'StockMovement'] } },
        ];
      } else if (cat === 'PRODUCT') {
        where.entityType = { in: ['Product', 'Variant', 'ProductBarcode'] };
      } else if (cat === 'AUTH') {
        where.action = { in: ['LOGIN', 'LOGIN_FAILED'] };
      } else if (cat === 'USER_ROLE') {
        where.entityType = { in: ['User', 'Role'] };
      }
    }

    if (query?.startDate || query?.endDate) {
      where.at = {};
      if (query.startDate) where.at.gte = new Date(query.startDate);
      if (query.endDate) {
        const end = new Date(query.endDate);
        end.setHours(23, 59, 59, 999);
        where.at.lte = end;
      }
    }

    if (query?.search?.trim()) {
      const term = query.search.trim();
      where.OR = [
        { action: { contains: term, mode: 'insensitive' } },
        { entityType: { contains: term, mode: 'insensitive' } },
        { entityId: { contains: term, mode: 'insensitive' } },
        { ip: { contains: term, mode: 'insensitive' } },
      ];
    }

    const [total, logs] = await Promise.all([
      this.prisma.auditLog.count({ where }),
      this.prisma.auditLog.findMany({
        where,
        orderBy: { at: 'desc' },
        skip,
        take: limit,
      }),
    ]);

    const userIds = [...new Set(logs.map((l) => l.userId).filter(Boolean) as string[])];
    const users = userIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: userIds } },
          select: {
            id: true,
            fullName: true,
            email: true,
            roles: { select: { role: { select: { name: true } } } },
          },
        })
      : [];

    const userMap = new Map(
      users.map((u) => [
        u.id,
        {
          id: u.id,
          fullName: u.fullName,
          email: u.email,
          roles: u.roles.map((r) => r.role.name),
        },
      ]),
    );

    const items = logs.map((log) => ({
      id: log.id.toString(),
      at: log.at,
      action: log.action,
      entityType: log.entityType,
      entityId: log.entityId,
      oldValue: log.oldValue,
      newValue: log.newValue,
      ip: log.ip,
      userAgent: log.userAgent,
      user: log.userId ? userMap.get(log.userId) ?? { id: log.userId, fullName: 'Silinmiş Kullanıcı', email: '', roles: [] } : null,
    }));

    return {
      items,
      total,
      page,
      limit,
      totalPages: Math.ceil(total / limit),
    };
  }

  async getAuditStats() {
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    const [todayCount, totalLogs, criticalLogs] = await Promise.all([
      this.prisma.auditLog.count({ where: { at: { gte: today } } }),
      this.prisma.auditLog.count(),
      this.prisma.auditLog.count({
        where: {
          at: { gte: today },
          OR: [
            { action: { startsWith: 'DELETE_' } },
            { action: { startsWith: 'PURGE_' } },
            { action: { startsWith: 'CANCEL_' } },
            { action: { contains: 'REJECT' } },
            { action: { in: ['EQUIVALENCE_DELETE', 'PRICE_UPDATE', 'QC_TRANSFER_CANCEL', 'LOGIN_FAILED'] } },
          ],
        },
      }),
    ]);

    return {
      todayCount,
      totalLogs,
      criticalLogs,
    };
  }
}
