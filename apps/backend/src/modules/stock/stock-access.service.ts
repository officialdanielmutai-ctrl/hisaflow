import { ForbiddenException, Injectable } from '@nestjs/common';
import { FeatureFlagScope } from '@prisma/client';
import { createHash } from 'crypto';
import { PrismaService } from '../../infrastructure/prisma.service';

export const STOCK_LOTS_FLAG = 'stock_lots';

/** Deterministic 0-99 bucket (same algorithm as the assistant/chat flags). */
function rolloutBucket(organizationId: string): number {
  const digest = createHash('sha256').update(organizationId).digest('hex');
  return parseInt(digest.slice(0, 8), 16) % 100;
}

/**
 * Layer 8 hardening — the stock upgrade's `stock_lots` flag, off by default.
 * Resolved ORGANIZATION > BUSINESS_TYPE > GLOBAL with a stable rollout bucket,
 * exactly like the assistant and team-chat flags.
 */
@Injectable()
export class StockAccessService {
  constructor(private readonly prisma: PrismaService) {}

  async isEnabled(organizationId: string): Promise<boolean> {
    const org = await this.prisma.db.organization.findUnique({
      where: { id: organizationId },
      select: { businessType: true },
    });
    if (!org) return false;

    const flags = await this.prisma.db.featureFlag.findMany({
      where: {
        key: STOCK_LOTS_FLAG,
        OR: [
          { scope: FeatureFlagScope.ORGANIZATION, scopeValue: organizationId },
          { scope: FeatureFlagScope.BUSINESS_TYPE, scopeValue: org.businessType },
          { scope: FeatureFlagScope.GLOBAL, scopeValue: '' },
        ],
      },
      orderBy: { scope: 'desc' },
    });
    const match = flags[0];
    if (!match) return false;
    if (!match.enabled) return false;
    if (match.rolloutPct >= 100) return true;
    if (match.rolloutPct <= 0) return false;
    return rolloutBucket(organizationId) < match.rolloutPct;
  }

  async assertEnabled(organizationId: string): Promise<void> {
    if (!(await this.isEnabled(organizationId))) {
      throw new ForbiddenException(
        'The stock upgrade is not enabled for this organization.',
      );
    }
  }
}
