import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Download, Eye, EyeOff, PlugZap, Trash2, Upload, X, XCircle } from 'lucide-react';
import { testApiConnection } from '../lib/annotator';
import { clearCachedAudioClips, countCachedAudioClips } from '../lib/audio';
import { useBackHandler } from '../lib/backHandler';
import { exportProgressBackup, importProgressBackup, type ProgressBackup } from '../lib/db';
import type {
  ApiProtocol,
  AutoPronounceMode,
  FontFamilyMode,
  PageMarginMode,
  ReaderSettings,
  ThemeMode,
  VocabTierFilter,
} from '../lib/types';

type SettingsTab = 'reading' | 'vocab' | 'data';

interface Props {
  open: boolean;
  openContext?: 'shelf' | 'reader';
  settings: ReaderSettings;
  onChange: (next: ReaderSettings) => void;
  onProgressImported: () => void;
  onClose: () => void;
}

export function SettingsSheet({ open, openContext, settings, onChange, onProgressImported, onClose }: Props) {
  const [activeTab, setActiveTab] = useState<SettingsTab>('reading');
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [cachedAudioCount, setCachedAudioCount] = useState(0);
  const [backupMsg, setBackupMsg] = useState('');
  const [showApiKey, setShowApiKey] = useState(false);
  const [showMineruKey, setShowMineruKey] = useState(false);
  const importRef = useRef<HTMLInputElement>(null);

  useBackHandler(open, onClose);

  useEffect(() => {
    if (open) {
      setTestResult(null);
      setBackupMsg('');
      setShowApiKey(false);
      setShowMineruKey(false);
      countCachedAudioClips().then(setCachedAudioCount).catch(() => {});
    }
  }, [open, openContext]);

  if (!open) return null;

  const update = (patch: Partial<ReaderSettings>) => onChange({ ...settings, ...patch });
  const apiUnconfigured = !settings.apiKey.trim();

  const handleTestApi = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      const res = await testApiConnection(settings);
      setTestResult({ ok: res.ok, message: res.message });
    } finally {
      setTesting(false);
    }
  };

  const handleClearAudioCache = async () => {
    if (!window.confirm(`确定清理已缓存的 ${cachedAudioCount} 条离线发音吗？后续点播会重新在线获取。`)) {
      return;
    }
    await clearCachedAudioClips();
    setCachedAudioCount(0);
    setBackupMsg('已清空离线发音缓存');
  };

  const handleExportBackup = async () => {
    setBackupMsg('');
    try {
      const data = await exportProgressBackup();
      const jsonStr = JSON.stringify(data, null, 2);
      const filename = `lexiread-progress-${new Date().toISOString().slice(0, 10)}.json`;
      const blob = new Blob([jsonStr], { type: 'application/json' });

      const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
      const file = new File([blob], filename, { type: 'application/json' });
      if (nav.share && nav.canShare?.({ files: [file] })) {
        await nav.share({ title: '词阅学习进度备份', files: [file] });
        setBackupMsg(`已导出 ${data.mastery.length} 条词汇记录`);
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

      try {
        await navigator.clipboard.writeText(jsonStr);
        setBackupMsg(`已导出 ${data.mastery.length} 条记录（并已复制 JSON 到剪贴板）`);
      } catch {
        setBackupMsg(`已导出 ${data.mastery.length} 条词汇记录 -> ${filename}`);
      }
    } catch (err) {
      setBackupMsg(`导出失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleImportFile = async (file: File) => {
    setBackupMsg('');
    try {
      const obj = JSON.parse(await file.text()) as ProgressBackup;
      if (obj.format !== 'lexiread-progress-v1' && !Array.isArray(obj.mastery)) {
        throw new Error('不是有效的词阅进度备份文件');
      }
      const res = await importProgressBackup(obj);
      onProgressImported();
      setBackupMsg(`导入成功：合并 ${res.wordsMerged} 个词汇状态，更新 ${res.booksUpdated} 本书进度`);
    } catch (err) {
      setBackupMsg(`导入失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div
        className="sheet-panel"
        style={{ minHeight: 'min(440px, 70dvh)', maxHeight: '84dvh' }}
        role="dialog"
        aria-modal="true"
        aria-label="阅读与词汇设置"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sheet-handle-bar">
          <div className="sheet-handle" />
        </div>

        <div className="sheet-fixed-head">
          <h2 style={{ margin: 0, fontSize: 16, fontWeight: 500 }}>设置</h2>
          <button type="button" className="icon-btn ghost" onClick={onClose} aria-label="关闭">
            <X size={18} />
          </button>
        </div>

        <div className="sheet-tabs-bar">
          <div className="mode-seg" style={{ width: '100%', display: 'grid', gridTemplateColumns: '1fr 1fr 1fr' }}>
            <button
              type="button"
              className={activeTab === 'reading' ? 'active' : ''}
              onClick={() => setActiveTab('reading')}
            >
              阅读
            </button>
            <button
              type="button"
              className={activeTab === 'vocab' ? 'active' : ''}
              onClick={() => setActiveTab('vocab')}
            >
              背词
            </button>
            <button
              type="button"
              className={activeTab === 'data' ? 'active' : ''}
              onClick={() => setActiveTab('data')}
            >
              接口与数据
              {apiUnconfigured && <span className="tab-dot" title="尚未配置 LLM API Key" />}
            </button>
          </div>
        </div>

        <div className="sheet-body" style={{ paddingTop: 4 }}>
          {/* === TAB 1: READING === */}
          {activeTab === 'reading' && (
            <>
              <div className="setting-row">
                <span>纸面主题</span>
                <div className="theme-swatches">
                  {(
                    [
                      ['paper', '暖纸'],
                      ['white', '素白'],
                      ['green', '护眼'],
                      ['dark', '暗墨'],
                    ] as [ThemeMode, string][]
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      className={`swatch-btn ${settings.theme === id ? 'active' : ''}`}
                      onClick={() => update({ theme: id })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="setting-row">
                <span>正文字体</span>
                <div className="mode-seg">
                  {(
                    [
                      ['serif', '宋体'],
                      ['sans', '黑体'],
                      ['kai', '楷体'],
                    ] as [FontFamilyMode, string][]
                  ).map(([f, lbl]) => (
                    <button
                      key={f}
                      type="button"
                      className={settings.fontFamily === f ? 'active' : ''}
                      onClick={() => update({ fontFamily: f })}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              <div className="setting-row">
                <span>正文字号 ({settings.fontSize}px)</span>
                <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => update({ fontSize: Math.max(15, settings.fontSize - 1) })}
                  >
                    A-
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    onClick={() => update({ fontSize: Math.min(24, settings.fontSize + 1) })}
                  >
                    A+
                  </button>
                </div>
              </div>

              <div className="setting-row">
                <span>正文行距</span>
                <div className="mode-seg">
                  {(
                    [
                      [1.68, '紧凑'],
                      [1.88, '舒适'],
                      [2.12, '宽松'],
                    ] as [number, string][]
                  ).map(([lh, lbl]) => (
                    <button
                      key={lh}
                      type="button"
                      className={Math.abs(settings.lineHeight - lh) < 0.08 ? 'active' : ''}
                      onClick={() => update({ lineHeight: lh })}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              <div className="setting-row">
                <span>页面边距</span>
                <div className="mode-seg">
                  {(
                    [
                      ['narrow', '窄'],
                      ['normal', '中'],
                      ['wide', '宽'],
                    ] as [PageMarginMode, string][]
                  ).map(([pm, lbl]) => (
                    <button
                      key={pm}
                      type="button"
                      className={settings.pageMargin === pm ? 'active' : ''}
                      onClick={() => update({ pageMargin: pm })}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>

              <div className="setting-row" style={{ borderBottom: 'none' }}>
                <div>
                  <div>点击屏幕上下区域平滑翻屏</div>
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>点中间呼出工具栏，点上下边缘单手翻阅</div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.tapToScroll}
                  onChange={(e) => update({ tapToScroll: e.target.checked })}
                  style={{ width: 18, height: 18, accentColor: 'var(--accent)' }}
                />
              </div>
            </>
          )}

          {/* === TAB 2: VOCAB & AUDIO === */}
          {activeTab === 'vocab' && (
            <>
              <div className="setting-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
                <div>
                  <div>点词自动发音</div>
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>点开半屏词卡时是否主动播报英文发音</div>
                </div>
                <div className="mode-seg" style={{ width: '100%', display: 'grid', gridTemplateColumns: '1fr 1fr 1fr' }}>
                  {(
                    [
                      ['off', '关闭'],
                      ['uk', '英音'],
                      ['us', '美音'],
                    ] as [AutoPronounceMode, string][]
                  ).map(([mode, label]) => (
                    <button
                      key={mode}
                      type="button"
                      className={settings.autoPronounce === mode ? 'active' : ''}
                      onClick={() => update({ autoPronounce: mode })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="setting-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span>考研词库难度档位</span>
                  <span style={{ fontSize: 12, color: 'var(--muted)' }}>
                    {settings.vocabTier === 'all' ? '4,799 词' : settings.vocabTier === 'core' ? '2,529 词' : '1,177 词'}
                  </span>
                </div>
                <div className="mode-seg" style={{ width: '100%', display: 'grid', gridTemplateColumns: '1fr 1fr 1fr' }}>
                  {(
                    [
                      ['all', '全量·打基础'],
                      ['core', '核心·去中高考'],
                      ['advanced', '高阶·冲刺'],
                    ] as [VocabTierFilter, string][]
                  ).map(([t, label]) => (
                    <button
                      key={t}
                      type="button"
                      className={settings.vocabTier === t ? 'active' : ''}
                      onClick={() => update({ vocabTier: t })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="setting-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <span>每章默认融入词数</span>
                  <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                    <button
                      type="button"
                      className="icon-btn"
                      style={{ height: 28, minWidth: 28, padding: '0 8px' }}
                      onClick={() => update({ targetWordsPerChapter: Math.max(6, settings.targetWordsPerChapter - 2) })}
                    >
                      -
                    </button>
                    <span style={{ minWidth: 46, textAlign: 'center', fontWeight: 500, color: 'var(--accent)' }}>
                      {settings.targetWordsPerChapter} 词
                    </span>
                    <button
                      type="button"
                      className="icon-btn"
                      style={{ height: 28, minWidth: 28, padding: '0 8px' }}
                      onClick={() => update({ targetWordsPerChapter: Math.min(50, settings.targetWordsPerChapter + 2) })}
                    >
                      +
                    </button>
                  </div>
                </div>
                <input
                  type="range"
                  min={6}
                  max={50}
                  step={2}
                  value={settings.targetWordsPerChapter}
                  onChange={(e) => update({ targetWordsPerChapter: Number(e.target.value) })}
                  style={{ width: '100%', accentColor: 'var(--accent)' }}
                />
              </div>

              <div className="setting-row">
                <div>
                  <div>已掌握词保留淡色显示</div>
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>关闭则已掌握词自动还原回纯中文</div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.showMasteredMuted}
                  onChange={(e) => update({ showMasteredMuted: e.target.checked })}
                  style={{ width: 18, height: 18, accentColor: 'var(--accent)' }}
                />
              </div>

              <div className="setting-row" style={settings.autoAnnotate ? undefined : { borderBottom: 'none' }}>
                <div>
                  <div>自动按需标注 + 艾宾浩斯复现</div>
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                    读完自动记入复习队列（隔 2 / 5 / 12 章复现），并静默预标后续章节
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={settings.autoAnnotate}
                  onChange={(e) => update({ autoAnnotate: e.target.checked })}
                  style={{ width: 18, height: 18, accentColor: 'var(--accent)' }}
                />
              </div>

              {settings.autoAnnotate && (
                <div className="setting-row" style={{ borderBottom: 'none' }}>
                  <span>后台静默预标章数</span>
                  <div className="mode-seg">
                    {[1, 2, 3, 4].map((n) => (
                      <button
                        key={n}
                        type="button"
                        className={settings.lookaheadCount === n ? 'active' : ''}
                        onClick={() => update({ lookaheadCount: n })}
                      >
                        {n} 章
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}

          {/* === TAB 3: API & DATA === */}
          {activeTab === 'data' && (
            <>
              <div style={{ paddingTop: 10, paddingBottom: 12, borderBottom: '1px solid var(--hairline)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <span className="sheet-section-label" style={{ margin: 0 }}>LLM 模型与接口配置</span>
                  <div className="mode-seg">
                    {(
                      [
                        ['responses', 'Responses'],
                        ['chat', 'Chat Completions'],
                      ] as [ApiProtocol, string][]
                    ).map(([p, lbl]) => (
                      <button
                        key={p}
                        type="button"
                        className={settings.apiProtocol === p ? 'active' : ''}
                        onClick={() => update({ apiProtocol: p })}
                      >
                        {lbl}
                      </button>
                    ))}
                  </div>
                </div>

                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  <input
                    className="field-input"
                    placeholder="API Base URL（如 https://api.openai.com/v1 或 https://api.deepseek.com/v1）"
                    value={settings.apiBaseUrl}
                    onChange={(e) => update({ apiBaseUrl: e.target.value })}
                  />
                  <input
                    className="field-input"
                    placeholder="模型名称（如 gpt-4o-mini、deepseek-chat、gemini-2.5-flash）"
                    value={settings.apiModel}
                    onChange={(e) => update({ apiModel: e.target.value })}
                  />
                  <div className="password-field-wrap">
                    <input
                      className="field-input"
                      type={showApiKey ? 'text' : 'password'}
                      placeholder="LLM API Key"
                      value={settings.apiKey}
                      onChange={(e) => update({ apiKey: e.target.value })}
                    />
                    <button
                      type="button"
                      className="password-eye-btn"
                      aria-label={showApiKey ? '隐藏 API Key' : '显示 API Key'}
                      onClick={() => setShowApiKey((v) => !v)}
                    >
                      {showApiKey ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                    <button
                      type="button"
                      className="icon-btn primary"
                      disabled={testing}
                      onClick={handleTestApi}
                    >
                      <PlugZap size={14} /> {testing ? '测试中…' : '测试连接'}
                    </button>
                    {testResult && (
                      <span
                        style={{
                          fontSize: 12,
                          color: testResult.ok ? 'var(--success)' : 'var(--srs)',
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 4,
                          flex: 1,
                        }}
                      >
                        {testResult.ok ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
                        {testResult.message}
                      </span>
                    )}
                  </div>
                </div>
              </div>

              <div style={{ paddingTop: 12, paddingBottom: 12, borderBottom: '1px solid var(--hairline)' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 6 }}>
                  <span className="sheet-section-label" style={{ margin: 0 }}>MinerU 云端扫描版 PDF 解析（可选）</span>
                  <span style={{ fontSize: 11.5, color: settings.mineruApiKey ? 'var(--success)' : 'var(--muted)' }}>
                    {settings.mineruApiKey ? '已配置' : '未配置'}
                  </span>
                </div>
                <div className="password-field-wrap">
                  <input
                    className="field-input"
                    type={showMineruKey ? 'text' : 'password'}
                    placeholder="填入 MinerU API Token（mineru.net 个人中心获取）"
                    value={settings.mineruApiKey}
                    onChange={(e) => update({ mineruApiKey: e.target.value })}
                  />
                  <button
                    type="button"
                    className="password-eye-btn"
                    aria-label={showMineruKey ? '隐藏 Token' : '显示 Token'}
                    onClick={() => setShowMineruKey((v) => !v)}
                  >
                    {showMineruKey ? <EyeOff size={15} /> : <Eye size={15} />}
                  </button>
                </div>
                <p style={{ fontSize: 11.5, color: 'var(--muted)', margin: '5px 0 0', lineHeight: 1.5 }}>
                  导入扫描版或复杂排版 PDF 时自动调用 MinerU v4 高精度识别，超 180 页自动分卷。
                </p>
              </div>

              <div style={{ paddingTop: 12 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 }}>
                  <span className="sheet-section-label" style={{ margin: 0 }}>进度备份与离线音频</span>
                  <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>已缓存 {cachedAudioCount} 条发音</span>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button type="button" className="icon-btn" onClick={handleExportBackup}>
                    <Download size={14} /> 导出学习进度
                  </button>
                  <button type="button" className="icon-btn" onClick={() => importRef.current?.click()}>
                    <Upload size={14} /> 导入学习进度
                  </button>
                  {cachedAudioCount > 0 && (
                    <button type="button" className="icon-btn" onClick={handleClearAudioCache}>
                      <Trash2 size={14} /> 清空音频缓存
                    </button>
                  )}
                </div>
                {backupMsg && (
                  <p style={{ fontSize: 12, color: 'var(--accent)', margin: '8px 0 0' }}>{backupMsg}</p>
                )}
                <input
                  ref={importRef}
                  type="file"
                  accept=".json,application/json"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleImportFile(f);
                    e.target.value = '';
                  }}
                />
                <p style={{ fontSize: 11.5, color: 'var(--muted)', margin: '14px 0 2px', textAlign: 'center' }}>
                  词阅 · LexiRead v1.4 · 密钥仅保存在当前设备
                </p>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
