import { EntityResolutionService } from './entity-resolution.service';
import type { PrismaService } from '../../../infrastructure/prisma.service';

describe('EntityResolutionService', () => {
  let service: EntityResolutionService;
  let mockPrisma: {
    db: {
      inventoryItem: {
        findMany: jest.Mock;
      };
    };
  };

  const mockInventory = [
    {
      id: 'item_sugar_1kg',
      name: 'Default',
      unit: 'kg',
      quantity: 50,
      sellingPrice: 150,
      product: { name: 'White Sugar 1kg' },
    },
    {
      id: 'item_maize_flour',
      name: 'Default',
      unit: 'packet',
      quantity: 20,
      sellingPrice: 180,
      product: { name: 'Maize Flour 2kg' },
    },
    {
      id: 'item_milk_500ml',
      name: 'Fresh',
      unit: 'packet',
      quantity: 30,
      sellingPrice: 65,
      product: { name: 'Brookside Milk 500ml' },
    },
    {
      id: 'item_paracetamol',
      name: 'Default',
      unit: 'tablet',
      quantity: 100,
      sellingPrice: 10,
      product: { name: 'Paracetamol 500mg' },
    },
  ];

  beforeEach(() => {
    mockPrisma = {
      db: {
        inventoryItem: {
          findMany: jest.fn().mockResolvedValue(mockInventory),
        },
      },
    };
    service = new EntityResolutionService(mockPrisma as unknown as PrismaService);
  });

  it('resolves exact match with high confidence', async () => {
    const res = await service.resolveInventoryItem('org_1', 'White Sugar 1kg');
    expect(res.bestMatch).not.toBeNull();
    expect(res.bestMatch?.id).toBe('item_sugar_1kg');
    expect(res.confidence).toBe('high');
  });

  it('resolves common shorthand e.g. "sugar" to "White Sugar 1kg"', async () => {
    const res = await service.resolveInventoryItem('org_1', 'sugar');
    expect(res.bestMatch).not.toBeNull();
    expect(res.bestMatch?.id).toBe('item_sugar_1kg');
  });

  it('resolves Swahili term "unga" to "Maize Flour 2kg"', async () => {
    const res = await service.resolveInventoryItem('org_1', 'unga');
    expect(res.bestMatch).not.toBeNull();
    expect(res.bestMatch?.id).toBe('item_maize_flour');
  });

  it('resolves Swahili term "sukari" to "White Sugar 1kg"', async () => {
    const res = await service.resolveInventoryItem('org_1', 'sukari');
    expect(res.bestMatch).not.toBeNull();
    expect(res.bestMatch?.id).toBe('item_sugar_1kg');
  });

  it('resolves Sheng/brand "panadol" to "Paracetamol 500mg"', async () => {
    const res = await service.resolveInventoryItem('org_1', 'panadol');
    expect(res.bestMatch).not.toBeNull();
    expect(res.bestMatch?.id).toBe('item_paracetamol');
  });

  it('handles minor typos gracefully e.g. "shuger" -> "White Sugar 1kg"', async () => {
    const res = await service.resolveInventoryItem('org_1', 'shuger');
    expect(res.bestMatch).not.toBeNull();
    expect(res.bestMatch?.id).toBe('item_sugar_1kg');
  });

  it('returns empty when no items exist', async () => {
    mockPrisma.db.inventoryItem.findMany.mockResolvedValueOnce([]);
    const res = await service.resolveInventoryItem('org_1', 'sugar');
    expect(res.bestMatch).toBeNull();
    expect(res.candidates).toEqual([]);
    expect(res.confidence).toBe('low');
  });

  describe('Reported user issue: Brown sugar vs White sugar vs Bread brown loaf', () => {
    const userReportInventory = [
      {
        id: 'item_brown_sugar',
        name: 'Default',
        unit: 'packets',
        quantity: 10,
        sellingPrice: 160,
        product: { name: 'Brown sugar 1kg' },
      },
      {
        id: 'item_white_sugar',
        name: 'Default',
        unit: 'packets',
        quantity: 25,
        sellingPrice: 150,
        product: { name: 'White sugar 1kg' },
      },
      {
        id: 'item_bread_brown',
        name: 'Default',
        unit: 'loaves',
        quantity: 9,
        sellingPrice: 65,
        product: { name: 'Bread brown loaf' },
      },
    ];

    beforeEach(() => {
      mockPrisma.db.inventoryItem.findMany.mockResolvedValue(userReportInventory);
    });

    it('resolves "brown sugar" directly to Brown sugar 1kg without false ambiguity', async () => {
      const res = await service.resolveInventoryItem('org_1', 'brown sugar');
      expect(res.bestMatch).not.toBeNull();
      expect(res.bestMatch?.id).toBe('item_brown_sugar');
      expect(res.bestMatch?.name).toBe('Brown sugar 1kg');
      expect(res.confidence).toBe('high');

      // Crucial: Bread brown loaf and White sugar must NOT pollute candidates!
      const candidateNames = res.candidates.map((c) => c.name);
      expect(candidateNames).not.toContain('Bread brown loaf');
      expect(candidateNames).not.toContain('White sugar 1kg');
    });

    it('resolves Swahili phrasing "brown sukari" directly to Brown sugar 1kg', async () => {
      const res = await service.resolveInventoryItem('org_1', 'brown sukari');
      expect(res.bestMatch).not.toBeNull();
      expect(res.bestMatch?.id).toBe('item_brown_sugar');
    });

    it('resolves generic "sugar" to ambiguity between brown and white sugar, EXCLUDING bread', async () => {
      const res = await service.resolveInventoryItem('org_1', 'sugar');
      expect(res.bestMatch).toBeNull(); // Genuine ambiguity
      expect(res.confidence).toBe('medium');

      const candidateIds = res.candidates.map((c) => c.id);
      expect(candidateIds).toContain('item_brown_sugar');
      expect(candidateIds).toContain('item_white_sugar');
      // Bread must NEVER be suggested as a match for sugar
      expect(candidateIds).not.toContain('item_bread_brown');
    });

    it('resolves "bread" directly to Bread brown loaf', async () => {
      const res = await service.resolveInventoryItem('org_1', 'bread');
      expect(res.bestMatch).not.toBeNull();
      expect(res.bestMatch?.id).toBe('item_bread_brown');
    });

    it('resolves "brown bread" directly to Bread brown loaf without matching brown sugar', async () => {
      const res = await service.resolveInventoryItem('org_1', 'brown bread');
      expect(res.bestMatch).not.toBeNull();
      expect(res.bestMatch?.id).toBe('item_bread_brown');
      const candidateIds = res.candidates.map((c) => c.id);
      expect(candidateIds).not.toContain('item_brown_sugar');
    });
  });

  describe('Cross-vertical resolution: Chemist / Pharmacy', () => {
    const chemistInventory = [
      {
        id: 'item_panadol_tabs',
        name: 'Default',
        unit: 'tablets',
        quantity: 200,
        sellingPrice: 10,
        product: { name: 'Panadol 500mg Tablets' },
      },
      {
        id: 'item_panadol_extra',
        name: 'Default',
        unit: 'tablets',
        quantity: 150,
        sellingPrice: 15,
        product: { name: 'Panadol Extra Tablets' },
      },
      {
        id: 'item_panadol_syrup',
        name: 'Default',
        unit: 'bottle',
        quantity: 30,
        sellingPrice: 250,
        product: { name: 'Panadol Syrup 100ml' },
      },
    ];

    beforeEach(() => {
      mockPrisma.db.inventoryItem.findMany.mockResolvedValue(chemistInventory);
    });

    it('resolves "panadol extra" to Panadol Extra Tablets without conflicting with regular tabs', async () => {
      const res = await service.resolveInventoryItem('org_1', 'panadol extra');
      expect(res.bestMatch).not.toBeNull();
      expect(res.bestMatch?.id).toBe('item_panadol_extra');
      expect(res.confidence).toBe('high');
    });

    it('resolves "panadol syrup" to Panadol Syrup without conflicting with tablets', async () => {
      const res = await service.resolveInventoryItem('org_1', 'panadol syrup');
      expect(res.bestMatch).not.toBeNull();
      expect(res.bestMatch?.id).toBe('item_panadol_syrup');
      expect(res.confidence).toBe('high');
    });
  });

  describe('Cross-vertical resolution: Restaurant / Food', () => {
    const restaurantInventory = [
      {
        id: 'item_ugali_beef',
        name: 'Default',
        unit: 'plate',
        quantity: 50,
        sellingPrice: 200,
        product: { name: 'Ugali Beef' },
      },
      {
        id: 'item_ugali_fish',
        name: 'Default',
        unit: 'plate',
        quantity: 40,
        sellingPrice: 250,
        product: { name: 'Ugali Fish' },
      },
      {
        id: 'item_rice_beef',
        name: 'Default',
        unit: 'plate',
        quantity: 30,
        sellingPrice: 200,
        product: { name: 'Rice Beef' },
      },
    ];

    beforeEach(() => {
      mockPrisma.db.inventoryItem.findMany.mockResolvedValue(restaurantInventory);
    });

    it('resolves "ugali beef" directly to Ugali Beef without false matches to fish or rice', async () => {
      const res = await service.resolveInventoryItem('org_1', 'ugali beef');
      expect(res.bestMatch).not.toBeNull();
      expect(res.bestMatch?.id).toBe('item_ugali_beef');
      const candidateIds = res.candidates.map((c) => c.id);
      expect(candidateIds).not.toContain('item_ugali_fish');
      expect(candidateIds).not.toContain('item_rice_beef');
    });

    it('marks generic "ugali" as ambiguous between ugali beef and ugali fish, excluding rice', async () => {
      const res = await service.resolveInventoryItem('org_1', 'ugali');
      expect(res.bestMatch).toBeNull();
      const candidateIds = res.candidates.map((c) => c.id);
      expect(candidateIds).toContain('item_ugali_beef');
      expect(candidateIds).toContain('item_ugali_fish');
      expect(candidateIds).not.toContain('item_rice_beef');
    });
  });

  describe('Cross-vertical resolution: School / Hardware', () => {
    const schoolInventory = [
      {
        id: 'item_chalk_white',
        name: 'Default',
        unit: 'box',
        quantity: 50,
        sellingPrice: 300,
        product: { name: 'School Chalk White Box' },
      },
      {
        id: 'item_chalk_coloured',
        name: 'Default',
        unit: 'box',
        quantity: 20,
        sellingPrice: 350,
        product: { name: 'School Chalk Coloured Box' },
      },
    ];

    beforeEach(() => {
      mockPrisma.db.inventoryItem.findMany.mockResolvedValue(schoolInventory);
    });

    it('resolves "white chalk" directly to School Chalk White Box', async () => {
      const res = await service.resolveInventoryItem('org_1', 'white chalk');
      expect(res.bestMatch).not.toBeNull();
      expect(res.bestMatch?.id).toBe('item_chalk_white');
    });
  });

  describe('Size & packaging unit disambiguation', () => {
    const milkInventory = [
      {
        id: 'milk_fresh_500',
        name: '500ml',
        unit: 'packets',
        quantity: 40,
        sellingPrice: 65,
        product: { name: 'Fresh milk' },
      },
      {
        id: 'milk_fresh_1l',
        name: '1L',
        unit: 'packets',
        quantity: 24,
        sellingPrice: 120,
        product: { name: 'Fresh milk' },
      },
      {
        id: 'milk_coconut',
        name: 'Default',
        unit: 'tins',
        quantity: 10,
        sellingPrice: 250,
        product: { name: 'Coconut milk' },
      },
    ];

    beforeEach(() => {
      mockPrisma.db.inventoryItem.findMany.mockResolvedValue(milkInventory);
    });

    it('disambiguates "Fresh milk 1L" from "Fresh milk 500ml"', async () => {
      const res = await service.resolveInventoryItem('org_1', 'Fresh milk 1L');
      expect(res.bestMatch).not.toBeNull();
      expect(res.bestMatch?.id).toBe('milk_fresh_1l');
    });

    it('uses packaging unit ("tins of milk") to resolve Coconut milk (tins)', async () => {
      const res = await service.resolveInventoryItem('org_1', '2 tins of milk');
      expect(res.bestMatch).not.toBeNull();
      expect(res.bestMatch?.id).toBe('milk_coconut');
    });
  });
});
