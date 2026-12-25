import { useEffect, useMemo, useRef, useState } from 'react';
import { Capacitor } from '@capacitor/core';
import {
  ArrowDown,
  ArrowUp,
  BookMarked,
  BookOpen,
  Check,
  ClipboardPaste,
  Clock,
  Download,
  FileJson,
  Flame,
  Folder,
  FolderPlus,
  Pencil,
  Plus,
  Settings,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { useBackHandler } from '../lib/backHandler';
import type { BookCategory, BookRecord, ReadingStats, WordMasteryRecord } from '../lib/types';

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
  categories: BookCategory[];
  activeCategoryId: string;
  masteryMap: Record<string, WordMasteryRecord>;
  stats: ReadingStats;
  importingMsg: string;
  onSelectCategory: (id: string) => void;
  onSaveCategories: (next: BookCategory[]) => Promise<void>;
  onDeleteCategory: (categoryId: string) => Promise<void>;
  onMoveBookCategory: (bookId: string, categoryId: string | undefined) => Promise<void>;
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

const MAX_CAT_NAME_LEN = 16;

function makeCategoryId(): string {
  return `cat_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}

export function ShelfView({
  books,
  categories,
  activeCategoryId,
  masteryMap,
  stats,
  importingMsg,
  onSelectCategory,
  onSaveCategories,
  onDeleteCategory,
  onMoveBookCategory,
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

  // Category management sheet state
  const [manageOpen, setManageOpen] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [manageErr, setManageErr] = useState('');
  const [editingCatId, setEditingCatId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');

  // Single-book move category sheet state
  const [movingBook, setMovingBook] = useState<BookRecord | null>(null);
  const [quickCatName, setQuickCatName] = useState('');
  const [quickCatErr, setQuickCatErr] = useState('');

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

  const closeManageSheet = () => {
    setManageOpen(false);
    setNewCatName('');
    setManageErr('');
    setEditingCatId(null);
    setEditingName('');
  };

  const closeMoveSheet = () => {
    setMovingBook(null);
    setQuickCatName('');
    setQuickCatErr('');
  };

  useBackHandler(manageOpen, closeManageSheet);
  useBackHandler(Boolean(movingBook), closeMoveSheet);

  const categoryMap = useMemo(() => new Map(categories.map((c) => [c.id, c])), [categories]);

  const { countByCat, uncategorizedCount } = useMemo(() => {
    const counts: Record<string, number> = {};
    let uncat = 0;
    for (const b of books) {
      if (b.categoryId && categoryMap.has(b.categoryId)) {
        counts[b.categoryId] = (counts[b.categoryId] || 0) + 1;
      } else {
        uncat += 1;
      }
    }
    return { countByCat: counts, uncategorizedCount: uncat };
  }, [books, categoryMap]);

  const showUncategorizedTab = categories.length > 0 && uncategorizedCount > 0;

  // Keep activeCategoryId valid if categories or uncategorized books change
  useEffect(() => {
    if (activeCategoryId === 'all') return;
    if (activeCategoryId === 'uncategorized') {
      if (!showUncategorizedTab) onSelectCategory('all');
      return;
    }
    if (!categoryMap.has(activeCategoryId)) {
      onSelectCategory('all');
    }
  }, [activeCategoryId, categoryMap, onSelectCategory, showUncategorizedTab]);

  const masteredCount = Object.values(masteryMap).filter((m) => m.status === 'mastered').length;
  const starredCount = Object.values(masteryMap).filter((m) => m.status === 'starred').length;

  const filteredBooks = useMemo(() => {
    if (activeCategoryId === 'all') return books;
    if (activeCategoryId === 'uncategorized') {
      return books.filter((b) => !b.categoryId || !categoryMap.has(b.categoryId));
    }
    return books.filter((b) => b.categoryId === activeCategoryId);
  }, [activeCategoryId, books, categoryMap]);

  const sortedBooks = useMemo(() => {
    const copy = [...filteredBooks];
    if (sortBy === 'title') {
      return copy.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
    }
    return copy.sort((a, b) => b.lastReadAt - a.lastReadAt);
  }, [filteredBooks, sortBy]);

  const activeCategoryName =
    activeCategoryId === 'all'
      ? '全部'
      : activeCategoryId === 'uncategorized'
        ? '未分类'
        : categoryMap.get(activeCategoryId)?.name || '全部';

  const handleAddCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newCatName.trim();
    if (!name) {
      setManageErr('请输入分类名称');
      return;
    }
    if (categories.some((c) => c.name === name)) {
      setManageErr('已存在同名分类');
      return;
    }
    setManageErr('');
    const next: BookCategory[] = [...categories, { id: makeCategoryId(), name, order: categories.length }];
    await onSaveCategories(next);
    setNewCatName('');
  };

  const handleCommitRename = async (catId: string) => {
    const name = editingName.trim();
    if (!name) {
      setManageErr('分类名称不能为空');
      return;
    }
    if (categories.some((c) => c.id !== catId && c.name === name)) {
      setManageErr('已存在同名分类');
      return;
    }
    setManageErr('');
    const next = categories.map((c) => (c.id === catId ? { ...c, name } : c));
    await onSaveCategories(next);
    setEditingCatId(null);
    setEditingName('');
  };

  const handleReorderCategory = async (idx: number, delta: -1 | 1) => {
    const target = idx + delta;
    if (target < 0 || target >= categories.length) return;
    const next = [...categories];
    const [moved] = next.splice(idx, 1);
    next.splice(target, 0, moved);
    await onSaveCategories(next);
  };

  const handleConfirmDeleteCategory = async (cat: BookCategory) => {
    const cnt = countByCat[cat.id] || 0;
    const msg =
      cnt > 0
        ? `确定删除分类「${cat.name}」吗？\n该分类下的 ${cnt} 本书不会被删除，将自动移回「未分类」。`
        : `确定删除分类「${cat.name}」吗？`;
    if (!window.confirm(msg)) return;
    setManageErr('');
    if (editingCatId === cat.id) {
      setEditingCatId(null);
      setEditingName('');
    }
    await onDeleteCategory(cat.id);
  };

  const handleMoveToCategory = async (bookId: string, catId: string | undefined) => {
    await onMoveBookCategory(bookId, catId);
    closeMoveSheet();
  };

  const handleQuickCreateAndMove = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!movingBook) return;
    const name = quickCatName.trim();
    if (!name) {
      setQuickCatErr('请输入新分类名称');
      return;
    }
    const dup = categories.find((c) => c.name === name);
    if (dup) {
      await handleMoveToCategory(movingBook.id, dup.id);
      return;
    }
    setQuickCatErr('');
    const newCat: BookCategory = { id: makeCategoryId(), name, order: categories.length };
    await onSaveCategories([...categories, newCat]);
    await handleMoveToCategory(movingBook.id, newCat.id);
  };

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

        {/* Horizontal Category Bar */}
        <div className="category-bar" role="tablist" aria-label="书架分类">
          <button
            type="button"
            role="tab"
            aria-selected={activeCategoryId === 'all'}
            className={`category-pill ${activeCategoryId === 'all' ? 'active' : ''}`}
            onClick={() => onSelectCategory('all')}
          >
            <span>全部</span>
            <span className="category-pill-count">{books.length}</span>
          </button>

          {categories.map((cat) => (
            <button
              key={cat.id}
              type="button"
              role="tab"
              aria-selected={activeCategoryId === cat.id}
              className={`category-pill ${activeCategoryId === cat.id ? 'active' : ''}`}
              onClick={() => onSelectCategory(cat.id)}
            >
              <span>{cat.name}</span>
              <span className="category-pill-count">{countByCat[cat.id] || 0}</span>
            </button>
          ))}

          {showUncategorizedTab && (
            <button
              type="button"
              role="tab"
              aria-selected={activeCategoryId === 'uncategorized'}
              className={`category-pill ${activeCategoryId === 'uncategorized' ? 'active' : ''}`}
              onClick={() => onSelectCategory('uncategorized')}
            >
              <span>未分类</span>
              <span className="category-pill-count">{uncategorizedCount}</span>
            </button>
          )}

          <button
            type="button"
            className="category-pill manage"
            onClick={() => {
              setManageErr('');
              setManageOpen(true);
            }}
          >
            {categories.length > 0 ? <SlidersHorizontal size={12} /> : <FolderPlus size={12} />}
            <span>{categories.length > 0 ? '管理' : '新建分类'}</span>
          </button>
        </div>

        <div className="section-kicker">
          <span>
            {activeCategoryId === 'all' ? `书架 · ${books.length} 本` : `${activeCategoryName} · ${sortedBooks.length} 本`}
          </span>
          {sortedBooks.length > 1 && (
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
        ) : sortedBooks.length === 0 ? (
          <div className="shelf-hero" style={{ textAlign: 'center', padding: '32px 18px' }}>
            <Folder size={24} style={{ color: 'var(--muted)', marginBottom: 8 }} />
            <p className="shelf-hero-desc" style={{ margin: '0 0 12px' }}>
              「{activeCategoryName}」下还没有书籍。在此分类下导入的新书会自动归入这里，也可以点击书籍卡片上的分类标签移动进来。
            </p>
            <button type="button" className="icon-btn" onClick={() => onSelectCategory('all')}>
              查看全部书籍 ({books.length})
            </button>
          </div>
        ) : (
          <div className="book-list">
            {sortedBooks.map((book) => {
              const pct = Math.min(100, Math.round((book.currentSeq / Math.max(book.chapterCount, 1)) * 100));
              const curTitle = book.toc[book.currentSeq - 1]?.title || `第 ${book.currentSeq} 章`;
              const fmtBadge = FORMAT_LABELS[book.format || 'epub'] || 'EPUB';
              const bookCategory = book.categoryId ? categoryMap.get(book.categoryId) : undefined;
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
                      <div className="book-meta-row">
                        <p className="book-author">
                          <span className="format-badge">{fmtBadge}</span> {book.author} · 共 {book.chapterCount} 章
                          {book.source === 'local-novel' ? ' · 本地实时缓存' : ''}
                        </p>
                        <button
                          type="button"
                          className={`book-cat-btn ${bookCategory ? 'assigned' : ''}`}
                          aria-label={`设置《${book.title}》分类`}
                          onClick={(e) => {
                            e.stopPropagation();
                            setQuickCatName('');
                            setQuickCatErr('');
                            setMovingBook(book);
                          }}
                        >
                          <Folder size={11} />
                          <span>{bookCategory ? bookCategory.name : '未分类'}</span>
                        </button>
                      </div>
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

      {/* Move Book to Category Bottom Sheet */}
      {movingBook && (
        <div className="sheet-backdrop" onClick={closeMoveSheet}>
          <div
            className="sheet-panel"
            style={{ maxHeight: '78dvh' }}
            role="dialog"
            aria-modal="true"
            aria-label="选择书籍分类"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sheet-handle-bar">
              <div className="sheet-handle" />
            </div>
            <div className="sheet-fixed-head">
              <div style={{ minWidth: 0 }}>
                <h2 style={{ margin: 0, fontSize: 16, fontWeight: 500 }}>移动到分类</h2>
                <p
                  style={{
                    margin: '2px 0 0',
                    fontSize: 12,
                    color: 'var(--muted)',
                    overflow: 'hidden',
                    textOverflow: 'ellipsis',
                    whiteSpace: 'nowrap',
                  }}
                >
                  《{movingBook.title}》
                </p>
              </div>
              <button type="button" className="icon-btn ghost" onClick={closeMoveSheet} aria-label="关闭">
                <X size={18} />
              </button>
            </div>
            <div className="sheet-body" style={{ paddingTop: 4 }}>
              <div className="cat-option-list">
                <button
                  type="button"
                  className={`cat-option-row ${!movingBook.categoryId || !categoryMap.has(movingBook.categoryId) ? 'active' : ''}`}
                  onClick={() => handleMoveToCategory(movingBook.id, undefined)}
                >
                  <span>未分类</span>
                  <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                    <span className="cat-row-count">{uncategorizedCount} 本</span>
                    {(!movingBook.categoryId || !categoryMap.has(movingBook.categoryId)) && <Check size={15} />}
                  </span>
                </button>
                {categories.map((cat) => {
                  const isSelected = movingBook.categoryId === cat.id;
                  return (
                    <button
                      key={cat.id}
                      type="button"
                      className={`cat-option-row ${isSelected ? 'active' : ''}`}
                      onClick={() => handleMoveToCategory(movingBook.id, cat.id)}
                    >
                      <span>{cat.name}</span>
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
                        <span className="cat-row-count">{countByCat[cat.id] || 0} 本</span>
                        {isSelected && <Check size={15} />}
                      </span>
                    </button>
                  );
                })}
              </div>

              <form onSubmit={handleQuickCreateAndMove} style={{ display: 'flex', gap: 8, marginTop: 14 }}>
                <input
                  className="field-input"
                  maxLength={MAX_CAT_NAME_LEN}
                  placeholder="新建分类并直接移入…"
                  value={quickCatName}
                  onChange={(e) => {
                    setQuickCatName(e.target.value);
                    if (quickCatErr) setQuickCatErr('');
                  }}
                />
                <button type="submit" className="icon-btn primary" style={{ flexShrink: 0 }}>
                  <Plus size={14} /> 移入
                </button>
              </form>
              {quickCatErr && <p className="import-err">{quickCatErr}</p>}
            </div>
          </div>
        </div>
      )}

      {/* Category Management Bottom Sheet */}
      {manageOpen && (
        <div className="sheet-backdrop" onClick={closeManageSheet}>
          <div
            className="sheet-panel"
            style={{ maxHeight: '80dvh' }}
            role="dialog"
            aria-modal="true"
            aria-label="书架分类管理"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sheet-handle-bar">
              <div className="sheet-handle" />
            </div>
            <div className="sheet-fixed-head">
              <h2 style={{ margin: 0, fontSize: 16, fontWeight: 500 }}>分类管理</h2>
              <button type="button" className="icon-btn ghost" onClick={closeManageSheet} aria-label="关闭">
                <X size={18} />
              </button>
            </div>
            <div className="sheet-body" style={{ paddingTop: 6 }}>
              <form onSubmit={handleAddCategory} style={{ display: 'flex', gap: 8, marginBottom: 10 }}>
                <input
                  className="field-input"
                  maxLength={MAX_CAT_NAME_LEN}
                  placeholder="输入新分类名（如：小说、考研资料）"
                  value={newCatName}
                  onChange={(e) => {
                    setNewCatName(e.target.value);
                    if (manageErr) setManageErr('');
                  }}
                />
                <button type="submit" className="icon-btn primary" style={{ flexShrink: 0 }}>
                  <Plus size={14} /> 添加
                </button>
              </form>
              {manageErr && <p className="import-err" style={{ margin: '0 0 10px' }}>{manageErr}</p>}

              {categories.length === 0 ? (
                <p style={{ fontSize: 13, color: 'var(--muted)', textAlign: 'center', padding: '26px 8px', margin: 0 }}>
                  还没有自定义分类。在上方输入名称即可创建，删除分类不会删除其中的书籍。
                </p>
              ) : (
                <div className="cat-manage-list">
                  {categories.map((cat, idx) => {
                    const isEditing = editingCatId === cat.id;
                    return (
                      <div key={cat.id} className="cat-manage-row">
                        {isEditing ? (
                          <div style={{ display: 'flex', alignItems: 'center', gap: 6, flex: 1 }}>
                            <input
                              className="field-input"
                              style={{ padding: '5px 8px', fontSize: 13 }}
                              maxLength={MAX_CAT_NAME_LEN}
                              autoFocus
                              value={editingName}
                              onChange={(e) => setEditingName(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  handleCommitRename(cat.id);
                                } else if (e.key === 'Escape') {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setEditingCatId(null);
                                  setEditingName('');
                                  setManageErr('');
                                }
                              }}
                            />
                            <button
                              type="button"
                              className="icon-btn primary"
                              style={{ height: 30, minWidth: 30, padding: '0 8px' }}
                              aria-label="保存分类名称"
                              onClick={() => handleCommitRename(cat.id)}
                            >
                              <Check size={14} />
                            </button>
                            <button
                              type="button"
                              className="icon-btn ghost"
                              style={{ height: 30, minWidth: 30, padding: 0 }}
                              aria-label="取消重命名"
                              onClick={() => {
                                setEditingCatId(null);
                                setEditingName('');
                                setManageErr('');
                              }}
                            >
                              <X size={15} />
                            </button>
                          </div>
                        ) : (
                          <>
                            <div className="cat-manage-info">
                              <span className="cat-manage-name">{cat.name}</span>
                              <span className="cat-row-count">{countByCat[cat.id] || 0} 本</span>
                            </div>
                            <div className="cat-manage-actions">
                              <button
                                type="button"
                                className="icon-btn ghost"
                                style={{ height: 28, minWidth: 28, padding: 0 }}
                                disabled={idx === 0}
                                aria-label="上移"
                                onClick={() => handleReorderCategory(idx, -1)}
                              >
                                <ArrowUp size={14} />
                              </button>
                              <button
                                type="button"
                                className="icon-btn ghost"
                                style={{ height: 28, minWidth: 28, padding: 0 }}
                                disabled={idx === categories.length - 1}
                                aria-label="下移"
                                onClick={() => handleReorderCategory(idx, 1)}
                              >
                                <ArrowDown size={14} />
                              </button>
                              <button
                                type="button"
                                className="icon-btn ghost"
                                style={{ height: 28, minWidth: 28, padding: 0 }}
                                aria-label="重命名"
                                onClick={() => {
                                  setManageErr('');
                                  setEditingCatId(cat.id);
                                  setEditingName(cat.name);
                                }}
                              >
                                <Pencil size={13} />
                              </button>
                              <button
                                type="button"
                                className="icon-btn ghost"
                                style={{ height: 28, minWidth: 28, padding: 0, color: 'var(--muted)' }}
                                aria-label="删除分类"
                                onClick={() => handleConfirmDeleteCategory(cat)}
                              >
                                <Trash2 size={14} />
                              </button>
                            </div>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
