/**
 * Windows + macOS + Linux uyumlu barkod okutma ses yardımcısı.
 *
 * Neden düz Web Audio API kısa bip sesi Windows'ta sessiz kalabilir?
 * 1) Windows WASAPI ses sürücüleri / Bluetooth & laptop hoparlörleri uykuda iken
 *    ilk ~40-80ms sesi yutabilir (160ms'lik bip tamamen duyulmaz hale gelir).
 * 2) Chrome/Edge otomatik oynatma (autoplay) politikası `await fetch(...)`
 *    sonrası açılan AudioContext'i `suspended` bırakabilir; kullanıcı etkileşimi
 *    anında (`pointerdown` / `keydown`) senkron uyandırma gerekir.
 *
 * Çözüm:
 * - Başında 50ms yumuşak uyandırma boşluğu olan bellek içi 16-bit PCM WAV sesleri
 *   (`HTMLAudioElement`) üretir — Windows Audio Session'ı güvenilir şekilde tetikler.
 * - İlk tıklama veya ilk barkod tuş vuruşunda sesi senkron olarak kilitten çıkarır.
 * - `<audio>` çalmazsa `AudioContext` ile +60ms gecikmeli yedek bip çalar.
 */

const SAMPLE_RATE = 22050;

let sharedAudioCtx: AudioContext | null = null;
let unlockHooked = false;
let audioUnlocked = false;

function encodeToneWavUrl(segments: Array<{ freq: number; ms: number; gain: number; harmonics?: boolean }>): string {
  const leadSamples = Math.floor(SAMPLE_RATE * 0.055); // 55ms Windows WASAPI uyandırma tamponu
  const tailSamples = Math.floor(SAMPLE_RATE * 0.03);
  const segCounts = segments.map((s) => Math.floor((SAMPLE_RATE * s.ms) / 1000));
  const totalSamples = leadSamples + segCounts.reduce((a, b) => a + b, 0) + tailSamples;

  const buffer = new ArrayBuffer(44 + totalSamples * 2);
  const view = new DataView(buffer);

  const writeStr = (offset: number, str: string) => {
    for (let i = 0; i < str.length; i += 1) view.setUint8(offset + i, str.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + totalSamples * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true); // PCM
  view.setUint16(20, 1, true); // Linear PCM
  view.setUint16(22, 1, true); // Mono
  view.setUint32(24, SAMPLE_RATE, true);
  view.setUint32(28, SAMPLE_RATE * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, totalSamples * 2, true);

  let cursor = leadSamples;
  for (let si = 0; si < segments.length; si += 1) {
    const seg = segments[si];
    const count = segCounts[si];
    const fadeLen = Math.min(Math.floor(SAMPLE_RATE * 0.008), Math.floor(count / 4));
    for (let i = 0; i < count; i += 1) {
      if (seg.freq <= 0 || seg.gain <= 0) {
        view.setInt16(44 + (cursor + i) * 2, 0, true);
        continue;
      }
      const t = i / SAMPLE_RATE;
      let env = 1;
      if (fadeLen > 0) {
        if (i < fadeLen) env = i / fadeLen;
        else if (i > count - fadeLen) env = (count - i) / fadeLen;
      }
      let sample = Math.sin(2 * Math.PI * seg.freq * t);
      if (seg.harmonics) {
        sample = 0.65 * sample + 0.25 * Math.sin(2 * Math.PI * seg.freq * 2 * t) + 0.12 * Math.sin(2 * Math.PI * seg.freq * 3 * t);
      }
      const pcm = Math.max(-1, Math.min(1, sample * seg.gain * env));
      view.setInt16(44 + (cursor + i) * 2, Math.round(pcm * 32767), true);
    }
    cursor += count;
  }

  const blob = new Blob([buffer], { type: 'audio/wav' });
  return URL.createObjectURL(blob);
}

export type ScanToneType = 'ok' | 'shelf' | 'warn' | 'error';

const toneUrlCache: Partial<Record<ScanToneType, string>> = {};
const toneElCache: Partial<Record<ScanToneType, HTMLAudioElement>> = {};

function getAudioElement(type: ScanToneType): HTMLAudioElement | null {
  if (typeof window === 'undefined' || typeof Audio === 'undefined') return null;
  if (!toneUrlCache[type]) {
    if (type === 'ok') {
      toneUrlCache[type] = encodeToneWavUrl([
        { freq: 1320, ms: 110, gain: 0.6 },
        { freq: 1760, ms: 140, gain: 0.65 },
      ]);
    } else if (type === 'shelf') {
      toneUrlCache[type] = encodeToneWavUrl([
        { freq: 587.33, ms: 85, gain: 0.6 },
        { freq: 880, ms: 85, gain: 0.6 },
        { freq: 1318.5, ms: 130, gain: 0.65 },
      ]);
    } else if (type === 'warn') {
      toneUrlCache[type] = encodeToneWavUrl([
        { freq: 440, ms: 115, gain: 0.65 },
        { freq: 330, ms: 115, gain: 0.65 },
        { freq: 440, ms: 140, gain: 0.65 },
      ]);
    } else {
      toneUrlCache[type] = encodeToneWavUrl([
        { freq: 310, ms: 145, gain: 0.75, harmonics: true },
        { freq: 0, ms: 35, gain: 0 },
        { freq: 210, ms: 185, gain: 0.8, harmonics: true },
      ]);
    }
  }
  if (!toneElCache[type]) {
    const el = new Audio(toneUrlCache[type]!);
    el.preload = 'auto';
    toneElCache[type] = el;
  }
  return toneElCache[type]!;
}

export function getSharedAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  try {
    const AudioCtx =
      window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
      sharedAudioCtx = new AudioCtx();
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

/** İlk kullanıcı tıklaması veya barkod okuyucu tuş vuruşunda sesi senkron olarak kilitten çıkarır. */
export function unlockScanAudio() {
  try {
    const ctx = getSharedAudioContext();
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    if (!audioUnlocked) {
      getAudioElement('ok')?.load();
      getAudioElement('error')?.load();
      audioUnlocked = true;
    }
  } catch {
    // sessiz geç
  }
}

function attachGlobalAudioUnlock() {
  if (unlockHooked || typeof window === 'undefined') return;
  unlockHooked = true;
  const handler = () => {
    unlockScanAudio();
  };
  window.addEventListener('pointerdown', handler, { passive: true });
  window.addEventListener('keydown', handler, { passive: true });
}

attachGlobalAudioUnlock();

async function playWebAudioFallback(type: ScanToneType) {
  const ctx = getSharedAudioContext();
  if (!ctx) return;
  if (ctx.state === 'suspended') {
    await ctx.resume();
  }
  // Windows ses donanımının uyanması için +60ms tampon
  const start = ctx.currentTime + 0.06;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type === 'error' ? 'sawtooth' : type === 'warn' ? 'triangle' : 'sine';

  if (type === 'ok') {
    osc.frequency.setValueAtTime(1320, start);
    osc.frequency.setValueAtTime(1760, start + 0.11);
    gain.gain.setValueAtTime(0.001, start);
    gain.gain.linearRampToValueAtTime(0.45, start + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.01, start + 0.25);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(start);
    osc.stop(start + 0.26);
  } else if (type === 'shelf') {
    osc.frequency.setValueAtTime(587.33, start);
    osc.frequency.setValueAtTime(880, start + 0.085);
    osc.frequency.setValueAtTime(1318.5, start + 0.17);
    gain.gain.setValueAtTime(0.001, start);
    gain.gain.linearRampToValueAtTime(0.45, start + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.01, start + 0.30);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(start);
    osc.stop(start + 0.31);
  } else if (type === 'warn') {
    osc.frequency.setValueAtTime(440, start);
    osc.frequency.setValueAtTime(330, start + 0.12);
    osc.frequency.setValueAtTime(440, start + 0.24);
    gain.gain.setValueAtTime(0.001, start);
    gain.gain.linearRampToValueAtTime(0.5, start + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.01, start + 0.40);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(start);
    osc.stop(start + 0.42);
  } else {
    osc.frequency.setValueAtTime(310, start);
    osc.frequency.setValueAtTime(210, start + 0.18);
    gain.gain.setValueAtTime(0.001, start);
    gain.gain.linearRampToValueAtTime(0.55, start + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.01, start + 0.36);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(start);
    osc.stop(start + 0.38);
  }
}

export async function playScanTone(type: ScanToneType) {
  try {
    const el = getAudioElement(type);
    if (el) {
      el.pause();
      el.currentTime = 0;
      el.volume = 1;
      try {
        await el.play();
        return;
      } catch {
        // HTMLAudio engellendiyse Web Audio fallback'e düş
      }
    }
    await playWebAudioFallback(type);
  } catch {
    // sessiz geç
  }
}

export async function playScanBeep(ok: boolean) {
  return playScanTone(ok ? 'ok' : 'error');
}
