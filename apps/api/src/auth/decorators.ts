import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';

export const IS_PUBLIC = 'isPublic';
export const PERMS_KEY = 'permissions';

export const Public = () => SetMetadata(IS_PUBLIC, true);
export const RequirePermissions = (...perms: string[]) => SetMetadata(PERMS_KEY, perms);

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  roles?: string[];
  permissions: string[];
}

export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthUser => {
  return ctx.switchToHttp().getRequest().user;
});

/** Denetim kaydı için istek bağlamı. */
export const AuditCtx = createParamDecorator((_: unknown, ctx: ExecutionContext) => {
  const req = ctx.switchToHttp().getRequest();
  return { userId: req.user?.id, ip: req.ip, userAgent: req.headers['user-agent'] };
});
