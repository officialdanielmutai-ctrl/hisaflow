import { BadRequestException, NotFoundException } from '@nestjs/common';
import { EtimsMode, KraLiteStatus, Prisma } from '@prisma/client';
import { PrismaService } from '../../infrastructure/prisma.service';
import { EtimsLiteService } from './etims-lite.service';

function dec(v: string | number) {
  return new Prisma.Decimal(v);
}

describe('EtimsLiteService', () => {
  it('blocks eTIMS Lite endpoints when org etimsMode is not LITE', async () => {
    const prisma = {
      db: {
        taxRegistration: {
          findUnique: jest.fn(async () => ({
            etimsMode: EtimsMode.VSCU_INTEGRATED,
          })),
        },
      },
    } as unknown as PrismaService;

    const service = new EtimsLiteService(prisma);
    await expect(service.getPendingSales('org_1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('formats sanitized plain-number USSD/eCitizen fields without commas or currency symbols', async () => {
    const prisma = {
      db: {
        taxRegistration: {
          findUnique: jest.fn(async () => ({ etimsMode: EtimsMode.LITE })),
        },
        inventoryTransaction: {
          findFirst: jest.fn(async () => ({
            id: 'tx_1',
            createdAt: new Date('2026-10-01T10:00:00.000Z'),
            quantityChange: dec(-2),
            grossAmount: dec('2500.00'),
            netAmount: dec('2155.17'),
            taxAmount: dec('344.83'),
            taxCategoryCode: 'B',
            kraStatus: KraLiteStatus.PENDING_KRA,
            kraInvoiceNo: null,
            kraCreditNoteNo: null,
            item: { name: 'Cooking Oil\n2L', sellingPrice: dec('1250.00') },
          })),
        },
      },
    } as unknown as PrismaService;

    const service = new EtimsLiteService(prisma);
    const exported = await service.getSaleExport('org_1', 'tx_1');

    expect(exported.lines[0]).toEqual({
      itemName: 'Cooking Oil 2L',
      quantity: '2',
      unitPrice: '1250.00',
      taxCategoryCode: 'B',
      netAmount: '2155.17',
      taxAmount: '344.83',
      grossAmount: '2500.00',
    });
    expect(exported.totals.grossAmount).toBe('2500.00');
    expect(exported.ussdDialCode).toBe('tel:*222%23');
    expect(exported.ecitizenUrl).toBe('https://ecitizen.kra.go.ke');
  });

  it('marks sale as ISSUED_KRA with actor/timestamp and rejects missing sale', async () => {
    const updateTx = jest.fn(async ({ data }: any) => ({ id: 'tx_1', ...data }));
    const prisma = {
      db: {
        taxRegistration: {
          findUnique: jest.fn(async () => ({ etimsMode: EtimsMode.LITE })),
        },
        inventoryTransaction: {
          findFirst: jest.fn(async ({ where }: any) =>
            where.id === 'tx_1' ? { id: 'tx_1' } : null,
          ),
          update: updateTx,
        },
        invoice: {
          findFirst: jest.fn(async () => null),
        },
      },
    } as unknown as PrismaService;

    const service = new EtimsLiteService(prisma);
    await service.markSaleIssued('org_1', 'tx_1', 'user_1', {
      kraInvoiceNo: 'KRA-LITE-0091',
    });

    expect(updateTx).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          kraStatus: KraLiteStatus.ISSUED_KRA,
          kraInvoiceNo: 'KRA-LITE-0091',
          kraRecordedById: 'user_1',
        }),
      }),
    );

    await expect(
      service.markSaleIssued('org_1', 'missing', 'user_1', {
        kraInvoiceNo: 'KRA-1',
      }),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});
