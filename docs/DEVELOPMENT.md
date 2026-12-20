# Development and verification

## Setup

Use the checked-in npm lockfile and the Node version used by the pull-request
workflow.

```bash
npm ci
cp .env.example .env.local
npm run db:push
npm run db:seed
npm run dev
```

With no `DATABASE_URL`, development uses PGlite. `db:push` is only for local,
disposable data. Existing databases use `npm run db:migrate`.

Keep timezone data current in Node, the embedded development database and
PostgreSQL. Before a runtime change, compare `workoutLocalDate` and
`timezone(zone, instant::timestamptz)::date` for the same instants on both
sides of local midnight and offset changes. Include `America/Vancouver`
at 07:30 UTC in December 2026. If the dates differ, align the runtime
timezone data and repeat the check. Preserve recorded dates and the existing
backup and restore validation.

Use the Quick log, session lifecycle and session compiler characterization
tests for calendar disagreement and retry. The active workout Phase 5 browser
suite covers a second tab entering a set during an interrupted setup update.
Verify the saved weight and reps again after reloading the workout.

For a workout with three planned sets at 100 lb, log 150 lb on the last
set. Add an extra set and return to Today before logging it. Check that
Today and the workout show **Extra set 1** and that the copied weight
does not appear as a target. Verify the editable weight separately for
matching and changed equipment. The session lifecycle, Resume position,
active set ledger and workout feedback suites cover these distinctions.

## Normal application checks

```bash
npm run test
npm run typecheck
npm run lint
npm run build
npm run test:performance:bundles
npm run docs:check
npm run audit:check
```

Run `npm run test:performance:isolated` on an idle machine. It includes a
5,000 to 10,000 set comparison for each History view with a synthetic signed-in
owner. The query counts in `docs/production-performance-budgets.json` cover the
page reads after authentication. Imported exercise names may need an additional
owner mapping read on Exercises or Insights. The original read-only baseline
is separate from these synthetic limits.

After `npm run build`, `npm run test:performance:bundles` checks six routes.
It sums gzip bytes for shared runtime and initial JavaScript and CSS chunks,
counting a shared file once per route. It excludes deferred imports, HTML,
data, fonts, media and prefetches. If Next changes its manifest format, check
the file paths against the built routes before updating the reader. Investigate
a budget failure before raising a limit.

For setup, decimal input, activity times and restore previews, run these
focused checks against synthetic data after the local build.

```bash
npx vitest run tests/unit/setup-activation-action-db.test.ts tests/unit/set-entry-number.test.ts tests/unit/activities.test.ts tests/unit/device-storage-unavailable.test.ts tests/unit/snapshot-row-comparison.test.ts
npm run test:e2e:superset-prep
npm run test:e2e:v2-t01
npx vitest run tests/unit/activities-db.test.ts tests/unit/record-versions-db.test.ts tests/unit/json-backup-db.test.ts tests/unit/snapshots-db.test.ts
npm run test:e2e:history-calendar -- --grep "manual activity saves|manual activity time|exact local times"
npx playwright test tests/e2e/workout-smoke.spec.ts --grep "first-time setup|keeps unreadable device copies"
```

For activity archives, sample history, note delivery and report labels, also run
these checks. Use a fresh local PostgreSQL 18 test database for the concurrency
suite as described below. Use only synthetic records.

```bash
npx vitest run tests/unit/bulk-archive-db.test.ts tests/unit/bulk-activity-archive-action-db.test.ts tests/unit/bulk-activity-archive-button.test.tsx tests/unit/archive-db.test.ts tests/unit/workout-test-data.test.ts tests/unit/workout-test-data-db.test.ts
npx vitest run tests/unit/contextual-notes-db.test.ts tests/unit/contextual-note-outbox-sync.test.ts tests/unit/training-report-digest-db.test.ts tests/unit/progression-jobs-db.test.ts
npm run test:e2e:history-calendar -- --grep "manual activity bulk archive|sample history loads"
```

The unified device-command queue has focused concurrency and recovery gates:

```bash
npx vitest run tests/unit/workout-command-queue.test.ts tests/unit/workout-command-delivery.test.ts tests/unit/workout-set-outbox-sync.test.ts tests/unit/equipment-selection-outbox-sync.test.ts tests/unit/occurrence-mutation-outbox-sync.test.ts tests/unit/contextual-note-outbox-sync.test.ts tests/unit/sign-out-device-work.test.ts
npm run test:e2e:v2-gauntlet-b
npx playwright test --config=playwright.phase2.config.ts
```

The tests use synthetic durable entries and disposable databases. They cover
mixed-command order, cross-tab reselection, retry barriers, exact blocker recovery,
unsupported locks, local enqueue during a delayed acknowledgement, uncertain
timeout retention, and Coach streaming outside the delivery lock. Existing
recovery, export and sign-out suites remain required; storage formats and server
idempotency contracts are unchanged.

Workout transition focus must preserve an input the user has already focused
inside the revealed action. The mobile replacement regression checks both the
entered repetitions and retained focus after scheduled animation frames; it
also verifies the recorded set. Run it with
`npm run test:e2e:replacement-mobile` when changing transition focus behavior.

The migration-free PII-01A Program-intake gate is:

```bash
npx vitest run tests/unit/ai-import-contracts.test.ts tests/unit/routine-import-resilience.test.ts tests/unit/routine-import-stage.test.ts tests/unit/routine-import-confirm-db.test.ts tests/unit/routine-import-component.test.tsx tests/unit/routine-import-requests.test.ts tests/unit/program-text-import-feature.test.ts
npx vitest run tests/unit/program-document.test.ts tests/unit/session-occurrences-data01.test.ts tests/unit/v2-t04-warmup-occurrences-db.test.ts tests/unit/session-compiler-db.test.ts tests/unit/setup-safety-db.test.ts
npx vitest run tests/unit/snapshots-db.test.ts -t "round-trips a current lift-anchored warm-up through snapshot restore"
npm run test:e2e:pii01
E2E_AI_DISABLED=1 npm run test:e2e:pii01
```

The focused browser gate owns one fresh disposable database per browser project
so Chromium and mobile WebKit cannot inherit each other's Program rotation or
workout state. The default run checks that cancelling AI sends no parse request.
The disabled run checks that the manual workflow remains available. Chromium
also drops the reply to a committed publication and checks for recovery through
a different, read-only action. The journey covers a multi-day paste through reviewed schema-3 publication, 390×844 layout,
keyboard operation, ordered warm-up acknowledgement, a working set, History,
JSON export, enlarged text, ambiguity, and discard. PGlite tests cover malformed
and oversized input, unsupported equipment, exact retry, changed replay, stale
review, unrepresentable per-set rep sequences, atomic publication, snapshot
restore, and both normal and compiled
occurrence order, including distinct between-member and after-round rest. The
native PostgreSQL suite includes the same general/ramp/
working sequence and remains required in CI; it needs a guarded local
`TEST_DATABASE_URL` or explicitly approved ephemeral test branch.

PII-01A changes no SQL migration, snapshot schema, or recovery manifest. Do not
start the owner-specific equipment-incompatibility relation until its additive
migration and complete recovery/export/Coach/alternatives inventory are
separately authorized.

`PROGRAM_TEXT_IMPORT_ENABLED=false` is the server-enforced PII-01A rollback
switch. It removes the Program paste review from the Import page and rejects
new parse and publication Server Actions before any durable write. It does not
remove Hevy History import, discard stored reviews, or downgrade the
anchor-aware Program, editor, workout, export, snapshot, and restore readers.
The variable is enabled when absent; use the exact lowercase value `false` only
on a retained emergency deployment. A pre-PII application build is not a safe
rollback once a PII-01A review may have been staged: its old review path can
drop the new structured warm-up contract before publication, and its old
Program path would silently treat an anchored ramp-up as day-start preparation.

The Repbook v2 semantic foundation and current T01/T02/T03/T04/T05/T06/U01/U02/U03/H01/H02/H03/H04/A01/A02/A03/A04/A05/A06/Gauntlet C/D01/D02 activation
packages have focused gates:

```bash
npx vitest run tests/unit/v2-semantic-contract.test.ts
npx vitest run tests/unit/v2-t01-recording-truth-db.test.ts tests/unit/v2-t01-recording-truth-portability.test.ts tests/unit/v2-t01-recording-truth-restore.test.ts tests/unit/v2-t01-recording-truth-adversarial.test.ts
npm run test:e2e:v2-t01
npx vitest run tests/unit/v2-t02-acknowledgement-correction-db.test.ts tests/unit/v2-t02-acknowledgement-correction-portability.test.ts tests/unit/v2-t02-acknowledgement-correction-restore.test.ts tests/unit/v2-t02-acknowledgement-correction-adversarial.test.ts
npm run test:e2e:v2-t02
npx vitest run tests/unit/v2-t03-planned-order-db.test.ts tests/unit/v2-t03-planned-order-portability.test.ts tests/unit/v2-t03-planned-order-restore.test.ts
npm run test:e2e:v2-t03
npx vitest run tests/unit/v2-t04-warmup-occurrences-db.test.ts tests/unit/v2-t04-warmup-occurrences-portability.test.ts tests/unit/v2-t04-warmup-occurrences-restore.test.ts
npm run test:e2e:v2-t04
npx vitest run tests/unit/v2-t05-execution-semantics-db.test.ts tests/unit/v2-t05-execution-semantics-portability.test.ts tests/unit/v2-t05-execution-semantics-restore.test.ts
npm run test:e2e:v2-t05
npx vitest run tests/unit/v2-t06-preview-start-db.test.ts tests/unit/v2-t06-preview-start-portability.test.ts tests/unit/v2-t06-preview-start-restore.test.ts tests/unit/live-coaching-db.test.ts
npm run test:e2e:v2-t06
npm run test:e2e:v2-u01
npx vitest run tests/unit/v2-u02-exception-context-db.test.ts tests/unit/v2-u02-exception-context-portability.test.ts tests/unit/v2-u02-exception-context-restore.test.ts tests/unit/v2-u02-exception-context-adversarial.test.ts
npm run test:e2e:v2-u02
npx vitest run tests/unit/program-editor-db.test.ts tests/unit/program-editor-component.test.tsx
npm run test:e2e:v2-u03
npx vitest run tests/unit/v2-gauntlet-a-semantic-recovery.test.ts tests/unit/exercise-card-component.test.tsx
npm run test:e2e:v2-gauntlet-a
npx vitest run tests/unit/v2-h01-history-workout-evidence.test.ts tests/unit/live03-pain-substitution-continuity.test.tsx
npm run test:e2e:v2-h01
npx vitest run tests/unit/v2-h02-cadence-targets-time-db.test.ts tests/unit/v2-h02-cadence-targets-time-portability.test.ts tests/unit/v2-h02-cadence-targets-time-restore.test.ts tests/unit/v2-h02-cadence-targets-time-adversarial.test.ts
npm run test:e2e:v2-h02
npx vitest run tests/unit/v2-h03-evidence-identity-db.test.ts tests/unit/v2-h03-evidence-identity-portability.test.ts tests/unit/v2-h03-evidence-identity-restore.test.ts tests/unit/v2-h03-evidence-identity-adversarial.test.ts
npm run test:e2e:v2-h03
npx vitest run tests/unit/v2-h04-pain-consistency.test.ts tests/unit/v2-h04-pain-consistency-db.test.ts tests/unit/v2-u02-exception-context-adversarial.test.ts tests/unit/v2-u02-exception-context-portability.test.ts tests/unit/v2-u02-exception-context-restore.test.ts
npm run test:e2e:v2-h04
npx vitest run tests/unit/analysis-package-db.test.ts tests/unit/recovery-manifest-db.test.ts --maxWorkers=1 --no-file-parallelism
npm run test:e2e:v2-a01
npx vitest run tests/unit/v2-a02-external-ai-instructions.test.ts
npm run test:e2e:v2-a02
npx vitest run tests/unit/v2-a03-external-analysis-response.test.ts
npm run test:e2e:v2-a03
npx vitest run tests/unit/v2-a04-external-analysis-validation.test.ts --maxWorkers=1 --no-file-parallelism
npm run test:e2e:v2-a04
npx vitest run tests/unit/v2-a05-selective-review-bridge.test.ts --maxWorkers=1 --no-file-parallelism
npm run test:e2e:v2-a05
npx vitest run tests/unit/v2-a06-adversarial-corpus.test.ts --maxWorkers=1 --no-file-parallelism
npx vitest run tests/unit/v2-gauntlet-c-external-roundtrip.test.ts tests/unit/v2-a06-adversarial-corpus.test.ts --maxWorkers=1 --no-file-parallelism
npx vitest run tests/unit/server-log.test.ts tests/unit/ai-provider-error.test.ts tests/unit/v2-d01-structured-diagnostics.test.ts --maxWorkers=1 --no-file-parallelism
npx vitest run tests/unit/v2-d02-support-bundle.test.ts --maxWorkers=1 --no-file-parallelism
```

The migration-free product-polish hierarchy gate is:

```bash
npx vitest run tests/unit/workout-summary.test.ts tests/unit/today-lineage-db.test.ts tests/unit/live03-pain-substitution-continuity.test.tsx --maxWorkers=1 --no-file-parallelism
npx playwright test tests/e2e/workout-smoke.spec.ts -g "makes Today one decisive|keeps the no-history|confirms one complete quick log"
npm run test:e2e:v2-h01
npm run test:e2e:v2-h02
npm run test:e2e:v2-t04
npx playwright test --config=playwright.phase2.config.ts
```

It proves the reduced Today query budget and one-primary-action hierarchy,
explicit warm-up opt-in, deterministic completed-workout summary, truthful
unknown and provenance states, stable deep links into the closed technical
record, contextual note entry and offline recovery, and desktop plus narrow
mobile behavior. It adds no schema, migration, historical rewrite, calculation
formula, Coach decision, import, export, or authentication change.

The deterministic ambient-intelligence gate is:

```bash
npx vitest run tests/unit/athlete-insights.test.ts tests/unit/previous-comparable-sets-db.test.ts tests/unit/workout-summary.test.ts tests/unit/exercise-card-component.test.tsx --maxWorkers=1 --no-file-parallelism
npx playwright test tests/e2e/workout-smoke.spec.ts -g "makes Today one decisive|keeps the no-history Today|shows one ambient insight|signs in and completes"
npm run test:e2e:v2-h01
```

It proves deterministic candidate identity and ranking, supported pending
decision containment, exact recent-best matching, the four-set/two-workout rest
threshold, completed-workout comparison, and conservative suppression for
mixed units, legacy evidence, imports, pain or limitation context, sparse
records, and absent history. Browser verification must also prove that Today
shows at most one signal, the active signal appears once at exercise level,
**Explain** prefills but does not send Live Coach, and post-workout evidence is
available under **How calculated**. This tranche adds no schema, migration,
historical rewrite, recommendation, decision, Program write, automatic AI call,
external analytics payload, import, export, or authentication change.

The semantic test validates all synthetic F01-F17 scenarios and every required
verification-matrix cell; by itself it proves contract consistency only. The
T01 tests activate the mapped database, browser, portability, recovery, and
adversarial claims for truthful performed measurement. T02 activates the same
evidence classes for acknowledgement, retry, and reviewed correction, including
correction-lineage restore. T03 activates planned-order, extra-before/after-plan,
group ordering, History/Review/export, and recovery evidence. T04 activates
default warm-up suppression at Today Start, explicit opt-in bound to Start
identity, one action per included authored warm-up, retained Program snapshots,
reversible acknowledgements, aggregate exercise-decision safety, portability,
recovery, and desktop/mobile browser evidence. T05 activates
acknowledgement-ordered current/next guidance,
source-bound durable rest described by its next destination, direct
ready-to-finish when the final actionable set is queued, group/member/round
mixed-resolution state, and a discoverable bulk Finish-early path that closes
remaining planned work under one explicit reason without requiring individual
skips. Confirmed exercise-skip replacement remains optional while uncertain
recorded work still fails closed. T05 retains portability, recovery, and
desktop/mobile browser evidence. T06 activates read-only preview, one canonical
owner-scoped Start intent across retries, truthful active-workout collision
outcomes, and immutable prescribed exercise meaning across active display,
History/Review, export, snapshot schema 28, and restore. U01 activates the
current-first active-workout hierarchy, one ordinary commit action, progressive
disclosure, exact acknowledgement visibility, 44-pixel reachable controls, and
overflow checks on desktop, 440×956 mobile, and 320×700 mobile. U02 activates
exception-only effort, technique, limitation, note, and set-linked pain capture;
offline retry identity; History and Review visibility; snapshot schema 29; and
restore with explicit unknowns for schema 28. U03 activates exact future-only
draft, review, publication, failure-recovery, and active-session/History/version
isolation without a schema or recovery-manifest change. Gauntlet A reruns the
complete real-workout scenario bar at desktop, 440×956 mobile, and 320×700
enlarged-text mobile references. It includes exact offline and
timeout-after-commit retry, bodyweight substitution, abandoned-session export,
keyboard-selected-state, touch-target, overflow, and page-error oracles.
H01 then activates performed-first completed and imported workout detail: only
linked acknowledged working-set occurrences enter the performed count,
structured warm-ups stay separate, plan and retained source rows remain
inspectable, and terminal, provenance, correction, performed-meaning, and
calculation-eligibility facets stay explicit. Its dedicated fresh fixture proves
desktop and narrow enlarged-text mobile behavior, active-session redirect,
keyboard and touch access, zero overflow, and no post-login mutation.
H02 activates versioned calendar cadence and planned-set outcome calculations.
Only complete Monday-to-Sunday weeks enter the weekly cadence average; gaps use
retained workout-local calendar dates, and Program-day exposure uses stable day
lineage while retaining historical labels. Below, at, above, and unknown
outcomes are recomputed from acknowledged performed evidence and the exact
frozen occurrence target. Unsupported, percentage, text, missing, or ambiguous
targets remain unknown. The current weekly preference is shown only as a
comparison and never as an adherence claim. Corrections and restores recompute
current outcomes without editing Program intent or trusting the legacy stored
target projection. The dedicated disposable browser fixture proves these
distinctions on desktop and narrow enlarged-text mobile with no post-login
mutation.
H03 activates exact performed exercise identity, owner scope, reviewed source
mapping, and evidence tiers across History, CSV, and recovery. Only one exact
linked completed working-set occurrence can enter exercise calculations; Hevy
evidence additionally requires the current owner's source-scoped mapping to the
same performed exercise. Missing mappings remain legacy, mismatches remain
unsupported, and the frozen source occurrence key stays separate from the
reviewed mapping and its confirmation provenance. Substitutions keep prescribed
and performed IDs separate, and derived progression is labelled with
`exercise-history-v1`. URL-backed filters and source-workout returns preserve
context, while cross-owner identities fail closed. The dedicated disposable
browser fixture verifies desktop and narrow enlarged-text mobile behavior with
no post-login mutation.
H04 activates `pain-evidence-v1` across active workout, History, Review, Coach
context, proposal-only pain holds, CSV, and snapshot restore. No record stays
unknown, valid general severity zero is explicit no-issue evidence, positive
supported records are pain evidence, and unsupported shapes are retained but
excluded from conclusions. Positive `set_exception` evidence can now inform a
reviewable hold or progression proposal without changing Program intent,
approving a decision, or creating an adaptation. Exact performed/planned
substitution identity travels with exported and Review evidence. The dedicated
desktop and independent narrow enlarged-text mobile fixtures verify optional
zero capture, positive/no-issue History, distinct technique and limitation
context, Review visibility, zero post-login mutation, overflow, and page-error
boundaries.
Gauntlet B adds a complete live-workout regression over the real warm-up,
ordinary set, equipment-driven skip, deliberate continuation, replacement, and
finish journey. It runs against independent disposable desktop, tall-phone, and
320 by 700 WebKit fixtures at 145% text and enforces a minimum usable viewport,
44-pixel recovery targets, no horizontal overflow, and no unexpected page
errors. Recovery manifest 11 also makes History-only restore monotonic for
owner decisions and accepted adaptations: it cannot downgrade a later terminal
recommendation or resurrect an older pending proposal. Snapshot schema 30 and
the durable table inventory are unchanged. A01 activates a complete,
purpose-bounded, versioned owner export, a canonical digest, exact
preview/download bytes, privacy-minimal owner-scoped manifests, physical owner
deletion, explicit omissions, and separated fact, calculation, recommendation,
decision, and adaptation domains. Its desktop and independent 320 by 700
WebKit journey at 145% text proves no external request, exact download equality,
owner deletion, accessibility, and no horizontal overflow. Migration 0075 adds
only the manifest receipt; recovery manifest 12 excludes that operational
receipt from snapshot schema 30 and restore, while the existing privacy-
retention job physically removes expired receipts.
A02 activates deterministic provider-neutral instructions bound to that exact
package and digest. Its two synthetic workflow oracles require evidence-linked
observations, explicit limitations, preserved unknowns, no embedded-instruction
execution, no guessed fact, and no mutation claim. The dedicated desktop and
narrow enlarged-text browser proof downloads the exact instruction bytes and
confirms that preparing them makes no external request.
A03 activates closed `analysis-response/1` instructions and validation in
`src/lib/external-analysis-response.ts`. Focused contract tests reject extra
fields, incompatible versions, stale or contradictory package binding,
unsupported units, unknown evidence, duplicate IDs, prohibited or unknown
effects, oversized content, and conflicting response replay. The dedicated
desktop and narrow WebKit journey proves the exact downloaded instructions bind
the current package and describe the strict future-review-only response shape.
A03 adds no import UI, durable response, migration, recommendation, decision,
adaptation, or Program write.
A04 activates the transient untrusted-input boundary. Raw response bytes, JSON
media and UTF-8, nesting depth, active or display-unsafe text, the owner-scoped
manifest, expiry, exact Program/version precondition, closed A03 bindings,
evidence IDs, units, and effects all fail closed before preview. Desktop and
independent narrow WebKit journeys exercise paste and file paths, exact
plain-text preview, active-content refusal, untouched local recovery download,
discard, accessibility, and overflow. Validation retains and imports nothing,
adds no migration or snapshot shape, and creates no recommendation, decision,
adaptation, or Program write.
A05 activates explicit selective import into the existing Review lifecycle.
Focused database proof covers owner scope, exact replay and conflict identity,
atomic rollback, manifest consumption, durable defer, resume, reject, edit-and-
accept, closed-source freshness before and during import, stale historical
observations after later correction, snapshot privacy, and restore graph
validation. Its disposable desktop and narrow WebKit journey imports one
observation and one proposal, preserves external labels and owner-decision copy,
exercises acceptance or deferral, and checks overflow and page errors.
Migration 0076 adds receipt identity and invariant guards. Migration 0077 adds
the external-receipt-aware restore race check required by the existing privacy
normalization. Migration 0078 adds the owner evidence epoch that closes new-row
and collection-membership races across the source inventory. Snapshot schema 30 stays fixed while recovery manifest 13
includes the durable provenance relationship. Acceptance records a future Review direction with
`programChanged: false`; it does not publish a Program or rewrite history.
A06 activates the synthetic provider-neutral adversarial corpus without adding
a browser or runtime path. Its exact raw, response, and stateful import oracles
cover valid, partial, stale, hallucinated, prompt-injected, oversized, deeply
nested, duplicate, conflicting, cross-user, unknown-exercise, wrong-unit,
unsupported-legacy, mixed-version, unknown-field, and unknown-effect cases.
Valid import is limited to the expected external Review records and Review
revision transition. Every rejection, recovery, and replay oracle proves
Program intent, immutable Program versions, active work, and performed facts do
not change; stateful failures also preserve the complete import state.

Gauntlet C runs two independently produced synthetic responses through the real
package, instruction, hostile-input parsing, owner-manifest validation,
selective Review import, and explicit approval path. It requires the complete
validated object to remain inspectable before import, both workflows to produce
evidence-linked future-only proposals useful enough for explicit acceptance,
and protected Program, active-workout, and performed-fact state to remain
unchanged. Its A06 unknown-effect case must reject deterministically and permit
validation of the corrected response without consuming the manifest or writing
Review state.

D01 activates the single structured diagnostic boundary. Its focused gate
proves exact event and field allowlists, fail-closed unknown input, sanitized
provider and ordinary error categories, random episode-scoped correlation,
declared retention expiry, output-failure isolation, and source-wide omission
of owner IDs, record IDs, workout content, raw errors, tokens, and provider
payloads. D01 changes no browser path or persisted application state, so it
does not add a dedicated browser or database gate.

D02 activates the separate `support-bundle/1` and `support-redaction/1`
boundary at `/export/support`. Its focused contract proof covers the four
problem-specific coarse-context allowlists, random per-bundle correlation,
populated, empty, and collection-error bundles, optional-section removal,
bounded deliberate owner text, exact serialization, and static absence of
upload, persistence, retained-log, or AI-analysis paths. The dedicated desktop
and 320 by 700 WebKit journey proves the exact preview/download bytes, local-
only request boundary, keyboard access, and no horizontal overflow. D02 adds no
database, migration, snapshot, recovery-manifest, provider, Program, workout,
or performed-fact change.

The post-v2 active-workout tranche adds interruption-aware completion and
stale-session recovery without rewriting source timestamps. Migration 0079
stores reviewed active-duration evidence separately; snapshot schema 31
round-trips it and upgrades schema 30 rows to null evidence. Recovery manifest
14 keeps the same durable-table inventory and restores an active-duration
correction together with its linked version and audit evidence. Legacy or
explicitly unknown active time remains unavailable to duration analytics. The
logging point now projects existing lifecycle state through the pure
`ActiveWorkoutViewModel`; that projection is not another store. One cockpit
owns exact, semantically compatible previous-set evidence, performed inputs,
and the ordinary Log set action. The fixed status bar omits that action while
the cockpit is revealed and offers a neutral return after collapse. At 390 by
844 and 320 by 700 with enlarged text, normal rest replaces set editing, the
exercise queue retains ledger order, and secondary tools remain in one
keyboard-accessible native disclosure without hiding pending writes, retry,
skipped recovery, finish, or saved-set correction.

The Day One recovery follow-up bounds every recorded-work acknowledgement that
owns active-workout progress. A never-answering set, equipment, occurrence,
skip reconciliation, extra-set, or Finish action must retain the exact command,
release local queue ownership, require a document reload, and replay
idempotently. Finish must also wait for recovery-marker hydration and must not
bypass unreadable recorded-work storage. Focused recovery verification lives in
the deployment-recovery and set/equipment/occurrence outbox tests plus
`session-runner-exit` and `exercise-card-component`.

The same follow-up keeps acknowledged warm-ups and sets in closed disclosures,
places correction with the saved set, reveals the next current set immediately
after an exact device-durable enqueue, and shows exercise setup above its work
only while a choice, change, ambiguity, queued equipment action, or safety issue
needs attention. It compacts mobile
superset context, and prevents the fixed timer controls from overlapping at
intermediate phone widths. New-device rest alerts default to foreground sound;
the timer exposes the effective mode and the set-log gesture primes Web Audio.
Sound-enabled timers tick locally from 10 through 1 and then play the same
stronger finish alarm exposed by the Settings test control.

### Product Polish Package 1 interaction contract

Set logging now separates short local outbox mutation from owner-scoped network
delivery. The local command must be durable before the active-workout projection
advances, but a delayed Server Action must not block a second enqueue, retry, or
deliberate discard. Web Locks provide cross-tab single-flight delivery for the
combined equipment/set stream. Browsers without that guarantee keep the exact
device copies, make no delivery attempt, disable retry, and show **Saving
paused** with recovery guidance.

Rest-timer reconciliation begins only after that durable enqueue and retains its
own cross-tab ordering contract, but it is not awaited by the athlete-facing UI
advance. Storage failure still produces an explicit timer warning while the set
continues saving from its retained device copy.

The latest acknowledged explicit rest outcome is retained temporarily under
`workout-tracker:workout-rest-intent-receipts:v1`. It is a bounded local-only
ordering receipt, not workout history: it contains no exercise, load,
repetition, pain, or note content. Older retries must defer to later retained or
acknowledged rest outcomes across backoff, tabs, and reload. Removing the final
relevant set prunes the receipt atomically; a receipt-write failure restores the
exact pre-removal device bytes and reports failure. Active-workout abandonment
and owner cleanup follow the same fail-closed rule.

Start uses the existing replay-safe request key while native form pending state
provides a disabled, busy **Starting workout…** control and polite confirmation
message. Content-free Performance API marks cover Start submit/pending, cockpit
usability, set tap/local retention/UI advance/acknowledgement, and rendered
recovery. They are for tests and local diagnostics only and carry no athlete
payload. The set UI-advance mark is emitted from the committed local projection
in a layout effect, rather than from a scheduler-sensitive animation frame.

The focused Package 1 gate is:

```bash
npx vitest run tests/unit/workout-set-outbox.test.ts tests/unit/workout-set-outbox-lock.test.ts tests/unit/workout-set-outbox-sync.test.ts tests/unit/equipment-selection-outbox-sync.test.ts tests/unit/active-workout-discard.test.ts tests/unit/workout-interaction-performance.test.ts tests/unit/workout-start-form-contract.test.ts
npm run test:e2e:v2-t02
npm run test:e2e:v2-t05
npm run test:e2e:v2-t06
npm run test:e2e:v2-gauntlet-a
```

T02 deliberately holds the first acknowledgement while a second set reaches
local retention and UI advance, with both measured under 100 ms. T05 covers the
older-command-backoff, later terminal acknowledgement, older replay, second-tab,
and reload sequence. T06 measures truthful Start pending feedback under 100 ms
while preserving one request identity.

Day 2 reliability coverage adds absolute-deadline restore and missed-expiry cue
tests, Wake Lock rejection/release/race tests, slow and failed set-outbox
projection tests, duplicate Program-import rejection, preparation-set ordering,
equipment-geometry switching, workout-only removal/undo semantics, and narrow
active-title rendering. The timer must be reconciled on visibility, pageshow,
focus, and runner rehydration; no test may treat interval execution as elapsed
time truth.
Preparation timing is covered across ordinary Start, accepted compiler sessions,
and local simulation: general preparation comes first, then each exercise's
preparation immediately before its first working set. Group working order and
rest remain unchanged. Include `session-compiler-db.test.ts`,
`workout-simulation.test.ts`, the native PostgreSQL integration suite, and
`npm run test:e2e:pii01` when changing this creation contract. PII-01 verifies that
pending preparation for a later exercise does not block logging the current
exercise, including on narrow Chromium and WebKit layouts.

The Day One active-workout regression gate is:

```bash
npx vitest run tests/unit/session-occurrences-data01.test.ts tests/unit/session-guidance.test.ts tests/unit/session-lifecycle-characterization.test.ts tests/unit/v2-t04-warmup-occurrences-db.test.ts tests/unit/exercise-card-component.test.tsx tests/unit/session-actions-results.test.ts tests/unit/progression.test.ts tests/unit/progression-performed-baseline-db.test.ts tests/unit/session-equipment-requirements.test.ts tests/unit/equipment-inventory-contract.test.ts
npm run test:e2e:v2-t04
npm run test:e2e:superset-prep
npm run test:e2e:active-workout-add-exercise
npm run test:e2e:plate-machine-guidance
npm run test:e2e:current-action
```

It covers the one-tap time skip and detailed alternative, strict warm-up and
rest order, prior-load precedence and remount hydration, explicit future-only
progression evidence, saved dumbbell increment merging, pre-start equipment
attention, local cable/plate guidance, superset visibility, stable workout-only
remove/Undo, offline retained work, reload, duplicate taps, reduced motion,
keyboard access, and the 390 by 844 and 320 by 700 mobile layouts. This tranche
adds no migration and does not change snapshot or recovery-manifest versions.
An offline warm-up decision is durably retained and replayed, but progression
past that action waits for server acknowledgement; this is recovery, not a
claim that the complete workout can advance offline.
An installed-iPhone PWA field check remains required before release because
automated WebKit cannot establish device sound, silent-mode, Bluetooth, or
background behavior.

### Active Workout North Star Phase 0 contract gate

Phase 0 characterizes the current implementation before the compact-ledger UI
work begins. Its focused gate is:

```bash
npx vitest run tests/unit/active-workout-phase0-contract.test.ts tests/unit/workout-set-outbox-sync.test.ts
npm run build
npm run test:e2e:active-workout-north-star
```

The browser suite began as the seven-state Phase 0 comparison baseline using
disposable synthetic data. Later phases retained those states, made the
post-log Enter regression a passing invariant, and added isolated compatible-
equipment and known-conflict fixtures without changing ordinary seed data.
Phase 0 itself changed no application writer, schema, migration, history, or
production data.

### Active Workout North Star Phase 1 compact-ledger gate

Phase 1 replaces the isolated current-set cockpit with one projection-backed
set ledger. Its focused gate is:

```bash
npx vitest run tests/unit/active-set-ledger-component.test.tsx tests/unit/exercise-card-component.test.tsx
npm run build
npm run test:e2e:active-workout-north-star
npm run test:e2e:v2-u01
npm run test:e2e:v2-t01
npm run test:e2e:v2-t02
```

Completed, current, future, extra, skipped, retained, failed, corrected,
restored, and unknown rows all come from the immutable occurrence projection.
The current row reuses the existing performed-value controls and command
handlers; there is no new writer or persistence path. The Phase 0 post-log
Enter test remains an expected failure until Phase 2 owns the focus handoff,
and normal rest continues to replace set editing until Phase 3. Phase 1 adds no
schema, migration, snapshot, recovery-manifest, import/export, or production-
data change.

### Active Workout North Star Phase 4 equipment-decision gate

Phase 4 adds migration 0085 and snapshot schema 36. Its focused local gate is:

```bash
npx vitest run tests/unit/active-workout-equipment-reasons-migration.test.ts tests/unit/session-equipment-selection-service-db.test.ts tests/unit/record-versions-db.test.ts tests/unit/session-actions-results.test.ts tests/unit/snapshots-db.test.ts tests/unit/recovery-manifest-db.test.ts tests/unit/v2-r01-lifecycle-audit-db.test.ts tests/unit/session-runner-exit.test.ts tests/unit/equipment-setup-panel-component.test.tsx tests/unit/workout-status-bar-component.test.tsx
npm run db:verify
npm run typecheck
npm run lint
npm run build
npm run test:e2e:active-workout-north-star
```

The North Star browser command now runs three isolated production-build
scenarios: ordinary workout states, the compatible-equipment choice fixture,
and the known equipment-conflict fixture. The third scenario uses disposable
synthetic data on its own port and proves the exact replacement/skip surface,
the absence of a set-log bypass, fixed-action ownership, touch targets, and
horizontal fit. Never point these checks or the PostgreSQL integration suite at
preview or production data.

### Active Workout North Star Phase 5 complete-state gate

Phase 5 closes the active-workout state matrix without adding a new writer or
state store. Its focused gate is:

```bash
npx vitest run tests/unit/active-workout-phase0-contract.test.ts tests/unit/active-set-ledger-component.test.tsx tests/unit/exercise-card-component.test.tsx tests/unit/production-readiness-workflow-contract.test.ts
npm run build
npm run test:e2e:active-workout-north-star
```

The dedicated North Star browser project now combines the original reference
states with three bounded Phase 5 journeys. Together they verify locally
retained, saving, failed, reload, discard, correction, record-version restore,
dark landscape, reduced motion, exact superset context, skip/replacement
choices, early Finish review, completion pending, and the completed History
handoff. The complete evidence map and 15 synthetic captures live in
`docs/assets/active-workout-phase5-qa/`.

A failed set remains one ledger row: the row owns its exact result, failure
status, explanation, and recovery actions without nesting a second status
card. Finish uses the explicit pending label **Saving workout…**. Phase 5 adds
no migration and changes no stored-data meaning, snapshot schema, recovery
manifest, Program ownership, import/export contract, or production data.

### Active Workout North Star Phase 6 integration gate

Phase 6 reuses the dedicated North Star project for one bounded integration
Gauntlet. It adds focused coverage for the exact current-exercise landmark and
for saved machine geometry that is incomplete rather than unavailable or
incompatible:

```bash
npx vitest run \
  tests/unit/exact-equipment-availability.test.ts \
  tests/unit/session-equipment-presentation.test.ts \
  tests/unit/equipment-setup-panel-component.test.tsx \
  tests/unit/session-runner-exit.test.ts \
  tests/unit/active-workout-phase0-contract.test.ts \
  tests/unit/session-guidance.test.ts \
  tests/unit/session-actions-results.test.ts \
  tests/unit/session-finish-equipment-db.test.ts \
  tests/unit/session-equipment-selection-service-db.test.ts \
  tests/unit/workout-status-bar-component.test.tsx \
  tests/unit/production-readiness-workflow-contract.test.ts \
  tests/unit/session-lifecycle-characterization.test.ts \
  tests/unit/v2-t04-warmup-occurrences-db.test.ts \
  tests/unit/v2-t05-execution-semantics-db.test.ts \
  tests/unit/reporting-session-outcomes-db.test.ts \
  tests/unit/occurrence-mutation-outbox-sync.test.ts \
  tests/unit/occurrence-mutation-dialog.test.tsx
npm run typecheck
npm run lint
npm run build
npm run test:e2e:active-workout-north-star
npm run active-workout:phase6-comparisons
```

The initial 16-file focused contract run passed 260 tests. The additional Finish
equipment suite verifies incomplete setup rejection, complete multi-exercise
coverage, unanchored planned and added work, source and membership changes,
owner scope, unchanged saved sets, and exact terminal retry.

The browser gate measures the exact current-exercise and active decision
headings, retained saved-set evidence, and essential measure controls inside
the usable visual viewport above the fixed action area at the named default and
145% mobile sizes. A dedicated disposable fixture also verifies the complete
`configuration_incomplete` decision and Settings navigation. The complete
16-state synthetic capture set and reproducibly generated equal-size North Star
comparisons live in
`docs/assets/active-workout-phase6-qa/`.

`configuration_incomplete` is a current-inventory decision state, not a new
historical reason. It names missing facts and routes to **Complete equipment
setup** without exposing Replace, Skip, or Log until exact compatibility can be
established. Exercise-level and set-level Skip controls expose the equipment
cause only when the canonical current state supports it. Early Finish requires
that evidence for every pending item before applying one equipment cause to all
of them, while other explicit Finish reasons remain available. All three writers
independently revalidate and source-fence the cause; a stale offline occurrence
remains visible for review instead of being rewritten or silently discarded.
The native PostgreSQL suite also changes equipment on a second connection while
Finish waits on its session lock, proving that an older statement snapshot
cannot commit a stale cause. Terminal retry still follows the saved receipt.
This phase adds no migration, historical rewrite, Program change, snapshot or
recovery-manifest change, import/export change, or production-data operation.
Protected checks, a separately approved preview, the representative full
workout, and installed-iPhone PWA acceptance remain release gates.

### Day 2 active-workout reliability root causes

The August 16, 2026 candidate confirmed these causes before remediation:

- The timer already retained an absolute end time, but set acknowledgement—not
  the Log set gesture—created it. Resume could mark an elapsed timer as missed
  without attempting one idempotent final cue, focus was not a reconciliation
  event, and no Screen Wake Lock lifecycle existed.
- Set commands already had stable client IDs and durable retry storage, but the
  client projection deliberately kept the same occurrence current until the
  database acknowledged it. That policy made normal latency look like a frozen
  workout.
- Snapshot construction now orders general warm-ups first, then every
  lift-linked ramp in Program order, then all working sets. The occurrence-order
  tests are the authority against reintroducing a mid-workout preparation
  blocker. Sessions created before this change keep their frozen occurrence
  sequence.
- Routine import allowed two slots in one day to resolve to the same stable
  exercise ID. Snapshot creation and rendering preserve distinct stable rows;
  the missing duplicate guard was at the import review and confirmation trust
  boundary.
- Plate and pin guidance already derives from the selected equipment geometry,
  not the exercise display name. Plate-loaded guidance is unavailable when the
  active snapshot is selectorized or lacks known machine geometry; the engine
  must not invent starting resistance, loading points, compatible plates, or a
  pulley ratio. No private production owner record was inspected for this
  candidate.
- Previous comparable evidence was already stable-ID and performed-semantics
  scoped, but it appeared only deeper in the set card. The active headline did
  not expose that verified context, and header layout still allowed surrounding
  controls to constrain long exercise names.

Physical iPhone acceptance must keep normal Auto-Lock enabled and check several
consecutive timers across backgrounding and manual lock/reopen, with Low Power
Mode both off and on. Confirm immediate next-set/rest presentation, accurate
deadline reconciliation, no burst of missed ticks, one resumed expiry alarm at
most, correct plate-loaded Triceps Pushdown guidance, visible preparation-set
order, remove/Undo semantics, preserved routine/history, and full portrait title
wrapping. Manual lock may suspend the PWA; neither Web Audio nor Wake Lock
guarantees a lock-screen alarm.

An exact retained set command may reconcile after its workout becomes terminal
only when the owner-scoped saved row and the complete performed evidence match.
Changed identity reuse still conflicts and a new terminal-workout set remains
rejected. The T02 database gate and H01 browser fixture cover the no-duplicate
replay and automatic device-copy removal paths.

The retained equipment-preparation tranche adds migration 0080 and snapshot
schema 32 without backfilling older workouts. Start, Session Compiler
acceptance, workout-only add, substitution, version restore, snapshot capture,
and snapshot restore must keep the `session_exercises` requirement tuple
complete and exercise-identity matched. Focused tests must cover stable-ID
deduplication, same-label/different-identity evidence, legacy and malformed
unknowns, owner scope, saved-inventory and exact attachment/geometry
availability, contradictory same-type and broad-versus-exact identities,
truthful missing-versus-saved-but-incompatible row and aggregate copy,
history-revision and inventory-evidence races, retained-only
setup/log validation, and schema 31 upgrade plus restore omission. Recovery
manifest 14 and the durable
table count stay unchanged.

Broad saved-equipment presence and exact executability remain distinct: a
saved cable station with incomplete reviewed geometry is incompatible, never
unavailable. Ambiguous imported loading-family names require an explicit
stable-ID choice, while explicit cable and plate-loaded names stay
deterministic. Existing active and completed sessions are not remapped.

The adaptive schedule foundation adds migration 0081, snapshot schema 33,
recovery manifest 15, and three owner-scoped tables. It does not backfill or
synthesize schedules for existing Programs, so routine-only Today and Start
remain unchanged. Schedule publication and missed-day adjustments are
idempotent, owner-scoped operations; scheduled resistance Start freezes a
self-contained schedule snapshot while cardio, recovery, and rest remain
separate event types. A schedule replacement is accepted only while every
current occurrence is untouched; any started, resolved, or adjusted occurrence
makes publication fail without changing the schedule.

The named Program and tracker-facing schedule slice adds migration 0082 and
snapshot schema 34 without adding another table or changing recovery manifest
15. `active` and `inactive` are both usable, versioned Programs; the database
still permits only one active Program per owner. `/program/library` owns
explicit switching and `/program/schedule` intentionally authors only one
simple fixed or rolling phase. Advanced schedule documents remain read-only in
that editor. Today uses the current scheduled occurrence when one exists,
passes its exact version, hash, event, and revision into resistance Start, and
keeps cardio, recovery, and rest as non-resistance events. Alternate routines
remain preview-only while a schedule exists. Program switching and workout
Start share an owner-profile compare-and-swap mutex, and schema-34 restore
rejects a usable Program library with no active Program. Parser internals and
canonical routine syntax are unchanged.

Training reporting V2 adds migrations 0083 and 0084 plus snapshot schema 35
without adding a durable table or changing recovery manifest 15. Migration 0083
adds the reporting lifecycle tuples; migration 0084 preserves the exact durable
Finish-command receipt through guarded full/history restore. The feature requires explicit
remaining-work reasons, freezes supported Program duration/counting meaning,
keeps old nulls unknown, and makes the Coach brief and History target coverage
use the full planned-outcome denominator. Its focused gate is:

```bash
npx vitest run tests/unit/training-report.test.ts tests/unit/reporting-exercise-family.test.ts tests/unit/training-report-digest-db.test.ts
npx vitest run tests/unit/reporting-session-outcomes-db.test.ts tests/unit/session-lifecycle-characterization.test.ts tests/unit/session-runner-exit.test.ts tests/unit/occurrence-mutation-dialog.test.tsx
npx vitest run tests/unit/history-report.test.ts tests/unit/history-calendar.test.tsx tests/unit/v2-h01-history-workout-evidence.test.ts tests/unit/v2-h02-cadence-targets-time-db.test.ts
npx vitest run tests/unit/snapshots-db.test.ts tests/unit/analysis-package-db.test.ts tests/unit/recovery-manifest-db.test.ts --maxWorkers=1 --no-file-parallelism
npx vitest run tests/unit/activities.test.ts tests/unit/retrospective-workout.test.ts tests/unit/training-report-digest-db.test.ts --maxWorkers=1 --no-file-parallelism
npm run db:verify
npm run db:verify-production-upgrade
```

The native two-connection finish and occurrence-retry races require a guarded,
disposable `TEST_DATABASE_URL`; they must run in protected PostgreSQL CI when
that variable is unavailable locally. The representative workout smoke journey
at mobile width proves that Finish remains disabled until an explicit reason is
selected and that the structured reason is visible in saved History. Run that
focused Playwright test before the broader browser inventory.

The owner-evidence activity acceptance uses synthetic distance and duration
values. `test:e2e:history-calendar` proves that retrospective entry directs a
standalone timed activity to **Record activity**, that minute-and-second input
uses separate digit-only mobile fields, round-trips exactly on activity detail,
and that the independent activity does
not receive a workout active-duration warning. The retrospective service test
separately proves that an exact performed-set duration does not become workout
active duration.

The download-workspace acceptance keeps the Complete AI report, bounded
Training Brief, and full backup visible before the closed Advanced exports
section on desktop and narrow WebKit. It verifies that the primary action reads
all available non-archived training evidence, prepends the provider-neutral
prompt, copies the exact private no-store response only after a user tap, and
makes no external request. It also verifies that History carries bounded period
context into the separate brief selector, shows an explicit 12-week default for
all-time History, and retains the distinct CSV, analysis-package,
support-bundle, and canonical JSON paths. The A01 browser gate separately proves
that Copy JSON matches the visible package bytes exactly.

Run the focused named Program and tracker schedule contract with:

```bash
npx vitest run tests/unit/named-program-library-migration.test.ts tests/unit/program-library-db.test.ts tests/unit/program-schedules-db.test.ts tests/unit/program-scheduled-start-db.test.ts tests/unit/start-session-route-freshness.test.ts tests/unit/recovery-manifest-db.test.ts
```

Run the focused schedule contract with:

```bash
npx vitest run tests/unit/program-schedule.test.ts tests/unit/program-schedules-db.test.ts tests/unit/program-scheduled-start-db.test.ts tests/unit/program-schedule-restore-db.test.ts
```

`test:e2e:superset-prep` owns the 390 by 844 default-text and 320 by 700
enlarged-text preparation journey, including current-action-first DOM order,
keyboard focus, target size, overflow, pre/post-acknowledgement reload, and
screenshots. `test:e2e:replacement-mobile` proves a substitution cannot leave
old requirements visible, while `test:e2e:active-workout-add-exercise` proves
a bodyweight addition does not fabricate equipment. Exact exercise setup and
retry remain covered by their established local-equipment suites. Automated
WebKit is required but does not replace the installed-iPhone PWA field check
before release. VoiceOver is excluded by owner direction; semantic structure,
keyboard and focus behaviour, accessible names, contrast, reduced motion, and
field legibility remain required.

`audit:check` requires a clean production dependency audit and also reviews the
complete development-tool tree. Any temporary development-only exception is
bound to exact lockfile nodes, carries a written reason and expiry date, and
cannot exempt a production dependency finding.

The lockfile includes the security fixes in Next.js 16.3.3 (with matching
ESLint configuration), csv-parse 7.0.2, Sharp 0.35.4, Vitest/coverage 4.1.11,
js-yaml 4.3.2 and the development-only Hono dependency. Keep these fixes when
refreshing dependencies. The [csv-parse changelog](https://github.com/adaltas/node-csv/blob/master/packages/csv-parse/CHANGELOG.md)
confirms that its 7.0 release introduced no breaking API changes; Hevy imports retain explicit headers and
untrimmed field parsing. Dependency updates still require import/portability,
application build and browser regression checks; they do not authorize a data
migration or a new audit exception.

## Persisted-data checks

```bash
npm run db:verify
npm run db:verify-production-upgrade
npm run test:integration:postgres
```

`test:integration:postgres` requires a disposable PostgreSQL database through
`TEST_DATABASE_URL`. Never point test commands at production.

## Browser checks

```bash
npm run test:e2e
npm run test:e2e:pain-hold
npm run test:e2e:history-calendar
npm run test:e2e:history-workspace
npm run test:e2e:program-editor
npm run test:e2e:program-editor-cross-browser
npm run test:e2e:current-action
npm run test:e2e:superset-prep
npm run test:e2e:active-workout-north-star
npm run test:e2e:v2-t06
npm run test:e2e:v2-u01
npm run test:e2e:post-v2-p1-timing
npm run test:e2e:v2-u02
npm run test:e2e:v2-u03
npm run test:e2e:v2-gauntlet-a
npm run test:e2e:v2-h01
npm run test:e2e:v2-h02
npm run test:e2e:v2-h03
npm run test:e2e:v2-h04
npm run test:e2e:v2-h05
npm run test:e2e:v2-gauntlet-b
npm run test:e2e:v2-a01
npm run test:e2e:v2-a02
npm run test:e2e:v2-a03
npm run test:e2e:v2-a04
npm run test:e2e:v2-a05
npm run test:e2e:v2-d02
npm run test:e2e:v2-r01
```

For Finish and Discard recovery, run the following after the local build.

```bash
npx vitest run tests/unit/workout-finish-recovery.test.ts tests/unit/session-runner-exit.test.ts tests/unit/active-workout-discard.test.ts tests/unit/reporting-session-outcomes-db.test.ts
npm run test:e2e:post-v2-p1-timing
npx playwright test -c playwright.active-workout-north-star.config.ts tests/e2e/active-workout-north-star-phase5.spec.ts --grep "keeps device copies|keeps a device set"
```

The timing suite exercises a retained Finish, a timing rejection after an
interruption, an overlong note, a committed save with a lost reply, and a
different copy in another tab. The Discard tests interrupt a request both
before and after server processing. Use disposable synthetic fixtures only.
An emulated browser cannot establish physical phone sleep or process recovery.

The general workout smoke suite owns the Review decision hierarchy, the concise
empty Review state at 390 by 844, and disclosure access at narrow enlarged text.
`test:e2e:history-workspace` owns the three History destinations and
conclusion-before-evidence hierarchy. `test:e2e:history-calendar` owns the
single supported action signal above the calendar and proves that History never
renders more than one such signal. Focused unit coverage for that deterministic
selection lives in `tests/unit/history-calendar-workspace.test.ts`.

The saved text size check in `test:e2e:workout-rehearsal` starts pressing
Resume with the app scripts held back. It releases the scripts before
lifting the pointer and checks that the original workout opens even with a
different size in device storage.

`test:e2e:program-editor-cross-browser` uses a separate disposable database
for Chromium, Firefox and WebKit. The schedule case records attendance and
saves the following cycle. Reusing that state would change the next browser's
starting schedule. Use `PROGRAM_EDITOR_CHROMIUM_PORT`, `PROGRAM_EDITOR_FIREFOX_PORT`
and `PROGRAM_EDITOR_WEBKIT_PORT` to override ports 3190, 3191 and 3195.

The main smoke suite runs on loopback port 3101. The standard Program
editor suite uses 3100. If a port is busy, rerun the affected checks with
a fresh disposable database once the port is free. Never reuse the other
suite’s server.

Run the calendar suite with `npm run test:e2e:history-calendar`. Restoring
sample workouts queues progression jobs. The smoke suite needs exactly one
ready job to verify concurrent processing. Each calendar browser uses its own
disposable database. Set `HISTORY_CALENDAR_PORT` and
`HISTORY_CALENDAR_WEBKIT_PORT` to override ports 3188 and 3189.

Run the smallest affected browser suite first, then the complete protected
workflow for a merge candidate. Protected CI runs the authoritative inventory
in `scripts/production-browser-groups.json` as six balanced parallel groups;
`verify` remains a fail-closed collector over PostgreSQL, the complete
automated/static/build core, and every browser group. Validate registry and
workflow alignment with `npm run ci:browser-groups:check`. The Stage 5 timer
suite receives an unused run identity from the group runner. All browser
fixtures must remain synthetic.

R01 lifecycle verification is split across
`tests/unit/v2-r01-lifecycle-audit-db.test.ts`, portability, restore, and
adversarial omission tests plus the dedicated browser journey. The database
test uses a disposable fully migrated database and must continue to match the
68-table recovery manifest exactly. The browser spec is dedicated and excluded
from the general Playwright configuration so its authenticated page loads
cannot consume another suite's background-job fixtures.

## Pull requests

Protected `main` requires a pull request and both `verify` and
`postgres-integration`. Do not bypass failed checks. Production release,
migration, detailed maintenance results, and recovery-checkpoint evidence are
recorded privately, not in public workflow logs. The public maintenance
workflow may report only generic success or an HTTP status. Before enabling it,
configure `PRODUCTION_BASE_URL` as a repository variable and
`MAINTENANCE_SECRET` as a repository secret, run it manually, and verify all
three steps. Retire the private scheduler only after that successful cutover.


## Workout feedback regression checks

The targeted checks for direct RPE, equipment repair navigation and saves,
previous-record visibility, recommendation protection failures, and rest
lifecycle recovery are:

```bash
npx vitest run tests/unit/shared-pulley-db.test.ts tests/unit/complete-report-copy.test.ts tests/unit/http-route-characterization.test.ts tests/unit/machine-load-math.test.ts tests/unit/equipment-management-navigation.test.ts tests/unit/equipment-management-db.test.ts tests/unit/equipment-load-profile-contract.test.ts tests/unit/workout-equipment-preflight-component.test.tsx tests/unit/session-preparation-panel-component.test.tsx tests/unit/recommendation-card.test.tsx tests/unit/recommendation-decisions-characterization.test.ts tests/unit/progression-performed-baseline-db.test.ts tests/unit/previous-comparable-sets-db.test.ts tests/unit/set-starting-load.test.ts tests/unit/exercise-card-component.test.tsx tests/unit/rest-audio-recovery.test.ts tests/unit/rest-alert-preference.test.ts tests/unit/rest-timer.test.ts tests/unit/workout-set-outbox-sync.test.ts --maxWorkers=1 --no-file-parallelism
npm run build
npx playwright test --config=playwright.active-workout-north-star.config.ts --grep='workout feedback:'
npm run test:e2e:plate-machine-guidance
npm run test:e2e:v2-u02
npm run lint
npm run typecheck
npm run docs:check
```

All fixtures and screenshots from these commands are synthetic. The alarm test
simulates interrupted Web Audio to prove recovery ordering and one completion
request per timer. It cannot verify an audible alarm on a physical phone.
Before release, repeat ordinary sets, both superset transitions, extra sets,
app switching/dictation, Auto Lock, and Low Power Mode on the owner's iPhone.
Confirm the countdown deadline, audible result, return-to-app behavior, and no
duplicate alarm separately. Record browser versus Home Screen use and the iOS
version. Preserve the actual workout and avoid production data changes during
verification.

The shared-pulley follow-up adds migration 0086, snapshot schema 37, and recovery
manifest 16. Include `npm run db:verify`, `npm run db:verify-production-upgrade`,
`npm run test:integration:postgres`, and `npm run test:e2e:v2-r01` in its gate.
The shared-pulley database regression saves unknown unloaded resistance with
explicit total-added-plate meaning, logs three distinct synthetic cable
movements, checks matching prior loads and refusal of a different entry meaning,
replays the migration twice, and round-trips a full encrypted snapshot. It also
compares pure and atomic SQL capability checks for missing/malformed attributes.
The plate-machine browser suite saves and reloads the same equipment settings.
No migration or profile correction is applied to production by these commands.

Report browser regressions cover actual report preparation, a separate copy tap,
clipboard denial and retry through `writeText`, server failure, oversized report
download, and stalled-request timeout. Unit tests enforce the byte ceiling even
without an honest Content-Length and preserve split UTF-8. The complete report
file preserves its existing contents; the 1 MiB clipboard budget never truncates
it. Physical iPad download/copy/paste and browser memory behavior still require
device acceptance, including the owner’s full report size. A browser harness
cannot prove that a physical-device crash is resolved.

The superset-preparation browser suite advances the durable timer revision during
the End rest tap to reproduce a cue/acknowledgement race deterministically. The
rest-timer unit suite also covers preserved receipts, repeated actions, natural
completion winning the lock, foreign/newer generations, and write failures.

The baseline parked-set journey holds the first injected failure behind an
explicit response barrier and waits for its durable failure receipt before
accelerating the retry count. Request arrival alone is not proof that the
response was processed; changing the count sooner can park the first response
and invalidate the intended two-request assertion.
The add-exercise keyboard journey waits for the React handler before focusing
the button and sending Enter to that exact control.


The Program editor and loaded-time change adds migration 0087 and snapshot schema
38; recovery manifest 16 is unchanged. Its focused checks include
`program-editor-client.test.ts`, `program-editor-db.test.ts`,
`session-compiler-db.test.ts`, `set-metric-semantics.test.ts`, and the existing
snapshot, record-version and upgrade suites. Run the full unit suite, typecheck,
lint, build, migration replay/upgrade, documentation checks, and PostgreSQL 18
integration gate. `npm run test:e2e:program-editor` includes synthetic minute
recovery, copy, non-contiguous group reordering, and loaded-time publication and
mobile set entry. Physical touch and installed-app acceptance remain separate.
The application must not be released before migration 0087 is installed through
its own authorized gate. Do not downgrade after new timed records are written.


### Archive deletion across an upgrade

Run `npx vitest run tests/unit/permanent-delete` for old grants, simultaneous
tabs, replaced selections with unchanged counts, owner-only status checks
and verified recovery. The lifecycle browser suite checks unavailable deletion
previews. With a disposable local database, interrupt the final reply after
the server has completed a deletion. Verify that “Check deletion status”
performs a read without resubmitting. Confirm one verified backup, one used
approval and removal of only the selected records.
The upgrade test starts with a populated database at 0087, checks that the app
refuses an unguarded deletion, applies 0088, rejects the old grant and verifies
recovery from the encrypted safety copy after a fresh authorization. Install
0088 through the authorized migration process before releasing this version.
Keep the database guard in place on rollback. A fallback build must retain
the sign-in and review checks or keep permanent deletion unavailable.

Exercise both Archive and restore with the following local checks.

```sh
npx vitest run tests/unit/permanent-delete-safety-restore-db.test.ts tests/unit/snapshot-workout-calendar-db.test.ts
npx vitest run tests/unit/archive-list-dates-db.test.tsx
```

Filter Archive by the day shown on the card, in the profile time zone.
Check both clock changes and a record just before local midnight. Change the
record type and confirm both dates stay in place. Clear the dates and verify
the fields and results agree. Invalid or repeated dates must show an error.

Verify a finished workout with a later correction. Archive it, delete it
with its own safety copy, then inspect both restore scopes. History must
refuse to separate an archived item from its action. Full restore should
make the action available in Archive again. Undo it there and verify the
original set, Finish receipt and correction. Also restore a copy from
before the workout, then reverse the restore with its new safety copy.
The PostgreSQL integration suite rejects a companion receipt to prove
both writes roll back. Test only on an empty, isolated database.
Check the fallback reader before enabling restore or permanent deletion.

For mixed workout histories, run
`npx vitest run tests/unit/snapshot-legacy-completion.test.ts tests/unit/snapshots-db.test.ts --maxWorkers=2`.
Both restore scopes must preserve existing legacy audit entries, including
those without a remaining workout. Check that modifying an entry, mixing
it with a versioned receipt or dropping the exact Finish hash blocks recovery.
After a successful restore, repeat the original Finish and a changed request
to check that only the original request is recognized as a retry.

### AI brief and loaded-time recovery checks

Run the focused report/copy, HTTP route, digest integration, and exercise-card
unit suites. The R01 browser suite verifies summarized copy, clipboard denial,
oversized-response containment, retry, complete download, and narrow WebKit
layout. The Program editor's loaded-seconds-per-side browser case verifies the
configuration warning clears after explicit selection, future publication,
offline logging, reconnect, and reload. All fixtures are synthetic and disposable.

## Froggy form viewer pilot

See [the pilot contract and local verification steps](FROGGY_FORM_DEMO.md) for
the opt-in Froggy exercise viewers, synthetic fixture and browser checks.

## Program muscle-map verification

See [the muscle-map contract](PROGRAM_MUSCLE_MAP.md#verification) for focused
calculation/database checks and the signed-in desktop/mobile workflow using the
existing disposable Froggy fixture. This feature requires no migration or seed
change in a live environment.

## Workout entry and media regression checks

`tests/unit/workout-field-fixes.test.ts` covers the observed rounded media endpoint
and pause/seek exclusions, fractional versus ordinary load
entry, loadable bounds, stalled audio clocks,
bounded recovery, and queued-tone expiry. Run it with the existing rest-audio,
rest-timer, plate-math, active-set-ledger and workout-status-bar tests. The
superset-preparation browser suite covers immutable ordering, fractional-load
readability and set delivery. `npm run test:e2e:workout-field-fixes` uses the
disposable Froggy fixture to verify all 23 catalog-entry previews naturally reach Avoid and
return to Do in Chromium and WebKit, plus phone-sized pause/resume behavior.
An isolated reduced-motion case checks metadata-only startup and cue playback,
including readiness delivered immediately before each natural completion.
This media suite runs first in the baseline-history group so playback failures
surface promptly; the same History suites still run afterward. Bounded synthetic
media events and timeline samples are printed when the isolated preview fails.
The end-position regression checks that a paused seek cannot advance a tip or
resume playback, and that the next complete replay advances guidance once.
Another case retains a paused near-end frame through highlight-mode changes and
expansion, then verifies that explicit resume progresses to the next tip.
A separate test forces the expanded decoder back to zero and verifies the
chosen frame, speed and cue, followed by a deliberate seek to zero.
Playback completion uses the media `ended` event rather than native looping or
an elapsed wall-clock timer.
Frozen visible playback gets two bounded recovery attempts: pause/resume, then
reload at the retained position. Persistent stalls expose Retry and the written
tips. Playback recovery never advances guidance and pauses while hidden or
user-paused. A visible paused frame can make two corrective seeks without
starting playback. A new scrub supersedes the earlier position.
Fault-injection browser cases cover recovery, unchanged tips, bounded failure,
explicit retry and preserving Pause for longer than the recovery interval.

Browser checks must include direct weight entry, switching adjustment size
without changing the draft, expanded form/history details, enlarged text,
normal and reduced-motion playback, and timers after viewing media. A running
audio clock or a requested tone is not proof of physical audibility. Physical
phone acceptance still requires repeated foreground timers and interruption /
return trials, with late or duplicate rings reported separately.

## Free-form Program editing checks

The contextual unit suite verifies that long clarification lists show their
highest-ranked saved targets. The version-restore browser journey applies a text
instruction, restores an older draft, and confirms the retained request can be
proposed again. The partial-resolution journey still checks no replay on saves
and clarification retries.

Run `npx vitest run tests/unit/program-contextual-edit.test.ts tests/unit/program-text-entry.test.tsx tests/unit/program-text-parser.test.ts tests/unit/program-text-interpreter.test.ts tests/unit/program-text-update.test.ts tests/unit/program-text-update-action.test.ts tests/unit/program-editor-component.test.tsx`.
The parser tests cover synthetic multi-day preparation instructions, units,
ranges, aliases, preserved work, conditional requests, and malformed targets.
The interpreter corpus adds replacement/notes/ordering, preservation conflicts,
partial-input rejection, malformed-input generation, precision limits, and
the atomic preparation boundary. Contextual tests cover inherited scope, notes,
assertions, ranked candidate choices, family expansion, partial application,
request constraints, group membership and preventing repeated relative edits.
Browser journeys prove the default Import entry reaches local editing, retained
text, clarification choices, independent apply, a later atomic replacement,
saved reload, and narrow-screen containment without AI.
The action tests verify owner/revision checks and zero provider calls even when
AI is unconfigured. No migration or provider credentials are required.

Run `E2E_AI_DISABLED=1 npm run test:e2e:program-editor -- --grep 'partial text update|free-form warmup edits|local interpreter'`
after a production build. The disposable server clears provider keys and
disables the fake provider with `AI_FAKE_UNAVAILABLE` for these checks. The
`AI_FAKE` marker remains set because it is also part of the existing disposable
login guard; authentication and its guard conditions are unchanged. Browser coverage includes import-to-editor
text handoff, review before mutation, selective apply, reload recovery, and
mobile width. The protected program browser job includes this no-AI run.
Full replacement/import provider checks remain separate; their installed-SDK
request test does not prove that a live provider accepted the request.

## Equipment and finish review regressions

Run `tests/unit/review-equipment-loads.test.ts` with the existing plate-math,
equipment-inventory-contract, progression, progression-units database, and
progression-performed-baseline database suites. Repeat the focused review suite
with `TZ=UTC` and `TZ=Asia/Manila` to verify that persisted workout-day meaning
does not depend on the process timezone. The performed-baseline fixture checks
that multiple eligible bars withhold a proposal until ambiguity is removed.

The replacement-mobile browser suite requires an explicit reason, checks reset
on reopening, and retains the selected cause through retry and logging. The
V2-U02 suite checks the disabled finish explanation and focus navigation before
saving. PII-01 and V2-T04 retain warm-up ordering, recovery, and narrow-screen
coverage. These checks use only disposable synthetic data. Physical-phone
warm-up navigation remains a separate acceptance observation.


## History and Coach clarity verification

Run the coaching-provider-error, coaching, coach-review-status, history-patterns,
history-patterns-db, ai-controls-privacy-db, server-log and ai-provider-error unit
suites. `npm run test:e2e:history-workspace` includes a disposable Coach fixture
with a repeated exact-slot observation, an older review, and thirteen newer
questions. The Coach clarity journey covers evidence navigation, preserved
review visibility, failure/retry, preserved question text, no new proposals,
320px enlarged text and tablet layout. Repeat it with
`npx playwright test --config=playwright.history-workspace.config.ts --browser=webkit --grep 'Coach clarity'`.
The browser harness uses only synthetic records and the deterministic provider;
it does not prove a live provider response or physical iPhone acceptance.

## Plain-language copy

All user-facing wording follows [Product language](PLAIN_LANGUAGE.md), including
Coach output instructions, error and recovery messages, imports, exports, and
optional record details. Copy edits preserve stored enums, IDs, calculations,
saving behavior, and historical text. Browser selectors may follow new labels;
assertions about state and record integrity must stay intact.

### Check a version change locally

When modelling a deployment, use the same synthetic `VERCEL_DEPLOYMENT_ID`
for the build and its running server. A missing or different runtime value can
cause a full page load during an ordinary refresh. Use distinct values between
builds. Keep the same disposable database, browser origin, synthetic login
and local encryption settings. Run one server at a time. Queue a set offline
before the switch. After reconnection, confirm the update notice, no repeated
attempts in the stale document, and one saved set with the original key, load,
unit and reps after reloading. Check the database separately. This rehearsal
does not establish installed-device acceptance.

### Practice with disposable workouts

Run `npm run build` and then `npm run workout:practice` from this checkout.
Open [the local sign-in screen](http://127.0.0.1:4397/sign-in) in a fresh
private browser window. Choose **Dev login** with the prefilled example
address. Check the **Practice mode** banner and select **Resume workout**.
Use sample entries only. This runs the actual logger on loopback with a
fresh PGlite database, temporary snapshots and AI disabled. Stop with
Ctrl+C to discard the server data. Close the private window to discard
device queues and timers before another run.

The fixture includes a known weight per dumbbell and an older weight with
no recorded convention. Verify the first fills a blank target, the second
requires confirmation and neither changes the Program. The browser suite
also logs a later exercise offline and checks its next set through save,
rest, reload and continuation.

After an optimized build, run `npm run test:e2e:live-workout-iphone` for
touch WebKit checks of workout controls, extra sets and returning to a
pending save. This uses the smoke suite's disposable server on port 3101.
Run it separately from the baseline smoke suite. Auto-Lock and Low Power
Mode still need a physical iPhone.

### Check exercise grouping in practice mode

Run `npm run test:e2e:workout-rehearsal` after building. The last case
uses only the disposable practice Program. It checks the three-to-four
exercise threshold, changes the selection, groups seven of eight exercises,
and verifies an unconfirmed publication fails before publishing the sample
draft with confirmation. Each browser needs a fresh fixture.

The editor asks for confirmation when grouping four or more exercises.
The review shows ordered members, rounds and rest for changed groups.
A changed group of four or more requires a fresh confirmation for the
reviewed draft. Older reviews of large groups require a new check.
Explicit standalone instructions in grouped exercise notes trigger an
advisory in Edit and Review. The check never rewrites notes or membership.

### Preview a shorter workout

Run `npx vitest run tests/unit/workout-rehearsal tests/unit/active-set-drafts`
and, after an optimized build, `npm run test:e2e:workout-rehearsal`.
Each browser uses a fresh, local workout with reviewed priorities and enough
plates for the sample loads. Today labels the plan separately from the
editable weight that Resume can recall from the same set. The test
compares canonical snapshot digests and browser storage, exercises offline
drafts and verifies that a pending save settles with the preview open.
A second tab changing rest requires a refresh that keeps the time budget.
The digest is available only to an authenticated user in the guarded disposable
fixture. The workout demo uses a fixed synthetic email. The prefill also
requires the exact local test database, the single example account and the
workout fixture flag. Authentication and allowlist checks still run.

The same browser suite checks the Coach weight comparison and all six linked
History records. It also opens Recovery in a second tab and verifies offline
note review, cancellation, explicit discard and reconnection with one saved note.
A separate case holds the delivery lock while two Settings tabs choose conflicting
sign-out options. Keeping the copies must cancel the waiting discard. Other
cases interrupt the request or let it time out. Check that the private
controls stay hidden and only explicit retry completes sign-out. Run this
suite with its dedicated fixture in the workout-remediation group. The generic
browser suite uses a different sign-in fixture.
Run `npm run test:e2e:active-workout-add-exercise` for interrupted review and
`npm run test:e2e:failed-set-recovery` for large text. Focused tests include
`reviewed-load-comparisons-db`, `review-outcomes`, `workout-command-delivery`,
`device-save-status`, `sign-out-device-work` and `active-workout-discard`.

### Workout scrolling, inline preparation, and shared pulley regression

Run `npm run test:e2e:workout-feedback` after the production build. Its isolated
synthetic fixture uses one balanced two-point plate-loaded cable machine for two
exercises. Chromium and WebKit run with fresh databases. Coverage includes
capability matching, total-added-plate stepping and per-side math, inline warm-ups,
rest-before-preparation controls, correction-dialog return, manual-scroll ownership
during viewport resize and timer ticks, and reload recovery. The suite is registered
in the protected workout-remediation browser group.

The same test finishes a workout and starts the next one. It checks each
editable load against the corresponding saved set. It verifies the Plan,
Last comparable and This set values with details closed, checks the original
workout link and setup, switches views with a manual edit and verifies the
saved value after reload. Run `npm run test:e2e:v2-u01` for keyboard order,
comparison details and the fixed Log action at enlarged text. Run
`npm run test:e2e:v2-t03` for skip, undo and isolation of unfinished fields.
Chromium and WebKit use separate disposable databases because the final case
leaves a workout in progress. Set `V2_T03_PORT` and `V2_T03_WEBKIT_PORT` to
override their default ports of 3132 and 3194. Run
`npm run test:e2e:active-workout-add-exercise` for blank reps and offline
recovery. For the read path and draft protections, run

```bash
npx vitest run tests/unit/previous-comparable-sets-db.test.ts tests/unit/set-starting-load.test.ts tests/unit/active-set-drafts.test.ts tests/unit/exercise-card-component.test.tsx tests/unit/active-set-ledger-component.test.tsx tests/unit/active-workout-view-model.test.ts
```

Also retain the warm-up save/undo/offline checks in `test:e2e:v2-t04`, imported
preparation ordering in `test:e2e:pii01`, and focus-dock checks. Run each focus-dock
project separately when a fresh workout is required; those projects mutate the
same fixture when run together. Desktop WebKit is not proof of physical iPhone
keyboard or compositor behavior; verify that separately before claiming device
acceptance. No migration accompanies these changes.

## System-following appearance

Every route, including calendar and History detail, shares the root light/dark
palette in globals.css. Tailwind dark variants use the system media query;
there is no saved theme override or client-side theme initialization. Body-level
portals inherit the same palette. Color changes apply together without color
fades; position, size, focus-ring and opacity motion keep their existing timing.
Native controls and browser chrome declare
both schemes through CSS and viewport metadata. Lime action colors are separate
from foreground/link colors so labels remain readable in both schemes.

Run npm run test:e2e:system-theme after appearance changes. It runs Chromium
and narrow WebKit in separate fresh synthetic databases and checks live OS-theme
changes, calendar controls, History detail, quick-log drafts, workout entry,
portaled overlays, rest controls, enlarged text and rendered text contrast.
Physical iPhone sleep/offline recovery remains a separate acceptance check.

Archive Undo restores the confirmed saved set into the current workout projection
without replacing sets or corrections recorded while its notification was open.
The existing archive/restore service remains the persistence authority.

## Repository-local lint tooling and component styles

The project uses a [local Next lint maintenance fork](../tools/next-eslint/README.md)
derived from the MIT upstream 16.4.5 configuration and all 22 rules. It removes
unused glob-based root discovery; RepBook's ordinary working-directory root and
explicit literal roots remain supported. Custom monorepo root globs fail with a
configuration error and require separate implementation review. No lint rule or
audit finding is disabled by this replacement.

The component CLI is not a build dependency. Its exact MIT stylesheet is retained
[with provenance and license](../vendor/shadcn/README.md), while the component
source remains in this repository. Run the focused security and compatibility
checks when changing either preserved dependency:

```bash
npx vitest run tests/unit/development-tooling-remediation.test.ts
npm run audit:check
npm run lint
npm run docs:check
```

## Reviewed local deployment-format packaging

The candidate packaging job has a separate review manifest at
[reviewed-package-source.json](reviewed-package-source.json). It grants no audit
exception or release permission. The retired candidate audit policy remains
unchanged and is not used by this packaging path.

A reviewed source commit is followed by one manifest-only binding commit. The
guard requires that exact parent relationship, a clean tracked checkout, the
reviewed owner/public PR/hosted Linux context, unchanged source and both lockfiles,
and the fixed review expiry. It inventories every tracked source file except the
manifest itself, including tooling, vendor CSS, builder, inspector and tests.
Manifest contents are validated separately. Source or base-merge drift requires
another review; changing the old audit fingerprint is not a substitute.

Packaging uses a fresh destination outside the checkout and verifies the actual
extracted Git archive. A new ordinary audit must pass. It then performs an offline
frozen install from this job's verified npm content cache, including nested local
file-package dependencies, and checks relocated versions and dependency validity.
The build receives only synthetic local configuration, isolated caches and
reviewed Node/Vercel versions. It publishes neither an application nor credentials.

The sanitized function inventory must exist, contain Node 24 entry points and
pass the complete inspector. Every required hosted job remains enforced before
release; a local application build alone does not establish package equivalence.

Run the source/archive/trust/dependency guards with:
```bash
npx vitest run tests/unit/packaging-source-policy.test.ts tests/unit/candidate-dependency-audit-policy.test.ts
```

## Checking the migration journal

Run `npm run db:verify` for a disposable replay and
`npx vitest run tests/unit/neon-migrator-guard.test.ts` for missing, reordered,
altered and duplicate migration evidence. The guarded upgrade script requires
an existing journal matching the reviewed files in application order. The
default schema must be `public`. The runner checks it alongside every
timestamp and hash at entry and exit and under lock on both sides of each
migration. It limits name lookup to `public, pg_temp` within the transaction
so that a missing object cannot silently resolve in another application schema.
The script cannot initialize a database. An interrupted response leaves the
outcome uncertain. Reconcile the entire journal before any further attempt.
Verify the affected objects separately. For 0088 confirm that both unqualified
Archive functions resolve to their reviewed public definitions before and
after the upgrade. A matching journal alone cannot establish this.
