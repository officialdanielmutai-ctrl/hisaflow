import type { ReactNode } from 'react';

const INLINE_SOURCE =
  '(\\*\\*[^*\\n]+\\*\\*|__[^_\\n]+__|\\*[^*\\n]+\\*|_[^_\\n]+_|`[^`\\n]+`|https?:\\/\\/[^\\s<]+)';

/**
 * Small, safe formatting subset for chat bodies (framework §Messages):
 * **bold**, *italic*, `code`, http(s) links and "- " bullet lists. The message
 * stays plain text in the database — this only turns it into React nodes, so
 * there is no dangerouslySetInnerHTML and HTML in a message is rendered as
 * literal text.
 */
function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const nodes: ReactNode[] = [];
  const regex = new RegExp(INLINE_SOURCE, 'g');
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    const token = match[0];
    const key = `${keyPrefix}-${match.index}`;
    if (token.startsWith('**') || token.startsWith('__')) {
      nodes.push(<strong key={key}>{token.slice(2, -2)}</strong>);
    } else if (token.startsWith('`')) {
      nodes.push(
        <code key={key} className="rounded bg-black/10 px-1 py-0.5 text-[0.9em]">
          {token.slice(1, -1)}
        </code>,
      );
    } else if (/^https?:\/\//.test(token)) {
      nodes.push(
        <a
          key={key}
          href={token}
          target="_blank"
          rel="noopener noreferrer"
          className="underline"
        >
          {token}
        </a>,
      );
    } else {
      nodes.push(<em key={key}>{token.slice(1, -1)}</em>);
    }
    last = regex.lastIndex;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

export function renderChatBody(body: string): ReactNode[] {
  const lines = (body ?? '').split('\n');
  const out: ReactNode[] = [];
  let list: string[] = [];
  const flush = () => {
    if (list.length === 0) return;
    const items = list;
    list = [];
    out.push(
      <ul key={`ul-${out.length}`} className="ml-4 list-disc">
        {items.map((item, index) => (
          <li key={index}>{renderInline(item, `li-${out.length}-${index}`)}</li>
        ))}
      </ul>,
    );
  };
  lines.forEach((line, index) => {
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    if (bullet) {
      list.push(bullet[1]);
      return;
    }
    flush();
    if (index > 0) out.push('\n');
    out.push(...renderInline(line, `line-${index}`));
  });
  flush();
  return out;
}
