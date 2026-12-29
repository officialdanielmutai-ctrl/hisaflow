import { Injectable, BadRequestException, Optional } from '@nestjs/common';
import { PrismaService } from '../../infrastructure/prisma.service';
import { CreateTransactionDto, TransactionTypeDto } from './dto/create-transaction.dto';
import { AlertsService } from '../alerts/alerts.service';
import { CreditService } from '../finance/credit.service';
import { TaxResolutionService } from '../tax/tax-resolution.service';
import { KraLiteStatus } from '@prisma/client';
import { TransactionType } from '@prisma/client';
import { StockMovementService } from '../stock/stock-movement.service';
import { PackLevelsService } from '../stock/pack-levels.service';

export interface TransactionWithItem {
  id: string;
  type: string;
  quantity: number;
  note: string | null;
  createdAt: string;
  inventoryItem: {
    id: string;
    name: string;
    unit: string;
  };
}

@Injectable()
export class TransactionsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly alertsService: AlertsService,
    private readonly creditService: CreditService,
    @Optional() private readonly taxResolution?: TaxResolutionService,
    @Optional() private readonly stockMovement?: StockMovementService,
    @Optional() private readonly packLevels?: PackLevelsService,
  ) {}

  private async resolveSaleTaxSnapshot(
    organizationId: string,
    product: {
      id: string;
      name: string;
      category?: string | null;
      organization?: { businessType?: string | null } | null;
    },
    dto: CreateTransactionDto,
    unitPrice: number,
  ) {
    if (dto.type !== TransactionTypeDto.SALE || !this.taxResolution) {
      return {};
    }
    const [resolved, registration] = await Promise.all([
      this.taxResolution.resolveOrRequireCategory(organizationId, {
        inventoryItemId: product.id,
        itemName: product.name,
        itemCategory: product.category ?? null,
        vertical: product.organization?.businessType ?? null,
        explicitTaxCategoryId: dto.taxCategoryId ?? null,
        quantity: dto.quantity,
        unitPrice,
        pricesIncludeTax: dto.pricesIncludeTax,
      }),
      this.prisma.db.taxRegistration?.findUnique({
        where: { organizationId },
        select: { etimsMode: true },
      }) ?? Promise.resolve(null),
    ]);

    return {
      netAmount: resolved.netAmount,
      taxAmount: resolved.taxAmount,
      grossAmount: resolved.grossAmount,
      taxRate: resolved.rate,
      taxCategoryId: resolved.categoryId,
      taxCategoryCode: resolved.categoryCode,
      taxCategoryName: resolved.categoryName,
      taxRuleId: resolved.taxRuleId,
      taxRuleReason: resolved.reasonText,
      needsReview: resolved.needsReview,
      kraStatus: registration?.etimsMode === 'LITE' ? KraLiteStatus.PENDING_KRA : null,
    };
  }

  async create(
    dto: CreateTransactionDto,
    organizationId: string,
    actorContext?: { actorId: string; actorName: string; actorRole: string },
  ) {
    const product = await this.prisma.db.inventoryItem.findFirst({
      where: { id: dto.itemId, organizationId },
      include: {
        organization: { select: { businessType: true } },
        tieredPriceRules: { orderBy: { minQuantity: 'desc' } },
        recipeLines: { include: { ingredient: true } },
      }
    });

    if (!product) {
      throw new BadRequestException('Product not found');
    }

    const currentQty = Number(product.quantity);
    const isDeduction =
      dto.type === TransactionTypeDto.SALE ||
      dto.type === TransactionTypeDto.WASTAGE;

    // Layer 3: the cashier may enter a quantity in any pack level (box, can).
    // Everything below is in base units; the ledger keeps the entered count +
    // pack level id alongside the converted base quantity.
    let baseQuantity = dto.quantity;
    let packUnitPrice: number | null = null;
    if (dto.packLevelId) {
      if (!this.packLevels) {
        throw new Error('PackLevelsService is not available');
      }
      const { level, baseQuantity: unitsPerLevel } =
        await this.packLevels.resolveBaseQuantity(
          organizationId,
          dto.itemId,
          dto.packLevelId,
        );
      if (isDeduction && !level.canSell) {
        throw new BadRequestException('This pack level cannot be sold.');
      }
      if (!isDeduction && !level.canBuy) {
        throw new BadRequestException('This pack level cannot be bought.');
      }
      baseQuantity = Math.round(dto.quantity * unitsPerLevel * 1000) / 1000;
      if (level.sellingPrice !== null && level.sellingPrice !== undefined) {
        packUnitPrice = Number(level.sellingPrice) / unitsPerLevel;
      }
    }

    // Determine tiered selling price if applicable
    let appliedTierPrice: number | null = null;
    if (dto.type === TransactionTypeDto.SALE && product.tieredPriceRules && product.tieredPriceRules.length > 0) {
      const applicableRule = product.tieredPriceRules.find(r => Number(r.minQuantity) <= dto.quantity);
      if (applicableRule) {
        appliedTierPrice = Number(applicableRule.pricePerUnit);
      }
    }

    const stockMovement = this.stockMovement;
    if (!stockMovement) {
      throw new Error('StockMovementService is not available');
    }

    // Handle Restaurant composite deduction
    const isRestaurant = product.organization.businessType === 'RESTAURANT';
    if (isRestaurant && product.isComposite && isDeduction) {
      const ingredientNames: string[] = [];
      const sellingPrice = appliedTierPrice ?? Number(product.sellingPrice ?? 0);
      const amountTotal = sellingPrice > 0 ? sellingPrice * dto.quantity : 0;
      const taxSnapshot = await this.resolveSaleTaxSnapshot(
        organizationId,
        product,
        dto,
        sellingPrice,
      );
      let compositeCost = 0;

      const txRecord = await this.prisma.db.$transaction(async (tx) => {
        for (const recipeLine of product.recipeLines) {
          const qtyToDeduct = Number(recipeLine.quantityUsed) * dto.quantity;
          const ingredient = recipeLine.ingredient;
          ingredientNames.push(`${qtyToDeduct} ${ingredient.unit} of ${ingredient.name}`);
          compositeCost += Number(ingredient.costPrice ?? 0) * qtyToDeduct;

          await stockMovement.move(
            {
              organizationId,
              itemId: ingredient.id,
              type: dto.type as unknown as TransactionType,
              direction: 'out',
              quantity: qtyToDeduct,
              reason: `Used in ${dto.quantity} x ${product.name}`,
              actorId: actorContext?.actorId ?? null,
              source: 'manual',
              metadata: dto.metadata ?? undefined,
              unitCost: Number(ingredient.costPrice ?? 0),
              isEstimated: false,
            },
            tx,
          );
        }

        return tx.inventoryTransaction.create({
          data: {
            organizationId,
            itemId: dto.itemId,
            type: dto.type,
            quantityBefore: currentQty,
            quantityChange: 0,
            quantityAfter: currentQty,
            reason: dto.note ?? `Sold composite: deducted ${ingredientNames.join(', ')}`,
            actorId: actorContext?.actorId ?? null,
            source: dto.isCredit ? 'credit' : 'manual',
            clientName: dto.clientName ?? null,
            metadata: {
              ...dto.metadata,
              appliedTierPrice,
              compositeQuantity: dto.quantity,
              unitPrice: sellingPrice,
              amountTotal,
            },
            unitPrice: sellingPrice,
            unitCost: dto.quantity > 0 ? compositeCost / dto.quantity : null,
            netRevenue: Number((taxSnapshot as { netAmount?: unknown }).netAmount ?? amountTotal),
            costOfGoods: compositeCost,
            enteredQuantity: dto.quantity,
            isEstimated: false,
            ...taxSnapshot,
          },
        });
      });

      if (dto.isCredit && dto.type === TransactionTypeDto.SALE) {
        const clientName = dto.clientName ?? 'Unknown Client';
        this.creditService
          .createForTransaction(organizationId, txRecord.id, clientName, amountTotal, dto.dueDate, dto.creditNotes)
          .catch((e) => console.error('Credit record creation failed:', e));
      }

      this.alertsService.runAllChecks(organizationId).catch((e) =>
        console.error('Alert check failed after transaction:', e),
      );

      return { success: true, newQuantity: currentQty, isComposite: true };
    }

    // Handle Chemist batch deduction. Batch rows are lot metadata for FIFO
    // expiry tracking; `InventoryItem.quantity` stays the authoritative stock
    // level (checked above). Stock that was never attached to a batch (opening
    // stock, stock received through the generic purchase path) must not block
    // a sale the item ledger says is possible: deduct the batches that exist
    // FIFO and let the remainder come from the untracked item quantity.
    const isChemist = product.organization.businessType === 'CHEMIST';
    const isTrackedVariant = (product.trackingMode ?? 'NONE') !== 'NONE';
    const batchPlan: Array<{ id: string; quantity: number }> = [];
    if (isChemist && isDeduction && !isTrackedVariant) {
      const batches = await this.prisma.db.stockBatch.findMany({
        where: { organizationId, inventoryItemId: dto.itemId, quantity: { gt: 0 } },
        orderBy: { expiryDate: 'asc' },
      });

      let remainingToDeduct = dto.quantity;
      const batchDeductions: string[] = [];

      for (const batch of batches) {
        if (remainingToDeduct <= 0) break;
        const batchQty = Number(batch.quantity);
        const deductFromBatch = Math.min(batchQty, remainingToDeduct);
        
        batchDeductions.push(`${deductFromBatch} from batch ${batch.batchNumber}`);

        batchPlan.push({
          id: batch.id,
          quantity: batchQty - deductFromBatch,
        });
        remainingToDeduct -= deductFromBatch;
      }

      if (batchDeductions.length > 0) {
        const untracked = Math.max(0, remainingToDeduct);
        const detail = `${batchDeductions.join(', ')}${
          untracked > 0 ? `; ${untracked} ${product.unit} from untracked stock` : ''
        }`;
        dto.note = dto.note
          ? `${dto.note} (Deducted: ${detail})`
          : `Deducted: ${detail}`;
      }
    }

    const standardUnitPrice =
      appliedTierPrice ?? packUnitPrice ?? Number(product.sellingPrice ?? 0);
    const standardTaxSnapshot = await this.resolveSaleTaxSnapshot(
      organizationId,
      product,
      { ...dto, quantity: baseQuantity },
      standardUnitPrice,
    );

    const isSale = dto.type === TransactionTypeDto.SALE;
    const amountTotal = standardUnitPrice > 0 ? standardUnitPrice * baseQuantity : 0;
    const netRevenue = isSale
      ? Number((standardTaxSnapshot as { netAmount?: unknown }).netAmount ?? amountTotal)
      : undefined;
    const unitCostValue = Number(product.costPrice ?? 0);

    const movement = await this.prisma.db.$transaction(async (tx) => {
      for (const batch of batchPlan) {
        await tx.stockBatch.update({
          where: { id: batch.id },
          data: { quantity: batch.quantity },
        });
      }
      return stockMovement.move(
        {
          organizationId,
          itemId: dto.itemId,
          type: dto.type as unknown as TransactionType,
          direction: isDeduction ? 'out' : 'in',
          quantity: baseQuantity,
          reason: dto.note ?? null,
          actorId: actorContext?.actorId ?? null,
          source: dto.isCredit ? 'credit' : 'manual',
          clientName: dto.clientName ?? null,
          metadata: appliedTierPrice
            ? { ...dto.metadata, appliedTierPrice }
            : (dto.metadata ?? undefined),
          clientRequestId: dto.clientRequestId ?? null,
          enteredQuantity: dto.quantity,
          enteredPackLevelId: dto.packLevelId ?? null,
          unitPrice: isSale ? standardUnitPrice : undefined,
          unitCost: unitCostValue,
          netRevenue,
          costOfGoods: isSale
            ? Math.round(unitCostValue * baseQuantity * 100) / 100
            : undefined,
          isEstimated: false,
          extra: standardTaxSnapshot as Record<string, unknown>,
        },
        tx,
      );
    });
    const txRecord = movement.transaction;

    if (movement.replayed) {
      // A retried request: the first movement already ran all side effects.
      return { success: true, newQuantity: movement.newQuantity };
    }

    if (dto.isCredit && dto.type === TransactionTypeDto.SALE) {
      const clientName = dto.clientName ?? 'Unknown Client';

      this.creditService
        .createForTransaction(
          organizationId,
          txRecord.id,
          clientName,
          amountTotal,
          dto.dueDate,
          dto.creditNotes,
        )
        .catch((e) => console.error('Credit record creation failed:', e));
    }

    if (actorContext && actorContext.actorRole === 'STAFF') {
      const typeLabel = dto.type.toLowerCase();
      const qty = Math.abs(dto.quantity);
      const title = `${qty} ${product.name} ${typeLabel} reported by ${actorContext.actorName}`;

      this.prisma.db.alert
        .create({
          data: {
            organizationId,
            type: 'STAFF_ACTIVITY',
            severity: 'INFO',
            title,
            description: `${actorContext.actorName} reported a ${typeLabel} of ${qty} ${product.unit} of ${product.name}.`,
          },
        })
        .catch((e) => console.error('Staff activity alert creation failed:', e));
    }

    // Fire alert checks non-blocking so stock alerts update after every transaction
    this.alertsService.runAllChecks(organizationId).catch((e) =>
      console.error('Alert check failed after transaction:', e),
    );

    return { success: true, newQuantity: movement.newQuantity };
  }


  async findAll(
    organizationId: string,
    filters?: { itemId?: string; type?: string },
  ): Promise<TransactionWithItem[]> {
    const where: any = { organizationId };
    if (filters?.itemId) {
      where.itemId = filters.itemId;
    }
    if (filters?.type) {
      where.type = filters.type;
    }

    const transactions = await this.prisma.db.inventoryTransaction.findMany({
      where,
      orderBy: { createdAt: 'desc' },
      include: {
        item: {
          select: { id: true, name: true, unit: true },
        },
      },
    });
    return transactions.map((tx) => ({
      id: tx.id,
      type: tx.type,
      quantity: Number(tx.quantityChange),
      note: tx.reason,
      createdAt: tx.createdAt.toISOString(),
      inventoryItem: tx.item,
    }));
  }
}
