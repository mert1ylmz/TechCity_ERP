import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { QcGrade } from '@prisma/client';

export const MARKETPLACE_STANDARD_GRADES: QcGrade[] = [QcGrade.A, QcGrade.B, QcGrade.C];
export const MARKETPLACE_D_GRADES: QcGrade[] = [
  QcGrade.D,
  QcGrade.D1,
  QcGrade.D2,
  QcGrade.D3,
  QcGrade.D4,
  QcGrade.D5,
];
export const MARKETPLACE_BLOCKED_GRADES: QcGrade[] = [
  QcGrade.E,
  QcGrade.E1,
  QcGrade.E2,
  QcGrade.E3,
  QcGrade.E4,
  QcGrade.E5,
];

export function canUserApproveDGrade(user?: { permissions?: string[] }): boolean {
  if (!user?.permissions) return false;
  return user.permissions.includes('user.manage') || user.permissions.includes('qc.manage');
}

export function assertMarketplaceGradeAuthorization(
  grades: QcGrade[] | undefined,
  user?: { permissions?: string[] },
) {
  if (!grades || grades.length === 0) return;

  if (grades.some((g) => MARKETPLACE_BLOCKED_GRADES.includes(g))) {
    throw new BadRequestException('E kalite dereceli ürünler pazaryerine eklenemez.');
  }

  if (grades.some((g) => MARKETPLACE_D_GRADES.includes(g)) && !canUserApproveDGrade(user)) {
    throw new ForbiddenException(
      'D kalite dereceli ürünlerin pazaryerine eklenmesi yalnızca yetkili (Yönetici / KK Yetkilisi) onayı ile yapılabilir.',
    );
  }
}
