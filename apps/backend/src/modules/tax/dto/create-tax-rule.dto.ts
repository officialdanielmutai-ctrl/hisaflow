import {
  IsDateString,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUrl,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateTaxRuleDto {
  @IsString()
  @IsNotEmpty()
  taxCategoryId!: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  scopeVertical?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  scopeCategory?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  keyword?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  precedence?: number;

  @IsDateString()
  effectiveFrom!: string;

  @IsOptional()
  @IsDateString()
  effectiveTo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(200)
  legalReference?: string;

  @IsOptional()
  @IsUrl()
  @MaxLength(500)
  sourceUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  notes?: string;
}
