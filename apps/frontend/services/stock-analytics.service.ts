import { apiGet, apiPatch } from '@/lib/api-client';

export type StockPeriodKey = 'today' | '7d' | '30d' | '90d';

export interface StockPeriod {
  key: StockPeriodKey;
  days: number;
  start: string;
  end: string;
  unitsSold: number;
  revenue?: number;
  costOfGoods?: number;
  grossProfit?: number;
  marginPct?: number | null;
  averageDailySales: number;
  includesEstimated: boolean;
  previous?: {
    unitsSold?: number;
    revenue?: number;
    grossProfit?: number;
    averageDailySales?: number;
  } | null;
  changePct: {
    unitsSold: number | null;
    revenue?: number | null;
    grossProfit?: number | null;
  };
}

export interface ProductStockOutlook {
  onHand: number;
  daysOfCover: number | null;
  sellThrough?: number | null;
  reorderPoint?: number;
  marginPct?: number | null;
  leadTimeDays?: number;
  safetyStockDays?: number;
  movementClass?: string;
  abcClass?: string;
  rank?: number | null;
  rankedProducts?: number;
  revenueSharePct?: number | null;
  grossProfitSharePct?: number | null;
}

export interface ProductStockAnalytics {
  product: {
    id: string;
    name: string;
    brand: string | null;
    category: string | null;
  };
  generatedAt: string;
  timezone: string;
  includeFinance: boolean;
  periods: Record<StockPeriodKey, StockPeriod>;
  outlook: ProductStockOutlook;
  variants?: ProductStockVariant[];
}

export interface ProductStockPackLevel {
  id: string;
  name: string;
  quantityPerUnit: number;
  baseQuantity: number;
  parentLevelId: string | null;
  unitsPerParent: number | null;
  canSell: boolean;
  canBuy: boolean;
  canCount: boolean;
  barcode: string | null;
  sellingPrice: number | null;
}

export interface ProductStockVariant {
  id: string;
  name: string;
  unit: string;
  quantity: number;
  reorderThreshold: number;
  leadTimeDays: number | null;
  trackingMode?: 'NONE' | 'LOT' | 'LOT_EXPIRY';
  sellingPrice: number | null;
  costPrice?: number | null;
  packaging: ProductStockPackLevel[];
}

export interface StockLot {
  id: string;
  batchNumber: string;
  expiryDate: string | null;
  daysLeft: number | null;
  quantity: string | number;
  quantityReceived?: string | number | null;
  unitCost?: string | number | null;
  costPrice?: string | number | null;
  status: string;
  supplierName?: string | null;
  receivedAt?: string;
  note?: string | null;
}

export interface StockLotList {
  item: { id: string; name: string; unit: string; trackingMode: string; quantity: string | number };
  lots: StockLot[];
}

export interface StockMovementRow {
  id: string;
  type: string;
  quantityBefore: string | number;
  quantityChange: string | number;
  quantityAfter: string | number;
  reason?: string | null;
  createdAt: string;
  unitPrice?: string | number | null;
  unitCost?: string | number | null;
  netRevenue?: string | number | null;
  costOfGoods?: string | number | null;
  enteredQuantity?: string | number | null;
  isEstimated?: boolean;
  item?: { id: string; name: string; unit: string };
  lotLinks?: Array<{
    id: string;
    quantity: string | number;
    unitCost?: string | number | null;
    lot?: { id: string; batchNumber: string; expiryDate: string | null };
  }>;
}

export interface StockMovementList {
  movements: StockMovementRow[];
}

export async function getStockLots(
  token: string,
  organizationId: string,
  itemId: string,
): Promise<StockLotList> {
  return apiGet<StockLotList>(
    `/stock/lots?itemId=${encodeURIComponent(itemId)}`,
    token,
    organizationId,
  );
}

export async function getStockMovements(
  token: string,
  organizationId: string,
  filters: { itemId?: string; productId?: string },
): Promise<StockMovementList> {
  const query = filters.productId
    ? `productId=${encodeURIComponent(filters.productId)}`
    : `itemId=${encodeURIComponent(filters.itemId ?? '')}`;
  return apiGet<StockMovementList>(`/stock/movements?${query}`, token, organizationId);
}

export interface BrandStockAnalytics {
  brand: string;
  products: Array<{ id: string; name: string }>;
  generatedAt: string;
  includeFinance: boolean;
  periods: Record<StockPeriodKey, StockPeriod>;
  outlook: {
    onHand: number;
    daysOfCover: number | null;
    sellThrough: number | null;
  };
}

export interface OverviewProductRow {
  id: string;
  name: string;
  brand: string | null;
  category: string | null;
  onHand: number;
  units7d: number;
  averageDailySales7d: number;
  revenue7d?: number;
  daysOfCover: number | null;
  abcClass: string | null;
  movementClass: string | null;
}

export interface StockOverview {
  generatedAt: string;
  includeFinance: boolean;
  products: OverviewProductRow[];
}

export async function getProductStockAnalytics(
  token: string,
  organizationId: string,
  productId: string,
): Promise<ProductStockAnalytics> {
  return apiGet<ProductStockAnalytics>(
    `/stock/analytics/products/${encodeURIComponent(productId)}`,
    token,
    organizationId,
  );
}

export async function getBrandStockAnalytics(
  token: string,
  organizationId: string,
  brand: string,
): Promise<BrandStockAnalytics> {
  return apiGet<BrandStockAnalytics>(
    `/stock/analytics/brands/${encodeURIComponent(brand)}`,
    token,
    organizationId,
  );
}

export async function getStockOverview(
  token: string,
  organizationId: string,
): Promise<StockOverview> {
  return apiGet<StockOverview>('/stock/analytics/overview', token, organizationId);
}

export async function getStockAvailability(
  token: string,
  organizationId: string,
): Promise<{ enabled: boolean }> {
  return apiGet<{ enabled: boolean }>('/stock/availability', token, organizationId);
}

export async function updateVariantTrackingMode(
  token: string,
  organizationId: string,
  itemId: string,
  trackingMode: 'NONE' | 'LOT' | 'LOT_EXPIRY',
): Promise<{ success: boolean; itemId: string; trackingMode: string }> {
  return apiPatch(
    `/stock/tracking/${encodeURIComponent(itemId)}`,
    token,
    organizationId,
    { trackingMode },
  );
}

export const STOCK_PERIOD_KEYS: StockPeriodKey[] = ['today', '7d', '30d', '90d'];

export const STOCK_PERIOD_LABELS: Record<StockPeriodKey, string> = {
  today: 'Today',
  '7d': '7 days',
  '30d': '30 days',
  '90d': '90 days',
};

export function formatChangePct(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  if (value === 0) return '0%';
  return `${value > 0 ? '+' : ''}${value}%`;
}

export function coverSentence(daysOfCover: number | null | undefined): string {
  if (daysOfCover === null || daysOfCover === undefined) {
    return 'No recent sales — sell this variant to see its pace.';
  }
  return `At current pace this lasts about ${daysOfCover} day${daysOfCover === 1 ? '' : 's'}.`;
}
