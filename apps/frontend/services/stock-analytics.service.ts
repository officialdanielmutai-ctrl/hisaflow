import { apiGet } from '@/lib/api-client';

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
