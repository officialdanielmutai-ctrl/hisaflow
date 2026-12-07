import { IsString, IsOptional, IsNumber, Min, ValidateNested, IsArray } from 'class-validator';
import { Type } from 'class-transformer';
import { CreatePackagingUnitDto } from './create-product.dto';

export class UpdateProductDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  category?: string;

  @IsOptional()
  @IsString()
  description?: string;
}

export class UpdateVariantDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  unit?: string;

  @IsOptional()
  @IsNumber()
  measureValue?: number;

  @IsOptional()
  @IsString()
  measureUnit?: string;

  @IsOptional()
  @IsNumber()
  @Min(0)
  quantity?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  reorderThreshold?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  costPrice?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  sellingPrice?: number;

  @IsOptional()
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreatePackagingUnitDto)
  packaging?: CreatePackagingUnitDto[];

  @IsOptional()
  @IsString()
  barcode?: string;

  @IsOptional()
  @IsString()
  expiryDate?: string;

  @IsOptional()
  @IsString()
  batchNumber?: string;

  @IsOptional()
  @IsString()
  taxCategoryId?: string | null;

  @IsOptional()
  @IsString()
  itemClassificationCode?: string | null;

  @IsOptional()
  @IsString()
  packagingUnitCode?: string | null;

  @IsOptional()
  @IsString()
  quantityUnitCode?: string | null;

  @IsOptional()
  @IsString()
  originCountry?: string | null;

  @IsOptional()
  @IsString()
  productType?: string | null;
}
