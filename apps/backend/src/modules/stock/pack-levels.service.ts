import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../../infrastructure/prisma.service';
import { CreatePackLevelDto } from './dto/pack-level.dto';
import {
  computePackLevelBaseQuantities,
  PackLevelNode,
  PackLevelValidationError,
} from './pack-levels';

@Injectable()
export class PackLevelsService {
  constructor(private readonly prisma: PrismaService) {}

  private async loadVariant(organizationId: string, variantId: string) {
    const variant = await this.prisma.db.inventoryItem.findFirst({
      where: { id: variantId, organizationId },
      select: {
        id: true,
        name: true,
        unit: true,
        packaging: true,
      },
    });
    if (!variant) throw new NotFoundException('Inventory variant not found');
    return variant;
  }

  private toNode(level: {
    id: string;
    name: string;
    quantityPerUnit: number;
    parentLevelId: string | null;
    unitsPerParent: number | null;
    canSell: boolean;
    canBuy: boolean;
    canCount: boolean;
  }): PackLevelNode {
    return {
      id: level.id,
      name: level.name,
      quantityPerUnit: level.quantityPerUnit,
      parentLevelId: level.parentLevelId,
      unitsPerParent: level.unitsPerParent,
      canSell: level.canSell,
      canBuy: level.canBuy,
      canCount: level.canCount,
    };
  }

  async list(organizationId: string, variantId: string) {
    const variant = await this.loadVariant(organizationId, variantId);
    let quantities = new Map<string, number>();
    try {
      quantities = computePackLevelBaseQuantities(
        variant.packaging.map((level) => this.toNode(level)),
      );
    } catch {
      quantities = new Map();
    }
    return {
      variantId: variant.id,
      baseUnit: variant.unit,
      levels: variant.packaging.map((level) => ({
        ...level,
        baseQuantity: quantities.get(level.id) ?? Number(level.quantityPerUnit),
      })),
    };
  }

  /** Scan a per-level barcode: returns the pack level and its variant/base quantity. */
  async findByBarcode(organizationId: string, barcode: string) {
    const level = await this.prisma.db.packagingUnit.findFirst({
      where: { barcode, variant: { organizationId } },
      select: { id: true, variantId: true },
    });
    if (!level) throw new NotFoundException('Pack level barcode not found');
    const listing = await this.list(organizationId, level.variantId);
    const found = listing.levels.find((entry) => entry.id === level.id);
    return {
      variantId: level.variantId,
      baseUnit: listing.baseUnit,
      ...found,
    };
  }

  async create(organizationId: string, dto: CreatePackLevelDto) {
    const variant = await this.loadVariant(organizationId, dto.variantId);
    const name = dto.name.trim();
    if (!name) throw new BadRequestException('Pack level name is required');

    if (
      variant.packaging.some(
        (level) => level.name.trim().toLowerCase() === name.toLowerCase(),
      )
    ) {
      throw new BadRequestException(
        'A pack level with this name already exists for this variant.',
      );
    }

    const existingNodes = variant.packaging.map((level) => this.toNode(level));

    if (dto.parentLevelId) {
      const parent = variant.packaging.find(
        (level) => level.id === dto.parentLevelId,
      );
      if (!parent) {
        throw new BadRequestException(
          'Parent pack level not found for this variant.',
        );
      }
      if (!dto.unitsPerParent) {
        throw new BadRequestException(
          'unitsPerParent is required when parentLevelId is set.',
        );
      }
    } else {
      if (existingNodes.some((node) => !node.parentLevelId)) {
        throw new BadRequestException(
          'A base pack level already exists for this variant; nest the new level with parentLevelId.',
        );
      }
      if (!dto.quantityPerUnit) {
        throw new BadRequestException(
          'quantityPerUnit is required for a base pack level.',
        );
      }
    }

    const newNode: PackLevelNode = {
      id: 'new-level',
      name,
      quantityPerUnit: dto.quantityPerUnit ?? 0,
      parentLevelId: dto.parentLevelId ?? null,
      unitsPerParent: dto.parentLevelId ? dto.unitsPerParent ?? null : null,
    };

    let baseQuantity: number;
    try {
      baseQuantity =
        computePackLevelBaseQuantities([...existingNodes, newNode]).get(
          newNode.id,
        ) ?? 0;
    } catch (error) {
      if (error instanceof PackLevelValidationError) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }

    const created = await this.prisma.db.packagingUnit.create({
      data: {
        variantId: variant.id,
        name,
        parentLevelId: dto.parentLevelId ?? null,
        unitsPerParent: dto.parentLevelId ? dto.unitsPerParent ?? null : null,
        quantityPerUnit: baseQuantity,
        barcode: dto.barcode,
        costPrice: dto.costPrice,
        sellingPrice: dto.sellingPrice,
        canSell: dto.canSell ?? true,
        canBuy: dto.canBuy ?? true,
        canCount: dto.canCount ?? true,
      },
    });

    return { ...created, baseQuantity };
  }

  /** Resolves a pack level for a variant into its absolute base quantity. */
  async resolveBaseQuantity(
    organizationId: string,
    variantId: string,
    packLevelId: string,
  ) {
    const variant = await this.loadVariant(organizationId, variantId);
    const nodes = variant.packaging.map((level) => this.toNode(level));
    let quantities: Map<string, number>;
    try {
      quantities = computePackLevelBaseQuantities(nodes);
    } catch (error) {
      if (error instanceof PackLevelValidationError) {
        throw new BadRequestException(error.message);
      }
      throw error;
    }
    const level = variant.packaging.find((entry) => entry.id === packLevelId);
    if (!level) throw new BadRequestException('Pack level not found for this variant.');
    return {
      level,
      baseQuantity: quantities.get(level.id) ?? Number(level.quantityPerUnit),
    };
  }
}
