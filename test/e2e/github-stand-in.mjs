#!/usr/bin/env node
// Sınama makinesinde github.com'un yerine geçer (bkz. prepare.mjs): güncelleme kanalını ve
// sürümün dosyalarını, yayınlandıklarında duracakları adreslerden verir. Başka her adres 404.
//
// Her isteği yazıyor; sınama, uygulamanın kanalı ve paketi gerçekten buradan aldığını bu
// günlükten okuyor.
//
// Kullanım: node github-stand-in.mjs <dosyalar> <depo> <etiket> <anahtar> <sertifika> [port]

import { createReadStream, existsSync, readFileSync, statSync } from "node:fs";
import { createServer } from "node:https";
import { basename, join } from "node:path";

const [dir, repo, tag, key, cert, port = "443"] = process.argv.slice(2);
const downloads = `/${repo}/releases/download`;

createServer({ key: readFileSync(key), cert: readFileSync(cert) }, (req, res) => {
  const path = decodeURIComponent(new URL(req.url, "https://github.com").pathname);
  const name = basename(path);
  const file = join(dir, name);
  const found =
    (path === `${downloads}/tauri-updater/latest.json` || path === `${downloads}/${tag}/${name}`) && existsSync(file);
  console.log(`${found ? 200 : 404} ${req.method} ${path}`);
  if (!found) {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, { "content-type": "application/octet-stream", "content-length": statSync(file).size });
  if (req.method === "HEAD") res.end();
  else createReadStream(file).pipe(res);
}).listen(Number(port), "127.0.0.1", () => console.log(`dinleniyor: ${port}, ${tag}`));
