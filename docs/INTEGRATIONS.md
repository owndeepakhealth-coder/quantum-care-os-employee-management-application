# Integrations

| Integration | Status | Where |
|---|---|---|
| GoHighLevel → enrollment webhook | Endpoint live; connect from your GHL account | `src/app/api/integrations/ghl/webhook/route.ts`, `src/server/services/integrations/ghl.ts` |
| Browser push (Web Push) | Live when VAPID keys are configured | `src/server/channels.ts`, `public/sw.js` |
| Email (SMTP) | Live when SMTP is configured | `src/server/channels.ts` |
| Google Calendar | ICS subscription feed live; two-way API sync placeholder | `src/app/api/calendar/[token]/route.ts` |
| WhatsApp Business API | **Placeholder — not live** | `sendWhatsApp()` in `src/server/channels.ts` |
| CSV import / export | Live | *Patients → Import CSV*, *Reports* |

## GoHighLevel enrollment webhook

`POST {APP_URL}/api/integrations/ghl/webhook`

When an **L2 Quantum Membership** enrollment is confirmed, the webhook creates or updates the patient, activates the membership, assigns a nutritionist (workload-based) and generates the journey.

### Authentication

Choose with `GHL_WEBHOOK_MODE`:

- **`hmac`** (recommended; use a small relay/middleware or a Marketplace app that can sign requests):
  - `x-qc-timestamp: <unix seconds>` (must be within ±5 minutes)
  - `x-qc-signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<raw body>" with GHL_WEBHOOK_SECRET>`
- **`token`** (for GHL Workflow → *Custom Webhook* actions, which can add headers but cannot sign): send header `x-qc-webhook-token: <GHL_WEBHOOK_SECRET>`. Less strong than HMAC — use a long random secret, HTTPS only, and rotate it periodically.

Requests failing authentication receive `401` and are not processed.

### Payload

```json
{
  "event_id": "evt_01HZX...",
  "type": "membership.enrolled",
  "contact": { "id": "ghl-contact-id", "firstName": "Asha", "lastName": "K", "phone": "+91 98xxxxxxx", "email": "asha@example.com", "city": "Pune", "state": "Maharashtra" },
  "product": { "name": "L2 Quantum Membership", "durationMonths": 3 },
  "enrollment": { "status": "confirmed", "enrolledAt": "2026-11-02", "startDate": "2026-11-02", "orderId": "ORD-123" }
}
```

- `product.name` must match one of the configured product names (*Settings → Integrations*) or a plan's external product names (*Settings → Memberships*); otherwise the event is acknowledged and **ignored**.
- `enrollment.status` must be `confirmed`, `paid` or `active`.
- Plan resolution: exact external product name → `durationMonths` → default plan code.

### Processing rules

1. **Idempotency:** `(provider, event_id)` is unique (body hash if `event_id` is missing). Replays return the original result (`200`, `duplicate: true`).
2. **Matching:** existing patient by GHL contact id → else a single strong match on phone/email links the contact → ambiguous matches go to **duplicate review** (nothing is created automatically).
3. **Existing patient:** a new membership is appended (starting after the current one ends); an `orderId` already applied is ignored.
4. **New patient:** full onboarding exactly as manual registration (consent recorded as *pending* — operations must confirm it).
5. **Errors:** processing failures return `500` (safe for GHL to retry) and are listed in *Settings → Integrations & jobs* with a **Retry** button; malformed payloads return `422`.
6. Raw payloads are stored encrypted. **No data is sent back to GoHighLevel.**

### Testing with curl

```bash
BODY='{"event_id":"evt-test-1","contact":{"id":"c1","firstName":"Test","lastName":"Patient","phone":"+919800000001"},"product":{"name":"L2 Quantum Membership"},"enrollment":{"status":"confirmed"}}'; TS=$(date +%s); SIG=$(printf '%s.%s' "$TS" "$BODY" | openssl dgst -sha256 -hmac "$GHL_WEBHOOK_SECRET" | sed 's/^.* //'); curl -sS -X POST "$APP_URL/api/integrations/ghl/webhook" -H "content-type: application/json" -H "x-qc-timestamp: $TS" -H "x-qc-signature: sha256=$SIG" -d "$BODY"
```

## Browser push

```bash
npx web-push generate-vapid-keys
```

Set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` (mailto:). Staff enable push per device in *Notifications → Preferences*. Expired subscriptions are removed automatically; failures retry with exponential backoff and are logged.

## Email

Set `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD`, `SMTP_FROM`. Emails contain a generic heading, a patient ID at most, and a link — never names or clinical details. Staff opt in per user.

## Google Calendar

Each employee has a private, rotatable ICS feed (*Calendar → Subscribe in Google Calendar*): open tasks for the past week and next 60 days, showing only activity type + patient ID. Google Calendar → *Other calendars → From URL*. Two-way sync through the Google Calendar API (creating events with Meet links, reading availability) is a placeholder for a future version and would need a lawful basis review before sending any patient identifiers to Google.

## WhatsApp Business API (placeholder)

Delivery rows for the `whatsapp` channel are logged as *skipped — placeholder, not live*. To implement: replace `sendWhatsApp()` with a Cloud API call using approved message templates, store the provider message id in `notification_deliveries.provider_ref`, and only send to **staff** (patient messaging needs separate consent, template approval and DPDP review). `WHATSAPP_PHONE_NUMBER_ID` / `WHATSAPP_ACCESS_TOKEN` are reserved in `.env.example`.

## CSV import format

Columns: `full_name, phone, email, age, gender, city, state, preferred_language, plan_code, enrollment_date, start_date, nutritionist_email, dietary_preference, goals, care_consent` (dates `YYYY-MM-DD`, goals separated by `;`, `care_consent` = `granted|pending`). Download the template from *Patients → Import CSV*. Rows are validated and previewed; duplicates go to review; each row is imported in its own transaction.
