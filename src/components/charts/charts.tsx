"use client";
import { Bar, BarChart, CartesianGrid, LabelList, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";

const axis = { stroke: "var(--chart-grid)", tick: { fill: "var(--chart-text)", fontSize: 11 }, tickLine: false };
const tooltipStyle = { contentStyle: { background: "var(--popover)", border: "1px solid var(--border)", borderRadius: 8, fontSize: 12, color: "var(--popover-foreground)" }, labelStyle: { color: "var(--muted-foreground)" }, cursor: { fill: "var(--muted)", opacity: 0.5 } };

/** Single-series column chart (title names the series, so no legend). */
export function ColumnChart({ data, valueName, height = 220 }: { data: { label: string; value: number }[]; valueName: string; height?: number }) {
  const last = data.length - 1;
  return (
    <div style={{ height }} role="img" aria-label={`${valueName}: ${data.map((d) => `${d.label} ${d.value}`).join(", ")}`}>
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 18, right: 8, left: -18, bottom: 0 }} barCategoryGap="30%">
          <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
          <XAxis dataKey="label" {...axis} axisLine={false} />
          <YAxis allowDecimals={false} {...axis} axisLine={false} width={40} />
          <Tooltip {...tooltipStyle} formatter={(v) => [v as number, valueName]} />
          <Bar dataKey="value" name={valueName} fill="var(--series-1)" radius={[4, 4, 0, 0]} maxBarSize={24}>
            <LabelList dataKey="value" position="top" fill="var(--chart-text)" fontSize={11} content={(p: { index?: number; x?: number | string; y?: number | string; width?: number | string; value?: unknown }) => (p.index === last ? <text x={Number(p.x) + Number(p.width) / 2} y={Number(p.y) - 6} textAnchor="middle" fontSize={11} fill="var(--chart-text)">{String(p.value)}</text> : null)} />
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export type TrendPoint = { t: number; [k: string]: number | string | null };

/**
 * Time-series line chart. Filled markers = verified clinical / lab values, hollow markers =
 * patient-reported (identity never carried by colour alone: legend + marker style).
 */
export function TrendChart({ data, series, unit, height = 240 }: { data: TrendPoint[]; series: { key: string; name: string; color: string }[]; unit: string; height?: number }) {
  const fmt = (t: number) => new Date(t).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" });
  const ts = data.map((d) => d.t);
  let lo = Math.min(...ts), hi = Math.max(...ts);
  if (!Number.isFinite(lo)) { lo = 0; hi = 86400_000; }
  if (hi - lo < 4 * 86400_000) { lo -= 3 * 86400_000; hi += 3 * 86400_000; }
  const ticks = Array.from({ length: 5 }, (_, i) => Math.round(lo + ((hi - lo) * i) / 4));
  return (
    <div style={{ height }} role="img" aria-label={`${series.map((s) => s.name).join(" and ")} over time, in ${unit}`}>
      <ResponsiveContainer width="100%" height="100%">
        <LineChart data={data} margin={{ top: 10, right: 16, left: -12, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
          <XAxis dataKey="t" type="number" domain={[lo, hi]} ticks={ticks} scale="time" tickFormatter={fmt} {...axis} axisLine={false} minTickGap={24} />
          <YAxis {...axis} axisLine={false} width={44} domain={["auto", "auto"]} />
          <Tooltip {...tooltipStyle} cursor={{ stroke: "var(--chart-text)", strokeWidth: 1 }} labelFormatter={(t) => fmt(Number(t))} formatter={(v, name, item) => {
            const src = (item?.payload as Record<string, unknown>)?.[`${String(item?.dataKey)}_src`];
            return [`${v} ${unit}${src ? ` · ${String(src).replace("_", " ")}` : ""}`, name];
          }} />
          {series.length > 1 && <Legend iconType="plainline" wrapperStyle={{ fontSize: 12, color: "var(--chart-text)" }} />}
          {series.map((s) => (
            <Line key={s.key} type="monotone" dataKey={s.key} name={s.name} stroke={s.color} strokeWidth={2} connectNulls isAnimationActive={false}
              dot={(p: { cx?: number; cy?: number; payload?: Record<string, unknown>; index?: number }) => {
                if (p.cx === undefined || p.cy === undefined || p.payload?.[s.key] === null || p.payload?.[s.key] === undefined) return <g key={`${s.key}-${p.index}`} />;
                const reported = p.payload?.[`${s.key}_src`] === "patient_reported";
                return <circle key={`${s.key}-${p.index}`} cx={p.cx} cy={p.cy} r={4} fill={reported ? "var(--card)" : s.color} stroke={s.color} strokeWidth={2} />;
              }}
              activeDot={{ r: 6, stroke: "var(--card)", strokeWidth: 2 }}
            />
          ))}
        </LineChart>
      </ResponsiveContainer>
    </div>
  );
}

/** Two-series stacked columns (handled on time vs late) with a 2px surface gap. */
export function StackedColumns({ data, height = 220 }: { data: { label: string; onTime: number; late: number }[]; height?: number }) {
  return (
    <div style={{ height }} role="img" aria-label="Tasks handled per day, on time versus late">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} margin={{ top: 10, right: 8, left: -18, bottom: 0 }} barCategoryGap="25%">
          <CartesianGrid vertical={false} stroke="var(--chart-grid)" />
          <XAxis dataKey="label" {...axis} axisLine={false} minTickGap={8} />
          <YAxis allowDecimals={false} {...axis} axisLine={false} width={40} />
          <Tooltip {...tooltipStyle} />
          <Legend wrapperStyle={{ fontSize: 12, color: "var(--chart-text)" }} />
          <Bar dataKey="onTime" name="Handled on time" stackId="a" fill="var(--series-1)" stroke="var(--card)" strokeWidth={2} maxBarSize={24} />
          <Bar dataKey="late" name="Handled late / missed" stackId="a" fill="var(--series-2)" stroke="var(--card)" strokeWidth={2} radius={[4, 4, 0, 0]} maxBarSize={24} />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
