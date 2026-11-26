import { Injectable, InternalServerErrorException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as crypto from 'crypto';

export type MarketplaceCredentialsPayload = Record<string, string>;

@Injectable()
export class CredentialCryptoService {
  private readonly keyBuffer: Buffer;

  constructor(private readonly config: ConfigService) {
    const raw = (this.config.get<string>('MARKETPLACE_ENCRYPTION_KEY') ?? '').trim();
    if (/^[0-9a-fA-F]{64}$/.test(raw)) {
      this.keyBuffer = Buffer.from(raw, 'hex');
    } else if (raw.length >= 32) {
      this.keyBuffer = crypto.createHash('sha256').update(raw).digest();
    } else {
      // Geliştirme ortamı için JWT secret'tan deterministik anahtar türetilir; üretimde MARKETPLACE_ENCRYPTION_KEY zorunludur.
      const fallback = this.config.get<string>('JWT_ACCESS_SECRET') ?? 'techcity-dev-marketplace-key';
      this.keyBuffer = crypto.createHash('sha256').update(fallback).digest();
    }
  }

  encrypt(payload: MarketplaceCredentialsPayload): string {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', this.keyBuffer, iv);
    const plaintext = JSON.stringify(payload);
    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return `${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
  }

  decrypt<T = MarketplaceCredentialsPayload>(token: string): T {
    const parts = (token || '').split(':');
    if (parts.length !== 3) {
      throw new InternalServerErrorException('Şifreli pazaryeri kimlik bilgisi çözülemedi (geçersiz biçim).');
    }
    const [ivB64, tagB64, dataB64] = parts;
    try {
      const decipher = crypto.createDecipheriv(
        'aes-256-gcm',
        this.keyBuffer,
        Buffer.from(ivB64, 'base64'),
      );
      decipher.setAuthTag(Buffer.from(tagB64, 'base64'));
      const decrypted = Buffer.concat([
        decipher.update(Buffer.from(dataB64, 'base64')),
        decipher.final(),
      ]);
      return JSON.parse(decrypted.toString('utf8')) as T;
    } catch {
      throw new InternalServerErrorException('Şifreli pazaryeri kimlik bilgisi doğrulanamadı.');
    }
  }

  buildCredentialHint(payload: MarketplaceCredentialsPayload): string {
    const preferredKeys = ['appKey', 'supplierId', 'merchantId', 'vendorId', 'marketplaceId', 'clientId', 'apiKey', 'sellerId'];
    const keyName = preferredKeys.find((k) => Boolean(payload[k]?.trim())) ?? Object.keys(payload)[0];
    if (!keyName || !payload[keyName]) return 'configured';
    const val = payload[keyName].trim();
    if (val.length <= 8) return `${keyName}: ****`;
    return `${keyName}: ${val.slice(0, 4)}…${val.slice(-4)}`;
  }
}
