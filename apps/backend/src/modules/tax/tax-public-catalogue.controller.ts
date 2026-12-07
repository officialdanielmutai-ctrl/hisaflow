import {
  Body,
  Controller,
  Get,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { IsArray, IsIn, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { ClerkAuthGuard } from '../../core/guards/clerk-auth.guard';
import { RolesGuard } from '../../core/guards/roles.guard';
import { AppRole, Roles } from '../../core/decorators/roles.decorator';
import { OrgContext } from '../../core/decorators/org-context.decorator';
import { CurrentUser } from '../../core/decorators/current-user.decorator';
import { TaxCatalogueService } from './tax-catalogue.service';
import { TaxClassificationService } from './tax-classification.service';

class SuggestTaxDto {
  @IsString()
  @IsNotEmpty()
  name!: string;

  @IsOptional()
  @IsString()
  category?: string;

  @IsOptional()
  @IsString()
  vertical?: string;
}

class ConfirmClassificationDto {
  @IsIn(['product', 'inventoryItem', 'room', 'servicePlan', 'feeStructure'])
  targetType!: 'product' | 'inventoryItem' | 'room' | 'servicePlan' | 'feeStructure';

  @IsString()
  @IsNotEmpty()
  targetId!: string;

  @IsString()
  @IsNotEmpty()
  taxCategoryId!: string;

  @IsOptional()
  @IsString()
  itemClassificationCode?: string;
}

class BulkClassifyDto {
  @IsArray()
  @IsString({ each: true })
  productIds!: string[];

  @IsString()
  @IsNotEmpty()
  taxCategoryId!: string;
}

/**
 * Org-facing catalogue, classification suggestion, and bulk-classification
 * endpoints.
 */
@UseGuards(ClerkAuthGuard, RolesGuard)
@Controller('tax/catalogue')
export class TaxPublicCatalogueController {
  constructor(
    private readonly catalogue: TaxCatalogueService,
    private readonly classification: TaxClassificationService,
  ) {}

  @Roles(AppRole.OWNER, AppRole.MANAGER, AppRole.STAFF)
  @Get('categories')
  listVerifiedCategories() {
    return this.catalogue.listVerifiedCategoriesForOrg();
  }

  @Roles(AppRole.OWNER, AppRole.MANAGER, AppRole.STAFF)
  @Get('classifications')
  searchClassifications(
    @Query('q') q?: string,
    @Query('limit') limit?: string,
  ) {
    return this.catalogue.searchClassifications(
      q,
      limit ? Number(limit) : 25,
    );
  }

  @Roles(AppRole.OWNER, AppRole.MANAGER, AppRole.STAFF)
  @Post('suggest')
  suggest(@Body() dto: SuggestTaxDto) {
    return this.classification.suggestForItem(dto);
  }

  @Roles(AppRole.OWNER, AppRole.MANAGER)
  @Post('confirm')
  confirm(
    @OrgContext() organizationId: string,
    @CurrentUser() user: { userId?: string },
    @Body() dto: ConfirmClassificationDto,
  ) {
    return this.classification.confirmClassification({
      organizationId,
      targetType: dto.targetType,
      targetId: dto.targetId,
      taxCategoryId: dto.taxCategoryId,
      itemClassificationCode: dto.itemClassificationCode,
      userId: user?.userId ?? 'unknown',
    });
  }

  @Roles(AppRole.OWNER, AppRole.MANAGER, AppRole.STAFF)
  @Get('needs-review')
  listNeedsReview(@OrgContext() organizationId: string) {
    return this.classification.listNeedsReviewItems(organizationId);
  }

  @Roles(AppRole.OWNER, AppRole.MANAGER)
  @Post('bulk-classify')
  bulkClassify(
    @OrgContext() organizationId: string,
    @CurrentUser() user: { userId?: string },
    @Body() dto: BulkClassifyDto,
  ) {
    return this.classification.bulkClassifyProducts({
      organizationId,
      productIds: dto.productIds,
      taxCategoryId: dto.taxCategoryId,
      userId: user?.userId ?? 'unknown',
    });
  }
}
