"use client";
// Landing header: wordmark left; the Product dropdown and two links; the session slot (Sign in or the
// account menu) and one primary call to action on the right. Below 900px everything moves into a
// full-screen menu on a native <dialog> (focus stays inside, Escape closes, focus returns to Menu).
// The dropdown is a disclosure: Enter/Space/ArrowDown open it, arrows move, Escape closes, Tab leaves.
import Link from "next/link";
import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { NAV } from "./copy";

const navLink =
  "inline-flex min-h-11 items-center rounded-md px-3 text-small font-semibold text-ink transition-colors duration-150 ease-brand hover:bg-mist focus-ring";

export function Wordmark() {
  return (
    <Link href="/" aria-label="Workforce, home" className="flex min-h-11 shrink-0 items-center rounded-md focus-ring">
      <span className="text-[1.3125rem] font-semibold tracking-[-0.03em] text-ink">Workforce</span>
    </Link>
  );
}

function ProductMenu() {
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [open]);

  const items = () => Array.from(wrap.current?.querySelectorAll<HTMLAnchorElement>("[data-menu-item]") ?? []);
  const focusItem = (i: number) => {
    const list = items();
    list[(i + list.length) % list.length]?.focus();
  };

  const onButtonKey = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setOpen(true);
      requestAnimationFrame(() => focusItem(0));
    }
  };
  const onPanelKey = (e: KeyboardEvent) => {
    const list = items();
    const i = list.indexOf(document.activeElement as HTMLAnchorElement);
    if (e.key === "ArrowDown") {
      e.preventDefault();
      focusItem(i + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      focusItem(i - 1);
    } else if (e.key === "Escape") {
      setOpen(false);
      button.current?.focus();
    }
  };

  return (
    <div
      ref={wrap}
      className="relative"
      onBlur={(e) => {
        if (!wrap.current?.contains(e.relatedTarget as Node)) setOpen(false);
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) {
          setOpen(false);
          button.current?.focus();
        }
      }}
    >
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={onButtonKey}
        className={`${navLink} gap-1.5`}
      >
        {NAV.product}
        <svg aria-hidden viewBox="0 0 12 12" width="12" height="12" className={`transition-transform duration-200 ease-brand ${open ? "rotate-180" : ""}`}>
          <path d="M2.5 4.5 6 8l3.5-3.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      </button>
      <div
        id={panelId}
        hidden={!open}
        onKeyDown={onPanelKey}
        className="absolute left-0 top-[calc(100%+8px)] z-40 w-72 rounded-lg border border-line bg-paper p-2 shadow-md"
      >
        <ul className="flex flex-col">
          {NAV.productLinks.map((l) => (
            <li key={l.title}>
              <a
                data-menu-item
                href={l.href}
                onClick={() => setOpen(false)}
                className="group flex flex-col gap-0.5 rounded-md px-3 py-2.5 transition-colors duration-150 ease-brand hover:bg-mist focus-ring"
              >
                <span className="text-small font-semibold text-ink">{l.title}</span>
                <span className="text-caption text-ink-soft">{l.line}</span>
              </a>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function MobileMenu({ session, cta }: { session: ReactNode; cta: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  const show = () => {
    dialog.current?.showModal();
    setOpen(true);
  };
  const hide = () => dialog.current?.close();

  useEffect(() => {
    // Leaving the small-screen layout (rotation, resize) closes the menu.
    const mq = window.matchMedia("(min-width: 900px)");
    const onChange = () => mq.matches && dialog.current?.open && dialog.current.close();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);

  return (
    <>
      <button ref={opener} type="button" onClick={show} aria-expanded={open} aria-haspopup="dialog" className={`${navLink} min-[900px]:hidden`}>
        {NAV.menu}
      </button>
      <dialog
        ref={dialog}
        aria-label="Site menu"
        onClose={() => {
          setOpen(false);
          opener.current?.focus();
        }}
        onClick={(e) => {
          if ((e.target as HTMLElement).closest("a")) hide();
        }}
        className="m-0 h-dvh max-h-none w-screen max-w-none bg-paper p-0 text-ink backdrop:bg-transparent"
      >
        <div className="flex h-full flex-col px-6 pb-8">
          <div className="flex h-16 shrink-0 items-center justify-between">
            <Wordmark />
            <button type="button" onClick={hide} className={navLink} autoFocus>
              {NAV.close}
            </button>
          </div>
          <nav aria-label="Site" className="mt-6 flex flex-col">
            <p className="px-1 pb-2 text-caption font-semibold text-ink-soft">{NAV.product}</p>
            {NAV.productLinks.map((l) => (
              <a key={l.title} href={l.href} className="flex min-h-14 flex-col justify-center rounded-md border-b border-line px-1 py-3 focus-ring">
                <span className="text-h3 font-semibold">{l.title}</span>
                <span className="text-small text-ink-soft">{l.line}</span>
              </a>
            ))}
            {NAV.links.map((l) => (
              <a key={l.label} href={l.href} className="flex min-h-14 items-center rounded-md border-b border-line px-1 text-h3 font-semibold focus-ring">
                {l.label}
              </a>
            ))}
          </nav>
          <div className="mt-auto flex flex-col gap-3 pt-8 [&>*]:w-full">
            {cta}
            <div className="flex justify-center">{session}</div>
          </div>
        </div>
      </dialog>
    </>
  );
}

export function LandingHeader({ session, cta, mobileSession, mobileCta }: { session: ReactNode; cta: ReactNode; mobileSession: ReactNode; mobileCta: ReactNode }) {
  return (
    <header className="sticky top-0 z-30 h-16 shrink-0 border-b border-line bg-paper">
      <a href="#main" className="sr-only z-50 rounded-md bg-ink px-4 py-3 text-small font-semibold text-paper focus:not-sr-only focus:fixed focus:left-4 focus:top-3">
        Skip to content
      </a>
      <div className="mx-auto flex h-full w-full max-w-[1240px] items-center gap-2 px-5 sm:px-8">
        <Wordmark />
        {/* One group of four (Product, two links, Sign in or the account menu), then the call to action. */}
        <nav aria-label="Main" className="ml-6 hidden items-center gap-1 min-[900px]:flex">
          <ProductMenu />
          {NAV.links.map((l) => (
            <a key={l.label} href={l.href} className={navLink}>
              {l.label}
            </a>
          ))}
          {session}
        </nav>
        <div className="ml-auto hidden items-center min-[900px]:flex">{cta}</div>
        <div className="ml-auto min-[900px]:hidden">
          <MobileMenu session={mobileSession} cta={mobileCta} />
        </div>
      </div>
    </header>
  );
}
