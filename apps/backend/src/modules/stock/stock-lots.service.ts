import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { StockBatch, TransactionType } from '@prisma/client';
import { PrismaService } from '../../infrastructure/prisma.service';
import { StockMovementService } from './stock-movement.service';
import { ReceiveStockDto } from './dto/stock.dto';
import { PackLevelsService } from './pack-levels.service';

const round3 = (value: number) => Math.round(value * 1000) / 1000;

/**
 * Layer 2 — receiving stock. One flow for every variant: it records a PURCHASE
 * movement through the single stock writer, and for lot-tracked variants the
 * movement creates the ACTIVE lot (with expiry/cost/supplier) plus its ledger
 * link. Untracked variants keep the simple running quantity.
 */
@Injectable()
export class StockLotsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stockMovement: StockMovementService,
    private readonly packLevels: PackLevelsService,
  ) {}

  async receive(
    organizationId: string,
    actorId: string | undefined,
    dto: ReceiveStockDto,
  ) {
    const item = await this.prisma.db.inventoryItem.findFirst({
      where: { id: dto.itemId, organizationId },
      select: { id: true, name: true, trackingMode: true },
    });
    if (!item) throw new NotFoundException('Inventory item not found');

    const isTracked = item.trackingMode !== 'NONE';
    let baseQuantity = dto.quantity;
    let enteredPackLevelId: string | null = null;
    if (dto.packLevelId) {
      const { level, baseQuantity: unitsPerLevel } =
        await this.packLevels.resolveBaseQuantity(
          organizationId,
          dto.itemId,
          dto.packLevelId,
        );
      if (!level.canBuy) {
        throw new BadRequestException('This pack level cannot be bought.');
      }
      baseQuantity = round3(dto.quantity * unitsPerLevel);
      enteredPackLevelId = dto.packLevelId;
    }
    const movement = await this.stockMovement.move({
      organizationId,
      itemId: dto.itemId,
      type: TransactionType.PURCHASE,
      direction: 'in',
      quantity: baseQuantity,
      reason: dto.note ?? 'Stock received',
      actorId: actorId ?? null,
      source: 'manual',
      unitCost: dto.unitCost,
      enteredQuantity: dto.quantity,
      enteredPackLevelId,
      clientRequestId: dto.clientRequestId ?? null,
      isEstimated: false,
      receivedLot: isTracked
        ? {
            batchNumber: dto.batchNumber,
            expiryDate: dto.expiryDate ?? null,
            unitCost: dto.unitCost,
            supplierName: dto.supplierName ?? null,
            note: dto.note ?? null,
            receivedAt: dto.receivedAt ?? null,
          }
        : undefined,
    });

    let lot: StockBatch | null = null;
    if (isTracked) {
      lot = await this.prisma.db.stockBatch.findFirst({
        where: {
          organizationId,
          receiptTransactionId: movement.transaction.id,
        },
      });
    }

    return {
      success: true,
      newQuantity: movement.newQuantity,
      transactionId: movement.transaction.id,
      lot,
    };
  }

  /**
   * Write off one lot's remaining quantity as a WASTAGE movement with the lot
   * override (reason defaults to EXPIRED). The lot ends DEPLETED and the loss
   * is measured in the ledger.
   */
  async writeOffLot(
    organizationId: string,
    actorId: string | undefined,
    lotId: string,
    reason?: string,
  ) {
    const lot = await this.prisma.db.stockBatch.findFirst({
      where: { id: lotId, organizationId },
      include: { inventoryItem: { select: { id: true, trackingMode: true } } },
    });
    if (!lot) throw new NotFoundException('Lot not found');
    if (lot.inventoryItem.trackingMode === 'NONE') {
      throw new BadRequestException('This variant is not lot-tracked.');
    }
    const quantity = Math.round(Number(lot.quantity) * 1000) / 1000;
    if (quantity <= 0) {
      throw new BadRequestException('This lot has no remaining stock.');
    }
    const movement = await this.stockMovement.move({
      organizationId,
      itemId: lot.inventoryItemId,
      type: TransactionType.WASTAGE,
      direction: 'out',
      quantity,
      lotId: lot.id,
      reason: reason?.trim() || 'EXPIRED',
      actorId: actorId ?? null,
      source: 'manual',
      isEstimated: false,
    });
    return {
      success: true,
      lotId: lot.id,
      writtenOff: quantity,
      newQuantity: movement.newQuantity,
      transactionId: movement.transaction.id,
    };
  }

  /** Quarantine / recall / re-activate a lot (no quantity change). */
  async updateLotStatus(
    organizationId: string,
    lotId: string,
    status: 'ACTIVE' | 'QUARANTINED' | 'RECALLED' | 'EXPIRED',
  ) {
    const lot = await this.prisma.db.stockBatch.findFirst({
      where: { id: lotId, organizationId },
    });
    if (!lot) throw new NotFoundException('Lot not found');
    return this.prisma.db.stockBatch.update({
      where: { id: lotId },
      data: { status },
    });
  }

  /**
   * Return part (or all) of a lot to the supplier: guarded `out` movement of
   * type RETURN with the explicit lot override; the ledger records the reason.
   */
  async returnToSupplier(
    organizationId: string,
    actorId: string | undefined,
    lotId: string,
    quantity?: number,
    reason?: string,
  ) {
    const lot = await this.prisma.db.stockBatch.findFirst({
      where: { id: lotId, organizationId },
      include: { inventoryItem: { select: { id: true, trackingMode: true } } },
    });
    if (!lot) throw new NotFoundException('Lot not found');
    if (lot.inventoryItem.trackingMode === 'NONE') {
      throw new BadRequestException('This variant is not lot-tracked.');
    }
    const remaining = Math.round(Number(lot.quantity) * 1000) / 1000;
    if (remaining <= 0) {
      throw new BadRequestException('This lot has no remaining stock.');
    }
    const amount =
      quantity === undefined ? remaining : Math.round(quantity * 1000) / 1000;
    if (!Number.isFinite(amount) || amount <= 0) {
      throw new BadRequestException('Return quantity must be greater than zero.');
    }
    if (amount > remaining) {
      throw new BadRequestException(
        `Return quantity exceeds the lot remainder (${remaining}).`,
      );
    }
    const movement = await this.stockMovement.move({
      organizationId,
      itemId: lot.inventoryItemId,
      type: TransactionType.RETURN,
      direction: 'out',
      quantity: amount,
      lotId: lot.id,
      reason: reason?.trim() || 'RETURN_TO_SUPPLIER',
      actorId: actorId ?? null,
      source: 'manual',
      isEstimated: false,
    });
    return {
      success: true,
      lotId: lot.id,
      returned: amount,
      newQuantity: movement.newQuantity,
      transactionId: movement.transaction.id,
    };
  }

  /** Lots for one variant in FEFO order, with days-to-expiry. */
  async listLots(organizationId: string, itemId?: string) {
    if (!itemId) throw new BadRequestException('itemId is required');
    const item = await this.prisma.db.inventoryItem.findFirst({
      where: { id: itemId, organizationId },
      select: { id: true, name: true, unit: true, trackingMode: true, quantity: true },
    });
    if (!item) throw new NotFoundException('Inventory item not found');
    const lots = await this.prisma.db.stockBatch.findMany({
      where: { organizationId, inventoryItemId: itemId },
      orderBy: [{ expiryDate: 'asc' }, { receivedAt: 'asc' }],
    });
    const now = Date.now();
    return {
      item,
      lots: lots.map((lot) => ({
        ...lot,
        daysLeft: lot.expiryDate
          ? Math.ceil((new Date(lot.expiryDate).getTime() - now) / 86400000)
          : null,
      })),
    };
  }

  /**
   * Owner/manager opt-in for lot tracking on any variant (any vertical).
   * Turning tracking on from NONE creates an opening lot for the current
   * quantity (using the legacy batchNumber/expiryDate/costPrice when present)
   * so the lot sum equals the variant quantity immediately. Turning it off is
   * only allowed when no lot has remaining stock.
   */
  async setTrackingMode(
    organizationId: string,
    itemId: string,
    trackingMode: 'NONE' | 'LOT' | 'LOT_EXPIRY',
  ) {
    const item = await this.prisma.db.inventoryItem.findFirst({
      where: { id: itemId, organizationId },
      select: {
        id: true,
        quantity: true,
        trackingMode: true,
        batchNumber: true,
        expiryDate: true,
        costPrice: true,
      },
    });
    if (!item) throw new NotFoundException('Inventory item not found');
    if (item.trackingMode === trackingMode) {
      return { success: true, itemId: item.id, trackingMode };
    }
    if (trackingMode === 'NONE') {
      const withStock = await this.prisma.db.stockBatch.count({
        where: { organizationId, inventoryItemId: item.id, quantity: { gt: 0 } },
      });
      if (withStock > 0) {
        throw new BadRequestException(
          'Cannot turn off lot tracking while lots still have stock — write them off or return them first.',
        );
      }
      await this.prisma.db.inventoryItem.update({
        where: { id: item.id },
        data: { trackingMode: 'NONE' },
      });
      return { success: true, itemId: item.id, trackingMode };
    }
    if (item.trackingMode === 'NONE') {
      const quantity = Math.round(Number(item.quantity) * 1000) / 1000;
      await this.prisma.db.$transaction(
        async (tx) => {
          const existing = await tx.stockBatch.findMany({
            where: { organizationId, inventoryItemId: item.id },
            select: { quantity: true },
          });
          const existingTotal = existing.reduce(
            (sum, batch) => sum + Number(batch.quantity),
            0,
          );
          const difference = Math.round((quantity - existingTotal) * 1000) / 1000;
          if (difference < -0.0005) {
            throw new BadRequestException(
              'Existing batch total exceeds stock quantity — reconcile before enabling lot tracking.',
            );
          }
          await tx.inventoryItem.update({
            where: { id: item.id },
            data: { trackingMode },
          });
          if (difference > 0.0005) {
            await tx.stockBatch.create({
              data: {
                organizationId,
                inventoryItemId: item.id,
                batchNumber:
                  item.batchNumber?.trim() ||
                  (existing.length > 0 ? 'UNTRACKED-OPENING' : 'OPENING'),
                expiryDate: item.expiryDate,
                quantity: difference,
                quantityReceived: difference,
                unitCost: item.costPrice,
                costPrice: item.costPrice,
                status: 'ACTIVE',
                note: 'Opening lot on tracking enable',
              },
            });
          }
        },
        { timeout: 30000 },
      );
      return { success: true, itemId: item.id, trackingMode };
    }
    await this.prisma.db.inventoryItem.update({
      where: { id: item.id },
      data: { trackingMode },
    });
    return { success: true, itemId: item.id, trackingMode };
  }

  /** Recent movement ledger with the lots each movement touched. */
  async listMovements(
    organizationId: string,
    filters: { itemId?: string; productId?: string },
  ) {
    if (!filters.itemId && !filters.productId) {
      throw new BadRequestException('itemId or productId is required');
    }
    const where: Record<string, unknown> = { organizationId };
    if (filters.itemId) where.itemId = filters.itemId;
    if (filters.productId) {
      where.item = { productId: filters.productId, organizationId };
    }
    const movements = await this.prisma.db.inventoryTransaction.findMany({
      where: where as never,
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: {
        item: { select: { id: true, name: true, unit: true } },
        lotLinks: {
          include: {
            lot: { select: { id: true, batchNumber: true, expiryDate: true } },
          },
        },
      },
    });
    return { movements };
  }
}
