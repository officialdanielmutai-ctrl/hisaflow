import { Module } from '@nestjs/common';
import { TableOrdersController } from './table-orders.controller';
import { TableOrdersService } from './table-orders.service';
import { TaxModule } from '../tax/tax.module';
import { StockMovementModule } from '../stock/stock-movement.module';

@Module({
  imports: [TaxModule, StockMovementModule],
  controllers: [TableOrdersController],
  providers: [TableOrdersService],
  exports: [TableOrdersService],
})
export class TableOrdersModule {}
