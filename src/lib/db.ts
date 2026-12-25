import {
  DEFAULT_SETTINGS,
  type BookCategory,
  type BookRecord,
  type BookmarkRecord,
  type ChapterAnnotationRecord,
  type ChapterRecord,
  type InlineDisplayMode,
  type ReaderSettings,
  type ReadingStats,
  type WordMasteryRecord,
} from './types';

const DB_NAME = 'lexiread-db-v1';
const DB_VERSION = 2;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('books')) {
        db.createObjectStore('books', { keyPath: 'id' });
      }
      if (!db.objectStoreNames.contains('chapters')) {
        const s = db.createObjectStore('chapters', { keyPath: 'id' });
        s.createIndex('byBook', 'bookId', { unique: false });
      }
      if (!db.objectStoreNames.contains('annotations')) {
        const s = db.createObjectStore('annotations', { keyPath: 'id' });
        s.createIndex('byBook', 'bookId', { unique: false });
      }
      if (!db.objectStoreNames.contains('bookmarks')) {
        const s = db.createObjectStore('bookmarks', { keyPath: 'id' });
        s.createIndex('byBook', 'bookId', { unique: false });
      }
      if (!db.objectStoreNames.contains('mastery')) {
        db.createObjectStore('mastery', { keyPath: 'lemma' });
      }
      if (!db.objectStoreNames.contains('kv')) {
        db.createObjectStore('kv', { keyPath: 'key' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

// --- Books ---
export async function listBooks(): Promise<BookRecord[]> {
  const db = await openDB();
  const tx = db.transaction('books', 'readonly');
  const all = await reqToPromise(tx.objectStore('books').getAll());
  return (all as BookRecord[]).sort((a, b) => b.lastReadAt - a.lastReadAt);
}

export async function getBook(bookId: string): Promise<BookRecord | undefined> {
  const db = await openDB();
  const tx = db.transaction('books', 'readonly');
  return reqToPromise(tx.objectStore('books').get(bookId));
}

export async function saveBook(book: BookRecord): Promise<void> {
  const db = await openDB();
  const tx = db.transaction('books', 'readwrite');
  tx.objectStore('books').put(book);
  await txDone(tx);
}

export async function saveBookWithChapters(
  book: BookRecord,
  chapters: ChapterRecord[]
): Promise<void> {
  const db = await openDB();
  const tx = db.transaction(['books', 'chapters'], 'readwrite');
  tx.objectStore('books').put(book);
  const cStore = tx.objectStore('chapters');
  for (const ch of chapters) {
    cStore.put(ch);
  }
  await txDone(tx);
}

export async function deleteBook(bookId: string): Promise<void> {
  const db = await openDB();
  const tx = db.transaction(['books', 'chapters', 'annotations', 'bookmarks'], 'readwrite');
  tx.objectStore('books').delete(bookId);
  for (const storeName of ['chapters', 'annotations', 'bookmarks'] as const) {
    const idx = tx.objectStore(storeName).index('byBook');
    const keys = await reqToPromise(idx.getAllKeys(bookId));
    for (const k of keys) {
      tx.objectStore(storeName).delete(k);
    }
  }
  await txDone(tx);
}

// --- Chapters & Full-Book Search ---
export async function getChapter(bookId: string, seq: number): Promise<ChapterRecord | undefined> {
  const db = await openDB();
  const tx = db.transaction('chapters', 'readonly');
  return reqToPromise(tx.objectStore('chapters').get(`${bookId}:${seq}`));
}

export async function saveChapter(ch: ChapterRecord): Promise<void> {
  const db = await openDB();
  const tx = db.transaction('chapters', 'readwrite');
  tx.objectStore('chapters').put(ch);
  await txDone(tx);
}

export async function listBookChapters(bookId: string): Promise<ChapterRecord[]> {
  const db = await openDB();
  const tx = db.transaction('chapters', 'readonly');
  const all = await reqToPromise(tx.objectStore('chapters').index('byBook').getAll(bookId));
  return (all as ChapterRecord[]).sort((a, b) => a.seq - b.seq);
}

export interface BookSearchHit {
  seq: number;
  chapterTitle: string;
  pid: number;
  snippet: string;
}

export async function searchBookContent(
  bookId: string,
  rawQuery: string,
  maxHits = 80
): Promise<BookSearchHit[]> {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return [];
  const chapters = await listBookChapters(bookId);
  const hits: BookSearchHit[] = [];

  for (const ch of chapters) {
    for (const p of ch.paragraphs) {
      const idx = p.text.toLowerCase().indexOf(q);
      if (idx === -1) continue;
      const s0 = Math.max(0, idx - 22);
      const s1 = Math.min(p.text.length, idx + q.length + 34);
      const snippet =
        (s0 > 0 ? '…' : '') + p.text.slice(s0, s1) + (s1 < p.text.length ? '…' : '');
      hits.push({
        seq: ch.seq,
        chapterTitle: ch.title,
        pid: p.pid,
        snippet,
      });
      if (hits.length >= maxHits) return hits;
    }
  }
  return hits;
}

// --- Bookmarks ---
export async function listBookBookmarks(bookId: string): Promise<BookmarkRecord[]> {
  const db = await openDB();
  const tx = db.transaction('bookmarks', 'readonly');
  const all = await reqToPromise(tx.objectStore('bookmarks').index('byBook').getAll(bookId));
  return (all as BookmarkRecord[]).sort((a, b) => b.createdAt - a.createdAt);
}

export async function saveBookmark(bm: BookmarkRecord): Promise<void> {
  const db = await openDB();
  const tx = db.transaction('bookmarks', 'readwrite');
  tx.objectStore('bookmarks').put(bm);
  await txDone(tx);
}

export async function deleteBookmark(id: string): Promise<void> {
  const db = await openDB();
  const tx = db.transaction('bookmarks', 'readwrite');
  tx.objectStore('bookmarks').delete(id);
  await txDone(tx);
}

// --- Annotations ---
export async function getChapterAnnotations(
  bookId: string,
  seq: number
): Promise<ChapterAnnotationRecord | undefined> {
  const db = await openDB();
  const tx = db.transaction('annotations', 'readonly');
  return reqToPromise(tx.objectStore('annotations').get(`${bookId}:${seq}`));
}

export async function saveChapterAnnotations(rec: ChapterAnnotationRecord): Promise<void> {
  const db = await openDB();
  const tx = db.transaction('annotations', 'readwrite');
  tx.objectStore('annotations').put(rec);
  await txDone(tx);
}

export async function listBookAnnotations(bookId: string): Promise<ChapterAnnotationRecord[]> {
  const db = await openDB();
  const tx = db.transaction('annotations', 'readonly');
  const all = await reqToPromise(tx.objectStore('annotations').index('byBook').getAll(bookId));
  return (all as ChapterAnnotationRecord[]).sort((a, b) => a.seq - b.seq);
}

/** Export a book's currently annotated chapters (or entire text) as bilingual/replaced Markdown */
export async function exportBookAsMarkdown(
  book: BookRecord,
  mode: InlineDisplayMode = 'paren'
): Promise<string> {
  const [chapters, annList] = await Promise.all([
    listBookChapters(book.id),
    listBookAnnotations(book.id),
  ]);
  const annBySeq = new Map(annList.map((a) => [a.seq, a.annotations]));
  const out: string[] = [`# ${book.title}`, '', `> 作者：${book.author} · 词阅 LexiRead 导出`, ''];

  for (const ch of chapters) {
    out.push(`## ${ch.title}`, '');
    const annots = annBySeq.get(ch.seq) || [];
    const byPid = new Map<number, typeof annots>();
    for (const a of annots) {
      const list = byPid.get(a.pid) || [];
      list.push(a);
      byPid.set(a.pid, list);
    }

    for (const p of ch.paragraphs) {
      const list = byPid.get(p.pid);
      if (!list || list.length === 0 || mode === 'chinese') {
        out.push(p.text, '');
        continue;
      }
      const sorted = [...list].sort((a, b) => a.start - b.start);
      let cursor = 0;
      let line = '';
      for (const a of sorted) {
        if (a.start < cursor || a.end > p.text.length) continue;
        if (p.text.slice(a.start, a.end) !== a.cn_span) continue;
        line += p.text.slice(cursor, a.start);
        line += mode === 'paren' ? `${a.cn_span}（**${a.display_word}**）` : ` **${a.display_word}** `;
        cursor = a.end;
      }
      line += p.text.slice(cursor);
      out.push(line, '');
    }

    if (annots.length > 0) {
      out.push('### 本章词卡', '');
      for (const a of annots) {
        out.push(
          `- **${a.lemma}**${a.phonetic ? ` /${a.phonetic}/` : ''} — ${a.context_meaning}（原文「${a.cn_span}」${a.memory_tip ? `；${a.memory_tip}` : ''}）`
        );
      }
      out.push('');
    }
  }
  return out.join('\n');
}

// --- Word Mastery ---
export async function getAllMastery(): Promise<Record<string, WordMasteryRecord>> {
  const db = await openDB();
  const tx = db.transaction('mastery', 'readonly');
  const all = (await reqToPromise(tx.objectStore('mastery').getAll())) as WordMasteryRecord[];
  const map: Record<string, WordMasteryRecord> = {};
  for (const item of all) {
    map[item.lemma] = item;
  }
  return map;
}

export async function saveMastery(rec: WordMasteryRecord): Promise<void> {
  const db = await openDB();
  const tx = db.transaction('mastery', 'readwrite');
  tx.objectStore('mastery').put(rec);
  await txDone(tx);
}

export async function saveMasteryBatch(records: WordMasteryRecord[]): Promise<void> {
  if (records.length === 0) return;
  const db = await openDB();
  const tx = db.transaction('mastery', 'readwrite');
  const store = tx.objectStore('mastery');
  for (const r of records) {
    store.put(r);
  }
  await txDone(tx);
}

// --- Reading Stats ---
function localDateKey(d = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export async function loadReadingStats(): Promise<ReadingStats> {
  const today = localDateKey();
  const db = await openDB();
  const tx = db.transaction('kv', 'readonly');
  const row = await reqToPromise(tx.objectStore('kv').get('reading_stats'));
  const saved = row?.value as ReadingStats | undefined;
  if (!saved) {
    return { totalMinutes: 0, todayDate: today, todayMinutes: 0, streakDays: 0, lastReadDate: '' };
  }
  if (saved.todayDate !== today) {
    return { ...saved, todayDate: today, todayMinutes: 0 };
  }
  return saved;
}

export async function recordReadingMinute(): Promise<ReadingStats> {
  const cur = await loadReadingStats();
  const today = localDateKey();
  const yesterday = localDateKey(new Date(Date.now() - 86400_000));
  let streak = cur.streakDays || 0;
  if (cur.lastReadDate !== today) {
    streak = cur.lastReadDate === yesterday ? streak + 1 : 1;
  }
  const next: ReadingStats = {
    totalMinutes: (cur.totalMinutes || 0) + 1,
    todayDate: today,
    todayMinutes: (cur.todayDate === today ? cur.todayMinutes : 0) + 1,
    streakDays: Math.max(1, streak),
    lastReadDate: today,
  };
  const db = await openDB();
  const tx = db.transaction('kv', 'readwrite');
  tx.objectStore('kv').put({ key: 'reading_stats', value: next });
  await txDone(tx);
  return next;
}

// --- Book Categories ---
const CATEGORIES_KV_KEY = 'book_categories';

export async function loadCategories(): Promise<BookCategory[]> {
  const db = await openDB();
  const tx = db.transaction('kv', 'readonly');
  const row = await reqToPromise(tx.objectStore('kv').get(CATEGORIES_KV_KEY));
  const raw = Array.isArray(row?.value) ? (row.value as BookCategory[]) : [];
  return [...raw]
    .filter((c) => c && typeof c.id === 'string' && typeof c.name === 'string' && c.name.trim())
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
}

export async function saveCategories(categories: BookCategory[]): Promise<BookCategory[]> {
  const normalized = categories.map((c, idx) => ({
    id: c.id,
    name: c.name.trim(),
    order: idx,
  }));
  const db = await openDB();
  const tx = db.transaction('kv', 'readwrite');
  tx.objectStore('kv').put({ key: CATEGORIES_KV_KEY, value: normalized });
  await txDone(tx);
  return normalized;
}

export async function deleteCategoryAndClearBooks(
  categoryId: string
): Promise<{ categories: BookCategory[]; books: BookRecord[] }> {
  const db = await openDB();
  const tx = db.transaction(['kv', 'books'], 'readwrite');
  const kvStore = tx.objectStore('kv');
  const bookStore = tx.objectStore('books');

  const row = await reqToPromise(kvStore.get(CATEGORIES_KV_KEY));
  const current = Array.isArray(row?.value) ? (row.value as BookCategory[]) : [];
  const nextCategories = current
    .filter((c) => c.id !== categoryId)
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
    .map((c, idx) => ({ ...c, order: idx }));
  kvStore.put({ key: CATEGORIES_KV_KEY, value: nextCategories });

  const allBooks = (await reqToPromise(bookStore.getAll())) as BookRecord[];
  const nextBooks: BookRecord[] = [];
  for (const b of allBooks) {
    if (b.categoryId === categoryId) {
      const updated: BookRecord = { ...b };
      delete updated.categoryId;
      bookStore.put(updated);
      nextBooks.push(updated);
    } else {
      nextBooks.push(b);
    }
  }

  await txDone(tx);
  nextBooks.sort((a, b) => b.lastReadAt - a.lastReadAt);
  return { categories: nextCategories, books: nextBooks };
}

export async function updateBookCategory(
  bookId: string,
  categoryId: string | undefined
): Promise<BookRecord | undefined> {
  const db = await openDB();
  const tx = db.transaction('books', 'readwrite');
  const store = tx.objectStore('books');
  const existing = (await reqToPromise(store.get(bookId))) as BookRecord | undefined;
  if (!existing) {
    await txDone(tx);
    return undefined;
  }
  const updated: BookRecord = { ...existing };
  if (categoryId) {
    updated.categoryId = categoryId;
  } else {
    delete updated.categoryId;
  }
  store.put(updated);
  await txDone(tx);
  return updated;
}

// --- Progress Backup Export / Import ---
export interface ProgressBackup {
  format: 'lexiread-progress-v1';
  exportedAt: string;
  mastery: WordMasteryRecord[];
  categories?: BookCategory[];
  bookPositions: {
    id?: string;
    title: string;
    currentSeq: number;
    scrollY: number;
    categoryId?: string;
  }[];
  settings?: Partial<ReaderSettings>;
}

export async function exportProgressBackup(): Promise<ProgressBackup> {
  const [books, masteryMap, settings, categories] = await Promise.all([
    listBooks(),
    getAllMastery(),
    loadSettings(),
    loadCategories(),
  ]);
  const { apiKey: _omitKey, mineruApiKey: _omitMineru, ...safeSettings } = settings;
  return {
    format: 'lexiread-progress-v1',
    exportedAt: new Date().toISOString(),
    mastery: Object.values(masteryMap),
    categories,
    bookPositions: books.map((b) => ({
      id: b.id,
      title: b.title,
      currentSeq: b.currentSeq,
      scrollY: b.scrollY,
      ...(b.categoryId ? { categoryId: b.categoryId } : {}),
    })),
    settings: safeSettings,
  };
}

export async function importProgressBackup(
  raw: ProgressBackup
): Promise<{ wordsMerged: number; booksUpdated: number }> {
  const existing = await getAllMastery();
  const merged: WordMasteryRecord[] = [];
  const rank = { unseen: 0, learning: 1, starred: 2, mastered: 3 } as const;

  for (const incoming of raw.mastery || []) {
    if (!incoming?.lemma) continue;
    const cur = existing[incoming.lemma];
    if (!cur) {
      merged.push(incoming);
    } else {
      merged.push({
        ...cur,
        ...incoming,
        status: rank[incoming.status] >= rank[cur.status] ? incoming.status : cur.status,
        seenCount: Math.max(cur.seenCount || 0, incoming.seenCount || 0),
        tapCount: Math.max(cur.tapCount || 0, incoming.tapCount || 0),
        lastSeenAt: Math.max(cur.lastSeenAt || 0, incoming.lastSeenAt || 0),
        lastSeenSeq: Math.max(cur.lastSeenSeq || 0, incoming.lastSeenSeq || 0) || undefined,
      });
    }
  }
  await saveMasteryBatch(merged);

  // Merge custom bookshelf categories if present in backup
  const curCategories = await loadCategories();
  const mergedCategories = [...curCategories];
  const categoryIdMap = new Map<string, string>();
  if (Array.isArray(raw.categories) && raw.categories.length > 0) {
    for (const inc of raw.categories) {
      const name = (inc?.name || '').trim();
      if (!inc?.id || !name) continue;
      const byId = mergedCategories.find((c) => c.id === inc.id);
      if (byId) {
        categoryIdMap.set(inc.id, byId.id);
        continue;
      }
      const byName = mergedCategories.find((c) => c.name === name);
      if (byName) {
        categoryIdMap.set(inc.id, byName.id);
        continue;
      }
      mergedCategories.push({ id: inc.id, name, order: mergedCategories.length });
      categoryIdMap.set(inc.id, inc.id);
    }
    await saveCategories(mergedCategories);
  }
  const validCategoryIds = new Set(mergedCategories.map((c) => c.id));

  let booksUpdated = 0;
  if (Array.isArray(raw.bookPositions) && raw.bookPositions.length > 0) {
    const books = await listBooks();
    for (const pos of raw.bookPositions) {
      const b = (pos.id ? books.find((x) => x.id === pos.id) : undefined) || books.find((x) => x.title === pos.title);
      if (!b) continue;
      const candidateCatId = pos.categoryId ? categoryIdMap.get(pos.categoryId) || pos.categoryId : undefined;
      const mappedCatId = candidateCatId && validCategoryIds.has(candidateCatId) ? candidateCatId : undefined;
      const shouldAdvanceProgress = pos.currentSeq > b.currentSeq;
      const shouldRestoreCategory = Boolean(mappedCatId && !b.categoryId);
      if (shouldAdvanceProgress || shouldRestoreCategory) {
        await saveBook({
          ...b,
          ...(shouldAdvanceProgress
            ? { currentSeq: Math.min(pos.currentSeq, b.chapterCount), scrollY: pos.scrollY || 0 }
            : {}),
          ...(shouldRestoreCategory ? { categoryId: mappedCatId } : {}),
        });
        booksUpdated++;
      }
    }
  }
  return { wordsMerged: merged.length, booksUpdated };
}

// --- Settings ---
export async function loadSettings(): Promise<ReaderSettings> {
  const db = await openDB();
  const tx = db.transaction('kv', 'readonly');
  const row = await reqToPromise(tx.objectStore('kv').get('settings'));
  const saved = (row?.value || {}) as Partial<ReaderSettings>;
  return {
    ...DEFAULT_SETTINGS,
    ...saved,
    // Keep env-injected keys if user hasn't explicitly filled one yet
    apiKey: saved.apiKey || DEFAULT_SETTINGS.apiKey,
    mineruApiKey: saved.mineruApiKey || DEFAULT_SETTINGS.mineruApiKey,
  };
}

export async function saveSettings(settings: ReaderSettings): Promise<void> {
  const db = await openDB();
  const tx = db.transaction('kv', 'readwrite');
  tx.objectStore('kv').put({ key: 'settings', value: settings });
  await txDone(tx);
}
