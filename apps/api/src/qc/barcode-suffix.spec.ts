import { applyConditionBarcodeSuffix } from './barcode-suffix';

describe('applyConditionBarcodeSuffix', () => {
  it('Normal, Outlet ve Kutu Hasarlı ürünlerde barkod sonuna hiçbir zaman V/K soneki eklemez', () => {
    expect(applyConditionBarcodeSuffix('6941812791585', 'NORMAL')).toBe('6941812791585');
    expect(applyConditionBarcodeSuffix('6941812791585', 'OUTLET')).toBe('6941812791585');
    expect(applyConditionBarcodeSuffix('6941812791585', 'DAMAGED_BOX')).toBe('6941812791585');
    expect(applyConditionBarcodeSuffix('TCH-ALT-001', 'OUTLET')).toBe('TCH-ALT-001');
  });
});
