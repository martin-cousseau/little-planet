# Travel Planet — Phase 1 Persistence & Security Architecture

Travel Planet (`LIT-111`, Phase 1: `LIT-123`) stores personal residence and travel history separately from the existing collaborative Life Hub planner (`public.trips`).

## 1. Database Schema (`supabase/migrations/016_travel_trips.sql`)

### `public.travel_trips`
One row represents one continuous stay in one location (`start_date` and `end_date` are inclusive PostgreSQL `date` values; open-ended `active` stays have `end_date = null`; `completed` and archived stays always require `end_date`).

Key invariants enforced in SQL:
- **ISO 3166-1 alpha-2 country codes:** validated against all 249 officially assigned codes matching `src/features/travel/countryCodes.json`.
- **Paired WGS84 coordinates:** `lat` (`-90..90`) and `lng` (`-180..180`) must either both be provided or both be `null`.
- **Date & lifecycle checks:** finite dates, `end_date >= start_date`, `status in ('planned', 'active', 'completed')`, `completed` requires `end_date`, and `archived_at` is permitted only on `completed` stays.
- **Provenance & idempotency:** `source in ('manual', 'nomads_import')`. Manual stays require `external_ref is null`, `journey_ref is null`, and `source_fields = '{}'`. Imported stays require a 64-char lowercase hex `external_ref` with `unique (space_id, source, external_ref)`.
- **Server-controlled triggers (`travel_trips_before_write`, `travel_trips_touch`):**
  - Enforces server-authoritative `created_at`, `updated_at`, `archived_at`, and monotonic `revision` (`1` on insert, `old.revision + 1` on every update).
  - Rejects updates attempting to mutate `id`, `space_id`, `owner_id`, `created_at`, `source`, `external_ref`, or `journey_ref` (`TRAVEL_IDENTITY_IMMUTABLE`).
  - Normalizes `country_code`, `country_name`, and `city`.

### `public.travel_sync_versions`
A minimal per-`(space_id, owner_id)` monotonic revision counter updated by statement-level `AFTER INSERT / UPDATE / DELETE` triggers on `public.travel_trips` using transition tables (`bump_travel_sync_versions`).

- **Realtime privacy boundary:** `supabase_realtime` publishes **only** `public.travel_sync_versions` (with `REPLICA IDENTITY FULL`), never `public.travel_trips`. No coordinates, cities, countries, notes, or delete details ever traverse Realtime.

### Atomic Archive RPC (`public.archive_completed_travel_trips`)
`security invoker` function with `set search_path = ''` accepting `(p_space_id uuid, p_targets jsonb)`:
- Requires an identified, non-anonymous authenticated caller who is a member of `p_space_id`.
- Validates `1..10,000` distinct targets with positive integer revisions.
- Updates matching unarchived `completed` rows belonging to the caller in `p_space_id` and raises `TRAVEL_ARCHIVE_CONFLICT` (rolling back the statement atomically) if any target is stale or ineligible.

## 2. Tier 3 Owner-Private Security Model

- **Zero anonymous/public privileges:** `revoke all` from `public`, `anon`, `authenticated`, followed by minimal column-level grants to `authenticated`.
- **Restricted import columns:** `source_fields` and `external_ref` are excluded from every `authenticated` grant, from `app/api/travel` projections, and from all browser contracts.
- **Strict RLS policies:**
  - Restrictive `identified_user` policy rejects unauthenticated sessions and Supabase anonymous Auth JWTs (`is_anonymous = 'true'`).
  - Every `SELECT`, `INSERT`, `UPDATE`, and `DELETE` policy requires **both** `owner_id = (select auth.uid())` (scalar subquery) **and** `public.is_space_member(space_id)`.
  - `INSERT` additionally restricts authenticated clients to `source = 'manual'` and `archived_at is null`.
- **Dedicated proxy only:** `public.travel_trips` is deliberately excluded from the generic `/api/supabase` table allowlist.

## 3. Authenticated API Contract (`app/api/travel/route.ts`)

All browser access flows through `POST /api/travel` (`src/lib/supabase/travel.ts` -> `app/api/travel/route.ts` -> `src/lib/supabase/travelServer.ts`):

- Enforces `application/json`, same-origin checks, strict Zod v4 discriminated-union validation, `withAuth` HttpOnly cookie session & refresh handling, `requireUser(token)` (rejecting anonymous sessions), independent active-space scope resolution (`wardrobe_state` preferred when still a member, else oldest `space_members` row), and `Cache-Control: private, no-store`.
- Uses fixed column projections (`TRAVEL_SUMMARY_COLUMNS` for paginated list reads, `TRAVEL_DETAIL_COLUMNS` for single-trip detail/writes), never `select=*`.
- Keyset pagination (`id > afterId`, page size 500) loads arbitrary histories beyond PostgREST's 1,000-row limit with version consistency checks before and after collection.
- `update`, `delete`, and `unarchive` use compare-and-swap predicates on `revision` and return HTTP `409` (`TRAVEL_CONFLICT`) when zero rows match.
- `create` and `update` derive `country_name` from the validated ISO code on the server and validate status dates against the caller's IANA time zone.
- Error responses are strictly sanitized so raw PostgreSQL messages and row data never leave the server.

| Action | Request fields | Response |
|---|---|---|
| `scope` | — | `{ scope: TravelScope \| null }` |
| `version` | `scope` | `{ viewerId, spaceId, revision }` |
| `page` | `scope`, `afterId?` | `{ viewerId, spaceId, rows, nextAfterId }` |
| `detail` | `scope`, `id` | `{ viewerId, spaceId, trip }` |
| `create` | `scope`, `id`, `input`, `timeZone` | `{ viewerId, spaceId, trip }` |
| `update` | `scope`, `target`, `input`, `timeZone` | `{ viewerId, spaceId, trip }` |
| `delete` | `scope`, `target` | `{ viewerId, spaceId, deletedId }` |
| `archiveCompleted` | `scope`, `targets[]` | `{ viewerId, spaceId, count }` |
| `unarchive` | `scope`, `target` | `{ viewerId, spaceId, trip }` |

## 4. Private Import Workflow (Outside Git)

Historical Residence Calendar exports, normalization scripts, reconciliation reports, and runtime credentials (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, owner/space IDs, and HMAC secret) must remain **outside** this public MIT repository.

1. Keep raw exports and importer scripts in an owner-only local directory outside the checkout (`.gitignore` also includes defensive patterns for accidental local files).
2. Normalize each stay into a valid `travel_trips` row (`source = 'nomads_import'`, deterministic 64-char hex HMAC `external_ref`, lossless trip-only metadata in `source_fields`).
3. Run dry-run validation and verify target profile/space membership before writing.
4. Upsert with `onConflict: 'space_id,source,external_ref'` and `ignoreDuplicates: true` so re-runs never duplicate rows or overwrite user edits.
5. Reconcile 100% of source records, per-country inclusive day totals, and yearly breakdowns privately before freezing the import.
