import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { PrismaService } from '../prisma/prisma.service';
import { IS_PUBLIC } from './decorators';

interface CachedAuthUser {
  id: string;
  email: string;
  fullName: string;
  isActive: boolean;
  roles: string[];
  permissions: string[];
  expiresAt: number;
}

const USER_AUTH_CACHE = new Map<string, CachedAuthUser>();
const AUTH_CACHE_TTL_MS = 30_000; // 30 saniye TTL

/** Kullanıcı yetkileri veya aktiflik durumu değiştiğinde önbellekten siler */
export function invalidateUserAuthCache(userId?: string): void {
  if (userId) {
    USER_AUTH_CACHE.delete(userId);
  } else {
    USER_AUTH_CACHE.clear();
  }
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private reflector: Reflector, private jwt: JwtService, private prisma: PrismaService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const req = ctx.switchToHttp().getRequest();
    const header: string | undefined = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) throw new UnauthorizedException();
    let payload: { sub: string };
    try {
      payload = await this.jwt.verifyAsync(header.slice(7));
    } catch {
      throw new UnauthorizedException();
    }

    const userId = payload.sub;
    const now = Date.now();

    // Periyodik hafif temizlik: Harita çok büyürse süresi geçmişleri temizle
    if (USER_AUTH_CACHE.size > 1000) {
      for (const [key, val] of USER_AUTH_CACHE.entries()) {
        if (val.expiresAt <= now) USER_AUTH_CACHE.delete(key);
      }
    }

    const cached = USER_AUTH_CACHE.get(userId);
    if (cached && cached.expiresAt > now) {
      if (!cached.isActive) {
        USER_AUTH_CACHE.delete(userId);
        throw new UnauthorizedException();
      }
      req.user = {
        id: cached.id,
        email: cached.email,
        fullName: cached.fullName,
        roles: cached.roles,
        permissions: cached.permissions,
      };
      return true;
    }

    // Yetkiler DB'den okunur ve 30s TTL ile önbelleğe alınır.
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { roles: { include: { role: true } } },
    });
    if (!user || !user.isActive) {
      USER_AUTH_CACHE.delete(userId);
      throw new UnauthorizedException();
    }

    const roles = user.roles.map((r) => r.role.name);
    const permissions = [...new Set(user.roles.flatMap((r) => r.role.permissions))];
    USER_AUTH_CACHE.set(userId, {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      isActive: user.isActive,
      roles,
      permissions,
      expiresAt: now + AUTH_CACHE_TTL_MS,
    });

    req.user = {
      id: user.id,
      email: user.email,
      fullName: user.fullName,
      roles,
      permissions,
    };
    return true;
  }
}
