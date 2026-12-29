import { BadRequestException, NotFoundException } from '@nestjs/common';
import { TransactionType } from '@prisma/client';
import { PrismaService } from '../../infrastructure/prisma.service';
import { StockMovementService } from './stock-movement.service';

function build(opts: { quantity?: number; existing?: any } = {}) {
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
  const $queryRaw = jest.fn(async () => [{ quantity: String(lockQuantity) }]);
  const db: any = {
    $queryRaw,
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
});
