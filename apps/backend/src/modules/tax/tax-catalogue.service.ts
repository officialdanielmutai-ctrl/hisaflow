import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { AdminRole, Prisma, TaxCatalogStatus } from '@prisma/client';
import { PrismaService } from '../../infrastructure/prisma.service';
import { AdminAuditService } from '../admin/audit/admin-audit.service';
import { CreateTaxCategoryDto } from './dto/create-tax-category.dto';
import { UpdateTaxCategoryDto } from './dto/update-tax-category.dto';
import { CreateTaxRuleDto } from './dto/create-tax-rule.dto';
import { UpsertEtimsTaxTypeMapDto } from './dto/upsert-etims-tax-type-map.dto';
import {
  ItemClassificationSeedInput,
  loadItemClassifications,
  seedOscuDraftCatalogue,
} from './tax-catalogue.seed';

interface TaxCatalogueActor {
  id: string;
  name: string;
  role: AdminRole;
}

interface AuditContext {
  ipAddress?: string;
  userAgent?: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

@Injectable()
export class TaxCatalogueService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AdminAuditService,
  ) {}

  async list(now = new Date()) {
    const categories = await this.prisma.db.taxCategory.findMany({
      orderBy: [{ code: 'asc' }, { effectiveFrom: 'desc' }],
    });

    return categories.map((category) => ({
      ...category,
      reviewHealth: this.getReviewHealth(category, now),
    }));
  }

  async create(
    dto: CreateTaxCategoryDto,
    actor: TaxCatalogueActor,
    context: AuditContext,
  ) {
    this.validateEffectiveRange(dto.effectiveFrom, dto.effectiveTo);
    this.validateRate(dto.rate);

    return this.prisma.db.$transaction(async (tx) => {
      const category = await tx.taxCategory.create({
        data: {
          code: dto.code.trim(),
          name: dto.name.trim(),
          kind: dto.kind,
          rate: new Prisma.Decimal(dto.rate),
          legalReference: dto.legalReference.trim(),
          sourceUrl: dto.sourceUrl.trim(),
          effectiveFrom: new Date(dto.effectiveFrom),
          effectiveTo: dto.effectiveTo ? new Date(dto.effectiveTo) : null,
          notes: dto.notes?.trim() || null,
          status: TaxCatalogStatus.DRAFT,
          createdById: actor.id,
          createdByName: actor.name,
        },
      });

      await this.audit.write(
        {
          adminId: actor.id,
          actionType: 'tax.catalogue.create_draft',
          targetType: 'tax_category',
          targetId: category.id,
          targetLabel: `${category.code}: ${category.name}`,
          reason: 'Draft tax category created',
          metadata: { status: category.status },
          ...context,
        },
        tx,
      );
      return category;
    });
  }

  async updateDraft(
    id: string,
    dto: UpdateTaxCategoryDto,
    actor: TaxCatalogueActor,
    context: AuditContext,
  ) {
    if (dto.rate !== undefined) this.validateRate(dto.rate);
    const existing = await this.prisma.db.taxCategory.findUnique({
      where: { id },
    });
    if (!existing) throw new NotFoundException('Tax category not found');
    if (existing.status !== TaxCatalogStatus.DRAFT) {
      throw new ConflictException(
        'Verified or retired catalogue entries are immutable; create a new draft instead',
      );
    }

    const effectiveFrom = dto.effectiveFrom ?? existing.effectiveFrom.toISOString();
    const effectiveTo =
      dto.effectiveTo === undefined
        ? existing.effectiveTo?.toISOString()
        : dto.effectiveTo ?? undefined;
    this.validateEffectiveRange(effectiveFrom, effectiveTo);

    return this.prisma.db.$transaction(async (tx) => {
      const changed = await tx.taxCategory.updateMany({
        where: { id, status: TaxCatalogStatus.DRAFT },
        data: {
          ...(dto.code !== undefined && { code: dto.code.trim() }),
          ...(dto.name !== undefined && { name: dto.name.trim() }),
          ...(dto.kind !== undefined && { kind: dto.kind }),
          ...(dto.rate !== undefined && { rate: new Prisma.Decimal(dto.rate) }),
          ...(dto.legalReference !== undefined && {
            legalReference: dto.legalReference.trim(),
          }),
          ...(dto.sourceUrl !== undefined && { sourceUrl: dto.sourceUrl.trim() }),
          ...(dto.effectiveFrom !== undefined && {
            effectiveFrom: new Date(dto.effectiveFrom),
          }),
          ...(dto.effectiveTo !== undefined && {
            effectiveTo: dto.effectiveTo ? new Date(dto.effectiveTo) : null,
          }),
          ...(dto.notes !== undefined && { notes: dto.notes?.trim() || null }),
        },
      });
      if (changed.count !== 1) {
        throw new ConflictException('Tax category is no longer an editable draft');
      }

      const category = await tx.taxCategory.findUniqueOrThrow({ where: { id } });
      await this.audit.write(
        {
          adminId: actor.id,
          actionType: 'tax.catalogue.update_draft',
          targetType: 'tax_category',
          targetId: id,
          targetLabel: `${category.code}: ${category.name}`,
          reason: 'Draft tax category updated',
          metadata: { changedFields: Object.keys(dto) },
          ...context,
        },
        tx,
      );
      return category;
    });
  }

  async verify(
    id: string,
    reason: string,
    actor: TaxCatalogueActor,
    context: AuditContext,
  ) {
    return this.prisma.db.$transaction(async (tx) => {
      const category = await tx.taxCategory.findUnique({ where: { id } });
      if (!category) throw new NotFoundException('Tax category not found');
      if (category.status !== TaxCatalogStatus.DRAFT) {
        throw new ConflictException('Only draft tax categories can be verified');
      }
      if (category.createdById === actor.id) {
        throw new BadRequestException(
          'The draft creator cannot verify their own tax category',
        );
      }
      if (!category.legalReference.trim() || !category.sourceUrl.trim()) {
        throw new BadRequestException(
          'A legal reference and source URL are required before verification',
        );
      }

      const changed = await tx.taxCategory.updateMany({
        where: { id, status: TaxCatalogStatus.DRAFT },
        data: {
          status: TaxCatalogStatus.VERIFIED,
          verifiedById: actor.id,
          verifiedByName: actor.name,
          verifiedAt: new Date(),
        },
      });
      if (changed.count !== 1) {
        throw new ConflictException('Tax category is no longer a draft');
      }

      const verified = await tx.taxCategory.findUniqueOrThrow({ where: { id } });
      await this.audit.write(
        {
          adminId: actor.id,
          actionType: 'tax.catalogue.verify',
          targetType: 'tax_category',
          targetId: id,
          targetLabel: `${verified.code}: ${verified.name}`,
          reason,
          metadata: {
            rate: verified.rate.toString(),
            legalReference: verified.legalReference,
            sourceUrl: verified.sourceUrl,
          },
          ...context,
        },
        tx,
      );
      return verified;
    });
  }

  async retire(
    id: string,
    reason: string,
    actor: TaxCatalogueActor,
    context: AuditContext,
  ) {
    return this.prisma.db.$transaction(async (tx) => {
      const changed = await tx.taxCategory.updateMany({
        where: { id, status: TaxCatalogStatus.VERIFIED },
        data: {
          status: TaxCatalogStatus.RETIRED,
          retiredById: actor.id,
          retiredAt: new Date(),
        },
      });
      if (changed.count !== 1) {
        const category = await tx.taxCategory.findUnique({ where: { id } });
        if (!category) throw new NotFoundException('Tax category not found');
        throw new ConflictException('Only verified tax categories can be retired');
      }

      const category = await tx.taxCategory.findUniqueOrThrow({ where: { id } });
      await this.audit.write(
        {
          adminId: actor.id,
          actionType: 'tax.catalogue.retire',
          targetType: 'tax_category',
          targetId: id,
          targetLabel: `${category.code}: ${category.name}`,
          reason,
          metadata: { status: category.status },
          ...context,
        },
        tx,
      );
      return category;
    });
  }

  private validateEffectiveRange(from: string, to?: string | null): void {
    const fromDate = new Date(from);
    const toDate = to ? new Date(to) : null;
    if (Number.isNaN(fromDate.getTime()) || (toDate && Number.isNaN(toDate.getTime()))) {
      throw new BadRequestException('Effective dates must be valid dates');
    }
    if (toDate && toDate <= fromDate) {
      throw new BadRequestException('Effective-to must be later than effective-from');
    }
  }

  private validateRate(rate: string): void {
    if (!/^(0(\.\d{1,4})?|1(\.0{1,4})?)$/.test(rate)) {
      throw new BadRequestException(
        'Tax rates must be stored as a fraction between 0 and 1 (for example, 16% as 0.16)',
      );
    }
  }

  private getReviewHealth(
    category: {
      status: TaxCatalogStatus;
      verifiedAt: Date | null;
      effectiveFrom: Date;
      effectiveTo: Date | null;
    },
    now: Date,
  ): 'DRAFT' | 'RETIRED' | 'NOT_VERIFIED' | 'FUTURE' | 'EXPIRED' | 'CURRENT' | 'AMBER' | 'RED' {
    if (category.status === TaxCatalogStatus.DRAFT) return 'DRAFT';
    if (category.status === TaxCatalogStatus.RETIRED) return 'RETIRED';
    if (!category.verifiedAt) return 'NOT_VERIFIED';
    if (category.effectiveTo && now > category.effectiveTo) return 'EXPIRED';
    if (now < category.effectiveFrom) return 'FUTURE';

    const ageDays = (now.getTime() - category.verifiedAt.getTime()) / DAY_MS;
    if (ageDays >= 180) return 'RED';
    if (ageDays >= 90) return 'AMBER';
    return 'CURRENT';
  }

  /** Org-facing verified, currently effective tax categories for dropdowns/selectors. */
  async listVerifiedCategoriesForOrg(asOf = new Date()) {
    return this.prisma.db.taxCategory.findMany({
      where: {
        status: TaxCatalogStatus.VERIFIED,
        effectiveFrom: { lte: asOf },
        OR: [{ effectiveTo: null }, { effectiveTo: { gt: asOf } }],
      },
      orderBy: [{ kind: 'asc' }, { code: 'asc' }],
      include: {
        etimsMappings: {
          select: { etimsCode: true, description: true, sourceReference: true },
        },
      },
    });
  }

  async listRules() {
    return this.prisma.db.taxRule.findMany({
      orderBy: [{ precedence: 'asc' }, { effectiveFrom: 'desc' }],
      include: {
        taxCategory: {
          select: { id: true, code: true, name: true, kind: true, rate: true, status: true },
        },
      },
    });
  }

  async createRule(
    dto: CreateTaxRuleDto,
    actor: TaxCatalogueActor,
    context: AuditContext,
  ) {
    this.validateEffectiveRange(dto.effectiveFrom, dto.effectiveTo);
    const category = await this.prisma.db.taxCategory.findUnique({
      where: { id: dto.taxCategoryId },
      select: { id: true, code: true },
    });
    if (!category) throw new NotFoundException('Target tax category not found');

    return this.prisma.db.$transaction(async (tx) => {
      const rule = await tx.taxRule.create({
        data: {
          taxCategoryId: dto.taxCategoryId,
          scopeVertical: dto.scopeVertical?.trim() || null,
          scopeCategory: dto.scopeCategory?.trim() || null,
          keyword: dto.keyword?.trim() || null,
          precedence: dto.precedence ?? 100,
          effectiveFrom: new Date(dto.effectiveFrom),
          effectiveTo: dto.effectiveTo ? new Date(dto.effectiveTo) : null,
          legalReference: dto.legalReference?.trim() || null,
          sourceUrl: dto.sourceUrl?.trim() || null,
          notes: dto.notes?.trim() || null,
          status: TaxCatalogStatus.DRAFT,
          createdById: actor.id,
          createdByName: actor.name,
        },
      });

      await this.audit.write(
        {
          adminId: actor.id,
          actionType: 'tax.rule.create_draft',
          targetType: 'tax_rule',
          targetId: rule.id,
          targetLabel: `${category.code} (${rule.scopeVertical ?? 'ALL'})`,
          reason: 'Draft tax rule created',
          metadata: { status: rule.status, precedence: rule.precedence },
          ...context,
        },
        tx,
      );
      return rule;
    });
  }

  async verifyRule(
    id: string,
    reason: string,
    actor: TaxCatalogueActor,
    context: AuditContext,
  ) {
    return this.prisma.db.$transaction(async (tx) => {
      const rule = await tx.taxRule.findUnique({ where: { id } });
      if (!rule) throw new NotFoundException('Tax rule not found');
      if (rule.status !== TaxCatalogStatus.DRAFT) {
        throw new ConflictException('Only draft tax rules can be verified');
      }
      if (rule.createdById && rule.createdById === actor.id) {
        throw new BadRequestException(
          'The draft creator cannot verify their own tax rule',
        );
      }

      const verified = await tx.taxRule.update({
        where: { id },
        data: {
          status: TaxCatalogStatus.VERIFIED,
          verifiedById: actor.id,
          verifiedByName: actor.name,
          verifiedAt: new Date(),
        },
      });

      await this.audit.write(
        {
          adminId: actor.id,
          actionType: 'tax.rule.verify',
          targetType: 'tax_rule',
          targetId: id,
          targetLabel: `Rule ${id}`,
          reason,
          ...context,
        },
        tx,
      );
      return verified;
    });
  }

  async retireRule(
    id: string,
    reason: string,
    actor: TaxCatalogueActor,
    context: AuditContext,
  ) {
    return this.prisma.db.$transaction(async (tx) => {
      const rule = await tx.taxRule.findUnique({ where: { id } });
      if (!rule) throw new NotFoundException('Tax rule not found');
      if (rule.status !== TaxCatalogStatus.VERIFIED) {
        throw new ConflictException('Only verified tax rules can be retired');
      }

      const retired = await tx.taxRule.update({
        where: { id },
        data: { status: TaxCatalogStatus.RETIRED },
      });

      await this.audit.write(
        {
          adminId: actor.id,
          actionType: 'tax.rule.retire',
          targetType: 'tax_rule',
          targetId: id,
          targetLabel: `Rule ${id}`,
          reason,
          ...context,
        },
        tx,
      );
      return retired;
    });
  }

  async listEtimsMappings() {
    return this.prisma.db.etimsTaxTypeMap.findMany({
      orderBy: { etimsCode: 'asc' },
      include: {
        taxCategory: {
          select: { id: true, code: true, name: true, kind: true, rate: true, status: true },
        },
      },
    });
  }

  async upsertEtimsMapping(
    dto: UpsertEtimsTaxTypeMapDto,
    actor: TaxCatalogueActor,
    context: AuditContext,
  ) {
    const category = await this.prisma.db.taxCategory.findUnique({
      where: { id: dto.taxCategoryId },
      select: { id: true, code: true },
    });
    if (!category) throw new NotFoundException('Tax category not found');

    return this.prisma.db.$transaction(async (tx) => {
      const mapping = await tx.etimsTaxTypeMap.upsert({
        where: {
          taxCategoryId_etimsCode: {
            taxCategoryId: dto.taxCategoryId,
            etimsCode: dto.etimsCode,
          },
        },
        update: {
          description: dto.description.trim(),
          sourceReference: dto.sourceReference.trim(),
          sourceUrl: dto.sourceUrl.trim(),
        },
        create: {
          taxCategoryId: dto.taxCategoryId,
          etimsCode: dto.etimsCode,
          description: dto.description.trim(),
          sourceReference: dto.sourceReference.trim(),
          sourceUrl: dto.sourceUrl.trim(),
        },
      });

      await this.audit.write(
        {
          adminId: actor.id,
          actionType: 'tax.etims_map.upsert',
          targetType: 'etims_tax_type_map',
          targetId: mapping.id,
          targetLabel: `${category.code} -> ${dto.etimsCode}`,
          reason: dto.sourceReference,
          ...context,
        },
        tx,
      );
      return mapping;
    });
  }

  async seedOscuDrafts(actor: TaxCatalogueActor, context: AuditContext) {
    const result = await seedOscuDraftCatalogue(this.prisma.db);
    await this.audit.write({
      adminId: actor.id,
      actionType: 'tax.catalogue.seed_oscu_drafts',
      targetType: 'tax_catalogue',
      targetLabel: 'OSCU Section 4.1 Draft Seed',
      reason: 'Seeded draft tax categories and OSCU eTIMS tax-type mappings',
      metadata: result,
      ...context,
    });
    return result;
  }

  async importClassifications(
    items: ItemClassificationSeedInput[],
    actor: TaxCatalogueActor,
    context: AuditContext,
  ) {
    const result = await loadItemClassifications(this.prisma.db, items);
    await this.audit.write({
      adminId: actor.id,
      actionType: 'tax.classifications.import',
      targetType: 'item_classification',
      targetLabel: `${result.imported} item classifications`,
      reason: 'Imported KRA item classification entries',
      metadata: result,
      ...context,
    });
    return result;
  }

  async searchClassifications(query?: string, limit = 25) {
    const q = query?.trim();
    const take = Math.min(Math.max(limit, 1), 100);
    return this.prisma.db.itemClassification.findMany({
      where: q
        ? {
            OR: [
              { name: { contains: q, mode: 'insensitive' } },
              { code: { contains: q, mode: 'insensitive' } },
              { description: { contains: q, mode: 'insensitive' } },
            ],
          }
        : undefined,
      orderBy: { name: 'asc' },
      take,
    });
  }

  async getHealthView(now = new Date()) {
    const items = await this.list(now);
    const summary = {
      total: items.length,
      draft: 0,
      retired: 0,
      notVerified: 0,
      current: 0,
      amber90d: 0,
      red180d: 0,
      expired: 0,
      future: 0,
    };

    for (const item of items) {
      switch (item.reviewHealth) {
        case 'DRAFT':
          summary.draft += 1;
          break;
        case 'RETIRED':
          summary.retired += 1;
          break;
        case 'NOT_VERIFIED':
          summary.notVerified += 1;
          break;
        case 'CURRENT':
          summary.current += 1;
          break;
        case 'AMBER':
          summary.amber90d += 1;
          break;
        case 'RED':
          summary.red180d += 1;
          break;
        case 'EXPIRED':
          summary.expired += 1;
          break;
        case 'FUTURE':
          summary.future += 1;
          break;
      }
    }

    const year = now.getUTCFullYear();
    const upcomingReminders = [
      new Date(Date.UTC(year, 5, 15)), // June 15 (mid-June pre-Finance Act)
      new Date(Date.UTC(year, 6, 1)),  // July 1 (Kenya Finance Act effective date)
      new Date(Date.UTC(year, 9, 1)),  // Q4 review
      new Date(Date.UTC(year + 1, 0, 1)), // Q1 review
    ]
      .filter((d) => d >= now)
      .slice(0, 3)
      .map((d) => d.toISOString());

    return {
      summary,
      upcomingReminders,
      items: items.filter((i) => i.reviewHealth !== 'RETIRED'),
      generatedAt: now,
    };
  }
}
