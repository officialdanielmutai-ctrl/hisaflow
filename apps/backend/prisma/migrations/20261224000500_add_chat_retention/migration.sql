-- Team Chat Layer 9 — organisation message-retention setting (additive only).

CREATE TABLE "chat_retention_settings" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "retention_days" INTEGER,
    "updated_by_id" TEXT,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "chat_retention_settings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "chat_retention_settings_organization_id_key" ON "chat_retention_settings"("organization_id");
