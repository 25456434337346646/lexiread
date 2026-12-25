import { useEffect, useRef, useState } from 'react';
import { Check, Star, Volume2, X } from 'lucide-react';
import { playPronunciation, speakSentence } from '../lib/audio';
import { useBackHandler } from '../lib/backHandler';
import type { AccentType, MasteryStatus, VocabAnnotation } from '../lib/types';

interface Props {
  annot: VocabAnnotation | null;
  status: MasteryStatus;
  seenCount: number;
  externalPlaying?: AccentType | null;
  onClose: () => void;
  onSetStatus: (lemma: string, next: MasteryStatus) => void;
}

export function WordSheet({ annot, status, seenCount, externalPlaying, onClose, onSetStatus }: Props) {
  const [playing, setPlaying] = useState<string | null>(null);
  const [dragY, setDragY] = useState(0);
  const [isDragging, setIsDragging] = useState(false);

  const bodyRef = useRef<HTMLDivElement>(null);
  const dragStartYRef = useRef(0);
  const dragStartTimeRef = useRef(0);
  const canDragRef = useRef(false);
  const startedOnHandleRef = useRef(false);

  useBackHandler(Boolean(annot), onClose);

  useEffect(() => {
    setPlaying(null);
    setDragY(0);
    setIsDragging(false);
    canDragRef.current = false;
  }, [annot]);

  if (!annot) return null;

  const activePlaying = playing ?? externalPlaying ?? null;

  const handlePlay = async (accent: AccentType) => {
    setPlaying(accent);
    try {
      await playPronunciation(annot.lemma, accent);
    } finally {
      setPlaying((cur) => (cur === accent ? null : cur));
    }
  };

  const toggleMastered = () => {
    onSetStatus(annot.lemma, status === 'mastered' ? 'learning' : 'mastered');
  };

  const toggleStarred = () => {
    onSetStatus(annot.lemma, status === 'starred' ? 'learning' : 'starred');
  };

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    if (e.touches.length !== 1) return;
    const target = e.target as HTMLElement | null;
    const onHandle = Boolean(target?.closest('.sheet-handle-bar, .sheet-word-head'));
    startedOnHandleRef.current = onHandle;
    const atScrollTop = !bodyRef.current || bodyRef.current.scrollTop <= 0;
    canDragRef.current = onHandle || atScrollTop;
    dragStartYRef.current = e.touches[0].clientY;
    dragStartTimeRef.current = Date.now();
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLDivElement>) => {
    if (!canDragRef.current || e.touches.length !== 1) return;
    const dy = e.touches[0].clientY - dragStartYRef.current;
    if (dy <= 0) {
      if (!isDragging) {
        canDragRef.current = false;
      } else {
        setDragY(0);
      }
      return;
    }
    if (!startedOnHandleRef.current && bodyRef.current && bodyRef.current.scrollTop > 0) {
      canDragRef.current = false;
      return;
    }
    if (dy > 6) {
      setIsDragging(true);
      setDragY(dy);
    }
  };

  const handleTouchEnd = () => {
    canDragRef.current = false;
    if (!isDragging) return;
    const dt = Math.max(1, Date.now() - dragStartTimeRef.current);
    const vy = dragY / dt;
    const shouldDismiss = dragY > 72 || (dragY > 32 && vy > 0.45);
    setIsDragging(false);
    setDragY(0);
    if (shouldDismiss) {
      onClose();
    }
  };

  const backdropStyle =
    dragY > 0
      ? { opacity: Math.max(0.25, 1 - dragY / 360), transition: isDragging ? 'none' : 'opacity 180ms ease' }
      : undefined;

  const panelStyle: React.CSSProperties | undefined =
    dragY > 0
      ? {
          transform: `translateY(${dragY}px)`,
          transition: isDragging ? 'none' : 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)',
        }
      : undefined;

  return (
    <div className="sheet-backdrop" style={backdropStyle} onClick={onClose}>
      <div
        className="sheet-panel"
        style={panelStyle}
        role="dialog"
        aria-modal="true"
        aria-label={annot.lemma}
        onClick={(e) => e.stopPropagation()}
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
        onTouchCancel={handleTouchEnd}
      >
        <div className="sheet-handle-bar" style={{ touchAction: 'none' }}>
          <div className="sheet-handle" />
        </div>

        <div ref={bodyRef} className="sheet-body" style={{ overscrollBehavior: 'contain' }}>
          <div className="sheet-word-head">
            <div>
              <div className="sheet-word-title">{annot.lemma}</div>
              <div className="sheet-phon-row">
                {annot.phonetic && <span>/{annot.phonetic}/</span>}
                <span className="tag-chip">{annot.tier_label}</span>
                {seenCount > 1 && <span className="tag-chip srs">第 {seenCount} 次遇见</span>}
              </div>
            </div>

            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <div className="audio-btns">
                <button
                  type="button"
                  className={`audio-btn ${activePlaying === 'uk' ? 'playing' : ''}`}
                  onClick={() => handlePlay('uk')}
                  aria-label="英式发音"
                >
                  <Volume2 size={14} /> 英
                </button>
                <button
                  type="button"
                  className={`audio-btn ${activePlaying === 'us' ? 'playing' : ''}`}
                  onClick={() => handlePlay('us')}
                  aria-label="美式发音"
                >
                  <Volume2 size={14} /> 美
                </button>
              </div>
              <button type="button" className="icon-btn ghost" onClick={onClose} aria-label="关闭">
                <X size={18} />
              </button>
            </div>
          </div>

          <div className="sheet-section">
            <div className="sheet-section-label">本句语境 · 对应「{annot.cn_span}」</div>
            <p className="sheet-section-text" style={{ fontWeight: 500 }}>
              {annot.context_meaning}
            </p>
            {annot.dict_cn && annot.dict_cn !== annot.context_meaning && (
              <p className="sheet-section-text" style={{ fontSize: 13, color: 'var(--muted)', marginTop: 3 }}>
                大纲全义：{annot.dict_cn}
              </p>
            )}
          </div>

          {annot.memory_tip && (
            <div className="sheet-section">
              <div className="sheet-section-label">剧情助记</div>
              <p className="sheet-section-text">{annot.memory_tip}</p>
            </div>
          )}

          {(annot.root_short || annot.etymology) && (
            <div className="sheet-section">
              <div className="sheet-section-label">词根词源</div>
              {annot.root_short && (
                <p className="sheet-section-text" style={{ fontWeight: 500 }}>
                  {annot.root_short}
                </p>
              )}
              {annot.etymology && (
                <p className="sheet-section-text" style={{ fontSize: 13, color: 'var(--ink-secondary)', marginTop: 2 }}>
                  {annot.etymology}
                </p>
              )}
            </div>
          )}

          {annot.confusables && annot.confusables.length > 0 && (
            <div className="sheet-section">
              <div className="sheet-section-label">易混辨析</div>
              <p className="sheet-section-text" style={{ fontSize: 13.5 }}>
                {annot.confusables.map(([cw, cm]) => `${cw}（${cm}）`).join('；')}
              </p>
            </div>
          )}

          {annot.exam_example?.s && (
            <div className="sheet-section">
              <div className="sheet-section-label" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span>真题例句 {annot.exam_example.p ? `· ${annot.exam_example.p}` : ''}</span>
                <span className="audio-btns">
                  <button
                    type="button"
                    className="audio-btn"
                    style={{ height: 22, padding: '0 6px', fontSize: 11 }}
                    onClick={() => speakSentence(annot.exam_example!.s, 'uk')}
                  >
                    英读
                  </button>
                  <button
                    type="button"
                    className="audio-btn"
                    style={{ height: 22, padding: '0 6px', fontSize: 11 }}
                    onClick={() => speakSentence(annot.exam_example!.s, 'us')}
                  >
                    美读
                  </button>
                </span>
              </div>
              <p className="sheet-section-text" style={{ fontSize: 13.5 }}>
                {annot.exam_example.s}
              </p>
              {annot.exam_example.z && (
                <p className="sheet-section-text" style={{ fontSize: 13, color: 'var(--muted)', marginTop: 2 }}>
                  {annot.exam_example.z}
                </p>
              )}
            </div>
          )}
        </div>

        <div className="sheet-actions">
          <button
            type="button"
            className={`thumb-btn ${status === 'mastered' ? 'active-mastered' : ''}`}
            onClick={toggleMastered}
          >
            <Check size={16} />
            {status === 'mastered' ? '已掌握' : '标为已掌握'}
          </button>
          <button
            type="button"
            className={`thumb-btn ${status === 'starred' ? 'active-starred' : ''}`}
            onClick={toggleStarred}
          >
            <Star size={16} fill={status === 'starred' ? 'currentColor' : 'none'} />
            {status === 'starred' ? '已在生词本' : '加入生词本'}
          </button>
        </div>
      </div>
    </div>
  );
}
