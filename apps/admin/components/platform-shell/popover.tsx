'use client';
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cx } from '@/components/ui';

/**
 * A panel that opens under its trigger (notifications, health, date range). Rendered in a portal with fixed
 * coordinates so the sticky, blurred header cannot clip it, and kept inside the viewport on phones.
 * Escape closes and returns focus to the trigger; a click outside closes; Tab moves through the panel and
 * closes it when focus leaves.
 */
export function Popover({
  trigger,
  label,
  children,
  width = 360,
  triggerClassName,
  open: controlled,
  onOpenChange,
  panelClassName,
}: {
  trigger: ReactNode;
  /** Accessible name of the trigger (and the panel). */
  label: string;
  children: ReactNode | ((close: () => void) => ReactNode);
  width?: number;
  triggerClassName?: string;
  open?: boolean;
  onOpenChange?: (o: boolean) => void;
  panelClassName?: string;
}) {
  const [own, setOwn] = useState(false);
  const open = controlled ?? own;
  const setOpen = useCallback((o: boolean) => (onOpenChange ? onOpenChange(o) : setOwn(o)), [onOpenChange]);
  const btn = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null);
  const id = useId();

  const place = useCallback(() => {
    const r = btn.current?.getBoundingClientRect();
    if (!r) return;
    const vw = document.documentElement.clientWidth;
    const w = Math.min(width, vw - 16);
    const left = Math.max(8, Math.min(vw - w - 8, r.right - w));
    setPos({ top: r.bottom + 8, left, width: w });
  }, [width]);

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }
    place();
    const outside = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!panel.current?.contains(t) && !btn.current?.contains(t)) setOpen(false);
    };
    window.addEventListener('resize', place);
    document.addEventListener('mousedown', outside);
    return () => {
      window.removeEventListener('resize', place);
      document.removeEventListener('mousedown', outside);
    };
  }, [open, place, setOpen]);

  // Focus the panel itself (not its first button) so a screen reader announces it and arrow/Tab start at the top.
  useEffect(() => {
    if (open && pos) panel.current?.focus({ preventScroll: true });
  }, [open, pos]);

  const close = useCallback(() => {
    setOpen(false);
    btn.current?.focus();
  }, [setOpen]);

  return (
    <>
      <button
        ref={btn}
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-haspopup="dialog"
        onClick={() => setOpen(!open)}
        className={triggerClassName}
      >
        {trigger}
      </button>
      {open &&
        pos &&
        createPortal(
          <div
            ref={panel}
            id={id}
            role="dialog"
            aria-label={label}
            tabIndex={-1}
            style={{ position: 'fixed', top: pos.top, left: pos.left, width: pos.width }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                close();
              }
            }}
            onBlur={(e) => {
              const next = e.relatedTarget as Node | null;
              if (next && !panel.current?.contains(next) && !btn.current?.contains(next)) setOpen(false);
            }}
            className={cx('ps-drop z-50 max-h-[min(36rem,calc(100dvh-5rem))] overflow-y-auto rounded-xl bg-white text-sm text-ps-text shadow-ps-float outline-none', panelClassName)}
          >
            {typeof children === 'function' ? children(close) : children}
          </div>,
          document.body,
        )}
    </>
  );
}
