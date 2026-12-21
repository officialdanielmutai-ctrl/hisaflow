import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AnchorHTMLAttributes, ReactNode } from 'react';
import type { AssistantProposal } from '@/services/assistant.service';

const mocks = vi.hoisted(() => ({
  mutateCache: vi.fn().mockResolvedValue(undefined),
  // Use an implementation (not mockResolvedValue) so `restoreMocks` keeps it.
  getToken: vi.fn(async () => 'token'),
  approve: vi.fn(),
  execute: vi.fn(),
  listProposals: vi.fn(),
  getTools: vi.fn(),
  getUnsupported: vi.fn(),
  getMessages: vi.fn(),
  getVoiceStatus: vi.fn(),
  reject: vi.fn(),
  revise: vi.fn(),
  send: vi.fn(),
}));

vi.mock('swr', async (importOriginal) => {
  const actual = await importOriginal<typeof import('swr')>();
  return {
    ...actual,
    // Spy on the global cache invalidator while keeping useSWR itself real.
    useSWRConfig: () => ({ ...actual.useSWRConfig(), mutate: mocks.mutateCache }),
  };
});

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    ...rest
  }: { href: string; children: ReactNode } & AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

vi.mock('@clerk/nextjs', () => ({
  // Stable identity: AssistantPanel lists getToken in a loading effect's deps.
  useAuth: () => ({ getToken: mocks.getToken }),
}));

vi.mock('@/hooks/useMyOrganization', () => ({
  useMyOrganization: () => ({ membership: { organization: { id: 'org_1' } } }),
}));

vi.mock('@/hooks/useRole', () => ({
  useRole: () => ({ isOwner: true, isManager: true }),
}));

vi.mock('@/hooks/useVoiceRecorder', () => ({
  useVoiceRecorder: () => ({
    state: 'idle',
    error: null,
    start: vi.fn(),
    stop: vi.fn(),
    cancel: vi.fn(),
    clearError: vi.fn(),
  }),
}));

vi.mock('@/hooks/useSpeechSynthesis', () => ({
  useSpeechSynthesis: () => ({
    supported: false,
    enabled: false,
    speaking: false,
    speak: vi.fn(),
    stop: vi.fn(),
    toggle: vi.fn(),
  }),
}));

vi.mock('@/services/assistant.service', () => ({
  approveAssistantProposal: mocks.approve,
  executeAssistantProposal: mocks.execute,
  getAssistantConversationMessages: mocks.getMessages,
  getAssistantTools: mocks.getTools,
  getUnsupportedIntents: mocks.getUnsupported,
  listAssistantProposals: mocks.listProposals,
  rejectAssistantProposal: mocks.reject,
  reviseAssistantProposal: mocks.revise,
  sendAssistantMessage: mocks.send,
}));

vi.mock('@/services/voice.service', () => ({
  getVoiceStatus: mocks.getVoiceStatus,
  transcribeVoiceAudio: vi.fn(),
}));

import { SWRConfig } from 'swr';
import { AssistantPanel } from './AssistantPanel';

function saleProposal(
  overrides: Partial<AssistantProposal> = {},
): AssistantProposal {
  return {
    id: 'p1',
    tool: 'record_sale',
    summary: 'Sell 3 kg of Maize flour',
    args: { itemId: 'i1', quantity: 3 },
    diff: { item: 'Maize flour', quantity: { before: 20, after: 17 } },
    riskLevel: 'medium',
    status: 'PROPOSED',
    version: 1,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    decidedAt: null,
    ...overrides,
  };
}

function renderPanel() {
  return render(
    <SWRConfig value={{ provider: () => new Map() }}>
      <AssistantPanel />
    </SWRConfig>,
  );
}

describe('AssistantPanel', () => {
  beforeEach(() => {
    window.localStorage.clear();
    Object.defineProperty(Element.prototype, 'scrollTo', {
      value: vi.fn(),
      writable: true,
    });
    mocks.mutateCache.mockClear();
    mocks.approve.mockReset();
    mocks.execute.mockReset();
    mocks.listProposals.mockReset();
    mocks.listProposals.mockResolvedValue([saleProposal()]);
    mocks.getTools.mockResolvedValue([]);
    mocks.getUnsupported.mockResolvedValue([]);
    mocks.getMessages.mockResolvedValue([]);
    mocks.getVoiceStatus.mockResolvedValue({
      enabled: false,
      providerConfigured: false,
      provider: null,
    });
    mocks.approve.mockResolvedValue(
      saleProposal({
        status: 'EXECUTED',
        decidedAt: new Date().toISOString(),
      }),
    );
    mocks.execute.mockResolvedValue({
      proposalId: 'p1',
      status: 'EXECUTED',
      result: { success: true },
      idempotent: false,
    });
  });

  it('revalidates cached sales and dashboard data after an approved sale executes', async () => {
    renderPanel();

    const approve = await screen.findByRole('button', { name: /^approve$/i });
    expect(mocks.mutateCache).not.toHaveBeenCalled();

    fireEvent.click(approve);

    await waitFor(() =>
      expect(mocks.approve).toHaveBeenCalledWith('p1', 'token', 'org_1'),
    );
    await waitFor(() => expect(mocks.mutateCache).toHaveBeenCalledTimes(1));
    // Only the matcher is passed, so cached data is invalidated (not wiped).
    expect(mocks.mutateCache.mock.calls[0]).toHaveLength(1);
    expect(typeof mocks.mutateCache.mock.calls[0][0]).toBe('function');
    await waitFor(() =>
      expect(screen.queryByTestId('proposal-card')).not.toBeInTheDocument(),
    );
  });

  it('revalidates after a retried execution as well', async () => {
    mocks.listProposals
      .mockResolvedValueOnce([
        saleProposal({ status: 'APPROVED', decidedAt: new Date().toISOString() }),
      ])
      .mockResolvedValue([
        saleProposal({ status: 'EXECUTED', decidedAt: new Date().toISOString() }),
      ]);
    renderPanel();

    fireEvent.click(await screen.findByRole('button', { name: /^apply$/i }));

    await waitFor(() =>
      expect(mocks.execute).toHaveBeenCalledWith('p1', 'token', 'org_1'),
    );
    await waitFor(() => expect(mocks.mutateCache).toHaveBeenCalledTimes(1));
    await waitFor(() =>
      expect(screen.queryByTestId('proposal-card')).not.toBeInTheDocument(),
    );
  });

  it('surfaces an approval that did not execute instead of treating it as applied', async () => {
    mocks.approve.mockResolvedValue(
      saleProposal({ status: 'APPROVED', decidedAt: new Date().toISOString() }),
    );
    renderPanel();

    fireEvent.click(await screen.findByRole('button', { name: /^approve$/i }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      /approved but not yet applied/i,
    );
    expect(mocks.mutateCache).not.toHaveBeenCalled();
    expect(
      await screen.findByRole('button', { name: /^apply$/i }),
    ).toBeInTheDocument();
  });
});
