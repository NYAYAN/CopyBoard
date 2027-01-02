# Tasarım çalışması: kararlar ve notlar

CopyBoard'un **Rust (Tauri) sürümü** için. Taban `ab601f1` (3.3.1), dal `claude/redesign-8f793c`.
Tasarım gerçek sayfaların içinde; ayrı taslak yok. `tauri-migration` dalında (`1fbcf95`), 3.4.0 ile çıktı; boyutlandırma ve çizimler listesi 3.5.0 ile.

## Bakmak için

```
node docs/redesign/serve.mjs
```

Adres `http://localhost:4178`. Derleme ve paket istemiyor. Bütün ekranların 112 durumu canlı duruyor;
üstten önce/sonra, tema, arkadaki görüntü, dil ve ölçek değişiyor. Bir kareye tıklayınca büyüyor ve
içinde gerçekten tıklayıp sürükleyebiliyorsun. Pano, dosya ve kayıt sahte. `.claude/launch.json`
aynı sayfayı Claude uygulamasının tarayıcı bölmesinde açmak için; istemezsen silinebilir. Uygulamanın
açtığı sunucu yarım saat boşta kalınca kapanıyor; komutu kendi terminalinde çalıştırırsan açık kalır.

## Resim aracı ve çizim araçları

2027-01-01'de araçların altta durduğu yerleşimi beğendin, "ileri al" ile açılır kalınlık listesini istedin; ardından
araçların sola yapışık durmasını. Hepsi uygulamanın kendi sayfalarında, önizlemede ayrı bir taklidi yok.

**Görüntüleyicide neyin yeri neresi**

- **Sol kenar: çizim araçları, hep açık.** Yukarıdan aşağı: boş el (ok işareti) · çizimler listesi (çanta) · kalem, fosforlu kalem, kare, yuvarlak, ok, metin, numara, bulanıklaştır · renkler · kalınlık · geri al, ileri al. "Çiz" düğmesi kalktı.
- **Üst satır** iş sırasıyla: bilgi · Kırp, Metin oku, "…" · Kopyala, Kaydet · pencere düğmeleri.
- "…" içinde seyrek işler: Karşılaştır, Döndür, Renk kodu al, Üstte tut, Değişiklikleri temizle, Klasörde Göster; en altta ayrı ve kırmızı Sil. Sil artık önce soruyor.
- **Alt satır:** küçük resimler, sağ ucunda yakınlaştırma. Çizerken de duruyor. Kırparken ve renk kodu alırken yerine ne yapacağını söyleyen yazı ile "Bitti" geliyor.
- Pencere yeterince yüksekse (692 piksel) renkler açık duruyor; değilse renk düğmesinden sağa doğru açılıyor. Çok alçak pencerede (555 piksel ve altı) araçlar iki sütun.
- Görüntüleyici 82 piksele kadar daha geniş açılıyor ki araçlar resimden yer almasın; resim eskisi kadar büyük.
- Dar pencerede önce tarih, sonra düğmelerin yazısı gidiyor. Düğmenin kendisi ve Kopyala'nın yazısı hep duruyor.

**Nasıl davranıyor**

- Araca basınca çizim başlıyor. Aynı araca yeniden basmak, oka basmak ya da Esc aracı bırakıyor.
- Renk ya da kalınlık seçince son kullandığın araç da eline geliyor.
- Elin boşken bir çizime basınca seçiliyor: taşınıyor, rengi ve kalınlığı değişiyor, Delete siliyor. Resmin başka yerine tıklamak yakınlaştırıyor. Kare ve yuvarlak çizgisinden tutuluyor, içi boş sayılıyor.
- Seçili çizim tutamaklarından boyutlanıyor; karşı kenar yerinde kalıyor, çizginin kalınlığı değişmiyor. Kare, yuvarlak, kalem ve bulanık alan köşesinden ve kenarından (Shift oranı koruyor), ok iki ucundan, düz çizgi iki başından, metin ile numara köşesinden ve bütün olarak. Boyu elle değiştirilen numaradan sonra gelen numara da o boyda; raydan boy seçince biter.
- Çanta, resimdeki çizimleri en üstteki başta olmak üzere listeliyor; üstündeki sayı kaç tane olduğu. Satırın üstüne gelince resimde o çizim çerçeveleniyor, tıklayınca seçiliyor, × siliyor.
- Kırpınca tümüyle dışarıda kalan çizim de gidiyor; geri al getiriyor.
- Sağ tıkta tarayıcının kendi menüsü (Yenile, Resmi farklı kaydet…) hiçbir pencerede çıkmıyor; yazı kutusunda ve seçili yazıda duruyor (`shared/api-tauri.js`).
- Araç elindeyken alttaki şeritten başka resme geçebiliyorsun: araç elinde kalıyor, her resmin çizimi kendinde duruyor.
- Dokunmatik ekranda parmakla da çiziliyor.

**Seçim ekranıyla ortak olanlar**

- **Geri al ve İleri al:** düğmeyle, ya da `Ctrl+Z` ile `Ctrl+Y` / `Ctrl+Shift+Z` (Mac'te Cmd). Yeni bir şey çizince ileri alınacaklar siliniyor. Görüntüleyicide sınır yok; seçim ekranında son 10 adım, çok büyük ekranda bellek yüzünden daha az (eskiden de öyleydi).
- **Kalınlık listesi:** İnce, Orta, Kalın, Çok kalın; her satırda çizginin kendisi görünüyor. Metin aracında aynı liste harf boyunu seçtiriyor.
- Renk ve kalınlık sonraki açılışta da duruyor.
- Metin kutusu açıkken renk ya da boy değişirse yazdığın da hemen değişiyor.
- Açık listenin dışına basınca yalnız liste kapanıyor; resme yanlışlıkla çizilmiyor, yeni seçim başlamıyor.
- Bulanıklaştırma ikisinde de kareli; altında kalan çizimi de gizliyor.

**Yalnız görüntüleyicide:** çizileni seçip taşıma, boyutlandırma, silme · çizimler listesi · fosforlu kalem · numara (1, 2, 3) · kırpma · döndürme · renk kodu alma · resimdeki yazıyı kopyalama · araç tuşları (1–9).

**Rust tarafı:** Kaydet ile Üstte tut için iki komut yazıldı (`viewer_save_image`, `viewer_set_on_top`), pencerenin genişliği değişti (`windows/viewer.rs`, `CHROME_W`). Üçü de gerçek uygulamada denendi (docs/CHECKLIST.md A52). Kalan her şey sayfa kodu.

**Önerip yazmadıklarım:** çerçeve ve arka plan, resmi küçültüp büyütme, kırpma oranı, resmi başka programa sürükleyip bırakma.

## Kaydırmalı yakalama neden yukarı gitti

Bildirdiğin durum bir arıza değil, ekranda söylenmeyen bir davranıştı. Sayfa aşağı kaymıyorsa (büyük olasılıkla
en altındaydın) araç yukarı doğru topluyor ve resmi doğru sırayla birleştiriyor; seninki eksiksiz. Artık
göstergede "Sayfanın sonundasınız, yukarı kaydırılıyor" yazıyor.

## Karar verdiklerin

2027-01-01'de önizlemeye bakıp "tamam bu iyi" dedin; önerdiklerim kaldı ve uygulamanın kodunda. Ötekilerin
görünüşü `kit/options.css` içinde, yalnız önizlemede.

| Konu | Koddaki | Ötekiler | Değişirse |
|---|---|---|---|
| Seçim çerçevesi | Mor çizgi, dışında beyaz ışık | Beyaz çizgi ve koyu ışık · ince çizgi, kalın köşeler | `tokens.css` içinde üç renk; köşeli olanda tutamaklar da |
| Çerçevenin kalınlığı | 2 piksel | 1 · 3 piksel | `--capture-line-width` |
| Büyüteç ve koordinat | İmlecin yanında kart | Yuvarlak mercek · köşede sabit | `snipper.css` |
| Araç çubuğu | Tek çubuk, renkler ve kalınlık açılır | Renkler hep açık (170 piksel uzun) · iki çubuk | `snipper.css`; iki çubukta yerleşim kodu da yazılacak |

## Ortak değerler (`src/renderer/shared/`)

- **`tokens.css`**
  - `--capture-*`: kullanıcının resmi üstüne çizilenler (karartma, çerçeve, tutamak, ölçü etiketi, kayıt kırmızısı). Temaya uymaz, çünkü resmin teması yok.
  - `--overlay-*`: bizim çubuk ve ipuçlarımız. Temaya uyar.
  - `--accent-solid`, `--danger-solid`: üstünde beyaz yazı olan dolgular.
  - `--tool-size` (32), `--tool-icon` (18), `--ctl-h` (30), `--ctl-h-lg` (36): düğme ve kutu boyları.
  - `--shadow-card`, `--shadow-card-sm`, `--bg-glass`: çerçevesiz pencereler (bildirim, yüzen araç, hızlı yapıştır).
- **`tools.css`**: araç düğmeleri, açılan panel (renkler, kalınlık) ve tutamaklar. Seçim ekranı, video, kaydırmalı yakalama ve resim düzenleyici aynısını kullanıyor.
- **`capture.css`**: ipucu, araç çubuğu, seçim çerçevesi, ölçü etiketi. Eskiden dört sayfada dört kopyaydı.
- **`capture-ui.js`**: CSS'in bilemediği yerleşim. Çerçeve ekran kenarında içeri giriyor; ölçü etiketi ekranda kalan ve çubuğun örtmediği ilk yere geçiyor. Açılan panelin ve kareli bulanıklaştırmanın kodu da burada, iki ekran aynısını kullanıyor.

## Kararlar

- **Dolu renk yalnız ana düğmede** (Kopyala, Başlat, Kaydı Başlat). Seçili araç dolu değil, mor tonlu; göz ana düğmeyi kaybetmiyor.
- **Resmin üstündeki her işaret iki tonlu**: içte çizgi, dışta ışık. Altta ne olursa olsun biri seçiliyor. Eski beyaz çerçeve beyaz sayfada kayboluyordu.
- **Çerçeve alanın dışından geçiyor**: içinde gördüğün, resme giren alanın tam kendisi.
- **Seçim ekranı açılışta hafif kararıyor.** Eskiden hiç kararmıyordu; aracın açıldığı belli olmuyordu. Renk kodu alırken karartma yok, çünkü gerçek rengi görmen gerekiyor.
- **Büyüteç iki kat yakın gösteriyor**, ortadaki piksel kare içinde. Renk kodu, renk örneği ve koordinat ayrı satırlarda.
- **Renkler ve kalınlık düğmesinden açılıyor**, seçince kapanıyor: seçim ekranında çubuğun altında (yer yoksa üstünde), görüntüleyicide sağında. Düğmelerin yeri değişmiyor.
- **İpucunun başında aracın simgesi var.** Dört araç da kısayolla açılıyor ve ilk anda birbirine benziyordu.
- **Ayar satırı**: ad ve kontrol üstte, açıklama altta tam genişlikte.
- **Yüzen araç**: 12 hazır rengin 6'sında simge koyu çiziliyor (beyazı zor seçiliyordu); gölge pencerenin içinde bitiyor.
- **Önceki kararların duruyor**: metin kutusunun küçük onay düğmeleri dışarıda, Enter yeni satır, video çerçevesi ince.
- Paket sınamasının kullandığı düğme kimlikleri değişmedi. Pencerelerden yalnız görüntüleyicininki değişti (82 piksele kadar daha geniş); paket sınaması ona bakmıyor. `color-mix()` kullanılmıyor (Safari 16.2 istiyor, tabanımız 15).

## Ölçümler

Görünmeyen Edge ile; 2 tema, 2 dil, 3 ölçek (%100, 150, 200). Aynı araç iki sürümde de çalıştı.

| | Önce | Sonra |
|---|---|---|
| Taşan, kesilen ya da üst üste binen yer (109 durum, 1.308 ölçüm; çizimler listesiyle 112 durum, 1.340 ölçüm) | 42 | 0 |
| Bembeyaz ve simsiyah üstünde zor okunan yazı ve simge (43 durum) | 21 | 0 |
| O çubuklardaki en düşük yazı kontrastı (sınır 4,5) | 3,74 | 4,98 |

Ayrıca 13.500 farklı seçim biçiminde (kenarda, dar, uzun, küçücük) etiket, çubuk ve ipucu birbirine değmiyor,
ekrandan çıkmıyor. Üç noktayla kısalan tek şey panodaki metinler. `npm test`: 155 sınamanın 155'i geçiyor.

Çizim araçları gerçek fare, tuş ve dokunma olaylarıyla denendi: görüntüleyicide 187, seçim ekranında 39 kontrol,
hepsi geçti; boyutlandırma ve çizimler listesi için 98 kontrol daha. Görüntüleyicinin üst satırı 480 ile 1100 piksel arasındaki hiçbir ende kesilmiyor. Yazdığın metin ile resme işlenen metin dört boyda da aynı yerde (fark en çok 1 piksel).

Yinelemek için, her biri bir dakika kadar:

```
node docs/redesign/measure.mjs only=snipper,color,recorder,scroller,ocr
node docs/redesign/measure.mjs only=viewer,main,quickpaste,widget,toast,update,notes
node docs/redesign/measure.mjs contrast
```

## Bu klasör

README'nin resimleri de buradan çekiliyor (`npm run screenshots`, `scripts/capture-screens.mjs`): klasör silinirse o betik de çalışmaz. Uygulamanın kendisi buradan hiçbir şey kullanmıyor.

## Denenmedi

- Mac'te (Safari motorunda) bakılmadı. Windows'ta gerçek uygulamadaki denemesi: docs/CHECKLIST.md A52.

## Gördüm, dokunmadım

- Kaydırmalı yakalama kendisi kaydırdığı hâlde ipucu "kaydırın" diyor.
- İngilizcede Türkçe kalanlar: hata metni içeren bildirimler (Rust'ta kuruluyor), sürüm notlarının içeriği, resim düzenleyicide tarih ve boyut, "Sistem varsayılanı (…)", Ayarlar'daki macOS parola notu.
- Video yokken klasör ve oynat düğmeleri basılabiliyor.
- Onay penceresi, odak kırmızı "Sil" düğmesindeyken açılıyor.
- Güncelleme penceresi indirirken de "Güncelleme hazır" diyor.
- Video çubuğunda "Tam Ekran Seç", seçim ekranında "Tüm ekran" yazıyor; biri seçilmeli.
