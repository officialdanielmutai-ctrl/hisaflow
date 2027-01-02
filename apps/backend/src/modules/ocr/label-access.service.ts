import { ForbiddenException, Injectable } from '@nestjs/common';
import { FeatureFlagScope } from '@prisma/client';
import { createHash } from 'crypto';
import { PrismaService } from '../../infrastructure/prisma.service';

export const LABEL_SCANNER_V2_FLAG = 'label_scanner_v2';

function rolloutBucket(organizationId: string): number {
  const digest = createHash('sha256').update(organizationId).digest('hex');
  return parseInt(digest.slice(0, 8), 16) % 100;
}

/**
 * The label scanner v2 is off unless an explicit flag row enables it for the
 * organisation (ORGANIZATION > BUSINESS_TYPE > GLOBAL, stable rollout bucket).
 */
@Injectable()
export class LabelAccessService {
  constructor(private readonly prisma: PrismaService) {}

  async isEnabled(organizationId: string): Promise<boolean> {
    const org = await this.prisma.db.organization.findUnique({
      where: { id: organizationId },
      select: { businessType: true },
    });
    if (!org) return false;

    const flags = await this.prisma.db.featureFlag.findMany({
      where: {
        key: LABEL_SCANNER_V2_FLAG,
        OR: [
          { scope: FeatureFlagScope.ORGANIZATION, scopeValue: organizationId },
          { scope: FeatureFlagScope.BUSINESS_TYPE, scopeValue: org.businessType },
          { scope: FeatureFlagScope.GLOBAL, scopeValue: '' },
        ],
      },
      orderBy: { scope: 'desc' },
    });
    const match = flags[0];
    if (!match || !match.enabled) return false;
    if (match.rolloutPct >= 100) return true;
    if (match.rolloutPct <= 0) return false;
    return rolloutBucket(organizationId) < match.rolloutPct;
  }

  async assertEnabled(organizationId: string): Promise<void> {
    if (!(await this.isEnabled(organizationId))) {
      throw new ForbiddenException(
        'The upgraded label scanner is not enabled for this organization.',
      );
    }
  }
}
