import { ForbiddenException, Injectable } from '@nestjs/common';
import { FeatureFlagScope } from '@prisma/client';
import { createHash } from 'crypto';
import { PrismaService } from '../../infrastructure/prisma.service';
import { EntitlementsService } from '../../core/entitlements/entitlements.service';
import { TierFeature } from '../../core/entitlements/entitlements.constant';
import {
  AppPermission,
  computeEffectivePermissions,
} from '../../core/constants/permissions.constant';

export const TEAM_CHAT_FLAG = 'team_chat';

/** Deterministic 0-99 bucket (same algorithm as assistant's rollout bucket). */
function rolloutBucket(organizationId: string): number {
  const digest = createHash('sha256').update(organizationId).digest('hex');
  return parseInt(digest.slice(0, 8), 16) % 100;
}

export interface ChatAvailability {
  userId: string;
  enabled: boolean;
  tierAllowed: boolean;
  canManageChat: boolean;
}

/**
 * Chat's two gates:
 *  1. the `team_chat` feature flag (off by default, resolved
 *     ORGANIZATION > BUSINESS_TYPE > GLOBAL, stable rollout bucket) and
 *  2. the TeamChat tier feature (Team / Growth, via EntitlementsService).
 *
 * The tier gate on the controller is the normal @RequiresFeatures path; this
 * service owns the flag check and the non-throwing availability probe the
 * frontend uses to hide/show the Chat entry.
 */
@Injectable()
export class ChatAccessService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementsService,
  ) {}

  async isEnabled(organizationId: string): Promise<boolean> {
    const org = await this.prisma.db.organization.findUnique({
      where: { id: organizationId },
      select: { businessType: true },
    });
    if (!org) return false;

    const flags = await this.prisma.db.featureFlag.findMany({
      where: {
        key: TEAM_CHAT_FLAG,
        OR: [
          {
            scope: FeatureFlagScope.ORGANIZATION,
            scopeValue: organizationId,
          },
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

  async assertFlagEnabled(organizationId: string): Promise<void> {
    if (!(await this.isEnabled(organizationId))) {
      throw new ForbiddenException(
        'Team chat is not enabled for this organization.',
      );
    }
  }

  async getAvailability(
    organizationId: string,
    userId: string,
  ): Promise<ChatAvailability> {
    const membership = await this.prisma.db.orgMembership.findFirst({
      where: { organizationId, userId },
      select: { role: true, grantedPermissions: true, revokedPermissions: true },
    });
    if (!membership) {
      throw new ForbiddenException('No membership found for this organization');
    }

    const [enabled, tierAllowed] = await Promise.all([
      this.isEnabled(organizationId),
      this.entitlements.hasFeature(organizationId, TierFeature.TeamChat),
    ]);
    const permissions = computeEffectivePermissions(
      membership.role,
      membership.grantedPermissions,
      membership.revokedPermissions,
    );

    return {
      userId,
      enabled,
      tierAllowed,
      canManageChat: permissions.includes(AppPermission.canManageChat),
    };
  }
}
