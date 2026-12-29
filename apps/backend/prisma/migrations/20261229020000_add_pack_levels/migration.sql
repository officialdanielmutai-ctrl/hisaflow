-- Stock upgrade Layer 3 — pack-level hierarchy (additive only).
-- Legacy flat packaging rows become base-level rows (parent_level_id NULL,
-- quantityPerUnit remains their absolute base quantity); the new flags default truE.

ALTER TABLE "packaging_units"
  ADD COLUMN "parent_level_id" TEXT,
  ADD COLUMN "units_per_parent" INTEGER,
  ADD COLUMN "can_sell" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "can_buy" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "can_count" BOOLEAN NOT NULL DEFAULT true;

CREATE INDEX "packaging_units_parent_level_id_idx" ON "packaging_units"("parent_level_id");

ALTER TABLE "packaging_units"
  ADD CONSTRAINT "packaging_units_parent_level_id_fkey"
  FOREIGN KEY ("parent_level_id") REFERENCES "packaging_units"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
