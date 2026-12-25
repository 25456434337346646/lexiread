import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, Cloud, FileText, Sparkles, X } from 'lucide-react';
import { useBackHandler } from '../lib/backHandler';
import {
  TXT_REGEX_PRESETS,
  buildBookFromDrafts,
  decodeTextBytes,
  parseMarkdownTextToBook,
  splitPlainTextToDraftChapters,
  type TxtSplitMode,
} from '../lib/docParsers';
import { parsePdfViaMinerU } from '../lib/mineru';
import { inspectPdfFile, parsePdfLocally, type PdfInspection } from '../lib/pdfParser';
import type { BookRecord, ChapterRecord, ReaderSettings } from '../lib/types';

export type PendingImportTask =
  | { kind: 'txt'; file: File }
  | { kind: 'pdf'; file: File }
  | { kind: 'paste' };

interface Props {
  task: PendingImportTask | null;
  settings: ReaderSettings;
  onUpdateSettings: (next: ReaderSettings) => void;
  onImportComplete: (book: BookRecord, chapters: ChapterRecord[]) => Promise<void>;
  onClose: () => void;
}

const SLICE_PRESETS = [1500, 2500, 4000, 6000];

export function ImportModal({
  task,
  settings,
  onUpdateSettings,
  onImportComplete,
  onClose,
}: Props) {
  // --- TXT state ---
  const [txtRaw, setTxtRaw] = useState('');
  const [txtEncoding, setTxtEncoding] = useState('UTF-8');
  const [txtTitle, setTxtTitle] = useState('');
  const [txtMode, setTxtMode] = useState<TxtSplitMode>('auto');
  const [customRegex, setCustomRegex] = useState(TXT_REGEX_PRESETS[0].pattern);
  const [chunkChars, setChunkChars] = useState(2500);
  const [loadingText, setLoadingText] = useState(false);

  // --- PDF state ---
  const [pdfInfo, setPdfInfo] = useState<PdfInspection | null>(null);
  const [pdfInspecting, setPdfInspecting] = useState(false);
  const [pdfEngine, setPdfEngine] = useState<'local' | 'mineru'>('local');
  const [mineruModel, setMineruModel] = useState<'vlm' | 'pipeline'>('vlm');
  const [inlineMineruKey, setInlineMineruKey] = useState(settings.mineruApiKey || '');
  const [showMineruKeyInput, setShowMineruKeyInput] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  // --- Paste state ---
  const [pasteTitle, setPasteTitle] = useState('');
  const [pasteText, setPasteText] = useState('');

  // --- Shared processing state ---
  const [busyMsg, setBusyMsg] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  useEffect(() => {
    setErrorMsg('');
    setBusyMsg('');
    setInlineMineruKey(settings.mineruApiKey || '');
    setShowMineruKeyInput(false);

    if (!task) return;

    if (task.kind === 'txt') {
      setTxtTitle(task.file.name.replace(/\.txt$/i, ''));
      setTxtMode('auto');
      setChunkChars(2500);
      setLoadingText(true);
      task.file
        .arrayBuffer()
        .then((buf) => {
          const { text, encoding } = decodeTextBytes(buf);
          setTxtRaw(text);
          setTxtEncoding(encoding);
        })
        .catch((err) => setErrorMsg(`读取 TXT 失败：${err instanceof Error ? err.message : String(err)}`))
        .finally(() => setLoadingText(false));
    } else if (task.kind === 'pdf') {
      setPdfInfo(null);
      setPdfInspecting(true);
      inspectPdfFile(task.file)
        .then((info) => {
          setPdfInfo(info);
          setPdfEngine(info.isLikelyScanned ? 'mineru' : 'local');
        })
        .catch((err) => {
          // Even if pdf.js cannot inspect an unusual PDF, still allow MinerU cloud parsing
          setPdfInfo({
            pageCount: 0,
            avgCharsPerPage: 0,
            isLikelyScanned: true,
            outlineCount: 0,
            title: task.file.name.replace(/\.pdf$/i, ''),
            sampleSnippet: '',
          });
          setPdfEngine('mineru');
          setErrorMsg(`本地预检受限（${err instanceof Error ? err.message : String(err)}），可直接改用 MinerU 云端解析。`);
        })
        .finally(() => setPdfInspecting(false));
    } else if (task.kind === 'paste') {
      setPasteTitle('');
      setPasteText('');
    }
  }, [task, settings.mineruApiKey]);

  const txtPreview = useMemo(() => {
    if (task?.kind !== 'txt' || !txtRaw) return null;
    return splitPlainTextToDraftChapters(txtRaw, {
      mode: txtMode,
      customRegex,
      chunkChars,
    });
  }, [task?.kind, txtRaw, txtMode, customRegex, chunkChars]);

  const handleClose = () => {
    if (busyMsg) {
      abortRef.current?.abort();
      return;
    }
    onClose();
  };

  useBackHandler(Boolean(task), () => {
    if (busyMsg) {
      abortRef.current?.abort();
    }
    onClose();
  });

  if (!task) return null;

  const handleConfirmTxt = async () => {
    if (!txtPreview || txtPreview.chapters.length === 0) {
      setErrorMsg(txtPreview?.regexError || '未识别到有效正文内容');
      return;
    }
    setErrorMsg('');
    setBusyMsg('正在写入书架…');
    try {
      const { book, chapters } = buildBookFromDrafts(
        txtTitle.trim() || '未命名 TXT',
        `TXT · ${txtEncoding}`,
        'txt',
        txtPreview.chapters
      );
      await onImportComplete(book, chapters);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMsg('');
    }
  };

  const handleConfirmPdf = async () => {
    if (task.kind !== 'pdf') return;
    setErrorMsg('');
    const ctrl = new AbortController();
    abortRef.current = ctrl;

    try {
      if (pdfEngine === 'local') {
        setBusyMsg('正在本地提取 PDF 文字…');
        const { book, chapters } = await parsePdfLocally(
          task.file,
          { mode: 'auto', chunkChars: 2500 },
          setBusyMsg
        );
        setBusyMsg(`正在写入 ${chapters.length} 章到书架…`);
        await onImportComplete(book, chapters);
        onClose();
      } else {
        const token = inlineMineruKey.trim();
        if (!token) {
          setShowMineruKeyInput(true);
          setErrorMsg('请先填写 MinerU API Token（也可在设置中永久保存）');
          return;
        }
        // Persist newly entered token into settings
        if (token !== settings.mineruApiKey) {
          onUpdateSettings({ ...settings, mineruApiKey: token });
        }
        setBusyMsg('正在连接 MinerU 云端解析服务…');
        const { book, chapters } = await parsePdfViaMinerU(task.file, token, {
          modelVersion: mineruModel,
          chunkChars: 2500,
          signal: ctrl.signal,
          onProgress: setBusyMsg,
        });
        setBusyMsg(`识别完成，正在写入 ${chapters.length} 章到书架…`);
        await onImportComplete(book, chapters);
        onClose();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      abortRef.current = null;
      setBusyMsg('');
    }
  };

  const handleConfirmPaste = async () => {
    const clean = pasteText.trim();
    if (clean.length < 20) {
      setErrorMsg('请粘贴至少 20 个字的正文内容');
      return;
    }
    setErrorMsg('');
    setBusyMsg('正在排版并加入书架…');
    try {
      const title =
        pasteTitle.trim() ||
        clean
          .split('\n')[0]
          .replace(/^#+\s*/, '')
          .trim()
          .slice(0, 22) ||
        '粘贴文章';
      const hasMdHeadings = /^#{1,3}\s+\S/m.test(clean);
      const { book, chapters } = hasMdHeadings
        ? parseMarkdownTextToBook(clean, title, '粘贴文本', 'paste')
        : buildBookFromDrafts(
            title,
            '粘贴文本',
            'paste',
            splitPlainTextToDraftChapters(clean, { mode: 'auto', chunkChars: 2500 }).chapters
          );
      await onImportComplete(book, chapters);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMsg('');
    }
  };

  return (
    <div className="sheet-backdrop" onClick={handleClose}>
      <div
        className="sheet-panel"
        style={{ maxHeight: '86dvh' }}
        role="dialog"
        aria-modal="true"
        aria-label="文档导入设置"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-handle-bar">
          <div className="sheet-handle" />
        </div>

        <div className="sheet-body">
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 10 }}>
            <h2 style={{ margin: 0, fontSize: 16, fontWeight: 500 }}>
              {task.kind === 'txt' && 'TXT 目录识别与导入'}
              {task.kind === 'pdf' && 'PDF 解析与导入'}
              {task.kind === 'paste' && '粘贴文本直接阅读'}
            </h2>
            <button type="button" className="icon-btn ghost" onClick={handleClose} aria-label="关闭">
              <X size={18} />
            </button>
          </div>

          {/* === TXT MODE === */}
          {task.kind === 'txt' && (
            <>
              {loadingText ? (
                <p style={{ color: 'var(--muted)', fontSize: 13.5, padding: '20px 0' }}>
                  正在自动识别文件编码与正文结构…
                </p>
              ) : (
                <>
                  <div style={{ display: 'flex', gap: 8, alignItems: 'center', marginBottom: 10, flexWrap: 'wrap' }}>
                    <span className="tag-chip">{txtEncoding}</span>
                    <span className="tag-chip">约 {txtRaw.length.toLocaleString()} 字</span>
                  </div>

                  <div style={{ marginBottom: 12 }}>
                    <div className="sheet-section-label">书名</div>
                    <input
                      className="field-input"
                      value={txtTitle}
                      onChange={(e) => setTxtTitle(e.target.value)}
                      placeholder="输入书名"
                    />
                  </div>

                  <div style={{ marginBottom: 12 }}>
                    <div className="sheet-section-label">目录切分方式</div>
                    <div className="mode-seg" style={{ width: '100%', display: 'grid', gridTemplateColumns: '1fr 1fr 1fr' }}>
                      {(
                        [
                          ['auto', '自动识别'],
                          ['regex', '自定义正则'],
                          ['slice', '智能切片'],
                        ] as [TxtSplitMode, string][]
                      ).map(([m, lbl]) => (
                        <button
                          key={m}
                          type="button"
                          className={txtMode === m ? 'active' : ''}
                          onClick={() => setTxtMode(m)}
                        >
                          {lbl}
                        </button>
                      ))}
                    </div>
                  </div>

                  {txtMode === 'regex' && (
                    <div style={{ marginBottom: 12 }}>
                      <div className="sheet-section-label">常用正则模板（点选填入）</div>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginBottom: 8 }}>
                        {TXT_REGEX_PRESETS.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            className={`swatch-btn ${customRegex === p.pattern ? 'active' : ''}`}
                            style={{ fontSize: 11.5, padding: '4px 8px' }}
                            onClick={() => setCustomRegex(p.pattern)}
                          >
                            {p.label}
                          </button>
                        ))}
                      </div>
                      <div className="sheet-section-label">自定义章节标题正则表达式</div>
                      <input
                        className="field-input"
                        style={{ fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12 }}
                        value={customRegex}
                        onChange={(e) => setCustomRegex(e.target.value)}
                        placeholder="如 ^\s*第[0-9一二三四五六七八九十百千]+[章节回].*"
                      />
                    </div>
                  )}

                  {(txtMode === 'slice' || (txtMode === 'auto' && txtPreview?.usedFallbackSlice)) && (
                    <div style={{ marginBottom: 12 }}>
                      <div className="sheet-section-label">每节目标字数（按自然段边界切分，不截断句子）</div>
                      <div className="add-preset-row">
                        {SLICE_PRESETS.map((n) => (
                          <button
                            key={n}
                            type="button"
                            className={`swatch-btn ${chunkChars === n ? 'active' : ''}`}
                            onClick={() => setChunkChars(n)}
                          >
                            {n} 字
                          </button>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Real-time TOC preview */}
                  <div className="import-preview-box">
                    <div className="import-preview-head">
                      {txtPreview?.regexError ? (
                        <span style={{ color: 'var(--srs)' }}>{txtPreview.regexError}</span>
                      ) : (
                        <>
                          <span>
                            实时目录预览：共 <strong>{txtPreview?.chapters.length || 0}</strong> 章
                          </span>
                          {txtPreview?.usedFallbackSlice && txtMode === 'auto' && (
                            <span className="tag-chip srs">未发现章标题 · 已自动切片</span>
                          )}
                        </>
                      )}
                    </div>
                    {txtPreview && txtPreview.chapters.length > 0 && (
                      <div className="import-preview-list">
                        {txtPreview.chapters.slice(0, 6).map((c, idx) => (
                          <div key={idx} className="import-preview-row">
                            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {c.group ? `[${c.group}] ` : ''}
                              {c.title}
                            </span>
                            <span style={{ color: 'var(--muted)', flexShrink: 0, fontSize: 11.5 }}>
                              {c.paragraphs.reduce((a, p) => a + p.text.length, 0)} 字
                            </span>
                          </div>
                        ))}
                        {txtPreview.chapters.length > 6 && (
                          <div style={{ fontSize: 11.5, color: 'var(--muted)', paddingTop: 4 }}>
                            …… 及后续共 {txtPreview.chapters.length - 6} 章
                          </div>
                        )}
                      </div>
                    )}
                  </div>

                  {errorMsg && <p className="import-err">{errorMsg}</p>}
                  {busyMsg && <p className="import-busy">{busyMsg}</p>}

                  <button
                    type="button"
                    className="thumb-btn enrich-primary-btn"
                    style={{ width: '100%', marginTop: 12 }}
                    disabled={Boolean(busyMsg) || !txtPreview || txtPreview.chapters.length === 0}
                    onClick={handleConfirmTxt}
                  >
                    <Sparkles size={15} /> 确认导入（共 {txtPreview?.chapters.length || 0} 章）
                  </button>
                </>
              )}
            </>
          )}

          {/* === PDF MODE === */}
          {task.kind === 'pdf' && (
            <>
              <div style={{ fontSize: 13.5, fontWeight: 500, marginBottom: 8 }}>{task.file.name}</div>

              {pdfInspecting ? (
                <p style={{ color: 'var(--muted)', fontSize: 13.5, padding: '18px 0' }}>
                  正在快速检测 PDF 是否包含内嵌文字层…
                </p>
              ) : (
                pdfInfo && (
                  <>
                    <div
                      className={`inline-banner ${pdfInfo.isLikelyScanned ? '' : 'notice'}`}
                      style={{ marginBottom: 12, alignItems: 'flex-start' }}
                    >
                      <span style={{ display: 'inline-flex', gap: 6, alignItems: 'flex-start', lineHeight: 1.5 }}>
                        {pdfInfo.isLikelyScanned ? (
                          <AlertTriangle size={15} style={{ color: 'var(--srs)', flexShrink: 0, marginTop: 2 }} />
                        ) : (
                          <CheckCircle2 size={15} style={{ color: 'var(--success)', flexShrink: 0, marginTop: 2 }} />
                        )}
                        <span>
                          {pdfInfo.pageCount > 0 ? `共 ${pdfInfo.pageCount} 页 · ` : ''}
                          {pdfInfo.isLikelyScanned
                            ? `平均每页仅 ${pdfInfo.avgCharsPerPage} 字，疑似扫描版 PDF，推荐使用 MinerU 云端高精度识别。`
                            : `检测到内嵌文字层（约 ${pdfInfo.avgCharsPerPage} 字/页${pdfInfo.outlineCount > 0 ? ` · 含 ${pdfInfo.outlineCount} 项目录书签` : ''}），可直接本地秒提。`}
                        </span>
                      </span>
                    </div>

                    <div className="pdf-engine-grid">
                      <button
                        type="button"
                        className={`pdf-engine-card ${pdfEngine === 'local' ? 'active' : ''}`}
                        disabled={Boolean(busyMsg)}
                        onClick={() => setPdfEngine('local')}
                      >
                        <div className="pdf-engine-title">
                          <FileText size={15} /> 本地离线提取
                        </div>
                        <div className="pdf-engine-desc">免费零上传 · 适合文字版 PDF 与带书签电子书</div>
                      </button>

                      <button
                        type="button"
                        className={`pdf-engine-card ${pdfEngine === 'mineru' ? 'active' : ''}`}
                        disabled={Boolean(busyMsg)}
                        onClick={() => setPdfEngine('mineru')}
                      >
                        <div className="pdf-engine-title">
                          <Cloud size={15} /> MinerU 云端 OCR
                        </div>
                        <div className="pdf-engine-desc">
                          适合扫描版/双栏/公式 PDF · 超过 180 页自动分卷解析
                        </div>
                      </button>
                    </div>

                    {pdfEngine === 'mineru' && (
                      <div className="import-preview-box" style={{ marginTop: 12 }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                          <span style={{ fontSize: 12.5, fontWeight: 500 }}>MinerU 解析模型</span>
                          <div className="mode-seg">
                            <button
                              type="button"
                              className={mineruModel === 'vlm' ? 'active' : ''}
                              onClick={() => setMineruModel('vlm')}
                            >
                              VLM 精准（推荐）
                            </button>
                            <button
                              type="button"
                              className={mineruModel === 'pipeline' ? 'active' : ''}
                              onClick={() => setMineruModel('pipeline')}
                            >
                              Pipeline 轻量
                            </button>
                          </div>
                        </div>

                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 12.5 }}>
                          <span style={{ color: inlineMineruKey.trim() ? 'var(--success)' : 'var(--srs)' }}>
                            {inlineMineruKey.trim() ? '✓ 已配置 MinerU API Token' : '尚未配置 MinerU API Token'}
                          </span>
                          <button
                            type="button"
                            className="audio-btn"
                            style={{ height: 24, fontSize: 11.5 }}
                            onClick={() => setShowMineruKeyInput((v) => !v)}
                          >
                            {showMineruKeyInput ? '收起' : inlineMineruKey.trim() ? '更换 Token' : '填写 Token'}
                          </button>
                        </div>

                        {(showMineruKeyInput || !inlineMineruKey.trim()) && (
                          <input
                            className="field-input"
                            type="password"
                            style={{ marginTop: 8 }}
                            placeholder="粘贴你的 MinerU API Token (sk-...)"
                            value={inlineMineruKey}
                            onChange={(e) => setInlineMineruKey(e.target.value)}
                          />
                        )}
                      </div>
                    )}

                    {errorMsg && <p className="import-err">{errorMsg}</p>}
                    {busyMsg && <p className="import-busy">{busyMsg}</p>}

                    <div style={{ display: 'flex', gap: 8, marginTop: 14 }}>
                      {busyMsg ? (
                        <button
                          type="button"
                          className="thumb-btn"
                          style={{ width: '100%' }}
                          onClick={() => abortRef.current?.abort()}
                        >
                          取消解析
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="thumb-btn enrich-primary-btn"
                          style={{ width: '100%' }}
                          onClick={handleConfirmPdf}
                        >
                          <Sparkles size={15} />
                          {pdfEngine === 'mineru' ? '使用 MinerU 云端识别并入库' : '本地提取文字并入库'}
                        </button>
                      )}
                    </div>
                  </>
                )
              )}
            </>
          )}

          {/* === PASTE TEXT MODE === */}
          {task.kind === 'paste' && (
            <>
              <div style={{ marginBottom: 10 }}>
                <div className="sheet-section-label">文章标题（可选）</div>
                <input
                  className="field-input"
                  value={pasteTitle}
                  onChange={(e) => setPasteTitle(e.target.value)}
                  placeholder="留空将自动取第一行作为标题"
                />
              </div>
              <div style={{ marginBottom: 10 }}>
                <div className="sheet-section-label">粘贴中文正文或 Markdown 内容</div>
                <textarea
                  className="field-input"
                  rows={9}
                  style={{ resize: 'vertical', lineHeight: 1.6 }}
                  value={pasteText}
                  onChange={(e) => setPasteText(e.target.value)}
                  placeholder="把公众号文章、新闻、笔记或小说段落粘贴到这里，导入后即可像 EPUB 一样中英替换、点词发音与背词…"
                />
              </div>
              {errorMsg && <p className="import-err">{errorMsg}</p>}
              {busyMsg && <p className="import-busy">{busyMsg}</p>}
              <button
                type="button"
                className="thumb-btn enrich-primary-btn"
                style={{ width: '100%', marginTop: 4 }}
                disabled={Boolean(busyMsg) || pasteText.trim().length < 20}
                onClick={handleConfirmPaste}
              >
                <Sparkles size={15} /> 导入并开始融词阅读（{pasteText.trim().length} 字）
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
