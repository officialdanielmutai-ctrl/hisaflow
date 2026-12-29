import { INestApplication } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../src/infrastructure/prisma.service';
import { createE2eApp, request, truncateAll } from './utils/e2e-app';

const EAT_MS = 3 * 3600 * 1000;
const DAY_MS = 24 * 3600 * 1000;

function eatMidnight(now = new Date()): Date {
  const shifted = new Date(now.getTime() + EAT_MS);
  shifted.setUTCHours(0, 0, 0, 0);
  return new Date(shifted.getTime() - EAT_MS);
}

function middayDaysAgo(days: number): Date {
  return new Date(eatMidnight().getTime() - days * DAY_MS + 12 * 3600 * 1000);
}

describe('Stock analytics (e2e, golden dataset)', () => {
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
    await prisma.db.featureFlag.create({
      data: {
        key: 'stock_lots',
        scope: 'GLOBAL',
        scopeValue: '',
        enabled: true,
        rolloutPct: 100,
      },
    });
  });

  async function seed() {
    const org = await prisma.db.organization.create({
      data: { name: 'Analytics', businessType: 'RETAIL' },
    });
    const owner = await prisma.db.user.create({
      data: { clerkId: 'analytics-owner', name: 'Owner' },
    });
    const staff = await prisma.db.user.create({
      data: { clerkId: 'analytics-staff', name: 'Staff' },
    });
    await prisma.db.orgMembership.createMany({
      data: [
        { organizationId: org.id, userId: owner.id, role: 'OWNER' },
        { organizationId: org.id, userId: staff.id, role: 'STAFF' },
      ],
    });
    const product = await prisma.db.product.create({
      data: {
        organizationId: org.id,
        name: 'Brookside Fresh Milk',
        brand: 'Brookside',
        category: 'Dairy',
      },
    });
    const item = await prisma.db.inventoryItem.create({
      data: {
        organizationId: org.id,
        productId: product.id,
        name: '500 ml',
        unit: 'ml',
        quantity: new Prisma.Decimal(100),
        sellingPrice: new Prisma.Decimal(120),
        costPrice: new Prisma.Decimal(90),
      },
    });

    const sale = (
      createdAt: Date,
      quantity: number,
      netRevenue: number,
      costOfGoods: number,
      isEstimated = false,
    ) =>
      prisma.db.inventoryTransaction.create({
        data: {
          organizationId: org.id,
          itemId: item.id,
          type: 'SALE',
          quantityBefore: 100,
          quantityChange: -quantity,
          quantityAfter: 100 - quantity,
          netRevenue,
          costOfGoods,
          isEstimated,
          createdAt,
        },
      });

    await sale(new Date(), 2, 200, 100); // today
    await sale(middayDaysAgo(3), 4, 400, 200, true); // 7d (estimated)
    await sale(middayDaysAgo(10), 6, 600, 300); // 30d, not 7d
    await sale(middayDaysAgo(40), 8, 800, 400); // 90d, previous 30d window
    await sale(middayDaysAgo(100), 10, 1000, 500); // previous 90d window

    return { org, owner, staff, product, item };
  }

  it('computes golden-day windows, previous periods and outlook with finance visibility', async () => {
    const { org, owner, product, item } = await seed();

    const response = await request(
      app,
      `/stock/analytics/products/${product.id}`,
      { orgId: org.id, userId: owner.id },
    );
    expect(response.status).toBe(200);
    expect(response.body.includeFinance).toBe(true);
    expect(response.body.timezone).toBe('Africa/Nairobi');

    const periods = response.body.periods;
    expect(periods.today.unitsSold).toBe(2);
    expect(periods.today.revenue).toBe(200);
    expect(periods.today.grossProfit).toBe(100);
    expect(periods.today.marginPct).toBe(50);
    expect(periods.today.averageDailySales).toBe(2);

    expect(periods['7d'].unitsSold).toBe(6);
    expect(periods['7d'].revenue).toBe(600);
    expect(periods['7d'].costOfGoods).toBe(300);
    expect(periods['7d'].includesEstimated).toBe(true);

    expect(periods['30d'].unitsSold).toBe(12);
    expect(periods['30d'].revenue).toBe(1200);
    expect(periods['30d'].previous.revenue).toBe(800);
    expect(periods['30d'].changePct.revenue).toBe(50);

    expect(periods['90d'].unitsSold).toBe(20);
    expect(periods['90d'].revenue).toBe(2000);
    expect(periods['90d'].previous.revenue).toBe(1000);
    expect(periods['90d'].changePct.revenue).toBe(100);

    const outlook = response.body.outlook;
    expect(outlook.onHand).toBe(100);
    expect(outlook.daysOfCover).toBe(250); // 100 / (12/30)
    expect(outlook.sellThrough).toBe(10.71); // 12 / (12 + 100)
    expect(outlook.reorderPoint).toBe(2.4); // velocity .4 × (3 lead + 3 safety)
    expect(outlook.rank).toBe(1);
    expect(outlook.abcClass).toBe('A');
    expect(outlook.revenueSharePct).toBe(100);
    expect(response.body.variants).toHaveLength(1);
    expect(response.body.variants[0]).toMatchObject({
      id: item.id,
      quantity: 100,
      sellingPrice: 120,
      costPrice: 90,
    });

    // Cross-check the on-hand quantity matches the seeded item.
    const row = await prisma.db.inventoryItem.findUniqueOrThrow({
      where: { id: item.id },
    });
    expect(Number(row.quantity)).toBe(100);
  });

  it('omits finance fields for STAFF but still shows units and cover', async () => {
    const { org, staff, product } = await seed();

    const response = await request(
      app,
      `/stock/analytics/products/${product.id}`,
      { orgId: org.id, userId: staff.id },
    );
    expect(response.status).toBe(200);
    expect(response.body.includeFinance).toBe(false);

    const seven = response.body.periods['7d'];
    expect(seven.unitsSold).toBe(6);
    expect(seven.averageDailySales).toBe(0.857);
    expect('revenue' in seven).toBe(false);
    expect('costOfGoods' in seven).toBe(false);
    expect('grossProfit' in seven).toBe(false);
    expect('marginPct' in seven).toBe(false);

    const outlook = response.body.outlook;
    expect(outlook.daysOfCover).toBe(250);
    expect('revenueSharePct' in outlook).toBe(false);
    expect('abcClass' in outlook).toBe(false);
    expect('rank' in outlook).toBe(false);
    expect('costPrice' in response.body.variants[0]).toBe(false);
  });

  it('rolls up a brand and lists products in the overview', async () => {
    const { org, owner, product } = await seed();

    const brand = await request(app, '/stock/analytics/brands/Brookside', {
      orgId: org.id,
      userId: owner.id,
    });
    expect(brand.status).toBe(200);
    expect(brand.body.brand).toBe('Brookside');
    expect(brand.body.products).toEqual([
      { id: product.id, name: 'Brookside Fresh Milk' },
    ]);
    expect(brand.body.periods['7d'].unitsSold).toBe(6);
    expect(brand.body.periods['7d'].revenue).toBe(600);
    expect(brand.body.outlook.daysOfCover).toBe(250);

    const overview = await request(app, '/stock/analytics/overview', {
      orgId: org.id,
      userId: owner.id,
    });
    expect(overview.status).toBe(200);
    const row = overview.body.products.find(
      (entry: { id: string }) => entry.id === product.id,
    );
    expect(row.units7d).toBe(6);
    expect(row.revenue7d).toBe(600);
    expect(row.abcClass).toBe('A');
  });

  it('isolates analytics to the calling organisation', async () => {
    const { product } = await seed();
    const otherOrg = await prisma.db.organization.create({
      data: { name: 'Other', businessType: 'RETAIL' },
    });
    const otherOwner = await prisma.db.user.create({
      data: { clerkId: 'analytics-other-owner', name: 'Other Owner' },
    });
    await prisma.db.orgMembership.create({
      data: { organizationId: otherOrg.id, userId: otherOwner.id, role: 'OWNER' },
    });

    const response = await request(
      app,
      `/stock/analytics/products/${product.id}`,
      { orgId: otherOrg.id, userId: otherOwner.id },
    );
    expect(response.status).toBe(404);
  });
});
