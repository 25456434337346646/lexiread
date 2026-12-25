import { useCallback, useEffect, useState } from 'react';
import { App as CapApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { ImportModal, type PendingImportTask } from './components/ImportModal';
import { ReaderView } from './components/ReaderView';
import { SettingsSheet } from './components/SettingsSheet';
import { ShelfView } from './components/ShelfView';
import { VocabNotebook } from './components/VocabNotebook';
import { consumeTopBackHandler } from './lib/backHandler';
import {
  deleteBook,
  deleteCategoryAndClearBooks,
  getAllMastery,
  listBooks,
  loadCategories,
  loadReadingStats,
  loadSettings,
  recordReadingMinute,
  saveBook,
  saveBookWithChapters,
  saveCategories,
  saveChapterAnnotations,
  saveMastery,
  saveMasteryBatch,
  saveSettings,
  updateBookCategory,
} from './lib/db';
import { dictService } from './lib/dict';
import { decodeTextBytes, parseDocxFile, parseHtmlFile, parseMarkdownTextToBook } from './lib/docParsers';
import { parseEpubFile } from './lib/epubParser';
import {
  DEFAULT_SETTINGS,
  type BookCategory,
  type BookRecord,
  type ChapterRecord,
  type MasteryStatus,
  type ReaderSettings,
  type ReadingStats,
  type VocabAnnotation,
  type WordMasteryRecord,
} from './lib/types';

type Screen = 'shelf' | 'reader' | 'vocab';

const EMPTY_STATS: ReadingStats = {
  totalMinutes: 0,
  todayDate: '',
  todayMinutes: 0,
  streakDays: 0,
  lastReadDate: '',
};

export default function App() {
  const [screen, setScreen] = useState<Screen>('shelf');
  const [prevScreen, setPrevScreen] = useState<Screen>('shelf');
  const [books, setBooks] = useState<BookRecord[]>([]);
  const [categories, setCategories] = useState<BookCategory[]>([]);
  const [activeCategoryId, setActiveCategoryId] = useState<string>('all');
  const [activeBook, setActiveBook] = useState<BookRecord | null>(null);
  const [masteryMap, setMasteryMap] = useState<Record<string, WordMasteryRecord>>({});
  const [settings, setSettings] = useState<ReaderSettings>(DEFAULT_SETTINGS);
  const [stats, setStats] = useState<ReadingStats>(EMPTY_STATS);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [importingMsg, setImportingMsg] = useState('');
  const [pendingImport, setPendingImport] = useState<PendingImportTask | null>(null);

  useEffect(() => {
    dictService.ensureLoaded().catch(() => {});
    Promise.all([listBooks(), getAllMastery(), loadSettings(), loadReadingStats(), loadCategories()]).then(
      ([b, m, s, st, cats]) => {
        setBooks(b);
        setMasteryMap(m);
        setSettings(s);
        setStats(st);
        setCategories(cats);
      }
    );
  }, []);

  // Track daily reading time while user is actively reading
  useEffect(() => {
    if (screen !== 'reader') return;
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        recordReadingMinute().then(setStats).catch(() => {});
      }
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [screen]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', settings.theme);
    const metaTheme = document.querySelector('meta[name="theme-color"]');
    if (metaTheme) {
      const colorMap: Record<ReaderSettings['theme'], string> = {
        dark: '#141518',
        white: '#F6F7F9',
        green: '#E6EFE3',
        paper: '#F4F2EC',
      };
      metaTheme.setAttribute('content', colorMap[settings.theme] || '#F4F2EC');
    }
  }, [settings.theme]);

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) return;
    const handle = CapApp.addListener('backButton', () => {
      // Close topmost open overlay/sheet/drawer first before leaving current screen
      if (consumeTopBackHandler()) return;
      if (screen === 'vocab') {
        setScreen(prevScreen);
      } else if (screen === 'reader') {
        setScreen('shelf');
      } else {
        CapApp.exitApp();
      }
    });
    return () => {
      handle.then((h) => h.remove());
    };
  }, [prevScreen, screen]);

  const handleUpdateSettings = useCallback((next: ReaderSettings) => {
    setSettings(next);
    saveSettings(next).catch(() => {});
  }, []);

  const targetImportCategoryId =
    activeCategoryId !== 'all' &&
    activeCategoryId !== 'uncategorized' &&
    categories.some((c) => c.id === activeCategoryId)
      ? activeCategoryId
      : undefined;

  const commitImportedBook = useCallback(
    async (book: BookRecord, chapters: ChapterRecord[]) => {
      const bookToSave: BookRecord =
        !book.categoryId && targetImportCategoryId ? { ...book, categoryId: targetImportCategoryId } : book;
      await saveBookWithChapters(bookToSave, chapters);
      const nextBooks = await listBooks();
      setBooks(nextBooks);
      setActiveBook(bookToSave);
      setScreen('reader');
    },
    [targetImportCategoryId]
  );

  const handleSaveCategories = useCallback(async (next: BookCategory[]) => {
    const saved = await saveCategories(next);
    setCategories(saved);
  }, []);

  const handleDeleteCategory = useCallback(
    async (categoryId: string) => {
      const { categories: nextCats, books: nextBooks } = await deleteCategoryAndClearBooks(categoryId);
      setCategories(nextCats);
      setBooks(nextBooks);
      setActiveCategoryId((cur) => (cur === categoryId ? 'all' : cur));
      setActiveBook((cur) => {
        if (!cur || cur.categoryId !== categoryId) return cur;
        const copy = { ...cur };
        delete copy.categoryId;
        return copy;
      });
    },
    []
  );

  const handleMoveBookCategory = useCallback(async (bookId: string, categoryId: string | undefined) => {
    const updated = await updateBookCategory(bookId, categoryId);
    if (!updated) return;
    setBooks((prev) => prev.map((b) => (b.id === bookId ? updated : b)));
    setActiveBook((cur) => (cur?.id === bookId ? updated : cur));
  }, []);

  const handleImportBundle = async (file: File) => {
    setImportingMsg('正在解析预标书包 JSON…');
    try {
      const obj = JSON.parse(await file.text());
      const rawChapters = Array.isArray(obj.chapters) ? obj.chapters : [];
      if (rawChapters.length === 0) throw new Error('书包中未找到有效章节');
      const bookId = `bundle_${Date.now()}`;
      const now = Date.now();
      const chapters: ChapterRecord[] = [];
      for (const rc of rawChapters) {
        chapters.push({
          id: `${bookId}:${rc.seq}`,
          bookId,
          seq: rc.seq,
          title: rc.title,
          charCount: rc.char_count || rc.charCount || 0,
          paragraphs: rc.paragraphs || [],
        });
      }
      const book: BookRecord = {
        id: bookId,
        title: obj.title || file.name.replace(/\.json$/i, ''),
        author: obj.author || '未知作者',
        format: 'bundle',
        ...(targetImportCategoryId ? { categoryId: targetImportCategoryId } : {}),
        chapterCount: chapters.length,
        toc: chapters.map((c) => ({ seq: c.seq, title: c.title, charCount: c.charCount })),
        source: 'epub',
        currentSeq: 1,
        scrollY: 0,
        addedAt: now,
        lastReadAt: now,
      };
      setImportingMsg(`正在离线写入 ${chapters.length} 章及词卡…`);
      await saveBookWithChapters(book, chapters);
      for (const rc of rawChapters) {
        if (Array.isArray(rc.annotations) && rc.annotations.length > 0) {
          await saveChapterAnnotations({
            id: `${bookId}:${rc.seq}`,
            bookId,
            seq: rc.seq,
            annotations: rc.annotations,
            updatedAt: now,
            source: 'preloaded',
          });
        }
      }
      setBooks(await listBooks());
      setActiveBook(book);
      setScreen('reader');
    } catch (err) {
      window.alert(err instanceof Error ? err.message : '导入预标书包失败');
    } finally {
      setImportingMsg('');
    }
  };

  // Unified multi-format file router (.epub / .txt / .md / .docx / .html / .pdf)
  const handleSelectDocumentFile = async (file: File) => {
    const lower = file.name.toLowerCase();

    // TXT & PDF open interactive configuration modal (live regex/slice preview or local vs MinerU)
    if (lower.endsWith('.txt')) {
      setPendingImport({ kind: 'txt', file });
      return;
    }
    if (lower.endsWith('.pdf')) {
      setPendingImport({ kind: 'pdf', file });
      return;
    }

    setImportingMsg(`正在解析 ${file.name}…`);
    try {
      let parsed: { book: BookRecord; chapters: ChapterRecord[] };
      if (lower.endsWith('.epub')) {
        parsed = await parseEpubFile(file, setImportingMsg);
      } else if (lower.endsWith('.md') || lower.endsWith('.markdown')) {
        const { text } = decodeTextBytes(await file.arrayBuffer());
        parsed = parseMarkdownTextToBook(text, file.name.replace(/\.(md|markdown)$/i, ''), 'Markdown 文档', 'md');
      } else if (lower.endsWith('.docx')) {
        parsed = await parseDocxFile(file, setImportingMsg);
      } else if (lower.endsWith('.html') || lower.endsWith('.htm')) {
        parsed = await parseHtmlFile(file, setImportingMsg);
      } else {
        // Fallback unknown text-like extension -> treat as TXT modal
        setImportingMsg('');
        setPendingImport({ kind: 'txt', file });
        return;
      }

      setImportingMsg(`正在保存 ${parsed.chapters.length} 章到本地…`);
      await commitImportedBook(parsed.book, parsed.chapters);
    } catch (err) {
      window.alert(err instanceof Error ? err.message : '导入文档失败');
    } finally {
      setImportingMsg('');
    }
  };

  const handleSyncLocalNovel = async () => {
    setImportingMsg('正在连接本地预标书籍目录…');
    try {
      const r = await fetch('/api/local-novel/meta');
      if (!r.ok) throw new Error('未能读取本地书籍缓存');
      const d = await r.json();
      const id = 'local_qishen_full';
      const existing = books.find((b) => b.id === id);
      const now = Date.now();
      const book: BookRecord = {
        id,
        title: d.title || '本地书目',
        author: d.author || '未知作者',
        format: 'epub',
        ...(existing?.categoryId || targetImportCategoryId
          ? { categoryId: existing?.categoryId || targetImportCategoryId }
          : {}),
        chapterCount: d.chapterCount,
        toc: d.toc.map((t: { seq: number; title: string; char_count: number }) => ({
          seq: t.seq,
          title: t.title,
          charCount: t.char_count,
        })),
        source: 'local-novel',
        currentSeq: existing?.currentSeq || 1,
        scrollY: existing?.scrollY || 0,
        addedAt: existing?.addedAt || now,
        lastReadAt: now,
      };
      await saveBook(book);
      const nextBooks = await listBooks();
      setBooks(nextBooks);
      setActiveBook(book);
      setScreen('reader');
    } catch (err) {
      window.alert(err instanceof Error ? err.message : '载入失败');
    } finally {
      setImportingMsg('');
    }
  };

  const handleDeleteBook = async (bookId: string) => {
    await deleteBook(bookId);
    setBooks(await listBooks());
    if (activeBook?.id === bookId) {
      setActiveBook(null);
      setScreen('shelf');
    }
  };

  const handleUpdateBook = useCallback((updated: BookRecord) => {
    setActiveBook(updated);
    setBooks((prev) => {
      const others = prev.filter((b) => b.id !== updated.id);
      return [updated, ...others].sort((a, b) => b.lastReadAt - a.lastReadAt);
    });
  }, []);

  const handleRecordWordTap = useCallback(
    (annot: VocabAnnotation, bookTitle: string, chapterTitle: string, chSeq: number) => {
      setMasteryMap((prev) => {
        const cur = prev[annot.lemma];
        const next: WordMasteryRecord = {
          lemma: annot.lemma,
          status: cur?.status && cur.status !== 'unseen' ? cur.status : 'learning',
          seenCount: (cur?.seenCount || 0) + 1,
          tapCount: (cur?.tapCount || 0) + 1,
          lastSeenAt: Date.now(),
          lastSeenSeq: chSeq,
          lastQuote: annot.quote,
          lastBookTitle: bookTitle,
          lastChapterTitle: chapterTitle,
          lastContextMeaning: annot.context_meaning,
        };
        saveMastery(next).catch(() => {});
        return { ...prev, [annot.lemma]: next };
      });
    },
    []
  );

  const handleRecordChapterExposed = useCallback(
    (annots: VocabAnnotation[], bookTitle: string, chapterTitle: string, chSeq: number) => {
      setMasteryMap((prev) => {
        const nextMap = { ...prev };
        const batch: WordMasteryRecord[] = [];
        const now = Date.now();
        for (const a of annots) {
          const cur = nextMap[a.lemma];
          if (cur?.status === 'mastered') continue;
          if (cur?.lastSeenSeq === chSeq) continue;
          const updated: WordMasteryRecord = {
            lemma: a.lemma,
            status: cur?.status && cur.status !== 'unseen' ? cur.status : 'learning',
            seenCount: (cur?.seenCount || 0) + 1,
            tapCount: cur?.tapCount || 0,
            lastSeenAt: now,
            lastSeenSeq: chSeq,
            lastQuote: a.quote,
            lastBookTitle: bookTitle,
            lastChapterTitle: chapterTitle,
            lastContextMeaning: a.context_meaning,
          };
          nextMap[a.lemma] = updated;
          batch.push(updated);
        }
        if (batch.length > 0) saveMasteryBatch(batch).catch(() => {});
        return nextMap;
      });
    },
    []
  );

  const handleSetWordStatus = useCallback(
    (lemma: string, nextStatus: MasteryStatus, annot?: VocabAnnotation, chapterTitle?: string, chSeq?: number) => {
      setMasteryMap((prev) => {
        const cur = prev[lemma];
        const next: WordMasteryRecord = {
          lemma,
          status: nextStatus,
          seenCount: cur?.seenCount || 1,
          tapCount: cur?.tapCount || 1,
          lastSeenAt: Date.now(),
          lastSeenSeq: chSeq ?? cur?.lastSeenSeq,
          lastQuote: annot?.quote || cur?.lastQuote,
          lastBookTitle: activeBook?.title || cur?.lastBookTitle,
          lastChapterTitle: chapterTitle || cur?.lastChapterTitle,
          lastContextMeaning: annot?.context_meaning || cur?.lastContextMeaning,
        };
        saveMastery(next).catch(() => {});
        return { ...prev, [lemma]: next };
      });
    },
    [activeBook?.title]
  );

  const handleProgressImported = useCallback(() => {
    Promise.all([listBooks(), getAllMastery(), loadCategories()]).then(([b, m, cats]) => {
      setBooks(b);
      setMasteryMap(m);
      setCategories(cats);
    });
  }, []);

  return (
    <>
      {screen === 'shelf' && (
        <ShelfView
          books={books}
          categories={categories}
          activeCategoryId={activeCategoryId}
          masteryMap={masteryMap}
          stats={stats}
          importingMsg={importingMsg}
          onSelectCategory={setActiveCategoryId}
          onSaveCategories={handleSaveCategories}
          onDeleteCategory={handleDeleteCategory}
          onMoveBookCategory={handleMoveBookCategory}
          onSelectDocumentFile={handleSelectDocumentFile}
          onOpenPasteImport={() => setPendingImport({ kind: 'paste' })}
          onImportBundle={handleImportBundle}
          onSyncLocalNovel={handleSyncLocalNovel}
          onOpenBook={(b) => {
            setActiveBook(b);
            setScreen('reader');
          }}
          onDeleteBook={handleDeleteBook}
          onOpenVocab={() => {
            setPrevScreen('shelf');
            setScreen('vocab');
          }}
          onOpenSettings={() => setSettingsOpen(true)}
        />
      )}

      {screen === 'reader' && activeBook && (
        <ReaderView
          book={activeBook}
          settings={settings}
          masteryMap={masteryMap}
          onUpdateBook={handleUpdateBook}
          onUpdateSettings={handleUpdateSettings}
          onRecordWordTap={handleRecordWordTap}
          onRecordChapterExposed={handleRecordChapterExposed}
          onSetWordStatus={handleSetWordStatus}
          onBack={() => setScreen('shelf')}
          onOpenSettings={() => setSettingsOpen(true)}
          onOpenVocab={() => {
            setPrevScreen('reader');
            setScreen('vocab');
          }}
        />
      )}

      {screen === 'vocab' && (
        <VocabNotebook
          masteryMap={masteryMap}
          onBack={() => setScreen(prevScreen)}
          onSetStatus={(lemma, st) => handleSetWordStatus(lemma, st)}
        />
      )}

      <ImportModal
        task={pendingImport}
        settings={settings}
        onUpdateSettings={handleUpdateSettings}
        onImportComplete={commitImportedBook}
        onClose={() => setPendingImport(null)}
      />

      <SettingsSheet
        open={settingsOpen}
        openContext={screen === 'reader' ? 'reader' : 'shelf'}
        settings={settings}
        onChange={handleUpdateSettings}
        onProgressImported={handleProgressImported}
        onClose={() => setSettingsOpen(false)}
      />
    </>
  );
}
