import { maskSensitiveData } from './log-masker';

describe('maskSensitiveData', () => {
  it('masks headers and nested PII fields recursively', () => {
    const input = {
      headers: {
        appKey: 'test-app-key-0000-1111-2222-333344445555',
        appSecret: 'TestSecretKeyValue99',
        Accept: 'application/json',
      },
      customer: {
        fullName: 'Ali Veli',
        tcIdentityNumber: '12345678901',
        phone: '05321234567',
        email: 'ali@example.com',
      },
      items: [{ stockCode: 'SKU-1', token: 'secret-token-value' }],
    };

    const masked = maskSensitiveData(input) as Record<string, any>;
    expect(masked.headers.appKey).toBe('te***55');
    expect(masked.headers.appSecret).toBe('Te***99');
    expect(masked.headers.Accept).toBe('application/json');
    expect(masked.customer.fullName).toBe('Ali Veli');
    expect(masked.customer.tcIdentityNumber).toBe('12***01');
    expect(masked.customer.phone).toBe('05***67');
    expect(masked.customer.email).toBe('al***om');
    expect(masked.items[0].token).toBe('se***ue');
    expect(masked.items[0].stockCode).toBe('SKU-1');
  });
});
