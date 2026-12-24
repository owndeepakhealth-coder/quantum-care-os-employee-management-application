"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useTheme } from "next-themes";
import { Bell, LogOut, Menu, Moon, Search, Sun, UserCog } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Sheet, SheetContent, SheetTitle, SheetTrigger } from "@/components/ui/sheet";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Avatar } from "@/components/ui/avatar";
import { logoutAction } from "@/actions/auth";
import { Brand, SidebarNav, type Badges } from "./sidebar";
import type { NavItem } from "./nav";

export function Topbar({ user, items, badges, patientsLabel }: { user: { name: string; roleLabel: string; email: string }; items: NavItem[]; badges: Badges; patientsLabel: string }) {
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(badges.notifications);
  const [lastServerCount, setLastServerCount] = useState(badges.notifications);
  if (lastServerCount !== badges.notifications) {
    // A server render brought a fresh count — adopt it (adjusting state during render, no effect needed).
    setLastServerCount(badges.notifications);
    setUnread(badges.notifications);
  }
  const { resolvedTheme, setTheme } = useTheme();
  useEffect(() => {
    let alive = true;
    const poll = async () => {
      try {
        const r = await fetch("/api/notifications/count", { cache: "no-store" });
        if (r.ok && alive) setUnread((await r.json()).unread);
      } catch {
        /* offline — keep last value */
      }
    };
    const id = setInterval(poll, 30_000);
    const onFocus = () => poll();
    window.addEventListener("focus", onFocus);
    return () => { alive = false; clearInterval(id); window.removeEventListener("focus", onFocus); };
  }, []);

  return (
    <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b bg-background/85 px-3 backdrop-blur supports-[backdrop-filter]:bg-background/70 sm:px-5">
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger asChild>
          <Button variant="ghost" size="icon" className="lg:hidden" aria-label="Open navigation"><Menu /></Button>
        </SheetTrigger>
        <SheetContent side="left" className="bg-sidebar p-0 text-sidebar-foreground">
          <SheetTitle className="sr-only">Navigation</SheetTitle>
          <Brand />
          <div className="overflow-y-auto pb-6"><SidebarNav items={items} badges={{ ...badges, notifications: unread }} onNavigate={() => setOpen(false)} patientsLabel={patientsLabel} /></div>
        </SheetContent>
      </Sheet>
      <form action="/patients" className="relative max-w-md flex-1" role="search">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" aria-hidden />
        <Input name="q" placeholder="Search patients by name, ID or phone…" className="pl-9" aria-label="Search patients" />
      </form>
      <div className="ml-auto flex items-center gap-1">
        <Button variant="ghost" size="icon" aria-label="Toggle dark mode" onClick={() => setTheme(resolvedTheme === "dark" ? "light" : "dark")}>
          <Sun className="hidden dark:block" /><Moon className="dark:hidden" />
        </Button>
        <Button variant="ghost" size="icon" asChild aria-label={`Notifications (${unread} unread)`}>
          <Link href="/notifications" className="relative">
            <Bell />
            {unread > 0 && <span className="absolute top-1 right-1 min-w-4 rounded-full bg-destructive px-1 text-center text-[10px] font-bold leading-4 text-white">{unread > 99 ? "99+" : unread}</span>}
          </Link>
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" className="h-9 gap-2 px-1.5 sm:px-2" aria-label="Account menu">
              <Avatar name={user.name} />
              <span className="hidden text-left leading-tight md:block">
                <span className="block text-sm font-medium">{user.name}</span>
                <span className="block text-[11px] text-muted-foreground">{user.roleLabel}</span>
              </span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-56">
            <DropdownMenuLabel className="font-normal"><span className="block text-sm font-medium">{user.name}</span><span className="block text-xs text-muted-foreground">{user.email}</span></DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild><Link href="/account"><UserCog /> Account &amp; security</Link></DropdownMenuItem>
            <DropdownMenuItem asChild><Link href="/notifications?tab=preferences"><Bell /> Notification preferences</Link></DropdownMenuItem>
            <DropdownMenuSeparator />
            <form action={logoutAction}><DropdownMenuItem asChild variant="destructive"><button type="submit" className="w-full"><LogOut /> Sign out</button></DropdownMenuItem></form>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
