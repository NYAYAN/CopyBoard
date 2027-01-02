// kaydirma.swift ve buyutme-edge.mjs kullanır: her büyütme adımında istenen ve olan kaydırma.
window.satirlar = [];
window.resimKoy = (w, h) => {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, w, h);
  const url = c.toDataURL('image/png');
  tell('onViewerList', [{ id: 'a', thumb: url }]);
  tell('onViewerImage', { id: 'a', dataUrl: url, w, h, size: 9000, timestamp: Date.now(), pos: 1, total: 1 });
  return 'hazır';
};
window.duz = (left, top) => { stage.scrollLeft = left; stage.scrollTop = top; };
window.kur = (git) => {
  setZoom = function (next, anchor) {
    const target = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, next));
    if (target === zoom) return;
    commitText();
    const b = img.getBoundingClientRect(), fx = (anchor.x - b.left) / b.width, fy = (anchor.y - b.top) / b.height;
    zoom = target;
    applyZoom();
    const a = img.getBoundingClientRect(), s = [stage.scrollLeft, stage.scrollTop];
    const left = s[0] + a.left + fx * a.width - anchor.x, top = s[1] + a.top + fy * a.height - anchor.y;
    const en = [stage.scrollWidth - stage.clientWidth, stage.scrollHeight - stage.clientHeight];
    git(left, top);
    const olan = [stage.scrollLeft, stage.scrollTop];
    layoutCanvas();
    satirlar.push(`sol ${b.left.toFixed(0)}→${a.left.toFixed(0)} en ${b.width.toFixed(0)}→${a.width.toFixed(0)}, kaydırma ${s.map(Math.round)}, istenen ${[left, top].map(Math.round)} (en çok ${en.map(Math.round)}), olan ${olan.map(Math.round)}`
      + (Math.abs(olan[0] - Math.min(en[0], left)) > 2 ? ' ✗' : ' ✓') + (Math.abs(stage.scrollLeft - olan[0]) > 1 ? ` sonra ${stage.scrollLeft}` : ''));
  };
  const r = img.getBoundingClientRect();
  window.yer2 = { x: r.left + 0.7 * r.width, y: r.top + 0.6 * r.height };
  return 'kuruldu';
};
window.adim = () => { setZoom(currentScale() * 1.284, yer2); return String(satirlar.length); };
window.ozet = () => {
  const r = img.getBoundingClientRect(), kac = Math.round(r.left + 0.7 * r.width - yer2.x);
  return (Math.abs(kac) <= 3 ? '✓' : '✗') + ' imleçten kaçan ' + kac + (hatalar.length ? ' HATA ' + hatalar.join(' / ') : '');
};
// [ad, stil, kaydırmanın yapılışı]
window.turler = [
  ['bugünkü', '', duz],
  ['üç adım aynı anda', '', duz, true],
  ['önce scrollWidth okunuyor', '', (l, t) => { void stage.scrollWidth; duz(l, t); }],
  ['iki kez', '', (l, t) => { duz(l, t); duz(l, t); }],
  ['önce sıfıra', '', (l, t) => { duz(0, 0); duz(l, t); }],
  ['zoomed sınıfı çıkarılıp takılıyor', '', (l, t) => { stage.classList.remove('zoomed'); void stage.offsetWidth; stage.classList.add('zoomed'); void stage.offsetWidth; duz(l, t); }],
  ['overflow kapanıp açılıyor', '', (l, t) => { stage.style.overflow = 'hidden'; void stage.offsetWidth; stage.style.overflow = ''; void stage.offsetWidth; duz(l, t); }],
  ['iki kare sonra', '', (l, t) => requestAnimationFrame(() => requestAnimationFrame(() => duz(l, t)))],
  ['üstteki katmanlar yok', '#viewer-canvas, #draw-frame, #pick { display: none !important; }', duz],
  ['resimde margin: 0', '.stage.zoomed img { margin: 0 !important; }', duz],
  ['sahne block', '.stage.zoomed { display: block !important; }', duz],
  ['sahne grid, safe center', '.stage.zoomed { display: grid !important; place-items: safe center; } .stage.zoomed img { margin: 0 !important; }', duz],
  ['align-items: flex-start', '.stage.zoomed { align-items: flex-start !important; }', duz],
  ['scrollbar yok', '.stage::-webkit-scrollbar { display: none; }', duz],
  ['resmin gölgesi yok', '.stage img { box-shadow: none !important; }', duz],
];
window.turKur = (i) => {
  const [, stil, git, birden] = turler[i];
  const s = document.createElement('style'); s.textContent = stil; document.head.append(s);
  kur(git);
  return birden ? 'birden' : 'ayrı';
};
0
