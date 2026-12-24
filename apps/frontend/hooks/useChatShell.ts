'use client';

import { useAuth } from '@clerk/nextjs';
import useSWR from 'swr';
import { useMyOrganization } from '@/hooks/useMyOrganization';
import {
  getChatAvailability,
  getChats,
  type ChatAvailability,
} from '@/services/chat.service';

/**
 * Non-throwing chat gate probe for the navigation shell. Shared SWR key so the
 * desktop sidebar, mobile bottom nav and chat page don't each refetch it.
 */
export function useChatAvailability() {
  const { getToken, isLoaded } = useAuth();
  const { membership } = useMyOrganization();
  const orgId = membership?.organization?.id;

  const { data } = useSWR<ChatAvailability>(
    isLoaded && orgId ? ['chat-availability', orgId] : null,
    async () => {
      const token = await getToken();
      if (!token) throw new Error('Not authenticated');
      return getChatAvailability(token, orgId as string);
    },
    { revalidateOnFocus: false, dedupingInterval: 60_000, shouldRetryOnError: false },
  );
  return data;
}

/**
 * Chat unread + mention total for the nav badge. Only fetched when the flag is
 * on for this org; polled gently (the chat page refreshes the same key).
 */
export function useChatUnreadTotal(availability?: ChatAvailability) {
  const { getToken, isLoaded } = useAuth();
  const { membership } = useMyOrganization();
  const orgId = membership?.organization?.id;
  const enabled = Boolean(availability?.enabled && orgId);

  const { data } = useSWR(
    isLoaded && enabled ? ['chat-unread', orgId] : null,
    async () => {
      const token = await getToken();
      if (!token) throw new Error('Not authenticated');
      return getChats(token, orgId as string);
    },
    {
      revalidateOnFocus: false,
      refreshInterval: 30_000,
      dedupingInterval: 10_000,
      shouldRetryOnError: false,
    },
  );
  if (!data) return { unread: 0, mentions: 0 };
  return data.chats.reduce(
    (total, chat) => ({
      unread: total.unread + chat.unreadCount,
      mentions: total.mentions + chat.mentionCount,
    }),
    { unread: 0, mentions: 0 },
  );
}
