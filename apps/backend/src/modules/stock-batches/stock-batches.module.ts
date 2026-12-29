import { Module } from '@nestjs/common';
import { StockBatchesController } from './stock-batches.controller';
import { StockBatchesService } from './stock-batches.service';
import { StockMovementModule } from '../stock/stock-movement.module';

@Module({
  imports: [StockMovementModule],
  controllers: [StockBatchesController],
  providers: [StockBatchesService],
  exports: [StockBatchesService],
})
export class StockBatchesModule {}
