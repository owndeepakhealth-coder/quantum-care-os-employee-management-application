"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Activity, Bell, CalendarDays, FileBarChart, HeartPulse, LayoutDashboard, ListChecks, MessagesSquare, Route, Settings, Siren, Trophy, Users, UsersRound, Wallet, type LucideIcon } from "lucide-react";
import { cn } from "@/lib/utils";
import type { NavItem } from "./nav";

const ICONS: Record<string, LucideIcon> = { LayoutDashboard, Users, Route, ListChecks, CalendarDays, Bell, Siren, MessagesSquare, Activity, Trophy, Wallet, UsersRound, FileBarChart, Settings };

export type Badges = { notifications: number; messages: number; escalations: number };

export function SidebarNav({ items, badges, onNavigate, patientsLabel }: { items: NavItem[]; badges: Badges; onNavigate?: () => void; patientsLabel: string }) {
  const pathname = usePathname();
  return (
    <nav aria-label="Main" className="flex flex-col gap-0.5 px-3">
      {items.map((item) => {
        const Icon = ICONS[item.icon];
        const active = item.href === "/" ? pathname === "/" : pathname.startsWith(item.href);
        const count = item.badge ? badges[item.badge] : 0;
        return (
          <Link
            key={item.href}
            href={item.href}
            onClick={onNavigate}
            aria-current={active ? "page" : undefined}
            className={cn(
              "group flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors",
              active ? "bg-sidebar-accent text-white" : "text-sidebar-foreground/80 hover:bg-sidebar-accent/60 hover:text-white",
            )}
          >
            <Icon className={cn("size-4 shrink-0", active ? "text-sidebar-active" : "text-sidebar-muted group-hover:text-sidebar-foreground")} aria-hidden />
            <span className="flex-1 truncate">{item.href === "/patients" ? patientsLabel : item.label}</span>
            {count > 0 && (
              <span className={cn("min-w-5 rounded-full px-1.5 text-center text-[11px] font-semibold leading-5", item.badge === "escalations" ? "bg-destructive text-white" : "bg-sidebar-active text-white")}>
                {count > 99 ? "99+" : count}
                <span className="sr-only"> unread</span>
              </span>
            )}
          </Link>
        );
      })}
    </nav>
  );
}

export function Brand() {
  return (
    <Link href="/" className="flex items-center gap-2.5 px-6 py-5">
      <span className="flex size-9 items-center justify-center rounded-xl bg-success text-white shadow-sm"><HeartPulse className="size-5" aria-hidden /></span>
      <span className="leading-tight">
        <span className="block font-heading text-[15px] font-semibold text-white">Quantum Care OS</span>
        <span className="block text-[11px] text-sidebar-muted">Patient Success Management</span>
      </span>
    </Link>
  );
}
