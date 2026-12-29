import {
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  Min,
} from 'class-validator';

export class CreatePackLevelDto {
  @IsString()
  @IsNotEmpty()
  variantId!: string;

  @IsString()
  @IsNotEmpty()
  name!: string;

  /** The smaller pack level this one contains; omit for the base pack level. */
  @IsOptional()
  @IsString()
  parentLevelId?: string;

  /** How many of the parent level fit in this level (required with parentLevelId). */
  @IsOptional()
  @IsInt()
  @Min(1)
  unitsPerParent?: number;

  /** Absolute base quantity for a base pack level (e.g. can = 60 capsules). */
  @IsOptional()
  @IsInt()
  @Min(1)
  quantityPerUnit?: number;

  @IsOptional()
  @IsString()
  barcode?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  costPrice?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  sellingPrice?: number;

  @IsOptional()
  @IsBoolean()
  canSell?: boolean;

  @IsOptional()
  @IsBoolean()
  canBuy?: boolean;

  @IsOptional()
  @IsBoolean()
  canCount?: boolean;
}
