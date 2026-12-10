import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module';
import { loadConfig } from './config/env';
import { StructuredLogger } from './infrastructure/observability/logger.service';

async function bootstrap() {
  const config = loadConfig();
  const app = await NestFactory.create(AppModule.register(config), {
    logger: ['error', 'warn'],
  });

  app.enableShutdownHooks();

  const logger = app.get(StructuredLogger);

  const shutdown = async (signal: string) => {
    logger.info('Shutdown signal received, draining workers and HTTP server', { signal });
    await app.close();
    process.exit(0);
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await app.listen(config.port);
  logger.info('Wagering processor started', {
    port: config.port,
    workersEnabled: config.workersEnabled,
  });
}

bootstrap().catch((err) => {
  console.error('Failed to start application:', err);
  process.exit(1);
});
