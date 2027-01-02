#!/usr/bin/env node
// CopyBoard (Tauri) — metin okuma motorunun derlenirken isteyeceği dosyaları, içeriklerini
// DOĞRULAYARAK önceden yerine koyar. GitHub'ın derleme makineleri için.
//
// NEDEN: `tesseract-rs`in derleme betiği Leptonica ile Tesseract'ın kaynağını ve iki dil
// dosyasını derleme sırasında indirip programın içine derliyor, gelenin ne olduğuna
// bakmıyor. Etiket başka bir commit'e taşınabilir; dil dosyaları zaten etiketten değil
// `main` dalından geliyor. O depolardan birine girebilen biri, güncellemeyle herkese giden
// pakete kod sokabilirdi. Betik dosyaları yerinde bulursa indirmiyor (build.rs, `exists()`).
//
// Kaynaklar commit kimliğiyle isteniyor: git kimliği içerikten hesaplıyor, başka içerik aynı
// kimlikle gelemez. Dil dosyaları tek tek indiği için SHA-256 ile.
//
// `tesseract-rs` YÜKSELTİLİNCE betik duruyor: durmasaydı derleme sessizce yine doğrulanmamışı
// indirirdi. Yeni sürümün build.rs'indeki etiketlere bakıp aşağıdakileri güncelle:
//   kaynak       gh api repos/tesseract-ocr/tesseract/commits/5.5.2 --jq .sha
//   dil dosyası  TESSDATA adresinden indir, sha256sum
//
// Kullanım (cargo'dan ÖNCE): node scripts/fetch-tesseract.mjs

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const CRATE_VERSION = "0.4.0";
const SOURCES = [
  // etiket 1.87.0
  ["leptonica", "https://github.com/DanBloomberg/leptonica", "13275a278eb55b5746e33f95fbf5a2c8f604b3ab"],
  // etiket 5.5.2
  ["tesseract", "https://github.com/tesseract-ocr/tesseract", "6e1d56a847e697de07b38619356550e5cf4e8633"],
];
// etiket 4.1.0
const TESSDATA =
  "https://raw.githubusercontent.com/tesseract-ocr/tessdata_best/e2aad9b983032bb1beff9133104a67cdbb87ca4d";
const LANGUAGES = [
  ["eng.traineddata", "8280aed0782fe27257a68ea10fe7ef324ca0f8d85bd2fd145d1c2b560bcb66ba"],
  ["tur.traineddata", "e0c3338dc17503dc7d335a507c9ae01b2b46cfd07561171e1e1ac55d85e8e438"],
];

const fail = (message) => {
  console.error(`::error::${message}`);
  process.exit(1);
};

const lock = readFileSync(new URL("../src-tauri/Cargo.lock", import.meta.url), "utf8");
const version = /name = "tesseract-rs"\r?\nversion = "([^"]+)"/.exec(lock)?.[1];
if (version !== CRATE_VERSION) {
  fail(`Cargo.lock'ta tesseract-rs ${version}, bu betik ${CRATE_VERSION} için: kimlikleri yeni sürüme göre güncelle.`);
}

// build.rs'in baktığı klasör (`get_custom_out_dir`).
const root =
  process.platform === "win32"
    ? join(process.env.APPDATA, "tesseract-rs")
    : join(homedir(), "Library", "Application Support", "tesseract-rs");
// Var olanı doğrulamanın yolu yok: build.rs kaynakları yerinde değiştiriyor.
if (existsSync(root)) {
  fail(`${root} zaten var; içindekiler doğrulanamaz. Doğrulanmışla derlemek için klasörü sil ve yeniden çalıştır.`);
}

function fetchSource(name, repo, commit) {
  const dir = join(root, "third_party", name);
  mkdirSync(dir, { recursive: true });
  const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: ["ignore", "inherit", "inherit"] });
  git("init", "--quiet");
  git("fetch", "--quiet", "--depth", "1", repo, commit);
  // `input`: satır sonları depodaki gibi kalsın. `false` yetmiyor: Tesseract'ın
  // .gitattributes'undaki `text=auto` Windows'ta yine CRLF'ye çevirtiyor.
  git("-c", "core.autocrlf=input", "checkout", "--quiet", commit);
  // Tesseract'ın CMake'i `.git` görürse sürüm numarasını ondan üretmeye kalkıyor.
  rmSync(join(dir, ".git"), { recursive: true, force: true });
  console.log(`${name}: ${commit}`);
}

async function fetchLanguage(file, sha256) {
  const response = await fetch(`${TESSDATA}/${file}`);
  if (!response.ok) throw new Error(`${file} indirilemedi: HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const actual = createHash("sha256").update(bytes).digest("hex");
  if (actual !== sha256) throw new Error(`${file} beklenen dosya değil (SHA-256 ${actual})`);
  const dir = join(root, "tessdata");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, file), bytes);
  console.log(`${file}: ${sha256}`);
}

try {
  for (const source of SOURCES) fetchSource(...source);
  for (const language of LANGUAGES) await fetchLanguage(...language);
} catch (error) {
  // Yarım klasör kalmasın: build.rs yalnız klasörün VARLIĞINA bakıyor.
  rmSync(root, { recursive: true, force: true });
  fail(error.message);
}
