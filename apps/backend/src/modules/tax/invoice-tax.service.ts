import { BadRequestException, Injectable } from '@nestjs/common';
import {
  Invoice,
  InvoiceLineItem,
  Prisma,
} from '@prisma/client';
import { TaxDbClient } from './tax-client';
import { TaxFilingService } from './tax-filing.service';
import {
  calculateInclusiveTax,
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
   * Create an invoice with its `taxTotal` computed from the (tax-inclusive)
   * room/consumption/adjustments totals. Non-registered orgs get taxTotal = 0.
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
    const base = toDecimal(args.data.roomTotal)
      .plus(toDecimal(args.data.consumptionTotal))
      .plus(toDecimal(args.data.adjustmentsTotal));
    const taxTotal = treatment.rate.isZero()
      ? new Prisma.Decimal(0)
      : calculateInclusiveTax(base, treatment.rate).taxAmount;

    const invoice = await client.invoice.create({
      data: { ...args.data, taxTotal },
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
      },
    });

    const treatment = await this.resolveVatTreatment(
      client,
      invoice.organizationId,
    );
    const { netAmount, taxAmount, taxRate } = calculateInclusiveTax(
      data.total,
      treatment.rate,
    );

    const lineItem = await client.invoiceLineItem.create({
      data: { ...data, netAmount, taxAmount, taxRate },
    });

    const nonItemisedBase = toDecimal(invoice.roomTotal).plus(
      toDecimal(invoice.consumptionTotal),
    );
    await client.invoice.update({
      where: { id: data.invoiceId },
      data: {
        adjustmentsTotal: { increment: data.total },
        taxTotal: await this.taxTotalFor(
          client,
          data.invoiceId,
          nonItemisedBase,
          treatment.rate,
        ),
      },
    });

    if (treatment.vatRegistered) {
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
        organizationId: true,
        roomTotal: true,
        consumptionTotal: true,
      },
    });
    const treatment = await this.resolveVatTreatment(
      client,
      invoice.organizationId,
    );
    const nonItemisedBase = toDecimal(invoice.roomTotal).plus(
      toDecimal(invoice.consumptionTotal),
    );
    return this.taxTotalFor(
      client,
      invoiceId,
      nonItemisedBase,
      treatment.rate,
    );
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
  ): Promise<{ vatRegistered: boolean; rate: Prisma.Decimal }> {
    const registration = await client.taxRegistration.findUnique({
      where: { organizationId },
      select: { vatRegistered: true, defaultTaxCategoryId: true },
    });
    if (!registration?.vatRegistered) {
      return { vatRegistered: false, rate: new Prisma.Decimal(0) };
    }

    if (!registration.defaultTaxCategoryId) {
      throw new BadRequestException(
        'Select a tax category for this VAT-registered organization before creating an invoice',
      );
    }

    const category = await client.taxCategory.findUnique({
      where: { id: registration.defaultTaxCategoryId },
      select: {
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

    return { vatRegistered: true, rate: toDecimal(category.rate) };
  }

  /**
   * Invoice tax = tax on the non-itemised base (room + consumption) plus the
   * sum of the itemised lines' stored tax, so the invoice total always equals
   * the line-level truth rather than re-rounding the aggregate.
   */
  private async taxTotalFor(
    client: InvoiceTaxClient,
    invoiceId: string,
    nonItemisedBase: Prisma.Decimal,
    rate: Prisma.Decimal,
  ): Promise<Prisma.Decimal> {
    if (rate.isZero()) return new Prisma.Decimal(0);

    const aggregate = await client.invoiceLineItem.aggregate({
      where: { invoiceId },
      _sum: { taxAmount: true },
    });
    const baseTax = calculateInclusiveTax(nonItemisedBase, rate).taxAmount;
    return baseTax.plus(aggregate._sum.taxAmount ?? 0);
  }
}
