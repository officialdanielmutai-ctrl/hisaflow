import { INestApplication } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../src/infrastructure/prisma.service';
import { createE2eApp, request, truncateAll } from './utils/e2e-app';

/**
 * Local stock load/soak probe. Skipped unless STOCK_LOAD=1 so normal e2e runs
 * stay fast. Never point it at production: it uses the e2e auth stub and a
 * throw-away organisation in the configured test database.
 *
 *   STOCK_LOAD=1 pnpm --filter backend test:e2e -- stock-load
 * Tunables: STOCK_LOAD_USERS (20), STOCK_LOAD_CONCURRENCY_MS (10000),
 *           STOCK_LOAD_SOAK_MS (15000), STOCK_LOAD_RPS (5).
 */
const run = process.env.STOCK_LOAD === '1' ? describe : describe.skip;
const USERS = Number(process.env.STOCK_LOAD_USERS ?? 20);
const CONCURRENCY_MS = Number(process.env.STOCK_LOAD_CONCURRENCY_MS ?? 10000);
const SOAK_MS = Number(process.env.STOCK_LOAD_SOAK_MS ?? 15000);
const RPS = Number(process.env.STOCK_LOAD_RPS ?? 5);

run('Stock load / soak (local harness, STOCK_LOAD=1)', () => {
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
      data: { key: 'stock_lots', scope: 'GLOBAL', scopeValue: '', enabled: true, rolloutPct: 100 },
    });
  });

  async function seed(quantity = 100000) {
    const org = await prisma.db.organization.create({ data: { name: 'Load', businessType: 'RETAIL' } });
    const owner = await prisma.db.user.create({ data: { clerkId: 'load-owner', name: 'Load' } });
    await prisma.db.orgMembership.create({ data: { organizationId: org.id, userId: owner.id, role: 'OWNER' } });
    const item = await prisma.db.inventoryItem.create({
      data: {
        organizationId: org.id,
        name: 'Load item',
        unit: 'pc',
        quantity: new Prisma.Decimal(quantity),
        sellingPrice: new Prisma.Decimal(10),
        costPrice: new Prisma.Decimal(5),
      },
    });
    return { org, owner, item };
  }

  it('50 parallel sales of 1 unit each on 10 units in stock never oversell', async () => {
    const { org, owner, item } = await seed(10);
    const responses = await Promise.all(
      Array.from({ length: 50 }, () =>
        request(app, '/transactions', {
          method: 'POST', orgId: org.id, userId: owner.id,
          body: { itemId: item.id, type: 'SALE', quantity: 1 },
        }),
      ),
    );
    const ok = responses.filter((r) => r.status === 201).length;
    const rejected = responses.filter((r) => r.status === 400).length;
    const after = await prisma.db.inventoryItem.findUniqueOrThrow({ where: { id: item.id } });
    console.log(`[stock-load] 50-parallel: ok=${ok} rejected=${rejected} qtyAfter=${after.quantity.toString()}`);
    expect(ok).toBe(10);
    expect(rejected).toBe(40);
    expect(after.quantity.toString()).toBe('0');
  });

  it(`${USERS} concurrent users for ${CONCURRENCY_MS} ms`, async () => {
    const { org, owner, item } = await seed(1000000);
    const end = Date.now() + CONCURRENCY_MS;
    const latencies: number[] = [];
    let ok = 0; let failed = 0;
    async function worker() {
      while (Date.now() < end) {
        const started = Date.now();
        const r = await request(app, '/transactions', {
          method: 'POST', orgId: org.id, userId: owner.id,
          body: { itemId: item.id, type: 'SALE', quantity: 1 },
        });
        latencies.push(Date.now() - started);
        if (r.status === 201) ok += 1; else failed += 1;
      }
    }
    const started = Date.now();
    await Promise.all(Array.from({ length: USERS }, () => worker()));
    const elapsed = (Date.now() - started) / 1000;
    latencies.sort((a, b) => a - b);
    const p95 = latencies[Math.floor(latencies.length * 0.95)] ?? 0;
    console.log(`[stock-load] concurrency users=${USERS} seconds=${elapsed.toFixed(1)} requests=${ok + failed} ok=${ok} failed=${failed} p95ms=${p95}`);
    expect(failed).toBe(0);
    expect(ok).toBeGreaterThan(0);
    const after = await prisma.db.inventoryItem.findUniqueOrThrow({ where: { id: item.id } });
    expect(after.quantity.toString()).toBe(String(1000000 - ok));
  });

  it(`soak at ~${RPS} req/s for ${SOAK_MS} ms`, async () => {
    const { org, owner, item } = await seed(1000000);
    const interval = 1000 / RPS;
    const end = Date.now() + SOAK_MS;
    const latencies: number[] = [];
    let ok = 0; let failed = 0;
    while (Date.now() < end) {
      const started = Date.now();
      const r = await request(app, '/transactions', {
        method: 'POST', orgId: org.id, userId: owner.id,
        body: { itemId: item.id, type: 'SALE', quantity: 1 },
      });
      latencies.push(Date.now() - started);
      if (r.status === 201) ok += 1; else failed += 1;
      const wait = interval - (Date.now() - started);
      if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    }
    latencies.sort((a, b) => a - b);
    const p95 = latencies[Math.floor(latencies.length * 0.95)] ?? 0;
    const elapsed = SOAK_MS / 1000;
    console.log(`[stock-load] soak seconds=${elapsed.toFixed(1)} rps=${(ok / elapsed).toFixed(2)} ok=${ok} failed=${failed} p95ms=${p95}`);
    expect(failed).toBe(0);
    expect(ok).toBeGreaterThan(0);
  });
});
