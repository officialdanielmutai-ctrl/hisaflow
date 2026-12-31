import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ClerkAuthGuard } from '../../core/guards/clerk-auth.guard';
import { OrgContext } from '../../core/decorators/org-context.decorator';
import { CurrentUser } from '../../core/decorators/current-user.decorator';
import { AssistantService } from './assistant.service';
import { AssistantShadowService } from './shadow/shadow.service';
import { RunToolDto } from './dto/run-tool.dto';
import { ProposeToolDto } from './dto/propose-tool.dto';
import { ListProposalsDto } from './dto/list-proposals.dto';
import { ChatDto } from './dto/chat.dto';
import { ReviseProposalDto } from './dto/revise-proposal.dto';

interface AuthenticatedUser {
  id: string;
  isImpersonated?: boolean;
}

@UseGuards(ClerkAuthGuard)
@Controller('assistant')
export class AssistantController {
  constructor(
    private readonly assistant: AssistantService,
    private readonly shadow: AssistantShadowService,
  ) {}

  @Get('tools')
  async tools(
    @OrgContext() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return {
      tools: await this.assistant.listTools(
        orgId,
        user.id,
        Boolean(user.isImpersonated),
      ),
    };
  }

  @Post('tools/:name/run')
  async run(
    @Param('name') name: string,
    @Body() dto: RunToolDto,
    @OrgContext() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.assistant.buildContext(
      orgId,
      user.id,
      Boolean(user.isImpersonated),
    );
    return { result: await this.assistant.runReadTool(ctx, name, dto.args ?? {}) };
  }

  @Get('unsupported')
  async unsupported(@OrgContext() orgId: string) {
    return { intents: await this.assistant.listUnsupportedIntents(orgId) };
  }

  @Get('conversations')
  async conversations(
    @OrgContext() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return {
      conversations: await this.assistant.listConversations(orgId, user.id),
    };
  }

  @Get('conversations/:id/messages')
  async conversationMessages(
    @Param('id') id: string,
    @OrgContext() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return {
      messages: await this.assistant.getConversationMessages(
        orgId,
        user.id,
        id,
      ),
    };
  }

  @Post('chat')
  async chat(
    @Body() dto: ChatDto,
    @OrgContext() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.assistant.chat(
      orgId,
      user.id,
      Boolean(user.isImpersonated),
      dto.message,
      dto.conversationId,
      dto.inputMode ?? 'text',
      dto.scope,
    );
  }

  @Post('shadow')
  async shadowRun(
    @Body() dto: ChatDto,
    @OrgContext() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.assistant.buildContext(
      orgId,
      user.id,
      Boolean(user.isImpersonated),
    );
    return { report: await this.shadow.run(ctx, dto.message) };
  }

  @Post('proposals')
  async propose(
    @Body() dto: ProposeToolDto,
    @OrgContext() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.assistant.buildContext(
      orgId,
      user.id,
      Boolean(user.isImpersonated),
    );
    return {
      proposal: await this.assistant.propose(ctx, dto.tool, dto.args ?? {}),
    };
  }

  @Get('proposals')
  async list(
    @OrgContext() orgId: string,
    @Query() query: ListProposalsDto,
  ) {
    return {
      proposals: await this.assistant.listProposals(orgId, query.status),
    };
  }

  @Post('proposals/:id/revise')
  async revise(
    @Param('id') id: string,
    @Body() dto: ReviseProposalDto,
    @OrgContext() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.assistant.buildContext(
      orgId,
      user.id,
      Boolean(user.isImpersonated),
    );
    return { proposal: await this.assistant.revise(ctx, id, dto.args) };
  }

  @Post('proposals/:id/approve')
  async approve(
    @Param('id') id: string,
    @OrgContext() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return {
      proposal: await this.assistant.approve(
        orgId,
        id,
        user.id,
        Boolean(user.isImpersonated),
      ),
    };
  }

  @Post('proposals/:id/reject')
  async reject(
    @Param('id') id: string,
    @OrgContext() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return {
      proposal: await this.assistant.reject(orgId, id, user.id),
    };
  }

  @Post('proposals/:id/execute')
  async execute(
    @Param('id') id: string,
    @OrgContext() orgId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    const ctx = await this.assistant.buildContext(
      orgId,
      user.id,
      Boolean(user.isImpersonated),
    );
    return this.assistant.execute(orgId, ctx, id);
  }
}
