# NEXUS unified Neon storage migration

## Goal
Consolidate persistent NEXUS CONTROL and NEXUS BOT data in the existing Neon PostgreSQL database already used by the bot. This is an additive, staged migration; it must not replace the existing bot schema or remove the current Cloudflare KV/D1 sources before validation.

## Current confirmed bindings
- CONTROL KV: `AUTH_SESSIONS` (sessions, preferences, module configuration records, pending operations, caches and other records).
- CONTROL KV: `TOPGG_VOTES` (Top.gg vote events and pending index).
- CONTROL D1: `NEXUS_ANALYTICS` (web analytics events).
- BOT: existing Neon PostgreSQL database with module-specific operational tables.

## Target storage layout
1. Keep the existing bot tables and data in place.
2. Add a compatibility KV table in the same Neon database, keyed by namespace + key, with JSONB value and nullable expiry. This first layer preserves current KV semantics while routes are migrated incrementally.
3. Store web analytics in a PostgreSQL table with the current event fields and appropriate indexes.
4. Store login sessions in a dedicated table, with OAuth access/refresh tokens encrypted at application level before persistence. Never store encryption keys in the database.
5. Keep short-lived permission caches ephemeral and reconstructible; do not turn them into permanent business records.
6. Treat pending queues and Top.gg events as durable, expiring records with atomic state transitions and recoverable failure handling.
7. CONTROL is the source of truth for dashboard configuration. Existing BOT module tables are runtime projections until each module can safely consume the shared configuration source; avoid competing writes.

## Migration invariants
- No destructive DDL, KV namespace deletion, D1 deletion, or live cutover before a verified backup and reconciliation.
- Imports must be idempotent and preserve original key, namespace, payload, and expiry.
- Expired records are classified separately; cache records are not imported as permanent data.
- Read/write cutover is feature-flagged and reversible.
- During dual-read validation, compare normalized values and report mismatches; do not silently overwrite newer data.
- Index and queue updates must be transactional or protected against concurrent writers.
- Session migration must preserve valid sessions where safely possible; otherwise use a controlled re-authentication window.
- Analytics migration must preserve UTC timestamps, visitor hashes, consent semantics, and retention policy.

## Phases
1. Inventory and schema design (in progress): finish dynamic key/prefix inventory, writers, TTLs, and table relationships.
2. Additive schema: add migration-managed PostgreSQL tables without altering existing module data.
3. CONTROL database adapter: implement KV-compatible operations over Neon, including expiry and atomic update helpers.
4. BOT integration: read CONTROL-owned configuration from the shared database and retain current operational projections during transition.
5. Data transfer: export/import KV namespaces and D1 analytics in batches; record counts and checksums.
6. Shadow validation: compare source and destination reads and counts without changing production writes.
7. Controlled cutover: switch one data family at a time behind flags; monitor errors and usage.
8. Rollback window and retirement: retain KV/D1 until all checks pass; retire only after explicit verification.

## Required verification before production cutover
- Table/row counts and per-namespace key counts.
- Expiry preservation and no resurrection of expired entries.
- JSON payload equality and checksums.
- Session authentication, logout, expiry, and encrypted-token round trip.
- Top.gg duplicate handling, retries, and pending-event recovery.
- Analytics totals, date ranges, unique visitors, and CSV export.
- Module configuration read/write from CONTROL and BOT.
- Neon connection budget, query volume, storage and transfer usage.

## Safety
This document defines the migration plan only. It does not authorize or perform a production data transfer, secret change, database schema change, Cloudflare binding change, namespace deletion, or deployment.
