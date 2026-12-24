import { INestApplication } from '@nestjs/common';
import { PrismaService } from '../src/infrastructure/prisma.service';
import { AlertsService } from '../src/modules/alerts/alerts.service';
import { ChatService } from '../src/modules/chat/chat.service';
import { baseUrl, createE2eApp, request, truncateAll } from './utils/e2e-app';

/**
 * Team Chat end-to-end checks against real Postgres: feature flag, Team tier
 * gate, membership permissions, idempotent send, unread/read, threads and
 * cross-organisation isolation. All API calls go through the real guards.
 */
describe('Team Chat (e2e, real Postgres)', () => {
  let app: INestApplication;
  let prisma: PrismaService;

  beforeAll(async () => {
    app = await createE2eApp();
    prisma = app.get(PrismaService);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await truncateAll(prisma);
  });

  async function enableChat() {
    await prisma.db.featureFlag.create({
      data: {
        key: 'team_chat',
        scope: 'GLOBAL',
        scopeValue: '',
        enabled: true,
        rolloutPct: 100,
      },
    });
  }

  type Role = 'OWNER' | 'MANAGER' | 'STAFF';

  async function seedOrg(label: string, roles: Role[]) {
    const org = await prisma.db.organization.create({
      data: { name: label, businessType: 'DUKA' },
    });
    const users: Array<{ id: string; name: string | null }> = [];
    for (let i = 0; i < roles.length; i++) {
      const user = await prisma.db.user.create({
        data: { clerkId: `${label}-${i}`, name: `${label} User ${i}` },
      });
      await prisma.db.orgMembership.create({
        data: { organizationId: org.id, userId: user.id, role: roles[i] },
      });
      users.push({ id: user.id, name: user.name });
    }
    return { org, users, owner: users[0] };
  }

  function call(
    orgId: string,
    userId: string,
    path: string,
    options: { method?: string; body?: unknown } = {},
  ) {
    return request(app, path, {
      method: options.method,
      body: options.body,
      orgId,
      userId,
    });
  }

  async function createChannel(
    orgId: string,
    userId: string,
    body: Record<string, unknown>,
  ) {
    return call(orgId, userId, '/chat/channels', { method: 'POST', body });
  }

  it('keeps chat dark until the team_chat flag is on, then provisions #general', async () => {
    const { org, owner } = await seedOrg('Flag', ['OWNER']);

    const off = await call(org.id, owner.id, '/chat/availability');
    expect(off.status).toBe(200);
    expect(off.body).toMatchObject({
      userId: owner.id,
      enabled: false,
      tierAllowed: true,
      canManageChat: true,
    });
    const blocked = await call(org.id, owner.id, '/chat/chats');
    expect(blocked.status).toBe(403);

    await enableChat();

    const on = await call(org.id, owner.id, '/chat/availability');
    expect(on.body).toMatchObject({
      enabled: true,
      tierAllowed: true,
      canManageChat: true,
    });
    const list = await call(org.id, owner.id, '/chat/chats');
    expect(list.status).toBe(200);
    expect(
      list.body.chats.find((chat: { systemKey: string | null }) => chat.systemKey === 'general'),
    ).toMatchObject({
      name: 'general',
      systemKey: 'general',
      unreadCount: 0,
      mentionCount: 0,
    });
    expect(
      list.body.chats.some((chat: { systemKey: string | null }) => chat.systemKey === 'alerts'),
    ).toBe(true);
  });

  it('lets permitted members create channels, hides private channels and lets staff join public ones', async () => {
    await enableChat();
    const { org, users } = await seedOrg('Channels', [
      'OWNER',
      'MANAGER',
      'STAFF',
      'STAFF',
    ]);
    const [owner, manager, staff, outsider] = users;

    const denied = await createChannel(org.id, staff.id, { name: 'ops' });
    expect(denied.status).toBe(403);
    expect(denied.body.message).toMatch(/Insufficient permissions/i);

    const created = await createChannel(org.id, owner.id, {
      name: 'Ops Room',
      topic: 'Daily operations',
      visibility: 'PRIVATE',
      memberIds: [staff.id],
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      name: 'Ops Room',
      slug: 'ops-room',
      visibility: 'PRIVATE',
    });
    expect(
      created.body.members.map((m: { userId: string }) => m.userId).sort(),
    ).toEqual([owner.id, staff.id].sort());

    const outsiderRead = await call(
      org.id,
      outsider.id,
      `/chat/channels/${created.body.id}`,
    );
    expect(outsiderRead.status).toBe(404);

    const publicChannel = await createChannel(org.id, manager.id, {
      name: 'announcements',
      visibility: 'PUBLIC',
    });
    expect(publicChannel.status).toBe(201);

    const discover = await call(
      org.id,
      outsider.id,
      '/chat/channels/public',
    );
    expect(
      discover.body.channels.map((c: { id: string }) => c.id),
    ).toContain(publicChannel.body.id);

    const joined = await call(
      org.id,
      outsider.id,
      `/chat/channels/${publicChannel.body.id}/join`,
      { method: 'POST' },
    );
    expect(joined.status).toBe(201);
    expect(
      joined.body.members.some(
        (m: { userId: string }) => m.userId === outsider.id,
      ),
    ).toBe(true);
  });

  it('sends idempotently, orders by seq, pages by cursor and syncs unread/read counts', async () => {
    await enableChat();
    const { org, users } = await seedOrg('Unread', ['OWNER', 'STAFF']);
    const [owner, staff] = users;
    const created = await createChannel(org.id, owner.id, {
      name: 'sales',
      memberIds: [staff.id],
    });
    const channelId = created.body.id as string;

    const first = await call(
      org.id,
      staff.id,
      `/chat/channels/${channelId}/messages`,
      {
        method: 'POST',
        body: { body: 'First sale of the day', clientMessageId: 'client-1' },
      },
    );
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ seq: 1, body: 'First sale of the day' });

    const retry = await call(
      org.id,
      staff.id,
      `/chat/channels/${channelId}/messages`,
      {
        method: 'POST',
        body: { body: 'First sale of the day', clientMessageId: 'client-1' },
      },
    );
    expect(retry.status).toBe(201);
    expect(retry.body.id).toBe(first.body.id);

    const listed = await call(
      org.id,
      owner.id,
      `/chat/channels/${channelId}/messages`,
    );
    expect(listed.body.messages).toHaveLength(1);

    const ownerList = await call(org.id, owner.id, '/chat/chats');
    const ownerChat = ownerList.body.chats.find(
      (chat: { id: string }) => chat.id === channelId,
    );
    expect(ownerChat).toMatchObject({ unreadCount: 1, mentionCount: 0 });

    const read = await call(
      org.id,
      owner.id,
      `/chat/channels/${channelId}/read`,
      { method: 'POST', body: { seq: 1 } },
    );
    expect(read.status).toBe(201);
    expect(read.body).toMatchObject({ lastReadSeq: 1, unreadCount: 0 });

    const second = await call(
      org.id,
      staff.id,
      `/chat/channels/${channelId}/messages`,
      { method: 'POST', body: { body: 'Second message' } },
    );
    expect(second.body.seq).toBe(2);

    const after = await call(
      org.id,
      owner.id,
      `/chat/channels/${channelId}/messages?afterSeq=1`,
    );
    expect(after.body.messages.map((m: { seq: number }) => m.seq)).toEqual([2]);
    const newerPage = await call(
      org.id,
      owner.id,
      `/chat/channels/${channelId}/messages?limit=1`,
    );
    expect(newerPage.body.messages.map((m: { seq: number }) => m.seq)).toEqual([
      2,
    ]);
    expect(newerPage.body.hasMore).toBe(true);
    const olderPage = await call(
      org.id,
      owner.id,
      `/chat/channels/${channelId}/messages?limit=1&beforeSeq=2`,
    );
    expect(olderPage.body.messages.map((m: { seq: number }) => m.seq)).toEqual([
      1,
    ]);
    expect(olderPage.body.hasMore).toBe(false);

    const ownerListAgain = await call(org.id, owner.id, '/chat/chats');
    expect(
      ownerListAgain.body.chats.find(
        (chat: { id: string }) => chat.id === channelId,
      ).unreadCount,
    ).toBe(1);
  });

  it('tracks thread replies, auto-follows participants and counts mentions', async () => {
    await enableChat();
    const { org, users } = await seedOrg('Threads', ['OWNER', 'STAFF', 'STAFF']);
    const [owner, staff, outsiderStaff] = users;
    const created = await createChannel(org.id, owner.id, {
      name: 'field-team',
      memberIds: [staff.id, outsiderStaff.id],
    });
    const channelId = created.body.id as string;

    const root = await call(
      org.id,
      staff.id,
      `/chat/channels/${channelId}/messages`,
      { method: 'POST', body: { body: 'Check the generator' } },
    );
    expect(root.status).toBe(201);

    // outsiderStaff reads the root so future unread is only about what follows.
    await call(org.id, outsiderStaff.id, `/chat/channels/${channelId}/read`, {
      method: 'POST',
      body: { seq: root.body.seq },
    });

    const reply = await call(
      org.id,
      owner.id,
      `/chat/channels/${channelId}/messages`,
      {
        method: 'POST',
        body: { body: 'I will look at it', threadRootId: root.body.id },
      },
    );
    expect(reply.status).toBe(201);
    expect(reply.body.threadRootId).toBe(root.body.id);

    const rootView = await call(org.id, owner.id, `/chat/messages/${root.body.id}`);
    expect(rootView.body).toMatchObject({ replyCount: 1 });
    expect(rootView.body.lastReplyAt).toBeTruthy();

    const staffList = await call(org.id, staff.id, '/chat/chats');
    expect(
      staffList.body.chats.find((c: { id: string }) => c.id === channelId)
        .unreadCount,
    ).toBe(1);
    const outsiderList = await call(org.id, outsiderStaff.id, '/chat/chats');
    expect(
      outsiderList.body.chats.find((c: { id: string }) => c.id === channelId)
        .unreadCount,
    ).toBe(0);

    const mention = await call(
      org.id,
      owner.id,
      `/chat/channels/${channelId}/messages`,
      {
        method: 'POST',
        body: {
          body: 'Thanks for checking',
          mentionUserIds: [outsiderStaff.id],
        },
      },
    );
    expect(mention.body.mentionUserIds).toEqual([outsiderStaff.id]);

    const mentionedList = await call(org.id, outsiderStaff.id, '/chat/chats');
    expect(
      mentionedList.body.chats.find((c: { id: string }) => c.id === channelId),
    ).toMatchObject({ mentionCount: 1, unreadCount: 1 });
  });

  it('reuses a unique 1:1 DM, keeps DMs private and caps group DMs at 14 others', async () => {
    await enableChat();
    const { org, users } = await seedOrg('DMs', ['OWNER', 'STAFF', 'STAFF']);
    const [owner, staffA, staffB] = users;

    const first = await call(org.id, owner.id, '/chat/dms', {
      method: 'POST',
      body: { userIds: [staffA.id] },
    });
    expect(first.status).toBe(201);
    expect(first.body.type).toBe('DM');

    // Same pair created from the other side returns the same DM.
    const again = await call(org.id, staffA.id, '/chat/dms', {
      method: 'POST',
      body: { userIds: [owner.id] },
    });
    expect(again.body.id).toBe(first.body.id);

    const privateRead = await call(
      org.id,
      staffB.id,
      `/chat/channels/${first.body.id}`,
    );
    expect(privateRead.status).toBe(404);
    const staffBList = await call(org.id, staffB.id, '/chat/chats');
    expect(staffBList.body.chats.map((c: { id: string }) => c.id)).not.toContain(
      first.body.id,
    );

    const group = await call(org.id, owner.id, '/chat/dms', {
      method: 'POST',
      body: { userIds: [staffA.id, staffB.id] },
    });
    expect(group.status).toBe(201);
    expect(group.body.type).toBe('GROUP_DM');

    // Add 15 more people so the creator has 15 others available: over the limit.
    const extraIds: string[] = [];
    for (let i = 0; i < 15; i++) {
      const user = await prisma.db.user.create({
        data: { clerkId: `DM-extra-${i}`, name: `Extra ${i}` },
      });
      await prisma.db.orgMembership.create({
        data: { organizationId: org.id, userId: user.id, role: 'STAFF' },
      });
      extraIds.push(user.id);
    }
    const tooBig = await call(org.id, owner.id, '/chat/dms', {
      method: 'POST',
      body: { userIds: extraIds },
    });
    expect(tooBig.status).toBe(400);
  });

  it('allows author edits and author/manager tombstones, never returning deleted text', async () => {
    await enableChat();
    const { org, users } = await seedOrg('Moderation', [
      'OWNER',
      'MANAGER',
      'STAFF',
      'STAFF',
    ]);
    const [owner, manager, staffA, staffB] = users;
    const created = await createChannel(org.id, owner.id, {
      name: 'moderation',
      memberIds: [manager.id, staffA.id, staffB.id],
    });
    const channelId = created.body.id as string;

    const message = await call(
      org.id,
      staffA.id,
      `/chat/channels/${channelId}/messages`,
      { method: 'POST', body: { body: 'typo message' } },
    );
    expect(message.status).toBe(201);

    const otherEdit = await call(
      org.id,
      staffB.id,
      `/chat/messages/${message.body.id}`,
      { method: 'PATCH', body: { body: 'not mine' } },
    );
    expect(otherEdit.status).toBe(403);

    const edited = await call(
      org.id,
      staffA.id,
      `/chat/messages/${message.body.id}`,
      { method: 'PATCH', body: { body: 'fixed message' } },
    );
    expect(edited.status).toBe(200);
    expect(edited.body.body).toBe('fixed message');
    expect(edited.body.editedAt).toBeTruthy();

    const staffDelete = await call(
      org.id,
      staffB.id,
      `/chat/messages/${message.body.id}`,
      { method: 'DELETE' },
    );
    expect(staffDelete.status).toBe(403);

    const managerDelete = await call(
      org.id,
      manager.id,
      `/chat/messages/${message.body.id}`,
      { method: 'DELETE' },
    );
    expect(managerDelete.status).toBe(200);
    expect(managerDelete.body.deletedAt).toBeTruthy();
    expect(managerDelete.body.body).toBeNull();

    const listed = await call(
      org.id,
      owner.id,
      `/chat/channels/${channelId}/messages`,
    );
    const tombstone = listed.body.messages.find(
      (m: { id: string }) => m.id === message.body.id,
    );
    expect(tombstone).toMatchObject({
      body: null,
      reactions: [],
      mentionUserIds: [],
    });
    expect(tombstone.deletedAt).toBeTruthy();

    const raw = await prisma.db.chatMessage.findUniqueOrThrow({
      where: { id: message.body.id },
    });
    expect(raw.seq).toBe(1);
    expect(raw.deletedAt).not.toBeNull();

    const own = await call(
      org.id,
      staffB.id,
      `/chat/channels/${channelId}/messages`,
      { method: 'POST', body: { body: 'delete me myself' } },
    );
    const ownDelete = await call(
      org.id,
      staffB.id,
      `/chat/messages/${own.body.id}`,
      { method: 'DELETE' },
    );
    expect(ownDelete.status).toBe(200);
    expect(ownDelete.body.body).toBeNull();
  });

  it('isolates organisations: no chat, message, stream-event or mutation access leaks', async () => {
    await enableChat();
    const orgA = await seedOrg('TenantA', ['OWNER', 'STAFF']);
    const orgB = await seedOrg('TenantB', ['OWNER']);
    const created = await createChannel(orgA.org.id, orgA.owner.id, {
      name: 'tenant-a-room',
      visibility: 'PUBLIC',
      memberIds: [orgA.users[1].id],
    });
    const channelId = created.body.id as string;
    const message = await call(
      orgA.org.id,
      orgA.users[1].id,
      `/chat/channels/${channelId}/messages`,
      { method: 'POST', body: { body: 'confidential A' } },
    );

    for (const path of [
      `/chat/channels/${channelId}`,
      `/chat/channels/${channelId}/messages`,
      `/chat/messages/${message.body.id}`,
    ]) {
      const res = await call(orgB.org.id, orgB.owner.id, path);
      expect(res.status).toBe(404);
    }

    const send = await call(
      orgB.org.id,
      orgB.owner.id,
      `/chat/channels/${channelId}/messages`,
      { method: 'POST', body: { body: 'intrusion' } },
    );
    expect(send.status).toBe(404);
    const read = await call(
      orgB.org.id,
      orgB.owner.id,
      `/chat/channels/${channelId}/read`,
      { method: 'POST', body: { seq: 1 } },
    );
    expect(read.status).toBe(404);
    const edit = await call(
      orgB.org.id,
      orgB.owner.id,
      `/chat/messages/${message.body.id}`,
      { method: 'PATCH', body: { body: 'hacked' } },
    );
    expect(edit.status).toBe(404);
    const del = await call(
      orgB.org.id,
      orgB.owner.id,
      `/chat/messages/${message.body.id}`,
      { method: 'DELETE' },
    );
    expect(del.status).toBe(404);

    const listB = await call(orgB.org.id, orgB.owner.id, '/chat/chats');
    expect(listB.body.chats.map((c: { id: string }) => c.id)).not.toContain(
      channelId,
    );
    const publicB = await call(orgB.org.id, orgB.owner.id, '/chat/channels/public');
    expect(publicB.body.channels).toEqual([]);

    const stillThere = await prisma.db.chatMessage.findUniqueOrThrow({
      where: { id: message.body.id },
    });
    expect(stillThere.body).toBe('confidential A');
    expect(stillThere.deletedAt).toBeNull();
  });

  it('blocks Solo organisations at the tier gate with the chat paywall context', async () => {
    await enableChat();
    const { org, owner } = await seedOrg('SoloChat', ['OWNER']);
    const plan = await prisma.db.hisaflowPlan.create({
      data: { tier: 'SOLO', name: 'Solo', priceKes: 0, seatAllowance: 1 },
    });
    await prisma.db.subscription.create({
      data: {
        organizationId: org.id,
        planId: plan.id,
        seatCount: 1,
        seatAllowance: 1,
        paymentMethod: 'CARD',
      },
    });

    const availability = await call(org.id, owner.id, '/chat/availability');
    expect(availability.body).toMatchObject({
      enabled: true,
      tierAllowed: false,
    });
    const blocked = await call(org.id, owner.id, '/chat/chats');
    expect(blocked.status).toBe(403);
    expect(blocked.body.feature).toBe('chat');
  });

  it('replays durable events after a cursor only to members of the channel', async () => {
    await enableChat();
    const orgA = await seedOrg('Replay', ['OWNER', 'STAFF', 'STAFF']);
    const [owner, staff, outsiderStaff] = orgA.users;
    const orgB = await seedOrg('ReplayOther', ['OWNER']);

    const created = await createChannel(orgA.org.id, owner.id, {
      name: 'replay-room',
      memberIds: [staff.id],
    });
    const channelId = created.body.id as string;
    const message = await call(
      orgA.org.id,
      staff.id,
      `/chat/channels/${channelId}/messages`,
      { method: 'POST', body: { body: 'replay me' } },
    );

    const staffChats = await call(orgA.org.id, staff.id, '/chat/chats');
    expect(staffChats.body.lastEventId).toBeGreaterThan(0);
    const fromZero = await call(
      orgA.org.id,
      staff.id,
      '/chat/events?sinceId=0',
    );
    const messageEvent = fromZero.body.events.find(
      (event: { type: string; payload: { messageId?: string } }) =>
        event.type === 'message.created' &&
        event.payload.messageId === message.body.id,
    );
    expect(messageEvent).toBeTruthy();
    expect(messageEvent.payload.channelId).toBe(channelId);

    const afterCursor = await call(
      orgA.org.id,
      staff.id,
      `/chat/events?sinceId=${fromZero.body.latestId}`,
    );
    expect(afterCursor.body.events).toEqual([]);

    // Another member of the organisation who is not in this channel sees none.
    const outsiderEvents = await call(
      orgA.org.id,
      outsiderStaff.id,
      '/chat/events?sinceId=0',
    );
    expect(
      outsiderEvents.body.events.some(
        (event: { payload: { messageId?: string } }) =>
          event.payload.messageId === message.body.id,
      ),
    ).toBe(false);

    // Another organisation sees none of org A's events.
    const otherOrgEvents = await call(
      orgB.org.id,
      orgB.owner.id,
      '/chat/events?sinceId=0',
    );
    expect(otherOrgEvents.body.events).toEqual([]);
  });

  it('streams live events over an authenticated fetch stream', async () => {
    await enableChat();
    const { org, users } = await seedOrg('Stream', ['OWNER', 'STAFF']);
    const [owner, staff] = users;
    const created = await createChannel(org.id, owner.id, {
      name: 'live-room',
      memberIds: [staff.id],
    });
    const channelId = created.body.id as string;

    const controller = new AbortController();
    const response = await fetch(`${baseUrl(app)}/chat/stream?sinceId=0`, {
      headers: {
        'x-test-user-id': owner.id,
        'x-organization-id': org.id,
      },
      signal: controller.signal,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');

    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';

    const message = await call(
      org.id,
      staff.id,
      `/chat/channels/${channelId}/messages`,
      { method: 'POST', body: { body: 'live hello' } },
    );

    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      while (!text.includes(message.body.id)) {
        const chunk = await reader.read();
        if (chunk.done) break;
        text += decoder.decode(chunk.value, { stream: true });
      }
    } catch {
      // The abort below ends the stream after the assertion window.
    } finally {
      clearTimeout(timeout);
      controller.abort();
    }

    expect(text).toContain('message.created');
    expect(text).toContain(message.body.id);
    await reader.cancel().catch(() => undefined);
  });

  it('handles reactions, saves, pins, member settings, invites and archive permissions', async () => {
    await enableChat();
    const { org, users } = await seedOrg('Depth', ['OWNER', 'STAFF', 'STAFF']);
    const [owner, staffA, staffB] = users;
    const created = await createChannel(org.id, owner.id, {
      name: 'depth-room',
      memberIds: [staffA.id],
    });
    const channelId = created.body.id as string;
    const message = await call(
      org.id,
      staffA.id,
      `/chat/channels/${channelId}/messages`,
      { method: 'POST', body: { body: 'hello depth' } },
    );
    const messageId = message.body.id as string;

    const react = await call(org.id, staffA.id, `/chat/messages/${messageId}/reactions`, {
      method: 'POST',
      body: { emoji: '👍' },
    });
    expect(react.status).toBe(201);
    expect(react.body.active).toBe(true);
    const reacted = await call(org.id, staffA.id, `/chat/messages/${messageId}`);
    expect(reacted.body.reactions).toEqual([{ emoji: '👍', count: 1, reactedByMe: true }]);
    const unreact = await call(org.id, staffA.id, `/chat/messages/${messageId}/reactions`, {
      method: 'POST',
      body: { emoji: '👍' },
    });
    expect(unreact.body.active).toBe(false);

    const saved = await call(org.id, owner.id, `/chat/messages/${messageId}/save`, {
      method: 'POST',
    });
    expect(saved.body.saved).toBe(true);
    const savedView = await call(org.id, owner.id, `/chat/messages/${messageId}`);
    expect(savedView.body.savedByMe).toBe(true);

    const pin = await call(org.id, owner.id, `/chat/messages/${messageId}/pin`, {
      method: 'POST',
    });
    expect(pin.body.pinned).toBe(true);
    const channelView = await call(org.id, owner.id, `/chat/channels/${channelId}`);
    expect(channelView.body.pinnedMessageIds).toContain(messageId);

    const settings = await call(
      org.id,
      staffA.id,
      `/chat/channels/${channelId}/members/me`,
      {
        method: 'PATCH',
        body: { notificationLevel: 'MENTIONS_ONLY', pinned: true },
      },
    );
    expect(settings.status).toBe(200);
    expect(settings.body).toMatchObject({ notificationLevel: 'MENTIONS_ONLY' });
    expect(settings.body.pinnedAt).toBeTruthy();

    const inviteDenied = await call(
      org.id,
      staffA.id,
      `/chat/channels/${channelId}/members`,
      { method: 'POST', body: { userIds: [staffB.id] } },
    );
    expect(inviteDenied.status).toBe(403);
    const invited = await call(
      org.id,
      owner.id,
      `/chat/channels/${channelId}/members`,
      { method: 'POST', body: { userIds: [staffB.id] } },
    );
    expect(invited.status).toBe(201);
    expect(
      invited.body.members.some((m: { userId: string }) => m.userId === staffB.id),
    ).toBe(true);

    const archiveDenied = await call(
      org.id,
      staffA.id,
      `/chat/channels/${channelId}/archive`,
      { method: 'POST' },
    );
    expect(archiveDenied.status).toBe(403);
    const archived = await call(
      org.id,
      owner.id,
      `/chat/channels/${channelId}/archive`,
      { method: 'POST' },
    );
    expect(archived.body.archived).toBe(true);
    const afterArchive = await call(org.id, owner.id, '/chat/chats');
    expect(afterArchive.body.chats.map((c: { id: string }) => c.id)).not.toContain(
      channelId,
    );
  });

  it('stores chat images privately and links them to an authorised message', async () => {
    await enableChat();
    const orgA = await seedOrg('FilesA', ['OWNER', 'STAFF']);
    const orgB = await seedOrg('FilesB', ['OWNER']);
    const created = await createChannel(orgA.org.id, orgA.owner.id, {
      name: 'photos',
      memberIds: [orgA.users[1].id],
    });
    const channelId = created.body.id as string;
    const uploadHeaders = (userId: string, orgId: string) => ({
      'x-test-user-id': userId,
      'x-organization-id': orgId,
    });

    const form = new FormData();
    form.append(
      'file',
      new Blob([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])], {
        type: 'image/png',
      }),
      'receipt.png',
    );
    const upload = await fetch(
      `${baseUrl(app)}/chat/channels/${channelId}/attachments`,
      {
        method: 'POST',
        headers: uploadHeaders(orgA.users[1].id, orgA.org.id),
        body: form,
      },
    );
    expect(upload.status).toBe(201);
    const uploaded = (await upload.json()) as {
      id: string;
      fileName: string;
      mimeType: string;
      size: number;
    };
    expect(uploaded).toMatchObject({
      fileName: 'receipt.png',
      mimeType: 'image/png',
      size: 8,
    });

    // Before it is sent the upload belongs only to its uploader.
    const uploaderRead = await fetch(
      `${baseUrl(app)}/chat/attachments/${uploaded.id}/content`,
      { headers: uploadHeaders(orgA.users[1].id, orgA.org.id) },
    );
    expect(uploaderRead.status).toBe(200);
    expect(uploaderRead.headers.get('content-type')).toContain('image/png');
    expect((await uploaderRead.arrayBuffer()).byteLength).toBe(8);
    const ownerBefore = await fetch(
      `${baseUrl(app)}/chat/attachments/${uploaded.id}/content`,
      { headers: uploadHeaders(orgA.owner.id, orgA.org.id) },
    );
    expect(ownerBefore.status).toBe(404);

    const sent = await call(
      orgA.org.id,
      orgA.users[1].id,
      `/chat/channels/${channelId}/messages`,
      {
        method: 'POST',
        body: { body: 'Here is the receipt', attachmentIds: [uploaded.id] },
      },
    );
    expect(sent.status).toBe(201);
    expect(sent.body.attachments).toEqual([
      {
        id: uploaded.id,
        fileName: 'receipt.png',
        mimeType: 'image/png',
        size: 8,
        width: null,
        height: null,
      },
    ]);

    // Once linked, channel members can read it; other orgs cannot.
    const ownerRead = await fetch(
      `${baseUrl(app)}/chat/attachments/${uploaded.id}/content`,
      { headers: uploadHeaders(orgA.owner.id, orgA.org.id) },
    );
    expect(ownerRead.status).toBe(200);
    const otherOrgRead = await fetch(
      `${baseUrl(app)}/chat/attachments/${uploaded.id}/content`,
      { headers: uploadHeaders(orgB.owner.id, orgB.org.id) },
    );
    expect(otherOrgRead.status).toBe(404);

    const badForm = new FormData();
    badForm.append('file', new Blob(['hello'], { type: 'text/plain' }), 'note.txt');
    const bad = await fetch(
      `${baseUrl(app)}/chat/channels/${channelId}/attachments`,
      {
        method: 'POST',
        headers: uploadHeaders(orgA.users[1].id, orgA.org.id),
        body: badForm,
      },
    );
    expect(bad.status).toBe(400);
  });

  it('searches only the chats the caller belongs to and hides deleted messages', async () => {
    await enableChat();
    const orgA = await seedOrg('SearchA', ['OWNER', 'STAFF', 'STAFF']);
    const [owner, staff, otherStaff] = orgA.users;
    const orgB = await seedOrg('SearchB', ['OWNER']);
    const created = await createChannel(orgA.org.id, owner.id, {
      name: 'field',
      memberIds: [staff.id],
    });
    const channelId = created.body.id as string;
    const message = await call(
      orgA.org.id,
      staff.id,
      `/chat/channels/${channelId}/messages`,
      { method: 'POST', body: { body: 'The generator needs diesel before Friday' } },
    );

    const found = await call(orgA.org.id, owner.id, '/chat/search?q=generator');
    expect(found.status).toBe(200);
    expect(
      found.body.results.some((row: { id: string }) => row.id === message.body.id),
    ).toBe(true);

    const nonMember = await call(
      orgA.org.id,
      otherStaff.id,
      '/chat/search?q=generator',
    );
    expect(
      nonMember.body.results.some(
        (row: { id: string }) => row.id === message.body.id,
      ),
    ).toBe(false);

    const otherOrg = await call(
      orgB.org.id,
      orgB.owner.id,
      '/chat/search?q=generator',
    );
    expect(otherOrg.body.results).toEqual([]);

    await call(orgA.org.id, owner.id, `/chat/messages/${message.body.id}`, {
      method: 'DELETE',
    });
    const afterDelete = await call(
      orgA.org.id,
      owner.id,
      '/chat/search?q=generator',
    );
    expect(
      afterDelete.body.results.some(
        (row: { id: string }) => row.id === message.body.id,
      ),
    ).toBe(false);
  });

  it('turns a chat message into a note, carrying list lines as a checklist', async () => {
    await enableChat();
    const { org, users } = await seedOrg('ToNote', ['OWNER', 'STAFF']);
    const [owner, staff] = users;
    const created = await createChannel(org.id, owner.id, {
      name: 'maintenance',
      memberIds: [staff.id],
    });
    const channelId = created.body.id as string;
    const message = await call(
      org.id,
      staff.id,
      `/chat/channels/${channelId}/messages`,
      {
        method: 'POST',
        body: { body: '- buy diesel\n- check generator\nCall the supplier' },
      },
    );
    const result = await call(
      org.id,
      owner.id,
      `/chat/messages/${message.body.id}/to-note`,
      { method: 'POST' },
    );
    expect(result.status).toBe(201);
    expect(result.body.noteId).toBeTruthy();
    const note = await prisma.db.note.findUniqueOrThrow({
      where: { id: result.body.noteId },
      include: { checklistItems: { orderBy: { order: 'asc' } } },
    });
    expect(note.organizationId).toBe(org.id);
    expect(note.authorId).toBe(owner.id);
    expect(note.content).toContain('Call the supplier');
    expect(note.content).toContain(`/chat?c=${channelId}`);
    expect(note.checklistItems.map((item) => item.text)).toEqual([
      'buy diesel',
      'check generator',
    ]);
  });

  it('stores linked records on a message and shows mention + reaction activity', async () => {
    await enableChat();
    const { org, users } = await seedOrg('Activity', ['OWNER', 'STAFF']);
    const [owner, staff] = users;
    const created = await createChannel(org.id, owner.id, {
      name: 'activity-room',
      memberIds: [staff.id],
    });
    const channelId = created.body.id as string;
    const message = await call(
      org.id,
      staff.id,
      `/chat/channels/${channelId}/messages`,
      {
        method: 'POST',
        body: {
          body: 'Please check this invoice',
          mentionUserIds: [owner.id],
          linkedRecords: [
            { recordKind: 'invoice', recordId: 'inv_123' },
            { recordKind: 'invoice', recordId: 'inv_123' },
          ],
        },
      },
    );
    expect(message.status).toBe(201);
    expect(message.body.linkedRecords).toEqual([
      { recordKind: 'invoice', recordId: 'inv_123' },
    ]);

    await call(org.id, owner.id, `/chat/messages/${message.body.id}/reactions`, {
      method: 'POST',
      body: { emoji: '👍' },
    });

    const ownerActivity = await call(org.id, owner.id, '/chat/activity');
    expect(ownerActivity.status).toBe(200);
    expect(
      ownerActivity.body.mentions.some(
        (item: { messageId: string }) => item.messageId === message.body.id,
      ),
    ).toBe(true);
    expect(
      ownerActivity.body.mentions.find(
        (item: { messageId: string }) => item.messageId === message.body.id,
      ),
    ).toMatchObject({ authorName: staff.name, channelName: 'activity-room' });

    const staffActivity = await call(org.id, staff.id, '/chat/activity');
    expect(
      staffActivity.body.reactions.some(
        (item: { messageId: string; emoji: string; reactedByUserId: string }) =>
          item.messageId === message.body.id &&
          item.emoji === '👍' &&
          item.reactedByUserId === owner.id,
      ),
    ).toBe(true);
  });

  it('rate-limits a user after 30 messages in a minute', async () => {
    await enableChat();
    const { org, users } = await seedOrg('RateLimit', ['OWNER', 'STAFF']);
    const [owner, staff] = users;
    const created = await createChannel(org.id, owner.id, {
      name: 'rate-room',
      memberIds: [staff.id],
    });
    const channelId = created.body.id as string;
    let lastStatus = 0;
    for (let i = 0; i < 31; i++) {
      const result = await call(
        org.id,
        staff.id,
        `/chat/channels/${channelId}/messages`,
        { method: 'POST', body: { body: `message ${i}` } },
      );
      lastStatus = result.status;
      if (i < 30) expect(result.status).toBe(201);
    }
    expect(lastStatus).toBe(429);
  });

  it('provisions a read-only #alerts channel and mirrors each alert once', async () => {
    await enableChat();
    const { org, users } = await seedOrg('AlertsChat', ['OWNER', 'STAFF']);
    const [owner, staff] = users;

    const firstList = await call(org.id, owner.id, '/chat/chats');
    const alertsChat = firstList.body.chats.find(
      (chat: { systemKey: string | null }) => chat.systemKey === 'alerts',
    );
    expect(alertsChat).toMatchObject({ name: 'alerts', systemKey: 'alerts' });

    await prisma.db.inventoryItem.create({
      data: {
        organizationId: org.id,
        name: 'Sugar',
        unit: 'kg',
        quantity: 0,
        reorderThreshold: 5,
      },
    });
    // The e2e app stubs AlertsService for the alert-check endpoint, so build the
    // real service with inert SMS/push collaborators to exercise the mirror hook.
    const chatService = app.get(ChatService);
    const realAlerts = new AlertsService(
      prisma,
      { sendSms: async () => undefined } as never,
      { sendPushToOrganization: async () => undefined } as never,
      chatService,
    );
    await realAlerts.runAllChecks(org.id);
    const alertRow = await prisma.db.alert.findFirst({
      where: { organizationId: org.id },
    });
    expect(alertRow).toBeTruthy();

    const secondList = await call(org.id, owner.id, '/chat/chats');
    const alertsAfter = secondList.body.chats.find(
      (chat: { id: string }) => chat.id === alertsChat.id,
    );
    expect(alertsAfter.unreadCount).toBeGreaterThanOrEqual(1);

    const messages = await call(
      org.id,
      owner.id,
      `/chat/channels/${alertsChat.id}/messages`,
    );
    expect(messages.status).toBe(200);
    expect(messages.body.messages[0]).toMatchObject({ authorId: null });
    expect(messages.body.messages[0].body).toContain('Sugar');
    const count = messages.body.messages.length as number;

    // Calling the mirror again for the same alert does not duplicate it.
    await chatService.postAlertToChat(org.id, {
      id: alertRow!.id,
      title: 'duplicate?',
      description: 'should not appear',
      severity: 'HIGH',
    });
    const again = await call(
      org.id,
      owner.id,
      `/chat/channels/${alertsChat.id}/messages`,
    );
    expect(again.body.messages.length).toBe(count);

    const attempt = await call(
      org.id,
      owner.id,
      `/chat/channels/${alertsChat.id}/messages`,
      { method: 'POST', body: { body: 'hello alerts' } },
    );
    expect(attempt.status).toBe(400);
    expect(attempt.body.message).toMatch(/read-only/i);

    // A second member opening chat joins #alerts automatically and sees it unread.
    const staffList = await call(org.id, staff.id, '/chat/chats');
    const staffAlerts = staffList.body.chats.find(
      (chat: { systemKey: string | null }) => chat.systemKey === 'alerts',
    );
    expect(staffAlerts).toBeTruthy();
    expect(staffAlerts.unreadCount).toBeGreaterThanOrEqual(1);
  });

  it('replays 100 reconnect cycles without losing or duplicating a message', async () => {
    await enableChat();
    const { org, users } = await seedOrg('Reconnect', [
      'OWNER',
      'STAFF',
      'STAFF',
      'STAFF',
      'STAFF',
    ]);
    const [owner, ...senders] = users;
    const created = await createChannel(org.id, owner.id, {
      name: 'reconnect-room',
      memberIds: senders.map((sender) => sender.id),
    });
    const channelId = created.body.id as string;

    let cursor = 0;
    const seenMessageIds: string[] = [];
    for (let cycle = 0; cycle < 100; cycle++) {
      // Four senders, 25 messages each: below both the 30/user and 120/org limits.
      const sender = senders[cycle % senders.length];
      const sent = await call(
        org.id,
        sender.id,
        `/chat/channels/${channelId}/messages`,
        { method: 'POST', body: { body: `cycle ${cycle}` } },
      );
      expect(sent.status).toBe(201);

      // Simulate a dropped stream: recover only from the durable cursor.
      const replay = await call(
        org.id,
        owner.id,
        `/chat/events?sinceId=${cursor}`,
      );
      expect(replay.status).toBe(200);
      const eventIds = replay.body.events.map((event: { id: number }) => event.id);
      expect(new Set(eventIds).size).toBe(eventIds.length);
      for (const event of replay.body.events as Array<{
        id: number;
        type: string;
        channelId: string | null;
        payload: { messageId?: string };
      }>) {
        if (
          event.type === 'message.created' &&
          event.channelId === channelId &&
          event.payload.messageId
        ) {
          seenMessageIds.push(event.payload.messageId);
        }
        cursor = Math.max(cursor, event.id);
      }
    }

    expect(seenMessageIds).toHaveLength(100);
    expect(new Set(seenMessageIds).size).toBe(100);
    const stored = await prisma.db.chatMessage.count({
      where: { channelId, authorId: { not: null } },
    });
    expect(stored).toBe(100);
  });

  it('exports only the caller own chat messages via the self-service CSV', async () => {
    await enableChat();
    const { org, users } = await seedOrg('ExportChat', ['OWNER', 'STAFF']);
    const [owner, staff] = users;
    const created = await createChannel(org.id, owner.id, {
      name: 'export-room',
      memberIds: [staff.id],
    });
    const channelId = created.body.id as string;
    await call(org.id, staff.id, `/chat/channels/${channelId}/messages`, {
      method: 'POST',
      body: { body: 'staff private line' },
    });
    await call(org.id, owner.id, `/chat/channels/${channelId}/messages`, {
      method: 'POST',
      body: { body: 'owner line' },
    });

    const staffRes = await fetch(`${baseUrl(app)}/exports/my-chat-messages`, {
      headers: { 'x-test-user-id': staff.id, 'x-organization-id': org.id },
    });
    expect(staffRes.status).toBe(200);
    const staffCsv = await staffRes.text();
    expect(staffCsv).toContain('staff private line');
    expect(staffCsv).toContain('export-room');
    expect(staffCsv).not.toContain('owner line');

    const ownerRes = await fetch(`${baseUrl(app)}/exports/my-chat-messages`, {
      headers: { 'x-test-user-id': owner.id, 'x-organization-id': org.id },
    });
    const ownerCsv = await ownerRes.text();
    expect(ownerCsv).toContain('owner line');
    expect(ownerCsv).not.toContain('staff private line');
  });

  it('keeps custom sidebar sections private to their owner and validates channels', async () => {
    await enableChat();
    const { org, users } = await seedOrg('Sections', ['OWNER', 'STAFF']);
    const [owner, staff] = users;
    const created = await createChannel(org.id, owner.id, {
      name: 'section-room',
      memberIds: [staff.id],
    });
    const channelId = created.body.id as string;

    const empty = await call(org.id, owner.id, '/chat/sections');
    expect(empty.body.sections).toEqual([]);
    const createdSection = await call(org.id, owner.id, '/chat/sections', {
      method: 'POST',
      body: { name: 'Field team' },
    });
    expect(createdSection.status).toBe(201);
    expect(createdSection.body).toMatchObject({ name: 'Field team', channelIds: [] });
    const sectionId = createdSection.body.id as string;

    const added = await call(org.id, owner.id, `/chat/sections/${sectionId}/channels`, {
      method: 'POST',
      body: { channelId },
    });
    expect(added.status).toBe(201);
    expect(added.body.sections[0].channelIds).toEqual([channelId]);

    // Another user cannot see or touch the owner's sections.
    const staffSections = await call(org.id, staff.id, '/chat/sections');
    expect(staffSections.body.sections).toEqual([]);
    const staffAdd = await call(org.id, staff.id, `/chat/sections/${sectionId}/channels`, {
      method: 'POST',
      body: { channelId },
    });
    expect(staffAdd.status).toBe(404);

    // A user can make their own section and add channels they belong to...
    const own = await call(org.id, staff.id, '/chat/sections', {
      method: 'POST',
      body: { name: 'Mine' },
    });
    expect(own.status).toBe(201);
    const ownAdd = await call(org.id, staff.id, `/chat/sections/${own.body.id}/channels`, {
      method: 'POST',
      body: { channelId },
    });
    expect(ownAdd.status).toBe(201);

    // ...but not a channel they are not a member of.
    const privateChannel = await createChannel(org.id, owner.id, {
      name: 'private-ops',
      visibility: 'PRIVATE',
    });
    const denied = await call(org.id, staff.id, `/chat/sections/${own.body.id}/channels`, {
      method: 'POST',
      body: { channelId: privateChannel.body.id },
    });
    expect(denied.status).toBe(404);

    const removed = await call(
      org.id,
      owner.id,
      `/chat/sections/${sectionId}/channels/${channelId}`,
      { method: 'DELETE' },
    );
    expect(removed.status).toBe(200);
    expect(removed.body.sections[0].channelIds).toEqual([]);

    const renamed = await call(org.id, owner.id, `/chat/sections/${sectionId}`, {
      method: 'PATCH',
      body: { name: 'Ops' },
    });
    expect(renamed.status).toBe(200);
    expect(renamed.body.sections[0].name).toBe('Ops');

    const deleted = await call(org.id, owner.id, `/chat/sections/${sectionId}`, {
      method: 'DELETE',
    });
    expect(deleted.status).toBe(200);
    expect(deleted.body.sections).toEqual([]);
  });

  it('stores per-user quiet hours and preview preferences with validation', async () => {
    await enableChat();
    const { org, users } = await seedOrg('Prefs', ['OWNER', 'STAFF']);
    const [owner, staff] = users;
    const initial = await call(org.id, owner.id, '/chat/preferences');
    expect(initial.status).toBe(200);
    expect(initial.body).toEqual({ quietStart: null, quietEnd: null, previewsOff: false });

    const saved = await call(org.id, owner.id, '/chat/preferences', {
      method: 'PATCH',
      body: { quietStart: 22 * 60, quietEnd: 7 * 60, previewsOff: true },
    });
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({ quietStart: 1320, quietEnd: 420, previewsOff: true });

    const staffPrefs = await call(org.id, staff.id, '/chat/preferences');
    expect(staffPrefs.body).toEqual({ quietStart: null, quietEnd: null, previewsOff: false });

    const halfSet = await call(org.id, owner.id, '/chat/preferences', {
      method: 'PATCH',
      body: { quietStart: 60, quietEnd: null },
    });
    expect(halfSet.status).toBe(400);
    const equal = await call(org.id, owner.id, '/chat/preferences', {
      method: 'PATCH',
      body: { quietStart: 60, quietEnd: 60 },
    });
    expect(equal.status).toBe(400);

    const cleared = await call(org.id, owner.id, '/chat/preferences', {
      method: 'PATCH',
      body: { quietStart: null, quietEnd: null },
    });
    expect(cleared.status).toBe(200);
    expect(cleared.body).toEqual({ quietStart: null, quietEnd: null, previewsOff: true });
  });

  it('lets an owner set message retention and prunes only messages older than the window', async () => {
    await enableChat();
    const { org, users } = await seedOrg('Retention', ['OWNER', 'STAFF']);
    const [owner, staff] = users;
    const created = await createChannel(org.id, owner.id, {
      name: 'retention-room',
      memberIds: [staff.id],
    });
    const channelId = created.body.id as string;
    const fresh = await call(
      org.id,
      staff.id,
      `/chat/channels/${channelId}/messages`,
      { method: 'POST', body: { body: 'fresh message' } },
    );
    expect(fresh.status).toBe(201);

    const seqRow = await prisma.db.chatChannel.update({
      where: { id: channelId },
      data: { nextSeq: { increment: 1 } },
      select: { nextSeq: true },
    });
    const oldMessage = await prisma.db.chatMessage.create({
      data: {
        organizationId: org.id,
        channelId,
        authorId: staff.id,
        seq: seqRow.nextSeq,
        body: 'very old message',
        createdAt: new Date(Date.now() - 30 * 24 * 3600 * 1000),
      },
    });

    const initial = await call(org.id, owner.id, '/chat/retention');
    expect(initial.body).toEqual({ retentionDays: null });
    const denied = await call(org.id, staff.id, '/chat/retention', {
      method: 'PATCH',
      body: { retentionDays: 7 },
    });
    expect(denied.status).toBe(403);
    const bad = await call(org.id, owner.id, '/chat/retention', {
      method: 'PATCH',
      body: { retentionDays: 0 },
    });
    expect(bad.status).toBe(400);
    const set = await call(org.id, owner.id, '/chat/retention', {
      method: 'PATCH',
      body: { retentionDays: 7 },
    });
    expect(set.status).toBe(200);
    expect(set.body).toEqual({ retentionDays: 7 });

    const chatService = app.get(ChatService);
    const pruned = await chatService.pruneExpiredMessages(org.id);
    expect(pruned).toBe(1);
    expect(
      await prisma.db.chatMessage.findUnique({ where: { id: oldMessage.id } }),
    ).toBeNull();
    expect(
      await prisma.db.chatMessage.findUnique({ where: { id: fresh.body.id } }),
    ).not.toBeNull();

    const cleared = await call(org.id, owner.id, '/chat/retention', {
      method: 'PATCH',
      body: { retentionDays: null },
    });
    expect(cleared.body).toEqual({ retentionDays: null });
  });
});
