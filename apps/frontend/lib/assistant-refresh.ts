import type { ScopedMutator } from 'swr';

/**
 * A governed assistant write can change any business record (stock, sales,
 * finance, notes, alerts, ...). The assistant screens only update their own
 * proposal state, so without this the next screen visit would keep serving the
 * previous SWR snapshot: `SWRProvider` sets `dedupingInterval: 15000` and
 * disables focus revalidation, which means a just-approved sale can be missing
 * from Sales and the Home dashboard for the rest of the visit.
 *
 * `mutate(() => true)` (with no data argument) invalidates every cached key so
 * the SWR dedupe marker is cleared and mounted/unmounted queries revalidate,
 * without wiping the cached payload while a page is still on screen.
 */
export async function revalidateAfterAssistantWrite(
  mutate: ScopedMutator,
): Promise<void> {
  try {
    await mutate(() => true);
  } catch (error) {
    // The write already committed; a failed background refresh must never be
    // reported as a failed proposal. SWR will retry on the next mount.
    console.warn(
      'Assistant data refresh failed; cached screens will retry on next mount.',
      error,
    );
  }
}
