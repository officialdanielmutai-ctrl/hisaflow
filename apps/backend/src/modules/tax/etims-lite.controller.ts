import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { IsOptional, IsString, MaxLength, MinLength } from 'class-validator';
import { ClerkAuthGuard } from '../../core/guards/clerk-auth.guard';
import { RolesGuard } from '../../core/guards/roles.guard';
import { Roles, AppRole } from '../../core/decorators/roles.decorator';
import { OrgContext } from '../../core/decorators/org-context.decorator';
import { EtimsLiteService } from './etims-lite.service';

export class MarkEtimsLiteIssuedDto {
  @IsString()
  @MinLength(1)
  @MaxLength(64)
  kraInvoiceNo!: string;

  @IsOptional()
  @IsString()
  @MaxLength(64)
  kraCreditNoteNo?: string;
}

@UseGuards(ClerkAuthGuard, RolesGuard)
@Controller('tax/etims-lite')
export class EtimsLiteController {
  constructor(private readonly etimsLite: EtimsLiteService) {}

  @Roles(AppRole.OWNER, AppRole.MANAGER, AppRole.STAFF)
  @Get('pending')
  getPending(@OrgContext() organizationId: string) {
    return this.etimsLite.getPendingSales(organizationId);
  }

  @Roles(AppRole.OWNER, AppRole.MANAGER, AppRole.STAFF)
  @Get('sales/:saleId')
  getSaleExport(
    @OrgContext() organizationId: string,
    @Param('saleId') saleId: string,
  ) {
    return this.etimsLite.getSaleExport(organizationId, saleId);
  }

  @Roles(AppRole.OWNER, AppRole.MANAGER, AppRole.STAFF)
  @Post('sales/:saleId/issued')
  markIssued(
    @OrgContext() organizationId: string,
    @Param('saleId') saleId: string,
    @Body() dto: MarkEtimsLiteIssuedDto,
    @Req() req: { user?: { userId?: string } },
  ) {
    return this.etimsLite.markSaleIssued(
      organizationId,
      saleId,
      req.user?.userId ?? null,
      dto,
    );
  }
}
