import { Type } from 'class-transformer';
import {
  IsArray,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  ValidateNested,
} from 'class-validator';

export class ItemClassificationRowDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(40)
  code!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  description?: string;

  @IsOptional()
  @IsString()
  @MaxLength(40)
  parentCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  source?: string;
}

export class ImportItemClassificationsDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => ItemClassificationRowDto)
  items!: ItemClassificationRowDto[];
}
