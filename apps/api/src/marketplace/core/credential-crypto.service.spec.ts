import { ConfigService } from '@nestjs/config';
import { CredentialCryptoService } from './credential-crypto.service';

describe('CredentialCryptoService', () => {
  const config = {
    get: jest.fn((key: string) => {
      if (key === 'MARKETPLACE_ENCRYPTION_KEY') {
        return '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
      }
      return undefined;
    }),
  } as unknown as ConfigService;

  it('encrypts and decrypts credentials round-trip with AES-256-GCM', () => {
    const svc = new CredentialCryptoService(config);
    const payload = { appKey: 'test-key-123456', appSecret: 'super-secret-xyz' };
    const encrypted = svc.encrypt(payload);

    expect(encrypted.split(':')).toHaveLength(3);
    expect(encrypted).not.toContain('test-key-123456');
    expect(encrypted).not.toContain('super-secret-xyz');
    expect(svc.decrypt(encrypted)).toEqual(payload);
  });

  it('throws on tampered ciphertext', () => {
    const svc = new CredentialCryptoService(config);
    const encrypted = svc.encrypt({ appKey: 'abc', appSecret: 'def' });
    const parts = encrypted.split(':');
    const tampered = `${parts[0]}:${parts[1]}:AAAA`;
    expect(() => svc.decrypt(tampered)).toThrow();
  });

  it('builds masked credential hint without leaking full key', () => {
    const svc = new CredentialCryptoService(config);
    expect(svc.buildCredentialHint({ appKey: 'abcd-1234-efgh-5678', appSecret: 'xyz' })).toBe(
      'appKey: abcd…5678',
    );
    expect(svc.buildCredentialHint({ appKey: 'short' })).toBe('appKey: ****');
  });
});
