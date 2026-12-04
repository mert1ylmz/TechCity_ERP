import { BadRequestException } from '@nestjs/common';
import { assertMarketplaceGradeAuthorization, marketplaceSellableGrades } from './grade-policy';

describe('pazaryeri derece politikası', () => {
  it('D ve E dereceleri yetkiden bağımsız reddedilir', () => {
    const admin = { permissions: ['user.manage', 'qc.manage'] };
    expect(() => assertMarketplaceGradeAuthorization(['A', 'D1'] as never, admin)).toThrow(BadRequestException);
    expect(() => assertMarketplaceGradeAuthorization(['D'] as never, admin)).toThrow(BadRequestException);
    expect(() => assertMarketplaceGradeAuthorization(['E6'] as never, admin)).toThrow(BadRequestException);
    expect(() => assertMarketplaceGradeAuthorization(['A', 'B', 'C'] as never, admin)).not.toThrow();
  });

  it('eski listelemelerde kalan D/E dereceleri stok ve tahsisten düşülür', () => {
    expect(marketplaceSellableGrades(['A', 'D', 'D3', 'C', 'E4'])).toEqual(['A', 'C']);
    expect(marketplaceSellableGrades(null)).toEqual([]);
  });
});
