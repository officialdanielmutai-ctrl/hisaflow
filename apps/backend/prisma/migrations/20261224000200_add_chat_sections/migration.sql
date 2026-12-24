-- Team Chat Layer 7 — user-defined sidebar sections (additive only).

-- CreateTable
CREATE TABLE "chat_sections" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "chat_sections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "chat_section_items" (
    "id" TEXT NOT NULL,
    "section_id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "channel_id" TEXT NOT NULL,
    "position" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "chat_section_items_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "chat_sections_organization_id_user_id_idx" ON "chat_sections"("organization_id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "chat_section_items_section_id_channel_id_key" ON "chat_section_items"("section_id", "channel_id");

-- CreateIndex
CREATE INDEX "chat_section_items_section_id_idx" ON "chat_section_items"("section_id");

-- AddForeignKey
ALTER TABLE "chat_section_items" ADD CONSTRAINT "chat_section_items_section_id_fkey" FOREIGN KEY ("section_id") REFERENCES "chat_sections"("id") ON DELETE CASCADE ON UPDATE CASCADE;
