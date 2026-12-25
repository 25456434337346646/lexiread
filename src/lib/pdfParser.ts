import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { buildBookFromDrafts, splitPlainTextToDraftChapters, type TxtSplitOptions } from './docParsers';
import type { BookRecord, ChapterRecord, Paragraph } from './types';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

export interface PdfInspection {
  pageCount: number;
  avgCharsPerPage: number;
  isLikelyScanned: boolean;
  outlineCount: number;
  title: string;
  sampleSnippet: string;
}

interface PdfTextItem {
  str?: string;
  transform?: number[];
  hasEOL?: boolean;
}

/** Extract clean visual lines from one pdf.js page */
async function extractPageLines(page: pdfjsLib.PDFPageProxy): Promise<string[]> {
  const tc = await page.getTextContent();
  const items = tc.items as PdfTextItem[];
  const lines: string[] = [];
  let curLine = '';
  let lastY: number | null = null;

  for (const item of items) {
    const str = item.str || '';
    const y: number | null = Array.isArray(item.transform) ? Math.round(item.transform[5]) : lastY;

    if (lastY !== null && y !== null && Math.abs(y - lastY) > 4) {
      if (curLine.trim()) lines.push(curLine.trim());
      curLine = str;
    } else {
      // Avoid inserting space between CJK chars, preserve space for Latin words
      if (
        curLine &&
        str &&
        /[A-Za-z0-9]$/.test(curLine) &&
        /^[A-Za-z0-9]/.test(str)
      ) {
        curLine += ' ' + str;
      } else {
        curLine += str;
      }
    }
    lastY = y;
    if (item.hasEOL) {
      if (curLine.trim()) lines.push(curLine.trim());
      curLine = '';
      lastY = null;
    }
  }
  if (curLine.trim()) lines.push(curLine.trim());

  // Strip standalone page number headers/footers (e.g. "12", "- 12 -", "第 12 页")
  return lines.filter((l, idx) => {
    const isEdge = idx === 0 || idx === lines.length - 1;
    if (isEdge && /^[-—·\s]*\d{1,5}[-—·\s]*$/.test(l)) return false;
    if (isEdge && /^第\s*\d{1,5}\s*页$/.test(l)) return false;
    return true;
  });
}

/** Merge PDF wrapped lines into natural Chinese/English paragraphs */
function mergeLinesIntoParagraphs(lines: string[]): Paragraph[] {
  const paragraphs: Paragraph[] = [];
  let buf = '';
  let pid = 0;

  const flush = () => {
    const t = buf.replace(/\s+/g, ' ').trim();
    if (t) {
      pid += 1;
      paragraphs.push({ pid, text: t });
    }
    buf = '';
  };

  for (const line of lines) {
    const t = line.trim();
    if (!t) {
      flush();
      continue;
    }
    const looksLikeHeading =
      t.length <= 42 &&
      /^(?:第[零一二三四五六七八九十百千万〇两0-9]+[章节回节卷篇]|Chapter\s+\d+|[一二三四五六七八九十]+[、.]|\d+[.、]\s*\S)/i.test(
        t
      );
    if (looksLikeHeading) {
      flush();
      pid += 1;
      paragraphs.push({ pid, text: t });
      continue;
    }

    if (!buf) {
      buf = t;
    } else if (/[。！？；：”」』!?.]$/.test(buf) && buf.length >= 24) {
      flush();
      buf = t;
    } else if (/[-]$/.test(buf) && /^[a-z]/.test(t)) {
      // Join English hyphenated line break
      buf = buf.slice(0, -1) + t;
    } else if (/[A-Za-z0-9]$/.test(buf) && /^[A-Za-z0-9]/.test(t)) {
      buf += ' ' + t;
    } else {
      buf += t;
    }
  }
  flush();
  return paragraphs;
}

/** Fast inspection of a PDF to detect page count, bookmarks, and whether it is text-based or scanned */
export async function inspectPdfFile(file: File): Promise<PdfInspection> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const loadingTask = pdfjsLib.getDocument({ data: bytes });
  const pdf = await loadingTask.promise;

  const pageCount = pdf.numPages;
  const sampleCount = Math.min(pageCount, 8);
  let totalChars = 0;
  let sampleSnippet = '';

  // Sample evenly across first pages (skip cover page 1 if multi-page)
  const startPage = pageCount > 2 ? 2 : 1;
  let checked = 0;
  for (let p = startPage; p <= pageCount && checked < sampleCount; p++) {
    const page = await pdf.getPage(p);
    const lines = await extractPageLines(page);
    const text = lines.join('');
    totalChars += text.length;
    if (!sampleSnippet && text.length > 20) {
      sampleSnippet = text.slice(0, 120);
    }
    checked += 1;
  }

  let outlineCount = 0;
  try {
    const outline = await pdf.getOutline();
    outlineCount = outline?.length || 0;
  } catch {
    outlineCount = 0;
  }

  let metaTitle = '';
  try {
    const meta = await pdf.getMetadata();
    metaTitle = String((meta.info as Record<string, unknown>)?.Title || '').trim();
  } catch {
    metaTitle = '';
  }

  const avgCharsPerPage = checked > 0 ? Math.round(totalChars / checked) : 0;
  const isLikelyScanned = avgCharsPerPage < 45;
  await loadingTask.destroy();

  return {
    pageCount,
    avgCharsPerPage,
    isLikelyScanned,
    outlineCount,
    title: metaTitle || file.name.replace(/\.pdf$/i, ''),
    sampleSnippet,
  };
}

interface OutlineFlatItem {
  title: string;
  pageNum: number; // 1-indexed
  group?: string;
}

async function flattenOutline(
  pdf: pdfjsLib.PDFDocumentProxy,
  items: Awaited<ReturnType<pdfjsLib.PDFDocumentProxy['getOutline']>>,
  group?: string
): Promise<OutlineFlatItem[]> {
  if (!items || items.length === 0) return [];
  const out: OutlineFlatItem[] = [];
  for (const item of items) {
    let pageNum = 0;
    try {
      let dest = item.dest;
      if (typeof dest === 'string') {
        dest = await pdf.getDestination(dest);
      }
      if (Array.isArray(dest) && dest[0]) {
        const idx = await pdf.getPageIndex(dest[0] as Parameters<typeof pdf.getPageIndex>[0]);
        pageNum = idx + 1;
      }
    } catch {
      pageNum = 0;
    }

    const title = (item.title || '').replace(/\s+/g, ' ').trim();
    const hasKids = Array.isArray(item.items) && item.items.length > 0;
    if (pageNum > 0 && title) {
      if (!hasKids) {
        out.push({ title, pageNum, group });
      } else {
        out.push({ title, pageNum, group });
      }
    }
    if (hasKids) {
      const nextGroup = group ? `${group} · ${title}` : title;
      out.push(...(await flattenOutline(pdf, item.items, nextGroup)));
    }
  }
  return out;
}

/** Extract a text-based PDF completely offline on-device */
export async function parsePdfLocally(
  file: File,
  splitOptions: TxtSplitOptions = { mode: 'auto', chunkChars: 2500 },
  onProgress?: (msg: string) => void
): Promise<{ book: BookRecord; chapters: ChapterRecord[] }> {
  onProgress?.('正在打开本地 PDF…');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const loadingTask = pdfjsLib.getDocument({ data: bytes });
  const pdf = await loadingTask.promise;
  const totalPages = pdf.numPages;

  const pageLines: string[][] = [];
  for (let p = 1; p <= totalPages; p++) {
    if (p === 1 || p % 5 === 0 || p === totalPages) {
      onProgress?.(`正在本地提取文字（${p}/${totalPages} 页）…`);
    }
    const page = await pdf.getPage(p);
    pageLines.push(await extractPageLines(page));
  }

  let outlineItems: OutlineFlatItem[] = [];
  try {
    const rawOutline = await pdf.getOutline();
    outlineItems = await flattenOutline(pdf, rawOutline);
  } catch {
    outlineItems = [];
  }

  const baseTitle = file.name.replace(/\.pdf$/i, '');
  await loadingTask.destroy();

  // If user chose 'auto' and PDF has meaningful outline bookmarks, slice directly by outline pages
  if (splitOptions.mode === 'auto' && outlineItems.length >= 2) {
    // Deduplicate identical page numbers keeping the last/leaf title
    const uniqueByPage = new Map<number, OutlineFlatItem>();
    for (const item of outlineItems) {
      uniqueByPage.set(item.pageNum, item);
    }
    const sorted = Array.from(uniqueByPage.values()).sort((a, b) => a.pageNum - b.pageNum);
    if (sorted.length >= 2) {
      const drafts: { title: string; group?: string; paragraphs: Paragraph[] }[] = [];
      for (let i = 0; i < sorted.length; i++) {
        const startP = sorted[i].pageNum;
        const endP = i + 1 < sorted.length ? Math.max(startP, sorted[i + 1].pageNum - 1) : totalPages;
        const collectedLines: string[] = [];
        for (let p = startP; p <= endP && p <= totalPages; p++) {
          collectedLines.push(...(pageLines[p - 1] || []));
        }
        const paras = mergeLinesIntoParagraphs(collectedLines);
        if (paras.reduce((a, x) => a + x.text.length, 0) >= 20) {
          drafts.push({ title: sorted[i].title, group: sorted[i].group, paragraphs: paras });
        }
      }
      if (drafts.length >= 2) {
        return buildBookFromDrafts(baseTitle, 'PDF 本地提取', 'pdf', drafts);
      }
    }
  }

  // Otherwise merge all lines into clean paragraphs & apply smart/regex/slice splitter
  const allParagraphs = mergeLinesIntoParagraphs(pageLines.flat());
  const fullPlainText = allParagraphs.map((p) => p.text).join('\n');
  const split = splitPlainTextToDraftChapters(fullPlainText, splitOptions);
  return buildBookFromDrafts(baseTitle, 'PDF 本地提取', 'pdf', split.chapters);
}
