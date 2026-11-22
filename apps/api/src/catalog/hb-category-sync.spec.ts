import { Test, TestingModule } from '@nestjs/testing';
import { CatalogService } from './catalog.service';
import { HepsiburadaService, HbCategoryItem } from './hepsiburada.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';

describe('Hepsiburada Category Tree Sync & Assignment', () => {
  let catalogService: CatalogService;
  let hepsiburadaService: HepsiburadaService;

  const mockHbCategories: HbCategoryItem[] = [
    {
      categoryId: 101,
      name: 'Elektronik',
      paths: ['Elektronik'],
      leaf: false,
    },
    {
      categoryId: 102,
      name: 'Telefon & Telefon Aksesuarları',
      paths: ['Elektronik', 'Telefon & Telefon Aksesuarları'],
      leaf: false,
    },
    {
      categoryId: 103,
      name: 'Cep Telefonu Aksesuarları',
      paths: ['Elektronik', 'Telefon & Telefon Aksesuarları', 'Cep Telefonu Aksesuarları'],
      leaf: false,
    },
    {
      categoryId: 104,
      name: 'Taşınabilir Şarj Cihazları',
      paths: ['Elektronik', 'Telefon & Telefon Aksesuarları', 'Cep Telefonu Aksesuarları', 'Taşınabilir Şarj Cihazları'],
      leaf: true,
    },
    {
      categoryId: 105,
      name: 'Bluetooth Kulaklıklar',
      paths: ['Elektronik', 'Telefon & Telefon Aksesuarları', 'Cep Telefonu Aksesuarları', 'Bluetooth Kulaklıklar'],
      leaf: true,
    },
  ];

  const mockDbCategories: any[] = [];
  const mockDbProducts: any[] = [];

  const mockPrisma = {
    category: {
      findMany: jest.fn().mockImplementation(() => Promise.resolve([...mockDbCategories])),
      count: jest.fn().mockImplementation((args?: any) => {
        if (args?.where?.parentId === null) {
          return Promise.resolve(mockDbCategories.filter((c) => c.parentId === null).length);
        }
        return Promise.resolve(mockDbCategories.length);
      }),
      createMany: jest.fn().mockImplementation((args: { data: any[] }) => {
        for (const item of args.data) {
          mockDbCategories.push(item);
        }
        return Promise.resolve({ count: args.data.length });
      }),
    },
    product: {
      findMany: jest.fn().mockImplementation(() => Promise.resolve([...mockDbProducts])),
      update: jest.fn().mockImplementation((args: { where: { id: string }; data: any }) => {
        const prod = mockDbProducts.find((p) => p.id === args.where.id);
        if (prod) {
          prod.categoryId = args.data.categoryId;
        }
        return Promise.resolve(prod);
      }),
    },
  };

  const mockAudit = {
    log: jest.fn().mockResolvedValue(undefined),
  };

  beforeEach(async () => {
    mockDbCategories.length = 0;
    mockDbProducts.length = 0;
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        CatalogService,
        { provide: PrismaService, useValue: mockPrisma },
        { provide: AuditService, useValue: mockAudit },
        {
          provide: HepsiburadaService,
          useValue: {
            fetchCategoryTreeFromHepsiburada: jest.fn().mockResolvedValue(mockHbCategories),
          },
        },
      ],
    }).compile();

    catalogService = module.get<CatalogService>(CatalogService);
    hepsiburadaService = module.get<HepsiburadaService>(HepsiburadaService);
  });

  it('Hepsiburada kategori ağacını çekip veritabanına hiyerarşik eklemelidir', async () => {
    const ctx = { userId: 'admin-1', role: 'ADMIN', ipAddress: '127.0.0.1' };
    const result = await catalogService.syncHepsiburadaCategoryTree(ctx as any);

    expect(result.success).toBe(true);
    expect(result.totalFromHb).toBe(5);
    expect(result.newCreated).toBe(5);
    expect(mockPrisma.category.createMany).toHaveBeenCalled();
    expect(mockAudit.log).toHaveBeenCalledWith(
      ctx,
      'SYNC_HB_CATEGORIES',
      'Category',
      'ALL',
      undefined,
      expect.objectContaining({ totalFromHb: 5, newCreated: 5 }),
    );

    // Kök kategori parentId null olmalı
    const rootCat = mockDbCategories.find((c) => c.name === 'Elektronik');
    expect(rootCat).toBeDefined();
    expect(rootCat.parentId).toBeNull();

    // Alt kategori parentId rootCat.id olmalı
    const level1 = mockDbCategories.find((c) => c.name === 'Telefon & Telefon Aksesuarları');
    expect(level1).toBeDefined();
    expect(level1.parentId).toBe(rootCat.id);
  });

  it('Sistemdeki ürünlere HB kategori ağacından uygun kategoriyi otomatik atamalıdır', async () => {
    const ctx = { userId: 'admin-1', role: 'ADMIN', ipAddress: '127.0.0.1' };

    // Önce kategorileri eşitle
    await catalogService.syncHepsiburadaCategoryTree(ctx as any);

    const leafCatPowerbank = mockDbCategories.find((c) => c.name === 'Taşınabilir Şarj Cihazları');
    const leafCatEarphone = mockDbCategories.find((c) => c.name === 'Bluetooth Kulaklıklar');

    // Ürün ekle (biri taşınabilir şarj cihazı, biri bluetooth kulaklık)
    mockDbProducts.push(
      {
        id: 'prod-1',
        name: 'Robor Taşınabilir Şarj Cihazı 10000 mAh Powerbank',
        model: 'R710',
        categoryId: 'generic-root-id',
        category: { id: 'generic-root-id', name: 'Elektronik' },
        brand: { name: 'Robor' },
      },
      {
        id: 'prod-2',
        name: 'QCY T13 ANC Kablosuz Bluetooth Kulaklıklar',
        model: 'T13',
        categoryId: 'generic-root-id',
        category: { id: 'generic-root-id', name: 'Genel' },
        brand: { name: 'QCY' },
      },
    );

    const assignResult = await catalogService.assignHepsiburadaCategoriesToProducts(ctx as any, false);

    expect(assignResult.success).toBe(true);
    expect(assignResult.assignedCount).toBe(2);
    expect(mockDbProducts[0].categoryId).toBe(leafCatPowerbank.id);
    expect(mockDbProducts[1].categoryId).toBe(leafCatEarphone.id);
    expect(mockAudit.log).toHaveBeenCalledWith(
      ctx,
      'ASSIGN_HB_CATEGORIES',
      'Product',
      'ALL',
      undefined,
      expect.objectContaining({ assignedCount: 2 }),
    );
  });
});
