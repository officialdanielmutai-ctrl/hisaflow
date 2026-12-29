import { Injectable, BadRequestException, Optional } from '@nestjs/common';
import { PrismaService } from '../../infrastructure/prisma.service';
import { TransactionType } from '@prisma/client';
import { CreateTableOrderDto, AddOrderItemDto } from './dto/create-table-order.dto';
import { TaxResolutionService } from '../tax/tax-resolution.service';
import { StockMovementService } from '../stock/stock-movement.service';

@Injectable()
export class TableOrdersService {
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly taxResolution?: TaxResolutionService,
    @Optional() private readonly stockMovement?: StockMovementService,
  ) {}

  async create(dto: CreateTableOrderDto, orgId: string) {
    return this.prisma.db.tableOrder.create({
      data: {
        organizationId: orgId,
        tableLabel: dto.tableLabel,
        notes: dto.notes,
        status: 'OPEN',
        items: {
          create: dto.items?.map(item => ({
            itemId: item.itemId,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            notes: item.notes,
          })) || [],
        },
      },
      include: { items: true },
    });
  }

  async findAll(orgId: string, status: any = 'OPEN') {
    return this.prisma.db.tableOrder.findMany({
      where: { organizationId: orgId, status },
      include: { items: true },
      orderBy: { createdAt: 'desc' },
    });
  }

  async findOne(id: string, orgId: string) {
    return this.prisma.db.tableOrder.findFirstOrThrow({
      where: { id, organizationId: orgId },
      include: {
        items: {
          include: {
            item: true,
          },
        },
      },
    });
  }

  async addItem(orderId: string, dto: AddOrderItemDto, orgId: string) {
    const order = await this.prisma.db.tableOrder.findFirstOrThrow({
      where: { id: orderId, organizationId: orgId },
    });

    if (order.status !== 'OPEN') {
      throw new BadRequestException('Can only add items to OPEN orders');
    }

    return this.prisma.db.tableOrderItem.create({
      data: {
        orderId,
        itemId: dto.itemId,
        quantity: dto.quantity,
        unitPrice: dto.unitPrice,
        notes: dto.notes,
      },
    });
  }

  async removeItem(orderItemId: string, orgId: string) {
    const tableItem = await this.prisma.db.tableOrderItem.findUniqueOrThrow({
      where: { id: orderItemId },
      include: { order: true },
    });

    if (tableItem.order.organizationId !== orgId || tableItem.order.status !== 'OPEN') {
      throw new BadRequestException('Cannot remove item or unauthorized');
    }

    return this.prisma.db.tableOrderItem.delete({
      where: { id: orderItemId },
    });
  }

  async closeOrder(orderId: string, orgId: string, actorId?: string) {
    return this.prisma.db.$transaction(async (tx) => {
      const order = await tx.tableOrder.findFirstOrThrow({
        where: { id: orderId, organizationId: orgId },
        include: {
          items: {
            include: {
              item: {
                include: { recipeLines: { include: { ingredient: true } } },
              },
            },
          },
        },
      });

      if (order.status !== 'OPEN') {
        throw new BadRequestException('Order is not OPEN');
      }

      // Aggregate every deduction per stock item first, so two lines that use
      // the same ingredient (or two composite dishes sharing it) produce one
      // consistent ledger row instead of racing stale quantities.
      const deductions = new Map<
        string,
        { name: string; unit: string; before: number; quantity: number }
      >();

      const addDeduction = (
        item: { id: string; name: string; unit: string; quantity: unknown },
        quantity: number,
      ) => {
        const existing = deductions.get(item.id);
        if (existing) {
          existing.quantity += quantity;
          return;
        }
        deductions.set(item.id, {
          name: item.name,
          unit: item.unit,
          before: Number(item.quantity),
          quantity,
        });
      };

      for (const tableItem of order.items) {
        const lineQuantity = Number(tableItem.quantity);
        if (tableItem.item.isComposite) {
          for (const ingredient of tableItem.item.recipeLines) {
            addDeduction(
              ingredient.ingredient,
              ingredient.quantityUsed.toNumber() * lineQuantity,
            );
          }
        } else {
          addDeduction(tableItem.item, lineQuantity);
        }
      }

      const stockMovement = this.stockMovement;
      if (!stockMovement) {
        throw new Error('StockMovementService is not available');
      }

      for (const [itemId, deduction] of deductions) {
        await stockMovement.move(
          {
            organizationId: orgId,
            itemId,
            type: TransactionType.SALE,
            direction: 'out',
            quantity: deduction.quantity,
            reason: `Table order ${order.tableLabel} closed`,
            actorId: actorId ?? null,
            source: 'manual',
            isEstimated: false,
            insufficientStockMessage: `Insufficient stock for ${deduction.name}`,
          },
          tx,
        );
      }

      if (this.taxResolution && tx.tableOrderItem?.update) {
        for (const tableItem of order.items) {
          const snap = await this.taxResolution.resolveOrRequireCategory(orgId, {
            inventoryItemId: tableItem.itemId,
            itemName: tableItem.item?.name ?? null,
            explicitTaxCategoryId: tableItem.taxCategoryId ?? null,
            quantity: Number(tableItem.quantity),
            unitPrice: Number(tableItem.unitPrice),
          });
          await tx.tableOrderItem.update({
            where: { id: tableItem.id },
            data: {
              netAmount: snap.netAmount,
              taxAmount: snap.taxAmount,
              grossAmount: snap.grossAmount,
              taxRate: snap.rate,
              taxCategoryId: snap.categoryId,
              taxCategoryCode: snap.categoryCode,
              taxCategoryName: snap.categoryName,
              taxRuleId: snap.taxRuleId,
              taxRuleReason: snap.reasonText,
              needsReview: snap.needsReview,
            },
          });
        }
      }

      return tx.tableOrder.update({
        where: { id: orderId },
        data: { status: 'PAID', closedAt: new Date() },
      });
    });
  }

  async voidOrder(orderId: string, orgId: string) {
    const order = await this.prisma.db.tableOrder.findFirstOrThrow({
      where: { id: orderId, organizationId: orgId },
    });

    if (order.status !== 'OPEN') {
      throw new BadRequestException('Can only void OPEN orders');
    }

    return this.prisma.db.tableOrder.update({
      where: { id: orderId },
      data: { status: 'VOIDED', closedAt: new Date() },
    });
  }
}
