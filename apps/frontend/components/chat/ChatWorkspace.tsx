'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useAuth } from '@clerk/nextjs';
import { useMyOrganization } from '@/hooks/useMyOrganization';
import { useChatAvailability } from '@/hooks/useChatShell';
import {
  archiveChatChannel,
  chatAvatarColour,
  chatDisplayName,
  chatInitials,
  createChatChannel,
  createChatDm,
  deleteChatMessage,
  editChatMessage,
  getChatChannel,
  getChatAttachmentUrl,
  getChatEvents,
  getChatMessages,
  getChats,
  getChatStreamUrl,
  joinChatChannel,
  listPublicChatChannels,
  markChatRead,
  createChatNoteFromMessage,
  getChatActivity,
  getChatSections,
  getChatPreferences,
  updateChatPreferences,
  getChatRetention,
  updateChatRetention,
  createChatSection,
  addChatSectionChannel,
  removeChatSectionChannel,
  searchChatMessages,
  sendChatMessage,
  sendChatTyping,
  toggleChatPin,
  toggleChatReaction,
  toggleChatSave,
  updateChatMemberSettings,
  updateChatPresence,
  uploadChatAttachment,
  type ChatChannelDetails,
  type ChatEventEnvelope,
  type ChatMessageView,
  type ChatSummary,
  type ChatNotificationLevel,
  type ChatSearchResult,
  type ChatActivityResponse,
  type ChatSection,
  type ChatPreferences,
} from '@/services/chat.service';
import { getStaffMembers, type StaffMember } from '@/services/organizations.service';
import { useDialogFocus } from '@/hooks/useDialogFocus';
import { prepareChatImage } from '@/lib/chat-image';
import { renderChatBody } from '@/lib/chat-format';
import {
  ArrowLeft,
  Bell,
  BellOff,
  Bookmark,
  BookmarkCheck,
  FileText,
  Hash,
  ImagePlus,
  Link2,
  Lock,
  MessagesSquare,
  MoreVertical,
  Pencil,
  Pin,
  Plus,
  Reply,
  Send,
  Trash2,
  UserPlus,
  X,
} from 'lucide-react';

const QUICK_REACTIONS = ['👍', '❤️', '😂', '✅'];
const PAGE = 30;
const RECORD_LABELS: Record<string, string> = {
  product: 'Product',
  invoice: 'Invoice',
  booking: 'Booking',
  note: 'Note',
  subscriber: 'Subscriber',
  guest: 'Guest',
  student: 'Student',
};
const RECORD_PATHS: Record<string, string> = {
  product: '/inventory',
  invoice: '/finance',
  booking: '/bookings',
  note: '/notes',
  subscriber: '/subscribers',
  guest: '/guests',
  student: '/students',
};
const CHANNEL_TEMPLATES: Record<string, string[]> = {
  GUEST_HOUSE: ['front-desk', 'housekeeping'],
  SCHOOL: ['staffroom'],
  RESTAURANT: ['kitchen', 'floor'],
  ISP: ['support', 'field-team'],
  CHEMIST: ['counter', 'stock'],
  DUKA: ['stock', 'shift'],
  MINI_MART: ['stock', 'shift'],
  WHOLESALER: ['orders', 'stock'],
};

interface OutboxItem {
  clientMessageId: string;
  channelId: string;
  threadRootId?: string;
  body: string;
  attachmentIds?: string[];
  createdAt: string;
  failed: boolean;
}

function makeClientId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
}

function formatTime(value: string | Date): string {
  const date = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function formatDay(value: string | Date): string {
  const date = typeof value === 'string' ? new Date(value) : value;
  const today = new Date();
  const sameDay = date.toDateString() === today.toDateString();
  if (sameDay) return 'Today';
  return date.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Something went wrong';
}

function toTimeInput(minutes: number | null): string {
  if (minutes == null) return '';
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

function fromTimeInput(value: string): number | null {
  if (!value) return null;
  const [hours, mins] = value.split(':').map(Number);
  if (!Number.isFinite(hours) || !Number.isFinite(mins)) return null;
  return hours * 60 + mins;
}

function typingText(typing: Record<string, { name: string; at: number }>, me: string | null): string {
  const now = Date.now();
  const names = Object.entries(typing)
    .filter(([id, value]) => id !== me && now - value.at < 6000)
    .map(([, value]) => value.name || 'Someone');
  if (names.length === 0) return '';
  return names.length === 1 ? `${names[0]} is typing…` : `${names.length} people are typing…`;
}

function ChatAttachmentImage({
  attachmentId,
  fileName,
  orgId,
}: {
  attachmentId: string;
  fileName: string;
  orgId: string;
}) {
  const { getToken } = useAuth();
  const [src, setSrc] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    let objectUrl: string | null = null;
    void (async () => {
      try {
        const token = await getToken();
        if (!token) return;
        const response = await fetch(getChatAttachmentUrl(attachmentId), {
          headers: {
            Authorization: `Bearer ${token}`,
            'x-organization-id': orgId,
          },
        });
        if (!response.ok) return;
        const blob = await response.blob();
        if (cancelled) return;
        objectUrl = URL.createObjectURL(blob);
        setSrc(objectUrl);
      } catch {
        // Fall back to the filename chip.
      }
    })();
    return () => {
      cancelled = true;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [attachmentId, orgId, getToken]);

  if (!src) {
    return (
      <span className="rounded-lg border border-[var(--color-border)] px-2 py-1 text-xs">
        {fileName}
      </span>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={src}
      alt={fileName}
      className="max-h-56 max-w-full rounded-xl border border-[var(--color-border)]"
    />
  );
}

export default function ChatWorkspace() {
  const availability = useChatAvailability();
  const { getToken } = useAuth();
  const { membership } = useMyOrganization();
  const orgId = membership?.organization.id ?? null;
  const me = availability?.userId ?? null;

  const [chats, setChats] = useState<ChatSummary[]>([]);
  const [chatsLoading, setChatsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'ALL' | 'UNREAD' | 'DMS' | 'CHANNELS'>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<ChatSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [activityOpen, setActivityOpen] = useState(false);
  const [activity, setActivity] = useState<ChatActivityResponse>({
    mentions: [],
    reactions: [],
  });
  const [sections, setSections] = useState<ChatSection[]>([]);
  const [sectionFilter, setSectionFilter] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<ChatPreferences>({
    quietStart: null,
    quietEnd: null,
    previewsOff: false,
  });
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [prefsStart, setPrefsStart] = useState('');
  const [prefsEnd, setPrefsEnd] = useState('');
  const [prefsOff, setPrefsOff] = useState(false);
  const [prefsError, setPrefsError] = useState<string | null>(null);
  const [retentionDays, setRetentionDays] = useState<number | null>(null);

  const [activeId, setActiveId] = useState<string | null>(null);
  const [channel, setChannel] = useState<ChatChannelDetails | null>(null);
  const [messages, setMessages] = useState<ChatMessageView[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [mentionIds, setMentionIds] = useState<string[]>([]);
  const [mentionPicker, setMentionPicker] = useState(false);
  const [pendingRead, setPendingRead] = useState(0);

  const [threadRoot, setThreadRoot] = useState<ChatMessageView | null>(null);
  const [threadReplies, setThreadReplies] = useState<ChatMessageView[]>([]);
  const [threadDraft, setThreadDraft] = useState('');
  const [threadAlso, setThreadAlso] = useState(false);
  const [threadLoading, setThreadLoading] = useState(false);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [typing, setTyping] = useState<Record<string, { name: string; at: number }>>({});
  const [connection, setConnection] = useState<'connecting' | 'live' | 'polling' | 'offline'>('connecting');

  const [outbox, setOutbox] = useState<OutboxItem[]>([]);
  const [pendingAttachments, setPendingAttachments] = useState<
    Array<{ id: string; fileName: string; mimeType: string; size: number }>
  >([]);
  const [pendingLinks, setPendingLinks] = useState<
    Array<{ recordKind: string; recordId: string }>
  >([]);
  const [uploading, setUploading] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [newMode, setNewMode] = useState<'channel' | 'dm'>('channel');
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [newName, setNewName] = useState('');
  const [newTopic, setNewTopic] = useState('');
  const [newPrivate, setNewPrivate] = useState(false);
  const [newMembers, setNewMembers] = useState<string[]>([]);
  const [newError, setNewError] = useState<string | null>(null);
  const [discover, setDiscover] = useState<Array<{ id: string; name: string | null; topic: string | null; memberCount: number }>>([]);
  const [discoverQuery, setDiscoverQuery] = useState('');

  const activeIdRef = useRef<string | null>(null);
  const cursorRef = useRef(0);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const lastTypingRef = useRef(0);
  const outboxRef = useRef<OutboxItem[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    activeIdRef.current = activeId;
  }, [activeId]);
  useEffect(() => {
    outboxRef.current = outbox;
  }, [outbox]);

  const storageKey = orgId && me ? `hf-chat-outbox:${orgId}:${me}` : null;

  useEffect(() => {
    if (!storageKey) return;
    try {
      const raw = localStorage.getItem(storageKey);
      if (raw) setOutbox(JSON.parse(raw) as OutboxItem[]);
    } catch {
      // Corrupt cache is discardable.
    }
  }, [storageKey]);

  useEffect(() => {
    if (!storageKey) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify(outbox));
    } catch {
      // Storage full / unavailable — outbox still lives in memory this session.
    }
  }, [outbox, storageKey]);

  const tokenOrThrow = useCallback(async () => {
    const token = await getToken();
    if (!token || !orgId) throw new Error('Not authenticated');
    return token;
  }, [getToken, orgId]);

  const refreshChats = useCallback(async () => {
    if (!orgId || !availability?.enabled) return;
    try {
      const token = await tokenOrThrow();
      const data = await getChats(token, orgId);
      setChats(data.chats);
      cursorRef.current = Math.max(cursorRef.current, data.lastEventId);
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setChatsLoading(false);
    }
  }, [orgId, availability?.enabled, tokenOrThrow]);

  const searchMode = searchQuery.trim().length >= 2;
  const hideList = searchMode || activityOpen;

  useEffect(() => {
    const query = searchQuery.trim();
    if (query.length < 2 || !orgId || !availability?.enabled) {
      setSearchResults([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(async () => {
      try {
        const token = await getToken();
        if (!token) return;
        const data = await searchChatMessages(token, orgId, query);
        if (!cancelled) setSearchResults(data.results);
      } catch {
        if (!cancelled) setSearchResults([]);
      } finally {
        if (!cancelled) setSearching(false);
      }
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchQuery, orgId, availability?.enabled, getToken]);

  useEffect(() => {
    if (availability?.enabled && availability.tierAllowed) {
      setChatsLoading(true);
      void refreshChats();
    }
  }, [availability?.enabled, availability?.tierAllowed, refreshChats]);

  useEffect(() => {
    if (!availability?.enabled || !orgId) return;
    let cancelled = false;
    void (async () => {
      try {
        const token = await getToken();
        if (!token) return;
        const data = await getChatSections(token, orgId);
        if (!cancelled) setSections(data.sections);
        const prefData = await getChatPreferences(token, orgId);
        if (!cancelled) setPrefs(prefData);
        const retention = await getChatRetention(token, orgId);
        if (!cancelled) setRetentionDays(retention.retentionDays);
      } catch {
        // Sections are optional; the chat list still works without them.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [availability?.enabled, orgId, getToken]);

  const loadThread = useCallback(
    async (rootId: string, channelId: string) => {
      setThreadLoading(true);
      try {
        const token = await tokenOrThrow();
        const page = await getChatMessages(token, orgId as string, channelId, {
          rootId,
          limit: 100,
        });
        setThreadReplies(page.messages);
      } catch (err) {
        setError(errorMessage(err));
      } finally {
        setThreadLoading(false);
      }
    },
    [orgId, tokenOrThrow],
  );

  const openChat = useCallback(
    async (id: string) => {
      activeIdRef.current = id;
      setActiveId(id);
      setThreadRoot(null);
      setThreadReplies([]);
      setDetailsOpen(false);
      setEditingId(null);
      setMentionIds([]);
      setPendingAttachments([]);
      setPendingLinks([]);
      setActivityOpen(false);
      setMentionPicker(false);
      setLoadingMessages(true);
      try {
        const token = await tokenOrThrow();
        const [details, page] = await Promise.all([
          getChatChannel(token, orgId as string, id),
          getChatMessages(token, orgId as string, id, { limit: PAGE }),
        ]);
        if (activeIdRef.current !== id) return;
        setChannel(details);
        setMessages(page.messages);
        setHasMore(page.hasMore);
        setPendingRead(0);
        const newest = page.messages[page.messages.length - 1];
        if (details.unreadCount > 0 || details.mentionCount > 0) {
          const seq = Math.max(details.nextSeq, newest?.seq ?? 0);
          void markChatRead(token, orgId as string, id, seq).then(() => {
            setChats((current) =>
              current.map((chat) =>
                chat.id === id ? { ...chat, unreadCount: 0, mentionCount: 0 } : chat,
              ),
            );
          });
        }
        setError(null);
      } catch (err) {
        setError(errorMessage(err));
      } finally {
        setLoadingMessages(false);
      }
    },
    [orgId, tokenOrThrow],
  );

  const reloadActive = useCallback(async () => {
    const id = activeIdRef.current;
    if (!id || !orgId) return;
    try {
      const token = await tokenOrThrow();
      const [details, page] = await Promise.all([
        getChatChannel(token, orgId, id),
        getChatMessages(token, orgId, id, { limit: PAGE }),
      ]);
      if (activeIdRef.current !== id) return;
      setChannel(details);
      setMessages(page.messages);
      setHasMore(page.hasMore);
      if (threadRoot) {
        const replies = await getChatMessages(token, orgId, id, {
          rootId: threadRoot.id,
          limit: 100,
        });
        setThreadReplies(replies.messages);
      }
      if (details.unreadCount > 0) {
        void markChatRead(token, orgId, id, details.nextSeq).then(() => {
          setChats((current) =>
            current.map((chat) =>
              chat.id === id ? { ...chat, unreadCount: 0, mentionCount: 0 } : chat,
            ),
          );
        });
      }
    } catch {
      // Keep the currently rendered messages; the next event/retry will refresh.
    }
  }, [orgId, tokenOrThrow, threadRoot]);

  const applyEvent = useCallback(
    (event: ChatEventEnvelope) => {
      if (event.type === 'typing') {
        const payload = event.payload as { channelId?: string; userId?: string; name?: string };
        if (payload.channelId === activeIdRef.current && payload.userId && payload.userId !== me) {
          setTyping((current) => ({
            ...current,
            [payload.userId as string]: { name: payload.name ?? '', at: Date.now() },
          }));
        }
        return;
      }
      if (event.type === 'presence') return;
      if (event.type === 'heartbeat' || event.type === 'ready') return;
      void refreshChats();
      if (event.channelId && event.channelId === activeIdRef.current) {
        void reloadActive();
      }
    },
    [me, refreshChats, reloadActive],
  );

  // — SSE stream with reconnect + 15 s polling fallback (Layer 2/3) ————————
  useEffect(() => {
    if (!orgId || !availability?.enabled || !me) return;
    let stopped = false;
    let controller: AbortController | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    let failures = 0;
    let cursor = cursorRef.current;

    const consume = (event: ChatEventEnvelope) => {
      if (typeof event.id === 'number' && event.id > cursor) cursor = event.id;
      cursorRef.current = Math.max(cursorRef.current, cursor);
      applyEvent(event);
    };

    const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

    const startPolling = () => {
      if (pollTimer) return;
      pollTimer = setInterval(async () => {
        try {
          const token = await getToken();
          if (!token || stopped) return;
          const data = await getChatEvents(token, orgId, cursor);
          data.events.forEach(consume);
          if (data.latestId > cursor) cursor = data.latestId;
          cursorRef.current = Math.max(cursorRef.current, cursor);
        } catch {
          // Next tick retries.
        }
      }, 15_000);
    };

    const run = async () => {
      while (!stopped) {
        try {
          const token = await getToken();
          if (!token) break;
          controller = new AbortController();
          const response = await fetch(getChatStreamUrl(cursor), {
            headers: {
              Authorization: `Bearer ${token}`,
              'x-organization-id': orgId,
            },
            signal: controller.signal,
          });
          if (!response.ok || !response.body) throw new Error('stream unavailable');
          setConnection('live');
          failures = 0;
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          for (;;) {
            const { value, done } = await reader.read();
            if (done || stopped) break;
            buffer += decoder.decode(value, { stream: true });
            const frames = buffer.split('\n\n');
            buffer = frames.pop() ?? '';
            for (const frame of frames) {
              let data = '';
              let eventName = '';
              for (const line of frame.split('\n')) {
                if (line.startsWith('data:')) data += line.slice(5).trim();
                else if (line.startsWith('event:')) eventName = line.slice(6).trim();
              }
              if (!data || eventName === 'heartbeat') continue;
              try {
                const parsed = JSON.parse(data) as ChatEventEnvelope;
                if (parsed && typeof parsed === 'object' && 'type' in parsed) consume(parsed);
              } catch {
                // Ignore malformed frames.
              }
            }
          }
          if (stopped) break;
          throw new Error('stream ended');
        } catch {
          if (stopped) break;
          failures += 1;
          if (failures >= 3) {
            setConnection('polling');
            startPolling();
            await sleep(30_000);
          } else {
            setConnection('connecting');
            await sleep(Math.min(8000, 500 * 2 ** failures));
          }
        }
      }
    };
    void run();

    return () => {
      stopped = true;
      controller?.abort();
      if (pollTimer) clearInterval(pollTimer);
    };
  }, [orgId, availability?.enabled, me, applyEvent, getToken]);

  // — Presence + visibility heartbeat ————————————————————————————————————————
  useEffect(() => {
    if (!orgId || !availability?.enabled || !me) return;
    let stopped = false;
    const ping = async (visible: boolean, chatId?: string) => {
      try {
        const token = await getToken();
        if (!token) return;
        await updateChatPresence(token, orgId, { visible, activeChatId: chatId });
      } catch {
        // Presence is best-effort.
      }
    };
    const isVisible = () => typeof document === 'undefined' || document.visibilityState === 'visible';
    void ping(isVisible(), activeIdRef.current ?? undefined);
    const interval = setInterval(() => {
      if (stopped) return;
      void ping(isVisible(), activeIdRef.current ?? undefined);
    }, 25_000);
    const onVisibility = () => void ping(isVisible(), activeIdRef.current ?? undefined);
    document.addEventListener('visibilitychange', onVisibility);
    const onFocus = () => void ping(true, activeIdRef.current ?? undefined);
    const onBlur = () => void ping(false, activeIdRef.current ?? undefined);
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    return () => {
      stopped = true;
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
      void ping(false);
    };
  }, [orgId, availability?.enabled, me, getToken, activeId]);

  // — Auto-refresh the typing indicator ——————————————————————————————————————
  useEffect(() => {
    const timer = setInterval(() => {
      setTyping((current) => {
        const now = Date.now();
        const next: Record<string, { name: string; at: number }> = {};
        for (const [id, value] of Object.entries(current)) {
          if (now - value.at < 6000) next[id] = value;
        }
        return next;
      });
    }, 2000);
    return () => clearInterval(timer);
  }, []);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [messages, activeId]);

  const newDialogRef = useDialogFocus(newOpen, () => setNewOpen(false));
  const prefsDialogRef = useDialogFocus(prefsOpen, () => setPrefsOpen(false));

  const filteredChats = useMemo(() => {
    const section = sectionFilter
      ? sections.find((entry) => entry.id === sectionFilter)
      : null;
    return chats.filter((chat) => {
      if (section && !section.channelIds.includes(chat.id)) return false;
      if (filter === 'UNREAD') return chat.unreadCount > 0 || chat.mentionCount > 0;
      if (filter === 'DMS') return chat.type !== 'CHANNEL';
      if (filter === 'CHANNELS') return chat.type === 'CHANNEL';
      return true;
    });
  }, [chats, filter, sectionFilter, sections]);

  const pinnedChats = filteredChats.filter((chat) => chat.pinnedAt);
  const otherChats = filteredChats.filter((chat) => !chat.pinnedAt);

  const send = async (bodyRaw: string, threadRootId?: string) => {
    const body = bodyRaw.trim();
    if (!body || !activeId || !orgId) return false;
    const clientMessageId = makeClientId();
    const token = await tokenOrThrow();
    const mentions = threadRootId ? [] : mentionIds;
    const attachmentIds = threadRootId ? [] : pendingAttachments.map((item) => item.id);
    const linkedRecords = threadRootId ? [] : pendingLinks;
    const optimisticAttachments = threadRootId
      ? []
      : pendingAttachments.map((item) => ({ ...item, width: null, height: null }));
    if (!threadRootId) {
      setDraft('');
      setMentionIds([]);
      setMentionPicker(false);
    } else {
      setThreadDraft('');
    }
    const optimistic: ChatMessageView = {
      id: `pending-${clientMessageId}`,
      channelId: activeId,
      seq: Number.MAX_SAFE_INTEGER,
      body,
      authorId: me,
      authorName: 'You',
      threadRootId: threadRootId ?? null,
      alsoSentToChannel: threadRootId ? threadAlso : false,
      mentionsChannel: false,
      mentionUserIds: mentions,
      reactions: [],
      attachments: optimisticAttachments,
      linkedRecords,
      savedByMe: false,
      pinned: false,
      editedAt: null,
      deletedAt: null,
      replyCount: 0,
      lastReplyAt: null,
      createdAt: new Date().toISOString(),
      clientMessageId,
    };
    if (!threadRootId) {
      setMessages((current) => [...current, optimistic]);
      setSending(true);
    }
    try {
      const saved = await sendChatMessage(token, orgId, activeId, {
        body,
        clientMessageId,
        ...(threadRootId ? { threadRootId, alsoSendToChannel: threadAlso } : {}),
        ...(mentions.length ? { mentionUserIds: mentions } : {}),
        ...(attachmentIds.length ? { attachmentIds } : {}),
        ...(linkedRecords.length ? { linkedRecords } : {}),
      });
      if (!threadRootId) {
        setMessages((current) => current.map((msg) => (msg.id === optimistic.id ? saved : msg)));
        setPendingAttachments([]);
        setPendingLinks([]);
      } else {
        setThreadReplies((current) => [...current, saved]);
        setThreadRoot((root) => (root ? { ...root, replyCount: root.replyCount + 1 } : root));
        setMessages((current) =>
          current.map((msg) =>
            msg.id === threadRootId
              ? { ...msg, replyCount: msg.replyCount + 1, lastReplyAt: saved.createdAt }
              : msg,
          ),
        );
      }
      return true;
    } catch {
      if (!threadRootId) {
        setMessages((current) => current.filter((msg) => msg.id !== optimistic.id));
      }
      setOutbox((current) => [
        ...current.filter((item) => item.clientMessageId !== clientMessageId),
        {
          clientMessageId,
          channelId: activeId,
          threadRootId: threadRootId ?? undefined,
          body,
          attachmentIds: attachmentIds.length ? attachmentIds : undefined,
          createdAt: new Date().toISOString(),
          failed: true,
        },
      ]);
      return false;
    } finally {
      setSending(false);
    }
  };

  const retryOutboxItem = async (item: OutboxItem) => {
    if (!orgId) return;
    try {
      const token = await tokenOrThrow();
      const saved = await sendChatMessage(token, orgId, item.channelId, {
        body: item.body,
        clientMessageId: item.clientMessageId,
        ...(item.threadRootId ? { threadRootId: item.threadRootId } : {}),
        ...(item.attachmentIds?.length ? { attachmentIds: item.attachmentIds } : {}),
      });
      setOutbox((current) => current.filter((entry) => entry.clientMessageId !== item.clientMessageId));
      if (item.channelId === activeIdRef.current) {
        if (item.threadRootId) void loadThread(item.threadRootId, item.channelId);
        else setMessages((current) => [...current, saved]);
      }
    } catch {
      // Keep it failed; the user can retry again.
    }
  };

  useEffect(() => {
    const onOnline = () => {
      const pending = outboxRef.current.filter((item) => item.failed);
      void (async () => {
        for (const item of pending) await retryOutboxItem(item);
      })();
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loadOlder = async () => {
    if (!activeId || !hasMore || messages.length === 0) return;
    try {
      const token = await tokenOrThrow();
      const page = await getChatMessages(token, orgId as string, activeId, {
        beforeSeq: messages[0].seq,
        limit: PAGE,
      });
      setMessages((current) => [...page.messages, ...current]);
      setHasMore(page.hasMore);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const openThread = (root: ChatMessageView) => {
    setThreadRoot(root);
    setDetailsOpen(false);
    setThreadReplies([]);
    setThreadDraft('');
    void loadThread(root.id, root.channelId);
  };

  const react = async (messageId: string, emoji: string) => {
    try {
      const token = await tokenOrThrow();
      await toggleChatReaction(token, orgId as string, messageId, emoji);
      await reloadActive();
      if (threadRoot) await loadThread(threadRoot.id, threadRoot.channelId);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const toggleSaveMessage = async (messageId: string) => {
    try {
      const token = await tokenOrThrow();
      await toggleChatSave(token, orgId as string, messageId);
      await reloadActive();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const togglePinMessage = async (messageId: string) => {
    try {
      const token = await tokenOrThrow();
      await toggleChatPin(token, orgId as string, messageId);
      await reloadActive();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const saveAsNote = async (messageId: string) => {
    try {
      const token = await tokenOrThrow();
      const note = await createChatNoteFromMessage(token, orgId as string, messageId);
      setNotice(`Saved to Notes: ${note.title}`);
      setTimeout(() => setNotice(null), 4000);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const addLinkRecord = () => {
    const kind = window.prompt(
      'Link a record — kind (product, invoice, booking, note):',
      'product',
    );
    if (!kind) return;
    const cleanKind = kind.trim().toLowerCase();
    if (!RECORD_LABELS[cleanKind]) {
      setError('Unknown record kind');
      return;
    }
    const recordId = window.prompt('Record ID');
    if (!recordId?.trim()) return;
    setPendingLinks((current) => [
      ...current.filter(
        (link) =>
          !(link.recordKind === cleanKind && link.recordId === recordId.trim()),
      ),
      { recordKind: cleanKind, recordId: recordId.trim() },
    ]);
  };

  const openActivity = async () => {
    setActivityOpen((open) => !open);
    setSearchQuery('');
    try {
      const token = await tokenOrThrow();
      const data = await getChatActivity(token, orgId as string);
      setActivity(data);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const startEdit = (message: ChatMessageView) => {
    setEditingId(message.id);
    setEditDraft(message.body ?? '');
  };

  const saveEdit = async (messageId: string) => {
    if (!editDraft.trim()) return;
    setBusyId(messageId);
    try {
      const token = await tokenOrThrow();
      await editChatMessage(token, orgId as string, messageId, { body: editDraft.trim() });
      setEditingId(null);
      setEditDraft('');
      await reloadActive();
      if (threadRoot) await loadThread(threadRoot.id, threadRoot.channelId);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const removeMessage = async (messageId: string) => {
    if (!window.confirm('Delete this message? Everyone will see a deleted message placeholder.')) return;
    setBusyId(messageId);
    try {
      const token = await tokenOrThrow();
      await deleteChatMessage(token, orgId as string, messageId);
      await reloadActive();
      if (threadRoot) await loadThread(threadRoot.id, threadRoot.channelId);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusyId(null);
    }
  };

  const updateSetting = async (payload: {
    notificationLevel?: ChatNotificationLevel;
    mutedUntil?: string | null;
    pinned?: boolean;
    closed?: boolean;
  }) => {
    if (!activeId) return;
    try {
      const token = await tokenOrThrow();
      const details = await updateChatMemberSettings(token, orgId as string, activeId, payload);
      setChannel(details);
      await refreshChats();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const archiveCurrent = async () => {
    if (!activeId || !channel) return;
    if (!window.confirm(`Archive #${channel.name ?? 'channel'}? Members will no longer see it in the chat list.`)) return;
    try {
      const token = await tokenOrThrow();
      await archiveChatChannel(token, orgId as string, activeId);
      setActiveId(null);
      activeIdRef.current = null;
      setChannel(null);
      setMessages([]);
      await refreshChats();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const openNewChat = async (mode: 'channel' | 'dm') => {
    setNewOpen(true);
    setNewMode(mode);
    setNewError(null);
    setNewName('');
    setNewTopic('');
    setNewPrivate(false);
    setNewMembers([]);
    try {
      const token = await tokenOrThrow();
      const [members, publicChannels] = await Promise.all([
        getStaffMembers(token, orgId as string).catch(() => [] as StaffMember[]),
        listPublicChatChannels(token, orgId as string).catch(() => ({ channels: [] })),
      ]);
      setStaff(members.filter((member) => member.userId !== me));
      setDiscover(publicChannels.channels);
    } catch {
      // The modal still allows typing; pickers are just emptier.
    }
  };

  const submitNew = async () => {
    setNewError(null);
    try {
      const token = await tokenOrThrow();
      if (newMode === 'channel') {
        if (!newName.trim()) throw new Error('Give the channel a name');
        const created = await createChatChannel(token, orgId as string, {
          name: newName.trim(),
          topic: newTopic.trim() || undefined,
          visibility: newPrivate ? 'PRIVATE' : 'PUBLIC',
          memberIds: newMembers,
        });
        setNewOpen(false);
        await refreshChats();
        void openChat(created.id);
      } else {
        if (newMembers.length === 0) throw new Error('Choose at least one person');
        const created = await createChatDm(token, orgId as string, newMembers);
        setNewOpen(false);
        await refreshChats();
        void openChat(created.id);
      }
    } catch (err) {
      setNewError(errorMessage(err));
    }
  };

  const joinDiscovered = async (channelId: string) => {
    try {
      const token = await tokenOrThrow();
      await joinChatChannel(token, orgId as string, channelId);
      setDiscover((current) => current.filter((item) => item.id !== channelId));
      await refreshChats();
      void openChat(channelId);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const pickAttachments = async (files: FileList | null) => {
    if (!files || files.length === 0 || !activeId) return;
    if (pendingAttachments.length + files.length > 4) {
      setError('You can attach up to 4 images per message.');
      return;
    }
    setUploading(true);
    try {
      const token = await tokenOrThrow();
      for (const file of Array.from(files)) {
        const prepared = await prepareChatImage(file);
        const uploaded = await uploadChatAttachment(
          token,
          orgId as string,
          activeId,
          prepared.blob,
          prepared.fileName,
        );
        setPendingAttachments((current) => [...current, uploaded]);
      }
      setError(null);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setUploading(false);
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const newSectionFromPrompt = async () => {
    const name = window.prompt('Name this section (for example: Field team)');
    if (!name?.trim()) return;
    try {
      const token = await tokenOrThrow();
      const created = await createChatSection(token, orgId as string, name.trim());
      setSections((current) => [...current, created]);
      setSectionFilter(created.id);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const toggleSectionChannel = async (section: ChatSection, channelId: string) => {
    try {
      const token = await tokenOrThrow();
      const data = section.channelIds.includes(channelId)
        ? await removeChatSectionChannel(token, orgId as string, section.id, channelId)
        : await addChatSectionChannel(token, orgId as string, section.id, channelId);
      setSections(data.sections);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const openPreferences = () => {
    setPrefsStart(toTimeInput(prefs.quietStart));
    setPrefsEnd(toTimeInput(prefs.quietEnd));
    setPrefsOff(prefs.previewsOff);
    setPrefsError(null);
    setPrefsOpen(true);
  };

  const savePreferences = async () => {
    const quietStart = fromTimeInput(prefsStart);
    const quietEnd = fromTimeInput(prefsEnd);
    if ((quietStart == null) !== (quietEnd == null)) {
      setPrefsError('Set both quiet-hours times, or neither');
      return;
    }
    try {
      const token = await tokenOrThrow();
      const saved = await updateChatPreferences(token, orgId as string, {
        quietStart,
        quietEnd,
        previewsOff: prefsOff,
      });
      setPrefs(saved);
      setPrefsOpen(false);
      setPrefsError(null);
    } catch (err) {
      setPrefsError(errorMessage(err));
    }
  };

  const changeRetention = async (value: string) => {
    try {
      const token = await tokenOrThrow();
      const saved = await updateChatRetention(
        token,
        orgId as string,
        value === '' ? null : Number(value),
      );
      setRetentionDays(saved.retentionDays);
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const notifyTyping = () => {
    if (!activeId || Date.now() - lastTypingRef.current < 4000) return;
    lastTypingRef.current = Date.now();
    void tokenOrThrow()
      .then((token) => sendChatTyping(token, orgId as string, activeId))
      .catch(() => undefined);
  };

  if (!availability) {
    return <div className="p-8 text-center text-sm text-[var(--color-text-secondary)]">Loading chat…</div>;
  }
  if (!availability.enabled) {
    return (
      <div className="mx-auto max-w-md rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-6 text-center">
        <MessagesSquare className="mx-auto mb-3 h-8 w-8 text-[var(--color-text-muted)]" />
        <h1 className="text-lg font-bold">Team chat is switched off</h1>
        <p className="mt-1 text-sm text-[var(--color-text-secondary)]">
          This workspace has not enabled team chat yet. An owner can turn it on when it is ready.
        </p>
      </div>
    );
  }
  if (!availability.tierAllowed) {
    return (
      <div className="mx-auto max-w-md rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-6 text-center">
        <MessagesSquare className="mx-auto mb-3 h-8 w-8 text-[var(--color-text-muted)]" />
        <h1 className="text-lg font-bold">Team chat is a Team feature</h1>
        <p className="mt-1 text-sm text-[var(--color-text-secondary)]">
          Upgrade to Team or Growth to talk with your staff in channels, threads and direct messages —
          next to your stock, sales and bookings.
        </p>
        <Link
          href="/paywall?feature=chat"
          className="mt-4 inline-flex min-h-[44px] items-center rounded-xl bg-[var(--color-accent)] px-4 text-sm font-semibold text-white"
        >
          See plans
        </Link>
      </div>
    );
  }

  const activeChat = chats.find((chat) => chat.id === activeId) ?? null;
  const activeName = channel
    ? chatDisplayName({ ...channel, dmMembers: channel.members?.filter((m) => m.userId !== me).map((m) => ({ userId: m.userId, name: m.name })) }, me ?? undefined)
    : activeChat
      ? chatDisplayName(activeChat, me ?? undefined)
      : '';

  const renderMessage = (message: ChatMessageView, inThread = false) => {
    const mine = message.authorId === me;
    const deleted = Boolean(message.deletedAt);
    const author = message.authorName ?? (message.authorId ? 'Teammate' : 'HisaFlow');
    return (
      <div key={message.id} className={`group flex gap-2 ${mine ? 'flex-row-reverse' : ''}`}>
        <div
          className={`mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-[10px] font-bold text-white ${chatAvatarColour(message.authorId ?? 'system')}`}
          aria-hidden="true"
        >
          {chatInitials(author)}
        </div>
        <div className={`min-w-0 max-w-[85%] ${mine ? 'items-end text-right' : ''}`}>
          <div className="flex items-baseline gap-2 text-[11px] text-[var(--color-text-muted)]">
            <span className="font-semibold text-[var(--color-text-secondary)]">{mine ? 'You' : author}</span>
            <span>{formatTime(message.createdAt)}</span>
            {message.editedAt && !deleted && <span>· edited</span>}
            {message.pinned && <Pin size={11} aria-label="Pinned" />}
          </div>
          <div
            className={`mt-0.5 inline-block whitespace-pre-wrap break-words rounded-2xl px-3 py-2 text-sm ${
              deleted
                ? 'border border-dashed border-[var(--color-border)] italic text-[var(--color-text-muted)]'
                : mine
                  ? 'bg-[var(--color-accent)]/15 text-[var(--color-text-primary)]'
                  : 'bg-[var(--color-bg-surface)] text-[var(--color-text-primary)]'
            }`}
          >
            {deleted ? (
              'This message was deleted'
            ) : editingId === message.id ? (
              <span className="flex flex-col gap-1 text-left">
                <textarea
                  value={editDraft}
                  onChange={(event) => setEditDraft(event.target.value)}
                  className="min-h-[60px] w-64 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-base)] p-2 text-sm"
                />
                <span className="flex gap-2">
                  <button type="button" onClick={() => void saveEdit(message.id)} disabled={busyId === message.id} className="rounded-lg bg-[var(--color-accent)] px-2 py-1 text-xs text-white">
                    Save
                  </button>
                  <button type="button" onClick={() => setEditingId(null)} className="text-xs">
                    Cancel
                  </button>
                </span>
              </span>
            ) : (
              renderChatBody(message.body ?? '')
            )}
          </div>
          {!deleted && message.reactions.length > 0 && (
            <div className={`mt-1 flex flex-wrap gap-1 ${mine ? 'justify-end' : ''}`}>
              {message.reactions.map((reaction) => (
                <button
                  key={reaction.emoji}
                  type="button"
                  onClick={() => void react(message.id, reaction.emoji)}
                  aria-label={`${reaction.emoji} reaction, ${reaction.count}`}
                  className={`rounded-full border px-2 py-0.5 text-xs ${
                    reaction.reactedByMe
                      ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/10'
                      : 'border-[var(--color-border)]'
                  }`}
                >
                  {reaction.emoji} {reaction.count}
                </button>
              ))}
            </div>
          )}
          {!deleted && message.attachments.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1 text-xs">
              {message.attachments.map((attachment) => (
                <ChatAttachmentImage
                  key={attachment.id}
                  attachmentId={attachment.id}
                  fileName={attachment.fileName}
                  orgId={orgId as string}
                />
              ))}
            </div>
          )}
          {!deleted && message.linkedRecords.length > 0 && (
            <div className="mt-1 flex flex-wrap gap-1 text-xs">
              {message.linkedRecords.map((record) => (
                <Link
                  key={`${record.recordKind}:${record.recordId}`}
                  href={RECORD_PATHS[record.recordKind] ?? '/dashboard'}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-surface)] px-2 py-1 text-[11px] font-semibold text-[var(--color-text-secondary)] hover:border-[var(--color-accent)]"
                >
                  <Link2 size={11} aria-hidden="true" />
                  {RECORD_LABELS[record.recordKind] ?? 'Record'}
                </Link>
              ))}
            </div>
          )}
          {!deleted && !editingId && (
            <div className={`mt-1 flex flex-wrap items-center gap-1 text-[11px] text-[var(--color-text-muted)] ${mine ? 'justify-end' : ''}`}>
              {!inThread && (
                <button type="button" onClick={() => openThread(message)} className="inline-flex items-center gap-1 rounded-md px-1 py-0.5 hover:bg-[var(--color-bg-surface)]" aria-label="Reply in thread">
                  <Reply size={12} /> {message.replyCount > 0 ? message.replyCount : 'Reply'}
                </button>
              )}
              {QUICK_REACTIONS.slice(0, 3).map((emoji) => (
                <button key={emoji} type="button" onClick={() => void react(message.id, emoji)} className="rounded-md px-1 py-0.5 hover:bg-[var(--color-bg-surface)]" aria-label={`React ${emoji}`}>
                  {emoji}
                </button>
              ))}
              <button type="button" onClick={() => void toggleSaveMessage(message.id)} className="rounded-md px-1 py-0.5 hover:bg-[var(--color-bg-surface)]" aria-label={message.savedByMe ? 'Remove from saved' : 'Save message'}>
                {message.savedByMe ? <BookmarkCheck size={12} /> : <Bookmark size={12} />}
              </button>
              {!inThread && !message.threadRootId && (
                <button type="button" onClick={() => void togglePinMessage(message.id)} className="rounded-md px-1 py-0.5 hover:bg-[var(--color-bg-surface)]" aria-label={message.pinned ? 'Unpin message' : 'Pin message'}>
                  <Pin size={12} />
                </button>
              )}
              <button type="button" onClick={() => void saveAsNote(message.id)} className="rounded-md px-1 py-0.5 hover:bg-[var(--color-bg-surface)]" aria-label="Save as note">
                <FileText size={12} />
              </button>
              {mine && (
                <>
                  <button type="button" onClick={() => startEdit(message)} className="rounded-md px-1 py-0.5 hover:bg-[var(--color-bg-surface)]" aria-label="Edit message">
                    <Pencil size={12} />
                  </button>
                  <button type="button" onClick={() => void removeMessage(message.id)} className="rounded-md px-1 py-0.5 hover:bg-[var(--color-bg-surface)]" aria-label="Delete message">
                    <Trash2 size={12} />
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    );
  };

  return (
    <div className="relative flex h-[calc(100dvh-10rem)] min-h-[520px] gap-3 lg:h-[calc(100dvh-7rem)]">
      {/* Chat list */}
      <aside className={`${activeId ? 'hidden lg:flex' : 'flex'} w-full shrink-0 flex-col overflow-hidden rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] lg:w-80 xl:w-96`}>
        <div className="flex items-center justify-between gap-2 border-b border-[var(--color-border)] p-3">
          <div>
            <h1 className="text-lg font-bold">Chat</h1>
            <p className="text-[11px] text-[var(--color-text-muted)]">
              {connection === 'live' ? 'Live' : connection === 'polling' ? 'Polling for updates' : 'Connecting…'}
            </p>
          </div>
          <div className="flex gap-1">
            <button
              type="button"
              onClick={() => void openActivity()}
              aria-label="Activity feed"
              aria-pressed={activityOpen}
              className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--color-bg-base)]"
            >
              <Bell size={16} />
            </button>
            <button type="button" onClick={() => void openNewChat('channel')} aria-label="New channel" className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--color-bg-base)]">
              <Hash size={16} />
            </button>
            <button type="button" onClick={() => void openNewChat('dm')} aria-label="New direct message" className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--color-bg-base)]">
              <UserPlus size={16} />
            </button>
          </div>
        </div>
        <div className="flex gap-1.5 overflow-x-auto p-2">
          {(['ALL', 'UNREAD', 'DMS', 'CHANNELS'] as const).map((key) => (
            <button
              key={key}
              type="button"
              onClick={() => setFilter(key)}
              className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-semibold ${
                filter === key ? 'bg-[var(--color-accent)] text-white' : 'bg-[var(--color-bg-base)] text-[var(--color-text-secondary)]'
              }`}
            >
              {key === 'ALL' ? 'All' : key === 'UNREAD' ? 'Unread' : key === 'DMS' ? 'DMs' : 'Channels'}
            </button>
          ))}
        </div>
        <div className="flex gap-1 overflow-x-auto px-2 pb-1">
          {sections.map((section) => (
            <button
              key={section.id}
              type="button"
              aria-pressed={sectionFilter === section.id}
              onClick={() =>
                setSectionFilter(sectionFilter === section.id ? null : section.id)
              }
              className={`shrink-0 rounded-full border px-2 py-0.5 text-[11px] ${
                sectionFilter === section.id
                  ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/10 font-semibold'
                  : 'border-[var(--color-border)] text-[var(--color-text-secondary)]'
              }`}
            >
              {section.name} {section.channelIds.length}
            </button>
          ))}
          <button
            type="button"
            aria-label="New sidebar section"
            onClick={() => void newSectionFromPrompt()}
            className="shrink-0 rounded-full border border-dashed border-[var(--color-border)] px-2 py-0.5 text-[11px] text-[var(--color-text-muted)]"
          >
            + Section
          </button>
          <button
            type="button"
            onClick={openPreferences}
            className="shrink-0 rounded-full border border-dashed border-[var(--color-border)] px-2 py-0.5 text-[11px] text-[var(--color-text-muted)]"
          >
            Quiet hours
          </button>
        </div>
        <div className="px-2 pb-2">
          <input
            value={searchQuery}
            onChange={(event) => setSearchQuery(event.target.value)}
            placeholder="Search messages…"
            aria-label="Search messages"
            className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-base)] px-3 py-2 text-xs"
          />
        </div>
        {error && <div role="alert" className="mx-2 mb-2 rounded-lg bg-red-50 px-2 py-1 text-xs text-red-600">{error}</div>}
        {notice && (
          <div className="mx-2 mb-2 rounded-lg bg-emerald-50 px-2 py-1 text-xs text-emerald-700">
            {notice}
          </div>
        )}
        <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
          {activityOpen && (
            <div className="space-y-3 p-1">
              <div>
                <p className="px-1 pb-1 text-xs font-semibold text-[var(--color-text-secondary)]">
                  Recent mentions
                </p>
                {activity.mentions.length === 0 && (
                  <p className="px-1 text-xs text-[var(--color-text-muted)]">
                    No mentions yet.
                  </p>
                )}
                {activity.mentions.map((item) => (
                  <button
                    key={`mention-${item.messageId}`}
                    type="button"
                    onClick={() => {
                      setActivityOpen(false);
                      void openChat(item.channelId);
                    }}
                    className="block w-full rounded-lg p-2 text-left hover:bg-[var(--color-bg-base)]"
                  >
                    <span className="block text-[11px] font-semibold text-[var(--color-text-secondary)]">
                      {item.channelType === 'CHANNEL'
                        ? `#${item.channelName ?? 'channel'}`
                        : 'Direct message'}{' '}
                      · {item.authorName ?? 'Teammate'}
                    </span>
                    <span className="block truncate text-xs">{item.body}</span>
                  </button>
                ))}
              </div>
              <div>
                <p className="px-1 pb-1 text-xs font-semibold text-[var(--color-text-secondary)]">
                  Reactions on your messages
                </p>
                {activity.reactions.length === 0 && (
                  <p className="px-1 text-xs text-[var(--color-text-muted)]">
                    No reactions yet.
                  </p>
                )}
                {activity.reactions.map((item) => (
                  <button
                    key={`reaction-${item.messageId}-${item.reactedByUserId}-${item.emoji}`}
                    type="button"
                    onClick={() => {
                      setActivityOpen(false);
                      void openChat(item.channelId);
                    }}
                    className="block w-full rounded-lg p-2 text-left hover:bg-[var(--color-bg-base)]"
                  >
                    <span className="block text-[11px] font-semibold text-[var(--color-text-secondary)]">
                      {item.emoji} {item.reactedByName ?? 'Someone'} ·{' '}
                      {item.channelType === 'CHANNEL'
                        ? `#${item.channelName ?? 'channel'}`
                        : 'Direct message'}
                    </span>
                    <span className="block truncate text-xs">{item.body}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {searchMode && (
            <div className="space-y-1 p-1">
              {searching && (
                <p className="p-2 text-xs text-[var(--color-text-muted)]">Searching…</p>
              )}
              {!searching && searchResults.length === 0 && (
                <p className="p-2 text-xs text-[var(--color-text-muted)]">
                  No messages found in your chats.
                </p>
              )}
              {searchResults.map((result) => (
                <button
                  key={result.id}
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setSearchResults([]);
                    void openChat(result.channelId);
                  }}
                  className="block w-full rounded-lg p-2 text-left hover:bg-[var(--color-bg-base)]"
                >
                  <span className="block text-[11px] font-semibold text-[var(--color-text-secondary)]">
                    {result.channelType === 'CHANNEL'
                      ? `#${result.channelName ?? 'channel'}`
                      : 'Direct message'}{' '}
                    · {result.authorName ?? 'Teammate'}
                  </span>
                  <span className="block truncate text-xs text-[var(--color-text-primary)]">
                    {result.body}
                  </span>
                </button>
              ))}
            </div>
          )}
          <div className={hideList ? 'hidden' : ''}>
          {chatsLoading && <div className="p-4 text-sm text-[var(--color-text-muted)]">Loading chats…</div>}
          {!chatsLoading && filteredChats.length === 0 && (
            <p className="p-4 text-sm text-[var(--color-text-muted)]">No chats here yet.</p>
          )}
          {pinnedChats.length > 0 && (
            <p className="px-2 pb-1 pt-2 text-[10px] font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">Pinned</p>
          )}
          {[...pinnedChats, ...otherChats].map((chat) => {
            const title = chatDisplayName(chat, me ?? undefined);
            const last = chat.lastMessage;
            const preview = last ? (last.body ? `${last.authorId === me ? 'You: ' : `${last.authorName ?? 'Teammate'}: `}${last.body}` : 'Message deleted') : chat.topic ?? 'No messages yet';
            return (
              <button
                key={chat.id}
                type="button"
                onClick={() => void openChat(chat.id)}
                className={`mb-0.5 flex w-full items-center gap-2 rounded-xl p-2 text-left ${
                  activeId === chat.id ? 'bg-[var(--color-accent)]/10' : 'hover:bg-[var(--color-bg-base)]'
                }`}
              >
                <div className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-xs font-bold text-white ${chatAvatarColour(chat.id)}`}>
                  {chat.type === 'CHANNEL' ? <Hash size={16} /> : chatInitials(title)}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-1">
                    <span className={`truncate text-sm ${chat.unreadCount > 0 ? 'font-bold' : 'font-medium'}`}>{title}</span>
                    {chat.type === 'CHANNEL' && chat.visibility === 'PRIVATE' && <Lock size={10} aria-label="Private channel" />}
                    {chat.notificationLevel === 'DISABLED' && <BellOff size={10} aria-label="Notifications off" />}
                    {chat.pinnedAt && <Pin size={10} aria-label="Pinned chat" />}
                    {chat.mentionCount > 0 && (
                      <span className="ml-auto rounded-full bg-[var(--color-accent)] px-1.5 text-[10px] font-bold text-white">@{chat.mentionCount}</span>
                    )}
                    {chat.unreadCount > 0 && chat.mentionCount === 0 && (
                      <span className="ml-auto rounded-full bg-[var(--color-accent)] px-1.5 text-[10px] font-bold text-white">{chat.unreadCount > 99 ? '99+' : chat.unreadCount}</span>
                    )}
                  </div>
                  <p className="truncate text-[11px] text-[var(--color-text-muted)]">{preview}</p>
                </div>
                <span className="text-[10px] text-[var(--color-text-muted)]">{last ? formatTime(last.createdAt) : ''}</span>
              </button>
            );
          })}
          </div>
        </div>
      </aside>

      {/* Conversation */}
      <section className={`${activeId ? 'flex' : 'hidden lg:flex'} min-w-0 flex-1 flex-col overflow-hidden rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-surface)]`}>
        {!activeId ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-sm text-[var(--color-text-muted)]">
            <MessagesSquare size={30} />
            Pick a chat on the left or start a new one.
          </div>
        ) : (
          <>
            <header className="flex items-center gap-2 border-b border-[var(--color-border)] p-3">
              <button type="button" aria-label="Back to chats" onClick={() => setActiveId(null)} className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-[var(--color-bg-base)] lg:hidden">
                <ArrowLeft size={18} />
              </button>
              <div className="min-w-0 flex-1">
                <h2 className="truncate text-sm font-bold">
                  {channel?.type === 'CHANNEL' && <span className="text-[var(--color-text-muted)]">#</span>}
                  {activeName}
                  {channel?.type === 'CHANNEL' && channel.visibility === 'PRIVATE' && <Lock size={11} className="ml-1 inline" aria-label="Private channel" />}
                </h2>
                <p aria-live="polite" className="truncate text-[11px] text-[var(--color-text-muted)]">
                  {typingText(typing, me) || channel?.topic || (channel ? `${channel.members.length} member${channel.members.length === 1 ? '' : 's'}` : '')}
                </p>
              </div>
              <button type="button" aria-label="Chat details" onClick={() => { setDetailsOpen((open) => !open); setThreadRoot(null); }} className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-[var(--color-bg-base)]">
                <MoreVertical size={18} />
              </button>
            </header>

            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              {loadingMessages && <p className="text-center text-xs text-[var(--color-text-muted)]">Loading messages…</p>}
              {hasMore && (
                <div className="mb-2 text-center">
                  <button type="button" onClick={() => void loadOlder()} className="rounded-full border border-[var(--color-border)] px-3 py-1 text-xs">
                    Load older messages
                  </button>
                </div>
              )}
              {pendingRead > 0 && (
                <div className="mb-2 text-center">
                  <button type="button" onClick={() => { setPendingRead(0); void reloadActive(); }} className="rounded-full bg-[var(--color-accent)] px-3 py-1 text-xs text-white">
                    {pendingRead} new messages — jump to newest
                  </button>
                </div>
              )}
              <div className="flex flex-col gap-3" role="log" aria-live="polite" aria-relevant="additions">
                {messages.map((message, index) => {
                  const previous = messages[index - 1];
                  const newDay = !previous || formatDay(previous.createdAt) !== formatDay(message.createdAt);
                  return (
                    <div key={message.id}>
                      {newDay && (
                        <div className="my-2 text-center text-[10px] font-semibold uppercase tracking-wide text-[var(--color-text-muted)]">
                          {formatDay(message.createdAt)}
                        </div>
                      )}
                      {renderMessage(message)}
                    </div>
                  );
                })}
                <div ref={bottomRef} />
              </div>
            </div>

            {outbox.filter((item) => item.channelId === activeId).map((item) => (
              <div key={item.clientMessageId} className="mx-3 mb-1 flex items-center justify-between gap-2 rounded-lg bg-amber-50 px-2 py-1 text-xs text-amber-800">
                <span className="truncate">Not sent: {item.body}</span>
                <button type="button" onClick={() => void retryOutboxItem(item)} className="shrink-0 rounded-lg bg-amber-600 px-2 py-1 font-semibold text-white">
                  Retry
                </button>
              </div>
            ))}

            <div className="border-t border-[var(--color-border)] p-2">
              {mentionPicker && channel && (
                <div className="mb-1 flex max-h-32 flex-wrap gap-1 overflow-y-auto rounded-lg border border-[var(--color-border)] p-1">
                  {channel.members.filter((member) => member.userId !== me).map((member) => (
                    <button
                      key={member.userId}
                      type="button"
                      onClick={() => {
                        setMentionIds((current) => (current.includes(member.userId) ? current.filter((id) => id !== member.userId) : [...current, member.userId]));
                        setDraft((current) => `${current}${current.endsWith(' ') || current === '' ? '' : ' '}@${member.name ?? 'teammate'} `);
                        setMentionPicker(false);
                      }}
                      className="rounded-full border border-[var(--color-border)] px-2 py-0.5 text-xs"
                    >
                      {member.name ?? 'Teammate'}
                    </button>
                  ))}
                </div>
              )}
              {mentionIds.length > 0 && (
                <p className="mb-1 text-[11px] text-[var(--color-text-muted)]">
                  Mentioning {mentionIds.length} {mentionIds.length === 1 ? 'person' : 'people'} ·{' '}
                  <button type="button" className="underline" onClick={() => setMentionIds([])}>clear</button>
                </p>
              )}
              {pendingAttachments.length > 0 && (
                <div className="mb-1 flex flex-wrap gap-1">
                  {pendingAttachments.map((attachment) => (
                    <span
                      key={attachment.id}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--color-border)] px-2 py-1 text-xs"
                    >
                      {attachment.fileName}
                      <button
                        type="button"
                        aria-label={`Remove ${attachment.fileName}`}
                        onClick={() =>
                          setPendingAttachments((current) =>
                            current.filter((item) => item.id !== attachment.id),
                          )
                        }
                      >
                        <X size={12} />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              {uploading && (
                <p className="mb-1 text-[11px] text-[var(--color-text-muted)]">Uploading image…</p>
              )}
              {pendingLinks.length > 0 && (
                <div className="mb-1 flex flex-wrap gap-1">
                  {pendingLinks.map((link) => (
                    <span
                      key={`${link.recordKind}:${link.recordId}`}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--color-border)] px-2 py-1 text-xs"
                    >
                      {RECORD_LABELS[link.recordKind] ?? 'Record'}
                      <button
                        type="button"
                        aria-label={`Remove linked ${link.recordKind}`}
                        onClick={() =>
                          setPendingLinks((current) =>
                            current.filter(
                              (item) =>
                                !(
                                  item.recordKind === link.recordKind &&
                                  item.recordId === link.recordId
                                ),
                            ),
                          )
                        }
                      >
                        <X size={12} />
                      </button>
                    </span>
                  ))}
                </div>
              )}
              <div className="flex items-end gap-1">
                <button type="button" aria-label="Mention someone" onClick={() => setMentionPicker((open) => !open)} className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--color-bg-base)] text-sm font-bold">
                  @
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  multiple
                  className="hidden"
                  aria-label="Attach photo"
                  onChange={(event) => void pickAttachments(event.target.files)}
                />
                <button
                  type="button"
                  aria-label="Attach photo"
                  disabled={uploading || pendingAttachments.length >= 4}
                  onClick={() => fileInputRef.current?.click()}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--color-bg-base)] disabled:opacity-40"
                >
                  <ImagePlus size={16} />
                </button>
                <button
                  type="button"
                  aria-label="Link a record"
                  onClick={addLinkRecord}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--color-bg-base)]"
                >
                  <Link2 size={16} />
                </button>
                <textarea
                  value={draft}
                  onChange={(event) => { setDraft(event.target.value); notifyTyping(); }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter' && !event.shiftKey) {
                      event.preventDefault();
                      void send(draft);
                    }
                  }}
                  rows={1}
                  placeholder="Write a message…"
                  aria-label="Message"
                  className="max-h-32 min-h-[44px] flex-1 resize-y rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-base)] px-3 py-2 text-sm"
                />
                <button
                  type="button"
                  aria-label="Send message"
                  disabled={!draft.trim() || sending}
                  onClick={() => void send(draft)}
                  className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[var(--color-accent)] text-white disabled:opacity-40"
                >
                  <Send size={16} />
                </button>
              </div>
            </div>
          </>
        )}
      </section>

      {/* Thread / details side panel */}
      {(threadRoot || detailsOpen) && (
        <aside className="fixed inset-0 z-40 flex flex-col overflow-hidden border-[var(--color-border)] bg-[var(--color-bg-surface)] lg:static lg:z-auto lg:w-80 lg:shrink-0 lg:rounded-2xl lg:border">
          {threadRoot ? (
            <>
              <header className="flex items-center gap-2 border-b border-[var(--color-border)] p-3">
                <h2 className="flex-1 text-sm font-bold">Thread</h2>
                <button type="button" aria-label="Close thread" onClick={() => setThreadRoot(null)} className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-[var(--color-bg-base)]">
                  <X size={16} />
                </button>
              </header>
              <div className="min-h-0 flex-1 overflow-y-auto p-3">
                {renderMessage(threadRoot, true)}
                <div className="my-2 border-t border-[var(--color-border)]" />
                {threadLoading && <p className="text-xs text-[var(--color-text-muted)]">Loading replies…</p>}
                <div className="flex flex-col gap-3">
                  {threadReplies.map((reply) => renderMessage(reply, true))}
                </div>
              </div>
              <div className="border-t border-[var(--color-border)] p-2">
                <label className="mb-1 flex items-center gap-1 text-[11px] text-[var(--color-text-muted)]">
                  <input type="checkbox" checked={threadAlso} onChange={(event) => setThreadAlso(event.target.checked)} />
                  Also send to channel
                </label>
                <div className="flex items-end gap-1">
                  <textarea
                    value={threadDraft}
                    onChange={(event) => setThreadDraft(event.target.value)}
                    rows={1}
                    placeholder="Reply in thread…"
                    aria-label="Thread reply"
                    className="max-h-28 min-h-[44px] flex-1 resize-y rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-base)] px-3 py-2 text-sm"
                  />
                  <button
                    type="button"
                    aria-label="Send reply"
                    disabled={!threadDraft.trim()}
                    onClick={() => { void send(threadDraft, threadRoot.id); }}
                    className="flex h-11 w-11 items-center justify-center rounded-full bg-[var(--color-accent)] text-white disabled:opacity-40"
                  >
                    <Send size={16} />
                  </button>
                </div>
              </div>
            </>
          ) : (
            channel && (
              <>
                <header className="flex items-center gap-2 border-b border-[var(--color-border)] p-3">
                  <h2 className="flex-1 text-sm font-bold">Chat details</h2>
                  <button type="button" aria-label="Close details" onClick={() => setDetailsOpen(false)} className="flex h-11 w-11 items-center justify-center rounded-full hover:bg-[var(--color-bg-base)]">
                    <X size={16} />
                  </button>
                </header>
                <div className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3 text-sm">
                  <div>
                    <p className="font-semibold">{activeName}</p>
                    <p className="text-xs text-[var(--color-text-muted)]">
                      {channel.type === 'CHANNEL' ? `${channel.visibility === 'PRIVATE' ? 'Private' : 'Public'} channel · ${channel.members.length} members` : 'Private conversation — only its members can read it.'}
                    </p>
                    {channel.topic && <p className="mt-1 text-xs">{channel.topic}</p>}
                  </div>
                  <label className="block text-xs font-semibold text-[var(--color-text-secondary)]">
                    Notifications
                    <select
                      value={channel.notificationLevel}
                      onChange={(event) => void updateSetting({ notificationLevel: event.target.value as ChatNotificationLevel })}
                      className="mt-1 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-base)] p-2 text-sm"
                    >
                      <option value="DEFAULT">Default — all messages</option>
                      <option value="FOCUSED">Focused — DMs, mentions, threads</option>
                      <option value="MENTIONS_ONLY">Mentions only</option>
                      <option value="DISABLED">Off</option>
                    </select>
                  </label>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={() => void updateSetting({ pinned: !channel.pinnedAt })} className="inline-flex items-center gap-1 rounded-lg border border-[var(--color-border)] px-2 py-1.5 text-xs">
                      <Pin size={12} /> {channel.pinnedAt ? 'Unpin chat' : 'Pin chat'}
                    </button>
                    <button type="button" onClick={() => void updateSetting({ mutedUntil: channel.mutedUntil ? null : new Date(Date.now() + 8 * 3600_000).toISOString() })} className="inline-flex items-center gap-1 rounded-lg border border-[var(--color-border)] px-2 py-1.5 text-xs">
                      {channel.mutedUntil ? <Bell size={12} /> : <BellOff size={12} />}
                      {channel.mutedUntil ? 'Unmute' : 'Mute 8h'}
                    </button>
                    {channel.type === 'DM' && (
                      <button type="button" onClick={() => void updateSetting({ closed: !channel.closedAt })} className="inline-flex items-center gap-1 rounded-lg border border-[var(--color-border)] px-2 py-1.5 text-xs">
                        {channel.closedAt ? 'Reopen DM' : 'Close DM'}
                      </button>
                    )}
                    {availability.canManageChat && channel.type === 'CHANNEL' && !channel.systemKey && (
                      <button type="button" onClick={() => void archiveCurrent()} className="inline-flex items-center gap-1 rounded-lg border border-red-200 px-2 py-1.5 text-xs text-red-600">
                        <Trash2 size={12} /> Archive channel
                      </button>
                    )}
                  </div>
                  <div>
                    <p className="mb-1 text-xs font-semibold text-[var(--color-text-secondary)]">Members</p>
                    <ul className="space-y-1">
                      {channel.members.map((member) => (
                        <li key={member.userId} className="flex items-center gap-2 text-xs">
                          <span className={`flex h-6 w-6 items-center justify-center rounded-full text-[9px] font-bold text-white ${chatAvatarColour(member.userId)}`}>
                            {chatInitials(member.name ?? '?')}
                          </span>
                          <span className="flex-1 truncate">{member.name ?? 'Teammate'}{member.userId === me ? ' (you)' : ''}</span>
                          {member.role === 'OWNER' && <span className="text-[10px] text-[var(--color-text-muted)]">owner</span>}
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <p className="mb-1 text-xs font-semibold text-[var(--color-text-secondary)]">
                      Sidebar sections
                    </p>
                    {sections.length === 0 ? (
                      <p className="text-[11px] text-[var(--color-text-muted)]">
                        Create a section from the + Section button in the chat list.
                      </p>
                    ) : (
                      <div className="flex flex-wrap gap-1">
                        {sections.map((section) => {
                          const inSection = section.channelIds.includes(channel.id);
                          return (
                            <button
                              key={section.id}
                              type="button"
                              onClick={() => void toggleSectionChannel(section, channel.id)}
                              className={`rounded-full border px-2 py-0.5 text-xs ${
                                inSection
                                  ? 'border-[var(--color-accent)] bg-[var(--color-accent)]/10'
                                  : 'border-[var(--color-border)]'
                              }`}
                            >
                              {inSection ? '✓ ' : ''}
                              {section.name}
                            </button>
                          );
                        })}
                      </div>
                    )}
                  </div>
                  {membership?.role === 'OWNER' && (
                    <label className="block text-xs font-semibold text-[var(--color-text-secondary)]">
                      Keep messages for (all chats)
                      <select
                        value={retentionDays === null ? '' : String(retentionDays)}
                        onChange={(event) => void changeRetention(event.target.value)}
                        className="mt-1 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-base)] p-2 text-sm"
                      >
                        <option value="">Forever</option>
                        <option value="30">30 days</option>
                        <option value="90">90 days</option>
                        <option value="180">180 days</option>
                        <option value="365">365 days</option>
                      </select>
                      <span className="mt-1 block text-[11px] font-normal text-[var(--color-text-muted)]">
                        Messages older than this are removed automatically.
                      </span>
                    </label>
                  )}
                  {channel.archivedAt && <p className="text-xs text-[var(--color-text-muted)]">This channel is archived.</p>}
                </div>
              </>
            )
          )}
        </aside>
      )}

      {prefsOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-3 sm:items-center">
          <div
            ref={prefsDialogRef}
            role="dialog"
            aria-modal="true"
            aria-label="Notification preferences"
            className="w-full max-w-sm rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-4 shadow-2xl"
          >
            <div className="mb-2 flex items-center justify-between">
              <h2 className="text-base font-bold">Quiet hours & previews</h2>
              <button
                type="button"
                aria-label="Close notification preferences"
                onClick={() => setPrefsOpen(false)}
                className="flex h-11 w-11 items-center justify-center rounded-full"
              >
                <X size={16} />
              </button>
            </div>
            <p className="mb-3 text-xs text-[var(--color-text-secondary)]">
              Applies to all your chats. During quiet hours pushes are silenced;
              unread counts still update in the app.
            </p>
            <label className="mb-2 block text-xs font-semibold text-[var(--color-text-secondary)]">
              Quiet from
              <input
                type="time"
                value={prefsStart}
                onChange={(event) => setPrefsStart(event.target.value)}
                className="mt-1 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-base)] p-2 text-sm"
              />
            </label>
            <label className="mb-2 block text-xs font-semibold text-[var(--color-text-secondary)]">
              Quiet until
              <input
                type="time"
                value={prefsEnd}
                onChange={(event) => setPrefsEnd(event.target.value)}
                className="mt-1 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-base)] p-2 text-sm"
              />
            </label>
            <label className="mt-2 flex items-center gap-2 text-xs">
              <input
                type="checkbox"
                checked={prefsOff}
                onChange={(event) => setPrefsOff(event.target.checked)}
              />
              Hide message previews in push notifications
            </label>
            {prefsError && (
              <p role="alert" className="mt-2 text-xs text-red-600">
                {prefsError}
              </p>
            )}
            <div className="mt-4 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setPrefsOpen(false)}
                className="min-h-[44px] rounded-xl border border-[var(--color-border)] px-4 text-sm font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void savePreferences()}
                className="min-h-[44px] rounded-xl bg-[var(--color-accent)] px-4 text-sm font-semibold text-white"
              >
                Save
              </button>
            </div>
          </div>
        </div>
      )}

      {/* New chat modal */}
      {newOpen && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 p-3 sm:items-center">
          <div ref={newDialogRef} role="dialog" aria-modal="true" aria-label="New chat" className="w-full max-w-md rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-4 shadow-2xl">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-base font-bold">{newMode === 'channel' ? 'New channel' : 'New direct message'}</h2>
              <button type="button" aria-label="Close new chat" onClick={() => setNewOpen(false)} className="flex h-11 w-11 items-center justify-center rounded-full">
                <X size={16} />
              </button>
            </div>
            <div className="mb-3 flex gap-2">
              <button type="button" onClick={() => setNewMode('channel')} className={`rounded-full px-3 py-1 text-xs font-semibold ${newMode === 'channel' ? 'bg-[var(--color-accent)] text-white' : 'bg-[var(--color-bg-base)]'}`}>Channel</button>
              <button type="button" onClick={() => setNewMode('dm')} className={`rounded-full px-3 py-1 text-xs font-semibold ${newMode === 'dm' ? 'bg-[var(--color-accent)] text-white' : 'bg-[var(--color-bg-base)]'}`}>Direct message</button>
            </div>
            {newMode === 'channel' && (
              <div className="space-y-2">
                <input value={newName} onChange={(event) => setNewName(event.target.value)} placeholder="Channel name" aria-label="Channel name" className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-base)] p-2 text-sm" />
                <input value={newTopic} onChange={(event) => setNewTopic(event.target.value)} placeholder="Topic (optional)" aria-label="Channel topic" className="w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-base)] p-2 text-sm" />
                <label className="flex items-center gap-2 text-xs">
                  <input type="checkbox" checked={newPrivate} onChange={(event) => setNewPrivate(event.target.checked)} />
                  Private channel (invite only)
                </label>
                {(CHANNEL_TEMPLATES[membership?.organization.businessType ?? ''] ?? []).length > 0 && (
                  <div>
                    <p className="text-[11px] text-[var(--color-text-muted)]">
                      Suggested for your business
                    </p>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {(CHANNEL_TEMPLATES[membership?.organization.businessType ?? ''] ?? []).map((name) => (
                        <button
                          key={name}
                          type="button"
                          onClick={() => setNewName(name)}
                          className="rounded-full border border-[var(--color-border)] px-2 py-0.5 text-xs"
                        >
                          #{name}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
            <div className="mt-3 max-h-48 space-y-1 overflow-y-auto">
              <p className="text-xs font-semibold text-[var(--color-text-secondary)]">
                {newMode === 'channel' ? 'Invite members' : 'Choose people'}
              </p>
              {staff.length === 0 && <p className="text-xs text-[var(--color-text-muted)]">No teammates available in this list.</p>}
              {staff.map((member) => (
                <label key={member.userId} className="flex items-center gap-2 rounded-lg p-1 text-sm hover:bg-[var(--color-bg-base)]">
                  <input
                    type="checkbox"
                    checked={newMembers.includes(member.userId)}
                    onChange={(event) =>
                      setNewMembers((current) =>
                        event.target.checked ? [...current, member.userId] : current.filter((id) => id !== member.userId),
                      )
                    }
                  />
                  <span>{member.name ?? member.email ?? 'Teammate'}</span>
                </label>
              ))}
            </div>
            {newMode === 'channel' && discover.length > 0 && (
              <div className="mt-3 border-t border-[var(--color-border)] pt-2">
                <p className="text-xs font-semibold text-[var(--color-text-secondary)]">Public channels you can join</p>
                <input
                  value={discoverQuery}
                  onChange={(event) => setDiscoverQuery(event.target.value)}
                  placeholder="Filter channels"
                  aria-label="Filter public channels"
                  className="mt-1 w-full rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-base)] p-2 text-xs"
                />
                <div className="mt-1 max-h-28 space-y-1 overflow-y-auto">
                  {discover
                    .filter((item) => !discoverQuery.trim() || (item.name ?? '').toLowerCase().includes(discoverQuery.trim().toLowerCase()))
                    .map((item) => (
                      <button key={item.id} type="button" onClick={() => void joinDiscovered(item.id)} className="flex w-full items-center justify-between rounded-lg px-2 py-1 text-left text-xs hover:bg-[var(--color-bg-base)]">
                        <span>#{item.name}</span>
                        <span className="text-[var(--color-text-muted)]">Join · {item.memberCount}</span>
                      </button>
                    ))}
                </div>
              </div>
            )}
            {newError && <p role="alert" className="mt-2 text-xs text-red-600">{newError}</p>}
            <div className="mt-4 flex justify-end gap-2">
              <button type="button" onClick={() => setNewOpen(false)} className="min-h-[44px] rounded-xl border border-[var(--color-border)] px-4 text-sm font-semibold">
                Cancel
              </button>
              <button type="button" onClick={() => void submitNew()} className="inline-flex min-h-[44px] items-center gap-1 rounded-xl bg-[var(--color-accent)] px-4 text-sm font-semibold text-white">
                <Plus size={14} /> {newMode === 'channel' ? 'Create channel' : 'Start chat'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
