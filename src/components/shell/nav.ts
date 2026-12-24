import type { Role } from "@/server/db";

export type NavItem = { href: string; label: string; icon: string; roles?: Role[]; badge?: "notifications" | "messages" | "escalations" };

export const NAV: NavItem[] = [
  { href: "/", label: "Dashboard", icon: "LayoutDashboard" },
  { href: "/patients", label: "My Patients", icon: "Users" },
  { href: "/journey", label: "Patient Journey", icon: "Route" },
  { href: "/tasks", label: "Today's Tasks", icon: "ListChecks" },
  { href: "/calendar", label: "Calendar", icon: "CalendarDays" },
  { href: "/notifications", label: "Notifications", icon: "Bell", badge: "notifications" },
  { href: "/escalations", label: "Escalations", icon: "Siren", badge: "escalations" },
  { href: "/messages", label: "Messages", icon: "MessagesSquare", badge: "messages" },
  { href: "/performance", label: "Performance", icon: "Activity" },
  { href: "/leaderboard", label: "Leaderboard", icon: "Trophy" },
  { href: "/wallet", label: "Reward Wallet", icon: "Wallet" },
  { href: "/team", label: "Team Management", icon: "UsersRound", roles: ["super_admin", "team_leader"] },
  { href: "/reports", label: "Reports", icon: "FileBarChart", roles: ["super_admin", "team_leader"] },
  { href: "/settings", label: "Settings", icon: "Settings" },
];
