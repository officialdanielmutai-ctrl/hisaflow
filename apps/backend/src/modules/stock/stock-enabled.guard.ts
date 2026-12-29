import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { StockAccessService } from './stock-access.service';

/**
 * Gate for the new stock-upgrade routes: every request must come from an
 * organisation with the `stock_lots` flag enabled. Existing inventory and
 * transaction endpoints are untouched and keep working when the flag is off.
 */
@Injectable()
export class StockEnabledGuard implements CanActivate {
  constructor(private readonly access: StockAccessService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest();
    const organizationId = request.headers['x-organization-id'] as
      | string
      | undefined;
    if (!organizationId) return true;
    if (!(await this.access.isEnabled(organizationId))) {
      throw new ForbiddenException(
        'The stock upgrade is not enabled for this organization.',
      );
    }
    return true;
  }
}
