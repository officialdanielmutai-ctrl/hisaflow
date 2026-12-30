import {
  IsIn,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';

export class ReceiveStockDto {
  @IsString()
  @IsNotEmpty()
  itemId!: string;

  @IsNumber()
  @Min(0.001)
  quantity!: number;

  /** Lot number (optional for tracking-off variants; generated when absent). */
  @IsOptional()
  @IsString()
  batchNumber?: string;

  /** ISO date. Required for LOT_EXPIRY variants. */
  @IsOptional()
  @IsString()
  expiryDate?: string;

  /** Unit cost per base unit. */
  @IsOptional()
  @IsNumber()
  @Min(0)
  unitCost?: number;

  @IsOptional()
  @IsString()
  supplierName?: string;

  @IsOptional()
  @IsString()
  note?: string;

  @IsOptional()
  @IsString()
  receivedAt?: string;

  /** Client-generated idempotency key for the receipt movement. */
  @IsOptional()
  @IsString()
  clientRequestId?: string;

  /** Optional pack level the entered quantity is counted in (converted to base units). */
  @IsOptional()
  @IsString()
  packLevelId?: string;
}

export class WriteOffLotDto {
  /** e.g. EXPIRED, DAMAGED, RETURN_TO_SUPPLIER; defaults to EXPIRED. */
  @IsOptional()
  @IsString()
  reason?: string;
}

export class UpdateLotStatusDto {
  @IsIn(['ACTIVE', 'QUARANTINED', 'RECALLED', 'EXPIRED'])
  status!: 'ACTIVE' | 'QUARANTINED' | 'RECALLED' | 'EXPIRED';
}

export class ReturnToSupplierDto {
  /** Units to return; defaults to the whole remaining lot. */
  @IsOptional()
  @IsNumber()
  @Min(0.001)
  quantity?: number;

  @IsOptional()
  @IsString()
  reason?: string;
}

export class UpdateTrackingModeDto {
  @IsIn(['NONE', 'LOT', 'LOT_EXPIRY'])
  trackingMode!: 'NONE' | 'LOT' | 'LOT_EXPIRY';
}
