import type { ExamExample, VocabTierFilter } from './types';

interface RawKyItem {
  w: string;
  p?: string;
  t?: string;
  tags?: string[];
  c?: number;
  f?: number;
  x?: string;
}

export interface DictEntry {
  word: string;
  phonetic: string;
  translation: string;
  shortCn: string;
  tier: 'foundation' | 'core' | 'advanced';
  tierLabel: string;
  collins: number;
  freq: number;
}

export interface RichDictExtras {
  rootShort: string;
  etymology: string;
  confusables: [string, string][];
  examExample: ExamExample | null;
}

const SKIP_WORDS = new Set(['tv', 'ok', 'cd', 'pm', 'am', 'id', 'mr', 'mrs', 'ms', 'dr']);

function shortCn(trans: string): string {
  const lines = (trans || '')
    .split('\n')
    .map((s) => s.trim())
    .filter((s) => s && !s.startsWith('['));
  const joined = lines.slice(0, 2).join('；') || lines[0] || '';
  return joined.length > 60 ? joined.slice(0, 58) + '…' : joined;
}

function computeTier(tags: string[] = []): ['foundation' | 'core' | 'advanced', string] {
  const s = new Set(tags);
  if (s.has('zk') || s.has('gk')) return ['foundation', '基础高频'];
  if (s.has('cet4')) return ['core', '四六级核心'];
  return ['advanced', '考研高阶'];
}

class DictService {
  private initPromise: Promise<void> | null = null;
  entries = new Map<string, DictEntry>();
  lemmaMap = new Map<string, string>();
  allWordsSorted: string[] = [];
  private rootsCache = new Map<string, Record<string, { m?: string[][]; e?: string }>>();
  private examplesCache = new Map<string, Record<string, ExamExample | ExamExample[]>>();
  private confusables: Record<string, [string, string, number][]> | null = null;

  async ensureLoaded(): Promise<void> {
    if (this.initPromise) return this.initPromise;
    this.initPromise = (async () => {
      const [kyRes, lemRes] = await Promise.all([
        fetch('/dict/books/ky.json'),
        fetch('/dict/lemma.json'),
      ]);
      const kyList = (await kyRes.json()) as RawKyItem[];
      const lemObj = (await lemRes.json()) as Record<string, string>;
      for (const [k, v] of Object.entries(lemObj)) {
        this.lemmaMap.set(k.toLowerCase(), v.toLowerCase());
      }
      for (const item of kyList) {
        const w = (item.w || '').trim().toLowerCase();
        if (!w || SKIP_WORDS.has(w) || !/^[a-z][a-z-]*$/.test(w)) continue;
        const [tier, tierLabel] = computeTier(item.tags);
        const entry: DictEntry = {
          word: w,
          phonetic: (item.p || '').trim(),
          translation: (item.t || '').trim(),
          shortCn: shortCn(item.t || ''),
          tier,
          tierLabel,
          collins: item.c || 0,
          freq: item.f || 0,
        };
        this.entries.set(w, entry);
        if (item.x) {
          for (const seg of item.x.split('/')) {
            const idx = seg.indexOf(':');
            if (idx !== -1) {
              const form = seg.slice(idx + 1).trim().toLowerCase();
              if (form && !this.lemmaMap.has(form)) {
                this.lemmaMap.set(form, w);
              }
            }
          }
        }
      }
      this.allWordsSorted = Array.from(this.entries.keys()).sort((a, b) => {
        const ea = this.entries.get(a)!;
        const eb = this.entries.get(b)!;
        const ta = ea.tier === 'foundation' ? 0 : ea.tier === 'core' ? 1 : 2;
        const tb = eb.tier === 'foundation' ? 0 : eb.tier === 'core' ? 1 : 2;
        if (ta !== tb) return ta - tb;
        if (ea.collins !== eb.collins) return eb.collins - ea.collins;
        return (ea.freq || 99999) - (eb.freq || 99999);
      });
    })();
    return this.initPromise;
  }

  matchesTier(entry: DictEntry, tierFilter: VocabTierFilter): boolean {
    if (tierFilter === 'all') return true;
    if (tierFilter === 'core') return entry.tier === 'core' || entry.tier === 'advanced';
    return entry.tier === 'advanced';
  }

  getTierPool(tierFilter: VocabTierFilter): string[] {
    return this.allWordsSorted.filter((w) => {
      const e = this.entries.get(w);
      return e ? this.matchesTier(e, tierFilter) : false;
    });
  }

  resolve(wordOrForm: string, tierFilter: VocabTierFilter = 'all'): DictEntry | null {
    const q = (wordOrForm || '').trim().toLowerCase();
    if (!q) return null;
    let hit: DictEntry | null = null;
    if (this.entries.has(q)) {
      hit = this.entries.get(q)!;
    } else {
      const lem = this.lemmaMap.get(q);
      if (lem && this.entries.has(lem)) {
        hit = this.entries.get(lem)!;
      } else {
        for (const suf of ['s', 'es', 'ed', 'd', 'ing', 'ly']) {
          if (q.endsWith(suf) && q.length > suf.length + 2) {
            const stem = q.slice(0, -suf.length);
            if (this.entries.has(stem)) {
              hit = this.entries.get(stem)!;
              break;
            }
            if ((suf === 'ed' || suf === 'ing') && this.entries.has(stem + 'e')) {
              hit = this.entries.get(stem + 'e')!;
              break;
            }
          }
        }
      }
    }
    if (!hit) return null;
    return this.matchesTier(hit, tierFilter) ? hit : null;
  }

  async getExtras(lemma: string): Promise<RichDictExtras> {
    const w = lemma.toLowerCase();
    const letter = /^[a-z]/.test(w) ? w[0] : 'a';

    const [rootsObj, exObj, confObj] = await Promise.all([
      this.loadRootsLetter(letter),
      this.loadExamplesLetter(letter),
      this.loadConfusables(),
    ]);

    const rt = (rootsObj[w] || {}) as { m?: string[][]; e?: string };
    const rootShort = (rt.m || [])
      .map((p: string[]) => (p.length >= 2 && p[1] ? `${p[0]}(${p[1]})` : p[0] || ''))
      .filter(Boolean)
      .join(' + ');

    const rawEx = exObj[w];
    let examExample: ExamExample | null = null;
    if (rawEx) {
      examExample = Array.isArray(rawEx) ? rawEx[0] || null : rawEx;
    }

    const rawConf = confObj[w] || [];
    const confusables: [string, string][] = rawConf
      .slice(0, 2)
      .filter((c) => Array.isArray(c) && c.length >= 2)
      .map((c) => [c[0], c[1]]);

    return {
      rootShort,
      etymology: (rt.e || '').trim(),
      confusables,
      examExample,
    };
  }

  private async loadRootsLetter(letter: string) {
    if (this.rootsCache.has(letter)) return this.rootsCache.get(letter)!;
    try {
      const r = await fetch(`/dict/roots/${letter}.json`);
      const obj = r.ok ? await r.json() : {};
      this.rootsCache.set(letter, obj);
      return obj;
    } catch {
      return {};
    }
  }

  private async loadExamplesLetter(letter: string) {
    if (this.examplesCache.has(letter)) return this.examplesCache.get(letter)!;
    try {
      const r = await fetch(`/dict/examples/${letter}.json`);
      const obj = r.ok ? await r.json() : {};
      this.examplesCache.set(letter, obj);
      return obj;
    } catch {
      return {};
    }
  }

  private async loadConfusables() {
    if (this.confusables) return this.confusables;
    try {
      const r = await fetch('/dict/confusables.json');
      const obj = r.ok ? await r.json() : {};
      this.confusables = obj.w || {};
      return this.confusables!;
    } catch {
      this.confusables = {};
      return {};
    }
  }
}

export const dictService = new DictService();
