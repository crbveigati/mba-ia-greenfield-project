---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-12-16T22:02:08-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-16T22:53:37-03:00"
  docs/decisions/technical-decisions-phase-02-auth.md: "2026-12-16T22:03:56-03:00"
  docs/decisions/technical-decisions-phase-01-configuracao-base.md: "2026-12-16T22:03:56-03:00"
  docs/phases/phase-02-auth/context.md: "2026-12-16T22:03:56-03:00"
  docs/phases/phase-01-configuracao-base/context.md: "2026-12-16T22:03:56-03:00"
  .claude/skills/testing-guide-nestjs-project/SKILL.md: "2026-12-16T22:02:08-03:00"
---

# phase-03-videos — Context

## Scope

**Phase name:** Fase 03 — Upload e Processamento de Vídeos

**Capabilities**

- Serviço de armazenamento de arquivos (vídeos e thumbnails)
- Serviço de processamento em segundo plano (filas)
- Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance
- Pré-cadastro automático do vídeo como rascunho ao iniciar o upload
- Processamento automático do vídeo após upload (extração de duração e metadados)
- Geração automática de thumbnail a partir de um frame do vídeo
- URL única por vídeo, sem conflito com outros vídeos
- Reprodução via streaming (sem necessidade de download completo)
- Download do vídeo pelo usuário

**Out of scope:** edição de título/descrição/categoria/thumbnail customizada, visibilidade público/unlisted e fluxo rascunho → publicação (Fase 04); página de visualização com player (Fase 05); interações sociais (Fase 06); interface de upload e reprodução no `next-frontend/`.

**Deliverables:** upload de até 10GB funcional, processamento automático do vídeo, streaming funcionando, URLs únicas geradas.

**Affected subprojects:** `nestjs-project/`

**Deferred subprojects:** `next-frontend/` — a interface de vídeo não faz parte do escopo desta fase (enunciado do desafio); os contratos ficam no `openapi.json` para as fases seguintes.

**Sequencing notes:** Depends on Fase 01 — Configuração Base do Projeto and Fase 02 — Cadastro, Login e Gerenciamento de Conta (videos belong to the user's channel; endpoints rely on the global JWT guard).

**Neighbors (for boundary detection only):** Fase 02 (prior), Fase 04 — Gerenciamento de Vídeos e Canal (next).

## Decisions Index

| Ref | Source | Scope | Topic | Status | Decision | Libraries |
|-----|--------|-------|-------|--------|----------|-----------|
| phase-03-videos/TD-01 | technical-decisions-phase-03-videos.md | Backend | Message Queue Technology | decided | A (BullMQ on Redis) | @nestjs/bullmq@^12.0.2, bullmq@^6.7.15, ioredis@^5.11.1 |
| phase-03-videos/TD-02 | technical-decisions-phase-03-videos.md | Backend | Upload Strategy for Files up to 10GB | decided | A (S3 multipart with presigned part URLs) | @aws-sdk/client-s3@^3.1192.0, @aws-sdk/s3-request-presigner@^3.1192.0 |
| phase-03-videos/TD-03 | technical-decisions-phase-03-videos.md | Backend | Upload Completion Signal | decided | A (API completion endpoint) | @aws-sdk/client-s3@^3.1192.0 |
| phase-03-videos/TD-04 | technical-decisions-phase-03-videos.md | Backend | Video Worker Runtime and Deployment | decided | A (separate service, same codebase) | @nestjs/bullmq@^12.0.2 |
| phase-03-videos/TD-05 | technical-decisions-phase-03-videos.md | Backend | Media Probing and Thumbnail Tooling | decided | A (direct binaries over a presigned URL) | ffmpeg/ffprobe (Debian package) |
| phase-03-videos/TD-06 | technical-decisions-phase-03-videos.md | Backend | Unique Public URL Identifier | decided | A (random base64url slug + unique constraint) | — |
| phase-03-videos/TD-07 | technical-decisions-phase-03-videos.md | Backend | Streaming and Download Delivery | decided | A (presigned redirect + native Range) | @aws-sdk/s3-request-presigner@^3.1192.0 |
| phase-03-videos/TD-08 | technical-decisions-phase-03-videos.md | Backend | Video Status Lifecycle and Failure Handling | decided | A (status enum + BullMQ retries) | bullmq@^6.7.15 |
| phase-03-videos/TD-09 | technical-decisions-phase-03-videos.md | Backend | Object Storage Layout, Provisioning and Local Image | decided | A (single private bucket, app-ensured, pinned community MinIO image) | @aws-sdk/client-s3@^3.1192.0 |

_Source files:_

- `docs/decisions/technical-decisions-phase-03-videos.md`

## Capability Coverage

| Capability | Covered by |
|------------|------------|
| Serviço de armazenamento de arquivos (vídeos e thumbnails) | phase-03-videos/TD-09 |
| Serviço de processamento em segundo plano (filas) | phase-03-videos/TD-01, phase-03-videos/TD-04 |
| Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance | phase-03-videos/TD-02, phase-03-videos/TD-03 |
| Pré-cadastro automático do vídeo como rascunho ao iniciar o upload | phase-03-videos/TD-08 |
| Processamento automático do vídeo após upload (extração de duração e metadados) | phase-03-videos/TD-03, phase-03-videos/TD-04, phase-03-videos/TD-05, phase-03-videos/TD-08 |
| Geração automática de thumbnail a partir de um frame do vídeo | phase-03-videos/TD-04, phase-03-videos/TD-05 |
| URL única por vídeo, sem conflito com outros vídeos | phase-03-videos/TD-06 |
| Reprodução via streaming (sem necessidade de download completo) | phase-03-videos/TD-07 |
| Download do vídeo pelo usuário | phase-03-videos/TD-07 |

## Decisions Detail

### phase-03-videos/TD-01

**Recommendation:** Option A (BullMQ on Redis) — it is the queue the NestJS documentation integrates natively, it already provides every behaviour Phase 03 needs (retries with backoff, non-retryable failures, job de-duplication by `jobId`, workers in a separate process) and it keeps the queue as an explicit container, matching the target architecture.

**Libraries:** `@nestjs/bullmq@^12.0.2`, `bullmq@^6.7.15`, `ioredis@^5.11.1`

### phase-03-videos/TD-02

**Recommendation:** Option A (S3 multipart with presigned part URLs) — the only option that both reaches 10GB and keeps the API out of the data path. Part size configurable (default 100 MiB). Presigned URLs signed with a public endpoint (`S3_PUBLIC_ENDPOINT`) separate from the in-network endpoint (`S3_ENDPOINT`).

**Libraries:** `@aws-sdk/client-s3@^3.1192.0`, `@aws-sdk/s3-request-presigner@^3.1192.0`

**Revisions:** 2026-12-16 — limit is 10 GiB (10,737,418,240 bytes) checked at start and completion; `S3_PUBLIC_ENDPOINT` only for signing client URLs (AMB-1, ICC-1).

### phase-03-videos/TD-03

**Recommendation:** Option A (API completion endpoint) — keeps the processing trigger inside the application, portable between MinIO and S3; the API validates ownership and stored size before enqueueing.

**Libraries:** `@aws-sdk/client-s3@^3.1192.0`

### phase-03-videos/TD-04

**Recommendation:** Option A (separate service, same codebase) — `src/worker.ts` boots a standalone Nest application context; Compose runs it as `video-worker` from the same image as the API (dev image gains `ffmpeg`).

**Libraries:** `@nestjs/bullmq@^12.0.2`

**Revisions:** 2026-12-16 — `QUEUE_PREFIX` isolates test queues; e2e boots the worker in-process (DG-2).

### phase-03-videos/TD-05

**Recommendation:** Option A (direct ffprobe/ffmpeg over a presigned URL) — no deprecated wrapper (`fluent-ffmpeg` is unsupported), no 10GB local copy. Thumbnail at 10% of the duration, JPEG, width ≤ 1280 px. A file without a video stream is a non-retryable failure.

**Libraries:** `ffmpeg` / `ffprobe` binaries (Debian package in the dev image)

### phase-03-videos/TD-06

**Recommendation:** Option A (random 11-char base64url slug + unique constraint, retry on collision with SAVEPOINT).

**Libraries:** — (`node:crypto`)

### phase-03-videos/TD-07

**Recommendation:** Option A (302 to short-lived presigned GET URL; storage serves Range/206 natively; download adds `ResponseContentDisposition: attachment`).

**Libraries:** `@aws-sdk/s3-request-presigner@^3.1192.0`

**Revisions:** 2026-12-16 — playback routes are `@Public()` and serve only `ready` videos; other statuses → 404 (AMB-2).

### phase-03-videos/TD-08

**Recommendation:** Option A (`draft → processing → ready | failed`; `jobId = videoId`, `attempts: 3`, exponential backoff 5 s; `UnrecoverableError` for invalid media; worker idempotent on non-`processing` videos).

**Libraries:** `bullmq@^6.7.15`

### phase-03-videos/TD-09

**Recommendation:** Option A (single private bucket; keys `videos/{videoId}/original` and `videos/{videoId}/thumbnail.jpg`; bucket ensured on module init; image `pgsty/minio:RELEASE.2026-08-04T00-00-00Z`).

**Libraries:** `@aws-sdk/client-s3@^3.1192.0`

## Inherited Decisions Detail

### phase-01-configuracao-base/TD-01

**Recommendation:** Option A (@nestjs/config) — Official, core-team-maintained, guaranteed NestJS 11 compatibility. The `registerAs()` factory pattern solves the TypeORM CLI sharing problem.

**Libraries:** `@nestjs/config@^4.x`

### phase-01-configuracao-base/TD-02

**Recommendation:** Option A (Joi) — First-class integration with `@nestjs/config` via `validationSchema`.

**Libraries:** `joi`

### phase-01-configuracao-base/TD-03

**Recommendation:** Option B (Namespaced/grouped with registerAs) — one file per domain, typed injection via `ConfigType<typeof xxxConfig>`.

**Libraries:** —

### phase-02-auth/TD-02

**Recommendation:** custom guards with `@nestjs/jwt` only (decision B) — global `JwtAuthGuard` registered as `APP_GUARD`; public routes opt out with `@Public()`.

**Libraries:** `@nestjs/jwt@^11.0.0`

### phase-02-auth/TD-06

**Recommendation:** Option A (class-validator + class-transformer) — global `ValidationPipe` with `whitelist`, `forbidNonWhitelisted`, `transform`.

**Libraries:** `class-validator@^0.14.x`, `class-transformer@^0.5.x`

### phase-02-auth/TD-07

**Recommendation:** Option A (Custom Domain Exception Filter) — services throw `DomainException` subclasses; the filter maps them to `{ statusCode, error, message }`.

**Libraries:** —

## Inherited Conventions

- Backend config uses `@nestjs/config` with namespaced `registerAs(name, () => ({...}))` factories — one file per domain in `src/config/`. _(from phase 01)_
- Env variables are validated by the Joi schema in `src/config/env.validation.ts`. _(from phase 01)_
- `TypeOrmModule.forRootAsync` with `inject: [databaseConfig.KEY]`, `autoLoadEntities: true`, `synchronize: false`; migrations generated by the TypeORM CLI. _(from phase 01)_
- Every endpoint is protected by the global `JwtAuthGuard`; public routes use `@Public()`; authenticated user via `@CurrentUser()` (`JwtPayload` with `sub`). _(from phase 02)_
- Services throw `DomainException` subclasses from `src/common/exceptions/domain.exception.ts`; never Nest HTTP exceptions. Error envelope `{ statusCode, error, message }`; validation errors `VALIDATION_ERROR`. _(from phase 02)_
- Each user owns exactly one channel (`channels.user_id` unique); channel lookup belongs to `ChannelsService`. _(from phase 02)_
- Controllers carry `@nestjs/swagger` decorators and reference `ApiErrorEnvelope`; `openapi.json` is exported with `npm run openapi:export`. _(from phase 02 / task-openapi-docs-nestjs)_
- Unique-handle generation retries inside a transaction with SAVEPOINTs (nickname pattern). _(from phase 02)_
- Channel of the authenticated user is resolved through `ChannelsService.findByUserId` (added in this phase, owned by `ChannelsModule`; DG-1).

## Inherited Deferred Capabilities

| Capability | Origin | Status in this phase |
|------------|--------|----------------------|
| Telas de cadastro, login, confirmação de conta e recuperação de senha | phase-02-auth | Delivered by phase-02-auth-frontend; nothing pending for Phase 03. |

## Non-UI / Deferred Capabilities

| Capability | Status | Rationale | TD refs |
|------------|--------|-----------|---------|
| Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance (interface) | deferred | Challenge scope: backend only; the upload UI lands with the video management screens. | phase-03-videos/TD-02 |
| Reprodução via streaming (player) | deferred | Player page is Fase 05; this phase delivers the streaming endpoint. | phase-03-videos/TD-07 |

## Testing Requirements

### nestjs-project

From `testing-guide-nestjs-project` § Feature Implementation Checklist:

| Artifact created | Required tests |
|---|---|
| Entity (`video.entity.ts`) | Integration: constraints (unique slug, FK to channel), defaults (status `draft`), bigint transform |
| Service with branching + DB (`VideosService`, processing service) | Unit: branch logic (mocked collaborators) + Integration: DB/storage/queue contract |
| Service with side-effect dep (`StorageService` → MinIO, queue producer → Redis, FFmpeg runner) | Integration against the real Compose service (MinIO, Redis, ffmpeg binary) |
| Module with configured imports (`VideosModule`, `StorageModule`, `VideoProcessingModule`) | Unit: compilation test |
| Controllers (`VideosController`, watch/playback controller) | E2E only |
| DTOs | E2E: one validation wiring test per endpoint |
| Migration | Integration: migration runner applies and reverts the videos migration |

Message queue guidance (`references/external-systems.md` § Message Queue): real broker in Docker; isolate test queues; publisher tests assert the enqueued job; consumer tests submit a job and assert the processing outcome.
