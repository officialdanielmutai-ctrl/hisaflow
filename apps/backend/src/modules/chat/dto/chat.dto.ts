import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  MaxLength,
  Max,
  Min,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { ChatNotificationLevel, ChatVisibility } from '@prisma/client';

export class CreateChatChannelDto {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name!: string;

  @IsOptional()
  @IsEnum(ChatVisibility)
  visibility?: ChatVisibility;

  @IsOptional()
  @IsString()
  @MaxLength(250)
  topic?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(500)
  @IsString({ each: true })
  memberIds?: string[];
}

export class CreateChatDmDto {
  @IsArray()
  @ArrayMaxSize(14)
  @IsString({ each: true })
  userIds!: string[];
}

export class ChatLinkedRecordInputDto {
  @IsIn(['product', 'invoice', 'booking', 'note', 'subscriber', 'guest', 'student'])
  recordKind!: string;

  @IsString()
  @MaxLength(100)
  recordId!: string;
}

export class SendChatMessageDto {
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  body!: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  clientMessageId?: string;

  @IsOptional()
  @IsString()
  threadRootId?: string;

  @IsOptional()
  @IsBoolean()
  alsoSendToChannel?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  mentionUserIds?: string[];

  @IsOptional()
  @IsBoolean()
  mentionsChannel?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(4)
  @IsString({ each: true })
  attachmentIds?: string[];

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => ChatLinkedRecordInputDto)
  linkedRecords?: ChatLinkedRecordInputDto[];
}

export class EditChatMessageDto {
  @IsString()
  @MinLength(1)
  @MaxLength(4000)
  body!: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(50)
  @IsString({ each: true })
  mentionUserIds?: string[];

  @IsOptional()
  @IsBoolean()
  mentionsChannel?: boolean;
}

export class MarkChatReadDto {
  @IsInt()
  @Min(0)
  seq!: number;
}

export class ChatReactionDto {
  @IsString()
  @MinLength(1)
  @MaxLength(32)
  emoji!: string;
}

export class ChatInviteMembersDto {
  @IsArray()
  @ArrayMaxSize(200)
  @IsString({ each: true })
  userIds!: string[];
}

export class UpdateChatChannelDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(250)
  topic?: string;

  @IsOptional()
  @IsEnum(ChatVisibility)
  visibility?: ChatVisibility;

  @IsOptional()
  @IsBoolean()
  allowChannelMention?: boolean;
}

export class ChatMemberSettingsDto {
  @IsOptional()
  @IsEnum(ChatNotificationLevel)
  notificationLevel?: ChatNotificationLevel;

  /** ISO timestamp; null clears the mute. */
  @IsOptional()
  @IsString()
  mutedUntil?: string | null;

  @IsOptional()
  @IsBoolean()
  pinned?: boolean;

  @IsOptional()
  @IsBoolean()
  closed?: boolean;
}

export class ChatPresenceDto {
  @IsBoolean()
  visible!: boolean;

  @IsOptional()
  @IsString()
  activeChatId?: string;
}

export class CreateChatSectionDto {
  @IsString()
  @MinLength(1)
  @MaxLength(60)
  name!: string;
}

export class AddChatSectionChannelDto {
  @IsString()
  channelId!: string;
}

export class ChatPreferencesDto {
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1439)
  quietStart?: number | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(1439)
  quietEnd?: number | null;

  @IsOptional()
  @IsBoolean()
  previewsOff?: boolean;
}

export class ChatRetentionDto {
  /** null = keep indefinitely. */
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(3650)
  retentionDays?: number | null;
}
