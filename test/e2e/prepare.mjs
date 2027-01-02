#!/usr/bin/env node
// Paket sınamasının hazırlığı — GitHub'ın Mac ve Windows makinelerinde aynı betik.
//
//   1. YAYIN DOSYALARI. Derlemenin paketlerinden, yayın işinin KENDİ betiğiyle
//      (scripts/release-files.mjs): sınanan dosyalar yayınlanacak olanların aynısı.
//      `--published X.Y.Z` verilirse GitHub'da duran sürümünkiler iniyor.
//   2. ÖNCEKİ SÜRÜM. Bir önceki yayının paketi, yani kullanıcılarda kurulu olan.
//   3. GITHUB'IN YERİNE GEÇEN SUNUCU (github-stand-in.mjs). Önceki sürüm güncelleme
//      kanalını sabit bir github.com adresinden okuyor; yayından önce orada yeni sürüm yok.
//      Makine github.com'u kendine çeviriyor, sunucu yayın dosyalarını YAYINLANACAKLARI
//      adreslerden veriyor. Önceki sürüm hiç değiştirilmeden, yayından sonra ne yaşayacaksa
//      onu yaşıyor. (Güncelleyici işletim sisteminin güvendiği sertifikaları kabul ediyor:
//      reqwest + rustls-platform-verifier.)
//   4. SAYFA. Kaydırmalı yakalamada kaydırılacak resim (scroll-page.mjs).
//
// Makineye kök sertifika ekleyip hosts dosyasını değiştiriyor; bu yüzden yalnız Actions'ta
// koşuyor, geliştiricinin kendi makinesinde duruyor.
//
// Kullanım: node test/e2e/prepare.mjs <iş klasörü> (--built <paketler> | --published X.Y.Z)
// Çıktı:    <iş>/release, <iş>/previous, <iş>/page.png, <iş>/stand-in.log; E2E_OLD ve E2E_NEW
//           ortam değişkenleri

import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { get } from "node:https";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

if (process.env.GITHUB_ACTIONS !== "true") {
  console.error("Bu betik kök sertifika ekleyip hosts dosyasını değiştiriyor: yalnız GitHub Actions makinesinde koşar.");
  process.exit(2);
}

const [workArg, source, value] = process.argv.slice(2);
if (!workArg || !value || !["--built", "--published"].includes(source)) {
  console.error("kullanım: node test/e2e/prepare.mjs <iş klasörü> (--built <paketler> | --published X.Y.Z)");
  process.exit(2);
}

const mac = process.platform === "darwin";
const here = fileURLToPath(new URL(".", import.meta.url));
const root = resolve(here, "../..");
const work = resolve(workArg);
const repo = process.env.GITHUB_REPOSITORY;
const releaseDir = join(work, "release");
const certDir = join(work, "cert");

const run = (cmd, args, options = {}) => execFileSync(cmd, args, { stdio: "inherit", ...options });
const read = (cmd, args) => execFileSync(cmd, args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
const fail = (message) => {
  console.error(`::error::${message}`);
  process.exit(1);
};

/** "3.2.1" karşılaştırması: <0, 0, >0. */
function compareVersions(a, b) {
  const x = a.split(".").map(Number);
  const y = b.split(".").map(Number);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

// ── 1. Yayın dosyaları ───────────────────────────────────────────────────────
const version =
  source === "--published" ? value : JSON.parse(readFileSync(join(root, "src-tauri/tauri.conf.json"), "utf8")).version;
const tag = `tauri-v${version}`;
mkdirSync(certDir, { recursive: true });
if (source === "--published") {
  run("gh", ["release", "download", tag, "-R", repo, "-D", releaseDir]);
} else {
  const script = join(root, "scripts/release-files.mjs");
  run(process.execPath, [script, resolve(value), releaseDir, tag, join(work, "release-notes.md")], { cwd: root });
}
if (!existsSync(join(releaseDir, "latest.json"))) {
  fail("latest.json yok: paketler güncelleme için imzalanmamış, kurulu uygulamalar bu sürümü alamazdı.");
}

// ── 2. Önceki sürüm ──────────────────────────────────────────────────────────
const packageOf = (v) => (mac ? `CopyBoard_${v}_aarch64.app.tar.gz` : `CopyBoard_${v}_x64-setup.exe`);
const releases = JSON.parse(
  read("gh", [
    "api",
    `repos/${repo}/releases?per_page=100`,
    "--jq",
    "[.[] | select(.draft | not) | { tag: .tag_name, files: [.assets[].name] }]",
  ]),
);
const previous = releases
  .map((r) => ({ ...r, version: /^tauri-v(\d+\.\d+\.\d+)$/.exec(r.tag)?.[1] }))
  .filter((r) => r.version && compareVersions(r.version, version) < 0 && r.files.includes(packageOf(r.version)))
  .sort((a, b) => compareVersions(b.version, a.version))[0];
if (!previous) fail(`${version} sürümünden önceki yayın bulunamadı.`);
run("gh", ["release", "download", previous.tag, "-R", repo, "-p", packageOf(previous.version), "-D", join(work, "previous")]);

// ── 3. GitHub'ın yerine geçen sunucu ─────────────────────────────────────────
// Ayarlar dosyada, komut satırında değil: `-subj /CN=…` Windows'ta yol sanılıp bozulabiliyor.
writeFileSync(
  join(certDir, "ca.cnf"),
  `[req]
prompt = no
distinguished_name = name
x509_extensions = ext
[name]
CN = CopyBoard package test
[ext]
basicConstraints = critical,CA:TRUE
keyUsage = critical,keyCertSign
`,
);
writeFileSync(
  join(certDir, "site.cnf"),
  `[req]
prompt = no
distinguished_name = name
[name]
CN = github.com
[ext]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature,keyEncipherment
extendedKeyUsage = serverAuth
subjectAltName = DNS:github.com
`,
);
const openssl = (...args) => run("openssl", args, { cwd: certDir, stdio: ["ignore", "ignore", "pipe"] });
openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-config", "ca.cnf", "-keyout", "ca.key", "-out", "ca.pem");
openssl("req", "-newkey", "rsa:2048", "-nodes", "-config", "site.cnf", "-keyout", "site.key", "-out", "site.csr");
openssl(
  "x509", "-req", "-in", "site.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial",
  "-days", "2", "-extfile", "site.cnf", "-extensions", "ext", "-out", "site.pem",
);

const ca = join(certDir, "ca.pem");
const hosts = "\n127.0.0.1 github.com\n";
if (mac) {
  run("sudo", ["security", "add-trusted-cert", "-d", "-r", "trustRoot", "-k", "/Library/Keychains/System.keychain", ca]);
  run("sudo", ["tee", "-a", "/etc/hosts"], { input: hosts, stdio: ["pipe", "ignore", "inherit"] });
  run("sudo", ["dscacheutil", "-flushcache"]);
  run("sudo", ["killall", "-HUP", "mDNSResponder"]);
} else {
  run("certutil", ["-addstore", "-f", "Root", ca], { stdio: ["ignore", "ignore", "inherit"] });
  appendFileSync("C:\\Windows\\System32\\drivers\\etc\\hosts", hosts);
  run("ipconfig", ["/flushdns"], { stdio: "ignore" });
}

const log = openSync(join(work, "stand-in.log"), "a");
const server = [join(here, "github-stand-in.mjs"), releaseDir, repo, tag, join(certDir, "site.key"), join(certDir, "site.pem")];
const [command, args] = mac ? ["sudo", [process.execPath, ...server]] : [process.execPath, server];
spawn(command, args, { detached: true, stdio: ["ignore", log, log] }).unref();

/** Kanalın adresinden okunan sürüm: uygulamanın birazdan göreceği. */
const channelVersion = () =>
  new Promise((done) => {
    const url = `https://github.com/${repo}/releases/download/tauri-updater/latest.json`;
    get(url, { ca: readFileSync(ca) }, (res) => {
      let body = "";
      res.setEncoding("utf8").on("data", (d) => (body += d));
      res.on("end", () => {
        try {
          done(JSON.parse(body).version);
        } catch {
          done(`okunamadı (${res.statusCode})`);
        }
      });
    }).on("error", (e) => done(e.message));
  });
let seen;
for (let i = 0; i < 40 && seen !== version; i++) {
  if (i > 0) await new Promise((r) => setTimeout(r, 250));
  seen = await channelVersion();
}
if (seen !== version) {
  console.error(readFileSync(join(work, "stand-in.log"), "utf8"));
  fail(`GitHub'ın yerine geçen sunucu ${version} sürümünü vermiyor: ${seen}`);
}

// ── 4. Kaydırılacak sayfa ────────────────────────────────────────────────────
run(process.execPath, [join(here, "scroll-page.mjs"), "make", join(work, "page.png")]);

appendFileSync(process.env.GITHUB_ENV, `E2E_OLD=${previous.version}\nE2E_NEW=${version}\n`);
console.log(`Hazır: kurulu sürüm ${previous.version}, sınanan ${version} (${source === "--published" ? "yayındaki" : "bu derleme"}).`);
