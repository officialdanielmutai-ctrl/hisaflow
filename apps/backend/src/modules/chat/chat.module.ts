import { Module } from '@nestjs/common';
import {
  ChatAvailabilityController,
  ChatController,
} from './chat.controller';
import { ChatAccessService } from './chat-access.service';
import { ChatFlagGuard } from './chat-flag.guard';
import { ChatRealtimeService } from './chat-realtime.service';
import { ChatService } from './chat.service';
import { ChatStreamService } from './chat-stream.service';
import { NotificationsModule } from '../notifications/notifications.module';
import { NotesModule } from '../notes/notes.module';

@Module({
  imports: [NotificationsModule, NotesModule],
  controllers: [ChatController, ChatAvailabilityController],
  providers: [
    ChatService,
    ChatAccessService,
    ChatRealtimeService,
    ChatFlagGuard,
    ChatStreamService,
  ],
  exports: [
    ChatService,
    ChatAccessService,
    ChatRealtimeService,
    ChatStreamService,
  ],
})
export class ChatModule {}
