// Widget'ın hesapları: düğme sayfanın neresinde, nereleri tıklanabilir, liste nereye
// kaymalı. Sayfaya dokunmuyor; test/widget-geometry.test.mjs sınıyor.
(function () {
    // widget.css'teki #stage: 418 × 420. Yuvarlağın ortası yan kenarına 34, açıldığı uca
    // 36 px uzakta.
    const STAGE_W = 418;
    const STAGE_H = 420;
    const EDGE_X = 34;
    const EDGE_Y = 36;
    const BUTTON_R = 24;
    // Listedeki satırın boyu (.history-item).
    const ROW = 38;

    // Yuvarlağın sahnedeki yeri.
    const center = (side, up) => ({
        x: side === 'left' ? EDGE_X : STAGE_W - EDGE_X,
        y: up ? STAGE_H - EDGE_Y : EDGE_Y,
    });

    // Ana sürecin bildirdiği düzen bu sayfada nereye düşüyor?
    //
    // `k`: bildirilen pikselin sayfadaki karşılığı, hemen her zaman 1. Windows'un "metin
    // boyutu" ayarı WebView2'nin pikselini büyütüyor ama pencereyi büyütmüyor.
    //
    // Yeri bildirilmemişse (Electron, ekran görüntüsü betiği) düğme pencerenin köşesinde.
    function view(layout, page) {
        const { side, up } = layout;
        if (layout.scale) {
            const k = layout.dpr ? layout.dpr / page.devicePixelRatio : 1;
            return { side, up, k, ax: layout.ax, ay: layout.ay, scale: layout.scale };
        }
        return {
            side, up, k: 1, scale: 1,
            ax: side === 'left' ? EDGE_X : page.innerWidth - EDGE_X,
            ay: up ? page.innerHeight - EDGE_Y : EDGE_Y,
        };
    }

    // Fare olayının düğmenin ortasına uzaklığı.
    const fromCenter = (v, e) => ({ gx: e.clientX / v.k - v.ax, gy: e.clientY / v.k - v.ay });

    // Sahnedeki dikdörtgen → tıklanabilir alan (bkz. windows/hit_test.rs).
    function area(v, r, round) {
        const c = center(v.side, v.up);
        const x = v.ax + (r.x - c.x) * v.scale;
        const y = v.ay + (r.y - c.y) * v.scale;
        const w = r.w * v.scale;
        const h = r.h * v.scale;
        return round ? { kind: 'circle', cx: x + w / 2, cy: y + h / 2, r: w / 2 } : { kind: 'rect', x, y, w, h };
    }

    // Liste değişince görünen satırlar yerinde kalsın: en üstte görünen kayıt (silindiyse
    // ardından gelen) yeni listede neredeyse kaydırma oraya. En baştaysa başta kalıyor ki
    // yeni kopya görünsün.
    function keepScroll(before, after, top) {
        if (top < ROW / 2) return 0;
        const place = new Map(after.map((item, i) => [item.id, i]));
        const first = Math.floor(top / ROW);
        const order = [...before.slice(first), ...before.slice(0, first).reverse()];
        const kept = order.find((item) => place.has(item.id));
        return kept ? place.get(kept.id) * ROW + (top % ROW) : 0;
    }

    // `id`li satır da görünsün; görünüyorsa kaydırmaya dokunma.
    function showRow(items, id, top, height) {
        const i = items.findIndex((item) => item.id === id);
        if (i < 0) return top;
        return Math.min(i * ROW, Math.max(top, (i + 1) * ROW - height));
    }

    // Kaydın üstünde ve altında duranlar: silinirse oraya geri konacak.
    function neighbours(items, id) {
        const i = items.findIndex((item) => item.id === id);
        const at = (j) => (i >= 0 && items[j] ? items[j].id : null);
        return { above: at(i - 1), below: at(i + 1) };
    }

    window.WidgetGeometry = {
        STAGE_W, STAGE_H, BUTTON_R, ROW,
        center, view, fromCenter, area, keepScroll, showRow, neighbours,
    };
})();
