"use client";
import { useState } from "react";
import { Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { Checkbox } from "@/components/ui/checkbox";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { useAction } from "@/hooks/use-action";
import type { ActionResult } from "@/server/errors";
import { cn } from "@/lib/utils";

export type FieldValue = string | boolean | string[];
export type Field = {
  name: string;
  label: string;
  type?: "text" | "textarea" | "select" | "date" | "datetime" | "number" | "checkbox" | "email" | "tel" | "password" | "multicheck" | "hidden";
  options?: { value: string; label: string }[];
  required?: boolean;
  defaultValue?: FieldValue;
  placeholder?: string;
  hint?: string;
  step?: string;
  min?: number;
  max?: number;
  wide?: boolean;
  showIf?: { field: string; equals: string | boolean | (string | boolean)[] };
};

export function FieldInput({ f, value, onChange, error }: { f: Field; value: FieldValue | undefined; onChange: (v: FieldValue) => void; error?: string }) {
  const id = `fd-${f.name}`;
  if (f.type === "hidden") return null;
  if (f.type === "checkbox") {
    return (
      <label className={cn("flex items-start gap-2 text-sm", f.wide && "sm:col-span-2")}>
        <Checkbox id={id} checked={Boolean(value)} onChange={(e) => onChange(e.target.checked)} className="mt-0.5" />
        <span>{f.label}{f.hint && <span className="block text-xs text-muted-foreground">{f.hint}</span>}</span>
      </label>
    );
  }
  if (f.type === "multicheck") {
    const arr = Array.isArray(value) ? value : [];
    return (
      <fieldset className={cn("space-y-1.5", f.wide && "sm:col-span-2")}>
        <legend className="text-sm font-medium">{f.label}</legend>
        <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-sm">
          {f.options?.map((o) => (
            <label key={o.value} className="flex items-center gap-1.5"><Checkbox checked={arr.includes(o.value)} onChange={(e) => onChange(e.target.checked ? [...arr, o.value] : arr.filter((x) => x !== o.value))} />{o.label}</label>
          ))}
        </div>
        {f.hint && <p className="text-xs text-muted-foreground">{f.hint}</p>}
      </fieldset>
    );
  }
  const common = { id, required: f.required, placeholder: f.placeholder, "aria-invalid": Boolean(error) };
  return (
    <div className={cn("space-y-1.5", (f.wide || f.type === "textarea") && "sm:col-span-2")}>
      <Label htmlFor={id}>{f.label}{f.required ? " *" : ""}</Label>
      {f.type === "textarea" ? (
        <Textarea {...common} rows={3} value={String(value ?? "")} onChange={(e) => onChange(e.target.value)} />
      ) : f.type === "select" ? (
        <NativeSelect {...common} value={String(value ?? "")} onChange={(e) => onChange(e.target.value)}>
          {!f.required && <option value="">—</option>}
          {f.options?.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </NativeSelect>
      ) : (
        <Input {...common} type={f.type === "datetime" ? "datetime-local" : f.type ?? "text"} step={f.step} min={f.min} max={f.max} value={String(value ?? "")} onChange={(e) => onChange(e.target.value)} />
      )}
      {f.hint && !error && <p className="text-xs text-muted-foreground">{f.hint}</p>}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

export function FormDialog({ trigger, title, description, fields, action, submitLabel = "Save", destructive, success, wide, notice }: {
  trigger: React.ReactNode; title: string; description?: string; fields: Field[]; action: (values: Record<string, FieldValue>) => Promise<ActionResult<unknown>>;
  submitLabel?: string; destructive?: boolean; success?: string; wide?: boolean; notice?: React.ReactNode;
}) {
  const initial = () => Object.fromEntries(fields.map((f) => [f.name, f.defaultValue ?? (f.type === "checkbox" ? false : f.type === "multicheck" ? [] : f.type === "select" && f.required ? f.options?.[0]?.value ?? "" : "")]));
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<Record<string, FieldValue>>(initial);
  const { run, pending, fieldErrors, error } = useAction(action, { success, onSuccess: () => setOpen(false) });
  const visible = fields.filter((f) => !f.showIf || (Array.isArray(f.showIf.equals) ? f.showIf.equals.includes(values[f.showIf.field] as string) : values[f.showIf.field] === f.showIf.equals));
  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (o) setValues(initial()); }}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className={wide ? "sm:max-w-2xl" : undefined}>
        <form onSubmit={(e) => { e.preventDefault(); run(values); }} className="grid gap-4">
          <DialogHeader><DialogTitle>{title}</DialogTitle>{description && <DialogDescription>{description}</DialogDescription>}</DialogHeader>
          {notice}
          <div className="grid gap-4 sm:grid-cols-2">
            {visible.map((f) => <FieldInput key={f.name} f={f} value={values[f.name]} onChange={(v) => setValues((s) => ({ ...s, [f.name]: v }))} error={fieldErrors[f.name]} />)}
          </div>
          {error && <Alert variant="destructive"><AlertDescription>{error}</AlertDescription></Alert>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" variant={destructive ? "destructive" : "default"} disabled={pending}>{pending && <Loader2 className="animate-spin" />}{submitLabel}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** One-click server action button with optional confirmation. */
export function ActionButton({ action, children, confirm, success, variant = "outline", size = "sm", className }: { action: () => Promise<ActionResult<unknown>>; children: React.ReactNode; confirm?: string; success?: string; variant?: "outline" | "default" | "ghost" | "destructive" | "success" | "secondary"; size?: "sm" | "default"; className?: string }) {
  const { run, pending } = useAction(action, { success });
  return (
    <Button type="button" variant={variant} size={size} className={className} disabled={pending} onClick={() => { if (!confirm || window.confirm(confirm)) run(); }}>
      {pending && <Loader2 className="animate-spin" />}{children}
    </Button>
  );
}
