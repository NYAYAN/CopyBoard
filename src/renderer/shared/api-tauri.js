// window.api — Electron preload.js'in Tauri karşılığı.
//
// Bu dosyanın TEK işi, renderer'ın hiç değişmemesi. `preload.js`'in dışa açtığı yüzey
// burada birebir yeniden üretiliyor: aynı metot adları, aynı imzalar, aynı dönüş
// biçimleri. renderer.js, events.js, gallery.js, viewer.js, widget.js, snipper.js,
// quickpaste.js, toast.js ve update-dialog.js bu sayede tek satır değişmiyor.
//
// ── Neden KLASİK script (module değil) ──────────────────────────────────────
// shared/theme.js ve shared/i18n.js, `window.api.theme` ile `window.api.i18n`'i
// YÜKLENİRKEN SENKRON okuyor: theme.js `<html data-theme>` bayrağını ilk karede
// basmak zorunda, yoksa her pencere açık temaya giderken bir kare koyu yanıp söner.
// Bu yüzden api-tauri.js onlardan ÖNCE ve senkron çalışmalı.
//
// ── Senkron veri nereden geliyor ────────────────────────────────────────────
// Electron'da preload `ipcRenderer.sendSync('i18n-get')` yapabiliyordu. Tauri'de
// senkron IPC yok. Yerine ana süreç, pencereyi kurarken `initialization_script` ile
// `window.__COPYBOARD_BOOT__`'u sayfanın kendi scriptlerinden ÖNCE bırakıyor
// (Spike-7'de altı pencerede ölçüldü). Aşağıdaki `boot` o veridir.
(function () {
    'use strict';

    // Electron sürümü de bu dosyayı yüklüyor (aynı HTML'ler iki sürümde de
    // kullanılıyor). Orada `window.api` preload.js tarafından ÇOKTAN kurulmuş
    // oluyor; sessizce çekilip onu bozmadan bırakıyoruz. Faz 7'de Electron
    // kaldırıldığında bu dal da gider.
    const tauri = window.__TAURI__;
    if (!tauri) {
        if (!window.api) {
            console.error('[api] window.__TAURI__ yok ve preload da yok — köprü kurulamadı');
        }
        return;
    }
    const { invoke, Channel } = tauri.core;
    const { listen: rawListen } = tauri.event;

    // ── Olay hedefi: yalnız BU pencere ─────────────────────────────────────
    // `listen()` varsayılan hedefi `{ kind: 'Any' }` ve Tauri'de Any dinleyici HER
    // olayı alıyor — başka bir pencereye `emit_to` ile gönderilenleri de
    // (tauri/src/event/listener.rs: `target == Any || filter(target)`). Bunun bedeli
    // çok monitörde çıktı (A11): bir overlay'de seçim başlayınca DİĞER overlay'lere
    // yollanan `capture-reset` seçimi başlatan pencereye de geliyor ve seçimi anında
    // sıfırlıyordu; her overlay üç `capture-screen` alıp yanlış boyutla yeniden
    // kuruluyordu. Tek monitörde başka overlay olmadığı için hiç görülmedi.
    // Hedef bu pencerenin etiketi (`AnyLabel`): `emit_to(label)` yalnız ona ulaşır,
    // `emit()` yayını herkese ulaşmaya devam eder.
    const LISTEN_TARGET = (() => {
        try {
            const label = tauri.webviewWindow?.getCurrentWebviewWindow?.().label
                ?? tauri.window?.getCurrentWindow?.().label;
            return label ? { target: { kind: 'AnyLabel', label } } : undefined;
        } catch (e) {
            return undefined;
        }
    })();
    const listen = (event, handler) => rawListen(event, handler, LISTEN_TARGET);

    // ── Renderer hatalarını ana sürecin günlüğüne yönlendir ──────────────────
    // Webview konsolu paketlenmiş uygulamada hiçbir yere bakmıyor: bir renderer
    // hatası sessizce kayboluyor. Bunlar `copyboard.log`'a düşsün ki kullanıcıda
    // çıkan bir sorunda isteyecek bir şey olsun.
    const forward = (level) => {
        const original = console[level].bind(console);
        console[level] = (...args) => {
            original(...args);
            try {
                invoke('debug_log', {
                    message: `[${level}] ` + args.map((a) =>
                        a instanceof Error ? (a.stack || a.message) : String(a)
                    ).join(' '),
                }).catch(() => {});
            } catch (e) { /* köprü henüz hazır değil */ }
        };
    };
    forward('warn');
    forward('error');
    window.addEventListener('error', (e) => {
        invoke('debug_log', { message: `[uncaught] ${e.message} @ ${e.filename}:${e.lineno}` }).catch(() => {});
    });
    window.addEventListener('unhandledrejection', (e) => {
        invoke('debug_log', { message: `[unhandled] ${e.reason}` }).catch(() => {});
    });

    // ── Tarayıcının kendi menüsü ─────────────────────────────────────────────
    // Sağ tıkta Yenile, Yazdır, "Resmi farklı kaydet" çıkıyordu: görüntüleyicide resmi
    // çizilenler olmadan kaydediyor, seçim ekranında sayfayı yeniliyordu. Yazı kutusunda ve
    // seçili yazıda duruyor; orada kes, kopyala ve yapıştır işe yarıyor.
    window.addEventListener('contextmenu', (e) => {
        if (!e.target.closest(':read-write') && !String(window.getSelection())) e.preventDefault();
    });

    // ── window.close() ──────────────────────────────────────────────────────
    // Electron'da bir BrowserWindow sayfası `window.close()` deyince pencere
    // kapanıyordu; güncelleme diyaloğu ("Daha Sonra") buna dayanıyor. WKWebView
    // bunu yalnız script'in kendi açtığı pencerelerde onurlandırıyor, wry de
    // köprülemiyor — çağrı sessizce yutuluyor ve her zaman üstte duran diyalog
    // yalnız uygulama kapanınca gidiyordu. Çağıran pencereyi Rust tarafı kapatıyor.
    window.close = () => invoke('close_current_window').catch((e) =>
        console.error('[api] close_current_window başarısız:', e)
    );

    const boot = window.__COPYBOARD_BOOT__ || {
        platform: 'darwin',
        i18n: { lang: 'tr', dict: {} },
        theme: { mode: 'dark', resolved: 'dark' },
    };

    // Ateşle-ve-unut: Electron'un `ipcRenderer.send`'i hiçbir şey döndürmüyordu ve
    // çağıranlar da beklemiyordu. Reddedilen bir promise'i yutmak yerine görünür
    // kılıyoruz — sessiz IPC hatası, kovalanması en zor hata türü.
    function send(cmd, args) {
        invoke(cmd, args).catch((err) => {
            console.error(`[api] ${cmd} başarısız:`, err);
        });
    }

    // ── Pencereyi üst çubuğundan taşımak (macOS) ─────────────────────────────
    // Tutulacak yerler HTML'de `data-tauri-drag-region` ile işaretli. Tauri'nin kendi
    // dinleyicisi onları tanıyor ama pencereyi sıçratarak taşıyor (bkz. Rust'taki
    // `drag_window`); ilk basışı bu yüzden ondan önce biz alıyoruz. Çift tıkla büyütme onda.
    // Windows'ta çubuğu tarayıcının kendisi taşıyor (`-webkit-app-region: drag`).
    if (boot.platform === 'darwin') {
        document.addEventListener('mousedown', (e) => {
            const held = e.target.closest('button, [data-tauri-drag-region]');
            const mark = held?.dataset.tauriDragRegion; // düğmede yok
            if (mark === undefined || mark === 'false' || e.button !== 0 || e.detail !== 1) return;
            e.preventDefault(); // odak yazı kutusunda kalsın
            e.stopImmediatePropagation();
            send('drag_window');
        }, true);
    }

    // Cevap bekleyen çağrılar. Hata hâlinde `fallback` dönüyor ki çağıran taraf
    // `undefined` üzerinde patlamasın (galeri boş dizi, ayarlar boş nesne bekliyor).
    function ask(cmd, args, fallback) {
        return invoke(cmd, args).catch((err) => {
            console.error(`[api] ${cmd} başarısız:`, err);
            return fallback;
        });
    }

    // Olay aboneliği. Electron'da `ipcRenderer.on(ch, (_, ...a) => cb(...a))` idi;
    // Tauri tek bir payload taşıyor, o yüzden çok argümanlı kanallar dizi olarak
    // gönderilip burada açılıyor.
    // `listen()` bir PROMISE döndürür ve dinleyici ancak o çözüldüğünde kurulur.
    // Bu yüzden ikisi de promise'i geri veriyor: "hazırım" diyen bir çağrı,
    // dinleyicisinin gerçekten kurulduğunu bekleyebilsin (bkz. onShowToast).
    // Beklemeden haber vermek, ana sürecin olayı dinleyici kurulmadan yayınlaması
    // demek — mesaj sessizce düşer.
    function on(event, cb) {
        return listen(event, (e) => cb(e.payload)).catch((err) => {
            console.error(`[api] '${event}' dinlenemedi:`, err);
        });
    }

    function onSpread(event, cb) {
        return listen(event, (e) =>
            cb(...(Array.isArray(e.payload) ? e.payload : [e.payload]))
        ).catch((err) => {
            console.error(`[api] '${event}' dinlenemedi:`, err);
        });
    }

    // Ham kareyi WebView2'nin paylaşılan belleğinden alır (Windows; sebebi
    // `capture::share_capture_frame`de). `null`: verilemedi, çağıran eski yola düşsün.
    async function takeSharedFrame() {
        const webview = window.chrome && window.chrome.webview;
        if (!webview || !webview.releaseBuffer) return null;
        let onArrive;
        const arrived = new Promise((resolve) => { onArrive = (e) => resolve(e.getBuffer()); });
        webview.addEventListener('sharedbufferreceived', onArrive);
        try {
            if (!await invoke('share_capture_frame')) return null;
            const shared = await arrived;
            const own = shared.slice(0);
            webview.releaseBuffer(shared);
            return own;
        } finally {
            webview.removeEventListener('sharedbufferreceived', onArrive);
        }
    }

    // ── "Hazırım" el sıkışması ──────────────────────────────────────────────
    // `listen()` bir promise; dinleyici ancak o çözülünce kuruluyor. Ana süreç ilk
    // durumu erken yayınlarsa mesaj SESSİZCE DÜŞER — bu hata toast'ta, görüntüleyicide
    // ve güncelleme diyaloğunda ayrı ayrı çıktı. Dinleyici gerçekten kurulduktan
    // sonra ana sürece haber veriyoruz; ilk durum ancak o zaman geliyor.
    //
    // ⚠ Bir pencerede BİRDEN FAZLA `ready()` dinleyicisi olabiliyor (widget: geçmiş, ayar,
    // düzen) ve el sıkışması HEPSİ kurulunca gitmeli. `listen` Rust'ta async bir komut,
    // kayıtlar sırasız tamamlanıyor: ilk kurulanda haber vermek, ana sürecin öbürlerinin
    // ilk olayını dinleyicileri kurulmadan yayınlaması demekti. Açılışta aynı turda
    // kaydedilenler `readyWaits`te toplanıyor; ilk kayıt çözüldüğünde hepsi orada.
    //
    // Bildirim sayfanın adresini de taşıyor: Windows'ta yakalama overlay'inin penceresi
    // oturumlar arasında yaşıyor, sayfası yenileniyor. Ana süreç kapanmış bir oturumun
    // geç kalan bildirimini bununla eliyor (bkz. windows/capture_pool.rs).
    const PAGE = location.pathname + location.search;
    let readySent = false;
    const readyWaits = [];
    function ready(listenPromise) {
        readyWaits.push(listenPromise);
        return listenPromise
            .then(() => Promise.all(readyWaits))
            .then(() => {
                if (readySent) return;   // pencere başına bir kez yeter
                readySent = true;
                send('window_ready', { page: PAGE });
            });
    }

    // ── Yakalama overlay'inin gösterimi (Windows) ───────────────────────────
    // Orada pencere oturumlar arasında yaşıyor ve gösterildiği an ekrana, o ana dek
    // çizilmiş SON kare geliyor. Bu yüzden sayfa yüklenirken değil, görüntüsü gelince
    // çizilmeye başlıyor: bayat kare görünse bile saydam, altında canlı masaüstü var.
    const root = document.documentElement;
    const persistentOverlay =
        boot.platform === 'win32' && /^capture-/.test(LISTEN_TARGET?.target.label);
    let rehearsing = false;
    if (persistentOverlay) root.style.visibility = 'hidden';

    // Sayfanın şimdiki hâli ekrana gidince haber verir. Tarayıcı birkaç kareyi iç içe
    // yürütüyor (çizim, ekran kartı, sunum): ikinci geri çağrı geldiğinde ilk kare soğuk
    // açılışta hâlâ yoldaydı (14 ms bayat görüntü ölçüldü), dördüncüde değil. Çizim yüzeyi
    // silinmiş bir katman varsa kareler o geri gelip yeniden çizilince sayılıyor.
    function reportPaint(frames = 4) {
        requestAnimationFrame(() => {
            if (window.CanvasGuard?.intact() === false) {
                reportPaint();
                return;
            }
            if (frames > 1) {
                reportPaint(frames - 1);
                return;
            }
            root.style.opacity = '';
            send('snip_shown');
        });
    }

    // Prova: gerçek yakalamanın yolundan boş bir kare geçiyor (bkz.
    // windows/capture_pool.rs, `rehearse`).
    function rehearse(cb, [width, height]) {
        rehearsing = true;
        cb(new ImageData(width, height), 'draw', '', '', width, height, false);
    }

    // Saydamlık gözle görülmeyecek kadar oynuyor: yalnız değişen köşe değil, bütün sayfa
    // yeniden çiziliyor.
    function repaintAll() {
        root.style.opacity = '0.999';
        reportPaint();
    }

    // Çizim yüzeyi bir daha geri gelmeyecek sayfa yakalamayı gösteremez (bkz.
    // canvas-guard.js). Kullanıcı kapatıp yeniden alarak düzeltiyordu; aynısı kendiliğinden
    // oluyor: taze sayfa, yeni kare. Kaç kez denendiğini ana süreç sayıyor.
    const START_OVER = 'capture-start-over';
    function startOver() {
        sessionStorage.setItem(START_OVER, '1');
        location.reload();
    }
    function resumeAfterStartOver() {
        if (sessionStorage.getItem(START_OVER)) {
            sessionStorage.removeItem(START_OVER);
            window.api.sendDebugLog('çizim yüzeyi geri gelmemişti: taze sayfa yeni kare istiyor');
            window.api.retryCapture();
        }
    }

    // ── Henüz taşınmamış kanallar ───────────────────────────────────────────
    // Faz 1 yalnız çekirdeği taşıyor. Kalan metotlar TANIMLI kalıyor: renderer
    // açılışta bunların bir kısmını çağırıyor ve `undefined is not a function`
    // sayfayı komple öldürürdü. Her biri bir kez uyarı basıp makul bir boş değer
    // döndürüyor, böylece eksik olan ne varsa konsolda görünür.
    const warned = new Set();
    function todo(name, fallback) {
        return function () {
            if (!warned.has(name)) {
                warned.add(name);
                console.warn(`[api] '${name}' henüz Tauri'ye taşınmadı (Faz 1)`);
            }
            return typeof fallback === 'function' ? fallback() : fallback;
        };
    }

    window.api = {
        // ── Açılış verisi (senkron) ─────────────────────────────────────────
        platform: boot.platform,
        i18n: boot.i18n,
        theme: boot.theme,

        // ── Tema ve dil ─────────────────────────────────────────────────────
        setTheme: (value) => send('set_theme', { value }),
        onThemeChanged: (cb) => on('theme-changed', cb),
        setLanguage: (lang) => send('set_language', { lang }),

        // ── Geçmiş ve ayarlar ───────────────────────────────────────────────
        getHistory: () => ask('get_history', {}, { history: [], favorites: [] }),
        getSettings: () => ask('get_settings', {}, {}),
        onUpdateHistory: (cb) => ready(on('update-history', cb)),

        setAutoStart: (val) => send('set_autostart', { value: !!val }),
        setShowTaskbarIcon: (val) => send('set_show_taskbar_icon', { value: !!val }),
        onTaskbarIconRemoved: (cb) => on('taskbar-icon-removed', cb),
        setClipboardPaused: (val) => send('set_clipboard_paused', { value: !!val }),

        // ── Pencere kontrolü ────────────────────────────────────────────────
        closeWindow: () => send('close_window'),
        minimizeWindow: () => send('minimize_window'),
        onResetView: (cb) => on('reset-view', cb),

        // ── Toast ───────────────────────────────────────────────────────────
        // Kayıt olmak aynı zamanda "bu pencere hazır" demektir: Electron'da bunu
        // `ready-to-show` söylüyordu, burada dinleyicinin kurulması söylüyor.
        onShowToast: (cb) => ready(onSpread('display-toast', cb)),
        toastFinished: () => send('toast_finished'),
        toastResize: (height) => send('toast_resize', { height }),

        sendDebugLog: (message) => send('debug_log', { message: String(message) }),
        openExternal: (url) => tauri.core.invoke('plugin:opener|open_url', { url }).catch((e) =>
            console.error('[api] openExternal başarısız:', e)
        ),

        // ── Pano geçmişi ve favoriler ───────────────────────────────────────
        copyItem: (text) => send('copy_item', { text }),
        copyText: (text) => send('copy_text', { text }),
        deleteHistoryItem: (id) => send('delete_history_item', { id }),
        restoreHistoryItem: (item, above, below) => send('restore_history_item', { item, above, below }),
        clearHistory: () => send('clear_history'),
        addToFavorites: (item) => send('add_to_favorites', { item }),
        removeFromFavorites: (id) => send('remove_from_favorites', { id }),
        setItemNote: (id, note) => send('set_item_note', { id, note }),
        // Rust tarafındaki `history_items` → JS'te camelCase (Tauri dönüşümü).
        reorderHistory: (history) => send('reorder_history', { historyItems: history }),
        reorderFavorites: (favorites) => send('reorder_favorites', { favorites }),
        setMaxItems: (count) => send('set_max_items', { count: parseInt(count, 10) || 50 }),
        setQuickPasteCount: (count) => send('set_quickpaste_count', { count: parseInt(count, 10) || 20 }),

        // ── Kısayollar ──────────────────────────────────────────────────────
        // preload.js yedi ayrı metot açıyordu; hepsi tek komuta iniyor.
        setShortcut: (s) => send('set_shortcut', { key: 'list', accelerator: s }),
        setImageShortcut: (s) => send('set_shortcut', { key: 'draw', accelerator: s }),
        setVideoShortcut: (s) => send('set_shortcut', { key: 'video', accelerator: s }),
        setOcrShortcut: (s) => send('set_shortcut', { key: 'ocr', accelerator: s }),
        setColorShortcut: (s) => send('set_shortcut', { key: 'color', accelerator: s }),
        setScrollShortcut: (s) => send('set_shortcut', { key: 'scroll', accelerator: s }),
        setPasteShortcut: (s) => send('set_shortcut', { key: 'paste', accelerator: s }),
        setFullShortcut: (s) => send('set_shortcut', { key: 'full', accelerator: s }),
        setPrintScreen: (action) => ask('set_print_screen', { action }, 'off'),
        borrowPrintScreen: (borrow) => ask('borrow_print_screen', { borrow }),
        onPrintScreen: (cb) => on('print-screen-pressed', cb),
        setShortcutEnabled: (key, enabled) => send('set_shortcut_enabled', { key, enabled: !!enabled }),

        // ── Ekran yakalama ──────────────────────────────────────────────────
        // Electron kareyi `webContents.send` ile İTİYORDU. Tauri'nin emit'i JSON
        // serialize ediyor — 3,6 MB'lık bir PNG ~15 MB'lık sayı dizisine dönerdi.
        // Bunun yerine ana süreç METADATA itiyor, kareyi buradan ÇEKİYORUZ
        // (`take_capture_frame` ham ArrayBuffer döndürüyor). snipper.js bunu fark
        // etmiyor: eski imza aynen korunuyor.
        onCaptureScreen: (cb) => {
            if (persistentOverlay) {
                ready(on('capture-rehearsal', (size) => rehearse(cb, size)));
                ready(on('capture-shown', repaintAll));
            }
            const listening = ready(on('capture-screen', async (meta) => {
                rehearsing = false; // yarıda kalan prova gerçek yakalamayı susturmasın
                if (persistentOverlay && window.CanvasGuard?.hopeless()) {
                    startOver();
                    return;
                }
                let bytes = null;
                try {
                    bytes = (meta.raw && await takeSharedFrame()) || await invoke('take_capture_frame');
                } catch (e) {
                    console.error('[api] kare alınamadı:', e);
                }
                // Tauri'nin IPC'si custom protocol'den postMessage'a düşerse ham
                // yanıt ArrayBuffer yerine milyon elemanlı bir JS dizisi olarak gelir
                // (sebebi genelde CSP'de connect-src eksikliğidir). Sessizce yavaşlamak
                // yerine bunu söyleyip yine de çalışıyoruz.
                if (bytes && !bytes.byteLength && bytes.length) {
                    console.warn('[api] ham yanıt dizi olarak geldi (IPC postMessage\'e düşmüş) — ' +
                                 bytes.length + ' eleman dönüştürülüyor');
                    bytes = new Uint8Array(bytes).buffer;
                }
                // Windows kareyi sıkıştırmadan veriyor (`capture::screenshot::RAW`). Dördüncü
                // baytı ekran kartı dolduruyor ve güvenilmez; ekran her zaman opak.
                //
                // Sayfa bunu tuvale `putImageData` ile YAZMALI. `drawImage` her kareyi yeni
                // bir görüntü sayıp Chromium'un ekran kartı önbelleğine koyuyor; süreç oturumdan
                // uzun yaşadığı için orada birikiyordu (yakalama başına ~9 MB, ~260 MB'a kadar).
                if (meta.raw && bytes && bytes.byteLength) {
                    try {
                        const pixels = new Uint32Array(bytes);
                        for (let i = 0; i < pixels.length; i++) pixels[i] |= 0xff000000;
                        bytes = new ImageData(new Uint8ClampedArray(bytes), meta.width, meta.height);
                    } catch (e) {
                        console.error('[api] ham kare okunamadı:', e);
                        bytes = null; // sayfa yeni kare istiyor
                    }
                }
                cb(bytes, meta.mode, meta.sourceId, meta.quality,
                   meta.width, meta.height, meta.multiMonitor);
            }));
            if (persistentOverlay) listening.then(resumeAfterStartOver);
            return listening;
        },
        onCaptureReset: (cb) => on('capture-reset', cb),
        onSelectFull: (cb) => on('capture-select-full', cb),
        notifyReady: () => {
            root.style.visibility = '';
            // `snip_ready` pencereyi kullanıcıya gösterir; prova bunu istemiyor.
            if (rehearsing) {
                rehearsing = false;
                reportPaint();
                return;
            }
            send('snip_ready', { page: PAGE });
        },
        retryCapture: () => send('capture_retry'),
        claimCaptureMonitor: () => send('capture_claim_monitor'),
        selectFullUnderCursor: () => send('capture_select_full'),
        closeSnipper: () => send('snip_close'),

        sendOCR: (dataUrl) => send('ocr_process', { dataUrl }),
        sendCopyImage: (dataUrl) => send('snip_copy_image', { dataUrl }),
        sendCopyColor: (hex) => send('snip_copy_color', { hex }),
        sendSaveImage: (dataUrl) => send('snip_save_image', { dataUrl }),
        // Ham ArrayBuffer: Tauri bunu doğrudan istek gövdesi olarak taşıyor,
        // JSON'a hiç uğramadan.
        sendCopyBuffer: (buffer) => send('snip_copy_buffer', buffer),
        sendSaveBuffer: (buffer) => send('snip_save_buffer', buffer),
        onSaveDialogOpen: (cb) => on('save-dialog-open', cb),

        // ── Kaydırmalı yakalama kare akışı ──────────────────────────────────
        // Electron'da kareler renderer'daki bir getUserMedia masaüstü akışından
        // geliyordu. Şimdi ana süreç ScreenCaptureKit'ten okuyup ZATEN KIRPILMIŞ
        // ham RGBA'yı Channel ile gönderiyor. Sıkıştırma YOK: Spike-5'te JPEG'in
        // kare hızını 14,8'den 8,9'a düşürdüğü ölçüldü.
        //
        // Kare düzeni: u32 seq | u32 w | u32 h | RGBA baytları
        scrollBegin: (rect, onFrame) => {
            const ch = new Channel();
            let lastSeq = -1;
            ch.onmessage = (buf) => {
                const ab = buf instanceof ArrayBuffer ? buf : (buf.buffer || buf);
                if (!ab || ab.byteLength < 12) return;
                const dv = new DataView(ab);
                const seq = dv.getUint32(0, true);
                const w = dv.getUint32(4, true);
                const h = dv.getUint32(8, true);
                if (!w || !h) return;
                // Sıra atlaması bilgi amaçlı: birleştirme zaten en taze kareyi
                // istiyor, düşen kare kayıp değil.
                if (lastSeq >= 0 && seq > lastSeq + 1) {
                    console.warn('[api] ' + (seq - lastSeq - 1) + ' kare atlandı');
                }
                lastSeq = seq;
                const need = w * h * 4;
                const px = new Uint8ClampedArray(ab, 12);
                if (px.length < need) return;
                onFrame(new ImageData(px.subarray(0, need), w, h));
            };
            return invoke('scroll_begin', {
                x: rect.x, y: rect.y, width: rect.w, height: rect.h, channel: ch,
            });
        },
        scrollEnd: () => send('scroll_end'),
        // Otomatik kaydırma: tekerleği ana süreç çeviriyor (bkz. commands/record.rs).
        autoScrollBegin: (rect) => invoke('auto_scroll_begin', {
            x: rect.x, y: rect.y, width: rect.w, height: rect.h,
        }).catch(() => false),
        autoScrollStep: (rect, notches) => invoke('auto_scroll_step', {
            x: rect.x, y: rect.y, width: rect.w, height: rect.h, notches,
        }).catch(() => false),
        autoScrollEnd: () => send('auto_scroll_end'),
        // Geliştirme aracı: profil akışını dosyaya döküyor (bkz. commands/record.rs).
        scrollDump: (buffer) => send('scroll_dump', buffer),
        setIgnoreMouseEvents: (ignore) => send('set_ignore_mouse_events', { ignore: !!ignore }),
        // ── Video kaydı ─────────────────────────────────────────────────────
        // Kareler webview'a HİÇ uğramıyor: encode ve mux ana süreçte.
        // `recordChunk` bu yüzden artık yok — imza uyumu için duruyor.
        recordStart: (rect) => invoke('record_start', {
            x: rect.x, y: rect.y, width: rect.w, height: rect.h,
        }),
        recordChunk: () => {},
        recordStop: () => send('record_stop', { tzOffsetMin: new Date().getTimezoneOffset() }),
        setVideoQuality: (v) => send('set_video_quality', { value: String(v) }),
        setAudioMicDevice: (v) => send('set_audio_mic_device', { value: String(v) }),
        listAudioInputs: () => invoke('list_audio_inputs').catch(() => []),
        getVideos: () => invoke('get_videos').catch(() => []),
        deleteVideo: (id, withFile) => send('delete_video', { id, withFile: !!withFile }),
        openVideo: (id) => send('open_video', { id }),
        revealVideo: (id) => send('reveal_video', { id }),
        // Ana pencereyi Videolar bölümünde, bu kayıt seçili açar; bölümü açan taraf dinliyor.
        showVideo: (id) => send('show_video', { id }),
        onShowVideo: (cb) => on('show-video', cb),
        onUpdateVideos: (cb) => on('update-videos', cb),
        setAudioMic: (v) => send('set_audio_mic', { value: !!v }),
        setAudioSystem: (v) => send('set_audio_system', { value: !!v }),
        getAudioSettings: () => ask('get_audio_settings', {}, { mic: false, system: false }),
        ensureMicPermission: () => ask('ensure_mic_permission', {}, false),

        // ── Galeri ──────────────────────────────────────────────────────────
        getScreenshots: () => ask('get_screenshots', {}, []),
        copyScreenshot: (id) => send('copy_screenshot', { id }),
        deleteScreenshot: (id) => send('delete_screenshot', { id }),
        showScreenshotFile: (id) => send('show_screenshot_file', { id }),
        openScreenshotFolder: () => send('open_screenshot_folder'),
        showScreenshotMenu: (id) => send('screenshot_context_menu', { id }),
        onScreenshotsUpdated: (cb) => on('screenshots-updated', cb),
        onScreenshotCopied: (cb) => on('screenshot-copied', cb),

        // ── Büyük görüntüleyici ─────────────────────────────────────────────
        openScreenshotViewer: (id) => send('open_screenshot_viewer', { id }),
        onViewerImage: (cb) => ready(on('viewer-image', cb)),
        onViewerList: (cb) => on('viewer-list', cb),
        onViewerWindowState: (cb) => on('viewer-window-state', cb),
        viewerNav: (dir) => send('viewer_nav', { dir }),
        viewerSelect: (id) => send('viewer_select', { id }),
        viewerClose: () => send('viewer_close'),
        viewerMinimize: () => send('viewer_minimize'),
        viewerToggleMaximize: () => send('viewer_toggle_maximize'),
        viewerCopyAnnotated: (dataUrl) => send('viewer_copy_annotated', { dataUrl }),
        viewerSaveImage: (dataUrl) => send('viewer_save_image', { dataUrl }),
        viewerSetOnTop: (on) => send('viewer_set_on_top', { on }),
        viewerCompareImages: (ids) => ask('viewer_compare_images', { ids }, []),

        // ── Yüzen widget ────────────────────────────────────────────────────
        widgetAction: (action, data) => send('widget_action', { action, data: data ?? null }),
        // Pencerenin tıklanabilir yüzeyleri. Hit-test ana süreçte yapılıyor:
        // Tauri'nin `set_ignore_cursor_events`'inde `forward` yok ve geçirgen bir
        // pencere macOS'ta hiç mousemove almıyor (BULGU F5-d).
        // `dpr`: alanların bir pikseli kaç fiziksel piksel; yoksa pencerenin ölçeği.
        setHitAreas: (areas, opts) => send('set_hit_areas', {
            areas,
            dpr: (opts && opts.dpr) || null,
            noteFrontApp: !!(opts && opts.noteFrontApp),
        }),
        // Tauri ana süreci düzeni TEK olayla yolluyor ('widget-layout'): şekil değişimi
        // renderer'ın onayını bekliyor (bkz. windows/widget_place.rs `Layout`).
        // Ayrı olaylar Electron ana süreci için duruyor; Tauri bunları artık yollamıyor.
        onWidgetLayout: (cb) => ready(on('widget-layout', cb)),
        onWidgetSide: (cb) => on('widget-side', cb),
        onWidgetDirection: (cb) => on('widget-direction', cb),
        onWidgetConfig: (cb) => ready(on('widget-config', cb)),
        setShowWidget: (v) => send('set_show_widget', { value: !!v }),
        setWidgetTransparent: (v) => send('set_widget_transparent', { value: !!v }),
        setWidgetColor: (v) => send('set_widget_color', { value: String(v) }),
        setWidgetOpacity: (v) => send('set_widget_opacity', { value: parseInt(v, 10) || 100 }),
        setWidgetScale: (v) => send('set_widget_scale', { value: parseInt(v, 10) || 100 }),

        // ── Hızlı yapıştır ──────────────────────────────────────────────────
        quickPastePick: (text) => send('quickpaste_pick', { text }),
        quickPasteDismiss: () => send('quickpaste_dismiss'),
        onQuickPasteShow: (cb) => ready(on('quickpaste-show', cb)),

        // ── Güncelleme ──────────────────────────────────────────────────────
        checkForUpdates: () => send('check_for_updates'),
        downloadUpdate: () => send('download_update'),
        installUpdate: () => send('install_update'),
        onUpdateAvailable: (cb) => on('update-available', cb),
        onUpdateDownloaded: (cb) => on('update-downloaded', cb),
        onDownloadProgress: (cb) => on('download-progress', cb),
        // Dinleyici kurulmadan bilgi istenirse mesaj düşer (BULGU F1-c) —
        // önce dinle, SONRA "hazırım" de.
        onUpdateInfo: (cb) => ready(on('update-info', cb)),
        onUpdateError: (cb) => on('update-error', cb),
        // "Tüm sürüm notları" penceresi: diyalogdaki bağlantı açıyor, pencere bilgiyi
        // `onUpdateInfo` ile aynı el sıkışmasıyla çekiyor.
        openReleaseNotes: () => send('open_release_notes'),
        onReleaseNotesInfo: (cb) => ready(on('release-notes-info', cb)),
    };
})();
