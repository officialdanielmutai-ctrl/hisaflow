import { INestApplication } from '@nestjs/common';
import { Prisma, TransactionType } from '@prisma/client';
import { PrismaService } from '../src/infrastructure/prisma.service';
import { StockMovementService } from '../src/modules/stock/stock-movement.service';
import { createE2eApp, request, truncateAll } from './utils/e2e-app';

describe('Stock lots — FEFO and expiry (e2e, real Postgres)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let movements: StockMovementService;

  beforeAll(async () => {
    app = await createE2eApp();
    prisma = app.get(PrismaService);
    movements = app.get(StockMovementService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await truncateAll(prisma);
  });

  async function seedOrg(label: string, trackingMode: 'LOT_EXPIRY' | 'LOT') {
    const org = await prisma.db.organization.create({
      data: { name: label, businessType: 'RETAIL' },
    });
    const owner = await prisma.db.user.create({
      data: { clerkId: `${label}-owner`, name: 'Owner' },
    });
    await prisma.db.orgMembership.create({
      data: { organizationId: org.id, userId: owner.id, role: 'OWNER' },
    });
    const item = await prisma.db.inventoryItem.create({
      data: {
        organizationId: org.id,
        name: `${label} Milk`,
        unit: 'ml',
        quantity: new Prisma.Decimal(0),
        sellingPrice: new Prisma.Decimal('120.00'),
        costPrice: new Prisma.Decimal('90.00'),
        trackingMode,
        baseUnit: 'ml',
      },
    });
    return { org, owner, item };
  }

  async function receive(
    orgId: string,
    itemId: string,
    quantity: number,
    batchNumber: string,
    expiryDate: string,
    unitCost: number,
  ) {
    return movements.move({
      organizationId: orgId,
      itemId,
      type: TransactionType.PURCHASE,
      direction: 'in',
      quantity,
      unitCost,
      receivedLot: { batchNumber, expiryDate, unitCost },
    });
  }

  it('sells across two lots from the earliest expiry first and splits the cost', async () => {
    const { org, owner, item } = await seedOrg('Fefo', 'LOT_EXPIRY');
    await receive(org.id, item.id, 100, 'JAN', '2027-01-12', 40);
    await receive(org.id, item.id, 100, 'FEB', '2027-02-03', 50);

    const response = await request(app, '/transactions', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { itemId: item.id, type: 'SALE', quantity: 150 },
    });
    expect(response.status).toBe(201);
    expect(response.body.newQuantity).toBe(50);

    const lots = await prisma.db.stockBatch.findMany({
      where: { organizationId: org.id, inventoryItemId: item.id },
      orderBy: { expiryDate: 'asc' },
    });
    expect(lots.map((lot) => lot.batchNumber)).toEqual(['JAN', 'FEB']);
    expect(lots[0].quantity.toString()).toBe('0');
    expect(lots[0].status).toBe('DEPLETED');
    expect(lots[1].quantity.toString()).toBe('50');
    expect(lots[1].status).toBe('ACTIVE');
    expect(lots[0].quantityReceived?.toString()).toBe('100');

    const ledger = await prisma.db.inventoryTransaction.findFirstOrThrow({
      where: { organizationId: org.id, itemId: item.id, type: 'SALE' },
    });
    expect(ledger.quantityBefore.toString()).toBe('200');
    expect(ledger.quantityChange.toString()).toBe('-150');
    expect(ledger.quantityAfter.toString()).toBe('50');
    expect(ledger.unitCost?.toString()).toBe('43.33');
    expect(ledger.costOfGoods?.toString()).toBe('6500');
    expect(ledger.unitPrice?.toString()).toBe('120');

    const links = await prisma.db.inventoryTransactionLot.findMany({
      where: { transactionId: ledger.id },
    });
    expect(links).toHaveLength(2);
    expect(links.map((link) => Number(link.quantity)).sort((a, b) => b - a)).toEqual([100, 50]);

    const refreshed = await prisma.db.inventoryItem.findUniqueOrThrow({
      where: { id: item.id },
    });
    expect(refreshed.quantity.toString()).toBe('50');
    const sumOfLots = lots.reduce((sum, lot) => sum + Number(lot.quantity), 0);
    expect(sumOfLots).toBe(Number(refreshed.quantity));
  });

  it('refuses to sell an expired lot by default and leaves stock untouched', async () => {
    const { org, owner, item } = await seedOrg('Expired', 'LOT_EXPIRY');
    await receive(org.id, item.id, 8, 'OLD', '2020-01-01', 10);

    const response = await request(app, '/transactions', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { itemId: item.id, type: 'SALE', quantity: 1 },
    });
    expect(response.status).toBe(400);
    expect(String(response.body.message)).toMatch(/expired/i);

    const refreshed = await prisma.db.inventoryItem.findUniqueOrThrow({
      where: { id: item.id },
    });
    expect(refreshed.quantity.toString()).toBe('8');
    const lot = await prisma.db.stockBatch.findFirstOrThrow({
      where: { organizationId: org.id, inventoryItemId: item.id },
    });
    expect(lot.quantity.toString()).toBe('8');
    const saleCount = await prisma.db.inventoryTransaction.count({
      where: { organizationId: org.id, itemId: item.id, type: 'SALE' },
    });
    expect(saleCount).toBe(0);
  });

  it('requires an expiry date when receiving a LOT_EXPIRY variant', async () => {
    const { org, item } = await seedOrg('NoExpiry', 'LOT_EXPIRY');
    await expect(
      movements.move({
        organizationId: org.id,
        itemId: item.id,
        type: TransactionType.PURCHASE,
        direction: 'in',
        quantity: 5,
        receivedLot: { batchNumber: 'NOEXP' },
      }),
    ).rejects.toThrow(/Expiry date is required/);
    const lotCount = await prisma.db.stockBatch.count({
      where: { organizationId: org.id },
    });
    expect(lotCount).toBe(0);
  });
});
