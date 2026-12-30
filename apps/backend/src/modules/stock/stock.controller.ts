import { Body, Controller, Get, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ClerkAuthGuard } from '../../core/guards/clerk-auth.guard';
import { RolesGuard } from '../../core/guards/roles.guard';
import { Roles, AppRole } from '../../core/decorators/roles.decorator';
import { OrgContext } from '../../core/decorators/org-context.decorator';
import { CurrentUser } from '../../core/decorators/current-user.decorator';
import { StockLotsService } from './stock-lots.service';
import { StockInvariantsService } from './stock-invariants.service';
import { StockBackfillService } from './stock-backfill.service';
import {
  ReceiveStockDto,
  ReturnToSupplierDto,
  UpdateTrackingModeDto,
  UpdateLotStatusDto,
  WriteOffLotDto,
} from './dto/stock.dto';
import { CreatePackLevelDto } from './dto/pack-level.dto';
import { PackLevelsService } from './pack-levels.service';
import { StockAnalyticsService } from './stock-analytics.service';
import { StockEnabledGuard } from './stock-enabled.guard';
import { StockAccessService } from './stock-access.service';
import { StockAlertsService } from './stock-alerts.service';
import { StockMaintenanceService } from './stock-maintenance.service';

@UseGuards(ClerkAuthGuard, RolesGuard, StockEnabledGuard)
@Controller('stock')
export class StockController {
  constructor(
    private readonly stockLots: StockLotsService,
    private readonly stockInvariants: StockInvariantsService,
    private readonly stockBackfill: StockBackfillService,
    private readonly packLevels: PackLevelsService,
    private readonly stockAnalytics: StockAnalyticsService,
    private readonly stockAlerts: StockAlertsService,
    private readonly stockMaintenance: StockMaintenanceService,
  ) {}

  /** Run the expiry-status pass + invariant check for this organisation. */
  @Roles(AppRole.OWNER, AppRole.MANAGER)
  @Post('maintenance/run')
  runMaintenance(@OrgContext() orgId: string) {
    return this.stockMaintenance.run(orgId);
  }

  @Get('alerts')
  stockAlertList(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id?: string },
  ) {
    return this.stockAlerts.list(orgId, user?.id);
  }

  /** Persist the computed stock alerts as Alert rows (auto-resolves cleared ones). */
  @Roles(AppRole.OWNER, AppRole.MANAGER)
  @Post('alerts/sync')
  syncStockAlerts(@OrgContext() orgId: string) {
    return this.stockAlerts.syncAlerts(orgId);
  }

  @Get('lots')
  lots(@OrgContext() orgId: string, @Query('itemId') itemId?: string) {
    return this.stockLots.listLots(orgId, itemId);
  }

  @Get('movements')
  movements(
    @OrgContext() orgId: string,
    @Query('itemId') itemId?: string,
    @Query('productId') productId?: string,
  ) {
    return this.stockLots.listMovements(orgId, { itemId, productId });
  }

  @Get('analytics/overview')
  analyticsOverview(
    @OrgContext() orgId: string,
    @CurrentUser() user: { id?: string },
  ) {
    return this.stockAnalytics.overview(orgId, user?.id);
  }

  @Get('analytics/products/:productId')
  productAnalytics(
    @Param('productId') productId: string,
    @OrgContext() orgId: string,
    @CurrentUser() user: { id?: string },
  ) {
    return this.stockAnalytics.productPerformance(orgId, productId, user?.id);
  }

  @Get('analytics/brands/:brand')
  brandAnalytics(
    @Param('brand') brand: string,
    @OrgContext() orgId: string,
    @CurrentUser() user: { id?: string },
  ) {
    return this.stockAnalytics.brandPerformance(orgId, brand, user?.id);
  }

  @Get('pack-levels/:variantId')
  listPackLevels(
    @Param('variantId') variantId: string,
    @OrgContext() orgId: string,
  ) {
    return this.packLevels.list(orgId, variantId);
  }

  @Roles(AppRole.OWNER, AppRole.MANAGER)
  @Post('pack-levels')
  createPackLevel(
    @Body() dto: CreatePackLevelDto,
    @OrgContext() orgId: string,
  ) {
    return this.packLevels.create(orgId, dto);
  }

  @Get('pack-levels/barcode/:code')
  findPackLevelByBarcode(
    @Param('code') code: string,
    @OrgContext() orgId: string,
  ) {
    return this.packLevels.findByBarcode(orgId, code);
  }

  /** Any authenticated org member can receive stock (creates a lot when tracked). */
  @Post('receive')
  receive(
    @Body() dto: ReceiveStockDto,
    @OrgContext() orgId: string,
    @CurrentUser() user: { id?: string },
  ) {
    return this.stockLots.receive(orgId, user?.id, dto);
  }

  /** Owner/manager read-only invariant report (lot sum == quantity, ledger sum == quantity). */
  @Roles(AppRole.OWNER, AppRole.MANAGER)
  @Get('invariants')
  checkInvariants(@OrgContext() orgId: string) {
    return this.stockInvariants.checkOrganization(orgId);
  }

  /** Dry-run: what opening lots would be created / items enabled (no writes). */
  @Roles(AppRole.OWNER, AppRole.MANAGER)
  @Get('backfill/preview')
  backfillPreview(@OrgContext() orgId: string) {
    return this.stockBackfill.preview(orgId);
  }

  /** Apply the displayed plan (owner only; additive lots + tracking enable). */
  @Roles(AppRole.OWNER)
  @Post('backfill')
  backfillApply(@OrgContext() orgId: string) {
    return this.stockBackfill.apply(orgId);
  }

  /** Write off a lot's remaining quantity (WASTAGE movement, lot override). */
  @Roles(AppRole.OWNER, AppRole.MANAGER)
  @Post('lots/:lotId/write-off')
  writeOffLot(
    @Param('lotId') lotId: string,
    @Body() dto: WriteOffLotDto,
    @OrgContext() orgId: string,
    @CurrentUser() user: { id?: string },
  ) {
    return this.stockLots.writeOffLot(orgId, user?.id, lotId, dto.reason);
  }

  /** Quarantine, recall or re-activate a lot (no quantity change). */
  @Roles(AppRole.OWNER, AppRole.MANAGER)
  @Patch('lots/:lotId/status')
  updateLotStatus(
    @Param('lotId') lotId: string,
    @Body() dto: UpdateLotStatusDto,
    @OrgContext() orgId: string,
  ) {
    return this.stockLots.updateLotStatus(orgId, lotId, dto.status);
  }

  /** Return part or all of a lot to the supplier (RETURN movement, lot override). */
  @Roles(AppRole.OWNER, AppRole.MANAGER)
  @Post('lots/:lotId/return-to-supplier')
  returnToSupplier(
    @Param('lotId') lotId: string,
    @Body() dto: ReturnToSupplierDto,
    @OrgContext() orgId: string,
    @CurrentUser() user: { id?: string },
  ) {
    return this.stockLots.returnToSupplier(
      orgId,
      user?.id,
      lotId,
      dto.quantity,
      dto.reason,
    );
  }

  /** Enable/disable lot tracking for a variant (OWNER/MANAGER; any vertical). */
  @Roles(AppRole.OWNER, AppRole.MANAGER)
  @Patch('tracking/:itemId')
  setTrackingMode(
    @Param('itemId') itemId: string,
    @Body() dto: UpdateTrackingModeDto,
    @OrgContext() orgId: string,
  ) {
    return this.stockLots.setTrackingMode(orgId, itemId, dto.trackingMode);
  }
}

/** Flag probe — available even when the stock upgrade is off so the UI can hide it. */
@UseGuards(ClerkAuthGuard)
@Controller('stock')
export class StockAvailabilityController {
  constructor(private readonly stockAccess: StockAccessService) {}

  @Get('availability')
  async availability(@OrgContext() orgId: string) {
    return { enabled: await this.stockAccess.isEnabled(orgId) };
  }
}
