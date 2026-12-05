export interface PublishResponse {
  listingStatus?: string;
  statusReason?: string;
  alreadyLive?: boolean;
}

/** Yayın sonrası pazaryerinden doğrulanan gerçek duruma göre kullanıcıya gösterilecek mesaj. */
export function describePublishResult(
  name: string,
  res: PublishResponse | null | undefined,
): { tone: 'success' | 'warning' | 'error'; text: string } {
  if (res?.alreadyLive) {
    return { tone: 'success', text: `✓ ${name} pazaryerinde zaten satışta; yeniden yayınlanmadı.` };
  }
  switch (res?.listingStatus) {
    case 'REJECTED':
      return {
        tone: 'error',
        text: `${name} pazaryeri tarafından reddedildi${res.statusReason ? `: ${res.statusReason}` : '.'}`,
      };
    case 'ACTIVE':
      return { tone: 'success', text: `🚀 ${name} pazaryerinde satışa açıldı.` };
    default:
      return {
        tone: 'warning',
        text: `⏳ ${name} pazaryerine gönderildi; pazaryeri onayı bekleniyor. Satışa açıldığı doğrulanınca "Satışta" görünecek.`,
      };
  }
}
