import { PrismaClient } from '@prisma/client';
import * as argon2 from 'argon2';
import { DEFAULT_ROLES } from '@techcity/shared';

const prisma = new PrismaClient();

async function main() {
  for (const [name, permissions] of Object.entries(DEFAULT_ROLES)) {
    await prisma.role.upsert({ where: { name }, update: { permissions }, create: { name, permissions } });
  }
  const email = (process.env.SEED_ADMIN_EMAIL ?? 'admin@techcity.local').toLowerCase();
  const password = process.env.SEED_ADMIN_PASSWORD;
  if (!password || password.length < 12) throw new Error('SEED_ADMIN_PASSWORD en az 12 karakter olmalı');
  const admin = await prisma.user.upsert({
    where: { email },
    update: {},
    create: { email, fullName: 'Sistem Yöneticisi', passwordHash: await argon2.hash(password, { type: argon2.argon2id }) },
  });
  const role = await prisma.role.findUniqueOrThrow({ where: { name: 'Yönetici' } });
  await prisma.userRole.upsert({
    where: { userId_roleId: { userId: admin.id, roleId: role.id } },
    update: {},
    create: { userId: admin.id, roleId: role.id },
  });
  const wh = await prisma.warehouse.upsert({ where: { name: 'Ana Depo' }, update: {}, create: { name: 'Ana Depo' } });
  const locs = [
    ['STAGING-01', 'STAGING'],
    ['IADE-01', 'RETURN_QUARANTINE'],
    ['SERVIS-01', 'SERVICE'],
    ['DIS-SERVIS', 'EXTERNAL_SERVICE'],
    ['HURDA-01', 'SCRAP'],
  ] as const;
  for (const [code, type] of locs) {
    await prisma.location.upsert({
      where: { warehouseId_code: { warehouseId: wh.id, code } },
      update: {},
      create: { warehouseId: wh.id, code, type },
    });
  }
  console.log('Seed tamamlandı:', email);
}

main().finally(() => prisma.$disconnect());
