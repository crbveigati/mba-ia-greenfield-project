# CLAUDE.md

## Environment Startup Verification

**Default behavior:** starting the environment means starting **only infrastructure services** (database, mail, etc.) — **never** start the NestJS application server unless the user explicitly asks to run/serve the project (e.g., "rode o projeto", "suba o servidor", "run the app").

After starting infrastructure, always confirm the containers are up before proceeding:

```bash
docker compose ps   # all services must show status "running"
```

Then verify each infrastructure service is actually ready to accept connections — not just running:

- **PostgreSQL:** `docker compose exec db pg_isready -U streamtube` — expect `accepting connections`
- **MinIO:** `docker compose ps minio` — expect `healthy` (healthcheck `/minio/health/live`)
- **Redis:** `docker compose exec redis redis-cli ping` — expect `PONG`

The `video-worker` service is part of the infrastructure (it consumes the video-processing queue) and starts with `docker compose up -d`.

Only start the NestJS dev server (`npm run start:dev`) when the user **explicitly** asks to run the application — never as part of "start the environment".

## Development Environment

This project runs inside Docker. Always use the container for development:

```bash
# Start containers
docker compose up -d

# Install dependencies (first time only)
docker compose exec nestjs-api npm install

# Run the dev server (watch mode)
docker compose exec nestjs-api npm run start:dev
```

Services:
- `nestjs-api` — NestJS API, port `3000` (the container idles; start the server explicitly)
- `video-worker` — same image/codebase, runs `npm run start:worker` (`src/worker.ts`), consumes the BullMQ queue `video-processing`
- `db` — PostgreSQL 17, port `5432`, database `streamtube`, user/password `streamtube`
- `mailpit` — SMTP `1025`, UI `8025`
- `minio` — S3-compatible storage (`pgsty/minio` community build), API `9000`, console `9001`, user/password `streamtube`/`streamtube-secret`
- `redis` — Redis 7 (AOF on), port `6379`, BullMQ backend

FFmpeg/ffprobe are installed in the dev image (`Dockerfile.dev`) used by both `nestjs-api` and `video-worker`.

All verification and teardown commands run on the **host machine**:

```bash
# Verify NestJS is running (expect 200 + "Hello World!")
curl http://localhost:3000

# Verify PostgreSQL is ready (runs inside the db container)
docker compose exec db pg_isready -U streamtube

# Check container logs
docker compose logs nestjs-api
docker compose logs db

# Tear down the entire environment
docker compose down
```

## Commands

**Strict rule:** every `npm`, `npx`, `node`, `tsc`, and test command runs **inside the container**, never on the host. Running on the host causes env-var divergence (`DB_HOST` resolves to `localhost` instead of the Compose service), uses a different Node version, and produces results that do not reflect what runs in CI/prod.

### Container-only commands (always prefix with `docker compose exec nestjs-api`)

```bash
npm run start:dev                        # Dev server with hot-reload
npm run build                            # Compile to dist/
npm run start:prod                       # Run compiled build

npm test                                 # Unit tests
npm run test:watch                       # Unit tests in watch mode
npm run test:cov                         # Coverage report
npm run test:e2e                         # End-to-end tests (always with --runInBand)

npx tsc --noEmit                         # Type-check (required before declaring a task done)
npm run lint                             # ESLint with auto-fix
npm run format                           # Prettier formatting
```

### Host-only commands (Docker / connectivity probes)

```bash
docker compose ps
docker compose logs nestjs-api
docker compose exec db pg_isready -U streamtube
curl http://localhost:3000
```

### Test execution

Integration and e2e suites share a single test database. They **must** run serially — both Jest configs set `maxWorkers: 1` (and `forceExit: true`), so the plain commands are already serial:

```bash
docker compose exec nestjs-api npm test
docker compose exec nestjs-api npm run test:e2e
```

Parallel execution causes FK violations, deadlocks, and cross-suite contamination because suites truncate or seed shared tables concurrently.

During active development, run only the tests related to the file being changed (`npm test -- path/to/file.spec.ts`). Before declaring a task done, run the full suite — see the global `CLAUDE.md` → "Definition of Done (Technical)".

## Long-running Processes

Commands that never exit (dev server, watch modes) must be run in background in the Bash tool — otherwise the agent blocks indefinitely waiting for the process to return.

This applies to: `start:dev`, `start:prod`, `test:watch`, and any other persistent process.

## Test Type Selection

Choose the suffix by what the test really does, not by where the code under test lives. The suffix is a contract that drives Jest config (`testRegex`, parallelism), CI steps, and reader expectations.

| Suffix                  | Purpose                                                              | DB / external I/O | Location                     |
|-------------------------|----------------------------------------------------------------------|-------------------|------------------------------|
| `*.spec.ts`             | **Unit** — pure logic, all collaborators mocked                      | Forbidden         | Next to the source file      |
| `*.integration-spec.ts` | **Integration** — exercises real DB, real repositories, real modules | Required          | Next to the source file      |
| `*.e2e-spec.ts`         | **End-to-end** — full HTTP cycle via `supertest`                     | Required          | `nestjs-project/test/`       |

A test that constructs a `TypeOrmModule.forRoot`, opens a connection, or hits the `db` service **must** be `*.integration-spec.ts`, never `*.spec.ts`. A test that boots the full Nest application and makes HTTP calls **must** be `*.e2e-spec.ts`.

Conventions for **how to write** each kind of test (mocking patterns, AAA structure, override strategies for global guards, etc.) live in `.claude/rules/nestjs-testing.md` and load when you edit a test file.

## Jest Configuration

These settings are required in `package.json` (jest config) and `test/jest-e2e.json` for the project's tests to work correctly:

- `setupFiles` → `src/test/setup-env.ts` (unit/integration: `<rootDir>/test/setup-env.ts`; e2e: `<rootDir>/../src/test/setup-env.ts`) — loads `.env` (`dotenv/config`) and then isolates tests from the long-running `video-worker`: `QUEUE_PREFIX=streamtube-test`, `S3_BUCKET=streamtube-videos-test` and `S3_PUBLIC_ENDPOINT=$S3_ENDPOINT` (presigned URLs reachable from inside the container). Without it, `DB_HOST`, `JWT_SECRET`, etc. fall back to undefined and the Compose worker would consume test jobs.
- `maxWorkers: 1` and `forceExit: true` — shared database (see above); `forceExit` because a native handle (css-inline) keeps Jest alive.
- `testRegex: '.*\\.(spec|integration-spec)\\.ts$'` — covers both unit (`*.spec.ts`) and integration (`*.integration-spec.ts`) suffixes.

Do not add new test-file suffixes; if a new test type is needed, update the regex deliberately.

## Dependency Lockfile

`package-lock.json` must stay installable by `npm ci` on npm 10 **and** 11. npm 11 omits optional-peer entries (e.g. nunjucks → chokidar@3) that npm 10 requires, so after any `npm install` regenerate the lock with npm 10:

```bash
docker compose exec nestjs-api npx -y npm@10 install --package-lock-only --ignore-scripts
```

`@nestjs/bullmq` is pinned to `^11.0.5`: v12 ships ESM-only and Jest (CommonJS) cannot load it. `ioredis` stays on `^5` (TypeORM's optional peer range).

## Environment File Conventions

`.env` is parsed by both Docker Compose and `dotenv` — values containing shell-special characters (`<`, `>`, `|`, `&`, spaces) **must be quoted** or rewritten:

```dotenv
# Wrong — the unquoted angle brackets are shell redirection syntax and break parsing
MAIL_FROM=StreamTube <noreply@streamtube.local>

# Right — quote the value
MAIL_FROM="StreamTube <noreply@streamtube.local>"
```

Whenever possible, prefer storing only the bare address in `.env` and composing display names in code (e.g., in `mail.config.ts`) so the file stays shell-safe.

## Build Assets

`tsc` (and therefore `nest build`) only emits compiled `.ts` files to `dist/`. Any non-TypeScript runtime asset — Handlebars templates (`.hbs`), JSON fixtures, static config files, etc. — must be declared in `nest-cli.json` under `compilerOptions.assets` (with `watchAssets: true` for dev). Without that, the file exists in `src/` but is missing in `dist/` and runtime fails only after build.

## Architecture

NestJS with standard module structure. Source lives in `src/`, compiled output in `dist/`.

- Each domain feature gets its own module (e.g., `UsersModule`, `VideosModule`) registered in `AppModule`
- Controllers handle HTTP routing; Services hold business logic; both are scoped to their module

## Videos (Phase 03)

Decisions: `docs/decisions/technical-decisions-phase-03-videos.md` (TD-01…TD-09). Plan/specs: `docs/phases/phase-03-videos/phase-03-videos.md`.

**Modules and files**
- `src/storage/` — `StorageModule`/`StorageService`: the only code that talks to the S3 SDK. Two clients: `S3_CLIENT` (in-network `S3_ENDPOINT`) and `S3_PRESIGN_CLIENT` (signs URLs for `S3_PUBLIC_ENDPOINT`). Ensures the bucket on module init. Keys: `videos/{id}/original`, `videos/{id}/thumbnail.jpg`.
- `src/videos/` — `Video` entity (table `videos`, FK `channel_id` → `channels` ON DELETE CASCADE, unique 11-char `slug`), `VideosService`, `VideosController` (`/videos`, Bearer, owner-only) and `WatchController` (`/watch`, `@Public()` + `@SkipThrottle()`). Constants in `videos.constants.ts` (`VIDEO_MAX_FILE_SIZE_BYTES` = 10 GiB, content types, queue/job names, storage keys).
- `src/video-processing/` — `VideoProcessingModule`: `VideoProcessor` (BullMQ `WorkerHost`), `VideoProcessingService` (idempotent: only acts on `processing`), `FfmpegService` (spawns `ffprobe`/`ffmpeg` without a shell, reading a presigned internal URL).
- `src/worker.module.ts` + `src/worker.ts` — worker process (`NestFactory.createApplicationContext`), script `start:worker`. Shared root options: `src/config/bullmq.factory.ts`, `src/config/typeorm.factory.ts`.
- Migration `src/database/migrations/1797472982088-CreateVideos.ts`.

**Endpoints**

| Method/path | Auth | Result |
|---|---|---|
| `POST /videos` | Bearer | 201 draft + presigned multipart part URLs (`fileName`, `fileSize` ≤ 10 GiB, `contentType` video/*) |
| `POST /videos/:id/upload/complete` | Bearer, owner | 200 `processing` + job enqueued; 409 not draft; 422 parts/size invalid |
| `DELETE /videos/:id/upload` | Bearer, owner | 204 aborts the draft |
| `GET /videos/:id` | Bearer, owner | 200 video in any status |
| `GET /watch/:slug` | public | 200 metadata (only `ready`) |
| `GET /watch/:slug/stream` · `/download` · `/thumbnail` | public | 302 to a presigned GET; storage answers `Range` with 206; download is `attachment` |

**Upload flow (bytes never pass through the API):** `POST /videos` → client PUTs each part to its URL and keeps the `ETag` → `POST /videos/:id/upload/complete` → worker probes (duration/metadata), writes the thumbnail and sets `ready`.

**Status cycle** (`videos.status`): `draft` → `processing` → `ready` | `failed`. Job `process-video` with `jobId = videoId`, `VIDEO_PROCESSING_ATTEMPTS` attempts and exponential backoff `VIDEO_PROCESSING_BACKOFF_MS`; invalid media → `UnrecoverableError` (fails at once). `failure_reason` never contains presigned URLs.

**Environment variables** (validated in `src/config/env.validation.ts`; namespaces `storage`, `queue`, `video`): `S3_ENDPOINT`, `S3_PUBLIC_ENDPOINT`, `S3_REGION`, `S3_ACCESS_KEY` (required), `S3_SECRET_KEY` (required), `S3_BUCKET`, `S3_FORCE_PATH_STYLE`, `REDIS_HOST`, `REDIS_PORT`, `QUEUE_PREFIX`, `VIDEO_UPLOAD_PART_SIZE_BYTES`, `VIDEO_UPLOAD_URL_TTL_SECONDS`, `VIDEO_PLAYBACK_URL_TTL_SECONDS`, `VIDEO_PROCESSING_ATTEMPTS`, `VIDEO_PROCESSING_BACKOFF_MS`, `FFMPEG_PATH`, `FFPROBE_PATH`.

**Tests:** integration specs need `db`, `minio`, `redis` and the ffmpeg binaries; `src/test/media.ts` generates test clips with ffmpeg. `test/videos.e2e-spec.ts` boots `AppModule` + `VideoProcessingModule` (worker in-process) on the test prefix/bucket.

## Code Conventions

- **TypeScript:** `nodenext` module resolution, `ES2023` target, `strictNullChecks` on, `noImplicitAny` off
- **Decorators:** `emitDecoratorMetadata` + `experimentalDecorators` enabled — required for NestJS DI
- **Prettier:** single quotes, trailing commas everywhere
- **ESLint:** `no-explicit-any` allowed; `no-floating-promises` and `no-unsafe-argument` are warnings

## REST Conventions

This is a RESTful API. All endpoints must follow standard REST conventions — correct HTTP methods, proper status codes, plural resource nouns, and consistent URL structure. Details are enforced via rules on controller files.
