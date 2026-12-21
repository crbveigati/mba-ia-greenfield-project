---
kind: phase
name: phase-03-videos
sources_mtime:
  docs/project-plan.md: "2026-12-16T22:02:08-03:00"
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-16T22:57:30-03:00"
  docs/phases/phase-03-videos/context.md: "2026-12-16T22:57:30-03:00"
  docs/phases/phase-03-videos/library-refs.md: "2026-12-16T22:57:08-03:00"
  docs/phases/phase-02-auth/phase-02-auth.md: "2026-12-16T22:03:56-03:00"
---

# Phase 03 — Upload e Processamento de Vídeos

## Objective

Deliver video upload of files up to 10 GiB directly to object storage (the API never receives the bytes), automatic pre-registration of the video as a draft, background processing in a separate FFmpeg worker fed by a BullMQ/Redis queue (duration, metadata and thumbnail), a unique non-enumerable public URL per video, and streaming/download served by the object storage through short-lived presigned URLs.

---

## Step Implementations

### SI-03.1 — Dependencies, Configuration Namespaces, Docker Compose Infrastructure and Test Isolation

**Description:** Install the Phase 03 libraries, add the `storage`, `queue` and `video` config namespaces, extend the Joi schema, add MinIO, Redis and the `video-worker` service to Compose, install FFmpeg in the dev image, and isolate tests from the long-running worker.

**Technical actions:**

- Install `@nestjs/bullmq@^12.0.2`, `bullmq@^6.7.15`, `ioredis@^5.11.1`, `@aws-sdk/client-s3@^3.1192.0`, `@aws-sdk/s3-request-presigner@^3.1192.0` (per `library-refs.md`); keep `package-lock.json` installable by `npm ci` on npm 10 and 11.
- Create `src/config/storage.config.ts` — `registerAs('storage')`: `S3_ENDPOINT` (default `http://minio:9000`), `S3_PUBLIC_ENDPOINT` (default `http://localhost:9000`), `S3_REGION` (`us-east-1`), `S3_ACCESS_KEY`, `S3_SECRET_KEY` (required), `S3_BUCKET` (`streamtube-videos`), `S3_FORCE_PATH_STYLE` (`true`).
- Create `src/config/queue.config.ts` — `registerAs('queue')`: `REDIS_HOST` (`redis`), `REDIS_PORT` (`6379`), `QUEUE_PREFIX` (`streamtube`).
- Create `src/config/video.config.ts` — `registerAs('video')`: `VIDEO_UPLOAD_PART_SIZE_BYTES` (104857600), `VIDEO_UPLOAD_URL_TTL_SECONDS` (43200), `VIDEO_PLAYBACK_URL_TTL_SECONDS` (3600), `VIDEO_PROCESSING_ATTEMPTS` (3), `VIDEO_PROCESSING_BACKOFF_MS` (5000), `FFMPEG_PATH` (`ffmpeg`), `FFPROBE_PATH` (`ffprobe`).
- Update `src/config/env.validation.ts` and `.env.example`.
- `Dockerfile.dev`: `apt install -y procps curl ffmpeg`.
- `compose.yaml`: `minio` (`pgsty/minio:RELEASE.2026-08-04T00-00-00Z`, ports 9000/9001, volume, healthcheck `curl -f http://localhost:9000/minio/health/live`), `redis` (`redis:7-alpine`, `--appendonly yes`, volume, healthcheck `redis-cli ping`), `video-worker` (same build, `command: npm run start:worker`, `restart: unless-stopped`, depends on db/redis/minio healthy); `nestjs-api` depends on `minio` and `redis`.
- `src/test/setup-env.ts` loaded by Jest `setupFiles` (unit/integration and e2e): loads `.env`, then forces `QUEUE_PREFIX=streamtube-test`, `S3_BUCKET=streamtube-videos-test` and `S3_PUBLIC_ENDPOINT=$S3_ENDPOINT` (per TD-02/TD-04 revisions).

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/config/env.validation.integration-spec.ts` | Integration | New variables validated; `S3_ACCESS_KEY`/`S3_SECRET_KEY` required; defaults applied |

**Dependencies:** None

**Acceptance criteria:**

- `docker compose up -d` starts `db`, `mailpit`, `minio`, `redis`, `nestjs-api` and `video-worker`; `docker compose ps` shows MinIO and Redis healthy.
- `ffmpeg -version` and `ffprobe -version` succeed inside `nestjs-api` and `video-worker`.
- Starting without `S3_ACCESS_KEY` fails Joi validation.

---

### SI-03.2 — Storage Module (S3/MinIO)

**Description:** Encapsulate every object-storage operation in `StorageModule` so no other module talks to the S3 SDK (per TD-02, TD-07, TD-09).

**Technical actions:**

- `src/storage/storage.constants.ts` — tokens `S3_CLIENT` (in-network) and `S3_PRESIGN_CLIENT` (public endpoint).
- `src/storage/storage.module.ts` — providers for both clients built from `storageConfig`; exports `StorageService`.
- `src/storage/storage.service.ts` — `onModuleInit` ensures the bucket (`HeadBucket` → `CreateBucket`); `createMultipartUpload(key, contentType)`, `presignUploadParts(key, uploadId, partCount, ttl)`, `completeMultipartUpload(key, uploadId, parts)`, `abortMultipartUpload(key, uploadId)`, `headObject(key)` (size or `null`), `putObject(key, body, contentType)`, `deleteObject(key)`, `presignGetObject(key, { ttl, audience: 'public' | 'internal', downloadFileName? })`.

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/storage/storage.service.integration-spec.ts` | Integration (real MinIO) | Bucket ensured idempotently; full multipart cycle through presigned part URLs; abort; head/put/delete; presigned GET honours `Range` (206) and `Content-Disposition` |
| `src/storage/storage.module.spec.ts` | Unit | Module compiles with config |

**Dependencies:** SI-03.1

**Acceptance criteria:**

- A file uploaded in parts through presigned URLs is assembled by `completeMultipartUpload` and `headObject` returns its exact size.
- A presigned GET with `Range: bytes=0-99` returns 206 with 100 bytes.

---

### SI-03.3 — Video Entity, Migration and Channel Lookup

**Description:** Persist videos linked to the owner channel (per TD-06, TD-08) and expose the caller's channel lookup in `ChannelsService` (DG-1).

**Technical actions:**

- `src/videos/video-status.enum.ts` — `draft | processing | ready | failed`.
- `src/videos/entities/video.entity.ts` — `@Entity('videos')` per Data Model; `@ManyToOne(() => Channel, { onDelete: 'CASCADE' })` and inverse `@OneToMany` on `Channel.videos`; `file_size` bigint with a number transformer.
- Generate `src/database/migrations/<timestamp>-CreateVideos.ts` with `npm run migration:generate`.
- `ChannelsService.findByUserId(userId): Promise<Channel | null>`.
- Test helpers: add `Video` to explicit entity arrays; `cleanAllTables` deletes `videos` first; migrations spec covers three migrations and the `videos_status_enum` type.

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/entities/video.entity.integration-spec.ts` | Integration | Defaults (`status = draft`), unique `slug`, FK cascade from channel, bigint round-trip above 2^32, jsonb metadata |
| `src/channels/channels.service.integration-spec.ts` | Integration | `findByUserId` returns the user's channel or `null` |
| `src/database/migrations.integration-spec.ts` | Integration | Applies and reverts `CreateVideos` |

**Dependencies:** SI-03.1

**Acceptance criteria:**

- `npm run migration:run` creates `videos` with FK to `channels` and unique `slug`; `migration:revert` drops it.

---

### SI-03.4 — Upload Initiation: Draft Pre-registration and Presigned Multipart

**Description:** `POST /videos` pre-registers a draft video owned by the caller's channel, generates the unique slug and returns presigned part URLs (per TD-02, TD-06, TD-08).

**Technical actions:**

- `src/videos/videos.constants.ts` — `VIDEO_MAX_FILE_SIZE_BYTES = 10 * 1024 ** 3`, `ALLOWED_VIDEO_CONTENT_TYPES`, queue/job names, slug length, storage key builders.
- `src/videos/slug.util.ts` — `generateVideoSlug()` (`randomBytes(8).toString('base64url')`).
- Domain exceptions in `src/common/exceptions/domain.exception.ts`: `ChannelNotFoundException`, `VideoNotFoundException`, `VideoUploadNotInProgressException`, `VideoUploadInvalidException`.
- `src/videos/dto/create-video.dto.ts` (`fileName`, `fileSize`, `contentType`), response DTOs in `src/videos/dto/video-response.dto.ts` and `initiate-upload-response.dto.ts`.
- `VideosService.initiateUpload(userId, dto)` — resolves channel, inserts the draft inside a transaction with SAVEPOINT retry on slug collision, creates the multipart upload, stores `upload_id`, returns part URLs. Title defaults to the file name without extension (max 100 chars).
- `VideosController` (`@Controller('videos')`, Bearer) with `POST /videos`; `VideosModule` registered in `AppModule`; `BullModule.forRootAsync` in `AppModule`.

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/slug.util.spec.ts` | Unit | 11-char base64url, distinct values |
| `src/videos/videos.service.spec.ts` | Unit | Part count math, title derivation, missing channel → exception, slug collision retry |
| `src/videos/videos.service.integration-spec.ts` | Integration (DB + MinIO + Redis) | Draft row persisted with storage key and upload id; URLs accept parts |
| `test/videos.e2e-spec.ts` | E2E | 201 contract; 400 for size > 10 GiB / non-video type / unknown fields; 401 without token |

**Dependencies:** SI-03.2, SI-03.3

**Acceptance criteria:**

- `POST /videos` with `fileSize = 10737418240` returns 201 with 103 part URLs; `10737418241` returns 400 `VALIDATION_ERROR`.
- The created row has `status = draft` and an 11-char unique `slug`.

---

### SI-03.5 — Upload Completion, Abort and Owner Read

**Description:** Complete the multipart upload, verify the stored size, move to `processing` and enqueue the job (per TD-03, TD-08); allow aborting a draft and reading one's own video.

**Technical actions:**

- `VideosService.completeUpload(userId, videoId, dto)` — owner check (404 for others), status must be `draft` (409), completes the multipart upload (skipped if the object already exists), `HeadObject` size must equal `file_size` (else deletes the object, marks `failed`, 422), then in one transaction sets `processing` and enqueues `process-video` with `jobId = videoId`.
- `VideosService.abortUpload(userId, videoId)` — draft only; aborts the multipart upload and deletes the row.
- `VideosService.findOwned(userId, videoId)`; persistence helpers used by the worker: `findById`, `markReady`, `markFailed`.
- Endpoints `POST /videos/:id/upload/complete`, `DELETE /videos/:id/upload`, `GET /videos/:id` (`ParseUUIDPipe`).

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/videos/videos.service.spec.ts` | Unit | Status guard, size mismatch → failed + exception, owner check |
| `src/videos/videos.service.integration-spec.ts` | Integration | Real multipart completion, job present in the (test-prefixed) queue with `jobId = videoId`, abort removes row and upload |
| `test/videos.e2e-spec.ts` | E2E | 200/404/409/422 contracts, 204 abort, owner-only `GET /videos/:id` |

**Dependencies:** SI-03.4

**Acceptance criteria:**

- After completion the row is `processing` and exactly one waiting job exists for it; a second completion returns 409.

---

### SI-03.6 — Video Worker: Probe, Thumbnail and Status Update

**Description:** Separate worker process consuming `video-processing` (per TD-04, TD-05, TD-08).

**Technical actions:**

- `src/video-processing/ffmpeg.service.ts` — spawns `ffprobe`/`ffmpeg` (no shell), parses JSON, returns duration/metadata; extracts a JPEG frame to a Buffer; maps "Invalid data"/no video stream to `InvalidMediaError`.
- `src/video-processing/media-metadata.util.ts` — pure parser of ffprobe output and thumbnail timestamp (10% of duration).
- `src/video-processing/video-processing.service.ts` — idempotent `process(videoId)`: skip unless `processing`; presigned internal GET; probe; thumbnail → `videos/{id}/thumbnail.jpg`; `markReady`.
- `src/video-processing/video.processor.ts` — `@Processor(VIDEO_PROCESSING_QUEUE)` `WorkerHost`; converts `InvalidMediaError` into `UnrecoverableError`; `@OnWorkerEvent('failed')` marks `failed` on the final attempt (catch-and-log allowed in background contexts).
- `src/worker.module.ts` + `src/worker.ts` (`NestFactory.createApplicationContext`, shutdown hooks); script `start:worker`.

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `src/video-processing/media-metadata.util.spec.ts` | Unit | Parsing of streams/format, thumbnail timestamp |
| `src/video-processing/video-processing.service.spec.ts` | Unit | Skip when not processing, invalid media path |
| `src/video-processing/ffmpeg.service.integration-spec.ts` | Integration (real ffmpeg) | Probe and frame extraction of a generated clip over a presigned URL; invalid file → `InvalidMediaError` |
| `src/video-processing/video.processor.integration-spec.ts` | Integration (Redis + MinIO + DB + ffmpeg) | Job enqueued → video `ready` with duration, metadata and thumbnail object; invalid file → `failed` with reason |

**Dependencies:** SI-03.5

**Acceptance criteria:**

- A generated 3 s 320x240 clip ends `ready` with `duration_seconds ≈ 3`, width/height in metadata and a JPEG thumbnail in storage.
- A non-video file ends `failed` without retries.

---

### SI-03.7 — Public Playback: Unique URL, Streaming, Download and Thumbnail

**Description:** Public routes under `/watch/:slug` (per TD-06, TD-07 and the AMB-2 revision).

**Technical actions:**

- `VideosService.getPlayback(slug, kind)` — only `ready`; presigned public GET (`inline` stream, `attachment` download with the original file name, thumbnail).
- `src/videos/watch.controller.ts` — `@Controller('watch')`, `@Public()`, `@SkipThrottle()` (players re-request on seek): `GET /watch/:slug` (public metadata), `GET /watch/:slug/stream`, `/download`, `/thumbnail` → 302.

**Tests:**

| File | Layer | Verifies |
|------|-------|----------|
| `test/videos.e2e-spec.ts` | E2E | Full flow: initiate → upload parts → complete → worker → `ready`; `GET /watch/:slug` 200; stream redirect + `Range` → 206; download `Content-Disposition: attachment`; thumbnail `image/jpeg`; 404 for draft/unknown slug |

**Dependencies:** SI-03.6

**Acceptance criteria:**

- Following `/watch/:slug/stream` with `Range: bytes=0-1023` yields 206 and 1024 bytes without authentication.

---

### SI-03.8 — OpenAPI Export and AI Documentation

**Description:** Keep the contract and the AI foundation coherent with the code.

**Technical actions:**

- Regenerate `nestjs-project/openapi.json` (`npm run openapi:export`).
- Update root `CLAUDE.md` (architecture: queue decided) and `nestjs-project/CLAUDE.md` (videos section: endpoints, storage, queue, worker, env vars, test isolation); `AGENTS.md` stays a pointer.

**Tests:** no new tests (full suite + tsc + lint as Definition of Done)

**Dependencies:** SI-03.7

**Acceptance criteria:**

- Every file, endpoint and variable cited in the CLAUDE.md files exists in the code.

---

## Technical Specifications

### Data Model

#### Video (`videos`)

| Column | Type | Constraints | Notes |
|--------|------|-------------|-------|
| id | uuid | PK, default `uuid_generate_v4()` | |
| channel_id | uuid | NOT NULL, FK → channels.id ON DELETE CASCADE, indexed | owner (TD-08) |
| title | varchar(100) | NOT NULL | file name without extension; editable in Fase 04 |
| slug | varchar(11) | NOT NULL, UNIQUE | public id (TD-06) |
| status | enum `videos_status_enum` (draft, processing, ready, failed) | NOT NULL, default `draft` | TD-08 |
| original_file_name | varchar(255) | NOT NULL | download file name |
| content_type | varchar(100) | NOT NULL | |
| file_size | bigint | NOT NULL | bytes, ≤ 10,737,418,240 |
| storage_key | varchar(255) | NOT NULL | `videos/{id}/original` (TD-09) |
| upload_id | varchar(255) | NULL | S3 multipart id while `draft` |
| thumbnail_key | varchar(255) | NULL | `videos/{id}/thumbnail.jpg` |
| duration_seconds | double precision | NULL | |
| metadata | jsonb | NULL | `{ width, height, videoCodec, audioCodec, formatName, bitRate }` |
| failure_reason | text | NULL | |
| processed_at | timestamptz | NULL | |
| created_at / updated_at | timestamp | NOT NULL | |

Relation: `Channel 1 — N Video` (`Channel.videos` / `Video.channel`).

### API Contracts

#### POST /videos (SI-03.4)

Request: `{ "fileName": "aula.mp4", "fileSize": 104857600, "contentType": "video/mp4" }` — `fileName` 1–255 chars; `fileSize` integer 1–10737418240; `contentType` ∈ `video/mp4, video/webm, video/quicktime, video/x-matroska, video/x-msvideo, video/mpeg`.

Response 201:
```json
{ "video": { "id": "uuid", "slug": "Ab3_xY9-Qz1", "title": "aula", "status": "draft", "originalFileName": "aula.mp4", "contentType": "video/mp4", "fileSize": 104857600, "durationSeconds": null, "metadata": null, "failureReason": null, "watchUrl": "/watch/Ab3_xY9-Qz1", "createdAt": "…", "updatedAt": "…" },
  "upload": { "uploadId": "…", "partSize": 104857600, "partCount": 1, "expiresAt": "…", "parts": [{ "partNumber": 1, "url": "http://localhost:9000/…" }] } }
```
Errors: 400 `VALIDATION_ERROR`, 401, 404 `CHANNEL_NOT_FOUND`.

Client contract: PUT each part body to its URL, keep the `ETag` response header, then call completion.

#### POST /videos/:id/upload/complete (SI-03.5)

Request: `{ "parts": [{ "partNumber": 1, "etag": "\"9b2c…\"" }] }` (1–10,000 items). Response 200: video (`status: "processing"`). Errors: 400, 401, 404 `VIDEO_NOT_FOUND`, 409 `VIDEO_UPLOAD_NOT_IN_PROGRESS`, 422 `VIDEO_UPLOAD_INVALID`.

#### DELETE /videos/:id/upload (SI-03.5)

Response 204. Errors: 401, 404 `VIDEO_NOT_FOUND`, 409 `VIDEO_UPLOAD_NOT_IN_PROGRESS`.

#### GET /videos/:id (SI-03.5)

Response 200: video (any status, owner only). Errors: 400 (not a UUID), 401, 404 `VIDEO_NOT_FOUND`.

#### GET /watch/:slug (SI-03.7)

Response 200: `{ "slug", "title", "durationSeconds", "metadata", "streamUrl": "/watch/{slug}/stream", "downloadUrl": "/watch/{slug}/download", "thumbnailUrl": "/watch/{slug}/thumbnail", "createdAt" }`. Errors: 404 `VIDEO_NOT_FOUND` (unknown slug or not `ready`).

#### GET /watch/:slug/stream · /download · /thumbnail (SI-03.7)

Response 302 with `Location` = presigned GET (TTL `VIDEO_PLAYBACK_URL_TTL_SECONDS`); storage answers `Range` with 206. Download adds `Content-Disposition: attachment; filename="<original>"`. Errors: 404 `VIDEO_NOT_FOUND`.

### Authorization Matrix

| Endpoint | Public | Authenticated | Notes |
|----------|--------|---------------|-------|
| POST /videos | | ✓ | video created in the caller's channel |
| POST /videos/:id/upload/complete | | ✓ | owner only (others get 404) |
| DELETE /videos/:id/upload | | ✓ | owner only |
| GET /videos/:id | | ✓ | owner only |
| GET /watch/:slug | ✓ | | `ready` only; `@SkipThrottle` |
| GET /watch/:slug/stream | ✓ | | `ready` only |
| GET /watch/:slug/download | ✓ | | `ready` only |
| GET /watch/:slug/thumbnail | ✓ | | `ready` only |

### Error Catalog

Format inherited from phase-02-auth/TD-07: `{ statusCode, error, message }`.

| Code | HTTP | Message | Trigger |
|------|------|---------|---------|
| CHANNEL_NOT_FOUND | 404 | Channel not found for the current user | POST /videos when the user has no channel |
| VIDEO_NOT_FOUND | 404 | Video not found | Unknown id, video of another channel, unknown slug or slug not `ready` |
| VIDEO_UPLOAD_NOT_IN_PROGRESS | 409 | Video upload is not in progress | Completion/abort when status ≠ `draft` |
| VIDEO_UPLOAD_INVALID | 422 | Uploaded file does not match the declared upload | Storage rejects the part list, or stored size ≠ declared size |
| VALIDATION_ERROR | 400 | field messages | DTO validation |

### Events/Messages

#### process-video (queue `video-processing`)

**Payload:**

```json
{ "videoId": "uuid" }
```

**Producer:** `VideosService.completeUpload` (per `phase-03-videos/TD-01`, `TD-03`)
**Consumer:** `VideoProcessor` in the `video-worker` service (per `phase-03-videos/TD-04`)
**Trigger:** upload completed and verified; video moved to `processing`.
**Options:** `jobId = videoId` (de-duplication), `attempts = VIDEO_PROCESSING_ATTEMPTS` (3), `backoff: exponential, VIDEO_PROCESSING_BACKOFF_MS` (5000), `removeOnComplete: true`, `removeOnFail: 100`; Redis keys prefixed by `QUEUE_PREFIX`.
**Effects:** success → `ready` + `duration_seconds`, `metadata`, `thumbnail_key`, `processed_at`; final failure (last attempt or `UnrecoverableError` for invalid media) → `failed` + `failure_reason`.
**Delivery semantics:** at-least-once (per `phase-03-videos/TD-08`); the consumer is idempotent (ignores videos not in `processing`).

## Dependency Map

```
SI-03.1 (no deps)
├── SI-03.2
└── SI-03.3

SI-03.2 + SI-03.3
└── SI-03.4
    └── SI-03.5
        └── SI-03.6
            └── SI-03.7
                └── SI-03.8
```

Linearized implementation order: SI-03.1 → SI-03.2, SI-03.3 (parallel) → SI-03.4 → SI-03.5 → SI-03.6 → SI-03.7 → SI-03.8

## Deliverables

- [x] MinIO, Redis and `video-worker` services in `nestjs-project/compose.yaml`, FFmpeg in the dev image
- [x] `StorageModule` with presigned multipart upload, presigned GET and bucket provisioning
- [x] `videos` table (migration `CreateVideos`) linked to `channels`
- [x] `POST /videos` pre-registers a draft and returns presigned part URLs (up to 10 GiB, API never receives the file)
- [x] Upload completion with size verification, enqueue of `process-video`, abort and owner read
- [x] Worker extracts duration/metadata with ffprobe and a JPEG thumbnail with ffmpeg; status `draft → processing → ready | failed`
- [x] Unique 11-char slug per video and public `/watch/:slug` routes for metadata, streaming (Range/206), download and thumbnail
- [x] `openapi.json` regenerated; `CLAUDE.md` files updated with the videos section
- [x] All tests pass (`docker compose exec nestjs-api npm test -- --runInBand`)
- [x] E2E tests pass (`docker compose exec nestjs-api npm run test:e2e`)
- [x] `docker compose exec nestjs-api npx tsc --noEmit` exits 0
- [x] `docker compose exec nestjs-api npm run lint` passes
