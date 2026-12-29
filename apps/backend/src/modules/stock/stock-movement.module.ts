import { Module } from '@nestjs/common';
import { StockMovementService } from './stock-movement.service';
import { StockLotsService } from './stock-lots.service';
import { StockInvariantsService } from './stock-invariants.service';
import { StockBackfillService } from './stock-backfill.service';
import { PackLevelsService } from './pack-levels.service';
import { StockAnalyticsService } from './stock-analytics.service';
import { StockController } from './stock.controller';

@Module({
  controllers: [StockController],
  providers: [
    StockMovementService,
    StockLotsService,
    StockInvariantsService,
    StockBackfillService,
    PackLevelsService,
    StockAnalyticsService,
  ],
  exports: [
    StockMovementService,
    StockLotsService,
    StockInvariantsService,
    StockBackfillService,
    PackLevelsService,
    StockAnalyticsService,
  ],
})
export class StockMovementModule {}
