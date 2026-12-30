import { INestApplication } from '@nestjs/common';
import { Prisma, TransactionType } from '@prisma/client';
import { PrismaService } from '../src/infrastructure/prisma.service';
import { StockMovementService } from '../src/modules/stock/stock-movement.service';
import { formatMixedQuantity } from '../src/modules/stock/pack-levels';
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

  async function seedOrg(
    label: string,
    trackingMode: 'NONE' | 'LOT' | 'LOT_EXPIRY',
  ) {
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

    const lotsApi = await request(app, `/stock/lots?itemId=${item.id}`, {
      orgId: org.id,
      userId: owner.id,
    });
    expect(lotsApi.status).toBe(200);
    expect(lotsApi.body.lots).toHaveLength(2);
    expect(lotsApi.body.lots[0].daysLeft).toBeGreaterThan(0);

    const movementsApi = await request(
      app,
      `/stock/movements?itemId=${item.id}`,
      { orgId: org.id, userId: owner.id },
    );
    expect(movementsApi.status).toBe(200);
    const saleMovement = movementsApi.body.movements.find(
      (movement: { id: string }) => movement.id === ledger.id,
    );
    expect(saleMovement.lotLinks).toHaveLength(2);
    expect(saleMovement.item.name).toContain('Milk');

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

  it('receives a tracked variant through POST /stock/receive and the invariant checker is clean', async () => {
    const { org, owner, item } = await seedOrg('Receive', 'LOT_EXPIRY');

    const response = await request(app, '/stock/receive', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: {
        itemId: item.id,
        quantity: 5,
        batchNumber: 'R1',
        expiryDate: '2027-03-01',
        unitCost: 30,
        supplierName: 'Acme',
        clientRequestId: 'recv-1',
      },
    });
    expect(response.status).toBe(201);
    expect(response.body.success).toBe(true);
    expect(response.body.newQuantity).toBe(5);

    const lot = await prisma.db.stockBatch.findFirstOrThrow({
      where: { organizationId: org.id, inventoryItemId: item.id },
    });
    expect(lot.batchNumber).toBe('R1');
    expect(lot.status).toBe('ACTIVE');
    expect(lot.quantity.toString()).toBe('5');
    expect(lot.quantityReceived?.toString()).toBe('5');
    expect(lot.unitCost?.toString()).toBe('30');
    expect(lot.supplierName).toBe('Acme');
    expect(lot.receiptTransactionId).toBeTruthy();
    expect(lot.expiryDate?.toISOString()).toBe('2027-03-01T00:00:00.000Z');

    const ledger = await prisma.db.inventoryTransaction.findFirstOrThrow({
      where: { organizationId: org.id, itemId: item.id },
    });
    expect(ledger.type).toBe('PURCHASE');
    expect(ledger.unitCost?.toString()).toBe('30');
    expect(ledger.quantityAfter.toString()).toBe('5');
    const links = await prisma.db.inventoryTransactionLot.findMany({
      where: { transactionId: ledger.id },
    });
    expect(links).toHaveLength(1);

    // Same clientRequestId again: no new lot, no new movement, quantity unchanged.
    const retry = await request(app, '/stock/receive', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: {
        itemId: item.id,
        quantity: 5,
        batchNumber: 'R1',
        expiryDate: '2027-03-01',
        unitCost: 30,
        supplierName: 'Acme',
        clientRequestId: 'recv-1',
      },
    });
    expect(retry.status).toBe(201);
    expect(retry.body.newQuantity).toBe(5);
    expect(
      await prisma.db.stockBatch.count({ where: { organizationId: org.id } }),
    ).toBe(1);
    expect(
      await prisma.db.inventoryTransaction.count({
        where: { organizationId: org.id, itemId: item.id },
      }),
    ).toBe(1);

    const invariants = await request(app, '/stock/invariants', {
      orgId: org.id,
      userId: owner.id,
    });
    expect(invariants.status).toBe(200);
    expect(invariants.body).toEqual({ checked: 1, violations: [] });

    const staff = await prisma.db.user.create({
      data: { clerkId: 'Receive-staff', name: 'Staff' },
    });
    await prisma.db.orgMembership.create({
      data: { organizationId: org.id, userId: staff.id, role: 'STAFF' },
    });
    const forbidden = await request(app, '/stock/invariants', {
      orgId: org.id,
      userId: staff.id,
    });
    expect(forbidden.status).toBe(403);
  });

  it('receives an untracked variant without creating a lot', async () => {
    const { org, owner, item } = await seedOrg('Plain', 'NONE');

    const response = await request(app, '/stock/receive', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { itemId: item.id, quantity: 4, unitCost: 10 },
    });
    expect(response.status).toBe(201);
    expect(response.body.newQuantity).toBe(4);
    expect(
      await prisma.db.stockBatch.count({ where: { organizationId: org.id } }),
    ).toBe(0);

    const ledger = await prisma.db.inventoryTransaction.findFirstOrThrow({
      where: { organizationId: org.id, itemId: item.id },
    });
    expect(ledger.type).toBe('PURCHASE');
    expect(ledger.unitCost?.toString()).toBe('10');
    expect(ledger.quantityAfter.toString()).toBe('4');

    const invariants = await request(app, '/stock/invariants', {
      orgId: org.id,
      userId: owner.id,
    });
    expect(invariants.body).toEqual({ checked: 1, violations: [] });
  });

  it('previews and applies a chemist opening-lot backfill with zero unexplained differences', async () => {
    const org = await prisma.db.organization.create({
      data: { name: 'Backfill', businessType: 'CHEMIST' },
    });
    const owner = await prisma.db.user.create({
      data: { clerkId: 'Backfill-owner', name: 'Owner' },
    });
    await prisma.db.orgMembership.create({
      data: { organizationId: org.id, userId: owner.id, role: 'OWNER' },
    });
    const item = await prisma.db.inventoryItem.create({
      data: {
        organizationId: org.id,
        name: 'Amoxil',
        unit: 'capsule',
        quantity: new Prisma.Decimal(10),
        costPrice: new Prisma.Decimal(20),
        expiryDate: new Date('2027-06-30'),
        trackingMode: 'NONE',
      },
    });
    await prisma.db.stockBatch.createMany({
      data: [
        {
          organizationId: org.id,
          inventoryItemId: item.id,
          batchNumber: 'B1',
          expiryDate: new Date('2027-01-01'),
          quantity: new Prisma.Decimal(5),
          costPrice: new Prisma.Decimal(18),
        },
        {
          organizationId: org.id,
          inventoryItemId: item.id,
          batchNumber: 'B2',
          expiryDate: new Date('2027-02-01'),
          quantity: new Prisma.Decimal(2),
          costPrice: new Prisma.Decimal(19),
        },
      ],
    });

    const preview = await request(app, '/stock/backfill/preview', {
      orgId: org.id,
      userId: owner.id,
    });
    expect(preview.status).toBe(200);
    expect(preview.body.eligible).toBe(true);
    expect(preview.body.differences).toEqual([]);
    const plan = preview.body.items.find(
      (entry: any) => entry.itemId === item.id,
    );
    expect(plan.existingLotTotal).toBe(7);
    expect(plan.lotsToCreate).toEqual([
      expect.objectContaining({
        quantity: 3,
        batchNumber: 'UNTRACKED-OPENING',
        expiryDate: '2027-06-30T00:00:00.000Z',
        unitCost: 20,
      }),
    ]);

    // Dry run writes nothing.
    const beforeApply = await prisma.db.inventoryItem.findUniqueOrThrow({
      where: { id: item.id },
    });
    expect(beforeApply.trackingMode).toBe('NONE');
    expect(
      await prisma.db.stockBatch.count({ where: { inventoryItemId: item.id } }),
    ).toBe(2);

    const applied = await request(app, '/stock/backfill', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
    });
    expect(applied.status).toBe(201);
    expect(applied.body.applied).toBeGreaterThanOrEqual(1);

    const updated = await prisma.db.inventoryItem.findUniqueOrThrow({
      where: { id: item.id },
    });
    expect(updated.trackingMode).toBe('LOT_EXPIRY');
    const lots = await prisma.db.stockBatch.findMany({
      where: { inventoryItemId: item.id },
    });
    expect(lots).toHaveLength(3);
    expect(lots.reduce((sum, lot) => sum + Number(lot.quantity), 0)).toBe(10);
    expect(lots.every((lot) => lot.quantityReceived !== null)).toBe(true);

    const invariants = await request(app, '/stock/invariants', {
      orgId: org.id,
      userId: owner.id,
    });
    expect(
      invariants.body.violations.filter(
        (violation: any) => violation.kind === 'LOT_MISMATCH',
      ),
    ).toEqual([]);
  });

  it('converts capsule → can → box both ways, resolves barcodes and rejects invalid hierarchies', async () => {
    const { org, owner, item } = await seedOrg('Packs', 'NONE');

    const can = await request(app, '/stock/pack-levels', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: {
        variantId: item.id,
        name: 'can',
        quantityPerUnit: 60,
        barcode: 'CAN-1',
      },
    });
    expect(can.status).toBe(201);
    expect(can.body.baseQuantity).toBe(60);

    const box = await request(app, '/stock/pack-levels', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: {
        variantId: item.id,
        name: 'box',
        parentLevelId: can.body.id,
        unitsPerParent: 24,
        barcode: 'BOX-1',
      },
    });
    expect(box.status).toBe(201);
    expect(box.body.baseQuantity).toBe(1440);

    // A second base pack level is rejected.
    const secondBase = await request(app, '/stock/pack-levels', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { variantId: item.id, name: 'tray', quantityPerUnit: 12 },
    });
    expect(secondBase.status).toBe(400);

    // Zero factor rejected.
    const zero = await request(app, '/stock/pack-levels', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: {
        variantId: item.id,
        name: 'pallet',
        parentLevelId: box.body.id,
        unitsPerParent: 0,
      },
    });
    expect(zero.status).toBe(400);

    const lookup = await request(app, '/stock/pack-levels/barcode/BOX-1', {
      orgId: org.id,
      userId: owner.id,
    });
    expect(lookup.status).toBe(200);
    expect(lookup.body.id).toBe(box.body.id);
    expect(lookup.body.baseQuantity).toBe(1440);

    // Receive 5 boxes → 7200 capsules in the running quantity.
    const received = await request(app, '/stock/receive', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { itemId: item.id, quantity: 5, packLevelId: box.body.id },
    });
    expect(received.status).toBe(201);
    expect(received.body.newQuantity).toBe(7200);
    const receiveLedger = await prisma.db.inventoryTransaction.findFirstOrThrow({
      where: { organizationId: org.id, itemId: item.id, type: 'PURCHASE' },
    });
    expect(receiveLedger.enteredQuantity?.toString()).toBe('5');
    expect(receiveLedger.enteredPackLevelId).toBe(box.body.id);
    expect(receiveLedger.quantityChange.toString()).toBe('7200');

    // Sell 3 cans → 180 capsules.
    const sold = await request(app, '/transactions', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { itemId: item.id, type: 'SALE', quantity: 3, packLevelId: can.body.id },
    });
    expect(sold.status).toBe(201);
    expect(sold.body.newQuantity).toBe(7020);
    const saleLedger = await prisma.db.inventoryTransaction.findFirstOrThrow({
      where: { organizationId: org.id, itemId: item.id, type: 'SALE' },
    });
    expect(saleLedger.enteredQuantity?.toString()).toBe('3');
    expect(saleLedger.enteredPackLevelId).toBe(can.body.id);
    expect(saleLedger.quantityChange.toString()).toBe('-180');

    const refreshed = await prisma.db.inventoryItem.findUniqueOrThrow({
      where: { id: item.id },
    });
    expect(refreshed.quantity.toString()).toBe('7020');

    const listing = await request(app, `/stock/pack-levels/${item.id}`, {
      orgId: org.id,
      userId: owner.id,
    });
    expect(listing.status).toBe(200);
    expect(listing.body.levels).toHaveLength(2);
    expect(
      formatMixedQuantity(
        7020,
        listing.body.levels.map((level: any) => ({
          id: level.id,
          name: level.name,
          quantityPerUnit: Number(level.quantityPerUnit),
          parentLevelId: level.parentLevelId,
          unitsPerParent: level.unitsPerParent,
        })),
        'capsule',
      ),
    ).toBe('4 box + 21 can');

    const invariants = await request(app, '/stock/invariants', {
      orgId: org.id,
      userId: owner.id,
    });
    expect(invariants.body).toEqual({ checked: 1, violations: [] });
  });

  it('gates the stock upgrade endpoints behind the stock_lots flag', async () => {
    const { org, owner, item } = await seedOrg('Flagged', 'NONE');
    await prisma.db.featureFlag.deleteMany({ where: { key: 'stock_lots' } });

    const off = await request(app, '/stock/availability', {
      orgId: org.id,
      userId: owner.id,
    });
    expect(off.status).toBe(200);
    expect(off.body).toEqual({ enabled: false });

    const blocked = await request(app, '/stock/receive', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { itemId: item.id, quantity: 1 },
    });
    expect(blocked.status).toBe(403);
    const blockedAnalytics = await request(app, '/stock/analytics/overview', {
      orgId: org.id,
      userId: owner.id,
    });
    expect(blockedAnalytics.status).toBe(403);

    // An organisation-scoped flag turns it on for this org only.
    await prisma.db.featureFlag.create({
      data: {
        key: 'stock_lots',
        scope: 'ORGANIZATION',
        scopeValue: org.id,
        enabled: true,
        rolloutPct: 100,
      },
    });
    const on = await request(app, '/stock/availability', {
      orgId: org.id,
      userId: owner.id,
    });
    expect(on.body).toEqual({ enabled: true });
    const allowed = await request(app, '/stock/receive', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { itemId: item.id, quantity: 2, unitCost: 5 },
    });
    expect(allowed.status).toBe(201);
  });

  it('writes off an expired lot as WASTAGE with the lot override and marks it depleted', async () => {
    const { org, owner, item } = await seedOrg('WriteOff', 'LOT_EXPIRY');
    await receive(org.id, item.id, 8, 'OLD', '2020-01-01', 10);
    const lot = await prisma.db.stockBatch.findFirstOrThrow({
      where: { organizationId: org.id, inventoryItemId: item.id },
    });

    const response = await request(app, `/stock/lots/${lot.id}/write-off`, {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { reason: 'EXPIRED' },
    });
    expect(response.status).toBe(201);
    expect(response.body.writtenOff).toBe(8);
    expect(response.body.newQuantity).toBe(0);

    const after = await prisma.db.stockBatch.findUniqueOrThrow({
      where: { id: lot.id },
    });
    expect(after.quantity.toString()).toBe('0');
    expect(after.status).toBe('DEPLETED');
    const refreshed = await prisma.db.inventoryItem.findUniqueOrThrow({
      where: { id: item.id },
    });
    expect(refreshed.quantity.toString()).toBe('0');

    const ledger = await prisma.db.inventoryTransaction.findFirstOrThrow({
      where: { organizationId: org.id, type: 'WASTAGE' },
    });
    expect(ledger.reason).toBe('EXPIRED');
    expect(ledger.quantityChange.toString()).toBe('-8');
    const links = await prisma.db.inventoryTransactionLot.findMany({
      where: { transactionId: ledger.id },
    });
    expect(links).toHaveLength(1);
    expect(links[0].lotId).toBe(lot.id);
  });

  it('quarantining a lot blocks selling it until re-activated', async () => {
    const { org, owner, item } = await seedOrg('Quarantine', 'LOT');
    await receive(org.id, item.id, 10, 'Q1', '2027-01-01', 10);
    const lot = await prisma.db.stockBatch.findFirstOrThrow({
      where: { organizationId: org.id, inventoryItemId: item.id },
    });

    const quarantine = await request(
      app,
      `/stock/lots/${lot.id}/status`,
      {
        method: 'PATCH',
        orgId: org.id,
        userId: owner.id,
        body: { status: 'QUARANTINED' },
      },
    );
    expect(quarantine.status).toBe(200);
    expect(quarantine.body.status).toBe('QUARANTINED');

    const blocked = await request(app, '/transactions', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { itemId: item.id, type: 'SALE', quantity: 1 },
    });
    expect(blocked.status).toBe(400);

    const reactivate = await request(
      app,
      `/stock/lots/${lot.id}/status`,
      {
        method: 'PATCH',
        orgId: org.id,
        userId: owner.id,
        body: { status: 'ACTIVE' },
      },
    );
    expect(reactivate.status).toBe(200);
    const allowed = await request(app, '/transactions', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { itemId: item.id, type: 'SALE', quantity: 1 },
    });
    expect(allowed.status).toBe(201);
    expect(allowed.body.newQuantity).toBe(9);
  });

  it('reports near-expiry, dead stock and projected waste alerts and hides values from staff', async () => {
    const { org, owner, item } = await seedOrg('Alerts', 'LOT_EXPIRY');
    const expiry = new Date(Date.now() + 5 * 24 * 3600 * 1000).toISOString();
    await receive(org.id, item.id, 10, 'NEAR', expiry, 10);

    const response = await request(app, '/stock/alerts', {
      orgId: org.id,
      userId: owner.id,
    });
    expect(response.status).toBe(200);
    expect(response.body.includeFinance).toBe(true);
    expect(response.body.counts.nearExpiry).toBe(1);
    expect(response.body.counts.deadStock).toBe(1);
    expect(response.body.counts.projectedWaste).toBe(1);
    const near = response.body.alerts.find(
      (alert: { kind: string }) => alert.kind === 'NEAR_EXPIRY',
    );
    expect(near.lotId).toBeTruthy();
    expect(near.daysLeft).toBeGreaterThanOrEqual(4);
    expect(near.daysLeft).toBeLessThanOrEqual(6);
    expect(near.value).toBe(100);

    const staff = await prisma.db.user.create({
      data: { clerkId: 'Alerts-staff', name: 'Staff' },
    });
    await prisma.db.orgMembership.create({
      data: { organizationId: org.id, userId: staff.id, role: 'STAFF' },
    });
    const staffResponse = await request(app, '/stock/alerts', {
      orgId: org.id,
      userId: staff.id,
    });
    expect(staffResponse.status).toBe(200);
    expect(staffResponse.body.includeFinance).toBe(false);
    const staffNear = staffResponse.body.alerts.find(
      (alert: { kind: string }) => alert.kind === 'NEAR_EXPIRY',
    );
    expect('value' in staffNear).toBe(false);

    // Persist the computed alerts as Alert rows.
    const sync = await request(app, '/stock/alerts/sync', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
    });
    expect(sync.status).toBe(201);
    expect(sync.body.synced).toBe(3);
    expect(sync.body.resolved).toBe(0);
    const persisted = await prisma.db.alert.findMany({
      where: { organizationId: org.id },
    });
    expect(persisted.map((alert) => alert.type).sort()).toEqual([
      'DEAD_STOCK',
      'EXPIRY_RISK',
      'STOCK_WASTE',
    ]);

    // Writing off the only lot clears all three conditions.
    const writeOff = await request(app, `/stock/lots/${near.lotId}/write-off`, {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: {},
    });
    expect(writeOff.status).toBe(201);
    const syncAgain = await request(app, '/stock/alerts/sync', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
    });
    expect(syncAgain.body.synced).toBe(0);
    expect(syncAgain.body.resolved).toBe(3);
    const after = await prisma.db.alert.findMany({
      where: { organizationId: org.id },
    });
    expect(after.every((alert) => alert.status === 'RESOLVED')).toBe(true);
  });

  it('marks expired lots EXPIRED and runs the invariant check via maintenance', async () => {
    const { org, owner, item } = await seedOrg('Maintenance', 'LOT_EXPIRY');
    await receive(org.id, item.id, 6, 'OLD', '2020-05-01', 10);
    const before = await prisma.db.stockBatch.findFirstOrThrow({
      where: { organizationId: org.id, inventoryItemId: item.id },
    });
    expect(before.status).toBe('ACTIVE');

    const response = await request(app, '/stock/maintenance/run', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
    });
    expect(response.status).toBe(201);
    expect(response.body.expiredLots).toBe(1);
    expect(response.body.invariants.checked).toBe(1);
    expect(response.body.invariants.violations).toEqual([]);

    const after = await prisma.db.stockBatch.findFirstOrThrow({
      where: { id: before.id },
    });
    expect(after.status).toBe('EXPIRED');
    expect(after.quantity.toString()).toBe('6');

    // Expired lots with stock still appear in alerts so they can be written off.
    const alerts = await request(app, '/stock/alerts', {
      orgId: org.id,
      userId: owner.id,
    });
    expect(
      alerts.body.alerts.some(
        (alert: { kind: string; lotId?: string }) =>
          alert.kind === 'NEAR_EXPIRY' && alert.lotId === before.id,
      ),
    ).toBe(true);
  });

  it('returns part of a lot to the supplier as a RETURN movement and depletes it when empty', async () => {
    const { org, owner, item } = await seedOrg('Return', 'LOT_EXPIRY');
    await receive(org.id, item.id, 10, 'RET', '2027-04-01', 12);
    const lot = await prisma.db.stockBatch.findFirstOrThrow({
      where: { organizationId: org.id, inventoryItemId: item.id },
    });

    const partial = await request(
      app,
      `/stock/lots/${lot.id}/return-to-supplier`,
      {
        method: 'POST',
        orgId: org.id,
        userId: owner.id,
        body: { quantity: 3 },
      },
    );
    expect(partial.status).toBe(201);
    expect(partial.body.returned).toBe(3);
    expect(partial.body.newQuantity).toBe(7);
    const afterPartial = await prisma.db.stockBatch.findUniqueOrThrow({
      where: { id: lot.id },
    });
    expect(afterPartial.quantity.toString()).toBe('7');
    expect(afterPartial.status).toBe('ACTIVE');

    const ledger = await prisma.db.inventoryTransaction.findFirstOrThrow({
      where: { organizationId: org.id, type: 'RETURN' },
    });
    expect(ledger.reason).toBe('RETURN_TO_SUPPLIER');
    expect(ledger.quantityChange.toString()).toBe('-3');
    const links = await prisma.db.inventoryTransactionLot.findMany({
      where: { transactionId: ledger.id },
    });
    expect(links).toHaveLength(1);
    expect(Number(links[0].quantity)).toBe(3);

    const tooMuch = await request(
      app,
      `/stock/lots/${lot.id}/return-to-supplier`,
      {
        method: 'POST',
        orgId: org.id,
        userId: owner.id,
        body: { quantity: 99 },
      },
    );
    expect(tooMuch.status).toBe(400);

    const rest = await request(
      app,
      `/stock/lots/${lot.id}/return-to-supplier`,
      {
        method: 'POST',
        orgId: org.id,
        userId: owner.id,
        body: {},
      },
    );
    expect(rest.status).toBe(201);
    expect(rest.body.returned).toBe(7);
    expect(rest.body.newQuantity).toBe(0);
    const afterRest = await prisma.db.stockBatch.findUniqueOrThrow({
      where: { id: lot.id },
    });
    expect(afterRest.status).toBe('DEPLETED');
    const refreshed = await prisma.db.inventoryItem.findUniqueOrThrow({
      where: { id: item.id },
    });
    expect(refreshed.quantity.toString()).toBe('0');
  });

  it('lets a manager enable lot tracking on any variant with an opening lot, and refuses to disable it with stock', async () => {
    const { org, owner, item } = await seedOrg('OptIn', 'NONE');
    await receive(org.id, item.id, 10, 'OPEN-PRE', '2027-01-01', 5);

    const enable = await request(app, `/stock/tracking/${item.id}`, {
      method: 'PATCH',
      orgId: org.id,
      userId: owner.id,
      body: { trackingMode: 'LOT_EXPIRY' },
    });
    expect(enable.status).toBe(200);
    expect(enable.body.trackingMode).toBe('LOT_EXPIRY');

    const refreshed = await prisma.db.inventoryItem.findUniqueOrThrow({
      where: { id: item.id },
    });
    expect(refreshed.trackingMode).toBe('LOT_EXPIRY');
    const lots = await prisma.db.stockBatch.findMany({
      where: { organizationId: org.id, inventoryItemId: item.id },
    });
    expect(lots).toHaveLength(1);
    expect(lots[0].quantity.toString()).toBe('10');
    expect(lots[0].quantityReceived?.toString()).toBe('10');
    expect(lots[0].status).toBe('ACTIVE');

    const sale = await request(app, '/transactions', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { itemId: item.id, type: 'SALE', quantity: 2 },
    });
    expect(sale.status).toBe(201);
    expect(sale.body.newQuantity).toBe(8);

    const disable = await request(app, `/stock/tracking/${item.id}`, {
      method: 'PATCH',
      orgId: org.id,
      userId: owner.id,
      body: { trackingMode: 'NONE' },
    });
    expect(disable.status).toBe(400);

    const staff = await prisma.db.user.create({
      data: { clerkId: 'OptIn-staff', name: 'Staff' },
    });
    await prisma.db.orgMembership.create({
      data: { organizationId: org.id, userId: staff.id, role: 'STAFF' },
    });
    const forbidden = await request(app, `/stock/tracking/${item.id}`, {
      method: 'PATCH',
      orgId: org.id,
      userId: staff.id,
      body: { trackingMode: 'LOT' },
    });
    expect(forbidden.status).toBe(403);
  });
});
