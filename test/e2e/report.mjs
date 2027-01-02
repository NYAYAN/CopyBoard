#!/usr/bin/env node
// Paket sınamasının sonucunu koşunun özet sayfasına yazar. Düşen denetim varsa ya da sınama
// sonuna varmadıysa işi düşürür; yayın işi buna bağlı.
//
// Kullanım: node test/e2e/report.mjs <ad> <sonuç klasörü>
// Girdi:    <sonuç>/results.json, `[{ "ok": true, "what": "…" }]` (sürücüler en sonda yazıyor)

import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const [name, dir] = process.argv.slice(2);
const file = join(dir, "results.json");
const { E2E_OLD: from, E2E_NEW: to, GITHUB_STEP_SUMMARY: summary } = process.env;

/** Özet sayfasına ve günlüğe. */
function write(text) {
  console.log(text);
  if (summary) appendFileSync(summary, `${text}\n`);
}

if (!existsSync(file)) {
  write(`### ✗ ${name}: sınama sonuna varamadı`);
  write("Nerede kaldığı bu işin günlüğünde; varsa ekran görüntüleri koşunun dosyalarında.");
  console.log(`::error title=${name}::Sınama sonuna varamadı`);
  process.exit(1);
}

const checks = JSON.parse(readFileSync(file, "utf8"));
const failed = checks.filter((c) => !c.ok);
const update = from && to ? ` (${from} → ${to})` : "";
if (failed.length === 0 && checks.length > 0) {
  write(`### ✓ ${name}${update}: ${checks.length} denetimin hepsi geçti`);
} else {
  write(`### ✗ ${name}${update}: ${checks.length} denetimin ${failed.length} tanesi düştü`);
  for (const c of failed) {
    write(`- ${c.what}`);
    console.log(`::error title=${name}::${c.what}`);
  }
  write("\nEkran görüntüleri ve uygulamanın günlüğü bu koşunun dosyalarında.");
}
write(`\n<details><summary>Bütün denetimler</summary>\n\n${checks.map((c) => `- ${c.ok ? "✓" : "✗"} ${c.what}`).join("\n")}\n\n</details>`);
process.exitCode = failed.length > 0 || checks.length === 0 ? 1 : 0;
