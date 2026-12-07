import { BadRequestException, Injectable } from '@nestjs/common';
import { TaxInvoiceStatus, TaxSyncStatus } from '@prisma/client';
import { PrismaService } from '../../infrastructure/prisma.service';
import { isEtimsProductionActive } from './tax-registration.service';

export interface TaxReportInvoice {
  invoiceId: string;
  invoiceStatus: string;
  currency: string;
  netAmount: number;
  taxAmount: number;
  grossAmount: number;
  taxRate: number;
  status: TaxInvoiceStatus;
  signed: boolean;
  signedAt: Date | null;
  syncedAt: Date | null;
  kraInvoiceNumber: string | null;
  vscuReceiptNumber: string | null;
  syncStatus: TaxSyncStatus | null;
  attempts: number;
  kraErrorCount: number;
  nextAttemptAt: Date | null;
  lastError: string | null;
  lastErrorClass: string | null;
  createdAt: Date;
}

export interface TaxCategorySummaryRow {
  categoryCode: string;
  categoryName: string;
  lineCount: number;
  netAmount: number;
  taxAmount: number;
  grossAmount: number;
}

export interface EstimatedTotSummary {
  isEstimate: true;
  label: string;
  taxableTurnover: number;
  rate: number | null;
  estimatedTax: number | null;
  dueDateDescription: string;
  note?: string;
}

export interface TaxReportView {
  registration: {
    status: string;
    canFileLive: boolean;
    vatRegistered?: boolean;
    turnoverTaxRegistered?: boolean;
    etimsMode?: string;
  } | null;
  period: { from: Date; to: Date; label: string };
  summary: {
    filed: number;
    pending: number;
    failed: number;
    /** Taxable value / tax / gross of invoices KRA has confirmed this period. */
    taxableAmount: number;
    taxAmount: number;
    grossAmount: number;
    /** Tax that is signed/queued but not yet confirmed by KRA. */
    pendingTaxAmount: number;
  };
  byCategory: TaxCategorySummaryRow[];
  unclassifiedCount: number;
  exportBlocked: boolean;
  exportBlockedReason: string | null;
  estimatedTot: EstimatedTotSummary | null;
  invoices: TaxReportInvoice[];
  generatedAt: Date;
}

/**
 * Phase D read model — a strictly read-only picture of what has already been
 * calculated and filed automatically. It never writes, and the tab that
 * consumes it exposes no edit/manual-entry action (Section 1 core principle).
 */
@Injectable()
export class TaxReportService {
  constructor(private readonly prisma: PrismaService) {}

  async getReport(
    organizationId: string,
    range?: { from?: string; to?: string },
  ): Promise<TaxReportView> {
    const period = resolvePeriod(range);

    const [
      registration,
      records,
      invoiceLines,
      saleTxs,
      tableOrderItems,
      verifiedTotCategory,
    ] = await Promise.all([
      this.prisma.db.taxRegistration.findUnique({
        where: { organizationId },
      }),
      this.prisma.db.taxInvoiceRecord.findMany({
        where: {
          organizationId,
          createdAt: { gte: period.from, lt: period.to },
          // Voided invoices are not a filing obligation.
          invoice: { status: { not: 'VOIDED' } },
        },
        orderBy: { createdAt: 'desc' },
        include: { syncQueue: true, invoice: { select: { status: true } } },
      }),
      this.prisma.db.invoiceLineItem?.findMany({
        where: {
          invoice: {
            organizationId,
            createdAt: { gte: period.from, lt: period.to },
            status: { not: 'VOIDED' },
          },
        },
        select: {
          netAmount: true,
          taxAmount: true,
          total: true,
          taxCategoryCode: true,
          taxCategoryName: true,
          needsReview: true,
          invoice: { select: { kraCreditNoteNo: true } },
        },
      }) ?? Promise.resolve([]),
      this.prisma.db.inventoryTransaction?.findMany({
        where: {
          organizationId,
          type: 'SALE',
          createdAt: { gte: period.from, lt: period.to },
        },
        select: {
          netAmount: true,
          taxAmount: true,
          grossAmount: true,
          taxCategoryCode: true,
          taxCategoryName: true,
          needsReview: true,
        },
      }) ?? Promise.resolve([]),
      this.prisma.db.tableOrderItem?.findMany({
        where: {
          order: {
            organizationId,
            status: 'PAID',
            closedAt: { gte: period.from, lt: period.to },
          },
        },
        select: {
          netAmount: true,
          taxAmount: true,
          grossAmount: true,
          quantity: true,
          unitPrice: true,
          taxCategoryCode: true,
          taxCategoryName: true,
          needsReview: true,
        },
      }) ?? Promise.resolve([]),
      this.prisma.db.taxCategory?.findFirst({
        where: {
          kind: 'TOT',
          status: 'VERIFIED',
          effectiveFrom: { lte: period.to },
          OR: [{ effectiveTo: null }, { effectiveTo: { gt: period.from } }],
        },
        orderBy: { effectiveFrom: 'desc' },
      }) ?? Promise.resolve(null),
    ]);

    const summary = {
      filed: 0,
      pending: 0,
      failed: 0,
      taxableAmount: 0,
      taxAmount: 0,
      grossAmount: 0,
      pendingTaxAmount: 0,
    };

    const invoices: TaxReportInvoice[] = records.map((record) => {
      if (record.status === TaxInvoiceStatus.SYNCED) {
        summary.filed += 1;
        summary.taxableAmount += Number(record.netAmount);
        summary.taxAmount += Number(record.taxAmount);
        summary.grossAmount += Number(record.grossAmount);
      } else if (record.status === TaxInvoiceStatus.FAILED) {
        summary.failed += 1;
      } else {
        summary.pending += 1;
        summary.pendingTaxAmount += Number(record.taxAmount);
      }

      return {
        invoiceId: record.invoiceId,
        invoiceStatus: record.invoice.status,
        currency: record.currency,
        netAmount: Number(record.netAmount),
        taxAmount: Number(record.taxAmount),
        grossAmount: Number(record.grossAmount),
        taxRate: Number(record.taxRate),
        status: record.status,
        signed: Boolean(record.signedAt),
        signedAt: record.signedAt,
        syncedAt: record.syncedAt,
        kraInvoiceNumber: record.kraInvoiceNumber,
        vscuReceiptNumber: record.vscuReceiptNumber,
        syncStatus: record.syncQueue?.status ?? null,
        attempts: record.syncQueue?.attempts ?? 0,
        kraErrorCount: record.syncQueue?.kraErrorCount ?? 0,
        nextAttemptAt: record.syncQueue?.nextAttemptAt ?? null,
        lastError: record.syncQueue?.lastError ?? record.lastError,
        lastErrorClass: record.syncQueue?.lastErrorClass ?? null,
        createdAt: record.createdAt,
      };
    });

    const categoryMap = new Map<string, TaxCategorySummaryRow>();
    let unclassifiedCount = 0;
    let totTaxableTurnover = 0;

    const addLineSnapshot = (
      code: string | null | undefined,
      name: string | null | undefined,
      netVal: number,
      taxVal: number,
      grossVal: number,
      needsReview: boolean,
      sign = 1,
    ) => {
      if (needsReview) {
        unclassifiedCount += 1;
      }
      const key = code ?? 'NOT_CLASSIFIED';
      const label =
        code === null || code === undefined
          ? 'Not classified'
          : (name ?? code);
      const existing = categoryMap.get(key) ?? {
        categoryCode: key,
        categoryName: label,
        lineCount: 0,
        netAmount: 0,
        taxAmount: 0,
        grossAmount: 0,
      };
      existing.lineCount += 1;
      existing.netAmount = round2(existing.netAmount + sign * netVal);
      existing.taxAmount = round2(existing.taxAmount + sign * taxVal);
      existing.grossAmount = round2(existing.grossAmount + sign * grossVal);
      categoryMap.set(key, existing);

      totTaxableTurnover += sign * netVal;
    };

    for (const line of invoiceLines) {
      const isCreditNote = Boolean(line.invoice?.kraCreditNoteNo);
      const rawGross = Number(line.total ?? 0);
      const sign = isCreditNote && rawGross > 0 ? -1 : 1;
      const gross = rawGross;
      const tax = Number(line.taxAmount ?? 0);
      const net =
        line.netAmount !== null && line.netAmount !== undefined
          ? Number(line.netAmount)
          : round2(gross - tax);
      addLineSnapshot(
        line.taxCategoryCode,
        line.taxCategoryName,
        net,
        tax,
        gross,
        Boolean(line.needsReview),
        sign,
      );
    }

    for (const tx of saleTxs) {
      const gross = Number(tx.grossAmount ?? 0);
      const tax = Number(tx.taxAmount ?? 0);
      const net =
        tx.netAmount !== null && tx.netAmount !== undefined
          ? Number(tx.netAmount)
          : round2(gross - tax);
      addLineSnapshot(
        tx.taxCategoryCode,
        tx.taxCategoryName,
        net,
        tax,
        gross,
        Boolean(tx.needsReview),
      );
    }

    for (const item of tableOrderItems) {
      const fallbackGross = round2(
        Number(item.quantity ?? 0) * Number(item.unitPrice ?? 0),
      );
      const gross = Number(item.grossAmount ?? fallbackGross);
      const tax = Number(item.taxAmount ?? 0);
      const net =
        item.netAmount !== null && item.netAmount !== undefined
          ? Number(item.netAmount)
          : round2(gross - tax);
      addLineSnapshot(
        item.taxCategoryCode,
        item.taxCategoryName,
        net,
        tax,
        gross,
        Boolean(item.needsReview),
      );
    }

    const byCategory = Array.from(categoryMap.values()).sort((a, b) =>
      a.categoryCode.localeCompare(b.categoryCode),
    );
    const vatRegistered = Boolean(registration?.vatRegistered);
    const turnoverTaxRegistered = Boolean(registration?.turnoverTaxRegistered);
    const exportBlocked = vatRegistered && unclassifiedCount > 0;
    const exportBlockedReason = exportBlocked
      ? `${unclassifiedCount} sale line(s) in this period still need tax category review before VAT summary export.`
      : null;

    let estimatedTot: EstimatedTotSummary | null = null;
    if (turnoverTaxRegistered) {
      const taxableTurnover = round2(Math.max(0, totTaxableTurnover));
      if (verifiedTotCategory) {
        const totRate = Number(verifiedTotCategory.rate);
        estimatedTot = {
          isEstimate: true,
          label: 'Estimated TOT (not a filing)',
          taxableTurnover,
          rate: totRate,
          estimatedTax: round2(taxableTurnover * totRate),
          dueDateDescription: 'Due on or before the 20th of the following month',
        };
      } else {
        estimatedTot = {
          isEstimate: true,
          label: 'Estimated TOT (not a filing)',
          taxableTurnover,
          rate: null,
          estimatedTax: null,
          dueDateDescription: 'Due on or before the 20th of the following month',
          note: 'No verified TOT rate found in tax catalogue.',
        };
      }
    }

    return {
      registration: registration
        ? {
            status: registration.status,
            canFileLive: isEtimsProductionActive(registration.status),
            vatRegistered,
            turnoverTaxRegistered,
            etimsMode: registration.etimsMode,
          }
        : null,
      period,
      summary: {
        ...summary,
        taxableAmount: round2(summary.taxableAmount),
        taxAmount: round2(summary.taxAmount),
        grossAmount: round2(summary.grossAmount),
        pendingTaxAmount: round2(summary.pendingTaxAmount),
      },
      byCategory,
      unclassifiedCount,
      exportBlocked,
      exportBlockedReason,
      estimatedTot,
      invoices,
      generatedAt: new Date(),
    };
  }

  async exportVatSummary(
    organizationId: string,
    range?: { from?: string; to?: string },
  ) {
    const report = await this.getReport(organizationId, range);
    if (report.exportBlocked) {
      throw new BadRequestException(
        report.exportBlockedReason ??
          'Resolve unclassified tax lines before exporting the VAT summary.',
      );
    }
    return {
      period: report.period,
      byCategory: report.byCategory,
      summary: report.summary,
      estimatedTot: report.estimatedTot,
      generatedAt: report.generatedAt,
    };
  }
}

function resolvePeriod(range?: {
  from?: string;
  to?: string;
}): { from: Date; to: Date; label: string } {
  // Default period bounds in EAT (Africa/Nairobi, UTC+3).
  const eatOffsetMs = 3 * 60 * 60 * 1000;
  const eatNow = new Date(Date.now() + eatOffsetMs);
  const year = eatNow.getUTCFullYear();
  const month = eatNow.getUTCMonth();

  let from = new Date(Date.UTC(year, month, 1) - eatOffsetMs);
  let to = new Date(Date.UTC(year, month + 1, 1) - eatOffsetMs);

  if (range?.from) from = parseDate(range.from);
  if (range?.to) to = parseDate(range.to);

  if (from.getTime() >= to.getTime()) {
    throw new BadRequestException('Invalid period: from must be before to');
  }

  return {
    from,
    to,
    label: `${from.toLocaleString('en-KE', {
      month: 'long',
      timeZone: 'Africa/Nairobi',
    })} ${Number(
      from.toLocaleString('en-KE', {
        year: 'numeric',
        timeZone: 'Africa/Nairobi',
      }),
    )}`,
  };
}

function parseDate(value: string): Date {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new BadRequestException(`Invalid date: ${value}`);
  }
  return date;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
