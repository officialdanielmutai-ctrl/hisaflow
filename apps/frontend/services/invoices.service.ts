import { apiGet, apiPatch, apiPost } from '@/lib/api-client';

export interface InvoiceLineItem {
  id: string;
  description: string;
  quantity: number;
  unitPrice: number;
  total: number;
  netAmount: number;
  taxAmount: number;
  taxRate: number;
  taxCategoryCode?: string | null;
  taxCategoryName?: string | null;
}

export interface Payment {
  id: string;
  amount: number;
  method: string;
  note?: string | null;
  recordedAt: string;
}

export interface Invoice {
  id: string;
  bookingId: string;
  status: 'DRAFT' | 'ISSUED' | 'PARTIAL' | 'PAID' | 'VOIDED';
  roomTotal: number;
  consumptionTotal: number;
  adjustmentsTotal: number;
  pricesIncludeTax: boolean;
  taxTotal: number;
  taxCategoryCode?: string | null;
  taxCategoryName?: string | null;
  taxRate: number;
  sourceRoomTotal?: number | null;
  sourceConsumptionTotal?: number | null;
  sourceAdjustmentsTotal?: number | null;
  amountPaid: number;
  issuedAt?: string | null;
  lineItems: InvoiceLineItem[];
  payments: Payment[];
}

export const invoicesService = {
  async getDraft(bookingId: string, token: string, orgId: string): Promise<Invoice> {
    return apiGet(`/invoices/booking/${bookingId}`, token, orgId);
  },

  async issue(bookingId: string, token: string, orgId: string): Promise<Invoice> {
    return apiPost(`/invoices/booking/${bookingId}/issue`, token, orgId, {});
  },

  async void(bookingId: string, token: string, orgId: string): Promise<Invoice> {
    return apiPost(`/invoices/booking/${bookingId}/void`, token, orgId, {});
  },

  async addLineItem(bookingId: string, description: string, quantity: number, unitPrice: number, token: string, orgId: string): Promise<Invoice> {
    return apiPost(`/invoices/booking/${bookingId}/line-items`, token, orgId, { description, quantity, unitPrice });
  },

  async setPricingMode(
    bookingId: string,
    pricesIncludeTax: boolean,
    token: string,
    orgId: string,
  ): Promise<Invoice> {
    return apiPatch(
      `/invoices/booking/${bookingId}/pricing-mode`,
      token,
      orgId,
      { pricesIncludeTax },
    );
  },

  async addPayment(bookingId: string, amount: number, method: string, token: string, orgId: string, note?: string): Promise<Invoice> {
    return apiPost(`/invoices/booking/${bookingId}/payment`, token, orgId, { amount, method, note });
  },
};
