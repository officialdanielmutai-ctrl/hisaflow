import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Res,
  Sse,
  UploadedFile,
  UseInterceptors,
  UseGuards,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { AppRole, Roles } from '../../core/decorators/roles.decorator';
import { ClerkAuthGuard } from '../../core/guards/clerk-auth.guard';
import { RolesGuard } from '../../core/guards/roles.guard';
import { OrgContext } from '../../core/decorators/org-context.decorator';
import { CurrentUser } from '../../core/decorators/current-user.decorator';
import { RequiresFeatures } from '../../core/decorators/requires-features.decorator';
import { RequirePermissions } from '../../core/decorators/permissions.decorator';
import { TierFeature } from '../../core/entitlements/entitlements.constant';
import { AppPermission } from '../../core/constants/permissions.constant';
import { ChatAccessService } from './chat-access.service';
import { ChatFlagGuard } from './chat-flag.guard';
import { ChatService } from './chat.service';
import { ChatStreamService } from './chat-stream.service';
import {
  CreateChatChannelDto,
  CreateChatDmDto,
  CreateChatSectionDto,
  AddChatSectionChannelDto,
  ChatInviteMembersDto,
  ChatMemberSettingsDto,
  ChatPresenceDto,
  ChatPreferencesDto,
  ChatRetentionDto,
  ChatReactionDto,
  EditChatMessageDto,
  MarkChatReadDto,
  SendChatMessageDto,
  UpdateChatChannelDto,
} from './dto/chat.dto';

const ANY_ROLE = [AppRole.OWNER, AppRole.MANAGER, AppRole.STAFF] as const;

@Controller('chat')
@UseGuards(ClerkAuthGuard, RolesGuard)
export class ChatAvailabilityController {
  constructor(private readonly access: ChatAccessService) {}

  /**
   * Non-throwing gate probe for the frontend shell: tells the client whether
   * the team_chat flag is on and whether the org's tier includes chat. It is
   * deliberately NOT behind the flag/tier guards so a hidden entry can be
   * rendered without a paywall redirect.
   */
  @Roles(...ANY_ROLE)
  @Get('availability')
  availability(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
  ) {
    return this.access.getAvailability(orgId, user.id);
  }
}

@Controller('chat')
@UseGuards(ClerkAuthGuard, RolesGuard, ChatFlagGuard)
@RequiresFeatures(TierFeature.TeamChat)
export class ChatController {
  constructor(
    private readonly chat: ChatService,
    private readonly stream: ChatStreamService,
  ) {}

  @Roles(...ANY_ROLE)
  @Get('chats')
  listChats(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
  ) {
    return this.chat.listChats(orgId, user.id);
  }

  @Roles(...ANY_ROLE)
  @Get('channels/public')
  listPublicChannels(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Query('q') q?: string,
  ) {
    return this.chat.listPublicChannels(orgId, user.id, q);
  }

  @Roles(...ANY_ROLE)
  @Sse('stream')
  streamEvents(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Query('sinceId') sinceId?: string,
  ) {
    const parsed = Number(sinceId);
    return this.stream.buildStream(
      orgId,
      user.id,
      Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0,
    );
  }

  @Roles(...ANY_ROLE)
  @Get('events')
  async events(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Query('sinceId') sinceId?: string,
  ) {
    const parsed = Number(sinceId);
    const after = Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 0;
    const events = await this.stream.eventsSince(orgId, user.id, after, 200);
    const latestId = events.length
      ? events[events.length - 1].id
      : await this.stream.latestEventId(orgId);
    return { events, latestId };
  }

  @Roles(...ANY_ROLE)
  @Get('search')
  searchMessages(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Query('q') q?: string,
  ) {
    return this.chat.searchMessages(orgId, user.id, q ?? '');
  }

  @Roles(...ANY_ROLE)
  @Get('activity')
  activity(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Query('limit') limit?: string,
  ) {
    const parsed = Number(limit);
    return this.chat.getActivity(
      orgId,
      user.id,
      Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 20,
    );
  }

  @Roles(...ANY_ROLE)
  @Get('preferences')
  getPreferences(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
  ) {
    return this.chat.getPreferences(orgId, user.id);
  }

  @Roles(...ANY_ROLE)
  @Patch('preferences')
  updatePreferences(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Body() dto: ChatPreferencesDto,
  ) {
    return this.chat.updatePreferences(orgId, user.id, dto);
  }

  @Roles(...ANY_ROLE)
  @Get('retention')
  getRetention(@OrgContext() orgId: string) {
    return this.chat.getRetention(orgId);
  }

  @Roles(...ANY_ROLE)
  @Patch('retention')
  updateRetention(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Body() dto: ChatRetentionDto,
  ) {
    return this.chat.updateRetention(orgId, user.id, dto);
  }

  @Roles(...ANY_ROLE)
  @Post('channels/:id/typing')
  typing(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Param('id') id: string,
  ) {
    return this.chat.publishTyping(orgId, user.id, id);
  }

  @Roles(...ANY_ROLE)
  @Post('presence')
  presence(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Body() dto: ChatPresenceDto,
  ) {
    return this.chat.updatePresence(
      orgId,
      user.id,
      dto.visible,
      dto.activeChatId,
    );
  }

  @Roles(...ANY_ROLE)
  @Get('channels/:id')
  getChannel(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Param('id') id: string,
  ) {
    return this.chat.getChannel(orgId, user.id, id);
  }

  @Roles(...ANY_ROLE)
  @RequirePermissions(AppPermission.canManageChat)
  @Post('channels')
  createChannel(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Body() dto: CreateChatChannelDto,
  ) {
    return this.chat.createChannel(orgId, user.id, dto);
  }

  @Roles(...ANY_ROLE)
  @Post('dms')
  createDm(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Body() dto: CreateChatDmDto,
  ) {
    return this.chat.createDm(orgId, user.id, dto);
  }

  @Roles(...ANY_ROLE)
  @Post('channels/:id/join')
  joinChannel(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Param('id') id: string,
  ) {
    return this.chat.joinChannel(orgId, user.id, id);
  }

  @Roles(...ANY_ROLE)
  @Get('channels/:id/messages')
  getMessages(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Param('id') id: string,
    @Query('beforeSeq') beforeSeq?: string,
    @Query('afterSeq') afterSeq?: string,
    @Query('limit') limit?: string,
    @Query('rootId') rootId?: string,
  ) {
    const num = (value?: string) => {
      if (value === undefined || value === '') return undefined;
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : undefined;
    };
    return this.chat.getMessages(orgId, user.id, id, {
      beforeSeq: num(beforeSeq),
      afterSeq: num(afterSeq),
      limit: num(limit),
      rootId: rootId || undefined,
    });
  }

  @Roles(...ANY_ROLE)
  @Get('messages/:id')
  getMessage(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Param('id') id: string,
  ) {
    return this.chat.getMessage(orgId, user.id, id);
  }

  @Roles(...ANY_ROLE)
  @Post('channels/:id/messages')
  sendMessage(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Param('id') id: string,
    @Body() dto: SendChatMessageDto,
  ) {
    return this.chat.sendMessage(orgId, user.id, id, dto);
  }

  @Roles(...ANY_ROLE)
  @Patch('messages/:id')
  editMessage(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Param('id') id: string,
    @Body() dto: EditChatMessageDto,
  ) {
    return this.chat.editMessage(orgId, user.id, id, dto);
  }

  @Roles(...ANY_ROLE)
  @Delete('messages/:id')
  deleteMessage(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Param('id') id: string,
  ) {
    return this.chat.deleteMessage(orgId, user.id, id);
  }

  @Roles(...ANY_ROLE)
  @Post('channels/:id/read')
  markRead(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Param('id') id: string,
    @Body() dto: MarkChatReadDto,
  ) {
    return this.chat.markRead(orgId, user.id, id, dto.seq);
  }

  // ── Layer 4: reactions, saves, pins, settings, membership ──────────────────

  @Roles(...ANY_ROLE)
  @Post('messages/:id/reactions')
  toggleReaction(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Param('id') id: string,
    @Body() dto: ChatReactionDto,
  ) {
    return this.chat.toggleReaction(orgId, user.id, id, dto.emoji);
  }

  @Roles(...ANY_ROLE)
  @Post('messages/:id/save')
  toggleSave(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Param('id') id: string,
  ) {
    return this.chat.toggleSave(orgId, user.id, id);
  }

  @Roles(...ANY_ROLE)
  @Post('messages/:id/pin')
  togglePin(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Param('id') id: string,
  ) {
    return this.chat.togglePin(orgId, user.id, id);
  }

  @Roles(...ANY_ROLE)
  @Post('messages/:id/to-note')
  createNoteFromMessage(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Param('id') id: string,
  ) {
    return this.chat.createNoteFromMessage(orgId, user.id, id);
  }

  @Roles(...ANY_ROLE)
  @Patch('channels/:id/members/me')
  updateMySettings(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Param('id') id: string,
    @Body() dto: ChatMemberSettingsDto,
  ) {
    return this.chat.updateMySettings(orgId, user.id, id, dto);
  }

  @Roles(...ANY_ROLE)
  @Patch('channels/:id')
  updateChannel(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Param('id') id: string,
    @Body() dto: UpdateChatChannelDto,
  ) {
    return this.chat.updateChannel(orgId, user.id, id, dto);
  }

  @Roles(...ANY_ROLE)
  @Post('channels/:id/archive')
  archiveChannel(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Param('id') id: string,
  ) {
    return this.chat.setChannelArchived(orgId, user.id, id, true);
  }

  @Roles(...ANY_ROLE)
  @Post('channels/:id/unarchive')
  unarchiveChannel(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Param('id') id: string,
  ) {
    return this.chat.setChannelArchived(orgId, user.id, id, false);
  }

  @Roles(...ANY_ROLE)
  @Post('channels/:id/members')
  addMembers(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Param('id') id: string,
    @Body() dto: ChatInviteMembersDto,
  ) {
    return this.chat.addMembers(orgId, user.id, id, dto.userIds);
  }

  // ── Layer 6: attachments (Postgres blob store, authorised reads only) ─────

  @Roles(...ANY_ROLE)
  @Post('channels/:id/attachments')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: 4 * 1024 * 1024 } }),
  )
  uploadAttachment(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File | undefined,
  ) {
    if (!file) throw new BadRequestException('No image uploaded');
    return this.chat.uploadAttachment(orgId, user.id, id, file);
  }

  @Roles(...ANY_ROLE)
  @Get('attachments/:id/content')
  async attachmentContent(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Param('id') id: string,
    @Res() res: Response,
  ) {
    const content = await this.chat.getAttachmentContent(orgId, user.id, id);
    res.setHeader('Content-Type', content.mimeType);
    res.setHeader('Content-Length', String(content.data.length));
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${content.fileName.replace(/["\\\r\n]/g, '_')}"`,
    );
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(content.data);
  }

  // ── Layer 7: custom sidebar sections (private to the caller) ───────────────

  @Roles(...ANY_ROLE)
  @Get('sections')
  listSections(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
  ) {
    return this.chat.listSections(orgId, user.id);
  }

  @Roles(...ANY_ROLE)
  @Post('sections')
  createSection(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Body() dto: CreateChatSectionDto,
  ) {
    return this.chat.createSection(orgId, user.id, dto.name);
  }

  @Roles(...ANY_ROLE)
  @Patch('sections/:id')
  renameSection(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Param('id') id: string,
    @Body() dto: CreateChatSectionDto,
  ) {
    return this.chat.renameSection(orgId, user.id, id, dto.name);
  }

  @Roles(...ANY_ROLE)
  @Delete('sections/:id')
  deleteSection(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Param('id') id: string,
  ) {
    return this.chat.deleteSection(orgId, user.id, id);
  }

  @Roles(...ANY_ROLE)
  @Post('sections/:id/channels')
  addSectionChannel(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Param('id') id: string,
    @Body() dto: AddChatSectionChannelDto,
  ) {
    return this.chat.addSectionChannel(orgId, user.id, id, dto.channelId);
  }

  @Roles(...ANY_ROLE)
  @Delete('sections/:id/channels/:channelId')
  removeSectionChannel(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @Param('id') id: string,
    @Param('channelId') channelId: string,
  ) {
    return this.chat.removeSectionChannel(orgId, user.id, id, channelId);
  }
}
