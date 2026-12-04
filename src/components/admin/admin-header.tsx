"use client";
// Admin header: wordmark, nav, and the account dropdown. The dropdown works with the keyboard
// (Enter / Space / ArrowDown open it, Escape closes it and returns focus, Tab leaves it) and closes
// on an outside click.
import { ChevronDown, LayoutDashboard, LogOut } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { signOutAction } from "@/app/sign-in/actions";
import { initials } from "@/lib/admin/format";
import { focusRing, InitialsAvatar } from "./primitives";

export interface HeaderUser {
  name: string | null;
  email: string;
  image: string | null;
  /** "password": signed in with the admin password; Sign out ends that session (not a Google one). */
  via?: "google" | "password";
}

/** Ends the admin password session, then shows the password page again. */
async function passwordSignOut() {
  await fetch("/api/admin-session", { method: "DELETE", credentials: "same-origin" }).catch(() => null);
  // A full load, so no admin data stays in the client router cache.
  window.location.replace(new URL("/admin", window.location.origin));
}

export interface NavLink {
  href: string;
  label: string;
}

export const ADMIN_LINKS: NavLink[] = [
  { href: "/admin", label: "Overview" },
  { href: "/admin/candidates", label: "Candidates" },
];

export function AdminHeader({
  user,
  links = ADMIN_LINKS,
  activeHref,
  preview = false,
}: {
  user: HeaderUser;
  links?: NavLink[];
  /** Set by the dev preview; otherwise derived from the URL. */
  activeHref?: string;
  preview?: boolean;
}) {
  const pathname = usePathname();
  const isActive = (href: string) =>
    activeHref !== undefined ? activeHref === href : pathname === href || (href !== "/admin" && pathname.startsWith(`${href}/`));

  return (
    <header className="no-print sticky top-0 z-30 border-b border-line bg-paper/95 backdrop-blur-[2px] supports-[backdrop-filter]:bg-paper/85">
      <div className="mx-auto flex h-16 max-w-[1200px] items-center gap-3 px-4 sm:gap-8 sm:px-6 lg:px-10">
        <Link href={links[0].href} className={`flex min-h-11 shrink-0 items-center rounded-sm ${focusRing}`}>
          <span className="flex items-baseline gap-2">
            <span className="font-display text-xl font-medium tracking-tight text-ink">Workforce</span>
            <span className="hidden text-xs font-medium uppercase tracking-[0.14em] text-ink-soft sm:inline">Review</span>
          </span>
        </Link>
        <nav aria-label="Admin" className="flex h-full items-stretch gap-0 sm:gap-4">
          {links.map((l) => {
            const active = isActive(l.href);
            return (
              <Link
                key={l.href}
                href={l.href}
                aria-current={active ? "page" : undefined}
                className={`relative flex min-h-11 items-center px-2 text-sm font-medium transition-colors duration-150 ease-brand ${focusRing} ${
                  active ? "text-ink" : "text-ink-soft hover:text-ink"
                }`}
              >
                {l.label}
                <span
                  aria-hidden
                  className={`absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-coral transition-opacity duration-200 ease-brand ${active ? "opacity-100" : "opacity-0"}`}
                />
              </Link>
            );
          })}
        </nav>
        <div className="ml-auto">
          <AccountMenu user={user} preview={preview} />
        </div>
      </div>
    </header>
  );
}

function Avatar({ user }: { user: HeaderUser }) {
  const [broken, setBroken] = useState(false);
  if (user.image && !broken) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- small remote avatar, no optimisation needed
      <img
        src={user.image}
        alt=""
        width={32}
        height={32}
        referrerPolicy="no-referrer"
        onError={() => setBroken(true)}
        className="size-8 rounded-full object-cover"
      />
    );
  }
  return <InitialsAvatar initials={initials(user.name, user.email)} size="sm" />;
}

/** Extra menu links above "Sign out" (the candidate header adds "Admin" for admins). */
export interface MenuLink {
  href: string;
  label: string;
}

export function AccountMenu({ user, preview = false, links = [] }: { user: HeaderUser; preview?: boolean; links?: MenuLink[] }) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointer = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointer);
    menuRef.current?.querySelector<HTMLElement>("[role=menuitem]")?.focus();
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open]);

  /** Arrow keys move between menu items. */
  const moveFocus = (step: 1 | -1) => {
    const items = [...(menuRef.current?.querySelectorAll<HTMLElement>("[role=menuitem]") ?? [])];
    if (!items.length) return;
    const at = items.indexOf(document.activeElement as HTMLElement);
    items[(at + step + items.length) % items.length].focus();
  };

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) buttonRef.current?.focus();
  };

  return (
    <div ref={wrapRef} className="relative">
      <button
        ref={buttonRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        aria-label={`Account: ${user.name ?? user.email}`}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") {
            e.preventDefault();
            setOpen(true);
          }
          if (e.key === "Escape") close(true);
        }}
        className={`flex min-h-11 min-w-11 items-center justify-center gap-2 rounded-pill p-1 transition-colors sm:pr-2 duration-150 ease-brand hover:bg-stone-wash ${focusRing}`}
      >
        <Avatar user={user} />
        <ChevronDown aria-hidden size={16} className={`hidden text-ink-soft transition-transform duration-200 sm:block ease-brand ${open ? "rotate-180" : ""}`} />
      </button>
      {open ? (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label="Account"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              close(true);
            }
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              moveFocus(e.key === "ArrowDown" ? 1 : -1);
            }
            if (e.key === "Tab") close(false);
          }}
          className="absolute right-0 top-[calc(100%+8px)] w-72 origin-top-right rounded-lg border border-line bg-white p-2 shadow-lg"
        >
          <div className="px-3 pb-3 pt-2" role="none">
            <p className="text-xs text-ink-soft">Signed in as</p>
            {user.name ? <p className="mt-1 truncate text-sm font-medium text-ink">{user.name}</p> : null}
            {user.via === "password" ? (
              <p className="truncate text-sm text-ink-soft">Admin password</p>
            ) : (
              <p className="truncate text-sm text-ink-soft">{user.email}</p>
            )}
          </div>
          {links.length ? (
            <div className="border-t border-line py-2" role="none">
              {links.map((l) => (
                <Link
                  key={l.href}
                  href={l.href}
                  role="menuitem"
                  onClick={() => setOpen(false)}
                  className={`flex min-h-11 w-full items-center gap-2 rounded-md px-3 text-left text-sm text-ink transition-colors duration-150 ease-brand hover:bg-stone-wash focus:bg-stone-wash ${focusRing}`}
                >
                  <LayoutDashboard aria-hidden size={16} className="text-ink-soft" />
                  {l.label}
                </Link>
              ))}
            </div>
          ) : null}
          <div className="border-t border-line pt-2" role="none">
            <form
              action={preview || user.via === "password" ? undefined : signOutAction}
              role="none"
              onSubmit={
                preview
                  ? (e) => e.preventDefault()
                  : user.via === "password"
                    ? (e) => {
                        e.preventDefault();
                        void passwordSignOut();
                      }
                    : undefined
              }
            >
              <button
                type="submit"
                role="menuitem"
                className={`flex min-h-11 w-full items-center gap-2 rounded-md px-3 text-left text-sm text-ink transition-colors duration-150 ease-brand hover:bg-stone-wash focus:bg-stone-wash ${focusRing}`}
              >
                <LogOut aria-hidden size={16} className="text-ink-soft" />
                Sign out
              </button>
            </form>
          </div>
        </div>
      ) : null}
    </div>
  );
}
