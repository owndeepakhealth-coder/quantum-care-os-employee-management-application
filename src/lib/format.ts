export function rupees(paise: number | null | undefined, opts: { decimals?: boolean } = {}): string {
  const v = (paise ?? 0) / 100;
  return "₹" + v.toLocaleString("en-IN", { minimumFractionDigits: opts.decimals ? 2 : 0, maximumFractionDigits: opts.decimals ? 2 : 0 });
}
export function num(n: number | null | undefined): string {
  return (n ?? 0).toLocaleString("en-IN");
}
export function pct(n: number | null | undefined, digits = 0): string {
  if (n === null || n === undefined || Number.isNaN(n)) return "—";
  return `${(n * 100).toFixed(digits)}%`;
}
export function titleCase(s: string | null | undefined): string {
  if (!s) return "";
  return s.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}
export const ROLE_LABELS: Record<string, string> = {
  super_admin: "Super Admin",
  team_leader: "Team Leader",
  nutritionist: "Nutritionist / PSM",
  operations: "Operations Executive",
};
