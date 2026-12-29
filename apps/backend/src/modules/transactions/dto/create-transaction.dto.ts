import { IsString, IsNotEmpty, IsNumber, IsEnum, IsOptional, IsBoolean, Min } from 'class-validator';

export enum TransactionTypeDto {
  SALE = 'SALE',
  PURCHASE = 'PURCHASE',
  ADJUSTMENT = 'ADJUSTMENT',
  WASTAGE = 'WASTAGE',
}

export class CreateTransactionDto {
  @IsString()
  @IsNotEmpty()
  itemId!: string;

  @IsEnum(TransactionTypeDto)
  type!: TransactionTypeDto;

  @IsNumber()
  @Min(0.01)
  quantity!: number;

  @IsOptional()
  @IsString()
  note?: string;

  // Business specific fields
  @IsOptional()
  @IsString()
  clientName?: string;

  @IsOptional()
  metadata?: any;

  // Credit fields
  @IsOptional()
  @IsBoolean()
  isCredit?: boolean;

  @IsOptional()
  @IsString()
  dueDate?: string; // ISO date string

  @IsOptional()
  @IsString()
  creditNotes?: string;

  @IsOptional()
  @IsString()
  taxCategoryId?: string;

  @IsOptional()
  @IsBoolean()
  pricesIncludeTax?: boolean;

  /** Client-generated idempotency key: a retried request returns the first movement. */
  @IsOptional()
  @IsString()
  clientRequestId?: string;

  /** Optional pack level the entered quantity is counted in (converted to base units). */
  @IsOptional()
  @IsString()
  packLevelId?: string;
}
