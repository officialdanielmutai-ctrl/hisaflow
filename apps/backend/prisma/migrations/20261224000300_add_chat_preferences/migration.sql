-- Team Chat Layer 9 — per-user quiet hours + push preview preference.
-- Additive only.

CREATE TABLE "chat_user_preferences" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "quiet_start" INTEGER,
    "quiet_end" INTEGER,
    "previews_off" BOOLEAN NOT NULL DEFAULT false,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "chat_user_preferences_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "chat_user_preferences_organization_id_user_id_key" ON "chat_user_preferences"("organization_id", "user_id");
