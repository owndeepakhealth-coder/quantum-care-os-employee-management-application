"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2, Upload } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/native-select";

export function UploadDocument({ patientId, opsOnly }: { patientId: string; opsOnly: boolean }) {
  const [file, setFile] = useState<File | null>(null);
  const [category, setCategory] = useState(opsOnly ? "consent_form" : "lab_report");
  const [busy, setBusy] = useState(false);
  const router = useRouter();
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!file) return;
    setBusy(true);
    const fd = new FormData();
    fd.set("file", file);
    fd.set("patientId", patientId);
    fd.set("category", category);
    const r = await fetch("/api/files", { method: "POST", body: fd });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return toast.error(j.error ?? "Upload failed");
    toast.success("Document uploaded and encrypted");
    setFile(null);
    (e.target as HTMLFormElement).reset();
    router.refresh();
  }
  return (
    <form onSubmit={submit} className="grid gap-3">
      <div className="space-y-1.5"><Label htmlFor="doc-cat">Category</Label>
        <NativeSelect id="doc-cat" value={category} onChange={(e) => setCategory(e.target.value)}>
          {!opsOnly && <><option value="lab_report">Lab report</option><option value="consultation_note">Consultation note</option><option value="prescription">Prescription</option><option value="diet_plan">Diet plan</option></>}
          <option value="consent_form">Consent form</option><option value="other">Other administrative</option>
        </NativeSelect>
      </div>
      <div className="space-y-1.5"><Label htmlFor="doc-file">File</Label><Input id="doc-file" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" onChange={(e) => setFile(e.target.files?.[0] ?? null)} required /></div>
      <Button type="submit" disabled={busy || !file}>{busy ? <Loader2 className="animate-spin" /> : <Upload />}Upload</Button>
    </form>
  );
}
