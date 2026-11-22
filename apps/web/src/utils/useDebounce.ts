import { useEffect, useState } from 'react';

/**
 * Belirtilen gecikme süresi (varsayılan: 350ms) boyunca yeni bir girdi gelmedikçe
 * güncellenmeyen gecikmeli değer kancası. Arama girdilerinde aşırı API isteklerini önler.
 */
export function useDebounce<T>(value: T, delayMs: number = 350): T {
  const [debouncedValue, setDebouncedValue] = useState<T>(value);

  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedValue(value);
    }, delayMs);

    return () => {
      clearTimeout(handler);
    };
  }, [value, delayMs]);

  return debouncedValue;
}
