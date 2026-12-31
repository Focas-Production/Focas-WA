"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { cn } from "@/lib/utils";
import { useAuth } from "@/hooks/use-auth";
import { useCalling } from "@/components/calls/call-provider";
import { useTotalUnread } from "@/hooks/use-total-unread";
import { useUnreadNotifications } from "@/hooks/use-unread-notifications";
import { Crown, Shield, User, UserCog, UsersRound, X } from "lucide-react";
import { BrandMark } from "@/components/layout/brand";
import { useTranslations } from "next-intl";
import { isNavActive, NAV_GROUPS, SETTINGS_ITEM, type NavItem } from "@/components/layout/nav";
import type { AccountRole } from "@/lib/auth/roles";

// Per-role chip metadata used in the sidebar's account strip + the
// Members tab roster. Keeping this near both consumers in a single
// place avoids drift between the two surfaces — when a designer
// wants to recolour "agent" rows, this is the one diff.
const ROLE_CHIP: Record<
  AccountRole,
  { icon: typeof Crown; labelKey: string; className: string }
> = {
  owner: {
    icon: Crown,
    labelKey: "roleOwner",
    // Amber: scarce, immutable, "the boss" — gets visual emphasis.
    className:
      "border-warning/40 bg-warning/10 text-warning",
  },
  admin: {
    icon: Shield,
    labelKey: "roleAdmin",
    // Primary-tinted: significant but not as scarce as owner.
    className:
      "border-primary/40 bg-primary/10 text-primary",
  },
  agent: {
    icon: UserCog,
    labelKey: "roleAgent",
    // Neutral slate: the operational default.
    className:
      "border-border bg-muted text-foreground",
  },
  viewer: {
    icon: User,
    labelKey: "roleViewer",
    // Muted slate: read-only role; visually quieter than agent.
    className:
      "border-border bg-card text-muted-foreground",
  },
};
interface SidebarProps {
  /** Controlled on mobile by the Header's hamburger button. Ignored on lg+. */
  open?: boolean;
  onClose?: () => void;
}

export function Sidebar({ open = false, onClose }: SidebarProps) {
  const t = useTranslations("Sidebar");
  const pathname = usePathname();
  const { profile, profileLoading, account, accountRole } = useAuth();
  const { enabled: callingEnabled } = useCalling();
  const totalUnread = useTotalUnread();
  const unreadNotifications = useUnreadNotifications();
  // Only surface the account-name strip when it actually carries
  // information. A solo user's personal account is named after them
  // (the 017 signup trigger seeds it from `full_name`), so showing it
  // here would just duplicate the user name in the header. Once
  // the account is renamed or the user joins a shared account, the
  // name diverges and the strip becomes meaningful — that's the signal
  // we gate on. Wait for the profile fetch to settle first, otherwise
  // the strip flashes in once the row resolves (a layout jump).
  const showAccountStrip =
    !profileLoading &&
    !!account?.name &&
    account.name !== profile?.full_name;

  // Close the drawer when route changes — users opened it to navigate,
  // so once they pick a destination the drawer should get out of the way.
  useEffect(() => {
    onClose?.();
    // Only pathname drives this — onClose identity doesn't need to re-run it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);

  // Lock body scroll and allow Escape to close while the drawer is open on
  // mobile. No-ops on desktop because the sidebar isn't positioned there.
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose?.();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onClose]);

  const role = accountRole ? ROLE_CHIP[accountRole] : null;
  const RoleIcon = role?.icon;

  const navLink = (item: NavItem) => {
    const isActive = isNavActive(pathname, item.href);
    // The inbox count hides while the inbox is open; the notifications
    // count stays, since only marking them read clears it.
    const count =
      item.href === "/inbox" && !isActive
        ? totalUnread
        : item.href === "/notifications"
          ? unreadNotifications
          : 0;
    return (
      <Link
        href={item.href}
        aria-current={isActive ? "page" : undefined}
        onClick={(e) => {
          // Next ignores a link that only drops the query (`/settings?tab=x`
          // → `/settings`) on a prerendered page, so go back to the
          // Settings overview ourselves. New-tab clicks stay native.
          if (item.href !== "/settings" || pathname !== item.href) return;
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          window.history.replaceState(null, "", item.href);
          onClose?.();
        }}
        className={cn(
          // Taller on mobile so fingers can hit the row reliably (≥44px).
          "group flex h-11 items-center gap-2.5 rounded-lg px-2.5 text-sm font-medium transition-colors lg:h-8",
          isActive
            ? "bg-primary-soft text-primary"
            : "text-muted-foreground hover:bg-sidebar-accent hover:text-foreground",
        )}
      >
        <item.icon className="size-4 shrink-0" />
        <span className="min-w-0 flex-1 truncate">{t(item.labelKey)}</span>
        {item.beta && (
          <span className="rounded-full border border-border px-1.5 text-[10px] leading-4 font-medium text-muted-foreground">
            {t("beta")}
          </span>
        )}
        {count > 0 && (
          <span
            aria-label={t(item.href === "/inbox" ? "unreadConversations" : "unreadNotifications", { count })}
            className="flex h-5 min-w-5 items-center justify-center rounded-full bg-unread px-1.5 text-[11px] font-semibold text-unread-foreground tabular-nums"
          >
            {count > 99 ? "99+" : count}
          </span>
        )}
      </Link>
    );
  };

  return (
    <>
      {/* Backdrop — only exists on mobile and only when open. Clicking
          it closes the drawer. Hidden from lg+ since the sidebar is
          part of the main flex row there. */}
      <button
        type="button"
        aria-label={t("closeMenu")}
        onClick={onClose}
        className={cn(
          "fixed inset-0 z-30 bg-black/50 backdrop-blur-[2px] transition-opacity lg:hidden",
          open
            ? "pointer-events-auto opacity-100"
            : "pointer-events-none opacity-0",
        )}
      />

      <aside
        className={cn(
          // Mobile: fixed drawer that slides in from the left.
          "fixed inset-y-0 left-0 z-40 flex h-full w-64 flex-col border-r border-sidebar-border bg-sidebar",
          "transition-transform duration-200 ease-out will-change-transform",
          open ? "translate-x-0" : "-translate-x-full",
          // Desktop: static, always visible — reset all the mobile framing.
          "lg:static lg:z-0 lg:w-60 lg:translate-x-0 lg:transition-none",
        )}
        aria-label="Primary"
      >
        {/* Logo row. On mobile we put a close button here; on desktop the
            close button is hidden since the sidebar is always-visible. */}
        <div className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-sidebar-border px-4">
          <Link href="/dashboard" className="flex min-w-0 items-center gap-2.5">
            <BrandMark />
            <span className="line-clamp-2 text-sm leading-tight font-semibold text-foreground">
              {t("title")}
            </span>
          </Link>
          <button
            type="button"
            onClick={onClose}
            aria-label={t("closeMenu")}
            className="flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground lg:hidden"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Main navigation */}
        <nav className="flex-1 overflow-y-auto px-3 py-3">
          {NAV_GROUPS.map(({ section, items }) => (
            <div key={section ?? "main"} className="not-first:mt-4">
              {section && (
                <p className="px-2.5 pb-1 text-[11px] font-medium text-muted-foreground">
                  {t(`sections.${section}`)}
                </p>
              )}
              <ul className="flex flex-col gap-0.5">
                {items.map((item) =>
                  item.href === "/calls" && !callingEnabled ? null : (
                    <li key={item.href}>{navLink(item)}</li>
                  ),
                )}
              </ul>
            </div>
          ))}
        </nav>

        {/* Settings stays in view however long the list above gets. */}
        <div className="shrink-0 space-y-1 border-t border-sidebar-border p-3">
          {navLink(SETTINGS_ITEM)}
          {/* Which account the user is acting in; hidden when it has the
              user's own name (see `showAccountStrip`). */}
          {showAccountStrip && account?.name ? (
            <div className="flex items-center gap-2 px-2.5 pt-1 text-xs text-muted-foreground">
              <UsersRound className="size-3.5 shrink-0" />
              <span className="truncate" title={account.name}>
                {account.name}
              </span>
              {role && RoleIcon ? (
                <span
                  className={cn(
                    "ml-auto inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-medium",
                    role.className,
                  )}
                >
                  <RoleIcon className="size-3" />
                  {t(role.labelKey)}
                </span>
              ) : null}
            </div>
          ) : null}
        </div>
      </aside>
    </>
  );
}
