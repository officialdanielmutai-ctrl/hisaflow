import { Injectable, NotFoundException, BadRequestException, Optional } from '@nestjs/common';
import { PrismaService } from '../../../infrastructure/prisma.service';
import { Prisma, TransactionType, InvoiceStatus } from '@prisma/client';
import { InvoiceTaxService } from '../../tax/invoice-tax.service';
import { IssueEquipmentDto } from './dto/issue-equipment.dto';
import { StockMovementService } from '../../stock/stock-movement.service';

@Injectable()
export class EquipmentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly invoiceTax: InvoiceTaxService,
    @Optional() private readonly stockMovement?: StockMovementService,
  ) {}

  async issue(organizationId: string, dto: IssueEquipmentDto) {
    const subscriber = await this.prisma.db.subscriber.findFirst({
      where: { id: dto.subscriberId, organizationId },
    });
    if (!subscriber) throw new NotFoundException(`Subscriber ${dto.subscriberId} not found`);

    if (dto.workOrderId) {
      const workOrder = await this.prisma.db.workOrder.findFirst({
        where: { id: dto.workOrderId, organizationId, subscriberId: dto.subscriberId },
      });
      if (!workOrder) throw new NotFoundException(`Work order ${dto.workOrderId} not found for this subscriber`);
    }

    const item = await this.prisma.db.inventoryItem.findFirst({
      where: { id: dto.itemId, organizationId },
    });
    if (!item) throw new NotFoundException(`Inventory item ${dto.itemId} not found`);

    const currentQty = Number(item.quantity);
    if (currentQty < dto.quantity) {
      throw new BadRequestException(`Insufficient stock. Available: ${currentQty}, Requested: ${dto.quantity}`);
    }
    const qtyDecimal = new Prisma.Decimal(dto.quantity);
    const stockMovement = this.stockMovement;
    if (!stockMovement) {
      throw new Error('StockMovementService is not available');
    }

    return this.prisma.db.$transaction(async (tx) => {
      // 1+2. Deduct stock and record the ledger through the single stock writer.
      const movement = await stockMovement.move(
        {
          organizationId,
          itemId: item.id,
          type: TransactionType.SALE,
          direction: 'out',
          quantity: dto.quantity,
          reason: dto.notes || `Equipment issued to subscriber ${subscriber.name}`,
          source: 'manual',
          isEstimated: false,
          extra: {
            subscriberId: subscriber.id,
            workOrderId: dto.workOrderId || null,
          },
          insufficientStockMessage: `Insufficient stock. Available: ${currentQty}, Requested: ${dto.quantity}`,
        },
        tx,
      );
      const transaction = movement.transaction;

      // 3. Optionally charge to a draft invoice
      if (dto.chargeToInvoice) {
        let invoice = await tx.invoice.findFirst({
          where: { organizationId, subscriberId: subscriber.id, status: InvoiceStatus.DRAFT },
          orderBy: { createdAt: 'desc' },
        });

        if (!invoice) {
          invoice = await this.invoiceTax.createInvoice(tx, {
            data: {
              organizationId,
              subscriberId: subscriber.id,
              roomTotal: 0,
              consumptionTotal: 0,
              adjustmentsTotal: 0,
              amountPaid: 0,
              status: InvoiceStatus.DRAFT,
            },
          });
        }

        const unitPrice = item.sellingPrice || item.costPrice || new Prisma.Decimal(0);
        const lineTotal = qtyDecimal.mul(unitPrice);

        await this.invoiceTax.createLineItem(tx, {
          invoiceId: invoice.id,
          description: `${item.name} (${dto.quantity} unit${dto.quantity > 1 ? 's' : ''})`,
          quantity: qtyDecimal,
          unitPrice,
          total: lineTotal,
        });
      }

      return transaction;
    });
  }

  async findBySubscriber(organizationId: string, subscriberId: string) {
    return this.prisma.db.inventoryTransaction.findMany({
      where: { organizationId, subscriberId },
      orderBy: { createdAt: 'desc' },
      include: { item: true, workOrder: true },
    });
  }

  async findByWorkOrder(organizationId: string, workOrderId: string) {
    return this.prisma.db.inventoryTransaction.findMany({
      where: { organizationId, workOrderId },
      orderBy: { createdAt: 'desc' },
      include: { item: true },
    });
  }
}
