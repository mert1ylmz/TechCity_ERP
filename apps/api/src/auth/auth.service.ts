import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { createHash, randomBytes } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';

const MAX_FAILED = 5;
const LOCK_MINUTES = 15;
const REFRESH_DAYS = 7;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

@Injectable()
export class AuthService {
  constructor(private prisma: PrismaService, private jwt: JwtService, private audit: AuditService) {}

  async login(email: string, password: string, ip?: string, userAgent?: string) {
    const user = await this.prisma.user.findUnique({ where: { email: email.trim().toLowerCase() } });
    const ctx = { userId: user?.id, ip, userAgent };
    // Kullanıcı yoksa da hash doğrulaması yapılır (zamanlama farkıyla kullanıcı keşfini zorlaştırır).
    const hash = user?.passwordHash ?? '$argon2id$v=19$m=65536,t=3,p=4$c29tZXNhbHRzb21lc2FsdA$Zm9vYmFyYmF6cXV4Zm9vYmFyYmF6cXV4Zm9vYmFyYmF6cXV4';
    const ok = await argon2.verify(hash, password).catch(() => false);

    if (!user || !user.isActive) throw new UnauthorizedException('E-posta veya parola hatalı');
    if (user.lockedUntil && user.lockedUntil > new Date()) {
      throw new UnauthorizedException('Hesap geçici olarak kilitli. Lütfen daha sonra tekrar deneyin.');
    }
    if (!ok) {
      const failed = user.failedLogins + 1;
      await this.prisma.user.update({
        where: { id: user.id },
        data: {
          failedLogins: failed >= MAX_FAILED ? 0 : failed,
          lockedUntil: failed >= MAX_FAILED ? new Date(Date.now() + LOCK_MINUTES * 60_000) : null,
        },
      });
      await this.audit.log(ctx, 'LOGIN_FAILED', 'User', user.id);
      throw new UnauthorizedException('E-posta veya parola hatalı');
    }
    await this.prisma.user.update({ where: { id: user.id }, data: { failedLogins: 0, lockedUntil: null } });
    await this.audit.log(ctx, 'LOGIN', 'User', user.id);
    return this.issueTokens(user.id, ip, userAgent);
  }

  async refresh(refreshToken: string, ip?: string, userAgent?: string) {
    const session = await this.prisma.session.findUnique({ where: { tokenHash: sha256(refreshToken) } });
    if (!session || session.revokedAt || session.expiresAt < new Date()) {
      // Geçersiz/yeniden kullanılmış token: şüpheli, o kullanıcının tüm oturumları kapatılır.
      if (session?.revokedAt) {
        await this.prisma.session.updateMany({ where: { userId: session.userId, revokedAt: null }, data: { revokedAt: new Date() } });
      }
      throw new UnauthorizedException();
    }
    await this.prisma.session.update({ where: { id: session.id }, data: { revokedAt: new Date() } });
    return this.issueTokens(session.userId, ip, userAgent);
  }

  async logout(refreshToken: string) {
    await this.prisma.session.updateMany({ where: { tokenHash: sha256(refreshToken), revokedAt: null }, data: { revokedAt: new Date() } });
  }

  private async issueTokens(userId: string, ip?: string, userAgent?: string) {
    const refreshToken = randomBytes(48).toString('base64url');
    await this.prisma.session.create({
      data: {
        userId,
        tokenHash: sha256(refreshToken),
        expiresAt: new Date(Date.now() + REFRESH_DAYS * 86_400_000),
        ip,
        userAgent,
      },
    });
    const accessToken = await this.jwt.signAsync({ sub: userId });
    return { accessToken, refreshToken };
  }
}
