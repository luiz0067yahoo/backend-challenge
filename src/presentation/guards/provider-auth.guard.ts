import {
  CanActivate,
  ExecutionContext,
  Inject,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';
import {
  PROVIDER_IDENTITY_PORT,
  type ProviderIdentityPort,
} from '../../application/ports/provider-identity.port';
import type { AppConfig } from '../../config/env';
import { APP_CONFIG } from '../../infrastructure/messaging/sqs-event-publisher';

export const IS_PUBLIC_KEY = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);

@Injectable()
export class ProviderAuthGuard implements CanActivate {
  constructor(
    @Inject(Reflector) private readonly reflector: Reflector,
    @Inject(PROVIDER_IDENTITY_PORT) private readonly identityPort: ProviderIdentityPort,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) return true;

    const req = context.switchToHttp().getRequest<Request & { providerIdentity?: unknown }>();
    const identity = await this.identityPort.verifyToken(req.headers.authorization);

    if (this.config.authEnabled && !identity) {
      throw new UnauthorizedException('Missing or invalid provider token');
    }

    req.providerIdentity = identity;
    return true;
  }
}
