import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { renderChatBody } from './chat-format';

function html(body: string) {
  return renderToStaticMarkup(<div>{renderChatBody(body)}</div>);
}

describe('renderChatBody', () => {
  it('renders bold, italic and inline code', () => {
    const result = html('Hello **bold** and *italic* and `code`');
    expect(result).toContain('<strong>bold</strong>');
    expect(result).toContain('<em>italic</em>');
    expect(result).toContain('<code');
    expect(result).toContain('>code</code>');
  });

  it('turns http(s) links into safe anchors', () => {
    const result = html('See https://hisaflow.com/docs now');
    expect(result).toContain('href="https://hisaflow.com/docs"');
    expect(result).toContain('target="_blank"');
    expect(result).toContain('rel="noopener noreferrer"');
  });

  it('renders bullet lines as a list and keeps other lines', () => {
    const result = html('- one\n- two\nplain line');
    expect(result).toContain('<ul');
    expect(result).toContain('<li>one</li>');
    expect(result).toContain('<li>two</li>');
    expect(result).toContain('plain line');
  });

  it('never turns HTML in a message into live markup', () => {
    const result = html('<img src=x onerror=alert(1)>');
    expect(result).not.toContain('<img');
    expect(result).toContain('&lt;img');
  });
});
