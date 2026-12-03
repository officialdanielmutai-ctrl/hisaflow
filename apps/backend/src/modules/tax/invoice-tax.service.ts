import { BadRequestException, Injectable } from '@nestjs/common';
import {
  Invoice,
  InvoiceLineItem,
  Prisma,
} from '@prisma/client';
import { TaxDbClient } from './tax-client';
import { TaxFilingService } from './tax-filing.service';
import {
  calculateTax,
  toDecimal,
} from './tax-calculator';

/**
 * The subset of the Prisma client the tax-aware invoice factory needs. Both
 * `PrismaClient` and a `$transaction` client satisfy it.
 */
export type InvoiceTaxClient = TaxDbClient;

/**
 * Phase B — the single choke point for creating `Invoice` / `InvoiceLineItem`
 * rows. Every invoice and line item is created through here, so tax is
 * calculated automatically for a tax-registered org and cannot be forgotten.
 *
 * This is enforced two ways:
 *  1. callers (InvoicesService, IspInvoicesService, EquipmentService) have no
 *     other way to create these rows; and
 *  2. `invoice-tax-enforcement.spec.ts` fails the suite if a raw
 *     `invoice.create` / `invoiceLineItem.create` reappears anywhere else.
 *
 * The organization's verified, effective default category supplies the rate.
 * VAT invoices fail closed if that category is missing or unusable.
 */
@Injectable()
export class InvoiceTaxService {
  constructor(private readonly taxFiling: TaxFilingService) {}

  /**
   * Create an invoice, snapshotting the effective pricing mode, source amounts,
   * and VAT category so later organization changes cannot reinterpret it.
   */
  async createInvoice(
    client: InvoiceTaxClient,
    args: {
      data: Prisma.InvoiceUncheckedCreateInput;
      include?: Prisma.InvoiceInclude;
    },
  ): Promise<Invoice> {
    const treatment = await this.resolveVatTreatment(
      client,
      args.data.organizationId,
    );
    const pricesIncludeTax =
      args.data.pricesIncludeTax ?? treatment.pricesIncludeTax;
    const sourceRoomTotal = toDecimal(args.data.roomTotal);
    const sourceConsumptionTotal = toDecimal(args.data.consumptionTotal);
    const sourceAdjustmentsTotal = toDecimal(args.data.adjustmentsTotal);
    const room = calculateTax(
      sourceRoomTotal,
      treatment.rate,
      pricesIncludeTax,
    );
    const consumption = calculateTax(
      sourceConsumptionTotal,
      treatment.rate,
      pricesIncludeTax,
    );
    const adjustments = calculateTax(
      sourceAdjustmentsTotal,
      treatment.rate,
      pricesIncludeTax,
    );
    const taxTotal = room.taxAmount
      .plus(consumption.taxAmount)
      .plus(adjustments.taxAmount);

    const invoice = await client.invoice.create({
      data: {
        ...args.data,
        roomTotal: room.grossAmount,
        consumptionTotal: consumption.grossAmount,
        adjustmentsTotal: adjustments.grossAmount,
        pricesIncludeTax,
        sourceRoomTotal,
        sourceConsumptionTotal,
        sourceAdjustmentsTotal,
        taxCategoryId: treatment.categoryId,
        taxCategoryCode: treatment.categoryCode,
        taxCategoryName: treatment.categoryName,
        taxRate: treatment.rate,
        taxTotal,
      },
      include: args.include,
    });

    // Zero-rated VAT invoices still need a filing record; zero tax is not the
    // same as a non-VAT sale.
    if (treatment.vatRegistered) {
      await this.taxFiling.ensureRecord(client, invoice.id, {
        recordZeroTax: true,
      });
    }

    return invoice;
  }

  /**
   * Create a line item with its net/tax split, and keep the parent invoice's
   * cached totals consistent (`adjustmentsTotal` and `taxTotal`).
   *
   * Callers must NOT increment `adjustmentsTotal` themselves any more.
   */
  async createLineItem(
    client: InvoiceTaxClient,
    data: Prisma.InvoiceLineItemUncheckedCreateInput,
  ): Promise<InvoiceLineItem> {
    const invoice = await client.invoice.findUniqueOrThrow({
      where: { id: data.invoiceId },
      select: {
        organizationId: true,
        roomTotal: true,
        consumptionTotal: true,
        pricesIncludeTax: true,
        sourceRoomTotal: true,
        taxRate: true,
        taxCategoryId: true,
        taxCategoryCode: true,
        taxCategoryName: true,
        taxTotal: true,
      },
    });

    const hasSnapshot = invoice.sourceRoomTotal != null;
    const legacyTreatment = hasSnapshot
      ? null
      : await this.resolveVatTreatment(client, invoice.organizationId);
    const rate = hasSnapshot ? invoice.taxRate : legacyTreatment!.rate;
    const categoryId = hasSnapshot
      ? invoice.taxCategoryId
      : legacyTreatment!.categoryId;
    const categoryCode = hasSnapshot
      ? invoice.taxCategoryCode
      : legacyTreatment!.categoryCode;
    const categoryName = hasSnapshot
      ? invoice.taxCategoryName
      : legacyTreatment!.categoryName;
    const { netAmount, taxAmount, taxRate, grossAmount } = calculateTax(
      data.total,
      rate,
      invoice.pricesIncludeTax,
    );

    const lineItem = await client.invoiceLineItem.create({
      data: {
        ...data,
        total: grossAmount,
        netAmount,
        taxAmount,
        taxRate,
        taxCategoryId: categoryId,
        taxCategoryCode: categoryCode,
        taxCategoryName: categoryName,
      },
    });

    const taxTotal = hasSnapshot
      ? await this.taxTotalFor(client, data.invoiceId)
      : toDecimal(invoice.taxTotal).plus(taxAmount);
    await client.invoice.update({
      where: { id: data.invoiceId },
      data: {
        adjustmentsTotal: { increment: grossAmount },
        taxTotal,
      },
    });

    if (legacyTreatment?.vatRegistered || categoryId) {
      await this.taxFiling.ensureRecord(client, data.invoiceId, {
        recordZeroTax: true,
      });
    }

    return lineItem;
  }

  /** Recompute and return the tax contained in an invoice's current totals. */
  async recomputeTaxTotal(
    client: InvoiceTaxClient,
    invoiceId: string,
  ): Promise<Prisma.Decimal> {
    const invoice = await client.invoice.findUniqueOrThrow({
      where: { id: invoiceId },
      select: {
        sourceRoomTotal: true,
        taxTotal: true,
      },
    });
    if (invoice.sourceRoomTotal == null) return invoice.taxTotal;
    return this.taxTotalFor(client, invoiceId);
  }

  /**
   * Change the pricing mode only while the invoice is still an unpaid draft.
   * Source amounts and each line's unit price remain unchanged; totals and tax
   * are recalculated from those original inputs.
   */
  async setPricingMode(
    client: InvoiceTaxClient,
    invoiceId: string,
    pricesIncludeTax: boolean,
  ): Promise<Invoice> {
    const invoice = await client.invoice.findUniqueOrThrow({
      where: { id: invoiceId },
      include: { lineItems: true },
    });

    if (
      invoice.status !== 'DRAFT' ||
      !toDecimal(invoice.amountPaid).isZero()
    ) {
      throw new BadRequestException(
        'Pricing mode can only be changed on an unpaid draft invoice',
      );
    }

    if (
      invoice.sourceRoomTotal == null ||
      invoice.sourceConsumptionTotal == null ||
      invoice.sourceAdjustmentsTotal == null
    ) {
      throw new BadRequestException(
        'This invoice predates pricing-mode snapshots and cannot be safely repriced',
      );
    }

    const room = calculateTax(
      invoice.sourceRoomTotal,
      invoice.taxRate,
      pricesIncludeTax,
    );
    const consumption = calculateTax(
      invoice.sourceConsumptionTotal,
      invoice.taxRate,
      pricesIncludeTax,
    );
    const baseAdjustments = calculateTax(
      invoice.sourceAdjustmentsTotal,
      invoice.taxRate,
      pricesIncludeTax,
    );
    let lineGrossTotal = new Prisma.Decimal(0);
    let lineTaxTotal = new Prisma.Decimal(0);

    for (const line of invoice.lineItems) {
      const sourceTotal = toDecimal(line.quantity).mul(line.unitPrice);
      const breakdown = calculateTax(
        sourceTotal,
        line.taxRate,
        pricesIncludeTax,
      );
      lineGrossTotal = lineGrossTotal.plus(breakdown.grossAmount);
      lineTaxTotal = lineTaxTotal.plus(breakdown.taxAmount);
      await client.invoiceLineItem.update({
        where: { id: line.id },
        data: {
          total: breakdown.grossAmount,
          netAmount: breakdown.netAmount,
          taxAmount: breakdown.taxAmount,
        },
      });
    }

    const updatedInvoice = await client.invoice.update({
      where: { id: invoiceId },
      data: {
        pricesIncludeTax,
        roomTotal: room.grossAmount,
        consumptionTotal: consumption.grossAmount,
        adjustmentsTotal: baseAdjustments.grossAmount.plus(lineGrossTotal),
        taxTotal: room.taxAmount
          .plus(consumption.taxAmount)
          .plus(baseAdjustments.taxAmount)
          .plus(lineTaxTotal),
      },
      include: { lineItems: true, payments: true },
    });

    if (invoice.taxCategoryId) {
      await this.taxFiling.ensureRecord(client, invoiceId, {
        recordZeroTax: true,
      });
    }

    return updatedInvoice;
  }

  /** Is this organization registered for VAT? */
  async isVatRegistered(
    client: InvoiceTaxClient,
    organizationId: string,
  ): Promise<boolean> {
    const registration = await client.taxRegistration.findUnique({
      where: { organizationId },
      select: { vatRegistered: true },
    });
    return registration?.vatRegistered ?? false;
  }

  // ── Internals ────────────────────────────────────────────────────────────

  /** Resolve the organization's current verified VAT category, if registered. */
  private async resolveVatTreatment(
    client: InvoiceTaxClient,
    organizationId: string,
  ): Promise<{
    vatRegistered: boolean;
    pricesIncludeTax: boolean;
    rate: Prisma.Decimal;
    categoryId: string | null;
    categoryCode: string | null;
    categoryName: string | null;
  }> {
    const registration = await client.taxRegistration.findUnique({
      where: { organizationId },
      select: {
        vatRegistered: true,
        defaultTaxCategoryId: true,
        pricesIncludeTax: true,
      },
    });
    const pricesIncludeTax = registration?.pricesIncludeTax ?? true;
    if (!registration?.vatRegistered) {
      return {
        vatRegistered: false,
        pricesIncludeTax,
        rate: new Prisma.Decimal(0),
        categoryId: null,
        categoryCode: null,
        categoryName: null,
      };
    }

    if (!registration.defaultTaxCategoryId) {
      throw new BadRequestException(
        'Select a tax category for this VAT-registered organization before creating an invoice',
      );
    }

    const category = await client.taxCategory.findUnique({
      where: { id: registration.defaultTaxCategoryId },
      select: {
        id: true,
        code: true,
        name: true,
        rate: true,
        kind: true,
        status: true,
        effectiveFrom: true,
        effectiveTo: true,
      },
    });
    const now = new Date();
    if (
      !category ||
      category.status !== 'VERIFIED' ||
      category.effectiveFrom > now ||
      (category.effectiveTo !== null && category.effectiveTo <= now)
    ) {
      throw new BadRequestException(
        'The organization tax category is not currently verified and effective; review its tax catalogue selection',
      );
    }
    if (!['STANDARD', 'ZERO_RATED', 'EXEMPT'].includes(category.kind)) {
      throw new BadRequestException(
        'The organization default category must be a VAT category (standard, zero-rated, or exempt)',
      );
    }

    return {
      vatRegistered: true,
      pricesIncludeTax,
      rate: toDecimal(category.rate),
      categoryId: category.id,
      categoryCode: category.code,
      categoryName: category.name,
    };
  }

  /**
   * Invoice tax = tax on the non-itemised base (room + consumption) plus the
   * sum of the itemised lines' stored tax, so the invoice total always equals
   * the line-level truth rather than re-rounding the aggregate.
   */
  private async taxTotalFor(
    client: InvoiceTaxClient,
    invoiceId: string,
  ): Promise<Prisma.Decimal> {
    const invoice = await client.invoice.findUniqueOrThrow({
      where: { id: invoiceId },
      select: {
        sourceRoomTotal: true,
        sourceConsumptionTotal: true,
        sourceAdjustmentsTotal: true,
        taxRate: true,
        pricesIncludeTax: true,
        taxTotal: true,
      },
    });
    if (invoice.sourceRoomTotal == null) {
      return invoice.taxTotal ?? new Prisma.Decimal(0);
    }
    if (toDecimal(invoice.taxRate).isZero()) return new Prisma.Decimal(0);
    const aggregate = await client.invoiceLineItem.aggregate({
      where: { invoiceId },
      _sum: { taxAmount: true },
    });
    const baseTax = calculateTax(
      invoice.sourceRoomTotal ?? 0,
      invoice.taxRate,
      invoice.pricesIncludeTax,
    ).taxAmount
      .plus(
        calculateTax(
          invoice.sourceConsumptionTotal ?? 0,
          invoice.taxRate,
          invoice.pricesIncludeTax,
        ).taxAmount,
      )
      .plus(
        calculateTax(
          invoice.sourceAdjustmentsTotal ?? 0,
          invoice.taxRate,
          invoice.pricesIncludeTax,
        ).taxAmount,
      );
    return baseTax.plus(aggregate._sum.taxAmount ?? 0);
  }
}
