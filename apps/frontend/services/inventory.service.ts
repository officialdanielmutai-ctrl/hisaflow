import { apiGet, apiPost, apiPatch, apiDelete } from '@/lib/api-client';

export interface PackagingUnit {
  id: string;
  name: string;
  quantityPerUnit: number;
  barcode?: string | null;
  costPrice?: number | null;
  sellingPrice?: number | null;
  parentLevelId?: string | null;
  unitsPerParent?: number | null;
  canSell?: boolean;
  canBuy?: boolean;
  canCount?: boolean;
  /** Computed absolute base quantity from the pack-level chain. */
  baseQuantity?: number;
}

export interface InventoryItem {
  id: string;
  name: string;
  unit: string;
  measureValue?: number | null;
  measureUnit?: string | null;
  quantity: number;
  reorderThreshold: number;
  costPrice: number | null;
  sellingPrice: number | null;
  barcode?: string | null;
  expiryDate?: string | null;
  batchNumber?: string | null;
  trackingMode?: 'NONE' | 'LOT' | 'LOT_EXPIRY';
  baseUnit?: string | null;
  allowSellExpired?: boolean;
  leadTimeDays?: number | null;
  taxCategoryId?: string | null;
  itemClassificationCode?: string | null;
  status: 'HEALTHY' | 'LOW' | 'OUT_OF_STOCK';
  isActive: boolean;
  packaging: PackagingUnit[];
}

export interface Product {
  id: string;
  name: string;
  brand?: string | null;
  category: string | null;
  description: string | null;
  variants: InventoryItem[];
}

export interface ReceiveStockPayload {
  itemId: string;
  quantity: number;
  packLevelId?: string;
  batchNumber?: string;
  expiryDate?: string;
  unitCost?: number;
  supplierName?: string;
  note?: string;
  clientRequestId?: string;
}

export interface ReceiveStockResult {
  success: boolean;
  newQuantity: number;
  transactionId: string;
}

/**
 * Layer 2 receiving: records a PURCHASE through the single stock writer and,
 * for lot-tracked variants, creates the ACTIVE lot + lot link atomically.
 * `quantity` is entered in base units unless `packLevelId` is given (then it
 * is a count of that pack level and is converted server-side).
 */
export async function receiveStock(
  token: string,
  organizationId: string,
  payload: ReceiveStockPayload,
): Promise<ReceiveStockResult> {
  return apiPost<ReceiveStockResult>('/stock/receive', token, organizationId, payload);
}

export async function getInventoryItems(
  token: string,
  organizationId: string,
): Promise<Product[]> {
  return apiGet<Product[]>('/inventory', token, organizationId);
}

export interface ExternalProductLookupResult {
  name: string | null;
  brand: string | null;
  category: string | null;
  unit: string | null;
  imageUrl: string | null;
  source: 'CATALOG' | 'OPEN_FOOD_FACTS' | 'UPC_ITEM_DB';
}

/**
 * Best-effort external product data for a barcode with no match in this
 * org's inventory yet. Always resolves - null on any miss (not found,
 * network error, timeout) - so callers can treat it as an optional
 * prefill, not a failable operation. Never throws.
 */
export async function lookupExternalProductByBarcode(
  barcode: string,
  token: string,
  organizationId: string,
): Promise<ExternalProductLookupResult | null> {
  try {
    return await apiGet<ExternalProductLookupResult | null>(
      `/inventory/barcode/${encodeURIComponent(barcode)}/external`,
      token,
      organizationId,
    );
  } catch {
    return null;
  }
}

export interface CreatePackagingUnitPayload {
  name: string;
  quantityPerUnit: number;
  barcode?: string;
  costPrice?: number;
  sellingPrice?: number;
}

export interface CreateProductVariantPayload {
  name: string;
  unit: string;
  measureValue?: number;
  measureUnit?: string;
  quantity: number;
  reorderThreshold: number;
  costPrice?: number;
  sellingPrice?: number;
  barcode?: string;
  expiryDate?: string;
  batchNumber?: string;
  taxCategoryId?: string;
  itemClassificationCode?: string;
  catalogSource?: 'MANUAL' | 'OCR';
  packaging?: CreatePackagingUnitPayload[];
}

export interface CreateProductPayload {
  name: string;
  category?: string;
  description?: string;
  variants?: CreateProductVariantPayload[];

  // Fallbacks for legacy creation
  unit?: string;
  quantity?: number;
  reorderThreshold?: number;
  costPrice?: number;
  sellingPrice?: number;
}

export async function createInventoryItem(
  payload: CreateProductPayload,
  token: string,
  organizationId: string,
): Promise<Product> {
  return apiPost<Product>('/inventory', token, organizationId, payload);
}

export interface UpdateProductPayload {
  name?: string;
  category?: string;
  description?: string;
}

export async function updateInventoryItem(
  id: string,
  payload: UpdateProductPayload,
  token: string,
  organizationId: string,
): Promise<Product> {
  return apiPatch<Product>(`/inventory/${id}`, token, organizationId, payload);
}

export interface DeleteInventoryProductResult {
  deleted: boolean;
  productId: string;
  removedVariants: number;
}

/**
 * PERMANENTLY deletes a product and its variants (hard delete; cannot be
 * undone). The server refuses when the item has recorded sales/stock history
 * so the append-only ledger stays intact.
 */
export async function deleteInventoryProductPermanently(
  productId: string,
  token: string,
  organizationId: string,
): Promise<DeleteInventoryProductResult> {
  return apiDelete<DeleteInventoryProductResult>(
    `/inventory/products/${productId}`,
    token,
    organizationId,
  );
}
