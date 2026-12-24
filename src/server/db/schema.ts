/**
 * Quantum Care OS — normalized PostgreSQL schema (Drizzle ORM).
 *
 * Conventions
 *  - Column names are snake_case in the database (drizzle `casing: "snake_case"`).
 *  - All timestamps are timestamptz (stored UTC, displayed in Asia/Kolkata by default).
 *  - Money is stored as integer paise. Points are integers.
 *  - Versioned configuration (journey templates, reward rules) is append-only: history
 *    references the exact version used, so editing configuration never rewrites the past.
 *  - point_transactions and audit_logs are append-only (enforced by DB triggers, see
 *    drizzle/0001_security.sql) and the ledger is hash-chained per employee.
 *  - Row-level security policies on patient-linked tables are defined in the same migration.
 */
import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const ts = (name?: string) => (name ? timestamp(name, { withTimezone: true, mode: "date" }) : timestamp({ withTimezone: true, mode: "date" }));
const id = () => uuid().primaryKey().defaultRandom();
const createdAt = () => ts().notNull().defaultNow();
const updatedAt = () => ts().notNull().defaultNow();

// ───────────────────────────── Enums ─────────────────────────────
export const roleEnum = pgEnum("role", ["super_admin", "team_leader", "nutritionist", "operations"]);
export const patientStatusEnum = pgEnum("patient_status", ["active", "paused", "completed", "cancelled", "erased"]);
export const onboardingStatusEnum = pgEnum("onboarding_status", ["pending", "in_progress", "completed"]);
export const engagementEnum = pgEnum("engagement_status", ["new", "engaged", "at_risk", "unresponsive"]);
export const membershipStatusEnum = pgEnum("membership_status", ["upcoming", "active", "expired", "cancelled"]);
export const journeyStatusEnum = pgEnum("journey_status", ["active", "completed", "superseded", "cancelled"]);
export const milestoneStatusEnum = pgEnum("milestone_status", ["pending", "completed", "unsuccessful", "not_applicable", "cancelled"]);
export const taskStatusEnum = pgEnum("task_status", ["open", "in_progress", "completed", "unsuccessful", "escalated", "not_applicable", "cancelled"]);
export const priorityEnum = pgEnum("task_priority", ["low", "normal", "high", "urgent"]);
export const taskSourceEnum = pgEnum("task_source", ["journey", "system", "adhoc"]);
export const verificationEnum = pgEnum("verification_status", ["not_required", "pending", "approved", "rejected"]);
export const outcomeEnum = pgEnum("follow_up_outcome", ["completed", "patient_unavailable", "patient_declined", "contact_unsuccessful", "rescheduled_by_patient"]);
export const contactMethodEnum = pgEnum("contact_method", ["phone_call", "whatsapp", "video_call", "in_person", "email", "sms", "internal"]);
export const metricTypeEnum = pgEnum("metric_type", ["hba1c", "fasting_glucose", "post_meal_glucose", "random_glucose", "weight", "height", "waist", "blood_pressure"]);
export const dataSourceEnum = pgEnum("data_source", ["patient_reported", "clinical_verified", "lab_report"]);
export const escalationStatusEnum = pgEnum("escalation_status", ["open", "acknowledged", "in_progress", "resolved"]);
export const severityEnum = pgEnum("severity", ["low", "medium", "high", "critical"]);
export const notificationCategoryEnum = pgEnum("notification_category", ["reminder", "overdue", "escalation", "assignment", "mention", "reward", "redemption", "message", "system"]);
export const deliveryStatusEnum = pgEnum("delivery_status", ["pending", "sent", "failed", "skipped"]);
export const deliveryChannelEnum = pgEnum("delivery_channel", ["push", "email", "whatsapp"]);
export const reminderKindEnum = pgEnum("reminder_kind", ["before_24h", "before_1h", "at_time", "overdue", "escalation"]);
export const reminderStatusEnum = pgEnum("reminder_status", ["pending", "sent", "skipped", "cancelled", "failed"]);
export const ledgerTypeEnum = pgEnum("ledger_entry_type", ["award_pending", "award_confirmed", "confirm_pending", "reject_pending", "reserve", "release", "redeem", "adjustment", "appeal_award"]);
export const redemptionStatusEnum = pgEnum("redemption_status", ["requested", "under_review", "approved", "rejected", "processing", "paid", "failed"]);
export const payoutStatusEnum = pgEnum("payout_status", ["processing", "paid", "failed"]);
export const leaveStatusEnum = pgEnum("leave_status", ["requested", "approved", "rejected", "cancelled"]);
export const appealStatusEnum = pgEnum("appeal_status", ["open", "upheld", "denied"]);
export const consentStatusEnum = pgEnum("consent_status", ["granted", "withdrawn", "pending"]);
export const documentCategoryEnum = pgEnum("document_category", ["lab_report", "consultation_note", "prescription", "diet_plan", "consent_form", "other"]);
export const commentKindEnum = pgEnum("comment_kind", ["note", "handover", "comment"]);
export const webhookStatusEnum = pgEnum("webhook_status", ["received", "processed", "failed", "ignored", "duplicate"]);
export const duplicateReviewStatusEnum = pgEnum("duplicate_review_status", ["open", "merged", "created_new", "dismissed"]);
export const templateVersionStatusEnum = pgEnum("template_version_status", ["draft", "published", "archived"]);
export const consultationStatusEnum = pgEnum("consultation_status", ["scheduled", "completed", "no_show", "cancelled"]);
export const thresholdStatusEnum = pgEnum("threshold_status", ["draft", "approved", "retired"]);

// ───────────────────────────── Identity & org ─────────────────────────────
export const users = pgTable(
  "users",
  {
    id: id(),
    email: text().notNull(),
    passwordHash: text().notNull(),
    fullName: text().notNull(),
    handle: text().notNull(),
    role: roleEnum().notNull(),
    isActive: boolean().notNull().default(true),
    mustChangePassword: boolean().notNull().default(false),
    failedLoginCount: integer().notNull().default(0),
    lockedUntil: ts(),
    lastLoginAt: ts(),
    calendarToken: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("users_email_lower_uq").on(sql`lower(${t.email})`), uniqueIndex("users_handle_uq").on(t.handle), uniqueIndex("users_calendar_token_uq").on(t.calendarToken)],
);

export const sessions = pgTable(
  "sessions",
  {
    id: text().primaryKey(), // SHA-256 of the opaque cookie token (token itself never stored)
    userId: uuid().notNull().references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
    expiresAt: ts().notNull(),
    lastSeenAt: ts().notNull().defaultNow(),
    ip: text(),
    userAgent: text(),
    revokedAt: ts(),
  },
  (t) => [index("sessions_user_idx").on(t.userId)],
);

export const teams = pgTable("teams", {
  id: id(),
  name: text().notNull().unique(),
  description: text(),
  leaderId: uuid().references(() => users.id),
  createdAt: createdAt(),
});

export const employees = pgTable(
  "employees",
  {
    userId: uuid().primaryKey().references(() => users.id, { onDelete: "cascade" }),
    employeeCode: text().notNull().unique(),
    phone: text(),
    designation: text(),
    teamId: uuid().references(() => teams.id),
    maxPatients: integer().notNull().default(40),
    isClinician: boolean().notNull().default(false),
    isOperationsLead: boolean().notNull().default(false),
    acceptsNewPatients: boolean().notNull().default(true),
    workingHours: jsonb().$type<{ days: number[]; start: string; end: string } | null>(),
    joinedOn: date(),
    createdAt: createdAt(),
  },
  (t) => [index("employees_team_idx").on(t.teamId)],
);

export const employeeLeaves = pgTable(
  "employee_leaves",
  {
    id: id(),
    employeeId: uuid().notNull().references(() => users.id),
    startDate: date().notNull(),
    endDate: date().notNull(),
    leaveType: text().notNull().default("casual"),
    reason: text(),
    status: leaveStatusEnum().notNull().default("requested"),
    decidedBy: uuid().references(() => users.id),
    decidedAt: ts(),
    createdAt: createdAt(),
  },
  (t) => [index("leaves_employee_idx").on(t.employeeId), check("leave_dates_ck", sql`${t.endDate} >= ${t.startDate}`)],
);

export const rolePermissions = pgTable(
  "role_permissions",
  {
    role: roleEnum().notNull(),
    permission: text().notNull(),
    grantedBy: uuid().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.role, t.permission] })],
);

// ───────────────────────────── Configuration ─────────────────────────────
export const appSettings = pgTable("app_settings", {
  key: text().primaryKey(),
  value: jsonb().notNull(),
  updatedBy: uuid().references(() => users.id),
  updatedAt: updatedAt(),
});

export const taskTypes = pgTable("task_types", {
  code: text().primaryKey(),
  name: text().notNull(),
  description: text(),
  category: text().notNull().default("clinical"), // clinical | communication | admin | review
  defaultRole: roleEnum().notNull().default("nutritionist"),
  defaultDurationMinutes: integer().notNull().default(20),
  difficultyWeight: numeric({ precision: 4, scale: 2, mode: "number" }).notNull().default(1),
  minSummaryChars: integer().notNull().default(30),
  requiresContact: boolean().notNull().default(true),
  isActive: boolean().notNull().default(true),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const journeyTemplates = pgTable("journey_templates", {
  id: id(),
  code: text().notNull().unique(),
  name: text().notNull(),
  description: text(),
  cycleDays: integer().notNull().default(90),
  isActive: boolean().notNull().default(true),
  createdAt: createdAt(),
});

export type MilestoneDefinition = {
  key: string;
  title: string;
  description?: string;
  taskType: string;
  day: number;
  phase: number;
  role: "nutritionist" | "operations";
  required: boolean;
  priority: "low" | "normal" | "high" | "urgent";
  time?: string; // HH:mm in org time zone
  dueWindowHours?: number;
  repeat?: { everyDays: number; untilDay: number };
  focus?: string[];
  onboarding?: boolean;
  weight?: number;
};
export type TemplateDefinition = {
  cycleDays: number;
  defaultTime: string;
  defaultDueWindowHours: number;
  phases: { number: number; name: string; startDay: number; endDay: number }[];
  milestones: MilestoneDefinition[];
};

export const journeyTemplateVersions = pgTable(
  "journey_template_versions",
  {
    id: id(),
    templateId: uuid().notNull().references(() => journeyTemplates.id),
    version: integer().notNull(),
    definition: jsonb().$type<TemplateDefinition>().notNull(),
    status: templateVersionStatusEnum().notNull().default("draft"),
    changeNote: text(),
    createdBy: uuid().references(() => users.id),
    createdAt: createdAt(),
    publishedAt: ts(),
  },
  (t) => [uniqueIndex("jtv_template_version_uq").on(t.templateId, t.version)],
);

export const membershipPlans = pgTable("membership_plans", {
  id: id(),
  code: text().notNull().unique(),
  name: text().notNull(),
  durationMonths: integer().notNull(),
  journeyTemplateId: uuid().notNull().references(() => journeyTemplates.id),
  continuationTemplateId: uuid().references(() => journeyTemplates.id),
  pricePaise: integer(),
  externalProductNames: text().array().notNull().default(sql`'{}'::text[]`),
  isActive: boolean().notNull().default(true),
  createdAt: createdAt(),
});

// ───────────────────────────── Patients ─────────────────────────────
export const patients = pgTable(
  "patients",
  {
    id: id(),
    patientCode: text().notNull().unique(),
    fullName: text().notNull(),
    // Contact details are AES-256-GCM encrypted at the application layer; *_hash are
    // HMAC blind indexes used for duplicate detection without plaintext.
    phoneEnc: text(),
    phoneHash: text(),
    phoneLast4: text(),
    emailEnc: text(),
    emailHash: text(),
    dateOfBirth: date(),
    age: integer(),
    gender: text(),
    city: text(),
    state: text(),
    preferredLanguage: text(),
    occupation: text(),
    dietaryPreference: text(),
    goals: text().array().notNull().default(sql`'{}'::text[]`),
    // Onboarding details staff confirmed the patient does not have or will not share
    // (e.g. no email address). They stop generating "collect pending information" work.
    infoNotAvailable: text().array().notNull().default(sql`'{}'::text[]`),
    /** Regular review call cadence in days (e.g. 15); null = no recurring review calls. */
    reviewCallEveryDays: integer(),
    /** Day the review-call cadence counts from (usually the joining date). */
    reviewCallStartDate: date(),
    healthConditionsEnc: text(),
    clinicianNotesEnc: text(),
    emergencyContactEnc: text(),
    communicationPrefs: jsonb().$type<{ channels: string[]; preferredTime?: string; language?: string; doNotContactBefore?: string; doNotContactAfter?: string }>().notNull().default(sql`'{"channels":["phone_call"]}'::jsonb`),
    assignedNutritionistId: uuid().references(() => users.id),
    teamId: uuid().references(() => teams.id),
    status: patientStatusEnum().notNull().default("active"),
    onboardingStatus: onboardingStatusEnum().notNull().default("pending"),
    onboardingSlaDueAt: ts(),
    onboardingCompletedAt: ts(),
    assignmentSlaDueAt: ts(),
    assignedAt: ts(),
    engagementStatus: engagementEnum().notNull().default("new"),
    consecutiveUnreachable: integer().notNull().default(0),
    lastContactAt: ts(),
    source: text().notNull().default("manual"),
    ghlContactId: text(),
    createdBy: uuid().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    erasedAt: ts(),
  },
  (t) => [
    index("patients_nutritionist_idx").on(t.assignedNutritionistId),
    index("patients_team_idx").on(t.teamId),
    index("patients_phone_hash_idx").on(t.phoneHash),
    index("patients_email_hash_idx").on(t.emailHash),
    index("patients_name_idx").on(sql`lower(${t.fullName})`),
    uniqueIndex("patients_ghl_contact_uq").on(t.ghlContactId),
  ],
);

export const patientConsents = pgTable(
  "patient_consents",
  {
    id: id(),
    patientId: uuid().notNull().references(() => patients.id, { onDelete: "cascade" }),
    purpose: text().notNull(), // care_data_processing | whatsapp_communication | email_communication | research
    status: consentStatusEnum().notNull(),
    consentVersion: text().notNull().default("v1"),
    capturedVia: text().notNull().default("verbal_recorded"),
    notes: text(),
    recordedBy: uuid().references(() => users.id),
    recordedAt: ts().notNull().defaultNow(),
  },
  (t) => [index("consents_patient_idx").on(t.patientId, t.purpose)],
);

export const memberships = pgTable(
  "memberships",
  {
    id: id(),
    patientId: uuid().notNull().references(() => patients.id, { onDelete: "cascade" }),
    planId: uuid().notNull().references(() => membershipPlans.id),
    enrollmentDate: date().notNull(),
    startDate: date().notNull(),
    endDate: date().notNull(),
    durationMonths: integer().notNull(),
    status: membershipStatusEnum().notNull().default("active"),
    externalRef: text(),
    createdBy: uuid().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("memberships_patient_idx").on(t.patientId), index("memberships_end_idx").on(t.endDate), check("membership_dates_ck", sql`${t.endDate} > ${t.startDate}`)],
);

export const patientAssignments = pgTable(
  "patient_assignments",
  {
    id: id(),
    patientId: uuid().notNull().references(() => patients.id, { onDelete: "cascade" }),
    nutritionistId: uuid().notNull().references(() => users.id),
    teamId: uuid().references(() => teams.id),
    assignedBy: uuid().references(() => users.id), // null = system
    method: text().notNull(), // manual | workload | webhook | reassignment
    reason: text(),
    startedAt: ts().notNull().defaultNow(),
    endedAt: ts(),
  },
  (t) => [index("assignments_patient_idx").on(t.patientId), uniqueIndex("assignments_one_active_uq").on(t.patientId).where(sql`${t.endedAt} is null`)],
);

export const duplicateReviews = pgTable("duplicate_reviews", {
  id: id(),
  source: text().notNull(),
  candidateEnc: text().notNull(), // encrypted JSON of the incoming record
  candidateName: text().notNull(),
  matchedPatientIds: uuid().array().notNull(),
  matchReasons: text().array().notNull(),
  status: duplicateReviewStatusEnum().notNull().default("open"),
  resolutionNote: text(),
  resolvedBy: uuid().references(() => users.id),
  resolvedAt: ts(),
  createdAt: createdAt(),
});

// ───────────────────────────── Journeys & tasks ─────────────────────────────
export const patientJourneys = pgTable(
  "patient_journeys",
  {
    id: id(),
    patientId: uuid().notNull().references(() => patients.id, { onDelete: "cascade" }),
    membershipId: uuid().references(() => memberships.id),
    templateVersionId: uuid().notNull().references(() => journeyTemplateVersions.id),
    cycleNumber: integer().notNull().default(1),
    startDate: date().notNull(),
    endDate: date().notNull(),
    status: journeyStatusEnum().notNull().default("active"),
    nextStep: text(), // repeat | transition | extend | end
    createdBy: uuid().references(() => users.id),
    createdAt: createdAt(),
    completedAt: ts(),
  },
  (t) => [uniqueIndex("journeys_patient_cycle_uq").on(t.patientId, t.cycleNumber), index("journeys_patient_idx").on(t.patientId)],
);

export const journeyMilestones = pgTable(
  "journey_milestones",
  {
    id: id(),
    journeyId: uuid().notNull().references(() => patientJourneys.id, { onDelete: "cascade" }),
    patientId: uuid().notNull().references(() => patients.id, { onDelete: "cascade" }),
    key: text().notNull(),
    occurrence: integer().notNull().default(1),
    title: text().notNull(),
    phase: integer().notNull(),
    dayOffset: integer().notNull(),
    taskType: text().notNull().references(() => taskTypes.code),
    required: boolean().notNull().default(true),
    isOnboarding: boolean().notNull().default(false),
    weight: numeric({ precision: 4, scale: 2, mode: "number" }).notNull().default(1),
    dueDate: date().notNull(),
    status: milestoneStatusEnum().notNull().default("pending"),
    statusReason: text(),
    completedAt: ts(),
  },
  (t) => [uniqueIndex("milestones_journey_key_uq").on(t.journeyId, t.key, t.occurrence), index("milestones_patient_idx").on(t.patientId)],
);

export const tasks = pgTable(
  "tasks",
  {
    id: id(),
    patientId: uuid().notNull().references(() => patients.id, { onDelete: "cascade" }),
    journeyId: uuid().references(() => patientJourneys.id),
    milestoneId: uuid().references(() => journeyMilestones.id),
    taskType: text().notNull().references(() => taskTypes.code),
    title: text().notNull(),
    description: text(),
    focus: text().array().notNull().default(sql`'{}'::text[]`),
    source: taskSourceEnum().notNull().default("journey"),
    assigneeId: uuid().references(() => users.id),
    assigneeRole: roleEnum().notNull().default("nutritionist"),
    phase: integer(),
    priority: priorityEnum().notNull().default("normal"),
    status: taskStatusEnum().notNull().default("open"),
    scheduledAt: ts().notNull(),
    dueAt: ts().notNull(),
    originalDueAt: ts().notNull(),
    onTimeBasisDueAt: ts().notNull(), // due date used for on-time evaluation (moves only for patient/clinical reschedules)
    rescheduleCount: integer().notNull().default(0),
    startedAt: ts(),
    completedAt: ts(),
    completedBy: uuid().references(() => users.id),
    onTime: boolean(),
    outcome: outcomeEnum(),
    verificationStatus: verificationEnum().notNull().default("not_required"),
    verifiedBy: uuid().references(() => users.id),
    verifiedAt: ts(),
    verificationNote: text(),
    qualityFlags: text().array().notNull().default(sql`'{}'::text[]`),
    pointsEligible: boolean().notNull().default(true),
    parentTaskId: uuid(),
    attemptNumber: integer().notNull().default(1),
    dedupeKey: text().notNull(),
    createdBy: uuid().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("tasks_dedupe_uq").on(t.dedupeKey),
    index("tasks_assignee_due_idx").on(t.assigneeId, t.status, t.dueAt),
    index("tasks_patient_idx").on(t.patientId),
    index("tasks_status_due_idx").on(t.status, t.dueAt),
    index("tasks_completed_by_idx").on(t.completedBy, t.completedAt),
  ],
);

export const taskActivityLogs = pgTable(
  "task_activity_logs",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    taskId: uuid().notNull().references(() => tasks.id, { onDelete: "cascade" }),
    actorId: uuid().references(() => users.id), // null = system
    action: text().notNull(),
    fromStatus: text(),
    toStatus: text(),
    details: jsonb().$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [index("task_logs_task_idx").on(t.taskId)],
);

export const followUpRecords = pgTable(
  "follow_up_records",
  {
    id: id(),
    taskId: uuid().notNull().references(() => tasks.id, { onDelete: "cascade" }),
    patientId: uuid().notNull().references(() => patients.id, { onDelete: "cascade" }),
    employeeId: uuid().notNull().references(() => users.id),
    outcome: outcomeEnum().notNull(),
    contactMethod: contactMethodEnum().notNull(),
    contactAt: ts().notNull(),
    patientResponded: boolean().notNull(),
    summary: text().notNull(),
    barriers: text(),
    actionsAgreed: text(),
    nextFollowUpAt: ts(),
    durationMinutes: integer(),
    evidenceDocumentIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    completenessScore: integer().notNull().default(0), // 0-100, computed from documented fields
    summaryFingerprint: text().notNull(), // normalized hash for copy-paste detection
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("follow_up_task_uq").on(t.taskId), index("follow_up_patient_idx").on(t.patientId, t.contactAt), index("follow_up_employee_idx").on(t.employeeId, t.createdAt)],
);

export const consultations = pgTable(
  "consultations",
  {
    id: id(),
    patientId: uuid().notNull().references(() => patients.id, { onDelete: "cascade" }),
    taskId: uuid().references(() => tasks.id),
    nutritionistId: uuid().references(() => users.id),
    consultationType: text().notNull(),
    mode: contactMethodEnum().notNull().default("video_call"),
    scheduledAt: ts().notNull(),
    durationMinutes: integer().notNull().default(30),
    status: consultationStatusEnum().notNull().default("scheduled"),
    notes: text(),
    scheduledBy: uuid().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("consultations_patient_idx").on(t.patientId), index("consultations_nutritionist_idx").on(t.nutritionistId, t.scheduledAt)],
);

// ───────────────────────────── Health monitoring ─────────────────────────────
export const patientMetrics = pgTable(
  "patient_metrics",
  {
    id: id(),
    patientId: uuid().notNull().references(() => patients.id, { onDelete: "cascade" }),
    metricType: metricTypeEnum().notNull(),
    value: numeric({ precision: 8, scale: 2, mode: "number" }).notNull(),
    value2: numeric({ precision: 8, scale: 2, mode: "number" }), // diastolic BP
    unit: text().notNull(),
    measuredAt: ts().notNull(),
    source: dataSourceEnum().notNull(),
    isBaseline: boolean().notNull().default(false),
    documentId: uuid(),
    notes: text(),
    recordedBy: uuid().references(() => users.id),
    verifiedBy: uuid().references(() => users.id),
    verifiedAt: ts(),
    createdAt: createdAt(),
  },
  (t) => [index("metrics_patient_type_idx").on(t.patientId, t.metricType, t.measuredAt)],
);

export const lifestyleLogs = pgTable(
  "lifestyle_logs",
  {
    id: id(),
    patientId: uuid().notNull().references(() => patients.id, { onDelete: "cascade" }),
    logDate: date().notNull(),
    dietAdherence: integer(), // 1-5
    dietNotes: text(),
    activityMinutes: integer(),
    activityNotes: text(),
    sleepHours: numeric({ precision: 4, scale: 1, mode: "number" }),
    sleepQuality: integer(), // 1-5
    symptoms: text(),
    symptomConcerning: boolean().notNull().default(false),
    source: dataSourceEnum().notNull().default("patient_reported"),
    recordedBy: uuid().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("lifestyle_patient_idx").on(t.patientId, t.logDate)],
);

export const patientMedications = pgTable(
  "patient_medications",
  {
    id: id(),
    patientId: uuid().notNull().references(() => patients.id, { onDelete: "cascade" }),
    name: text().notNull(),
    dosage: text(),
    frequency: text(),
    prescribedBy: text(),
    startDate: date(),
    endDate: date(),
    status: text().notNull().default("active"), // active | stopped_by_physician | unknown
    source: dataSourceEnum().notNull().default("patient_reported"),
    notes: text(),
    recordedBy: uuid().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("medications_patient_idx").on(t.patientId)],
);

export const clinicalAlertThresholds = pgTable("clinical_alert_thresholds", {
  id: id(),
  metricType: metricTypeEnum().notNull(),
  comparator: text().notNull(), // gt | gte | lt | lte
  value: numeric({ precision: 8, scale: 2, mode: "number" }).notNull(),
  unit: text().notNull(),
  severity: severityEnum().notNull().default("high"),
  message: text().notNull(),
  status: thresholdStatusEnum().notNull().default("draft"),
  approvedByName: text(),
  approvedAt: ts(),
  createdBy: uuid().references(() => users.id),
  createdAt: createdAt(),
});

export const documents = pgTable(
  "documents",
  {
    id: id(),
    patientId: uuid().notNull().references(() => patients.id, { onDelete: "cascade" }),
    taskId: uuid().references(() => tasks.id),
    category: documentCategoryEnum().notNull(),
    fileName: text().notNull(),
    mimeType: text().notNull(),
    sizeBytes: integer().notNull(),
    storageKey: text().notNull(),
    sha256: text().notNull(),
    isClinicalVerified: boolean().notNull().default(false),
    uploadedBy: uuid().notNull().references(() => users.id),
    createdAt: createdAt(),
    deletedAt: ts(),
  },
  (t) => [index("documents_patient_idx").on(t.patientId)],
);

// ───────────────────────────── Escalations ─────────────────────────────
export const escalationRules = pgTable("escalation_rules", {
  code: text().primaryKey(),
  name: text().notNull(),
  description: text(),
  trigger: text().notNull(), // unassigned_patient | onboarding_overdue | followup_missed | repeated_unreachable | clinical_concern | threshold_alert
  thresholdValue: integer().notNull(),
  thresholdUnit: text().notNull(), // working_hours | hours | minutes | attempts
  notifyRole: text().notNull(), // operations_lead | team_leader | clinician | super_admin
  severity: severityEnum().notNull().default("medium"),
  isActive: boolean().notNull().default(true),
  updatedBy: uuid().references(() => users.id),
  updatedAt: updatedAt(),
});

export const escalations = pgTable(
  "escalations",
  {
    id: id(),
    category: text().notNull().default("operational"), // operational | clinical
    type: text().notNull(),
    severity: severityEnum().notNull(),
    patientId: uuid().references(() => patients.id, { onDelete: "cascade" }),
    taskId: uuid().references(() => tasks.id),
    ruleCode: text(),
    ownerId: uuid().references(() => users.id),
    reason: text().notNull(),
    details: jsonb().$type<Record<string, unknown>>(),
    protocolSteps: text().array().notNull().default(sql`'{}'::text[]`),
    status: escalationStatusEnum().notNull().default("open"),
    acknowledgedBy: uuid().references(() => users.id),
    acknowledgedAt: ts(),
    actionTaken: text(),
    resolvedBy: uuid().references(() => users.id),
    resolvedAt: ts(),
    resolution: text(),
    dedupeKey: text().notNull(),
    createdBy: uuid().references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("escalations_dedupe_uq").on(t.dedupeKey), index("escalations_owner_idx").on(t.ownerId, t.status), index("escalations_patient_idx").on(t.patientId)],
);

// ───────────────────────────── Notifications & reminders ─────────────────────────────
export const reminders = pgTable(
  "reminders",
  {
    id: id(),
    taskId: uuid().notNull().references(() => tasks.id, { onDelete: "cascade" }),
    kind: reminderKindEnum().notNull(),
    fireAt: ts().notNull(),
    dueAtSnapshot: ts().notNull(),
    status: reminderStatusEnum().notNull().default("pending"),
    attempts: integer().notNull().default(0),
    processedAt: ts(),
    lastError: text(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("reminders_task_kind_due_uq").on(t.taskId, t.kind, t.dueAtSnapshot), index("reminders_due_idx").on(t.status, t.fireAt)],
);

export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    userId: uuid().notNull().references(() => users.id, { onDelete: "cascade" }),
    category: notificationCategoryEnum().notNull(),
    title: text().notNull(),
    body: text().notNull(),
    // Generic text used for push/email previews: never contains clinical details or patient names.
    previewText: text().notNull(),
    link: text(),
    taskId: uuid().references(() => tasks.id, { onDelete: "set null" }),
    patientId: uuid().references(() => patients.id, { onDelete: "set null" }),
    priority: priorityEnum().notNull().default("normal"),
    isRead: boolean().notNull().default(false),
    readAt: ts(),
    snoozedUntil: ts(),
    dedupeKey: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("notifications_dedupe_uq").on(t.dedupeKey), index("notifications_user_idx").on(t.userId, t.isRead, t.createdAt)],
);

export const notificationDeliveries = pgTable(
  "notification_deliveries",
  {
    id: id(),
    notificationId: uuid().notNull().references(() => notifications.id, { onDelete: "cascade" }),
    channel: deliveryChannelEnum().notNull(),
    status: deliveryStatusEnum().notNull().default("pending"),
    attempts: integer().notNull().default(0),
    nextAttemptAt: ts().notNull().defaultNow(),
    lastError: text(),
    providerRef: text(),
    createdAt: createdAt(),
    sentAt: ts(),
  },
  (t) => [uniqueIndex("deliveries_notification_channel_uq").on(t.notificationId, t.channel), index("deliveries_pending_idx").on(t.status, t.nextAttemptAt)],
);

export const notificationPreferences = pgTable("notification_preferences", {
  userId: uuid().primaryKey().references(() => users.id, { onDelete: "cascade" }),
  push: boolean().notNull().default(true),
  email: boolean().notNull().default(false),
  whatsapp: boolean().notNull().default(false),
  remind24h: boolean().notNull().default(true),
  remind1h: boolean().notNull().default(true),
  remindAtTime: boolean().notNull().default(true),
  quietHoursStart: text(), // HH:mm
  quietHoursEnd: text(),
  updatedAt: updatedAt(),
});

export const pushSubscriptions = pgTable("push_subscriptions", {
  id: id(),
  userId: uuid().notNull().references(() => users.id, { onDelete: "cascade" }),
  endpoint: text().notNull().unique(),
  p256dh: text().notNull(),
  auth: text().notNull(),
  userAgent: text(),
  createdAt: createdAt(),
});

// ───────────────────────────── Rewards ─────────────────────────────
export const rewardRules = pgTable("reward_rules", {
  id: id(),
  code: text().notNull().unique(),
  name: text().notNull(),
  description: text(),
  trigger: text().notNull(), // task_completed | onboarding_within_sla | documentation_complete | admin_issue_resolved | quality_recognition
  isActive: boolean().notNull().default(true),
  createdAt: createdAt(),
});

export type RewardConditions = {
  taskTypes?: string[];
  requireOnTime?: boolean;
  requireReview?: boolean;
  dailyCap?: number; // max points per employee per day from this rule
  minCompleteness?: number; // documentation rule
};

export const rewardRuleVersions = pgTable(
  "reward_rule_versions",
  {
    id: id(),
    ruleId: uuid().notNull().references(() => rewardRules.id),
    version: integer().notNull(),
    points: integer().notNull(),
    conditions: jsonb().$type<RewardConditions>().notNull(),
    effectiveFrom: ts().notNull().defaultNow(),
    changeNote: text(),
    createdBy: uuid().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("rrv_rule_version_uq").on(t.ruleId, t.version), check("rrv_points_ck", sql`${t.points} >= 0 and ${t.points} <= 1000`)],
);

export const employeeWallets = pgTable(
  "employee_wallets",
  {
    employeeId: uuid().primaryKey().references(() => users.id),
    lifetimePoints: integer().notNull().default(0),
    pendingPoints: integer().notNull().default(0),
    availablePoints: integer().notNull().default(0),
    reservedPoints: integer().notNull().default(0),
    redeemedPoints: integer().notNull().default(0),
    lastSeq: integer().notNull().default(0),
    lastHash: text().notNull().default("GENESIS"),
    updatedAt: updatedAt(),
  },
  (t) => [
    check("wallet_nonnegative_ck", sql`${t.pendingPoints} >= 0 and ${t.availablePoints} >= 0 and ${t.reservedPoints} >= 0 and ${t.redeemedPoints} >= 0 and ${t.lifetimePoints} >= 0`),
  ],
);

export const pointTransactions = pgTable(
  "point_transactions",
  {
    id: id(),
    employeeId: uuid().notNull().references(() => users.id),
    seq: integer().notNull(),
    entryType: ledgerTypeEnum().notNull(),
    points: integer().notNull(),
    pendingDelta: integer().notNull().default(0),
    availableDelta: integer().notNull().default(0),
    reservedDelta: integer().notNull().default(0),
    redeemedDelta: integer().notNull().default(0),
    taskId: uuid().references(() => tasks.id),
    ruleVersionId: uuid().references(() => rewardRuleVersions.id),
    ruleCode: text(),
    redemptionId: uuid(),
    relatedTransactionId: uuid(),
    reason: text().notNull(),
    metadata: jsonb().$type<Record<string, unknown>>(),
    idempotencyKey: text().notNull(),
    createdBy: uuid().references(() => users.id),
    createdAt: ts().notNull(),
    prevHash: text().notNull(),
    hash: text().notNull(),
  },
  (t) => [
    uniqueIndex("ptx_idempotency_uq").on(t.idempotencyKey),
    uniqueIndex("ptx_employee_seq_uq").on(t.employeeId, t.seq),
    index("ptx_employee_created_idx").on(t.employeeId, t.createdAt),
    index("ptx_task_idx").on(t.taskId),
  ],
);

export const redemptionRequests = pgTable(
  "redemption_requests",
  {
    id: id(),
    requestCode: text().notNull().unique(),
    employeeId: uuid().notNull().references(() => users.id),
    points: integer().notNull(),
    amountPaise: integer().notNull(),
    ratePaisePerPoint: integer().notNull(),
    status: redemptionStatusEnum().notNull().default("requested"),
    employeeNote: text(),
    adminNote: text(),
    clarificationRequest: text(),
    clarificationResponse: text(),
    rejectionReason: text(),
    idempotencyKey: text().notNull(),
    decidedBy: uuid().references(() => users.id),
    decidedAt: ts(),
    requestedAt: ts().notNull(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("redemptions_idempotency_uq").on(t.idempotencyKey), index("redemptions_employee_idx").on(t.employeeId), check("redemption_positive_ck", sql`${t.points} > 0 and ${t.amountPaise} > 0`)],
);

export const redemptionStatusHistory = pgTable(
  "redemption_status_history",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    redemptionId: uuid().notNull().references(() => redemptionRequests.id),
    fromStatus: text(),
    toStatus: text().notNull(),
    actorId: uuid().references(() => users.id),
    note: text(),
    createdAt: createdAt(),
  },
  (t) => [index("rsh_redemption_idx").on(t.redemptionId)],
);

export const payoutRecords = pgTable(
  "payout_records",
  {
    id: id(),
    redemptionId: uuid().notNull().references(() => redemptionRequests.id),
    amountPaise: integer().notNull(),
    method: text().notNull(), // bank_transfer | upi | payroll | cash | cheque
    paymentReference: text(),
    status: payoutStatusEnum().notNull(),
    failureReason: text(),
    paidAt: ts(),
    recordedBy: uuid().notNull().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("payouts_redemption_idx").on(t.redemptionId), uniqueIndex("payouts_one_paid_uq").on(t.redemptionId).where(sql`${t.status} = 'paid'`)],
);

export const qualityReviews = pgTable(
  "quality_reviews",
  {
    id: id(),
    taskId: uuid().references(() => tasks.id),
    employeeId: uuid().notNull().references(() => users.id),
    reviewerId: uuid().notNull().references(() => users.id),
    reviewType: text().notNull(), // evidence_review | quality_recognition | documentation_audit
    decision: text().notNull(), // approved | rejected | nominated
    documentationScore: integer(), // 1-5
    note: text(),
    approvedBy: uuid().references(() => users.id), // for recognitions nominated by team leaders
    approvedAt: ts(),
    createdAt: createdAt(),
  },
  (t) => [index("quality_reviews_employee_idx").on(t.employeeId)],
);

export const pointAppeals = pgTable(
  "point_appeals",
  {
    id: id(),
    employeeId: uuid().notNull().references(() => users.id),
    taskId: uuid().notNull().references(() => tasks.id),
    reason: text().notNull(),
    status: appealStatusEnum().notNull().default("open"),
    decidedBy: uuid().references(() => users.id),
    decisionNote: text(),
    decidedAt: ts(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("appeals_one_open_uq").on(t.taskId, t.employeeId).where(sql`${t.status} = 'open'`)],
);

// ───────────────────────────── Collaboration ─────────────────────────────
export const comments = pgTable(
  "comments",
  {
    id: id(),
    entityType: text().notNull(), // patient | task | escalation
    entityId: uuid().notNull(),
    patientId: uuid().references(() => patients.id, { onDelete: "cascade" }),
    authorId: uuid().notNull().references(() => users.id),
    kind: commentKindEnum().notNull().default("comment"),
    body: text().notNull(),
    mentions: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    createdAt: createdAt(),
  },
  (t) => [index("comments_entity_idx").on(t.entityType, t.entityId, t.createdAt), index("comments_patient_idx").on(t.patientId)],
);

export const conversations = pgTable("conversations", {
  id: id(),
  title: text(),
  createdBy: uuid().notNull().references(() => users.id),
  lastMessageAt: ts().notNull().defaultNow(),
  createdAt: createdAt(),
});

export const conversationParticipants = pgTable(
  "conversation_participants",
  {
    conversationId: uuid().notNull().references(() => conversations.id, { onDelete: "cascade" }),
    userId: uuid().notNull().references(() => users.id),
    lastReadAt: ts(),
  },
  (t) => [primaryKey({ columns: [t.conversationId, t.userId] }), index("participants_user_idx").on(t.userId)],
);

export const messages = pgTable(
  "messages",
  {
    id: id(),
    conversationId: uuid().notNull().references(() => conversations.id, { onDelete: "cascade" }),
    senderId: uuid().notNull().references(() => users.id),
    body: text().notNull(),
    mentions: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    createdAt: createdAt(),
  },
  (t) => [index("messages_conversation_idx").on(t.conversationId, t.createdAt)],
);

// ───────────────────────────── Integrations, jobs, audit ─────────────────────────────
export const webhookEvents = pgTable(
  "webhook_events",
  {
    id: id(),
    provider: text().notNull(),
    eventId: text().notNull(),
    eventType: text(),
    payloadEnc: text().notNull(), // encrypted raw payload (contains personal data)
    status: webhookStatusEnum().notNull().default("received"),
    attempts: integer().notNull().default(0),
    error: text(),
    patientId: uuid().references(() => patients.id, { onDelete: "set null" }),
    receivedAt: createdAt(),
    processedAt: ts(),
  },
  (t) => [uniqueIndex("webhook_provider_event_uq").on(t.provider, t.eventId)],
);

export const jobRuns = pgTable(
  "job_runs",
  {
    id: id(),
    jobName: text().notNull(),
    startedAt: ts().notNull(),
    finishedAt: ts(),
    status: text().notNull(), // running | succeeded | failed
    processed: integer().notNull().default(0),
    details: jsonb().$type<Record<string, unknown>>(),
    error: text(),
  },
  (t) => [index("job_runs_name_idx").on(t.jobName, t.startedAt)],
);

export const auditLogs = pgTable(
  "audit_logs",
  {
    id: bigserial({ mode: "number" }).primaryKey(),
    actorId: uuid(),
    actorRole: text(),
    action: text().notNull(),
    entityType: text().notNull(),
    entityId: text(),
    summary: text().notNull(),
    before: jsonb(),
    after: jsonb(),
    ip: text(),
    userAgent: text(),
    createdAt: createdAt(),
  },
  (t) => [index("audit_entity_idx").on(t.entityType, t.entityId), index("audit_actor_idx").on(t.actorId, t.createdAt), index("audit_created_idx").on(t.createdAt)],
);

export const patientCodeCounters = pgTable("patient_code_counters", {
  prefix: text().primaryKey(),
  lastValue: bigint({ mode: "number" }).notNull().default(0),
});
