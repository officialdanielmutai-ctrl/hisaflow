-- Team Chat (HisaFlow Team Chat Build Framework) — additive only.
-- New enums/tables for channels, DMs, messages, threads, reactions, mentions,
-- follows, saves, pins, attachments, linked records, the event log and presence.

-- CreateEnum
CREATE TYPE "ChatChannelType" AS ENUM ('CHANNEL', 'DM', 'GROUP_DM');

-- CreateEnum
CREATE TYPE "ChatVisibility" AS ENUM ('PUBLIC', 'PRIVATE');

-- CreateEnum
CREATE TYPE "ChatMemberRole" AS ENUM ('OWNER', 'MEMBER');

-- CreateEnum
CREATE TYPE "ChatNotificationLevel" AS ENUM ('DEFAULT', 'FOCUSED', 'MENTIONS_ONLY', 'DISABLED');

-- CreateTable
CREATE TABLE "chat_channels" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "type" "ChatChannelType" NOT NULL DEFAULT 'CHANNEL',
    "visibility" "ChatVisibility" NOT NULL DEFAULT 'PUBLIC',
    "name" TEXT,
    "slug" TEXT,
    "topic" TEXT,
    "dm_key" TEXT,
    "is_system" BOOLEAN NOT NULL DEFAULT false,
    "system_key" TEXT,
    "next_seq" INTEGER NOT NULL DEFAULT 0,
    "allow_channel_mention" BOOLEAN NOT NULL DEFAULT true,
    "archived_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    "created_by_id" TEXT,

    CONSTRAINT "chat_channels_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chat_members" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "channel_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "role" "ChatMemberRole" NOT NULL DEFAULT 'MEMBER',
    "last_read_seq" INTEGER NOT NULL DEFAULT 0,
    "notification_level" "ChatNotificationLevel" NOT NULL DEFAULT 'DEFAULT',
    "muted_until" TIMESTAMP(3),
    "pinned_at" TIMESTAMP(3),
    "closed_at" TIMESTAMP(3),
    "joined_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMP(3),

    CONSTRAINT "chat_members_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chat_messages" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "channel_id" TEXT NOT NULL,
    "author_id" TEXT,
    "seq" INTEGER NOT NULL,
    "body" TEXT NOT NULL,
    "thread_root_id" TEXT,
    "also_sent_to_channel" BOOLEAN NOT NULL DEFAULT false,
    "mentions_channel" BOOLEAN NOT NULL DEFAULT false,
    "client_message_id" TEXT,
    "edited_at" TIMESTAMP(3),
    "deleted_at" TIMESTAMP(3),
    "reply_count" INTEGER NOT NULL DEFAULT 0,
    "last_reply_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chat_reactions" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "message_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "emoji" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_reactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chat_mentions" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "message_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_mentions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chat_thread_follows" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "thread_root_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_thread_follows_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chat_saved_messages" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "message_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_saved_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chat_pins" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "channel_id" TEXT NOT NULL,
    "message_id" TEXT NOT NULL,
    "created_by_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_pins_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chat_attachments" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "message_id" TEXT,
    "uploader_id" TEXT NOT NULL,
    "file_name" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "size" INTEGER NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "storage_key" TEXT NOT NULL,
    "thumbnail_key" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_attachments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chat_attachment_blobs" (
    "key" TEXT NOT NULL,
    "data" BYTEA NOT NULL,

    CONSTRAINT "chat_attachment_blobs_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "chat_linked_records" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "message_id" TEXT NOT NULL,
    "record_kind" TEXT NOT NULL,
    "record_id" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_linked_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chat_events" (
    "id" SERIAL NOT NULL,
    "organization_id" TEXT NOT NULL,
    "channel_id" TEXT,
    "type" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chat_presence" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "visible" BOOLEAN NOT NULL DEFAULT false,
    "active_chat_id" TEXT,
    "last_seen_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_presence_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "chat_channels_dm_key_key" ON "chat_channels"("dm_key");

-- CreateIndex
CREATE UNIQUE INDEX "chat_channels_organization_id_slug_key" ON "chat_channels"("organization_id", "slug");

-- CreateIndex
CREATE UNIQUE INDEX "chat_channels_organization_id_system_key_key" ON "chat_channels"("organization_id", "system_key");

-- CreateIndex
CREATE INDEX "chat_channels_organization_id_type_idx" ON "chat_channels"("organization_id", "type");

-- CreateIndex
CREATE INDEX "chat_channels_organization_id_archived_at_idx" ON "chat_channels"("organization_id", "archived_at");

-- CreateIndex
CREATE UNIQUE INDEX "chat_members_channel_id_user_id_key" ON "chat_members"("channel_id", "user_id");

-- CreateIndex
CREATE INDEX "chat_members_organization_id_user_id_idx" ON "chat_members"("organization_id", "user_id");

-- CreateIndex
CREATE INDEX "chat_members_user_id_channel_id_idx" ON "chat_members"("user_id", "channel_id");

-- CreateIndex
CREATE UNIQUE INDEX "chat_messages_channel_id_seq_key" ON "chat_messages"("channel_id", "seq");

-- CreateIndex
CREATE INDEX "chat_messages_channel_id_thread_root_id_seq_idx" ON "chat_messages"("channel_id", "thread_root_id", "seq");

-- CreateIndex
CREATE INDEX "chat_messages_channel_id_created_at_idx" ON "chat_messages"("channel_id", "created_at");

-- CreateIndex
CREATE INDEX "chat_messages_organization_id_created_at_idx" ON "chat_messages"("organization_id", "created_at");

-- CreateIndex
CREATE INDEX "chat_messages_author_id_client_message_id_idx" ON "chat_messages"("author_id", "client_message_id");

-- Idempotent send: a clientMessageId is unique per author (partial index so
-- NULLs — messages sent without a client id — stay unconstrained).
CREATE UNIQUE INDEX "chat_messages_author_client_message_id_unique" ON "chat_messages"("author_id", "client_message_id") WHERE "client_message_id" IS NOT NULL;

-- CreateIndex
CREATE UNIQUE INDEX "chat_reactions_message_id_user_id_emoji_key" ON "chat_reactions"("message_id", "user_id", "emoji");

-- CreateIndex
CREATE INDEX "chat_reactions_message_id_idx" ON "chat_reactions"("message_id");

-- CreateIndex
CREATE UNIQUE INDEX "chat_mentions_message_id_user_id_key" ON "chat_mentions"("message_id", "user_id");

-- CreateIndex
CREATE INDEX "chat_mentions_user_id_created_at_idx" ON "chat_mentions"("user_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "chat_thread_follows_thread_root_id_user_id_key" ON "chat_thread_follows"("thread_root_id", "user_id");

-- CreateIndex
CREATE INDEX "chat_thread_follows_user_id_thread_root_id_idx" ON "chat_thread_follows"("user_id", "thread_root_id");

-- CreateIndex
CREATE UNIQUE INDEX "chat_saved_messages_message_id_user_id_key" ON "chat_saved_messages"("message_id", "user_id");

-- CreateIndex
CREATE INDEX "chat_saved_messages_user_id_created_at_idx" ON "chat_saved_messages"("user_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "chat_pins_channel_id_message_id_key" ON "chat_pins"("channel_id", "message_id");

-- CreateIndex
CREATE INDEX "chat_pins_channel_id_idx" ON "chat_pins"("channel_id");

-- CreateIndex
CREATE UNIQUE INDEX "chat_attachments_storage_key_key" ON "chat_attachments"("storage_key");

-- CreateIndex
CREATE INDEX "chat_attachments_message_id_idx" ON "chat_attachments"("message_id");

-- CreateIndex
CREATE INDEX "chat_attachments_organization_id_idx" ON "chat_attachments"("organization_id");

-- CreateIndex
CREATE INDEX "chat_linked_records_message_id_idx" ON "chat_linked_records"("message_id");

-- CreateIndex
CREATE INDEX "chat_linked_records_organization_id_record_kind_record_id_idx" ON "chat_linked_records"("organization_id", "record_kind", "record_id");

-- CreateIndex
CREATE INDEX "chat_events_organization_id_id_idx" ON "chat_events"("organization_id", "id");

-- CreateIndex
CREATE INDEX "chat_events_channel_id_id_idx" ON "chat_events"("channel_id", "id");

-- CreateIndex
CREATE UNIQUE INDEX "chat_presence_organization_id_user_id_key" ON "chat_presence"("organization_id", "user_id");

-- AddForeignKey
ALTER TABLE "chat_members" ADD CONSTRAINT "chat_members_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "chat_channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "chat_channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_messages" ADD CONSTRAINT "chat_messages_thread_root_id_fkey" FOREIGN KEY ("thread_root_id") REFERENCES "chat_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_reactions" ADD CONSTRAINT "chat_reactions_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "chat_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_mentions" ADD CONSTRAINT "chat_mentions_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "chat_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_saved_messages" ADD CONSTRAINT "chat_saved_messages_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "chat_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_pins" ADD CONSTRAINT "chat_pins_channel_id_fkey" FOREIGN KEY ("channel_id") REFERENCES "chat_channels"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_pins" ADD CONSTRAINT "chat_pins_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "chat_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_attachments" ADD CONSTRAINT "chat_attachments_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "chat_messages"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_attachment_blobs" ADD CONSTRAINT "chat_attachment_blobs_key_fkey" FOREIGN KEY ("key") REFERENCES "chat_attachments"("storage_key") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "chat_linked_records" ADD CONSTRAINT "chat_linked_records_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "chat_messages"("id") ON DELETE CASCADE ON UPDATE CASCADE;
