import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AdminRole, AdminUser } from '@prisma/client';
import { Request } from 'express';
import { AdminAuthGuard } from '../admin/guards/admin-auth.guard';
import { AdminRoleGuard } from '../admin/guards/admin-role.guard';
import { RequireAdminRoles } from '../admin/decorators/require-admin-roles.decorator';
import { CreateTaxCategoryDto } from './dto/create-tax-category.dto';
import { UpdateTaxCategoryDto } from './dto/update-tax-category.dto';
import { VerifyTaxCategoryDto } from './dto/verify-tax-category.dto';
import { CreateTaxRuleDto } from './dto/create-tax-rule.dto';
import { ImportItemClassificationsDto } from './dto/import-item-classifications.dto';
import { UpsertEtimsTaxTypeMapDto } from './dto/upsert-etims-tax-type-map.dto';
import { TaxCatalogueService } from './tax-catalogue.service';

interface AdminRequest extends Request {
  adminUser: AdminUser;
}

@UseGuards(AdminAuthGuard, AdminRoleGuard)
@Controller('admin/tax/catalogue')
export class TaxCatalogueController {
  constructor(private readonly catalogue: TaxCatalogueService) {}

  @Get()
  @RequireAdminRoles(AdminRole.TAX_EDITOR, AdminRole.TAX_VERIFIER)
  list() {
    return this.catalogue.list();
  }

  @Post()
  @RequireAdminRoles(AdminRole.TAX_EDITOR)
  create(@Body() dto: CreateTaxCategoryDto, @Req() req: AdminRequest) {
    return this.catalogue.create(dto, req.adminUser, this.auditContext(req));
  }

  @Put(':id')
  @RequireAdminRoles(AdminRole.TAX_EDITOR)
  updateDraft(
    @Param('id') id: string,
    @Body() dto: UpdateTaxCategoryDto,
    @Req() req: AdminRequest,
  ) {
    return this.catalogue.updateDraft(id, dto, req.adminUser, this.auditContext(req));
  }

  @Post(':id/verify')
  @RequireAdminRoles(AdminRole.TAX_VERIFIER)
  verify(
    @Param('id') id: string,
    @Body() dto: VerifyTaxCategoryDto,
    @Req() req: AdminRequest,
  ) {
    return this.catalogue.verify(
      id,
      dto.reason,
      req.adminUser,
      this.auditContext(req),
    );
  }

  @Post(':id/retire')
  @RequireAdminRoles(AdminRole.TAX_EDITOR)
  retire(
    @Param('id') id: string,
    @Body() dto: VerifyTaxCategoryDto,
    @Req() req: AdminRequest,
  ) {
    return this.catalogue.retire(
      id,
      dto.reason,
      req.adminUser,
      this.auditContext(req),
    );
  }

  @Get('health')
  @RequireAdminRoles(AdminRole.TAX_EDITOR, AdminRole.TAX_VERIFIER)
  getHealth() {
    return this.catalogue.getHealthView();
  }

  @Post('seed-oscu-drafts')
  @RequireAdminRoles(AdminRole.TAX_EDITOR)
  seedOscuDrafts(@Req() req: AdminRequest) {
    return this.catalogue.seedOscuDrafts(req.adminUser, this.auditContext(req));
  }

  @Get('etims-mappings')
  @RequireAdminRoles(AdminRole.TAX_EDITOR, AdminRole.TAX_VERIFIER)
  listEtimsMappings() {
    return this.catalogue.listEtimsMappings();
  }

  @Post('etims-mappings')
  @RequireAdminRoles(AdminRole.TAX_EDITOR)
  upsertEtimsMapping(
    @Body() dto: UpsertEtimsTaxTypeMapDto,
    @Req() req: AdminRequest,
  ) {
    return this.catalogue.upsertEtimsMapping(
      dto,
      req.adminUser,
      this.auditContext(req),
    );
  }

  @Get('rules')
  @RequireAdminRoles(AdminRole.TAX_EDITOR, AdminRole.TAX_VERIFIER)
  listRules() {
    return this.catalogue.listRules();
  }

  @Post('rules')
  @RequireAdminRoles(AdminRole.TAX_EDITOR)
  createRule(@Body() dto: CreateTaxRuleDto, @Req() req: AdminRequest) {
    return this.catalogue.createRule(
      dto,
      req.adminUser,
      this.auditContext(req),
    );
  }

  @Post('rules/:id/verify')
  @RequireAdminRoles(AdminRole.TAX_VERIFIER)
  verifyRule(
    @Param('id') id: string,
    @Body() dto: VerifyTaxCategoryDto,
    @Req() req: AdminRequest,
  ) {
    return this.catalogue.verifyRule(
      id,
      dto.reason,
      req.adminUser,
      this.auditContext(req),
    );
  }

  @Post('rules/:id/retire')
  @RequireAdminRoles(AdminRole.TAX_EDITOR)
  retireRule(
    @Param('id') id: string,
    @Body() dto: VerifyTaxCategoryDto,
    @Req() req: AdminRequest,
  ) {
    return this.catalogue.retireRule(
      id,
      dto.reason,
      req.adminUser,
      this.auditContext(req),
    );
  }

  @Get('classifications')
  @RequireAdminRoles(AdminRole.TAX_EDITOR, AdminRole.TAX_VERIFIER)
  searchClassifications(
    @Query('q') q?: string,
    @Query('limit') limit?: string,
  ) {
    return this.catalogue.searchClassifications(
      q,
      limit ? Number(limit) : 25,
    );
  }

  @Post('classifications/import')
  @RequireAdminRoles(AdminRole.TAX_EDITOR)
  importClassifications(
    @Body() dto: ImportItemClassificationsDto,
    @Req() req: AdminRequest,
  ) {
    return this.catalogue.importClassifications(
      dto.items,
      req.adminUser,
      this.auditContext(req),
    );
  }

  private auditContext(req: AdminRequest) {
    return {
      ipAddress: req.ip,
      userAgent: req.headers?.['user-agent'],
    };
  }
}
