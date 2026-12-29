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
  /**
   * Layer 7: explicit lot override for a tracked `out` movement (write-off,
   * return-to-supplier). The caller must record the reason.
   */
  lotId?: string;
  /**
   * Layer 2: receiving a lot-tracked variant must say which lot arrived.
   * The movement creates the lot (ACTIVE) and links it to its ledger row.
   */
  receivedLot?: {
    batchNumber?: string | null;
    expiryDate?: string | Date | null;
    unitCost?: number | null;
    supplierName?: string | null;
    note?: string | null;
    receivedAt?: string | Date | null;
  };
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
    const locked = await db.$queryRaw<
      Array<{
        quantity: unknown;
        trackingMode?: string | null;
        allowSellExpired?: boolean | null;
      }>
    >`
      SELECT quantity, tracking_mode::text AS "trackingMode",
             allow_sell_expired AS "allowSellExpired"
      FROM inventory_items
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

    const trackingMode = locked[0].trackingMode ?? 'NONE';
    const isTracked = trackingMode !== 'NONE';
    const allowSellExpired = locked[0].allowSellExpired === true;
    const lotAllocations: Array<{
      lotId: string;
      quantity: number;
      unitCost: number;
      previous: number;
    }> = [];
    let receivedLotPlan: {
      batchNumber: string;
      expiryDate: Date | null;
      unitCost: number | null;
      supplierName: string | null;
      note: string | null;
      receivedAt: Date;
    } | null = null;
    let ledgerUnitCost = input.unitCost;
    let ledgerCostOfGoods = input.costOfGoods;

    if (isTracked && input.direction === 'out') {
      // FEFO for every vertical: expiry first (earliest expiry, no-expiry
      // last), then oldest received. Skip QUARANTINED/RECALLED, and expired
      // lots unless the variant explicitly allows selling expired stock.
      const now = new Date();
      const lots = await db.stockBatch.findMany({
        where: {
          organizationId: input.organizationId,
          inventoryItemId: input.itemId,
          quantity: { gt: 0 },
          ...(input.lotId ? { id: input.lotId } : {}),
        },
        orderBy: [{ expiryDate: { sort: 'asc', nulls: 'last' } }, { receivedAt: 'asc' }],
      });
      let remaining = quantity;
      let sawExpired = false;
      for (const lot of lots) {
        if (remaining <= 0) break;
        if (String(lot.status) !== 'ACTIVE' && !input.lotId) continue;
        const expired = lot.expiryDate
          ? new Date(lot.expiryDate).getTime() < now.getTime()
          : false;
        if (expired) {
          sawExpired = true;
          if (input.type === 'SALE' && !allowSellExpired) continue;
        }
        const lotQuantity = round3(Number(lot.quantity));
        const take = Math.min(lotQuantity, remaining);
        if (take <= 0) continue;
        lotAllocations.push({
          lotId: lot.id,
          quantity: take,
          unitCost: Number(lot.unitCost ?? lot.costPrice ?? 0),
          previous: lotQuantity,
        });
        remaining = round3(remaining - take);
      }
      if (remaining > 0) {
        if (sawExpired && !allowSellExpired && lotAllocations.length === 0) {
          throw new BadRequestException(
            'Cannot sell expired stock — write it off instead',
          );
        }
        throw new BadRequestException(
          input.insufficientStockMessage ?? 'Insufficient stock',
        );
      }
      const totalLotCost = lotAllocations.reduce(
        (sum, allocation) => sum + allocation.quantity * allocation.unitCost,
        0,
      );
      ledgerUnitCost = Math.round((totalLotCost / quantity) * 100) / 100;
      ledgerCostOfGoods = Math.round(totalLotCost * 100) / 100;
    } else if (isTracked && input.direction === 'in') {
      const received = input.receivedLot;
      if (!received) {
        throw new BadRequestException(
          'Lot details are required for a lot-tracked variant',
        );
      }
      const expiryDate = received.expiryDate
        ? new Date(received.expiryDate)
        : null;
      if (expiryDate && Number.isNaN(expiryDate.getTime())) {
        throw new BadRequestException('Invalid expiry date');
      }
      if (trackingMode === 'LOT_EXPIRY' && !expiryDate) {
        throw new BadRequestException('Expiry date is required for this variant');
      }
      const unitCost = received.unitCost ?? input.unitCost ?? null;
      receivedLotPlan = {
        batchNumber: received.batchNumber?.trim() || `LOT-${Date.now()}`,
        expiryDate,
        unitCost,
        supplierName: received.supplierName ?? null,
        note: received.note ?? null,
        receivedAt: received.receivedAt ? new Date(received.receivedAt) : new Date(),
      };
      if (unitCost !== null) ledgerUnitCost = unitCost;
    } else if (isTracked && input.direction === 'set') {
      throw new BadRequestException(
        'Lot-tracked variants cannot be set directly — receive or write off stock instead',
      );
    }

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
    if (ledgerUnitCost !== undefined && ledgerUnitCost !== null) {
      data.unitCost = ledgerUnitCost;
    }
    if (input.netRevenue !== undefined) data.netRevenue = input.netRevenue;
    if (ledgerCostOfGoods !== undefined && ledgerCostOfGoods !== null) {
      data.costOfGoods = ledgerCostOfGoods;
    }
    if (input.isEstimated !== undefined) data.isEstimated = input.isEstimated;

    const transaction = await db.inventoryTransaction.create({
      data: data as Prisma.InventoryTransactionUncheckedCreateInput,
    });

    if (receivedLotPlan) {
      const lot = await db.stockBatch.create({
        data: {
          organizationId: input.organizationId,
          inventoryItemId: input.itemId,
          batchNumber: receivedLotPlan.batchNumber,
          expiryDate: receivedLotPlan.expiryDate,
          quantity,
          quantityReceived: quantity,
          unitCost: receivedLotPlan.unitCost,
          costPrice: receivedLotPlan.unitCost,
          supplierName: receivedLotPlan.supplierName,
          note: receivedLotPlan.note,
          receivedAt: receivedLotPlan.receivedAt,
          receiptTransactionId: transaction.id,
          status: 'ACTIVE',
        },
      });
      await db.inventoryTransactionLot.create({
        data: {
          organizationId: input.organizationId,
          transactionId: transaction.id,
          lotId: lot.id,
          inventoryItemId: input.itemId,
          quantity,
          unitCost: receivedLotPlan.unitCost,
        },
      });
    }

    for (const allocation of lotAllocations) {
      const updated = await db.stockBatch.updateMany({
        where: {
          id: allocation.lotId,
          organizationId: input.organizationId,
          quantity: { gte: allocation.quantity },
        },
        data: { quantity: { decrement: allocation.quantity } },
      });
      if (!updated || updated.count === 0) {
        throw new BadRequestException(
          'Lot stock changed during allocation — please retry',
        );
      }
      await db.inventoryTransactionLot.create({
        data: {
          organizationId: input.organizationId,
          transactionId: transaction.id,
          lotId: allocation.lotId,
          inventoryItemId: input.itemId,
          quantity: allocation.quantity,
          unitCost: allocation.unitCost,
        },
      });
      if (round3(allocation.previous - allocation.quantity) <= 0) {
        await db.stockBatch.update({
          where: { id: allocation.lotId },
          data: { status: 'DEPLETED' },
        });
      }
    }

    return {
      transaction,
      quantityBefore: before,
      quantityAfter: after,
      newQuantity: after,
      replayed: false,
    };
  }
}
