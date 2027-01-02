# Sürüm Çıkarma

## Ön koşullar

| | |
|---|---|
| Rust | `rustup` (stable) |
| **cmake** | `tesseract-rs` Tesseract + Leptonica'yı kaynaktan derliyor. GitHub Actions imajlarında hazır gelir; yerelde `brew install cmake` ya da [cmake.org](https://cmake.org/download/) |
| Node | 22+ — `npm test` `node --test`'in glob desteğini kullanıyor (Node 21'de geldi; 20'de testler hiç koşmuyor) |
| macOS | 12.3+ SDK (ScreenCaptureKit) |
| Windows | VS 2022 / Build Tools C++ iş yükü + cmake; `scripts\win-env.cmd` ortamı kurar — bkz. [docs/BUILD_WINDOWS.md](docs/BUILD_WINDOWS.md) |

## Yerel yapı

```bash
npm ci
npm run build              # tauri build — dmg + app (macOS), nsis (Windows)
```

Çıktılar: `src-tauri/target/release/bundle/`

Yalnız `.app` (hızlı, imzasız deneme):

```bash
npx tauri build --bundles app
```

## Sürüm yayınlama

1. Sürüm numarasını **beş yerde** güncelle:
   * `package.json` → `version`
   * `package-lock.json` → kökteki ve `packages[""]` içindeki `version`
   * `src-tauri/Cargo.toml` → `[package] version`
   * `src-tauri/Cargo.lock` → `name = "copyboard"` girdisinin `version`'ı
   * `src-tauri/tauri.conf.json` → `version`
2. `CHANGELOG.md`'nin başına `# CopyBoard vX.Y.Z Release Notes` bölümünü yaz, sonuna
   `---` koy. Bu bölüm hem release gövdesi hem de kurulu uygulamanın güncelleme
   diyaloğunda gösterilen not. **Bölüm yoksa yayın durur.**
3. Etiketle ve gönder — önek **`tauri-v`**:

   ```bash
   git tag tauri-v3.2.0
   git push origin tauri-v3.2.0
   ```

   `v*` etiketleri Electron'un `release.yml`'ini tetikler; `tauri-v3.2.0` o desene
   uymuyor, iki yayın akışı birbirine dokunmuyor.

4. CI (`.github/workflows/release-tauri.yml`):
   * etiket ile `tauri.conf.json` sürümü aynı mı — değilse durur;
   * JS ve Rust testleri — bozuk bir sürüm kullanıcıya kendiliğinden kurulacağı için
     testler yayından ÖNCE koşuyor;
   * macOS arm64 (**CopyBoard Dev** ile imzalı, imza ölçülerek doğrulanıyor) ve Windows
     NSIS paketleri;
   * **güncelleme imzası** (`.sig`) ayrı ve boş bir makinede: anahtar, başkalarının kodunu
     derleyen makineye hiç gitmiyor (bkz. [SIGNING.md](SIGNING.md) §1);
   * **paket sınaması**: paketler GitHub'ın Mac ve Windows makinelerinde önceki sürümden
     güncellenip gerçek tuş ve fareyle kullanılıyor. Geçmezse **yayın yapılmaz** — bkz.
     [aşağısı](#paket-sınaması-yayından-önce);
   * `tauri-vX.Y.Z` **ön sürüm** release'i: DMG, `-setup.exe`, `.app.tar.gz`,
     `latest.json`;
   * sabit `tauri-updater` ön sürümündeki `latest.json` güncellenir ve kanalın yeni
     sürümü gösterdiği ölçülür.

   Taslak yok: release doğrudan yayımlanıyor. Kurulu uygulamalar açılıştan 5 sn
   sonra kanalı okuyup güncelleme diyaloğunu açıyor.

## Paket sınaması (yayından önce)

`.github/workflows/test-package.yml`, paketleme ile yayın arasında koşuyor: macOS 26,
macOS 15 ve Windows'ta aynı anda, ~5 dakika. Birim testleri uygulamanın parçalarını
sınıyor; bu, kullanıcının alacağı **paketin kendisini** kullanıyor:

1. Bir önceki yayın kurulur ve açılır. Yeni sürümü kendisi önerir, **Güncelle**'ye
   basılır, yeni sürümle geri gelir. Eski sürüm değiştirilmiyor: sınama makinesinde
   github.com'un yerine, yayınlanacak dosyaları yayınlanacakları adreslerden veren küçük
   bir sunucu geçiyor (`test/e2e/prepare.mjs`).
2. Yeni sürüm kullanılır: hızlı yapıştır (Mac'te tam ekran uygulamada ve ikinci ekranda
   da), ana pencere ve güncellemeden önceki geçmiş, ekran görüntüsü, metin okuma,
   kaydırmalı yakalama, video kaydı ve bildirimi, Windows'ta görev çubuğu düğmesi ve yüzen
   aracın listesinden seçip yazılan yere yapıştırma.
   Kaydedilen her video denetleniyor; kaydırmalı yakalamada panoya kopyalanan resim,
   kaydırılan sayfayla satır satır karşılaştırılıyor (`test/e2e/scroll-page.mjs`).

**Sınanmayanlar:** renk kodu alma, görüntüleyici (çizim, kırpma, karşılaştırma), favoriler
ve notlar, yüzen aracın kalanı (Mac'te hiçbiri), ayarlar, kayıtta ses. Yeşil sonuç
bunlar için bir şey söylemez; sürümde bunlardan biri değiştiyse yayından önce elle
bakılmalı.

**Sonuç** koşunun özet sayfasında (Actions → koşu): düşen denetimler tek tek yazıyor.
Ekran görüntüleri, uygulamanın günlüğü ve ayrıntı koşunun `sinama-…` dosyalarında, 14 gün.

**Geçmezse** hiçbir şey yayınlanmamıştır; sürüm sayfası da oluşmaz:

* *"The job was not acquired by Runner…"*: GitHub boş Mac bulamamış, sınama hiç
  koşmamış. Koşunun sayfasında **Re-run failed jobs**; derleme yinelenmez.
* **Uygulamada hata:** düzelt, commit et, etiketi yeni commit'e taşı:

  ```bash
  git push origin :refs/tags/tauri-vX.Y.Z
  git tag -f tauri-vX.Y.Z && git push origin tauri-vX.Y.Z
  ```

* **Kaydırmalı yakalama "sayfanın son … satırı yok" diyorsa** otomatik kaydırma sayfayı
  kaybetmiştir. Neden kaybettiği günlüğün `PERF kaydırma` satırlarında: `gecikme` sayfanın kaç
  ms geç tepki verdiği, `px/tık` bir tıkın boyu (bu sayfada 40 olmalı), `seek` kayıp sayfanın
  arandığı. Kuralı `src/renderer/scroller/autoscroll.js`'in başında yazıyor. "… satır
  yineleniyor" diyorsa yarım çizilmiş bir kare gözden kaçmıştır (`docs/CHECKLIST.md` C10).
* **Sınama eskimiş:** bir düğmenin kimliği, varsayılan bir kısayol ya da pencerenin
  düzeni bilerek değişti. `test/e2e/` da aynı değişiklikle güncellenir. (Pencere
  boyutları Rust kaynağından okunuyor, onlar kendiliğinden uyar.)

**Etiketlemeden denemek:** derleyip sınar, yayınlamaz. (`gh`, bu depoya yazabilen hesapla
oturum açmış olmalı.)

```bash
gh workflow run release-tauri.yml --ref tauri-migration
```

Yayındaki bir sürümü yeniden sınamak için (derlemez):

```bash
gh workflow run test-package.yml --ref tauri-migration -f surum=3.3.0
```

Betikler makinenin izinlerini, sertifikalarını ve hosts dosyasını değiştirdiği için
GitHub Actions dışında çalışmayı reddediyor.

## Güncelleyici

Kurulu uygulama `tauri.conf.json` → `plugins.updater.endpoints`'teki adresi okuyor:

```
https://github.com/NYAYAN/CopyBoard/releases/download/tauri-updater/latest.json
```

**Neden `releases/latest/…` değil:** bu depoda Electron release'leri de yaşıyor ve
Electron'un `electron-updater`'ı GitHub'ın "Latest" release'ine bakıyor. Tauri
release'i "Latest" olsaydı kurulu Electron uygulamaları orada `latest-mac.yml`'i
bulamayıp güncelleme hatası verirdi. Tauri release'leri bu yüzden **ön sürüm**
(GitHub "Latest"e ön sürümleri saymıyor) ve uygulama sabit `tauri-updater` ön
sürümündeki dosyayı okuyor.

**İmza:** paketler minisign ile imzalanıyor; uygulama `plugins.updater.pubkey` ile
doğrulamadan HİÇBİR paketi kurmuyor. Özel anahtar `~/.tauri/copyboard.key`
(parolasız) ve GitHub secret'ı `TAURI_SIGNING_PRIVATE_KEY` — kurulum
[SIGNING.md](SIGNING.md) §1'de.

> **⚠ Özel anahtarı yedekle** (parola yöneticisi gibi güvenli bir yere). Kaybolursa
> ya da `pubkey` değiştirilirse kurulu uygulamaların hiçbiri bir sonraki sürümü
> doğrulayamaz: herkes bir kez daha elle kurmak zorunda kalır.

**Akış:** diyalog → **Güncelle** → indirme (ilerleme çubuğu) → imza doğrulaması →
"İndirme Tamamlandı" → 3-2-1 geri sayım (**Daha Sonra** ile iptal edilebilir) →

* **macOS:** `.app` paketi yerinde değişiyor, uygulama yeni sürümle yeniden açılıyor.
  Paketler aynı "CopyBoard Dev" sertifikasıyla imzalandığı için Ekran Kaydı ve
  Erişilebilirlik izinleri korunuyor.
* **Windows:** NSIS kurucusu `passive` kipte (yalnız ilerleme çubuğu) çalışıp
  uygulamayı yeniden açıyor.

**Sürüm notları:** diyalog sunulan sürümün notunu (`latest.json` → `notes`) gösteriyor;
"Tüm sürüm notları" bağlantısı büyük bir pencerede CHANGELOG'daki **bütün** sürümleri
açıyor. O liste de aynı dosyadan geliyor: `scripts/release-files.mjs` her sürüm bölümünü
`changelog` alanına (`[{version, notes}]`, en yeniden eskiye) yazıyor — ek istek yok.
Birden çok sürüm atlanıyorsa diyalog bunu söylüyor ve pencerede hepsi "Yeni" görünüyor.
Notlar Markdown; madde devam satırları, tablolar ve `**Başlık.** açıklama` düzeni
destekleniyor (`src/renderer/shared/release-notes.js`, testi `test/release-notes.test.mjs`).

**`createUpdaterArtifacts`** `tauri.conf.json`'da `false` ve CI'da da kapalı: açık
olsaydı `tauri build` özel anahtarı derleyen makinede isterdi. Arşivi ve imzayı CI ayrı
adımlarda yapıyor (bkz. [SIGNING.md](SIGNING.md) §1).

**Dışarıdan gelen kod sabit:** GitHub eylemleri commit kimliğiyle yazılı, OCR motorunun
kaynağı ile dil dosyalarını `scripts/fetch-tesseract.mjs` içeriklerini doğrulayarak
indiriyor. `tesseract-rs` yükseltilince yayın o betikte durur; yeni kimliklerin nasıl
bulunacağı betiğin başında, eylemlerinki `release-tauri.yml`'nin başında yazıyor.

**3.1.x'ten geçiş:** 3.1.x'te `pubkey` boştu ve güncelleyici çalışmıyordu; 3.2.0 bir
kez elle kurulur, sonrası uygulamanın içinden gelir.

### Güncellemeyi yerelde uçtan uca sınamak

```bash
bash scripts/qa-update-e2e.sh
```

GitHub'a hiçbir şey yüklemeden zinciri gerçek paketlerle koşturur: eski sürüm (hata
ayıklama derlemesi) yerel bir `latest.json`'ı okuyor, yeni sürümü indirip imzasını
DOĞRULUYOR, `.app`'i yerinde değiştiriyor ve yeniden başlıyor. Betik sonunda yeni
sürümün koştuğunu, paketin sürümünü, kök iznini (0755) ve imza gereksiniminin
değişmediğini ölçer; kendi oluşturduğu her şeyi siler.

Test paketleri **ayrı ad ve kimlikle** derleniyor (`CopyBoardUpdateTest`,
`…copyboard.updatetest`). Bu şart: paketli uygulama her açılışta
`~/Library/LaunchAgents/<ürün adı>.plist`'i yeniden yazıyor ya da siliyor
(`sync_autostart`) — `CopyBoard` adıyla açılan bir test kopyası kullanıcının oturum
açma öğesini test yoluna çevirirdi. Ayrı kimlik de verinin ve tek-örnek soketinin
kurulu uygulamayla karışmamasını sağlıyor.

## Günlük dosyası

Kullanıcıdan sorun kaydı isterken:

* macOS: `~/Library/Logs/com.nurullahyayan.copyboard.tauri/copyboard.log`
* Windows: `%LOCALAPPDATA%\com.nurullahyayan.copyboard.tauri\logs\copyboard.log`

Dosya 4 MB'a kadar büyür, dolunca sıfırlanır; renderer'ın `console.warn/error`
çıktıları da buraya düşer.

## v2 (Electron) → v3 (Tauri) geçişi

`electron-updater` Tauri paketini kuramaz. Geçiş **elle indirme** ile yapılıyor:
v2.12.1, güncelleme diyaloğunu "yeni altyapı, bir kez elle indirin" mesajıyla
GitHub release'e yönlendirecek şekilde çıkarılır.

Kullanıcı verisi ilk açılışta **kopyalanıyor** (taşınmıyor): Electron'un
`~/Library/Application Support/copyboard` dizini olduğu yerde kalıyor, yani
v2'ye geri dönüş her an mümkün.
