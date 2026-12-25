import { useEffect, useRef } from 'react';
import { Capacitor } from '@capacitor/core';

interface BackEntry {
  id: string;
  onBack: () => void;
  pushedHistory: boolean;
}

const backStack: BackEntry[] = [];
let nextId = 1;
let listenersInstalled = false;
let pendingHistoryPops = 0;
let historyPopScheduled = false;
let ignoringPopEvents = 0;

function scheduleHistoryPop(count: number) {
  if (count <= 0 || Capacitor.isNativePlatform()) return;
  pendingHistoryPops += count;
  if (historyPopScheduled) return;
  historyPopScheduled = true;
  queueMicrotask(() => {
    historyPopScheduled = false;
    const n = pendingHistoryPops;
    pendingHistoryPops = 0;
    if (n > 0) {
      ignoringPopEvents += 1;
      window.history.go(-n);
    }
  });
}

function pushOverlayHistory(id: string): boolean {
  if (Capacitor.isNativePlatform()) return false;
  if (pendingHistoryPops > 0) {
    // Reuse a pending pop slot instead of churning history stack
    pendingHistoryPops -= 1;
    return true;
  }
  try {
    window.history.pushState({ __lexireadOverlay: id }, '');
    return true;
  } catch {
    return false;
  }
}

function ensureGlobalListeners() {
  if (listenersInstalled || typeof window === 'undefined') return;
  listenersInstalled = true;

  if (!Capacitor.isNativePlatform()) {
    window.addEventListener('popstate', () => {
      if (ignoringPopEvents > 0) {
        ignoringPopEvents -= 1;
        return;
      }
      const top = backStack.pop();
      if (top) {
        // Browser already popped the history state for this overlay
        top.pushedHistory = false;
        top.onBack();
      }
    });
  }

  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.isComposing) return;
    if (backStack.length === 0) return;
    // Allow inputs inside modals to blur or cancel without double-triggering if already handled
    if (e.defaultPrevented) return;
    if (consumeTopBackHandler()) {
      e.preventDefault();
    }
  });
}

/**
 * Consume the topmost registered overlay back handler (LIFO).
 * Returns true if an overlay handled the back action, false if stack was empty.
 */
export function consumeTopBackHandler(): boolean {
  const top = backStack.pop();
  if (!top) return false;
  if (top.pushedHistory) {
    top.pushedHistory = false;
    scheduleHistoryPop(1);
  }
  top.onBack();
  return true;
}

/**
 * Register a modal/sheet/drawer onto the unified back-navigation stack.
 * Handles Android hardware/gesture back, mobile web popstate, and desktop Escape.
 */
export function useBackHandler(active: boolean, onBack: () => void) {
  const idRef = useRef<string | null>(null);
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;

  useEffect(() => {
    ensureGlobalListeners();
    if (!active) return;

    const id = `ov_${nextId++}`;
    idRef.current = id;
    const entry: BackEntry = {
      id,
      onBack: () => onBackRef.current(),
      pushedHistory: pushOverlayHistory(id),
    };
    backStack.push(entry);

    return () => {
      const idx = backStack.findIndex((e) => e.id === id);
      if (idx !== -1) {
        const [removed] = backStack.splice(idx, 1);
        if (removed.pushedHistory) {
          removed.pushedHistory = false;
          scheduleHistoryPop(1);
        }
      }
      if (idRef.current === id) {
        idRef.current = null;
      }
    };
  }, [active]);
}
