import { Injectable } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { PrismaService } from '../../infrastructure/prisma.service';
import { StockInvariantsService } from './stock-invariants.service';
import { StockAccessService } from './stock-access.service';
import { StockAlertsService } from './stock-alerts.service';

/**
 * Layer 8 maintenance job (callable from an external scheduler / cron):
 *  - marks ACTIVE lots whose expiry date has passed as EXPIRED (quantities
 *    untouched — expired stock is skipped by sales and can be written off);
 *  - runs the invariant checker (lot sum == variant quantity, ledger sum ==
 *    quantity) and reports violations for alerting.
 */
@Injectable()
export class StockMaintenanceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly invariants: StockInvariantsService,
    private readonly stockAccess: StockAccessService,
    private readonly stockAlerts: StockAlertsService,
  ) {}

  async expireLots(organizationId: string): Promise<number> {
    const result = await this.prisma.db.stockBatch.updateMany({
      where: {
        organizationId,
        status: 'ACTIVE',
        quantity: { gt: 0 },
        expiryDate: { lt: new Date() },
      },
      data: { status: 'EXPIRED' },
    });
    return result.count;
  }

  async run(organizationId: string) {
    const expiredLots = await this.expireLots(organizationId);
    const invariants = await this.invariants.checkOrganization(organizationId);
    return { expiredLots, invariants };
  }

  /**
   * Nightly at midnight Africa/Nairobi: for every organisation with the
   * `stock_lots` flag enabled — mark expired lots, run the invariant check and
   * persist/auto-resolve the stock alert rows.
   */
  @Cron('0 0 * * *', { timeZone: 'Africa/Nairobi' })
  async nightly() {
    const organizations = await this.prisma.db.organization.findMany({
      select: { id: true },
    });
    for (const organization of organizations) {
      try {
        if (!(await this.stockAccess.isEnabled(organization.id))) continue;
        await this.run(organization.id);
        await this.stockAlerts.syncAlerts(organization.id);
      } catch (error) {
        console.error(
          `Stock maintenance failed for organization ${organization.id}:`,
          error,
        );
      }
    }
  }
}
