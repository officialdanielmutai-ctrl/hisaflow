-- CreateEnum
CREATE TYPE "EtimsMode" AS ENUM ('NONE', 'LITE', 'VSCU_INTEGRATED');

-- CreateEnum
CREATE TYPE "TaxCategoryKind" AS ENUM ('STANDARD', 'ZERO_RATED', 'EXEMPT', 'NON_VAT', 'LEVY', 'EXCISE', 'TOT', 'OTHER');

-- CreateEnum
CREATE TYPE "TaxCatalogStatus" AS ENUM ('DRAFT', 'VERIFIED', 'RETIRED');

-- Extend admin roles. Catalogue changes require separate editor and verifier accounts.
ALTER TYPE "AdminRole" ADD VALUE 'TAX_EDITOR';
ALTER TYPE "AdminRole" ADD VALUE 'TAX_VERIFIER';

-- New tax-profile fields intentionally default to unregistered/no eTIMS.
ALTER TABLE "tax_registrations"
    ADD COLUMN "branch_id" TEXT NOT NULL DEFAULT '00',
    ADD COLUMN "default_tax_category_id" TEXT,
    ADD COLUMN "etims_mode" "EtimsMode" NOT NULL DEFAULT 'NONE',
    ADD COLUMN "prices_include_tax" BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN "turnover_tax_registered" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "vat_registered" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE "tax_categories" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" "TaxCategoryKind" NOT NULL,
    "rate" DECIMAL(7,4) NOT NULL,
    "legal_reference" TEXT NOT NULL,
    "source_url" TEXT NOT NULL,
    "effective_from" TIMESTAMP(3) NOT NULL,
    "effective_to" TIMESTAMP(3),
    "status" "TaxCatalogStatus" NOT NULL DEFAULT 'DRAFT',
    "created_by_id" TEXT,
    "created_by_name" TEXT,
    "verified_by_id" TEXT,
    "verified_by_name" TEXT,
    "verified_at" TIMESTAMP(3),
    "retired_by_id" TEXT,
    "retired_at" TIMESTAMP(3),
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "tax_categories_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "etims_tax_type_maps" (
    "id" TEXT NOT NULL,
    "tax_category_id" TEXT NOT NULL,
    "etims_code" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "source_reference" TEXT NOT NULL,
    "source_url" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "etims_tax_type_maps_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "item_classifications" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "parent_code" TEXT,
    "source" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "item_classifications_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "tax_rules" (
    "id" TEXT NOT NULL,
    "tax_category_id" TEXT NOT NULL,
    "scope_vertical" TEXT,
    "scope_category" TEXT,
    "keyword" TEXT,
    "precedence" INTEGER NOT NULL DEFAULT 100,
    "effective_from" TIMESTAMP(3) NOT NULL,
    "effective_to" TIMESTAMP(3),
    "status" "TaxCatalogStatus" NOT NULL DEFAULT 'DRAFT',
    "legal_reference" TEXT,
    "source_url" TEXT,
    "created_by_id" TEXT,
    "created_by_name" TEXT,
    "verified_by_id" TEXT,
    "verified_by_name" TEXT,
    "verified_at" TIMESTAMP(3),
    "notes" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "tax_rules_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "tax_categories_code_status_idx" ON "tax_categories"("code", "status");
CREATE INDEX "tax_categories_kind_status_idx" ON "tax_categories"("kind", "status");
CREATE INDEX "tax_categories_effective_from_effective_to_idx" ON "tax_categories"("effective_from", "effective_to");
CREATE INDEX "etims_tax_type_maps_etims_code_idx" ON "etims_tax_type_maps"("etims_code");
CREATE UNIQUE INDEX "etims_tax_type_maps_tax_category_id_etims_code_key" ON "etims_tax_type_maps"("tax_category_id", "etims_code");
CREATE UNIQUE INDEX "item_classifications_code_key" ON "item_classifications"("code");
CREATE INDEX "item_classifications_name_idx" ON "item_classifications"("name");
CREATE INDEX "tax_rules_status_scope_vertical_idx" ON "tax_rules"("status", "scope_vertical");
CREATE INDEX "tax_rules_tax_category_id_idx" ON "tax_rules"("tax_category_id");

ALTER TABLE "tax_registrations"
    ADD CONSTRAINT "tax_registrations_default_tax_category_id_fkey"
    FOREIGN KEY ("default_tax_category_id") REFERENCES "tax_categories"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "etims_tax_type_maps"
    ADD CONSTRAINT "etims_tax_type_maps_tax_category_id_fkey"
    FOREIGN KEY ("tax_category_id") REFERENCES "tax_categories"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "tax_rules"
    ADD CONSTRAINT "tax_rules_tax_category_id_fkey"
    FOREIGN KEY ("tax_category_id") REFERENCES "tax_categories"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
