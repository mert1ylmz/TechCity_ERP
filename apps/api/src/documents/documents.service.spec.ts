import { detectDocumentExtension, safeFileName } from './documents.service';

describe('belge arşivi dosya güvenliği', () => {
  it('yol gezintisini ve özel karakterleri temizler', () => {
    expect(safeFileName('../../etc/passwd')).toBe('passwd');
    expect(safeFileName('İrsaliye 12 (son).pdf')).toMatch(/^[\w.\-]+$/);
    expect(safeFileName('...')).toBe('dosya');
  });

  it('yalnızca izin verilen uzantıları kabul eder', () => {
    expect(detectDocumentExtension('fatura.PDF')).toBe('.pdf');
    expect(detectDocumentExtension('liste.xlsx')).toBe('.xlsx');
    expect(detectDocumentExtension('zararli.exe')).toBeNull();
    expect(detectDocumentExtension('betik.html')).toBeNull();
  });
});
