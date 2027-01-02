import { Module } from '@nestjs/common';
import { OcrController } from './ocr.controller';
import { OcrService } from './ocr.service';
import { LabelAccessService } from './label-access.service';
import { LabelMatchService } from './label-match.service';
import { LabelScanService } from './label-scan.service';
import { AiIngestionModule } from '../ai-ingestion/ai-ingestion.module';

@Module({
  imports: [AiIngestionModule],
  controllers: [OcrController],
  providers: [OcrService, LabelAccessService, LabelMatchService, LabelScanService],
  exports: [OcrService, LabelAccessService],
})
export class OcrModule {}
