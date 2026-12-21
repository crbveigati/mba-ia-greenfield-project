---
libs:
  "@nestjs/bullmq":
    version: "^11.0.5"
    context7_id: "n/a — https://docs.nestjs.com/techniques/queues"
    fetched_at: "2026-12-16T22:40:00-03:00"
  bullmq:
    version: "^6.7.15"
    context7_id: "n/a — https://docs.bullmq.io/guide/connections, /guide/retrying-failing-jobs, /patterns/stop-retrying-jobs"
    fetched_at: "2026-12-16T22:40:00-03:00"
  ioredis:
    version: "^5.11.1"
    context7_id: "n/a — npm registry peer ranges (bullmq, typeorm)"
    fetched_at: "2026-12-16T22:55:00-03:00"
  "@aws-sdk/client-s3":
    version: "^3.1192.0"
    context7_id: "n/a — https://docs.aws.amazon.com/AmazonS3/latest/userguide/qfacts.html"
    fetched_at: "2026-12-16T22:45:00-03:00"
  "@aws-sdk/s3-request-presigner":
    version: "^3.1192.0"
    context7_id: "n/a — https://docs.aws.amazon.com/AWSJavaScriptSDK/v3/latest/Package/-aws-sdk-s3-request-presigner/"
    fetched_at: "2026-12-16T22:45:00-03:00"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-16T22:40:00-03:00"
---

# phase-03-videos — Library References

Distilled docs for the libraries decided in this phase. The Claude Code workflow pulls these through Context7; this phase was run by Grok Bot without the Context7 MCP (see `AGENTS.md`), so each entry cites the official page read instead, and every version below was confirmed by installing it in the `nestjs-api` container (Node 25.6.0, npm 11.8.0).

## @nestjs/bullmq + bullmq

**Source:** NestJS docs "Queues" (BullMQ section); BullMQ guide. Maps to `phase-03-videos/TD-01`, `TD-04`, `TD-08`.

- Install: `npm install --save @nestjs/bullmq@^11.0.5 bullmq ioredis@^5.11.1`. Originally tested with `@nestjs/bullmq@12.0.2`, which ships ESM-only and fails under Jest (CommonJS) with `SyntaxError: Unexpected token 'export'`. Pinned to **`@nestjs/bullmq@^11.0.5`** (CommonJS build, peers `bullmq ^3 || ^4 || ^5 || ^6` and `@nestjs/core ^10 || ^11`) during SI-03.4.
- Root config: `BullModule.forRootAsync({ inject: [...], useFactory: () => ({ connection: { host, port }, prefix }) })`. `prefix` (default `bull`) namespaces every Redis key — used here to isolate test queues.
- Producer: `BullModule.registerQueue({ name })` in the feature module; inject with `@InjectQueue(name) queue: Queue`; `queue.add(jobName, data, { jobId, attempts, backoff: { type: 'exponential', delay }, removeOnComplete, removeOnFail })`.
- Consumer: class decorated with `@Processor(name)` extending `WorkerHost` and implementing `process(job)`; BullMQ has no per-name handlers, so switch on `job.name`. Worker events with `@OnWorkerEvent('failed')` inside the processor class.
- Retries: a job is failed when `process` throws (must be an `Error`); with `attempts > 1` it is retried using the `backoff` strategy. `throw new UnrecoverableError(msg)` moves it straight to failed, ignoring `attempts`.
- BullMQ 6 also offers a PostgreSQL backend (`backendFactory: createPostgresBackend`) — evaluated and not chosen (TD-01 Option B).

## ioredis

- `bullmq@6` lists `ioredis >=5.0.0` as an optional peer, but `typeorm@0.3.28` lists `ioredis ^5.0.4` as an optional peer. Installing `ioredis@6` fails with `ERESOLVE` (observed 2026-12-16), so the project pins **`ioredis@^5.11.1`**.

## @aws-sdk/client-s3 + @aws-sdk/s3-request-presigner

**Source:** AWS SDK v3 package docs; Amazon S3 "multipart upload limits". Maps to `TD-02`, `TD-03`, `TD-07`, `TD-09`.

- Multipart limits: up to 10,000 parts, part numbers 1–10,000, part size 5 MiB–5 GiB, no minimum for the last part. 10 GiB with 100 MiB parts = 103 parts.
- Presigning: `getSignedUrl(client, new UploadPartCommand({ Bucket, Key, UploadId, PartNumber }), { expiresIn })`; same call with `GetObjectCommand` (optionally `ResponseContentDisposition`) for playback/download. `expiresIn` defaults to 900 s; SigV4 allows up to 7 days.
- Signatures bind the host, so presigning uses a second `S3Client` whose `endpoint` is the public URL (`S3_PUBLIC_ENDPOINT`); presigning does no network I/O.
- MinIO needs `forcePathStyle: true` and any `region` (`us-east-1`).
- Server-side calls used: `HeadBucket`/`CreateBucket`, `CreateMultipartUpload`, `CompleteMultipartUpload` (`MultipartUpload.Parts[{ PartNumber, ETag }]`), `AbortMultipartUpload`, `HeadObject`, `PutObject`, `DeleteObject`.

## FFmpeg (system binary)

- Installed from Debian (`apt install ffmpeg`) in `Dockerfile.dev` (base `node:25.6.0-slim`). `fluent-ffmpeg` is not used: its npm page marks it "Package no longer supported".
- `ffprobe -v error -print_format json -show_format -show_streams <url>`; `ffmpeg -v error -ss <t> -i <url> -frames:v 1 -vf scale='min(1280,iw)':-2 -f image2 -c:v mjpeg pipe:1`. Both accept HTTP(S) inputs and seek with Range requests.
