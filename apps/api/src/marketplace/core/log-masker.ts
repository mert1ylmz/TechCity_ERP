const SENSITIVE_KEY_PATTERN =
  /^(appkey|appsecret|apikey|apisecret|servicekey|hbservicekey|xapikey|x-api-key|authorization|secret|token|password|passwd|client_secret|clientsecret|refresh_token|refreshtoken|access_token|accesstoken|xamzaccesstoken|tcidentitynumber|tckn|taxnumber|phone|phonenumber|gsm|email)$/i;

/**
 * Log kayıtlarında gizli kimlik bilgilerini ve müşteri PII alanlarını özyinelemeli olarak maskeler.
 */
export function maskSensitiveData(input: unknown, depth = 0): unknown {
  if (input === null || input === undefined) return input;
  if (depth > 8) return '[TRUNCATED]';

  if (Array.isArray(input)) {
    return input.map((item) => maskSensitiveData(item, depth + 1));
  }

  if (typeof input === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key.replace(/[^a-zA-Z0-9_]/g, ''))) {
        out[key] = maskScalar(value);
      } else {
        out[key] = maskSensitiveData(value, depth + 1);
      }
    }
    return out;
  }

  return input;
}

function maskScalar(value: unknown): string {
  if (value === null || value === undefined) return '***';
  const str = String(value);
  if (str.length <= 6) return '***';
  return `${str.slice(0, 2)}***${str.slice(-2)}`;
}
