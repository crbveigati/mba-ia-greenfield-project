---
scope_type: phase
related_phases: [3]
status: decided
date: 2026-12-16
scope_description: "Backend foundation for video upload and processing: message queue, 10GB upload strategy, upload completion, worker runtime, FFmpeg tooling, unique public URL, streaming/download delivery, status lifecycle and object-storage layout."
---

# Technical Decisions — Phase 03: Upload e Processamento de Vídeos

_Subprojects in scope:_

- `nestjs-project/` — receives the videos module (API), the storage and queue infrastructure, the FFmpeg worker entrypoint, the `videos` migration and the new Compose services (object storage, Redis, worker).
- `next-frontend/` — no open decision in this document: the video upload/playback UI is out of scope for this phase (challenge statement: "a interface de vídeo não faz parte do escopo desta fase"). The API contracts produced here are exported to `openapi.json` for later phases.

_Process note:_ this research was executed by Grok Bot following `.claude/skills/research/SKILL.md` manually (see `AGENTS.md`). The user step of the workflow (choosing each option) was delegated by Carlos Veiga to the agent; every **Decision** below follows the **Recommendation** unless a **Note** says otherwise. Library facts were checked against official documentation on 2026-12-16 (URLs in `docs/phases/phase-03-videos/library-refs.md`).

---

## TD-01: Message Queue Technology

**Scope:** Backend

**Capability:** Serviço de processamento em segundo plano (filas)

**Context:** `CLAUDE.md` and `docs/diagrams/software-arch.mermaid` list the Message Queue as "TBD". The API must hand a processing job to a separate Video Worker without waiting for it; jobs must survive restarts of either side, be retried on transient failures (storage hiccup, worker restart) and expose a final failure that the API can persist as the video status. The stack already has NestJS 11 and PostgreSQL 17.

**Options:**

### Option A: BullMQ on Redis (`@nestjs/bullmq` + `bullmq` + `ioredis`)
- Job queue library backed by Redis; NestJS has a first-party integration (`BullModule.forRootAsync`, `registerQueue`, `@InjectQueue`, `@Processor`/`WorkerHost`, `@OnWorkerEvent`).
- **Pros:** Official NestJS technique ("Queues" chapter). Built-in `attempts` + exponential `backoff`, `UnrecoverableError` to stop retrying, `jobId` de-duplication, stalled-job recovery, concurrency per worker. Producer and consumer can live in different processes that share only Redis. Redis is a small, single-binary container (`redis:7-alpine`).
- **Cons:** Adds one infrastructure service (Redis) to Compose. Redis persistence must be configured (AOF) if queued jobs must survive a Redis restart.

### Option B: BullMQ with the PostgreSQL pluggable backend
- BullMQ 6 accepts `backendFactory: createPostgresBackend`, storing jobs in a `bullmq` schema of the existing PostgreSQL.
- **Pros:** Same BullMQ API as Option A with zero new infrastructure. Jobs live next to the domain data.
- **Cons:** Recent backend (introduced with BullMQ 6), with far less production mileage than the Redis backend. Couples job polling load to the transactional database that also serves the API. Makes the "Message Queue" container of the architecture diagram disappear into the DB, which hides the boundary the target architecture draws.

### Option C: RabbitMQ (`@golevelup/nestjs-rabbitmq` or `@nestjs/microservices` RMQ transport)
- AMQP broker with exchanges, routing keys and dead-letter queues.
- **Pros:** Mature broker, rich routing, language-agnostic consumers.
- **Cons:** Retries with delay require dead-letter exchanges + TTL plumbing written by hand; job state (attempts, failure reason) is not queryable. Heavier container and management overhead for a single job type.

### Option D: pg-boss (PostgreSQL job queue)
- Job queue on top of PostgreSQL `SKIP LOCKED`.
- **Pros:** No new infrastructure; retries, delays and dead letters built in.
- **Cons:** No first-party NestJS integration (manual wiring of workers and lifecycle). Same coupling with the transactional database as Option B.

**Recommendation:** **Option A (BullMQ on Redis)** — it is the queue the NestJS documentation integrates natively, it already provides every behaviour Phase 03 needs (retries with backoff, non-retryable failures, job de-duplication by `jobId`, workers in a separate process) and it keeps the queue as an explicit container, matching the target architecture. Redis is a cheap addition to Compose.

**Decision:** A (BullMQ on Redis)
**Libraries:** `@nestjs/bullmq@^12.0.2`, `bullmq@^6.7.15`, `ioredis@^5.11.1` (ioredis 6 conflicts with the optional peer of typeorm 0.3.28)

---

## TD-02: Upload Strategy for Files up to 10GB

**Scope:** Backend

**Capability:** Upload de vídeos com suporte a arquivos de até 10GB sem impacto na performance

**Context:** A 10GB body must not travel through the NestJS process: it would hold an Express request and a socket for the whole transfer, consume API bandwidth/CPU and make the API the bottleneck ("Passar o arquivo de 10GB pela API" is explicitly rejected by the challenge). Amazon S3 (and MinIO, same API) caps a single PUT at 5 GiB and multipart uploads at 10,000 parts of 5 MiB–5 GiB (last part may be smaller).

**Options:**

### Option A: Direct-to-storage S3 multipart upload with presigned part URLs
- API creates the draft video, calls `CreateMultipartUpload`, and returns one presigned `UploadPart` URL per part. The client PUTs each part straight to the object storage and sends the list of `{ partNumber, etag }` back to the API, which calls `CompleteMultipartUpload`.
- **Pros:** The file never touches the API — the API only signs URLs (milliseconds). Supports 10GB (≈103 parts of 100 MiB). Parts can be uploaded in parallel and retried individually. Works the same on MinIO and AWS S3.
- **Cons:** Client must orchestrate parts and collect ETags (more client logic). Presigned URLs must be generated with the host the client can reach (public endpoint), which differs from the in-network endpoint inside Docker.

### Option B: Single presigned PUT URL
- **Pros:** Simplest client (one PUT).
- **Cons:** S3 rejects single PUTs above 5 GiB — cannot meet the 10GB requirement. No resume/retry granularity.

### Option C: Stream the request through the API to storage (`@aws-sdk/lib-storage` `Upload` from the request stream)
- **Pros:** Client sends a single request to the API; API keeps full control.
- **Cons:** Every byte crosses the API — exactly what the challenge forbids for 10GB; long-lived requests block API capacity and are killed by proxies/timeouts; no resume.

### Option D: tus resumable upload server mounted in the API
- **Pros:** Resumable protocol with client libraries.
- **Cons:** Still routes all bytes through the API process (or requires a separate tusd service); adds a protocol the rest of the stack does not use.

**Recommendation:** **Option A (S3 multipart with presigned part URLs)** — it is the only option that both reaches 10GB and keeps the API out of the data path. Part size is configurable (default 100 MiB, within the 5 MiB–5 GiB range; 10 GiB / 100 MiB ≈ 103 parts, far below 10,000). Presigned URLs are signed with a public endpoint (`S3_PUBLIC_ENDPOINT`) separate from the in-network endpoint (`S3_ENDPOINT`) used by the API and worker.

**Decision:** A (S3 multipart with presigned part URLs)
**Libraries:** `@aws-sdk/client-s3@^3.1192.0`, `@aws-sdk/s3-request-presigner@^3.1192.0`
**Revisions:** 2026-12-16 (plan-resolve, AMB-1 / ICC-1) — the limit is **10 GiB = 10,737,418,240 bytes**, a product constant (`VIDEO_MAX_FILE_SIZE_BYTES` in `videos.constants.ts`), enforced on the declared `fileSize` at upload start and on the stored object size (must equal the declared size) at completion. `S3_ENDPOINT` (`http://minio:9000`) keeps the Compose-service-name rule for server-side calls; `S3_PUBLIC_ENDPOINT` (default `http://localhost:9000`) is used only to sign URLs handed to clients. Tests run inside the `nestjs-api` container and therefore sign with the in-network endpoint (set by the Jest setup file).

---

## TD-03: Upload Completion Signal

**Scope:** Backend

**Capability:** Processamento automático do vídeo após upload (extração de duração e metadados)

**Context:** With direct uploads (TD-02) the API does not see the bytes, so something must tell the system that the upload ended and processing can start.

**Options:**

### Option A: Client calls an API completion endpoint
- Client sends the part list; the API completes the multipart upload, verifies the stored object (`HeadObject` size equals the declared size), moves the video to `processing` and enqueues the job.
- **Pros:** Storage-agnostic (same code on MinIO and S3). The API validates ownership and size before any processing. Single, testable transaction point.
- **Cons:** If the client never calls it, the draft stays `draft` (needs a later cleanup job).

### Option B: Storage event notifications (MinIO bucket notifications / S3 Event Notifications → queue)
- **Pros:** Works even if the client disappears after the last byte.
- **Cons:** Notification targets are vendor-specific (MinIO webhook/Redis target vs. S3 → SQS/EventBridge); the event does not carry the uploader identity, so ownership checks move elsewhere; harder to test deterministically.

**Recommendation:** **Option A (API completion endpoint)** — it keeps the processing trigger inside the application, portable between MinIO and S3, and lets the API validate the result before enqueueing. Cleanup of abandoned drafts is noted as a deferred concern.

**Decision:** A (API completion endpoint)
**Libraries:** `@aws-sdk/client-s3@^3.1192.0`

---

## TD-04: Video Worker Runtime and Deployment

**Scope:** Backend

**Capability:** Transversal — covers: Serviço de processamento em segundo plano (filas); Processamento automático do vídeo após upload (extração de duração e metadados); Geração automática de thumbnail a partir de um frame do vídeo

**Context:** The architecture defines a Video Worker container that consumes jobs, runs FFmpeg and updates the DB and storage. FFmpeg work is CPU-heavy and must not degrade API latency.

**Options:**

### Option A: Separate Compose service from the same NestJS codebase (standalone application context)
- `src/worker.ts` boots `NestFactory.createApplicationContext(WorkerModule)` with TypeORM, BullMQ and the processing module, without an HTTP server. Compose runs it as the `video-worker` service from the same image as the API (the dev image gains `ffmpeg`).
- **Pros:** Process isolation (a crash or CPU spike does not touch the API). Reuses the Video entity, config namespaces and storage service — no duplicated domain model. Scales independently (`docker compose up --scale video-worker=N`).
- **Cons:** Both processes share the codebase, so module boundaries must be kept clean (worker must not import HTTP controllers).

### Option B: Processor inside the API process
- **Pros:** Zero new services.
- **Cons:** FFmpeg CPU usage and long jobs compete with HTTP requests — contradicts "sem impacto na performance".

### Option C: Separate Node project (new subproject)
- **Pros:** Strongest isolation.
- **Cons:** Duplicates entity/config/storage code or requires a shared package; heavier for a single job type.

### Option D: BullMQ sandboxed processor forked from the API
- **Pros:** Isolation of the job function.
- **Cons:** Still lives in the API container and resources; no dependency injection inside the forked file.

**Recommendation:** **Option A (separate service, same codebase)** — matches the target architecture's Video Worker container, isolates CPU work from the API and reuses the existing domain code with dependency injection.

**Decision:** A (separate service, same codebase)
**Libraries:** `@nestjs/bullmq@^12.0.2`
**Revisions:** 2026-12-16 (plan-resolve, DG-2) — queue keys use a configurable BullMQ `prefix` (`QUEUE_PREFIX`, default `streamtube`); the Jest setup sets `streamtube-test` and a test bucket so the long-running `video-worker` never consumes test jobs. E2E tests boot the worker module in-process to process their own jobs.

---

## TD-05: Media Probing and Thumbnail Tooling

**Scope:** Backend

**Capability:** Transversal — covers: Processamento automático do vídeo após upload (extração de duração e metadados); Geração automática de thumbnail a partir de um frame do vídeo

**Context:** The worker needs duration and technical metadata (resolution, codecs, container, bitrate) and a thumbnail from a frame. A 10GB original should not be copied to the worker's disk just to read headers and one frame.

**Options:**

### Option A: Spawn `ffprobe`/`ffmpeg` binaries directly (`node:child_process`) reading the object through a short-lived presigned GET URL
- `ffprobe -v error -print_format json -show_format -show_streams <url>` for metadata; `ffmpeg -ss <t> -i <url> -frames:v 1 -vf scale=... -f image2 -c:v mjpeg pipe:1` for the thumbnail, uploaded to storage with `PutObject`.
- **Pros:** No wrapper dependency; FFmpeg reads HTTP inputs with Range requests, so it fetches only the bytes it needs (headers + the frame around the seek point). JSON output of ffprobe is stable and easy to unit-test.
- **Cons:** Process management (exit codes, stderr, timeouts) written by hand.

### Option B: `fluent-ffmpeg` wrapper
- **Pros:** Fluent API, popular in tutorials.
- **Cons:** The npm package is marked "no longer supported" (deprecated since May 2025) — adopting an unmaintained dependency in a greenfield project is a liability.

### Option C: Download the whole object to the worker's disk, then run FFmpeg locally
- **Pros:** Simplest FFmpeg invocation; no network reads during processing.
- **Cons:** Copies up to 10GB per job, needs worker disk sized for concurrent jobs, slower.

**Recommendation:** **Option A (direct binaries over a presigned URL)** — no deprecated wrapper, no 10GB local copy. Thumbnail frame: taken at 10% of the duration (avoids black first frames; `0s` when duration is unknown), JPEG, width capped at 1280 px keeping aspect ratio. A file without a video stream is a non-retryable failure.

**Decision:** A (direct binaries over a presigned URL)
**Libraries:** `ffmpeg` / `ffprobe` (Debian package in `Dockerfile.dev`)

---

## TD-06: Unique Public URL Identifier

**Scope:** Backend

**Capability:** URL única por vídeo, sem conflito com outros vídeos

**Context:** Each video needs a public identifier for its URL (watch, stream, download). It must be unique, not guessable/enumerable (Phase 04 adds unlisted videos reachable only by link), and short.

**Options:**

### Option A: Random 11-character base64url slug (64 random bits) with a UNIQUE constraint and retry on collision
- Generated with `crypto.randomBytes(8).toString('base64url')`; stored in `videos.slug` with a unique index; insertion retried with a new slug on unique violation (same SAVEPOINT pattern used for channel nicknames).
- **Pros:** No dependency; 2^64 space makes collisions practically impossible and enumeration infeasible; the DB constraint is the final guarantee of "sem conflito". Same length as YouTube ids.
- **Cons:** Not human-readable.

### Option B: Expose the UUID primary key
- **Pros:** Zero extra column.
- **Cons:** 36-char URLs; couples the public URL to the internal key.

### Option C: Sequential id encoded with Sqids/Hashids
- **Pros:** Short, deterministic.
- **Cons:** Reversible encoding of a sequence — enumerable; extra dependency.

### Option D: Slug derived from the title
- **Pros:** Readable URLs.
- **Cons:** Title is edited in Phase 04; collisions need suffixes; leaks content.

**Recommendation:** **Option A (random base64url slug + unique constraint)** — guarantees uniqueness at the database level with no library and keeps URLs short and non-enumerable.

**Decision:** A (random base64url slug + unique constraint)

---

## TD-07: Streaming and Download Delivery

**Scope:** Backend

**Capability:** Transversal — covers: Reprodução via streaming (sem necessidade de download completo); Download do vídeo pelo usuário

**Context:** Playback must start without downloading the whole file, which requires HTTP Range requests (`206 Partial Content`). The architecture states that the frontend "streams from Object Storage". Visibility rules (public/unlisted, draft → published) belong to Phase 04, so in this phase a video is playable once its processing finished (`ready`), through its unique URL.

**Options:**

### Option A: API resolves the slug and redirects (`302`) to a short-lived presigned GET URL; the object storage serves Range requests natively
- Download uses the same redirect with `ResponseContentDisposition: attachment; filename="..."`.
- **Pros:** Bytes flow storage → client (no API bandwidth); S3/MinIO implement Range/`206` and `Content-Range` natively; the API still controls who gets a URL and for how long. Matches the architecture diagram.
- **Cons:** Two hops (API redirect + storage); URL expiry must outlast a viewing session (configurable TTL, default 1 h — players re-request on seek after expiry).

### Option B: API proxies `GetObject` with the client's `Range` header and pipes the body (`206`)
- **Pros:** Single origin; full control of headers.
- **Cons:** Every streamed byte crosses the API — same scalability problem the upload strategy avoids.

### Option C: Adaptive streaming (HLS/DASH) transcoding in the worker
- **Pros:** Adaptive bitrate, best playback experience.
- **Cons:** Transcoding multiplies processing time and storage; not required by the phase ("reprodução via streaming, sem download completo" is met by progressive Range streaming).

**Recommendation:** **Option A (presigned redirect + native Range)** — streaming and download without routing bytes through the API, aligned with the target architecture. HLS stays a possible future evolution.

**Decision:** A (presigned redirect + native Range)
**Libraries:** `@aws-sdk/s3-request-presigner@^3.1192.0`
**Revisions:** 2026-12-16 (plan-resolve, AMB-2) — in Phase 03 the playback routes (`GET /watch/:slug`, `/stream`, `/download`, `/thumbnail`) are `@Public()` and serve only videos in `ready`; any other status or unknown slug returns 404 `VIDEO_NOT_FOUND`. The owner sees every status through the authenticated `GET /videos/:id`. Visibility (público/unlisted) and publication will gate these routes in Fase 04.

---

## TD-08: Video Status Lifecycle and Failure Handling

**Scope:** Backend

**Capability:** Transversal — covers: Pré-cadastro automático do vídeo como rascunho ao iniciar o upload; Processamento automático do vídeo após upload (extração de duração e metadados)

**Context:** The video is pre-registered when the upload starts and must reflect its processing state in the database. Processing can fail transiently (storage unavailable, worker killed) or permanently (file is not a video).

**Options:**

### Option A: Status enum on the video row (`draft → processing → ready | failed`) + BullMQ retries
- `draft` at upload start; `processing` when the API accepts the completion and enqueues; worker sets `ready` (with duration, metadata, thumbnail) or, after the last attempt / an unrecoverable error, `failed` with `failure_reason`. Jobs use `jobId = videoId` (no duplicates), `attempts: 3`, exponential backoff (5 s base). The worker ignores jobs whose video is no longer `processing` (idempotent).
- **Pros:** One source of truth that the API can read; retries absorb transient failures; invalid media fails fast.
- **Cons:** A `draft` whose upload is abandoned is not cleaned automatically in this phase.

### Option B: Separate `video_processing_jobs` table mirroring the queue state
- **Pros:** Full attempt history in SQL.
- **Cons:** Duplicates what BullMQ already stores; two state machines to keep consistent.

**Recommendation:** **Option A** — simplest model that satisfies "rascunho → processando → pronto/erro" and keeps retries in the queue layer. Abandoned drafts can be aborted by the owner (`DELETE` of the upload); automatic cleanup is deferred.

**Decision:** A (status enum + BullMQ retries)
**Libraries:** `bullmq@^6.7.15`

---

## TD-09: Object Storage Layout, Provisioning and Local Image

**Scope:** Backend

**Capability:** Serviço de armazenamento de arquivos (vídeos e thumbnails)

**Context:** Storage is given (S3-compatible; MinIO locally). Open points are how to organize objects, how the bucket is created, and which MinIO image to run. On 2026-12-16 `docker pull minio/minio` (Docker Hub) and `quay.io/minio/minio` were denied: upstream MinIO no longer distributes community images.

**Options:**

### Option A: One private bucket, per-video key prefix, bucket ensured by the application at startup; community-maintained MinIO image pinned by release
- Keys: `videos/{videoId}/original` and `videos/{videoId}/thumbnail.jpg`. `StorageService` runs `HeadBucket` → `CreateBucket` on module init (idempotent). Image `pgsty/minio:RELEASE.2026-08-04T00-00-00Z` (community build of MinIO server, same S3 API).
- **Pros:** Deleting/inspecting everything of a video is a single prefix; no public bucket policy (all access via presigned URLs); works on a fresh volume without manual steps; pinned image keeps builds reproducible.
- **Cons:** Depends on a community image instead of the vendor's.

### Option B: Separate buckets for originals and thumbnails, created by an `mc` init container
- **Pros:** Different lifecycle rules per bucket.
- **Cons:** Extra Compose service only for setup; two buckets to configure everywhere.

**Recommendation:** **Option A** — minimal moving parts, private by default, reproducible. In production the same code points to AWS S3 by changing `S3_ENDPOINT`/credentials.

**Decision:** A (single private bucket, app-ensured, pinned community MinIO image)
**Libraries:** `@aws-sdk/client-s3@^3.1192.0`

---

## Decisions Summary

| ID | Decision | Recommendation | Choice |
|----|----------|---------------|--------|
| TD-01 | Message Queue Technology | BullMQ on Redis | A (BullMQ on Redis) |
| TD-02 | Upload Strategy for Files up to 10GB | S3 multipart with presigned part URLs | A (S3 multipart with presigned part URLs) |
| TD-03 | Upload Completion Signal | API completion endpoint | A (API completion endpoint) |
| TD-04 | Video Worker Runtime and Deployment | Separate service, same codebase | A (separate service, same codebase) |
| TD-05 | Media Probing and Thumbnail Tooling | Direct ffprobe/ffmpeg over presigned URL | A (direct binaries over a presigned URL) |
| TD-06 | Unique Public URL Identifier | Random base64url slug + unique constraint | A (random base64url slug + unique constraint) |
| TD-07 | Streaming and Download Delivery | Presigned redirect + native Range | A (presigned redirect + native Range) |
| TD-08 | Video Status Lifecycle and Failure Handling | Status enum + BullMQ retries | A (status enum + BullMQ retries) |
| TD-09 | Object Storage Layout, Provisioning and Local Image | Single private bucket, app-ensured | A (single private bucket, app-ensured, pinned community MinIO image) |
