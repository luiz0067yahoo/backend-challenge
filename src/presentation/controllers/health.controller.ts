import { GetQueueAttributesCommand, SQSClient } from '@aws-sdk/client-sqs';
import { EntityManager } from '@mikro-orm/postgresql';
import { Controller, Get, HttpStatus, Inject, Res } from '@nestjs/common';
import type { Response } from 'express';
import type { AppConfig } from '../../config/env';
import { APP_CONFIG, SQS_CLIENT } from '../../infrastructure/messaging/sqs-event-publisher';
import { Public } from '../guards/provider-auth.guard';

@Public()
@Controller('health')
export class HealthController {
  constructor(
    @Inject(EntityManager) private readonly em: EntityManager,
    @Inject(SQS_CLIENT) private readonly sqs: SQSClient,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  @Get('live')
  live() {
    return {
      status: 'ok',
      instanceId: this.config.instanceId,
    };
  }

  @Get('ready')
  async ready(@Res() res: Response): Promise<void> {
    let postgresOk = false;
    let sqsOk = false;

    try {
      await this.em.getConnection().execute('SELECT 1');
      postgresOk = true;
    } catch {
      postgresOk = false;
    }

    try {
      await this.sqs.send(
        new GetQueueAttributesCommand({
          QueueUrl: this.config.sqsQueueUrl,
          AttributeNames: ['QueueArn'],
        }),
      );
      sqsOk = true;
    } catch {
      sqsOk = false;
    }

    const ready = postgresOk && sqsOk;
    res.status(ready ? HttpStatus.OK : HttpStatus.SERVICE_UNAVAILABLE).json({
      status: ready ? 'ready' : 'not_ready',
      checks: {
        postgres: postgresOk ? 'up' : 'down',
        sqs: sqsOk ? 'up' : 'down',
      },
    });
  }
}
