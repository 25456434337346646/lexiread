import { useEffect, useMemo, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  BookMarked,
  BookOpen,
  ClipboardPaste,
  Clock,
  Download,
  FileJson,
  Flame,
  Plus,
  Settings,
  Trash2,
} from 'lucide-react';
import type { BookRecord, ReadingStats, WordMasteryRecord } from '../lib/types';

interface LocalNovelStatus {
  title: string;
  author: string;
  chapterCount: number;
  firstChapter: number;
  lastChapter: number;
  cachedCount: number;
}

interface Props {
  books: BookRecord[];
  masteryMap: Record<string, WordMasteryRecord>;
  stats: ReadingStats;
  importingMsg: string;
  onSelectDocumentFile: (file: File) => void;
  onOpenPasteImport: () => void;
  onImportBundle: (file: File) => void;
  onSyncLocalNovel: () => void;
  onOpenBook: (book: BookRecord) => void;
  onDeleteBook: (bookId: string) => void;
  onOpenVocab: () => void;
  onOpenSettings: () => void;
}

const FORMAT_LABELS: Record<string, string> = {
  epub: 'EPUB',
  txt: 'TXT',
  md: 'MD',
  docx: 'DOCX',
  html: 'HTML',
  pdf: 'PDF',
  paste: '剪藏',
  bundle: '书包',
};

export function ShelfView({
  books,
  masteryMap,
  stats,
  importingMsg,
  onSelectDocumentFile,
  onOpenPasteImport,
  onImportBundle,
  onSyncLocalNovel,
  onOpenBook,
  onDeleteBook,
  onOpenVocab,
  onOpenSettings,
}: Props) {
  const fileRef = useRef<HTMLInputElement>(null);
  const bundleRef = useRef<HTMLInputElement>(null);
  const [localStatus, setLocalStatus] = useState<LocalNovelStatus | null>(null);
  const [sortBy, setSortBy] = useState<'recent' | 'title'>('recent');
  const isNative = Capacitor.isNativePlatform();

  useEffect(() => {
    if (isNative) return;
    fetch('/api/local-novel/meta')
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => {
        if (d?.chapterCount) setLocalStatus(d);
      })
      .catch(() => {});
  }, [isNative]);

  const masteredCount = Object.values(masteryMap).filter((m) => m.status === 'mastered').length;
  const starredCount = Object.values(masteryMap).filter((m) => m.status === 'starred').length;

  const sortedBooks = useMemo(() => {
    const copy = [...books];
    if (sortBy === 'title') {
      return copy.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
    }
    return copy.sort((a, b) => b.lastReadAt - a.lastReadAt);
  }, [books, sortBy]);

  return (
    <div className="app-shell">
      <header className="topbar">
        <h1 className="topbar-title">词阅 · LexiRead</h1>
        <div style={{ display: 'flex', gap: 6 }}>
          <button type="button" className="icon-btn" onClick={onOpenVocab}>
            <BookMarked size={15} />
            <span>词本 {starredCount > 0 ? `(${starredCount})` : ''}</span>
          </button>
          <button type="button" className="icon-btn" onClick={onOpenSettings} aria-label="设置">
            <Settings size={16} />
          </button>
        </div>
      </header>

      <main className="shelf-main">
        {/* Compact Reading Habit Strip */}
        <div className="stats-strip">
          <div className="stats-pill">
            <Clock size={13} style={{ color: 'var(--accent)' }} />
            <span>今日 {stats.todayMinutes} 分钟</span>
          </div>
          <div className="stats-pill">
            <Flame size={13} style={{ color: 'var(--srs)' }} />
            <span>连续 {stats.streakDays} 天</span>
          </div>
          <div className="stats-pill">
            <span>已掌握 {masteredCount} 词</span>
          </div>
        </div>

        <section className="shelf-hero">
          <p className="shelf-hero-label">多格式沉浸背词阅读器</p>
          <p className="shelf-hero-desc">
            支持 <strong>EPUB / TXT / Markdown / DOCX / HTML / PDF</strong>（含扫描版 MinerU 云端解析）及粘贴文本。自动融入全量考研大纲词，支持中英替换、双语与纯中文自由切换，点词英/美双口音点播。
          </p>
          <div className="shelf-actions">
            <button
              type="button"
              className="action-pill accent"
              disabled={Boolean(importingMsg)}
              onClick={() => fileRef.current?.click()}
            >
              <Plus size={15} /> 导入书籍 / 文档
            </button>
            <button
              type="button"
              className="action-pill"
              disabled={Boolean(importingMsg)}
              onClick={onOpenPasteImport}
            >
              <ClipboardPaste size={15} /> 粘贴文本
            </button>
            <button
              type="button"
              className="action-pill"
              disabled={Boolean(importingMsg)}
              onClick={() => bundleRef.current?.click()}
            >
              <FileJson size={15} /> 预标书包 (.json)
            </button>
            {localStatus && (
              <button
                type="button"
                className="action-pill"
                disabled={Boolean(importingMsg)}
                onClick={onSyncLocalNovel}
              >
                <Download size={15} /> 载入《{localStatus.title}》({localStatus.cachedCount}/{localStatus.chapterCount}章)
              </button>
            )}
          </div>
          {importingMsg && (
            <p style={{ fontSize: 12.5, color: 'var(--accent)', margin: '10px 0 0' }}>{importingMsg}</p>
          )}
          <input
            ref={fileRef}
            type="file"
            accept=".epub,.txt,.md,.markdown,.docx,.html,.htm,.pdf,application/epub+zip,text/plain,text/markdown,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onSelectDocumentFile(f);
              e.target.value = '';
            }}
          />
          <input
            ref={bundleRef}
            type="file"
            accept=".json,application/json"
            style={{ display: 'none' }}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) onImportBundle(f);
              e.target.value = '';
            }}
          />
        </section>

        <div className="section-kicker">
          <span>书架 · {books.length} 本</span>
          {books.length > 1 && (
            <div className="mode-seg" style={{ height: 24 }}>
              <button
                type="button"
                style={{ padding: '2px 8px', fontSize: 11 }}
                className={sortBy === 'recent' ? 'active' : ''}
                onClick={() => setSortBy('recent')}
              >
                最近
              </button>
              <button
                type="button"
                style={{ padding: '2px 8px', fontSize: 11 }}
                className={sortBy === 'title' ? 'active' : ''}
                onClick={() => setSortBy('title')}
              >
                书名
              </button>
            </div>
          )}
        </div>

        {books.length === 0 ? (
          <div className="shelf-hero" style={{ textAlign: 'center', padding: '38px 18px' }}>
            <BookOpen size={28} style={{ color: 'var(--muted)', marginBottom: 8 }} />
            <p className="shelf-hero-desc" style={{ margin: 0 }}>
              书架还是空的。点击上方「导入书籍 / 文档」支持 EPUB、TXT、Markdown、DOCX、PDF，或直接「粘贴文本」即可开读。
            </p>
          </div>
        ) : (
          <div className="book-list">
            {sortedBooks.map((book) => {
              const pct = Math.min(100, Math.round((book.currentSeq / Math.max(book.chapterCount, 1)) * 100));
              const curTitle = book.toc[book.currentSeq - 1]?.title || `第 ${book.currentSeq} 章`;
              const fmtBadge = FORMAT_LABELS[book.format || 'epub'] || 'EPUB';
              return (
                <div key={book.id} className="book-card" onClick={() => onOpenBook(book)}>
                  <div className="book-cover-mini">
                    {book.coverDataUrl ? (
                      <img src={book.coverDataUrl} alt={book.title} />
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
                        <span style={{ fontSize: 10, letterSpacing: '0.06em', color: 'var(--accent)', fontFamily: 'sans-serif' }}>
                          {fmtBadge}
                        </span>
                        <span>{book.title.slice(0, 6)}</span>
                      </div>
                    )}
                  </div>
                  <div className="book-info">
                    <div>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 6 }}>
                        <h2 className="book-title">{book.title}</h2>
                        <button
                          type="button"
                          className="icon-btn ghost"
                          style={{ height: 24, minWidth: 24, padding: 0, color: 'var(--muted)' }}
                          aria-label="删除书籍"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (window.confirm(`确定从书架移除《${book.title}》吗？`)) {
                              onDeleteBook(book.id);
                            }
                          }}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                      <p className="book-author">
                        <span className="format-badge">{fmtBadge}</span> {book.author} · 共 {book.chapterCount} 章
                        {book.source === 'local-novel' ? ' · 本地实时缓存' : ''}
                      </p>
                    </div>
                    <div>
                      <div className="book-progress-row">
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: '75%' }}>
                          {curTitle}
                        </span>
                        <span>{pct}%</span>
                      </div>
                      <div className="progress-track">
                        <div className="progress-fill" style={{ width: `${pct}%` }} />
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
}
