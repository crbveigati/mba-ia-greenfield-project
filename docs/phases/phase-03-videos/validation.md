---
kind: phase
name: phase-03-videos
status: clean
issue_count: 0
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-16T22:57:30-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-16T22:57:30-03:00"
issues:
  - id: AMB-1
    status: resolved
    summary: "10GB limit: decimal GB or binary GiB, and where it is enforced"
    resolved_by: phase-03-videos/TD-02
  - id: AMB-2
    status: resolved
    summary: "Who may stream/download in Phase 03 before Phase 04 visibility rules"
    resolved_by: phase-03-videos/TD-07
  - id: MD-1
    status: resolved
    summary: "New libraries have no version pins and no library-refs.md"
    resolved_by: library-refs.md
  - id: DG-1
    status: resolved
    summary: "ChannelsService has no lookup of the caller's channel by user id"
    resolved_by: clarification
  - id: ICC-1
    status: resolved
    summary: "Presigned URLs need a host-reachable endpoint vs Compose-only hosts rule"
    resolved_by: phase-03-videos/TD-02
  - id: DG-2
    status: resolved
    summary: "Tests share Redis/DB with the running video-worker: queue isolation"
    resolved_by: phase-03-videos/TD-04
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

_None._

### Ambiguities

_None._

### Missing Decisions

_None._

### Dependency Gaps

_None._

### Inherited Constraint Conflicts

_None._

### Unresolved Open Questions

_None._

### UI Coverage Gaps

_None._ (UI deferred — see context.md § Non-UI / Deferred Capabilities.)

## Resolved Issues

- **AMB-1** — Limit fixed at 10 GiB (10,737,418,240 bytes) as a product constant, checked on the declared `fileSize` and on the stored object size at completion. Recorded as a Revision of TD-02.
- **AMB-2** — Phase 03 playback routes are `@Public()` and serve only `ready` videos (404 otherwise); owner reads any status via `GET /videos/:id`. Recorded as a Revision of TD-07.
- **MD-1** — Versions pinned and confirmed by installation: `@nestjs/bullmq@^12.0.2`, `bullmq@^6.7.15`, `ioredis@^5.11.1` (v6 rejected with ERESOLVE against typeorm's peer), `@aws-sdk/client-s3@^3.1192.0`, `@aws-sdk/s3-request-presigner@^3.1192.0`. See `library-refs.md`.
- **DG-1** — Clarified without a TD change: `ChannelsService.findByUserId` is added in `ChannelsModule` (which already exports `ChannelsService`) and consumed by the videos module. Listed in context.md § Inherited Conventions.
- **ICC-1** — `S3_ENDPOINT` (service name `minio`) for server-side calls keeps the CLAUDE.md rule; `S3_PUBLIC_ENDPOINT` exists only to sign client URLs; tests sign with the in-network endpoint. Recorded as a Revision of TD-02.
- **DG-2** — `QUEUE_PREFIX` + test bucket set by the Jest setup file isolate tests from the running `video-worker`; e2e boots the worker module in-process. Recorded as a Revision of TD-04.
