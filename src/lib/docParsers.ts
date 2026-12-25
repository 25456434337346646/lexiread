import JSZip from 'jszip';
import type { BookFormat, BookRecord, ChapterRecord, Paragraph, TocItem } from './types';

export type TxtSplitMode = 'auto' | 'regex' | 'slice';

export interface TxtSplitOptions {
  mode: TxtSplitMode;
  customRegex?: string;
  chunkChars?: number; // target chars per section when slicing (default 2500)
}

export interface RegexPreset {
  id: string;
  label: string;
  pattern: string;
  example: string;
}

export const TXT_REGEX_PRESETS: RegexPreset[] = [
  {
    id: 'cn_novel',
    label: '中文章回（第X章/回/节/篇）',
    pattern:
      '^\\s*(?:第[零一二三四五六七八九十百千万〇两0-9]{1,8}[章节回集篇部节][^\\n]{0,42}|(?:序章|序言|楔子|前言|引子|尾声|终章|后记|番外)[^\\n]{0,30})$',
    example: '第1章 初遇 / 第三回 风起',
  },
  {
    id: 'numbered',
    label: '数字 / 汉字序号（1. / 一、）',
    pattern:
      '^\\s*(?:\\d{1,4}[\\.、．]\\s*\\S[^\\n]{0,45}|[一二三四五六七八九十百]{1,5}[、．.]\\s*\\S[^\\n]{0,45})$',
    example: '1. 青年难题 / 一、序论',
  },
  {
    id: 'en_chapter',
    label: '英文 Chapter / Part',
    pattern: '^\\s*(?:Chapter|Part|Section)\\s+[0-9IVXLC]+(?:[:.\\-\\s][^\\n]{0,50})?$',
    example: 'Chapter 1: Dawn',
  },
  {
    id: 'brackets',
    label: '括号标题（【标题】）',
    pattern: '^\\s*(?:【[^】]{1,40}】|\\[[^\\]]{1,40}\\])$',
    example: '【第一章 起源】',
  },
];

const AUTO_VOLUME_RE =
  /^\s*(?:第[零一二三四五六七八九十百千万〇两0-9]{1,6}[卷部辑册篇]|(?:上册|下册|中册|卷[一二三四五六七八九十0-9]+))(?:\s*[^\n]{0,30})?$/;

const AUTO_CHAPTER_RE =
  /^\s*(?:第[零一二三四五六七八九十百千万〇两0-9]{1,8}[章节回集篇部节](?:[\s:：、.\-—·][^\n]{0,42}|[^\n]{0,32})|(?:序章|序言|楔子|前言|引子|尾声|终章|后记|番外|正文)(?:[\s:：\-—][^\n]{0,30})?|(?:Chapter|Section|Part)\s+[0-9IVXLC]+(?:[:.\-\s][^\n]{0,50})?)$/i;

const AUTO_NUMBERED_RE =
  /^\s*(?:\d{1,4}[.、．]\s*[^\d\s][^\n]{1,42}|[一二三四五六七八九十百]{1,4}[、．.]\s*\S[^\n]{1,42})$/;

/** Decode raw bytes with UTF-8/UTF-16 BOM detection and seamless GB18030 fallback for Chinese TXTs */
export function decodeTextBytes(buffer: ArrayBuffer): { text: string; encoding: string } {
  const bytes = new Uint8Array(buffer);
  if (bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) {
    return { text: new TextDecoder('utf-8').decode(bytes.subarray(3)), encoding: 'UTF-8 (BOM)' };
  }
  if (bytes.length >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return { text: new TextDecoder('utf-16le').decode(bytes.subarray(2)), encoding: 'UTF-16LE' };
  }
  if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    return { text: new TextDecoder('utf-16be').decode(bytes.subarray(2)), encoding: 'UTF-16BE' };
  }
  try {
    const strictUtf8 = new TextDecoder('utf-8', { fatal: true });
    return { text: strictUtf8.decode(bytes), encoding: 'UTF-8' };
  } catch {
    try {
      return { text: new TextDecoder('gb18030').decode(bytes), encoding: 'GB18030 / GBK' };
    } catch {
      return { text: new TextDecoder('utf-8').decode(bytes), encoding: 'UTF-8' };
    }
  }
}

function normalizeNewlines(raw: string): string {
  return raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

function linesToParagraphs(lines: string[]): Paragraph[] {
  const paragraphs: Paragraph[] = [];
  let pid = 0;
  for (const raw of lines) {
    const t = raw.replace(/\u3000/g, ' ').replace(/\s+/g, ' ').trim();
    if (!t) continue;
    pid += 1;
    paragraphs.push({ pid, text: t });
  }
  return paragraphs;
}

interface DraftChapter {
  title: string;
  group?: string;
  paragraphs: Paragraph[];
}

/** Smart paragraph-boundary slicer for texts without explicit headings or oversized chapters */
function sliceParagraphsIntoSections(
  paragraphs: Paragraph[],
  chunkChars: number,
  baseTitle?: string,
  group?: string
): DraftChapter[] {
  const target = Math.max(600, Math.min(12000, chunkChars || 2500));
  const out: DraftChapter[] = [];
  let cur: Paragraph[] = [];
  let curChars = 0;
  let partIdx = 0;

  const flush = () => {
    if (cur.length === 0) return;
    partIdx += 1;
    const renumbered = cur.map((p, idx) => ({ pid: idx + 1, text: p.text }));
    const preview = renumbered[0]?.text.slice(0, 14).replace(/[，。！？、；：""''（）\s]+$/g, '') || '';
    const title = baseTitle
      ? `${baseTitle}（${partIdx}）`
      : `第 ${partIdx} 节${preview ? ` · ${preview}` : ''}`;
    out.push({ title, group, paragraphs: renumbered });
    cur = [];
    curChars = 0;
  };

  for (const p of paragraphs) {
    if (cur.length > 0 && curChars + p.text.length > target && curChars >= target * 0.55) {
      flush();
    }
    cur.push(p);
    curChars += p.text.length;
  }
  flush();
  return out;
}

export interface TextSplitResult {
  chapters: DraftChapter[];
  usedFallbackSlice: boolean;
  regexError?: string;
}

export function splitPlainTextToDraftChapters(
  rawText: string,
  options: TxtSplitOptions
): TextSplitResult {
  const lines = normalizeNewlines(rawText).split('\n');
  const chunkChars = options.chunkChars || 2500;

  if (options.mode === 'slice') {
    const allParas = linesToParagraphs(lines);
    return {
      chapters: sliceParagraphsIntoSections(allParas, chunkChars),
      usedFallbackSlice: true,
    };
  }

  let headingRe: RegExp;
  let detectVolume = false;

  if (options.mode === 'regex') {
    const pattern = (options.customRegex || '').trim();
    if (!pattern) {
      return { chapters: [], usedFallbackSlice: false, regexError: '请输入正则表达式' };
    }
    try {
      headingRe = new RegExp(pattern, 'i');
    } catch (err) {
      return {
        chapters: [],
        usedFallbackSlice: false,
        regexError: `正则语法错误：${err instanceof Error ? err.message : String(err)}`,
      };
    }
  } else {
    headingRe = AUTO_CHAPTER_RE;
    detectVolume = true;
  }

  const runHeadingSplit = (re: RegExp, withVolume: boolean): DraftChapter[] => {
    const rawSections: { title: string; group?: string; lines: string[]; isVolumeCandidate: boolean }[] = [];
    let currentGroup: string | undefined;
    let active: { title: string; group?: string; lines: string[]; isVolumeCandidate: boolean } | null = null;
    const preamble: string[] = [];

    for (const line of lines) {
      const trimmed = line.replace(/\u3000/g, ' ').trim();
      const isShortEnough = trimmed.length > 0 && trimmed.length <= 72;

      if (withVolume && isShortEnough && AUTO_VOLUME_RE.test(trimmed) && !/[章节回]/.test(trimmed)) {
        // Defer confirming volume until we see whether prose follows
        if (active) rawSections.push(active);
        active = { title: trimmed, group: undefined, lines: [], isVolumeCandidate: true };
        currentGroup = trimmed;
        continue;
      }

      if (isShortEnough && re.test(trimmed)) {
        if (active) {
          // If previous active was a volume header with almost no prose, promote it purely to group label
          const bodyLen = active.lines.join('').trim().length;
          if (active.isVolumeCandidate && bodyLen < 40) {
            currentGroup = active.title;
          } else {
            rawSections.push(active);
          }
        }
        active = { title: trimmed, group: currentGroup, lines: [], isVolumeCandidate: false };
        continue;
      }

      if (active) active.lines.push(line);
      else preamble.push(line);
    }

    if (active) rawSections.push(active);

    const drafts: DraftChapter[] = [];
    const preParas = linesToParagraphs(preamble);
    const preChars = preParas.reduce((a, p) => a + p.text.length, 0);
    if (preChars >= 40) {
      drafts.push({ title: '前言 / 序', paragraphs: preParas });
    }

    for (const sec of rawSections) {
      const paras = linesToParagraphs(sec.lines);
      const chars = paras.reduce((a, p) => a + p.text.length, 0);
      if (chars < 10) continue;
      drafts.push({ title: sec.title, group: sec.group, paragraphs: paras });
    }
    return drafts;
  };

  let drafts = runHeadingSplit(headingRe, detectVolume);

  // In auto mode, if primary regex found < 2 chapters, try numbered headings (1. / 一、)
  if (options.mode === 'auto' && drafts.length < 2) {
    const numbered = runHeadingSplit(AUTO_NUMBERED_RE, false);
    if (numbered.length >= 2) {
      drafts = numbered;
    }
  }

  // Fallback to smart slicing if no chapter boundaries were detected (only in auto mode)
  if (drafts.length === 0 || (options.mode === 'auto' && drafts.length === 1 && drafts[0].paragraphs.reduce((a, p) => a + p.text.length, 0) > chunkChars * 2)) {
    const allParas = linesToParagraphs(lines);
    if (allParas.length === 0) return { chapters: [], usedFallbackSlice: false };
    return {
      chapters: sliceParagraphsIntoSections(allParas, chunkChars),
      usedFallbackSlice: true,
    };
  }

  return { chapters: drafts, usedFallbackSlice: false };
}

export function buildBookFromDrafts(
  title: string,
  author: string,
  format: BookFormat,
  drafts: DraftChapter[]
): { book: BookRecord; chapters: ChapterRecord[] } {
  const bookId = `${format}_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const chapters: ChapterRecord[] = [];
  const toc: TocItem[] = [];
  let seq = 0;

  for (const d of drafts) {
    const charCount = d.paragraphs.reduce((acc, p) => acc + p.text.length, 0);
    if (charCount < 10) continue;
    seq += 1;
    chapters.push({
      id: `${bookId}:${seq}`,
      bookId,
      seq,
      title: d.title || `第 ${seq} 章`,
      charCount,
      paragraphs: d.paragraphs.map((p, idx) => ({ pid: idx + 1, text: p.text })),
    });
    toc.push({
      seq,
      title: d.title || `第 ${seq} 章`,
      charCount,
      ...(d.group ? { group: d.group } : {}),
    });
  }

  if (chapters.length === 0) {
    throw new Error('未能从文档中提取到有效正文内容');
  }

  const now = Date.now();
  const book: BookRecord = {
    id: bookId,
    title: title.trim() || '未命名文档',
    author: author.trim() || '本地导入',
    format,
    chapterCount: chapters.length,
    toc,
    source: 'epub',
    currentSeq: 1,
    scrollY: 0,
    addedAt: now,
    lastReadAt: now,
  };
  return { book, chapters };
}

/** Clean Markdown inline formatting into readable prose while keeping exact words intact */
function stripMarkdownInline(line: string): string {
  return line
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '') // remove images
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1') // unwrap links
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/~~(.*?)~~/g, '$1')
    .replace(/^\s*>\s?/, '')
    .replace(/^\s*[-*+]\s+/, '· ')
    .replace(/<[^>]+>/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseMarkdownTextToBook(
  rawMd: string,
  title: string,
  author = 'Markdown 导入',
  format: BookFormat = 'md',
  chunkChars = 2500
): { book: BookRecord; chapters: ChapterRecord[] } {
  const lines = normalizeNewlines(rawMd).split('\n');
  const sections: { level: number; title: string; paras: string[] }[] = [];
  let inCodeFence = false;
  let current: { level: number; title: string; paras: string[] } = {
    level: 0,
    title: title || '正文',
    paras: [],
  };
  let bufPara: string[] = [];

  const flushPara = () => {
    if (bufPara.length === 0) return;
    const joined = stripMarkdownInline(bufPara.join(' '));
    if (joined) current.paras.push(joined);
    bufPara = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (/^```/.test(trimmed)) {
      flushPara();
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) continue;

    // Skip markdown table divider lines & horizontal rules
    if (/^[-*_]{3,}$/.test(trimmed) || /^\|?[\s:-]+\|[\s|:-]+$/.test(trimmed)) {
      flushPara();
      continue;
    }

    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(trimmed);
    if (headingMatch) {
      flushPara();
      if (current.paras.length > 0 || current.level > 0) {
        sections.push(current);
      }
      const hTitle = stripMarkdownInline(headingMatch[2]).replace(/\s*#+\s*$/, '').trim();
      current = { level: headingMatch[1].length, title: hTitle || '小节', paras: [] };
      continue;
    }

    if (!trimmed) {
      flushPara();
      continue;
    }

    // Markdown table row -> readable sentence
    if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
      flushPara();
      const cells = trimmed
        .slice(1, -1)
        .split('|')
        .map((c) => stripMarkdownInline(c))
        .filter(Boolean);
      if (cells.length > 0) current.paras.push(cells.join(' · '));
      continue;
    }

    // List item starts its own paragraph
    if (/^\s*([-*+]|\d+\.)\s+/.test(rawLine)) {
      flushPara();
      const cleaned = stripMarkdownInline(rawLine);
      if (cleaned) current.paras.push(cleaned);
      continue;
    }

    bufPara.push(trimmed);
  }
  flushPara();
  if (current.paras.length > 0 || sections.length === 0) {
    sections.push(current);
  }

  // Convert heading hierarchy to grouped DraftChapters
  const drafts: DraftChapter[] = [];
  const hasH2OrDeeper = sections.some((s) => s.level >= 2);
  let activeGroup: string | undefined;

  for (const sec of sections) {
    const paras: Paragraph[] = sec.paras.map((t, idx) => ({ pid: idx + 1, text: t }));
    const chars = paras.reduce((a, p) => a + p.text.length, 0);

    if (sec.level === 1 && hasH2OrDeeper && chars < 120) {
      activeGroup = sec.title;
      if (chars >= 20) {
        drafts.push({ title: sec.title, group: undefined, paragraphs: paras });
      }
      continue;
    }
    if (sec.level === 1) {
      activeGroup = undefined;
    }
    if (chars < 15) continue;

    // If a single markdown section is very long (e.g. MinerU output without subheadings), slice cleanly
    if (chars > chunkChars * 2.5 && sections.length <= 3) {
      drafts.push(...sliceParagraphsIntoSections(paras, chunkChars, sec.title, activeGroup));
    } else {
      drafts.push({ title: sec.title, group: activeGroup, paragraphs: paras });
    }
  }

  if (drafts.length === 0) {
    const fallback = splitPlainTextToDraftChapters(rawMd, { mode: 'auto', chunkChars });
    return buildBookFromDrafts(title, author, format, fallback.chapters);
  }

  return buildBookFromDrafts(title, author, format, drafts);
}

/** Parse Microsoft Word (.docx) natively via JSZip + XML DOMParser (zero extra deps) */
export async function parseDocxFile(
  file: File,
  onProgress?: (msg: string) => void
): Promise<{ book: BookRecord; chapters: ChapterRecord[] }> {
  onProgress?.('正在解压 DOCX 文档…');
  const zip = await JSZip.loadAsync(file);
  const docEntry = zip.file('word/document.xml');
  if (!docEntry) throw new Error('无效的 DOCX 文件：缺少 word/document.xml');

  const parser = new DOMParser();

  // Map custom/localized style IDs (e.g. "1", "Heading1", "标题 1") -> heading level 1..3
  const headingStyleLevel = new Map<string, number>();
  const stylesEntry = zip.file('word/styles.xml');
  if (stylesEntry) {
    const stylesDoc = parser.parseFromString(await stylesEntry.async('text'), 'application/xml');
    stylesDoc.querySelectorAll('style').forEach((st) => {
      const styleId = st.getAttribute('w:styleId') || st.getAttribute('styleId') || '';
      const nameEl = st.querySelector('name');
      const nameVal = (nameEl?.getAttribute('w:val') || nameEl?.getAttribute('val') || '').toLowerCase();
      const combined = `${styleId.toLowerCase()} ${nameVal}`;
      const m = /(?:heading|标题|title)\s*([1-3])/.exec(combined);
      if (m && styleId) {
        headingStyleLevel.set(styleId, Number(m[1]));
      } else if (/^[1-3]$/.test(styleId)) {
        headingStyleLevel.set(styleId, Number(styleId));
      }
    });
  }

  onProgress?.('正在提取 Word 章节与段落…');
  const xmlText = await docEntry.async('text');
  const doc = parser.parseFromString(xmlText, 'application/xml');
  if (doc.querySelector('parsererror')) {
    throw new Error('DOCX XML 解析失败');
  }

  const pNodes = Array.from(doc.getElementsByTagNameNS('*', 'p'));
  const sections: { level: number; title: string; paras: string[] }[] = [];
  let active: { level: number; title: string; paras: string[] } = {
    level: 0,
    title: file.name.replace(/\.docx$/i, ''),
    paras: [],
  };
  let foundAnyHeading = false;

  for (const pNode of pNodes) {
    const tNodes = Array.from(pNode.getElementsByTagNameNS('*', 't'));
    const text = tNodes
      .map((t) => t.textContent || '')
      .join('')
      .replace(/\u3000/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!text) continue;

    // Detect Word heading style
    const pStyleEl = pNode.getElementsByTagNameNS('*', 'pStyle')[0];
    const styleId = pStyleEl?.getAttribute('w:val') || pStyleEl?.getAttribute('val') || '';
    const outlineEl = pNode.getElementsByTagNameNS('*', 'outlineLvl')[0];
    const outlineVal = outlineEl?.getAttribute('w:val') || outlineEl?.getAttribute('val');

    let level = headingStyleLevel.get(styleId) || 0;
    if (!level && /^heading\s*([1-3])/i.test(styleId)) {
      level = Number(/^heading\s*([1-3])/i.exec(styleId)![1]);
    }
    if (!level && outlineVal !== undefined && outlineVal !== null && /^[0-2]$/.test(outlineVal)) {
      level = Number(outlineVal) + 1;
    }

    if (level > 0 && text.length <= 72) {
      foundAnyHeading = true;
      if (active.paras.length > 0 || active.level > 0) {
        sections.push(active);
      }
      active = { level, title: text, paras: [] };
    } else {
      active.paras.push(text);
    }
  }
  if (active.paras.length > 0) sections.push(active);

  const baseTitle = file.name.replace(/\.docx$/i, '');

  if (foundAnyHeading && sections.length >= 2) {
    const hasSubHeadings = sections.some((s) => s.level >= 2);
    const drafts: DraftChapter[] = [];
    let currentGroup: string | undefined;

    for (const sec of sections) {
      const paras = sec.paras.map((t, i) => ({ pid: i + 1, text: t }));
      const chars = paras.reduce((a, p) => a + p.text.length, 0);
      if (sec.level === 1 && hasSubHeadings && chars < 120) {
        currentGroup = sec.title;
        if (chars >= 20) drafts.push({ title: sec.title, paragraphs: paras });
        continue;
      }
      if (sec.level === 1) currentGroup = undefined;
      if (chars < 15) continue;
      drafts.push({ title: sec.title, group: currentGroup, paragraphs: paras });
    }
    if (drafts.length > 0) {
      return buildBookFromDrafts(baseTitle, 'Word 文档', 'docx', drafts);
    }
  }

  // Fallback: run smart Chinese/English chapter detection or chunk slicing on extracted paragraphs
  const plainAll = sections.flatMap((s) => (s.level > 0 ? [s.title, ...s.paras] : s.paras)).join('\n');
  const split = splitPlainTextToDraftChapters(plainAll, { mode: 'auto', chunkChars: 2500 });
  return buildBookFromDrafts(baseTitle, 'Word 文档', 'docx', split.chapters);
}

/** Parse standalone HTML / saved webpage articles */
export async function parseHtmlFile(
  file: File,
  onProgress?: (msg: string) => void
): Promise<{ book: BookRecord; chapters: ChapterRecord[] }> {
  onProgress?.('正在解析 HTML 网页文档…');
  const { text } = decodeTextBytes(await file.arrayBuffer());
  const parser = new DOMParser();
  const doc = parser.parseFromString(text, 'text/html');
  doc.querySelectorAll('script, style, nav, footer, aside, noscript, iframe').forEach((n) => n.remove());

  const pageTitle =
    (doc.querySelector('h1')?.textContent || doc.title || file.name.replace(/\.html?$/i, '')).trim();

  const blocks = Array.from(doc.body?.querySelectorAll('h1, h2, h3, p, li, blockquote') || []);
  const lines: string[] = [];
  for (const el of blocks) {
    const tag = el.tagName.toLowerCase();
    const t = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (!t) continue;
    if (tag === 'h1' || tag === 'h2' || tag === 'h3') {
      lines.push(`${'#'.repeat(Number(tag[1]))} ${t}`);
    } else {
      lines.push(t);
    }
  }

  if (lines.length === 0) {
    const fallback = (doc.body?.textContent || '').trim();
    const split = splitPlainTextToDraftChapters(fallback, { mode: 'auto', chunkChars: 2500 });
    return buildBookFromDrafts(pageTitle, 'HTML 文档', 'html', split.chapters);
  }

  return parseMarkdownTextToBook(lines.join('\n\n'), pageTitle, 'HTML 文档', 'html');
}
