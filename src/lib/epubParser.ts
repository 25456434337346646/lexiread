import JSZip from 'jszip';
import type { BookRecord, ChapterRecord, Paragraph, TocItem } from './types';

interface RawTocEntry {
  title: string;
  filePath: string;
  fragment: string;
  depth: number;
  groupPath: string[];
  hasChildren: boolean;
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

function dirOf(path: string): string {
  const idx = path.lastIndexOf('/');
  return idx >= 0 ? path.slice(0, idx) : '';
}

function resolvePath(baseDir: string, href: string): string {
  const clean = safeDecode(href.split('#')[0]);
  const stack = (baseDir ? `${baseDir}/${clean}` : clean).split('/');
  const out: string[] = [];
  for (const part of stack) {
    if (!part || part === '.') continue;
    if (part === '..') out.pop();
    else out.push(part);
  }
  return out.join('/');
}

function splitHref(baseDir: string, href: string): { filePath: string; fragment: string } {
  const hashIdx = href.indexOf('#');
  const rawFile = hashIdx >= 0 ? href.slice(0, hashIdx) : href;
  const rawFrag = hashIdx >= 0 ? href.slice(hashIdx + 1) : '';
  return {
    filePath: resolvePath(baseDir, rawFile),
    fragment: safeDecode(rawFrag).trim(),
  };
}

function getText(el: Element | null | undefined): string {
  return (el?.textContent || '').replace(/\s+/g, ' ').trim();
}

function isCoverOrNavFilename(filePath: string, navPath: string): boolean {
  if (navPath && filePath === navPath) return true;
  const baseName = filePath.split('/').pop()?.toLowerCase() || '';
  if (
    baseName === 'nav.xhtml' ||
    baseName === 'toc.xhtml' ||
    baseName === 'toc_page.xhtml' ||
    baseName.includes('table-of-contents')
  ) {
    return true;
  }
  // Matches cover.xhtml, up_cover.xhtml, dn_cover.xhtml, cover-page.html (avoids "discover.xhtml")
  if (/(^|[_-])cover(\.|[_-]|$)/.test(baseName)) {
    return true;
  }
  return false;
}

function formatGroup(groupPath: string[]): string | undefined {
  const clean = groupPath.map((g) => g.trim()).filter(Boolean);
  return clean.length > 0 ? clean.join(' · ') : undefined;
}

function findZipFile(zip: JSZip, path: string): JSZip.JSZipObject | null {
  const direct = zip.file(path);
  if (direct) return direct;
  const lower = path.toLowerCase();
  for (const name of Object.keys(zip.files)) {
    if (name.toLowerCase() === lower || safeDecode(name).toLowerCase() === lower) {
      return zip.files[name];
    }
  }
  return null;
}

/** Parse EPUB 3 nav.xhtml TOC tree */
function parseNavToc(navHtml: string, navDir: string, parser: DOMParser): RawTocEntry[] {
  let doc = parser.parseFromString(navHtml, 'application/xhtml+xml');
  if (doc.querySelector('parsererror')) {
    doc = parser.parseFromString(navHtml, 'text/html');
  }

  const navs = Array.from(doc.querySelectorAll('nav'));
  const tocNav =
    navs.find((n) => {
      const epubType =
        n.getAttribute('epub:type') ||
        n.getAttributeNS('http://www.idpf.org/2007/ops', 'type') ||
        n.getAttribute('type') ||
        '';
      return epubType.split(/\s+/).includes('toc');
    }) ||
    doc.querySelector('nav#toc') ||
    navs[0];

  if (!tocNav) return [];
  const rootOl = Array.from(tocNav.children).find((c) => c.localName.toLowerCase() === 'ol') || tocNav.querySelector('ol');
  if (!rootOl) return [];

  const entries: RawTocEntry[] = [];

  const walkOl = (ol: Element, depth: number, ancestors: string[]) => {
    for (const li of Array.from(ol.children)) {
      if (li.localName.toLowerCase() !== 'li') continue;
      const children = Array.from(li.children);
      const anchor = children.find((c) => c.localName.toLowerCase() === 'a');
      const span = !anchor ? children.find((c) => c.localName.toLowerCase() === 'span') : undefined;
      const subOl = children.find((c) => c.localName.toLowerCase() === 'ol');

      const label = getText(anchor || span);
      const href = anchor?.getAttribute('href') || '';
      const hasChildren = Boolean(subOl && subOl.querySelector('li'));

      if (href && label) {
        const { filePath, fragment } = splitHref(navDir, href);
        if (filePath) {
          entries.push({
            title: label,
            filePath,
            fragment,
            depth,
            groupPath: [...ancestors],
            hasChildren,
          });
        }
      }

      if (subOl) {
        const nextAncestors = label ? [...ancestors, label] : ancestors;
        walkOl(subOl, depth + 1, nextAncestors);
      }
    }
  };

  walkOl(rootOl, 0, []);
  return entries;
}

/** Parse EPUB 2 toc.ncx TOC tree */
function parseNcxToc(ncxXml: string, ncxDir: string, parser: DOMParser): RawTocEntry[] {
  const doc = parser.parseFromString(ncxXml, 'application/xml');
  if (doc.querySelector('parsererror')) return [];
  const navMap = doc.querySelector('navMap');
  if (!navMap) return [];

  const entries: RawTocEntry[] = [];

  const walkPoints = (parent: Element, depth: number, ancestors: string[]) => {
    for (const np of Array.from(parent.children)) {
      if (np.localName.toLowerCase() !== 'navpoint') continue;
      const children = Array.from(np.children);
      const labelEl = children.find((c) => c.localName.toLowerCase() === 'navlabel');
      const contentEl = children.find((c) => c.localName.toLowerCase() === 'content');
      const childPoints = children.filter((c) => c.localName.toLowerCase() === 'navpoint');

      const label = getText(labelEl?.querySelector('text') || labelEl);
      const src = contentEl?.getAttribute('src') || '';
      const hasChildren = childPoints.length > 0;

      if (src && label) {
        const { filePath, fragment } = splitHref(ncxDir, src);
        if (filePath) {
          entries.push({
            title: label,
            filePath,
            fragment,
            depth,
            groupPath: [...ancestors],
            hasChildren,
          });
        }
      }

      if (childPoints.length > 0) {
        const nextAncestors = label ? [...ancestors, label] : ancestors;
        walkPoints(np, depth + 1, nextAncestors);
      }
    }
  };

  walkPoints(navMap, 0, []);
  return entries;
}

function findElementByFragment(doc: Document, fragment: string): Element | null {
  if (!fragment) return null;
  const byId = doc.getElementById(fragment);
  if (byId) return byId;
  // Fallback scan handles IDs with special characters or legacy <a name="...">
  const all = doc.body?.querySelectorAll('[id], [name]');
  if (!all) return null;
  for (const el of Array.from(all)) {
    if (el.getAttribute('id') === fragment || el.getAttribute('name') === fragment) {
      return el;
    }
  }
  return null;
}

function isSkippableParagraph(pEl: Element): boolean {
  if (pEl.closest('aside, nav, .digest-section, .footnote-store, .article-footer, .group-range')) {
    return true;
  }
  if (pEl.classList.contains('article-num')) {
    return true;
  }
  const text = (pEl.textContent || '').replace(/\s+/g, ' ').trim();
  if (!text) return true;
  // Pure back-to-TOC navigation link paragraph
  if (/^(↑\s*)?(返回目录|回目录|返回总目录)$/.test(text) && pEl.querySelector('a')) {
    return true;
  }
  return false;
}

function extractParagraphsFromElements(pEls: Element[], skipTitle?: string): Paragraph[] {
  const paragraphs: Paragraph[] = [];
  let pid = 0;
  const normalizedTitle = skipTitle?.replace(/\s+/g, ' ').trim();
  for (const pEl of pEls) {
    if (isSkippableParagraph(pEl)) continue;
    const t = (pEl.textContent || '').replace(/\s+/g, ' ').trim();
    if (!t) continue;
    if (normalizedTitle && t === normalizedTitle) continue;
    pid += 1;
    paragraphs.push({ pid, text: t });
  }
  return paragraphs;
}

function extractFallbackTextLines(container: Element | null | undefined, skipTitle?: string): Paragraph[] {
  if (!container) return [];
  const clone = container.cloneNode(true) as Element;
  clone.querySelectorAll('h1, h2, h3, aside, nav, .article-footer, .group-range, .article-num, .digest-section, .footnote-store').forEach((n) => n.remove());
  const raw = (clone.textContent || '').trim();
  const normalizedTitle = skipTitle?.replace(/\s+/g, ' ').trim();
  const paragraphs: Paragraph[] = [];
  let pid = 0;
  for (const line of raw.split('\n')) {
    const t = line.replace(/\s+/g, ' ').trim();
    if (!t || (normalizedTitle && t === normalizedTitle)) continue;
    pid += 1;
    paragraphs.push({ pid, text: t });
  }
  return paragraphs;
}

function isAnchorAtOrBefore(anchorEl: Element, node: Element): boolean {
  if (anchorEl === node) return true;
  const pos = anchorEl.compareDocumentPosition(node);
  return Boolean(pos & Node.DOCUMENT_POSITION_FOLLOWING);
}

export async function parseEpubFile(
  file: File,
  onProgress?: (msg: string) => void
): Promise<{ book: BookRecord; chapters: ChapterRecord[] }> {
  onProgress?.('正在解压 EPUB 文件…');
  const zip = await JSZip.loadAsync(file);

  const containerEntry = findZipFile(zip, 'META-INF/container.xml');
  if (!containerEntry) throw new Error('无效的 EPUB：缺少 META-INF/container.xml');
  const parser = new DOMParser();
  const containerDoc = parser.parseFromString(await containerEntry.async('text'), 'application/xml');
  const rootfileEl = containerDoc.querySelector('rootfile');
  const opfPath = rootfileEl?.getAttribute('full-path');
  if (!opfPath) throw new Error('无效的 EPUB：找不到 OPF 清单路径');

  const opfEntry = findZipFile(zip, opfPath);
  if (!opfEntry) throw new Error(`找不到 OPF 文件：${opfPath}`);
  const opfDir = dirOf(opfPath);
  const opfDoc = parser.parseFromString(await opfEntry.async('text'), 'application/xml');

  const title =
    getText(opfDoc.querySelector('metadata title, metadata *|title')) ||
    file.name.replace(/\.epub$/i, '');
  const author =
    getText(opfDoc.querySelector('metadata creator, metadata *|creator')) || '未知作者';

  // Manifest lookup
  const manifest = new Map<string, { href: string; mediaType: string; properties: string }>();
  let coverHref: string | null = null;
  let coverMetaId: string | null = null;
  let navHref: string | null = null;
  let ncxHref: string | null = null;

  opfDoc.querySelectorAll('metadata meta').forEach((m) => {
    if (m.getAttribute('name') === 'cover') {
      coverMetaId = m.getAttribute('content');
    }
  });

  const spineEl = opfDoc.querySelector('spine');
  const spineTocId = spineEl?.getAttribute('toc') || '';

  opfDoc.querySelectorAll('manifest item').forEach((item) => {
    const id = item.getAttribute('id') || '';
    const href = item.getAttribute('href') || '';
    const mediaType = item.getAttribute('media-type') || '';
    const properties = item.getAttribute('properties') || '';
    manifest.set(id, { href, mediaType, properties });

    const propTokens = properties.split(/\s+/);
    if (propTokens.includes('cover-image') || (coverMetaId && id === coverMetaId)) {
      coverHref = href;
    }
    if (propTokens.includes('nav') || (!navHref && href.toLowerCase().endsWith('nav.xhtml'))) {
      navHref = href;
    }
    if (
      (spineTocId && id === spineTocId) ||
      mediaType === 'application/x-dtbncx+xml' ||
      (!ncxHref && href.toLowerCase().endsWith('.ncx'))
    ) {
      ncxHref = href;
    }
  });

  // Extract cover image if available
  let coverDataUrl: string | undefined;
  if (coverHref) {
    const fullCover = resolvePath(opfDir, coverHref);
    const covEntry = findZipFile(zip, fullCover);
    if (covEntry) {
      const b64 = await covEntry.async('base64');
      const mime = fullCover.toLowerCase().endsWith('.png')
        ? 'image/png'
        : fullCover.toLowerCase().endsWith('.svg')
          ? 'image/svg+xml'
          : 'image/jpeg';
      coverDataUrl = `data:${mime};base64,${b64}`;
    }
  }

  // Parse official TOC (EPUB 3 nav.xhtml preferred, fallback EPUB 2 toc.ncx)
  onProgress?.('正在解析目录层级…');
  let rawTocEntries: RawTocEntry[] = [];
  const navFullPath = navHref ? resolvePath(opfDir, navHref) : '';
  if (navFullPath) {
    const navEntry = findZipFile(zip, navFullPath);
    if (navEntry) {
      rawTocEntries = parseNavToc(await navEntry.async('text'), dirOf(navFullPath), parser);
    }
  }
  if (rawTocEntries.length === 0 && ncxHref) {
    const ncxFullPath = resolvePath(opfDir, ncxHref);
    const ncxEntry = findZipFile(zip, ncxFullPath);
    if (ncxEntry) {
      rawTocEntries = parseNcxToc(await ncxEntry.async('text'), dirOf(ncxFullPath), parser);
    }
  }

  // Index TOC entries by normalized zip filePath
  const tocByFile = new Map<string, RawTocEntry[]>();
  for (const entry of rawTocEntries) {
    const list = tocByFile.get(entry.filePath) || [];
    list.push(entry);
    tocByFile.set(entry.filePath, list);
  }

  // Spine documents
  const spineRefs = Array.from(opfDoc.querySelectorAll('spine itemref'))
    .map((el) => el.getAttribute('idref') || '')
    .filter(Boolean);

  const bookId = `epub_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
  const chapters: ChapterRecord[] = [];
  const tocItems: TocItem[] = [];
  let seq = 0;

  const pushChapter = (chTitle: string, paragraphs: Paragraph[], group?: string) => {
    const charCount = paragraphs.reduce((acc, p) => acc + p.text.length, 0);
    if (charCount < 20) return;
    seq += 1;
    chapters.push({
      id: `${bookId}:${seq}`,
      bookId,
      seq,
      title: chTitle,
      charCount,
      paragraphs,
    });
    tocItems.push({
      seq,
      title: chTitle,
      charCount,
      ...(group ? { group } : {}),
    });
  };

  onProgress?.(`正在解析 ${spineRefs.length} 个正文档案…`);

  for (let i = 0; i < spineRefs.length; i++) {
    const item = manifest.get(spineRefs[i]);
    if (!item) continue;
    const fullPath = resolvePath(opfDir, item.href);
    if (isCoverOrNavFilename(fullPath, navFullPath)) continue;

    const entry = findZipFile(zip, fullPath);
    if (!entry) continue;

    if (i % 5 === 0 || spineRefs.length <= 40) {
      onProgress?.(`正在解析章节 (${i + 1}/${spineRefs.length} · 已识别 ${seq} 篇)…`);
    }

    const rawHtml = await entry.async('text');
    let doc = parser.parseFromString(rawHtml, 'application/xhtml+xml');
    if (doc.querySelector('parsererror')) {
      doc = parser.parseFromString(rawHtml, 'text/html');
    }
    if (!doc.body) continue;

    const fileToc = tocByFile.get(fullPath) || [];
    const allP = Array.from(doc.querySelectorAll('body p'));

    // Resolve fragment anchors declared in TOC for this XHTML file
    const anchorByEl = new Map<Element, RawTocEntry>();
    for (const te of fileToc) {
      if (!te.fragment) continue;
      const el = findElementByFragment(doc, te.fragment);
      if (!el || !doc.body.contains(el)) continue;
      const prev = anchorByEl.get(el);
      // If two TOC entries point to the exact same element, prefer the deeper/leaf entry
      if (!prev || te.depth >= prev.depth) {
        anchorByEl.set(el, te);
      }
    }

    const resolvedAnchors = Array.from(anchorByEl.entries())
      .map(([el, toc]) => ({ el, toc }))
      .sort((a, b) => {
        if (a.el === b.el) return 0;
        const pos = a.el.compareDocumentPosition(b.el);
        if (pos & Node.DOCUMENT_POSITION_FOLLOWING) return -1;
        if (pos & Node.DOCUMENT_POSITION_PRECEDING) return 1;
        return 0;
      });

    // Case 1: Multi-anchor spine document (e.g., 50 articles packed inside one sec_01.xhtml)
    if (resolvedAnchors.length >= 2) {
      const preBucket: Element[] = [];
      const buckets: Element[][] = resolvedAnchors.map(() => []);

      let curIdx = -1;
      for (const pEl of allP) {
        while (
          curIdx + 1 < resolvedAnchors.length &&
          isAnchorAtOrBefore(resolvedAnchors[curIdx + 1].el, pEl)
        ) {
          curIdx += 1;
        }
        if (curIdx < 0) preBucket.push(pEl);
        else buckets[curIdx].push(pEl);
      }

      // Emit substantial leading prose before the first fragment anchor (if any)
      if (preBucket.length > 0) {
        const fileLevelToc = fileToc.find((t) => !t.fragment);
        const leadTitle =
          fileLevelToc?.title ||
          getText(doc.querySelector('h1, h2, h3')) ||
          getText(doc.querySelector('title')) ||
          `第 ${seq + 1} 章`;
        const leadParas = extractParagraphsFromElements(preBucket, leadTitle);
        const leadChars = leadParas.reduce((acc, p) => acc + p.text.length, 0);
        if (leadChars >= 40) {
          pushChapter(leadTitle, leadParas, formatGroup(fileLevelToc?.groupPath || []));
        }
      }

      // Emit each anchored sub-section as its own crisp chapter
      for (let k = 0; k < resolvedAnchors.length; k++) {
        const { el, toc } = resolvedAnchors[k];
        let paras = extractParagraphsFromElements(buckets[k], toc.title);
        if (paras.length === 0 && !toc.hasChildren) {
          paras = extractFallbackTextLines(el, toc.title);
        }
        const charCount = paras.reduce((acc, p) => acc + p.text.length, 0);
        // Skip pure group-banner headers that own children and contain no real body prose
        if (toc.hasChildren && charCount < 80) continue;
        pushChapter(toc.title, paras, formatGroup(toc.groupPath));
      }
      continue;
    }

    // Case 2: No multi-anchor TOC, but DOM clearly wraps multiple standalone <section>/<article> pieces
    const peerSections = Array.from(
      doc.querySelectorAll('body > section[id], body > article[id], body section.article')
    ).filter((sec, _, arr) => !arr.some((other) => other !== sec && other.contains(sec)));

    if (peerSections.length >= 2) {
      const parentGroupTitle = fileToc[0]?.title || getText(doc.querySelector('h1')) || undefined;
      let emittedFromSections = 0;
      for (const sec of peerSections) {
        const secHeading = getText(sec.querySelector('h1, h2, h3'));
        if (!secHeading) continue;
        const secP = Array.from(sec.querySelectorAll('p'));
        const paras = extractParagraphsFromElements(secP, secHeading);
        if (paras.reduce((acc, p) => acc + p.text.length, 0) >= 30) {
          pushChapter(secHeading, paras, parentGroupTitle);
          emittedFromSections += 1;
        }
      }
      if (emittedFromSections >= 2) continue;
    }

    // Case 3: Standard 1-file = 1-chapter document
    const preferredToc = fileToc.find((t) => !t.hasChildren) || fileToc[0];
    const headingEl = doc.querySelector('h1, h2, h3');
    const docTitle =
      preferredToc?.title ||
      getText(headingEl) ||
      getText(doc.querySelector('title')) ||
      `第 ${seq + 1} 章`;

    let paragraphs = extractParagraphsFromElements(allP, docTitle);
    if (paragraphs.length === 0) {
      paragraphs = extractFallbackTextLines(doc.body, docTitle);
    }

    pushChapter(docTitle, paragraphs, formatGroup(preferredToc?.groupPath || []));
  }

  if (chapters.length === 0) {
    throw new Error('未能从该 EPUB 中解析出有效正文章节');
  }

  const now = Date.now();
  const book: BookRecord = {
    id: bookId,
    title,
    author,
    coverDataUrl,
    format: 'epub',
    chapterCount: chapters.length,
    toc: tocItems,
    source: 'epub',
    currentSeq: 1,
    scrollY: 0,
    addedAt: now,
    lastReadAt: now,
  };

  return { book, chapters };
}
