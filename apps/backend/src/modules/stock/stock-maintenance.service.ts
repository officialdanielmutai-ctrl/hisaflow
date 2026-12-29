import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infrastructure/prisma.service';
import { StockInvariantsService } from './stock-invariants.service';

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
}
