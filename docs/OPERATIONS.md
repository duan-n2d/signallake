# Campaign to mature repurchase · operations v1

This is the bounded SignalLake V3 simulation. All identifiers, consent flags, staff, shifts,
costs and transactions are fictional. No real provider, address, contact, personal or employer
data, credentials, outbound actions or requests. ZNS and ZBS are simulated channel labels.
Amounts are nonnegative integer VND. Never combine them with the V2 retail artifact.

## Input grains and links

All events carry `at` (event time) and `known` (first available time) in ICT, fixed UTC+07,
at minute precision (`YYYY-MM-DDTHH:mm`). The default cutoff is 2026-06-30T23:59 inclusive.
Validate all nine tables and every delivery before applying the cutoff, including future
and late arrivals. Invalid input stops the build without a report. IDs, references and
dimensions must be nonempty, trimmed NFC strings without control or format characters.
Only the nullable links and voucher below accept null. Consent is boolean. VND amounts
are nonnegative safe integers. Line numbers and quantities are positive safe integers.
Channel and status values must match their event type. No values are coerced or trimmed.

Use only rows where both times are at or before cutoff. Require known ≥ at. Deduplicate
visible rows per table by the key below, ignore exact replays and reject conflicting payloads.
Order by event time then key. Later arrivals can revise a later snapshot, never an earlier one.
A line belongs to the same delivery as its order. A reference to an invisible parent cannot
supply evidence. The generator supplies complete parent rows except explicitly nullable links.

| Table | One row per key | Contract |
|---|---|---|
| spend | campaign × ICT date of at × ad | One daily cost per ad, placement and spend in VND. No lead key. |
| media | media ID | One captured form, campaign, ad, identity ID. Repeated forms and forms without a CRM lead are possible. |
| leads | CRM lead ID | One deduplicated prospect, immutable simulated message consent and nullable primary media ID. |
| identities | identity ID, unique CRM lead ID | Explicit match between an opaque identity and one CRM lead, effective from at and visible from known. No inferred or many-to-many matches. |
| assignments | event ID | CRM lead, employee, team and shift at assignment. Each row begins a new ownership interval through the next assignment (exclusive). |
| touches | event ID | One charged or free outbound attempt per lead and event. Calls name the acting employee, assignment ID and disposition. Simulated ZNS/ZBS sends have null employee and assignment and require opt-in. |
| responses | event ID | Subsequent simulated status for a message touch ID. Zero additional cost. Retain event time and arrival time. |
| orders | order ID | One completed or cancelled order, nullable identity, optional voucher and order-level discount. |
| lines | order ID × line number | SKU, quantity and unit VND. Net order value is sum of line extensions less the voucher once. |

Only a visible identity link and the lead's explicit matching media capture at or before
CRM creation assign a campaign. No inferred match from other forms, touches or purchases.
Missing primary source stays unattributed. An order links to a lead only if its identity
match is visible and was effective by the time of purchase. Unlinked completed
orders contribute to overall order count and value only. Never distribute them across leads.

A visible call can precede its assignment delivery. If its assignment ID is absent at cutoff,
the report returns `incomplete_parent` with snapshot metadata and a message only. No campaign,
workload or overall numbers are published. A missing link stays unresolved until the referenced
assignment appears. Rebuilding then checks the employee and the active assignment at call time.
Malformed calls, conflicts and visible ownership mismatches remain validation errors.

## Metrics and evidence

* Aggregate spend independently at campaign grain and outreach once per touch ID via CRM.
  Ad CPL = ad VND / distinct linked CRM leads. Combined cost per observed repeat =
  (all campaign ad VND + all logged campaign outreach VND) / distinct mature repeating
  buyers. Include even outreach to nonbuyers and pending buyers. This is a descriptive
  whole-campaign ratio through cutoff, with unequal follow-up. It measures neither incremental
  lift nor fully loaded acquisition cost. Every zero denominator gives null (N/A).
* NU means first observed linked completed order, never lifetime-new. Mature at the close
  of ICT day 30 after NU. For mature buyers count distinct completed orders on days 1–30
  inclusive. Same-day, cancelled and out-of-window orders do not advance the label.
  RU1, RU2 and RU3+ are nested buyer counts with at least one, two and three repeats.
  Count each buyer once for the repeat rate (RU1 / mature NU). The displayed stage is
  the deepest reached. Pending NU has a null repeat label even if an order is visible.
* Start a 15-minute clock at the **first** assignment. Stop at the first human call
  attempt, including no answer. At 15 minutes the target is met, later it is missed.
  No call yet is pending through minute 15, then overdue. Unassigned is separate.
  Attribute SLA and initial intake to the original employee/team/shift, handoffs and calls
  to the receiving or acting employee/team/shift at event time. Show workload and queue
  context, never rank employee performance. Counts of leads attempted by channel or
  handled by shift can overlap. Do not add these counts, nested stages or ratios.
* Campaign drill-down retains the independent spend rows, linked forms, lead identities,
  assignment and touch history, responses, orders and line evidence. Workload filters
  must not allocate campaign spend to staff. Questions are bounded, read-only and scoped
  to this simulation. Unsupported or ambiguous questions require clarification.

## Frozen example

| Campaign | CRM | Ads | Logged outreach | Mature NU | Pending NU | Nonbuyers | RU1 | Ad CPL | Combined / RU1 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| A | 2 | 120,000 | 20,000 | 2 | 0 | 0 | 1 | 60,000 | 140,000 |
| B | 4 | 80,000 | 90,000 | 1 | 1 | 2 | 1 | 20,000 | 170,000 |

B has lower ad CPL. A has lower combined VND per observed repeat. A 09:00 assignment,
09:12 handoff and 09:25 human attempt take 25 minutes and miss the target.

## Reproduce locally

`operations/fixture.cjs` generates the nine input tables. `operations/build.cjs` validates
their columns, keys, times, amounts and links, then emits a single JSON report to stdout.
Its snapshot ID fingerprints the definition version, cutoff and deduplicated visible rows.
The static exporter builds this report separately as `operations-data.js`. It accepts no
V3 file or provider input. Use the default report for the UI and the optional civil minute
argument for local point-in-time checks.

```sh
node operations/build.cjs
node operations/build.cjs 2026-05-04T09:15
node operations/build.cjs 2026-05-07T10:00
node operations/build.cjs --question "Tổng chi phí mỗi khách mua lại"
node --test ui/query.test.cjs ui/operations.test.cjs
python -B -X utf8 ui/browser_smoke.py data/artifacts/demo.json
```

At 09:15 on May 4, L01 has transferred and still awaits a human attempt. On May 7 at
10:00, the May 5 reply R05 becomes visible without another charge. R06 arrives in July
and stays out of the June export. The local report is a small in-memory rebuild with
one primary source and at most one CRM lead per identity. It has no identity inference,
production staffing calendar, provider integration or predictive features.
