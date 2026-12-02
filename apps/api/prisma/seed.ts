import { PrismaClient } from '@prisma/client';
import * as argon2 from 'argon2';
import { DEFAULT_ROLES } from '@techcity/shared';

const prisma = new PrismaClient();

async function main() {
  for (const [name, permissions] of Object.entries(DEFAULT_ROLES)) {
    await prisma.role.upsert({ where: { name }, update: { permissions }, create: { name, permissions } });
  }

  const defaultPassword = 'TechCity.2026!';
  const defaultHash = await argon2.hash(defaultPassword, { type: argon2.argon2id });

  const demoUsers = [
    { email: 'admin@techcity.local', fullName: 'Sistem Yöneticisi', roleName: 'Yönetici' },
    { email: 'satinalma@techcity.local', fullName: 'Selin Satınalma', roleName: 'Satın Alma' },
    { email: 'katalog@techcity.local', fullName: 'Kemal Katalog', roleName: 'Katalog Sorumlusu' },
    { email: 'onkabul@techcity.local', fullName: 'Ömer Önkabul', roleName: 'Dış Kabul Görevlisi' },
    { email: 'malkabul@techcity.local', fullName: 'Murat Malkabul', roleName: 'Depo Yöneticisi' },
    { email: 'malkabul2@techcity.local', fullName: 'Mert İçkabul 2', roleName: 'Depo Elemanı' },
    { email: 'kalite@techcity.local', fullName: 'Kazım Kalite', roleName: 'KK Yöneticisi' },
    { email: 'servis@techcity.local', fullName: 'Tarık Servis', roleName: 'Teknik Servis' },
    { email: 'magaza@techcity.local', fullName: 'Merve Mağaza', roleName: 'Mağaza Personeli' },
  ];

  for (const du of demoUsers) {
    const user = await prisma.user.upsert({
      where: { email: du.email },
      update: { fullName: du.fullName, isActive: true, passwordHash: defaultHash },
      create: { email: du.email, fullName: du.fullName, passwordHash: defaultHash, isActive: true },
    });
    const r = await prisma.role.findUniqueOrThrow({ where: { name: du.roleName } });
    await prisma.userRole.upsert({
      where: { userId_roleId: { userId: user.id, roleId: r.id } },
      update: {},
      create: { userId: user.id, roleId: r.id },
    });
  }

  const wh = await prisma.warehouse.upsert({
    where: { name: 'Ana Depo' },
    update: { code: 'ANA', category: 'GENERAL' },
    create: { code: 'ANA', name: 'Ana Depo', category: 'GENERAL' },
  });
  const locs = [
    ['STAGING-01', 'STAGING'],
    ['IADE-01', 'RETURN_QUARANTINE'],
    ['SERVIS-01', 'SERVICE'],
    ['DIS-SERVIS', 'EXTERNAL_SERVICE'],
    ['HURDA-01', 'SCRAP'],
  ] as const;
  for (const [code, type] of locs) {
    await prisma.location.upsert({
      where: { warehouseId_code: { warehouseId: wh.id, code } },
      update: {},
      create: { warehouseId: wh.id, code, type },
    });
  }

  // Dış Kabul (Yolda) ve İç Kabul Depoları
  const transitWh = await prisma.warehouse.upsert({
    where: { name: 'Yolda (Transfer)' },
    update: { code: 'YOLDA', category: 'TRANSIT' },
    create: { code: 'YOLDA', name: 'Yolda (Transfer)', category: 'TRANSIT' },
  });
  await prisma.location.upsert({
    where: { warehouseId_code: { warehouseId: transitWh.id, code: 'YOLDA-01' } },
    update: {},
    create: { warehouseId: transitWh.id, code: 'YOLDA-01', type: 'IN_TRANSIT' },
  });
  const mkWh = await prisma.warehouse.upsert({
    where: { name: 'İç Kabul Deposu' },
    update: { code: 'MALKABUL', category: 'GENERAL' },
    create: { code: 'MALKABUL', name: 'İç Kabul Deposu', category: 'GENERAL' },
  });
  await prisma.location.upsert({
    where: { warehouseId_code: { warehouseId: mkWh.id, code: 'MK-RAF-01' } },
    update: {},
    create: { warehouseId: mkWh.id, code: 'MK-RAF-01', type: 'STAGING' },
  });

  // Sağlam, Outlet ve Kutu Hasarlı depoları ve raf kodları
  const specializedWarehouses = [
    {
      code: 'SAGLAM',
      name: 'Sağlam Ürün Deposu',
      category: 'SELLABLE',
      shelves: ['SGL-RAF-A01', 'SGL-RAF-A02', 'SGL-RAF-B01'],
    },
    {
      code: 'OUTLET',
      name: 'Outlet Ürün Deposu (V)',
      category: 'OUTLET',
      shelves: ['OUT-RAF-01', 'OUT-RAF-02'],
    },
    {
      code: 'HASARLI',
      name: 'Kutu Hasarlı Ürün Deposu (K)',
      category: 'DAMAGED_BOX',
      shelves: ['HSR-RAF-01', 'HSR-RAF-02'],
    },
    {
      code: 'SERVIS',
      name: 'Yetkili Servis Deposu',
      category: 'SERVICE',
      shelves: ['SRV-RAF-01', 'SRV-RAF-02'],
    },
  ];
  for (const sw of specializedWarehouses) {
    const w = await prisma.warehouse.upsert({
      where: { name: sw.name },
      update: { code: sw.code, category: sw.category },
      create: { code: sw.code, name: sw.name, category: sw.category },
    });
    for (const shelfCode of sw.shelves) {
      await prisma.location.upsert({
        where: { warehouseId_code: { warehouseId: w.id, code: shelfCode } },
        update: {},
        create: {
          warehouseId: w.id,
          code: shelfCode,
          type: sw.category === 'SERVICE' ? 'SERVICE' : 'SELLABLE_SHELF',
        },
      });
    }
  }

  // Yetkili Servisler (Authorized Service Centers)
  const defaultVendors = [
    {
      brand: 'Philips',
      name: 'Philips Yetkili Servisi - Kadıköy',
      contactName: 'Ahmet Yılmaz',
      phone: '0216 555 12 34',
      email: 'kadikoy@philipsservis.com',
      address: 'Fahrettin Kerim Gökay Cad. No:45 Kadıköy',
      city: 'İstanbul',
      notes: 'Philips kahve makineleri ve elektrikli ev aletleri yetkili servisi',
    },
    {
      brand: 'Dyson',
      name: 'Dyson Yetkili Servisi - Maslak',
      contactName: 'Mehmet Demir',
      phone: '0212 444 88 99',
      email: 'maslak@dysonservis.com',
      address: 'Ahi Evran Cad. No:12 Maslak',
      city: 'İstanbul',
      notes: 'Dyson süpürge ve hava temizleme cihazları yetkili servisi',
    },
    {
      brand: 'DeLonghi',
      name: 'DeLonghi Yetkili Servisi - Ümraniye',
      contactName: 'Canan Kaya',
      phone: '0216 333 44 55',
      email: 'umraniye@delonghiservis.com',
      address: 'Alemdağ Cad. No:88 Ümraniye',
      city: 'İstanbul',
      notes: 'DeLonghi espresso ve filtre kahve makineleri servisi',
    },
  ];

  for (const v of defaultVendors) {
    const existing = await prisma.authorizedVendor.findFirst({ where: { name: v.name } });
    if (!existing) {
      await prisma.authorizedVendor.create({ data: v });
    }
  }

  // ── Kullanıcı Belgesindeki 9 Adet Philips Ürünün Servis Rafına Yerleştirilmesi ──
  const philipsBrand = await prisma.brand.upsert({
    where: { name: 'Philips' },
    update: {},
    create: { name: 'Philips' },
  });

  const philipsCat = await prisma.category.upsert({
    where: { id: '00000000-0000-0000-0000-000000000099' },
    update: { name: 'Elektrikli Ev Aletleri' },
    create: {
      id: '00000000-0000-0000-0000-000000000099',
      name: 'Elektrikli Ev Aletleri',
    },
  });

  const serviceShelf = await prisma.location.findFirst({
    where: { code: 'SERVIS-01' },
  });

  const philipsVendor = await prisma.authorizedVendor.findFirst({
    where: { name: 'Philips Yetkili Servisi - Kadıköy' },
  });

  const sampleProducts = [
    {
      model: 'SCF870/22',
      name: 'Philips Avent 2-in-1 Sağlıklı Buharlı Pişirici',
      barcode: '8710103472636',
      erpSerial: '141636643621',
      orgSerial: null,
      issue: 'Urun bozuk .calismiyorr',
    },
    {
      model: 'PSG6042/20',
      name: 'Philips PerfectCare 6000 Buhar Kazanlı Ütü',
      barcode: '8720389020452',
      erpSerial: '864572599706',
      orgSerial: null,
      issue: 'Calisiyor amaa buhar vermiyor kazandan ses geliyor .bozuk .',
    },
    {
      model: 'HD9350/90',
      name: 'Philips Daily Collection Metal Su Isıtıcı',
      barcode: '8710103817253',
      erpSerial: '101031885721',
      orgSerial: null,
      issue: 'ÇALIŞMIYOR ÜRÜN BOZUK',
    },
    {
      model: 'Hr2695/01',
      name: 'Philips ProMix 5000 El Blender Seti',
      barcode: '8720389038129',
      erpSerial: '367975733071',
      orgSerial: null,
      issue: 'Urun bozuk bicagi donmuyor',
    },
    {
      model: 'GC9315/30',
      name: 'Philips PerfectCare Aqua Pro Buhar Kazanlı Ütü',
      barcode: '8710103786962',
      erpSerial: '850070597533',
      orgSerial: null,
      issue: 'Calisiyor isiniyor ama buhar vermiyor .',
    },
    {
      model: 'Hu1510/04',
      name: 'Philips 2000 Serisi NanoCloud Hava Nemlendirici',
      barcode: '8720389048890',
      erpSerial: '936696951585',
      orgSerial: null,
      issue: 'Ürün buhar vermiyor bozuk',
    },
    {
      model: 'HR2695/00',
      name: 'Philips ProMix El Blenderı Solo',
      barcode: '8720389038136',
      erpSerial: '701350734334',
      orgSerial: null,
      issue: 'çalışmıyor',
    },
    {
      model: 'HDA150/60',
      name: 'Philips Baristina Espresso Kahve Makinesi',
      barcode: '8720389030567',
      erpSerial: '492218174411',
      orgSerial: null,
      issue: 'ÇALIŞMIYOR',
    },
    {
      model: 'XU3110/02',
      name: 'Philips HomeRun 3000 Islak & Kuru Robot Süpürge',
      barcode: '8720389022937',
      erpSerial: '878566800331',
      orgSerial: '2424',
      issue: 'Urun supurmuyor uygulamaya baglanmiyor .Bozuk .',
    },
  ];

  const adminUser = await prisma.user.findFirst({ where: { email: 'admin@techcity.local' } });

  for (const sp of sampleProducts) {
    const existingUnit = await prisma.unit.findFirst({ where: { erpSerial: sp.erpSerial } });
    if (!existingUnit) {
      const sku = `SKU-${sp.model.replace(/[^A-Za-z0-9]/g, '-')}`;
      let product = await prisma.product.findFirst({ where: { model: sp.model } });
      if (!product) {
        product = await prisma.product.create({
          data: {
            name: sp.name,
            model: sp.model,
            brandId: philipsBrand.id,
            categoryId: philipsCat.id,
            status: 'ACTIVE',
          },
        });
      }

      let variant = await prisma.variant.findUnique({ where: { sku } });
      if (!variant) {
        variant = await prisma.variant.create({
          data: {
            productId: product.id,
            sku,
            name: sp.name,
            status: 'ACTIVE',
          },
        });
      }

      const existingBc = await prisma.productBarcode.findFirst({
        where: { variantId: variant.id, code: sp.barcode },
      });
      if (!existingBc) {
        await prisma.productBarcode.create({
          data: {
            variantId: variant.id,
            code: sp.barcode,
            isPrimary: true,
            verified: true,
          },
        });
      }

      const unit = await prisma.unit.create({
        data: {
          variantId: variant.id,
          erpSerial: sp.erpSerial,
          manufacturerSerial: sp.orgSerial,
          barcodeCode: sp.barcode,
          status: 'IN_SERVICE',
          locationId: serviceShelf?.id ?? null,
          qcGrade: 'D1',
          qcNotes: sp.issue,
          qcStartedById: adminUser?.id,
          qcCompletedById: adminUser?.id,
          qcStartedAt: new Date(),
          qcCompletedAt: new Date(),
        },
      });

      await prisma.serviceTicket.create({
        data: {
          unitId: unit.id,
          type: 'EXTERNAL',
          status: 'OPEN',
          issueDescription: sp.issue,
          vendorId: philipsVendor?.id ?? null,
          externalVendor: philipsVendor?.name ?? 'Philips Yetkili Servisi',
          createdById: adminUser?.id,
        },
      });
    }
  }

  // Varsayılan Fiziksel Mağaza (MAG-01) + Özel Deposu ve Rafları
  const storeWh = await prisma.warehouse.upsert({
    where: { name: 'TechCity Merkez Mağaza Deposu' },
    update: { code: 'MAG-01', category: 'PHYSICAL_STORE' },
    create: { code: 'MAG-01', name: 'TechCity Merkez Mağaza Deposu', category: 'PHYSICAL_STORE' },
  });
  await prisma.location.upsert({
    where: { warehouseId_code: { warehouseId: storeWh.id, code: 'MAG01-DEPO' } },
    update: { type: 'STORE_BACKROOM' },
    create: { warehouseId: storeWh.id, code: 'MAG01-DEPO', type: 'STORE_BACKROOM' },
  });
  await prisma.location.upsert({
    where: { warehouseId_code: { warehouseId: storeWh.id, code: 'MAG01-VITRIN' } },
    update: { type: 'STORE_SHELF' },
    create: { warehouseId: storeWh.id, code: 'MAG01-VITRIN', type: 'STORE_SHELF' },
  });
  await prisma.physicalStore.upsert({
    where: { code: 'MAG-01' },
    update: {
      name: 'TechCity Merkez Mağaza',
      warehouseId: storeWh.id,
      allowedGrades: ['C', 'D', 'D1', 'D2', 'D3', 'D4', 'D5'],
      isActive: true,
    },
    create: {
      code: 'MAG-01',
      name: 'TechCity Merkez Mağaza',
      address: 'TechCity Merkez Şube',
      warehouseId: storeWh.id,
      allowedGrades: ['C', 'D', 'D1', 'D2', 'D3', 'D4', 'D5'],
      isActive: true,
    },
  });

  console.log('Seed tamamlandı. Demo kullanıcılar ve Philips servis ürünleri hazır:', demoUsers.map((u) => u.email).join(', '));
}

main().finally(() => prisma.$disconnect());
