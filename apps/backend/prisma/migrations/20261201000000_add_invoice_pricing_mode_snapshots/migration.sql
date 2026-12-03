ALTER TABLE "invoices"
    ADD COLUMN "prices_include_tax" BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN "source_room_total" DECIMAL(12,2),
    ADD COLUMN "source_consumption_total" DECIMAL(12,2),
    ADD COLUMN "source_adjustments_total" DECIMAL(12,2),
    ADD COLUMN "tax_category_id" TEXT,
    ADD COLUMN "tax_category_code" TEXT,
    ADD COLUMN "tax_category_name" TEXT,
    ADD COLUMN "tax_rate" DECIMAL(7,4) NOT NULL DEFAULT 0;

ALTER TABLE "invoice_line_items"
    ADD COLUMN "tax_category_id" TEXT,
    ADD COLUMN "tax_category_code" TEXT,
    ADD COLUMN "tax_category_name" TEXT;

ALTER TABLE "invoices"
    ADD CONSTRAINT "invoices_tax_category_id_fkey"
    FOREIGN KEY ("tax_category_id") REFERENCES "tax_categories"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "invoice_line_items"
    ADD CONSTRAINT "invoice_line_items_tax_category_id_fkey"
    FOREIGN KEY ("tax_category_id") REFERENCES "tax_categories"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
