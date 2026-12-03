import { IsBoolean } from 'class-validator';

export class UpdateInvoicePricingModeDto {
  @IsBoolean()
  pricesIncludeTax!: boolean;
}
