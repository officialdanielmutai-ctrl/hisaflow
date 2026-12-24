-- Team Chat Layer 9 — shared rate-limit counters (additive only).

CREATE TABLE "chat_rate_counters" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "bucket" INTEGER NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "chat_rate_counters_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "chat_rate_counters_key_bucket_key" ON "chat_rate_counters"("key", "bucket");

CREATE INDEX "chat_rate_counters_bucket_idx" ON "chat_rate_counters"("bucket");
