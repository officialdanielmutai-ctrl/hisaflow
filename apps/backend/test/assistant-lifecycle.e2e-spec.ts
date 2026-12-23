import { INestApplication } from '@nestjs/common';
import { Prisma, TransactionType } from '@prisma/client';
import { PrismaService } from '../src/infrastructure/prisma.service';
import { createE2eApp, request, truncateAll } from './utils/e2e-app';

/**
 * Live verification of the assistant's single governed write path against a
 * real Postgres database. This closes the "staging e2e pending" item for the
 * assistant foundation: it proves, with a database, that a write cannot mutate
 * without an approved proposal, that approved args are immutable, that
 * execution is idempotent, and that tenants are isolated.
 *
 * Auth is the harness's header-driven Clerk stub (see e2e-app.ts); feature
 * flags are seeded per test. No model provider is called — this exercises the
 * deterministic propose/approve/execute contract, not the LLM loop.
 */
describe('Assistant governed write path (e2e, real Postgres)', () => {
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
    await prisma.db.featureFlag.createMany({
      data: [
        { key: 'assistant.read', scope: 'GLOBAL', scopeValue: '', enabled: true, rolloutPct: 100 },
        { key: 'assistant.write', scope: 'GLOBAL', scopeValue: '', enabled: true, rolloutPct: 100 },
        { key: 'assistant.communicate', scope: 'GLOBAL', scopeValue: '', enabled: true, rolloutPct: 100 },
      ],
    });
  });

  async function seedOrg(label: string, businessType: string) {
    const org = await prisma.db.organization.create({
      data: { name: label, businessType },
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
        quantity: new Prisma.Decimal('10'),
        reorderThreshold: new Prisma.Decimal('5'),
        sellingPrice: new Prisma.Decimal('120'),
      },
    });
    return { org, owner, item };
  }

  it('offers the org its vertical tool set only', async () => {
    const { org, owner } = await seedOrg('Toolset', 'DUKA');

    const response = await request(app, '/assistant/tools', {
      orgId: org.id,
      userId: owner.id,
    });

    expect(response.status).toBe(200);
    const names = (response.body.tools as Array<{ name: string }>).map((t) => t.name);
    expect(names).toContain('record_sale');
    expect(names).toContain('create_note');
    expect(names).toContain('list_inventory');
    expect(names).not.toContain('create_subscriber');
    expect(names).not.toContain('create_booking');
  });

  it('auto-runs a read tool against the database', async () => {
    const { org, owner, item } = await seedOrg('Read', 'DUKA');
    await prisma.db.inventoryItem.update({
      where: { id: item.id },
      data: { quantity: new Prisma.Decimal('2') },
    });

    const response = await request(app, '/assistant/tools/get_low_stock/run', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { args: { limit: 10 } },
    });

    expect(response.status).toBe(201);
    expect(response.body.result).toEqual([
      expect.objectContaining({ id: item.id, quantity: 2 }),
    ]);
  });

  it('lists inventory for the org and returns an empty list (never invented rows)', async () => {
    const { org, owner, item } = await seedOrg('ListInventory', 'GUEST_HOUSE');

    const withItems = await request(app, '/assistant/tools/list_inventory/run', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { args: { limit: 20 } },
    });
    expect(withItems.status).toBe(201);
    expect(withItems.body.result).toEqual([
      expect.objectContaining({ id: item.id, name: expect.any(String) }),
    ]);

    // An org with no inventory must get an empty list, which is what lets the
    // assistant say "no items" instead of hallucinating products.
    const empty = await seedOrg('ListInventoryEmpty', 'GUEST_HOUSE');
    await prisma.db.inventoryItem.deleteMany({
      where: { organizationId: empty.org.id },
    });
    const emptyResponse = await request(app, '/assistant/tools/list_inventory/run', {
      method: 'POST',
      orgId: empty.org.id,
      userId: empty.owner.id,
      body: { args: {} },
    });
    expect(emptyResponse.status).toBe(201);
    expect(emptyResponse.body.result).toEqual([]);
  });

  it('uses product names for default variants and resolves named sale proposals', async () => {
    const { org, owner } = await seedOrg('ProductVariant', 'DUKA');
    const product = await prisma.db.product.create({
      data: { organizationId: org.id, name: 'Unga' },
    });
    const variant = await prisma.db.inventoryItem.create({
      data: {
        organizationId: org.id,
        productId: product.id,
        name: 'Default',
        unit: '2 kg bag',
        quantity: new Prisma.Decimal('10'),
        reorderThreshold: new Prisma.Decimal('0'),
      },
    });

    const listed = await request(app, '/assistant/tools/list_inventory/run', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { args: {} },
    });
    expect(listed.status).toBe(201);
    expect(listed.body.result).toContainEqual(
      expect.objectContaining({ id: variant.id, name: 'Unga', unit: '2 kg bag' }),
    );

    const searched = await request(app, '/assistant/tools/search_inventory/run', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { args: { query: 'Unga' } },
    });
    expect(searched.status).toBe(201);
    expect(searched.body.result).toContainEqual(
      expect.objectContaining({ id: variant.id, name: 'Unga' }),
    );

    const proposed = await request(app, '/assistant/proposals', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: {
        tool: 'record_sale',
        args: { itemName: 'Unga', quantity: 3 },
      },
    });
    expect(proposed.status).toBe(201);
    expect(proposed.body.proposal.args).toMatchObject({
      itemId: variant.id,
      quantity: 3,
    });
    expect(proposed.body.proposal.summary).toContain('Unga');
  });

  it('reads and proposes shared inventory tools with no feature-flag rows (default on)', async () => {
    // Production applies the schema with `prisma db push`, so the flag table can
    // be empty. The assistant must still work across verticals; this is the
    // regression guard for the production report that no tool was offered.
    const { org, owner, item } = await seedOrg('DefaultOn', 'GUEST_HOUSE');
    await prisma.db.featureFlag.deleteMany({});

    const read = await request(app, '/assistant/tools/list_inventory/run', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { args: {} },
    });
    expect(read.status).toBe(201);
    expect(read.body.result).toEqual([
      expect.objectContaining({ id: item.id, name: expect.any(String) }),
    ]);

    const proposed = await request(app, '/assistant/proposals', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: {
        tool: 'create_inventory_item',
        args: { name: 'Minibar water', unit: 'bottle', quantity: 24 },
      },
    });
    expect(proposed.status).toBe(201);
    expect(proposed.body.proposal).toMatchObject({
      tool: 'create_inventory_item',
      status: 'PROPOSED',
    });
  });

  it('turns a body-only note draft into a committed note', async () => {
    const { org, owner } = await seedOrg('NoteDraft', 'GUEST_HOUSE');

    const proposed = await request(app, '/assistant/proposals', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: {
        tool: 'create_note',
        args: { content: 'Call the plumber tomorrow' },
      },
    });
    expect(proposed.status).toBe(201);
    expect(proposed.body.proposal).toMatchObject({
      tool: 'create_note',
      status: 'PROPOSED',
    });
    expect(proposed.body.proposal.args.title).toBe('Call the plumber tomorrow');

    const id = proposed.body.proposal.id as string;
    await request(app, `/assistant/proposals/${id}/approve`, {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
    });
    const executed = await request(app, `/assistant/proposals/${id}/execute`, {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
    });
    expect(executed.status).toBe(201);

    const note = await prisma.db.note.findFirst({
      where: { organizationId: org.id },
    });
    expect(note?.title).toBe('Call the plumber tomorrow');
  });

  it('approves and executes atomically without mutating beforehand, and is idempotent', async () => {
    const { org, owner, item } = await seedOrg('Write', 'DUKA');

    const proposed = await request(app, '/assistant/proposals', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { tool: 'record_sale', args: { itemId: item.id, quantity: 3 } },
    });
    expect(proposed.status).toBe(201);
    expect(proposed.body.proposal).toMatchObject({
      tool: 'record_sale',
      status: 'PROPOSED',
      riskLevel: 'medium',
    });
    const proposalId = proposed.body.proposal.id as string;

    // Proposed only: stock untouched, no ledger row.
    expect(
      (await prisma.db.inventoryItem.findUniqueOrThrow({ where: { id: item.id } })).quantity.toString(),
    ).toBe('10');
    expect(await prisma.db.inventoryTransaction.count()).toBe(0);

    // Cannot execute before approval.
    const premature = await request(app, `/assistant/proposals/${proposalId}/execute`, {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
    });
    expect(premature.status).toBe(403);
    expect(await prisma.db.inventoryTransaction.count()).toBe(0);

    const approved = await request(app, `/assistant/proposals/${proposalId}/approve`, {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
    });
    expect(approved.status).toBe(201);
    expect(approved.body.proposal.status).toBe('EXECUTED');
    expect(approved.body.proposal.execution).toMatchObject({
      status: 'EXECUTED',
      idempotent: false,
    });

    expect(
      (await prisma.db.inventoryItem.findUniqueOrThrow({ where: { id: item.id } })).quantity.toString(),
    ).toBe('7');
    expect(await prisma.db.inventoryTransaction.count()).toBe(1);

    const again = await request(app, `/assistant/proposals/${proposalId}/execute`, {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
    });
    expect(again.status).toBe(201);
    expect(again.body).toMatchObject({ status: 'EXECUTED', idempotent: true });
    expect(
      (await prisma.db.inventoryItem.findUniqueOrThrow({ where: { id: item.id } })).quantity.toString(),
    ).toBe('7');
    expect(await prisma.db.inventoryTransaction.count()).toBe(1);
  });

  it('lists an assistant-approved sale in transactions and counts it on the dashboard', async () => {
    const { org, owner, item } = await seedOrg('AssistantSaleVisibility', 'DUKA');

    const proposed = await request(app, '/assistant/proposals', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { tool: 'record_sale', args: { itemId: item.id, quantity: 3 } },
    });
    expect(proposed.status).toBe(201);
    const proposalId = proposed.body.proposal.id as string;

    const approved = await request(app, `/assistant/proposals/${proposalId}/approve`, {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
    });
    expect(approved.status).toBe(201);
    expect(approved.body.proposal.status).toBe('EXECUTED');

    const ledger = await prisma.db.inventoryTransaction.findFirstOrThrow({
      where: { organizationId: org.id, itemId: item.id, type: 'SALE' },
    });
    expect(Number(ledger.quantityChange)).toBe(-3);

    // The two screens the user checks after approving must see the sale: the
    // list endpoint behind Sales (/transactions) and the Home dashboard KPIs.
    const transactions = await request(app, '/transactions', {
      orgId: org.id,
      userId: owner.id,
    });
    expect(transactions.status).toBe(200);
    expect(transactions.body).toContainEqual(
      expect.objectContaining({ id: ledger.id, type: 'SALE', quantity: -3 }),
    );

    const dashboard = await request(app, '/analytics/dashboard', {
      orgId: org.id,
      userId: owner.id,
    });
    expect(dashboard.status).toBe(200);
    expect(dashboard.body.kpis.todaySales).toBe(360);
    expect(dashboard.body.selectedPeriod.salesTotal).toBe(360);
  });

  it('applies a chemist assistant sale when the item stock has no batch rows', async () => {
    const { org, owner, item } = await seedOrg('ChemistUntracked', 'CHEMIST');
    expect(
      await prisma.db.stockBatch.count({ where: { organizationId: org.id } }),
    ).toBe(0);

    const proposed = await request(app, '/assistant/proposals', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { tool: 'record_sale', args: { itemId: item.id, quantity: 3 } },
    });
    expect(proposed.status).toBe(201);
    const proposalId = proposed.body.proposal.id as string;

    const approved = await request(app, `/assistant/proposals/${proposalId}/approve`, {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
    });
    expect(approved.status).toBe(201);
    expect(approved.body.proposal.status).toBe('EXECUTED');
    expect(approved.body.proposal.execution).toMatchObject({
      status: 'EXECUTED',
      idempotent: false,
    });

    expect(
      (
        await prisma.db.inventoryItem.findUniqueOrThrow({ where: { id: item.id } })
      ).quantity.toString(),
    ).toBe('7');
    const ledger = await prisma.db.inventoryTransaction.findFirstOrThrow({
      where: { organizationId: org.id, itemId: item.id, type: 'SALE' },
    });
    expect(Number(ledger.quantityChange)).toBe(-3);
  });

  it('lets an ISP record a one-off stock sale and report fleet revenue', async () => {
    const { org, owner, item } = await seedOrg('IspStockSale', 'ISP');

    const proposed = await request(app, '/assistant/proposals', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { tool: 'record_sale', args: { itemId: item.id, quantity: 3 } },
    });
    expect(proposed.status).toBe(201);
    expect(proposed.body.proposal.tool).toBe('record_sale');
    const proposalId = proposed.body.proposal.id as string;

    const approved = await request(app, `/assistant/proposals/${proposalId}/approve`, {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
    });
    expect(approved.status).toBe(201);
    expect(approved.body.proposal.status).toBe('EXECUTED');

    expect(
      (
        await prisma.db.inventoryItem.findUniqueOrThrow({ where: { id: item.id } })
      ).quantity.toString(),
    ).toBe('7');
    const ledger = await prisma.db.inventoryTransaction.findFirstOrThrow({
      where: { organizationId: org.id, itemId: item.id, type: 'SALE' },
    });
    expect(Number(ledger.quantityChange)).toBe(-3);

    // The ISP revenue read is the same dashboard summary the Home screen uses.
    const revenue = await request(app, '/assistant/tools/get_fleet_revenue/run', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { args: {} },
    });
    expect(revenue.status).toBe(201);
    expect(revenue.body.result).toEqual(
      expect.objectContaining({
        monthlyRevenue: 360,
        subscriptionRevenue: 0,
        stockSalesRevenue: 360,
        subscribers: expect.objectContaining({ total: 0, activeRate: 0 }),
      }),
    );

    // The Home screen's Monthly Revenue card reads this endpoint: the approved
    // direct stock sale (3 × 120) must show there as well.
    const dashboard = await request(app, '/isp/dashboard', {
      orgId: org.id,
      userId: owner.id,
    });
    expect(dashboard.status).toBe(200);
    expect(dashboard.body.monthlyRevenue).toBe(360);
    expect(dashboard.body.stockSalesRevenue).toBe(360);
  });

  it('permanently deletes an unused inventory product and refuses one with stock history', async () => {
    const { org, owner } = await seedOrg('HardDelete', 'DUKA');

    const product = await prisma.db.product.create({
      data: {
        organizationId: org.id,
        name: 'Unused item',
        variants: {
          create: [
            {
              organizationId: org.id,
              name: 'Default',
              unit: 'units',
              quantity: new Prisma.Decimal('5'),
            },
          ],
        },
      },
      include: { variants: true },
    });
    const variantId = product.variants[0].id;

    const deleted = await request(app, `/inventory/products/${product.id}`, {
      method: 'DELETE',
      orgId: org.id,
      userId: owner.id,
    });
    expect(deleted.status).toBe(200);
    expect(deleted.body).toEqual({
      deleted: true,
      productId: product.id,
      removedVariants: 1,
    });
    expect(
      await prisma.db.product.findUnique({ where: { id: product.id } }),
    ).toBeNull();
    expect(
      await prisma.db.inventoryItem.findUnique({ where: { id: variantId } }),
    ).toBeNull();

    const sold = await prisma.db.product.create({
      data: {
        organizationId: org.id,
        name: 'Sold item',
        variants: {
          create: [
            {
              organizationId: org.id,
              name: 'Default',
              unit: 'units',
              quantity: new Prisma.Decimal('4'),
              sellingPrice: new Prisma.Decimal('120'),
            },
          ],
        },
      },
      include: { variants: true },
    });
    const soldVariantId = sold.variants[0].id;
    await prisma.db.inventoryTransaction.create({
      data: {
        organizationId: org.id,
        itemId: soldVariantId,
        type: TransactionType.SALE,
        quantityBefore: new Prisma.Decimal('5'),
        quantityChange: new Prisma.Decimal('-1'),
        quantityAfter: new Prisma.Decimal('4'),
      },
    });

    const blocked = await request(app, `/inventory/products/${sold.id}`, {
      method: 'DELETE',
      orgId: org.id,
      userId: owner.id,
    });
    expect(blocked.status).toBe(409);
    expect(blocked.body.message).toMatch(/recorded stock history/);
    expect(
      await prisma.db.product.findUnique({ where: { id: sold.id } }),
    ).not.toBeNull();
    expect(
      await prisma.db.inventoryItem.findUnique({ where: { id: soldVariantId } }),
    ).not.toBeNull();
  });

  it('refuses to execute approved arguments that changed after approval', async () => {
    const { org, owner, item } = await seedOrg('Immutable', 'DUKA');

    const proposed = await request(app, '/assistant/proposals', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { tool: 'record_sale', args: { itemId: item.id, quantity: 3 } },
    });
    const proposalId = proposed.body.proposal.id as string;
    // Model an approval whose execution has not happened yet, then tamper with
    // the payload out-of-band. (A normal approve already executes atomically.)
    await prisma.db.assistantProposal.update({
      where: { id: proposalId },
      data: { status: 'APPROVED', decidedAt: new Date(), decidedBy: owner.id },
    });

    // Tamper with the approved payload out-of-band.
    await prisma.db.assistantProposal.update({
      where: { id: proposalId },
      data: { argsJson: JSON.stringify({ itemId: item.id, quantity: 999 }) },
    });

    const executed = await request(app, `/assistant/proposals/${proposalId}/execute`, {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
    });
    expect(executed.status).toBe(400);
    expect(await prisma.db.inventoryTransaction.count()).toBe(0);
    const failed = await prisma.db.assistantProposal.findUniqueOrThrow({
      where: { id: proposalId },
    });
    expect(failed.status).toBe('FAILED');
    expect(failed.errorMessage).toContain('changed after approval');
  });

  it('isolates proposals across tenants', async () => {
    const a = await seedOrg('TenantA', 'DUKA');
    const b = await seedOrg('TenantB', 'DUKA');

    const proposed = await request(app, '/assistant/proposals', {
      method: 'POST',
      orgId: a.org.id,
      userId: a.owner.id,
      body: { tool: 'record_sale', args: { itemId: a.item.id, quantity: 1 } },
    });
    const proposalId = proposed.body.proposal.id as string;

    // Org B cannot see or act on org A's proposal.
    const list = await request(app, '/assistant/proposals', {
      orgId: b.org.id,
      userId: b.owner.id,
    });
    expect(list.body.proposals).toHaveLength(0);

    const approve = await request(app, `/assistant/proposals/${proposalId}/approve`, {
      method: 'POST',
      orgId: b.org.id,
      userId: b.owner.id,
    });
    expect(approve.status).toBe(404);
  });

  it('denies a write when its feature flag is off', async () => {
    const { org, owner, item } = await seedOrg('FlagOff', 'DUKA');
    await prisma.db.featureFlag.updateMany({
      where: { key: 'assistant.write' },
      data: { enabled: false },
    });

    const proposed = await request(app, '/assistant/proposals', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { tool: 'record_sale', args: { itemId: item.id, quantity: 1 } },
    });
    expect(proposed.status).toBe(403);
    expect(await prisma.db.assistantProposal.count()).toBe(0);
  });

  it('revise creates a new version and supersedes the old proposal', async () => {
    const { org, owner, item } = await seedOrg('Revise', 'DUKA');

    const proposed = await request(app, '/assistant/proposals', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { tool: 'record_sale', args: { itemId: item.id, quantity: 3 } },
    });
    const originalId = proposed.body.proposal.id as string;
    expect(proposed.body.proposal.version).toBe(1);

    const revised = await request(app, `/assistant/proposals/${originalId}/revise`, {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { args: { itemId: item.id, quantity: 5 } },
    });
    expect(revised.status).toBe(201);
    expect(revised.body.proposal.id).not.toBe(originalId);
    expect(revised.body.proposal.version).toBe(2);
    expect(revised.body.proposal.status).toBe('PROPOSED');
    expect(revised.body.proposal.args).toMatchObject({ quantity: 5 });

    const superseded = await prisma.db.assistantProposal.findUniqueOrThrow({
      where: { id: originalId },
    });
    expect(superseded.status).toBe('REJECTED');

    const newId = revised.body.proposal.id as string;
    await request(app, `/assistant/proposals/${newId}/approve`, {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
    });
    const executed = await request(app, `/assistant/proposals/${newId}/execute`, {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
    });
    expect(executed.status).toBe(201);
    expect(
      (await prisma.db.inventoryItem.findUniqueOrThrow({ where: { id: item.id } })).quantity.toString(),
    ).toBe('5');
  });

  it('a rejected proposal can never be executed', async () => {
    const { org, owner, item } = await seedOrg('Reject', 'DUKA');

    const proposed = await request(app, '/assistant/proposals', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { tool: 'record_sale', args: { itemId: item.id, quantity: 2 } },
    });
    const proposalId = proposed.body.proposal.id as string;

    const rejected = await request(app, `/assistant/proposals/${proposalId}/reject`, {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
    });
    expect(rejected.status).toBe(201);
    expect(rejected.body.proposal.status).toBe('REJECTED');

    const approve = await request(app, `/assistant/proposals/${proposalId}/approve`, {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
    });
    expect(approve.status).toBeGreaterThanOrEqual(400);

    const execute = await request(app, `/assistant/proposals/${proposalId}/execute`, {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
    });
    expect(execute.status).toBeGreaterThanOrEqual(400);
    expect(await prisma.db.inventoryTransaction.count()).toBe(0);
  });

  it('records and lists an unsupported intent through the utility tool', async () => {
    const { org, owner } = await seedOrg('Fallback', 'DUKA');

    const logged = await request(app, '/assistant/tools/log_unsupported_intent/run', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { args: { request: 'file my KRA return for last month' } },
    });
    expect(logged.status).toBe(201);
    expect(logged.body.result).toEqual({ recorded: true });

    const listed = await request(app, '/assistant/unsupported', {
      orgId: org.id,
      userId: owner.id,
    });
    expect(listed.status).toBe(200);
    expect(listed.body.intents).toHaveLength(1);
    expect(listed.body.intents[0]).toMatchObject({
      organizationId: org.id,
      intent: 'file my KRA return for last month',
    });
  });

  it('communicate tools only send after approval and honour opt-out consent', async () => {
    const { org, owner } = await seedOrg('Comms', 'DUKA');
    const recipient = 'customer@example.com';

    const proposed = await request(app, '/assistant/proposals', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: {
        tool: 'send_email',
        args: { recipient, subject: 'Your order', message: 'Ready for pickup.' },
      },
    });
    expect(proposed.status).toBe(201);
    // No message is sent while it is only proposed.
    expect(await prisma.db.assistantOutboundMessage.count()).toBe(0);

    const proposalId = proposed.body.proposal.id as string;
    await request(app, `/assistant/proposals/${proposalId}/approve`, {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
    });
    const executed = await request(app, `/assistant/proposals/${proposalId}/execute`, {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
    });
    expect(executed.status).toBe(201);
    expect(executed.body.result).toMatchObject({ status: 'MOCKED', recipient });

    const sent = await prisma.db.assistantOutboundMessage.findMany({
      where: { organizationId: org.id },
    });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ channel: 'EMAIL', status: 'MOCKED', recipient });

    // A recorded opt-out blocks a new proposal at build time.
    await prisma.db.communicationConsent.create({
      data: { clerkUserId: 'opted-out-customer', email: recipient, emailStatus: 'OPTED_OUT' },
    });
    const blocked = await request(app, '/assistant/proposals', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: {
        tool: 'send_email',
        args: { recipient, subject: 'Again', message: 'Second message.' },
      },
    });
    expect(blocked.status).toBe(403);
    expect(await prisma.db.assistantProposal.count({ where: { organizationId: org.id } })).toBe(1);
  });

  it('runs a vertical tool end to end (ISP create_subscriber)', async () => {
    const { org, owner } = await seedOrg('Isp', 'ISP');

    const proposed = await request(app, '/assistant/proposals', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: {
        tool: 'create_subscriber',
        args: { name: 'John Doe', phone: '0712345678' },
      },
    });
    expect(proposed.status).toBe(201);
    expect(proposed.body.proposal.tool).toBe('create_subscriber');
    const proposalId = proposed.body.proposal.id as string;

    await request(app, `/assistant/proposals/${proposalId}/approve`, {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
    });
    const executed = await request(app, `/assistant/proposals/${proposalId}/execute`, {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
    });
    expect(executed.status).toBe(201);
    expect(executed.body.status).toBe('EXECUTED');

    const subscriber = await prisma.db.subscriber.findFirst({
      where: { organizationId: org.id },
    });
    expect(subscriber).toMatchObject({ name: 'John Doe', phone: '0712345678' });
  });

  it('persists a note due date approved through the governed path', async () => {
    const { org, owner } = await seedOrg('NoteDue', 'DUKA');

    const proposed = await request(app, '/assistant/proposals', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: {
        tool: 'create_note',
        args: {
          title: 'Call plumber',
          dueDate: '2026-10-20T09:00:00Z',
        },
      },
    });
    expect(proposed.status).toBe(201);
    expect(proposed.body.proposal.args.dueDate).toBe('2026-10-20T09:00:00.000Z');

    const proposalId = proposed.body.proposal.id as string;
    await request(app, `/assistant/proposals/${proposalId}/approve`, {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
    });
    const executed = await request(app, `/assistant/proposals/${proposalId}/execute`, {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
    });
    expect(executed.status).toBe(201);

    const note = await prisma.db.note.findFirst({
      where: { organizationId: org.id },
    });
    expect(note?.dueDate?.toISOString()).toBe('2026-10-20T09:00:00.000Z');
  });

  it('remembers a conversation, scoped to the user, and returns its turns', async () => {
    const { org, owner } = await seedOrg('Memory', 'GUEST_HOUSE');

    const first = await request(app, '/assistant/chat', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { message: 'hello' },
    });
    expect(first.status).toBe(201);
    expect(typeof first.body.conversationId).toBe('string');
    const conversationId = first.body.conversationId as string;

    const second = await request(app, '/assistant/chat', {
      method: 'POST',
      orgId: org.id,
      userId: owner.id,
      body: { message: 'and again', conversationId },
    });
    expect(second.status).toBe(201);
    expect(second.body.conversationId).toBe(conversationId);

    const messages = await request(app, `/assistant/conversations/${conversationId}/messages`, {
      orgId: org.id,
      userId: owner.id,
    });
    expect(messages.status).toBe(200);
    expect(
      (messages.body.messages as Array<{ role: string }>).map((m) => m.role),
    ).toEqual(['user', 'assistant', 'user', 'assistant']);

    // Another member of the same org cannot read someone else's thread.
    const other = await prisma.db.user.create({
      data: { clerkId: 'Memory-other', name: 'Other' },
    });
    await prisma.db.orgMembership.create({
      data: { organizationId: org.id, userId: other.id, role: 'STAFF' },
    });
    const denied = await request(app, `/assistant/conversations/${conversationId}/messages`, {
      orgId: org.id,
      userId: other.id,
    });
    expect(denied.status).toBe(200);
    expect(denied.body.messages).toEqual([]);
  });
});
