import { NotFoundException } from '@nestjs/common';
import { CatalogSource, StockStatus, TransactionType } from '@prisma/client';
import { PrismaService } from '../../infrastructure/prisma.service';
import { InventoryService } from './inventory.service';
import { StockMovementService } from '../stock/stock-movement.service';
import { expectEveryCallScopedToOrg } from '../../test-utils/tenant-isolation';

const ORG = 'org_a';
const OTHER_ORG = 'org_b';

function build(
  opts: {
    catalog?: any;
    off?: any;
    upc?: any;
    productExists?: boolean;
    packaging?: Array<{ name: string }>;
    existingProducts?: any[];
  } = {},
) {
  const existingList = opts.existingProducts ?? [{ id: 'p1', organizationId: ORG, variants: [] }];
  const lockQuantity = Number(
    (existingList[0] as any)?.variants?.[0]?.quantity ?? 10,
  );
  const product = {
    findMany: jest.fn(async () => existingList),
    findFirst: jest.fn(async (args: any) =>
      args?.where?.organizationId !== ORG ? null : { id: 'p1', organizationId: ORG },
    ),
    findUniqueOrThrow: jest.fn(async ({ where }: any) => {
      const found = existingList.find((p: any) => p.id === where.id);
      return (
        found ?? {
          id: where.id,
          organizationId: ORG,
          name: 'Updated Product',
          variants: [],
        }
      );
    }),
    create: jest.fn(async ({ data }: any) => ({ id: 'p1', ...data })),
    update: jest.fn(async ({ where, data }: any) => ({
      id: where.id,
      ...data,
    })),
    delete: jest.fn(async ({ where }: any) => ({ id: where.id })),
  };
  const inventoryItem = {
    create: jest.fn(async ({ data }: any) => ({ id: 'v2', ...data })),
    findFirst: jest.fn(async (args: any) =>
      args?.where?.organizationId !== ORG
        ? null
        : {
            id: 'v1',
            organizationId: ORG,
            quantity: 10,
            reorderThreshold: 3,
            packaging: opts.packaging ?? [],
          },
    ),
    update: jest.fn(async ({ where, data }: any) => ({
      id: where.id,
      ...data,
    })),
    deleteMany: jest.fn(async () => ({ count: 0 })),
  };
  const packagingUnit = {
    create: jest.fn(async ({ data }: any) => ({ id: 'pack_1', ...data })),
    update: jest.fn(async ({ where, data }: any) => ({ id: where.id, ...data })),
  };
  const catalogEntry = {
    findUnique: jest.fn(async () => opts.catalog ?? null),
    update: jest.fn(async ({ where, data }: any) => ({
      barcode: where.barcode,
      ...data,
    })),
    create: jest.fn(async ({ data }: any) => ({ ...data })),
  };
  const inventoryTransaction = {
    create: jest.fn(async ({ data }: any) => ({ id: 'tx_1', ...data })),
    count: jest.fn(async () => 0),
  };
  const tableOrderItem = { count: jest.fn(async () => 0) };
  const recipeIngredient = { count: jest.fn(async () => 0) };
  const $transaction = jest.fn(async (arg: any) =>
    Array.isArray(arg) ? Promise.all(arg) : arg(db),
  );
  const variantQuantities = new Map<string, number>();
  for (const existingProduct of existingList as any[]) {
    for (const existingVariant of existingProduct.variants ?? []) {
      variantQuantities.set(existingVariant.id, Number(existingVariant.quantity));
    }
  }
  const $queryRaw = jest.fn(async (_strings: unknown, ...values: unknown[]) => {
    const itemId = String(values[0]);
    const quantity =
      itemId === 'v2' ? 0 : (variantQuantities.get(itemId) ?? lockQuantity);
    return [{ quantity: String(quantity) }];
  });
  const db: any = {
    product,
    inventoryItem,
    packagingUnit,
    productCatalogEntry: catalogEntry,
    inventoryTransaction,
    tableOrderItem,
    recipeIngredient,
    $queryRaw,
    $transaction,
  };
  const prisma = { db } as unknown as PrismaService;
  const service = new InventoryService(prisma, new StockMovementService(prisma));
  return {
    service,
    product,
    inventoryItem,
    packagingUnit,
    catalogEntry,
    inventoryTransaction,
    tableOrderItem,
    recipeIngredient,
    $transaction,
    $queryRaw,
  };
}

describe('InventoryService — listing and barcode lookup', () => {
  it('lists products for the org with only active variants', async () => {
    const { service, product } = build();

    await service.findAll(ORG);

    expect(product.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { organizationId: ORG },
        include: {
          variants: expect.objectContaining({
            where: { isActive: true },
            include: { packaging: true },
          }),
        },
      }),
    );
    expectEveryCallScopedToOrg(product.findMany, ORG);
  });

  it('throws NotFound for a barcode that is not in the calling org', async () => {
    const { service, inventoryItem } = build();

    await expect(service.findByBarcode('123456', OTHER_ORG)).rejects.toThrow(NotFoundException);
    expectEveryCallScopedToOrg(inventoryItem.findFirst, OTHER_ORG);
  });

  it('adds a packaging option without replacing existing options', async () => {
    const { service, inventoryItem } = build();

    await service.addPackagingOption(
      'v1',
      { name: 'Carton of 12', quantityPerUnit: 12 },
      ORG,
    );

    expect(inventoryItem.findFirst).toHaveBeenCalledWith({
      where: { id: 'v1', organizationId: ORG, isActive: true },
      select: { id: true, packaging: { select: { name: true } } },
    });
    expect(inventoryItem.update).toHaveBeenCalledWith({
      where: { id: 'v1' },
      data: { packaging: { create: { name: 'Carton of 12', quantityPerUnit: 12 } } },
      include: { packaging: true },
    });
  });

  it('rejects duplicate packaging names case-insensitively', async () => {
    const { service } = build({ packaging: [{ name: 'Carton of 12' }] });

    await expect(
      service.addPackagingOption('v1', { name: 'carton of 12', quantityPerUnit: 12 }, ORG),
    ).rejects.toThrow('already exists');
  });

  it('returns a catalog hit and bumps its confirmation count', async () => {
    const { service, catalogEntry } = build({
      catalog: {
        barcode: '111',
        name: 'Shared Sugar',
        brand: 'B',
        category: 'dry',
        unit: 'kg',
        imageUrl: null,
      },
    });

    const result = await service.lookupExternalProduct('111');

    expect(result).toMatchObject({ name: 'Shared Sugar', source: 'CATALOG' });
    expect(catalogEntry.update).toHaveBeenCalledWith({
      where: { barcode: '111' },
      data: { confirmations: { increment: 1 } },
    });
  });

  it('falls back to Open Food Facts and seeds the shared catalog', async () => {
    const { service, catalogEntry } = build();
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        status: 1,
        product: {
          product_name: 'Oat Milk',
          brands: 'Bio, Other',
          categories: 'Dairy, Plant',
          image_front_url: 'x',
        },
      }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const result = await service.lookupExternalProduct('222');

    expect(result).toMatchObject({
      name: 'Oat Milk',
      brand: 'Bio',
      category: 'Dairy',
      source: 'OPEN_FOOD_FACTS',
    });
    expect(catalogEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        barcode: '222',
        name: 'Oat Milk',
        source: CatalogSource.OPEN_FOOD_FACTS,
      }),
    });
  });

  it('returns null when both external providers miss', async () => {
    const { service } = build();
    global.fetch = jest.fn().mockResolvedValue({ ok: false }) as unknown as typeof fetch;

    await expect(service.lookupExternalProduct('333')).resolves.toBeNull();
  });

  it('remembers a confirmed miss so a repeated scan skips the external APIs', async () => {
    const { service } = build();
    const fetchMock = jest.fn().mockResolvedValue({ ok: false });
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(service.lookupExternalProduct('555')).resolves.toBeNull();
    const callsAfterFirst = fetchMock.mock.calls.length;
    expect(callsAfterFirst).toBeGreaterThan(0);

    await expect(service.lookupExternalProduct('555')).resolves.toBeNull();
    expect(fetchMock.mock.calls.length).toBe(callsAfterFirst);
  });
});

describe('InventoryService — shared catalog upsert', () => {
  it('creates an entry when the barcode is new', async () => {
    const { service, catalogEntry } = build();

    await service.upsertCatalogEntry('444', {
      name: 'New Thing',
      source: CatalogSource.MANUAL,
    });

    expect(catalogEntry.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        barcode: '444',
        name: 'New Thing',
        source: CatalogSource.MANUAL,
      }),
    });
  });

  it('never overwrites an existing entry from an external provider', async () => {
    const { service, catalogEntry } = build({
      catalog: { barcode: '444', name: 'Trusted' },
    });

    await service.upsertCatalogEntry('444', {
      name: 'External Guess',
      source: CatalogSource.OPEN_FOOD_FACTS,
    });

    expect(catalogEntry.update).toHaveBeenCalledWith({
      where: { barcode: '444' },
      data: { confirmations: { increment: 1 } },
    });
  });

  it('lets a manual contribution overwrite the name of an existing entry', async () => {
    const { service, catalogEntry } = build({
      catalog: { barcode: '444', name: 'Old', brand: 'X' },
    });

    await service.upsertCatalogEntry('444', {
      name: 'Corrected',
      brand: null,
      source: CatalogSource.MANUAL,
    });

    const data = catalogEntry.update.mock.calls[0][0].data;
    expect(data.name).toBe('Corrected');
    expect(data.source).toBe(CatalogSource.MANUAL);
  });
});

describe('InventoryService — variants and stock status', () => {
  it('adds an independently tracked variant only to a product in the same org', async () => {
    const { service, product, inventoryItem, inventoryTransaction } = build();

    await service.addVariant(
      'p1',
      {
        name: '5 kg bag',
        unit: 'bag',
        measureValue: 5,
        measureUnit: 'kg',
        quantity: 4,
        reorderThreshold: 1,
        sellingPrice: 300,
      },
      ORG,
      'user_1',
    );

    expect(product.findFirst).toHaveBeenCalledWith({
      where: { id: 'p1', organizationId: ORG },
      select: { id: true },
    });
    expect(inventoryItem.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          product: { connect: { id: 'p1' } },
          name: '5 kg bag',
          quantity: 0,
          status: StockStatus.HEALTHY,
        }),
        include: { packaging: true },
      }),
    );
    expect(inventoryTransaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        organizationId: ORG,
        itemId: 'v2',
        type: TransactionType.ADJUSTMENT,
        quantityBefore: 0,
        quantityChange: 4,
        quantityAfter: 4,
        reason: 'Opening stock for new inventory variant',
        actorId: 'user_1',
        source: 'assistant',
      }),
    });
  });

  it('refuses to add a variant to a product in another org', async () => {
    const { service, inventoryItem } = build();

    await expect(
      service.addVariant(
        'p1',
        {
          name: '5 kg bag',
          unit: 'bag',
          quantity: 0,
          reorderThreshold: 0,
        },
        OTHER_ORG,
      ),
    ).rejects.toThrow(NotFoundException);
    expect(inventoryItem.create).not.toHaveBeenCalled();
  });

  it('derives HEALTHY / LOW / OUT_OF_STOCK on the default variant', async () => {
    const { service, product } = build();

    await service.create({ name: 'Sugar', unit: 'kg', quantity: 5, reorderThreshold: 3 }, ORG);
    await service.create({ name: 'Salt', unit: 'kg', quantity: 2, reorderThreshold: 3 }, ORG);
    await service.create({ name: 'Oil', unit: 'ltr', quantity: 0 }, ORG);

    const statuses = product.create.mock.calls.map((call) => call[0].data.variants.create[0].status);
    expect(statuses).toEqual([StockStatus.HEALTHY, StockStatus.LOW, StockStatus.OUT_OF_STOCK]);
  });

  it('re-computes status when a variant quantity is edited', async () => {
    const { service, inventoryItem } = build();

    await service.updateVariant('v1', { quantity: 0 }, ORG);
    expect(inventoryItem.update.mock.calls[0][0].data.status).toBe(StockStatus.OUT_OF_STOCK);

    await service.updateVariant('v1', { quantity: 99 }, ORG);
    expect(inventoryItem.update.mock.calls[1][0].data.status).toBe(StockStatus.HEALTHY);
  });

  it('updates the reorder threshold and recalculates low-stock status', async () => {
    const { service, inventoryItem } = build();

    await service.updateVariant('v1', { reorderThreshold: 10 }, ORG);

    expect(inventoryItem.update.mock.calls[0][0].data).toMatchObject({
      reorderThreshold: 10,
      status: StockStatus.LOW,
    });
  });

  it('writes an ADJUSTMENT ledger row for a stock correction', async () => {
    const { service, inventoryItem, inventoryTransaction, $transaction } = build();

    await service.updateVariant('v1', { quantity: 4 }, ORG, 'user_1');

    expect($transaction).toHaveBeenCalledTimes(1);
    expect(inventoryItem.update.mock.calls[0][0].data.quantity).toBe(4);
    expect(inventoryTransaction.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        organizationId: ORG,
        itemId: 'v1',
        type: TransactionType.ADJUSTMENT,
        quantityBefore: 10,
        quantityChange: -6,
        quantityAfter: 4,
        actorId: 'user_1',
      }),
    });
  });

  it('does not write a ledger row for a metadata-only edit', async () => {
    const { service, inventoryTransaction, $transaction } = build();

    await service.updateVariant('v1', { name: 'Renamed' }, ORG);

    expect($transaction).not.toHaveBeenCalled();
    expect(inventoryTransaction.create).not.toHaveBeenCalled();
  });

  it('refuses to edit a variant in another org', async () => {
    const { service, inventoryItem } = build();

    await expect(service.updateVariant('v1', { quantity: 1 }, OTHER_ORG)).rejects.toThrow(NotFoundException);
    expect(inventoryItem.update).not.toHaveBeenCalled();
  });

  it('soft-deletes a variant instead of removing the row', async () => {
    const { service, inventoryItem } = build();

    await service.deleteVariant('v1', ORG);

    expect(inventoryItem.update.mock.calls[0][0].data).toEqual({
      isActive: false,
    });
  });

  it('refuses to delete a variant in another org', async () => {
    const { service, inventoryItem } = build();

    await expect(service.deleteVariant('v1', OTHER_ORG)).rejects.toThrow(NotFoundException);
    expect(inventoryItem.update).not.toHaveBeenCalled();
  });

  describe('create() duplicate reconciliation & additive modifier handling', () => {
    const existingPanadol = {
      id: 'prod_panadol',
      name: 'Panadol',
      organizationId: ORG,
      category: 'Pharmaceuticals',
      variants: [
        {
          id: 'var_panadol_1',
          name: 'Default',
          unit: 'tablets',
          quantity: 50,
          reorderThreshold: 10,
          costPrice: 5,
          sellingPrice: 10,
          packaging: [],
        },
      ],
    };

    it('updates existing product and restocks variant when recording matching name "panadol"', async () => {
      const { service, product, inventoryItem, inventoryTransaction } = build({
        existingProducts: [existingPanadol],
      });

      const result = await service.create(
        {
          name: 'panadol',
          unit: 'tablets',
          quantity: 30,
          costPrice: 6,
          sellingPrice: 12,
        },
        ORG,
      );

      // Must NOT create a new product slot
      expect(product.create).not.toHaveBeenCalled();

      // Must update the existing variant quantity (50 + 30 = 80)
      expect(inventoryItem.update).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'var_panadol_1' },
          data: expect.objectContaining({
            quantity: 80,
            costPrice: 6,
            sellingPrice: 12,
            status: StockStatus.HEALTHY,
          }),
        }),
      );

      // Must record an adjustment ledger transaction for restock
      expect(inventoryTransaction.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            organizationId: ORG,
            itemId: 'var_panadol_1',
            quantityBefore: 50,
            quantityChange: 30,
            quantityAfter: 80,
          }),
        }),
      );
    });

    it('creates a new product slot when additive modifier is present ("Panadol Extra")', async () => {
      const { service, product } = build({
        existingProducts: [existingPanadol],
      });

      await service.create(
        {
          name: 'Panadol Extra',
          unit: 'tablets',
          quantity: 20,
        },
        ORG,
      );

      // Must create a new distinct product slot because of "Extra"
      expect(product.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            name: 'Panadol Extra',
          }),
        }),
      );
    });

    it('attaches a new quantity format / variant under the same inventory product', async () => {
      const { service, product, inventoryItem } = build({
        existingProducts: [existingPanadol],
      });

      await service.create(
        {
          name: 'Panadol',
          variants: [
            {
              name: 'Box of 100',
              unit: 'box',
              quantity: 10,
              reorderThreshold: 2,
              costPrice: 500,
              sellingPrice: 800,
            },
          ],
        },
        ORG,
      );

      // Product is NOT duplicated
      expect(product.create).not.toHaveBeenCalled();

      // New format variant is created attached to the existing product
      expect(inventoryItem.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            product: { connect: { id: 'prod_panadol' } },
            name: 'Box of 100',
            unit: 'box',
            quantity: 0,
          }),
        }),
      );
    });
  });
});

describe('InventoryService — permanent product deletion', () => {
  function productWithVariants() {
    return {
      id: 'p1',
      name: 'Sugar',
      organizationId: ORG,
      variants: [{ id: 'v1' }, { id: 'v2' }],
    };
  }

  it('hard-deletes a product and its variants when there is no recorded history', async () => {
    const { service, product, inventoryTransaction, $transaction } = build();
    product.findFirst.mockResolvedValue(productWithVariants());
    const tx = {
      inventoryItem: { deleteMany: jest.fn(async () => ({ count: 2 })) },
      product: { delete: jest.fn(async () => ({ id: 'p1' })) },
    };
    $transaction.mockImplementation(async (arg: any) => arg(tx));

    const result = await service.deleteProductPermanently('p1', ORG);

    expect(result).toEqual({ deleted: true, productId: 'p1', removedVariants: 2 });
    expect(inventoryTransaction.count).toHaveBeenCalledWith({
      where: { organizationId: ORG, itemId: { in: ['v1', 'v2'] } },
    });
    expect(tx.inventoryItem.deleteMany).toHaveBeenCalledWith({
      where: { organizationId: ORG, id: { in: ['v1', 'v2'] } },
    });
    expect(tx.product.delete).toHaveBeenCalledWith({ where: { id: 'p1' } });
  });

  it('refuses a permanent delete when the item has stock or sales history', async () => {
    const { service, product, inventoryTransaction, $transaction } = build();
    product.findFirst.mockResolvedValue(productWithVariants());
    inventoryTransaction.count.mockResolvedValue(2);

    await expect(service.deleteProductPermanently('p1', ORG)).rejects.toThrow(
      /recorded stock history/,
    );
    expect($transaction).not.toHaveBeenCalled();
  });

  it('refuses a permanent delete when the item is on a table order or used in a recipe', async () => {
    for (const blocker of ['tableOrderItem', 'recipeIngredient'] as const) {
      const { service, product, tableOrderItem, recipeIngredient, $transaction } =
        build();
      product.findFirst.mockResolvedValue(productWithVariants());
      (blocker === 'tableOrderItem' ? tableOrderItem : recipeIngredient).count.mockResolvedValue(1);

      await expect(service.deleteProductPermanently('p1', ORG)).rejects.toThrow(
        /recorded stock history/,
      );
      expect($transaction).not.toHaveBeenCalled();
    }
  });

  it('is tenant scoped: another organisation cannot delete the product', async () => {
    const { service, $transaction } = build();

    await expect(service.deleteProductPermanently('p1', OTHER_ORG)).rejects.toThrow(
      NotFoundException,
    );
    expect($transaction).not.toHaveBeenCalled();
  });
});
