import { Injectable, NotFoundException } from '@nestjs/common';
import { StockBatch, TransactionType } from '@prisma/client';
import { PrismaService } from '../../infrastructure/prisma.service';
import { StockMovementService } from './stock-movement.service';
import { ReceiveStockDto } from './dto/stock.dto';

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
    const movement = await this.stockMovement.move({
      organizationId,
      itemId: dto.itemId,
      type: TransactionType.PURCHASE,
      direction: 'in',
      quantity: dto.quantity,
      reason: dto.note ?? 'Stock received',
      actorId: actorId ?? null,
      source: 'manual',
      unitCost: dto.unitCost,
      enteredQuantity: dto.quantity,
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
}
