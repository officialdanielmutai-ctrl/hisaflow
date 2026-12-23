import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import type { Product } from '@/services/inventory.service';
import { PermanentDeleteDialog } from './PermanentDeleteDialog';

function product(overrides: Partial<Product> = {}): Product {
  return {
    id: 'p1',
    name: 'Sugar',
    category: 'Food',
    description: null,
    variants: [
      {
        id: 'v1',
        name: '1kg',
        unit: 'kg',
        quantity: 10,
        reorderThreshold: 3,
        costPrice: 90,
        sellingPrice: 120,
        status: 'HEALTHY',
        isActive: true,
        packaging: [],
      },
      {
        id: 'v2',
        name: '2kg',
        unit: 'kg',
        quantity: 4,
        reorderThreshold: 2,
        costPrice: 180,
        sellingPrice: 240,
        status: 'HEALTHY',
        isActive: true,
        packaging: [],
      },
    ],
    ...overrides,
  };
}

describe('PermanentDeleteDialog', () => {
  it('warns that deletion is permanent and names the item and variants', () => {
    render(
      <PermanentDeleteDialog
        product={product()}
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    const dialog = screen.getByRole('dialog', {
      name: /permanently delete “Sugar”/i,
    });
    expect(dialog).toHaveAttribute('aria-modal', 'true');
    expect(dialog).toHaveTextContent(/cannot be undone/i);
    expect(dialog).toHaveTextContent(/permanently removes the product and all 2 variants/i);
    expect(dialog).toHaveTextContent(/recorded sales or stock history/i);
  });

  it('confirms and cancels through the buttons', () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    render(
      <PermanentDeleteDialog
        product={product()}
        onCancel={onCancel}
        onConfirm={onConfirm}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Delete permanently' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('cancels on Escape', () => {
    const onCancel = vi.fn();
    render(
      <PermanentDeleteDialog
        product={product()}
        onCancel={onCancel}
        onConfirm={vi.fn()}
      />,
    );

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('disables both actions while the delete is in flight', () => {
    render(
      <PermanentDeleteDialog
        product={product()}
        busy
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    expect(screen.getByRole('button', { name: 'Delete permanently' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
  });

  it('shows the server error (for example, when the item has stock history)', () => {
    render(
      <PermanentDeleteDialog
        product={product()}
        error="“Sugar” has recorded stock history, so it cannot be permanently deleted."
        onCancel={vi.fn()}
        onConfirm={vi.fn()}
      />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent(/recorded stock history/i);
  });

  it('renders nothing when no item is selected', () => {
    render(
      <PermanentDeleteDialog product={null} onCancel={vi.fn()} onConfirm={vi.fn()} />,
    );

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
