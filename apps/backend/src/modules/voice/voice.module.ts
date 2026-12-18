import { Module } from '@nestjs/common';
import { AssistantModule } from '../assistant/assistant.module';
import {
  GoogleCloudSttProvider,
  GroqWhisperSttProvider,
} from './stt-providers';
import { VoiceController } from './voice.controller';
import { VoiceRateLimitService } from './voice-rate-limit.service';
import { VoiceService } from './voice.service';

@Module({
  imports: [AssistantModule],
  controllers: [VoiceController],
  providers: [
    VoiceService,
    VoiceRateLimitService,
    GroqWhisperSttProvider,
    GoogleCloudSttProvider,
  ],
  exports: [VoiceService],
})
export class VoiceModule {}
