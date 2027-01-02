#!/usr/bin/env node
// Bir MP4 kaydının sonuna kadar yazıldığını kutularından okur: dizini (`moov`) var mı, görüntü
// izinde kaç kare var, damgaları ilerliyor mu, karelerin hepsi dosyada mı. Yarım kalan kayıtta
// dizin hiç yazılmamış oluyor. (Windows sınaması için; Mac'te sürücü dosyayı çözüyor.)
//
// Kullanım: node test/e2e/mp4-info.mjs <dosya>   (sorunluysa çıkış kodu 1)

import { readFileSync } from "node:fs";

const data = readFileSync(process.argv[2]);
const bad = (why) => {
  console.log(`BOZUK: ${why} (${data.length} bayt)`);
  process.exit(1);
};

/** Aralıktaki kutular: `{ type, start, end }`; start başlıktan sonrası. */
function boxes(from, to) {
  const found = [];
  for (let at = from; at + 8 <= to; ) {
    let size = data.readUInt32BE(at);
    let header = 8;
    if (size === 1) {
      size = Number(data.readBigUInt64BE(at + 8));
      header = 16;
    } else if (size === 0) size = to - at;
    if (size < header || at + size > to) return found;
    found.push({ type: data.toString("latin1", at + 4, at + 8), start: at + header, end: at + size });
    at += size;
  }
  return found;
}
const child = (box, ...path) => path.reduce((b, type) => b && boxes(b.start, b.end).find((c) => c.type === type), box);

const top = boxes(0, data.length);
const moov = top.find((b) => b.type === "moov");
if (!moov) bad("dizin (moov) yok, kayıt kapatılmamış");
const video = boxes(moov.start, moov.end)
  .filter((b) => b.type === "trak")
  .find((t) => {
    const hdlr = child(t, "mdia", "hdlr");
    return hdlr && data.toString("latin1", hdlr.start + 8, hdlr.start + 12) === "vide";
  });
if (!video) bad("görüntü izi yok");

const table = child(video, "mdia", "minf", "stbl");
const mdhd = child(video, "mdia", "mdhd");
const v1 = data[mdhd.start] === 1;
const timescale = data.readUInt32BE(mdhd.start + (v1 ? 20 : 12));

/** Karelerin süreleri: `stts`, (adet, süre) çiftleri. */
const stts = child(table, "stts");
let frames = 0;
let ticks = 0;
for (let i = 0, n = data.readUInt32BE(stts.start + 4); i < n; i++) {
  const count = data.readUInt32BE(stts.start + 8 + i * 8);
  const delta = data.readUInt32BE(stts.start + 12 + i * 8);
  if (delta === 0 && count > 1) bad("damgalar ilerlemiyor");
  frames += count;
  ticks += count * delta;
}
if (frames === 0) bad("hiç kare yok");

/** Karelerin boyları: `stsz`. Hepsi `mdat`a sığmalı, yoksa dizin var ama kareler eksik. */
const stsz = child(table, "stsz");
const uniform = data.readUInt32BE(stsz.start + 4);
const listed = data.readUInt32BE(stsz.start + 8);
let bytes = uniform * listed;
if (uniform === 0) for (let i = 0; i < listed; i++) bytes += data.readUInt32BE(stsz.start + 12 + i * 4);
const stored = top.filter((b) => b.type === "mdat").reduce((n, b) => n + b.end - b.start, 0);
if (listed !== frames || bytes > stored) bad(`kareler eksik: ${bytes} bayt olmalı, ${stored} var`);

const seconds = ticks / timescale;
if (seconds < 0.5) bad(`${seconds.toFixed(2)} sn sürüyor`);
console.log(`${frames} kare, ${seconds.toFixed(2)} sn, ${data.length} bayt`);
