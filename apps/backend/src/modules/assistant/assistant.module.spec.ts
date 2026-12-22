import { Test, TestingModule } from '@nestjs/testing';
import { ConfigModule } from '../../config/config.module';
import { DatabaseModule } from '../../infrastructure/database/database.module';
import { EntitlementsModule } from '../../core/entitlements/entitlements.module';
import { AppRole } from '../../core/decorators/roles.decorator';
import { AssistantModule } from './assistant.module';
import { ToolRegistryService } from './registry/tool-registry.service';
import { ASSISTANT_TOOL_PROVIDERS } from './tool.types';
import type { AssistantToolProvider } from './tool.types';

/**
 * Guards the Phase E wiring: the registry aggregates every provider from the
 * `ASSISTANT_TOOL_PROVIDERS` token, and verticals are filtered at the registry
 * boundary. If a vertical provider stops being registered (or the token wiring
 * regresses), this fails before a deployment.
 *
 * Compiles the module graph only; no lifecycle hooks or database calls run.
 */
describe('AssistantModule wiring', () => {
  let ref: TestingModule;
  let registry: ToolRegistryService;

  const contextFor = (businessType: string) => ({
    organizationId: 'org_1',
    userId: 'user_1',
    role: AppRole.OWNER,
    businessType,
    tier: 'SOLO',
    isImpersonated: false,
  });

  beforeAll(async () => {
    ref = await Test.createTestingModule({
      imports: [
        ConfigModule,
        DatabaseModule,
        EntitlementsModule,
        AssistantModule,
      ],
    }).compile();
    registry = ref.get(ToolRegistryService);
  });

  it('registers all seven vertical providers behind the token', () => {
    const providers = ref.get<AssistantToolProvider[]>(ASSISTANT_TOOL_PROVIDERS);
    expect(providers).toHaveLength(7);
  });

  it('offers only ISP tools to an ISP org', () => {
    const tools = registry.listFor(contextFor('ISP'));
    const names = tools.map((tool) => tool.name);
    expect(names).toContain('issue_equipment');
    expect(names).toContain('search_inventory');
    // ISP can report one-off stock/hardware sales through the shared sale tool.
    expect(names).toContain('record_sale');
    // ISP P1 duties: router visibility/testing/actions and fleet revenue.
    expect(names).toContain('list_routers');
    expect(names).toContain('test_router');
    expect(names).toContain('router_suspend');
    expect(names).toContain('router_reconnect');
    expect(names).toContain('get_fleet_revenue');
    expect(tools.filter((tool) => tool.verticals?.includes('ISP'))).toHaveLength(
      25,
    );
  });

  it('offers DUKA tools (and not ISP tools) to a retail org', () => {
    const names = registry.listFor(contextFor('DUKA')).map((tool) => tool.name);
    expect(names).toContain('record_sale');
    expect(names).not.toContain('issue_equipment');
    expect(names).not.toContain('create_booking');
    // ISP-only router/fleet tools must not leak into retail.
    expect(names).not.toContain('test_router');
    expect(names).not.toContain('get_fleet_revenue');
  });

  it('offers guest-house tools only to a guest-house org', () => {
    const guestHouse = registry
      .listFor(contextFor('GUEST_HOUSE'))
      .map((tool) => tool.name);
    expect(guestHouse).toContain('create_booking');
    expect(guestHouse).toContain('add_consumption');
    expect(guestHouse).not.toContain('issue_equipment');
    expect(guestHouse).not.toContain('record_sale');
  });

  it('offers school tools only to a school org', () => {
    const school = registry
      .listFor(contextFor('SCHOOL'))
      .map((tool) => tool.name);
    expect(school).toContain('create_student');
    expect(school).toContain('record_fee_payment');
    expect(school).not.toContain('create_booking');
    expect(school).not.toContain('issue_equipment');
  });

  it('offers wholesaler tools and the shared purchase/wastage tools to a wholesaler org', () => {
    const wholesale = registry
      .listFor(contextFor('WHOLESALER'))
      .map((tool) => tool.name);
    expect(wholesale).toContain('record_wholesale_sale');
    expect(wholesale).toContain('record_bulk_sale');
    expect(wholesale).toContain('record_credit_payment');
    expect(wholesale).toContain('create_tiered_price');
    // Purchase and wastage are shared stock movements widened to wholesalers.
    expect(wholesale).toContain('record_purchase');
    expect(wholesale).toContain('record_wastage');
    // But retail-only sale and other verticals must not leak in.
    expect(wholesale).not.toContain('record_sale');
    expect(wholesale).not.toContain('create_booking');
  });

  it('offers restaurant tools and the shared stock tools to a restaurant org', () => {
    const restaurant = registry
      .listFor(contextFor('RESTAURANT'))
      .map((tool) => tool.name);
    expect(restaurant).toContain('create_table_order');
    expect(restaurant).toContain('close_table_order');
    expect(restaurant).toContain('record_recipe_consumption');
    expect(restaurant).toContain('update_menu_price');
    // Stock movements are shared; composites are guarded inside record_sale.
    expect(restaurant).toContain('record_sale');
    expect(restaurant).toContain('record_purchase');
    expect(restaurant).toContain('record_wastage');
    expect(restaurant).not.toContain('record_bulk_sale');
    expect(restaurant).not.toContain('create_booking');
  });

  it('offers the shared inventory tools to every vertical', () => {
    for (const businessType of ['GUEST_HOUSE', 'ISP', 'SCHOOL']) {
      const names = registry
        .listFor(contextFor(businessType))
        .map((tool) => tool.name);
      // Regression guard for the production report: the assistant must be able
      // to read stock, create stock and save a note in every vertical.
      expect(names).toContain('list_inventory');
      expect(names).toContain('create_note');
      expect(names).toContain('create_inventory_item');
      expect(names).toContain('update_inventory_item');
      expect(names).toContain('add_inventory_packaging_option');
      expect(names).toContain('record_purchase');
      expect(names).toContain('record_wastage');
    }
  });

  it('offers reporting, advice and cross-cutting read tools to every vertical', () => {
    for (const businessType of [
      'DUKA',
      'MINI_MART',
      'GUEST_HOUSE',
      'ISP',
      'SCHOOL',
      'WHOLESALER',
      'RESTAURANT',
      'CHEMIST',
    ]) {
      const names = registry
        .listFor(contextFor(businessType))
        .map((tool) => tool.name);
      // The production report "the assistant cannot report sales" must never
      // regress: sales, catalogue advice and the other owner questions are
      // available in every vertical and are not gated by a vertical list.
      expect(names).toContain('get_sales_report');
      expect(names).toContain('analyse_catalogue');
      expect(names).toContain('get_credit_summary');
      expect(names).toContain('get_expense_report');
      expect(names).toContain('get_active_alerts');
      expect(names).toContain('get_purchase_report');
      expect(names).toContain('get_recent_transactions');
      expect(names).toContain('list_notes');
      expect(names).toContain('get_tax_summary');
      expect(names).toContain('get_financial_breakdown');
      expect(names).toContain('resolve_alert');
      expect(names).toContain('record_expense');
      expect(names).toContain('record_income');
      expect(names).toContain('adjust_stock');
      expect(names).toContain('archive_inventory_item');
      // Credit payments are no longer wholesaler-only: any business that
      // records credit can settle a debtor from the assistant.
      expect(names).toContain('record_credit_payment');
    }
  });

  it('offers chemist tools and the shared stock items to a chemist org', () => {
    const chemist = registry
      .listFor(contextFor('CHEMIST'))
      .map((tool) => tool.name);
    expect(chemist).toContain('list_expiring_batches');
    expect(chemist).toContain('receive_stock_batch');
    expect(chemist).toContain('record_expiry_writeoff');
    // Shared stock/item tools are widened to chemists.
    expect(chemist).toContain('record_sale');
    expect(chemist).toContain('create_inventory_item');
    expect(chemist).not.toContain('create_table_order');
    expect(chemist).not.toContain('issue_equipment');
  });
});
