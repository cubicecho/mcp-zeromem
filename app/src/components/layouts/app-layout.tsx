import { createLink, useLocation } from '@tanstack/react-router';
import {
  BrainIcon,
  ChartScatterIcon,
  ClipboardCheckIcon,
  GitCompareIcon,
  LayoutDashboardIcon,
  WavesIcon,
  WaypointsIcon,
} from 'lucide-react';
import { AppBarItem, Sidebar, SidebarItem, SidebarSection } from '@/components/sidebar';
import { SidebarLayout } from '@/components/split-layout';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Activity, List, Lock, Search, Settings as SettingsIcon, Sparkles } from '@/components/ui/icons';
import { Skeleton } from '@/components/ui/skeleton';
import { ThemePicker } from '@/components/ui/theme-picker';
import { clearToken, requireAuth } from '@/lib/auth';
import { formatCount } from '@/lib/format';
import { useServerStatus } from '@/lib/queries';
import type { SlotNode } from '@/lib/utils';

const NAV_ITEMS = [
  { to: '/', label: 'Overview', icon: LayoutDashboardIcon },
  { to: '/sessions', label: 'Sessions', icon: List },
  { to: '/recall', label: 'Recall', icon: Search },
  { to: '/graph', label: 'Graph', icon: WaypointsIcon },
  { to: '/timeline', label: 'Timeline', icon: WavesIcon },
  { to: '/embeddings', label: 'Embeddings', icon: ChartScatterIcon },
  { to: '/compare', label: 'Compare', icon: GitCompareIcon },
  { to: '/eval', label: 'Eval', icon: ClipboardCheckIcon },
  { to: '/curation', label: 'Curation', icon: Sparkles },
  { to: '/health', label: 'Health', icon: Activity },
  { to: '/settings', label: 'Settings', icon: SettingsIcon },
] as const;

/** A path the sidebar and the phone bar link to. */
type NavTo = (typeof NAV_ITEMS)[number]['to'];

/** A sidebar row that is a router link. */
const SidebarLink = createLink(SidebarItem);
/** A phone-bar item that is a router link. */
const BarLink = createLink(AppBarItem);

/**
 * Tells whether a place's nav item is lit for the current path.
 *
 * @param to - The place the item links to.
 * @param pathname - The current location's path.
 * @returns True when the path is the place or lies under it; Overview only for `/` itself.
 */
function isActive(to: NavTo, pathname: string): boolean {
  if (to === '/') {
    return pathname === '/';
  }
  // A whole segment, so `/sessions` lights for `/sessions/42` but `/eval` not for `/evaluate`.
  return pathname === to || pathname.startsWith(`${to}/`);
}

/** Clears the stored bearer token and brings the token gate back — for shared machines. */
function lock() {
  clearToken();
  requireAuth();
}

/**
 * The app's mark and name.
 *
 * @returns The brain mark beside the name, or the mark alone with the name for screen readers.
 */
function Brand({
  compact = false,
}: {
  /** Keeps the name for screen readers only: the phone bar has no room for it beside the nav. */
  compact?: boolean;
}) {
  return (
    <span className="flex items-center gap-2 px-2 font-semibold">
      <BrainIcon className="size-5" aria-hidden />
      <span className={compact ? 'sr-only' : undefined}>mcp-zeromem</span>
    </span>
  );
}

/**
 * What the store holds, at the foot of the sidebar, with a dot for whether the server answers.
 *
 * @returns A loading bar, "Server unreachable", or the turn and session counts.
 */
function ServerStatus() {
  const { data, isPending } = useServerStatus();

  if (isPending) {
    return <Skeleton role="status" aria-label="Loading the server status" className="mx-2 my-1.5 h-4" />;
  }

  // The words say the same as the dot, so the dot is left unlabelled.
  return (
    <output className="flex items-center gap-1.5 px-2 py-1.5 text-xs font-medium">
      <Badge variant={data ? 'positive' : 'destructive'} />
      {data
        ? `${formatCount(data.engine.turns, 'turn')} in ${formatCount(data.engine.sessions, 'session')}`
        : 'Server unreachable'}
    </output>
  );
}

/**
 * The app's frame: the sidebar of places on a wide screen, a bar of them on a phone, and the page between.
 *
 * @returns The shell around the current page.
 */
export function AppLayout({
  contentSlot,
}: {
  /** The page the current route draws. */
  contentSlot: SlotNode;
}) {
  const { data: status } = useServerStatus();
  const pathname = useLocation({ select: (location) => location.pathname });
  const authEnabled = status?.authEnabled === true;

  return (
    <SidebarLayout
      className="h-dvh"
      sidebarPosition="start"
      sidebarWidth="auto"
      divider="none"
      sidebarHideBelow="md"
      sidebarSlot={
        <Sidebar
          label="mcp-zeromem"
          headerSlot={<Brand />}
          contentSlot={
            <SidebarSection
              as="nav"
              label="Main"
              contentSlot={NAV_ITEMS.map(({ to, label, icon: Icon }) => (
                <SidebarLink key={to} to={to} label={label} iconSlot={<Icon />} active={isActive(to, pathname)} />
              ))}
            />
          }
          footerSlot={
            <>
              <ServerStatus />
              {authEnabled && <SidebarItem label="Lock" iconSlot={<Lock />} onClick={lock} />}
              <ThemePicker variant="compact" />
            </>
          }
        />
      }
      brandSlot={<Brand compact />}
      navSlot={NAV_ITEMS.map(({ to, label, icon: Icon }) => (
        <BarLink key={to} to={to} label={label} iconSlot={<Icon />} active={isActive(to, pathname)} />
      ))}
      navLabel="Main"
      // Eleven places already scroll on a phone, so the bar's line is the one figure, not the sentence.
      status={status ? formatCount(status.engine.turns, 'turn') : undefined}
      actionSlot={
        <>
          {authEnabled && (
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="Lock"
              hint="Forget the stored token"
              onClick={lock}
              iconSlot={<Lock />}
            />
          )}
          <ThemePicker variant="compact" />
        </>
      }
      // The pages bring no inset of their own, so main pads them and scrolls.
      contentSlot={<main className="h-full min-h-0 overflow-y-auto p-4 md:p-6">{contentSlot}</main>}
    />
  );
}
