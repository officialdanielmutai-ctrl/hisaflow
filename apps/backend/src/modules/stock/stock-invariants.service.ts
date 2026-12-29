import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../infrastructure/prisma.service';

export interface StockInvariantViolation {
  kind: 'LOT_MISMATCH' | 'LEDGER_MISMATCH' | 'NEGATIVE_LOT';
  itemId: string;
  name: string | null;
  quantity: number;
  lotQuantity?: number;
  ledgerQuantity?: number;
  lotId?: string;
}

export interface StockInvariantReport {
  checked: number;
  violations: StockInvariantViolation[];
}

const EPSILON = 0.0005;
const num = (value: unknown) => Number(value ?? 0);

/**
 * Layer 2 invariant checker.
 *
 * For every tracked variant the sum of lot remainders must equal the variant's
 * `quantity`; for every variant the sum of all movement changes must equal
 * `quantity`. It reports (never throws) so a nightly job / dry-run can show
 * unexplained differences from legacy data without blocking a request.
 */
@Injectable()
export class StockInvariantsService {
  constructor(private readonly prisma: PrismaService) {}

  async checkOrganization(organizationId: string): Promise<StockInvariantReport> {
    const [items, lotSums, ledgerSums] = await Promise.all([
      this.prisma.db.inventoryItem.findMany({
        where: { organizationId },
        select: { id: true, name: true, quantity: true, trackingMode: true },
      }),
      this.prisma.db.stockBatch.groupBy({
        by: ['inventoryItemId'],
        where: { organizationId },
        _sum: { quantity: true },
      }),
      this.prisma.db.inventoryTransaction.groupBy({
        by: ['itemId'],
        where: { organizationId },
        _sum: { quantityChange: true },
      }),
    ]);

    const lotByItem = new Map(
      lotSums.map((row) => [row.inventoryItemId, num(row._sum.quantity)]),
    );
    const ledgerByItem = new Map(
      ledgerSums.map((row) => [row.itemId, num(row._sum.quantityChange)]),
    );
    const violations: StockInvariantViolation[] = [];

    for (const item of items) {
      const quantity = num(item.quantity);
      const ledgerQuantity = ledgerByItem.get(item.id) ?? 0;
      if (Math.abs(ledgerQuantity - quantity) > EPSILON) {
        violations.push({
          kind: 'LEDGER_MISMATCH',
          itemId: item.id,
          name: item.name,
          quantity,
          ledgerQuantity,
        });
      }
      if (item.trackingMode !== 'NONE') {
        const lotQuantity = lotByItem.get(item.id) ?? 0;
        if (Math.abs(lotQuantity - quantity) > EPSILON) {
          violations.push({
            kind: 'LOT_MISMATCH',
            itemId: item.id,
            name: item.name,
            quantity,
            lotQuantity,
          });
        }
      }
    }

    const negativeLots = await this.prisma.db.stockBatch.findMany({
      where: { organizationId, quantity: { lt: 0 } },
      select: { id: true, inventoryItemId: true, quantity: true, batchNumber: true },
    });
    for (const lot of negativeLots) {
      violations.push({
        kind: 'NEGATIVE_LOT',
        itemId: lot.inventoryItemId,
        name: lot.batchNumber,
        quantity: num(lot.quantity),
        lotId: lot.id,
      });
    }

    return { checked: items.length, violations };
  }
}
