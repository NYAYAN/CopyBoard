#!/usr/bin/env node
// Kaydırmalı yakalama sınamasının sayfası. Öndeki pencere bu resmi gösterip kaydırıyor, yakalanan
// resim onunla karşılaştırılıyor: eksik, yinelenmiş ya da kaymış tek bir satır görülür.
//
// Sayfanın ilk HEADER satırı pencerede SABİT duruyor (sitelerin üst çubuğu gibi), kalanı altından
// kayıyor. Doğru birleşen resimde çubuk bir kez, en üstte çıkar; beklenen yine sayfanın kendisi.
// Çubuğun altında BLANK satırlık bir boşluk var: ilk iki karede aynı kaldığı için çubuğun devamı
// sanılıyor. Bir ara resmin tepesine bu yüzden sayfanın sonundan bir şerit giriyordu (C8).
//
// Kullanım: node test/e2e/scroll-page.mjs make <sayfa.png>
//           node test/e2e/scroll-page.mjs compare <sayfa.png> <yakalanan.png> <kenar>
//             kenar: seçim, sayfanın kenarlarından kaç piksel içeride. Farklıysa çıkış kodu 1.

import { readFileSync, writeFileSync } from "node:fs";
import { crc32, deflateSync, inflateSync } from "node:zlib";

const WIDTH = 900; // pencerenin içi de bu genişlikte
const HEIGHT = 9000;
const HEADER = 40; // iki front-app de aynı sayıyı kullanıyor
const BLANK = 100;
const STRIP = 4; // bu kadar satır aynı, sonra desen değişiyor
const BLOCK = 20;

// ── PNG ──────────────────────────────────────────────────────────────────────
function encode(width, height, rgb) {
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2], 8); // 8 bit, RGB
  const stride = width * 3;
  const raw = Buffer.alloc(height * (stride + 1)); // her satırın başında süzgeç türü: 0
  for (let y = 0; y < height; y++) rgb.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  const signature = Buffer.from("\x89PNG\r\n\x1a\n", "latin1");
  return Buffer.concat([signature, chunk("IHDR", header), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

function decode(file) {
  const data = readFileSync(file);
  const parts = [];
  let width, height, channels;
  for (let at = 8; at < data.length; ) {
    const size = data.readUInt32BE(at);
    const type = data.toString("latin1", at + 4, at + 8);
    const body = data.subarray(at + 8, at + 8 + size);
    if (type === "IHDR") {
      [width, height] = [body.readUInt32BE(0), body.readUInt32BE(4)];
      channels = { 2: 3, 6: 4 }[body[9]];
      if (body[8] !== 8 || !channels || body[12] !== 0) throw new Error(`beklenmeyen PNG türü: ${body[8]} bit, renk ${body[9]}`);
    } else if (type === "IDAT") parts.push(body);
    at += size + 12;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const stride = width * channels;
  const pixels = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const row = y * stride;
    for (let x = 0; x < stride; x++) {
      const left = x >= channels ? pixels[row + x - channels] : 0;
      const up = y > 0 ? pixels[row - stride + x] : 0;
      let guess = 0;
      if (filter === 1) guess = left;
      else if (filter === 2) guess = up;
      else if (filter === 3) guess = (left + up) >> 1;
      else if (filter === 4) {
        const corner = y > 0 && x >= channels ? pixels[row - stride + x - channels] : 0;
        const [a, b, c] = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - 2 * corner)];
        guess = a <= b && a <= c ? left : b <= c ? up : corner;
      }
      pixels[row + x] = raw[y * (stride + 1) + 1 + x] + guess;
    }
  }
  return { width, height, channels, pixels };
}

// ── Sayfa ────────────────────────────────────────────────────────────────────
// Renkli bloklar, hiçbir şerit ötekine benzemiyor. Her koşuda aynı sayfa: rastgelelik tohumlu.
function make(file) {
  const rgb = Buffer.alloc(WIDTH * HEIGHT * 3);
  const colors = [[255, 255, 255], [255, 255, 255], [0, 0, 0], [0, 0, 0], [220, 0, 0], [0, 0, 220]];
  let seed = 20261228;
  const random = () => (seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff) / 0x80000000;
  for (let top = 0; top < HEIGHT; top += STRIP) {
    for (let left = 0; left < WIDTH; left += BLOCK) {
      const color =
        top < HEADER
          ? [0, 90, left % 80 === 0 ? 255 : 160]
          : top < HEADER + BLANK
            ? [255, 255, 255]
            : colors[Math.floor(random() * colors.length)];
      for (let y = top; y < top + STRIP; y++) {
        for (let x = left; x < left + BLOCK; x++) rgb.set(color, (y * WIDTH + x) * 3);
      }
    }
  }
  writeFileSync(file, encode(WIDTH, HEIGHT, rgb));
}

function compare(pageFile, shotFile, margin) {
  const page = decode(pageFile);
  const shot = decode(shotFile);
  const size = `${shot.width}x${shot.height}`;
  const fail = (why) => {
    console.log(`${size}: ${why}`);
    process.exit(1);
  };
  const scale = Math.round(shot.width / (page.width - 2 * margin)); // Retina'da 2
  if (scale < 1) fail("sayfadan çok dar");
  const rows = Math.floor(shot.height / scale);

  // Ekranın renk profili renkleri biraz oynatıyor; kırmızıyla mavinin yer değiştirmesi görülmeli.
  const TOLERANCE = 80;
  let dx = margin;
  /** Yakalanan resmin `y`. satırı, sayfanın `p`. satırı mı. */
  const same = (y, p) => {
    if (p < 0 || p >= page.height || y >= rows) return false;
    let allowed = (shot.width / scale / 5) * 0.02;
    for (let x = 3; x < shot.width / scale; x += 5) {
      const a = (y * scale * shot.width + x * scale) * shot.channels;
      const b = (p * page.width + x + dx) * page.channels;
      for (let c = 0; c < 3; c++) {
        if (Math.abs(shot.pixels[a + c] - page.pixels[b + c]) > TOLERANCE) {
          if (--allowed < 0) return false;
          break;
        }
      }
    }
    return true;
  };

  // Seçim bir iki piksel oynayabiliyor: başlangıcı, istenen yerin çevresinde aranıyor. Yeri
  // boşluğun altındaki satırlar söylüyor; boşluğun kendisi her kaymaya uyar.
  const near = [0, 1, -1, 2, -2, 3, -3, 4, -4];
  const body = HEADER + BLANK;
  let start;
  for (const x of near) {
    for (const y of near) {
      dx = margin + x;
      if (start === undefined && [0, 9, body, body + 9, body + 30].every((r) => same(r, r + margin + y))) {
        start = { x: dx, y: margin + y };
      }
    }
  }
  if (!start) fail("sayfanın başıyla başlamıyor");
  dx = start.x;

  /** Bu satırlar sayfanın neresinde; yoksa -1. */
  const locate = (y) => {
    for (let p = 0; p < page.height; p++) if ([0, 1, 2, 3, 4, 8, 12].every((i) => same(y + i, p + i))) return p;
    return -1;
  };
  const faults = [];
  const unknown = [];
  let offset = start.y; // yakalanan satır + offset = sayfanın satırı
  for (let y = 0; y < rows; y++) {
    if (same(y, y + offset)) continue;
    const at = locate(y);
    if (at < 0) {
      unknown.push(y);
      continue;
    }
    const jump = at - (y + offset);
    if (jump !== 0) faults.push(`${y}. satırda ${Math.abs(jump)} satır ${jump > 0 ? "eksik" : "yineleniyor"}`);
    offset = at - y;
  }
  if (unknown.length > 0) faults.push(`${unknown.length} satır sayfada yok (ilki ${unknown[0]}.)`);
  const last = rows + offset;
  if (page.height - margin - last > 4) faults.push(`sayfanın son ${page.height - margin - last} satırı yok`);
  if (faults.length > 0) fail(faults.slice(0, 4).join(", ") + (faults.length > 4 ? ` ve ${faults.length - 4} fark daha` : ""));
  console.log(`${size}, ${rows} satırın hepsi yerinde`);
}

const [command, page, shot, margin] = process.argv.slice(2);
if (command === "make" && page) make(page);
else if (command === "compare" && margin) compare(page, shot, Number(margin));
else {
  console.error("kullanım: scroll-page.mjs make <sayfa.png> | compare <sayfa.png> <yakalanan.png> <kenar>");
  process.exit(2);
}
