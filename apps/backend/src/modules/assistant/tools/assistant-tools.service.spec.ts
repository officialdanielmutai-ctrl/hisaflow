import { BadRequestException } from '@nestjs/common';
import { AssistantToolsService } from './assistant-tools.service';
import { EntityResolutionService } from '../resolution/entity-resolution.service';
import { AppRole } from '../../../core/decorators/roles.decorator';
import type { ToolContext, ToolDefinition } from '../tool.types';

const CTX = {
  organizationId: 'org_1',
  userId: 'user_1',
  role: AppRole.OWNER,
  businessType: 'DUKA',
  tier: 'SOLO',
  isImpersonated: false,
} satisfies ToolContext;

function inRange(value: unknown, range?: { gte?: Date; lte?: Date }): boolean {
  if (!(value instanceof Date) || !range) return true;
  if (range.gte && value < range.gte) return false;
  if (range.lte && value > range.lte) return false;
  return true;
}

interface BuildOptions {
  items?: Array<Record<string, unknown>>;
  products?: Array<Record<string, unknown>>;
  transactions?: Array<Record<string, unknown>>;
  businessTransactions?: Array<Record<string, unknown>>;
  credits?: Array<Record<string, unknown>>;
  alerts?: Array<Record<string, unknown>>;
  taxRecords?: Array<Record<string, unknown>>;
  taxRegistration?: Record<string, unknown> | null;
  members?: Array<Record<string, unknown>>;
  notesList?: Array<Record<string, unknown>>;
}

function build(options: BuildOptions = {}) {
  const items = options.items ?? [];
  const inventoryTransactions = options.transactions ?? [];
  const businessTxRecords = options.businessTransactions ?? [];
  const credits = options.credits ?? [];
  const alerts = options.alerts ?? [];
  const taxRecords = options.taxRecords ?? [];
  const members = options.members ?? [];
  const notesList = options.notesList ?? [];
  const db = {
    product: {
      findMany: jest.fn(async () => options.products ?? []),
    },
    inventoryItem: {
      findMany: jest.fn(async () => items),
      findFirst: jest.fn(async () => items[0] ?? null),
    },
    inventoryTransaction: {
      findMany: jest.fn(
        async (query: {
          where?: {
            type?: string;
            itemId?: string;
            createdAt?: { gte?: Date; lte?: Date };
          };
        }) =>
          inventoryTransactions.filter((tx) => {
            const where = query?.where ?? {};
            if (where.type && tx.type !== where.type) return false;
            if (where.itemId && tx.itemId !== where.itemId) return false;
            return inRange(tx.createdAt, where.createdAt);
          }),
      ),
    },
    businessTransaction: {
      findMany: jest.fn(async (query: { where?: { type?: string; date?: { gte?: Date; lte?: Date } } }) =>
        businessTxRecords.filter((tx) => {
          const where = query?.where ?? {};
          if (where.type && tx.type !== where.type) return false;
          return inRange(tx.date, where.date);
        }),
      ),
    },
    creditRecord: {
      findMany: jest.fn(async () => credits),
    },
    alert: {
      findMany: jest.fn(async () => alerts.filter((alert) => alert.status === 'UNRESOLVED')),
      findFirst: jest.fn(
        async (query: { where?: { id?: string } }) => alerts.find((alert) => alert.id === query?.where?.id) ?? null,
      ),
      count: jest.fn(async () => alerts.filter((alert) => alert.status === 'UNRESOLVED').length),
    },
    taxInvoiceRecord: {
      findMany: jest.fn(async (query: { where?: { createdAt?: { gte?: Date; lte?: Date } } }) =>
        taxRecords.filter((record) => inRange(record.createdAt, query?.where?.createdAt)),
      ),
    },
    taxRegistration: {
      findUnique: jest.fn(async () => options.taxRegistration ?? null),
    },
    orgMembership: {
      findMany: jest.fn(async () => members),
    },
  };
  const notes = {
    create: jest.fn(async () => ({ id: 'note_1' })),
    findAll: jest.fn(async () => notesList),
  };
  const transactions = { create: jest.fn(async () => ({ id: 'tx_1' })) };
  const inventory = {
    create: jest.fn(async () => ({ id: 'product_1' })),
    addVariant: jest.fn(async () => ({ id: 'variant_1' })),
    addPackagingOption: jest.fn(async () => ({ id: 'i1' })),
    updateVariant: jest.fn(async () => ({ id: 'i1' })),
    deleteVariant: jest.fn(async () => ({ id: 'i1', isActive: false })),
  };
  const comms = {
    assertConsent: jest.fn(async () => undefined),
    send: jest.fn(async () => ({ status: 'MOCKED', recipient: 'x' })),
  };
  const unsupported = { record: jest.fn(async () => ({ recorded: true })) };
  const finance = {
    getBreakdown: jest.fn(async () => ({
      businessType: 'DUKA',
      revenue: 1000,
      cogs: 400,
      grossProfit: 600,
      grossMarginPct: 60,
      otherIncome: 50,
      operatingExpenses: 200,
      maintenanceCosts: 0,
      netProfit: 450,
      netMarginPct: 42.9,
      dailyTrend: [],
      expensesByCategory: [],
      breakdowns: [],
      leaks: [],
    })),
  };
  const financeSearch = {
    search: jest.fn(async () => ({
      businessType: 'DUKA',
      period: 'rolling30',
      totalMatched: 1,
      results: [
        {
          id: 'revenue:revenue-source:Sugar',
          type: 'REVENUE',
          label: 'Sugar',
          subtitle: 'Revenue by commodity',
          amount: 300,
          sharePct: 30,
          detail: null,
        },
      ],
    })),
  };
  const businessTransactions = {
    createBusinessTransaction: jest.fn(async () => ({ id: 'business_1' })),
  };
  const alertsService = {
    resolveAlert: jest.fn(async () => ({ id: 'a1', status: 'RESOLVED' })),
    resolveAllAlerts: jest.fn(async () => ({ resolved: 1 })),
  };
  const resolution = new EntityResolutionService({ db } as never);
  const service = new AssistantToolsService(
    { db } as never,
    inventory as never,
    notes as never,
    transactions as never,
    comms as never,
    unsupported as never,
    finance as never,
    financeSearch as never,
    businessTransactions as never,
    alertsService as never,
    resolution as never,
  );
  const byName = (name: string): ToolDefinition => {
    const tool = service.all().find((entry) => entry.name === name);
    if (!tool) throw new Error(`missing tool ${name}`);
    return tool;
  };
  return {
    service,
    db,
    inventory,
    notes,
    transactions,
    comms,
    unsupported,
    finance,
    financeSearch,
    businessTransactions,
    alertsService,
    byName,
  };
}

describe('AssistantToolsService.get_low_stock', () => {
  it('scopes the query to the organization and returns only low items', async () => {
    const { byName, db } = build({
      items: [
        {
          id: 'i1',
          name: 'Default',
          product: { name: 'Maize flour' },
          unit: 'kg',
          quantity: 2,
          reorderThreshold: 5,
        },
        {
          id: 'i2',
          name: 'Sugar',
          unit: 'kg',
          quantity: 20,
          reorderThreshold: 5,
        },
      ],
    });
    const tool = byName('get_low_stock');

    const result = await tool.execute?.({ limit: 10 }, CTX);

    expect(db.inventoryItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { organizationId: 'org_1', isActive: true },
      }),
    );
    expect(result).toEqual([
      {
        id: 'i1',
        name: 'Maize flour',
        unit: 'kg',
        quantity: 2,
        reorderThreshold: 5,
      },
    ]);
  });
});

describe('AssistantToolsService.list_inventory', () => {
  it('scopes the query, numbers the prices and preserves nulls', async () => {
    const { byName, db } = build({
      items: [
        {
          id: 'i1',
          name: 'Default',
          product: { name: 'Maize flour' },
          unit: 'kg',
          quantity: 2,
          reorderThreshold: 5,
          costPrice: '120',
          sellingPrice: null,
        },
      ],
    });
    const tool = byName('list_inventory');

    const result = await tool.execute?.({ limit: 20 }, CTX);

    expect(db.inventoryItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { organizationId: 'org_1', isActive: true },
      }),
    );
    expect(result).toEqual([
      {
        id: 'i1',
        name: 'Maize flour',
        unit: 'kg',
        quantity: 2,
        reorderThreshold: 5,
        costPrice: 120,
        sellingPrice: null,
      },
    ]);
  });

  it('uses the parent product name instead of the default variant label', async () => {
    const { byName } = build({
      items: [
        {
          id: 'i1',
          name: 'Default',
          product: { name: 'Sugar' },
          unit: 'kg bag',
          quantity: 10,
          reorderThreshold: 0,
          costPrice: null,
          sellingPrice: 120,
        },
      ],
    });

    await expect(byName('list_inventory').execute?.({}, CTX)).resolves.toEqual([
      {
        id: 'i1',
        name: 'Sugar',
        unit: 'kg bag',
        quantity: 10,
        reorderThreshold: 0,
        costPrice: null,
        sellingPrice: 120,
      },
    ]);
  });

  it('returns an empty list for an organization with no inventory', async () => {
    const { byName } = build({ items: [] });
    const tool = byName('list_inventory');

    await expect(tool.execute?.({}, CTX)).resolves.toEqual([]);
  });
});

describe('AssistantToolsService.search_inventory', () => {
  it('matches by parent product name and returns the product label', async () => {
    const { byName, db } = build({
      items: [
        {
          id: 'i1',
          name: 'Default',
          product: { name: 'Sugar' },
          unit: 'kg bag',
          quantity: 10,
        },
      ],
    });

    const result = await byName('search_inventory').execute?.({ query: 'Sugar' }, CTX);

    expect(db.inventoryItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          organizationId: 'org_1',
          isActive: true,
          OR: expect.arrayContaining([
            expect.objectContaining({
              product: {
                is: { name: { contains: 'Sugar', mode: 'insensitive' } },
              },
            }),
          ]),
        }),
      }),
    );
    expect(result).toEqual([{ id: 'i1', name: 'Sugar', unit: 'kg bag', quantity: 10 }]);
  });
});

describe('AssistantToolsService.create_note', () => {
  it('validates and summarises without committing', async () => {
    const { byName, notes } = build();
    const tool = byName('create_note');

    const draft = await tool.buildProposal?.({ title: '  Restock  ' }, CTX);

    expect(draft?.args).toEqual({
      title: 'Restock',
      content: undefined,
      importance: 'MEDIUM',
    });
    expect(draft?.summary).toContain('Restock');
    expect(notes.create).not.toHaveBeenCalled();
  });

  it('rejects an empty title', () => {
    const { byName } = build();
    const tool = byName('create_note');
    expect(() => tool.buildProposal?.({ title: '   ' }, CTX)).toThrow(BadRequestException);
  });

  it('commits through NotesService with the server identity', async () => {
    const { byName, notes } = build();
    const tool = byName('create_note');

    await tool.commit?.({ title: 'Restock', importance: 'HIGH' }, CTX);

    expect(notes.create).toHaveBeenCalledWith('org_1', 'user_1', {
      title: 'Restock',
      content: undefined,
      importance: 'HIGH',
    });
  });

  it('derives a title from the body when the model omits one', async () => {
    const { byName, notes } = build();
    const tool = byName('create_note');

    const draft = await tool.buildProposal?.({ content: 'Call the plumber tomorrow\nAlso check the water tank' }, CTX);

    expect(draft?.args.title).toBe('Call the plumber tomorrow');
    expect(draft?.args.content).toContain('Also check the water tank');
    expect(notes.create).not.toHaveBeenCalled();
  });

  it('accepts "text" as an alias for the note body', async () => {
    const { byName } = build();
    const tool = byName('create_note');

    const draft = await tool.buildProposal?.({ text: 'Pay rent' }, CTX);

    expect(draft?.args).toMatchObject({
      title: 'Pay rent',
      content: 'Pay rent',
    });
  });

  it('normalises an optional due date and carries it to NotesService', async () => {
    const { byName, notes } = build();
    const tool = byName('create_note');

    const draft = await tool.buildProposal?.({ title: 'Call plumber', dueDate: '2026-10-20T09:00:00Z' }, CTX);
    expect(draft?.args.dueDate).toBe('2026-10-20T09:00:00.000Z');

    await tool.commit?.({ title: 'Call plumber', dueDate: '2026-10-20T09:00:00Z' }, CTX);
    expect(notes.create).toHaveBeenCalledWith(
      'org_1',
      'user_1',
      expect.objectContaining({ dueDate: '2026-10-20T09:00:00.000Z' }),
    );
  });
});

describe('AssistantToolsService.record_sale', () => {
  it('scopes the item lookup and computes a before/after diff', async () => {
    const { byName, db } = build({
      items: [{ id: 'i1', name: 'Maize flour', unit: 'kg', quantity: 20 }],
    });
    const tool = byName('record_sale');

    const draft = await tool.buildProposal?.({ itemId: 'i1', quantity: 3 }, CTX);

    expect(db.inventoryItem.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: 'i1', organizationId: 'org_1' },
      }),
    );
    expect(draft?.args).toEqual({ itemId: 'i1', quantity: 3 });
    expect(draft?.diff).toEqual({
      item: 'Maize flour',
      quantity: { before: 20, after: 17 },
    });
  });

  it('resolves an exact product name to its sole active inventory variant', async () => {
    const { byName, db } = build({
      items: [
        {
          id: 'i1',
          name: 'Default',
          product: { name: 'Unga' },
          unit: '2 kg bag',
          quantity: 10,
        },
      ],
    });

    const draft = await byName('record_sale').buildProposal?.({ itemName: 'Unga', quantity: 3 }, CTX);

    expect(db.inventoryItem.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          organizationId: 'org_1',
          isActive: true,
        }),
      }),
    );
    expect(draft?.args).toEqual({ itemId: 'i1', quantity: 3 });
    expect(draft?.summary).toBe('Sell 3 2 kg bag of Unga');
  });

  it('asks for clarification when a product name matches multiple variants', async () => {
    const { byName } = build({
      items: [
        {
          id: 'i1',
          name: 'Default',
          product: { name: 'Unga' },
          unit: '2 kg bag',
          quantity: 10,
        },
        {
          id: 'i2',
          name: 'Default',
          product: { name: 'Unga' },
          unit: '5 kg bag',
          quantity: 4,
        },
      ],
    });

    await expect(byName('record_sale').buildProposal?.({ itemName: 'Unga', quantity: 1 }, CTX)).rejects.toThrow(
      'Ask which one to sell.',
    );
  });

  it('refuses an item outside the organization', async () => {
    const { byName } = build({ items: [] });
    const tool = byName('record_sale');
    await expect(tool.buildProposal?.({ itemId: 'other_org_item', quantity: 1 }, CTX)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('refuses to sell a composite menu item directly', async () => {
    const { byName } = build({
      items: [
        {
          id: 'i1',
          name: 'Biryani',
          unit: 'plate',
          quantity: 0,
          isComposite: true,
        },
      ],
    });
    await expect(byName('record_sale').buildProposal?.({ itemId: 'i1', quantity: 1 }, CTX)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('commits through TransactionsService as a SALE', async () => {
    const { byName, transactions } = build({
      items: [{ id: 'i1', name: 'Maize flour', unit: 'kg', quantity: 20 }],
    });
    const tool = byName('record_sale');

    await tool.commit?.({ itemId: 'i1', quantity: 3 }, CTX);

    expect(transactions.create).toHaveBeenCalledWith(
      { itemId: 'i1', type: 'SALE', quantity: 3 },
      'org_1',
      expect.objectContaining({
        actorId: 'user_1',
        actorRole: AppRole.OWNER,
      }),
    );
  });
});

describe('AssistantToolsService.record_purchase / record_wastage', () => {
  it('projects a purchase as an increase in quantity', async () => {
    const { byName } = build({
      items: [{ id: 'i1', name: 'Sugar', unit: 'kg', quantity: 10 }],
    });
    const draft = await byName('record_purchase').buildProposal?.({ itemId: 'i1', quantity: 5 }, CTX);

    expect(draft?.args).toEqual({ itemId: 'i1', quantity: 5 });
    expect(draft?.diff).toEqual({
      item: 'Sugar',
      quantity: { before: 10, after: 15 },
    });
  });

  it('records a wastage reason and projects a decrease', async () => {
    const { byName, transactions } = build({
      items: [{ id: 'i1', name: 'Milk', unit: 'l', quantity: 10 }],
    });
    const tool = byName('record_wastage');

    const draft = await tool.buildProposal?.({ itemId: 'i1', quantity: 2, wastageReason: 'expired' }, CTX);

    expect(draft?.args).toEqual({
      itemId: 'i1',
      quantity: 2,
      wastageReason: 'expired',
    });
    expect(draft?.diff).toEqual({
      item: 'Milk',
      quantity: { before: 10, after: 8 },
    });

    await tool.commit?.({ itemId: 'i1', quantity: 2, wastageReason: 'expired' }, CTX);
    expect(transactions.create).toHaveBeenCalledWith(
      { itemId: 'i1', type: 'WASTAGE', quantity: 2, note: 'expired' },
      'org_1',
      expect.objectContaining({ actorId: 'user_1' }),
    );
  });
});

describe('AssistantToolsService.create_inventory_item', () => {
  it('normalises the draft and commits through InventoryService', async () => {
    const { byName, inventory } = build();
    const tool = byName('create_inventory_item');

    const draft = await tool.buildProposal?.(
      {
        name: '  Cooking Oil ',
        quantity: 5,
        unit: 'litres',
        sellingPrice: 300,
      },
      CTX,
    );

    expect(draft?.args).toMatchObject({
      name: 'Cooking Oil',
      quantity: 5,
      unit: 'litres',
      sellingPrice: 300,
    });

    await tool.commit?.(draft?.args ?? {}, CTX);
    expect(inventory.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Cooking Oil',
        quantity: 5,
        unit: 'litres',
        sellingPrice: 300,
      }),
      'org_1',
    );
  });

  it('carries expiry and batch metadata on the variant when supplied', async () => {
    const { byName, inventory } = build();
    const tool = byName('create_inventory_item');

    const draft = await tool.buildProposal?.(
      {
        name: 'Amoxil',
        quantity: 10,
        unit: 'strips',
        batchNumber: 'B1',
        expiryDate: '2027-01-01',
      },
      CTX,
    );
    expect(draft?.args).toMatchObject({ batchNumber: 'B1' });

    await tool.commit?.(draft?.args ?? {}, CTX);
    expect(inventory.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Amoxil',
        variants: [
          expect.objectContaining({
            batchNumber: 'B1',
            expiryDate: expect.any(String),
          }),
        ],
      }),
      'org_1',
    );
  });

  it('creates multiple independent variants with their own stock and prices', async () => {
    const { byName, inventory } = build();
    const tool = byName('create_inventory_item');
    const draft = await tool.buildProposal?.(
      {
        name: 'Unga',
        category: 'Flour',
        variants: [
          {
            name: '2 kg bag',
            unit: 'bag',
            measureValue: 2,
            measureUnit: 'kg',
            quantity: 10,
            reorderThreshold: 2,
            costPrice: 100,
            sellingPrice: 130,
          },
          {
            name: '5 kg bag',
            unit: 'bag',
            measureValue: 5,
            measureUnit: 'kg',
            quantity: 4,
            reorderThreshold: 1,
            costPrice: 230,
            sellingPrice: 280,
          },
        ],
      },
      CTX,
    );

    expect(draft?.summary).toContain('2 variants');
    expect(draft?.args.variants).toHaveLength(2);
    await tool.commit?.(draft?.args ?? {}, CTX);
    expect(inventory.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Unga',
        category: 'Flour',
        variants: [
          expect.objectContaining({
            name: '2 kg bag',
            quantity: 10,
            sellingPrice: 130,
          }),
          expect.objectContaining({
            name: '5 kg bag',
            quantity: 4,
            sellingPrice: 280,
          }),
        ],
      }),
      'org_1',
    );
  });

  it('rejects duplicate variant names', () => {
    const { byName } = build();
    expect(() =>
      byName('create_inventory_item').buildProposal?.(
        {
          name: 'Unga',
          variants: [
            { name: '5 kg', unit: 'bag' },
            { name: '5 KG', unit: 'bag' },
          ],
        },
        CTX,
      ),
    ).toThrow('Variant names must be unique');
  });
});

describe('AssistantToolsService.add_inventory_variant', () => {
  it('resolves an org-scoped product and proposes a new stock variant', async () => {
    const { byName, db, inventory } = build({
      products: [{ id: 'product_1', name: 'Unga', variants: [] }],
    });
    const tool = byName('add_inventory_variant');
    const draft = await tool.buildProposal?.(
      {
        productName: 'Unga',
        name: '5 kg bag',
        unit: 'bag',
        measureValue: 5,
        measureUnit: 'kg',
        quantity: 0,
        reorderThreshold: 2,
        sellingPrice: 300,
        packaging: [{ name: 'Carton', quantityPerUnit: 6 }],
      },
      CTX,
    );

    expect(db.product.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          organizationId: 'org_1',
          name: { equals: 'Unga', mode: 'insensitive' },
        },
      }),
    );
    expect(draft?.summary).toContain('Add 5 kg bag variant to Unga');
    await tool.commit?.(draft?.args ?? {}, CTX);
    expect(inventory.addVariant).toHaveBeenCalledWith(
      'product_1',
      expect.objectContaining({
        name: '5 kg bag',
        unit: 'bag',
        measureValue: 5,
        measureUnit: 'kg',
        sellingPrice: 300,
        packaging: [expect.objectContaining({ name: 'Carton', quantityPerUnit: 6 })],
      }),
      'org_1',
      'user_1',
    );
  });

  it('does not propose a variant when the parent product is missing or ambiguous', async () => {
    const missing = build();
    await expect(
      missing
        .byName('add_inventory_variant')
        .buildProposal?.({ productName: 'Missing', name: '5 kg', unit: 'bag' }, CTX),
    ).rejects.toThrow('Create the product first');

    const ambiguous = build({
      products: [
        { id: 'p1', name: 'Unga' },
        { id: 'p2', name: 'Unga' },
      ],
    });
    await expect(
      ambiguous
        .byName('add_inventory_variant')
        .buildProposal?.({ productName: 'Unga', name: '5 kg', unit: 'bag' }, CTX),
    ).rejects.toThrow('identify the correct product');
  });

  it('rejects adding a duplicate active variant', async () => {
    const { byName } = build({
      products: [
        {
          id: 'product_1',
          name: 'Unga',
          variants: [{ name: '5 KG BAG' }],
        },
      ],
    });

    await expect(
      byName('add_inventory_variant').buildProposal?.(
        { productName: 'Unga', name: '5 kg bag', unit: 'bag' },
        CTX,
      ),
    ).rejects.toThrow('already exists');
  });
});

describe('AssistantToolsService.update_inventory_item', () => {
  it('scopes the item lookup to the org and updates variant fields', async () => {
    const { byName, db, inventory } = build({
      items: [
        {
          id: 'i1',
          name: 'Sugar',
          unit: 'kg',
          costPrice: 100,
          sellingPrice: 120,
          reorderThreshold: 5,
        },
      ],
    });
    const tool = byName('update_inventory_item');

    const draft = await tool.buildProposal?.({ itemId: 'i1', sellingPrice: 150 }, CTX);

    expect(db.inventoryItem.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'i1', organizationId: 'org_1' } }),
    );
    expect(draft?.args).toEqual({
      itemId: 'i1',
      updates: { sellingPrice: 150 },
    });

    await tool.commit?.(draft?.args ?? {}, CTX);
    expect(inventory.updateVariant).toHaveBeenCalledWith(
      'i1',
      expect.objectContaining({ sellingPrice: 150 }),
      'org_1',
      'user_1',
    );
  });

  it('proposes variant metadata and stock edits, with stock quantity marked medium risk', async () => {
    const { byName, inventory } = build({
      items: [
        {
          id: 'i1',
          name: 'Default',
          unit: 'bag',
          quantity: 4,
          reorderThreshold: 1,
          product: { name: 'Unga' },
          measureValue: 5,
          measureUnit: 'kg',
          barcode: '12345',
          batchNumber: 'B1',
          expiryDate: new Date('2027-01-01T00:00:00.000Z'),
          packaging: [{ name: 'Carton', quantityPerUnit: 6 }],
        },
      ],
    });
    const tool = byName('update_inventory_item');
    const draft = await tool.buildProposal?.(
      {
        itemId: 'i1',
        quantity: 2,
        reorderThreshold: 8,
        measureValue: 10,
        measureUnit: 'kg',
        barcode: '54321',
        expiryDate: '2028-02-01',
        batchNumber: 'B2',
        packaging: [{ name: 'Case', quantityPerUnit: 12 }],
      },
      CTX,
    );

    expect(draft?.riskLevel).toBe('medium');
    expect(draft?.summary).toContain('Update Unga');
    expect(draft?.diff).toHaveProperty('item', 'Unga');
    expect(draft?.args.updates).toMatchObject({
      quantity: 2,
      reorderThreshold: 8,
      measureValue: 10,
      measureUnit: 'kg',
      barcode: '54321',
      expiryDate: expect.any(String),
      batchNumber: 'B2',
      packaging: [{ name: 'Case', quantityPerUnit: 12 }],
    });
    await tool.commit?.(draft?.args ?? {}, CTX);
    expect(inventory.updateVariant).toHaveBeenCalledWith(
      'i1',
      expect.objectContaining({
        quantity: 2,
        reorderThreshold: 8,
        measureValue: 10,
        barcode: '54321',
        packaging: [{ name: 'Case', quantityPerUnit: 12 }],
      }),
      'org_1',
      'user_1',
    );
  });

  it('adds a packaging option without replacing the existing options', async () => {
    const { byName, inventory } = build({
      items: [
        {
          id: 'i1',
          name: '500 ml bottle',
          product: { name: 'Juice' },
          packaging: [{ name: 'Crate of 6', quantityPerUnit: 6 }],
        },
      ],
    });
    const tool = byName('add_inventory_packaging_option');
    const draft = await tool.buildProposal?.(
      {
        itemId: 'i1',
        name: 'Case of 12',
        quantityPerUnit: 12,
        sellingPrice: 2000,
      },
      CTX,
    );

    expect(draft?.summary).toContain('Add Case of 12 (12 500 ml bottle per package) to Juice (500 ml bottle)');
    expect(draft?.diff).toMatchObject({
      packaging: {
        before: [{ name: 'Crate of 6', quantityPerUnit: 6 }],
        add: { name: 'Case of 12', quantityPerUnit: 12, sellingPrice: 2000 },
      },
    });
    await tool.commit?.(draft?.args ?? {}, CTX);
    expect(inventory.addPackagingOption).toHaveBeenCalledWith(
      'i1',
      {
        name: 'Case of 12',
        quantityPerUnit: 12,
        barcode: undefined,
        costPrice: undefined,
        sellingPrice: 2000,
      },
      'org_1',
    );
  });

  it('rejects a duplicate packaging option name', async () => {
    const { byName } = build({
      items: [
        {
          id: 'i1',
          name: 'Juice',
          packaging: [{ name: 'Case of 12', quantityPerUnit: 12 }],
        },
      ],
    });

    await expect(
      byName('add_inventory_packaging_option').buildProposal?.(
        { itemId: 'i1', name: 'case of 12', quantityPerUnit: 12 },
        CTX,
      ),
    ).rejects.toThrow('already exists');
  });

  it('rejects when no changes are supplied', async () => {
    const { byName } = build({
      items: [{ id: 'i1', name: 'Sugar', unit: 'kg' }],
    });
    await expect(byName('update_inventory_item').buildProposal?.({ itemId: 'i1' }, CTX)).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('resolves item by itemName when itemId is not provided', async () => {
    const { byName, db } = build({
      items: [
        {
          id: 'i1',
          name: 'Sugar',
          unit: 'kg',
          costPrice: 100,
          sellingPrice: null,
          reorderThreshold: 5,
        },
      ],
    });
    const tool = byName('update_inventory_item');

    const draft = await tool.buildProposal?.(
      { itemName: 'Sugar', sellingPrice: 150 },
      CTX,
    );

    expect(db.inventoryItem.findFirst).toHaveBeenCalledWith(
      expect.objectContaining({ where: { id: 'i1', organizationId: 'org_1' } }),
    );
    expect(draft?.args).toEqual({
      itemId: 'i1',
      updates: { sellingPrice: 150 },
    });
  });
});

describe('AssistantToolsService.send_email / send_sms', () => {
  it('checks consent when building the email proposal and sends on commit', async () => {
    const { byName, comms } = build();
    const tool = byName('send_email');

    const draft = await tool.buildProposal?.(
      {
        recipient: 'Customer@Example.com',
        subject: 'Statement',
        message: 'Hello',
      },
      CTX,
    );

    expect(comms.assertConsent).toHaveBeenCalledWith('org_1', 'EMAIL', 'Customer@Example.com');
    expect(draft?.args).toMatchObject({
      recipient: 'Customer@Example.com',
      subject: 'Statement',
      message: 'Hello',
    });

    await tool.commit?.(draft?.args ?? {}, CTX);
    expect(comms.send).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: 'org_1',
        channel: 'EMAIL',
        recipient: 'Customer@Example.com',
        subject: 'Statement',
      }),
    );
  });

  it('checks consent and sends SMS through the same governed path', async () => {
    const { byName, comms } = build();
    const tool = byName('send_sms');

    const draft = await tool.buildProposal?.({ recipient: '0712345678', message: 'Your balance is KES 500' }, CTX);

    expect(comms.assertConsent).toHaveBeenCalledWith('org_1', 'SMS', '0712345678');

    await tool.commit?.(draft?.args ?? {}, CTX);
    expect(comms.send).toHaveBeenCalledWith(expect.objectContaining({ channel: 'SMS', recipient: '0712345678' }));
  });
});

describe('AssistantToolsService.log_unsupported_intent', () => {
  it('records the request as a utility with no business side effect', async () => {
    const { byName, unsupported } = build();

    const result = await byName('log_unsupported_intent').execute?.(
      { request: 'file my KRA return for last month' },
      CTX,
    );

    expect(unsupported.record).toHaveBeenCalledWith('org_1', 'user_1', 'file my KRA return for last month');
    expect(result).toEqual({ recorded: true });
  });
});

describe('AssistantToolsService.get_financial_breakdown', () => {
  it('reads the org-scoped vertical breakdown and returns it to the model', async () => {
    const { byName, finance } = build();

    const tool = byName('get_financial_breakdown');
    expect(tool.kind).toBe('read');

    const result: any = await tool.execute?.({}, CTX);

    expect(finance.getBreakdown).toHaveBeenCalledWith('org_1', 'rolling30');
    expect(result).toMatchObject({
      businessType: 'DUKA',
      revenue: 1000,
      netProfit: 450,
    });
  });
});

describe('AssistantToolsService.search_business_finances', () => {
  it('searches the org-scoped financial attributes', async () => {
    const { byName, financeSearch } = build();

    const tool = byName('search_business_finances');
    expect(tool.kind).toBe('read');

    const result: any = await tool.execute?.({ query: 'sugar' }, CTX);

    expect(financeSearch.search).toHaveBeenCalledWith('org_1', 'sugar', 'rolling30');
    expect(result.totalMatched).toBe(1);
    expect(result.results[0]).toMatchObject({ label: 'Sugar', amount: 300 });
  });
});
