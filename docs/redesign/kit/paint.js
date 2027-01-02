// Önizlemenin sahte masaüstü: yakalama ekranlarının altındaki görüntüyü çizer.
//
// Üç gerçekçi zemin (açık bir web sayfası, koyu bir kod düzenleyici, manzara fotoğrafı) ve
// iki uç (bembeyaz, simsiyah). Hepsi burada çiziliyor: depoda resim dosyası yok, kimsenin
// ekranı da görünmüyor. Aynı ressam hem sayfaların içinde ("yakalanan görüntü") hem de
// galeride (saydam pencerelerin arkasındaki masaüstü) çalışıyor, ikisi üst üste oturuyor.
(function (root) {
    'use strict';

    const SANS = '"Segoe UI", -apple-system, BlinkMacSystemFont, sans-serif';
    const MONO = 'Consolas, "SF Mono", Menlo, monospace';

    const rng = (seed) => {
        let s = seed >>> 0;
        return () => (s = (s * 1664525 + 1013904223) >>> 0) / 4294967296;
    };

    const TEXT = {
        tr: {
            tab: 'Üç aylık rapor', site: 'ornek.com.tr/rapor',
            nav: ['Genel bakış', 'Satış', 'Müşteriler', 'Ayarlar'],
            h1: 'Üçüncü çeyrek özeti',
            lead: 'Satışlar bir önceki çeyreğe göre yüzde 12 arttı. Artışın büyük bölümü yeni açılan iki bölgeden geldi; iade oranı ise yüzde 2,1 ile yılın en düşük düzeyinde.',
            p: [
                'Eylül ayında geciken sevkiyatlar ekim başında tamamlandı. Depo tarafında yeni sayım düzenine geçildiği için ilk iki hafta teslim süreleri uzadı, sonra eski düzeyine döndü.',
                'Destek ekibine gelen soruların yarısı fatura görüntüleme hakkındaydı. Yeni ekran yayımlandıktan sonra bu konudaki sorular üçte bire indi.',
                'Dördüncü çeyrekte önceliğimiz bölge bazlı fiyat listeleri ve mobil uygulamanın açılış süresi olacak. Her iki iş için de ekipler belirlendi.'
            ],
            h2: ['Bölgelere göre satış', 'Siparişler', 'Sıradaki işler', 'Notlar'],
            cols: ['Sipariş', 'Müşteri', 'Tutar', 'Durum'],
            rows: [['SP-4821', 'Akın Yapı', '₺18.420', 'Kargoda'], ['SP-4822', 'Deniz Tekstil', '₺7.960', 'Hazırlanıyor'],
                ['SP-4823', 'Mavi Liman', '₺31.075', 'Teslim edildi'], ['SP-4824', 'Yıldız Gıda', '₺4.310', 'Kargoda'],
                ['SP-4825', 'Kuzey Orman', '₺12.900', 'Teslim edildi'], ['SP-4826', 'Ege Optik', '₺9.150', 'Hazırlanıyor']],
            todo: ['Fiyat listelerini bölgelere ayır', 'Depo sayımını ayın son günü tekrarla', 'Mobil açılışı iki saniyenin altına indir', 'İade nedenlerini ayrı rapora taşı']
        },
        en: {
            tab: 'Quarterly report', site: 'example.com/report',
            nav: ['Overview', 'Sales', 'Customers', 'Settings'],
            h1: 'Third quarter summary',
            lead: 'Sales grew 12 percent over the previous quarter. Most of the growth came from the two regions that opened this year, and the return rate fell to 2.1 percent, the lowest of the year.',
            p: [
                'Shipments that slipped in September were completed in early October. Delivery times grew for two weeks while the warehouse moved to the new count, then went back to normal.',
                'Half of the questions to the support team were about viewing invoices. After the new screen went live, that number dropped to a third.',
                'In the fourth quarter the priorities are price lists per region and the start-up time of the mobile app. Both jobs have a team.'
            ],
            h2: ['Sales by region', 'Orders', 'Next steps', 'Notes'],
            cols: ['Order', 'Customer', 'Amount', 'Status'],
            rows: [['SP-4821', 'Oak Builders', '$18,420', 'Shipped'], ['SP-4822', 'Harbour Textiles', '$7,960', 'Preparing'],
                ['SP-4823', 'Blue Quay', '$31,075', 'Delivered'], ['SP-4824', 'Star Foods', '$4,310', 'Shipped'],
                ['SP-4825', 'North Forest', '$12,900', 'Delivered'], ['SP-4826', 'Aegean Optics', '$9,150', 'Preparing']],
            todo: ['Split the price lists by region', 'Repeat the count on the last day of the month', 'Bring mobile start-up under two seconds', 'Move return reasons to their own report']
        }
    };

    function wrap(ctx, text, x, y, width, line) {
        let row = '';
        for (const word of text.split(' ')) {
            const next = row ? row + ' ' + word : word;
            if (ctx.measureText(next).width > width && row) {
                ctx.fillText(row, x, y);
                y += line;
                row = word;
            } else row = next;
        }
        ctx.fillText(row, x, y);
        return y + line;
    }

    const box = (ctx, x, y, w, h, r) => {
        ctx.beginPath();
        ctx.roundRect(x, y, w, h, r);
        ctx.fill();
    };

    // ── Fotoğraf: gün batımında bir göl ────────────────────────────────────────
    function photo(ctx, W, H) {
        const horizon = H * 0.6;
        const sky = ctx.createLinearGradient(0, 0, 0, horizon);
        [['0', '#16264a'], ['.35', '#4b4f86'], ['.62', '#c06c84'], ['.84', '#f6a86a'], ['1', '#ffe0a3']]
            .forEach(([o, c]) => sky.addColorStop(+o, c));
        ctx.fillStyle = sky;
        ctx.fillRect(0, 0, W, horizon);

        const sunX = W * 0.66, sunY = horizon - H * 0.075;
        const glow = ctx.createRadialGradient(sunX, sunY, 0, sunX, sunY, H * 0.5);
        glow.addColorStop(0, 'rgba(255,250,225,.95)');
        glow.addColorStop(0.07, 'rgba(255,240,195,.9)');
        glow.addColorStop(0.16, 'rgba(255,214,140,.42)');
        glow.addColorStop(1, 'rgba(255,190,120,0)');
        ctx.fillStyle = glow;
        ctx.fillRect(0, 0, W, horizon);

        const rnd = rng(7);
        ctx.save();
        for (let i = 0; i < 16; i++) {
            const x = rnd() * W, y = H * (0.08 + rnd() * 0.34), w = W * (0.08 + rnd() * 0.2);
            ctx.fillStyle = `rgba(255,${190 + rnd() * 50 | 0},${190 + rnd() * 40 | 0},${0.05 + rnd() * 0.1})`;
            for (let k = 0; k < 5; k++) {
                ctx.beginPath();
                ctx.ellipse(x + (rnd() - 0.5) * w, y + (rnd() - 0.5) * 9, w * (0.2 + rnd() * 0.3), 3 + rnd() * 7, 0, 0, 7);
                ctx.fill();
            }
        }
        ctx.restore();

        const ridge = (base, amp, seed, fill) => {
            const r = rng(seed);
            const waves = Array.from({ length: 6 }, (_, i) => [amp / (i + 1), (1.3 + i * 1.7 + r()) / W * 6.28, r() * 6.28]);
            ctx.fillStyle = fill;
            ctx.beginPath();
            ctx.moveTo(0, horizon);
            for (let x = 0; x <= W; x += 3) {
                ctx.lineTo(x, base - Math.abs(waves.reduce((sum, [a, f, p]) => sum + a * Math.sin(x * f + p), 0)));
            }
            ctx.lineTo(W, horizon);
            ctx.fill();
        };
        ridge(horizon - H * 0.05, H * 0.12, 3, '#8a6a8e');
        ridge(horizon - H * 0.02, H * 0.09, 11, '#5c4f78');
        ridge(horizon, H * 0.06, 23, '#33365a');

        const water = ctx.createLinearGradient(0, horizon, 0, H);
        [['0', '#f3b27c'], ['.18', '#b06f86'], ['.55', '#3f4675'], ['1', '#101a35']]
            .forEach(([o, c]) => water.addColorStop(+o, c));
        ctx.fillStyle = water;
        ctx.fillRect(0, horizon, W, H - horizon);
        for (let i = 0; i < 420; i++) {
            const d = rnd() ** 1.6, y = horizon + d * (H - horizon), near = Math.exp(-Math.abs(rnd() - 0.5) * 3);
            const x = sunX + (rnd() - 0.5) * W * (0.12 + d * 0.9);
            ctx.fillStyle = `rgba(255,${200 + rnd() * 40 | 0},${150 + rnd() * 60 | 0},${(0.34 - d * 0.28) * near})`;
            ctx.fillRect(x, y, (14 + rnd() * 70) * (0.4 + d), 1 + d * 2.2);
        }

        ctx.fillStyle = '#0b1124';
        ctx.beginPath();
        ctx.moveTo(0, H);
        for (let x = 0; x <= W * 0.46; x += 6) ctx.lineTo(x, H - H * 0.17 * (1 - x / (W * 0.46)) ** 1.4 - rnd() * 5);
        ctx.lineTo(W * 0.46, H);
        ctx.fill();
        for (let i = 0; i < 24; i++) {
            const x = rnd() * W * 0.34, foot = H - H * 0.17 * (1 - x / (W * 0.46)) ** 1.4 + 6, h = H * (0.08 + rnd() * 0.17);
            for (let k = 0; k < 6; k++) {
                const y = foot - h * (k / 6), half = h * 0.17 * (1 - k / 6.4);
                ctx.beginPath();
                ctx.moveTo(x - half, y);
                ctx.lineTo(x, y - h * 0.26);
                ctx.lineTo(x + half, y);
                ctx.fill();
            }
        }
    }

    // ── Açık sayfa: rapor ──────────────────────────────────────────────────────
    // `from` ve `rows`: aynı makalenin istenen uzunlukta devamı (kaydırmalı yakalama bunu
    // kaydırıyor). Dönen değer sayfanın bittiği yer.
    function article(ctx, x, y, w, lang, sections) {
        const s = TEXT[lang];
        const rnd = rng(19);
        ctx.textBaseline = 'alphabetic';
        const h2 = (text) => {
            ctx.fillStyle = '#1b1f27';
            ctx.font = `600 19px ${SANS}`;
            ctx.fillText(text, x, y += 34);
            y += 16;
        };
        const para = (text) => {
            ctx.fillStyle = '#414a57';
            ctx.font = `15px ${SANS}`;
            y = wrap(ctx, text, x, y + 16, w, 24) + 4;
        };

        ctx.fillStyle = '#10141b';
        ctx.font = `700 31px ${SANS}`;
        ctx.fillText(s.h1, x, y += 34);
        ctx.fillStyle = '#5a6473';
        ctx.font = `17px ${SANS}`;
        y = wrap(ctx, s.lead, x, y + 34, w, 27);

        for (let n = 0; n < sections; n++) {
            const kind = n % 4;
            h2((n > 3 ? `${n + 1}. ` : '') + s.h2[kind]);
            if (kind === 0) {
                const colors = ['#2f6fed', '#21a366', '#f2a33a', '#e0525e', '#7a5af0', '#17a2b8'];
                ctx.fillStyle = '#f5f7fa';
                box(ctx, x, y, w, 190, 10);
                for (let i = 0; i < 12; i++) {
                    const h = 36 + rnd() * 118, bw = (w - 60) / 12;
                    ctx.fillStyle = colors[(i + n) % 6];
                    box(ctx, x + 30 + i * bw, y + 168 - h, bw - 12, h, 4);
                }
                ctx.fillStyle = '#cfd6df';
                ctx.fillRect(x + 22, y + 170, w - 44, 1);
                y += 196;
            } else if (kind === 1) {
                const cw = w / 4;
                ctx.fillStyle = '#eef2f7';
                box(ctx, x, y, w, 34, 6);
                ctx.font = `600 13px ${SANS}`;
                ctx.fillStyle = '#4b5563';
                s.cols.forEach((c, i) => ctx.fillText(c, x + 14 + i * cw, y + 22));
                y += 34;
                s.rows.forEach((row, r) => {
                    ctx.font = `14px ${SANS}`;
                    row.forEach((cell, i) => {
                        ctx.fillStyle = i === 3 ? ['#0f766e', '#b45309', '#15803d'][r % 3] : i ? '#374151' : '#2563eb';
                        ctx.fillText(n > 3 && !i ? cell.replace('48', String(48 + n)) : cell, x + 14 + i * cw, y + 24);
                    });
                    ctx.fillStyle = '#e5e9ef';
                    ctx.fillRect(x, y + 36, w, 1);
                    y += 37;
                });
                y += 4;
            } else if (kind === 2) {
                s.todo.forEach((item, i) => {
                    ctx.fillStyle = i < 2 ? '#2f6fed' : '#c3ccd8';
                    box(ctx, x + 2, y + 8, 16, 16, 4);
                    ctx.fillStyle = '#374151';
                    ctx.font = `15px ${SANS}`;
                    ctx.fillText(item, x + 30, y + 21);
                    y += 33;
                });
            }
            para(s.p[n % 3]);
            if (kind === 3) para(s.p[(n + 1) % 3]);
        }
        return y;
    }

    function light(ctx, W, H, lang) {
        const s = TEXT[lang];
        ctx.fillStyle = '#dfe3ea';
        ctx.fillRect(0, 0, W, 38);
        ctx.fillStyle = '#ffffff';
        ctx.beginPath();
        ctx.roundRect(14, 7, 206, 31, [9, 9, 0, 0]);
        ctx.fill();
        ctx.fillStyle = '#2f6fed';
        box(ctx, 26, 16, 13, 13, 3);
        ctx.fillStyle = '#2b3240';
        ctx.font = `12.5px ${SANS}`;
        ctx.textBaseline = 'alphabetic';
        ctx.fillText(s.tab, 48, 27);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 38, W, 42);
        ctx.fillStyle = '#eef1f5';
        box(ctx, 92, 45, W - 184, 28, 14);
        ctx.fillStyle = '#5b6472';
        ctx.fillText(s.site, 112, 63);
        ctx.fillStyle = '#e3e7ed';
        ctx.fillRect(0, 80, W, 1);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 81, W, H - 81);

        const side = Math.min(210, W * 0.18);
        ctx.fillStyle = '#f7f9fb';
        ctx.fillRect(0, 81, side, H - 81);
        s.nav.forEach((item, i) => {
            if (!i) {
                ctx.fillStyle = '#e5edfd';
                box(ctx, 14, 104, side - 28, 34, 8);
            }
            ctx.fillStyle = i ? '#5a6473' : '#1d4fc4';
            ctx.font = `${i ? '' : '600 '}14px ${SANS}`;
            ctx.fillText(item, 30, 126 + i * 42);
        });
        const width = Math.min(760, W - side - 90);
        article(ctx, side + (W - side - width) / 2, 106, width, lang, Math.ceil(H / 260) + 1);
    }

    // ── Koyu ekran: kod düzenleyici ────────────────────────────────────────────
    const CODE = [
        [['k', 'import'], ['p', ' { '], ['v', 'readFile'], ['p', ' } '], ['k', 'from'], ['s', " 'node:fs/promises'"], ['p', ';']],
        [],
        [['c', '// Sipariş listesini okur, bölgelere ayırır.']],
        [['k', 'export async function'], ['f', ' groupOrders'], ['p', '('], ['v', 'file'], ['p', ') {']],
        [['p', '    '], ['k', 'const'], ['v', ' rows'], ['p', ' = '], ['v', 'JSON'], ['p', '.'], ['f', 'parse'], ['p', '('], ['k', 'await'], ['f', ' readFile'], ['p', '('], ['v', 'file'], ['p', ', '], ['s', "'utf8'"], ['p', '));']],
        [['p', '    '], ['k', 'const'], ['v', ' regions'], ['p', ' = '], ['k', 'new'], ['f', ' Map'], ['p', '();']],
        [['p', '    '], ['k', 'for'], ['p', ' ('], ['k', 'const'], ['v', ' row'], ['k', ' of'], ['v', ' rows'], ['p', ') {']],
        [['p', '        '], ['k', 'const'], ['v', ' list'], ['p', ' = '], ['v', 'regions'], ['p', '.'], ['f', 'get'], ['p', '('], ['v', 'row'], ['p', '.region) ?? [];']],
        [['p', '        '], ['v', 'list'], ['p', '.'], ['f', 'push'], ['p', '({ ...'], ['v', 'row'], ['p', ', total: '], ['v', 'row'], ['p', '.count * '], ['v', 'row'], ['p', '.price });']],
        [['p', '        '], ['v', 'regions'], ['p', '.'], ['f', 'set'], ['p', '('], ['v', 'row'], ['p', '.region, '], ['v', 'list'], ['p', ');']],
        [['p', '    }']],
        [['p', '    '], ['k', 'return'], ['v', ' regions'], ['p', ';']],
        [['p', '}']],
        [],
        [['c', '// Tek bölgenin toplamı; iade edilenler sayılmaz.']],
        [['k', 'export const'], ['f', ' totalOf'], ['p', ' = ('], ['v', 'orders'], ['p', ') =>']],
        [['p', '    '], ['v', 'orders'], ['p', '.'], ['f', 'filter'], ['p', '(('], ['v', 'o'], ['p', ') => '], ['v', 'o'], ['p', '.status !== '], ['s', "'iade'"], ['p', ')']],
        [['p', '        .'], ['f', 'reduce'], ['p', '(('], ['v', 'sum'], ['p', ', '], ['v', 'o'], ['p', ') => '], ['v', 'sum'], ['p', ' + '], ['v', 'o'], ['p', '.total, '], ['n', '0'], ['p', ');']],
        [],
        [['k', 'export const'], ['v', ' LIMITS'], ['p', ' = { retries: '], ['n', '3'], ['p', ', timeout: '], ['n', '12_000'], ['p', ', accent: '], ['s', "'#4ec9b0'"], ['p', ' };']],
        []
    ];
    const INK = { k: '#c586c0', v: '#9cdcfe', p: '#d4d4d4', s: '#ce9178', c: '#6a9955', f: '#dcdcaa', n: '#b5cea8' };

    function dark(ctx, W, H) {
        ctx.fillStyle = '#181818';
        ctx.fillRect(0, 0, W, H);
        ctx.fillStyle = '#1f1f1f';
        ctx.fillRect(0, 0, W, 36);
        const side = Math.min(230, W * 0.2);
        ctx.fillStyle = '#1b1b1c';
        ctx.fillRect(0, 36, side, H);
        ctx.fillStyle = '#2b2b2b';
        ctx.fillRect(side, 36, 1, H);
        ctx.fillStyle = '#1f1f1f';
        ctx.fillRect(side + 1, 36, 170, 34);
        ctx.fillStyle = '#0078d4';
        ctx.fillRect(side + 1, 36, 170, 2);
        ctx.textBaseline = 'alphabetic';
        ctx.font = `13px ${SANS}`;
        ctx.fillStyle = '#e6e6e6';
        ctx.fillText('orders.js', side + 22, 58);
        ctx.fillStyle = '#9d9d9d';
        ['src', '   orders.js', '   regions.js', '   report.js', '   prices.json', 'test', '   orders.test.js', 'package.json', 'README.md']
            .forEach((f, i) => {
                if (i === 1) {
                    ctx.fillStyle = '#37373d';
                    ctx.fillRect(0, 80 + i * 24 - 17, side, 24);
                }
                ctx.fillStyle = i === 1 ? '#ffffff' : '#b4b4b4';
                ctx.fillText(f, 18, 80 + i * 24);
            });
        ctx.font = `14px ${MONO}`;
        for (let i = 0, y = 94; y < H - 26; i++, y += 22) {
            ctx.fillStyle = '#6e7681';
            ctx.textAlign = 'right';
            ctx.fillText(String(i + 1), side + 46, y);
            ctx.textAlign = 'left';
            let x = side + 66;
            for (const [kind, text] of CODE[i % CODE.length]) {
                ctx.fillStyle = INK[kind];
                ctx.fillText(text, x, y);
                x += ctx.measureText(text).width;
            }
        }
        ctx.fillStyle = '#0078d4';
        ctx.fillRect(0, H - 24, W, 24);
        ctx.fillStyle = '#ffffff';
        ctx.font = `12px ${SANS}`;
        ctx.fillText('main*    0 ⚠ 0', 14, H - 8);
    }

    // ── Tablo: görüntüleyicinin örnek ekran görüntülerinden biri ───────────────
    function board(ctx, W, H, lang) {
        ctx.fillStyle = '#eef1f6';
        ctx.fillRect(0, 0, W, H);
        const cards = [['#2f6fed', '1.284'], ['#21a366', '%98,2'], ['#f2a33a', '37'], ['#e0525e', '4']];
        const cw = (W - 100) / 4;
        cards.forEach(([c, v], i) => {
            ctx.fillStyle = '#ffffff';
            box(ctx, 20 + i * (cw + 20), 24, cw, 110, 12);
            ctx.fillStyle = c;
            box(ctx, 38 + i * (cw + 20), 44, 34, 34, 9);
            ctx.fillStyle = '#1b1f27';
            ctx.font = `700 28px ${SANS}`;
            ctx.textBaseline = 'alphabetic';
            ctx.fillText(v, 38 + i * (cw + 20), 118);
        });
        ctx.fillStyle = '#ffffff';
        box(ctx, 20, 154, W - 40, H - 178, 12);
        ctx.save();
        ctx.beginPath();
        ctx.rect(20, 154, W - 40, H - 178);
        ctx.clip();
        article(ctx, 48, 160, W - 96, lang, 6);
        ctx.restore();
    }

    const flat = (color) => (ctx, W, H) => { ctx.fillStyle = color; ctx.fillRect(0, 0, W, H); };
    const KINDS = { light, dark, photo, board, white: flat('#ffffff'), black: flat('#000000') };

    // `W`, `H` mantıksal ölçü, `scale` ekran ölçeği: tuval fiziksel piksel boyunda.
    function paint(kind, W, H, scale = 1, lang = 'tr') {
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(W * scale);
        canvas.height = Math.round(H * scale);
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.scale(canvas.width / W, canvas.height / H);
        (KINDS[kind] || light)(ctx, W, H, lang === 'en' ? 'en' : 'tr');
        return canvas;
    }

    // Kaydırmalı yakalamanın altındaki uzun sayfa: bölge genişliğinde, fiziksel pikselde.
    function longPage(W, scale, lang, sections = 14) {
        const H = 340 * sections + 220;
        const canvas = document.createElement('canvas');
        canvas.width = Math.round(W * scale);
        canvas.height = Math.round(H * scale);
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.scale(canvas.width / W, canvas.height / H);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, W, H);
        const pad = Math.max(18, W * 0.06);
        const end = article(ctx, pad, 14, W - pad * 2, lang === 'en' ? 'en' : 'tr', sections);
        return { canvas, height: Math.round(Math.min(H, end + 40) * scale) };
    }

    root.KitPaint = { paint, longPage };
})(window);
