import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { ChatAccessService } from './chat-access.service';

/**
 * Rejects every Chat API request while the `team_chat` feature flag is off.
 * Runs after ClerkAuthGuard + RolesGuard, which have already validated the
 * user's organisation membership.
 */
@Injectable()
export class ChatFlagGuard implements CanActivate {
  constructor(private readonly access: ChatAccessService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const organizationId = request.headers['x-organization-id'] as
      | string
      | undefined;
    if (!organizationId) {
      throw new ForbiddenException('Organization context missing');
    }
    await this.access.assertFlagEnabled(organizationId);
    return true;
  }
}
