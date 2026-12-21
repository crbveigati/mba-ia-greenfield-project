// Jest setupFiles entry (unit/integration and e2e).
// Loads .env first, then isolates tests from the long-running video-worker
// service: test jobs use their own BullMQ prefix and test objects their own
// bucket. Tests run inside the Compose network, so URLs handed to "clients"
// are signed for the in-network storage endpoint.
import 'dotenv/config';

process.env.QUEUE_PREFIX = 'streamtube-test';
process.env.S3_BUCKET = 'streamtube-videos-test';
process.env.S3_PUBLIC_ENDPOINT = process.env.S3_ENDPOINT ?? 'http://minio:9000';
