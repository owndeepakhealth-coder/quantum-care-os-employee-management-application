/**
 * Demo data seeder — ALL PEOPLE AND PATIENTS ARE FICTIONAL.
 *
 * Instead of inserting finished rows, this script drives the real services with a
 * simulated clock: patients are registered over the last ~100 days, journeys are
 * generated, and follow-ups are completed / missed / unreachable in chronological
 * order. Points, wallets, escalations and reports are therefore produced by the same
 * code paths as production.   Usage: npm run db:seed  (add --force to reseed)
 */
import "dotenv/config";
import { and, asc, eq, inArray, lt, sql } from "drizzle-orm";
import { pool, withActor, withSystem, type Actor } from "../src/server/db";
import { employeeLeaves, employees, journeyTemplates, membershipPlans, notifications, patientMedications, patientMetrics, tasks, teams, users, lifestyleLogs, patients } from "../src/server/db/schema";
import { hashPassword, randomToken } from "../src/server/crypto";
import { seedBaseConfig } from "../src/server/seed/base";
import { createPatient } from "../src/server/services/patients";
import { completeTask, startTask, verifyTask } from "../src/server/services/tasks";
import { assignPatient } from "../src/server/services/assignment";
import { approveRedemption, markPaid, requestClarification, requestRedemption } from "../src/server/services/redemptions";
import { fileAppeal, getWallet, nominateRecognition, verifyLedger } from "../src/server/services/rewards";
import { recordLifestyle } from "../src/server/services/health";
import { addComment, startConversation, sendMessage } from "../src/server/services/collaboration";
import { requestLeave } from "../src/server/services/team";
import { processDueReminders, } from "../src/server/services/reminders";
import { runTick } from "../src/server/jobs/scheduler";
import { bulkSetReviewCalls } from "../src/server/services/review-calls";
import { addDaysStr, dateStr, zoned } from "../src/lib/time";

const PASSWORD = "Demo@2026care";
const NOW = new Date();
let s = 20261101;
const rand = () => ((s = (s * 1664525 + 1013904223) % 4294967296), s / 4294967296);
const pick = <T,>(a: T[]) => a[Math.floor(rand() * a.length)];
const between = (a: number, b: number) => a + rand() * (b - a);
const daysAgo = (d: number, time = "11:00") => zoned(dateStr(new Date(NOW.getTime() - d * 86400_000)), time);

const STAFF = [
  { key: "founder", name: "Dr. Deepak (Founder)", email: "founder@quantumcare.demo", role: "super_admin", code: "QC-ADM-01", designation: "Founder & Chief Physician", clinician: true, max: 0 },
  { key: "ananya", name: "Ananya Rao", email: "ananya.rao@quantumcare.demo", role: "team_leader", code: "QC-TL-01", designation: "Team Leader – Alpha", max: 10 },
  { key: "vikram", name: "Vikram Mehta", email: "vikram.mehta@quantumcare.demo", role: "team_leader", code: "QC-TL-02", designation: "Team Leader – Beta", max: 10 },
  { key: "priya", name: "Priya Sharma", email: "priya.sharma@quantumcare.demo", role: "nutritionist", code: "QC-NU-01", designation: "Senior Nutritionist", team: "alpha", max: 40, onTime: 0.93 },
  { key: "rahul", name: "Rahul Verma", email: "rahul.verma@quantumcare.demo", role: "nutritionist", code: "QC-NU-02", designation: "Patient Success Manager", team: "alpha", max: 35, onTime: 0.74 },
  { key: "sneha", name: "Sneha Iyer", email: "sneha.iyer@quantumcare.demo", role: "nutritionist", code: "QC-NU-03", designation: "Nutritionist", team: "beta", max: 40, onTime: 0.88 },
  { key: "arjun", name: "Arjun Nair", email: "arjun.nair@quantumcare.demo", role: "nutritionist", code: "QC-NU-04", designation: "Nutritionist", team: "beta", max: 35, onTime: 0.7 },
  { key: "kavya", name: "Kavya Reddy", email: "kavya.reddy@quantumcare.demo", role: "nutritionist", code: "QC-NU-05", designation: "Patient Success Manager", team: "beta", max: 30, onTime: 0.86 },
  { key: "meera", name: "Meera Joshi", email: "meera.joshi@quantumcare.demo", role: "operations", code: "QC-OP-01", designation: "Operations Lead", opsLead: true, max: 0, onTime: 0.9 },
  { key: "rohan", name: "Rohan Gupta", email: "rohan.gupta@quantumcare.demo", role: "operations", code: "QC-OP-02", designation: "Operations Executive", max: 0, onTime: 0.82 },
] as const;

const PATIENTS: { name: string; gender: string; age: number; city: string; state: string; lang: string; diet: string; plan: string; ago: number; nut: string; goals: string[]; conditions: string; hard?: boolean; hba1c: number; fasting: number }[] = [
  { name: "Rajesh Kumar Nair", gender: "male", age: 54, city: "Kochi", state: "Kerala", lang: "Malayalam", diet: "non-vegetarian", plan: "QM-6M", ago: 104, nut: "priya", goals: ["Bring HbA1c closer to target agreed with physician", "Walk 7,000 steps daily"], conditions: "Type 2 diabetes (8 yrs), hypertension", hba1c: 8.9, fasting: 168 },
  { name: "Sunita Deshpande", gender: "female", age: 49, city: "Pune", state: "Maharashtra", lang: "Marathi", diet: "vegetarian", plan: "QM-6M", ago: 98, nut: "sneha", goals: ["Reduce post-meal spikes", "Improve sleep routine"], conditions: "Type 2 diabetes (5 yrs), hypothyroidism", hba1c: 8.1, fasting: 151 },
  { name: "Mohammed Irfan Shaikh", gender: "male", age: 58, city: "Hyderabad", state: "Telangana", lang: "Urdu", diet: "non-vegetarian", plan: "QM-12M", ago: 95, nut: "arjun", goals: ["Lose 6 kg safely", "Consistent meal timings"], conditions: "Type 2 diabetes (11 yrs), dyslipidaemia", hba1c: 9.4, fasting: 182, hard: true },
  { name: "Geeta Ramaswamy", gender: "female", age: 61, city: "Chennai", state: "Tamil Nadu", lang: "Tamil", diet: "vegetarian", plan: "QM-3M", ago: 90, nut: "kavya", goals: ["Understand carbohydrate portions", "Evening walks 5 days a week"], conditions: "Type 2 diabetes (14 yrs), osteoarthritis knees", hba1c: 7.8, fasting: 142 },
  { name: "Prakash Joshi", gender: "male", age: 46, city: "Ahmedabad", state: "Gujarat", lang: "Gujarati", diet: "vegetarian", plan: "QM-3M", ago: 84, nut: "rahul", goals: ["Reduce sweet cravings", "Weight loss 4 kg"], conditions: "Type 2 diabetes (3 yrs)", hba1c: 8.4, fasting: 160 },
  { name: "Anjali Mukherjee", gender: "female", age: 52, city: "Kolkata", state: "West Bengal", lang: "Bengali", diet: "non-vegetarian", plan: "QM-6M", ago: 77, nut: "priya", goals: ["Better energy through the day", "Regular breakfast"], conditions: "Type 2 diabetes (6 yrs), PCOS history", hba1c: 7.6, fasting: 138 },
  { name: "Suresh Patil", gender: "male", age: 63, city: "Nashik", state: "Maharashtra", lang: "Marathi", diet: "eggetarian", plan: "QM-3M", ago: 70, nut: "sneha", goals: ["Manage weekend eating", "Morning yoga"], conditions: "Type 2 diabetes (15 yrs), CKD stage 2 (per physician)", hba1c: 8.7, fasting: 170 },
  { name: "Fatima Begum Qureshi", gender: "female", age: 57, city: "Lucknow", state: "Uttar Pradesh", lang: "Hindi", diet: "non-vegetarian", plan: "QM-6M", ago: 64, nut: "arjun", goals: ["Improve glucose log consistency", "Reduce rice portions"], conditions: "Type 2 diabetes (9 yrs)", hba1c: 9.1, fasting: 176 },
  { name: "Venkat Subramanian", gender: "male", age: 50, city: "Bengaluru", state: "Karnataka", lang: "Kannada", diet: "vegetarian", plan: "QM-12M", ago: 58, nut: "kavya", goals: ["Desk-job activity breaks", "Lose 5 kg"], conditions: "Type 2 diabetes (4 yrs), fatty liver (per USG)", hba1c: 7.9, fasting: 147 },
  { name: "Kamala Pillai", gender: "female", age: 66, city: "Thiruvananthapuram", state: "Kerala", lang: "Malayalam", diet: "vegetarian", plan: "QM-3M", ago: 52, nut: "rahul", goals: ["Consistent dinner timing", "Gentle daily walk"], conditions: "Type 2 diabetes (18 yrs), hypertension", hba1c: 8.2, fasting: 155, hard: true },
  { name: "Harpreet Singh Gill", gender: "male", age: 48, city: "Ludhiana", state: "Punjab", lang: "Punjabi", diet: "vegetarian", plan: "QM-6M", ago: 47, nut: "priya", goals: ["Reduce late-night snacking", "Strength training twice a week"], conditions: "Type 2 diabetes (2 yrs)", hba1c: 8.0, fasting: 149 },
  { name: "Nirmala Agarwal", gender: "female", age: 55, city: "Jaipur", state: "Rajasthan", lang: "Hindi", diet: "Jain", plan: "QM-3M", ago: 41, nut: "sneha", goals: ["Jain-friendly meal plan", "Improve sleep"], conditions: "Type 2 diabetes (7 yrs)", hba1c: 7.7, fasting: 141 },
  { name: "Dinesh Chauhan", gender: "male", age: 59, city: "Indore", state: "Madhya Pradesh", lang: "Hindi", diet: "vegetarian", plan: "QM-3M", ago: 36, nut: "arjun", goals: ["Cut down tea with sugar", "Walk after meals"], conditions: "Type 2 diabetes (10 yrs)", hba1c: 8.6, fasting: 165 },
  { name: "Shobha Kulkarni", gender: "female", age: 51, city: "Belagavi", state: "Karnataka", lang: "Kannada", diet: "vegetarian", plan: "QM-6M", ago: 30, nut: "kavya", goals: ["Family-friendly recipes", "Lose 3 kg"], conditions: "Type 2 diabetes (4 yrs)", hba1c: 7.5, fasting: 136 },
  { name: "Ashok Menon", gender: "male", age: 62, city: "Kozhikode", state: "Kerala", lang: "Malayalam", diet: "non-vegetarian", plan: "QM-3M", ago: 26, nut: "rahul", goals: ["Reduce fried food", "Morning walk"], conditions: "Type 2 diabetes (12 yrs), CAD (on physician follow-up)", hba1c: 8.3, fasting: 158 },
  { name: "Rekha Saxena", gender: "female", age: 47, city: "Bhopal", state: "Madhya Pradesh", lang: "Hindi", diet: "vegetarian", plan: "QM-12M", ago: 21, nut: "priya", goals: ["Manage stress eating", "Yoga 4 days/week"], conditions: "Type 2 diabetes (1 yr)", hba1c: 7.4, fasting: 133 },
  { name: "Gopal Krishnan", gender: "male", age: 64, city: "Coimbatore", state: "Tamil Nadu", lang: "Tamil", diet: "vegetarian", plan: "QM-3M", ago: 17, nut: "sneha", goals: ["Portion control", "Daily glucose log"], conditions: "Type 2 diabetes (16 yrs)", hba1c: 8.8, fasting: 172 },
  { name: "Meenakshi Sundaram", gender: "female", age: 58, city: "Madurai", state: "Tamil Nadu", lang: "Tamil", diet: "vegetarian", plan: "QM-6M", ago: 13, nut: "kavya", goals: ["Reduce white rice", "Evening walk"], conditions: "Type 2 diabetes (9 yrs), hypothyroidism", hba1c: 8.0, fasting: 150 },
  { name: "Ramesh Thakur", gender: "male", age: 53, city: "Shimla", state: "Himachal Pradesh", lang: "Hindi", diet: "non-vegetarian", plan: "QM-3M", ago: 10, nut: "arjun", goals: ["Lose 5 kg", "Quit sugary drinks"], conditions: "Type 2 diabetes (5 yrs)", hba1c: 9.0, fasting: 178 },
  { name: "Usha Rani Reddy", gender: "female", age: 60, city: "Vijayawada", state: "Andhra Pradesh", lang: "Telugu", diet: "non-vegetarian", plan: "QM-6M", ago: 8, nut: "auto", goals: ["Consistent meal timings"], conditions: "Type 2 diabetes (13 yrs)", hba1c: 8.5, fasting: 162 },
  { name: "Vijay Bhatt", gender: "male", age: 45, city: "Vadodara", state: "Gujarat", lang: "Gujarati", diet: "vegetarian", plan: "QM-3M", ago: 6, nut: "auto", goals: ["Weight loss", "Walk 30 min"], conditions: "Type 2 diabetes (newly diagnosed)", hba1c: 8.2, fasting: 157 },
  { name: "Pooja Malhotra", gender: "female", age: 44, city: "New Delhi", state: "Delhi", lang: "Hindi", diet: "vegetarian", plan: "QM-12M", ago: 4, nut: "auto", goals: ["Office lunch planning", "Better sleep"], conditions: "Type 2 diabetes (3 yrs)", hba1c: 7.6, fasting: 139 },
  { name: "Sanjay Dubey", gender: "male", age: 57, city: "Varanasi", state: "Uttar Pradesh", lang: "Hindi", diet: "vegetarian", plan: "QM-3M", ago: 3, nut: "rahul", goals: ["Reduce sweets"], conditions: "Type 2 diabetes (8 yrs)", hba1c: 8.9, fasting: 169 },
  { name: "Lakshmi Narayanan", gender: "female", age: 62, city: "Mysuru", state: "Karnataka", lang: "Kannada", diet: "vegetarian", plan: "QM-6M", ago: 2, nut: "auto", goals: ["Understand food labels"], conditions: "Type 2 diabetes (11 yrs)", hba1c: 8.1, fasting: 152 },
  { name: "Arvind Rao Hegde", gender: "male", age: 50, city: "Mangaluru", state: "Karnataka", lang: "Tulu", diet: "non-vegetarian", plan: "QM-3M", ago: 1, nut: "auto", goals: [], conditions: "", hba1c: 0, fasting: 0 },
  { name: "Neha Kapadia", gender: "female", age: 43, city: "Mumbai", state: "Maharashtra", lang: "Gujarati", diet: "", plan: "QM-3M", ago: 0, nut: "unassigned", goals: [], conditions: "", hba1c: 0, fasting: 0 },
];

const OPENERS = ["Spoke with {f} over the phone for about {d} minutes.", "Video session with {f} ({d} min).", "Called {f}; we spoke for {d} minutes.", "WhatsApp call with {f} and family member present ({d} min)."];
const CONTENT: Record<string, string[]> = {
  welcome_call: ["Introduced myself and the care team, explained the 90-day roadmap and how follow-ups work.", "Welcomed {f}, walked through the programme structure and agreed preferred call times."],
  initial_consultation: ["Reviewed health history, current routine and reported medications (recorded as reported; no advice on medication changes). Discussed food preferences, typical day of eating and personal goals in detail.", "Completed a detailed health-history review including duration of diabetes, family history, sleep and work schedule. Patient described current diet and activity; goals documented in the care plan."],
  data_collection: ["Collected recent lab report and home glucose readings; uploaded and noted dates and units.", "Patient shared baseline readings and last HbA1c report; noted missing post-meal values to collect next week."],
  nutrition_plan: ["Discussed the personalised plate model, portion sizes for rice/roti and protein at each meal; agreed on a two-week starting plan.", "Adjusted the plan for festival season, swapped evening snacks and agreed on a simple grocery list."],
  lifestyle_review: ["Reviewed daily routine, physical activity, sleep timings and stress triggers; identified realistic walking slots.", "Walked through the weekly routine; agreed to shift dinner earlier and add a 15-minute walk after lunch."],
  follow_up: ["Checked adherence to the plan; patient followed breakfast and lunch changes most days.", "Adherence check-in: dinner timing improved, weekend eating remains a challenge."],
  weekly_review: ["Weekly review of food diary and glucose log; discussed patterns after dinner and weekend meals.", "Reviewed the week: activity on 4 days, sleep around 6.5 hours, food diary mostly complete."],
  monthly_review: ["Monthly progress review against goals: adherence, activity, sleep, glucose log consistency and patient-reported energy. Agreed priorities for the coming month and documented barriers.", "Structured monthly review completed: compared baseline habits with current routine, discussed what is working and what is not, and refreshed goals for next month."],
  lab_review: ["Reviewed follow-up lab report shared by patient and noted values for the physician review.", "Lab report reviewed and filed; patient advised to discuss results with the treating physician."],
  renewal_planning: ["Discussed continuation of care after the current cycle and what the next phase would focus on.", "Continuation planning conversation; patient interested in continuing with lower-frequency check-ins."],
  membership_review: ["Comprehensive review of the full cycle: habits built, goals met and pending, documented patient feedback and agreed next steps for the care plan. Physician review of clinical values recommended as usual.", "Day 90 comprehensive progress review completed with patient and spouse; summarised progress against individual goals and agreed on the next care cycle."],
  admin_onboarding: ["Verified membership plan and dates, recorded consent status and communication preferences.", "Onboarding checklist completed: plan confirmed, consent recorded, preferred contact times saved."],
  admin_issue: ["Collected pending details and updated the record.", "Followed up for pending documents and updated the patient record."],
  adhoc_followup: ["Quick follow-up call as agreed."],
  consultation: ["Consultation completed as scheduled; reviewed plan adherence and questions from the patient in detail."],
};
const BARRIERS = ["Late working hours make dinner timing difficult.", "Family meals are rice-heavy; patient finds portion changes hard.", "Knee pain limits walking duration.", "Frequent travel for work.", "Festive season sweets at home.", "Poor sleep due to night shifts.", "Forgets to log glucose readings on weekends."];
const ACTIONS = ["Patient will try a 15-minute walk after dinner on 5 days.", "Share food photos on WhatsApp for 3 days.", "Replace evening biscuits with roasted chana.", "Log fasting readings daily and post-meal twice a week.", "Shift dinner to before 8:30 pm on weekdays.", "Try the two-plate method at lunch."];

async function main() {
  const force = process.argv.includes("--force");
  const existing = await withSystem((tx) => tx.select({ id: users.id }).from(users).limit(1));
  if (existing.length && !force) {
    console.log("Database already has users — skipping demo seed (use --force after `npm run db:reset`).");
    return;
  }
  console.log("Seeding base configuration…");
  const tpl = await withSystem((tx) => seedBaseConfig(tx, { demoThresholds: true }));

  console.log("Creating fictional staff…");
  const pw = await hashPassword(PASSWORD);
  const actors: Record<string, Actor> = {};
  await withSystem(async (tx) => {
    const created: Record<string, string> = {};
    for (const st of STAFF) {
      const [u] = await tx.insert(users).values({ email: st.email, passwordHash: pw, fullName: st.name, handle: st.email.split("@")[0], role: st.role, calendarToken: randomToken(24), createdAt: daysAgo(130) }).returning();
      created[st.key] = u.id;
    }
    const [alpha] = await tx.insert(teams).values({ name: "Team Alpha", description: "North & West zone patients", leaderId: created.ananya }).returning();
    const [beta] = await tx.insert(teams).values({ name: "Team Beta", description: "South & East zone patients", leaderId: created.vikram }).returning();
    for (const st of STAFF) {
      const team = "team" in st ? (st.team === "alpha" ? alpha.id : beta.id) : st.key === "ananya" ? alpha.id : st.key === "vikram" ? beta.id : null;
      await tx.insert(employees).values({ userId: created[st.key], employeeCode: st.code, designation: st.designation, teamId: team, maxPatients: st.max, isClinician: "clinician" in st && st.clinician, isOperationsLead: "opsLead" in st && st.opsLead, acceptsNewPatients: st.role === "nutritionist", joinedOn: "2025-04-01" });
      actors[st.key] = { id: created[st.key], role: st.role, name: st.name, email: st.email, teamId: team, isClinician: "clinician" in st && st.clinician, isOperationsLead: "opsLead" in st && st.opsLead };
    }
  });
  const byId = new Map(Object.entries(actors).map(([k, a]) => [a.id, { key: k, actor: a }]));
  const plans = await withSystem((tx) => tx.select().from(membershipPlans));
  const planId = (code: string) => plans.find((p) => p.code === code)!.id;

  console.log("Registering fictional patients over the last 104 days…");
  const patientMeta = new Map<string, (typeof PATIENTS)[number]>();
  const baseWeight = new Map<string, number>();
  for (const [i, sp] of [...PATIENTS].sort((a, b) => b.ago - a.ago).entries()) {
    const creator = i % 3 === 2 ? actors.rohan : actors.meera;
    const at = new Date(daysAgo(sp.ago, "10:15").getTime() + (sp.ago === 0 ? -3 * 3600_000 : 0));
    const regAt = at > NOW ? new Date(NOW.getTime() - 3600_000) : at;
    const startDate = dateStr(regAt);
    const res = await withActor(creator, (tx) =>
      createPatient(tx, creator, {
        fullName: sp.name, phone: `+91 9${String(800000000 + i * 7919).slice(0, 9)}`, email: sp.ago > 1 ? `${sp.name.split(" ")[0].toLowerCase()}.${i}@example.com` : undefined,
        age: sp.age, gender: sp.gender, city: sp.city, state: sp.state, preferredLanguage: sp.lang, dietaryPreference: sp.diet || undefined, goals: sp.goals,
        emergencyContact: sp.ago > 1 ? { name: "Family member (fictional)", relation: "Spouse", phone: `+91 9${String(700000000 + i * 104729).slice(0, 9)}` } : undefined,
        communication: { channels: ["phone_call", "whatsapp"], preferredTime: pick(["Morning", "Afternoon", "Evening"]) },
        consent: { careDataProcessing: sp.ago > 0 ? "granted" : "pending", whatsapp: true, email: sp.ago > 1 },
        planId: planId(sp.plan), enrollmentDate: startDate, startDate,
        nutritionistId: sp.nut === "auto" ? "auto" : sp.nut === "unassigned" ? "unassigned" : actors[sp.nut].id,
        source: i % 4 === 0 ? "ghl" : "manual",
      }, regAt),
    );
    patientMeta.set(res.patient.id, sp);
    baseWeight.set(res.patient.id, Math.round(between(62, 92)));
    // Baseline clinical values recorded by the nutritionist (clinical staff only).
    if (sp.hba1c) {
      await withSystem((tx) => tx.insert(patientMetrics).values([
        { patientId: res.patient.id, metricType: "hba1c", value: sp.hba1c, unit: "%", measuredAt: new Date(regAt.getTime() - 10 * 86400_000), source: "lab_report", isBaseline: true, createdAt: regAt },
        { patientId: res.patient.id, metricType: "fasting_glucose", value: sp.fasting, unit: "mg/dL", measuredAt: regAt, source: "patient_reported", isBaseline: true, createdAt: regAt },
        { patientId: res.patient.id, metricType: "post_meal_glucose", value: Math.round(sp.fasting * 1.45), unit: "mg/dL", measuredAt: regAt, source: "patient_reported", isBaseline: true, createdAt: regAt },
        { patientId: res.patient.id, metricType: "weight", value: baseWeight.get(res.patient.id)!, unit: "kg", measuredAt: regAt, source: "clinical_verified", isBaseline: true, createdAt: regAt },
        { patientId: res.patient.id, metricType: "height", value: Math.round(between(150, 178)), unit: "cm", measuredAt: regAt, source: "clinical_verified", isBaseline: true, createdAt: regAt },
      ]));
      await withSystem((tx) => tx.insert(patientMedications).values({ patientId: res.patient.id, name: pick(["Metformin (as prescribed)", "Glimepiride + Metformin (as prescribed)", "Sitagliptin (as prescribed)"]), dosage: "As prescribed by treating physician", frequency: "As prescribed", source: "patient_reported", createdAt: regAt }));
    }
  }

  console.log("Simulating follow-up history (this exercises the real completion, reward and escalation services)…");
  const processed = new Set<string>();
  let completed = 0, unsuccessful = 0, leftOpen = 0;
  for (let round = 0; round < 12; round++) {
    const due = await withSystem((tx) =>
      tx.select().from(tasks).where(and(inArray(tasks.status, ["open", "in_progress"]), lt(tasks.dueAt, new Date(NOW.getTime() - 2 * 3600_000)))).orderBy(asc(tasks.scheduledAt)),
    );
    const todo = due.filter((t) => !processed.has(t.id));
    if (!todo.length) break;
    for (const t of todo) {
      processed.add(t.id);
      if (!t.assigneeId) continue;
      const who = byId.get(t.assigneeId);
      if (!who) continue;
      const staff = STAFF.find((x) => x.key === who.key)!;
      const pm = patientMeta.get(t.patientId)!;
      const first = pm.name.split(" ")[0];
      const recent = t.dueAt.getTime() > NOW.getTime() - 4 * 86400_000;
      const r = rand();
      if (recent && r < 0.16) { leftOpen++; continue; } // realistic backlog: overdue right now
      const unsuccessfulP = pm.hard ? 0.45 : 0.07;
      const isAdmin = t.assigneeRole === "operations";
      const window = t.dueAt.getTime() - t.scheduledAt.getTime();
      const onTime = rand() < ("onTime" in staff ? staff.onTime : 0.85);
      let at = onTime ? new Date(t.scheduledAt.getTime() + between(0.05, 0.85) * window) : new Date(t.dueAt.getTime() + between(2, 30) * 3600_000);
      if (at > NOW) at = new Date(NOW.getTime() - between(1, 3) * 3600_000);
      if (at < t.scheduledAt) at = new Date(t.scheduledAt.getTime() + 10 * 60_000);
      const fail = !isAdmin && rand() < unsuccessfulP;
      const dur = Math.round(between(15, 45));
      const content = (CONTENT[t.taskType] ?? CONTENT.follow_up).map((c) => c.replace(/\{f\}/g, first));
      const summary = isAdmin
        ? `${pick(content)} Reference ${t.id.slice(0, 6)}.`
        : fail
          ? `Tried calling ${first} at ${at.getHours() % 12 || 12}:${String(at.getMinutes()).padStart(2, "0")} and again 30 minutes later — no answer. Sent a WhatsApp message asking for a convenient time.`
          : `${pick(OPENERS).replace("{f}", first).replace("{d}", String(dur))} ${pick(content)} ${pick(["Patient sounded motivated.", "Patient raised questions about festival meals.", "Spouse joined the call and will support meal changes.", "Patient reported feeling more energetic this week."])}`;
      const nextStep = t.taskType === "membership_review" ? (pm.plan === "QM-3M" ? "none" : "transition") : "none";
      try {
        await withActor(who.actor, async (tx) => {
          if (!isAdmin) await startTask(tx, who.actor, t.id, new Date(at.getTime() - dur * 60_000));
          await completeTask(tx, who.actor, t.id, {
            outcome: fail ? "contact_unsuccessful" : "completed",
            contactMethod: isAdmin ? "internal" : fail ? "phone_call" : pick(["phone_call", "video_call", "whatsapp"]),
            contactAt: new Date(at.getTime() - 5 * 60_000),
            patientResponded: !fail && !isAdmin ? true : false,
            summary: summary.length < 90 && !fail && !isAdmin ? summary + " Discussed progress and documented key points for the care plan." : summary,
            barriers: fail || isAdmin ? "" : pick(BARRIERS),
            actionsAgreed: fail || isAdmin ? "" : pick(ACTIONS),
            nextFollowUpAt: fail || isAdmin ? null : new Date(at.getTime() + 7 * 86400_000),
            durationMinutes: fail || isAdmin ? null : dur,
            acknowledgeMissing: true,
            journeyNextStep: nextStep,
            transitionTemplateId: nextStep === "transition" ? tpl.continuationTemplateId : undefined,
          }, at);
        });
        if (fail) unsuccessful++; else completed++;
      } catch (e) {
        console.warn(`  ! could not complete "${t.title}": ${(e as Error).message}`);
      }
    }
  }
  console.log(`  ${completed} completed, ${unsuccessful} unreachable attempts, ${leftOpen} left overdue`);

  console.log("Team leader evidence reviews…");
  const pending = await withSystem((tx) => tx.select().from(tasks).where(eq(tasks.verificationStatus, "pending")).orderBy(asc(tasks.completedAt)));
  let reviewed = 0;
  for (const t of pending) {
    if (!t.completedBy || !t.completedAt) continue;
    const reviewAt = new Date(t.completedAt.getTime() + 20 * 3600_000);
    if (reviewAt > new Date(NOW.getTime() - 6 * 86400_000)) continue; // recent ones stay in the review queue
    const emp = byId.get(t.completedBy)!;
    const leader = STAFF.find((x) => x.key === emp.key && "team" in x) as { team?: string } | undefined;
    const tl = leader?.team === "alpha" ? actors.ananya : actors.vikram;
    const reject = emp.key === "rahul" && rand() < 0.3;
    await withActor(tl, (tx) => verifyTask(tx, tl, t.id, reject ? { decision: "rejected", note: "Summary does not describe what was reviewed against the monthly goals; please document the comparison with baseline habits.", documentationScore: 2 } : { decision: "approved", note: "Evidence reviewed — clear documentation of goals and barriers.", documentationScore: pick([4, 5, 5]) }, reviewAt));
    reviewed++;
  }
  console.log(`  ${reviewed} reviews recorded`);

  console.log("Patient-reported readings & lifestyle logs…");
  const allPatients = await withSystem((tx) => tx.select().from(patients));
  for (const p of allPatients) {
    const sp = patientMeta.get(p.id);
    if (!sp?.hba1c) continue;
    const weeks = Math.floor(sp.ago / 7);
    const rows: (typeof patientMetrics.$inferInsert)[] = [];
    const logs: (typeof lifestyleLogs.$inferInsert)[] = [];
    for (let w = 1; w <= weeks; w++) {
      const at = daysAgo(sp.ago - w * 7, "08:00");
      const drift = Math.min(0.18, w * 0.012);
      rows.push({ patientId: p.id, metricType: "fasting_glucose", value: Math.round(sp.fasting * (1 - drift) + between(-12, 12)), unit: "mg/dL", measuredAt: at, source: "patient_reported", createdAt: at });
      rows.push({ patientId: p.id, metricType: "post_meal_glucose", value: Math.round(sp.fasting * 1.45 * (1 - drift) + between(-18, 18)), unit: "mg/dL", measuredAt: new Date(at.getTime() + 4 * 3600_000), source: "patient_reported", createdAt: at });
      if (w % 2 === 0) rows.push({ patientId: p.id, metricType: "weight", value: Math.round(((baseWeight.get(p.id) ?? 80) - w * 0.25 + between(-0.4, 0.4)) * 10) / 10, unit: "kg", measuredAt: at, source: "patient_reported", createdAt: at });
      logs.push({ patientId: p.id, logDate: dateStr(at), dietAdherence: Math.min(5, Math.max(1, Math.round(between(2.5, 4.8)))), activityMinutes: Math.round(between(10, 50)), sleepHours: Math.round(between(5.5, 7.8) * 10) / 10, sleepQuality: Math.round(between(2, 5)), source: "patient_reported", createdAt: at });
    }
    if (sp.ago > 82) rows.push({ patientId: p.id, metricType: "hba1c", value: Math.round((sp.hba1c - between(0.3, 0.9)) * 10) / 10, unit: "%", measuredAt: daysAgo(sp.ago - 82), source: "lab_report", createdAt: daysAgo(sp.ago - 82) });
    if (rows.length) await withSystem((tx) => tx.insert(patientMetrics).values(rows));
    if (logs.length) await withSystem((tx) => tx.insert(lifestyleLogs).values(logs));
  }
  // A patient-reported concerning symptom → clinical escalation following protocol.
  const suresh = allPatients.find((p) => p.fullName === "Suresh Patil")!;
  await withActor(actors.sneha, (tx) => recordLifestyle(tx, actors.sneha, suresh.id, { logDate: dateStr(daysAgo(1)), dietAdherence: 3, symptoms: "Reports blurred vision in the evenings for the last 3 days and feeling unusually tired.", symptomConcerning: true, severity: "high" }, daysAgo(1, "17:20")));

  console.log("Reassignment with handover note…");
  const kamala = allPatients.find((p) => p.fullName === "Kamala Pillai")!;
  await withActor(actors.ananya, (tx) => assignPatient(tx, actors.ananya, { patientId: kamala.id, nutritionistId: actors.priya.id, reason: "Balancing workload — Rahul's caseload above target and patient prefers morning calls", handoverNote: "Kamala prefers calls between 9–10 am; daughter (fictional) helps with the glucose log. Two unanswered calls last week — try WhatsApp first." }, daysAgo(3, "12:00")));

  console.log("Wallet redemptions…");
  const pw1 = await withSystem((tx) => getWallet(tx, actors.priya.id));
  const amt1 = Math.min(1000, Math.floor((pw1.availablePoints * 0.7) / 100) * 100);
  if (amt1 >= 500) {
    const r1 = await withActor(actors.priya, (tx) => requestRedemption(tx, actors.priya, { amountRupees: amt1, note: "Monthly reward redemption", idempotencyKey: `seed-priya-${randomToken(6)}` }, daysAgo(9, "18:00")));
    await withActor(actors.founder, (tx) => approveRedemption(tx, actors.founder, r1.request.id, { note: "Approved — consistent on-time follow-ups." }, daysAgo(8, "11:00")));
    await withActor(actors.founder, (tx) => markPaid(tx, actors.founder, r1.request.id, { method: "upi", paymentReference: "UPI-DEMO-24110001", paidAt: daysAgo(7, "16:00") }, daysAgo(7, "16:05")));
  }
  for (const [key, amount, at] of [["sneha", 600, 2], ["rahul", 500, 1]] as const) {
    const w = await withSystem((tx) => getWallet(tx, actors[key].id));
    if (w.availablePoints >= amount) {
      const r = await withActor(actors[key], (tx) => requestRedemption(tx, actors[key], { amountRupees: amount, note: "Requesting payout", idempotencyKey: `seed-${key}-${randomToken(6)}` }, daysAgo(at, "17:00")));
      if (key === "sneha") await withActor(actors.founder, (tx) => requestClarification(tx, actors.founder, r.request.id, "Please confirm whether this should be paid with this month's salary (payroll) or separately via UPI.", daysAgo(1, "10:00")));
    }
  }

  console.log("Recognition, appeals, leave, messages and notes…");
  await withActor(actors.ananya, (tx) => nominateRecognition(tx, actors.ananya, { employeeId: actors.priya.id, note: "Handled a difficult onboarding with excellent empathy; documentation was thorough and the patient has been fully engaged since." }, daysAgo(2, "15:00")));
  await withActor(actors.founder, (tx) => nominateRecognition(tx, actors.founder, { employeeId: actors.sneha.id, note: "Recognised the patient-reported symptom quickly and followed the clinical escalation protocol exactly." }, daysAgo(1, "19:00")));
  const rejected = await withSystem((tx) => tx.select().from(tasks).where(and(eq(tasks.verificationStatus, "rejected"), eq(tasks.completedBy, actors.rahul.id))).limit(1));
  if (rejected[0]) await withActor(actors.rahul, (tx) => fileAppeal(tx, actors.rahul, { taskId: rejected[0].id, reason: "The monthly review notes were entered in the consultation document I uploaded; the comparison with baseline habits is on page 2 of the attached note." }, daysAgo(1, "12:00")));
  const nextTue = addDaysStr(dateStr(NOW), ((9 - new Date(NOW.getTime() + 5.5 * 3600_000).getUTCDay()) % 7) || 7);
  await withActor(actors.vikram, (tx) => requestLeave(tx, actors.vikram, { employeeId: actors.arjun.id, startDate: nextTue, endDate: addDaysStr(nextTue, 1), leaveType: "casual", reason: "Family function" }, daysAgo(2)));
  await withActor(actors.kavya, (tx) => requestLeave(tx, actors.kavya, { startDate: addDaysStr(nextTue, 3), endDate: addDaysStr(nextTue, 3), leaveType: "earned", reason: "Personal work" }, daysAgo(1)));
  const conv = await withActor(actors.priya, (tx) => startConversation(tx, actors.priya, [actors.ananya.id], null, "Hi Ananya, two of my Day 30 reviews this week need a second look before I submit. Can we go through them tomorrow at 10?", daysAgo(1, "18:30")));
  await withActor(actors.ananya, (tx) => sendMessage(tx, actors.ananya, conv, "Sure Priya — 10 am works. Please also add the handover summary for Kamala's file.", daysAgo(1, "18:42")));
  await withActor(actors.ananya, (tx) => addComment(tx, actors.ananya, { entityType: "patient", entityId: kamala.id, patientId: kamala.id, kind: "note", body: "@priya.sharma please prioritise the welcome-back call this week; the patient's daughter is the best contact in the mornings." }, daysAgo(2, "10:00")));

  console.log("Review calls every 15 days for patients who joined 60–90 days ago…");
  const review = await withActor(actors.founder, (tx) => bulkSetReviewCalls(tx, actors.founder, { joinedFrom: dateStr(daysAgo(90)), joinedTo: dateStr(daysAgo(60)), everyDays: 15 }, NOW));
  console.log(`  ${review.updated} patients on a 15-day review cycle`);

  console.log("Running the scheduler at the current time (reminders, overdue alerts, escalations, journey cycles)…");
  for (let i = 0; i < 30; i++) {
    const r = await processDueReminders(NOW, 500);
    if (r.due === 0) break;
  }
  await runTick(NOW);
  await withSystem((tx) => tx.update(notifications).set({ isRead: true, readAt: NOW }).where(lt(notifications.createdAt, new Date(NOW.getTime() - 2 * 86400_000))));
  void sql; void employeeLeaves; void journeyTemplates;

  const ledger = await withSystem((tx) => verifyLedger(tx));
  console.log(ledger.ok ? `✓ Ledger verified: ${ledger.entries} entries, ${ledger.wallets} wallets` : `✗ Ledger problems: ${ledger.problems.join("; ")}`);
  console.log(`\nDemo ready. Sign in with any account below (password: ${PASSWORD})`);
  for (const st of STAFF) console.log(`  ${st.role.padEnd(13)} ${st.email}`);
}

main()
  .then(() => pool.end())
  .catch(async (e) => {
    console.error(e);
    await pool.end();
    process.exit(1);
  });
