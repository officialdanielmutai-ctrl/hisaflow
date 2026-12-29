import { Module } from '@nestjs/common';
import { StockMovementService } from './stock-movement.service';
import { StockLotsService } from './stock-lots.service';
import { StockInvariantsService } from './stock-invariants.service';
import { StockBackfillService } from './stock-backfill.service';
import { PackLevelsService } from './pack-levels.service';
import { StockAnalyticsService } from './stock-analytics.service';
import { StockController } from './stock.controller';
import { StockAvailabilityController } from './stock.controller';
import { StockEnabledGuard } from './stock-enabled.guard';
import { StockAccessService } from './stock-access.service';

@Module({
  controllers: [StockController, StockAvailabilityController],
  providers: [
    StockMovementService,
    StockLotsService,
    StockInvariantsService,
    StockBackfillService,
    PackLevelsService,
    StockAnalyticsService,
    StockAccessService,
    StockEnabledGuard,
  ],
  exports: [
    StockMovementService,
    StockLotsService,
    StockInvariantsService,
    StockBackfillService,
    PackLevelsService,
    StockAnalyticsService,
    StockAccessService,
  ],
})
export class StockMovementModule {}
