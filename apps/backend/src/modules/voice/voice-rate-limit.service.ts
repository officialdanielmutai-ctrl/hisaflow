import { HttpException, HttpStatus, Injectable } from '@nestjs/common';

const USER_WINDOW_MS = 10 * 60 * 1000;
const MAX_USER_REQUESTS = 20;
const ORG_WINDOW_MS = 60 * 60 * 1000;
const MAX_ORG_REQUESTS = 120;
const MAX_ORG_AUDIO_MS_PER_HOUR = 30 * 60 * 1000; // 30 minutes / hour cap

interface BucketEntry {
  timestamps: number[];
  audioDurations: { at: number; ms: number }[];
}

@Injectable()
export class VoiceRateLimitService {
  private readonly userBuckets = new Map<string, number[]>();
  private readonly orgBuckets = new Map<string, BucketEntry>();

  assertWithinLimits(
    organizationId: string,
    userId: string,
    estimatedDurationMs = 5_000,
    now = Date.now(),
  ): void {
    const userKey = `${organizationId}:${userId}`;
    const userTimes = (this.userBuckets.get(userKey) ?? []).filter(
      (ts) => now - ts < USER_WINDOW_MS,
    );
    if (userTimes.length >= MAX_USER_REQUESTS) {
      throw new HttpException(
        'Too many voice requests. Please wait a few minutes or type your message.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const orgBucket = this.orgBuckets.get(organizationId) ?? {
      timestamps: [],
      audioDurations: [],
    };
    const orgTimes = orgBucket.timestamps.filter(
      (ts) => now - ts < ORG_WINDOW_MS,
    );
    const orgDurations = orgBucket.audioDurations.filter(
      (d) => now - d.at < ORG_WINDOW_MS,
    );
    const totalAudioMs = orgDurations.reduce((sum, d) => sum + d.ms, 0);

    if (
      orgTimes.length >= MAX_ORG_REQUESTS ||
      totalAudioMs + estimatedDurationMs > MAX_ORG_AUDIO_MS_PER_HOUR
    ) {
      throw new HttpException(
        'Organization voice transcription quota reached for this hour. Please type your message.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    userTimes.push(now);
    this.userBuckets.set(userKey, userTimes);

    orgTimes.push(now);
    orgDurations.push({ at: now, ms: estimatedDurationMs });
    this.orgBuckets.set(organizationId, {
      timestamps: orgTimes,
      audioDurations: orgDurations,
    });
  }
}
