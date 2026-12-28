/**
 * Reusable vertical split-pane resizer for two-column Explorer views
 * (MQTT Monitor and Items Explorer).
 */
export function initSplitResizer({
  splitEl,
  resizerEl,
  storageKey,
  defaultWidth = 340,
  minWidth = 220,
  maxRatio = 0.65,
  onResizeEnd = null
}) {
  if (!splitEl || !resizerEl) return;

  const applyWidth = (px) => {
    splitEl.style.setProperty('--split-sidebar-width', `${Math.round(px)}px`);
  };

  const clampWidth = (px) => {
    const containerWidth = splitEl.clientWidth || 1000;
    const maxWidth = Math.max(minWidth, Math.floor(containerWidth * maxRatio));
    return Math.max(minWidth, Math.min(maxWidth, px));
  };

  // Restore saved width
  if (storageKey && typeof localStorage !== 'undefined') {
    try {
      const saved = parseInt(localStorage.getItem(storageKey), 10);
      if (!isNaN(saved) && saved >= minWidth) {
        applyWidth(saved);
      }
    } catch {
      // ignore storage errors
    }
  }

  let isDragging = false;
  let currentWidth = defaultWidth;

  const finishDrag = (e) => {
    if (!isDragging) return;
    isDragging = false;
    resizerEl.classList.remove('dragging');
    document.body.classList.remove('split-resizing');
    if (e && typeof resizerEl.releasePointerCapture === 'function') {
      try { resizerEl.releasePointerCapture(e.pointerId); } catch {}
    }
    if (storageKey && typeof localStorage !== 'undefined') {
      try { localStorage.setItem(storageKey, String(Math.round(currentWidth))); } catch {}
    }
    if (typeof onResizeEnd === 'function') onResizeEnd();
  };

  resizerEl.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    isDragging = true;
    resizerEl.classList.add('dragging');
    document.body.classList.add('split-resizing');
    if (typeof resizerEl.setPointerCapture === 'function') {
      try { resizerEl.setPointerCapture(e.pointerId); } catch {}
    }
    e.preventDefault();
  });

  resizerEl.addEventListener('pointermove', (e) => {
    if (!isDragging) return;
    const rect = splitEl.getBoundingClientRect();
    currentWidth = clampWidth(e.clientX - rect.left);
    applyWidth(currentWidth);
  });

  resizerEl.addEventListener('pointerup', finishDrag);
  resizerEl.addEventListener('pointercancel', finishDrag);

  // Double-click resets to default width
  resizerEl.addEventListener('dblclick', () => {
    currentWidth = defaultWidth;
    applyWidth(defaultWidth);
    if (storageKey && typeof localStorage !== 'undefined') {
      try { localStorage.removeItem(storageKey); } catch {}
    }
    if (typeof onResizeEnd === 'function') onResizeEnd();
  });

  // Keyboard accessibility (ArrowLeft / ArrowRight / Home)
  resizerEl.addEventListener('keydown', (e) => {
    const computed = parseInt(getComputedStyle(splitEl).getPropertyValue('--split-sidebar-width'), 10) || defaultWidth;
    let next = null;
    if (e.key === 'ArrowLeft') next = clampWidth(computed - 24);
    else if (e.key === 'ArrowRight') next = clampWidth(computed + 24);
    else if (e.key === 'Home') next = defaultWidth;
    if (next !== null) {
      e.preventDefault();
      currentWidth = next;
      applyWidth(next);
      if (storageKey && typeof localStorage !== 'undefined') {
        try { localStorage.setItem(storageKey, String(Math.round(next))); } catch {}
      }
      if (typeof onResizeEnd === 'function') onResizeEnd();
    }
  });
}

export default initSplitResizer;
