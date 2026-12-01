import { Module } from '@nestjs/common';
import { AnalyticsController } from './analytics.controller';
import { AnalyticsService } from './analytics.service';
import { VerticalAnalyticsService } from './vertical-analytics.service';
import { FinanceBreakdownService } from '../finance/finance-breakdown.service';

@Module({
  controllers: [AnalyticsController],
  providers: [AnalyticsService, VerticalAnalyticsService, FinanceBreakdownService],
  exports: [AnalyticsService, VerticalAnalyticsService],
})
export class AnalyticsModule {}
