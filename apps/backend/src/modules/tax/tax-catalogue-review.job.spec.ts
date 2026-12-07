import { TaxCatalogueReviewJob } from './tax-catalogue-review.job';
import { TaxCatalogueService } from './tax-catalogue.service';

describe('TaxCatalogueReviewJob', () => {
  it('runs health check on quarterly, mid-June, and July 1 reminders', async () => {
    const health = {
      summary: {
        total: 6,
        draft: 1,
        retired: 0,
        notVerified: 1,
        current: 5,
        amber90d: 1,
        red180d: 0,
        expired: 0,
        future: 0,
      },
      upcomingReminders: [],
    };
    const getHealthView = jest.fn(async () => health);
    const job = new TaxCatalogueReviewJob({
      getHealthView,
    } as unknown as TaxCatalogueService);

    await job.handleQuarterly();
    await job.handleMidJune();
    await job.handleJulyFirst();

    expect(getHealthView).toHaveBeenCalledTimes(3);
  });

  it('catches errors without throwing so cron scheduler never crashes', async () => {
    const getHealthView = jest.fn(async () => {
      throw new Error('db offline');
    });
    const job = new TaxCatalogueReviewJob({
      getHealthView,
    } as unknown as TaxCatalogueService);

    await expect(job.runReminder('quarterly')).resolves.toBeNull();
  });
});
