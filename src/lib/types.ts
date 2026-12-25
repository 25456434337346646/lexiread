export type ThemeMode = 'paper' | 'white' | 'green' | 'dark';
export type FontFamilyMode = 'serif' | 'sans' | 'kai';
export type PageMarginMode = 'narrow' | 'normal' | 'wide';
export type InlineDisplayMode = 'replace' | 'paren' | 'chinese';
export type MasteryStatus = 'unseen' | 'learning' | 'starred' | 'mastered';
export type AccentType = 'uk' | 'us';
export type AutoPronounceMode = 'off' | 'uk' | 'us';
export type ApiProtocol = 'responses' | 'chat';
export type VocabTierFilter = 'all' | 'core' | 'advanced';
export type BookFormat = 'epub' | 'txt' | 'md' | 'docx' | 'html' | 'pdf' | 'paste' | 'bundle';

export interface BookCategory {
  id: string;
  name: string;
  order: number;
}

export interface Paragraph {
  pid: number;
  text: string;
}

export interface ExamExample {
  s: string;
  z?: string;
  p?: string;
}

export interface VocabAnnotation {
  seq: number;
  pid: number;
  start: number;
  end: number;
  cn_span: string;
  lemma: string;
  display_word: string;
  tier: 'foundation' | 'core' | 'advanced';
  tier_label: string;
  phonetic: string;
  dict_cn: string;
  context_meaning: string;
  memory_tip: string;
  quote: string;
  root_short?: string;
  etymology?: string;
  confusables?: [string, string][];
  exam_example?: ExamExample | null;
}

export interface ChapterRecord {
  id: string; // `${bookId}:${seq}`
  bookId: string;
  seq: number;
  title: string;
  charCount: number;
  paragraphs: Paragraph[];
}

export interface ChapterAnnotationRecord {
  id: string; // `${bookId}:${seq}`
  bookId: string;
  seq: number;
  annotations: VocabAnnotation[];
  updatedAt: number;
  source: 'local-cache' | 'llm' | 'preloaded';
}

export interface TocItem {
  seq: number;
  title: string;
  charCount?: number;
  group?: string;
}

export interface BookRecord {
  id: string;
  title: string;
  author: string;
  coverDataUrl?: string;
  format?: BookFormat;
  categoryId?: string;
  chapterCount: number;
  toc: TocItem[];
  source: 'epub' | 'local-novel';
  currentSeq: number;
  scrollY: number;
  addedAt: number;
  lastReadAt: number;
}

export interface BookmarkRecord {
  id: string;
  bookId: string;
  seq: number;
  chapterTitle: string;
  scrollY: number;
  excerpt: string;
  createdAt: number;
}

export interface ReadingStats {
  totalMinutes: number;
  todayDate: string;
  todayMinutes: number;
  streakDays: number;
  lastReadDate: string;
}

export interface WordMasteryRecord {
  lemma: string;
  status: MasteryStatus;
  seenCount: number;
  tapCount: number;
  lastSeenAt: number;
  lastSeenSeq?: number; // chapter index where last exposed (for 2/5/12 SRS)
  lastQuote?: string;
  lastBookTitle?: string;
  lastChapterTitle?: string;
  lastContextMeaning?: string;
}

export interface ReaderSettings {
  theme: ThemeMode;
  fontSize: number; // 15..24
  lineHeight: number; // 1.65..2.15
  fontFamily: FontFamilyMode;
  pageMargin: PageMarginMode;
  tapToScroll: boolean;
  displayMode: InlineDisplayMode;
  vocabTier: VocabTierFilter;
  showMasteredMuted: boolean;
  autoAnnotate: boolean;
  lookaheadCount: number; // 1..4
  targetWordsPerChapter: number; // 6..50
  autoPronounce: AutoPronounceMode;
  apiProtocol: ApiProtocol;
  apiBaseUrl: string;
  apiKey: string;
  apiModel: string;
  mineruApiKey: string;
}

const env = (import.meta as unknown as { env?: Record<string, string> }).env || {};

export const DEFAULT_SETTINGS: ReaderSettings = {
  theme: 'paper',
  fontSize: 18,
  lineHeight: 1.88,
  fontFamily: 'serif',
  pageMargin: 'normal',
  tapToScroll: true,
  displayMode: 'replace',
  vocabTier: 'all',
  showMasteredMuted: false,
  autoAnnotate: true,
  lookaheadCount: 2,
  targetWordsPerChapter: 14,
  autoPronounce: 'off',
  apiProtocol: (env.VITE_DEFAULT_API_PROTOCOL === 'responses' ? 'responses' : 'chat') as ApiProtocol,
  apiBaseUrl: env.VITE_DEFAULT_API_BASE_URL || 'https://api.openai.com/v1',
  apiKey: env.VITE_DEFAULT_API_KEY || '',
  apiModel: env.VITE_DEFAULT_API_MODEL || 'gpt-4o-mini',
  mineruApiKey: env.VITE_DEFAULT_MINERU_KEY || '',
};
