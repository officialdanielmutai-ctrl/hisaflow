import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { TaxCatalogueService } from './tax-catalogue.service';

/**
 * Phase F scheduled tax catalogue review reminders:
 * - Quarterly (Jan 1, Apr 1, Jul 1, Oct 1 at 07:00)
 * - Mid-June (June 15 at 07:00 — Kenya Finance Bill review)
 * - July 1 (July 1 at 07:00 — Kenya Finance Act effective date)
 */
@Injectable()
export class TaxCatalogueReviewJob {
  private readonly logger = new Logger(TaxCatalogueReviewJob.name);

  constructor(private readonly catalogue: TaxCatalogueService) {}

  @Cron('0 7 1 1,4,7,10 *')
  async handleQuarterly(): Promise<void> {
    await this.runReminder('quarterly');
  }

  @Cron('0 7 15 6 *')
  async handleMidJune(): Promise<void> {
    await this.runReminder('mid_june_finance_bill');
  }

  @Cron('0 7 1 7 *')
  async handleJulyFirst(): Promise<void> {
    await this.runReminder('july_1_finance_act');
  }

  async runReminder(trigger: string) {
    try {
      const health = await this.catalogue.getHealthView();
      this.logger.log(
        `Tax catalogue review [${trigger}]: current=${health.summary.current}, draft=${health.summary.draft}, amber90d=${health.summary.amber90d}, red180d=${health.summary.red180d}, expired=${health.summary.expired}`,
      );
      return health;
    } catch (err) {
      this.logger.error(
        `Tax catalogue review [${trigger}] failed: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return null;
    }
  }
}
