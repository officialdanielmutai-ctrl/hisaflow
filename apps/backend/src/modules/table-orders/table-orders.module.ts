import { Module } from '@nestjs/common';
import { TableOrdersController } from './table-orders.controller';
import { TableOrdersService } from './table-orders.service';
import { TaxModule } from '../tax/tax.module';

@Module({
  imports: [TaxModule],
  controllers: [TableOrdersController],
  providers: [TableOrdersService],
  exports: [TableOrdersService],
})
export class TableOrdersModule {}
