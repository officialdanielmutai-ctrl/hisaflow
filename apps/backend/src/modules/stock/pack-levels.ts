export interface PackLevelNode {
  id: string;
  name: string;
  /** Absolute base quantity for a base-level node; recomputed for children. */
  quantityPerUnit: number;
  parentLevelId?: string | null;
  unitsPerParent?: number | null;
  canSell?: boolean;
  canBuy?: boolean;
  canCount?: boolean;
}

export class PackLevelValidationError extends Error {}

/**
 * Computes the absolute base quantity of every pack level in a variant's tree:
 * a base level's `quantityPerUnit`, or `unitsPerParent × parent.baseQuantity`
 * for a nested level. Rejects cycles, missing parents and non-positive /
 * non-integer factors.
 */
export function computePackLevelBaseQuantities(
  nodes: PackLevelNode[],
): Map<string, number> {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const cache = new Map<string, number>();
  const visiting = new Set<string>();

  const resolve = (node: PackLevelNode): number => {
    const cached = cache.get(node.id);
    if (cached !== undefined) return cached;
    if (visiting.has(node.id)) {
      throw new PackLevelValidationError(
        `Pack level cycle detected at ${node.name}`,
      );
    }
    visiting.add(node.id);
    let base: number;
    if (node.parentLevelId) {
      const parent = byId.get(node.parentLevelId);
      if (!parent) {
        throw new PackLevelValidationError(
          `Parent pack level not found for ${node.name}`,
        );
      }
      const factor = node.unitsPerParent;
      if (!Number.isInteger(factor) || (factor as number) <= 0) {
        throw new PackLevelValidationError(
          `unitsPerParent must be a positive integer for ${node.name}`,
        );
      }
      base = (factor as number) * resolve(parent);
    } else {
      const quantity = node.quantityPerUnit;
      if (!Number.isInteger(quantity) || quantity <= 0) {
        throw new PackLevelValidationError(
          `quantityPerUnit must be a positive integer for ${node.name}`,
        );
      }
      base = quantity;
    }
    visiting.delete(node.id);
    cache.set(node.id, base);
    return base;
  };

  for (const node of nodes) resolve(node);
  return cache;
}

/**
 * Human display of a base quantity in the largest pack levels:
 * 1440 capsules → "1 box + 0 …"? It will read "1 box" (largest first); 4 boxes
 * + 21 cans of 60 → "4 box + 21 can (… base unit remainder only if needed)".
 */
export function formatMixedQuantity(
  baseQuantity: number,
  nodes: PackLevelNode[],
  baseUnit = 'units',
): string {
  const quantities = computePackLevelBaseQuantities(nodes);
  const ordered = [...nodes].sort(
    (a, b) =>
      (quantities.get(b.id) ?? 0) - (quantities.get(a.id) ?? 0),
  );
  const round3 = (value: number) => Math.round(value * 1000) / 1000;
  let remaining = round3(baseQuantity);
  const parts: string[] = [];
  for (const node of ordered) {
    const quantity = quantities.get(node.id) ?? 0;
    if (quantity <= 0) continue;
    const count = Math.floor(remaining / quantity + 1e-9);
    if (count > 0) {
      parts.push(`${count} ${node.name}`);
      remaining = round3(remaining - count * quantity);
    }
  }
  if (remaining > 0.0005) parts.push(`${remaining} ${baseUnit}`);
  return parts.length > 0 ? parts.join(' + ') : `0 ${baseUnit}`;
}
