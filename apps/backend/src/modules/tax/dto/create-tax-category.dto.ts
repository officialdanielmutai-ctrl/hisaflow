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

export class CreateTaxCategoryDto {
  @IsString()
  @MaxLength(64)
  code!: string;

  @IsString()
  @MaxLength(160)
  name!: string;

  @IsEnum(TaxCategoryKind)
  kind!: TaxCategoryKind;

  @Matches(/^(0(\.\d{1,4})?|1(\.0{1,4})?)$/)
  rate!: string;

  @IsString()
  @MaxLength(500)
  legalReference!: string;

  @IsString()
  @IsUrl({ require_tld: true })
  @MaxLength(2048)
  sourceUrl!: string;

  @IsDateString()
  effectiveFrom!: string;

  @IsOptional()
  @IsDateString()
  effectiveTo?: string;

  @IsOptional()
  @IsString()
  @MaxLength(10000)
  notes?: string;
}
