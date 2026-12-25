import { Capacitor, CapacitorHttp } from '@capacitor/core';
import type { AccentType } from './types';

const AUDIO_CACHE_NAME = 'lexiread-audio-cache-v1';

let sharedAudio: HTMLAudioElement | null = null;
let lastBlobUrl: string | null = null;
let activeAudioDone: ((ok: boolean) => void) | null = null;
let playbackSeq = 0;

// Blacklist macOS novelty/cartoon voices so fallback never picks goofy voices like Albert
const NOVELTY_VOICES =
  /albert|bad news|bahh|bells|boing|bubbles|cellos|fred|good news|jester|junior|kathy|organ|ralph|superstar|trinoids|whisper|wobble|zarvox|eddy|flo|grandma|grandpa|reed|rocko|sandy|shelley/i;

const PREFERRED_US = /samantha|ava|allison|alex|nicky|google us english|aria|jenny|guy|natural/i;
const PREFERRED_UK = /daniel|serena|kate|martha|oliver|google uk english|sonia|libby|ryan|natural/i;

function getPlayer(): HTMLAudioElement {
  if (!sharedAudio) {
    sharedAudio = new Audio();
  }
  return sharedAudio;
}

/** Immediately stop any active or pending pronunciation / sentence playback. */
export function stopPronunciation(): void {
  playbackSeq += 1;
  if (sharedAudio) {
    sharedAudio.pause();
    sharedAudio.onplaying = null;
    sharedAudio.onended = null;
    sharedAudio.onerror = null;
  }
  if (activeAudioDone) {
    const done = activeAudioDone;
    activeAudioDone = null;
    done(true);
  }
  if ('speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
}

function cacheRequestKey(text: string, accent: AccentType): string {
  return `https://lexiread.local/audio-cache/${accent}/${encodeURIComponent(text.toLowerCase())}`;
}

function base64ToUint8Array(b64: string): Uint8Array {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    bytes[i] = bin.charCodeAt(i);
  }
  return bytes;
}

function detectAudioMime(bytes: Uint8Array): string {
  if (bytes.length >= 4 && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46) {
    return 'audio/wav';
  }
  return 'audio/mpeg';
}

async function fetchAndCacheAudioBlob(text: string, accent: AccentType): Promise<Blob | null> {
  const key = cacheRequestKey(text, accent);

  // 1. Try persistent Cache API first (0 ms offline hit!)
  try {
    if ('caches' in window) {
      const cache = await caches.open(AUDIO_CACHE_NAME);
      const cached = await cache.match(key);
      if (cached) {
        const blob = await cached.blob();
        if (blob.size > 400) return blob;
      }
    }
  } catch {
    // ignore Cache API errors
  }

  // 2. Network fetch (native CapacitorHttp on Android bypasses CORS; /api/audio in dev browser)
  try {
    let blob: Blob | null = null;
    if (Capacitor.isNativePlatform()) {
      const typeNum = accent === 'uk' ? 1 : 2;
      const url = `https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(text)}&type=${typeNum}`;
      const resp = await CapacitorHttp.get({
        url,
        responseType: 'arraybuffer',
        connectTimeout: 8000,
        readTimeout: 10000,
      });
      if (resp.status >= 200 && resp.status < 300 && typeof resp.data === 'string' && resp.data.length > 400) {
        const bytes = base64ToUint8Array(resp.data);
        const mime = detectAudioMime(bytes);
        blob = new Blob([bytes.buffer as ArrayBuffer], { type: mime });
      }
    } else {
      const resp = await fetch(`/api/audio?word=${encodeURIComponent(text)}&accent=${accent}`);
      if (resp.ok) {
        const b = await resp.blob();
        if (b.size > 400) blob = b;
      }
    }

    if (blob) {
      try {
        if ('caches' in window) {
          const cache = await caches.open(AUDIO_CACHE_NAME);
          await cache.put(key, new Response(blob, { headers: { 'Content-Type': blob.type || 'audio/mpeg' } }));
        }
      } catch {
        // cache write failure is non-fatal
      }
      return blob;
    }
  } catch {
    // network error -> fall back below
  }

  return null;
}

async function playAudioSrc(src: string, seq: number, loadTimeoutMs = 6000): Promise<boolean> {
  if (seq !== playbackSeq) return true;
  const player = getPlayer();
  player.pause();
  if (activeAudioDone) {
    const prev = activeAudioDone;
    activeAudioDone = null;
    prev(true);
  }
  return new Promise<boolean>((resolve) => {
    let settled = false;
    const done = (ok: boolean) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      if (activeAudioDone === done) activeAudioDone = null;
      player.onplaying = null;
      player.onended = null;
      player.onerror = null;
      resolve(ok);
    };
    activeAudioDone = done;
    const timer = window.setTimeout(() => {
      player.pause();
      done(false);
    }, loadTimeoutMs);
    player.onplaying = () => window.clearTimeout(timer);
    player.onended = () => done(true);
    player.onerror = () => done(false);
    player.src = src;
    player.play().catch(() => done(false));
  });
}

async function playCachedOrRemote(
  text: string,
  accent: AccentType,
  seq: number,
  loadTimeoutMs: number
): Promise<boolean> {
  const blob = await fetchAndCacheAudioBlob(text, accent);
  if (seq !== playbackSeq) return true;
  if (blob) {
    if (lastBlobUrl) {
      URL.revokeObjectURL(lastBlobUrl);
      lastBlobUrl = null;
    }
    const url = URL.createObjectURL(blob);
    lastBlobUrl = url;
    const ok = await playAudioSrc(url, seq, loadTimeoutMs);
    if (ok) return true;
  }
  if (seq !== playbackSeq) return true;
  // Direct URL fallback on native if blob decoding ever fails
  if (Capacitor.isNativePlatform()) {
    const typeNum = accent === 'uk' ? 1 : 2;
    const direct = `https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(text)}&type=${typeNum}`;
    return playAudioSrc(direct, seq, loadTimeoutMs);
  }
  return false;
}

/**
 * Play UK (en-GB) or US (en-US) pronunciation.
 * Persists downloaded MP3/WAV clips into Cache API for instant offline replay!
 */
export async function playPronunciation(word: string, accent: AccentType): Promise<void> {
  const clean = (word || '').trim();
  if (!clean) return;
  stopPronunciation();
  const seq = playbackSeq;
  const ok = await playCachedOrRemote(clean.toLowerCase(), accent, seq, 5500);
  if (seq !== playbackSeq) return;
  if (!ok) speakFallback(clean, accent);
}

export async function speakSentence(text: string, accent: AccentType): Promise<void> {
  const clean = (text || '').trim();
  if (!clean) return;
  stopPronunciation();
  const seq = playbackSeq;
  const ok = await playCachedOrRemote(clean, accent, seq, 8000);
  if (seq !== playbackSeq) return;
  if (!ok) speakFallback(clean, accent);
}

export async function countCachedAudioClips(): Promise<number> {
  try {
    if (!('caches' in window)) return 0;
    const cache = await caches.open(AUDIO_CACHE_NAME);
    const keys = await cache.keys();
    return keys.length;
  } catch {
    return 0;
  }
}

export async function clearCachedAudioClips(): Promise<void> {
  try {
    if ('caches' in window) {
      await caches.delete(AUDIO_CACHE_NAME);
    }
  } catch {
    // ignore Cache API errors
  }
}

function pickCleanVoice(accent: AccentType): SpeechSynthesisVoice | undefined {
  if (!('speechSynthesis' in window)) return undefined;
  const voices = window.speechSynthesis.getVoices();
  const prefix = accent === 'uk' ? 'en-gb' : 'en-us';
  const prefRe = accent === 'uk' ? PREFERRED_UK : PREFERRED_US;

  const matchingLang = voices.filter(
    (v) => v.lang.toLowerCase().startsWith(prefix) && !NOVELTY_VOICES.test(v.name)
  );
  const preferred = matchingLang.find((v) => prefRe.test(v.name));
  if (preferred) return preferred;
  if (matchingLang.length > 0) return matchingLang[0];
  return voices.find((v) => v.lang.toLowerCase().startsWith('en') && !NOVELTY_VOICES.test(v.name));
}

function speakFallback(text: string, accent: AccentType) {
  if (!('speechSynthesis' in window)) return;
  const utter = new SpeechSynthesisUtterance(text);
  const voice = pickCleanVoice(accent);
  if (voice) {
    utter.voice = voice;
    utter.lang = voice.lang;
  } else {
    utter.lang = accent === 'uk' ? 'en-GB' : 'en-US';
  }
  utter.rate = 0.94;
  window.speechSynthesis.speak(utter);
}
