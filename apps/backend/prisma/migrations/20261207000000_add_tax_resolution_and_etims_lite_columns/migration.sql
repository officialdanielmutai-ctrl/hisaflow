-- Additive migration for Phase B/C/E tax resolution, line snapshots, and eTIMS Lite tracking

DO $$ BEGIN
    CREATE TYPE "TaxAssignmentSource" AS ENUM ('EXPLICIT', 'INHERITED', 'SUGGESTED', 'NEEDS_REVIEW');
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

DO $$ BEGIN
    CREATE TYPE "KraLiteStatus" AS ENUM ('PENDING_KRA', 'ISSUED_KRA');
EXCEPTION
    WHEN duplicate_object THEN null;
END $$;

ALTER TABLE "products"
    ADD COLUMN IF NOT EXISTS "tax_category_id" TEXT,
    ADD COLUMN IF NOT EXISTS "tax_source" "TaxAssignmentSource",
    ADD COLUMN IF NOT EXISTS "item_classification_code" TEXT,
    ADD COLUMN IF NOT EXISTS "packaging_unit_code" TEXT,
    ADD COLUMN IF NOT EXISTS "quantity_unit_code" TEXT,
    ADD COLUMN IF NOT EXISTS "origin_country" TEXT,
    ADD COLUMN IF NOT EXISTS "product_type" TEXT,
    ADD COLUMN IF NOT EXISTS "tax_confirmed_by_id" TEXT,
    ADD COLUMN IF NOT EXISTS "tax_confirmed_at" TIMESTAMP(3);

ALTER TABLE "inventory_items"
    ADD COLUMN IF NOT EXISTS "tax_category_id" TEXT,
    ADD COLUMN IF NOT EXISTS "tax_source" "TaxAssignmentSource",
    ADD COLUMN IF NOT EXISTS "item_classification_code" TEXT,
    ADD COLUMN IF NOT EXISTS "packaging_unit_code" TEXT,
    ADD COLUMN IF NOT EXISTS "quantity_unit_code" TEXT,
    ADD COLUMN IF NOT EXISTS "origin_country" TEXT,
    ADD COLUMN IF NOT EXISTS "product_type" TEXT,
    ADD COLUMN IF NOT EXISTS "tax_confirmed_by_id" TEXT,
    ADD COLUMN IF NOT EXISTS "tax_confirmed_at" TIMESTAMP(3);

ALTER TABLE "table_order_items"
    ADD COLUMN IF NOT EXISTS "net_amount" DECIMAL(12,2),
    ADD COLUMN IF NOT EXISTS "tax_amount" DECIMAL(12,2),
    ADD COLUMN IF NOT EXISTS "gross_amount" DECIMAL(12,2),
    ADD COLUMN IF NOT EXISTS "tax_rate" DECIMAL(5,4),
    ADD COLUMN IF NOT EXISTS "tax_category_id" TEXT,
    ADD COLUMN IF NOT EXISTS "tax_category_code" TEXT,
    ADD COLUMN IF NOT EXISTS "tax_category_name" TEXT,
    ADD COLUMN IF NOT EXISTS "tax_rule_id" TEXT,
    ADD COLUMN IF NOT EXISTS "tax_rule_reason" TEXT,
    ADD COLUMN IF NOT EXISTS "needs_review" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "inventory_transactions"
    ADD COLUMN IF NOT EXISTS "net_amount" DECIMAL(12,2),
    ADD COLUMN IF NOT EXISTS "tax_amount" DECIMAL(12,2),
    ADD COLUMN IF NOT EXISTS "gross_amount" DECIMAL(12,2),
    ADD COLUMN IF NOT EXISTS "tax_rate" DECIMAL(5,4),
    ADD COLUMN IF NOT EXISTS "tax_category_id" TEXT,
    ADD COLUMN IF NOT EXISTS "tax_category_code" TEXT,
    ADD COLUMN IF NOT EXISTS "tax_category_name" TEXT,
    ADD COLUMN IF NOT EXISTS "tax_rule_id" TEXT,
    ADD COLUMN IF NOT EXISTS "tax_rule_reason" TEXT,
    ADD COLUMN IF NOT EXISTS "needs_review" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS "kra_status" "KraLiteStatus",
    ADD COLUMN IF NOT EXISTS "kra_invoice_no" TEXT,
    ADD COLUMN IF NOT EXISTS "kra_credit_note_no" TEXT,
    ADD COLUMN IF NOT EXISTS "kra_recorded_by_id" TEXT,
    ADD COLUMN IF NOT EXISTS "kra_recorded_at" TIMESTAMP(3);

ALTER TABLE "rooms"
    ADD COLUMN IF NOT EXISTS "tax_category_id" TEXT,
    ADD COLUMN IF NOT EXISTS "tax_source" "TaxAssignmentSource",
    ADD COLUMN IF NOT EXISTS "item_classification_code" TEXT;

ALTER TABLE "invoices"
    ADD COLUMN IF NOT EXISTS "kra_status" "KraLiteStatus",
    ADD COLUMN IF NOT EXISTS "kra_invoice_no" TEXT,
    ADD COLUMN IF NOT EXISTS "kra_credit_note_no" TEXT,
    ADD COLUMN IF NOT EXISTS "kra_recorded_by_id" TEXT,
    ADD COLUMN IF NOT EXISTS "kra_recorded_at" TIMESTAMP(3);

ALTER TABLE "invoice_line_items"
    ADD COLUMN IF NOT EXISTS "tax_rule_id" TEXT,
    ADD COLUMN IF NOT EXISTS "tax_rule_reason" TEXT,
    ADD COLUMN IF NOT EXISTS "needs_review" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "fee_structures"
    ADD COLUMN IF NOT EXISTS "tax_category_id" TEXT,
    ADD COLUMN IF NOT EXISTS "tax_source" "TaxAssignmentSource",
    ADD COLUMN IF NOT EXISTS "item_classification_code" TEXT;

ALTER TABLE "service_plans"
    ADD COLUMN IF NOT EXISTS "tax_category_id" TEXT,
    ADD COLUMN IF NOT EXISTS "tax_source" "TaxAssignmentSource",
    ADD COLUMN IF NOT EXISTS "item_classification_code" TEXT;
