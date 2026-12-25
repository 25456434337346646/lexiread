import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookMarked,
  Bookmark,
  Check,
  ChevronLeft,
  ChevronRight,
  CloudDownload,
  Crosshair,
  Download,
  List,
  Plus,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Star,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { addMoreAnnotationsToChapter, annotateChapterOnDemand } from '../lib/annotator';
import { playPronunciation, stopPronunciation } from '../lib/audio';
import { useBackHandler } from '../lib/backHandler';
import {
  deleteBookmark,
  exportBookAsMarkdown,
  getChapter,
  getChapterAnnotations,
  listBookBookmarks,
  saveBook,
  saveBookmark,
  saveChapter,
  saveChapterAnnotations,
  searchBookContent,
  type BookSearchHit,
} from '../lib/db';
import type {
  AccentType,
  BookRecord,
  BookmarkRecord,
  ChapterRecord,
  FontFamilyMode,
  InlineDisplayMode,
  MasteryStatus,
  PageMarginMode,
  ReaderSettings,
  VocabAnnotation,
  WordMasteryRecord,
} from '../lib/types';
import { WordSheet } from './WordSheet';

interface Props {
  book: BookRecord;
  settings: ReaderSettings;
  masteryMap: Record<string, WordMasteryRecord>;
  onUpdateBook: (book: BookRecord) => void;
  onUpdateSettings: (settings: ReaderSettings) => void;
  onRecordWordTap: (annot: VocabAnnotation, bookTitle: string, chapterTitle: string, chSeq: number) => void;
  onRecordChapterExposed: (annots: VocabAnnotation[], bookTitle: string, chapterTitle: string, chSeq: number) => void;
  onSetWordStatus: (lemma: string, next: MasteryStatus, annot?: VocabAnnotation, chapterTitle?: string, chSeq?: number) => void;
  onBack: () => void;
  onOpenSettings: () => void;
  onOpenVocab: () => void;
}

const ADD_PRESETS = [5, 10, 15, 20];

const FONT_STACK: Record<FontFamilyMode, string> = {
  serif: "'Songti SC', 'STSong', 'Noto Serif CJK SC', 'Source Han Serif SC', serif",
  sans: "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC', 'Noto Sans CJK SC', sans-serif",
  kai: "'Kaiti SC', 'STKaiti', 'KaiTi', 'BiauKai', 'Songti SC', serif",
};

const MARGIN_PX: Record<PageMarginMode, number> = {
  narrow: 12,
  normal: 20,
  wide: 30,
};

type DrawerTab = 'toc' | 'bookmarks' | 'search';

export function ReaderView({
  book,
  settings,
  masteryMap,
  onUpdateBook,
  onUpdateSettings,
  onRecordWordTap,
  onRecordChapterExposed,
  onSetWordStatus,
  onBack,
  onOpenSettings,
  onOpenVocab,
}: Props) {
  const [seq, setSeq] = useState(book.currentSeq || 1);
  const [scrubSeq, setScrubSeq] = useState<number | null>(null);
  const [chapter, setChapter] = useState<ChapterRecord | null>(null);
  const [annotations, setAnnotations] = useState<VocabAnnotation[]>([]);
  const [loadingChapter, setLoadingChapter] = useState(true);
  const [annotatingMsg, setAnnotatingMsg] = useState('');
  const [annotNotice, setAnnotNotice] = useState('');
  const [annotError, setAnnotError] = useState('');
  const [chromeVisible, setChromeVisible] = useState(false);

  // Drawer (TOC / Bookmarks / Full-book Search)
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [drawerTab, setDrawerTab] = useState<DrawerTab>('toc');
  const [tocFilter, setTocFilter] = useState('');
  const [bookmarks, setBookmarks] = useState<BookmarkRecord[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchHits, setSearchHits] = useState<BookSearchHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [highlightPid, setHighlightPid] = useState<number | null>(null);

  // Add-words & Word Card
  const [enrichSheetOpen, setEnrichSheetOpen] = useState(false);
  const [addWordsCount, setAddWordsCount] = useState(10);
  const [activeWord, setActiveWord] = useState<VocabAnnotation | null>(null);
  const [autoPlayingAccent, setAutoPlayingAccent] = useState<AccentType | null>(null);
  const [playingCardKey, setPlayingCardKey] = useState<string | null>(null);
  const [prefetchProgress, setPrefetchProgress] = useState<{ done: number; total: number } | null>(null);

  const restoredScrollRef = useRef(false);
  const pendingScrollYRef = useRef<number | null>(null);
  const pendingPidRef = useRef<number | null>(null);
  const exposedSeqsRef = useRef<Set<number>>(new Set());
  const prefetchCancelRef = useRef(false);
  const autoPlaySeqRef = useRef(0);
  const currentTocRowRef = useRef<HTMLButtonElement | null>(null);
  const masteryRef = useRef(masteryMap);
  masteryRef.current = masteryMap;

  const handleCloseWordSheet = useCallback(() => {
    autoPlaySeqRef.current += 1;
    setAutoPlayingAccent(null);
    stopPronunciation();
    setActiveWord(null);
  }, []);

  useBackHandler(drawerOpen, () => setDrawerOpen(false));
  useBackHandler(enrichSheetOpen, () => setEnrichSheetOpen(false));

  useEffect(() => {
    return () => {
      stopPronunciation();
    };
  }, []);

  const currentTocItem = useMemo(() => book.toc.find((t) => t.seq === seq), [book.toc, seq]);
  const scrubTocItem = useMemo(
    () => (scrubSeq !== null ? book.toc.find((t) => t.seq === scrubSeq) : null),
    [book.toc, scrubSeq]
  );

  // Load book bookmarks
  useEffect(() => {
    listBookBookmarks(book.id).then(setBookmarks).catch(() => {});
  }, [book.id]);

  // Auto-scroll TOC drawer to current chapter when opened
  useEffect(() => {
    if (drawerOpen && drawerTab === 'toc' && !tocFilter) {
      window.requestAnimationFrame(() => {
        currentTocRowRef.current?.scrollIntoView({ block: 'center' });
      });
    }
  }, [drawerOpen, drawerTab, tocFilter]);

  // Fetch or load chapter content
  const fetchChapterContent = useCallback(
    async (targetSeq: number): Promise<{ ch: ChapterRecord; preloadedAnnots?: VocabAnnotation[] } | null> => {
      if (book.source === 'local-novel') {
        try {
          const r = await fetch(`/api/local-novel/chapter/${targetSeq}`);
          if (r.ok) {
            const d = await r.json();
            const raw = d.chapter;
            const ch: ChapterRecord = {
              id: `${book.id}:${targetSeq}`,
              bookId: book.id,
              seq: targetSeq,
              title: raw.title,
              charCount: raw.char_count || 0,
              paragraphs: raw.paragraphs || [],
            };
            await saveChapter(ch);
            if (d.cached && Array.isArray(raw.annotations) && raw.annotations.length > 0) {
              await saveChapterAnnotations({
                id: ch.id,
                bookId: book.id,
                seq: targetSeq,
                annotations: raw.annotations,
                updatedAt: Date.now(),
                source: 'local-cache',
              });
              return { ch, preloadedAnnots: raw.annotations };
            }
            return { ch };
          }
        } catch {
          // fallback to IndexedDB offline cache
        }
      }
      const localCh = await getChapter(book.id, targetSeq);
      return localCh ? { ch: localCh } : null;
    },
    [book.id, book.source]
  );

  // Trigger silent background lookahead annotation for next N chapters
  const runLookahead = useCallback(
    async (currentSeq: number) => {
      if (!settings.autoAnnotate || settings.displayMode === 'chinese') return;
      for (let offset = 1; offset <= settings.lookaheadCount; offset++) {
        const nextSeq = currentSeq + offset;
        if (nextSeq > book.chapterCount) break;
        const existing = await getChapterAnnotations(book.id, nextSeq);
        if (existing && existing.annotations.length > 0) continue;
        const fetched = await fetchChapterContent(nextSeq);
        if (!fetched || (fetched.preloadedAnnots && fetched.preloadedAnnots.length > 0)) continue;
        try {
          await annotateChapterOnDemand(fetched.ch, settings, masteryRef.current);
        } catch {
          break;
        }
      }
    },
    [book.chapterCount, book.id, fetchChapterContent, settings]
  );

  // Load current chapter & annotations whenever seq changes
  useEffect(() => {
    let cancelled = false;
    setLoadingChapter(true);
    setAnnotError('');
    setAnnotatingMsg('');
    setAnnotNotice('');
    handleCloseWordSheet();

    (async () => {
      const fetched = await fetchChapterContent(seq);
      if (cancelled) return;
      if (!fetched) {
        setChapter(null);
        setAnnotations([]);
        setLoadingChapter(false);
        return;
      }
      setChapter(fetched.ch);
      setLoadingChapter(false);

      const updatedBook: BookRecord = {
        ...book,
        currentSeq: seq,
        scrollY: seq === book.currentSeq ? book.scrollY : 0,
        lastReadAt: Date.now(),
      };
      onUpdateBook(updatedBook);
      saveBook(updatedBook).catch(() => {});

      // Scroll restoration / bookmark jump / search-hit jump
      if (pendingPidRef.current !== null) {
        const targetPid = pendingPidRef.current;
        pendingPidRef.current = null;
        restoredScrollRef.current = true;
        setHighlightPid(targetPid);
        window.requestAnimationFrame(() => {
          const el = document.querySelector(`[data-pid="${targetPid}"]`);
          el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        });
        window.setTimeout(() => setHighlightPid(null), 2600);
      } else if (pendingScrollYRef.current !== null) {
        const y = pendingScrollYRef.current;
        pendingScrollYRef.current = null;
        restoredScrollRef.current = true;
        window.requestAnimationFrame(() => window.scrollTo(0, y));
      } else if (!restoredScrollRef.current && seq === book.currentSeq && book.scrollY > 0) {
        restoredScrollRef.current = true;
        window.requestAnimationFrame(() => window.scrollTo(0, book.scrollY));
      } else {
        restoredScrollRef.current = true;
        window.scrollTo(0, 0);
      }

      if (fetched.preloadedAnnots && fetched.preloadedAnnots.length > 0) {
        setAnnotations(fetched.preloadedAnnots);
        runLookahead(seq);
        return;
      }

      const cachedAnn = await getChapterAnnotations(book.id, seq);
      if (cancelled) return;
      if (cachedAnn && cachedAnn.annotations.length > 0) {
        setAnnotations(cachedAnn.annotations);
        runLookahead(seq);
        return;
      }

      setAnnotations([]);
      if (settings.autoAnnotate && settings.displayMode !== 'chinese') {
        setAnnotatingMsg('正在按考研词库与你的掌握度智能标注本章…');
        try {
          const rec = await annotateChapterOnDemand(fetched.ch, settings, masteryRef.current);
          if (!cancelled) {
            setAnnotations(rec.annotations);
            setAnnotatingMsg('');
            runLookahead(seq);
          }
        } catch (err) {
          if (!cancelled) {
            setAnnotatingMsg('');
            setAnnotError(err instanceof Error ? err.message : String(err));
          }
        }
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seq, book.id]);

  // Throttled scroll position persistence
  useEffect(() => {
    let timer: number | null = null;
    const onScroll = () => {
      if (chromeVisible) setChromeVisible(false);
      if (timer) return;
      timer = window.setTimeout(() => {
        timer = null;
        saveBook({ ...book, currentSeq: seq, scrollY: Math.round(window.scrollY), lastReadAt: Date.now() }).catch(
          () => {}
        );
      }, 900);
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => {
      window.removeEventListener('scroll', onScroll);
      if (timer) window.clearTimeout(timer);
    };
  }, [book, chromeVisible, seq]);

  const markCurrentChapterExposed = useCallback(() => {
    if (!chapter || annotations.length === 0) return;
    if (exposedSeqsRef.current.has(chapter.seq)) return;
    exposedSeqsRef.current.add(chapter.seq);
    onRecordChapterExposed(annotations, book.title, chapter.title, chapter.seq);
  }, [annotations, book.title, chapter, onRecordChapterExposed]);

  const goToChapter = useCallback(
    (nextSeq: number) => {
      if (nextSeq > seq) {
        markCurrentChapterExposed();
      }
      setSeq(nextSeq);
    },
    [markCurrentChapterExposed, seq]
  );

  // Bookmark toggle for current chapter & scroll position
  const currentChapterBookmark = useMemo(
    () => bookmarks.find((b) => b.seq === seq),
    [bookmarks, seq]
  );

  const handleToggleBookmark = async () => {
    if (!chapter) return;
    if (currentChapterBookmark) {
      await deleteBookmark(currentChapterBookmark.id);
      setBookmarks((prev) => prev.filter((b) => b.id !== currentChapterBookmark.id));
      setAnnotNotice('已移除本章书签');
      return;
    }
    // Capture first visible paragraph excerpt near top of viewport
    let excerpt = chapter.paragraphs[0]?.text.slice(0, 48) || chapter.title;
    const pNodes = document.querySelectorAll('.novel-p');
    for (const node of Array.from(pNodes)) {
      const rect = node.getBoundingClientRect();
      if (rect.bottom > 80) {
        excerpt = (node.textContent || '').trim().slice(0, 56);
        break;
      }
    }
    const bm: BookmarkRecord = {
      id: `${book.id}:${seq}:${Date.now()}`,
      bookId: book.id,
      seq,
      chapterTitle: chapter.title,
      scrollY: Math.round(window.scrollY),
      excerpt,
      createdAt: Date.now(),
    };
    await saveBookmark(bm);
    setBookmarks((prev) => [bm, ...prev]);
    setAnnotNotice('已添加书签，可在目录抽屉「书签」中快速返回');
  };

  const handleDeleteBookmark = async (id: string) => {
    await deleteBookmark(id);
    setBookmarks((prev) => prev.filter((b) => b.id !== id));
  };

  // Full-book search across all IndexedDB chapters
  const handleRunFullSearch = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const q = searchQuery.trim();
    if (!q) {
      setSearchHits([]);
      return;
    }
    setSearching(true);
    try {
      const hits = await searchBookContent(book.id, q, 80);
      setSearchHits(hits);
    } finally {
      setSearching(false);
    }
  };

  // Export book as Markdown in current display mode (replace / bilingual / Chinese)
  const handleExportBook = async () => {
    setChromeVisible(false);
    setAnnotNotice('正在生成中英双语 Markdown 导出文件…');
    try {
      const md = await exportBookAsMarkdown(book, settings.displayMode === 'chinese' ? 'paren' : settings.displayMode);
      const filename = `${book.title}_词阅导出.md`;
      const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
      const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
      const file = new File([blob], filename, { type: 'text/markdown' });
      if (nav.share && nav.canShare?.({ files: [file] })) {
        await nav.share({ title: `${book.title}（词阅导出）`, files: [file] });
        setAnnotNotice('已调用系统分享导出 Markdown');
        return;
      }
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setAnnotNotice(`已导出为 ${filename}`);
    } catch (err) {
      setAnnotNotice(`导出失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  // Batch prefetch next 10 chapters
  const handlePrefetchBatch = async (count = 10) => {
    if (prefetchProgress) {
      prefetchCancelRef.current = true;
      return;
    }
    prefetchCancelRef.current = false;
    const targets: number[] = [];
    for (let s = seq; s < seq + count && s <= book.chapterCount; s++) {
      targets.push(s);
    }
    setPrefetchProgress({ done: 0, total: targets.length });

    let done = 0;
    const worker = async (queue: number[]) => {
      while (queue.length > 0 && !prefetchCancelRef.current) {
        const s = queue.shift()!;
        try {
          const existing = await getChapterAnnotations(book.id, s);
          if (!existing || existing.annotations.length === 0) {
            const fetched = await fetchChapterContent(s);
            if (fetched && !(fetched.preloadedAnnots && fetched.preloadedAnnots.length > 0)) {
              const rec = await annotateChapterOnDemand(fetched.ch, settings, masteryRef.current);
              if (s === seq) setAnnotations(rec.annotations);
            }
          }
        } catch {
          // continue best-effort
        } finally {
          done += 1;
          setPrefetchProgress({ done, total: targets.length });
        }
      }
    };

    const queue = [...targets];
    await Promise.all([worker(queue), worker(queue)]);
    setPrefetchProgress(null);
  };

  const handleManualAnnotate = async (force = false) => {
    if (!chapter) return;
    setEnrichSheetOpen(false);
    setAnnotError('');
    setAnnotNotice('');
    setAnnotatingMsg(force ? '正在清空并全新标注本章词汇…' : '正在智能标注本章…');
    try {
      const rec = await annotateChapterOnDemand(chapter, settings, masteryRef.current, force);
      setAnnotations(rec.annotations);
      exposedSeqsRef.current.delete(chapter.seq);
      setAnnotatingMsg('');
      if (force) {
        setAnnotNotice(`已全新重标本章，当前共 ${rec.annotations.length} 词`);
      }
      runLookahead(seq);
    } catch (err) {
      setAnnotatingMsg('');
      setAnnotError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAddMoreWords = async (count: number) => {
    if (!chapter) return;
    const beforeCount = annotations.length;
    setEnrichSheetOpen(false);
    setAnnotError('');
    setAnnotNotice('');
    setAnnotatingMsg(
      beforeCount > 0
        ? `正在保留已有 ${beforeCount} 词，额外新增约 ${count} 个考研词…`
        : `正在为本章标注约 ${count} 个考研词…`
    );
    try {
      const { record, addedCount } = await addMoreAnnotationsToChapter(
        chapter,
        annotations,
        count,
        settings,
        masteryRef.current
      );
      setAnnotations(record.annotations);
      exposedSeqsRef.current.delete(chapter.seq);
      setAnnotatingMsg('');
      if (addedCount > 0) {
        setAnnotNotice(
          beforeCount > 0
            ? `已保留原有 ${beforeCount} 词，新增 ${addedCount} 词（当前共 ${record.annotations.length} 词）`
            : `已为本章标注 ${addedCount} 词`
        );
      } else {
        setAnnotNotice('本章可替换的合适位置已接近饱和，未找到更多不重叠的新词');
      }
    } catch (err) {
      setAnnotatingMsg('');
      setAnnotError(err instanceof Error ? err.message : String(err));
    }
  };

  // Tap-zone scrolling (WeRead/Kindle style: top/bottom edges scroll smoothly, center toggles chrome)
  const handleArticleTap = (e: React.MouseEvent) => {
    const sel = window.getSelection();
    if (sel && sel.toString().length > 0) return; // Don't hijack text selection

    if (chromeVisible) {
      setChromeVisible(false);
      return;
    }

    if (settings.tapToScroll) {
      const h = window.innerHeight;
      if (e.clientY < h * 0.26) {
        window.scrollBy({ top: -Math.round(h * 0.82), behavior: 'smooth' });
        return;
      }
      if (e.clientY > h * 0.74) {
        window.scrollBy({ top: Math.round(h * 0.82), behavior: 'smooth' });
        return;
      }
    }
    setChromeVisible(true);
  };

  const annotsByPid = useMemo(() => {
    const map = new Map<number, VocabAnnotation[]>();
    for (const a of annotations) {
      const list = map.get(a.pid) || [];
      list.push(a);
      map.set(a.pid, list);
    }
    return map;
  }, [annotations]);

  const filteredToc = useMemo(() => {
    const q = tocFilter.trim().toLowerCase();
    if (!q) return book.toc;
    return book.toc.filter(
      (t) =>
        t.title.toLowerCase().includes(q) ||
        (t.group && t.group.toLowerCase().includes(q)) ||
        String(t.seq).includes(q)
    );
  }, [book.toc, tocFilter]);

  const setDisplayMode = (mode: InlineDisplayMode) => {
    onUpdateSettings({ ...settings, displayMode: mode });
  };

  const openWordCard = (a: VocabAnnotation, recordTap: boolean) => {
    setChromeVisible(false);
    setActiveWord(a);
    if (recordTap) {
      onRecordWordTap(a, book.title, chapter?.title || `第 ${seq} 章`, seq);
    }
    if (settings.autoPronounce !== 'off') {
      const accent = settings.autoPronounce;
      autoPlaySeqRef.current += 1;
      const token = autoPlaySeqRef.current;
      setAutoPlayingAccent(accent);
      playPronunciation(a.lemma, accent).finally(() => {
        if (autoPlaySeqRef.current === token) {
          setAutoPlayingAccent(null);
        }
      });
    }
  };

  const handleWordClick = (e: React.MouseEvent, a: VocabAnnotation) => {
    e.stopPropagation();
    openWordCard(a, true);
  };

  const playDigestAudio = async (word: string, accent: 'uk' | 'us') => {
    const key = `${word}:${accent}`;
    setPlayingCardKey(key);
    try {
      await playPronunciation(word, accent);
    } finally {
      setPlayingCardKey(null);
    }
  };

  const renderParagraphNodes = (pid: number, text: string) => {
    const list = annotsByPid.get(pid);
    if (!list || list.length === 0 || settings.displayMode === 'chinese') {
      return text;
    }

    const sorted = [...list].sort((a, b) => a.start - b.start);
    const nodes: React.ReactNode[] = [];
    let cursor = 0;

    for (const a of sorted) {
      if (a.start < cursor || a.end > text.length) continue;
      if (text.slice(a.start, a.end) !== a.cn_span) continue;

      const mastery = masteryMap[a.lemma];
      const isMastered = mastery?.status === 'mastered';
      if (isMastered && settings.displayMode === 'replace' && !settings.showMasteredMuted) {
        nodes.push(text.slice(cursor, a.end));
        cursor = a.end;
        continue;
      }

      if (a.start > cursor) {
        nodes.push(text.slice(cursor, a.start));
      }

      const isStarred = mastery?.status === 'starred';
      const isRepeat = !isMastered && !isStarred && (mastery?.seenCount || 0) >= 2;
      const isSelected = activeWord?.lemma === a.lemma && activeWord?.pid === a.pid;
      const tokenEl = (
        <span
          key={`${pid}-${a.seq}`}
          role="button"
          tabIndex={0}
          className={`vocab-token ${isStarred ? 'starred' : ''} ${isMastered ? 'mastered-muted' : ''} ${isSelected ? 'selected' : ''}`}
          onClick={(e) => handleWordClick(e, a)}
        >
          {a.display_word}
          {isStarred && <span className="vocab-cue">★</span>}
          {isRepeat && <span className="vocab-cue">↻</span>}
        </span>
      );

      if (settings.displayMode === 'paren') {
        nodes.push(
          <span key={`wrap-${pid}-${a.seq}`}>
            {a.cn_span}
            <span className="vocab-paren">（</span>
            {tokenEl}
            <span className="vocab-paren">）</span>
          </span>
        );
      } else {
        nodes.push(tokenEl);
      }
      cursor = a.end;
    }

    if (cursor < text.length) {
      nodes.push(text.slice(cursor));
    }
    return nodes;
  };

  const activeWordsInChapter = annotations.filter((a) => masteryMap[a.lemma]?.status !== 'mastered').length;
  const pctNum = ((seq / Math.max(book.chapterCount, 1)) * 100).toFixed(1);
  const displayScrubSeq = scrubSeq ?? seq;
  const padX = MARGIN_PX[settings.pageMargin || 'normal'];

  return (
    <div className="reader-shell">
      {/* Top Floating Chrome */}
      <header className={`reader-chrome-top ${chromeVisible ? 'visible' : ''}`}>
        <button type="button" className="icon-btn ghost" onClick={onBack}>
          <ArrowLeft size={18} /> 书架
        </button>
        <div className="mode-seg" aria-label="词汇显示模式">
          {(
            [
              ['replace', '替换'],
              ['paren', '双语'],
              ['chinese', '纯中文'],
            ] as [InlineDisplayMode, string][]
          ).map(([m, lbl]) => (
            <button
              key={m}
              type="button"
              className={settings.displayMode === m ? 'active' : ''}
              onClick={() => setDisplayMode(m)}
            >
              {lbl}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
          <button
            type="button"
            className="icon-btn ghost"
            style={{ color: currentChapterBookmark ? 'var(--srs)' : undefined }}
            onClick={handleToggleBookmark}
            aria-label={currentChapterBookmark ? '移除书签' : '添加书签'}
          >
            <Bookmark size={17} fill={currentChapterBookmark ? 'currentColor' : 'none'} />
          </button>
          <button type="button" className="icon-btn ghost" onClick={onOpenSettings} aria-label="设置">
            <Settings size={17} />
          </button>
        </div>
      </header>

      {/* Subtle Non-intrusive Reading Header */}
      <div className="reader-status-bar" onClick={() => setChromeVisible((v) => !v)}>
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '64%' }}>
          {book.title} · {chapter?.title || `第 ${seq} 章`}
        </span>
        <span>
          {seq}/{book.chapterCount} ({pctNum}%)
        </span>
      </div>

      {/* Main Smooth-Scrolling Reading Canvas */}
      <article
        className="reader-article"
        style={{
          fontSize: `${settings.fontSize}px`,
          lineHeight: settings.lineHeight,
          fontFamily: FONT_STACK[settings.fontFamily || 'serif'],
          paddingLeft: `${padX}px`,
          paddingRight: `${padX}px`,
        }}
        onClick={handleArticleTap}
      >
        {loadingChapter ? (
          <p style={{ textAlign: 'center', color: 'var(--muted)', padding: '60px 0' }}>正在加载章节…</p>
        ) : !chapter ? (
          <p style={{ textAlign: 'center', color: 'var(--muted)', padding: '60px 0' }}>未找到该章节内容</p>
        ) : (
          <>
            {currentTocItem?.group && <div className="reader-ch-group">{currentTocItem.group}</div>}
            <h1 className="reader-ch-title">{chapter.title}</h1>
            <div className="reader-ch-sub" onClick={(e) => e.stopPropagation()}>
              <span>约 {chapter.charCount.toLocaleString()} 字</span>
              <span>·</span>
              <span>
                本章词卡 {annotations.length} 个（未掌握 {activeWordsInChapter}）
              </span>
              {settings.displayMode !== 'chinese' && (
                <button
                  type="button"
                  className="audio-btn accent-subtle"
                  style={{ height: 24, fontSize: 11.5 }}
                  disabled={Boolean(annotatingMsg)}
                  onClick={() => setEnrichSheetOpen(true)}
                >
                  <Plus size={12} /> 加词
                </button>
              )}
              {annotations.length > 0 && (
                <button
                  type="button"
                  className="audio-btn"
                  style={{ height: 24, fontSize: 11.5 }}
                  onClick={() => document.getElementById('chapter-digest')?.scrollIntoView({ behavior: 'smooth' })}
                >
                  书摘 ↓
                </button>
              )}
            </div>

            {annotatingMsg && (
              <div className="inline-banner" onClick={(e) => e.stopPropagation()}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                  <Sparkles size={14} style={{ color: 'var(--accent)', flexShrink: 0 }} />
                  {annotatingMsg}
                </span>
              </div>
            )}

            {annotNotice && !annotatingMsg && (
              <div className="inline-banner notice" onClick={(e) => e.stopPropagation()}>
                <span>{annotNotice}</span>
                <button
                  type="button"
                  className="icon-btn ghost"
                  style={{ height: 22, minWidth: 22, padding: 0 }}
                  onClick={() => setAnnotNotice('')}
                  aria-label="关闭提示"
                >
                  <X size={13} />
                </button>
              </div>
            )}

            {annotError && (
              <div className="inline-banner" onClick={(e) => e.stopPropagation()}>
                <span style={{ color: 'var(--srs)' }}>{annotError}</span>
                <button type="button" className="audio-btn" onClick={() => handleManualAnnotate(false)}>
                  重试
                </button>
              </div>
            )}

            {!annotatingMsg && annotations.length === 0 && settings.displayMode !== 'chinese' && (
              <div className="inline-banner" onClick={(e) => e.stopPropagation()}>
                <span>本章尚未标注考研词汇</span>
                <button type="button" className="audio-btn" onClick={() => handleManualAnnotate(false)}>
                  <Sparkles size={13} /> 立即标注本章
                </button>
              </div>
            )}

            {chapter.paragraphs.map((p) => (
              <p
                key={p.pid}
                data-pid={p.pid}
                className={`novel-p ${highlightPid === p.pid ? 'search-hit-pulse' : ''}`}
              >
                {renderParagraphNodes(p.pid, p.text)}
              </p>
            ))}

            {/* Visible Chapter-End Book Excerpt Cards */}
            {annotations.length > 0 && (
              <section
                id="chapter-digest"
                className="chapter-digest"
                onClick={(e) => e.stopPropagation()}
              >
                <div className="digest-header">
                  <h2>本回词汇书摘 · {annotations.length} 词</h2>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button
                      type="button"
                      className="audio-btn accent-subtle"
                      onClick={() => setEnrichSheetOpen(true)}
                      disabled={Boolean(annotatingMsg)}
                    >
                      <Plus size={12} /> 保留并加词
                    </button>
                    <button
                      type="button"
                      className="audio-btn"
                      onClick={() => handleManualAnnotate(true)}
                      disabled={Boolean(annotatingMsg)}
                    >
                      <RefreshCw size={12} /> 全新重标
                    </button>
                  </div>
                </div>

                {annotations.map((a) => {
                  const st = masteryMap[a.lemma]?.status || 'unseen';
                  return (
                    <div
                      key={`${a.pid}-${a.seq}`}
                      className={`digest-card ${st === 'mastered' ? 'mastered' : ''}`}
                    >
                      <div className="digest-top">
                        <div className="digest-word-group" onClick={() => openWordCard(a, false)}>
                          <span className="digest-word">{a.lemma}</span>
                          {a.phonetic && <span className="digest-phon">/{a.phonetic}/</span>}
                          <span className="tag-chip">{a.tier_label}</span>
                          {st === 'mastered' && <span className="tag-chip mastered">已掌握</span>}
                          {st === 'starred' && <span className="tag-chip srs">生词本</span>}
                        </div>
                        <div className="audio-btns">
                          <button
                            type="button"
                            className={`audio-btn ${playingCardKey === `${a.lemma}:uk` ? 'playing' : ''}`}
                            onClick={() => playDigestAudio(a.lemma, 'uk')}
                          >
                            <Volume2 size={13} /> 英
                          </button>
                          <button
                            type="button"
                            className={`audio-btn ${playingCardKey === `${a.lemma}:us` ? 'playing' : ''}`}
                            onClick={() => playDigestAudio(a.lemma, 'us')}
                          >
                            <Volume2 size={13} /> 美
                          </button>
                        </div>
                      </div>

                      <p className="digest-line" style={{ color: 'var(--ink)' }}>
                        对应「{a.cn_span}」· {a.context_meaning}
                      </p>
                      <p className="digest-quote">❝ {a.quote} ❞</p>
                      {a.memory_tip && <p className="digest-line">助记：{a.memory_tip}</p>}
                      {a.root_short && <p className="digest-line">词根：{a.root_short}</p>}
                      {a.exam_example?.s && (
                        <p className="digest-line" style={{ fontSize: 12.5, color: 'var(--muted)' }}>
                          真题：{a.exam_example.s}
                          {a.exam_example.z ? ` ${a.exam_example.z}` : ''}
                        </p>
                      )}

                      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, marginTop: 8 }}>
                        <button
                          type="button"
                          className="audio-btn"
                          onClick={() =>
                            onSetWordStatus(a.lemma, st === 'mastered' ? 'learning' : 'mastered', a, chapter.title, seq)
                          }
                        >
                          <Check size={12} /> {st === 'mastered' ? '取消掌握' : '已掌握'}
                        </button>
                        <button
                          type="button"
                          className="audio-btn"
                          onClick={() =>
                            onSetWordStatus(a.lemma, st === 'starred' ? 'learning' : 'starred', a, chapter.title, seq)
                          }
                        >
                          <Star size={12} fill={st === 'starred' ? 'currentColor' : 'none'} />{' '}
                          {st === 'starred' ? '移出生词' : '生词本'}
                        </button>
                      </div>
                    </div>
                  );
                })}
              </section>
            )}

            {/* Previous / Next Chapter Thumb Buttons */}
            <div className="chapter-nav-footer" onClick={(e) => e.stopPropagation()}>
              <button
                type="button"
                className="chapter-nav-btn"
                disabled={seq <= 1}
                onClick={() => goToChapter(Math.max(1, seq - 1))}
              >
                ← 上一章
              </button>
              <button
                type="button"
                className="chapter-nav-btn next"
                disabled={seq >= book.chapterCount}
                onClick={() => goToChapter(Math.min(book.chapterCount, seq + 1))}
              >
                下一章 →
              </button>
            </div>
          </>
        )}
      </article>

      {/* Bottom Floating Chrome with Progress Scrubber */}
      <footer className={`reader-chrome-bottom ${chromeVisible ? 'visible' : ''}`}>
        {book.chapterCount > 1 && (
          <div className="scrubber-box">
            <div className="scrubber-meta">
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {(scrubTocItem || currentTocItem)?.title || `第 ${displayScrubSeq} 章`}
              </span>
              <span style={{ flexShrink: 0 }}>
                {displayScrubSeq} / {book.chapterCount}
              </span>
            </div>
            <div className="scrubber-row">
              <button
                type="button"
                className="icon-btn ghost"
                style={{ height: 28, minWidth: 28, padding: 0 }}
                disabled={seq <= 1}
                onClick={() => goToChapter(Math.max(1, seq - 1))}
                aria-label="上一章"
              >
                <ChevronLeft size={18} />
              </button>
              <input
                type="range"
                min={1}
                max={book.chapterCount}
                value={displayScrubSeq}
                onChange={(e) => setScrubSeq(Number(e.target.value))}
                onMouseUp={() => {
                  if (scrubSeq !== null && scrubSeq !== seq) goToChapter(scrubSeq);
                  setScrubSeq(null);
                }}
                onTouchEnd={() => {
                  if (scrubSeq !== null && scrubSeq !== seq) goToChapter(scrubSeq);
                  setScrubSeq(null);
                }}
                onKeyUp={() => {
                  if (scrubSeq !== null && scrubSeq !== seq) goToChapter(scrubSeq);
                  setScrubSeq(null);
                }}
                style={{ flex: 1, accentColor: 'var(--accent)' }}
              />
              <button
                type="button"
                className="icon-btn ghost"
                style={{ height: 28, minWidth: 28, padding: 0 }}
                disabled={seq >= book.chapterCount}
                onClick={() => goToChapter(Math.min(book.chapterCount, seq + 1))}
                aria-label="下一章"
              >
                <ChevronRight size={18} />
              </button>
            </div>
          </div>
        )}

        <div className="chrome-row compact">
          <button
            type="button"
            className="icon-btn"
            onClick={() => {
              setChromeVisible(false);
              setDrawerTab('toc');
              setDrawerOpen(true);
            }}
          >
            <List size={15} /> 目录
          </button>
          <button
            type="button"
            className="icon-btn primary"
            disabled={Boolean(annotatingMsg) || !chapter}
            onClick={() => {
              setChromeVisible(false);
              setEnrichSheetOpen(true);
            }}
          >
            <Plus size={15} /> 加词
          </button>
          <button
            type="button"
            className={`icon-btn ${prefetchProgress ? 'primary' : ''}`}
            onClick={() => handlePrefetchBatch(10)}
          >
            <CloudDownload size={15} />
            {prefetchProgress ? `${prefetchProgress.done}/${prefetchProgress.total}` : '预标'}
          </button>
          <button type="button" className="icon-btn" onClick={handleExportBook}>
            <Download size={15} /> 导出
          </button>
          <button
            type="button"
            className="icon-btn"
            onClick={() => {
              setChromeVisible(false);
              onOpenVocab();
            }}
          >
            <BookMarked size={15} /> 词本
          </button>
        </div>
      </footer>

      {/* Incremental Add-Words / Re-annotate Bottom Sheet */}
      {enrichSheetOpen && chapter && (
        <div className="sheet-backdrop" onClick={() => setEnrichSheetOpen(false)}>
          <div
            className="sheet-panel"
            role="dialog"
            aria-modal="true"
            aria-label="本章加词与重标"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sheet-handle-bar">
              <div className="sheet-handle" />
            </div>
            <div className="sheet-body">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                <h2 style={{ margin: 0, fontSize: 16, fontWeight: 500 }}>本章增补词汇</h2>
                <button
                  type="button"
                  className="icon-btn ghost"
                  onClick={() => setEnrichSheetOpen(false)}
                  aria-label="关闭"
                >
                  <X size={18} />
                </button>
              </div>
              <p style={{ margin: '0 0 14px', fontSize: 13, color: 'var(--muted)', lineHeight: 1.55 }}>
                {annotations.length > 0
                  ? `当前本章已标注 ${annotations.length} 词。增补模式会原样保留现有词卡，仅在剩余正文里继续挑选不重复的新考研词。`
                  : '本章尚未标注，可直接选择想融入的词数进行识别。'}
              </p>

              <div className="sheet-section-label">选择本次新增词数</div>
              <div className="add-preset-row">
                {ADD_PRESETS.map((n) => (
                  <button
                    key={n}
                    type="button"
                    className={`swatch-btn ${addWordsCount === n ? 'active' : ''}`}
                    onClick={() => setAddWordsCount(n)}
                  >
                    +{n} 词
                  </button>
                ))}
              </div>

              <div className="setting-row" style={{ borderBottom: 'none', paddingTop: 10, paddingBottom: 4 }}>
                <span style={{ fontSize: 13.5, color: 'var(--ink-secondary)' }}>精确微调</span>
                <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ height: 28, minWidth: 28, padding: '0 8px' }}
                    onClick={() => setAddWordsCount((c) => Math.max(3, c - 1))}
                  >
                    -
                  </button>
                  <span style={{ minWidth: 52, textAlign: 'center', fontWeight: 600, color: 'var(--accent)' }}>
                    +{addWordsCount} 词
                  </span>
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ height: 28, minWidth: 28, padding: '0 8px' }}
                    onClick={() => setAddWordsCount((c) => Math.min(40, c + 1))}
                  >
                    +
                  </button>
                </div>
              </div>
              <input
                type="range"
                min={3}
                max={40}
                step={1}
                value={addWordsCount}
                onChange={(e) => setAddWordsCount(Number(e.target.value))}
                style={{ width: '100%', accentColor: 'var(--accent)', marginBottom: 14 }}
              />

              <button
                type="button"
                className="thumb-btn enrich-primary-btn"
                style={{ width: '100%' }}
                onClick={() => handleAddMoreWords(addWordsCount)}
              >
                <Sparkles size={15} />
                {annotations.length > 0
                  ? `保留已有 ${annotations.length} 词 · 再新增 ${addWordsCount} 词`
                  : `开始标注（约 ${addWordsCount} 词）`}
              </button>

              {annotations.length > 0 && (
                <div className="enrich-secondary-box">
                  <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                    刚切换过难度档位，想整章换一批词？
                  </span>
                  <button type="button" className="audio-btn" onClick={() => handleManualAnnotate(true)}>
                    <RefreshCw size={12} /> 清空并全新重标（{settings.targetWordsPerChapter}词）
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Bottom Sheet Word Card */}
      <WordSheet
        annot={activeWord}
        status={activeWord ? masteryMap[activeWord.lemma]?.status || 'unseen' : 'unseen'}
        seenCount={activeWord ? masteryMap[activeWord.lemma]?.seenCount || 1 : 1}
        externalPlaying={autoPlayingAccent}
        onClose={handleCloseWordSheet}
        onSetStatus={(lemma, next) => onSetWordStatus(lemma, next, activeWord || undefined, chapter?.title, seq)}
      />

      {/* Slide-over 3-Tab Reader Drawer: TOC / Bookmarks / Full-Book Search */}
      {drawerOpen && (
        <div className="drawer-backdrop" onClick={() => setDrawerOpen(false)}>
          <div className="drawer-panel" onClick={(e) => e.stopPropagation()}>
            <div className="drawer-head">
              <div className="mode-seg">
                {(
                  [
                    ['toc', `目录(${book.chapterCount})`],
                    ['bookmarks', `书签(${bookmarks.length})`],
                    ['search', '搜全文'],
                  ] as [DrawerTab, string][]
                ).map(([tab, lbl]) => (
                  <button
                    key={tab}
                    type="button"
                    className={drawerTab === tab ? 'active' : ''}
                    onClick={() => setDrawerTab(tab)}
                  >
                    {lbl}
                  </button>
                ))}
              </div>
              <button type="button" className="icon-btn ghost" onClick={() => setDrawerOpen(false)}>
                <X size={18} />
              </button>
            </div>

            {drawerTab === 'toc' && (
              <>
                <div className="drawer-search" style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="field-input"
                      type="search"
                      placeholder="搜索章节号、标题或分组…"
                      value={tocFilter}
                      onChange={(e) => setTocFilter(e.target.value)}
                    />
                    <button
                      type="button"
                      className="icon-btn"
                      style={{ flexShrink: 0, color: 'var(--accent)' }}
                      onClick={() => {
                        setTocFilter('');
                        window.requestAnimationFrame(() => {
                          currentTocRowRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        });
                      }}
                    >
                      <Crosshair size={14} /> 定位
                    </button>
                  </div>
                  <button
                    type="button"
                    className={`icon-btn ${prefetchProgress ? 'primary' : ''}`}
                    style={{ width: '100%' }}
                    onClick={() => handlePrefetchBatch(10)}
                  >
                    <CloudDownload size={14} />
                    {prefetchProgress
                      ? `Wi-Fi 预标中 (${prefetchProgress.done}/${prefetchProgress.total}) · 点此停止`
                      : 'Wi-Fi 一键预标接下来 10 章（离线畅读）'}
                  </button>
                </div>
                <div className="toc-scroll">
                  {filteredToc.map((item, idx) => {
                    const prevGroup = idx > 0 ? filteredToc[idx - 1].group : undefined;
                    const showGroupHeader = Boolean(item.group && item.group !== prevGroup);
                    const isCurrent = item.seq === seq;
                    return (
                      <div key={item.seq}>
                        {showGroupHeader && <div className="toc-group-header">{item.group}</div>}
                        <button
                          ref={isCurrent ? currentTocRowRef : undefined}
                          type="button"
                          className={`toc-row ${isCurrent ? 'current' : ''} ${item.group ? 'indented' : ''}`}
                          onClick={() => {
                            goToChapter(item.seq);
                            setDrawerOpen(false);
                          }}
                        >
                          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                            {item.title}
                          </span>
                          {isCurrent && <span className="toc-dot" />}
                        </button>
                      </div>
                    );
                  })}
                </div>
              </>
            )}

            {drawerTab === 'bookmarks' && (
              <div className="toc-scroll">
                {bookmarks.length === 0 ? (
                  <p style={{ textAlign: 'center', color: 'var(--muted)', fontSize: 13, padding: '40px 16px' }}>
                    还没有书签。点击阅读页顶部书签图标即可一键收藏当前进度。
                  </p>
                ) : (
                  bookmarks.map((bm) => (
                    <div key={bm.id} className="bookmark-item">
                      <button
                        type="button"
                        className="bookmark-jump"
                        onClick={() => {
                          pendingScrollYRef.current = bm.scrollY;
                          if (bm.seq === seq) {
                            window.scrollTo({ top: bm.scrollY, behavior: 'smooth' });
                          } else {
                            goToChapter(bm.seq);
                          }
                          setDrawerOpen(false);
                        }}
                      >
                        <div className="bookmark-title">{bm.chapterTitle}</div>
                        <div className="bookmark-excerpt">{bm.excerpt}</div>
                        <div className="bookmark-time">
                          {new Date(bm.createdAt).toLocaleString('zh-CN', {
                            month: 'numeric',
                            day: 'numeric',
                            hour: '2-digit',
                            minute: '2-digit',
                          })}
                        </div>
                      </button>
                      <button
                        type="button"
                        className="icon-btn ghost"
                        style={{ color: 'var(--muted)' }}
                        aria-label="删除书签"
                        onClick={() => handleDeleteBookmark(bm.id)}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  ))
                )}
              </div>
            )}

            {drawerTab === 'search' && (
              <>
                <form className="drawer-search" onSubmit={handleRunFullSearch} style={{ display: 'flex', gap: 6 }}>
                  <input
                    className="field-input"
                    type="search"
                    placeholder="输入正文关键词全书检索…"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                  />
                  <button type="submit" className="icon-btn primary" style={{ flexShrink: 0 }} disabled={searching}>
                    <Search size={14} /> {searching ? '…' : '搜索'}
                  </button>
                </form>
                <div className="toc-scroll">
                  {searching ? (
                    <p style={{ textAlign: 'center', color: 'var(--muted)', fontSize: 13, padding: 30 }}>
                      正在检索全书章节…
                    </p>
                  ) : searchHits.length === 0 ? (
                    <p style={{ textAlign: 'center', color: 'var(--muted)', fontSize: 13, padding: '36px 16px' }}>
                      {searchQuery.trim() ? '未找到匹配段落' : '输入关键词后点击搜索，可直达对应章节与段落。'}
                    </p>
                  ) : (
                    searchHits.map((hit, idx) => (
                      <button
                        key={`${hit.seq}-${hit.pid}-${idx}`}
                        type="button"
                        className="search-hit-row"
                        onClick={() => {
                          pendingPidRef.current = hit.pid;
                          if (hit.seq === seq) {
                            setHighlightPid(hit.pid);
                            document
                              .querySelector(`[data-pid="${hit.pid}"]`)
                              ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                            window.setTimeout(() => setHighlightPid(null), 2600);
                          } else {
                            goToChapter(hit.seq);
                          }
                          setDrawerOpen(false);
                        }}
                      >
                        <div className="bookmark-title">
                          {hit.chapterTitle} · 第 {hit.pid} 段
                        </div>
                        <div className="bookmark-excerpt">{hit.snippet}</div>
                      </button>
                    ))
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
