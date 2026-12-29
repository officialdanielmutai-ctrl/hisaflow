import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InventoryTransaction, Prisma, TransactionType } from '@prisma/client';
import { PrismaService } from '../../infrastructure/prisma.service';

export interface StockMovementInput {
  organizationId: string;
  itemId: string;
  type: TransactionType;
  /**
   * 'in' increments stock, 'out' decrements (guarded, never negative), 'set'
   * sets an absolute quantity and ledgers the difference (manual correction).
   */
  direction: 'in' | 'out' | 'set';
  quantity: number | Prisma.Decimal;
  reason?: string | null;
  actorId?: string | null;
  source?: string;
  clientName?: string | null;
  metadata?: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput;
  /** Client-supplied idempotency key: a retry returns the first movement. */
  clientRequestId?: string | null;
  /** Snapshot columns (never re-read current item price later). */
  enteredQuantity?: number | null;
  enteredPackLevelId?: string | null;
  unitPrice?: number | null;
  unitCost?: number | null;
  netRevenue?: number | null;
  costOfGoods?: number | null;
  isEstimated?: boolean;
  /** Other inventory-item fields to set in the same guarded update (metadata, status…). */
  itemUpdates?: Record<string, unknown>;
  /** Optional context-rich message used when the out guard trips. */
  insufficientStockMessage?: string;
  /** Extra ledger columns (tax snapshot, booking, subscriber, workOrder …). */
  extra?: Record<string, unknown>;
}

export interface StockMovementResult {
  transaction: InventoryTransaction;
  quantityBefore: number;
  quantityAfter: number;
  newQuantity: number;
  /** True when the result came from an earlier movement with the same clientRequestId. */
  replayed: boolean;
}

const round3 = (value: number) => Math.round(value * 1000) / 1000;

/**
 * Layer 1 — the one place allowed to change `InventoryItem.quantity`.
 *
 * Every movement runs inside a transaction and first locks the variant row with
 * `SELECT … FOR UPDATE`, so concurrent sales serialize; the guard throws instead
 * of ever going negative. Each movement writes exactly one ledger row carrying
 * before/change/after plus first-class price/cost snapshot columns.
 *
 * A client may repeat a movement with the same `clientRequestId`; the first
 * committed movement is returned unchanged (checked before and after the lock,
 * with the partial unique index as a backstop).
 */
@Injectable()
export class StockMovementService {
  constructor(private readonly prisma: PrismaService) {}

  async move(
    input: StockMovementInput,
    tx?: Prisma.TransactionClient,
  ): Promise<StockMovementResult> {
    if (tx) return this.apply(tx, input);
    return this.prisma.db.$transaction((client) => this.apply(client, input));
  }

  private resultFrom(transaction: {
    quantityBefore: unknown;
    quantityAfter: unknown;
  }, replayed = true): StockMovementResult {
    const after = Number(transaction.quantityAfter);
    return {
      transaction: transaction as InventoryTransaction,
      quantityBefore: Number(transaction.quantityBefore),
      quantityAfter: after,
      newQuantity: after,
      replayed,
    };
  }

  private async apply(
    db: Prisma.TransactionClient,
    input: StockMovementInput,
  ): Promise<StockMovementResult> {
    const rawQuantity = Number(input.quantity);
    if (!Number.isFinite(rawQuantity) || rawQuantity < 0) {
      throw new BadRequestException('Invalid quantity');
    }
    const quantity = round3(rawQuantity);
    if (input.direction !== 'set' && quantity <= 0) {
      throw new BadRequestException('Quantity must be greater than zero');
    }

    const findExisting = async () =>
      db.inventoryTransaction.findFirst({
        where: {
          organizationId: input.organizationId,
          clientRequestId: input.clientRequestId as string,
        },
      });

    if (input.clientRequestId) {
      const existing = await findExisting();
      if (existing) return this.resultFrom(existing, true);
    }

    // Lock the variant row so a read-modify-write cannot race another writer.
    const locked = await db.$queryRaw<Array<{ quantity: unknown }>>`
      SELECT quantity FROM inventory_items
      WHERE id = ${input.itemId} AND organization_id = ${input.organizationId}
      FOR UPDATE
    `;
    if (!locked || locked.length === 0) {
      throw new NotFoundException('Inventory item not found');
    }

    // A competing retry may have committed while we waited for the lock.
    if (input.clientRequestId) {
      const existing = await findExisting();
      if (existing) return this.resultFrom(existing, true);
    }

    const before = round3(Number(locked[0].quantity));
    let after: number;
    if (input.direction === 'in') {
      after = round3(before + quantity);
    } else if (input.direction === 'out') {
      if (quantity > before) {
        throw new BadRequestException(
          input.insufficientStockMessage ?? 'Insufficient stock',
        );
      }
      after = round3(before - quantity);
    } else {
      after = quantity;
    }
    if (after < 0) {
      throw new BadRequestException('Insufficient stock');
    }
    const change = round3(after - before);

    await db.inventoryItem.update({
      where: { id: input.itemId },
      data: { ...(input.itemUpdates ?? {}), quantity: after },
    });

    const data: Record<string, unknown> = {
      ...(input.extra ?? {}),
      organizationId: input.organizationId,
      itemId: input.itemId,
      type: input.type,
      quantityBefore: before,
      quantityChange: change,
      quantityAfter: after,
      reason: input.reason ?? null,
      actorId: input.actorId ?? null,
      source: input.source ?? 'web',
      clientRequestId: input.clientRequestId ?? null,
    };
    if (input.clientName !== undefined) data.clientName = input.clientName;
    if (input.metadata !== undefined) data.metadata = input.metadata;
    if (input.enteredQuantity !== undefined) {
      data.enteredQuantity = input.enteredQuantity;
    }
    if (input.enteredPackLevelId !== undefined) {
      data.enteredPackLevelId = input.enteredPackLevelId;
    }
    if (input.unitPrice !== undefined) data.unitPrice = input.unitPrice;
    if (input.unitCost !== undefined) data.unitCost = input.unitCost;
    if (input.netRevenue !== undefined) data.netRevenue = input.netRevenue;
    if (input.costOfGoods !== undefined) data.costOfGoods = input.costOfGoods;
    if (input.isEstimated !== undefined) data.isEstimated = input.isEstimated;

    const transaction = await db.inventoryTransaction.create({
      data: data as Prisma.InventoryTransactionUncheckedCreateInput,
    });
    return {
      transaction,
      quantityBefore: before,
      quantityAfter: after,
      newQuantity: after,
      replayed: false,
    };
  }
}
