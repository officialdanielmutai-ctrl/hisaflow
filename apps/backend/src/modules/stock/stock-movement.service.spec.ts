import { BadRequestException, NotFoundException } from '@nestjs/common';
import { TransactionType } from '@prisma/client';
import { PrismaService } from '../../infrastructure/prisma.service';
import { StockMovementService } from './stock-movement.service';

function build(
  opts: {
    quantity?: number;
    existing?: any;
    trackingMode?: string;
    allowSellExpired?: boolean;
    lots?: any[];
  } = {},
) {
  let lockQuantity = opts.quantity ?? 10;
  const existing = opts.existing ?? null;
  const inventoryItemUpdate = jest.fn(async ({ where, data }: any) => ({
    id: where.id,
    ...data,
  }));
  const inventoryTransactionCreate = jest.fn(async ({ data }: any) => ({
    id: 'tx_1',
    quantityBefore: data.quantityBefore,
    quantityAfter: data.quantityAfter,
    ...data,
  }));
  const inventoryTransactionFindFirst = jest.fn(async () => existing);
  const $queryRaw = jest.fn(async () => [
    {
      quantity: String(lockQuantity),
      trackingMode: opts.trackingMode ?? 'NONE',
      allowSellExpired: opts.allowSellExpired ?? false,
    },
  ]);
  const stockBatch = {
    findMany: jest.fn(async () => opts.lots ?? []),
    create: jest.fn(async ({ data }: any) => ({ id: 'lot_new', ...data })),
    updateMany: jest.fn(async () => ({ count: 1 })),
    update: jest.fn(async ({ where, data }: any) => ({ id: where.id, ...data })),
  };
  const inventoryTransactionLot = {
    create: jest.fn(async ({ data }: any) => ({ id: 'link_1', ...data })),
  };
  const db: any = {
    $queryRaw,
    stockBatch,
    inventoryTransactionLot,
    inventoryItem: { update: inventoryItemUpdate },
    inventoryTransaction: {
      create: inventoryTransactionCreate,
      findFirst: inventoryTransactionFindFirst,
    },
    $transaction: jest.fn(async (fn: any) => fn(db)),
  };
  const prisma = { db } as unknown as PrismaService;
  const service = new StockMovementService(prisma);
  return {
    service,
    db,
    $queryRaw,
    inventoryItemUpdate,
    inventoryTransactionCreate,
    inventoryTransactionFindFirst,
    stockBatch,
    inventoryTransactionLot,
    setLockQuantity: (value: number) => {
      lockQuantity = value;
    },
  };
}

describe('StockMovementService', () => {
  it('decrements and ledgers before/change/after', async () => {
    const b = build({ quantity: 10 });
    const result = await b.service.move({
      organizationId: 'org',
      itemId: 'item',
      type: TransactionType.SALE,
      direction: 'out',
      quantity: 3,
    });

    expect(result.newQuantity).toBe(7);
    expect(result.replayed).toBe(false);
    expect(b.inventoryItemUpdate).toHaveBeenCalledWith({
      where: { id: 'item' },
      data: { quantity: 7 },
    });
    expect(b.inventoryTransactionCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        quantityBefore: 10,
        quantityChange: -3,
        quantityAfter: 7,
        type: 'SALE',
      }),
    });
  });

  it('refuses to go negative and writes nothing', async () => {
    const b = build({ quantity: 10 });
    await expect(
      b.service.move({
        organizationId: 'org',
        itemId: 'item',
        type: TransactionType.SALE,
        direction: 'out',
        quantity: 11,
      }),
    ).rejects.toThrow(BadRequestException);
    expect(b.inventoryItemUpdate).not.toHaveBeenCalled();
    expect(b.inventoryTransactionCreate).not.toHaveBeenCalled();
  });

  it('sets an absolute quantity and ledgers the difference', async () => {
    const b = build({ quantity: 10 });
    const result = await b.service.move({
      organizationId: 'org',
      itemId: 'item',
      type: TransactionType.ADJUSTMENT,
      direction: 'set',
      quantity: 4,
    });
    expect(result.newQuantity).toBe(4);
    expect(b.inventoryTransactionCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({
        quantityBefore: 10,
        quantityChange: -6,
        quantityAfter: 4,
      }),
    });
  });

  it('merges metadata itemUpdates into the same guarded update', async () => {
    const b = build({ quantity: 10 });
    await b.service.move({
      organizationId: 'org',
      itemId: 'item',
      type: TransactionType.ADJUSTMENT,
      direction: 'in',
      quantity: 2,
      itemUpdates: { status: 'LOW', costPrice: 5 },
    });
    expect(b.inventoryItemUpdate).toHaveBeenCalledWith({
      where: { id: 'item' },
      data: { status: 'LOW', costPrice: 5, quantity: 12 },
    });
  });

  it('replays the first movement for a repeated clientRequestId without writing', async () => {
    const first = {
      id: 'tx_1',
      quantityBefore: 10,
      quantityAfter: 7,
      clientRequestId: 'req-1',
    };
    const b = build({ quantity: 10, existing: first });
    const result = await b.service.move({
      organizationId: 'org',
      itemId: 'item',
      type: TransactionType.SALE,
      direction: 'out',
      quantity: 3,
      clientRequestId: 'req-1',
    });
    expect(result.replayed).toBe(true);
    expect(result.newQuantity).toBe(7);
    expect(b.$queryRaw).not.toHaveBeenCalled();
    expect(b.inventoryItemUpdate).not.toHaveBeenCalled();
    expect(b.inventoryTransactionCreate).not.toHaveBeenCalled();
  });

  it('re-checks idempotency after acquiring the lock (concurrent retry)', async () => {
    const b = build({ quantity: 10 });
    const existing = { id: 'tx_1', quantityBefore: 10, quantityAfter: 7 };
    b.inventoryTransactionFindFirst
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(existing);
    const result = await b.service.move({
      organizationId: 'org',
      itemId: 'item',
      type: TransactionType.SALE,
      direction: 'out',
      quantity: 3,
      clientRequestId: 'req-1',
    });
    expect(result.replayed).toBe(true);
    expect(b.inventoryTransactionFindFirst).toHaveBeenCalledTimes(2);
    expect(b.inventoryItemUpdate).not.toHaveBeenCalled();
  });

  it('throws NotFound when the variant does not exist (lock returns no rows)', async () => {
    const b = build({ quantity: 10 });
    b.$queryRaw.mockResolvedValueOnce([]);
    await expect(
      b.service.move({
        organizationId: 'org',
        itemId: 'missing',
        type: TransactionType.SALE,
        direction: 'out',
        quantity: 1,
      }),
    ).rejects.toThrow(NotFoundException);
    expect(b.inventoryItemUpdate).not.toHaveBeenCalled();
  });

  it('rejects non-positive quantities for in/out movements', async () => {
    const b = build({ quantity: 10 });
    await expect(
      b.service.move({
        organizationId: 'org',
        itemId: 'item',
        type: TransactionType.SALE,
        direction: 'out',
        quantity: 0,
      }),
    ).rejects.toThrow(BadRequestException);
    expect(b.$queryRaw).not.toHaveBeenCalled();
  });

  it('allocates FEFO across lots and weights the lot cost', async () => {
    const b = build({
      quantity: 250,
      trackingMode: 'LOT_EXPIRY',
      lots: [
        { id: 'lot_a', quantity: 100, unitCost: 40, expiryDate: new Date('2027-01-12'), status: 'ACTIVE', receivedAt: new Date('2026-12-01') },
        { id: 'lot_b', quantity: 100, unitCost: 50, expiryDate: new Date('2027-02-03'), status: 'ACTIVE', receivedAt: new Date('2026-12-02') },
      ],
    });

    const result = await b.service.move({
      organizationId: 'org',
      itemId: 'item',
      type: TransactionType.SALE,
      direction: 'out',
      quantity: 150,
    });

    expect(result.newQuantity).toBe(100);
    expect(b.stockBatch.updateMany).toHaveBeenNthCalledWith(1, {
      where: { id: 'lot_a', organizationId: 'org', quantity: { gte: 100 } },
      data: { quantity: { decrement: 100 } },
    });
    expect(b.stockBatch.updateMany).toHaveBeenNthCalledWith(2, {
      where: { id: 'lot_b', organizationId: 'org', quantity: { gte: 50 } },
      data: { quantity: { decrement: 50 } },
    });
    expect(b.inventoryTransactionCreate).toHaveBeenCalledWith({
      data: expect.objectContaining({ unitCost: 43.33, costOfGoods: 6500 }),
    });
    const links = b.inventoryTransactionLot.create.mock.calls.map(
      (call: any[]) => call[0].data,
    );
    expect(links).toEqual([
      expect.objectContaining({ lotId: 'lot_a', quantity: 100, unitCost: 40 }),
      expect.objectContaining({ lotId: 'lot_b', quantity: 50, unitCost: 50 }),
    ]);
  });

  it('refuses to sell expired lots by default', async () => {
    const b = build({
      quantity: 8,
      trackingMode: 'LOT_EXPIRY',
      lots: [
        { id: 'lot_old', quantity: 8, unitCost: 10, expiryDate: new Date('2020-01-01'), status: 'ACTIVE', receivedAt: new Date('2025-01-01') },
      ],
    });

    await expect(
      b.service.move({
        organizationId: 'org',
        itemId: 'item',
        type: TransactionType.SALE,
        direction: 'out',
        quantity: 1,
      }),
    ).rejects.toThrow(/expired/i);
    expect(b.stockBatch.updateMany).not.toHaveBeenCalled();
    expect(b.inventoryItemUpdate).not.toHaveBeenCalled();
    expect(b.inventoryTransactionCreate).not.toHaveBeenCalled();
  });

  it('allows expired lots when the variant opts in to selling expired stock', async () => {
    const b = build({
      quantity: 8,
      trackingMode: 'LOT_EXPIRY',
      allowSellExpired: true,
      lots: [
        { id: 'lot_old', quantity: 8, unitCost: 10, expiryDate: new Date('2020-01-01'), status: 'ACTIVE', receivedAt: new Date('2025-01-01') },
      ],
    });
    const result = await b.service.move({
      organizationId: 'org',
      itemId: 'item',
      type: TransactionType.SALE,
      direction: 'out',
      quantity: 1,
    });
    expect(result.newQuantity).toBe(7);
    expect(b.stockBatch.updateMany).toHaveBeenCalledWith({
      where: { id: 'lot_old', organizationId: 'org', quantity: { gte: 1 } },
      data: { quantity: { decrement: 1 } },
    });
  });

  it('skips quarantined lots during allocation', async () => {
    const b = build({
      quantity: 10,
      trackingMode: 'LOT',
      lots: [
        { id: 'lot_q', quantity: 10, unitCost: 5, expiryDate: null, status: 'QUARANTINED', receivedAt: new Date('2026-01-01') },
      ],
    });
    await expect(
      b.service.move({
        organizationId: 'org',
        itemId: 'item',
        type: TransactionType.SALE,
        direction: 'out',
        quantity: 1,
      }),
    ).rejects.toThrow(BadRequestException);
    expect(b.stockBatch.updateMany).not.toHaveBeenCalled();
  });

  it('receives a lot-tracked variant by creating its lot and link', async () => {
    const b = build({ quantity: 0, trackingMode: 'LOT_EXPIRY' });
    const result = await b.service.move({
      organizationId: 'org',
      itemId: 'item',
      type: TransactionType.PURCHASE,
      direction: 'in',
      quantity: 5,
      unitCost: 60,
      receivedLot: {
        batchNumber: 'B1',
        expiryDate: '2027-01-01',
        unitCost: 60,
        supplierName: 'Acme',
      },
    });

    expect(result.newQuantity).toBe(5);
    expect(b.stockBatch.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        batchNumber: 'B1',
        quantity: 5,
        quantityReceived: 5,
        unitCost: 60,
        status: 'ACTIVE',
        receiptTransactionId: 'tx_1',
      }),
    });
    expect(b.inventoryTransactionLot.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        transactionId: 'tx_1',
        lotId: 'lot_new',
        quantity: 5,
        unitCost: 60,
      }),
    });
  });

  it('requires an expiry date for LOT_EXPIRY receipts and lot details for tracked receipts', async () => {
    const b = build({ quantity: 0, trackingMode: 'LOT_EXPIRY' });
    await expect(
      b.service.move({
        organizationId: 'org',
        itemId: 'item',
        type: TransactionType.PURCHASE,
        direction: 'in',
        quantity: 5,
        receivedLot: { batchNumber: 'B1' },
      }),
    ).rejects.toThrow(/Expiry date is required/);

    const b2 = build({ quantity: 0, trackingMode: 'LOT' });
    await expect(
      b2.service.move({
        organizationId: 'org',
        itemId: 'item',
        type: TransactionType.PURCHASE,
        direction: 'in',
        quantity: 5,
      }),
    ).rejects.toThrow(/Lot details are required/);
    expect(b.inventoryItemUpdate).not.toHaveBeenCalled();
    expect(b2.inventoryItemUpdate).not.toHaveBeenCalled();
  });

  it('refuses a direct quantity set on lot-tracked variants', async () => {
    const b = build({ quantity: 10, trackingMode: 'LOT' });
    await expect(
      b.service.move({
        organizationId: 'org',
        itemId: 'item',
        type: TransactionType.ADJUSTMENT,
        direction: 'set',
        quantity: 4,
      }),
    ).rejects.toThrow(/Lot-tracked variants cannot be set directly/);
    expect(b.inventoryItemUpdate).not.toHaveBeenCalled();
  });
});
