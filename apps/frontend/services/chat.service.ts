import { API_BASE_URL, apiDelete, apiGet, apiPatch, apiPost } from '@/lib/api-client';

export type ChatChannelType = 'CHANNEL' | 'DM' | 'GROUP_DM';
export type ChatVisibility = 'PUBLIC' | 'PRIVATE';
export type ChatNotificationLevel = 'DEFAULT' | 'FOCUSED' | 'MENTIONS_ONLY' | 'DISABLED';

export interface ChatAvailability {
  userId: string;
  enabled: boolean;
  tierAllowed: boolean;
  canManageChat: boolean;
}

export interface ChatDmMember {
  userId: string;
  name: string | null;
}

export interface ChatMessageView {
  id: string;
  channelId: string;
  seq: number;
  body: string | null;
  authorId: string | null;
  authorName: string | null;
  threadRootId: string | null;
  alsoSentToChannel: boolean;
  mentionsChannel: boolean;
  mentionUserIds: string[];
  reactions: Array<{ emoji: string; count: number; reactedByMe: boolean }>;
  attachments: Array<{
    id: string;
    fileName: string;
    mimeType: string;
    size: number;
    width: number | null;
    height: number | null;
  }>;
  linkedRecords: Array<{ recordKind: string; recordId: string }>;
  savedByMe: boolean;
  pinned: boolean;
  editedAt: string | null;
  deletedAt: string | null;
  replyCount: number;
  lastReplyAt: string | null;
  createdAt: string;
  clientMessageId: string | null;
}

export interface ChatSummary {
  id: string;
  type: ChatChannelType;
  visibility: ChatVisibility;
  name: string | null;
  slug: string | null;
  topic: string | null;
  isSystem: boolean;
  systemKey: string | null;
  allowChannelMention: boolean;
  archivedAt: string | null;
  memberCount: number;
  dmMembers?: ChatDmMember[];
  unreadCount: number;
  mentionCount: number;
  notificationLevel: ChatNotificationLevel;
  mutedUntil: string | null;
  pinnedAt: string | null;
  closedAt: string | null;
  lastReadSeq: number;
  joinedAt: string;
  lastMessage: {
    id: string;
    seq: number;
    body: string | null;
    authorId: string | null;
    authorName: string | null;
    createdAt: string;
    deletedAt: string | null;
  } | null;
  lastMessageAt: string;
}

export interface ChatListResponse {
  chats: ChatSummary[];
  lastEventId: number;
}

export interface ChatChannelMember {
  userId: string;
  role: 'OWNER' | 'MEMBER';
  notificationLevel: ChatNotificationLevel;
  pinnedAt: string | null;
  closedAt: string | null;
  joinedAt: string;
  lastSeenAt: string | null;
  name: string | null;
}

export interface ChatChannelDetails extends Omit<ChatSummary, 'dmMembers' | 'lastMessage' | 'lastMessageAt'> {
  nextSeq: number;
  members: ChatChannelMember[];
  pinnedMessageIds: string[];
}

export interface ChatMessagesResponse {
  messages: ChatMessageView[];
  hasMore: boolean;
  nextSeq: number;
}

export interface ChatEventEnvelope {
  id: number;
  organizationId: string;
  channelId: string | null;
  type: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface ChatEventsResponse {
  events: ChatEventEnvelope[];
  latestId: number;
}

export async function getChatAvailability(token: string, orgId: string) {
  return apiGet<ChatAvailability>('/chat/availability', token, orgId);
}

export async function getChats(token: string, orgId: string) {
  return apiGet<ChatListResponse>('/chat/chats', token, orgId);
}

export async function getChatChannel(token: string, orgId: string, channelId: string) {
  return apiGet<ChatChannelDetails>(`/chat/channels/${channelId}`, token, orgId);
}

export async function listPublicChatChannels(token: string, orgId: string, q?: string) {
  const suffix = q?.trim() ? `?q=${encodeURIComponent(q.trim())}` : '';
  return apiGet<{ channels: Array<{ id: string; name: string | null; slug: string | null; topic: string | null; memberCount: number }> }>(
    `/chat/channels/public${suffix}`,
    token,
    orgId,
  );
}

export async function createChatChannel(
  token: string,
  orgId: string,
  payload: { name: string; topic?: string; visibility?: ChatVisibility; memberIds?: string[] },
) {
  return apiPost<ChatChannelDetails>('/chat/channels', token, orgId, payload);
}

export async function createChatDm(token: string, orgId: string, userIds: string[]) {
  return apiPost<ChatChannelDetails>('/chat/dms', token, orgId, { userIds });
}

export async function joinChatChannel(token: string, orgId: string, channelId: string) {
  return apiPost<ChatChannelDetails>(`/chat/channels/${channelId}/join`, token, orgId, {});
}

export async function getChatMessages(
  token: string,
  orgId: string,
  channelId: string,
  params: { beforeSeq?: number; afterSeq?: number; limit?: number; rootId?: string } = {},
) {
  const search = new URLSearchParams();
  if (params.beforeSeq !== undefined) search.set('beforeSeq', String(params.beforeSeq));
  if (params.afterSeq !== undefined) search.set('afterSeq', String(params.afterSeq));
  if (params.limit !== undefined) search.set('limit', String(params.limit));
  if (params.rootId) search.set('rootId', params.rootId);
  const suffix = search.toString() ? `?${search.toString()}` : '';
  return apiGet<ChatMessagesResponse>(`/chat/channels/${channelId}/messages${suffix}`, token, orgId);
}

export async function sendChatMessage(
  token: string,
  orgId: string,
  channelId: string,
  payload: {
    body: string;
    clientMessageId?: string;
    threadRootId?: string;
    alsoSendToChannel?: boolean;
    mentionUserIds?: string[];
    mentionsChannel?: boolean;
    attachmentIds?: string[];
    linkedRecords?: Array<{ recordKind: string; recordId: string }>;
  },
) {
  return apiPost<ChatMessageView>(`/chat/channels/${channelId}/messages`, token, orgId, payload);
}

export async function editChatMessage(
  token: string,
  orgId: string,
  messageId: string,
  payload: { body: string; mentionUserIds?: string[]; mentionsChannel?: boolean },
) {
  return apiPatch<ChatMessageView>(`/chat/messages/${messageId}`, token, orgId, payload);
}

export async function deleteChatMessage(token: string, orgId: string, messageId: string) {
  return apiDelete<ChatMessageView>(`/chat/messages/${messageId}`, token, orgId);
}

export async function markChatRead(token: string, orgId: string, channelId: string, seq: number) {
  return apiPost<{ lastReadSeq: number; unreadCount: number }>(
    `/chat/channels/${channelId}/read`,
    token,
    orgId,
    { seq },
  );
}

export async function toggleChatReaction(
  token: string,
  orgId: string,
  messageId: string,
  emoji: string,
) {
  return apiPost<{ messageId: string; emoji: string; active: boolean }>(
    `/chat/messages/${messageId}/reactions`,
    token,
    orgId,
    { emoji },
  );
}

export async function toggleChatSave(token: string, orgId: string, messageId: string) {
  return apiPost<{ messageId: string; saved: boolean }>(
    `/chat/messages/${messageId}/save`,
    token,
    orgId,
    {},
  );
}

export async function toggleChatPin(token: string, orgId: string, messageId: string) {
  return apiPost<{ messageId: string; pinned: boolean }>(
    `/chat/messages/${messageId}/pin`,
    token,
    orgId,
    {},
  );
}

export async function updateChatMemberSettings(
  token: string,
  orgId: string,
  channelId: string,
  payload: {
    notificationLevel?: ChatNotificationLevel;
    mutedUntil?: string | null;
    pinned?: boolean;
    closed?: boolean;
  },
) {
  return apiPatch<ChatChannelDetails>(
    `/chat/channels/${channelId}/members/me`,
    token,
    orgId,
    payload,
  );
}

export async function updateChatChannel(
  token: string,
  orgId: string,
  channelId: string,
  payload: { name?: string; topic?: string; visibility?: ChatVisibility; allowChannelMention?: boolean },
) {
  return apiPatch<ChatChannelDetails>(`/chat/channels/${channelId}`, token, orgId, payload);
}

export async function archiveChatChannel(token: string, orgId: string, channelId: string) {
  return apiPost<{ channelId: string; archived: boolean }>(
    `/chat/channels/${channelId}/archive`,
    token,
    orgId,
    {},
  );
}

export async function addChatMembers(
  token: string,
  orgId: string,
  channelId: string,
  userIds: string[],
) {
  return apiPost<ChatChannelDetails>(
    `/chat/channels/${channelId}/members`,
    token,
    orgId,
    { userIds },
  );
}

export async function sendChatTyping(token: string, orgId: string, channelId: string) {
  return apiPost<{ ok: boolean }>(`/chat/channels/${channelId}/typing`, token, orgId, {});
}

export async function updateChatPresence(
  token: string,
  orgId: string,
  payload: { visible: boolean; activeChatId?: string },
) {
  return apiPost<{ ok: boolean; visible: boolean; lastSeenAt: string }>(
    '/chat/presence',
    token,
    orgId,
    payload,
  );
}

export async function getChatEvents(token: string, orgId: string, sinceId: number) {
  return apiGet<ChatEventsResponse>(
    `/chat/events?sinceId=${Math.max(0, Math.floor(sinceId))}`,
    token,
    orgId,
  );
}

export interface ChatSearchResult {
  id: string;
  channelId: string;
  channelName: string | null;
  channelType: ChatChannelType;
  seq: number;
  body: string;
  authorId: string | null;
  authorName: string | null;
  createdAt: string;
}

export async function searchChatMessages(token: string, orgId: string, q: string) {
  return apiGet<{ query: string; results: ChatSearchResult[] }>(
    `/chat/search?q=${encodeURIComponent(q)}`,
    token,
    orgId,
  );
}

export async function createChatNoteFromMessage(
  token: string,
  orgId: string,
  messageId: string,
) {
  return apiPost<{ noteId: string; title: string }>(
    `/chat/messages/${messageId}/to-note`,
    token,
    orgId,
    {},
  );
}

export interface ChatActivityItem {
  messageId: string;
  channelId: string;
  channelName: string | null;
  channelType: ChatChannelType;
  seq: number;
  body: string;
  authorId: string | null;
  authorName: string | null;
  createdAt: string;
  emoji?: string;
  reactedByUserId?: string;
  reactedByName?: string | null;
}

export interface ChatActivityResponse {
  mentions: ChatActivityItem[];
  reactions: ChatActivityItem[];
}

export async function getChatActivity(token: string, orgId: string) {
  return apiGet<ChatActivityResponse>('/chat/activity', token, orgId);
}

export interface ChatSection {
  id: string;
  name: string;
  position: number;
  channelIds: string[];
}

export interface ChatPreferences {
  quietStart: number | null;
  quietEnd: number | null;
  previewsOff: boolean;
}

export async function getChatPreferences(token: string, orgId: string) {
  return apiGet<ChatPreferences>('/chat/preferences', token, orgId);
}

export async function updateChatPreferences(
  token: string,
  orgId: string,
  payload: { quietStart?: number | null; quietEnd?: number | null; previewsOff?: boolean },
) {
  return apiPatch<ChatPreferences>('/chat/preferences', token, orgId, payload);
}

export async function getChatRetention(token: string, orgId: string) {
  return apiGet<{ retentionDays: number | null }>('/chat/retention', token, orgId);
}

export async function updateChatRetention(
  token: string,
  orgId: string,
  retentionDays: number | null,
) {
  return apiPatch<{ retentionDays: number | null }>(
    '/chat/retention',
    token,
    orgId,
    { retentionDays },
  );
}

export async function getChatSections(token: string, orgId: string) {
  return apiGet<{ sections: ChatSection[] }>('/chat/sections', token, orgId);
}

export async function createChatSection(token: string, orgId: string, name: string) {
  return apiPost<ChatSection>('/chat/sections', token, orgId, { name });
}

export async function addChatSectionChannel(
  token: string,
  orgId: string,
  sectionId: string,
  channelId: string,
) {
  return apiPost<{ sections: ChatSection[] }>(
    `/chat/sections/${sectionId}/channels`,
    token,
    orgId,
    { channelId },
  );
}

export async function removeChatSectionChannel(
  token: string,
  orgId: string,
  sectionId: string,
  channelId: string,
) {
  return apiDelete<{ sections: ChatSection[] }>(
    `/chat/sections/${sectionId}/channels/${channelId}`,
    token,
    orgId,
  );
}

export function getChatStreamUrl(sinceId: number) {
  return `${API_BASE_URL}/chat/stream?sinceId=${Math.max(0, Math.floor(sinceId))}`;
}

export interface ChatAttachmentUpload {
  id: string;
  fileName: string;
  mimeType: string;
  size: number;
}

export function getChatAttachmentUrl(attachmentId: string) {
  return `${API_BASE_URL}/chat/attachments/${attachmentId}/content`;
}

/**
 * Uploads an image (already downscaled by `prepareChatImage`) to a chat. The
 * attachment is unlinked until a message is sent with its id; the content URL
 * always requires the Clerk token + organisation header.
 */
export async function uploadChatAttachment(
  token: string,
  orgId: string,
  channelId: string,
  file: Blob,
  fileName: string,
): Promise<ChatAttachmentUpload> {
  const form = new FormData();
  form.append('file', file, fileName);
  const response = await fetch(`${API_BASE_URL}/chat/channels/${channelId}/attachments`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'x-organization-id': orgId,
    },
    body: form,
  });
  if (!response.ok) {
    let message = 'Could not upload the image';
    try {
      const body = (await response.json()) as { message?: string | string[] };
      if (typeof body.message === 'string') message = body.message;
      else if (Array.isArray(body.message) && body.message.length > 0) message = body.message[0];
    } catch {
      // Keep the generic message.
    }
    throw new Error(message);
  }
  return (await response.json()) as ChatAttachmentUpload;
}

export function chatDisplayName(chat: {
  type: ChatChannelType;
  name: string | null;
  dmMembers?: ChatDmMember[];
}, currentUserId?: string): string {
  if (chat.type === 'CHANNEL') return chat.name ?? 'channel';
  const names = (chat.dmMembers ?? [])
    .filter((member) => member.userId !== currentUserId)
    .map((member) => member.name ?? 'Teammate');
  if (chat.type === 'DM') return names[0] ?? 'Direct message';
  if (names.length === 0) return 'Group message';
  return names.slice(0, 3).join(', ') + (names.length > 3 ? ` +${names.length - 3}` : '');
}

export function chatInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  return (parts[0][0] + (parts[1]?.[0] ?? '')).toUpperCase();
}

export function chatAvatarColour(seed: string): string {
  const colours = [
    'bg-emerald-500',
    'bg-sky-500',
    'bg-violet-500',
    'bg-amber-500',
    'bg-rose-500',
    'bg-teal-500',
    'bg-indigo-500',
  ];
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  return colours[Math.abs(hash) % colours.length];
}
