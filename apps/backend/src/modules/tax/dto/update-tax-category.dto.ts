import {
  IsDateString,
  IsEnum,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  MaxLength,
} from 'class-validator';
import { TaxCategoryKind } from '@prisma/client';

export class UpdateTaxCategoryDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  code?: string;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  name?: string;

  @IsOptional()
  @IsEnum(TaxCategoryKind)
  kind?: TaxCategoryKind;

  @IsOptional()
  @Matches(/^(0(\.\d{1,4})?|1(\.0{1,4})?)$/)
  rate?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  legalReference?: string;

  @IsOptional()
  @IsString()
  @IsUrl({ require_tld: true })
  @MaxLength(2048)
  sourceUrl?: string;

  @IsOptional()
  @IsDateString()
  effectiveFrom?: string;

  @IsOptional()
  @IsDateString()
  effectiveTo?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  notes?: string | null;
}
