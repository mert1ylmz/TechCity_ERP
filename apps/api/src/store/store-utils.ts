import { PrismaService } from '../prisma/prisma.service';

export function storeDocNo(prefix: string, seq: number): string {
  const now = new Date();
  const ymd = [now.getFullYear(), String(now.getMonth() + 1).padStart(2, '0'), String(now.getDate()).padStart(2, '0')].join('');
  return `${prefix}-${ymd}-${String(seq).padStart(3, '0')}${Math.floor(10 + Math.random() * 90)}`;
}

export async function fetchUserNames(prisma: PrismaService, ids: Array<string | null | undefined>) {
  const uniq = Array.from(new Set(ids.filter((x): x is string => Boolean(x))));
  if (uniq.length === 0) return new Map<string, string>();
  const users = await prisma.user.findMany({ where: { id: { in: uniq } }, select: { id: true, fullName: true } });
  return new Map(users.map((u) => [u.id, u.fullName]));
}

export const hasPerm = (user: { permissions: string[] }, perm: string) =>
  user.permissions.includes(perm) || user.permissions.includes('user.manage');
