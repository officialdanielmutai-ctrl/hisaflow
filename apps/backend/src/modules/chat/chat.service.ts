import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  ChatChannel,
  ChatChannelType,
  ChatMember,
  ChatMessage,
  ChatVisibility,
  Prisma,
} from '@prisma/client';
import { PrismaService } from '../../infrastructure/prisma.service';
import {
  AppPermission,
  computeEffectivePermissions,
} from '../../core/constants/permissions.constant';
import { ChatRealtimeService, ChatEventEnvelope } from './chat-realtime.service';
import { NotificationsService } from '../notifications/notifications.service';
import { NotesService } from '../notes/notes.service';
import {
  ChatMemberSettingsDto,
  ChatPreferencesDto,
  ChatRetentionDto,
  CreateChatChannelDto,
  CreateChatDmDto,
  EditChatMessageDto,
  SendChatMessageDto,
  UpdateChatChannelDto,
} from './dto/chat.dto';
import { randomUUID } from 'crypto';
import { isQuietTime } from './chat-quiet-hours';

const PAGE_DEFAULT = 30;
const PAGE_MAX = 100;
const GROUP_DM_MAX_OTHERS = 14;
const BODY_MAX = 4000;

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
  editedAt: Date | null;
  deletedAt: Date | null;
  replyCount: number;
  lastReplyAt: Date | null;
  createdAt: Date;
  clientMessageId: string | null;
}

@Injectable()
export class ChatService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly realtime: ChatRealtimeService,
    private readonly notifications: NotificationsService,
    private readonly notes: NotesService,
  ) {}

  // ── Membership / permission helpers ───────────────────────────────────────

  private async getOrgMembership(organizationId: string, userId: string) {
    const membership = await this.prisma.db.orgMembership.findFirst({
      where: { organizationId, userId },
      select: { role: true, grantedPermissions: true, revokedPermissions: true },
    });
    if (!membership) {
      throw new ForbiddenException('No membership found for this organization');
    }
    return membership;
  }

  async assertCanManageChat(
    organizationId: string,
    userId: string,
  ): Promise<void> {
    const membership = await this.getOrgMembership(organizationId, userId);
    const permissions = computeEffectivePermissions(
      membership.role,
      membership.grantedPermissions,
      membership.revokedPermissions,
    );
    if (!permissions.includes(AppPermission.canManageChat)) {
      throw new ForbiddenException('You cannot manage chat channels');
    }
  }

  private async membershipOrThrow(
    organizationId: string,
    userId: string,
    channelId: string,
  ): Promise<ChatMember & { channel: ChatChannel }> {
    const membership = await this.prisma.db.chatMember.findFirst({
      where: { organizationId, userId, channelId },
      include: { channel: true },
    });
    if (!membership) {
      // Deliberately do not reveal whether the channel exists.
      throw new NotFoundException('Chat not found');
    }
    return membership;
  }

  // ── #general (auto-provisioned for existing and new orgs) ──────────────────

  async ensureGeneral(
    organizationId: string,
    userId: string,
  ): Promise<ChatChannel> {
    let channel = await this.prisma.db.chatChannel.findFirst({
      where: { organizationId, systemKey: 'general' },
    });
    if (!channel) {
      try {
        channel = await this.prisma.db.chatChannel.create({
          data: {
            organizationId,
            type: ChatChannelType.CHANNEL,
            visibility: ChatVisibility.PUBLIC,
            name: 'general',
            slug: 'general',
            topic: 'Company-wide updates',
            isSystem: true,
            systemKey: 'general',
            createdById: null,
          },
        });
      } catch (error) {
        // Two concurrent first-visits can race on the unique (org, systemKey).
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        ) {
          channel = await this.prisma.db.chatChannel.findFirst({
            where: { organizationId, systemKey: 'general' },
          });
        } else {
          throw error;
        }
      }
    }
    if (!channel) {
      throw new NotFoundException('Chat not found');
    }

    await this.prisma.db.chatMember.upsert({
      where: { channelId_userId: { channelId: channel.id, userId } },
      update: {},
      create: { organizationId, channelId: channel.id, userId },
    });
    return channel;
  }

  // ── Chat list ───────────────────────────────────────────────────────────────

  /**
   * Layer 8 — the read-only `#alerts` system channel. Auto-provisioned like
   * #general; every member who opens chat joins it. Messages are posted by
   * HisaFlow (authorId null) when an alert is raised.
   */
  async ensureAlertsChannel(
    organizationId: string,
    userId: string,
  ): Promise<ChatChannel> {
    let channel = await this.prisma.db.chatChannel.findFirst({
      where: { organizationId, systemKey: 'alerts' },
    });
    if (!channel) {
      try {
        channel = await this.prisma.db.chatChannel.create({
          data: {
            organizationId,
            type: ChatChannelType.CHANNEL,
            visibility: ChatVisibility.PUBLIC,
            name: 'alerts',
            slug: 'alerts',
            topic: 'Automatic alerts from HisaFlow',
            isSystem: true,
            systemKey: 'alerts',
            createdById: null,
          },
        });
      } catch (error) {
        if (
          error instanceof Prisma.PrismaClientKnownRequestError &&
          error.code === 'P2002'
        ) {
          channel = await this.prisma.db.chatChannel.findFirst({
            where: { organizationId, systemKey: 'alerts' },
          });
        } else {
          throw error;
        }
      }
    }
    if (!channel) throw new NotFoundException('Chat not found');
    await this.prisma.db.chatMember.upsert({
      where: { channelId_userId: { channelId: channel.id, userId } },
      update: {},
      create: { organizationId, channelId: channel.id, userId },
    });
    return channel;
  }

  /**
   * Posts an alert as a read-only system message, once per alert. Dedupes via
   * the ChatLinkedRecord (recordKind 'alert') so the 15-minute alert sweep does
   * not spam the channel.
   */
  async postAlertToChat(
    organizationId: string,
    alert: { id: string; title: string; description?: string | null; severity?: string },
  ): Promise<{ messageId: string } | null> {
    const already = await this.prisma.db.chatLinkedRecord.findFirst({
      where: { organizationId, recordKind: 'alert', recordId: alert.id },
      select: { id: true },
    });
    if (already) return null;
    const channel = await this.prisma.db.chatChannel.findFirst({
      where: { organizationId, systemKey: 'alerts' },
    });
    if (!channel) return null;
    const body = `${alert.severity ? `[${alert.severity}] ` : ''}${alert.title}${
      alert.description ? `\n${alert.description}` : ''
    }`;
    const { message, event } = await this.prisma.db.$transaction(async (tx) => {
      const seqRow = await tx.chatChannel.update({
        where: { id: channel.id },
        data: { nextSeq: { increment: 1 } },
        select: { nextSeq: true },
      });
      const created = await tx.chatMessage.create({
        data: {
          organizationId,
          channelId: channel.id,
          authorId: null,
          seq: seqRow.nextSeq,
          body,
        },
      });
      await tx.chatLinkedRecord.create({
        data: {
          organizationId,
          messageId: created.id,
          recordKind: 'alert',
          recordId: alert.id,
        },
      });
      const eventRow = await tx.chatEvent.create({
        data: {
          organizationId,
          channelId: channel.id,
          type: 'message.created',
          payload: {
            channelId: channel.id,
            messageId: created.id,
            seq: seqRow.nextSeq,
            threadRootId: null,
            authorId: null,
            mentionUserIds: [],
            mentionsChannel: false,
          },
        },
      });
      return { message: created, event: eventRow };
    });
    await this.publishEvent({
      id: event.id,
      organizationId,
      channelId: channel.id,
      type: event.type,
      payload: event.payload as Record<string, unknown>,
      createdAt: event.createdAt,
    });
    return { messageId: message.id };
  }

  private async followedRootIds(organizationId: string, userId: string) {
    const follows = await this.prisma.db.chatThreadFollow.findMany({
      where: { organizationId, userId },
      select: { threadRootId: true },
    });
    return follows.map((row) => row.threadRootId);
  }

  private async unreadCount(
    organizationId: string,
    channelId: string,
    userId: string,
    lastReadSeq: number,
    followedRootIds: string[],
    joinedAt?: Date,
  ): Promise<number> {
    const where: Prisma.ChatMessageWhereInput = {
      organizationId,
      channelId,
      seq: { gt: lastReadSeq },
      deletedAt: null,
      AND: [
        // Include system messages (authorId null) as well as other people's.
        { OR: [{ authorId: { not: userId } }, { authorId: null }] },
        {
          OR: [
            { threadRootId: null },
            ...(followedRootIds.length > 0
              ? [{ threadRootId: { in: followedRootIds } }]
              : []),
          ],
        },
      ],
      ...(joinedAt ? { createdAt: { gte: joinedAt } } : {}),
    };
    return this.prisma.db.chatMessage.count({ where });
  }

  private async mentionUnreadCount(
    organizationId: string,
    channelId: string,
    userId: string,
    lastReadSeq: number,
    joinedAt?: Date,
  ): Promise<number> {
    return this.prisma.db.chatMention.count({
      where: {
        organizationId,
        userId,
        message: {
          organizationId,
          channelId,
          seq: { gt: lastReadSeq },
          deletedAt: null,
          ...(joinedAt ? { createdAt: { gte: joinedAt } } : {}),
        },
      },
    });
  }

  private async memberDirectory(userIds: string[]) {
    if (userIds.length === 0) return new Map<string, string | null>();
    const users = await this.prisma.db.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, name: true },
    });
    return new Map(users.map((user) => [user.id, user.name]));
  }

  async listChats(organizationId: string, userId: string) {
    await this.ensureGeneral(organizationId, userId);
    await this.ensureAlertsChannel(organizationId, userId);
    void this.maybeSweepRetention(organizationId);

    const memberships = await this.prisma.db.chatMember.findMany({
      where: { organizationId, userId },
      include: {
        channel: {
          include: { _count: { select: { members: true } } },
        },
      },
    });
    const active = memberships.filter(
      (member) => member.channel.archivedAt === null,
    );
    const followedRootIds = await this.followedRootIds(organizationId, userId);

    const dmChannels = active.filter(
      (member) => member.channel.type !== ChatChannelType.CHANNEL,
    );
    const dmMembers = dmChannels.length
      ? await this.prisma.db.chatMember.findMany({
          where: { channelId: { in: dmChannels.map((m) => m.channelId) } },
          select: { channelId: true, userId: true },
        })
      : [];
    const userIdsForDms = [...new Set(dmMembers.map((m) => m.userId))];
    const names = await this.memberDirectory([
      ...new Set([
        ...userIdsForDms,
        ...(dmMembers.length > 0 ? [userId] : []),
      ]),
    ]);

    const lastMessageAuthors: string[] = [];
    const lastMessages = new Map<
      string,
      {
        id: string;
        seq: number;
        body: string | null;
        authorId: string | null;
        createdAt: Date;
        deletedAt: Date | null;
      }
    >();
    const unreadCounts = new Map<string, number>();
    const mentionCounts = new Map<string, number>();

    await Promise.all(
      active.map(async (member) => {
        const channel = member.channel;
        const joinedFilter =
          channel.type === ChatChannelType.GROUP_DM
            ? { createdAt: { gte: member.joinedAt } }
            : {};
        const last = await this.prisma.db.chatMessage.findFirst({
          where: {
            organizationId,
            channelId: channel.id,
            threadRootId: null,
            ...joinedFilter,
          },
          orderBy: { seq: 'desc' },
          select: {
            id: true,
            seq: true,
            body: true,
            authorId: true,
            createdAt: true,
            deletedAt: true,
          },
        });
        if (last) {
          lastMessages.set(channel.id, last);
          if (last.authorId) lastMessageAuthors.push(last.authorId);
        }
        const [unread, mentions] = await Promise.all([
          this.unreadCount(
            organizationId,
            channel.id,
            userId,
            member.lastReadSeq,
            followedRootIds,
            channel.type === ChatChannelType.GROUP_DM
              ? member.joinedAt
              : undefined,
          ),
          this.mentionUnreadCount(
            organizationId,
            channel.id,
            userId,
            member.lastReadSeq,
            channel.type === ChatChannelType.GROUP_DM
              ? member.joinedAt
              : undefined,
          ),
        ]);
        unreadCounts.set(channel.id, unread);
        mentionCounts.set(channel.id, mentions);
      }),
    );

    const authorNames = await this.memberDirectory([
      ...new Set(lastMessageAuthors.filter((id) => !names.has(id))),
    ]);
    const dmMembersByChannel = new Map<
      string,
      Array<{ userId: string; name: string | null }>
    >();
    for (const row of dmMembers) {
      const entry = dmMembersByChannel.get(row.channelId) ?? [];
      entry.push({ userId: row.userId, name: names.get(row.userId) ?? null });
      dmMembersByChannel.set(row.channelId, entry);
    }

    const chats = active.map((member) => {
      const channel = member.channel;
      const last = lastMessages.get(channel.id) ?? null;
      return {
        id: channel.id,
        type: channel.type,
        visibility: channel.visibility,
        name: channel.name,
        slug: channel.slug,
        topic: channel.topic,
        isSystem: channel.isSystem,
        systemKey: channel.systemKey,
        allowChannelMention: channel.allowChannelMention,
        archivedAt: channel.archivedAt,
        createdAt: channel.createdAt,
        updatedAt: channel.updatedAt,
        memberCount: channel._count.members,
        dmMembers:
          channel.type !== ChatChannelType.CHANNEL
            ? (dmMembersByChannel.get(channel.id) ?? []).filter(
                (row) => row.userId !== userId,
              )
            : undefined,
        unreadCount: unreadCounts.get(channel.id) ?? 0,
        mentionCount: mentionCounts.get(channel.id) ?? 0,
        notificationLevel: member.notificationLevel,
        mutedUntil: member.mutedUntil,
        pinnedAt: member.pinnedAt,
        closedAt: member.closedAt,
        lastReadSeq: member.lastReadSeq,
        joinedAt: member.joinedAt,
        lastMessage: last
          ? {
              id: last.id,
              seq: last.seq,
              body: last.deletedAt ? null : last.body,
              authorId: last.authorId,
              authorName: last.authorId
                ? (authorNames.get(last.authorId) ??
                  names.get(last.authorId) ??
                  null)
                : null,
              createdAt: last.createdAt,
              deletedAt: last.deletedAt,
            }
          : null,
        lastMessageAt: last?.createdAt ?? channel.createdAt,
      };
    });

    chats.sort((a, b) => {
      const pin = (a.pinnedAt ? 0 : 1) - (b.pinnedAt ? 0 : 1);
      if (pin !== 0) return pin;
      return new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime();
    });
    const latestEvent = await this.prisma.db.chatEvent.aggregate({
      where: { organizationId },
      _max: { id: true },
    });
    return { chats, lastEventId: latestEvent._max.id ?? 0 };
  }

  async listPublicChannels(organizationId: string, userId: string, q?: string) {
    const search = q?.trim();
    const channels = await this.prisma.db.chatChannel.findMany({
      where: {
        organizationId,
        type: ChatChannelType.CHANNEL,
        visibility: ChatVisibility.PUBLIC,
        archivedAt: null,
        members: { none: { userId } },
        ...(search
          ? {
              OR: [
                { name: { contains: search, mode: 'insensitive' as const } },
                { topic: { contains: search, mode: 'insensitive' as const } },
              ],
            }
          : {}),
      },
      include: { _count: { select: { members: true } } },
      orderBy: { name: 'asc' },
      take: 50,
    });
    return {
      channels: channels.map((channel) => ({
        id: channel.id,
        name: channel.name,
        slug: channel.slug,
        topic: channel.topic,
        memberCount: channel._count.members,
      })),
    };
  }

  async getChannel(organizationId: string, userId: string, channelId: string) {
    const membership = await this.membershipOrThrow(
      organizationId,
      userId,
      channelId,
    );
    const channel = membership.channel;
    const members = await this.prisma.db.chatMember.findMany({
      where: { channelId },
      select: {
        userId: true,
        role: true,
        notificationLevel: true,
        pinnedAt: true,
        closedAt: true,
        joinedAt: true,
        lastSeenAt: true,
        lastReadSeq: true,
      },
    });
    const names = await this.memberDirectory(members.map((m) => m.userId));
    const followedRootIds = await this.followedRootIds(organizationId, userId);
    const [unreadCount, mentionCount, pins] = await Promise.all([
      this.unreadCount(
        organizationId,
        channelId,
        userId,
        membership.lastReadSeq,
        followedRootIds,
        channel.type === ChatChannelType.GROUP_DM
          ? membership.joinedAt
          : undefined,
      ),
      this.mentionUnreadCount(
        organizationId,
        channelId,
        userId,
        membership.lastReadSeq,
        channel.type === ChatChannelType.GROUP_DM
          ? membership.joinedAt
          : undefined,
      ),
      this.prisma.db.chatPin.findMany({
        where: { channelId },
        orderBy: { createdAt: 'desc' },
        select: { messageId: true, createdAt: true, createdById: true },
      }),
    ]);

    return {
      id: channel.id,
      type: channel.type,
      visibility: channel.visibility,
      name: channel.name,
      slug: channel.slug,
      topic: channel.topic,
      isSystem: channel.isSystem,
      systemKey: channel.systemKey,
      allowChannelMention: channel.allowChannelMention,
      archivedAt: channel.archivedAt,
      createdAt: channel.createdAt,
      createdById: channel.createdById,
      nextSeq: channel.nextSeq,
      unreadCount,
      mentionCount,
      lastReadSeq: membership.lastReadSeq,
      notificationLevel: membership.notificationLevel,
      mutedUntil: membership.mutedUntil,
      pinnedAt: membership.pinnedAt,
      closedAt: membership.closedAt,
      members: members.map((member) => ({
        ...member,
        name: names.get(member.userId) ?? null,
        lastReadSeq: undefined,
      })),
      pinnedMessageIds: pins.map((pin) => pin.messageId),
    };
  }

  private slugify(name: string): string {
    const base = name
      .trim()
      .replace(/^#+/, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 50);
    return base || 'channel';
  }

  private async assertOrgMembers(organizationId: string, userIds: string[]) {
    if (userIds.length === 0) return;
    const rows = await this.prisma.db.orgMembership.findMany({
      where: { organizationId, userId: { in: userIds } },
      select: { userId: true },
    });
    const found = new Set(rows.map((row) => row.userId));
    const missing = userIds.filter((id) => !found.has(id));
    if (missing.length > 0) {
      throw new BadRequestException('One or more users are not in this organization');
    }
  }

  async createChannel(
    organizationId: string,
    userId: string,
    dto: CreateChatChannelDto,
  ) {
    await this.assertCanManageChat(organizationId, userId);
    const rawName = dto.name.trim().replace(/^#+/, '');
    if (!rawName) throw new BadRequestException('Channel name is required');
    const visibility = dto.visibility ?? ChatVisibility.PUBLIC;
    const requested = [...new Set(dto.memberIds ?? [])].filter(
      (id) => id !== userId,
    );
    await this.assertOrgMembers(organizationId, [userId, ...requested]);

    let slug = this.slugify(rawName);
    for (let attempt = 2; attempt < 50; attempt++) {
      const collision = await this.prisma.db.chatChannel.findFirst({
        where: { organizationId, slug },
        select: { id: true },
      });
      if (!collision) break;
      slug = `${this.slugify(rawName)}-${attempt}`;
    }

    const memberIds = [...new Set([userId, ...requested])];
    const channel = await this.prisma.db.chatChannel.create({
      data: {
        organizationId,
        type: ChatChannelType.CHANNEL,
        visibility,
        name: rawName,
        slug,
        topic: dto.topic?.trim() || null,
        createdById: userId,
        members: {
          create: memberIds.map((id) => ({
            organizationId,
            userId: id,
            role: id === userId ? 'OWNER' : 'MEMBER',
          })),
        },
      },
    });

    const channelEvent = await this.recordEvent(organizationId, channel.id, 'channel.created', {
      channelId: channel.id,
      memberIds,
    });
    if (channelEvent) await this.publishEvent(channelEvent);
    return this.getChannel(organizationId, userId, channel.id);
  }

  async createDm(
    organizationId: string,
    userId: string,
    dto: CreateChatDmDto,
  ) {
    const others = [...new Set(dto.userIds ?? [])].filter((id) => id !== userId);
    if (others.length === 0) {
      throw new BadRequestException('Choose at least one person');
    }
    if (others.length > GROUP_DM_MAX_OTHERS) {
      throw new BadRequestException(
        `A group message can include at most ${GROUP_DM_MAX_OTHERS} other people`,
      );
    }
    await this.assertOrgMembers(organizationId, [userId, ...others]);

    if (others.length === 1) {
      const dmKey = `DM:${[userId, others[0]].sort().join(':')}`;
      const existing = await this.prisma.db.chatChannel.findUnique({
        where: { dmKey },
      });
      if (existing) {
        if (existing.organizationId !== organizationId) {
          throw new NotFoundException('Chat not found');
        }
        for (const memberId of [userId, others[0]]) {
          await this.prisma.db.chatMember.upsert({
            where: { channelId_userId: { channelId: existing.id, userId: memberId } },
            update: {
              closedAt: memberId === userId ? null : undefined,
            },
            create: {
              organizationId,
              channelId: existing.id,
              userId: memberId,
            },
          });
        }
        return this.getChannel(organizationId, userId, existing.id);
      }
      const channel = await this.prisma.db.chatChannel.create({
        data: {
          organizationId,
          type: ChatChannelType.DM,
          visibility: ChatVisibility.PRIVATE,
          dmKey,
          createdById: userId,
          members: {
            create: [userId, others[0]].map((id) => ({
              organizationId,
              userId: id,
              role: id === userId ? 'OWNER' : 'MEMBER',
            })),
          },
        },
      });
      const dmEvent = await this.recordEvent(organizationId, channel.id, 'channel.created', {
        channelId: channel.id,
        memberIds: [userId, others[0]],
      });
      if (dmEvent) await this.publishEvent(dmEvent);
      return this.getChannel(organizationId, userId, channel.id);
    }

    const channel = await this.prisma.db.chatChannel.create({
      data: {
        organizationId,
        type: ChatChannelType.GROUP_DM,
        visibility: ChatVisibility.PRIVATE,
        createdById: userId,
        members: {
          create: [userId, ...others].map((id) => ({
            organizationId,
            userId: id,
            role: id === userId ? 'OWNER' : 'MEMBER',
          })),
        },
      },
    });
    const groupEvent = await this.recordEvent(organizationId, channel.id, 'channel.created', {
      channelId: channel.id,
      memberIds: [userId, ...others],
    });
    if (groupEvent) await this.publishEvent(groupEvent);
    return this.getChannel(organizationId, userId, channel.id);
  }

  async joinChannel(organizationId: string, userId: string, channelId: string) {
    const channel = await this.prisma.db.chatChannel.findFirst({
      where: {
        id: channelId,
        organizationId,
        type: ChatChannelType.CHANNEL,
        visibility: ChatVisibility.PUBLIC,
        archivedAt: null,
      },
    });
    if (!channel) throw new NotFoundException('Chat not found');
    const already = await this.prisma.db.chatMember.findUnique({
      where: { channelId_userId: { channelId, userId } },
    });
    if (!already) {
      await this.prisma.db.chatMember.create({
        data: { organizationId, channelId, userId },
      });
      const joinEvent = await this.recordEvent(organizationId, channelId, 'member.added', {
        channelId,
        userId,
      });
      if (joinEvent) await this.publishEvent(joinEvent);
    }
    return this.getChannel(organizationId, userId, channelId);
  }

  // ── Message hydration ───────────────────────────────────────────────────────

  private async hydrateMessages(
    organizationId: string,
    userId: string,
    messages: ChatMessage[],
  ): Promise<ChatMessageView[]> {
    if (messages.length === 0) return [];
    const ids = messages.map((message) => message.id);
    const channelIds = [...new Set(messages.map((message) => message.channelId))];
    const authorIds = [
      ...new Set(
        messages.map((message) => message.authorId).filter(Boolean) as string[],
      ),
    ];

    const [users, reactions, mentions, attachments, records, saved, pins] =
      await Promise.all([
        authorIds.length
          ? this.prisma.db.user.findMany({
              where: { id: { in: authorIds } },
              select: { id: true, name: true },
            })
          : Promise.resolve([]),
        this.prisma.db.chatReaction.findMany({ where: { messageId: { in: ids } } }),
        this.prisma.db.chatMention.findMany({ where: { messageId: { in: ids } } }),
        this.prisma.db.chatAttachment.findMany({
          where: { messageId: { in: ids } },
          select: {
            id: true,
            messageId: true,
            fileName: true,
            mimeType: true,
            size: true,
            width: true,
            height: true,
          },
        }),
        this.prisma.db.chatLinkedRecord.findMany({ where: { messageId: { in: ids } } }),
        this.prisma.db.chatSavedMessage.findMany({
          where: { userId, messageId: { in: ids } },
          select: { messageId: true },
        }),
        this.prisma.db.chatPin.findMany({
          where: { channelId: { in: channelIds }, messageId: { in: ids } },
          select: { messageId: true },
        }),
      ]);

    const nameById = new Map<string, string | null>(
      (users as Array<{ id: string; name: string | null }>).map((user) => [
        user.id,
        user.name,
      ]),
    );
    const reactionMap = new Map<
      string,
      Map<string, { count: number; reactedByMe: boolean }>
    >();
    for (const reaction of reactions) {
      const byEmoji =
        reactionMap.get(reaction.messageId) ??
        new Map<string, { count: number; reactedByMe: boolean }>();
      const entry = byEmoji.get(reaction.emoji) ?? { count: 0, reactedByMe: false };
      entry.count += 1;
      if (reaction.userId === userId) entry.reactedByMe = true;
      byEmoji.set(reaction.emoji, entry);
      reactionMap.set(reaction.messageId, byEmoji);
    }
    const mentionsByMessage = new Map<string, string[]>();
    for (const mention of mentions) {
      const entry = mentionsByMessage.get(mention.messageId) ?? [];
      entry.push(mention.userId);
      mentionsByMessage.set(mention.messageId, entry);
    }
    const savedIds = new Set(saved.map((row) => row.messageId));
    const pinnedIds = new Set(pins.map((row) => row.messageId));

    return messages.map((message): ChatMessageView => {
      const deleted = Boolean(message.deletedAt);
      const reactionsForMessage = reactionMap.get(message.id);
      return {
        id: message.id,
        channelId: message.channelId,
        seq: message.seq,
        body: deleted ? null : message.body,
        authorId: message.authorId,
        authorName: message.authorId
          ? (nameById.get(message.authorId) ?? null)
          : null,
        threadRootId: message.threadRootId,
        alsoSentToChannel: message.alsoSentToChannel,
        mentionsChannel: deleted ? false : message.mentionsChannel,
        mentionUserIds: deleted ? [] : (mentionsByMessage.get(message.id) ?? []),
        reactions: deleted || !reactionsForMessage
          ? []
          : [...reactionsForMessage.entries()].map(([emoji, value]) => ({
              emoji,
              count: value.count,
              reactedByMe: value.reactedByMe,
            })),
        attachments: deleted
          ? []
          : attachments
              .filter((row) => row.messageId === message.id)
              .map((row) => ({
                id: row.id,
                fileName: row.fileName,
                mimeType: row.mimeType,
                size: row.size,
                width: row.width,
                height: row.height,
              })),
        linkedRecords: deleted
          ? []
          : (records
              .filter((row) => row.messageId === message.id)
              .map((row) => ({
                recordKind: row.recordKind,
                recordId: row.recordId,
              }))),
        savedByMe: savedIds.has(message.id),
        pinned: pinnedIds.has(message.id),
        editedAt: message.editedAt,
        deletedAt: message.deletedAt,
        replyCount: message.replyCount,
        lastReplyAt: message.lastReplyAt,
        createdAt: message.createdAt,
        clientMessageId: message.clientMessageId,
      };
    });
  }

  // ── Messages ────────────────────────────────────────────────────────────────

  async getMessages(
    organizationId: string,
    userId: string,
    channelId: string,
    opts: {
      beforeSeq?: number;
      afterSeq?: number;
      limit?: number;
      rootId?: string;
    } = {},
  ) {
    const membership = await this.membershipOrThrow(
      organizationId,
      userId,
      channelId,
    );
    const limit = Math.min(
      Math.max(1, Math.floor(Number(opts.limit) || PAGE_DEFAULT)),
      PAGE_MAX,
    );
    const joinedFilter =
      membership.channel.type === ChatChannelType.GROUP_DM
        ? { createdAt: { gte: membership.joinedAt } }
        : {};

    const where: Prisma.ChatMessageWhereInput = {
      organizationId,
      channelId,
      ...(opts.rootId
        ? { threadRootId: opts.rootId }
        : { threadRootId: null }),
      ...joinedFilter,
    };

    if (opts.afterSeq !== undefined && Number.isFinite(opts.afterSeq)) {
      const rows = await this.prisma.db.chatMessage.findMany({
        where: { ...where, seq: { gt: opts.afterSeq } },
        orderBy: { seq: 'asc' },
        take: limit + 1,
      });
      const hasMore = rows.length > limit;
      const page = rows.slice(0, limit);
      return {
        messages: await this.hydrateMessages(organizationId, userId, page),
        hasMore,
        nextSeq: membership.channel.nextSeq,
      };
    }

    const rows = await this.prisma.db.chatMessage.findMany({
      where: {
        ...where,
        ...(opts.beforeSeq !== undefined && Number.isFinite(opts.beforeSeq)
          ? { seq: { lt: opts.beforeSeq } }
          : {}),
      },
      orderBy: { seq: 'desc' },
      take: limit + 1,
    });
    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit).reverse();
    return {
      messages: await this.hydrateMessages(organizationId, userId, page),
      hasMore,
      nextSeq: membership.channel.nextSeq,
    };
  }

  async getMessage(organizationId: string, userId: string, messageId: string) {
    const message = await this.prisma.db.chatMessage.findFirst({
      where: { id: messageId, organizationId },
    });
    if (!message) throw new NotFoundException('Message not found');
    await this.membershipOrThrow(organizationId, userId, message.channelId);
    const [view] = await this.hydrateMessages(organizationId, userId, [message]);
    return view;
  }

  // ── Attachments (Layer 6) ─────────────────────────────────────────────────

  async uploadAttachment(
    organizationId: string,
    userId: string,
    channelId: string,
    file: {
      originalname: string;
      mimetype: string;
      size: number;
      buffer: Buffer;
    },
  ) {
    await this.membershipOrThrow(organizationId, userId, channelId);
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.mimetype)) {
      throw new BadRequestException('Only JPEG, PNG or WebP images are allowed');
    }
    if (!file.buffer || file.size <= 0) {
      throw new BadRequestException('The image is empty');
    }
    if (file.size > 4 * 1024 * 1024) {
      throw new BadRequestException('Images must be 4 MB or smaller');
    }
    const safeName = Array.from(file.originalname || 'photo')
      .filter((character) => character.charCodeAt(0) >= 32)
      .join('')
      .slice(0, 180);
    const storageKey = `${organizationId}/${randomUUID()}`;
    const attachment = await this.prisma.db.chatAttachment.create({
      data: {
        organizationId,
        uploaderId: userId,
        fileName: safeName,
        mimeType: file.mimetype,
        size: file.size,
        storageKey,
      },
    });
    try {
      await this.prisma.db.chatAttachmentBlob.create({
        data: { key: storageKey, data: new Uint8Array(file.buffer) },
      });
    } catch (error) {
      await this.prisma.db.chatAttachment
        .delete({ where: { id: attachment.id } })
        .catch(() => undefined);
      throw error;
    }
    return {
      id: attachment.id,
      fileName: attachment.fileName,
      mimeType: attachment.mimeType,
      size: attachment.size,
    };
  }

  async getAttachmentContent(
    organizationId: string,
    userId: string,
    attachmentId: string,
  ) {
    const attachment = await this.prisma.db.chatAttachment.findFirst({
      where: { id: attachmentId, organizationId },
    });
    if (!attachment) throw new NotFoundException('Attachment not found');
    if (attachment.messageId) {
      const message = await this.prisma.db.chatMessage.findFirst({
        where: { id: attachment.messageId, organizationId },
        select: { channelId: true, deletedAt: true },
      });
      if (!message || message.deletedAt) {
        throw new NotFoundException('Attachment not found');
      }
      await this.membershipOrThrow(organizationId, userId, message.channelId);
    } else if (attachment.uploaderId !== userId) {
      // An unlinked (not yet sent) upload is visible only to its uploader.
      throw new NotFoundException('Attachment not found');
    }
    const blob = await this.prisma.db.chatAttachmentBlob.findUnique({
      where: { key: attachment.storageKey },
    });
    if (!blob) throw new NotFoundException('Attachment not found');
    return {
      data: Buffer.from(blob.data),
      mimeType: attachment.mimeType,
      fileName: attachment.fileName,
    };
  }

  /**
   * Search messages in chats the caller belongs to. PostgreSQL full-text with
   * the `simple` configuration (handles mixed English/Swahili text). The join
   * on chat_members is the privacy boundary: a DM or private channel the user
   * is not in can never match. Deleted messages are excluded and group-DM
   * history is limited to messages from the caller's join time.
   */
  async searchMessages(
    organizationId: string,
    userId: string,
    rawQuery: string,
    limit = 30,
  ) {
    const query = (rawQuery ?? '').trim();
    if (query.length < 2) return { query, results: [] };
    const capped = Math.min(Math.max(1, limit), 50);
    const rows = await this.prisma.db.$queryRaw<
      Array<{
        id: string;
        channelId: string;
        channelName: string | null;
        channelType: string;
        seq: number;
        body: string;
        authorId: string | null;
        authorName: string | null;
        createdAt: Date;
      }>
    >`
      SELECT m.id,
             m.channel_id AS "channelId",
             c.name AS "channelName",
             c.type::text AS "channelType",
             m.seq,
             m.body,
             m.author_id AS "authorId",
             u.name AS "authorName",
             m.created_at AS "createdAt"
      FROM chat_messages m
      JOIN chat_channels c ON c.id = m.channel_id AND c.organization_id = ${organizationId}
      JOIN chat_members cm ON cm.channel_id = m.channel_id
        AND cm.user_id = ${userId} AND cm.organization_id = ${organizationId}
      LEFT JOIN users u ON u.id = m.author_id
      WHERE m.organization_id = ${organizationId}
        AND m.deleted_at IS NULL
        AND (c.type <> 'GROUP_DM' OR m.created_at >= cm.joined_at)
        AND to_tsvector('simple', m.body) @@ websearch_to_tsquery('simple', ${query})
      ORDER BY m.created_at DESC
      LIMIT ${capped}
    `;
    return {
      query,
      results: rows.map((row) => ({
        id: row.id,
        channelId: row.channelId,
        channelName: row.channelName,
        channelType: row.channelType,
        seq: row.seq,
        body: row.body.slice(0, 280),
        authorId: row.authorId,
        authorName: row.authorName,
        createdAt: row.createdAt,
      })),
    };
  }

  /**
   * Layer 7 — activity feed: unread isn't required here, this lists the latest
   * mentions of the caller and reactions other people left on the caller's
   * messages, limited to chats the caller still belongs to.
   */
  async getActivity(organizationId: string, userId: string, limit = 20) {
    const memberships = await this.prisma.db.chatMember.findMany({
      where: { organizationId, userId },
      select: { channelId: true, channel: { select: { id: true, name: true, type: true } } },
    });
    const allowed = memberships.map((member) => member.channelId);
    if (allowed.length === 0) return { mentions: [], reactions: [] };
    const channelInfo = new Map(memberships.map((member) => [member.channelId, member.channel]));
    const take = Math.min(Math.max(1, limit), 50);
    const messageSelect = {
      id: true,
      channelId: true,
      seq: true,
      body: true,
      authorId: true,
      createdAt: true,
    } as const;
    const [mentions, reactions] = await Promise.all([
      this.prisma.db.chatMention.findMany({
        where: {
          organizationId,
          userId,
          message: { channelId: { in: allowed }, deletedAt: null },
        },
        orderBy: { createdAt: 'desc' },
        take,
        include: { message: { select: messageSelect } },
      }),
      this.prisma.db.chatReaction.findMany({
        where: {
          organizationId,
          userId: { not: userId },
          message: { channelId: { in: allowed }, deletedAt: null, authorId: userId },
        },
        orderBy: { createdAt: 'desc' },
        take,
        include: { message: { select: messageSelect } },
      }),
    ]);
    const userIds = new Set<string>();
    for (const mention of mentions) if (mention.message.authorId) userIds.add(mention.message.authorId);
    for (const reaction of reactions) userIds.add(reaction.userId);
    const users = userIds.size
      ? await this.prisma.db.user.findMany({
          where: { id: { in: [...userIds] } },
          select: { id: true, name: true },
        })
      : [];
    const names = new Map(users.map((user) => [user.id, user.name]));
    const shape = (message: {
      id: string;
      channelId: string;
      seq: number;
      body: string;
      authorId: string | null;
      createdAt: Date;
    }) => ({
      messageId: message.id,
      channelId: message.channelId,
      channelName: channelInfo.get(message.channelId)?.name ?? null,
      channelType: channelInfo.get(message.channelId)?.type ?? 'CHANNEL',
      seq: message.seq,
      body: message.body.slice(0, 200),
      authorId: message.authorId,
      authorName: message.authorId ? (names.get(message.authorId) ?? null) : null,
    });
    return {
      mentions: mentions.map((mention) => ({
        ...shape(mention.message),
        createdAt: mention.createdAt,
      })),
      reactions: reactions.map((reaction) => ({
        ...shape(reaction.message),
        emoji: reaction.emoji,
        reactedByUserId: reaction.userId,
        reactedByName: names.get(reaction.userId) ?? null,
        createdAt: reaction.createdAt,
      })),
    };
  }

  /**
   * Shared fixed one-minute bucket counter in Postgres — atomic upsert +
   * increment, so the limits hold across every API instance (replacing the
   * earlier per-process in-memory window). Returns true when this hit exceeds
   * the limit. Old buckets are swept on the first hit of a bucket.
   */
  private async hitSendRateLimit(key: string, limit: number): Promise<boolean> {
    const bucket = Math.floor(Date.now() / 60_000);
    const counter = await this.prisma.db.chatRateCounter.upsert({
      where: { key_bucket: { key, bucket } },
      update: { count: { increment: 1 } },
      create: { key, bucket, count: 1 },
    });
    if (counter.count === 1) {
      void this.prisma.db.chatRateCounter
        .deleteMany({ where: { bucket: { lt: bucket - 5 } } })
        .catch(() => undefined);
    }
    return counter.count > limit;
  }

  // ── Custom sidebar sections (Layer 7) ─────────────────────────────────────

  private async sectionsShape(organizationId: string, userId: string) {
    const sections = await this.prisma.db.chatSection.findMany({
      where: { organizationId, userId },
      orderBy: [{ position: 'asc' }, { createdAt: 'asc' }],
      include: {
        items: { orderBy: { position: 'asc' }, select: { channelId: true } },
      },
    });
    if (sections.length === 0) return [];
    const memberships = await this.prisma.db.chatMember.findMany({
      where: {
        organizationId,
        userId,
        channelId: {
          in: sections.flatMap((section) =>
            section.items.map((item) => item.channelId),
          ),
        },
      },
      select: { channelId: true },
    });
    const allowed = new Set(memberships.map((row) => row.channelId));
    return sections.map((section) => ({
      id: section.id,
      name: section.name,
      position: section.position,
      channelIds: section.items
        .map((item) => item.channelId)
        .filter((channelId) => allowed.has(channelId)),
    }));
  }

  async listSections(organizationId: string, userId: string) {
    return { sections: await this.sectionsShape(organizationId, userId) };
  }

  private async ownedSectionOrThrow(
    organizationId: string,
    userId: string,
    sectionId: string,
  ) {
    const section = await this.prisma.db.chatSection.findFirst({
      where: { id: sectionId, organizationId, userId },
    });
    if (!section) throw new NotFoundException('Section not found');
    return section;
  }

  async createSection(
    organizationId: string,
    userId: string,
    rawName: string,
  ) {
    const name = (rawName ?? '').trim();
    if (!name) throw new BadRequestException('Section name is required');
    if (name.length > 60) throw new BadRequestException('Section name is too long');
    const count = await this.prisma.db.chatSection.count({
      where: { organizationId, userId },
    });
    if (count >= 20) throw new BadRequestException('You can have up to 20 sections');
    const created = await this.prisma.db.chatSection.create({
      data: { organizationId, userId, name, position: count },
    });
    return {
      id: created.id,
      name: created.name,
      position: created.position,
      channelIds: [],
    };
  }

  async renameSection(
    organizationId: string,
    userId: string,
    sectionId: string,
    rawName: string,
  ) {
    await this.ownedSectionOrThrow(organizationId, userId, sectionId);
    const name = (rawName ?? '').trim();
    if (!name) throw new BadRequestException('Section name is required');
    if (name.length > 60) throw new BadRequestException('Section name is too long');
    await this.prisma.db.chatSection.update({
      where: { id: sectionId },
      data: { name },
    });
    return this.listSections(organizationId, userId);
  }

  async deleteSection(
    organizationId: string,
    userId: string,
    sectionId: string,
  ) {
    const result = await this.prisma.db.chatSection.deleteMany({
      where: { id: sectionId, organizationId, userId },
    });
    if (result.count === 0) throw new NotFoundException('Section not found');
    return this.listSections(organizationId, userId);
  }

  async addSectionChannel(
    organizationId: string,
    userId: string,
    sectionId: string,
    channelId: string,
  ) {
    await this.ownedSectionOrThrow(organizationId, userId, sectionId);
    await this.membershipOrThrow(organizationId, userId, channelId);
    const count = await this.prisma.db.chatSectionItem.count({
      where: { sectionId },
    });
    await this.prisma.db.chatSectionItem.upsert({
      where: { sectionId_channelId: { sectionId, channelId } },
      update: {},
      create: { sectionId, organizationId, channelId, position: count },
    });
    return this.listSections(organizationId, userId);
  }

  async removeSectionChannel(
    organizationId: string,
    userId: string,
    sectionId: string,
    channelId: string,
  ) {
    await this.ownedSectionOrThrow(organizationId, userId, sectionId);
    await this.prisma.db.chatSectionItem.deleteMany({
      where: { sectionId, organizationId, channelId },
    });
    return this.listSections(organizationId, userId);
  }

  /**
   * Layer 8 — turn a chat message (or a thread reply) into a Note. The note
   * carries the message body, the author/channel context and any list lines
   * as a checklist. The original message stays untouched; the event records
   * the link for anyone reviewing the chat.
   */
  async createNoteFromMessage(
    organizationId: string,
    userId: string,
    messageId: string,
  ) {
    const message = await this.prisma.db.chatMessage.findFirst({
      where: { id: messageId, organizationId },
    });
    if (!message) throw new NotFoundException('Message not found');
    const membership = await this.membershipOrThrow(
      organizationId,
      userId,
      message.channelId,
    );
    if (message.deletedAt) throw new BadRequestException('Message was deleted');
    const channel = membership.channel;
    const author = message.authorId
      ? await this.prisma.db.user.findUnique({
          where: { id: message.authorId },
          select: { name: true },
        })
      : null;
    const lines = message.body.split('\n').map((line) => line.trim());
    const firstLine = lines.find(Boolean) ?? 'Chat message';
    const checklistItems = lines
      .filter((line) => /^([-*•]|\d+[.)])\s+/.test(line))
      .map((line) => line.replace(/^([-*•]|\d+[.)])\s+/, '').trim())
      .filter(Boolean)
      .map((text) => ({ text }));
    const channelLabel =
      channel.type === 'CHANNEL' ? `#${channel.name ?? 'channel'}` : 'a direct message';
    const content = `From ${channelLabel} — ${author?.name ?? 'HisaFlow'}:\n\n${message.body}\n\nOpen the conversation: /chat?c=${channel.id}`;
    const note = await this.notes.create(organizationId, userId, {
      title: firstLine.slice(0, 80),
      content,
      ...(checklistItems.length > 0 ? { checklistItems } : {}),
    });
    await this.recordAndPublish(organizationId, channel.id, 'message.note_created', {
      channelId: channel.id,
      messageId,
      noteId: note.id,
      userId,
    });
    return { noteId: note.id, title: note.title };
  }

  async sendMessage(
    organizationId: string,
    userId: string,
    channelId: string,
    dto: SendChatMessageDto,
  ) {
    const membership = await this.membershipOrThrow(
      organizationId,
      userId,
      channelId,
    );
    const channel = membership.channel;
    if (channel.archivedAt) {
      throw new BadRequestException('This channel is archived');
    }
    if (channel.systemKey === 'alerts') {
      throw new BadRequestException('This channel is read-only');
    }
    const body = dto.body.trim();
    if (!body) throw new BadRequestException('Message cannot be empty');
    if (body.length > BODY_MAX) {
      throw new BadRequestException(
        `Message cannot exceed ${BODY_MAX} characters`,
      );
    }

    if (dto.clientMessageId) {
      const existing = await this.prisma.db.chatMessage.findFirst({
        where: {
          organizationId,
          channelId,
          authorId: userId,
          clientMessageId: dto.clientMessageId,
        },
      });
      if (existing) {
        const [view] = await this.hydrateMessages(organizationId, userId, [
          existing,
        ]);
        return view;
      }
    }

    const userLimited = await this.hitSendRateLimit(
      `user:${organizationId}:${userId}`,
      30,
    );
    const orgLimited = await this.hitSendRateLimit(`org:${organizationId}`, 120);
    if (userLimited || orgLimited) {
      throw new HttpException(
        'You are sending messages too quickly. Please slow down for a minute.',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    let rootId: string | null = null;
    let rootAuthorId: string | null = null;
    if (dto.threadRootId) {
      const root = await this.prisma.db.chatMessage.findFirst({
        where: { id: dto.threadRootId, organizationId, channelId },
      });
      if (!root) throw new NotFoundException('Message not found');
      rootId = root.threadRootId ?? root.id;
      if (root.threadRootId) {
        const top = await this.prisma.db.chatMessage.findFirst({
          where: { id: rootId, organizationId, channelId },
          select: { authorId: true },
        });
        rootAuthorId = top?.authorId ?? null;
      } else {
        rootAuthorId = root.authorId;
      }
    }

    const requestedMentions = [...new Set(dto.mentionUserIds ?? [])].filter(
      (id) => id !== userId,
    );
    let mentionUserIds: string[] = [];
    if (requestedMentions.length > 0) {
      const members = await this.prisma.db.chatMember.findMany({
        where: { channelId, userId: { in: requestedMentions } },
        select: { userId: true },
      });
      const allowed = new Set(members.map((member) => member.userId));
      mentionUserIds = requestedMentions.filter((id) => allowed.has(id));
    }
    const mentionsChannel = Boolean(
      channel.allowChannelMention &&
        (dto.mentionsChannel || /(^|\s)@channel\b/i.test(body)),
    );

    const { message, event } = await this.prisma.db.$transaction(async (tx) => {
      const seqRow = await tx.chatChannel.update({
        where: { id: channelId },
        data: { nextSeq: { increment: 1 } },
        select: { nextSeq: true },
      });
      const seq = seqRow.nextSeq;
      const created = await tx.chatMessage.create({
        data: {
          organizationId,
          channelId,
          authorId: userId,
          seq,
          body,
          threadRootId: rootId,
          alsoSentToChannel: Boolean(dto.alsoSendToChannel),
          mentionsChannel,
          clientMessageId: dto.clientMessageId ?? null,
          mentions: mentionUserIds.length
            ? {
                create: mentionUserIds.map((mentionedUserId) => ({
                  organizationId,
                  userId: mentionedUserId,
                })),
              }
            : undefined,
        },
      });

      const attachmentIds = [...new Set(dto.attachmentIds ?? [])];
      if (attachmentIds.length > 0) {
        const linked = await tx.chatAttachment.updateMany({
          where: {
            id: { in: attachmentIds },
            organizationId,
            uploaderId: userId,
            messageId: null,
            createdAt: { gte: new Date(Date.now() - 60 * 60 * 1000) },
          },
          data: { messageId: created.id },
        });
        if (linked.count !== attachmentIds.length) {
          throw new BadRequestException(
            'One or more attachments are not available',
          );
        }
      }

      const linkedRecords = [
        ...new Map(
          (dto.linkedRecords ?? [])
            .filter((link) => link && link.recordKind && link.recordId)
            .map((link) => [
              `${link.recordKind}:${link.recordId.trim()}`,
              { recordKind: link.recordKind, recordId: link.recordId.trim() },
            ]),
        ).values(),
      ].slice(0, 10);
      if (linkedRecords.length > 0) {
        await tx.chatLinkedRecord.createMany({
          data: linkedRecords.map((link) => ({
            organizationId,
            messageId: created.id,
            recordKind: link.recordKind,
            recordId: link.recordId,
          })),
        });
      }

      if (rootId) {
        await tx.chatMessage.update({
          where: { id: rootId },
          data: { replyCount: { increment: 1 }, lastReplyAt: new Date() },
        });
        const followIds = [...new Set(
          [userId, rootAuthorId, ...mentionUserIds].filter(Boolean) as string[],
        )];
        await tx.chatThreadFollow.createMany({
          data: followIds.map((followUserId) => ({
            organizationId,
            threadRootId: rootId,
            userId: followUserId,
          })),
          skipDuplicates: true,
        });
      }

      await tx.chatMember.update({
        where: { channelId_userId: { channelId, userId } },
        data: { lastReadSeq: seq },
      });

      const eventRow = await tx.chatEvent.create({
        data: {
          organizationId,
          channelId,
          type: 'message.created',
          payload: {
            channelId,
            messageId: created.id,
            seq,
            threadRootId: rootId,
            authorId: userId,
            mentionUserIds,
            mentionsChannel,
          },
        },
      });
      return { message: created, event: eventRow };
    });

    await this.publishEvent({
      id: event.id,
      organizationId: event.organizationId,
      channelId: event.channelId,
      type: event.type,
      payload: event.payload as Record<string, unknown>,
      createdAt: event.createdAt,
    });
    await this.dispatchPush(
      organizationId,
      channel,
      userId,
      body,
      mentionUserIds,
      mentionsChannel,
      rootId,
    );
    const [view] = await this.hydrateMessages(organizationId, userId, [message]);
    return view;
  }

  async editMessage(
    organizationId: string,
    userId: string,
    messageId: string,
    dto: EditChatMessageDto,
  ) {
    const message = await this.prisma.db.chatMessage.findFirst({
      where: { id: messageId, organizationId },
    });
    if (!message) throw new NotFoundException('Message not found');
    if (message.deletedAt) {
      throw new BadRequestException('Message was deleted');
    }
    if (message.authorId !== userId) {
      throw new ForbiddenException('You can only edit your own message');
    }
    const membership = await this.membershipOrThrow(
      organizationId,
      userId,
      message.channelId,
    );
    const body = dto.body.trim();
    if (!body) throw new BadRequestException('Message cannot be empty');
    if (body.length > BODY_MAX) {
      throw new BadRequestException(`Message cannot exceed ${BODY_MAX} characters`);
    }

    let mentionUserIds: string[] | undefined;
    if (dto.mentionUserIds !== undefined) {
      const requested = [...new Set(dto.mentionUserIds)].filter(
        (id) => id !== userId,
      );
      const members = requested.length
        ? await this.prisma.db.chatMember.findMany({
            where: { channelId: message.channelId, userId: { in: requested } },
            select: { userId: true },
          })
        : [];
      const allowed = new Set(members.map((member) => member.userId));
      mentionUserIds = requested.filter((id) => allowed.has(id));
    }
    const mentionsChannel =
      dto.mentionsChannel === undefined
        ? message.mentionsChannel
        : Boolean(membership.channel.allowChannelMention && dto.mentionsChannel);

    const event = await this.prisma.db.$transaction(async (tx) => {
      await tx.chatMessage.update({
        where: { id: messageId },
        data: {
          body,
          editedAt: new Date(),
          mentionsChannel,
          ...(mentionUserIds !== undefined
            ? {
                mentions: {
                  deleteMany: {},
                  create: mentionUserIds.map((mentionedUserId) => ({
                    organizationId,
                    userId: mentionedUserId,
                  })),
                },
              }
            : {}),
        },
      });
      return tx.chatEvent.create({
        data: {
          organizationId,
          channelId: message.channelId,
          type: 'message.updated',
          payload: {
            channelId: message.channelId,
            messageId,
            seq: message.seq,
          },
        },
      });
    });

    const updated = await this.prisma.db.chatMessage.findUniqueOrThrow({
      where: { id: messageId },
    });
    await this.publishEvent({
      id: event.id,
      organizationId,
      channelId: message.channelId,
      type: 'message.updated',
      payload: { channelId: message.channelId, messageId, seq: message.seq },
      createdAt: event.createdAt,
    });
    const [view] = await this.hydrateMessages(organizationId, userId, [updated]);
    return view;
  }

  async deleteMessage(organizationId: string, userId: string, messageId: string) {
    const message = await this.prisma.db.chatMessage.findFirst({
      where: { id: messageId, organizationId },
    });
    if (!message) throw new NotFoundException('Message not found');
    const membership = await this.membershipOrThrow(
      organizationId,
      userId,
      message.channelId,
    );
    const orgMembership = await this.getOrgMembership(organizationId, userId);
    const canModerate =
      orgMembership.role === 'OWNER' || orgMembership.role === 'MANAGER';
    if (message.authorId !== userId && !canModerate) {
      throw new ForbiddenException('You cannot delete this message');
    }

    if (!message.deletedAt) {
      const event = await this.prisma.db.$transaction(async (tx) => {
        await tx.chatMessage.update({
          where: { id: messageId },
          data: { deletedAt: new Date() },
        });
        return tx.chatEvent.create({
          data: {
            organizationId,
            channelId: message.channelId,
            type: 'message.deleted',
            payload: {
              channelId: message.channelId,
              messageId,
              seq: message.seq,
            },
          },
        });
      });
      await this.publishEvent({
        id: event.id,
        organizationId,
        channelId: message.channelId,
        type: 'message.deleted',
        payload: { channelId: message.channelId, messageId, seq: message.seq },
        createdAt: event.createdAt,
      });
    }

    const updated = await this.prisma.db.chatMessage.findUniqueOrThrow({
      where: { id: messageId },
    });
    const [view] = await this.hydrateMessages(organizationId, userId, [updated]);
    return view;
  }

  async markRead(
    organizationId: string,
    userId: string,
    channelId: string,
    seq: number,
  ) {
    const membership = await this.membershipOrThrow(
      organizationId,
      userId,
      channelId,
    );
    const maxSeq = Math.max(0, Math.min(seq, membership.channel.nextSeq));
    let lastReadSeq = membership.lastReadSeq;
    if (maxSeq > membership.lastReadSeq) {
      const updated = await this.prisma.db.chatMember.update({
        where: { channelId_userId: { channelId, userId } },
        data: { lastReadSeq: maxSeq },
        select: { lastReadSeq: true },
      });
      lastReadSeq = updated.lastReadSeq;
      const event = await this.recordEvent(organizationId, channelId, 'read', {
        channelId,
        userId,
        lastReadSeq,
      });
      if (event) await this.publishEvent(event);
    }
    const followedRootIds = await this.followedRootIds(organizationId, userId);
    const unreadCount = await this.unreadCount(
      organizationId,
      channelId,
      userId,
      lastReadSeq,
      followedRootIds,
      membership.channel.type === ChatChannelType.GROUP_DM
        ? membership.joinedAt
        : undefined,
    );
    return { lastReadSeq, unreadCount };
  }

  // ── Organisation retention (Layer 9) ───────────────────────────────────────

  async getRetention(organizationId: string) {
    const setting = await this.prisma.db.chatRetentionSetting.findUnique({
      where: { organizationId },
    });
    return { retentionDays: setting?.retentionDays ?? null };
  }

  async updateRetention(
    organizationId: string,
    userId: string,
    dto: ChatRetentionDto,
  ) {
    const membership = await this.getOrgMembership(organizationId, userId);
    if (membership.role !== 'OWNER') {
      throw new ForbiddenException('Only an owner can change chat retention');
    }
    const days = dto.retentionDays ?? null;
    if (days !== null && (!Number.isInteger(days) || days < 1 || days > 3650)) {
      throw new BadRequestException('Retention must be between 1 and 3650 days, or null');
    }
    const saved = await this.prisma.db.chatRetentionSetting.upsert({
      where: { organizationId },
      update: { retentionDays: days, updatedById: userId },
      create: { organizationId, retentionDays: days, updatedById: userId },
    });
    return { retentionDays: saved.retentionDays };
  }

  /**
   * Deletes messages (and their thread replies via the self-relation cascade,
   * plus old ChatEvent rows) older than the organisation's retention window.
   * Returns how many top-level rows were deleted. Attachments of removed
   * messages become orphaned (visible only to their uploader) — documented.
   */
  async pruneExpiredMessages(
    organizationId: string,
    now: Date = new Date(),
  ): Promise<number> {
    const setting = await this.prisma.db.chatRetentionSetting.findUnique({
      where: { organizationId },
    });
    if (!setting?.retentionDays) return 0;
    const cutoff = new Date(
      now.getTime() - setting.retentionDays * 24 * 60 * 60 * 1000,
    );
    const deleted = await this.prisma.db.chatMessage.deleteMany({
      where: { organizationId, createdAt: { lt: cutoff } },
    });
    await this.prisma.db.chatEvent
      .deleteMany({ where: { organizationId, createdAt: { lt: cutoff } } })
      .catch(() => undefined);
    return deleted.count;
  }

  private readonly lastRetentionSweep = new Map<string, number>();

  private async maybeSweepRetention(organizationId: string): Promise<void> {
    const last = this.lastRetentionSweep.get(organizationId) ?? 0;
    if (Date.now() - last < 60 * 60 * 1000) return;
    this.lastRetentionSweep.set(organizationId, Date.now());
    try {
      await this.pruneExpiredMessages(organizationId);
    } catch {
      // Retention sweep is best-effort and must not fail a chat list request.
    }
  }

  // ── Quiet hours / notification preferences (Layer 9) ──────────────────────

  async getPreferences(organizationId: string, userId: string) {
    const pref = await this.prisma.db.chatUserPreference.findUnique({
      where: { organizationId_userId: { organizationId, userId } },
    });
    return pref
      ? {
          quietStart: pref.quietStart,
          quietEnd: pref.quietEnd,
          previewsOff: pref.previewsOff,
        }
      : { quietStart: null as number | null, quietEnd: null as number | null, previewsOff: false };
  }

  async updatePreferences(
    organizationId: string,
    userId: string,
    dto: ChatPreferencesDto,
  ) {
    const current = await this.getPreferences(organizationId, userId);
    const quietStart =
      dto.quietStart !== undefined ? dto.quietStart : current.quietStart;
    const quietEnd = dto.quietEnd !== undefined ? dto.quietEnd : current.quietEnd;
    if ((quietStart == null) !== (quietEnd == null)) {
      throw new BadRequestException(
        'Set both quiet-hours start and end, or neither',
      );
    }
    if (quietStart != null && quietEnd != null && quietStart === quietEnd) {
      throw new BadRequestException('Quiet hours start and end must differ');
    }
    const previewsOff =
      dto.previewsOff !== undefined ? dto.previewsOff : current.previewsOff;
    const saved = await this.prisma.db.chatUserPreference.upsert({
      where: { organizationId_userId: { organizationId, userId } },
      update: { quietStart, quietEnd, previewsOff },
      create: { organizationId, userId, quietStart, quietEnd, previewsOff },
    });
    return {
      quietStart: saved.quietStart,
      quietEnd: saved.quietEnd,
      previewsOff: saved.previewsOff,
    };
  }

  // ── Typing / presence (Layer 2) ───────────────────────────────────────────

  // ── Conversation depth (Layer 4) ─────────────────────────────────────────

  async toggleReaction(
    organizationId: string,
    userId: string,
    messageId: string,
    emoji: string,
  ) {
    const message = await this.prisma.db.chatMessage.findFirst({
      where: { id: messageId, organizationId },
    });
    if (!message) throw new NotFoundException('Message not found');
    await this.membershipOrThrow(organizationId, userId, message.channelId);
    if (message.deletedAt) {
      throw new BadRequestException('Message was deleted');
    }
    const cleanEmoji = emoji.trim().slice(0, 32);
    if (!cleanEmoji) throw new BadRequestException('Emoji is required');
    const existing = await this.prisma.db.chatReaction.findUnique({
      where: {
        messageId_userId_emoji: { messageId, userId, emoji: cleanEmoji },
      },
    });
    let active: boolean;
    if (existing) {
      await this.prisma.db.chatReaction.delete({ where: { id: existing.id } });
      active = false;
    } else {
      await this.prisma.db.chatReaction.create({
        data: { organizationId, messageId, userId, emoji: cleanEmoji },
      });
      active = true;
    }
    await this.recordAndPublish(organizationId, message.channelId, 'reaction.updated', {
      channelId: message.channelId,
      messageId,
      seq: message.seq,
      userId,
      emoji: cleanEmoji,
      active,
    });
    return { messageId, emoji: cleanEmoji, active };
  }

  async toggleSave(organizationId: string, userId: string, messageId: string) {
    const message = await this.prisma.db.chatMessage.findFirst({
      where: { id: messageId, organizationId },
    });
    if (!message) throw new NotFoundException('Message not found');
    await this.membershipOrThrow(organizationId, userId, message.channelId);
    if (message.deletedAt) {
      throw new BadRequestException('Message was deleted');
    }
    const existing = await this.prisma.db.chatSavedMessage.findUnique({
      where: { messageId_userId: { messageId, userId } },
    });
    if (existing) {
      await this.prisma.db.chatSavedMessage.delete({ where: { id: existing.id } });
      return { messageId, saved: false };
    }
    await this.prisma.db.chatSavedMessage.create({
      data: { organizationId, messageId, userId },
    });
    return { messageId, saved: true };
  }

  async togglePin(organizationId: string, userId: string, messageId: string) {
    const message = await this.prisma.db.chatMessage.findFirst({
      where: { id: messageId, organizationId },
    });
    if (!message) throw new NotFoundException('Message not found');
    await this.membershipOrThrow(organizationId, userId, message.channelId);
    if (message.deletedAt) throw new BadRequestException('Message was deleted');
    if (message.threadRootId) {
      throw new BadRequestException('Only a top-level message can be pinned');
    }
    const existing = await this.prisma.db.chatPin.findUnique({
      where: {
        channelId_messageId: {
          channelId: message.channelId,
          messageId,
        },
      },
    });
    let pinned: boolean;
    if (existing) {
      await this.prisma.db.chatPin.delete({ where: { id: existing.id } });
      pinned = false;
    } else {
      await this.prisma.db.chatPin.create({
        data: {
          organizationId,
          channelId: message.channelId,
          messageId,
          createdById: userId,
        },
      });
      pinned = true;
    }
    await this.recordAndPublish(organizationId, message.channelId, 'message.pin', {
      channelId: message.channelId,
      messageId,
      seq: message.seq,
      pinned,
    });
    return { messageId, pinned };
  }

  async updateMySettings(
    organizationId: string,
    userId: string,
    channelId: string,
    dto: ChatMemberSettingsDto,
  ) {
    const membership = await this.membershipOrThrow(
      organizationId,
      userId,
      channelId,
    );
    const data: Prisma.ChatMemberUpdateInput = {};
    if (dto.notificationLevel !== undefined) {
      data.notificationLevel = dto.notificationLevel;
    }
    if (dto.mutedUntil !== undefined) {
      if (dto.mutedUntil === null) {
        data.mutedUntil = null;
      } else {
        const date = new Date(dto.mutedUntil);
        if (Number.isNaN(date.getTime())) {
          throw new BadRequestException('Invalid mute expiry');
        }
        data.mutedUntil = date;
      }
    }
    if (dto.pinned !== undefined) {
      data.pinnedAt = dto.pinned
        ? (membership.pinnedAt ?? new Date())
        : null;
    }
    if (dto.closed !== undefined) {
      data.closedAt = dto.closed ? (membership.closedAt ?? new Date()) : null;
    }
    await this.prisma.db.chatMember.update({
      where: { channelId_userId: { channelId, userId } },
      data,
    });
    return this.getChannel(organizationId, userId, channelId);
  }

  async updateChannel(
    organizationId: string,
    userId: string,
    channelId: string,
    dto: UpdateChatChannelDto,
  ) {
    const membership = await this.membershipOrThrow(
      organizationId,
      userId,
      channelId,
    );
    await this.assertCanManageChat(organizationId, userId);
    const channel = membership.channel;
    if (channel.systemKey) {
      const orgMembership = await this.getOrgMembership(organizationId, userId);
      if (orgMembership.role !== 'OWNER') {
        throw new ForbiddenException('Only an owner can change this system channel');
      }
    }
    const data: Prisma.ChatChannelUpdateInput = {};
    if (dto.name !== undefined) {
      const name = dto.name.trim().replace(/^#+/, '');
      if (!name) throw new BadRequestException('Channel name is required');
      data.name = name;
    }
    if (dto.topic !== undefined) data.topic = dto.topic?.trim() || null;
    if (dto.visibility !== undefined && !channel.systemKey) {
      data.visibility = dto.visibility;
    }
    if (dto.allowChannelMention !== undefined) {
      data.allowChannelMention = dto.allowChannelMention;
    }
    await this.prisma.db.chatChannel.update({ where: { id: channelId }, data });
    await this.recordAndPublish(organizationId, channelId, 'channel.updated', {
      channelId,
    });
    return this.getChannel(organizationId, userId, channelId);
  }

  async setChannelArchived(
    organizationId: string,
    userId: string,
    channelId: string,
    archived: boolean,
  ) {
    await this.assertCanManageChat(organizationId, userId);
    const channel = await this.prisma.db.chatChannel.findFirst({
      where: { id: channelId, organizationId },
    });
    if (!channel) throw new NotFoundException('Chat not found');
    if (channel.systemKey) {
      throw new BadRequestException('System channels cannot be archived');
    }
    await this.prisma.db.chatChannel.update({
      where: { id: channelId },
      data: { archivedAt: archived ? new Date() : null },
    });
    await this.recordAndPublish(organizationId, channelId, 'channel.archived', {
      channelId,
      archived,
    });
    return { channelId, archived };
  }

  async addMembers(
    organizationId: string,
    userId: string,
    channelId: string,
    userIds: string[],
  ) {
    const membership = await this.membershipOrThrow(
      organizationId,
      userId,
      channelId,
    );
    const channel = membership.channel;
    if (channel.type === ChatChannelType.DM) {
      throw new BadRequestException('A 1:1 chat cannot add members');
    }
    if (channel.type === ChatChannelType.CHANNEL) {
      await this.assertCanManageChat(organizationId, userId);
    }
    const targets = [...new Set(userIds)].filter(Boolean);
    if (targets.length === 0) throw new BadRequestException('Choose at least one person');
    await this.assertOrgMembers(organizationId, targets);

    const existing = await this.prisma.db.chatMember.findMany({
      where: { channelId, userId: { in: targets } },
      select: { userId: true },
    });
    const existingIds = new Set(existing.map((row) => row.userId));
    const added = targets.filter((id) => !existingIds.has(id));
    if (added.length > 0) {
      await this.prisma.db.chatMember.createMany({
        data: added.map((id) => ({ organizationId, channelId, userId: id })),
        skipDuplicates: true,
      });
      for (const id of added) {
        await this.recordAndPublish(organizationId, channelId, 'member.added', {
          channelId,
          userId: id,
        });
      }
    }
    return this.getChannel(organizationId, userId, channelId);
  }

  async publishTyping(
    organizationId: string,
    userId: string,
    channelId: string,
  ) {
    await this.membershipOrThrow(organizationId, userId, channelId);
    const user = await this.prisma.db.user.findUnique({
      where: { id: userId },
      select: { name: true },
    });
    await this.realtime.publish({
      id: 0,
      organizationId,
      channelId,
      type: 'typing',
      payload: {
        channelId,
        userId,
        name: user?.name ?? null,
        at: Date.now(),
      },
      createdAt: new Date(),
    });
    return { ok: true };
  }

  async updatePresence(
    organizationId: string,
    userId: string,
    visible: boolean,
    activeChatId?: string,
  ) {
    const now = new Date();
    let channelId: string | null = null;
    if (activeChatId) {
      const member = await this.prisma.db.chatMember.findFirst({
        where: { organizationId, userId, channelId: activeChatId },
        select: { channelId: true },
      });
      channelId = member?.channelId ?? null;
    }
    await this.prisma.db.chatPresence.upsert({
      where: { organizationId_userId: { organizationId, userId } },
      update: { visible, activeChatId: channelId, lastSeenAt: now },
      create: { organizationId, userId, visible, activeChatId: channelId, lastSeenAt: now },
    });
    await this.prisma.db.chatMember.updateMany({
      where: { organizationId, userId },
      data: { lastSeenAt: now },
    });
    if (channelId) {
      await this.realtime.publish({
        id: 0,
        organizationId,
        channelId,
        type: 'presence',
        payload: {
          channelId,
          userId,
          visible,
          lastSeenAt: now.toISOString(),
        },
        createdAt: now,
      });
    }
    return { ok: true, visible, lastSeenAt: now.toISOString() };
  }

  /**
   * Layer 5 — per-user push fan-out. Rules:
   *  - never push to someone whose app is open and visible right now;
   *  - DM/group DM: notify by default; channel: notify only for small channels
   *    unless the member level is DEFAULT/FOCUSED (channels > 8 default to
   *    mentions only);
   *  - @mentions notify unless notifications are DISABLED;
   *  - a muted chat only notifies for a direct mention (or @channel when the
   *    channel allows it);
   *  - one grouped notification per chat via the `chat-<channelId>` tag;
   *  - DM previews never include the message text (lock-screen privacy).
   */
  private async dispatchPush(
    organizationId: string,
    channel: ChatChannel,
    authorId: string,
    body: string,
    mentionUserIds: string[],
    mentionsChannel: boolean,
    threadRootId: string | null,
  ): Promise<void> {
    try {
      const members = await this.prisma.db.chatMember.findMany({
        where: { channelId: channel.id },
        select: { userId: true, notificationLevel: true, mutedUntil: true },
      });
      if (members.length === 0) return;
      const memberIds = members.map((member) => member.userId);
      const mentionedUsers = new Set(mentionUserIds);
      const now = Date.now();
      const presence = await this.prisma.db.chatPresence.findMany({
        where: { organizationId, userId: { in: memberIds } },
        select: { userId: true, visible: true, lastSeenAt: true },
      });
      const visibleNow = new Set(
        presence
          .filter(
            (row) =>
              row.visible && now - new Date(row.lastSeenAt).getTime() < 45_000,
          )
          .map((row) => row.userId),
      );
      const follows = threadRootId
        ? await this.prisma.db.chatThreadFollow.findMany({
            where: {
              organizationId,
              threadRootId,
              userId: { in: memberIds },
            },
            select: { userId: true },
          })
        : [];
      const followed = new Set(follows.map((row) => row.userId));
      const isDm = channel.type !== ChatChannelType.CHANNEL;
      const isBigChannel =
        channel.type === ChatChannelType.CHANNEL && members.length > 8;
      const recipients: string[] = [];
      const preferences = await this.prisma.db.chatUserPreference.findMany({
        where: { organizationId, userId: { in: memberIds } },
      });
      const prefsById = new Map(preferences.map((pref) => [pref.userId, pref]));

      for (const member of members) {
        if (member.userId === authorId) continue;
        if (visibleNow.has(member.userId)) continue;
        if (member.notificationLevel === 'DISABLED') continue;

        const directMention = mentionedUsers.has(member.userId);
        const channelMention = mentionsChannel && channel.allowChannelMention;
        const mentioned = directMention || channelMention;
        const followHit = threadRootId ? followed.has(member.userId) : false;
        const level =
          member.notificationLevel === 'DEFAULT' && isBigChannel
            ? 'MENTIONS_ONLY'
            : member.notificationLevel;
        let notify =
          level === 'MENTIONS_ONLY'
            ? mentioned
            : level === 'FOCUSED'
              ? isDm || mentioned || followHit
              : isDm || mentioned || followHit || channel.type === 'CHANNEL';

        const muted =
          Boolean(member.mutedUntil) &&
          new Date(member.mutedUntil as Date).getTime() > now;
        if (muted) {
          notify = directMention || channelMention;
        }
        if (notify) {
          const pref = prefsById.get(member.userId);
          if (pref && isQuietTime(new Date(now), pref.quietStart, pref.quietEnd)) {
            continue;
          }
          recipients.push(member.userId);
        }
      }
      if (recipients.length === 0) return;

      const author = await this.prisma.db.user.findUnique({
        where: { id: authorId },
        select: { name: true },
      });
      const authorName = author?.name ?? 'A teammate';
      const title = isDm ? authorName : `#${channel.name ?? 'channel'}`;
      const preview = isDm
        ? `New message from ${authorName}`
        : `${authorName}: ${body.replace(/\s+/g, ' ').slice(0, 140)}`;
      const previewRecipients = recipients.filter(
        (id) => !prefsById.get(id)?.previewsOff,
      );
      const hiddenPreviewRecipients = recipients.filter(
        (id) => prefsById.get(id)?.previewsOff,
      );
      const base = {
        title,
        url: `/chat?c=${channel.id}`,
        tag: `chat-${channel.id}`,
      };
      if (previewRecipients.length > 0) {
        await this.notifications.sendPushToUsers(previewRecipients, {
          ...base,
          body: preview,
        });
      }
      if (hiddenPreviewRecipients.length > 0) {
        await this.notifications.sendPushToUsers(hiddenPreviewRecipients, {
          ...base,
          body: isDm ? preview : `New message in #${channel.name ?? 'channel'}`,
        });
      }
    } catch {
      // Push is best-effort and must never fail the message send.
    }
  }

  private async recordEvent(
    organizationId: string,
    channelId: string | null,
    type: string,
    payload: Record<string, unknown>,
  ): Promise<ChatEventEnvelope | null> {
    const event = await this.prisma.db.chatEvent.create({
      data: { organizationId, channelId, type, payload: payload as Prisma.InputJsonValue },
    });
    return {
      id: event.id,
      organizationId: event.organizationId,
      channelId: event.channelId,
      type: event.type,
      payload,
      createdAt: event.createdAt,
    };
  }

  private async recordAndPublish(
    organizationId: string,
    channelId: string | null,
    type: string,
    payload: Record<string, unknown>,
  ): Promise<ChatEventEnvelope | null> {
    const event = await this.recordEvent(
      organizationId,
      channelId,
      type,
      payload,
    );
    if (event) await this.publishEvent(event);
    return event;
  }

  private async publishEvent(event: ChatEventEnvelope): Promise<void> {
    await this.realtime.publish(event);
  }
}
