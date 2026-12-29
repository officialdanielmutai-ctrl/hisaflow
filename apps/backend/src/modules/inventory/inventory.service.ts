import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { PrismaService } from '../../infrastructure/prisma.service';
import { CreateProductDto } from './dto/create-product.dto';
import { UpdateProductDto, UpdateVariantDto } from './dto/update-product.dto';
import { StockStatus, CatalogSource, TransactionType, Prisma } from '@prisma/client';
import { matchInventoryProduct } from './inventory-matching';
import { StockMovementService } from '../stock/stock-movement.service';

/**
 * How long a barcode that both external providers missed is remembered before
 * asking again. Long enough that re-scanning an unknown local good does not
 * hammer the APIs; short enough that a product added to Open Food Facts later
 * is picked up within the hour.
 */
const MISSING_BARCODE_TTL_MS = 60 * 60 * 1000;
/** Keep the miss cache from growing without bound on a busy instance. */
const MISSING_BARCODE_MAX = 1000;

@Injectable()
export class InventoryService {
  private readonly missingBarcodes = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly stockMovement?: StockMovementService,
  ) {}

  async findAll(organizationId: string) {
    return this.prisma.db.product.findMany({
      where: { organizationId },
      orderBy: { name: 'asc' },
      include: {
        variants: {
          where: { isActive: true },
          include: {
            packaging: true,
          },
        },
      },
    });
  }

  private parseExpiryDate(raw: string | undefined): Date | undefined {
    if (!raw) return undefined;
    const parsed = new Date(raw);
    return Number.isNaN(parsed.getTime()) ? undefined : parsed;
  }

  async findByBarcode(barcode: string, organizationId: string) {
    const item = await this.prisma.db.inventoryItem.findFirst({
      where: {
        organizationId,
        barcode,
        isActive: true,
      },
      include: {
        product: true,
      },
    });

    if (!item) {
      throw new NotFoundException('Item with this barcode not found');
    }

    return item;
  }

  /**
   * Looks up a barcode this org hasn't seen before, in priority order:
   *   1. Our own cross-org catalog (fast, free, improves over time as any
   *      org creates products with barcodes - see upsertCatalogEntry).
   *   2. Open Food Facts (free, no key, food-focused, partial coverage).
   * Never throws - any miss at any stage resolves to null, so the caller
   * can always fall back to manual entry.
   */
  async lookupExternalProduct(barcode: string): Promise<{
    name: string | null;
    brand: string | null;
    category: string | null;
    unit: string | null;
    imageUrl: string | null;
    source: 'CATALOG' | 'OPEN_FOOD_FACTS' | 'UPC_ITEM_DB';
  } | null> {
    const catalogEntry = await this.prisma.db.productCatalogEntry.findUnique({
      where: { barcode },
    });

    if (catalogEntry) {
      // Fire-and-forget: another org's scan corroborates this entry.
      this.prisma.db.productCatalogEntry
        .update({
          where: { barcode },
          data: { confirmations: { increment: 1 } },
        })
        .catch((error) => console.error('Catalog confirmation bump failed:', error));

      return {
        name: catalogEntry.name,
        brand: catalogEntry.brand,
        category: catalogEntry.category,
        unit: catalogEntry.unit,
        imageUrl: catalogEntry.imageUrl,
        source: 'CATALOG',
      };
    }

    // A recent confirmed miss means we already asked; don't ask again yet.
    const missingUntil = this.missingBarcodes.get(barcode);
    if (missingUntil !== undefined) {
      if (missingUntil > Date.now()) return null;
      this.missingBarcodes.delete(barcode);
    }

    // Query both providers concurrently: the worst case becomes one provider
    // timeout (~4s) rather than two back-to-back (~8s). Open Food Facts wins
    // when both have the product because its food coverage is better.
    const [offResult, upcResult] = await Promise.all([
      this.lookupOpenFoodFacts(barcode),
      this.lookupUPCitemdb(barcode),
    ]);

    if (offResult) {
      // First hit for this barcode anywhere in HisaFlow - seed the catalog
      // so the next org (or this one, on a different item) skips the
      // external call entirely.
      await this.upsertCatalogEntry(barcode, {
        name: offResult.name!,
        brand: offResult.brand,
        category: offResult.category,
        unit: null,
        imageUrl: offResult.imageUrl,
        source: CatalogSource.OPEN_FOOD_FACTS,
      }).catch((error) => console.error('Catalog seed from Open Food Facts failed:', error));

      return { ...offResult, unit: null, source: 'OPEN_FOOD_FACTS' };
    }

    if (upcResult) {
      await this.upsertCatalogEntry(barcode, {
        name: upcResult.name!,
        brand: upcResult.brand,
        category: upcResult.category,
        unit: null,
        imageUrl: upcResult.imageUrl,
        source: CatalogSource.UPC_ITEM_DB,
      }).catch((error) => console.error('Catalog seed from UPCitemdb failed:', error));

      return { ...upcResult, unit: null, source: 'UPC_ITEM_DB' };
    }

    this.rememberMissingBarcode(barcode);
    return null;
  }

  private rememberMissingBarcode(barcode: string): void {
    if (this.missingBarcodes.size >= MISSING_BARCODE_MAX) {
      this.missingBarcodes.clear();
    }
    this.missingBarcodes.set(barcode, Date.now() + MISSING_BARCODE_TTL_MS);
  }

  private async lookupOpenFoodFacts(barcode: string): Promise<{
    name: string | null;
    brand: string | null;
    category: string | null;
    imageUrl: string | null;
  } | null> {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4000);

      const response = await fetch(
        `https://world.openfoodfacts.org/api/v2/product/${encodeURIComponent(barcode)}.json?fields=product_name,brands,categories,image_front_url`,
        { signal: controller.signal },
      );
      clearTimeout(timeout);

      if (!response.ok) return null;

      const data = await response.json();
      if (data.status !== 1 || !data.product) return null;

      const product = data.product;
      const name: string | null = product.product_name || null;
      if (!name) return null;

      return {
        name,
        brand: product.brands ? product.brands.split(',')[0].trim() : null,
        category: product.categories ? product.categories.split(',')[0].trim() : null,
        imageUrl: product.image_front_url || null,
      };
    } catch (error) {
      console.error('Open Food Facts lookup failed:', error);
      return null;
    }
  }

  private async lookupUPCitemdb(barcode: string): Promise<{
    name: string | null;
    brand: string | null;
    category: string | null;
    imageUrl: string | null;
  } | null> {
    try {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 4000);

      const response = await fetch(`https://api.upcitemdb.com/prod/trial/lookup?upc=${encodeURIComponent(barcode)}`, {
        signal: controller.signal,
      });
      clearTimeout(timeout);

      if (!response.ok) return null;

      const data = await response.json();
      if (data.code !== 'OK' || !data.items || data.items.length === 0) return null;

      const item = data.items[0];
      const name: string | null = item.title || null;
      if (!name) return null;

      return {
        name,
        brand: item.brand || null,
        category: item.category || null,
        imageUrl: item.images && item.images.length > 0 ? item.images[0] : null,
      };
    } catch (error) {
      console.error('UPCitemdb lookup failed:', error);
      return null;
    }
  }

  /**
   * Records or corroborates a barcode -> product mapping in the shared
   * catalog. Called both when Open Food Facts resolves a barcode (see
   * above) and whenever this org creates a product with a barcode (see
   * create() below) - the latter is how manually-entered and OCR-derived
   * details end up helping every other org on a future scan. A human
   * (MANUAL/OCR) contribution overwrites an existing entry's details,
   * since it's more trustworthy than an unconfirmed external-API guess;
   * an OPEN_FOOD_FACTS contribution never overwrites an existing entry.
   */
  async upsertCatalogEntry(
    barcode: string,
    data: {
      name: string;
      brand?: string | null;
      category?: string | null;
      unit?: string | null;
      imageUrl?: string | null;
      source: CatalogSource;
    },
  ) {
    const existing = await this.prisma.db.productCatalogEntry.findUnique({
      where: { barcode },
    });

    if (!existing) {
      return this.prisma.db.productCatalogEntry.create({
        data: {
          barcode,
          name: data.name,
          brand: data.brand ?? null,
          category: data.category ?? null,
          unit: data.unit ?? null,
          imageUrl: data.imageUrl ?? null,
          source: data.source,
        },
      });
    }

    if (data.source === CatalogSource.OPEN_FOOD_FACTS || data.source === CatalogSource.UPC_ITEM_DB) {
      return this.prisma.db.productCatalogEntry.update({
        where: { barcode },
        data: { confirmations: { increment: 1 } },
      });
    }

    return this.prisma.db.productCatalogEntry.update({
      where: { barcode },
      data: {
        name: data.name,
        brand: data.brand ?? existing.brand,
        category: data.category ?? existing.category,
        unit: data.unit ?? existing.unit,
        source: data.source,
        confirmations: { increment: 1 },
      },
    });
  }

  async create(dto: CreateProductDto, organizationId: string) {
    let variantsData: any[] = [];
    if (dto.variants && dto.variants.length > 0) {
      variantsData = dto.variants;
    } else {
      variantsData = [
        {
          name: 'Default',
          unit: dto.unit || 'units',
          quantity: dto.quantity || 0,
          reorderThreshold: dto.reorderThreshold || 0,
          costPrice: dto.costPrice,
          sellingPrice: dto.sellingPrice,
        },
      ];
    }

    // Check if an existing product with a matching base name exists in this organization
    const existingProducts = await this.prisma.db.product.findMany({
      where: { organizationId },
      include: {
        variants: {
          where: { isActive: true },
          include: { packaging: true },
        },
      },
    });

    const match = matchInventoryProduct(dto.name, existingProducts);

    if (match.status === 'MATCH') {
      const targetProduct = match.matchedProduct;

      // Update product metadata if new details are provided
      if (dto.category && !targetProduct.category) {
        await this.prisma.db.product.update({
          where: { id: targetProduct.id },
          data: { category: dto.category },
        });
      }

      // Reconcile each variant into the existing product
      for (const v of variantsData) {
        const existingVariant = targetProduct.variants.find((ev: any) => {
          if (v.barcode && ev.barcode && v.barcode === ev.barcode) return true;
          if (v.unit && ev.unit && v.unit.toLowerCase() === ev.unit.toLowerCase()) {
            const vNameNorm = (v.name || '').toLowerCase();
            const evNameNorm = (ev.name || '').toLowerCase();
            return (
              vNameNorm === evNameNorm ||
              vNameNorm === 'default' ||
              evNameNorm === 'default' ||
              vNameNorm === dto.name.toLowerCase() ||
              evNameNorm === targetProduct.name.toLowerCase()
            );
          }
          return false;
        });

        if (existingVariant) {
          // Existing variant found: restock quantity and update prices/metadata
          const beforeQty = Number(existingVariant.quantity);
          const addedQty = Number(v.quantity || 0);
          const newQty = beforeQty + addedQty;
          const reorderThreshold =
            v.reorderThreshold !== undefined
              ? Number(v.reorderThreshold)
              : Number(existingVariant.reorderThreshold || 0);
          const status =
            newQty > reorderThreshold
              ? StockStatus.HEALTHY
              : newQty > 0
                ? StockStatus.LOW
                : StockStatus.OUT_OF_STOCK;

          const restockItemData = {
            reorderThreshold,
            status,
            ...(v.costPrice !== undefined && { costPrice: v.costPrice }),
            ...(v.sellingPrice !== undefined && { sellingPrice: v.sellingPrice }),
            ...(v.barcode && !existingVariant.barcode && { barcode: v.barcode }),
            ...(v.expiryDate && { expiryDate: this.parseExpiryDate(v.expiryDate) }),
            ...(v.batchNumber && { batchNumber: v.batchNumber }),
          };

          // If stock was added, log an inventory transaction so ledger matches
          if (addedQty > 0) {
            const stockMovement = this.stockMovement;
            if (!stockMovement) {
              throw new Error('StockMovementService is not available');
            }
            await stockMovement.move({
              organizationId,
              itemId: existingVariant.id,
              type: TransactionType.ADJUSTMENT,
              direction: 'in',
              quantity: addedQty,
              reason: 'Stock restock via inventory entry',
              source: 'manual',
              itemUpdates: restockItemData,
              isEstimated: false,
              enteredQuantity: addedQty,
            });
          } else {
            await this.prisma.db.inventoryItem.update({
              where: { id: existingVariant.id },
              data: restockItemData,
            });
          }

          // Merge any packaging units (new packaging formats under this variant)
          if (v.packaging && v.packaging.length > 0) {
            for (const p of v.packaging) {
              const existingPack = existingVariant.packaging?.find(
                (ep: any) => ep.name.toLowerCase() === p.name.toLowerCase(),
              );
              if (existingPack) {
                await this.prisma.db.packagingUnit.update({
                  where: { id: existingPack.id },
                  data: {
                    quantityPerUnit: p.quantityPerUnit,
                    ...(p.barcode && { barcode: p.barcode }),
                    ...(p.costPrice !== undefined && { costPrice: p.costPrice }),
                    ...(p.sellingPrice !== undefined && { sellingPrice: p.sellingPrice }),
                  },
                });
              } else {
                await this.prisma.db.packagingUnit.create({
                  data: {
                    variantId: existingVariant.id,
                    name: p.name,
                    quantityPerUnit: p.quantityPerUnit,
                    barcode: p.barcode,
                    costPrice: p.costPrice,
                    sellingPrice: p.sellingPrice,
                  },
                });
              }
            }
          }
        } else {
          // Variant is a new quantity format or new unit under the existing product
          const newQty = Number(v.quantity || 0);
          const reorderThreshold = Number(v.reorderThreshold || 0);
          const status =
            newQty > reorderThreshold
              ? StockStatus.HEALTHY
              : newQty > 0
                ? StockStatus.LOW
                : StockStatus.OUT_OF_STOCK;

          const createdFormat = await this.prisma.db.inventoryItem.create({
            data: {
              organization: { connect: { id: organizationId } },
              product: { connect: { id: targetProduct.id } },
              name: v.name || `${targetProduct.name} (${v.unit})`,
              unit: v.unit,
              measureValue: v.measureValue,
              measureUnit: v.measureUnit,
              quantity: 0,
              reorderThreshold,
              costPrice: v.costPrice,
              sellingPrice: v.sellingPrice,
              barcode: v.barcode,
              expiryDate: this.parseExpiryDate(v.expiryDate),
              batchNumber: v.batchNumber,
              taxCategoryId: v.taxCategoryId,
              itemClassificationCode: v.itemClassificationCode,
              packagingUnitCode: v.packagingUnitCode,
              quantityUnitCode: v.quantityUnitCode,
              originCountry: v.originCountry,
              productType: v.productType,
              status,
              isComposite: v.isComposite || false,
              recipeLines: {
                create:
                  v.recipeLines?.map((rl: any) => ({
                    ingredientId: rl.ingredientId,
                    quantityUsed: rl.quantityUsed,
                  })) || [],
              },
              packaging: {
                create:
                  v.packaging?.map((p: any) => ({
                    name: p.name,
                    quantityPerUnit: p.quantityPerUnit,
                    barcode: p.barcode,
                    costPrice: p.costPrice,
                    sellingPrice: p.sellingPrice,
                  })) || [],
              },
            },
            include: { packaging: true },
          });

          if (newQty > 0) {
            const stockMovement = this.stockMovement;
            if (!stockMovement) {
              throw new Error('StockMovementService is not available');
            }
            await stockMovement.move({
              organizationId,
              itemId: createdFormat.id,
              type: TransactionType.ADJUSTMENT,
              direction: 'in',
              quantity: newQty,
              reason: 'Opening stock for new inventory format',
              source: 'manual',
              enteredQuantity: newQty,
              isEstimated: false,
            });
          }
        }
      }

      // Upsert catalog entries for barcodes
      for (const v of variantsData) {
        if (!v.barcode || !v.name) continue;
        this.upsertCatalogEntry(v.barcode, {
          name: targetProduct.name,
          category: dto.category ?? targetProduct.category ?? null,
          unit: v.unit ?? null,
          source: v.catalogSource === 'OCR' ? CatalogSource.OCR : CatalogSource.MANUAL,
        }).catch((error) => console.error('Catalog contribution failed:', error));
      }

      // Return the updated product with all active variants and packaging
      return this.prisma.db.product.findUniqueOrThrow({
        where: { id: targetProduct.id },
        include: {
          variants: {
            where: { isActive: true },
            include: { packaging: true },
          },
        },
      });
    }

    const product = await this.prisma.db.product.create({
      data: {
        organizationId,
        name: dto.name,
        brand: dto.brand,
        category: dto.category,
        description: dto.description,
        variants: {
          create: variantsData.map((v) => ({
            organization: { connect: { id: organizationId } },
            name: v.name,
            unit: v.unit,
            measureValue: v.measureValue,
            measureUnit: v.measureUnit,
            quantity: 0,
            costPrice: v.costPrice,
            sellingPrice: v.sellingPrice,
            reorderThreshold: v.reorderThreshold || 0,
            status:
              (v.quantity || 0) > (v.reorderThreshold || 0)
                ? StockStatus.HEALTHY
                : (v.quantity || 0) > 0
                  ? StockStatus.LOW
                  : StockStatus.OUT_OF_STOCK,
            barcode: v.barcode,
            expiryDate: this.parseExpiryDate(v.expiryDate),
            batchNumber: v.batchNumber,
            taxCategoryId: v.taxCategoryId,
            itemClassificationCode: v.itemClassificationCode,
            packagingUnitCode: v.packagingUnitCode,
            quantityUnitCode: v.quantityUnitCode,
            originCountry: v.originCountry,
            productType: v.productType,
            isComposite: v.isComposite || false,
            recipeLines: {
              create:
                v.recipeLines?.map((rl: any) => ({
                  ingredientId: rl.ingredientId,
                  quantityUsed: rl.quantityUsed,
                })) || [],
            },
            packaging: {
              create:
                v.packaging?.map((p: any) => ({
                  name: p.name,
                  quantityPerUnit: p.quantityPerUnit,
                  barcode: p.barcode,
                  costPrice: p.costPrice,
                  sellingPrice: p.sellingPrice,
                })) || [],
            },
          })),
        },
      },
      include: { variants: { include: { packaging: true } } },
    });

    // Opening stock is recorded through the single stock writer (guarded
    // increment + ledger row) rather than being written directly at creation.
    const openingQuantities = variantsData.map((v) => Number(v.quantity || 0));
    const createdVariants = Array.isArray(product.variants) ? product.variants : [];
    if (createdVariants.some((_variant, index) => (openingQuantities[index] ?? 0) > 0)) {
      const stockMovement = this.stockMovement;
      if (!stockMovement) {
        throw new Error('StockMovementService is not available');
      }
      for (let index = 0; index < createdVariants.length; index += 1) {
        const initialQuantity = openingQuantities[index] ?? 0;
        if (initialQuantity <= 0) continue;
        await stockMovement.move({
          organizationId,
          itemId: createdVariants[index].id,
          type: TransactionType.ADJUSTMENT,
          direction: 'in',
          quantity: initialQuantity,
          reason: 'Opening stock for new inventory variant',
          source: 'manual',
          enteredQuantity: initialQuantity,
          isEstimated: false,
        });
      }
    }

    // Contribute barcode->product mappings to the shared catalog so other
    // orgs (or this org, on a different item) get an instant match later.
    // Fire-and-forget: never let a catalog write fail the actual create.
    for (const v of variantsData) {
      if (!v.barcode || !v.name) continue;
      this.upsertCatalogEntry(v.barcode, {
        name: v.name,
        category: dto.category ?? null,
        unit: v.unit ?? null,
        source: v.catalogSource === 'OCR' ? CatalogSource.OCR : CatalogSource.MANUAL,
      }).catch((error) => console.error('Catalog contribution failed:', error));
    }

    if (createdVariants.length === 0) return product;
    return {
      ...product,
      variants: createdVariants.map((variant, index) => ({
        ...variant,
        quantity: new Prisma.Decimal(openingQuantities[index] ?? Number(variant.quantity)),
      })),
    };
  }

  async addVariant(
    productId: string,
    variant: {
      name: string;
      unit: string;
      measureValue?: number;
      measureUnit?: string;
      quantity: number;
      reorderThreshold: number;
      costPrice?: number;
      sellingPrice?: number;
      barcode?: string;
      expiryDate?: string;
      batchNumber?: string;
      packaging?: Array<{
        name: string;
        quantityPerUnit: number;
        barcode?: string;
        costPrice?: number;
        sellingPrice?: number;
      }>;
    },
    organizationId: string,
    actorId?: string,
  ) {
    const product = await this.prisma.db.product.findFirst({
      where: { id: productId, organizationId },
      select: { id: true },
    });
    if (!product) {
      throw new NotFoundException('Product not found in this organization.');
    }

    const stockMovement = this.stockMovement;
    if (!stockMovement) {
      throw new Error('StockMovementService is not available');
    }
    const finalStatus =
      variant.quantity > variant.reorderThreshold
        ? StockStatus.HEALTHY
        : variant.quantity > 0
          ? StockStatus.LOW
          : StockStatus.OUT_OF_STOCK;

    const created = await this.prisma.db.inventoryItem.create({
      data: {
        organization: { connect: { id: organizationId } },
        product: { connect: { id: product.id } },
        name: variant.name,
        unit: variant.unit,
        measureValue: variant.measureValue,
        measureUnit: variant.measureUnit,
        quantity: 0,
        reorderThreshold: variant.reorderThreshold,
        costPrice: variant.costPrice,
        sellingPrice: variant.sellingPrice,
        barcode: variant.barcode,
        expiryDate: this.parseExpiryDate(variant.expiryDate),
        batchNumber: variant.batchNumber,
        status: finalStatus,
        packaging: {
          create: variant.packaging ?? [],
        },
      },
      include: { packaging: true },
    });

    if (variant.quantity > 0) {
      await stockMovement.move({
        organizationId,
        itemId: created.id,
        type: TransactionType.ADJUSTMENT,
        direction: 'in',
        quantity: variant.quantity,
        reason: 'Opening stock for new inventory variant',
        actorId: actorId ?? null,
        source: actorId ? 'assistant' : 'manual',
        enteredQuantity: variant.quantity,
        isEstimated: false,
      });
    }

    return { ...created, quantity: variant.quantity, status: finalStatus };
  }

  async update(id: string, dto: UpdateProductDto, organizationId: string) {
    const product = await this.prisma.db.product.findFirst({
      where: { id, organizationId },
    });

    if (!product) {
      throw new NotFoundException('Product not found');
    }

    return this.prisma.db.product.update({
      where: { id },
      data: {
        name: dto.name,
        category: dto.category,
        description: (dto as any).description,
      },
      include: { variants: { include: { packaging: true } } },
    });
  }

  async updateVariant(variantId: string, dto: UpdateVariantDto, organizationId: string, actorId?: string) {
    const variant = await this.prisma.db.inventoryItem.findFirst({
      where: { id: variantId, organizationId },
    });

    if (!variant) {
      throw new NotFoundException('Variant not found');
    }

    const beforeQty = Number(variant.quantity);
    const newQty = dto.quantity !== undefined ? dto.quantity : beforeQty;
    const newThreshold = dto.reorderThreshold !== undefined ? dto.reorderThreshold : Number(variant.reorderThreshold);
    const status: StockStatus =
      newQty > newThreshold ? StockStatus.HEALTHY : newQty > 0 ? StockStatus.LOW : StockStatus.OUT_OF_STOCK;

    const itemData: Record<string, unknown> = {
      name: dto.name,
      unit: dto.unit,
      measureValue: dto.measureValue,
      measureUnit: dto.measureUnit,
      reorderThreshold: dto.reorderThreshold,
      costPrice: dto.costPrice,
      sellingPrice: dto.sellingPrice,
      barcode: dto.barcode,
      expiryDate: dto.expiryDate === undefined ? undefined : this.parseExpiryDate(dto.expiryDate),
      batchNumber: dto.batchNumber,
      taxCategoryId: dto.taxCategoryId,
      itemClassificationCode: dto.itemClassificationCode,
      packagingUnitCode: dto.packagingUnitCode,
      quantityUnitCode: dto.quantityUnitCode,
      originCountry: dto.originCountry,
      productType: dto.productType,
      status,
      ...(dto.packaging && {
        packaging: {
          deleteMany: {},
          create: dto.packaging,
        },
      }),
    };

    // A quantity edit is a stock movement, not a metadata edit. The movement
    // service locks the row and writes the ledger row in the same transaction
    // so the ledger and the projection can never disagree.
    if (dto.quantity === undefined || newQty === beforeQty) {
      return this.prisma.db.inventoryItem.update({
        where: { id: variantId },
        data: itemData,
        include: { packaging: true },
      });
    }

    const stockMovement = this.stockMovement;
    if (!stockMovement) {
      throw new Error('StockMovementService is not available');
    }
    await stockMovement.move({
      organizationId,
      itemId: variantId,
      type: TransactionType.ADJUSTMENT,
      direction: 'set',
      quantity: newQty,
      reason: 'Stock correction via item edit',
      actorId: actorId ?? null,
      source: 'manual',
      itemUpdates: itemData,
      enteredQuantity: newQty,
      isEstimated: false,
    });

    return this.prisma.db.inventoryItem.findFirst({
      where: { id: variantId, organizationId },
      include: { packaging: true },
    });
  }

  async addPackagingOption(
    variantId: string,
    packaging: {
      name: string;
      quantityPerUnit: number;
      barcode?: string;
      costPrice?: number;
      sellingPrice?: number;
    },
    organizationId: string,
  ) {
    const variant = await this.prisma.db.inventoryItem.findFirst({
      where: { id: variantId, organizationId, isActive: true },
      select: {
        id: true,
        packaging: { select: { name: true } },
      },
    });

    if (!variant) {
      throw new NotFoundException('Active inventory variant not found in this organization.');
    }

    if (variant.packaging.length >= 20) {
      throw new BadRequestException('This variant already has the maximum of 20 packaging options.');
    }

    if (variant.packaging.some((option) => option.name.trim().toLowerCase() === packaging.name.trim().toLowerCase())) {
      throw new BadRequestException('A packaging option with this name already exists for this variant.');
    }

    return this.prisma.db.inventoryItem.update({
      where: { id: variant.id },
      data: { packaging: { create: packaging } },
      include: { packaging: true },
    });
  }

  async deleteVariant(variantId: string, organizationId: string) {
    const variant = await this.prisma.db.inventoryItem.findFirst({
      where: { id: variantId, organizationId },
    });

    if (!variant) {
      throw new NotFoundException('Variant not found');
    }

    return this.prisma.db.inventoryItem.update({
      where: { id: variantId },
      data: { isActive: false },
    });
  }

  /**
   * Permanently removes a product and all of its variants from inventory.
   *
   * This is a HARD delete (unlike deleteVariant(), which archives). The stock
   * ledger is append-only, so a product with recorded stock movement, table
   * orders or recipe usage must not be erased: those cases are refused with a
   * clear conflict instead of silently destroying history. A product with no
   * such records is deleted in one transaction; its packaging, batches, price
   * tiers and composite recipe lines cascade with its variants.
   */
  async deleteProductPermanently(productId: string, organizationId: string) {
    const product = await this.prisma.db.product.findFirst({
      where: { id: productId, organizationId },
      include: { variants: { select: { id: true } } },
    });
    if (!product) {
      throw new NotFoundException('Product not found');
    }

    const variantIds = product.variants.map((variant) => variant.id);
    if (variantIds.length > 0) {
      const [inventoryHistory, tableOrderItems, recipeUses] = await Promise.all([
        this.prisma.db.inventoryTransaction.count({
          where: { organizationId, itemId: { in: variantIds } },
        }),
        this.prisma.db.tableOrderItem.count({
          where: { itemId: { in: variantIds } },
        }),
        this.prisma.db.recipeIngredient.count({
          where: { ingredientId: { in: variantIds } },
        }),
      ]);
      if (inventoryHistory + tableOrderItems + recipeUses > 0) {
        throw new ConflictException(
          `“${product.name}” has recorded stock history, so it cannot be permanently deleted. Archive the item instead to keep your records intact.`,
        );
      }
    }

    await this.prisma.db.$transaction(async (tx) => {
      if (variantIds.length > 0) {
        await tx.inventoryItem.deleteMany({
          where: { organizationId, id: { in: variantIds } },
        });
      }
      await tx.product.delete({ where: { id: product.id } });
    });

    return {
      deleted: true,
      productId: product.id,
      removedVariants: variantIds.length,
    };
  }
}
