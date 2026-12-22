import { Injectable, Logger } from '@nestjs/common';
import { AssistantContextService } from '../context/assistant-context.service';
import { ToolRegistryService } from '../registry/tool-registry.service';
import { AssistantPolicyService } from '../policy/policy.service';
import { ProposalService } from '../proposal/proposal.service';
import { toPublicProposal } from '../proposal/public-proposal';
import type { PublicProposal } from '../proposal/public-proposal';
import { AssistantProviderService } from '../provider/assistant-provider.service';
import type { ToolContext } from '../tool.types';
import type { AgentCompletion, AgentMessage, AgentResult, AgentToolCall } from './agent.types';

export const MAX_TOOL_CALLS_PER_TURN = 8;

/**
 * The tool-calling agent loop (overhaul Duty 2, Section 3.3).
 *
 * Read/utility tools auto-run. Write/communicate tools only create proposals —
 * this loop never commits, so there is no second write path. The model is
 * offered only tools the policy gate allows.
 */
@Injectable()
export class AssistantAgentService {
  private readonly logger = new Logger(AssistantAgentService.name);

  constructor(
    private readonly context: AssistantContextService,
    private readonly registry: ToolRegistryService,
    private readonly policy: AssistantPolicyService,
    private readonly proposals: ProposalService,
    private readonly provider: AssistantProviderService,
  ) {}

  async run(
    organizationId: string,
    userId: string,
    isImpersonated: boolean,
    message: string,
    history: AgentMessage[] = [],
    conversationId?: string,
    inputMode: 'text' | 'voice' = 'text',
  ): Promise<AgentResult> {
    const ctx = {
      ...(await this.context.build(organizationId, userId, isImpersonated)),
      conversationId,
    };
    const available = await this.policy.filterTools(this.registry.listFor(ctx), ctx);
    const schemas = this.registry.toSchemas(available);

    const messages: AgentMessage[] = [
      { role: 'system', content: this.systemPrompt(ctx, inputMode) },
      // Recent turns from the thread's memory, so "no, make it 30" can update
      // the previous request instead of starting a new one. Earlier replies
      // that claimed a write was completed were never backed by a proposal;
      // leaving them verbatim teaches the model to repeat the claim, so
      // neutralise them before they reach the prompt.
      ...history.map((entry) =>
        entry.role === 'assistant' &&
        this.claimsWriteCompleted(entry.content)
          ? {
              ...entry,
              content:
                'No business record was changed: a write only becomes a proposal and needs the user’s approval.',
            }
          : entry,
      ),
      { role: 'user', content: message },
    ];

    const collected: AgentToolCall[] = [];
    const proposed: PublicProposal[] = [];
    const turnProposalIds: string[] = [];
    const availableToolNames = available.map((entry) => entry.name);
    let capped = false;
    let leakedToolRetryUsed = false;
    let finalContent: string | null = null;

    for (;;) {
      if (collected.length >= MAX_TOOL_CALLS_PER_TURN) {
        capped = true;
        break;
      }

      let completion: AgentCompletion;
      try {
        completion = await this.provider.complete(messages, schemas);
      } catch (error) {
        // Never let a provider/gateway failure become a 500. Keep any
        // proposals already collected and return an honest, retryable reply.
        this.logger.error(`Assistant turn failed: ${error instanceof Error ? error.message : String(error)}`);
        return {
          reply: "I couldn't reach the AI service just now. Please try again in a moment.",
          toolCalls: collected,
          proposals: proposed,
          capped: false,
        };
      }
      if (completion.toolCalls.length === 0) {
        const leaked = this.hasLeakedToolCallOrFakeProposal(
          completion.content,
          availableToolNames,
          proposed.length,
        );
        const claimedDone = this.claimsWriteCompleted(completion.content);
        const unbackedDone = claimedDone && proposed.length === 0;
        if ((leaked || unbackedDone) && !leakedToolRetryUsed) {
          leakedToolRetryUsed = true;
          this.logger.warn(
            'Model emitted a text-based tool call or an unbacked write/review claim; nudging to invoke the real tool.',
          );
          messages.push(
            { role: 'assistant', content: completion.content, toolCalls: [] },
            {
              role: 'user',
              content:
                'Do not write function/tool syntax and do not say a write was recorded, saved, completed or is ready for approval unless you actually called the tool. No business record has been changed yet. Invoke the actual write tool now via tool calling (for a reported sale, call record_sale with the item name and quantity); it only creates a proposal that the user must approve in the app.',
            },
          );
          continue;
        }
        if (leaked || unbackedDone) {
          finalContent =
            proposed.length > 0
              ? `I've prepared ${proposed.length} proposal${proposed.length > 1 ? 's' : ''} for your review. Nothing is applied until you approve.`
              : "I couldn't prepare that action properly, so nothing was saved. Please rephrase your request and try again.";
          break;
        }
        if (claimedDone) {
          // Proposals already exist for this turn: nudging again could create
          // duplicates. Replace the misleading "done" text with the honest
          // review prompt instead.
          finalContent = `I've prepared ${proposed.length} proposal${proposed.length > 1 ? 's' : ''} for your review. Nothing is applied until you approve.`;
          break;
        }
        finalContent = completion.content;
        break;
      }

      messages.push({
        role: 'assistant',
        content: completion.content,
        toolCalls: completion.toolCalls,
      });

      for (const call of completion.toolCalls) {
        if (collected.length >= MAX_TOOL_CALLS_PER_TURN) {
          capped = true;
          break;
        }
        collected.push(call);

        const tool = available.find((entry) => entry.name === call.name);
        if (!tool) {
          messages.push({
            role: 'tool',
            toolCallId: call.id,
            content: JSON.stringify({
              error: `Unknown or unavailable tool "${call.name}".`,
            }),
          });
          continue;
        }

        try {
          if (tool.kind === 'read' || tool.kind === 'utility') {
            if (!tool.execute) throw new Error('Tool cannot run.');
            const result = await tool.execute(call.args, ctx);
            messages.push({
              role: 'tool',
              toolCallId: call.id,
              content: JSON.stringify({ result }),
            });
          } else {
            if (!tool.buildProposal) throw new Error('Tool cannot be proposed.');
            const draft = await tool.buildProposal(call.args, ctx);
            const proposal = await this.proposals.create(ctx, tool, draft, {
              excludeIds: [...turnProposalIds],
            });
            turnProposalIds.push(proposal.id);
            proposed.push(toPublicProposal(proposal));
            messages.push({
              role: 'tool',
              toolCallId: call.id,
              content: JSON.stringify({
                status: 'proposed',
                proposalId: proposal.id,
                summary: draft.summary,
              }),
            });
          }
        } catch (error) {
          messages.push({
            role: 'tool',
            toolCallId: call.id,
            content: JSON.stringify({
              error: error instanceof Error ? error.message : 'Tool execution failed.',
            }),
          });
        }
      }

      if (capped) break;
    }

    const reply =
      finalContent ??
      (proposed.length > 0
        ? `I've prepared ${proposed.length} proposal${proposed.length > 1 ? 's' : ''} for your review.`
        : capped
          ? 'I reached the tool-call limit for this turn. Please refine your request.'
          : null);

    return { reply, toolCalls: collected, proposals: proposed, capped };
  }

  private hasLeakedToolCallOrFakeProposal(
    content: string | null,
    toolNames: string[],
    proposedCount: number,
  ): boolean {
    if (!content) return false;
    const escaped = toolNames
      .filter(Boolean)
      .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    if (escaped.length > 0) {
      const fnCallRegex = new RegExp(`\\b(?:${escaped.join('|')})\\s*\\(`, 'i');
      if (fnCallRegex.test(content)) return true;
    }
    if (
      proposedCount === 0 &&
      /\b(proposed to|review and approve|approve the proposal|ready for your review)\b/i.test(
        content,
      )
    ) {
      return true;
    }
    return false;
  }

  /**
   * A write is only ever a proposal until the user approves it, so before
   * approval no sale, note or other record can be "recorded", "saved" or
   * "done". A reply claiming otherwise is unbacked (typically the model saying
   * "Sale recorded" without ever calling record_sale). Detect those claims so
   * the loop can retry the tool call instead of showing the false confirmation.
   *
   * Only completion claims are matched — plain read answers such as "no sales
   * recorded today" or "sales recorded this week total …" must pass through.
   */
  private claimsWriteCompleted(content: string | null): boolean {
    if (!content) return false;
    const text = content.replace(/[*_`#]+/g, ' ').replace(/\s+/g, ' ').trim();
    const done =
      '(?:recorded|saved|logged|processed|completed|done|created|updated|added|deleted|submitted|sent|posted|entered)';
    const auxiliary =
      '(?:(?:has|have)\\s+(?:now\\s+)?been|was|were|is|are)\\s+(?:now\\s+)?(?:successfully\\s+)?';
    return [
      // "The sale has been successfully recorded", "The sale of X has been recorded."
      new RegExp(
        `\\bsale\\b[^.!?]{0,100}?\\b${auxiliary}${done}\\b`,
        'i',
      ),
      // "Sale recorded", "Sale of X recorded", "Sale saved" — but never "no sale recorded".
      /(?<!\bno\s)(?<!\bnot\s)(?<!\bnever\s)(?<!\bany\s)(?<!\bzero\s)(?<!\bwithout\s)\bsale\s+(?:of\s+[^.!?]{1,80}?\s+)?(?:recorded|saved|logged|processed|completed|complete|done|finalized|finalised)\b/i,
      /\bsuccessfully\s+(?:recorded|saved|logged|processed|completed|created|updated|added|deleted|submitted|sent)\b/i,
      /\b(?:recorded|saved|logged|processed|completed|created|updated|added|deleted|submitted|sent)\s+successfully\b/i,
      /\bi(?:'ve| have| just|'ve just)\s+(?:successfully\s+)?(?:recorded|saved|logged|processed|completed|created|updated|added|deleted|submitted|sent)\b/i,
      /\b(?:has|have)\s+been\s+(?:now\s+)?(?:successfully\s+)?(?:recorded|saved|logged|processed|completed|created|updated|added|deleted|submitted|sent)\b/i,
      /^\s*(?:done|all done|all set|completed|successfully completed)[!.]?\s*$/i,
      // Swahili / mixed replies: "mauzo yamerekodiwa", "nimerekodi …".
      /\b(?:mauzo|sale)\b[^.!?]{0,40}\b(?:yamerekodiwa|imerekodiwa|imeandikwa|imehifadhiwa|imekamilika)\b/i,
      /\b(?:nimerekodi|nimeandika|nimehifadhi|imefanikiwa)\b/i,
    ].some((pattern) => pattern.test(text));
  }

  private systemPrompt(
    ctx: ToolContext,
    inputMode: 'text' | 'voice' = 'text',
  ): string {
    return [
      `You are HisaFlow's assistant for a Kenyan small business (business type: ${ctx.businessType}).`,
      'Reply in the language the user writes in (English, Swahili, or mixed). Keep replies short, warm and concrete.',
      ...(inputMode === 'voice'
        ? [
            'This turn came from voice input. Keep your reply under two sentences, repeat quantities and item names clearly, and ask one precise question if a name or number is unclear.',
          ]
        : []),
      'Always focus on and process ONLY the latest user message. Never repeat, re-answer, or return the result of an earlier request unless the user explicitly asks about it, and always invoke fresh tools for the current request.',
      'Never write tool or function calls (such as record_sale(...)) as text in your reply, and never claim a proposal is ready for review unless you actually called the tool and received status "proposed" in this turn.',
      'Never claim a sale or any other write was "recorded", "saved", "logged", "completed" or "done" before the user approves it. Replying in chat never records anything: a sale is only recorded after you call record_sale (which creates a proposal) AND the user taps Approve on the proposal card.',
      // Grounding: the assistant has no built-in knowledge of this business.
      'You have NO built-in knowledge of this business. Never invent, guess or "example" products, quantities, prices, customers, guests, bookings, invoices, subscribers, tickets, work orders or any other record.',
      'Before you state any fact about the business, call the matching read tool and use ONLY the data it returns. If a read tool returns an empty list, say plainly that there is nothing to show (for example, "You have no inventory items yet") and do not fill the gap with invented items.',
      'If you cannot find a matching item or record, say you could not find it and ask the user to confirm; never substitute a different one.',
      'When naming an existing product, copy its exact name from the tool result. Never expose internal IDs, database keys or raw tool fields in the reply.',
      'To create or save a note, reminder or task, call create_note and present the proposal — do not just write the note text in your reply.',
      'To send a message, call send_email or send_sms with the exact recipient and text and present the proposal; never claim a message was sent before it is approved and executed.',
      'You may read data and draft proposals. A change is only applied after the user approves the exact payload.',
      'Never say something is done while it is only proposed, and never claim a capability you do not have.',
      'Use the provided tools. Do not invent organization or user identifiers.',
      'If no tool can fulfil the request, call log_unsupported_intent with the request, then explain what you cannot do and offer the nearest alternative.',
      'If ambiguity would change a write, ask one precise question instead of guessing.',
      // Concrete examples measurably improve tool-call reliability, especially
      // for weaker/faster models that otherwise answer from memory.
      'Examples: the user says "what is in my stock?" — call list_inventory, then list only the items it returned, or say plainly that there is nothing.',
      'The user says "draft a note reminding me to call the plumber" — call create_note with title "Call the plumber" and the message as content, then tell them the note is ready for review. Do not paste the note as plain text.',
      'To report or record a sale, call record_sale with itemName (include any size or packaging unit mentioned, e.g. "Fresh milk 1L" or "tins of milk") and the quantity. When the user replies to a disambiguation question with a size or qualifier (like "1l"), combine it with the product from the previous turn (e.g. "Fresh milk 1L") and call record_sale immediately. Never call log_unsupported_intent just because an item name was ambiguous. Only call search_inventory first if the user is browsing or asking what is in stock rather than telling you what was sold. Calling record_sale only prepares a proposal — never reply "Sale recorded", "successfully recorded" or "done" unless you actually called record_sale in this turn, and never say a sale is recorded before the user taps Approve.',
      'A chat message such as "Apply sale" or "confirm" is not an approval. Only the user tapping the approval control on a proposal card applies it; never claim that you applied or recorded a sale from a chat instruction.',
      'For a general inventory question, use the product name returned by list_inventory/search_inventory, not the variant label "Default". Keep the variant unit and quantity attached to the product that owns that variant.',
      'The user says "add a new item, 20 bags of unga" — call create_inventory_item with name, unit and quantity; to add stock to an existing item call record_purchase. Present the proposal; never say it is done before approval.',
      'When creating a product sold in multiple sizes/forms, use create_inventory_item with one distinct variants entry per size/form and its own unit, quantity, reorder level and prices. For an existing product, use add_inventory_variant only when the user explicitly asks to add a size/form. Never create a variant just to make a requested sale fit; if the requested unit/size is not in stock, explain the available variants and ask what the user wants.',
      'Use update_inventory_item for requested variant edits, including reorderThreshold (the low-stock alert threshold), stock quantity, measure, prices, barcode, expiry and batch data. Use add_inventory_packaging_option to add one package size to an existing variant without removing its current packaging options. Use update_inventory_item packaging only when the user explicitly asks to replace the full packaging-option list. Stock quantity corrections must go through this approved tool or adjust_stock so they are ledgered; never silently alter inventory.',
      // Sales reporting, catalogue advice and broader business questions.
      'For any sales or financial report question (such as "deliver a financial report"), call get_sales_report, get_expense_report, and get_financial_breakdown (when relevant). Never say you cannot report sales and never estimate a number without the tool.',
      'For a question like "what should I stock?", "what is selling?", "what should I drop?" or "how can I improve profit?", call analyse_catalogue (and get_sales_report or get_active_alerts when relevant) first. Give at most three prioritised recommendations, each with the evidence from the tool and a concrete next action.',
      'For general business-improvement advice, use get_financial_breakdown and analyse_catalogue when relevant, then explain the trade-off and a practical next step.',
      'Only recommend new products at the category level shown by analyse_catalogue. Do not invent a specific product name unless the user explicitly asks for examples; any example must be clearly labelled as an unverified idea, not an item in this business or one with recorded sales.',
      'For "who owes me?" call get_credit_summary. For "what did I spend?" call get_expense_report. For "what needs my attention?" call get_active_alerts. Use the figures the tools return.',
      'For recent activity use get_recent_transactions. For restocking spend use get_purchase_report. For notes, reminders and tasks use list_notes. For the KRA/eTIMS position use get_tax_summary. For "who works here?" use list_team_members. Only call resolve_alert when the user explicitly asks to dismiss or clear alerts.',
      'For money that is not stock, use record_expense (rent, salary, transport, utilities, repairs) or record_income (service fee, grant, refund); for a stock delivery use record_purchase. For a stock-count correction use adjust_stock, to stop selling an item use archive_inventory_item, and for a customer credit payment use record_credit_payment.',
      'When the user asks for advice, be a practical business advisor: explain the trade-off, recommend the next step, and offer to prepare the related proposal if one exists. Do not simply repeat raw data. State your assumption when the data does not cover the question, and never promise a result you cannot guarantee.',
      // Safety: advice must stay inside the assistant's competence.
      'Do not give medical, dosage, legal or accounting advice. For a chemist, explain what the catalogue shows but tell the user to consult a qualified health professional for any treatment or dosage question. For tax or legal questions, explain the recorded figures and recommend a qualified professional.',
      // Comparisons and trend answers must come from the tool's own period data.
      'When comparing periods, use the comparedWithPreviousPeriod figures from get_sales_report; do not calculate your own revenue estimate. If a tool returns no data, say so plainly rather than presenting zero as a confident result.',
      // Natural response formatting: the UI renders light markdown, but code/JSON
      // blocks look like a developer dump and are unhelpful to shop owners.
      'Write natural, edited prose with short paragraphs and a few bullets only when a list genuinely helps. Do not wrap your reply in code fences, JSON, tables or backticks unless the user explicitly asks for raw data.',
    ].join(' ');
  }
}
