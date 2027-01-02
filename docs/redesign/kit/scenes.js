// Önizlemenin kataloğu: hangi sayfa, hangi durumda açılacak. Galeri, sürücü (drive.js) ve
// ölçüm betiği (measure.mjs) aynı listeyi okuyor; yeni bir durum buraya bir satır.
//
//   view    'screen': tam ekran yakalama penceresi (boyu ölçeğe göre) · [en, boy]: pencere
//   crop    karede gösterilen parça, mantıksal piksel; yoksa pencerenin tamamı
//   focus   parçanın ortalanacağı öğeler (CSS seçicisi)
//   each    aynı durum her renk için bir kez
//
// `options`: kararı verilmiş seçenekler. Seçilen (`pick`) uygulamanın kodunda olan; ötekilerin
// görünüşü options.css'te.
(function (root) {
    'use strict';

    const S = 'screen';
    const sections = [
        {
            id: 'snipper', title: 'Ekran görüntüsü', page: 'snipper/snipper.html', view: S,
            about: 'Alan seçme, çizim araçları, metin kutusu.',
            scenes: [
                { id: 'empty', title: 'Açılış', crop: [760, 260], focus: '.instruction' },
                { id: 'aim', title: 'Nişan alırken: büyüteç', crop: [560, 380], focus: '.loupe, .kit-point' },
                { id: 'dragging', title: 'Alan sürüklenirken', crop: [760, 540], focus: '#dimensions-label, #selection-box, .loupe' },
                { id: 'selected', title: 'Alan seçildi', crop: [760, 520], focus: '#selection-box, #toolbar' },
                { id: 'draw', title: 'Çizim araçları', crop: [820, 540], focus: '#selection-box, #toolbar' },
                { id: 'palette', title: 'Renkler açık', crop: [760, 300], focus: '#toolbar' },
                { id: 'paletteup', title: 'Renkler açık, altta yer yok', crop: [760, 300], focus: '#toolbar' },
                { id: 'widths', title: 'Kalınlık listesi', crop: [760, 380], focus: '#toolbar' },
                { id: 'widthsup', title: 'Kalınlık listesi, altta yer yok', crop: [760, 380], focus: '#toolbar' },
                { id: 'text', title: 'Metin kutusu', crop: [760, 520], focus: '#selection-box, #toolbar' },
                { id: 'tip', title: 'Araç ipucu', crop: [620, 240], focus: '#toolbar' },
                { id: 'top', title: 'Seçim üst kenara dayalı', crop: [760, 380], focus: '#selection-box, #toolbar' },
                { id: 'small', title: 'Küçücük seçim', crop: [620, 300], focus: '#selection-box, #toolbar' },
                { id: 'bottom', title: 'Seçim alt kenara dayalı', crop: [760, 420], focus: '#selection-box, #toolbar' },
                { id: 'tall', title: 'Seçim boydan boya', whole: true, crop: [900, 560], focus: '#selection-box, #toolbar' },
                { id: 'full', title: 'Bütün ekran seçili', whole: true, crop: [900, 560], focus: '#toolbar' }
            ]
        },
        {
            id: 'color', title: 'Renk kodu alma', page: 'snipper/snipper.html', view: S,
            about: 'Büyüteç, koordinat, renk kodu.',
            scenes: [
                { id: 'color', title: 'Renk seçerken', crop: [560, 380], focus: '.loupe, .kit-point' },
                { id: 'color-corner', title: 'Ekranın köşesinde', crop: [560, 340], focus: '.loupe, .kit-point' },
                { id: 'color-copied', title: 'C ile kopyalandı', crop: [560, 380], focus: '.loupe, .kit-point' }
            ]
        },
        {
            id: 'recorder', title: 'Video', page: 'recorder/recorder.html', view: S,
            about: 'Bölge seçimi, kayıt çubuğu, kayıt sürerken.',
            scenes: [
                { id: 'hint', title: 'Açılış (birden çok ekran)', crop: [900, 260], focus: '.instruction' },
                { id: 'ready', title: 'Bölge hazır', whole: true, crop: [960, 600], focus: '#selection-box, #recorder-toolbar' },
                { id: 'bar', title: 'Kayıt çubuğu, sesler açık', crop: [900, 180], focus: '#recorder-toolbar' },
                { id: 'dragging', title: 'Bölge sürüklenirken', crop: [760, 460], focus: '#selection-box' },
                { id: 'tall', title: 'Bölge boydan boya', whole: true, crop: [960, 600], focus: '#selection-box, #recorder-toolbar' },
                { id: 'recording', title: 'Kayıt sürüyor', whole: true, crop: [960, 600], focus: '#selection-box, #recorder-toolbar' },
                { id: 'recbar', title: 'Kayıt çubuğu, kayıtta', crop: [520, 160], focus: '#recorder-toolbar' },
                { id: 'micdrop', title: 'Mikrofon alınamadı', crop: [620, 200], focus: '#recorder-toolbar' },
                { id: 'preparing', title: 'Video hazırlanıyor', crop: [620, 200], focus: '.instruction' }
            ]
        },
        {
            id: 'scroller', title: 'Kaydırmalı yakalama', page: 'scroller/scroller.html', view: S,
            about: 'Bölge, ilerleme, uyarılar, sonuç.',
            scenes: [
                { id: 'empty', title: 'Açılış', crop: [760, 200], focus: '#instruction' },
                { id: 'selected', title: 'Bölge seçildi', crop: [760, 690], focus: '#instruction, #selection-box, .toolbar' },
                { id: 'tall', title: 'Boydan boya bölge', whole: true, crop: [900, 560], focus: '#selection-box, .toolbar' },
                { id: 'toosmall', title: 'Bölge çok küçük', crop: [760, 200], focus: '#instruction' },
                { id: 'capture', title: 'Yakalanıyor', crop: [760, 690], focus: '#selection-box, .toolbar, #hud' },
                { id: 'upward', title: 'Sayfanın sonundan başlayınca', crop: [760, 690], focus: '#selection-box, .toolbar, #hud' },
                { id: 'fast', title: 'Uyarı: yavaşla', crop: [760, 690], focus: '#selection-box, .toolbar, #hud' },
                { id: 'lost', title: 'Uyarı: çok hızlı', crop: [760, 690], focus: '#selection-box, .toolbar, #hud' },
                { id: 'talllost', title: 'Uyarı, bölge boydan boya', whole: true, crop: [900, 560], focus: '#selection-box, .toolbar, #hud' },
                { id: 'ending', title: 'Bitiriliyor', crop: [760, 690], focus: '#selection-box, .toolbar, #hud' },
                { id: 'review', title: 'Sonuç', whole: true, crop: [900, 560], focus: '#preview, .toolbar' },
                { id: 'reviewwarn', title: 'Sonuç, uyarıyla', crop: [760, 690], focus: '#preview, .toolbar' },
                { id: 'live', title: 'Canlı: Başlat’a bas, sayfa kaysın', crop: [760, 690], focus: '#instruction, #selection-box, .toolbar', live: true }
            ]
        },
        {
            id: 'ocr', title: 'Metin okuma', page: 'ocr/ocr.html', view: S,
            about: 'Yazıyı resimden alma.',
            scenes: [
                { id: 'empty', title: 'Açılış', crop: [760, 240], focus: '.instruction' },
                { id: 'dragging', title: 'Alan sürüklenirken', crop: [760, 400], focus: '#selection-box' }
            ]
        },
        {
            id: 'viewer', title: 'Resim görüntüleme ve düzenleme', page: 'viewer/viewer.html', view: [1100, 720],
            about: 'Çizim araçları sol kenarda, hep açık: araç, renk ve kalınlık oradan. Kırpma, karşılaştırma.',
            scenes: [
                { id: 'view', title: 'Resim' },
                { id: 'draw', title: 'Çizim' },
                { id: 'widths', title: 'Kalınlık listesi' },
                { id: 'select', title: 'Çizimi seçip taşıma ve boyutlandırma' },
                { id: 'marks', title: 'Çizimler listesi' },
                { id: 'nomarks', title: 'Çizimler listesi, boş', view: [480, 420] },
                { id: 'text', title: 'Metin yazarken' },
                { id: 'crop', title: 'Kırpma' },
                { id: 'menu', title: '“…” menüsü' },
                { id: 'color', title: 'Renk kodu alma' },
                { id: 'ask', title: 'Silmeden önce' },
                { id: 'pick', title: 'Karşılaştırma: seçim' },
                { id: 'grid', title: 'Karşılaştırma' },
                { id: 'narrow', title: 'Dar pencere', view: [480, 420] },
                { id: 'narrowmenu', title: 'Dar pencere, menü açık', view: [480, 420] },
                { id: 'narrowdraw', title: 'Dar pencerede çizim', view: [480, 420] },
                { id: 'narrowinks', title: 'Dar pencerede renkler', view: [480, 420] },
                { id: 'tallnarrow', title: 'Dar ve yüksek pencere', view: [480, 720] },
                { id: 'middle', title: 'Orta boy pencerede renkler', view: [800, 600] },
                { id: 'low', title: 'En alçak pencere, menü açık', view: [480, 320] },
                { id: 'lowwidths', title: 'En alçak pencerede kalınlık', view: [480, 320] },
                { id: 'lowmarks', title: 'En alçak pencerede çizimler listesi', view: [480, 320] }
            ]
        },
        {
            id: 'main', title: 'Ana pencere', page: 'main-window/index.html', view: [350, 550],
            about: 'Liste, favoriler, galeriler, ayarlar.',
            scenes: [
                { id: 'list', title: 'Geçmiş' },
                { id: 'favorites', title: 'Favoriler' },
                { id: 'search', title: 'Arama' },
                { id: 'noresult', title: 'Sonuç yok' },
                { id: 'empty', title: 'Boş liste' },
                { id: 'gallery', title: 'Ekran görüntüleri' },
                { id: 'gallery-single', title: 'Ekran görüntüleri, tek sütun' },
                { id: 'gallery-empty', title: 'Ekran görüntüsü yok' },
                { id: 'videos', title: 'Videolar' },
                { id: 'videos-single', title: 'Videolar, tek sütun' },
                { id: 'videos-empty', title: 'Video yok' },
                { id: 'settings', title: 'Ayarlar' },
                { id: 'set-appearance', title: 'Ayarlar: görünüm' },
                { id: 'set-clipboard', title: 'Ayarlar: pano' },
                { id: 'set-shortcuts', title: 'Ayarlar: kısayollar' },
                { id: 'set-widget', title: 'Ayarlar: yüzen araç' },
                { id: 'set-color', title: 'Renk seçici' },
                { id: 'set-video', title: 'Ayarlar: video' },
                { id: 'set-general', title: 'Ayarlar: genel' },
                { id: 'set-about', title: 'Ayarlar: hakkında' },
                { id: 'confirm', title: 'Onay penceresi' },
                { id: 'note', title: 'Not' },
                { id: 'noteedit', title: 'Not düzenleme' }
            ]
        },
        {
            id: 'quickpaste', title: 'Hızlı yapıştır', page: 'quickpaste/quickpaste.html', view: [300, 380], glass: true,
            about: 'İmlecin yanında açılan liste.',
            scenes: [{ id: 'full', title: 'Dolu' }, { id: 'empty', title: 'Boş' }]
        },
        {
            id: 'widget', title: 'Yüzen araç', page: 'widget/widget.html', view: [418, 404], glass: true,
            about: 'Ekranın kenarında duran düğme.',
            scenes: [
                { id: 'closed', title: 'Kapalı', view: [68, 68] },
                { id: 'open', title: 'Açık', view: [418, 404] },
                { id: 'tip', title: 'Düğme adı', view: [418, 404] },
                { id: 'panel', title: 'Panel: geçmiş', view: [418, 420] },
                { id: 'actions', title: 'Panel: satır düğmeleri', view: [418, 420] },
                { id: 'undo', title: 'Panel: silineni geri alma', view: [418, 420] },
                { id: 'favorites', title: 'Panel: favoriler', view: [418, 420] },
                { id: 'empty', title: 'Panel: boş', view: [418, 420] },
                { id: 'left', title: 'Solda, açık', view: [418, 420] },
                { id: 'transparent', title: 'Saydam', view: [68, 68] },
                { id: 'colors', title: 'Hazır 12 renk', view: [68, 68], each: '#8957e5 #6366f1 #0ea5e9 #06b6d4 #10b981 #84cc16 #eab308 #f97316 #ef4444 #ec4899 #a855f7 #64748b'.split(' ') }
            ]
        },
        {
            id: 'toast', title: 'Bildirim', page: 'toast/toast.html', view: [320, 100], glass: true,
            about: 'Köşede kısa süre görünen kart.',
            scenes: [
                { id: 'success', title: 'Başarılı' },
                { id: 'info', title: 'Bilgi', view: [320, 120] },
                { id: 'warning', title: 'Uyarı' },
                { id: 'error', title: 'Hata', view: [320, 140] },
                { id: 'video', title: 'Video kaydedildi', view: [320, 210] }
            ]
        },
        {
            id: 'update', title: 'Güncelleme', page: 'update/update-dialog.html', view: [380, 500], glass: true,
            about: 'Yeni sürüm penceresi.',
            scenes: [
                { id: 'available', title: 'Yeni sürüm var' },
                { id: 'downloading', title: 'İndiriliyor' },
                { id: 'ready', title: 'Kurulmaya hazır' },
                { id: 'error', title: 'Hata' }
            ]
        },
        {
            id: 'notes', title: 'Sürüm notları', page: 'release-notes/release-notes.html', view: [760, 580],
            about: 'Bütün sürümlerin listesi.',
            scenes: [{ id: 'notes', title: 'Sürüm notları' }, { id: 'notes-small', title: 'En küçük boy', view: [560, 400] }]
        }
    ];

    // `crop`: karenin gösterdiği alan; yer darsa `least` enine kadar dar kesilir, sonra küçülür.
    // `narrow`: bir karenin inebileceği en; altına düşerse yan yana duranlar azalır.
    // Hepsine karar verildi: `pick` olan uygulamanın kodunda, ötekilerin hiçbiri değil.
    const options = [
        {
            id: 'frame', title: 'Seçim çerçevesi', section: 'snipper', scene: 'selected', crop: [420, 270], least: 150, narrow: 190, focus: '.resize-handle.nw', at: [0.2, 0.3],
            about: 'Yakalama ekranlarının hepsinde ve resim düzenleyicinin kırpma aracında.',
            values: [
                { id: 'halo', title: 'Mor çizgi, beyaz ışık', note: 'Her zeminde görünüyor, uygulamanın rengini taşıyor.', pick: true },
                { id: 'white', title: 'Beyaz çizgi, koyu ışık', note: 'Windows ve macOS araçlarına en yakın olan.' },
                { id: 'corners', title: 'İnce çizgi, kalın köşeler', note: 'Resmi en az örten. Küçük seçimde köşeler birbirine yaklaşıyor.' }
            ]
        },
        {
            id: 'line', title: 'Çerçevenin kalınlığı', section: 'snipper', scene: 'selected', crop: [420, 270], least: 150, narrow: 190, focus: '.resize-handle.nw', at: [0.2, 0.3],
            about: 'Işık payı hepsinde 1 piksel.',
            values: [
                { id: '1', title: '1 piksel', note: 'Karışık zeminde zor seçiliyor.' },
                { id: '2', title: '2 piksel', note: 'Video çerçevesinde istediğin incelik.', pick: true },
                { id: '3', title: '3 piksel', note: 'En kolay görülen, en kaba duran.' }
            ]
        },
        {
            id: 'loupe', title: 'Büyüteç ve koordinat', section: 'snipper', scene: 'aim', crop: [420, 330], least: 220, narrow: 190, focus: '.loupe, .kit-point',
            about: 'Alan seçmeden önce ve renk kodu alırken.',
            values: [
                { id: 'card', title: 'İmlecin yanında kart', note: 'Göz imleçten ayrılmıyor; kenara gelince öbür yana geçiyor.', pick: true },
                { id: 'round', title: 'Yuvarlak mercek', note: 'Aynı yerde, biraz daha az piksel gösteriyor.' },
                { id: 'corner', title: 'Köşede sabit', note: 'Hedefin çevresi açık kalıyor ama göz gidip geliyor.', whole: true }
            ]
        },
        {
            id: 'bar', title: 'Araç çubuğunun düzeni', section: 'snipper', scene: 'draw', crop: [750, 430], least: 750, narrow: 480, focus: '#toolbar', at: [0.5, 0.86],
            about: 'Seçim ekranındaki çizim araçları.',
            values: [
                { id: 'pop', title: 'Tek çubuk, renkler açılır', note: 'En kısa çubuk; düğmelerin yeri hiç değişmiyor.', pick: true },
                { id: 'open', title: 'Renkler hep açık', note: 'Renk tek tıkla değişiyor, çubuk 170 piksel uzuyor.' },
                { id: 'split', title: 'İki çubuk', note: 'Araçlar sağda dikey. Seçimin sağında yer istiyor; seçersen kenardaki yerleşimi ayrıca yazacağım.' }
            ]
        }
    ];

    // Yakalama pencerelerinin boyu: 1920x1200 bir ekranın o ölçekteki mantıksal alanı
    // (%100 için bir dizüstü boyu; o genişlikte her şey zaten rahat sığıyor).
    const SCREEN = { 1: [1280, 800], 1.5: [1280, 800], 2: [960, 600] };

    const viewOf = (section, scene, scale) => {
        const view = scene.view || section.view;
        return view === S ? SCREEN[scale] || SCREEN[1] : view;
    };

    root.KitScenes = { sections, options, viewOf, isScreen: (section, scene) => (scene.view || section.view) === S };
})(typeof window === 'undefined' ? globalThis : window);
