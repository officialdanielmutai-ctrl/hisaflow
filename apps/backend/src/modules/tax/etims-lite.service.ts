import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { EtimsMode, KraLiteStatus } from '@prisma/client';
import { PrismaService } from '../../infrastructure/prisma.service';

export interface EtimsLiteLineExport {
  itemName: string;
  quantity: string;
  unitPrice: string;
  taxCategoryCode: string;
  netAmount: string;
  taxAmount: string;
  grossAmount: string;
}

export interface EtimsLiteSaleExport {
  saleId: string;
  sourceType: 'inventory_transaction' | 'invoice';
  createdAt: Date;
  kraStatus: KraLiteStatus | null;
  kraInvoiceNo: string | null;
  kraCreditNoteNo: string | null;
  ussdDialCode: string;
  ecitizenUrl: string;
  lines: EtimsLiteLineExport[];
  totals: {
    netAmount: string;
    taxAmount: string;
    grossAmount: string;
  };
}

export function formatPlainDecimal(value: unknown, decimals = 2): string {
  const num = Number(value ?? 0);
  if (!Number.isFinite(num)) return (0).toFixed(decimals);
  return num.toFixed(decimals);
}

export function sanitizePlainText(value: unknown): string {
  return String(value ?? '')
    .replace(/[\r\n]+/g, ' ')
    .trim();
}

@Injectable()
export class EtimsLiteService {
  private readonly logger = new Logger(EtimsLiteService.name);

  constructor(private readonly prisma: PrismaService) {}

  private async assertLiteMode(organizationId: string) {
    const reg = await this.prisma.db.taxRegistration.findUnique({
      where: { organizationId },
      select: { etimsMode: true, vatRegistered: true, kraPin: true },
    });
    if (!reg || reg.etimsMode !== EtimsMode.LITE) {
      throw new BadRequestException(
        'eTIMS Lite helper is only enabled when etimsMode is LITE.',
      );
    }
    return reg;
  }

  async getPendingSales(organizationId: string) {
    await this.assertLiteMode(organizationId);

    const [txs, invoices] = await Promise.all([
      this.prisma.db.inventoryTransaction.findMany({
        where: {
          organizationId,
          type: 'SALE',
          kraStatus: KraLiteStatus.PENDING_KRA,
        },
        include: { item: { select: { name: true } } },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
      this.prisma.db.invoice.findMany({
        where: {
          organizationId,
          kraStatus: KraLiteStatus.PENDING_KRA,
          status: { not: 'VOIDED' },
        },
        include: { lineItems: true },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
    ]);

    const items = [
      ...txs.map((tx) => ({
        saleId: tx.id,
        sourceType: 'inventory_transaction' as const,
        label: sanitizePlainText(tx.item?.name ?? 'Sale'),
        createdAt: tx.createdAt,
        grossAmount: formatPlainDecimal(tx.grossAmount ?? 0),
        taxCategoryCode: tx.taxCategoryCode ?? 'D',
      })),
      ...invoices.map((inv) => {
        const gross =
          Number(inv.roomTotal) +
          Number(inv.consumptionTotal) +
          Number(inv.adjustmentsTotal);
        return {
          saleId: inv.id,
          sourceType: 'invoice' as const,
          label: `Invoice ${inv.id.slice(-6)}`,
          createdAt: inv.createdAt,
          grossAmount: formatPlainDecimal(gross),
          taxCategoryCode: inv.taxCategoryCode ?? 'D',
        };
      }),
    ];

    items.sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return items;
  }

  async getSaleExport(
    organizationId: string,
    saleId: string,
  ): Promise<EtimsLiteSaleExport> {
    await this.assertLiteMode(organizationId);

    const tx = await this.prisma.db.inventoryTransaction.findFirst({
      where: { id: saleId, organizationId, type: 'SALE' },
      include: { item: { select: { name: true, sellingPrice: true } } },
    });

    if (tx) {
      const qty = Math.abs(Number(tx.quantityChange ?? 0)) || 1;
      const grossNum = Number(tx.grossAmount ?? 0);
      const netNum = Number(tx.netAmount ?? grossNum);
      const taxNum = Number(tx.taxAmount ?? 0);
      const unitPriceNum =
        Number(tx.item?.sellingPrice ?? 0) || (qty > 0 ? grossNum / qty : 0);

      return {
        saleId: tx.id,
        sourceType: 'inventory_transaction',
        createdAt: tx.createdAt,
        kraStatus: tx.kraStatus,
        kraInvoiceNo: tx.kraInvoiceNo,
        kraCreditNoteNo: tx.kraCreditNoteNo,
        ussdDialCode: 'tel:*222%23',
        ecitizenUrl: 'https://ecitizen.kra.go.ke',
        lines: [
          {
            itemName: sanitizePlainText(tx.item?.name ?? 'Item'),
            quantity: formatPlainDecimal(qty, 3).replace(/\.?0+$/, ''),
            unitPrice: formatPlainDecimal(unitPriceNum),
            taxCategoryCode: tx.taxCategoryCode ?? 'D',
            netAmount: formatPlainDecimal(netNum),
            taxAmount: formatPlainDecimal(taxNum),
            grossAmount: formatPlainDecimal(grossNum),
          },
        ],
        totals: {
          netAmount: formatPlainDecimal(netNum),
          taxAmount: formatPlainDecimal(taxNum),
          grossAmount: formatPlainDecimal(grossNum),
        },
      };
    }

    const invoice = await this.prisma.db.invoice.findFirst({
      where: { id: saleId, organizationId },
      include: { lineItems: true },
    });

    if (!invoice) {
      throw new NotFoundException('Sale not found for eTIMS Lite export');
    }

    const lines: EtimsLiteLineExport[] = invoice.lineItems.map((line) => ({
      itemName: sanitizePlainText(line.description),
      quantity: formatPlainDecimal(line.quantity, 3).replace(/\.?0+$/, ''),
      unitPrice: formatPlainDecimal(line.unitPrice),
      taxCategoryCode: line.taxCategoryCode ?? 'D',
      netAmount: formatPlainDecimal(line.netAmount),
      taxAmount: formatPlainDecimal(line.taxAmount),
      grossAmount: formatPlainDecimal(line.total),
    }));

    const netSum = invoice.lineItems.reduce(
      (sum, l) => sum + Number(l.netAmount),
      0,
    );
    const taxSum = invoice.lineItems.reduce(
      (sum, l) => sum + Number(l.taxAmount),
      0,
    );
    const grossSum = invoice.lineItems.reduce(
      (sum, l) => sum + Number(l.total),
      0,
    );

    return {
      saleId: invoice.id,
      sourceType: 'invoice',
      createdAt: invoice.createdAt,
      kraStatus: invoice.kraStatus,
      kraInvoiceNo: invoice.kraInvoiceNo,
      kraCreditNoteNo: invoice.kraCreditNoteNo,
      ussdDialCode: 'tel:*222%23',
      ecitizenUrl: 'https://ecitizen.kra.go.ke',
      lines,
      totals: {
        netAmount: formatPlainDecimal(netSum),
        taxAmount: formatPlainDecimal(taxSum),
        grossAmount: formatPlainDecimal(grossSum),
      },
    };
  }

  async markSaleIssued(
    organizationId: string,
    saleId: string,
    actorId: string | null,
    input: { kraInvoiceNo: string; kraCreditNoteNo?: string },
  ) {
    await this.assertLiteMode(organizationId);
    const kraInvoiceNo = sanitizePlainText(input.kraInvoiceNo);
    if (!kraInvoiceNo) {
      throw new BadRequestException('KRA invoice number is required.');
    }
    const kraCreditNoteNo = input.kraCreditNoteNo
      ? sanitizePlainText(input.kraCreditNoteNo)
      : null;

    const now = new Date();
    const tx = await this.prisma.db.inventoryTransaction.findFirst({
      where: { id: saleId, organizationId, type: 'SALE' },
      select: { id: true },
    });

    if (tx) {
      const updated = await this.prisma.db.inventoryTransaction.update({
        where: { id: tx.id },
        data: {
          kraStatus: KraLiteStatus.ISSUED_KRA,
          kraInvoiceNo,
          kraCreditNoteNo,
          kraRecordedById: actorId,
          kraRecordedAt: now,
        },
      });
      this.logger.log(
        `eTIMS Lite issued for tx=${tx.id} org=${organizationId} by=${actorId ?? 'unknown'}`,
      );
      return updated;
    }

    const invoice = await this.prisma.db.invoice.findFirst({
      where: { id: saleId, organizationId },
      select: { id: true },
    });

    if (!invoice) {
      throw new NotFoundException('Sale not found');
    }

    const updated = await this.prisma.db.invoice.update({
      where: { id: invoice.id },
      data: {
        kraStatus: KraLiteStatus.ISSUED_KRA,
        kraInvoiceNo,
        kraCreditNoteNo,
        kraRecordedById: actorId,
        kraRecordedAt: now,
      },
    });
    this.logger.log(
      `eTIMS Lite issued for invoice=${invoice.id} org=${organizationId} by=${actorId ?? 'unknown'}`,
    );
    return updated;
  }
}
