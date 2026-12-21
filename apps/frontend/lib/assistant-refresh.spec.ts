import { describe, it, expect, vi } from 'vitest';
import { revalidateAfterAssistantWrite } from './assistant-refresh';

describe('revalidateAfterAssistantWrite', () => {
  it('revalidates every cached SWR key without replacing cached data', async () => {
    const mutate = vi.fn().mockResolvedValue([]);

    await revalidateAfterAssistantWrite(mutate as never);

    expect(mutate).toHaveBeenCalledTimes(1);
    const call = mutate.mock.calls[0];
    // Only the key matcher is passed: supplying data here would wipe the
    // cached payload before the refetch resolves.
    expect(call).toHaveLength(1);
    const matcher = call[0] as (key: unknown) => boolean;
    expect(typeof matcher).toBe('function');
    for (const key of [
      ['dashboard', 'org_1', 'today'],
      ['overview', 'org_1', 'rolling30'],
      ['transactions', 'org_1', undefined, 'SALE'],
      ['assistant-tools', 'org_1'],
    ]) {
      expect(matcher(key)).toBe(true);
    }
  });

  it('swallows a failed refresh so a committed write is not reported as failed', async () => {
    const mutate = vi.fn().mockRejectedValue(new Error('network down'));

    await expect(
      revalidateAfterAssistantWrite(mutate as never),
    ).resolves.toBeUndefined();
  });
});
