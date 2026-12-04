import { BadRequestException } from '@nestjs/common';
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
export const MARKETPLACE_E_GRADES: QcGrade[] = [
  QcGrade.E,
  QcGrade.E1,
  QcGrade.E2,
  QcGrade.E3,
  QcGrade.E4,
  QcGrade.E5,
  QcGrade.E6,
];
/** Pazaryerlerine hiçbir koşulda açılamayan dereceler (D ve E aileleri). */
export const MARKETPLACE_BLOCKED_GRADES: QcGrade[] = [...MARKETPLACE_D_GRADES, ...MARKETPLACE_E_GRADES];

export const isMarketplaceGrade = (g: QcGrade | string | null | undefined) =>
  Boolean(g) && !MARKETPLACE_BLOCKED_GRADES.includes(g as QcGrade);

/** Listeleme / hesap derecelerinden pazaryerine açılabilecek olanları bırakır (eski kayıtlarda kalan D/E dereceleri dahil). */
export function marketplaceSellableGrades(grades: readonly (QcGrade | string)[] | null | undefined): QcGrade[] {
  return (grades ?? []).filter((g): g is QcGrade => isMarketplaceGrade(g));
}

export function assertMarketplaceGradeAuthorization(grades: QcGrade[] | undefined, _user?: { permissions?: string[] }) {
  if (!grades || grades.length === 0) return;
  const blocked = grades.filter((g) => MARKETPLACE_BLOCKED_GRADES.includes(g));
  if (blocked.length > 0) {
    throw new BadRequestException(
      `D ve E kalite dereceli ürünler pazaryerlerine açılamaz (${blocked.join(', ')}). Bu ürünler yalnızca fiziksel mağazada satılabilir.`,
    );
  }
}
