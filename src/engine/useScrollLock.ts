import { useEffect, useLayoutEffect } from 'react';

export interface ScrollLockPanelRef { readonly current: HTMLElement | null }
type InlineValue = { value: string; priority: string };
type Lock = { panel?: ScrollLockPanelRef };
const locks = new Map<symbol, Lock>();
const overflowProperties = ['overflow', 'overflow-x', 'overflow-y', 'overscroll-behavior', 'overscroll-behavior-x', 'overscroll-behavior-y'];
let releasePage: (() => void) | undefined;
const useBrowserLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/** Restore our properties exactly while preserving unrelated inline edits made during the lock. */
function saveStyle(element: HTMLElement, managed: string[]): () => void {
  const original = element.getAttribute('style');
  const foreign = () => new Map(Array.from(element.style).filter((key) => !managed.includes(key)).map((key) => [key, { value: element.style.getPropertyValue(key), priority: element.style.getPropertyPriority(key) }]));
  const before = foreign();
  return () => {
    const after = foreign(), updates = new Map<string, InlineValue>();
    for (const [key, value] of after) if (before.get(key)?.value !== value.value || before.get(key)?.priority !== value.priority) updates.set(key, value);
    const removed = [...before.keys()].filter((key) => !after.has(key));
    if (original === null) element.removeAttribute('style'); else element.setAttribute('style', original);
    for (const key of removed) element.style.removeProperty(key);
    for (const [key, value] of updates) element.style.setProperty(key, value.value, value.priority);
  };
}

function topPanel(): HTMLElement | null {
  return [...locks.values()].at(-1)?.panel?.current ?? null;
}

function elementAt(target: EventTarget | null): Element | null {
  return target instanceof Element ? target : target instanceof Node ? target.parentElement : null;
}

/** Allow only a scrollable ancestor within the active panel that can consume this direction. */
function canConsume(target: EventTarget | null, dx: number, dy: number): boolean {
  const panel = topPanel(), element = elementAt(target);
  if (!panel || !element || !panel.contains(element)) return false;
  for (let current: Element | null = element; current && panel.contains(current); current = current.parentElement) {
    const style = getComputedStyle(current);
    if (dy && /^(auto|scroll|overlay)$/.test(style.overflowY) && current.scrollHeight > current.clientHeight + 1 && (dy < 0 ? current.scrollTop > 0 : current.scrollTop + current.clientHeight < current.scrollHeight - 1)) return true;
    if (dx && /^(auto|scroll|overlay)$/.test(style.overflowX) && current.scrollWidth > current.clientWidth + 1 && (dx < 0 ? current.scrollLeft > 0 : current.scrollLeft + current.clientWidth < current.scrollWidth - 1)) return true;
    if (current === panel) break;
  }
  return false;
}

function prevent(event: Event) { if (event.cancelable) event.preventDefault(); }

function lockPage(): () => void {
  const root = document.documentElement, body = document.body;
  const x = window.scrollX, y = window.scrollY, width = root.clientWidth, locationAtLock = window.location.href;
  const gutter = Math.max(0, window.innerWidth - width), padding = Number.parseFloat(getComputedStyle(body).paddingRight) || 0;
  const restoreRoot = saveStyle(root, [...overflowProperties, 'scrollbar-gutter']);
  if (gutter && typeof CSS !== 'undefined' && CSS.supports('scrollbar-gutter', 'stable') && !getComputedStyle(root).getPropertyValue('scrollbar-gutter').includes('stable')) root.style.setProperty('scrollbar-gutter', 'stable', 'important');
  root.style.setProperty('overflow', 'hidden', 'important'); root.style.setProperty('overscroll-behavior', 'none', 'important');
  const compensation = Math.max(0, root.clientWidth - width);
  const restoreBody = saveStyle(body, [...overflowProperties, ...(compensation ? ['padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left'] : [])]);
  // `hidden` would make body a new sticky scroll ancestor and move the anchored header off screen.
  body.style.setProperty('overflow', 'clip', 'important'); body.style.setProperty('overscroll-behavior', 'none', 'important');
  if (compensation) body.style.setProperty('padding-right', `${padding + compensation}px`, 'important');
  let touch: { x: number; y: number } | undefined;
  const wheel = (event: WheelEvent) => {
    if (event.ctrlKey) return; // Keep browser pinch/zoom available.
    if (!canConsume(event.target, event.deltaX, event.deltaY)) prevent(event);
  };
  const touchStart = (event: TouchEvent) => { touch = event.touches.length === 1 ? { x: event.touches[0].clientX, y: event.touches[0].clientY } : undefined; };
  const touchMove = (event: TouchEvent) => {
    if (event.touches.length !== 1 || !touch) return;
    const next = { x: event.touches[0].clientX, y: event.touches[0].clientY }, dx = touch.x - next.x, dy = touch.y - next.y;
    touch = next;
    if (!canConsume(event.target, dx, dy)) prevent(event);
  };
  const touchEnd = () => { touch = undefined; };
  const keydown = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
    const directions: Record<string, [number, number]> = { ArrowDown: [0, 1], ArrowUp: [0, -1], ArrowRight: [1, 0], ArrowLeft: [-1, 0], PageDown: [0, 1], PageUp: [0, -1], End: [0, 1], Home: [0, -1], ' ': [0, event.shiftKey ? -1 : 1] };
    const direction = directions[event.key]; if (!direction) return;
    const target = elementAt(event.target);
    // Disclosure menus do not trap focus: native text editing must work even after Tab leaves the panel.
    if (target?.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"])')) return;
    if (event.key === ' ' && target?.closest('button,a[href],summary,[role="button"]')) return;
    if (!canConsume(event.target, ...direction)) prevent(event);
  };
  document.addEventListener('wheel', wheel, { passive: false, capture: true });
  document.addEventListener('touchstart', touchStart, { passive: true, capture: true });
  document.addEventListener('touchmove', touchMove, { passive: false, capture: true });
  document.addEventListener('touchend', touchEnd, { passive: true, capture: true });
  document.addEventListener('touchcancel', touchEnd, { passive: true, capture: true });
  document.addEventListener('keydown', keydown);
  return () => {
    document.removeEventListener('wheel', wheel, true);
    document.removeEventListener('touchstart', touchStart, true);
    document.removeEventListener('touchmove', touchMove, true);
    document.removeEventListener('touchend', touchEnd, true);
    document.removeEventListener('touchcancel', touchEnd, true);
    document.removeEventListener('keydown', keydown);
    restoreBody(); restoreRoot();
    // Navigation owns the destination scroll; closing its old menu must not restore the source page offset.
    if (window.location.href === locationAtLock) window.scrollTo({ left: x, top: y, behavior: 'instant' });
  };
}

/** Ref-counted overlay lock. Pass the wrapper/panel whose internal scrolling remains available. */
export function useScrollLock(active: boolean, panelRef?: ScrollLockPanelRef): void {
  useBrowserLayoutEffect(() => {
    if (!active || typeof document === 'undefined') return;
    const token = Symbol('overlay-scroll-lock');
    locks.set(token, { panel: panelRef });
    if (locks.size === 1) releasePage = lockPage();
    return () => {
      locks.delete(token);
      if (!locks.size) { releasePage?.(); releasePage = undefined; }
    };
  }, [active, panelRef]);
}
