import { Injectable } from '@nestjs/common';

export const PROVIDER_IDENTITY_PORT = Symbol('PROVIDER_IDENTITY_PORT');

export interface ProviderIdentity {
  subject: string;
  providerId?: string;
  scopes: string[];
}

export interface ProviderIdentityPort {
  verifyToken(authorizationHeader?: string): Promise<ProviderIdentity | null>;
}

@Injectable()
export class NoopProviderIdentityAdapter implements ProviderIdentityPort {
  async verifyToken(_authorizationHeader?: string): Promise<ProviderIdentity | null> {
    return {
      subject: 'anonymous-provider',
      scopes: ['*'],
    };
  }
}
