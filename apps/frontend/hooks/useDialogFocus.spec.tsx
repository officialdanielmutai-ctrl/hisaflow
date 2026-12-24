import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { useDialogFocus } from './useDialogFocus';

function Harness() {
  const [open, setOpen] = useState(false);
  const ref = useDialogFocus(open, () => setOpen(false));
  return (
    <div>
      <button onClick={() => setOpen(true)}>open dialog</button>
      {open && (
        <div ref={ref} role="dialog" aria-label="Test dialog">
          <button>first</button>
          <button>middle</button>
          <button onClick={() => setOpen(false)}>close</button>
        </div>
      )}
    </div>
  );
}

describe('useDialogFocus', () => {
  it('focuses the first control, traps Tab, closes on Escape and restores focus', () => {
    render(<Harness />);
    const opener = screen.getByRole('button', { name: 'open dialog' });
    opener.focus();
    fireEvent.click(opener);

    const first = screen.getByRole('button', { name: 'first' });
    const close = screen.getByRole('button', { name: 'close' });
    expect(document.activeElement).toBe(first);

    // Tab on the last control wraps to the first.
    close.focus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(document.activeElement).toBe(first);

    // Shift+Tab on the first control wraps to the last.
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(close);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(opener);
  });
});
