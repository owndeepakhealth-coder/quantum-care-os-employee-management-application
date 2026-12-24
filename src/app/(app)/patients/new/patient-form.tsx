"use client";
import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2, Plus, Trash2, UserPlus } from "lucide-react";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/native-select";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { createPatientAction } from "@/actions/patients";
import { useAction } from "@/hooks/use-action";

type Opt = { id: string; name: string };

function F({ id, label, error, children, hint }: { id: string; label: string; error?: string; children: React.ReactNode; hint?: string }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && !error && <p className="text-xs text-muted-foreground">{hint}</p>}
      {error && <p className="text-xs text-destructive">{error}</p>}
    </div>
  );
}

export function PatientForm({ plans, nutritionists, canClinical, today }: { plans: Opt[]; nutritionists: Opt[]; canClinical: boolean; today: string }) {
  const router = useRouter();
  const [v, setV] = useState<Record<string, string>>({ planId: plans[0]?.id ?? "", enrollmentDate: today, startDate: today, nutritionistId: "auto", fastingUnit: "mg/dL", postMealUnit: "mg/dL", baselineSource: "patient_reported", careConsent: "pending" });
  const [channels, setChannels] = useState<string[]>(["phone_call", "whatsapp"]);
  const [waConsent, setWa] = useState(false);
  const [emailConsent, setEm] = useState(false);
  const [meds, setMeds] = useState<{ name: string; dosage: string; frequency: string }[]>([]);
  const [dups, setDups] = useState<{ id: string; patientCode: string; fullName: string; reasons: string[] }[] | null>(null);
  const [overrideReason, setOverrideReason] = useState("");
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setV((s) => ({ ...s, [k]: e.target.value }));

  const { run, pending, fieldErrors } = useAction(createPatientAction, {
    refresh: false,
    onSuccess: (d) => {
      if (d.duplicates) { setDups(d.duplicates); return; }
      toast.success(`Patient ${d.patientCode} registered`, { description: `Journey generated with ${d.tasksCreated} scheduled tasks${d.assigned ? "; nutritionist notified" : "; awaiting assignment"}.` });
      router.push(`/patients/${d.id}`);
    },
  });

  function payload(override?: string) {
    return {
      fullName: v.fullName ?? "", phone: v.phone ?? "", email: v.email || undefined, dateOfBirth: v.dateOfBirth || undefined, age: v.age || undefined,
      gender: v.gender || undefined, city: v.city || undefined, state: v.state || undefined, preferredLanguage: v.preferredLanguage || undefined, occupation: v.occupation || undefined,
      dietaryPreference: v.dietaryPreference || undefined, goals: (v.goals ?? "").split("\n").map((g) => g.trim()).filter(Boolean),
      healthConditions: v.healthConditions || undefined, clinicianNotes: v.clinicianNotes || undefined,
      emergencyContact: { name: v.ecName || undefined, relation: v.ecRelation || undefined, phone: v.ecPhone || undefined },
      communication: { channels, preferredTime: v.preferredTime || undefined },
      consent: { careDataProcessing: v.careConsent as "granted" | "pending", whatsapp: waConsent, email: emailConsent, notes: v.consentNotes || undefined },
      planId: v.planId, enrollmentDate: v.enrollmentDate, startDate: v.startDate, nutritionistId: v.nutritionistId,
      baseline: canClinical ? {
        hba1c: v.hba1c || undefined, hba1cDate: v.hba1cDate || undefined, fastingGlucose: v.fasting || undefined, fastingUnit: v.fastingUnit as "mg/dL", fastingDate: v.fastingDate || undefined,
        postMealGlucose: v.postMeal || undefined, postMealUnit: v.postMealUnit as "mg/dL", postMealDate: v.postMealDate || undefined, weightKg: v.weight || undefined, heightCm: v.height || undefined, waistCm: v.waist || undefined,
        source: v.baselineSource as "patient_reported",
      } : undefined,
      medications: canClinical ? meds.filter((m) => m.name.trim()) : [],
      duplicateOverride: override ? { confirmed: true, reason: override } : undefined,
    };
  }

  return (
    <form onSubmit={(e) => { e.preventDefault(); run(payload()); }} className="space-y-6">
      <div className="grid gap-6 xl:grid-cols-2">
        <Card>
          <CardHeader><CardTitle>Personal details</CardTitle><CardDescription>Only name, phone and membership are required now. Anything missing becomes a pending task.</CardDescription></CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <F id="fullName" label="Full name *" error={fieldErrors.fullName}><Input id="fullName" value={v.fullName ?? ""} onChange={set("fullName")} required /></F>
            <F id="phone" label="Phone *" error={fieldErrors.phone}><Input id="phone" type="tel" value={v.phone ?? ""} onChange={set("phone")} required placeholder="+91 …" /></F>
            <F id="email" label="Email" error={fieldErrors.email}><Input id="email" type="email" value={v.email ?? ""} onChange={set("email")} /></F>
            <div className="grid grid-cols-2 gap-3">
              <F id="age" label="Age" error={fieldErrors.age}><Input id="age" type="number" min={18} max={110} value={v.age ?? ""} onChange={set("age")} /></F>
              <F id="dob" label="Date of birth" error={fieldErrors.dateOfBirth}><Input id="dob" type="date" value={v.dateOfBirth ?? ""} onChange={set("dateOfBirth")} /></F>
            </div>
            <F id="gender" label="Gender"><NativeSelect id="gender" value={v.gender ?? ""} onChange={set("gender")}><option value="">—</option><option value="female">Female</option><option value="male">Male</option><option value="other">Other</option><option value="prefer_not_to_say">Prefer not to say</option></NativeSelect></F>
            <F id="occupation" label="Occupation"><Input id="occupation" value={v.occupation ?? ""} onChange={set("occupation")} /></F>
            <F id="city" label="City"><Input id="city" value={v.city ?? ""} onChange={set("city")} /></F>
            <F id="state" label="State"><Input id="state" value={v.state ?? ""} onChange={set("state")} /></F>
            <F id="lang" label="Preferred language"><Input id="lang" value={v.preferredLanguage ?? ""} onChange={set("preferredLanguage")} placeholder="e.g. Hindi, Tamil" /></F>
          </CardContent>
        </Card>
        <Card>
          <CardHeader><CardTitle>Membership &amp; assignment</CardTitle><CardDescription>The patient journey is generated from the plan&apos;s template version.</CardDescription></CardHeader>
          <CardContent className="grid gap-4 sm:grid-cols-2">
            <F id="planId" label="Membership plan *" error={fieldErrors.planId}><NativeSelect id="planId" value={v.planId} onChange={set("planId")} required>{plans.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</NativeSelect></F>
            <F id="nutritionistId" label="Nutritionist" hint="Workload allocation picks the least-loaded available nutritionist."><NativeSelect id="nutritionistId" value={v.nutritionistId} onChange={set("nutritionistId")}><option value="auto">Automatic (workload-based)</option><option value="unassigned">Assign later</option>{nutritionists.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}</NativeSelect></F>
            <F id="enrollmentDate" label="Enrollment date *" error={fieldErrors.enrollmentDate}><Input id="enrollmentDate" type="date" value={v.enrollmentDate} onChange={set("enrollmentDate")} required /></F>
            <F id="startDate" label="Membership start *" error={fieldErrors.startDate}><Input id="startDate" type="date" value={v.startDate} onChange={set("startDate")} required /></F>
            <F id="preferredTime" label="Preferred contact time"><NativeSelect id="preferredTime" value={v.preferredTime ?? ""} onChange={set("preferredTime")}><option value="">Any</option><option>Morning</option><option>Afternoon</option><option>Evening</option></NativeSelect></F>
            <fieldset className="space-y-1.5"><legend className="text-sm font-medium">Communication channels</legend>
              <div className="flex flex-wrap gap-3 pt-1 text-sm">{[["phone_call", "Phone"], ["whatsapp", "WhatsApp"], ["video_call", "Video"], ["email", "Email"]].map(([k, l]) => (
                <label key={k} className="flex items-center gap-1.5"><Checkbox checked={channels.includes(k)} onChange={(e) => setChannels((c) => e.target.checked ? [...c, k] : c.filter((x) => x !== k))} />{l}</label>
              ))}</div>
            </fieldset>
            <F id="careConsent" label="Care data-processing consent" hint="Record how consent was obtained in the note."><NativeSelect id="careConsent" value={v.careConsent} onChange={set("careConsent")}><option value="pending">Pending</option><option value="granted">Granted</option></NativeSelect></F>
            <div className="space-y-2 pt-6 text-sm">
              <label className="flex items-center gap-2"><Checkbox checked={waConsent} onChange={(e) => setWa(e.target.checked)} /> WhatsApp communication consent</label>
              <label className="flex items-center gap-2"><Checkbox checked={emailConsent} onChange={(e) => setEm(e.target.checked)} /> Email communication consent</label>
            </div>
            <div className="sm:col-span-2"><F id="consentNotes" label="Consent note"><Input id="consentNotes" value={v.consentNotes ?? ""} onChange={set("consentNotes")} placeholder="e.g. Verbal consent recorded on enrolment call" /></F></div>
            <F id="ecName" label="Emergency contact name"><Input id="ecName" value={v.ecName ?? ""} onChange={set("ecName")} /></F>
            <div className="grid grid-cols-2 gap-3">
              <F id="ecRelation" label="Relation"><Input id="ecRelation" value={v.ecRelation ?? ""} onChange={set("ecRelation")} /></F>
              <F id="ecPhone" label="Phone"><Input id="ecPhone" value={v.ecPhone ?? ""} onChange={set("ecPhone")} /></F>
            </div>
          </CardContent>
        </Card>
      </div>
      {canClinical ? (
        <div className="grid gap-6 xl:grid-cols-2">
          <Card>
            <CardHeader><CardTitle>Care plan inputs</CardTitle><CardDescription>Entered by authorised clinical staff only</CardDescription></CardHeader>
            <CardContent className="grid gap-4">
              <F id="diet" label="Dietary preference"><NativeSelect id="diet" value={v.dietaryPreference ?? ""} onChange={set("dietaryPreference")}><option value="">—</option><option value="vegetarian">Vegetarian</option><option value="eggetarian">Eggetarian</option><option value="non-vegetarian">Non-vegetarian</option><option value="vegan">Vegan</option><option value="Jain">Jain</option></NativeSelect></F>
              <F id="goals" label="Patient goals (one per line)"><Textarea id="goals" rows={3} value={v.goals ?? ""} onChange={set("goals")} /></F>
              <F id="conditions" label="Relevant health conditions"><Textarea id="conditions" rows={2} value={v.healthConditions ?? ""} onChange={set("healthConditions")} /></F>
              <F id="clinicianNotes" label="Clinician notes"><Textarea id="clinicianNotes" rows={2} value={v.clinicianNotes ?? ""} onChange={set("clinicianNotes")} /></F>
              <div className="space-y-2">
                <div className="flex items-center justify-between"><Label>Current medications (as reported / prescribed)</Label><Button type="button" size="sm" variant="outline" onClick={() => setMeds((m) => [...m, { name: "", dosage: "", frequency: "" }])}><Plus />Add</Button></div>
                {meds.map((m, i) => (
                  <div key={i} className="grid grid-cols-[1fr_1fr_1fr_auto] gap-2">
                    <Input aria-label="Medication" placeholder="Medication" value={m.name} onChange={(e) => setMeds((all) => all.map((x, j) => j === i ? { ...x, name: e.target.value } : x))} />
                    <Input aria-label="Dosage" placeholder="Dosage" value={m.dosage} onChange={(e) => setMeds((all) => all.map((x, j) => j === i ? { ...x, dosage: e.target.value } : x))} />
                    <Input aria-label="Frequency" placeholder="Frequency" value={m.frequency} onChange={(e) => setMeds((all) => all.map((x, j) => j === i ? { ...x, frequency: e.target.value } : x))} />
                    <Button type="button" size="icon" variant="ghost" aria-label="Remove" onClick={() => setMeds((all) => all.filter((_, j) => j !== i))}><Trash2 /></Button>
                  </div>
                ))}
                <p className="text-xs text-muted-foreground">Recorded for coordination only. This system never suggests medication changes.</p>
              </div>
            </CardContent>
          </Card>
          <Card>
            <CardHeader><CardTitle>Baseline measurements</CardTitle><CardDescription>Optional at registration — missing values become pending items</CardDescription></CardHeader>
            <CardContent className="grid gap-4 sm:grid-cols-2">
              <F id="hba1c" label="HbA1c (%)" error={fieldErrors["baseline.hba1c"]}><Input id="hba1c" type="number" step="0.1" value={v.hba1c ?? ""} onChange={set("hba1c")} /></F>
              <F id="hba1cDate" label="HbA1c date"><Input id="hba1cDate" type="date" value={v.hba1cDate ?? ""} onChange={set("hba1cDate")} /></F>
              <div className="grid grid-cols-[1fr_100px] gap-2"><F id="fasting" label="Fasting glucose"><Input id="fasting" type="number" step="0.1" value={v.fasting ?? ""} onChange={set("fasting")} /></F><F id="fastingUnit" label="Unit"><NativeSelect id="fastingUnit" value={v.fastingUnit} onChange={set("fastingUnit")}><option>mg/dL</option><option>mmol/L</option></NativeSelect></F></div>
              <F id="fastingDate" label="Fasting date"><Input id="fastingDate" type="date" value={v.fastingDate ?? ""} onChange={set("fastingDate")} /></F>
              <div className="grid grid-cols-[1fr_100px] gap-2"><F id="postMeal" label="Post-meal glucose"><Input id="postMeal" type="number" step="0.1" value={v.postMeal ?? ""} onChange={set("postMeal")} /></F><F id="postMealUnit" label="Unit"><NativeSelect id="postMealUnit" value={v.postMealUnit} onChange={set("postMealUnit")}><option>mg/dL</option><option>mmol/L</option></NativeSelect></F></div>
              <F id="postMealDate" label="Post-meal date"><Input id="postMealDate" type="date" value={v.postMealDate ?? ""} onChange={set("postMealDate")} /></F>
              <F id="weight" label="Weight (kg)"><Input id="weight" type="number" step="0.1" value={v.weight ?? ""} onChange={set("weight")} /></F>
              <div className="grid grid-cols-2 gap-2"><F id="height" label="Height (cm)"><Input id="height" type="number" value={v.height ?? ""} onChange={set("height")} /></F><F id="waist" label="Waist (cm)"><Input id="waist" type="number" value={v.waist ?? ""} onChange={set("waist")} /></F></div>
              <div className="sm:col-span-2"><F id="baselineSource" label="Source of these values"><NativeSelect id="baselineSource" value={v.baselineSource} onChange={set("baselineSource")}><option value="patient_reported">Patient-reported</option><option value="lab_report">From lab report</option><option value="clinical_verified">Clinically verified</option></NativeSelect></F></div>
            </CardContent>
          </Card>
        </div>
      ) : (
        <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">Clinical details (baseline values, medications, conditions) are entered by the assigned nutritionist. They appear as pending items on the patient&apos;s profile.</p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="outline" asChild><Link href="/patients">Cancel</Link></Button>
        <Button type="submit" size="lg" disabled={pending}>{pending ? <Loader2 className="animate-spin" /> : <UserPlus />}Register patient &amp; generate journey</Button>
      </div>

      <Dialog open={Boolean(dups)} onOpenChange={(o) => !o && setDups(null)}>
        <DialogContent>
          <DialogHeader><DialogTitle>Possible duplicate patient</DialogTitle><DialogDescription>These existing records match the configured duplicate rules. Open the existing record, or confirm this is a different person.</DialogDescription></DialogHeader>
          <ul className="space-y-2">
            {dups?.map((d) => (
              <li key={d.id} className="flex items-center justify-between rounded-lg border p-3 text-sm">
                <div><p className="font-medium">{d.fullName}</p><p className="text-xs text-muted-foreground">{d.patientCode} · {d.reasons.join(", ")}</p></div>
                <Button size="sm" variant="outline" asChild><Link href={`/patients/${d.id}`}>Open</Link></Button>
              </li>
            ))}
          </ul>
          <div className="space-y-1.5"><Label htmlFor="override">Reason this is a different patient</Label><Textarea id="override" value={overrideReason} onChange={(e) => setOverrideReason(e.target.value)} rows={2} placeholder="e.g. Family members sharing one phone number" /></div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDups(null)}>Go back</Button>
            <Button disabled={overrideReason.trim().length < 5 || pending} onClick={() => { setDups(null); run(payload(overrideReason)); }}>Create anyway</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </form>
  );
}
