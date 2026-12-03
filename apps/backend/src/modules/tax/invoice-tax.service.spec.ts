import { Prisma } from '@prisma/client';
import { InvoiceTaxService } from './invoice-tax.service';
import { TaxFilingService } from './tax-filing.service';

interface BuildSeed {
  vatRegistered?: boolean;
  turnoverTaxRegistered?: boolean;
  defaultTaxCategoryId?: string | null;
  taxCategoryStatus?: 'DRAFT' | 'VERIFIED' | 'RETIRED';
  taxCategoryKind?: 'STANDARD' | 'ZERO_RATED' | 'EXEMPT' | 'TOT' | 'NON_VAT';
  taxCategoryEffectiveFrom?: Date;
  taxCategoryEffectiveTo?: Date | null;
  taxCategoryRate?: string;
  roomTotal?: string;
  consumptionTotal?: string;
  lineTaxSum?: string;
  lineItems?: Array<{
    id: string;
    quantity: Prisma.Decimal;
    unitPrice: Prisma.Decimal;
    taxRate: Prisma.Decimal;
  }>;
  invoiceStatus?: 'DRAFT' | 'ISSUED' | 'PARTIAL' | 'PAID' | 'VOIDED';
  amountPaid?: string;
  sourceRoomTotal?: string | null;
  pricesIncludeTax?: boolean;
}

function build(seed: BuildSeed = {}) {
  const vatRegistered = seed.vatRegistered ?? false;
  const turnoverTaxRegistered = seed.turnoverTaxRegistered ?? false;
  const defaultTaxCategoryId = seed.defaultTaxCategoryId === undefined
    ? 'cat_1'
    : seed.defaultTaxCategoryId;

  const invoiceCreate = jest.fn(
    async ({ data }: { data: Record<string, unknown> }) => ({
      id: 'inv_1',
      ...data,
    }),
  );
  const invoiceUpdate = jest.fn(async (_args: unknown) => ({ id: 'inv_1' }));
  const invoiceFindUniqueOrThrow = jest.fn(async () => ({
    organizationId: 'org_1',
    roomTotal: new Prisma.Decimal(seed.roomTotal ?? '0'),
    consumptionTotal: new Prisma.Decimal(seed.consumptionTotal ?? '0'),
    sourceRoomTotal:
      seed.sourceRoomTotal === null
        ? null
        : new Prisma.Decimal(seed.sourceRoomTotal ?? seed.roomTotal ?? '0'),
    sourceConsumptionTotal: new Prisma.Decimal(seed.consumptionTotal ?? '0'),
    sourceAdjustmentsTotal: new Prisma.Decimal('0'),
    pricesIncludeTax: seed.pricesIncludeTax ?? true,
    taxRate: new Prisma.Decimal(
      seed.taxCategoryRate ?? (vatRegistered ? '0.16' : '0'),
    ),
    taxCategoryId: vatRegistered ? 'cat_1' : null,
    taxCategoryCode: vatRegistered ? 'STD' : null,
    taxCategoryName: vatRegistered ? 'Standard VAT' : null,
    taxTotal: new Prisma.Decimal('0'),
    status: seed.invoiceStatus ?? 'DRAFT',
    amountPaid: new Prisma.Decimal(seed.amountPaid ?? '0'),
    lineItems: seed.lineItems ?? [],
  }));
  const lineUpdate = jest.fn(async () => ({ id: 'line_1' }));
  const lineCreate = jest.fn(
    async ({ data }: { data: Record<string, unknown> }) => ({
      id: 'line_1',
      ...data,
    }),
  );
  const lineAggregate = jest.fn(async () => ({
    _sum: { taxAmount: new Prisma.Decimal(seed.lineTaxSum ?? '0') },
  }));
  const registrationFindUnique = jest.fn(async () =>
    vatRegistered || turnoverTaxRegistered
      ? { vatRegistered, defaultTaxCategoryId, pricesIncludeTax: true }
      : null,
  );
  const categoryFindUnique = jest.fn(async () => ({
    id: 'cat_1',
    code: 'STD',
    name: 'Standard VAT',
    rate: new Prisma.Decimal(seed.taxCategoryRate ?? '0.16'),
    kind: seed.taxCategoryKind ?? 'STANDARD',
    status: seed.taxCategoryStatus ?? 'VERIFIED',
    effectiveFrom: seed.taxCategoryEffectiveFrom ?? new Date('2020-01-01'),
    effectiveTo: seed.taxCategoryEffectiveTo ?? null,
  }));
  const ensureRecord = jest.fn(async () => null);

  const client = {
    invoice: {
      create: invoiceCreate,
      update: invoiceUpdate,
      findUniqueOrThrow: invoiceFindUniqueOrThrow,
    },
    invoiceLineItem: {
      create: lineCreate,
      update: lineUpdate,
      aggregate: lineAggregate,
    },
    taxRegistration: { findUnique: registrationFindUnique },
    taxCategory: { findUnique: categoryFindUnique },
  };

  const service = new InvoiceTaxService({
    ensureRecord,
  } as unknown as TaxFilingService);
  return {
    service,
    client: client as never,
    invoiceCreate,
    invoiceUpdate,
    lineCreate,
    lineUpdate,
    lineAggregate,
    categoryFindUnique,
    ensureRecord,
  };
}

describe('InvoiceTaxService (Phase B)', () => {
  describe('createInvoice', () => {
    it('writes taxTotal 0 for a non-tax-registered org', async () => {
      const { service, client, invoiceCreate } = build({ vatRegistered: false });

      await service.createInvoice(client, {
        data: {
          organizationId: 'org_1',
          roomTotal: new Prisma.Decimal(1160),
          consumptionTotal: new Prisma.Decimal(0),
          status: 'DRAFT',
        },
      });

      expect(invoiceCreate).toHaveBeenCalledTimes(1);
      const arg = invoiceCreate.mock.calls[0][0] as {
        data: { taxTotal: Prisma.Decimal };
      };
      expect(arg.data.taxTotal.toString()).toBe('0');
    });

    it('computes taxTotal from the tax-inclusive totals for a registered org', async () => {
      const { service, client, invoiceCreate } = build({ vatRegistered: true });

      await service.createInvoice(client, {
        data: {
          organizationId: 'org_1',
          roomTotal: new Prisma.Decimal(1160),
          consumptionTotal: new Prisma.Decimal(0),
          adjustmentsTotal: new Prisma.Decimal(0),
          status: 'DRAFT',
        },
      });

      const arg = invoiceCreate.mock.calls[0][0] as {
        data: { taxTotal: Prisma.Decimal };
      };
      expect(arg.data.taxTotal.toString()).toBe('160');
    });

    it('does not create a VAT invoice without a configured default category', async () => {
      const { service, client, invoiceCreate } = build({
        vatRegistered: true,
        defaultTaxCategoryId: null,
      });

      await expect(
        service.createInvoice(client, {
          data: {
            organizationId: 'org_1',
            roomTotal: new Prisma.Decimal(1160),
            consumptionTotal: new Prisma.Decimal(0),
            status: 'DRAFT',
          },
        }),
      ).rejects.toThrow('Select a tax category');
      expect(invoiceCreate).not.toHaveBeenCalled();
    });

    it('does not create a VAT invoice with an unverified category', async () => {
      const { service, client, invoiceCreate } = build({
        vatRegistered: true,
        taxCategoryStatus: 'DRAFT',
      });

      await expect(
        service.createInvoice(client, {
          data: {
            organizationId: 'org_1',
            roomTotal: new Prisma.Decimal(1160),
            consumptionTotal: new Prisma.Decimal(0),
            status: 'DRAFT',
          },
        }),
      ).rejects.toThrow('not currently verified and effective');
      expect(invoiceCreate).not.toHaveBeenCalled();
    });
    it('records the invoice for eTIMS filing when the org is registered', async () => {
      const { service, client, ensureRecord } = build({ vatRegistered: true });

      await service.createInvoice(client, {
        data: {
          organizationId: 'org_1',
          roomTotal: new Prisma.Decimal(1160),
          consumptionTotal: new Prisma.Decimal(0),
          adjustmentsTotal: new Prisma.Decimal(0),
          status: 'DRAFT',
        },
      });

      expect(ensureRecord).toHaveBeenCalledWith(client, 'inv_1', {
        recordZeroTax: true,
      });
    });

    it('records a zero-rated VAT invoice instead of treating it as non-VAT', async () => {
      const { service, client, ensureRecord } = build({
        vatRegistered: true,
        taxCategoryKind: 'ZERO_RATED',
        taxCategoryRate: '0',
      });

      await service.createInvoice(client, {
        data: {
          organizationId: 'org_1',
          roomTotal: new Prisma.Decimal(1000),
          consumptionTotal: new Prisma.Decimal(0),
          adjustmentsTotal: new Prisma.Decimal(0),
          status: 'DRAFT',
        },
      });

      expect(ensureRecord).toHaveBeenCalledWith(client, 'inv_1', {
        recordZeroTax: true,
      });
    });

    it('rejects a TOT or non-VAT category as the VAT default', async () => {
      const { service, client, invoiceCreate } = build({
        vatRegistered: true,
        taxCategoryKind: 'TOT',
      });

      await expect(
        service.createInvoice(client, {
          data: {
            organizationId: 'org_1',
            roomTotal: new Prisma.Decimal(1000),
            consumptionTotal: new Prisma.Decimal(0),
            status: 'DRAFT',
          },
        }),
      ).rejects.toThrow('must be a VAT category');
      expect(invoiceCreate).not.toHaveBeenCalled();
    });

    it('does not record a filing for a non-registered org', async () => {
      const { service, client, ensureRecord } = build({ vatRegistered: false });

      await service.createInvoice(client, {
        data: {
          organizationId: 'org_1',
          roomTotal: new Prisma.Decimal(1160),
          consumptionTotal: new Prisma.Decimal(0),
          status: 'DRAFT',
        },
      });

      expect(ensureRecord).not.toHaveBeenCalled();
    });

    it('does not charge VAT or queue a VAT filing for a TOT-only organization', async () => {
      const { service, client, invoiceCreate, ensureRecord } = build({
        vatRegistered: false,
        turnoverTaxRegistered: true,
      });

      await service.createInvoice(client, {
        data: {
          organizationId: 'org_1',
          roomTotal: new Prisma.Decimal(1160),
          consumptionTotal: new Prisma.Decimal(0),
          status: 'DRAFT',
        },
      });

      const arg = invoiceCreate.mock.calls[0][0] as {
        data: { taxTotal: Prisma.Decimal };
      };
      expect(arg.data.taxTotal.toString()).toBe('0');
      expect(ensureRecord).not.toHaveBeenCalled();
    });
  });

  describe('createLineItem', () => {
    it('stores the net/tax split and updates the invoice totals', async () => {
      const {
        service,
        client,
        lineCreate,
        invoiceUpdate,
      } = build({ vatRegistered: true, lineTaxSum: '160' });

      const line = await service.createLineItem(client, {
        invoiceId: 'inv_1',
        description: 'Room charge',
        quantity: new Prisma.Decimal(1),
        unitPrice: new Prisma.Decimal(1160),
        total: new Prisma.Decimal(1160),
      });

      expect(lineCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            netAmount: expect.anything(),
            taxAmount: expect.anything(),
            taxRate: expect.anything(),
          }),
        }),
      );
      expect((line as { taxAmount: Prisma.Decimal }).taxAmount.toString()).toBe(
        '160',
      );
      // adjustmentsTotal is incremented by the factory now (callers no longer do it)
      expect(invoiceUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            adjustmentsTotal: { increment: expect.anything() },
            taxTotal: expect.anything(),
          }),
        }),
      );
    });

    it('adds tax on the non-itemised base to the line tax', async () => {
      const { service, client, invoiceUpdate } = build({
        vatRegistered: true,
        roomTotal: '1160',
        lineTaxSum: '160',
      });

      await service.createLineItem(client, {
        invoiceId: 'inv_1',
        description: 'Extra',
        quantity: new Prisma.Decimal(1),
        unitPrice: new Prisma.Decimal(1160),
        total: new Prisma.Decimal(1160),
      });

      const arg = invoiceUpdate.mock.calls[0][0] as {
        data: { taxTotal: Prisma.Decimal };
      };
      // 160 (room) + 160 (line) = 320
      expect(arg.data.taxTotal.toString()).toBe('320');
    });

    it('writes zero tax and skips aggregation for an unregistered org', async () => {
      const { service, client, lineCreate, lineAggregate, invoiceUpdate } = build(
        { vatRegistered: false },
      );

      await service.createLineItem(client, {
        invoiceId: 'inv_1',
        description: 'Room charge',
        quantity: new Prisma.Decimal(1),
        unitPrice: new Prisma.Decimal(1160),
        total: new Prisma.Decimal(1160),
      });

      const arg = lineCreate.mock.calls[0][0] as {
        data: { taxAmount: Prisma.Decimal; netAmount: Prisma.Decimal };
      };
      expect(arg.data.taxAmount.toString()).toBe('0');
      expect(arg.data.netAmount.toString()).toBe('1160');
      expect(lineAggregate).not.toHaveBeenCalled();
      expect(invoiceUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            taxTotal: expect.anything(),
          }),
        }),
      );
    });

    it('taxes an exclusive line using the invoice category snapshot', async () => {
      const { service, client, lineCreate } = build({
        vatRegistered: true,
        pricesIncludeTax: false,
      });

      await service.createLineItem(client, {
        invoiceId: 'inv_1',
        description: 'Service',
        quantity: new Prisma.Decimal(1),
        unitPrice: new Prisma.Decimal(1000),
        total: new Prisma.Decimal(1000),
      });

      const arg = lineCreate.mock.calls[0][0] as {
        data: {
          total: Prisma.Decimal;
          netAmount: Prisma.Decimal;
          taxAmount: Prisma.Decimal;
        };
      };
      expect(arg.data.netAmount.toString()).toBe('1000');
      expect(arg.data.taxAmount.toString()).toBe('160');
      expect(arg.data.total.toString()).toBe('1160');
    });
  });

  describe('setPricingMode', () => {
    it('recalculates base and line totals from the original entered amounts', async () => {
      const {
        service,
        client,
        invoiceUpdate,
        lineUpdate,
      } = build({
        vatRegistered: true,
        roomTotal: '1160',
        sourceRoomTotal: '1160',
        lineItems: [{
          id: 'line_1',
          quantity: new Prisma.Decimal(1),
          unitPrice: new Prisma.Decimal(1160),
          taxRate: new Prisma.Decimal('0.16'),
        }],
      });

      await service.setPricingMode(client, 'inv_1', false);

      expect(lineUpdate).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { id: 'line_1' },
          data: {
            total: new Prisma.Decimal('1345.6'),
            netAmount: new Prisma.Decimal('1160'),
            taxAmount: new Prisma.Decimal('185.6'),
          },
        }),
      );
      const update = invoiceUpdate.mock.calls.at(-1)?.[0] as {
        data: {
          pricesIncludeTax: boolean;
          roomTotal: Prisma.Decimal;
          adjustmentsTotal: Prisma.Decimal;
          taxTotal: Prisma.Decimal;
        };
      };
      expect(update.data.pricesIncludeTax).toBe(false);
      expect(update.data.roomTotal.toString()).toBe('1345.6');
      expect(update.data.adjustmentsTotal.toString()).toBe('1345.6');
      expect(update.data.taxTotal.toString()).toBe('371.2');
    });

    it('does not reprice issued or paid invoices', async () => {
      const issued = build({ invoiceStatus: 'ISSUED' });
      await expect(
        issued.service.setPricingMode(issued.client, 'inv_1', false),
      ).rejects.toThrow('only be changed on an unpaid draft');

      const paid = build({ amountPaid: '1' });
      await expect(
        paid.service.setPricingMode(paid.client, 'inv_1', false),
      ).rejects.toThrow('only be changed on an unpaid draft');
    });

    it('does not reprice legacy invoices without source amount snapshots', async () => {
      const { service, client } = build({ sourceRoomTotal: null });

      await expect(
        service.setPricingMode(client, 'inv_1', false),
      ).rejects.toThrow('predates pricing-mode snapshots');
    });
  });
});
