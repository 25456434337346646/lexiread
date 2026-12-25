import { useMemo, useState } from 'react';
import { ArrowLeft, Check, Eye, EyeOff, Star, Volume2 } from 'lucide-react';
import { playPronunciation } from '../lib/audio';
import { dictService } from '../lib/dict';
import type { MasteryStatus, WordMasteryRecord } from '../lib/types';

interface Props {
  masteryMap: Record<string, WordMasteryRecord>;
  onBack: () => void;
  onSetStatus: (lemma: string, next: MasteryStatus) => void;
}

export function VocabNotebook({ masteryMap, onBack, onSetStatus }: Props) {
  const [tab, setTab] = useState<'starred' | 'learning' | 'mastered'>('starred');
  const [maskCn, setMaskCn] = useState(false);
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [playingKey, setPlayingKey] = useState<string | null>(null);

  const list = useMemo(() => {
    return Object.values(masteryMap)
      .filter((r) => r.status === tab)
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt);
  }, [masteryMap, tab]);

  const counts = useMemo(() => {
    const c = { starred: 0, learning: 0, mastered: 0 };
    for (const r of Object.values(masteryMap)) {
      if (r.status === 'starred') c.starred++;
      else if (r.status === 'mastered') c.mastered++;
      else if (r.status === 'learning') c.learning++;
    }
    return c;
  }, [masteryMap]);

  const play = async (word: string, accent: 'uk' | 'us') => {
    const k = `${word}:${accent}`;
    setPlayingKey(k);
    try {
      await playPronunciation(word, accent);
    } finally {
      setPlayingKey(null);
    }
  };

  return (
    <div className="app-shell">
      <header className="topbar">
        <button type="button" className="icon-btn ghost" onClick={onBack}>
          <ArrowLeft size={18} /> 返回
        </button>
        <h1 className="topbar-title">我的词本</h1>
        <button
          type="button"
          className={`icon-btn ${maskCn ? 'primary' : ''}`}
          onClick={() => {
            setMaskCn((v) => !v);
            setRevealed({});
          }}
        >
          {maskCn ? <EyeOff size={15} /> : <Eye size={15} />} 自测
        </button>
      </header>

      <main className="shelf-main">
        <div className="mode-seg" style={{ width: '100%', display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', marginBottom: 16 }}>
          <button type="button" className={tab === 'starred' ? 'active' : ''} onClick={() => setTab('starred')}>
            生词本 ({counts.starred})
          </button>
          <button type="button" className={tab === 'learning' ? 'active' : ''} onClick={() => setTab('learning')}>
            遇见中 ({counts.learning})
          </button>
          <button type="button" className={tab === 'mastered' ? 'active' : ''} onClick={() => setTab('mastered')}>
            已掌握 ({counts.mastered})
          </button>
        </div>

        {list.length === 0 ? (
          <div className="shelf-hero" style={{ textAlign: 'center', padding: '36px 16px' }}>
            <p className="shelf-hero-desc" style={{ margin: 0 }}>
              {tab === 'starred'
                ? '还没有加入生词本的单词。阅读时点击英文词即可一键收藏。'
                : tab === 'mastered'
                  ? '标记「已掌握」的单词会归档到这里，后续章节将自动减少重复替换。'
                  : '阅读中点开查看过的单词会自动记录在这里。'}
            </p>
          </div>
        ) : (
          list.map((rec) => {
            const entry = dictService.resolve(rec.lemma);
            const hide = maskCn && !revealed[rec.lemma];
            return (
              <div
                key={rec.lemma}
                className="digest-card"
                onClick={() => {
                  if (maskCn) setRevealed((prev) => ({ ...prev, [rec.lemma]: !prev[rec.lemma] }));
                }}
              >
                <div className="digest-top">
                  <div className="digest-word-group">
                    <span className="digest-word">{rec.lemma}</span>
                    {entry?.phonetic && <span className="digest-phon">/{entry.phonetic}/</span>}
                    {entry && <span className="tag-chip">{entry.tierLabel}</span>}
                  </div>
                  <div className="audio-btns" onClick={(e) => e.stopPropagation()}>
                    <button
                      type="button"
                      className={`audio-btn ${playingKey === `${rec.lemma}:uk` ? 'playing' : ''}`}
                      onClick={() => play(rec.lemma, 'uk')}
                    >
                      <Volume2 size={13} /> 英
                    </button>
                    <button
                      type="button"
                      className={`audio-btn ${playingKey === `${rec.lemma}:us` ? 'playing' : ''}`}
                      onClick={() => play(rec.lemma, 'us')}
                    >
                      <Volume2 size={13} /> 美
                    </button>
                  </div>
                </div>

                {hide ? (
                  <p className="digest-line" style={{ color: 'var(--muted)', fontStyle: 'italic' }}>
                    轻点卡片核对释义与原句…
                  </p>
                ) : (
                  <>
                    <p className="digest-line" style={{ color: 'var(--ink)' }}>
                      {rec.lastContextMeaning || entry?.shortCn || '考研大纲词'}
                    </p>
                    {rec.lastQuote && <p className="digest-quote">❝ {rec.lastQuote} ❞</p>}
                  </>
                )}

                <div
                  style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 8 }}
                  onClick={(e) => e.stopPropagation()}
                >
                  <span style={{ fontSize: 11.5, color: 'var(--muted)' }}>
                    {rec.lastChapterTitle ? `最近见于 ${rec.lastChapterTitle}` : `已见 ${rec.seenCount} 次`}
                  </span>
                  <div style={{ display: 'flex', gap: 6 }}>
                    {rec.status !== 'mastered' && (
                      <button
                        type="button"
                        className="audio-btn"
                        onClick={() => onSetStatus(rec.lemma, 'mastered')}
                      >
                        <Check size={12} /> 掌握
                      </button>
                    )}
                    {rec.status !== 'starred' ? (
                      <button
                        type="button"
                        className="audio-btn"
                        onClick={() => onSetStatus(rec.lemma, 'starred')}
                      >
                        <Star size={12} /> 生词
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="audio-btn"
                        onClick={() => onSetStatus(rec.lemma, 'learning')}
                      >
                        移出
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </main>
    </div>
  );
}
