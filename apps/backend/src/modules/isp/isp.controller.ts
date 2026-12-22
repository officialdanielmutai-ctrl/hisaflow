import { Controller, Get, UseGuards } from '@nestjs/common';
import { ClerkAuthGuard } from '../../core/guards/clerk-auth.guard';
import { OrgContext } from '../../core/decorators/org-context.decorator';
import { PrismaService } from '../../infrastructure/prisma.service';
import { getIspDashboardSummary } from './isp-dashboard';

@UseGuards(ClerkAuthGuard)
@Controller('isp')
export class IspController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('dashboard')
  async getDashboard(@OrgContext() organizationId: string) {
    return getIspDashboardSummary(this.prisma, organizationId);
  }
}
