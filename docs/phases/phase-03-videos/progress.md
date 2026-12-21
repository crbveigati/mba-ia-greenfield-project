# phase-03-videos — Progress

**Status:** completed
**SIs:** 8/8 completed

> **Tool & process note:** Executed by **Grok Bot** following the ported AI foundation in `AGENTS.md` (manual execution of the `research → plan-context → plan-validate ⇄ plan-resolve → plan-build → implement` workflow). Context7 MCP was not available in this environment; official documentation URLs and installed package versions are recorded in `library-refs.md`. Technical decisions TD-01…TD-09 were made autonomously on the owner's behalf as recorded in `docs/decisions/technical-decisions-phase-03-videos.md`.

### Pre-phase baseline fixes (merged into `dev` before `feature/phase-03-videos`)
- **PR #1 (`bugfix/npm-ci-lockfile`):** Regenerated `package-lock.json` with `npm@10` so `npm ci` succeeds on both npm 10 and npm 11 (npm 11 omits optional-peer entries such as `nunjucks → chokidar@3`).
- **PR #2 (`bugfix/nestjs-lint-baseline`):** Fixed 150 pre-existing ESLint errors across baseline source/test files so `npm run lint` passes cleanly.
- **PR #3 (`bugfix/nestjs-test-suite-isolation`):** Made `migrations.integration-spec.ts` drop orphan enum types on already-migrated DBs and enabled `forceExit: true` in Jest (native `css-inline` handle).
- **PR #4 (`docs/ai-foundation-agents-md`):** Added root `AGENTS.md` porting the Claude Code AI foundation.

### SI-03.1 — Dependencies, Configuration Namespaces, Docker Compose Infrastructure and Test Isolation
- **Status:** completed
- **Commit:** `342d579`
- **Tests:** 10/10 passing (`src/config/env.validation.integration-spec.ts` + existing config spec)
- **Observations:** Added `storage.config.ts`, `queue.config.ts`, `video.config.ts`, extended Joi schema in `env.validation.ts` and `.env.example`, installed `ffmpeg`/`ffprobe` in `Dockerfile.dev`, and added `minio` (`pgsty/minio:RELEASE.2026-08-04T00-00-00Z` — upstream `minio/minio` images are no longer pullable), `redis:7-alpine`, and `video-worker` to `compose.yaml`. Created `src/test/setup-env.ts` forcing `QUEUE_PREFIX=streamtube-test`, `S3_BUCKET=streamtube-videos-test`, and `S3_PUBLIC_ENDPOINT=$S3_ENDPOINT` so tests never collide with the long-running `video-worker`. Pinned `ioredis@^5.11.1` (v6 conflicts with TypeORM's optional peer `^5.0.4`).

### SI-03.2 — Storage Module (S3/MinIO)
- **Status:** completed
- **Commit:** `91e8cb0`
- **Tests:** 10/10 passing (`storage.service.spec.ts`: 2 unit, `storage.service.integration-spec.ts`: 8 integration against real MinIO)
- **Observations:** Implemented `StorageModule`/`StorageService` with two S3 clients (`S3_CLIENT` internal, `S3_PRESIGN_CLIENT` public), idempotent bucket provisioning on `onModuleInit`, multipart upload lifecycle, presigned GET with `Range` (206) and RFC 6266 `Content-Disposition: attachment`.

### SI-03.3 — Video Entity, Migration and Channel Lookup
- **Status:** completed
- **Commit:** `22b8020`
- **Tests:** 166/166 unit+integration passing; 52/52 e2e passing (`video.entity.integration-spec.ts`: 5, `channels.service.integration-spec.ts` +2 for `findByUserId`, `migrations.integration-spec.ts` covering all 3 migrations including `1797472982088-CreateVideos.ts`)
- **Observations:** Generated `1797472982088-CreateVideos.ts` via `npm run migration:generate`. Added `Video` to explicit test entity lists and deleted `videos` first in `cleanAllTables`. Added `maxWorkers: 1` to both Jest configs because integration/e2e suites share a single Postgres database and parallel workers caused FK violations. Fixed `test/jest-e2e.json` `setupFiles` path to `<rootDir>/../src/test/setup-env.ts`.

### SI-03.4 & SI-03.5 — Upload Initiation, Completion, Abort and Owner Read
- **Status:** completed
- **Commit:** `834aab4`
- **Tests:** 194/194 unit+integration passing (`slug.util.spec.ts`: 2 unit, `videos.service.spec.ts`: 20 unit, `videos.service.integration-spec.ts`: 6 integration against real DB + MinIO + Redis)
- **Observations:** Implemented `POST /videos` (draft pre-registration with SAVEPOINT slug retry + presigned multipart URLs up to 10 GiB), `POST /videos/:id/upload/complete` (multipart completion, `HeadObject` size verification, transactional `processing` update + BullMQ enqueue with `jobId = videoId`), `DELETE /videos/:id/upload`, and `GET /videos/:id`. Downgraded `@nestjs/bullmq` from `^12.0.2` to `^11.0.5` (and regenerated `package-lock.json` with `npm@10`) because v12 ships ESM-only and breaks Jest (CommonJS).

### SI-03.6 — Video Worker: Probe, Thumbnail and Status Update
- **Status:** completed
- **Commit:** `67a93a6`
- **Tests:** 17/17 passing (`media-metadata.util.spec.ts`: 7 unit, `video-processing.service.spec.ts`: 6 unit, `ffmpeg.service.integration-spec.ts`: 2 integration with real ffmpeg + MinIO, `video.processor.integration-spec.ts`: 2 integration with real Redis + MinIO + DB + ffmpeg)
- **Observations:** Implemented `FfmpegService` (spawns `ffprobe`/`ffmpeg` without a shell over presigned internal URLs), `VideoProcessingService` (idempotent, skips non-`processing`), `VideoProcessor` (`InvalidMediaError → UnrecoverableError` so invalid media fails immediately without retries), and standalone worker entrypoint `src/worker.ts` + `src/worker.module.ts`. Verified `video-worker` container starts and listens on `video-processing`.

### SI-03.7 — Public Playback: Unique URL, Streaming, Download and Thumbnail
- **Status:** completed
- **Commit:** `e5d3aed`
- **Tests:** 211/211 unit+integration passing (33 suites, run twice consecutively); 65/65 e2e passing (4 suites, including 13 new tests in `test/videos.e2e-spec.ts` covering 10 GiB draft, validation, auth, owner isolation, upload → worker → ready, `Range` 206 streaming, attachment download, JPEG thumbnail, invalid media → failed, and `@SkipThrottle()`)
- **Observations:** Implemented `WatchController` (`GET /watch/:slug`, `/stream`, `/download`, `/thumbnail` returning 302 to presigned public URLs for `ready` videos only). Sanitized presigned URLs out of `FfmpegService` error messages so `failure_reason` never leaks S3 signatures. Changed `migrations.integration-spec.ts` table/type drops from `Promise.all` to sequential loops to eliminate Postgres deadlocks on FK-linked tables. Verified full live smoke flow against the running Compose stack (`nestjs-api` + `minio` + `redis` + `video-worker` + `db`): upload to `localhost:9000`, worker marked video `ready` in ~5s, `Range: bytes=0-1023` returned `206` with 1024 bytes, thumbnail returned `200 image/jpeg`.

### SI-03.8 — OpenAPI Export and AI Documentation
- **Status:** completed
- **Tests:** Definition of Done verified on the final code state (SI-03.8 only updates `openapi.json` and documentation):
  - `npm test`: 33/33 suites, 211/211 tests passing
  - `npm run test:e2e`: 4/4 suites, 65/65 tests passing
  - `npx tsc --noEmit`: exit code 0
  - `npm run lint`: exit code 0 (0 errors, 40 pre-existing `no-unsafe-argument` warnings)
- **Observations:** Regenerated `nestjs-project/openapi.json` with all 8 new `/videos` and `/watch` routes. Updated root `CLAUDE.md`, `nestjs-project/CLAUDE.md`, `docs/diagrams/software-arch.mermaid`, `docs/phases/phase-03-videos/library-refs.md`, `phase-03-videos.md`, and `progress.md`. Every file, endpoint, and environment variable cited in the documentation was cross-checked against the codebase.
