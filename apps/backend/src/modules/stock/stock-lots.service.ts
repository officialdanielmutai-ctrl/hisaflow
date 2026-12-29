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
}
