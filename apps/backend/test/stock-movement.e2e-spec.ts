import { INestApplication } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../src/infrastructure/prisma.service';
import { createE2eApp, request, truncateAll } from './utils/e2e-app';

describe('Stock movements — safety (e2e, real Postgres)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    app = await createE2eApp();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await truncateAll(prisma);
  });

  async function seedOrg(label: string, quantity = '10') {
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
        name: `${label} Sugar`,
        unit: 'kg',
        quantity: new Prisma.Decimal(quantity),
        sellingPrice: new Prisma.Decimal('120.00'),
        costPrice: new Prisma.Decimal('90.00'),
      },
    });
    return { org, owner, item };
  }

  it('does not oversell when 50 sales race for the last 10 units', async () => {
    const { org, owner, item } = await seedOrg('Race', '10');
    const attempts = 50;

    const responses = await Promise.all(
      Array.from({ length: attempts }, () =>
        request(app, '/transactions', {
          method: 'POST',
          orgId: org.id,
          userId: owner.id,
          body: { itemId: item.id, type: 'SALE', quantity: 1 },
        }),
      ),
    );

    const accepted = responses.filter((response) => response.status === 201);
    const rejected = responses.filter((response) => response.status === 400);
    expect(accepted).toHaveLength(10);
    expect(rejected).toHaveLength(attempts - 10);

    const refreshed = await prisma.db.inventoryItem.findUniqueOrThrow({
      where: { id: item.id },
    });
    expect(refreshed.quantity.toString()).toBe('0');

    const ledger = await prisma.db.inventoryTransaction.findMany({
      where: { organizationId: org.id, itemId: item.id },
    });
    expect(ledger).toHaveLength(10);
    const totalChange = ledger.reduce(
      (sum, row) => sum + Number(row.quantityChange),
      0,
    );
    expect(totalChange).toBe(-10);
    expect(ledger.every((row) => Number(row.quantityAfter) >= 0)).toBe(true);
    const afterValues = ledger.map((row) => Number(row.quantityAfter)).sort((a, b) => a - b);
    expect(afterValues).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it('replays the same movement for a repeated clientRequestId', async () => {
    const { org, owner, item } = await seedOrg('Idem', '10');
    const body = {
      itemId: item.id,
      type: 'SALE',
      quantity: 3,
      clientRequestId: 'retry-1',
    };

    const first = await request(app, '/transactions', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body,
    });
    expect(first.status).toBe(201);
    expect(first.body.newQuantity).toBe(7);

    const second = await request(app, '/transactions', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body,
    });
    expect(second.status).toBe(201);
    expect(second.body.newQuantity).toBe(7);

    const refreshed = await prisma.db.inventoryItem.findUniqueOrThrow({
      where: { id: item.id },
    });
    expect(refreshed.quantity.toString()).toBe('7');

    const ledger = await prisma.db.inventoryTransaction.findMany({
      where: { organizationId: org.id, itemId: item.id },
    });
    expect(ledger).toHaveLength(1);
    expect(ledger[0].clientRequestId).toBe('retry-1');
    expect(ledger[0].quantityAfter.toString()).toBe('7');
  });

  it('snapshots price, cost and revenue on the sale and never rewrites history', async () => {
    const { org, owner, item } = await seedOrg('Snapshot', '10');

    const response = await request(app, '/transactions', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { itemId: item.id, type: 'SALE', quantity: 2 },
    });
    expect(response.status).toBe(201);

    const ledger = await prisma.db.inventoryTransaction.findFirstOrThrow({
      where: { organizationId: org.id, itemId: item.id },
    });
    expect(ledger.unitPrice?.toString()).toBe('120');
    expect(ledger.unitCost?.toString()).toBe('90');
    expect(ledger.costOfGoods?.toString()).toBe('180');
    expect(ledger.enteredQuantity?.toString()).toBe('2');
    expect(Number(ledger.netRevenue)).toBeGreaterThan(0);
    expect(ledger.isEstimated).toBe(false);

    await prisma.db.inventoryItem.update({
      where: { id: item.id },
      data: { sellingPrice: new Prisma.Decimal('999.00') },
    });
    const reread = await prisma.db.inventoryTransaction.findUniqueOrThrow({
      where: { id: ledger.id },
    });
    expect(reread.unitPrice?.toString()).toBe('120');
    expect(reread.unitCost?.toString()).toBe('90');
  });

  it('rejects a single sale larger than stock and writes nothing', async () => {
    const { org, owner, item } = await seedOrg('Guard', '10');

    const response = await request(app, '/transactions', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { itemId: item.id, type: 'SALE', quantity: 11 },
    });
    expect(response.status).toBe(400);

    const refreshed = await prisma.db.inventoryItem.findUniqueOrThrow({
      where: { id: item.id },
    });
    expect(refreshed.quantity.toString()).toBe('10');
    const count = await prisma.db.inventoryTransaction.count({
      where: { organizationId: org.id, itemId: item.id },
    });
    expect(count).toBe(0);
  });
});
