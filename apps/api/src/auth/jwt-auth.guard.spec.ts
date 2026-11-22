import { ExecutionContext, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { JwtAuthGuard, invalidateUserAuthCache } from './jwt-auth.guard';

describe('JwtAuthGuard', () => {
  let guard: JwtAuthGuard;
  let reflector: jest.Mocked<Reflector>;
  let jwt: jest.Mocked<JwtService>;
  let prisma: { user: { findUnique: jest.Mock } };

  beforeEach(() => {
    invalidateUserAuthCache();
    reflector = {
      getAllAndOverride: jest.fn().mockReturnValue(false),
    } as any;
    jwt = {
      verifyAsync: jest.fn().mockResolvedValue({ sub: 'u-123' }),
    } as any;
    prisma = {
      user: {
        findUnique: jest.fn().mockResolvedValue({
          id: 'u-123',
          email: 'test@example.com',
          fullName: 'Test User',
          isActive: true,
          roles: [{ role: { name: 'Yönetici', permissions: ['catalog.read', 'warehouse.read'] } }],
        }),
      },
    };
    guard = new JwtAuthGuard(reflector, jwt, prisma as any);
  });

  const makeCtx = (authHeader?: string) => {
    const req: any = { headers: { authorization: authHeader } };
    const ctx = {
      getHandler: () => ({}),
      getClass: () => ({}),
      switchToHttp: () => ({
        getRequest: () => req,
      }),
    } as unknown as ExecutionContext;
    return { ctx, req };
  };

  it('Authorization başlığı eksikse 401 fırlatır', async () => {
    const { ctx } = makeCtx(undefined);
    await expect(guard.canActivate(ctx)).rejects.toThrow(UnauthorizedException);
  });

  it('İlk istekte DB sorgusu yapar, ikinci istekte önbellekten hızlı döner', async () => {
    const { ctx: ctx1, req: req1 } = makeCtx('Bearer valid-token');
    const res1 = await guard.canActivate(ctx1);
    expect(res1).toBe(true);
    expect(prisma.user.findUnique).toHaveBeenCalledTimes(1);
    expect(req1.user.email).toBe('test@example.com');
    expect(req1.user.permissions).toContain('catalog.read');

    // İkinci istek
    const { ctx: ctx2, req: req2 } = makeCtx('Bearer valid-token');
    const res2 = await guard.canActivate(ctx2);
    expect(res2).toBe(true);
    expect(prisma.user.findUnique).toHaveBeenCalledTimes(1); // Tekrar DB'ye gitmedi!
    expect(req2.user.email).toBe('test@example.com');
  });

  it('invalidateUserAuthCache çağrıldığında sonraki istekte DB tekrar sorgulanır', async () => {
    const { ctx: ctx1 } = makeCtx('Bearer valid-token');
    await guard.canActivate(ctx1);
    expect(prisma.user.findUnique).toHaveBeenCalledTimes(1);

    invalidateUserAuthCache('u-123');

    const { ctx: ctx2 } = makeCtx('Bearer valid-token');
    await guard.canActivate(ctx2);
    expect(prisma.user.findUnique).toHaveBeenCalledTimes(2);
  });
});
