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
}
