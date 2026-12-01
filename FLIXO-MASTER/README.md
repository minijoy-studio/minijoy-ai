# FLIXO MASTER AI

AI-assisted repair and home-services marketplace. Initial launch market: Kyrgyzstan, with an architecture that can later support other countries.

## Product goal

Help customers describe a repair problem, receive a structured request, and connect with a suitable local service professional. Help verified professionals receive and manage relevant job requests.

## First release (MVP)

1. Customer request form: service category, problem description, location, preferred time, photos (later), and contact method.
2. Request triage: classify the job, identify missing details, and prepare a clear work brief.
3. Professional directory: service categories, coverage area, availability, verification status, and customer ratings.
4. Matching: shortlist suitable professionals based on category, location, availability, and customer choice.
5. Quote and booking workflow: professional quote, customer approval, scheduled visit, and status updates.
6. Reviews and support: customer feedback and a way to report a problem.

## Initial service categories

- Plumbing
- Electrical work
- Appliance repair
- Home renovation and finishing
- Phone and computer repair
- Furniture assembly and repair
- Heating and air-conditioning
- Locksmith and door repair

## AI responsibilities

- Intake assistant: turns a customer's description into a structured repair request.
- Triage assistant: asks for missing, non-sensitive details and flags urgent safety concerns.
- Matching assistant: recommends professionals using explicit service area and availability data.
- Support assistant: summarizes the order status and helps with customer communication.

AI must not claim that a professional is licensed, verified, available, or booked unless the platform has confirmed that information. Customers choose and approve the professional and quote. For dangerous situations (for example, gas smell, fire, exposed live wiring, or flooding near electrical equipment), the service must advise the customer to move to safety and contact the appropriate local emergency service rather than attempt DIY instructions.

## Trust, safety, and operations

- Verify professional identity and credentials where legally required.
- Clearly label unverified profiles.
- Obtain customer consent before sharing contact details or job photos.
- Do not publish exact home addresses publicly.
- Keep quote, booking, cancellation, dispute, and refund policies explicit.
- Start with manual review of matches and disputes before automating decisions.

## Rollout

### Phase 1 — Kyrgyzstan pilot
Build the customer request flow and a small, manually onboarded directory of repair professionals in one launch area. Confirm demand and operational capacity before advertising broad coverage.

### Phase 2 — Assisted matching
Add AI request classification, professional recommendations, quote comparison, and status notifications with human oversight.

### Phase 3 — Marketplace automation
Add professional accounts, availability calendars, payments (after legal/payment-provider review), ratings, dispute handling, and expansion to more cities.

## Customer request intake (implemented)

`FLIXO-MASTER/` contains a working, tested implementation of MVP item 1: the customer
service-request intake flow (service category, problem description, location, preferred
time, plus optional contact details).

### Run and test

```bash
cd FLIXO-MASTER
npm test    # node --test
npm start   # PORT (default 3000), FLIXO_ALLOWED_ORIGINS, FLIXO_RATE_LIMIT, FLIXO_TRUST_PROXY
```

### Endpoints

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/health` | Liveness check |
| GET | `/api/service-categories` | Service categories and pilot cities |
| POST | `/api/service-requests` | Create a customer request |
| GET | `/api/service-requests/:id` | Read a request (public, redacted view) |

Example request:

```json
{
  "serviceCategory": "plumbing",
  "description": "Kitchen sink drains slowly and water backs up in the cabinet.",
  "location": {
    "city": "bishkek",
    "district": "4th microdistrict",
    "addressLine": "12 Chui avenue, apartment 5",
    "accessNotes": "Gate code 1234"
  },
  "preferredTime": { "startAt": "2026-12-05T10:00:00+06:00", "flexibility": "morning" },
  "contactMethod": { "type": "phone", "value": "+996 555 123 456" },
  "consentToShareContact": true
}
```

A successful create returns `201` with a `Location` header and `{ "request": {...}, "safety": {...} }`.
Invalid input returns `400` with `{ "error": { "code": "VALIDATION_ERROR", "message": ..., "fields": [{ "field", "code", "message" }] } }`.

### Server-side validation (`src/validation.js`)

- `serviceCategory` must be one of the eight spec categories.
- `description` is trimmed and whitespace-collapsed, 20-2000 characters, no control characters.
- `location.city` must be a configured service city (default pilot: `bishkek`, `kara-balta`, `tokmok`);
  `district` 2-80 characters, `addressLine` 5-200, `accessNotes` up to 500.
- `preferredTime.startAt` must be ISO 8601 with an explicit timezone offset, 2 hours to 60 days ahead.
  `flexibility` is one of `exact`, `morning`, `afternoon`, `evening`, `flexible`.
- `contactMethod` is optional (`phone`, `whatsapp`, `email`, `telegram`) and requires
  `consentToShareContact: true`.
- Unknown fields are rejected by allow-list, including prototype keys such as `__proto__`.

### Privacy and safety defaults

- Exact address, access notes, customer name, and contact details are stored privately and never
  returned by the API; public responses expose only city/district and `hasContactDetails`.
- CORS is closed unless `FLIXO_ALLOWED_ORIGINS` is set; there is no wildcard origin.
- 64 KB request-body limit, per-client rate limit (default 30 requests/minute), generic `500`
  responses without stack traces, and `cache-control: no-store` / `x-content-type-options: nosniff`.
- `src/safety.js` flags gas smell, fire/smoke, sparks or exposed wiring, and flooding near
  electrical equipment (English and Russian keywords). Flagged requests carry
  `safety.emergency: true` and an advisory to move to safety and call local emergency services.
  The service never returns DIY repair instructions.

### Known gaps

- Storage is in-memory (`src/store.js`): data is lost on restart and not shared across instances.
  A database-backed store implementing `save`/`get`/`all` is required before launch.
- No authentication, professional directory, matching, quotes, booking, photos, notifications, or
  AI provider integration yet.
- Not deployed.

## Current implementation status

Planning foundation plus a tested customer request intake API in `FLIXO-MASTER/`. No
customer-facing service, professional directory, identity verification, payments, booking engine,
or AI provider integration is live yet.
