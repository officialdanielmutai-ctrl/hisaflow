'use client';

import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useAuth } from '@clerk/nextjs';
import { useMyOrganization } from '@/hooks/useMyOrganization';
import { useRole } from '@/hooks/useRole';
import { useInventory } from '@/hooks/useInventory';
import { type LabelOcrResult } from '@/hooks/useLabelOcrCapture';
import { Plus, Trash2, ScanLine, CheckCircle2, Sparkles } from 'lucide-react';
import LabelCaptureSheet from '@/components/system/LabelCaptureSheet';
import BarcodeScannerSheet from '@/components/system/BarcodeScannerSheet';
import { matchInventoryProduct } from '@/lib/inventory-matching';
import { TaxCategoryField } from '@/components/tax/TaxCategoryField';

import {
  createInventoryItem,
  lookupExternalProductByBarcode,
  type CreateProductPayload,
} from '@/services/inventory.service';

interface UIVariant {
  name: string;
  unit: string;
  measureValue?: number;
  measureUnit?: string;
  inputQuantity: number;
  inputUnitIndex: number;
  reorderThreshold: number;
  costPrice?: number;
  sellingPrice?: number;
  barcode?: string;
  expiryDate?: string;
  batchNumber?: string;
  taxCategoryId?: string;
  itemClassificationCode?: string;
  packaging: {
    name: string;
    containsQty: number;
  }[];
  isComposite?: boolean;
  recipeLines?: {
    ingredientId: string;
    ingredientName?: string;
    ingredientUnit?: string;
    quantityUsed: number;
  }[];
}

interface AddItemSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSuccess: () => void;
  /** Pre-fills the first variant's barcode, e.g. when arriving from a barcode scan that found no match. */
  initialBarcode?: string;
  /** Pre-fills fields from a label OCR capture done outside this sheet (e.g. TopBar's scan-mode picker). */
  initialOcrDraft?: LabelOcrResult;
}

export default function AddItemSheet({
  open,
  onOpenChange,
  onSuccess,
  initialBarcode,
  initialOcrDraft,
}: AddItemSheetProps) {
  const [name, setName] = useState('');
  const [category, setCategory] = useState('');
  const [description, setDescription] = useState('');
  
  const [variants, setVariants] = useState<UIVariant[]>([{
    name: '',
    unit: 'can',
    measureValue: undefined,
    measureUnit: '',
    inputQuantity: 0,
    inputUnitIndex: 0,
    reorderThreshold: 10,
    costPrice: undefined,
    sellingPrice: undefined,
    barcode: undefined,
    packaging: [],
    isComposite: false,
    recipeLines: []
  }]);

  // When the sheet opens with a scanned barcode, attach it to the first variant.
  useEffect(() => {
    if (open && initialBarcode) {
      setVariants((prev) => {
        if (prev.length === 0) return prev;
        const [first, ...rest] = prev;
        return [{ ...first, barcode: initialBarcode }, ...rest];
      });
    }
  }, [open, initialBarcode]);

  const [loading, setLoading] = useState(false);
  const { getToken } = useAuth();
  const { membership } = useMyOrganization();
  const { isStaff } = useRole();
  const { items = [] } = useInventory();

  const matchResult = useMemo(() => {
    if (!name.trim() || !items || items.length === 0) return null;
    return matchInventoryProduct(name, items);
  }, [name, items]);

  const matchedStockSummary = useMemo(() => {
    if (matchResult?.status !== 'MATCH') return null;
    const p = matchResult.matchedProduct;
    const totalQty = p.variants.reduce((sum: number, v: any) => sum + Number(v.quantity || 0), 0);
    const baseUnit = p.variants[0]?.unit || 'units';
    return {
      totalQty,
      baseUnit,
      formatCount: p.variants.length,
    };
  }, [matchResult]);

  const [lookupStatus, setLookupStatus] = useState<'idle' | 'loading' | 'found' | 'not_found'>('idle');
  const [lookupSource, setLookupSource] = useState<'CATALOG' | 'OPEN_FOOD_FACTS' | 'UPC_ITEM_DB' | null>(null);
  const [labelCaptureOpen, setLabelCaptureOpen] = useState(false);
  const [barcodeCaptureOpen, setBarcodeCaptureOpen] = useState(false);
  const [ocrApplied, setOcrApplied] = useState(false);
  const [usedOcrSource, setUsedOcrSource] = useState(false);

  // A closed sheet must forget the previous scan: reopening it (often after a
  // fresh global scan) used to inherit stale name/category/variant state, so
  // the new capture appeared to be ignored until the old values were cleared
  // by hand.
  const resetForm = useCallback(() => {
    setName('');
    setCategory('');
    setDescription('');
    setVariants([{
      name: '',
      unit: 'can',
      measureValue: undefined,
      measureUnit: '',
      inputQuantity: 0,
      inputUnitIndex: 0,
      reorderThreshold: 10,
      costPrice: undefined,
      sellingPrice: undefined,
      barcode: undefined,
      packaging: [],
      isComposite: false,
      recipeLines: [],
    }]);
    setLookupStatus('idle');
    setLookupSource(null);
    setOcrApplied(false);
    setUsedOcrSource(false);
  }, []);

  useEffect(() => {
    if (!open) resetForm();
  }, [open, resetForm]);

  // Best-effort prefill from Open Food Facts for a barcode this org hasn't
  // seen before. Only fills fields the user hasn't already typed into, and
  // never blocks manual entry - a miss (common for local/non-food goods)
  // just leaves the form as-is.
  useEffect(() => {
    if (!open || !initialBarcode || !membership?.organization.id) {
      setLookupStatus('idle');
      return;
    }

    let cancelled = false;
    setLookupStatus('loading');

    (async () => {
      const token = await getToken();
      if (!token || cancelled) return;

      const result = await lookupExternalProductByBarcode(
        initialBarcode,
        token,
        membership.organization.id,
      );

      if (cancelled) return;

      if (!result || !result.name) {
        setLookupStatus('not_found');
        return;
      }

      setName((prev) => (prev ? prev : result.name!));
      if (result.category) {
        setCategory((prev) => (prev ? prev : result.category!));
      }
      setVariants((prev) => {
        if (prev.length === 0 || prev[0].name) return prev;
        const [first, ...rest] = prev;
        return [{ ...first, name: result.brand || result.name! }, ...rest];
      });
      setLookupSource(result.source);
      setLookupStatus('found');
    })();

    return () => {
      cancelled = true;
    };
  }, [open, initialBarcode, membership?.organization.id, getToken]);

  const applyOcrResult = (result: LabelOcrResult) => {
    let applied = false;

    if (result.name && !name) {
      setName(result.name);
      applied = true;
    }
    if (result.category && !category) {
      setCategory(result.category);
      applied = true;
    }

    setVariants((prev) => {
      if (prev.length === 0) return prev;
      const [first, ...rest] = prev;
      const next = { ...first };
      if (!next.name && result.name) {
        next.name = result.name;
        applied = true;
      }
      if ((!next.unit || next.unit === 'can') && result.unit) {
        next.unit = result.unit;
        applied = true;
      }
      if (!next.expiryDate && result.expiryDate) {
        next.expiryDate = result.expiryDate;
        applied = true;
      }
      if (!next.batchNumber && result.batchNumber) {
        next.batchNumber = result.batchNumber;
        applied = true;
      }
      return [next, ...rest];
    });

    if (applied) {
      setOcrApplied(true);
      setUsedOcrSource(true);
    }
  };

  // A label OCR capture done from outside this sheet (TopBar's scan-mode
  // picker) arrives as a prop rather than through the in-sheet button.
  useEffect(() => {
    if (open && initialOcrDraft) {
      applyOcrResult(initialOcrDraft);
    }
    // Only re-run when the sheet opens with a (possibly new) draft, not on
    // every keystroke that changes name/category (which applyOcrResult reads).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, initialOcrDraft]);

  const handleScanLabel = () => {
    setLabelCaptureOpen(true);
  };

  const handleScanBarcode = () => {
    setBarcodeCaptureOpen(true);
  };

  const handleAddVariant = () => {
    setVariants([...variants, {
      name: '',
      unit: 'can',
      measureValue: undefined,
      measureUnit: '',
      inputQuantity: 0,
      inputUnitIndex: 0,
      reorderThreshold: 10,
      packaging: []
    }]);
  };

  const handleRemoveVariant = (index: number) => {
    setVariants(variants.filter((_, i) => i !== index));
  };

  const handleUpdateVariant = (index: number, field: string, value: any) => {
    const newVariants = [...variants];
    (newVariants[index] as any)[field] = value;
    setVariants(newVariants);
  };

  const handleAddPackaging = (variantIndex: number) => {
    const newVariants = [...variants];
    if (!newVariants[variantIndex].packaging) {
      newVariants[variantIndex].packaging = [];
    }
    newVariants[variantIndex].packaging.push({
      name: '',
      containsQty: 1,
    });
    setVariants(newVariants);
  };

  const handleUpdatePackaging = (variantIndex: number, packIndex: number, field: keyof UIVariant['packaging'][0], value: any) => {
    const newVariants = [...variants];
    (newVariants[variantIndex].packaging[packIndex] as any)[field] = value;
    setVariants(newVariants);
  };

  const handleRemovePackaging = (variantIndex: number, packIndex: number) => {
    const newVariants = [...variants];
    newVariants[variantIndex].packaging = newVariants[variantIndex].packaging.filter((_, i) => i !== packIndex);
    // Reset inputUnitIndex if it was pointing to a removed package
    if (newVariants[variantIndex].inputUnitIndex > newVariants[variantIndex].packaging.length) {
      newVariants[variantIndex].inputUnitIndex = newVariants[variantIndex].packaging.length;
    }
    setVariants(newVariants);
  };

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!membership?.organization.id) return;
    setLoading(true);
    try {
      const token = await getToken();
      if (!token) throw new Error('Not authenticated');
      
      const payload: CreateProductPayload = {
        name,
        category: category || undefined,
        description: description || undefined,
        variants: variants.map((v, vIdx) => {
          const absoluteMultipliers = [1];
          let currentMultiplier = 1;
          const mappedPackaging = v.packaging.map(p => {
             currentMultiplier *= p.containsQty;
             absoluteMultipliers.push(currentMultiplier);
             return { name: p.name, quantityPerUnit: currentMultiplier };
          });

          const selectedMultiplier = absoluteMultipliers[v.inputUnitIndex] || 1;
          const absoluteQuantity = v.inputQuantity * selectedMultiplier;

          return {
            name: v.name,
            unit: v.unit,
            measureValue: v.measureValue,
            measureUnit: v.measureUnit,
            quantity: absoluteQuantity,
            reorderThreshold: v.reorderThreshold,
            costPrice: isStaff ? undefined : v.costPrice,
            sellingPrice: isStaff ? undefined : v.sellingPrice,
            barcode: v.barcode || undefined,
            expiryDate: v.expiryDate || undefined,
            batchNumber: v.batchNumber || undefined,
            taxCategoryId: v.taxCategoryId || undefined,
            itemClassificationCode: v.itemClassificationCode || undefined,
            catalogSource: vIdx === 0 && usedOcrSource ? 'OCR' : undefined,
            packaging: mappedPackaging,
            isComposite: v.isComposite,
            recipeLines: v.recipeLines?.map(rl => ({
              ingredientId: rl.ingredientId,
              quantityUsed: rl.quantityUsed
            }))
          };
        })
      };
      
      await createInventoryItem(payload, token, membership.organization.id);
      
      // Reset form
      resetForm();
      
      onSuccess();
      onOpenChange(false);
    } catch (error) {
      console.error('Failed to create item', error);
    } finally {
      setLoading(false);
    }
  };

  if (!open) return null;

  return (
    <>
      <div className="fixed inset-0 z-40 bg-black/40" onClick={() => onOpenChange(false)} />
      <div className="fixed inset-x-0 bottom-0 z-50 max-h-[90vh] overflow-y-auto rounded-t-3xl bg-[var(--color-bg-surface)] p-6 shadow-xl">
        <button
          onClick={() => onOpenChange(false)}
          className="absolute right-4 top-4 text-2xl leading-none text-gray-500 hover:text-black"
          aria-label="Close"
        >
          ×
        </button>
        <h2 className="mb-6 text-xl font-bold">Add Product</h2>
        
        <form onSubmit={handleSubmit} className="flex flex-col gap-6">
          {initialBarcode && lookupStatus === 'loading' && (
            <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-base)] px-3 py-2 text-xs text-[var(--color-text-secondary)]">
              Looking up product details for this barcode…
            </div>
          )}
          {initialBarcode && lookupStatus === 'found' && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700">
              {lookupSource === 'CATALOG'
                ? 'Details found — another HisaFlow user has scanned this barcode before. Please verify before saving.'
                : lookupSource === 'UPC_ITEM_DB'
                ? 'Details found via UPCitemdb — please verify before saving.'
                : 'Details found via Open Food Facts — please verify before saving.'}
            </div>
          )}
          {initialBarcode && lookupStatus === 'not_found' && (
            <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-base)] px-3 py-2 text-xs text-[var(--color-text-secondary)]">
              No match found for this barcode in the product database — enter the details manually.
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-base)] px-3 py-2">
            <span className="min-w-0 flex-1 text-xs text-[var(--color-text-secondary)]">
              {ocrApplied
                ? 'Details applied from label scan — please verify.'
                : 'Speed things up: scan the barcode or the product label.'}
            </span>
            <div className="flex shrink-0 gap-2">
              <button
                type="button"
                onClick={handleScanBarcode}
                className="flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[#FAFAFA] px-3 py-1.5 text-xs font-medium"
              >
                <ScanLine className="h-3.5 w-3.5" />
                Scan Barcode
              </button>
              <button
                type="button"
                onClick={handleScanLabel}
                className="flex shrink-0 items-center gap-1.5 rounded-lg border border-[var(--color-border)] bg-[#FAFAFA] px-3 py-1.5 text-xs font-medium"
              >
                <ScanLine className="h-3.5 w-3.5" />
                Scan Label
              </button>
            </div>
          </div>

          {/* Product Basic Info */}
          <div className="flex flex-col gap-4 p-4 bg-[var(--color-bg-base)] rounded-2xl border border-[var(--color-border)]">
            <h3 className="font-semibold text-sm text-[var(--color-text-secondary)] uppercase tracking-wider">Product Info</h3>
            
            <div>
              <label className="mb-1 block text-sm font-medium">Name *</label>
              <input
                type="text"
                className="w-full rounded-xl border border-[var(--color-border)] bg-transparent px-3 py-2 text-sm"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
              />

              {/* Reactive match feedback */}
              {matchResult?.status === 'MATCH' && (
                <div
                  data-testid="matched-product-banner"
                  className="mt-2 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3 text-xs text-emerald-900 dark:text-emerald-200 flex items-start gap-2.5 transition-all"
                >
                  <CheckCircle2 className="h-4 w-4 text-emerald-600 dark:text-emerald-400 shrink-0 mt-0.5" />
                  <div className="flex-1">
                    <span className="font-semibold block">
                      Existing Inventory Match: &ldquo;{matchResult.matchedProduct.name}&rdquo;
                    </span>
                    <p className="mt-0.5 text-[11px] leading-relaxed opacity-90">
                      {matchResult.isQuantityFormatOnly
                        ? `Identified new quantity format ("${matchResult.detectedFormat}"). Saving will attach this format under your existing "${matchResult.matchedProduct.name}" inventory item.`
                        : `Saving will restock and update "${matchResult.matchedProduct.name}" instead of creating a duplicate inventory slot.`}
                    </p>
                    {matchedStockSummary && (
                      <div className="mt-1.5 flex items-center gap-2 text-[10px] font-medium opacity-80">
                        <span>Current stock: {matchedStockSummary.totalQty} {matchedStockSummary.baseUnit}</span>
                        <span>·</span>
                        <span>{matchedStockSummary.formatCount} format(s)</span>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {matchResult?.status === 'ADDITIVE_PRODUCT' && (
                <div
                  data-testid="additive-product-banner"
                  className="mt-2 rounded-xl border border-sky-500/30 bg-sky-500/10 p-3 text-xs text-sky-900 dark:text-sky-200 flex items-start gap-2.5 transition-all"
                >
                  <Sparkles className="h-4 w-4 text-sky-600 dark:text-sky-400 shrink-0 mt-0.5" />
                  <div className="flex-1">
                    <span className="font-semibold block">
                      New Distinct Product Slot
                    </span>
                    <p className="mt-0.5 text-[11px] leading-relaxed opacity-90">
                      Contains additive modifier &ldquo;{matchResult.additiveTokens.join(' ')}&rdquo; distinguishing it from base &ldquo;{matchResult.matchedBaseProduct.name}&rdquo;. This will be created as a separate inventory product.
                    </p>
                  </div>
                </div>
              )}
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium">Category</label>
              <input
                type="text"
                className="w-full rounded-xl border border-[var(--color-border)] bg-transparent px-3 py-2 text-sm"
                value={category}
                onChange={(e) => setCategory(e.target.value)}
              />
            </div>
          </div>

          {/* Variants */}
          <div className="flex flex-col gap-4">
            <div className="flex items-center justify-between">
              <h3 className="font-semibold text-sm text-[var(--color-text-secondary)] uppercase tracking-wider">Variants</h3>
            </div>
            
            {variants.map((variant, vIdx) => (
              <div key={vIdx} className="p-4 bg-[var(--color-bg-base)] rounded-2xl border border-[var(--color-border)] relative">
                {variants.length > 1 && (
                  <button type="button" onClick={() => handleRemoveVariant(vIdx)} className="absolute right-4 top-4 text-rose-500">
                    <Trash2 size={16} />
                  </button>
                )}
                
                <div className="grid grid-cols-2 gap-4 mb-4">
                  <div className="col-span-2">
                    <label className="mb-1 block text-xs font-medium">Variant Name * (e.g. 1kg Can)</label>
                    <input
                      type="text"
                      required
                      className="w-full rounded-lg border border-[var(--color-border)] bg-transparent px-3 py-1.5 text-sm"
                      value={variant.name}
                      onChange={(e) => handleUpdateVariant(vIdx, 'name', e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium">Base Unit *</label>
                    <input
                      type="text"
                      required
                      placeholder="can, piece, bottle"
                      className="w-full rounded-lg border border-[var(--color-border)] bg-transparent px-3 py-1.5 text-sm"
                      value={variant.unit}
                      onChange={(e) => handleUpdateVariant(vIdx, 'unit', e.target.value)}
                    />
                  </div>
                  <div className="flex flex-col">
                    <label className="mb-1 block text-xs font-medium">Starting Qty</label>
                    <div className="flex gap-2">
                      <input
                        type="number"
                        min="0"
                        className="w-full rounded-lg border border-[var(--color-border)] bg-transparent px-3 py-1.5 text-sm"
                        value={variant.inputQuantity}
                        onChange={(e) => handleUpdateVariant(vIdx, 'inputQuantity', Number(e.target.value))}
                      />
                      <select 
                        className="rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-base)] px-2 py-1.5 text-sm text-[var(--color-text-secondary)] w-32"
                        value={variant.inputUnitIndex}
                        onChange={(e) => handleUpdateVariant(vIdx, 'inputUnitIndex', Number(e.target.value))}
                      >
                        <option value={0}>{variant.unit ? variant.unit + 's' : 'Units'}</option>
                        {variant.packaging.map((p, i) => (
                          <option key={i} value={i + 1}>{p.name ? p.name + 's' : `Pack ${i+1}`}</option>
                        ))}
                      </select>
                    </div>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium">Measure Val (e.g. 1)</label>
                    <input
                      type="number"
                      step="0.01"
                      className="w-full rounded-lg border border-[var(--color-border)] bg-transparent px-3 py-1.5 text-sm"
                      value={variant.measureValue || ''}
                      onChange={(e) => handleUpdateVariant(vIdx, 'measureValue', Number(e.target.value))}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium">Measure Unit (e.g. kg)</label>
                    <input
                      type="text"
                      className="w-full rounded-lg border border-[var(--color-border)] bg-transparent px-3 py-1.5 text-sm"
                      value={variant.measureUnit || ''}
                      onChange={(e) => handleUpdateVariant(vIdx, 'measureUnit', e.target.value)}
                    />
                  </div>
                  <div className="col-span-2">
                    <label className="mb-1 block text-xs font-medium">
                      Barcode {vIdx === 0 && initialBarcode ? '(from scan)' : '(optional)'}
                    </label>
                    <input
                      type="text"
                      className="w-full rounded-lg border border-[var(--color-border)] bg-transparent px-3 py-1.5 text-sm"
                      value={variant.barcode || ''}
                      onChange={(e) => handleUpdateVariant(vIdx, 'barcode', e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium">Expiry Date (optional)</label>
                    <input
                      type="date"
                      className="w-full rounded-lg border border-[var(--color-border)] bg-transparent px-3 py-1.5 text-sm"
                      value={variant.expiryDate || ''}
                      onChange={(e) => handleUpdateVariant(vIdx, 'expiryDate', e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-medium">Batch Number (optional)</label>
                    <input
                      type="text"
                      className="w-full rounded-lg border border-[var(--color-border)] bg-transparent px-3 py-1.5 text-sm"
                      value={variant.batchNumber || ''}
                      onChange={(e) => handleUpdateVariant(vIdx, 'batchNumber', e.target.value)}
                    />
                  </div>
                  
                  {!isStaff && (
                    <>
                      <div>
                        <label className="mb-1 block text-xs font-medium">Cost Price</label>
                        <input
                          type="number"
                          className="w-full rounded-lg border border-[var(--color-border)] bg-transparent px-3 py-1.5 text-sm"
                          value={variant.costPrice || ''}
                          onChange={(e) => handleUpdateVariant(vIdx, 'costPrice', Number(e.target.value))}
                        />
                      </div>
                      <div>
                        <label className="mb-1 block text-xs font-medium">Selling Price</label>
                        <input
                          type="number"
                          className="w-full rounded-lg border border-[var(--color-border)] bg-transparent px-3 py-1.5 text-sm"
                          value={variant.sellingPrice || ''}
                          onChange={(e) => handleUpdateVariant(vIdx, 'sellingPrice', Number(e.target.value))}
                        />
                      </div>
                    </>
                  )}
                </div>

                {!isStaff && (
                  <div className="mt-3">
                    <TaxCategoryField
                      itemName={variant.name || name}
                      itemCategory={category || undefined}
                      taxCategoryId={variant.taxCategoryId}
                      itemClassificationCode={variant.itemClassificationCode}
                      onChangeTaxCategoryId={(val) =>
                        handleUpdateVariant(vIdx, 'taxCategoryId', val)
                      }
                      onChangeItemClassificationCode={(val) =>
                        handleUpdateVariant(vIdx, 'itemClassificationCode', val)
                      }
                    />
                  </div>
                )}

                {/* Packaging for this variant */}
                <div className="mt-4 pt-4 border-t border-[var(--color-border)]">
                  <div className="flex items-center justify-between mb-3">
                    <span className="text-xs font-medium text-[var(--color-text-secondary)]">Packaging Units (Optional)</span>
                    <button type="button" onClick={() => handleAddPackaging(vIdx)} className="text-xs text-[var(--color-accent)] font-medium flex items-center gap-1">
                      <Plus size={12} /> Add Packaging
                    </button>
                  </div>
                  
                  <div className="flex flex-col gap-2">
                    {variant.packaging?.map((pack, pIdx) => (
                      <div key={pIdx} className="flex items-center gap-2 bg-[var(--color-bg-surface)] p-2 rounded-xl border border-[var(--color-border)]">
                        <div className="flex-1">
                          <input
                            type="text"
                            placeholder="Name (e.g. Box)"
                            required
                            className="w-full rounded-lg bg-transparent px-2 py-1 text-xs border-b border-[var(--color-border)] mb-1"
                            value={pack.name}
                            onChange={(e) => handleUpdatePackaging(vIdx, pIdx, 'name', e.target.value)}
                          />
                          <div className="flex items-center gap-2 text-xs">
                            <span className="text-gray-500">Contains</span>
                            <input
                              type="number"
                              min="1"
                              required
                              className="w-16 rounded-md bg-transparent px-1 py-0.5 border border-[var(--color-border)]"
                              value={pack.containsQty}
                              onChange={(e) => handleUpdatePackaging(vIdx, pIdx, 'containsQty', Number(e.target.value))}
                            />
                            <span className="text-gray-500 truncate max-w-[80px]">
                              {pIdx === 0 ? (variant.unit || 'unit') : (variant.packaging[pIdx - 1].name || 'unit')}s
                            </span>
                          </div>
                        </div>
                        <button type="button" onClick={() => handleRemovePackaging(vIdx, pIdx)} className="p-2 text-rose-500">
                          <Trash2 size={16} />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              </div>
            ))}
            
            <button
              type="button"
              onClick={handleAddVariant}
              className="flex items-center justify-center gap-2 rounded-xl border border-dashed border-[var(--color-border)] py-3 text-sm font-medium text-[var(--color-text-secondary)] hover:border-[var(--color-accent)] hover:text-[var(--color-accent)] transition-colors"
            >
              <Plus size={16} /> Add Another Variant
            </button>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="mt-4 w-full rounded-xl bg-[var(--color-accent)] py-3.5 font-bold text-white transition-opacity hover:opacity-90 disabled:opacity-50"
          >
            {loading
              ? matchResult?.status === 'MATCH'
                ? 'Updating...'
                : 'Creating...'
              : matchResult?.status === 'MATCH'
                ? matchResult.isQuantityFormatOnly
                  ? `Add Format to "${matchResult.matchedProduct.name}"`
                  : `Update & Restock "${matchResult.matchedProduct.name}"`
                : 'Create Product'}
          </button>
        </form>
      </div>

      <LabelCaptureSheet
        open={labelCaptureOpen}
        onOpenChange={setLabelCaptureOpen}
        onCapture={applyOcrResult}
      />

      <BarcodeScannerSheet
        open={barcodeCaptureOpen}
        onOpenChange={setBarcodeCaptureOpen}
        onScan={(code) => handleUpdateVariant(0, 'barcode', code)}
      />
    </>
  );
}
