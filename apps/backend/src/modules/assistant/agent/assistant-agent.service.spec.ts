import {
  AssistantAgentService,
  MAX_TOOL_CALLS_PER_TURN,
} from './assistant-agent.service';
import type { AgentCompletion } from './agent.types';
import type { ToolContext, ToolDefinition } from '../tool.types';

const CTX = {
  organizationId: 'org_1',
  userId: 'user_1',
  role: 'OWNER',
  businessType: 'DUKA',
  tier: 'SOLO',
  isImpersonated: false,
} as unknown as ToolContext;

function readTool(
  name: string,
  execute: jest.Mock,
): ToolDefinition {
  return {
    name,
    description: `${name} desc`,
    kind: 'read',
    riskLevel: 'low',
    parameters: { type: 'object' },
    execute: execute as unknown as ToolDefinition['execute'],
  };
}

function writeTool(
  name: string,
  buildProposal: jest.Mock,
): ToolDefinition {
  return {
    name,
    description: `${name} desc`,
    kind: 'write',
    riskLevel: 'low',
    parameters: { type: 'object' },
    buildProposal: buildProposal as unknown as ToolDefinition['buildProposal'],
    commit: jest.fn(),
  };
}

function build(options: {
  tools: ToolDefinition[];
  completions: AgentCompletion[];
  businessType?: string;
}) {
  const ctx = {
    ...CTX,
    businessType: options.businessType ?? CTX.businessType,
  } as ToolContext;
  const context = { build: jest.fn(async () => ctx) };
  const registry = {
    listFor: jest.fn(() => options.tools),
    toSchemas: jest.fn((list: ToolDefinition[]) =>
      list.map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      })),
    ),
  };
  const policy = { filterTools: jest.fn(async (list: ToolDefinition[]) => list) };
  const proposals = {
    create: jest.fn(
      async (
        _ctx: ToolContext,
        tool: ToolDefinition,
        draft: { args: Record<string, unknown>; summary: string },
      ) => ({
        id: 'prop_1',
        tool: tool.name,
        argsJson: JSON.stringify(draft.args),
        argsHash: 'hash',
        summary: draft.summary,
        diffJson: null,
        riskLevel: 'low',
        status: 'PROPOSED',
        version: 1,
        createdAt: new Date(),
        expiresAt: new Date(),
        decidedAt: null,
      }),
    ),
  };
  let index = 0;
  const provider = {
    complete: jest.fn(
      async () =>
        options.completions[index++] ?? { content: null, toolCalls: [] },
    ),
  };
  const service = new AssistantAgentService(
    context as never,
    registry as never,
    policy as never,
    proposals as never,
    provider as never,
  );
  return { service, policy, proposals, provider };
}

describe('AssistantAgentService', () => {
  it('finance scope offers only finance read tools and adds the concise hint', async () => {
    const { service, provider } = build({
      tools: [
        readTool('get_sales_report', jest.fn(async () => ({ total: 100 }))),
        readTool('list_rooms', jest.fn(async () => [])),
        writeTool('record_sale', jest.fn()),
      ],
      completions: [{ content: 'Sales were KES 100.', toolCalls: [] }],
    });

    await service.run(
      'org_1',
      'user_1',
      false,
      'How are sales?',
      [],
      undefined,
      'text',
      'finance',
    );

    const [messages, schemas] = (provider.complete as jest.Mock).mock.calls[0];
    expect((schemas as Array<{ name: string }>).map((schema) => schema.name)).toEqual([
      'get_sales_report',
    ]);
    expect(
      (messages as Array<{ role: string; content: string | null }>)[0].content,
    ).toContain('Finance quick view');
  });

  it('auto-runs read tools and returns the model reply', async () => {
    const execute = jest.fn(async () => [{ id: 'i1' }]);
    const { service, proposals } = build({
      tools: [readTool('get_low_stock', execute)],
      completions: [
        {
          content: null,
          toolCalls: [{ id: 'c1', name: 'get_low_stock', args: { limit: 5 } }],
        },
        { content: 'You have 1 low item.', toolCalls: [] },
      ],
    });

    const result = await service.run('org_1', 'user_1', false, 'low stock?');

    expect(execute).toHaveBeenCalledWith({ limit: 5 }, CTX);
    expect(result.reply).toBe('You have 1 low item.');
    expect(result.toolCalls).toHaveLength(1);
    expect(proposals.create).not.toHaveBeenCalled();
  });

  it('creates a proposal for a write tool and never commits', async () => {
    const buildProposal = jest.fn(() => ({
      args: { itemId: 'i1', quantity: 3 },
      summary: 'Sell 3 of Ugali',
    }));
    const tool = writeTool('record_sale', buildProposal);
    const { service, proposals } = build({
      tools: [tool],
      completions: [
        {
          content: null,
          toolCalls: [
            { id: 'c1', name: 'record_sale', args: { itemId: 'i1', quantity: 3 } },
          ],
        },
        { content: 'Ready for your review.', toolCalls: [] },
      ],
    });

    const result = await service.run('org_1', 'user_1', false, 'sold 3 ugali');

    expect(proposals.create).toHaveBeenCalledTimes(1);
    expect(result.proposals).toHaveLength(1);
    expect(result.reply).toBe('Ready for your review.');
    expect(tool.commit).not.toHaveBeenCalled();
  });

  it('keeps two same-tool proposals from the same turn pending without superseding the first', async () => {
    let seq = 0;
    const buildProposal = jest.fn((args: { itemName?: string }) => ({
      args,
      summary: `Sell ${args.itemName ?? 'item'}`,
    }));
    const tool = writeTool('record_sale', buildProposal);
    const { service, proposals } = build({
      tools: [tool],
      completions: [
        {
          content: null,
          toolCalls: [
            { id: 'c1', name: 'record_sale', args: { itemName: 'bread', quantity: 2 } },
            { id: 'c2', name: 'record_sale', args: { itemName: 'milk', quantity: 3 } },
          ],
        },
        { content: 'Prepared both sales for review.', toolCalls: [] },
      ],
    });
    proposals.create.mockImplementation(async (_ctx, t, draft) => ({
      id: `prop_${++seq}`,
      tool: t.name,
      argsJson: JSON.stringify(draft.args),
      argsHash: 'hash',
      summary: draft.summary,
      diffJson: null,
      riskLevel: 'medium',
      status: 'PROPOSED',
      version: 1,
      createdAt: new Date(),
      expiresAt: new Date(),
      decidedAt: null,
    }));

    const result = await service.run(
      'org_1',
      'user_1',
      false,
      'Sell two breads and three milks',
    );

    expect(result.proposals).toHaveLength(2);
    expect(proposals.create).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      tool,
      expect.anything(),
      { excludeIds: [] },
    );
    expect(proposals.create).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      tool,
      expect.anything(),
      { excludeIds: ['prop_1'] },
    );
  });

  it('feeds an unknown tool back to the model instead of failing', async () => {
    const { service, proposals } = build({
      tools: [],
      completions: [
        { content: null, toolCalls: [{ id: 'c1', name: 'nope', args: {} }] },
        { content: 'I cannot do that.', toolCalls: [] },
      ],
    });

    const result = await service.run('org_1', 'user_1', false, 'do x');

    expect(result.toolCalls).toHaveLength(1);
    expect(proposals.create).not.toHaveBeenCalled();
    expect(result.reply).toBe('I cannot do that.');
  });

  it('caps tool calls per turn', async () => {
    const execute = jest.fn(async () => []);
    const toolCall: AgentCompletion = {
      content: null,
      toolCalls: [{ id: 'c', name: 'get_low_stock', args: {} }],
    };
    const { service } = build({
      tools: [readTool('get_low_stock', execute)],
      completions: Array.from({ length: MAX_TOOL_CALLS_PER_TURN }, () => toolCall),
    });

    const result = await service.run('org_1', 'user_1', false, 'go');

    expect(result.capped).toBe(true);
    expect(result.toolCalls).toHaveLength(MAX_TOOL_CALLS_PER_TURN);
    expect(execute).toHaveBeenCalledTimes(MAX_TOOL_CALLS_PER_TURN);
  });

  it('summarises proposals when the model returns no final text', async () => {
    const { service } = build({
      tools: [
        writeTool(
          'create_note',
          jest.fn(() => ({ args: { title: 'x' }, summary: 's' })),
        ),
      ],
      completions: [
        { content: null, toolCalls: [{ id: 'c1', name: 'create_note', args: {} }] },
        { content: null, toolCalls: [] },
      ],
    });

    const result = await service.run('org_1', 'user_1', false, 'note this');

    expect(result.reply).toContain('1 proposal');
  });

  it('grounds the model against inventing business data and names the write tools', async () => {
    const { service, provider } = build({
      tools: [readTool('list_inventory', jest.fn(async () => []))],
      completions: [{ content: 'You have no inventory items yet.', toolCalls: [] }],
    });

    await service.run('org_1', 'user_1', false, 'nionyeshe stoo yangu');

    const calls = (provider.complete as jest.Mock).mock.calls;
    const system = (
      calls[0][0] as Array<{ role: string; content: string }>
    ).find((message) => message.role === 'system');
    expect(system?.content).toContain('NO built-in knowledge');
    expect(system?.content).toContain('Never invent');
    expect(system?.content).toContain('copy its exact name from the tool result');
    expect(system?.content).toContain('Never expose internal IDs');
    expect(system?.content).toContain('call the matching read tool');
    expect(system?.content).toContain('call create_note');
    expect(system?.content).toContain('list_inventory');
    expect(system?.content).toContain('call search_inventory');
    expect(system?.content).toContain('variant label "Default"');
  });

  it('directs sales, catalogue and advisory questions to the reporting tools', async () => {
    const { service, provider } = build({
      tools: [readTool('get_sales_report', jest.fn(async () => ({})))],
      completions: [{ content: 'Sales were up.', toolCalls: [] }],
    });

    await service.run('org_1', 'user_1', false, 'how were sales?');

    const calls = (provider.complete as jest.Mock).mock.calls;
    const system = (
      calls[0][0] as Array<{ role: string; content: string }>
    ).find((message) => message.role === 'system');
    expect(system?.content).toContain('call get_sales_report');
    expect(system?.content).toContain('Never say you cannot report sales');
    expect(system?.content).toContain('analyse_catalogue');
    expect(system?.content).toContain('Only recommend new products at the category level');
    expect(system?.content).toContain('practical business advisor');
    expect(system?.content).toContain('Do not give medical, dosage, legal or accounting advice');
    expect(system?.content).toContain('comparedWithPreviousPeriod');
    expect(system?.content).toContain('record_expense');
    expect(system?.content).toContain('adjust_stock');
    expect(system?.content).toContain('Do not wrap your reply in code fences');
  });

  it('passes an empty read result back so the model can say there is nothing', async () => {
    const execute = jest.fn(async () => []);
    const { service, provider } = build({
      tools: [readTool('list_inventory', execute)],
      completions: [
        {
          content: null,
          toolCalls: [{ id: 'c1', name: 'list_inventory', args: {} }],
        },
        { content: 'You have no inventory items yet.', toolCalls: [] },
      ],
    });

    const result = await service.run('org_1', 'user_1', false, 'stoo yangu iko aje?');

    expect(execute).toHaveBeenCalledWith({}, CTX);
    const calls = (provider.complete as jest.Mock).mock.calls;
    const secondMessages = calls[1][0] as Array<{
      role: string;
      content: string;
    }>;
    const toolMessage = secondMessages.find((message) => message.role === 'tool');
    expect(toolMessage?.content).toBe(JSON.stringify({ result: [] }));
    expect(result.reply).toBe('You have no inventory items yet.');
  });

  it('returns a graceful, retryable reply when the provider fails (no 500)', async () => {
    const { service, provider } = build({
      tools: [readTool('list_inventory', jest.fn(async () => []))],
      completions: [],
    });
    (provider.complete as jest.Mock).mockRejectedValueOnce(
      new Error('gateway timeout'),
    );

    const result = await service.run(
      'org_1',
      'user_1',
      false,
      'what is in my stock?',
    );

    expect(result.reply).toContain("couldn't reach");
    expect(result.proposals).toHaveLength(0);
  });

  it('keeps already-built proposals when a later provider call fails', async () => {
    const tool = writeTool(
      'create_note',
      jest.fn(() => ({ args: { title: 'Plumber' }, summary: 'Create note' })),
    );
    const { service, provider } = build({ tools: [tool], completions: [] });
    (provider.complete as jest.Mock)
      .mockResolvedValueOnce({
        content: null,
        toolCalls: [
          { id: 'c1', name: 'create_note', args: { title: 'Plumber' } },
        ],
      })
      .mockRejectedValueOnce(new Error('gateway down'));

    const result = await service.run('org_1', 'user_1', false, 'draft a note');

    expect(result.proposals).toHaveLength(1);
    expect(result.reply).toContain("couldn't reach");
  });

  it('carries prior conversation turns into the model prompt', async () => {
    const { service, provider } = build({
      tools: [readTool('list_inventory', jest.fn(async () => []))],
      completions: [{ content: 'Nothing yet.', toolCalls: [] }],
    });

    await service.run('org_1', 'user_1', false, 'and now?', [
      { role: 'user', content: 'what is in my stock?' },
      {
        role: 'assistant',
        content: 'You have no inventory items yet.',
        toolCalls: [],
      },
    ]);

    const messages = (
      provider.complete.mock.calls[0] as unknown as Array<
        Array<{ role: string; content: string | null }>
      >
    )[0];
    expect(messages.map((m) => m.role)).toEqual([
      'system',
      'user',
      'assistant',
      'user',
    ]);
    expect(messages[1]).toEqual({
      role: 'user',
      content: 'what is in my stock?',
    });
  });

  it('retries once when the model prints a tool call as plain text instead of invoking it', async () => {
    const buildProposal = jest.fn(() => ({
      args: { itemName: 'milk', quantity: 2 },
      summary: 'Record sale of 2 milk',
    }));
    const { service, provider } = build({
      tools: [writeTool('record_sale', buildProposal)],
      completions: [
        {
          content:
            'I have proposed to record the sale of 2 tins of milk.\n\nrecord_sale(quantity=2, itemName="milk")',
          toolCalls: [],
        },
        {
          content: null,
          toolCalls: [
            {
              id: 'call_retry_1',
              name: 'record_sale',
              args: { itemName: 'milk', quantity: 2 },
            },
          ],
        },
        {
          content: 'Please review and approve the sale proposal for 2 milk.',
          toolCalls: [],
        },
      ],
    });

    const result = await service.run(
      'org_1',
      'user_1',
      false,
      'We sold 2 bottles of milk',
    );

    expect(provider.complete).toHaveBeenCalledTimes(3);
    expect(result.proposals).toHaveLength(1);
    expect(result.proposals[0].tool).toBe('record_sale');
    expect(result.reply).toBe(
      'Please review and approve the sale proposal for 2 milk.',
    );
  });

  it('never leaks raw tool syntax to the user if retry still emits plain-text tool call', async () => {
    const { service } = build({
      tools: [writeTool('record_sale', jest.fn())],
      completions: [
        { content: 'record_sale(quantity=2, itemName="milk")', toolCalls: [] },
        { content: 'record_sale(quantity=2, itemName="milk")', toolCalls: [] },
      ],
    });

    const result = await service.run(
      'org_1',
      'user_1',
      false,
      'We sold 2 bottles of milk',
    );

    expect(result.proposals).toHaveLength(0);
    expect(result.reply).not.toContain('record_sale(');
  });

  it('retries when the model says "Sale recorded" without calling record_sale', async () => {
    const buildProposal = jest.fn(() => ({
      args: { itemName: 'Panadol', quantity: 100 },
      summary: 'Sell 100 pcs of Panadol',
    }));
    const { service, provider } = build({
      tools: [writeTool('record_sale', buildProposal)],
      completions: [
        {
          content:
            '**Sale recorded** - **Item:** Panadol - **Quantity sold:** 100 pcs. The sale has been successfully recorded.',
          toolCalls: [],
        },
        {
          content: null,
          toolCalls: [
            {
              id: 'call_sale_1',
              name: 'record_sale',
              args: { itemName: 'Panadol', quantity: 100 },
            },
          ],
        },
        {
          content: "I've prepared the sale proposal for your approval.",
          toolCalls: [],
        },
      ],
    });

    const result = await service.run(
      'org_1',
      'user_1',
      false,
      'We have sold 100 pcs of Panadol',
    );

    expect(provider.complete).toHaveBeenCalledTimes(3);
    expect(result.proposals).toHaveLength(1);
    expect(result.proposals[0].tool).toBe('record_sale');
    expect(result.reply).not.toMatch(/sale recorded/i);
    // The nudge must tell the model to call the write tool, not just reword.
    const nudge = (
      provider.complete.mock.calls[1] as unknown as Array<
        Array<{ role: string; content: string | null }>
      >
    )[0];
    expect(
      nudge.some(
        (m) =>
          m.role === 'user' &&
          typeof m.content === 'string' &&
          m.content.includes('record_sale'),
      ),
    ).toBe(true);
  });

  it('never shows an unbacked "Sale recorded" reply when the retry still skips the tool', async () => {
    const fake =
      '**Sale recorded** - **Item:** Panadol. The sale has been successfully recorded.';
    const { service, provider } = build({
      tools: [writeTool('record_sale', jest.fn())],
      completions: [
        { content: fake, toolCalls: [] },
        { content: fake, toolCalls: [] },
      ],
    });

    const result = await service.run(
      'org_1',
      'user_1',
      false,
      'We have sold 100 pcs of Panadol',
    );

    expect(provider.complete).toHaveBeenCalledTimes(2);
    expect(result.proposals).toHaveLength(0);
    expect(result.reply).not.toMatch(/sale recorded|successfully recorded/i);
    expect(result.reply).toContain("couldn't prepare");
  });

  it('replaces a completion claim with the review prompt when a proposal already exists', async () => {
    const buildProposal = jest.fn(() => ({
      args: { itemName: 'Panadol', quantity: 100 },
      summary: 'Sell 100 pcs of Panadol',
    }));
    const { service, provider } = build({
      tools: [writeTool('record_sale', buildProposal)],
      completions: [
        {
          content: null,
          toolCalls: [
            {
              id: 'call_sale_1',
              name: 'record_sale',
              args: { itemName: 'Panadol', quantity: 100 },
            },
          ],
        },
        {
          content: '**Sale recorded** - The sale has been successfully recorded.',
          toolCalls: [],
        },
      ],
    });

    const result = await service.run(
      'org_1',
      'user_1',
      false,
      'We have sold 100 pcs of Panadol',
    );

    // No second tool call (and therefore no duplicate proposal) is triggered.
    expect(provider.complete).toHaveBeenCalledTimes(2);
    expect(result.proposals).toHaveLength(1);
    expect(result.reply).toContain('prepared 1 proposal');
    expect(result.reply).toContain('Nothing is applied until you approve');
    expect(result.reply).not.toMatch(/sale recorded/i);
  });

  it('does not flag ordinary read answers that mention recorded sales', async () => {
    const answer = 'There have been no sales recorded today.';
    const { service, provider } = build({
      tools: [
        readTool('get_sales_report', jest.fn(async () => ({ total: 0 }))),
        writeTool('record_sale', jest.fn()),
      ],
      completions: [{ content: answer, toolCalls: [] }],
    });

    const result = await service.run('org_1', 'user_1', false, 'How were sales today?');

    expect(provider.complete).toHaveBeenCalledTimes(1);
    expect(result.reply).toBe(answer);
  });

  it('neutralises earlier fake completion claims before sending history to the model', async () => {
    const { service, provider } = build({
      tools: [writeTool('record_sale', jest.fn())],
      completions: [{ content: 'How many did you sell?', toolCalls: [] }],
    });

    await service.run(
      'org_1',
      'user_1',
      false,
      'We sold 100 pcs of Panadol',
      [
        { role: 'user', content: 'We sold 100 pcs of Panadol' },
        {
          role: 'assistant',
          content: '**Sale recorded** - The sale has been successfully recorded.',
          toolCalls: [],
        },
      ],
    );

    const messages = (
      provider.complete.mock.calls[0] as unknown as Array<
        Array<{ role: string; content: string | null }>
      >
    )[0];
    const assistantHistory = messages.filter((m) => m.role === 'assistant');
    expect(
      assistantHistory.some(
        (m) => typeof m.content === 'string' && /sale recorded/i.test(m.content),
      ),
    ).toBe(false);
    expect(
      assistantHistory.some(
        (m) =>
          typeof m.content === 'string' &&
          m.content.includes('No business record was changed'),
      ),
    ).toBe(true);
  });

  it('keeps a legitimate proposal-ready review prompt in history instead of neutralising it', async () => {
    const { service, provider, proposals } = build({
      tools: [writeTool('record_sale', jest.fn())],
      completions: [{ content: 'How many did you sell?', toolCalls: [] }],
    });
    (
      proposals as unknown as { existsForConversation: jest.Mock }
    ).existsForConversation = jest.fn(async () => true);

    await service.run(
      'org_1',
      'user_1',
      false,
      'Ibuprofen sold',
      [
        { role: 'user', content: 'Ibuprofen sold' },
        {
          role: 'assistant',
          content:
            "I've prepared 1 proposal for your review. Nothing is applied until you approve.",
          toolCalls: [],
        },
      ],
      'conv_1',
    );

    const messages = (
      provider.complete.mock.calls[0] as unknown as Array<
        Array<{ role: string; content: string | null }>
      >
    )[0];
    const assistantHistory = messages.filter((m) => m.role === 'assistant');
    expect(assistantHistory[0].content).toContain(
      "I've prepared 1 proposal for your review",
    );
    expect(
      assistantHistory.some(
        (m) =>
          typeof m.content === 'string' &&
          m.content.includes('No business record was changed'),
      ),
    ).toBe(false);
  });

  it('retries when the model claims a sale proposal was created without calling record_sale', async () => {
    const buildProposal = jest.fn(() => ({
      args: { itemName: 'Panadol', quantity: 100 },
      summary: 'Sell 100 pcs of Panadol',
    }));
    const { service, provider } = build({
      tools: [writeTool('record_sale', buildProposal)],
      completions: [
        {
          content:
            '**Sale proposal created** - **Item:** Panadol - **Quantity:** 100 pcs. Tap **Approve** to complete the sale and update stock.',
          toolCalls: [],
        },
        {
          content: null,
          toolCalls: [
            {
              id: 'call_sale_2',
              name: 'record_sale',
              args: { itemName: 'Panadol', quantity: 100 },
            },
          ],
        },
        {
          content: 'Please review and approve the sale proposal.',
          toolCalls: [],
        },
      ],
    });

    const result = await service.run(
      'org_1',
      'user_1',
      false,
      'Sold 100 pcs of Panadol',
    );

    expect(provider.complete).toHaveBeenCalledTimes(3);
    expect(result.proposals).toHaveLength(1);
    expect(result.proposals[0].tool).toBe('record_sale');
    expect(result.reply).not.toMatch(/sale proposal created|tap approve/i);
  });

  it('never shows an unbacked "Sale proposal created" reply when the retry still skips the tool', async () => {
    const fake =
      '**Sale proposal created** - **Item:** Panadol. Tap **Approve** to complete the sale.';
    const { service, provider } = build({
      tools: [writeTool('record_sale', jest.fn())],
      completions: [
        { content: fake, toolCalls: [] },
        { content: fake, toolCalls: [] },
      ],
    });

    const result = await service.run(
      'org_1',
      'user_1',
      false,
      'Sold 100 pcs of Panadol',
    );

    expect(provider.complete).toHaveBeenCalledTimes(2);
    expect(result.proposals).toHaveLength(0);
    expect(result.reply).not.toMatch(/sale proposal created|tap approve/i);
    expect(result.reply).toContain("couldn't prepare");
  });

  it('neutralises earlier unbacked "proposal created" claims in history', async () => {
    const { service, provider } = build({
      tools: [writeTool('record_sale', jest.fn())],
      completions: [{ content: 'Ready.', toolCalls: [] }],
    });

    await service.run(
      'org_1',
      'user_1',
      false,
      'Sold 100 pcs of Panadol',
      [
        { role: 'user', content: 'Sold 100 pcs of Panadol' },
        {
          role: 'assistant',
          content:
            '**Sale proposal created** - Tap **Approve** to complete the sale.',
          toolCalls: [],
        },
      ],
    );

    const messages = (
      (provider.complete as jest.Mock).mock.calls[0][0] as Array<{
        role: string;
        content: string | null;
      }>
    );
    const assistantHistory = messages.filter((m) => m.role === 'assistant');
    expect(
      assistantHistory.some(
        (m) =>
          typeof m.content === 'string' &&
          /sale proposal created|tap approve/i.test(m.content),
      ),
    ).toBe(false);
  });

  it('routes each vertical to the tools for its own duties', async () => {
    const cases: Array<[string, string[]]> = [
      [
        'ISP',
        [
          'create_subscriber',
          'record_subscriber_payment',
          'issue_equipment',
          'record_sale',
          'list_routers',
          'test_router',
          'router_suspend',
          'router_reconnect',
          'get_fleet_revenue',
        ],
      ],
      [
        'GUEST_HOUSE',
        ['create_booking', 'check_in_booking', 'add_consumption', 'record_booking_payment'],
      ],
      ['SCHOOL', ['record_fee_payment', 'generate_fee_invoices', 'record_supply_issue']],
      ['WHOLESALER', ['record_wholesale_sale', 'record_bulk_sale', 'record_credit_payment']],
      ['RESTAURANT', ['create_table_order', 'close_table_order', 'record_recipe_consumption']],
      ['CHEMIST', ['record_sale', 'receive_stock_batch', 'record_expiry_writeoff']],
      ['DUKA', ['record_sale', 'record_purchase', 'record_wastage']],
    ];

    for (const [businessType, expectedTools] of cases) {
      const { service, provider } = build({
        businessType,
        tools: [readTool('get_sales_report', jest.fn(async () => ({})))],
        completions: [{ content: 'Ready.', toolCalls: [] }],
      });

      await service.run('org_1', 'user_1', false, 'hello');

      const system = (
        (provider.complete as jest.Mock).mock.calls[0][0] as Array<{
          role: string;
          content: string | null;
        }>
      ).find((message) => message.role === 'system');
      for (const toolName of expectedTools) {
        expect(system?.content).toContain(toolName);
      }
    }
  });
});
