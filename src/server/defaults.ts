/**
 * Default, editable configuration seeded on first run. Everything here is stored in
 * the database and can be changed from Settings without code changes; changes to
 * journey templates and reward rules create new versions.
 */
import type { MilestoneDefinition, RewardConditions, TemplateDefinition } from "./db/schema";

export const DEFAULT_TASK_TYPES: {
  code: string; name: string; description: string; category: string; defaultRole: "nutritionist" | "operations" | "team_leader";
  defaultDurationMinutes: number; difficultyWeight: number; minSummaryChars: number; requiresContact: boolean;
}[] = [
  { code: "admin_onboarding", name: "Administrative onboarding", description: "Verify enrolment, consent, communication preferences and documents.", category: "admin", defaultRole: "operations", defaultDurationMinutes: 15, difficultyWeight: 1, minSummaryChars: 20, requiresContact: false },
  { code: "welcome_call", name: "Welcome contact", description: "Introduce the care team, explain the programme and agree communication preferences.", category: "communication", defaultRole: "nutritionist", defaultDurationMinutes: 15, difficultyWeight: 1, minSummaryChars: 30, requiresContact: true },
  { code: "initial_consultation", name: "Initial consultation", description: "Health history review and understanding of routine, diet and goals.", category: "clinical", defaultRole: "nutritionist", defaultDurationMinutes: 45, difficultyWeight: 3, minSummaryChars: 80, requiresContact: true },
  { code: "data_collection", name: "Baseline data & reports", description: "Collect baseline measurements and recent laboratory reports.", category: "clinical", defaultRole: "nutritionist", defaultDurationMinutes: 20, difficultyWeight: 1.5, minSummaryChars: 30, requiresContact: true },
  { code: "nutrition_plan", name: "Nutrition plan discussion", description: "Discuss or adjust the personalised nutrition plan within professional scope.", category: "clinical", defaultRole: "nutritionist", defaultDurationMinutes: 30, difficultyWeight: 2.5, minSummaryChars: 60, requiresContact: true },
  { code: "lifestyle_review", name: "Lifestyle & routine review", description: "Review daily routine, physical activity, sleep and stress.", category: "clinical", defaultRole: "nutritionist", defaultDurationMinutes: 25, difficultyWeight: 2, minSummaryChars: 50, requiresContact: true },
  { code: "follow_up", name: "Adherence follow-up", description: "Check adherence to the agreed plan and identify barriers.", category: "communication", defaultRole: "nutritionist", defaultDurationMinutes: 15, difficultyWeight: 1, minSummaryChars: 30, requiresContact: true },
  { code: "weekly_review", name: "Weekly review", description: "Weekly progress check-in against the care plan.", category: "review", defaultRole: "nutritionist", defaultDurationMinutes: 20, difficultyWeight: 2, minSummaryChars: 50, requiresContact: true },
  { code: "monthly_review", name: "Monthly progress review", description: "Structured monthly review of progress, adherence and goals.", category: "review", defaultRole: "nutritionist", defaultDurationMinutes: 40, difficultyWeight: 3, minSummaryChars: 80, requiresContact: true },
  { code: "lab_review", name: "Lab report review", description: "Review follow-up laboratory reports when clinically indicated.", category: "clinical", defaultRole: "nutritionist", defaultDurationMinutes: 20, difficultyWeight: 2, minSummaryChars: 40, requiresContact: true },
  { code: "renewal_planning", name: "Continuation planning", description: "Discuss continuation of care and membership options.", category: "communication", defaultRole: "nutritionist", defaultDurationMinutes: 20, difficultyWeight: 1.5, minSummaryChars: 40, requiresContact: true },
  { code: "membership_review", name: "Comprehensive membership review", description: "Comprehensive progress review and next-step decision for the care plan.", category: "review", defaultRole: "nutritionist", defaultDurationMinutes: 45, difficultyWeight: 3, minSummaryChars: 80, requiresContact: true },
  { code: "consultation", name: "Scheduled consultation", description: "Consultation scheduled by the operations team.", category: "clinical", defaultRole: "nutritionist", defaultDurationMinutes: 30, difficultyWeight: 2, minSummaryChars: 60, requiresContact: true },
  { code: "admin_issue", name: "Administrative issue", description: "Resolve a pending administrative item (missing documents, consent, details).", category: "admin", defaultRole: "operations", defaultDurationMinutes: 10, difficultyWeight: 1, minSummaryChars: 20, requiresContact: false },
  { code: "outreach_review", name: "Outreach review", description: "Documented review of a patient who has been repeatedly unreachable.", category: "review", defaultRole: "team_leader", defaultDurationMinutes: 20, difficultyWeight: 1.5, minSummaryChars: 40, requiresContact: false },
  { code: "review_call", name: "Review call", description: "Regular progress review call with the patient on a fixed cycle (for example every 15 days).", category: "review", defaultRole: "nutritionist", defaultDurationMinutes: 20, difficultyWeight: 1.5, minSummaryChars: 40, requiresContact: true },
  { code: "adhoc_followup", name: "Ad-hoc follow-up", description: "Additional follow-up agreed with the patient. Not eligible for points.", category: "communication", defaultRole: "nutritionist", defaultDurationMinutes: 15, difficultyWeight: 1, minSummaryChars: 30, requiresContact: true },
];

const m = (x: MilestoneDefinition) => x;

export const DEFAULT_90_DAY_TEMPLATE: TemplateDefinition = {
  cycleDays: 90,
  defaultTime: "10:30",
  defaultDueWindowHours: 8,
  phases: [
    { number: 1, name: "Onboarding & Initial Assessment", startDay: 0, endDay: 7 },
    { number: 2, name: "Lifestyle Implementation", startDay: 8, endDay: 30 },
    { number: 3, name: "Continued Monitoring", startDay: 31, endDay: 60 },
    { number: 4, name: "Progress Evaluation & Continuation", startDay: 61, endDay: 90 },
  ],
  milestones: [
    // Phase 1 — Days 0–7
    m({ key: "admin_onboarding", title: "Registration & administrative onboarding", taskType: "admin_onboarding", day: 0, phase: 1, role: "operations", required: true, priority: "high", time: "11:00", dueWindowHours: 6, onboarding: true, focus: ["Confirm membership plan and dates", "Record consent status", "Confirm communication preferences", "Check emergency contact"] }),
    m({ key: "welcome_contact", title: "Welcome contact", taskType: "welcome_call", day: 0, phase: 1, role: "nutritionist", required: true, priority: "high", time: "12:00", dueWindowHours: 8, onboarding: true, focus: ["Introduce yourself and the care team", "Explain the 90-day roadmap", "Agree preferred contact times"] }),
    m({ key: "initial_consultation", title: "Initial consultation & health history review", taskType: "initial_consultation", day: 1, phase: 1, role: "nutritionist", required: true, priority: "high", onboarding: true, weight: 2, focus: ["Health history and current conditions", "Current medications as reported (do not advise changes)", "Diet pattern and preferences", "Patient goals"] }),
    m({ key: "baseline_collection", title: "Baseline data & reports collection", taskType: "data_collection", day: 2, phase: 1, role: "nutritionist", required: true, priority: "normal", focus: ["Baseline HbA1c with date", "Fasting and post-meal glucose with units", "Weight and measurements", "Recent lab reports"] }),
    m({ key: "nutrition_plan_discussion", title: "Personalised nutrition plan discussion", taskType: "nutrition_plan", day: 3, phase: 1, role: "nutritionist", required: true, priority: "normal", weight: 1.5 }),
    m({ key: "lifestyle_review", title: "Lifestyle & routine review", taskType: "lifestyle_review", day: 4, phase: 1, role: "nutritionist", required: true, priority: "normal", focus: ["Daily routine", "Physical activity", "Sleep", "Stress"] }),
    m({ key: "adherence_checkin", title: "Progress & adherence check-in", taskType: "follow_up", day: 5, phase: 1, role: "nutritionist", required: true, priority: "normal" }),
    m({ key: "first_weekly_review", title: "First weekly review", taskType: "weekly_review", day: 7, phase: 1, role: "nutritionist", required: true, priority: "normal", weight: 1.5 }),
    // Phase 2 — Days 8–30
    m({ key: "p2_adherence_followup", title: "Adherence follow-up", taskType: "follow_up", day: 10, phase: 2, role: "nutritionist", required: true, priority: "normal", repeat: { everyDays: 7, untilDay: 24 }, focus: ["Diet adherence discussion", "Challenges and barriers"] }),
    m({ key: "p2_weekly_review", title: "Weekly nutritionist review", taskType: "weekly_review", day: 14, phase: 2, role: "nutritionist", required: true, priority: "normal", repeat: { everyDays: 7, untilDay: 28 }, focus: ["Glucose log review (where applicable)", "Physical activity and sleep review", "Challenges and barriers identification"] }),
    m({ key: "day30_monthly_review", title: "Day 30 monthly progress review", taskType: "monthly_review", day: 30, phase: 2, role: "nutritionist", required: true, priority: "high", weight: 2 }),
    // Phase 3 — Days 31–60
    m({ key: "p3_weekly_checkin", title: "Weekly progress check-in", taskType: "weekly_review", day: 35, phase: 3, role: "nutritionist", required: true, priority: "normal", repeat: { everyDays: 7, untilDay: 56 }, focus: ["Patient-reported concerns", "Activity and lifestyle review", "Follow up on any missed sessions"] }),
    m({ key: "p3_nutrition_adjustment", title: "Nutrition plan adjustment (within professional scope)", taskType: "nutrition_plan", day: 45, phase: 3, role: "nutritionist", required: true, priority: "normal", weight: 1.5 }),
    m({ key: "day60_progress_evaluation", title: "Day 60 progress evaluation", taskType: "monthly_review", day: 60, phase: 3, role: "nutritionist", required: true, priority: "high", weight: 2 }),
    // Phase 4 — Days 61–90
    m({ key: "p4_weekly_checkin", title: "Weekly patient check-in", taskType: "weekly_review", day: 63, phase: 4, role: "nutritionist", required: true, priority: "normal", repeat: { everyDays: 7, untilDay: 84 }, focus: ["Progress against individualised goals"] }),
    m({ key: "day75_continuation_planning", title: "Day 75 continuation planning", taskType: "renewal_planning", day: 75, phase: 4, role: "nutritionist", required: true, priority: "normal" }),
    m({ key: "lab_report_review", title: "Follow-up lab report review (when clinically indicated)", taskType: "lab_review", day: 80, phase: 4, role: "nutritionist", required: false, priority: "normal" }),
    m({ key: "day90_comprehensive_review", title: "Day 90 comprehensive progress & membership review", taskType: "membership_review", day: 90, phase: 4, role: "nutritionist", required: true, priority: "high", weight: 2.5, dueWindowHours: 24 }),
  ],
};

/** Used for later cycles of 6- and 12-month memberships (repeat/transition). */
export const DEFAULT_CONTINUATION_TEMPLATE: TemplateDefinition = {
  cycleDays: 90,
  defaultTime: "10:30",
  defaultDueWindowHours: 8,
  phases: [
    { number: 1, name: "Re-assessment", startDay: 0, endDay: 14 },
    { number: 2, name: "Sustained Habits", startDay: 15, endDay: 45 },
    { number: 3, name: "Maintenance Monitoring", startDay: 46, endDay: 75 },
    { number: 4, name: "Cycle Review", startDay: 76, endDay: 90 },
  ],
  milestones: [
    m({ key: "cycle_kickoff", title: "New cycle kick-off review", taskType: "monthly_review", day: 0, phase: 1, role: "nutritionist", required: true, priority: "high", weight: 2 }),
    m({ key: "plan_refresh", title: "Nutrition plan refresh", taskType: "nutrition_plan", day: 3, phase: 1, role: "nutritionist", required: true, priority: "normal" }),
    m({ key: "fortnightly_checkin", title: "Fortnightly check-in", taskType: "weekly_review", day: 14, phase: 2, role: "nutritionist", required: true, priority: "normal", repeat: { everyDays: 14, untilDay: 84 } }),
    m({ key: "adherence_followup", title: "Adherence follow-up", taskType: "follow_up", day: 21, phase: 2, role: "nutritionist", required: true, priority: "normal", repeat: { everyDays: 14, untilDay: 77 } }),
    m({ key: "monthly_review", title: "Monthly progress review", taskType: "monthly_review", day: 30, phase: 2, role: "nutritionist", required: true, priority: "high", repeat: { everyDays: 30, untilDay: 60 }, weight: 2 }),
    m({ key: "continuation_planning", title: "Continuation planning", taskType: "renewal_planning", day: 75, phase: 3, role: "nutritionist", required: true, priority: "normal" }),
    m({ key: "lab_report_review", title: "Lab report review (when clinically indicated)", taskType: "lab_review", day: 80, phase: 4, role: "nutritionist", required: false, priority: "normal" }),
    m({ key: "cycle_review", title: "Cycle comprehensive review", taskType: "membership_review", day: 90, phase: 4, role: "nutritionist", required: true, priority: "high", weight: 2.5, dueWindowHours: 24 }),
  ],
};

export const DEFAULT_REWARD_RULES: { code: string; name: string; description: string; trigger: string; points: number; conditions: RewardConditions }[] = [
  { code: "onboarding_within_sla", name: "Onboarding completed within SLA", description: "All onboarding milestones (admin onboarding, welcome contact, initial consultation) completed before the onboarding SLA.", trigger: "onboarding_within_sla", points: 20, conditions: {} },
  { code: "initial_consultation_on_time", name: "Initial consultation on time", description: "Initial consultation completed with a full outcome record before the due time.", trigger: "task_completed", points: 15, conditions: { taskTypes: ["initial_consultation"], requireOnTime: true } },
  { code: "followup_on_time", name: "Scheduled follow-up on time", description: "A scheduled journey follow-up completed on time with a documented outcome.", trigger: "task_completed", points: 10, conditions: { taskTypes: ["welcome_call", "follow_up", "data_collection", "lifestyle_review", "nutrition_plan", "lab_review", "renewal_planning", "consultation"], requireOnTime: true, dailyCap: 80 } },
  { code: "weekly_review_on_time", name: "Weekly patient review", description: "Weekly review completed on time.", trigger: "task_completed", points: 15, conditions: { taskTypes: ["weekly_review"], requireOnTime: true, dailyCap: 90 } },
  { code: "monthly_review_on_time", name: "Monthly progress review", description: "Monthly / comprehensive review completed on time. Requires team leader evidence approval.", trigger: "task_completed", points: 25, conditions: { taskTypes: ["monthly_review", "membership_review"], requireOnTime: true, requireReview: true } },
  { code: "documentation_complete", name: "Complete consultation documentation", description: "Outcome record includes summary, barriers, actions agreed and next follow-up (completeness ≥ 80%).", trigger: "documentation_complete", points: 5, conditions: { taskTypes: ["initial_consultation", "nutrition_plan", "lifestyle_review", "weekly_review", "monthly_review", "membership_review", "lab_review", "consultation"], minCompleteness: 80, dailyCap: 30 } },
  { code: "admin_issue_resolved", name: "Administrative issue resolved", description: "Pending administrative issue resolved within its SLA.", trigger: "task_completed", points: 10, conditions: { taskTypes: ["admin_issue", "admin_onboarding"], requireOnTime: true, dailyCap: 60 } },
  { code: "quality_recognition", name: "Approved quality recognition", description: "Recognition nominated by a team leader and approved by the Super Admin.", trigger: "quality_recognition", points: 20, conditions: { requireReview: true } },
];

export const DEFAULT_ESCALATION_RULES = [
  { code: "unassigned_patient", name: "New patient not assigned", description: "New patient not assigned to a nutritionist within the assignment SLA.", trigger: "unassigned_patient", thresholdValue: 4, thresholdUnit: "working_hours", notifyRole: "operations_lead", severity: "high" as const },
  { code: "onboarding_overdue", name: "Initial onboarding overdue", description: "Onboarding not completed by the onboarding SLA.", trigger: "onboarding_overdue", thresholdValue: 0, thresholdUnit: "hours", notifyRole: "team_leader", severity: "high" as const },
  { code: "onboarding_task_overdue", name: "Onboarding task overdue", description: "An onboarding task remains incomplete after its due time.", trigger: "followup_missed", thresholdValue: 2, thresholdUnit: "hours", notifyRole: "team_leader", severity: "high" as const },
  { code: "followup_missed", name: "Scheduled follow-up missed", description: "A scheduled follow-up remains incomplete beyond the SLA after its due time.", trigger: "followup_missed", thresholdValue: 4, thresholdUnit: "hours", notifyRole: "team_leader", severity: "medium" as const },
  { code: "repeated_unreachable", name: "Patient repeatedly unreachable", description: "Consecutive unsuccessful contact attempts — creates a documented outreach review.", trigger: "repeated_unreachable", thresholdValue: 3, thresholdUnit: "attempts", notifyRole: "team_leader", severity: "medium" as const },
  { code: "clinical_concern", name: "Patient-reported concerning symptom", description: "Flag for clinician review following the approved clinical escalation protocol.", trigger: "clinical_concern", thresholdValue: 0, thresholdUnit: "minutes", notifyRole: "clinician", severity: "high" as const },
  { code: "threshold_alert", name: "Clinician-approved threshold crossed", description: "A recorded value crossed an approved clinical alert threshold.", trigger: "threshold_alert", thresholdValue: 0, thresholdUnit: "minutes", notifyRole: "clinician", severity: "high" as const },
];

/**
 * DEMO thresholds only. They are seeded as "approved" by a fictional demo clinician so
 * the alert workflow can be demonstrated; replace them with values approved by your
 * medical team before real use (Settings → Clinical thresholds shows a warning).
 */
export const DEMO_THRESHOLDS = [
  { metricType: "fasting_glucose" as const, comparator: "gte", value: 250, unit: "mg/dL", severity: "high" as const, message: "Fasting glucose at or above demo threshold — refer to clinician per protocol." },
  { metricType: "fasting_glucose" as const, comparator: "lt", value: 70, unit: "mg/dL", severity: "critical" as const, message: "Low glucose reading below demo threshold — follow the hypoglycaemia escalation protocol." },
  { metricType: "post_meal_glucose" as const, comparator: "gte", value: 300, unit: "mg/dL", severity: "high" as const, message: "Post-meal glucose at or above demo threshold — refer to clinician." },
  { metricType: "blood_pressure" as const, comparator: "gte", value: 180, unit: "mmHg", severity: "high" as const, message: "Systolic blood pressure at or above demo threshold — refer to clinician." },
];

export const DEFAULT_PLANS = [
  { code: "QM-3M", name: "Quantum Membership L2 — 3 months", durationMonths: 3, pricePaise: 2499900, externalProductNames: ["L2 Quantum Membership", "Quantum Membership L2 - 3 Months"] },
  { code: "QM-6M", name: "Quantum Membership L2 — 6 months", durationMonths: 6, pricePaise: 4499900, externalProductNames: ["Quantum Membership L2 - 6 Months"] },
  { code: "QM-12M", name: "Quantum Membership L2 — 12 months", durationMonths: 12, pricePaise: 7999900, externalProductNames: ["Quantum Membership L2 - 12 Months"] },
];
