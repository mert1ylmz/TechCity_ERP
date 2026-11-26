# TechCity ERP — Direkt USB Etiket Yazıcı Köprüsü (`print-agent`)

Chrome/Google Print önizleme penceresi açılmadan, barkod okutulduğu anda USB ile bağlı **Zjiang POS-9210 (TSPL)** veya **Zebra ZD421 (ZPL)** yazıcılara doğrudan **50×30 mm** ham etiket basar.

Hiçbir ek `npm install` gerektirmez; sadece Node.js (v18+) yeterlidir.

## Windows Kurulumu (Önerilen Depo Bilgisayarı)
1. Yazıcıyı USB ile bilgisayara takın ve Windows sürücüsünü yükleyin (*Ayarlar → Bluetooth ve cihazlar → Yazıcılar ve tarayıcılar* altında örn. `ZDesigner ZD421-203dpi ZPL` veya `Zjiang POS-9210` görünmeli).
2. `tools\print-agent\start-windows.bat` dosyasına çift tıklayın *(otomatik açılış için bu dosyanın kısayolunu `Win+R → shell:startup` klasörüne bırakabilirsiniz)*.
3. ERP'de **Dış Kabul** veya **Etiket Yazdır** penceresinden **🖨️ Yazıcı Ayarı → Yazıcıları Tara** butonuna basıp yazıcınızı seçin, **Test Etiketi Bas** ile doğrulayıp **Direkt USB Baskı Açık** kutucuğunu işaretleyin.

## Linux Kurulumu (CUPS)
1. Yazıcının CUPS altında tanımlı olduğundan emin olun: `lpstat -p`
2. Köprüyü başlatın:
   ```bash
   chmod +x tools/print-agent/start-linux-mac.sh
   ./tools/print-agent/start-linux-mac.sh
   ```
   *(Varsayılan port: `9191`; değiştirmek için `PRINT_AGENT_PORT=9195` tanımlayabilirsiniz.)*

## Desteklenen Yazıcı Komutları
- **Zjiang POS-9210**: Ham **TSPL** (`SIZE 50 mm, 30 mm`, `CODEPAGE 857`)
- **Zebra ZD421**: Ham **ZPL** (`^CI28`, `^PW400`, `^LL240`)
