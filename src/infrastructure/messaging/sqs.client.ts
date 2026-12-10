import { SQSClient } from '@aws-sdk/client-sqs';
import { AppConfig } from '../../config/env';

export function createSqsClient(config: AppConfig): SQSClient {
  return new SQSClient({
    region: config.awsRegion,
    endpoint: config.sqsEndpoint,
    credentials: {
      accessKeyId: process.env.AWS_ACCESS_KEY_ID ?? 'test',
      secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY ?? 'test',
    },
  });
}
