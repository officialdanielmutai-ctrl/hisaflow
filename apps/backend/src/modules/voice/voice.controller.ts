import {
  Body,
  Controller,
  Get,
  Post,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ClerkAuthGuard } from '../../core/guards/clerk-auth.guard';
import { RolesGuard } from '../../core/guards/roles.guard';
import { AppRole, Roles } from '../../core/decorators/roles.decorator';
import { OrgContext } from '../../core/decorators/org-context.decorator';
import { CurrentUser } from '../../core/decorators/current-user.decorator';
import { MAX_VOICE_BYTES, VoiceService } from './voice.service';

@UseGuards(ClerkAuthGuard, RolesGuard)
@Controller('voice')
export class VoiceController {
  constructor(private readonly voice: VoiceService) {}

  @Roles(AppRole.OWNER, AppRole.MANAGER, AppRole.STAFF)
  @Get('status')
  getStatus(@OrgContext() orgId: string) {
    return this.voice.getStatus(orgId);
  }

  @Roles(AppRole.OWNER, AppRole.MANAGER, AppRole.STAFF)
  @Post('transcribe')
  @UseInterceptors(
    FileInterceptor('audio', {
      limits: { fileSize: MAX_VOICE_BYTES },
    }),
  )
  transcribe(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id: string },
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body?: { languageHint?: string; durationMs?: string },
  ) {
    const durationMs = body?.durationMs
      ? Number(body.durationMs)
      : undefined;
    return this.voice.transcribe(orgId, user.id, file, {
      languageHint: body?.languageHint,
      durationMs: Number.isFinite(durationMs) ? durationMs : undefined,
    });
  }
}
