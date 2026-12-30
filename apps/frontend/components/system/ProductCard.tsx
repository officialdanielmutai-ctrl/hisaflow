import {
  PackageOpen,
  AlertTriangle,
  CheckCircle,
  ChevronDown,
  ChevronUp,
  MoreVertical,
  Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { createPortal } from 'react-dom';
import type { Product, InventoryItem } from '@/services/inventory.service';
import { formatCurrency } from '@/lib/utils';
import { useMyOrganization } from '@/hooks/useMyOrganization';
import { useRole } from '@/hooks/useRole';

interface ProductCardProps {
  product: Product;
  onClick?: (variant: InventoryItem) => void;
  /** Called when the user chooses the permanent Delete action (parent confirms). */
  onRequestDelete?: (product: Product) => void;
}

const LONG_PRESS_MS = 550;

export default function ProductCard({
  product,
  onClick,
  onRequestDelete,
}: ProductCardProps) {
  const { membership } = useMyOrganization();
  const { isStaff, canEditInventory } = useRole();
  const currency = membership?.organization.currency || 'KES';
  const [expanded, setExpanded] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressOrigin = useRef<{ x: number; y: number } | null>(null);
  const suppressClick = useRef(false);
  const canDelete = Boolean(onRequestDelete) && canEditInventory;

  useEffect(
    () => () => {
      if (longPressTimer.current) clearTimeout(longPressTimer.current);
    },
    [],
  );

  useEffect(() => {
    if (!menu) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenu(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [menu]);

  const cancelLongPress = () => {
    if (longPressTimer.current) clearTimeout(longPressTimer.current);
    longPressTimer.current = null;
    longPressOrigin.current = null;
  };

  const openMenuAt = (x: number, y: number) => {
    const width = 210;
    const height = 64;
    const left =
      typeof window !== 'undefined'
        ? Math.max(8, Math.min(x, window.innerWidth - width - 8))
        : x;
    const top =
      typeof window !== 'undefined'
        ? Math.max(8, Math.min(y, window.innerHeight - height - 8))
        : y;
    setMenu({ x: left, y: top });
  };

  const startLongPress = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!canDelete) return;
    // Left button / touch only; undefined appears in some synthetic events.
    if (event.button !== undefined && event.button !== 0) return;
    // Buttons inside the card keep their own behaviour (more, chevron, etc).
    if ((event.target as HTMLElement).closest('button')) return;
    cancelLongPress();
    suppressClick.current = false;
    const x = event.clientX;
    const y = event.clientY;
    longPressOrigin.current = { x, y };
    longPressTimer.current = setTimeout(() => {
      suppressClick.current = true;
      openMenuAt(x, y);
    }, LONG_PRESS_MS);
  };

  const moveLongPress = (event: React.PointerEvent<HTMLDivElement>) => {
    const origin = longPressOrigin.current;
    if (!origin) return;
    if (
      Math.abs(event.clientX - origin.x) > 10 ||
      Math.abs(event.clientY - origin.y) > 10
    ) {
      cancelLongPress();
    }
  };

  const handleContextMenu = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!canDelete) return;
    event.preventDefault();
    cancelLongPress();
    openMenuAt(event.clientX, event.clientY);
  };

  const toggleExpanded = () => {
    if (suppressClick.current) {
      suppressClick.current = false;
      return;
    }
    setExpanded((current) => !current);
  };

  const totalQuantity = product.variants.reduce((sum, v) => sum + Number(v.quantity), 0);
  const totalVolume = product.variants.reduce((sum, v) => {
    if (v.measureValue && v.measureUnit) {
      return sum + (Number(v.measureValue) * Number(v.quantity));
    }
    return sum;
  }, 0);
  const volumeUnit = product.variants.find(v => v.measureUnit)?.measureUnit || '';
  // Use the first variant's unit if all variants share the same unit, otherwise show generic
  const allSameUnit = product.variants.every(v => v.unit === product.variants[0]?.unit);
  const displayUnit = allSameUnit ? (product.variants[0]?.unit || 'units') : 'units';
  // Pluralise only if the unit doesn't already end in s/es
  const pluralUnit = (qty: number, unit: string) => {
    if (!unit) return '';
    if (qty === 1) return unit;
    if (unit.toLowerCase().endsWith('s')) return unit;
    return unit + 's';
  };

  const formatHierarchicalQty = (qty: number, baseUnit: string, packaging: { name: string, quantityPerUnit: number }[]) => {
    if (!packaging || packaging.length === 0) return `${qty.toLocaleString()} ${pluralUnit(qty, baseUnit)}`;
    
    const sortedPacks = [...packaging].sort((a, b) => b.quantityPerUnit - a.quantityPerUnit);
    let remaining = qty;
    const parts = [];
    
    for (const pack of sortedPacks) {
      if (pack.quantityPerUnit <= 0) continue;
      const count = Math.floor(remaining / pack.quantityPerUnit);
      if (count > 0) {
        parts.push(`${count.toLocaleString()} ${pluralUnit(count, pack.name)}`);
        remaining = remaining % pack.quantityPerUnit;
      }
    }
    
    if (remaining > 0 || parts.length === 0) {
      parts.push(`${remaining.toLocaleString()} ${pluralUnit(remaining, baseUnit)}`);
    }
    
    return parts.join(' • ');
  };

  const hasLowStock = product.variants.some(v => v.status === 'LOW' || v.status === 'OUT_OF_STOCK');

  return (
    <div
      data-testid={`product-card-${product.id}`}
      className="overflow-hidden rounded-2xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] shadow-sm transition-all hover:shadow-md"
      onContextMenu={handleContextMenu}
      onPointerDown={startLongPress}
      onPointerMove={moveLongPress}
      onPointerUp={cancelLongPress}
      onPointerLeave={cancelLongPress}
      onPointerCancel={cancelLongPress}
    >
      <div 
        className="flex cursor-pointer items-center justify-between p-4"
        onClick={toggleExpanded}
      >
        <div className="flex items-center gap-3">
          <div
            className={`flex h-10 w-10 items-center justify-center rounded-xl ${
              hasLowStock ? 'bg-rose-100 text-rose-600' : 'bg-emerald-100 text-emerald-600'
            }`}
          >
            {hasLowStock ? <AlertTriangle size={18} /> : <PackageOpen size={18} />}
          </div>
          <div>
            <h3 className="font-semibold text-sm">
              <Link
                href={`/inventory/${product.id}`}
                className="hover:underline"
                onClick={(event) => event.stopPropagation()}
              >
                {product.name}
              </Link>
            </h3>
            {product.category && (
              <p className="text-[10px] text-[var(--color-text-secondary)]">{product.category}</p>
            )}
            <Link
              href={`/inventory/${product.id}`}
              onClick={(event) => event.stopPropagation()}
              className="mt-0.5 inline-flex items-center gap-1 text-[10px] font-semibold text-[var(--color-accent)] hover:underline"
            >
              View insight →
            </Link>
          </div>
        </div>

        <div className="flex items-center gap-4">
          <div className="flex flex-col items-end">
            <span className="text-sm font-bold">
              {product.variants.length === 1 
                ? formatHierarchicalQty(totalQuantity, product.variants[0].unit, product.variants[0].packaging)
                : `${totalQuantity.toLocaleString()} ${pluralUnit(totalQuantity, displayUnit)}`
              }
            </span>
            {totalVolume > 0 && volumeUnit && (
              <span className="text-xs text-[var(--color-text-secondary)]">
                {totalVolume.toLocaleString()} {volumeUnit} total
              </span>
            )}
          </div>
          {canDelete && (
            <button
              type="button"
              aria-label={`${product.name} actions`}
              onClick={(event) => {
                event.stopPropagation();
                const rect = event.currentTarget.getBoundingClientRect();
                openMenuAt(rect.right - 8, rect.bottom + 4);
              }}
              className="flex h-9 w-9 items-center justify-center rounded-full text-[var(--color-text-secondary)] hover:bg-[var(--color-bg-elevated)]"
            >
              <MoreVertical size={18} aria-hidden="true" />
            </button>
          )}
          <button className="text-[var(--color-text-secondary)]">
            {expanded ? <ChevronUp size={20} /> : <ChevronDown size={20} />}
          </button>
        </div>
      </div>

      {expanded && product.variants.length > 0 && (
        <div className="bg-[var(--color-bg-base)] p-4 border-t border-[var(--color-border)] flex flex-col gap-3">
          <div className="text-xs font-semibold text-[var(--color-text-secondary)] mb-1">Variants & Packaging</div>
          {product.variants.map((variant) => (
            <div 
              key={variant.id} 
              onClick={(e) => {
                e.stopPropagation();
                onClick?.(variant);
              }}
              className="flex flex-col rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-3 cursor-pointer hover:border-[var(--color-accent)] transition-colors"
            >
              <div className="flex justify-between items-start mb-2">
                <div>
                  <span className="font-medium text-sm">{variant.name}</span>
                  {variant.measureValue && variant.measureUnit && (
                    <span className="ml-2 text-xs bg-muted px-2 py-0.5 rounded-full text-[var(--color-text-secondary)]">
                      {variant.measureValue} {variant.measureUnit}
                    </span>
                  )}
                </div>
                <div className="flex flex-col items-end">
                  <span className={`text-sm font-bold ${
                    variant.status === 'HEALTHY' ? 'text-emerald-600' : 'text-rose-600'
                  }`}>
                    {formatHierarchicalQty(Number(variant.quantity), variant.unit, variant.packaging)}
                  </span>
                  {!isStaff && variant.sellingPrice && (
                    <span className="text-xs text-[var(--color-text-secondary)]">
                      {formatCurrency(Number(variant.sellingPrice), currency)}
                    </span>
                  )}
                </div>
              </div>

              {variant.packaging && variant.packaging.length > 0 && (
                <div className="mt-2 flex flex-wrap gap-2">
                  {variant.packaging.map((pack) => (
                    <div key={pack.id} className="text-[10px] bg-indigo-50 text-indigo-700 border border-indigo-100 px-2 py-1 rounded-md flex gap-1 items-center">
                      <PackageOpen size={10} />
                      {pack.name} = {pack.quantityPerUnit} {variant.unit}s
                    </div>
                  ))}
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {menu &&
        canDelete &&
        typeof document !== 'undefined' &&
        createPortal(
          <>
            <div
              className="fixed inset-0 z-40"
              aria-hidden="true"
              onClick={() => setMenu(null)}
              onContextMenu={(event) => {
                event.preventDefault();
                setMenu(null);
              }}
            />
            <div
              role="menu"
              aria-label={`${product.name} actions`}
              className="fixed z-50 min-w-[200px] overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-surface)] p-1 shadow-xl"
              style={{ left: menu.x, top: menu.y }}
            >
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenu(null);
                  onRequestDelete?.(product);
                }}
                className="flex w-full items-center gap-2 rounded-lg px-3 py-2.5 text-left text-sm font-semibold text-[var(--color-status-critical)] hover:bg-[var(--color-bg-elevated)]"
              >
                <Trash2 size={16} aria-hidden="true" />
                Delete item permanently
              </button>
            </div>
          </>,
          document.body,
        )}
    </div>
  );
}
