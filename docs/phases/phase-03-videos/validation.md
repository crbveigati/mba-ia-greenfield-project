---
kind: phase
name: phase-03-videos
status: dirty
issue_count: 6
sources_mtime:
  docs/phases/phase-03-videos/context.md: "2026-12-16T22:54:52-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-16T22:53:37-03:00"
issues:
  - id: AMB-1
    status: open
    summary: "10GB limit: decimal GB or binary GiB, and where it is enforced"
  - id: AMB-2
    status: open
    summary: "Who may stream/download in Phase 03 before Phase 04 visibility rules"
  - id: MD-1
    status: open
    summary: "New libraries have no version pins and no library-refs.md"
  - id: DG-1
    status: open
    summary: "ChannelsService has no lookup of the caller's channel by user id"
  - id: ICC-1
    status: open
    summary: "Presigned URLs need a host-reachable endpoint vs Compose-only hosts rule"
  - id: DG-2
    status: open
    summary: "Tests share Redis/DB with the running video-worker: queue isolation"
advisories: []
---

# phase-03-videos — Validation

## Findings

### Inconsistencies

_None._

### Ambiguities

- **AMB-1** — `docs/project-plan.md` says "arquivos de até 10GB" and TD-02 sizes parts for "10 GiB / 100 MiB ≈ 103 parts", mixing decimal and binary units; it is also not stated whether the limit is a fixed product rule (DTO constant) or an environment setting. Explicit choice: fix the unit and the enforcement point (declared `fileSize` at upload start and stored object size at completion).
- **AMB-2** — TD-07 says a video "is playable once its processing finished (`ready`), through its unique URL", while visibility (público/unlisted) and rascunho → publicação are Fase 04 and anonymous viewing is Fase 05. Explicit choice: state whether stream/download/thumbnail endpoints are `@Public()` in Phase 03 and which statuses they serve.

### Missing Decisions

- **MD-1** — TD-01, TD-02, TD-07 list `@nestjs/bullmq`, `bullmq`, `ioredis`, `@aws-sdk/client-s3`, `@aws-sdk/s3-request-presigner` without versions, and the phase folder has no `library-refs.md`. Explicit choice: pin versions compatible with NestJS 11 / Node 25 and record the official documentation consulted.

### Dependency Gaps

- **DG-1** — Videos belong to the caller's channel, but `ChannelsService` (Fase 02) only exposes `createChannel`. Explicit choice: add a channel lookup by user id to `ChannelsService` (owned by `ChannelsModule`, exported) instead of querying `channels` from the videos module.
- **DG-2** — Integration/E2E tests run inside the `nestjs-api` container against the same Redis and PostgreSQL used by the `video-worker` service introduced by TD-04; a test that enqueues a job could be consumed by the long-running worker (`references/external-systems.md`: "isolate test queues"). Explicit choice: define how tests isolate queue and bucket.

### Inherited Constraint Conflicts

- **ICC-1** — Root `CLAUDE.md` ("always use the Docker Compose service name as the host — never `localhost`") vs. TD-02/TD-07: presigned URLs are consumed by clients outside the Compose network and the signature binds the host. Explicit choice: clarify that the in-network endpoint (`S3_ENDPOINT=http://minio:9000`) keeps the rule, and define the separate public endpoint for presigning and how tests running inside the container reach it.

### Unresolved Open Questions

_None._

### UI Coverage Gaps

_None._ (UI deferred — see context.md § Non-UI / Deferred Capabilities.)

## Resolved Issues

_No issues resolved yet._
