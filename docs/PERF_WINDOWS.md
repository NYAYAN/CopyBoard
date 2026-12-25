# Electron ↔ Tauri performans karşılaştırması (Windows)

Tarih: 2026-09-03. Makine: Windows 11 Pro, 16 mantıksal çekirdek, 1920×1200 tek monitör.
Eski: kurulu Electron v2 (`C:\Program Files\CopyBoard`, Electron 39) ve aynı sürümün kaynaktan
çalıştırılan hâli (main dalı, zamanlama günlükleri eklenmiş). Yeni: `src-tauri` release derlemesi
(debug yalnız `--record-test` için; işaretli). Kısayollar ikisinde de aynı (Alt+9 ekran görüntüsü).

## Sonuç tablosu

| Ölçüm | Electron v2 | Tauri | Yöntem |
|---|---|---|---|
| Açılış → ilk görünür pencere | 1958 ms (ılık), 3034 ms (soğuk) | **359 ms** (release), 1499 ms (debug) | `EnumWindows` + `IsWindowVisible`, 25 ms örnekleme |
| Boşta bellek (süreç ağacı toplamı) | 6 süreç, WS 600–649 MB, Private 334–387 MB | 9 süreç, WS 597 MB, Private 308 MB (release) | `Get-Process` WorkingSet/Private, 12 sn sonra |
| Boşta CPU (10 sn) | %2–8 | %3,4 (release), %4,2 (debug) | `TotalProcessorTime` farkı |
| Ekran görüntüsü: yakalama + PNG (1 monitör) | **239 ms** medyan (getSources 165 + toPNG 74), PNG 313 KB | **32,9 ms** medyan (ilk 44), PNG 803 KB | Electron: `bench-electron.js`; Tauri: `copyboard.exe --shot-test` (12 tur) |
| Ekran görüntüsü: Alt+9 → görüntü ekranda boyandı | **715–915 ms** (medyan ~760) | **169–199 ms** (medyan ~178; kare teslim +112–152) | Uygulama içi `PERF` günlükleri: yakalama başlangıcı → renderer `snip-painted` (rAF sonrası) |
| Video kaydı 1280×720, ultra, mikrofon + sistem sesi | ölçülemedi (yalnız arayüzden başlıyor); MediaRecorder VP9 **yazılım** kodlama, 60 fps, 50 Mbps, renderer'da canvas `drawLoop` | H.264 (Media Foundation, donanım dönüşümleri açık) + AAC, 30 fps, 16 Mbps: **tek çekirdeğin %19'u (toplamın ~%1,2'si), 158 MB sabit**, 37 MB / 20 sn | `--record-test=ultra,20` (debug), 4 sn'de bir WS + CPU |
| Kurulum boyutu | 374 MB | 34 MB exe (+ sistemdeki paylaşılan WebView2) | `du`, dosya boyutu |

## Okuma

- **Ekran görüntüsü**: Electron'da `desktopCapturer.getSources` yerel çözünürlükte ~165 ms, üstüne
  `toPNG` ~75 ms; uçtan uca kullanıcı karartmayı ~0,75 sn sonra görüyor (overlay penceresi hemen
  açılıyor ama saydam; görüntü gelince doluyor). Tauri'de aynı iş `xcap` + `png` ile ~33 ms (7 kat),
  uçtan uca ~180 ms (4 kat; kullanıcı karartmayı yarım saniye daha erken görüyor). Overlay hazır olmadan gösterilmiyor (`visible: false` → `show()`),
  yani Tauri'de "pencere göründü" = "görüntü ekranda".
- **Video**: Electron yolu ekranı `getUserMedia` ile alıp canvas'a kırpıp `MediaRecorder`'a
  veriyor; kodlama VP8/VP9 yazılımda, renderer süreci içinde. Tauri yolu WGC karelerini doğrudan
  Media Foundation H.264 kodlayıcısına yazıyor; ölçülen CPU tek çekirdeğin beşte biri. Electron
  tarafı bu makinede ölçülmedi (kayıt yalnız arayüz akışıyla başlıyor); karşılaştırma mimariden.
  Çıktı biçimi de değişti: webm (VP9) → mp4 (H.264 + AAC), her oynatıcıda açılıyor.
- **Bellek**: Boşta neredeyse eşit. WebView2 de Chromium; Tauri tarafında pencere başına ayrı
  WebView2 süreçleri var (8 adet), Electron'da 6 süreç. Kazanım bellekte değil, açılış ve yakalama
  yollarında.
- **Açılış**: 5 kat hızlı (359 ms ↔ 1958 ms).
- **PNG boyutu**: Tauri'nin PNG'si daha büyük (803 KB ↔ 313 KB): `png` kasası hızlı sıkıştırma
  düzeyinde, Electron `toPNG` daha sıkı sıkıştırıyor. Kare yalnız overlay'e IPC ile gidiyor,
  diske bu hâliyle yazılmıyor; hız tercih edildi.
- Overlay'in her basışta yeniden kurulması 2026-12-24'te kalktı; uçtan uca süre yarıya indi
  (aşağıdaki bölüm).

## 2026-12-24: açılış takılması ve kısayollar

Yukarıdaki 169–199 ms BOŞ makinede ölçülmüştü. Makine çalışırken (derleme, virüs taraması) aynı
açılış saniyelere, bazen dakikalara çıkıyordu; kullanıcı bunu "kısayollar çalışmıyor" diye bildirdi
(CHECKLIST A21).

| Ölçüm (debug, makine kullanılırken) | Eski davranış | Yeni | Yöntem |
|---|---|---|---|
| Kısayol → görüntü ekranda boyandı | 23,9 ve 37,8 sn'lik açılışlar (kullanıcının günlüğü) | **73–123 ms**, medyan ~90 | gerçek tuş, 10 basış, `PERF snip-painted` |
| Overlay hazır (gösterilmeden) | 108–210 ms, beşincisi 4,3 sn, altıncısı 12 sn'de gelmedi | medyan **85 ms**, en uzun 128 | `--overlay-bench=14,350` |
| Basışın ana thread'i tuttuğu süre | webview kurulumu kadar (medyan 356 ms, en uzun 7,5 sn) | **0–4 ms** | aynı |
| Açılıştan ön kurulumun sonuna | 17–40+ sn (`--disable-renderer-backgrounding` olmadan) | **1,9–2,1 sn**, 16 iş parçacıklı yük altında da | günlük damgaları |
| Overlay'in sayfası asılırsa | 8 sn sonra "alınamadı" | **~2,5 sn**'de seçim ekranı (pencere oturum içinde yenileniyor) | sayfası bilerek kilitlenen production kopyası, beş kip (CHECKLIST A27) |

Kare artık sıkıştırılmıyor. PNG'nin süresi ekrandaki görüntüye bağlı: düz masaüstünde ~50 ms,
fotoğraf ya da video varken ~280 ms (1920×1200). Ham kare (9 MB) WebView2'nin özel protokolünden
~110 ms'de geçtiği için kazancı geri alıyordu; paylaşılan bellekle (`PostSharedBufferToScript`)
karenin hazır olmasından ekranda boyanmasına medyan 20 ms.

**Bellek.** Hazır bekleyen iki sayfa (seçim ekranı, hızlı yapıştır) boşta ~90 MB ekliyor: Private
217 → 309 MB (debug, 12. saniye). Kalıcı süreçte bir tuzak daha var: kare tuvale `drawImage` ile
çizilince Chromium onu ekran kartı önbelleğinde tutuyor ve her kare yeni bir görüntü sayılıyor.
Yakalama başına ~9 MB birikiyor, ~40 yakalamada +260 MB'da duruyordu; sayfayı yenilemek, tuvali
küçültmek ya da `ImageBitmap.close()` geri aldırmıyor. `putImageData` ile düz: 25 yakalamada
173 → 198 MB. (Eski akışta pencereyle birlikte süreç de gittiği için görünmüyordu.) Ölçmek için:
`--overlay-bench=40,150` koşarken `--type=gpu-process` sürecinin Private değerini izlemek.

Ölçerken: ekran KAPALIYKEN DWM saniyede ~4 kare birleştiriyor ve tek `BitBlt` ~300 ms bekliyor.
Uzaktan ya da kilitliyken alınan yakalama süreleri bir şey söylemiyor.

## Yöntem notları / tuzaklar

- İki overlay de `WDA_EXCLUDEFROMCAPTURE` ile işaretli; `GetPixel`/`BitBlt` ile ekrandan
  karartmayı yakalamak MÜMKÜN DEĞİL (piksel hiç değişmiyor). O yüzden uçtan uca ölçüm uygulama
  içi günlüklerle: Tauri `capture::begin` anı → `PERF kare teslim +ms` → renderer
  `sendDebugLog('snip-painted')` → `PERF snip-painted +ms` (`copyboard.log`). Electron'da aynı
  noktalar `[PERF]` satırlarıyla stdout'a (kaynaktan, `scratchpad/electron-main` worktree'si,
  `node_modules` junction ile; `electron.exe <worktree>`).
- "İlk görünür pencere" Electron için ADİL DEĞİL: overlay saydam açılıyor (25 ms), görüntü sonra
  geliyor. Yalnız açılış süresinde kullanıldı.
- `--record-test` yalnız debug derlemede var; video CPU'su debug ile ölçüldü. Kare kopyalama
  dışında iş MF/WGC'de (yerel), debug/release farkı küçük.
- Ölçüm sırasında derleme çalıştırma: CPU rekabeti gecikmeyi bozar (ilk denemede yaşandı).
