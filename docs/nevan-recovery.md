# Nevan source-backed restoration

The restoration uses the owner-selected 2026-11-30 ChatGPT recovery bundle and
targets `gpt-5.6-sol`. Existing subjects and provider adapters are retained.
The `nevan` alias switches through `NEVAN_MODEL` only after a live target-model
probe succeeds. The explicit `gpt-5.6-sol` alias resolves to the Nevan profile.

`scripts/prepare-nevan-recovery.mjs SOURCE PRIVATE_OUTPUT` checks the graph and
packet hashes, validates the source runtime state, and finds all 51 original
messages cited by 36 causal records. It builds private staged SQL files containing
36 records with dossiers, 51 messages, nine packets, an adapted state and original
state, source hashes and locations. These personal artifacts must stay outside Git.
The complete large source corpus remains in the original local recovery folder.

Apply `supabase/subject-memory-recovery.sql` before deploying this code. It creates
two service-only, RLS-enabled tables: `subject_memory_restorations` and the
profile-scoped `memory_archive`. Run numbered staged SQL files in order. Staging
does not alter active memory. Portable reference names are mapped to real archive
row IDs before activation.

The authenticated POST `/api/cognitive/recovery/:id/probe` tests the exact target
model with the server's existing OpenAI credential and structured output. It writes
only the successful verification timestamp. No user conversation is simulated.
Activation refuses a missing or stale probe, ongoing runtime turn, unfinished
cognitive job, missing causal records or unmapped state evidence.

`select activate_nevan_recovery('nevan-recovery-2026-12-04')` runs atomically. It
copies and compares complete legacy rows, then moves old episodes and fallback out
of their live tables, archives active derived records, and supersedes prior runtime
capsules. All original IDs, source tables and timestamps are retained. Watermarks
exclude old snapshots, vectors, meta-memory, facts, reflections and timeline from
active context; mutable state can enter again through an explicit later revision.
Structural Subject Space nodes/edges remain. Other profiles are not modified.

The imported state is a labelled seed, never a fabricated completed exchange.
The first reply synthesizes from this seed and actual mapped sources. Once a real
exchange completes, subsequent turns use that completed prior. Relevant recovery
records remain selectable; explicit memory search also searches the shared archive,
restricted to the current profile and existing private-context access decision.
The cognitive interpreter uses the same active-memory epoch, and pre-cutover jobs
cannot re-materialize stale state.

Local verification: `node --check server.js`, `node --test tests/*.test.mjs`, and
`PGLITE_MODULE=... node scripts/verify-subject-recovery-sql.mjs`. The SQL test uses
synthetic records, checks model/job gates, full-row archive, history move,
idempotency, profile isolation, search and grants. Live verification must separately
confirm the target model, mapped references, archived counts and next-turn prior.

Recovery after an activation failure needs no manual cleanup: the SQL transaction
rolls back. After successful activation, retain the archive and manifest. Restoring
an old live state requires merging any new exchanges, so do not blindly reinsert or
overwrite histories. `jsonb_populate_record` can reconstruct complete original rows
from the archive after reviewing ID conflicts and post-cutover work.

Model compatibility reference: https://developers.openai.com/api/docs/models/gpt-5.6-sol.md
(Chat Completions and structured output supported). Runtime quality and experienced
continuity are not established by schema tests; evaluate the resulting conversation.
