import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { WorkerModule } from './worker.module';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.createApplicationContext(WorkerModule);
  // Lets BullMQ finish/return the active job on SIGTERM (docker compose stop).
  app.enableShutdownHooks();
  Logger.log('Video worker listening on queue video-processing', 'Worker');
}

void bootstrap();
