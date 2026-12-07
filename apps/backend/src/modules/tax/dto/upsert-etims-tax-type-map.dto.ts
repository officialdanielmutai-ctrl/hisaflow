import { IsIn, IsNotEmpty, IsString, IsUrl, MaxLength } from 'class-validator';

export class UpsertEtimsTaxTypeMapDto {
  @IsString()
  @IsNotEmpty()
  taxCategoryId!: string;

  @IsIn(['A', 'B', 'C', 'D', 'E'])
  etimsCode!: 'A' | 'B' | 'C' | 'D' | 'E';

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  description!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  sourceReference!: string;

  @IsUrl()
  @MaxLength(500)
  sourceUrl!: string;
}
