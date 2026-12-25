import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { dictService } from './dict';
import { getChapterAnnotations, saveChapterAnnotations } from './db';
import {
  DEFAULT_SETTINGS,
  type ChapterAnnotationRecord,
  type ChapterRecord,
  type ReaderSettings,
  type VocabAnnotation,
  type WordMasteryRecord,
} from './types';

interface RawModelAnnot {
  pid: number;
  cn_span: string;
  word: string;
  display_word?: string;
  context_meaning?: string;
  memory_tip?: string;
}

const BRACKET_RE = /(【[^】]*】|『[^』]*』)/g;

function insideBrackets(text: string, start: number, end: number): boolean {
  BRACKET_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = BRACKET_RE.exec(text)) !== null) {
    if (start < m.index + m[0].length && end > m.index) return true;
  }
  return false;
}

function overlapsAny(spans: [number, number][], start: number, end: number): boolean {
  return spans.some(([s, e]) => !(end <= s || start >= e));
}

function snippetAround(text: string, start: number, end: number): string {
  if (text.length <= 88) return text;
  const half = 40;
  let s0 = Math.max(0, start - half);
  let s1 = Math.min(text.length, end + half);
  if (s0 > 0) {
    for (const sep of ['，', '、', '；', '：', '——', '“', '。']) {
      const idx = text.indexOf(sep, s0);
      if (idx !== -1 && idx < start) {
        s0 = idx + sep.length;
        break;
      }
    }
  }
  if (s1 < text.length) {
    for (const sep of ['。', '！', '？', '”', '，', '；']) {
      const idx = text.lastIndexOf(sep, s1);
      if (idx >= end) {
        s1 = idx + sep.length;
        break;
      }
    }
  }
  return (s0 > 0 ? '……' : '') + text.slice(s0, s1).trim() + (s1 < text.length ? '……' : '');
}

function extractResponseText(respJson: Record<string, unknown>): string {
  if (typeof respJson.output_text === 'string') return respJson.output_text;
  const output = (respJson.output as Array<Record<string, unknown>>) || [];
  const texts: string[] = [];
  for (const item of output) {
    if (item.type === 'message') {
      const content = (item.content as Array<Record<string, unknown>>) || [];
      for (const c of content) {
        if ((c.type === 'output_text' || c.type === 'text') && typeof c.text === 'string') {
          texts.push(c.text);
        }
      }
    }
  }
  if (texts.length) return texts.join('\n');
  const choices = (respJson.choices as Array<{ message?: { content?: string } }>) || [];
  return choices[0]?.message?.content || '';
}

function parseJsonRobust(raw: string): { annotations?: RawModelAnnot[] } {
  let s = raw.trim();
  const fence = s.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (fence) s = fence[1].trim();
  const first = s.indexOf('{');
  const last = s.lastIndexOf('}');
  if (first !== -1 && last > first) s = s.slice(first, last + 1);
  s = s.replace(/,\s*([}\]])/g, '$1');
  return JSON.parse(s);
}

/**
 * Unified dual-protocol LLM caller supporting both:
 *  - OpenAI Responses API (/responses)
 *  - OpenAI Chat Completions API (/chat/completions — DeepSeek, SiliconFlow, OpenRouter, Ollama...)
 */
async function invokeLlm(
  prompt: string,
  settings: ReaderSettings,
  readTimeoutMs = 180000
): Promise<string> {
  const baseUrl = (settings.apiBaseUrl || DEFAULT_SETTINGS.apiBaseUrl).replace(/\/+$/, '');
  const protocol = settings.apiProtocol || DEFAULT_SETTINGS.apiProtocol;
  const model = settings.apiModel || DEFAULT_SETTINGS.apiModel;

  let rj: Record<string, unknown>;
  if (Capacitor.isNativePlatform()) {
    if (!settings.apiKey) {
      throw new Error('请先在设置中填写 API Key');
    }
    const endpoint = protocol === 'chat' ? `${baseUrl}/chat/completions` : `${baseUrl}/responses`;
    const body =
      protocol === 'chat'
        ? {
            model,
            messages: [{ role: 'user', content: prompt }],
            temperature: 0.3,
          }
        : { model, input: prompt };

    const nativeResp = await CapacitorHttp.request({
      url: endpoint,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${settings.apiKey}`,
        'Content-Type': 'application/json',
      },
      data: body,
      connectTimeout: 30000,
      readTimeout: readTimeoutMs,
    });
    if (nativeResp.status < 200 || nativeResp.status >= 300) {
      const errBody =
        typeof nativeResp.data === 'string' ? nativeResp.data : JSON.stringify(nativeResp.data || '');
      throw new Error(`标注接口错误 (${nativeResp.status}): ${errBody.slice(0, 160)}`);
    }
    rj =
      typeof nativeResp.data === 'string'
        ? (JSON.parse(nativeResp.data) as Record<string, unknown>)
        : ((nativeResp.data || {}) as Record<string, unknown>);
  } else {
    const resp = await fetch('/api/llm/responses', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        baseUrl,
        apiKey: settings.apiKey,
        model,
        protocol,
        input: prompt,
      }),
    });
    if (!resp.ok) {
      const errTxt = await resp.text();
      throw new Error(`标注接口错误 (${resp.status}): ${errTxt.slice(0, 160)}`);
    }
    rj = (await resp.json()) as Record<string, unknown>;
  }
  return extractResponseText(rj);
}

/** One-tap connectivity & protocol check inside Settings */
export async function testApiConnection(
  settings: ReaderSettings
): Promise<{ ok: boolean; latencyMs: number; message: string }> {
  const t0 = Date.now();
  try {
    const text = await invokeLlm('Reply with OK only.', settings, 25000);
    const ms = Date.now() - t0;
    return {
      ok: true,
      latencyMs: ms,
      message: `连接成功（${ms}ms · ${settings.apiModel} · ${settings.apiProtocol === 'chat' ? 'Chat' : 'Responses'}）${text ? '' : ''}`,
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - t0,
      message: err instanceof Error ? err.message : String(err),
    };
  }
}

/** Compute due SRS review words using 2 / 5 / 12 chapter spaced-repetition intervals */
function computeSrsReviewPool(
  masteryMap: Record<string, WordMasteryRecord>,
  currentSeq: number,
  tierFilter: ReaderSettings['vocabTier'],
  excludeLemmas?: Set<string>
): string[] {
  const scored: { lemma: string; priority: number }[] = [];

  for (const rec of Object.values(masteryMap)) {
    if (rec.status === 'mastered') continue;
    if (excludeLemmas?.has(rec.lemma)) continue;
    const entry = dictService.resolve(rec.lemma, tierFilter);
    if (!entry) continue;

    const lastSeq = rec.lastSeenSeq ?? 0;
    const gap = currentSeq - lastSeq;
    if (gap <= 0) continue;

    if (rec.status === 'starred') {
      if (gap >= 2) scored.push({ lemma: rec.lemma, priority: 100 + Math.min(gap, 30) });
      continue;
    }

    const neededGap = rec.seenCount <= 1 ? 2 : rec.seenCount === 2 ? 5 : 12;
    if (gap >= neededGap) {
      scored.push({ lemma: rec.lemma, priority: 50 + (gap - neededGap) + (rec.tapCount > 0 ? 15 : 0) });
    }
  }

  scored.sort((a, b) => b.priority - a.priority);
  return scored.slice(0, 40).map((x) => x.lemma);
}

function getTierGuidance(tierFilter: ReaderSettings['vocabTier']): string {
  if (tierFilter === 'all') {
    return '读者基础偏弱：保留中高考高频实词与四六级/考研核心词（每章约一半基础高频实词、一半核心进阶词），避开 the/is/he/water/good 等过简虚词。';
  }
  if (tierFilter === 'core') {
    return '读者已具备高中基础：只选四级/六级/考研核心词汇（不含初中高中简单词）。';
  }
  return '读者处于冲刺阶段：优先选择六级与考研高阶难词。';
}

function sampleFreshHint(
  tierFilter: ReaderSettings['vocabTier'],
  masteryMap: Record<string, WordMasteryRecord>,
  seed: number,
  excludeLemmas?: Set<string>
): string[] {
  const tierPool = dictService.getTierPool(tierFilter);
  const unseen = tierPool.filter((w) => !masteryMap[w] && !excludeLemmas?.has(w));
  const freshHint: string[] = [];
  if (unseen.length > 0) {
    const step = Math.max(1, Math.floor(unseen.length / 45));
    const offset = Math.abs(seed * 17) % Math.max(1, step);
    for (let i = offset; i < unseen.length && freshHint.length < 45; i += step) {
      freshHint.push(unseen[i]);
    }
  }
  return freshHint;
}

function computeAdaptiveMaxPerPara(chapter: ChapterRecord, desiredTotal: number): number {
  const validParaCount = Math.max(1, chapter.paragraphs.filter((p) => p.text.length >= 15).length);
  const densityCap = Math.ceil((desiredTotal / validParaCount) * 1.65) + 1;
  return Math.max(desiredTotal >= 28 ? 3 : 2, Math.min(8, densityCap));
}

async function validateAndEnrich(
  rawList: RawModelAnnot[],
  chapter: ChapterRecord,
  tierFilter: ReaderSettings['vocabTier'],
  masteryMap: Record<string, WordMasteryRecord>,
  maxPerPara: number,
  seedExisting: VocabAnnotation[] = [],
  maxNewCount?: number
): Promise<VocabAnnotation[]> {
  const paraMap = new Map(chapter.paragraphs.map((p) => [p.pid, p.text]));
  const usedSpans = new Map<number, [number, number][]>();
  const usedLemmas = new Set<string>();

  for (const ex of seedExisting) {
    const spans = usedSpans.get(ex.pid) || [];
    spans.push([ex.start, ex.end]);
    usedSpans.set(ex.pid, spans);
    usedLemmas.add(ex.lemma);
  }

  const newlyValidated: VocabAnnotation[] = [];

  for (const item of rawList) {
    if (maxNewCount !== undefined && newlyValidated.length >= maxNewCount) break;

    const pid = Number(item.pid);
    const cnSpan = (item.cn_span || '').trim();
    const rawWord = (item.word || '').trim();
    const displayWord = (item.display_word || rawWord).trim();
    const paraText = paraMap.get(pid);
    if (!paraText || !cnSpan) continue;

    const entry =
      dictService.resolve(rawWord, tierFilter) || dictService.resolve(displayWord, tierFilter);
    if (!entry || usedLemmas.has(entry.word)) continue;
    if (masteryMap[entry.word]?.status === 'mastered') continue;

    const existingSpans = usedSpans.get(pid) || [];
    if (existingSpans.length >= maxPerPara) continue;

    // Scan all occurrences in this paragraph to find a non-bracketed, non-overlapping match
    let pos = paraText.indexOf(cnSpan);
    while (
      pos !== -1 &&
      (insideBrackets(paraText, pos, pos + cnSpan.length) ||
        overlapsAny(existingSpans, pos, pos + cnSpan.length))
    ) {
      pos = paraText.indexOf(cnSpan, pos + 1);
    }
    if (pos === -1) continue;

    const end = pos + cnSpan.length;
    existingSpans.push([pos, end]);
    usedSpans.set(pid, existingSpans);
    usedLemmas.add(entry.word);

    const extras = await dictService.getExtras(entry.word);
    newlyValidated.push({
      seq: 0,
      pid,
      start: pos,
      end,
      cn_span: cnSpan,
      lemma: entry.word,
      display_word: displayWord,
      tier: entry.tier,
      tier_label: entry.tierLabel,
      phonetic: entry.phonetic,
      dict_cn: entry.shortCn,
      context_meaning: (item.context_meaning || '').trim() || entry.shortCn,
      memory_tip: (item.memory_tip || '').trim(),
      quote: snippetAround(paraText, pos, end),
      root_short: extras.rootShort,
      etymology: extras.etymology,
      confusables: extras.confusables,
      exam_example: extras.examExample,
    });
  }

  return newlyValidated;
}

const inFlight = new Map<string, Promise<ChapterAnnotationRecord>>();

export async function annotateChapterOnDemand(
  chapter: ChapterRecord,
  settings: ReaderSettings,
  masteryMap: Record<string, WordMasteryRecord>,
  force = false
): Promise<ChapterAnnotationRecord> {
  const key = chapter.id;
  if (!force) {
    const existing = await getChapterAnnotations(chapter.bookId, chapter.seq);
    if (existing && existing.annotations.length > 0) return existing;
  }
  if (inFlight.has(key)) return inFlight.get(key)!;

  const job = (async () => {
    await dictService.ensureLoaded();

    const tierFilter = settings.vocabTier || 'all';
    const target = Math.max(6, Math.min(50, settings.targetWordsPerChapter || 14));
    const maxPerPara = computeAdaptiveMaxPerPara(chapter, target);

    const masteredWords = Object.values(masteryMap)
      .filter((m) => m.status === 'mastered')
      .map((m) => m.lemma)
      .slice(0, 260);

    const srsDueWords = computeSrsReviewPool(masteryMap, chapter.seq, tierFilter);
    const freshHint = sampleFreshHint(tierFilter, masteryMap, chapter.seq);
    const tierGuidance = getTierGuidance(tierFilter);

    const bodyLines = chapter.paragraphs.map((p) => `[P${p.pid}] ${p.text}`).join('\n');
    const reviewQuota = Math.max(2, Math.round(target * 0.28));

    const prompt = `你是精通中国考研英语大纲的沉浸式词汇阅读标注器。
请为下方章节《${chapter.title}》选出约 **${target} 个**（${Math.max(5, target - 2)} ~ ${target + 3} 个）与上下文高度契合的中文词语，替换为对应的考研大纲英语词。

【硬性要求】
1. 难度定位：${tierGuidance}
2. 原文绝对精确：cn_span 必须是对应 pid 段落里一字不差的原样子串；严禁选中【...】或『...』内部文字及人名地名。
3. 自然通顺：替换成 display_word 后中英混读必须顺口（可用恰当变形如过去分词/复数，但 word 必须填原形 lemma）；同一段落最多 ${maxPerPara} 词，本章内英文原形不重复。
4. 严禁再选以下已掌握词：${masteredWords.join(', ') || '（暂无）'}
5. 【间隔复现 SRS】以下词已到复习间隔（或用户加入了生词本），若本章语境自然契合请优先复现约 ${reviewQuota} 个：${srsDueWords.join(', ') || '（暂无）'}
6. 【新词灵感参考（按语境自然选，勿硬塞）】：${freshHint.join(', ') || '（自由选择考研大纲实词）'}
7. memory_tip 用 1 句简短中文（20~40字）把本章当前剧情和词义牢牢绑定。

只输出严格合法 JSON：
{"annotations":[{"pid":1,"cn_span":"信心","word":"confidence","display_word":"confidence","context_meaning":"n. 信心","memory_tip":"..."}]}

【章节正文】
${bodyLines}`;

    const rawText = await invokeLlm(prompt, settings);
    const parsed = parseJsonRobust(rawText);
    const validated = await validateAndEnrich(
      parsed.annotations || [],
      chapter,
      tierFilter,
      masteryMap,
      maxPerPara
    );

    validated.sort((a, b) => a.pid - b.pid || a.start - b.start);
    validated.forEach((v, i) => {
      v.seq = i + 1;
    });

    const record: ChapterAnnotationRecord = {
      id: chapter.id,
      bookId: chapter.bookId,
      seq: chapter.seq,
      annotations: validated,
      updatedAt: Date.now(),
      source: 'llm',
    };
    await saveChapterAnnotations(record);
    return record;
  })();

  inFlight.set(key, job);
  try {
    return await job;
  } finally {
    inFlight.delete(key);
  }
}

/**
 * Incrementally add N new Kaoyan vocabulary annotations to a chapter while
 * strictly preserving all existing annotations (zero overwrite, zero span overlap).
 */
export async function addMoreAnnotationsToChapter(
  chapter: ChapterRecord,
  existingAnnotations: VocabAnnotation[],
  addCount: number,
  settings: ReaderSettings,
  masteryMap: Record<string, WordMasteryRecord>
): Promise<{ record: ChapterAnnotationRecord; addedCount: number }> {
  const safeAdd = Math.max(1, Math.min(40, Math.round(addCount)));
  const lockKey = `${chapter.id}:add`;
  if (inFlight.has(lockKey)) {
    const rec = await inFlight.get(lockKey)!;
    return { record: rec, addedCount: Math.max(0, rec.annotations.length - existingAnnotations.length) };
  }

  let addedCount = 0;

  const job = (async () => {
    await dictService.ensureLoaded();

    const tierFilter = settings.vocabTier || 'all';
    const desiredTotal = existingAnnotations.length + safeAdd;
    const maxPerPara = computeAdaptiveMaxPerPara(chapter, desiredTotal);

    const existingLemmaSet = new Set(existingAnnotations.map((a) => a.lemma));
    const existingByPid = new Map<number, VocabAnnotation[]>();
    for (const a of existingAnnotations) {
      const list = existingByPid.get(a.pid) || [];
      list.push(a);
      existingByPid.set(a.pid, list);
    }

    const occupiedLines = Array.from(existingByPid.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([pid, list]) => `P${pid}: ${list.map((a) => `「${a.cn_span}」(${a.lemma})`).join('、')}`)
      .join('\n');

    const masteredWords = Object.values(masteryMap)
      .filter((m) => m.status === 'mastered')
      .map((m) => m.lemma)
      .slice(0, 220);

    const srsDueWords = computeSrsReviewPool(masteryMap, chapter.seq, tierFilter, existingLemmaSet);
    const freshHint = sampleFreshHint(
      tierFilter,
      masteryMap,
      chapter.seq + existingAnnotations.length * 7,
      existingLemmaSet
    );
    const tierGuidance = getTierGuidance(tierFilter);
    const bodyLines = chapter.paragraphs.map((p) => `[P${p.pid}] ${p.text}`).join('\n');

    // Ask for a small buffer (+3) so strict dictionary & overlap verification lands cleanly near safeAdd
    const askMin = safeAdd;
    const askMax = safeAdd + 4;
    const reviewQuota = Math.max(1, Math.round(safeAdd * 0.25));

    const prompt = `你是精通中国考研英语大纲的沉浸式词汇阅读标注器。
章节《${chapter.title}》已经保留了 ${existingAnnotations.length} 个词卡。现在需要你**保留原有词卡不动**，在正文其他尚未标注的位置里**额外新增 ${askMin} ~ ${askMax} 个**新的考研大纲英语词替换。

【硬性要求】
1. 难度定位：${tierGuidance}
2. 增量补充原则：**只输出本次新增的词**（不要把下方已保留词卡再输出一遍）；严禁与下方已保留词卡重复英文原形，也严禁选中与已标注位置重叠的中文词。
3. 原文绝对精确：cn_span 必须是对应 pid 段落里一字不差的原样子串；严禁选中【...】或『...』内部文字及人名地名。
4. 自然通顺：替换成 display_word 后中英混读顺口，word 必须填原形 lemma；全章单段总标注数（含原有）不超过 ${maxPerPara} 词，本次新增的英文原形之间也不重复。
5. 严禁选以下已掌握词：${masteredWords.join(', ') || '（暂无）'}
6. 【间隔复现 SRS】若语境契合可优先挑约 ${reviewQuota} 个到点复习词：${srsDueWords.join(', ') || '（暂无）'}
7. 【新词灵感参考（按语境自然选，勿硬塞）】：${freshHint.join(', ') || '（自由选择考研大纲实词）'}
8. memory_tip 用 1 句简短中文（20~40字）把当前语境与词义绑定。

【本章已保留的词卡（请避开这些位置与英文原形）】
${occupiedLines || '（无）'}

只输出严格合法 JSON（仅包含本次新增项）：
{"annotations":[{"pid":1,"cn_span":"信心","word":"confidence","display_word":"confidence","context_meaning":"n. 信心","memory_tip":"..."}]}

【章节正文】
${bodyLines}`;

    const rawText = await invokeLlm(prompt, settings);
    const parsed = parseJsonRobust(rawText);
    const newlyAdded = await validateAndEnrich(
      parsed.annotations || [],
      chapter,
      tierFilter,
      masteryMap,
      maxPerPara,
      existingAnnotations,
      safeAdd
    );

    addedCount = newlyAdded.length;

    const merged: VocabAnnotation[] = [
      ...existingAnnotations.map((a) => ({ ...a })),
      ...newlyAdded,
    ].sort((a, b) => a.pid - b.pid || a.start - b.start);

    merged.forEach((v, i) => {
      v.seq = i + 1;
    });

    const record: ChapterAnnotationRecord = {
      id: chapter.id,
      bookId: chapter.bookId,
      seq: chapter.seq,
      annotations: merged,
      updatedAt: Date.now(),
      source: 'llm',
    };
    await saveChapterAnnotations(record);
    return record;
  })();

  inFlight.set(lockKey, job);
  try {
    const record = await job;
    return { record, addedCount };
  } finally {
    inFlight.delete(lockKey);
  }
}
