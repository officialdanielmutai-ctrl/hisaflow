'use client';

import dynamic from 'next/dynamic';

// The chat route is lazy-loaded so its code adds nothing to the dashboard's
// first load (framework performance budget).
const ChatWorkspace = dynamic(() => import('@/components/chat/ChatWorkspace'), {
  loading: () => (
    <div className="p-8 text-center text-sm text-[var(--color-text-secondary)]">
      Loading chat…
    </div>
  ),
});

export default function ChatPage() {
  return <ChatWorkspace />;
}
