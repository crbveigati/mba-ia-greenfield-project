import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UsersModule } from './users/users.module';
import { bullRootOptions } from './config/bullmq.factory';
import databaseConfig from './config/database.config';
import { envValidationSchema } from './config/env.validation';
import queueConfig from './config/queue.config';
import storageConfig from './config/storage.config';
import { typeOrmOptions } from './config/typeorm.factory';
import videoConfig from './config/video.config';
import { VideoProcessingModule } from './video-processing/video-processing.module';

/**
 * Root module of the video-worker process (phase-03-videos/TD-04): same
 * codebase and configuration as the API, but no HTTP server — it only
 * consumes the video-processing queue.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [databaseConfig, storageConfig, queueConfig, videoConfig],
      validationSchema: envValidationSchema,
      validationOptions: { allowUnknown: true, abortEarly: false },
    }),
    TypeOrmModule.forRootAsync({
      inject: [databaseConfig.KEY],
      useFactory: typeOrmOptions,
    }),
    BullModule.forRootAsync({
      inject: [queueConfig.KEY],
      useFactory: bullRootOptions,
    }),
    // Registers User/Channel entities needed by the Video relation metadata.
    UsersModule,
    VideoProcessingModule,
  ],
})
export class WorkerModule {}
