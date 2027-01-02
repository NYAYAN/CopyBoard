// Önizlemenin sahte verisi: panodaki kayıtlar, ayarlar, videolar, sürüm notları. Kimsenin
// gerçek panosu değil; README görüntülerini üreten betikteki örneklerle aynı aile.
(function (root) {
    'use strict';
    const ago = (min) => new Date(Date.now() - min * 60000).toISOString();

    const history = [
        ['https://github.com/NYAYAN/CopyBoard/releases', 2],
        ['#8957e5', 6],
        ['npm run dist', 14],
        ['SELECT id, ad, soyad FROM musteriler WHERE aktif = 1\nORDER BY kayit_tarihi DESC;', 31],
        ['Toplantı notu: sürüm planı salı 14:00, test takvimi çarşamba paylaşılacak.', 58],
        ['~/Work/Repos/CopyBoard/src/renderer', 96],
        ['destek@ornek.com.tr', 140],
        ['fatura-2026-08.pdf', 190],
        ['Kargo takip: 4059 8817 2233', 1500],
        ['const t = (s) => window.CopyBoardI18n.t(s);', 1620],
        ['Sunum için kapak görselini yeniden ölçeklendir (1920x1080).', 2900],
        ['https://tr.wikipedia.org/wiki/Optik_karakter_tanıma', 4400],
        ['rgb(14, 165, 233)', 4700],
        ['Merhaba, ekteki dosyayı inceleyip pazartesiye kadar dönüş yapabilir misin?', 12000],
        ['C:\\Kullanicilar\\Ornek\\Belgeler\\sozlesme.docx', 13000]
    ].map(([content, min], i) => ({ id: 'h' + (i + 1), content, timestamp: ago(min) }));

    const favorites = [
        { id: 'f1', content: 'Merhaba,\n\nTalebiniz tarafımıza ulaştı. En kısa sürede dönüş yapacağız.\n\nİyi çalışmalar.', note: 'Müşteri mail taslağı', timestamp: ago(30) },
        { id: 'f2', content: 'TR12 0006 4000 0011 2345 6789 01', note: 'Şirket IBAN', timestamp: ago(1440) },
        { id: 'f3', content: 'destek@ornek.com.tr', note: 'Destek adresi', timestamp: ago(2880) },
        { id: 'f4', content: '#8957e5', note: 'Marka moru', timestamp: ago(4320) },
        { id: 'f5', content: 'ssh kullanici@sunucu.ornek.com.tr -p 2222', timestamp: ago(5760) }
    ];

    const settings = {
        appVersion: '3.3.1', maxItems: 50, quickPasteCount: 20,
        globalShortcut: 'Alt+V', globalShortcutImage: 'Alt+9', globalShortcutVideo: 'Alt+8',
        globalShortcutOcr: 'Alt+2', globalShortcutColor: 'Alt+3', globalShortcutScroll: 'Alt+4',
        globalShortcutPaste: 'CommandOrControl+Shift+V',
        // Öbür işin getirdiği iki satır ("Tüm ekran", "Print Screen tuşu"); sayfada yoksa boşa düşüyor.
        globalShortcutFull: 'Alt+0', printScreenKey: 'off',
        shortcutsEnabled: { list: true, draw: true, video: true, ocr: true, color: true, scroll: false, paste: true },
        autoStart: true, showTaskbarIcon: true, videoQuality: 'high', audioMicDevice: '', clipboardPaused: false,
        showWidget: true, widgetTransparent: false, widgetColor: '#8957e5', widgetOpacity: 100, widgetScale: 100
    };

    const microphones = [
        { id: 'm1', name: 'Mikrofon Dizisi (Realtek)', is_default: true },
        { id: 'm2', name: 'Kulaklık (WH-1000XM4)', is_default: false }
    ];

    // Görüntüleyicinin ve galerinin örnek ekran görüntüleri: ressamın zeminleri.
    const shots = [
        { id: 's1', kind: 'light', w: 1280, h: 800, min: 8, size: 214000 },
        { id: 's2', kind: 'photo', w: 1440, h: 810, min: 46, size: 1840000 },
        { id: 's3', kind: 'dark', w: 1200, h: 720, min: 150, size: 98000 },
        { id: 's4', kind: 'board', w: 1000, h: 900, min: 1700, size: 163000 },
        { id: 's5', kind: 'photo', w: 640, h: 640, min: 1900, size: 540000 },
        { id: 's6', kind: 'dark', w: 900, h: 420, min: 3200, size: 61000 },
        { id: 's7', kind: 'light', w: 760, h: 900, min: 5200, size: 187000 }
    ].map((s) => ({ ...s, timestamp: ago(s.min) }));

    const videos = [
        { id: 'v1', kind: 'light', duration: 42.4, bytes: 18400000, w: 1280, h: 720, min: 20 },
        { id: 'v2', kind: 'dark', duration: 8.1, bytes: 3200000, w: 900, h: 620, min: 1600 },
        { id: 'v3', kind: 'photo', duration: 3725, bytes: 1240000000, w: 1920, h: 1080, min: 9000 },
        { id: 'v4', kind: '', duration: 0, bytes: 51000, w: 0, h: 0, min: 12000 }
    ].map((v) => ({ ...v, timestamp: ago(v.min), name: 'Kayıt.mp4', file: 'C:\\Kullanicilar\\Ornek\\Videolar\\CopyBoard\\Kayıt.mp4' }));

    const changelog = [
        {
            version: '3.4.0', notes: '### Yenilikler\n- **Tek tuşla bütün ekran.** Seçim ekranında Enter\'a bas, bütün ekran seçilsin.\n- **Print Screen tuşu.** İstersen bu tuş CopyBoard\'u açar.\n\n### İyileştirmeler\n- **Yakalama ekranları.** Çerçeve, ölçü etiketi ve büyüteç her zeminde okunuyor.\n\n### Düzeltmeler\n- Küçük bir alan seçildiğinde ölçü etiketi ekranın dışında kalmıyor.'
        },
        {
            version: '3.3.1', notes: '### Düzeltmeler\n- **Beyaz ekran.** Ekran kartı sürücüsü yenilendiğinde seçim ekranı artık beyaz kalmıyor.\n- **Kaydırmalı yakalama.** Sayfanın başı kaybolmuyor, resme yanlış şerit girmiyor.\n- Video seçim çerçevesi inceltildi.'
        },
        { version: '3.3.0', notes: '### Yenilikler\n- **Görev çubuğu simgesi.** Windows\'ta açılıp kapatılabiliyor.\n\n### Güvenlik\n- Güncelleme dosyaları imzası doğrulanmadan kurulmuyor.' },
        { version: '3.2.0', notes: '### Yenilikler\n- **Videolar bölümü.** Kayıtlar tek yerde.\n- **Mikrofon seçimi.**' }
    ];

    root.KitData = { history, favorites, settings, microphones, shots, videos, changelog };
})(window);
