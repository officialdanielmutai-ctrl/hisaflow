import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import type { Product } from '@/services/inventory.service';

const roleState = vi.hoisted(() => ({ canEditInventory: true }));

vi.mock('@/hooks/useMyOrganization', () => ({
  useMyOrganization: () => ({
    membership: { organization: { currency: 'KES' } },
  }),
}));

vi.mock('@/hooks/useRole', () => ({
  useRole: () => ({
    isStaff: false,
    canEditInventory: roleState.canEditInventory,
  }),
}));

import ProductCard from './ProductCard';

// jsdom has no PointerEvent; without it fireEvent drops clientX/clientY and a
// movement-cancel assertion cannot be exercised. A MouseEvent carries the
// coordinates we need for React's pointer handlers.
if (typeof window.PointerEvent === 'undefined') {
  Object.defineProperty(window, 'PointerEvent', {
    configurable: true,
    writable: true,
    value: window.MouseEvent,
  });
}

function product(): Product {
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
    ],
  };
}

describe('ProductCard item actions', () => {
  beforeEach(() => {
    roleState.canEditInventory = true;
    vi.useRealTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('opens a delete action on right-click and asks the parent to confirm', () => {
    const onRequestDelete = vi.fn();
    render(<ProductCard product={product()} onRequestDelete={onRequestDelete} />);

    fireEvent.contextMenu(screen.getByTestId('product-card-p1'), {
      clientX: 100,
      clientY: 100,
    });

    const item = screen.getByRole('menuitem', { name: /delete item permanently/i });
    fireEvent.click(item);

    expect(onRequestDelete).toHaveBeenCalledWith(product());
    expect(screen.queryByRole('menuitem')).not.toBeInTheDocument();
  });

  it('opens the delete action after a long press', () => {
    vi.useFakeTimers();
    const onRequestDelete = vi.fn();
    render(<ProductCard product={product()} onRequestDelete={onRequestDelete} />);

    const card = screen.getByTestId('product-card-p1');
    fireEvent.pointerDown(card, {
      button: 0,
      clientX: 20,
      clientY: 30,
      pointerType: 'touch',
    });
    expect(screen.queryByRole('menuitem')).not.toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(600);
    });

    expect(
      screen.getByRole('menuitem', { name: /delete item permanently/i }),
    ).toBeInTheDocument();
    expect(onRequestDelete).not.toHaveBeenCalled();
  });

  it('does not trigger a long press once the pointer has moved', () => {
    vi.useFakeTimers();
    render(<ProductCard product={product()} onRequestDelete={vi.fn()} />);
    const card = screen.getByTestId('product-card-p1');

    fireEvent.pointerDown(card, { button: 0, clientX: 20, clientY: 30 });
    fireEvent.pointerMove(card, { clientX: 60, clientY: 60 });
    act(() => {
      vi.advanceTimersByTime(600);
    });

    expect(screen.queryByRole('menuitem')).not.toBeInTheDocument();
  });

  it('also exposes the delete action from the keyboard-accessible actions button', () => {
    const onRequestDelete = vi.fn();
    render(<ProductCard product={product()} onRequestDelete={onRequestDelete} />);

    fireEvent.click(screen.getByRole('button', { name: 'Sugar actions' }));
    const item = screen.getByRole('menuitem', { name: /delete item permanently/i });
    fireEvent.click(item);

    expect(onRequestDelete).toHaveBeenCalledWith(product());
  });

  it('closes the menu with Escape', () => {
    render(<ProductCard product={product()} onRequestDelete={vi.fn()} />);

    fireEvent.contextMenu(screen.getByTestId('product-card-p1'));
    expect(screen.getByRole('menuitem')).toBeInTheDocument();

    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('menuitem')).not.toBeInTheDocument();
  });

  it('does not offer a delete action without edit permission', () => {
    roleState.canEditInventory = false;
    render(<ProductCard product={product()} onRequestDelete={vi.fn()} />);

    fireEvent.contextMenu(screen.getByTestId('product-card-p1'));

    expect(screen.queryByRole('menuitem')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Sugar actions' }),
    ).not.toBeInTheDocument();
  });

  it('does not offer a delete action when the parent supplies no delete handler', () => {
    render(<ProductCard product={product()} />);

    fireEvent.contextMenu(screen.getByTestId('product-card-p1'));

    expect(screen.queryByRole('menuitem')).not.toBeInTheDocument();
  });
});
