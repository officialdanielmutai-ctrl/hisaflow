-- Rename legacy "Default" variants to their parent product's name.
-- Case-insensitive on the literal 'default'; only variants that have a parent product.
UPDATE "inventory_items" AS i
SET "name" = p."name"
FROM "products" AS p
WHERE i."product_id" = p."id"
  AND lower(btrim(i."name")) = 'default';
