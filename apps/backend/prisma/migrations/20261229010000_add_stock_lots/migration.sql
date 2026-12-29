-- Stock upgrade Layer 2 — lots (additive only; rollback = drop the new table /
-- enum types and the new nullable/defaulted columns; no existing data touched).

CREATE TYPE "StockTrackingMode" AS ENUM ('NONE', 'LOT', 'LOT_EXPIRY');
CREATE TYPE "StockBatchStatus" AS ENUM ('ACTIVE', 'QUARANTINED', 'EXPIRED', 'DEPLETED', 'RECALLED');

ALTER TABLE "inventory_items"
  ADD COLUMN "tracking_mode" "StockTrackingMode" NOT NULL DEFAULT 'NONE',
  ADD COLUMN "base_unit" TEXT,
  ADD COLUMN "allow_sell_expired" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "lead_time_days" INTEGER;

ALTER TABLE "stock_batches"
  ALTER COLUMN "expiry_date" DROP NOT NULL,
  ADD COLUMN "quantity_received" DECIMAL(12, 3),
  ADD COLUMN "unit_cost" DECIMAL(12, 2),
  ADD COLUMN "supplier_name" TEXT,
  ADD COLUMN "receipt_transaction_id" TEXT,
  ADD COLUMN "status" "StockBatchStatus" NOT NULL DEFAULT 'ACTIVE',
  ADD COLUMN "note" TEXT;

CREATE TABLE "inventory_transaction_lots" (
    "id" TEXT NOT NULL,
    "organization_id" TEXT NOT NULL,
    "transaction_id" TEXT NOT NULL,
    "lot_id" TEXT NOT NULL,
    "inventory_item_id" TEXT NOT NULL,
    "quantity" DECIMAL(12, 3) NOT NULL,
    "unit_cost" DECIMAL(12, 2),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "inventory_transaction_lots_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "inventory_transaction_lots_organization_id_idx" ON "inventory_transaction_lots"("organization_id");
CREATE INDEX "inventory_transaction_lots_transaction_id_idx" ON "inventory_transaction_lots"("transaction_id");
CREATE INDEX "inventory_transaction_lots_lot_id_idx" ON "inventory_transaction_lots"("lot_id");
CREATE INDEX "inventory_transaction_lots_inventory_item_id_idx" ON "inventory_transaction_lots"("inventory_item_id");

ALTER TABLE "inventory_transaction_lots"
  ADD CONSTRAINT "inventory_transaction_lots_transaction_id_fkey"
  FOREIGN KEY ("transaction_id") REFERENCES "inventory_transactions"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "inventory_transaction_lots"
  ADD CONSTRAINT "inventory_transaction_lots_lot_id_fkey"
  FOREIGN KEY ("lot_id") REFERENCES "stock_batches"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;
