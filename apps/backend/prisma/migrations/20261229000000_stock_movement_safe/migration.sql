-- Stock upgrade Layer 1 — safe stock movements.
-- Additive nullable snapshot columns on inventory_transactions + idempotency
-- key (unique per org; Postgres keeps multiple NULL client_request_id rows).

ALTER TABLE "inventory_transactions"
  ADD COLUMN "entered_quantity" DECIMAL(12, 3),
  ADD COLUMN "entered_pack_level_id" TEXT,
  ADD COLUMN "unit_price" DECIMAL(12, 2),
  ADD COLUMN "unit_cost" DECIMAL(12, 2),
  ADD COLUMN "net_revenue" DECIMAL(12, 2),
  ADD COLUMN "cost_of_goods" DECIMAL(12, 2),
  ADD COLUMN "is_estimated" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "client_request_id" TEXT;

CREATE UNIQUE INDEX "inventory_transactions_organization_id_client_request_id_key"
  ON "inventory_transactions"("organization_id", "client_request_id");
