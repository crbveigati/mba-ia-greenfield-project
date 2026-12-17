import type { ConfigType } from '@nestjs/config';
import type { QueueOptions } from 'bullmq';
import queueConfig from './queue.config';

/** Shared BullMQ root options for the API and the worker (phase-03-videos/TD-03). */
export function bullRootOptions(
  cfg: ConfigType<typeof queueConfig>,
): QueueOptions {
  return {
    connection: { host: cfg.redisHost, port: cfg.redisPort },
    prefix: cfg.prefix,
  };
}
