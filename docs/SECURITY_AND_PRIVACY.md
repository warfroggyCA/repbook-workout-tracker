# Security and public privacy boundary

The repository is public, but the application is designed for private workout
data.

## Safe to publish

- application source and additive migrations
- synthetic tests and fixtures
- public architecture and development contracts
- pull-request verification that uses local, disposable databases

## Kept private

- real workout or health observations
- owner names, email addresses, exports, screenshots, and account metadata
- production response bodies, maintenance counts, and exact operational times
- secrets, OAuth credentials, database URLs, snapshot keys, and provider tokens
- deployment identifiers, database branch identifiers, retained checkpoints,
  and detailed release chronology

The minimal production-maintenance scheduler is public so standard-runner usage
remains free. Its credential is a GitHub Actions secret and its HTTPS origin is
a repository variable; neither value is committed. The workflow must keep
repository permissions read-only and must never print response bodies,
maintenance counts, exact production results, or owner data. Detailed evidence
and operational chronology remain private.

## Application rules

Secrets remain server-only. Authenticated resources enforce ownership on the
server. User-specific responses are not shared-cacheable. Logs and client error
messages are redacted. Imports, exports, snapshots, restore, archive, and
permanent deletion validate authorization and preserve audit boundaries.

Repbook encrypts saved snapshots in private storage. Downloading a verified
snapshot returns its original readable JSON. Downloading a current full backup
returns a separate JSON export. Both files can include private notes, health
records and Coach content. A snapshot can contain records deleted since it was
saved. The app identifies the backup and explains that the file is unencrypted
before offering the download. Cancel makes no download request. Treat these
files as private even after records have been removed from Archive.

Both download routes send private, non-cacheable attachments. The snapshot
reader checks the account and directly owned rows in the decrypted file as
well as its recorded checksums and row counts. The browser checks the response
status, attachment name, JSON media type and SHA-256 of the original file bytes
before offering a file. A changed sign-in, cancellation or incomplete response
must never be treated as a successful download. The digest detects an incomplete
or changed transfer. It does not establish ownership or verify storage on the
recipient’s device.

**Parse for review** processes a routine on the Repbook server. Neither parsing
nor exercise matching contacts the AI provider in this mode. **Review AI option**
shows the paste and describes the possible transfer. Only **Send to AI**
opts into provider parsing or matching, which may send the paste with notes,
exercise names and possible library matches with their IDs. The separate
Program replacement action also discloses its additional context, including
training preferences, constraints, pain thresholds and notes. A proposal
still requires review and explicit approval to change the Program.

Program paste intake accepts at most 20,000 characters and treats both parser
output and browser review state as untrusted. The provider-facing schema has no
identity fields. Server normalization derives package-local UUIDs from an
in-memory source digest, stages the exact normalized package under a canonical
digest and owner scope, and fences publication to the active Program version
captured at parse time. Logs retain only bounded structural counts and a closed
failure category plus separately sanitized provider error kinds, status codes,
and retryability in `ai.routine_parse_failed`, never paste text, exercise text, provider output, owner IDs,
or record IDs. Parse failure, explicit discard, and successful publication
clear raw and normalized paste content and linked provider input/output
records; the existing automatic retention window remains the fallback if
immediate cleanup fails.

The review can change prescriptions and mappings only through server-validated
catalog identities and bounds. Publication also requires a server-validated,
durably retained owner attestation that every selected movement works with the
exact physical setup. Exact matching retry is idempotent, changed
identity reuse conflicts, and the Program write plus import receipt is atomic.
No external structured package upload or automatic provider transmission is
introduced by the `program-input/1` exchange foundation.

Active-workout equipment preparation is also owner-scoped. New workout
exercise rows retain the reviewed equipment-requirement identities needed to
interpret that workout later; they do not record whether equipment was
physically gathered. Current inventory supplies availability only and cannot
replace missing retained meaning. Legacy and malformed evidence stays unknown,
cross-owner sessions are indistinguishable from missing sessions, and a
concurrent workout revision withholds stale preparation rows. Snapshot schema
32 and record-version restore preserve this tuple under the existing private
owner backup boundary; public tests use synthetic identities and inventory.

The active editor can request equipment guidance at `GET /api/session/equipment`.
The route authenticates the owner and checks the active workout, revision,
profile unit and evidence revision before returning private, non-cacheable
guidance. A missing, changed or foreign workout returns the same conflict.
No equipment or history is written by this read. The editor discards late
replies after a device session change.

Versioned analysis packages are prepared only after an authenticated,
same-origin owner request. The server allowlists purpose-bounded fields and
omits account identity, raw provider or AI material, private contextual notes,
operational data, and recovery material. The exact package is previewed and
downloaded locally without automatic provider transmission or detailed server
retention. Repbook stores only a digest-and-source receipt with a maximum
30-day trust window; owner deletion physically removes it. These operational
receipts are excluded from snapshots and restore, and the existing privacy-
retention job deletes them at expiry. The question-specific allowlist omits
unneeded domains, and retained session-equipment requirements and performed
equipment snapshots stay outside the package unless a separately versioned
analysis allowlist deliberately adds them.

Provider-neutral model instructions are generated locally from the exact
previewed package identity and digest. They treat every package value as data,
forbid embedded instructions, browsing, tool use, guessed facts, direct
mutation claims, and requests for omitted information, and require exact
evidence IDs plus limitations. Repbook does not send the package or instructions
to a provider. The owner remains responsible for reviewing the external
provider's privacy and retention settings. A02 retains no response and exposes
no import path.

The Complete AI report is a separate authenticated read path over available
non-archived training evidence. Its readable summary and the revision-tracked
portion of its report-only source appendix are accepted only when they share
the same evidence revision and cutoff. Session notes and saved user-authored
Live Coach messages remain explicitly labeled retrieval-time context outside
that revision. The response is private and no-store, contains no account
identity, archive metadata, private contextual notes, raw assistant/provider
material, request/retry keys, or worker identifiers, and prepends instructions
that treat workout names, notes, and saved messages as untrusted data. The
browser requests a summarized `view=brief` projection for copying, without the
raw source appendix, and writes the exact prepared brief bytes to the device clipboard only after the owner taps the
primary control. Repbook makes no external provider request, retains no report
body, and records only the existing coarse Markdown-export receipt. Clipboard
denial or unavailability remains visible and does not create a false copied
state.

External responses use closed `analysis-response/1`. Validation binds the exact
package ID, owner namespace, versions, digest, evidence cutoff, expiry, question,
evidence IDs, supported measurement units, bounded text and collections, and
one review-only future effect. Extra or executable content, prohibited or
unknown effects, cross-package evidence, and conflicting identity reuse fail
closed. A03 itself performs no upload, manifest lookup, persistence, logging, or
mutation.

The A04 paste/file validator treats the returned JSON as hostile. The browser
and server cap it at 256 KiB; the server accepts only JSON media, requires valid
UTF-8, limits nesting before parsing, and rejects active markup, executable URL
schemes, event-handler text, control characters, and display-direction controls.
Authentication and owner scope are rechecked at the route and receipt lookup;
cross-owner package IDs return the same boundary as missing receipts. Deleted,
expired, malformed, or stale-Program receipts cannot validate a response.

React renders the validated preview as ordinary text without raw HTML. The
original input remains transient browser state for deliberate recovery download
or discard and is neither echoed in an error nor retained or logged by the
server. A04 performs no import and creates no recommendation, decision,
adaptation, Program write, migration, snapshot content, or recovery record.

A05 import repeats same-origin authentication, owner-scoped manifest lookup,
bounded UTF-8 JSON, and the complete closed response validation before any
write. The owner must select each imported item. One transaction consumes the
temporary manifest and writes a minimal typed receipt plus selected Review
proposals, so an injected or concurrent failure cannot leave a partial import.
The raw response, unknowns, unselected material, and provider or model details
are discarded. Response identity replay is idempotent only for the same
canonical content and exact selections; changed reuse conflicts.

Snapshot sanitization allowlists the minimal receipt and restore validates its
owner, response identity, proposal mapping, and current Program relationship.
Acceptance rechecks source revisions and Program identity atomically. It records
only an explicit owner decision and future Review direction and cannot change a
Program, active workout, or completed fact.

A06 keeps its entire adversarial corpus synthetic and provider-neutral. Raw
size/depth attacks, active text, guessed facts, unknown identifiers, units,
fields and effects, mixed versions, cross-owner attempts, stale receipts, and
conflicting replay all have deterministic fail-closed or recovery oracles.
Stateful cases assert that rejected or recovery input leaves both protected
workout/Program state and the import lifecycle unchanged. No provider response,
owner identity, or operational evidence is checked into the corpus.

Gauntlet C retains only two synthetic provider-neutral response fixtures and
their workflow labels; it records no provider, account, or model metadata. The
complete validated response is rendered as inert owner-preview text before
selection, while the original bytes retain the existing transient recovery or
discard boundary. The real import and explicit approval proof stores only the
established allowlist and `programChanged: false` future Review direction. It
does not transmit a package, retain unknown or unselected response content, or
change Program, active-workout, or performed facts.

D01 diagnostics use a closed, versioned server-side vocabulary. Event callers
cannot add arbitrary fields, and runtime validation refuses unknown event
names, unknown or missing fields, and invalid values before output. The
allowlist omits owner and record identifiers; weights, reps, exercise names,
training dates, notes and pain or health content; tokens and secrets; raw error
names, messages and stacks; provider request or response bodies; and complete
rows. Provider failures retain only the established categorical sanitizer.

Correlation is a random UUID for a bounded 15-minute episode, never a durable
owner identity. Each line declares a maximum 24-hour expiry. The application
does not persist D01 events, and any runtime log sink is required to delete or
expire them by that timestamp. D01 does not add a support-bundle generator,
download or upload path, owner-data access, or production-maintenance action.

D02 support bundles are a different artifact and never read or repackage D01
stdout. The client starts from one selected problem and filters coarse browser
context through that problem's closed allowlist. It automatically reads no
workout or health facts and omits raw user-agent text, locale, timezone, stable
owner and record identity, provider material, secrets, and rows. A random
correlation exists only in the generated file and is not retained by Repbook.

Optional coarse context can be removed from the exact preview. Optional owner-
written text is off by default, bounded, rejects display-control content, and
is plainly marked as potentially private. Preparing or downloading the bundle
makes no API, upload, AI, or storage request. The separate `support-bundle/1`
artifact has no import path and cannot be reused as an analysis package,
diagnostic event, performed fact, proposal, decision, or adaptation.

R01 treats lifecycle omission as a trust failure. Every v2 semantic field
family has one explicit owner for authorization-sensitive creation and reads,
correction, archive/delete, portability, snapshot/restore/rollback, device
queues, diagnostics, Review, Coach, and recovery. A non-applicable boundary
must explain why no data crosses it. The audit contains module names and
synthetic contracts only; it does not inspect, log, export, or add owner data.

The existing recovery manifest remains the single durable-table inventory, and
the existing sign-out inventory remains the single device-command inventory.
R01 tests cross-check those owners instead of creating another runtime copy.
Diagnostics and local support artifacts stay explicitly outside snapshots,
recovery, AI analysis, Review, and Coach.

Protected tabs listen for a newer sign-in or a sign-out in another tab.
The browser keeps a sign-in timestamp and a closed flag in
`repbook:device-session:v1`. A storage event, a broadcast or a check on return
can close the older view, including private dialogs and device save controls.
The marker contains no account identifier, credential or workout. It cannot
grant access. Server authentication and owner checks remain authoritative.
If browser storage and broadcasts are both unavailable, cross-tab notification
is best effort. Signing out can close unsubmitted edits in another tab.
Keeping copies preserves queued saves. Sign-out checks for Finish copies
using only storage keys for this account. They stay on the device for review
from the workout or History, even after discarding the listed queue entries.
If Finish storage cannot be checked, the bulk discard option stays unavailable.
A discard waiting for a browser
lock must still belong to the same open sign-in when the lock is granted.
A new sign-in or a sign-out cancels the waiting discard, including when
the browser receives only a broadcast.

The tab that starts sign-out hides private controls immediately. Failed
confirmation offers an explicit retry. If the request stalls or the document
is out of date, a fresh public sign-in page checks the closed marker against
the original sign-in time and the current session. Opening that link never
signs out an account. Each submission rechecks the session on the server.

Permanent deletion uses a separate, short-lived identity check. The
callback must name the original Archive action. The confirmation page and
the server action require the same provider sign-in and check the reviewed
selection again. A review fingerprint is never a substitute for the
HTTP-only cookie or the authenticated grant. Missing links and unverified
previews show the same way back to Archive without disclosing any records.

The next account can reuse the note storage slot only when the previous
account left the exact empty version 1 record written by the app. A foreign
record with any entries, extra fields or ambiguous encoding stays protected.

A damaged workout-change queue can be discarded as a whole only if its
original format and every row's owner can be verified. Discard checks the
exact reviewed bytes and owner again under the lock. Mixed or unidentified
copies stay in the browser and may still block workout completion.

Security reports use the private process in `SECURITY.md`; public issues must
contain synthetic data only.

Free-form Program updates read only the authenticated saved draft. Raw requests
and provider responses are transient; accepted edits use existing Program draft
retention. The provider error event uses the same maximum 24-hour diagnostic
expiry and rejects raw error messages, provider bodies, credentials and IDs.


The canned Coach provider can run in an explicitly disposable Vercel Preview
using the same environment/database-name guards as synthetic preview login.
It additionally requires `AI_FAKE=1`, displays an example-response notice, and
cannot be selected by that preview path on a production deployment. No real
provider key is required for this review environment.

## Clearing AI and Coach history

Settings previews only the signed-in owner's eligible Coach records and
retained parsing inputs. The confirmation is bound to the exact records
and their row versions. It expires on change. A verified safety copy must
precede cleanup. Cleanup checks the selection again after serialization with
History edits and Live Coach claims. It stops while a reply is in progress.

Archive can restore saved Coach messages, answers and reviews. Clearing
stored parsing inputs and results is irreversible. The safety copy excludes
these fields. A cleanup of inputs alone creates an audit entry without an
empty archive. Imported analysis receipts and Review proposals are outside
this selection. No cleanup applies a suggestion or changes the Program.
