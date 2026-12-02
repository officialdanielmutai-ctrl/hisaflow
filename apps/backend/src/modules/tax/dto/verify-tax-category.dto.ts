import { IsString, MinLength, MaxLength } from 'class-validator';

export class VerifyTaxCategoryDto {
  @IsString()
  @MinLength(8)
  @MaxLength(1000)
  reason!: string;
}
