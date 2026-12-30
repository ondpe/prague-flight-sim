export interface FloatingPanelOptions {
  id: string;
  el: HTMLElement;
  /** Element used to initiate drag; defaults to `el` itself */
  dragHandle?: HTMLElement;
  /** 'box' changes width/height directly; 'scale' scales the whole widget proportionally */
  resizeMode: 'box' | 'scale';
  minWidth?: number;
  maxWidth?: number;
  minHeight?: number;
  maxHeight?: number;
  minScale?: number;
  maxScale?: number;
  onResize?: () => void;
}

interface SavedPanelState {
  left?: number;
  top?: number;
  width?: number;
  height?: number;
  scale?: number;
}

const STORAGE_KEY = 'sfs3d_ui_layout_v1';

interface RegisteredPanel {
  opts: FloatingPanelOptions;
  reset: () => void;
  clampToViewport: () => void;
}

const registry = new Map<string, RegisteredPanel>();

function loadAllSaved(): Record<string, SavedPanelState> {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, SavedPanelState>) : {};
  } catch {
    return {};
  }
}

function savePanelState(id: string, patch: SavedPanelState): void {
  try {
    const all = loadAllSaved();
    all[id] = { ...(all[id] ?? {}), ...patch };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // ignore storage quota / private mode
  }
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(target.closest('button, input, select, textarea, a, .ui-resize-handle'));
}

/**
 * Make any UI panel draggable & resizable with persistent layout and one-click reset.
 */
export function makeFloatingPanel(opts: FloatingPanelOptions): { reset: () => void } {
  const { el, id, resizeMode } = opts;
  const handle = opts.dragHandle ?? el;
  const minW = opts.minWidth ?? 220;
  const maxW = opts.maxWidth ?? 1200;
  const minH = opts.minHeight ?? 100;
  const maxH = opts.maxHeight ?? 900;
  const minScale = opts.minScale ?? 0.65;
  const maxScale = opts.maxScale ?? 1.75;

  el.classList.add('ui-floating-panel');
  handle.classList.add('ui-drag-handle');

  // Remove any previously attached resize handle (in case of re-init)
  el.querySelector(':scope > .ui-resize-handle')?.remove();
  const resizeHandle = document.createElement('div');
  resizeHandle.className = 'ui-resize-handle';
  resizeHandle.title = 'Tažením změnit velikost';
  el.appendChild(resizeHandle);

  let currentScale = 1;
  let hasCustomPos = false;

  const applyScale = (s: number) => {
    currentScale = Math.max(minScale, Math.min(maxScale, s));
    if (hasCustomPos) {
      el.style.transformOrigin = 'top left';
      el.style.transform = Math.abs(currentScale - 1) < 0.005 ? 'none' : `scale(${currentScale.toFixed(3)})`;
    } else if (el.id === 'instruments') {
      // Preserve centered bottom anchor when scaled without dragging
      el.style.transformOrigin = 'bottom center';
      el.style.transform =
        Math.abs(currentScale - 1) < 0.005
          ? ''
          : `translateX(-50%) scale(${currentScale.toFixed(3)})`;
    } else {
      el.style.transformOrigin = 'top left';
      el.style.transform = Math.abs(currentScale - 1) < 0.005 ? '' : `scale(${currentScale.toFixed(3)})`;
    }
  };

  const clampToViewport = () => {
    if (!hasCustomPos) return;
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 && rect.height === 0) return;
    const left = Math.max(6, Math.min(window.innerWidth - Math.min(rect.width, 120), rect.left));
    const top = Math.max(6, Math.min(window.innerHeight - 40, rect.top));
    el.style.left = `${Math.round(left)}px`;
    el.style.top = `${Math.round(top)}px`;
  };

  const applySaved = () => {
    const saved = loadAllSaved()[id];
    if (!saved) return;
    if (typeof saved.left === 'number' && typeof saved.top === 'number') {
      hasCustomPos = true;
      el.style.left = `${Math.round(Math.max(6, Math.min(window.innerWidth - 100, saved.left)))}px`;
      el.style.top = `${Math.round(Math.max(6, Math.min(window.innerHeight - 44, saved.top)))}px`;
      el.style.right = 'auto';
      el.style.bottom = 'auto';
      if (resizeMode === 'box') {
        el.style.transform = 'none';
      }
    }
    if (resizeMode === 'box') {
      if (typeof saved.width === 'number') {
        el.style.width = `${Math.round(Math.max(minW, Math.min(maxW, saved.width)))}px`;
      }
      if (typeof saved.height === 'number') {
        el.style.height = `${Math.round(Math.max(minH, Math.min(maxH, saved.height)))}px`;
      }
    } else if (typeof saved.scale === 'number') {
      applyScale(saved.scale);
    }
  };

  applySaved();

  // Dragging (pointer events with 4px movement threshold so normal clicks still work)
  let dragging = false;
  let dragStarted = false;
  let startX = 0;
  let startY = 0;
  let origLeft = 0;
  let origTop = 0;

  handle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || isInteractiveTarget(e.target)) return;
    // Don't start drag on canvas inside nav map
    if ((e.target as Element)?.tagName === 'CANVAS') return;
    dragging = true;
    dragStarted = false;
    startX = e.clientX;
    startY = e.clientY;
    const rect = el.getBoundingClientRect();
    origLeft = rect.left;
    origTop = rect.top;
  });

  window.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (!dragStarted) {
      if (Math.hypot(dx, dy) < 4) return;
      dragStarted = true;
      hasCustomPos = true;
      el.style.right = 'auto';
      el.style.bottom = 'auto';
      if (resizeMode === 'scale') {
        applyScale(currentScale);
      } else {
        el.style.transform = 'none';
      }
    }
    const rect = el.getBoundingClientRect();
    const maxL = Math.max(6, window.innerWidth - Math.min(rect.width, 120));
    const maxT = Math.max(6, window.innerHeight - 40);
    const nextL = Math.max(6, Math.min(maxL, origLeft + dx));
    const nextT = Math.max(6, Math.min(maxT, origTop + dy));
    el.style.left = `${Math.round(nextL)}px`;
    el.style.top = `${Math.round(nextT)}px`;
  });

  window.addEventListener('pointerup', () => {
    if (!dragging) return;
    dragging = false;
    if (dragStarted) {
      dragStarted = false;
      const rect = el.getBoundingClientRect();
      savePanelState(id, { left: Math.round(rect.left), top: Math.round(rect.top) });
    }
  });

  // Resizing via bottom-right corner handle
  let resizing = false;
  let rStartX = 0;
  let rStartY = 0;
  let rOrigW = 0;
  let rOrigH = 0;
  let rOrigScale = 1;

  resizeHandle.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    e.preventDefault();
    resizing = true;
    rStartX = e.clientX;
    rStartY = e.clientY;
    const rect = el.getBoundingClientRect();
    rOrigW = rect.width;
    rOrigH = rect.height;
    rOrigScale = currentScale;
    resizeHandle.setPointerCapture?.(e.pointerId);
  });

  window.addEventListener('pointermove', (e) => {
    if (!resizing) return;
    const dx = e.clientX - rStartX;
    const dy = e.clientY - rStartY;
    if (resizeMode === 'box') {
      const nextW = Math.max(minW, Math.min(Math.min(maxW, window.innerWidth - 16), rOrigW + dx));
      const nextH = Math.max(minH, Math.min(Math.min(maxH, window.innerHeight - 16), rOrigH + dy));
      el.style.width = `${Math.round(nextW)}px`;
      el.style.height = `${Math.round(nextH)}px`;
      opts.onResize?.();
    } else {
      // Scale proportionally from horizontal/diagonal drag
      const baseSpan = Math.max(180, rOrigW / Math.max(0.5, rOrigScale));
      const delta = (dx * 0.75 + dy * 0.45) / baseSpan;
      applyScale(rOrigScale + delta);
      opts.onResize?.();
    }
  });

  window.addEventListener('pointerup', () => {
    if (!resizing) return;
    resizing = false;
    if (resizeMode === 'box') {
      const rect = el.getBoundingClientRect();
      savePanelState(id, { width: Math.round(rect.width), height: Math.round(rect.height) });
    } else {
      savePanelState(id, { scale: Number(currentScale.toFixed(3)) });
    }
    opts.onResize?.();
  });

  const reset = () => {
    hasCustomPos = false;
    currentScale = 1;
    el.style.left = '';
    el.style.top = '';
    el.style.right = '';
    el.style.bottom = '';
    el.style.width = '';
    el.style.height = '';
    el.style.transform = '';
    el.style.transformOrigin = '';
    opts.onResize?.();
  };

  registry.set(id, { opts, reset, clampToViewport });
  return { reset };
}

/** Reset all floating UI panels back to their default positions and sizes */
export function resetAllFloatingPanels(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
  } catch {
    // ignore
  }
  for (const item of registry.values()) {
    item.reset();
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('resize', () => {
    for (const item of registry.values()) {
      item.clampToViewport();
    }
  });
}
