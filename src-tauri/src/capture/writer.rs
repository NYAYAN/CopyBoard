//! `AVAssetWriter` sarmalayıcısı — bit hızı denetimli H.264 yazıcı.
//!
//! ## Neden `SCRecordingOutput` bırakıldı
//!
//! `SCRecordingOutput` encode ve mux'u kendi içinde yapıyor ve **bit hızı ayarı
//! sunmuyor** — `SCRecordingOutputConfiguration`ın tamamı üç şeyden ibaret: çıktı
//! URL'i, kodek, dosya türü. Ölçüldü (BULGU R-19): sıkıştırılamaz gürültü kaydederken
//! bile 1280×720@54fps'te **10 Mbps**'te, kare başına 49 KB'ta tıkanıyor. Yani bu bir
//! içerik sınırı değil, Apple'ın sabit bütçesi.
//!
//! Electron `videoBitsPerSecond` veriyordu: ultra 50, high 25, medium 10, low 5 Mbps.
//! Metin içeren ekran kaydında net görüntü ~0,30–0,50 bit/piksel ister; tavan bizi
//! 0,21'de tutuyordu, yani yazılar harekette yumuşuyordu.
//!
//! Bu modül kareleri `SCStream`den alıp `AVAssetWriter` ile kendimiz yazıyor —
//! `AVVideoAverageBitRateKey` ile Electron'daki hedefler geri geliyor.
//!
//! ## Thread kuralı
//!
//! `SCStream` görüntü ve sesi AYRI dispatch kuyruklarından teslim ediyor. AVFoundation
//! farklı `AVAssetWriterInput`lara farklı thread'lerden eklemeye izin veriyor, ama AYNI
//! input'a eş zamanlı ekleme yapılamaz. Her input kendi `Mutex`i altında; böylece kural
//! tip düzeyinde garanti altında. Görüntüye bir de durgun ekran zamanlayıcısı yazıyor;
//! onun izi ([`VideoTrack`]) bütün durumuyla TEK kilitte.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;

use objc2::rc::Retained;
use objc2::AnyThread;
use objc2_av_foundation::{
    AVAssetWriter, AVAssetWriterInput, AVAssetWriterInputPixelBufferAdaptor, AVAssetWriterStatus,
    AVFileTypeMPEG4, AVMediaTypeAudio,
    AVMediaTypeVideo, AVVideoAverageBitRateKey, AVVideoCodecKey, AVVideoCodecTypeH264,
    AVVideoCompressionPropertiesKey, AVVideoExpectedSourceFrameRateKey, AVVideoHeightKey,
    AVVideoMaxKeyFrameIntervalKey, AVVideoProfileLevelH264HighAutoLevel, AVVideoProfileLevelKey,
    AVVideoWidthKey,
};
use objc2_core_media::{CMSampleBuffer, CMTime};
use objc2_core_video::CVPixelBuffer;

// CoreVideo'nun düzlem erişimcileri `objc2-core-video` 0.3.2'de bağlanmamış; C
// imzaları burada. Hepsi CoreVideo.framework'ten geliyor ve ABI'leri sabit.
#[link(name = "CoreVideo", kind = "framework")]
unsafe extern "C" {
    fn CVPixelBufferGetPlaneCount(pb: *mut std::ffi::c_void) -> usize;
    fn CVPixelBufferGetBaseAddressOfPlane(pb: *mut std::ffi::c_void, plane: usize) -> *mut u8;
    fn CVPixelBufferGetBytesPerRowOfPlane(pb: *mut std::ffi::c_void, plane: usize) -> usize;
    fn CVPixelBufferGetHeightOfPlane(pb: *mut std::ffi::c_void, plane: usize) -> usize;
    fn CVPixelBufferGetBaseAddress(pb: *mut std::ffi::c_void) -> *mut u8;
    fn CVPixelBufferGetBytesPerRow(pb: *mut std::ffi::c_void) -> usize;
    fn CVPixelBufferGetHeight(pb: *mut std::ffi::c_void) -> usize;
    fn CVPixelBufferLockBaseAddress(pb: *mut std::ffi::c_void, flags: u64) -> i32;
    fn CVPixelBufferUnlockBaseAddress(pb: *mut std::ffi::c_void, flags: u64) -> i32;
    #[cfg(test)]
    fn CVPixelBufferCreate(
        allocator: *const std::ffi::c_void,
        width: usize,
        height: usize,
        pixel_format: u32,
        attrs: *const std::ffi::c_void,
        out: *mut *mut std::ffi::c_void,
    ) -> i32;
    fn CVPixelBufferPoolCreatePixelBuffer(
        allocator: *const std::ffi::c_void,
        pool: *mut std::ffi::c_void,
        out: *mut *mut std::ffi::c_void,
    ) -> i32;
    fn CFRelease(cf: *mut std::ffi::c_void);
}

const K_CV_READ_ONLY: u64 = 0x0000_0001;

/// Bir piksel tamponunun içeriğini diğerine kopyalar.
///
/// ## Neden kopyalıyoruz
///
/// `appendPixelBuffer` ScreenCaptureKit'in HAVUZ tamponunu alıkoyuyor ve oturum
/// boyunca bırakmıyor. Havuzda `queueDepth` kadar tampon var; hepsi kodlayıcıda
/// kalınca akış duruyor. Ölçüm bunu birebir gösterdi: derinlik 8 → 8 kare,
/// derinlik 32 → 32 kare, sonra sıfır. Kareyi kendi tamponumuza kopyalayınca
/// kaynak hemen serbest kalıyor ve akış kesintisiz sürüyor.
///
/// # Safety
/// İki tampon da geçerli olmalı ve aynı biçim/boyutta olmalı.
unsafe fn copy_pixel_buffer(src: *mut std::ffi::c_void, dst: *mut std::ffi::c_void) -> bool {
    unsafe {
        if CVPixelBufferLockBaseAddress(src, K_CV_READ_ONLY) != 0 {
            return false;
        }
        if CVPixelBufferLockBaseAddress(dst, 0) != 0 {
            CVPixelBufferUnlockBaseAddress(src, K_CV_READ_ONLY);
            return false;
        }

        let planes = CVPixelBufferGetPlaneCount(src);
        let ok = if planes == 0 {
            // Paketlenmiş biçim (BGRA gibi): tek blok.
            copy_plane(
                CVPixelBufferGetBaseAddress(src),
                CVPixelBufferGetBytesPerRow(src),
                CVPixelBufferGetBaseAddress(dst),
                CVPixelBufferGetBytesPerRow(dst),
                CVPixelBufferGetHeight(src).min(CVPixelBufferGetHeight(dst)),
            )
        } else {
            // Düzlemli biçim (420v: Y + CbCr). Satır uzunlukları farklı olabilir,
            // o yüzden satır satır ve iki taraftan KÜÇÜK olanı kadar kopyalanıyor.
            (0..planes).all(|i| {
                copy_plane(
                    CVPixelBufferGetBaseAddressOfPlane(src, i),
                    CVPixelBufferGetBytesPerRowOfPlane(src, i),
                    CVPixelBufferGetBaseAddressOfPlane(dst, i),
                    CVPixelBufferGetBytesPerRowOfPlane(dst, i),
                    CVPixelBufferGetHeightOfPlane(src, i).min(CVPixelBufferGetHeightOfPlane(dst, i)),
                )
            })
        };

        CVPixelBufferUnlockBaseAddress(dst, 0);
        CVPixelBufferUnlockBaseAddress(src, K_CV_READ_ONLY);
        ok
    }
}

/// Satır uzunluğu STRIDE'dan alınıyor, piksel genişliğinden DEĞİL.
///
/// İlk hâli satır uzunluğunu `CVPixelBufferGetWidthOfPlane` ile hesaplıyordu ve bu
/// 420v'nin kroma düzleminde YANLIŞ: orada her piksel 2 bayt (Cb ve Cr iç içe), yani
/// bayt cinsinden satır, piksel genişliğinin İKİ KATI. Sonuç, kroma satırlarının
/// yalnız ilk yarısının kopyalanmasıydı; kalan yarı hedef tamponun sıfırlarıyla
/// kalıyor ve sıfır kroma = YEŞİL. Kullanıcı bunu "ekranın yarısı yeşil" olarak
/// gördü — luma (parlaklık) düzlemi doğru kopyalandığı için görüntünün şekli
/// duruyor, yalnız rengi gidiyordu.
///
/// Stride zaten "bir satır kaç bayt" sorusunun tanımı; dolgu da dahil kopyalamak
/// hem doğru hem düzlem biçiminden bağımsız.
///
/// # Safety
/// İşaretçiler geçerli ve verilen ölçülere uygun olmalı.
unsafe fn copy_plane(
    src: *const u8,
    src_stride: usize,
    dst: *mut u8,
    dst_stride: usize,
    rows: usize,
) -> bool {
    if src.is_null() || dst.is_null() {
        return false;
    }
    let n = src_stride.min(dst_stride);
    for r in 0..rows {
        unsafe {
            std::ptr::copy_nonoverlapping(src.add(r * src_stride), dst.add(r * dst_stride), n);
        }
    }
    true
}
use objc2::runtime::AnyObject;
use objc2_foundation::{NSDictionary, NSError, NSNumber, NSString, NSURL};

/// Kalite kademesi → hedef bit hızı (bit/sn). Electron'daki değerlerin aynısı.
///
/// | Kademe | Bit hızı |
/// |---|---|
/// | ultra  | 50 Mbps |
/// | high   | 25 Mbps |
/// | medium | 10 Mbps |
/// | low    |  5 Mbps |
pub fn quality_bitrate(quality: &str) -> u32 {
    match quality {
        "ultra" => 50_000_000,
        "medium" => 10_000_000,
        "low" => 5_000_000,
        _ => 25_000_000, // high ve bilinmeyen
    }
}

/// Son BAŞARIYLA yazılan piksel tamponu, `Idle` karelerde tekrar edilmek üzere.
///
/// Ham CoreVideo işaretçisi tutuluyor; `CVPixelBuffer` bir CoreFoundation nesnesi
/// ve thread'ler arası paylaşılabiliyor, erişim ayrıca `Mutex` ile serileşiyor.
struct RetainedBuffer(*mut std::ffi::c_void);

// SAFETY: CVPixelBuffer thread'ler arası taşınabilir; tek referansı burada ve
// erişim `Mutex` altında.
unsafe impl Send for RetainedBuffer {}

impl Drop for RetainedBuffer {
    fn drop(&mut self) {
        unsafe { CFRelease(self.0) };
    }
}

/// Görüntü izi: adaptör, son kare ve damgası — hepsi TEK kilitte.
///
/// Kareler iki thread'den geliyor: gerçekler ScreenCaptureKit'in kuyruğundan
/// ([`AssetWriter::append_video`]), tekrarlar zamanlayıcıdan ([`AssetWriter::tick_repeat`]).
/// Üçü ayrı kilitlerdeyken iki yol kilitleri TERS sırayla alıyordu (kilitlenmeye açık) ve
/// tekrar, damgasını kilidi beklemeden önce hesapladığı için araya giren karenin gerisinde
/// kalabiliyordu.
struct VideoTrack {
    /// Kareler örnek tamponu olarak DEĞİL, piksel tamponu olarak veriliyor.
    ///
    /// `appendSampleBuffer` ile ScreenCaptureKit tamponunu doğrudan vermek ilk kareyi
    /// geçiriyor, sonra kodlayıcı asenkron çöküyordu (-16122) ve yazıcı `Failed`
    /// durumuna düşüp kalan her kareyi reddediyordu. Ayarları, bit hızını, piksel
    /// biçimini ve zamanlamayı tek tek eleyerek bulundu: sorun örnek tamponunun
    /// KENDİSİNDE (ekran yakalamaya özgü biçim tanımı taşıyor). Adaptör yolu yalnız
    /// piksel tamponunu ve zaman damgasını alıyor — Apple'ın ekran kaydı için
    /// belgelediği yol da bu.
    adaptor: Retained<AVAssetWriterInputPixelBufferAdaptor>,
    /// En son yazılan kare — ekran DURDUĞUNDA tekrar edilmek üzere tutuluyor.
    /// Bkz. [`AssetWriter::tick_repeat`].
    last_frame: Option<RetainedBuffer>,
    /// Son yazılan karenin zaman damgası ve yazıldığı AN. Tekrar edilen karenin
    /// damgası bu ikisinden türüyor: SCK'nın zaman çizgisinde kalmak gerekiyor,
    /// duvar saatine geçmek izleri kaydırırdı.
    last_pts: Option<(CMTime, std::time::Instant)>,
    /// İz kapatıldı; zamanlayıcının uyanıp son bir kare daha eklemesini engelliyor.
    finished: bool,
}

pub struct AssetWriter {
    writer: Retained<AVAssetWriter>,
    video: Mutex<VideoTrack>,
    /// TEK ses izi.
    ///
    /// Mikrofon ve sistem sesi ayrı izlere yazmak denendi: dosya bozulmuyordu ama
    /// VLC gibi oynatıcılar yalnız ilk izi çaldığı için paylaşılan kayıtta mikrofon
    /// duyulmuyordu. İki kaynağı AYNI girdiye ham hâlde yazmak ise (biçimleri farklı
    /// olduğu için) -12737 ile kaydı komple bozuyordu. Şimdi kaynaklar
    /// [`crate::capture::mixer`] ile PCM düzeyinde karıştırılıp tek iz olarak
    /// yazılıyor.
    audio: Option<Mutex<Retained<AVAssetWriterInput>>>,
    /// `startSessionAtSourceTime` ilk GÖRÜNTÜ karesiyle çağrılıyor; ondan önce gelen
    /// ses örnekleri atılmalı, yoksa yazıcı hata veriyor.
    session_started: AtomicBool,
    video_frames: AtomicU64,
    dropped: AtomicU64,
    audio_samples: AtomicU64,
    audio_dropped: AtomicU64,
}

// SAFETY: AVAssetWriter ve AVAssetWriterInput, Apple tarafından farklı input'lara
// farklı thread'lerden ekleme yapılabilecek şekilde belgelendi. Aynı input'a eş zamanlı
// erişim `Mutex` ile engelleniyor; `writer` üzerinde yalnız durum okuma ve
// başlat/bitir çağrıları var, onlar da bu tipin metotlarında sıralanıyor.
unsafe impl Send for AssetWriter {}
unsafe impl Sync for AssetWriter {}

impl AssetWriter {
    /// Yazıcıyı kurar. `path` YOKSA oluşturulur; varsa `AVAssetWriter` hata verir,
    /// bu yüzden çağıran önce silmeli.
    pub fn new(
        path: &std::path::Path,
        width: u32,
        height: u32,
        fps: u32,
        bitrate: u32,
        with_audio: bool,
    ) -> Result<Self, String> {
        unsafe {
            let url = NSURL::fileURLWithPath(&NSString::from_str(&path.to_string_lossy()));
            let file_type = AVFileTypeMPEG4.ok_or("AVFileTypeMPEG4 yok")?;
            let writer = AVAssetWriter::initWithURL_fileType_error(
                AVAssetWriter::alloc(),
                &url,
                file_type,
            )
            .map_err(|e| format!("AVAssetWriter oluşturulamadı: {e:?}"))?;

            // ── Sıkıştırma ayarları ──────────────────────────────────────────
            // `AVVideoExpectedSourceFrameRateKey` ve `MaxKeyFrameInterval` olmadan
            // kodlayıcı kare hızını tahmin etmeye çalışıyor ve bit hızı bütçesini
            // yanlış dağıtıyor. Anahtar kare aralığı = 2 sn: aramayı makul tutuyor,
            // her karede anahtar kare üretip bit hızını yakmıyor.
            let n_bitrate = NSNumber::new_u32(bitrate);
            let n_fps = NSNumber::new_u32(fps);
            let n_keyint = NSNumber::new_u32(fps * 2);
            // ── AVVideoProfileLevelKey ŞART ──────────────────────────────────
            // Varsayılan H.264 profili/seviyesi bit hızına bir TAVAN koyuyor
            // (Level 3.1 ≈ 14 Mbps). 50 Mbps istendiğinde kodlayıcı ilk kareden
            // sonra çöküyor: yazıcı `Failed` durumuna düşüyor, sonraki her ekleme
            // reddediliyor ve kayıt 1 karede kalıyor — ölçülen tam olarak buydu.
            // `HighAutoLevel` seviyeyi istenen bit hızına göre kendisi seçiyor.
            let profile = AVVideoProfileLevelH264HighAutoLevel
                .ok_or("AVVideoProfileLevelH264HighAutoLevel yok")?;
            let compression: Retained<NSDictionary<NSString, AnyObject>> =
                NSDictionary::from_slices(
                    &[
                        AVVideoAverageBitRateKey.ok_or("AVVideoAverageBitRateKey yok")?,
                        AVVideoExpectedSourceFrameRateKey
                            .ok_or("AVVideoExpectedSourceFrameRateKey yok")?,
                        AVVideoMaxKeyFrameIntervalKey.ok_or("AVVideoMaxKeyFrameIntervalKey yok")?,
                        AVVideoProfileLevelKey.ok_or("AVVideoProfileLevelKey yok")?,
                    ],
                    &[
                        n_bitrate.as_ref() as &AnyObject,
                        n_fps.as_ref() as &AnyObject,
                        n_keyint.as_ref() as &AnyObject,
                        profile as &NSString as &AnyObject,
                    ],
                );

            let codec = AVVideoCodecTypeH264.ok_or("AVVideoCodecTypeH264 yok")?;
            let n_w = NSNumber::new_u32(width);
            let n_h = NSNumber::new_u32(height);
            let settings: Retained<NSDictionary<NSString, AnyObject>> =
                NSDictionary::from_slices(
                    &[
                        AVVideoCodecKey.ok_or("AVVideoCodecKey yok")?,
                        AVVideoWidthKey.ok_or("AVVideoWidthKey yok")?,
                        AVVideoHeightKey.ok_or("AVVideoHeightKey yok")?,
                        AVVideoCompressionPropertiesKey
                            .ok_or("AVVideoCompressionPropertiesKey yok")?,
                    ],
                    &[
                        codec as &NSString as &AnyObject,
                        n_w.as_ref() as &AnyObject,
                        n_h.as_ref() as &AnyObject,
                        compression.as_ref() as &AnyObject,
                    ],
                );

            let media_video = AVMediaTypeVideo.ok_or("AVMediaTypeVideo yok")?;
            let video = AVAssetWriterInput::initWithMediaType_outputSettings(
                AVAssetWriterInput::alloc(),
                media_video,
                Some(&settings),
            );
            // Canlı kaynak: yazıcı kareleri geldikleri hızda kabul etmeli, tamponlamamalı.
            video.setExpectsMediaDataInRealTime(true);
            if !writer.canAddInput(&video) {
                return Err("görüntü girdisi eklenemiyor".into());
            }
            writer.addInput(&video);

            // Kaynak nitelikleri ŞART: adaptör bunlarla KENDİ tampon havuzunu kuruyor.
            // Kareler oraya kopyalanıp öyle veriliyor; ScreenCaptureKit'in tamponu
            // hemen serbest kalıyor (bkz. `copy_pixel_buffer`).
            //
            // kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange — akışın biçimiyle aynı
            // olmalı, yoksa kopyalama düzlem sayısı uyuşmaz.
            const K_420V: u32 = 0x3432_3076; // '420v'
            let pf = NSNumber::new_u32(K_420V);
            let pw = NSNumber::new_u32(width);
            let ph = NSNumber::new_u32(height);
            let src_attrs: Retained<NSDictionary<NSString, AnyObject>> =
                NSDictionary::from_slices(
                    &[
                        &*NSString::from_str("PixelFormatType"),
                        &*NSString::from_str("Width"),
                        &*NSString::from_str("Height"),
                    ],
                    &[
                        pf.as_ref() as &AnyObject,
                        pw.as_ref() as &AnyObject,
                        ph.as_ref() as &AnyObject,
                    ],
                );
            let adaptor = AVAssetWriterInputPixelBufferAdaptor::
                assetWriterInputPixelBufferAdaptorWithAssetWriterInput_sourcePixelBufferAttributes(
                    &video, Some(&src_attrs),
                );

            // ── Ses ──────────────────────────────────────────────────────────
            // Ayar sözlüğü ŞART. İlk deneme `None` (passthrough) ile yapıldı ve
            // `canAddInput` reddetti: ScreenCaptureKit sesi ham PCM veriyor, MP4 ise
            // ham PCM taşımıyor — yani encode edilmesi gerekiyor.
            //
            // Anahtarlar elle yazılıyor çünkü `objc2-av-foundation` bunları statik
            // olarak dışa açmıyor. AVFoundation'da bu sabitlerin DEĞERİ adlarıyla
            // birebir aynı ("AVFormatIDKey" == @"AVFormatIDKey"), o yüzden güvenli.
            let make_audio_input = |name: &str| -> Result<Option<Mutex<Retained<AVAssetWriterInput>>>, String> {
                let media_audio = AVMediaTypeAudio.ok_or("AVMediaTypeAudio yok")?;
                // kAudioFormatMPEG4AAC — CoreAudioTypes'ta 'aac ' dört harfli kodu.
                const K_AUDIO_FORMAT_MPEG4_AAC: u32 = 0x6161_6320;
                let a_fmt = NSNumber::new_u32(K_AUDIO_FORMAT_MPEG4_AAC);
                let a_ch = NSNumber::new_u32(2);
                let a_rate = NSNumber::new_f64(48_000.0);
                let a_br = NSNumber::new_u32(128_000);
                let audio_settings: Retained<NSDictionary<NSString, AnyObject>> =
                    NSDictionary::from_slices(
                        &[
                            &*NSString::from_str("AVFormatIDKey"),
                            &*NSString::from_str("AVNumberOfChannelsKey"),
                            &*NSString::from_str("AVSampleRateKey"),
                            &*NSString::from_str("AVEncoderBitRateKey"),
                        ],
                        &[
                            a_fmt.as_ref() as &AnyObject,
                            a_ch.as_ref() as &AnyObject,
                            a_rate.as_ref() as &AnyObject,
                            a_br.as_ref() as &AnyObject,
                        ],
                    );
                let input = AVAssetWriterInput::initWithMediaType_outputSettings(
                    AVAssetWriterInput::alloc(),
                    media_audio,
                    Some(&audio_settings),
                );
                input.setExpectsMediaDataInRealTime(true);
                if writer.canAddInput(&input) {
                    writer.addInput(&input);
                    Ok(Some(Mutex::new(input)))
                } else {
                    log::warn!("{name} ses girdisi eklenemedi — o kaynak sessiz kalacak");
                    Ok(None)
                }
            };
            let audio = if with_audio { make_audio_input("ses")? } else { None };

            if !writer.startWriting() {
                return Err(format!("yazma başlatılamadı: {:?}", writer.error()));
            }

            log::info!(
                "AVAssetWriter: {width}x{height} @{fps}fps, {:.1} Mbps, ses={}",
                f64::from(bitrate) / 1e6,
                audio.is_some()
            );

            Ok(Self {
                writer,
                video: Mutex::new(VideoTrack { adaptor, last_frame: None, last_pts: None, finished: false }),
                audio,
                session_started: AtomicBool::new(false),
                video_frames: AtomicU64::new(0),
                dropped: AtomicU64::new(0),
                audio_samples: AtomicU64::new(0),
                audio_dropped: AtomicU64::new(0),
            })
        }
    }

    /// Ham `CMSampleBufferRef`i güvenli referansa çevirir.
    ///
    /// # Safety
    /// `ptr` geçerli, canlı bir `CMSampleBufferRef` olmalı. Çağıran, referansın
    /// kullanıldığı süre boyunca tamponun serbest bırakılmayacağını garanti etmeli —
    /// `SCStream` geri çağrısı içinde bu doğru.
    unsafe fn as_sample(ptr: *mut std::ffi::c_void) -> Option<&'static CMSampleBuffer> {
        if ptr.is_null() {
            return None;
        }
        Some(unsafe { &*ptr.cast::<CMSampleBuffer>() })
    }

    /// Bir görüntü karesi ekler. İlk kare oturumu başlatır.
    ///
    /// # Safety
    /// `ptr` geçerli bir `CMSampleBufferRef` olmalı.
    pub unsafe fn append_video(&self, ptr: *mut std::ffi::c_void, pts: CMTime) {
        if ptr.is_null() {
            return;
        }
        let mut track = self.video.lock().unwrap();
        if track.finished {
            return;
        }

        // Oturum İLK GÖRÜNTÜ karesinin zaman damgasıyla başlıyor. Ses önce gelirse
        // atılıyor: `startSession` öncesi ekleme yazıcıyı hata durumuna düşürür. Bayrak
        // bu yüzden oturum açıldıktan SONRA kalkıyor.
        if !self.session_started.load(Ordering::Acquire) {
            unsafe { self.writer.startSessionAtSourceTime(pts) };
            self.session_started.store(true, Ordering::Release);
        }

        // `readyForMoreMediaData` false ise kodlayıcı geride kalmış demektir. Beklemek
        // yakalama kuyruğunu tıkar ve GECİKME BİRİKİR; kareyi düşürmek doğru davranış.
        if !unsafe { track.adaptor.assetWriterInput().isReadyForMoreMediaData() } {
            self.dropped.fetch_add(1, Ordering::Relaxed);
            return;
        }

        // Havuzdan bir tampon al ve kareyi ORAYA kopyala — kaynağı tutmuyoruz.
        let Some(pool) = (unsafe { track.adaptor.pixelBufferPool() }) else {
            self.dropped.fetch_add(1, Ordering::Relaxed);
            return;
        };
        let mut owned: *mut std::ffi::c_void = std::ptr::null_mut();
        let rc = unsafe {
            CVPixelBufferPoolCreatePixelBuffer(
                std::ptr::null(),
                Retained::as_ptr(&pool) as *mut std::ffi::c_void,
                &mut owned,
            )
        };
        if rc != 0 || owned.is_null() {
            self.dropped.fetch_add(1, Ordering::Relaxed);
            return;
        }
        let copied = unsafe { copy_pixel_buffer(ptr, owned) };
        if !copied {
            unsafe { CFRelease(owned) };
            self.dropped.fetch_add(1, Ordering::Relaxed);
            return;
        }

        let owned_ref: &CVPixelBuffer = unsafe { &*owned.cast::<CVPixelBuffer>() };
        let pts = match track.last_pts {
            Some((last, _)) => next_pts(last, pts),
            None => pts,
        };
        let appended = unsafe { track.adaptor.appendPixelBuffer_withPresentationTime(owned_ref, pts) };

        if appended {
            self.video_frames.fetch_add(1, Ordering::Relaxed);
            // Tampon SERBEST BIRAKILMIYOR, saklanıyor: ekran durduğunda tekrar
            // edilecek (bkz. `tick_repeat`). Eskisi burada düşüp bırakılıyor.
            track.last_frame = Some(RetainedBuffer(owned));
            track.last_pts = Some((pts, std::time::Instant::now()));
        } else {
            // İlk başarısızlık sessiz kalmasın: yazıcı hata durumuna düştüyse
            // bundan SONRAKİ her ekleme de başarısız olur ve kayıt boş çıkar.
            if self.dropped.fetch_add(1, Ordering::Relaxed) == 0 {
                log::warn!(
                    "ilk kare eklenemedi — durum {:?}, sebep: {}",
                    unsafe { self.writer.status() },
                    describe(unsafe { self.writer.error() })
                );
            }
            unsafe { CFRelease(owned) };
        }
    }

    /// Ekran DURDUYSA son kareyi yeniden yazar; zaman damgasını kendi hesaplar.
    ///
    /// ## Neden gerekli
    ///
    /// ScreenCaptureKit ekran değişmediğinde önce piksel taşımayan `Idle` kareler
    /// yolluyor, sonra onları da kesiyor. Sonucu ölçülmemişti: hareketsiz bir ekranın
    /// 20 saniyelik kaydında ses izi 20,05 sn, GÖRÜNTÜ izi 0,067 sn çıkıyordu (tek
    /// kare). Böyle bir dosya oynatıcıda anında biten bir videodur — kullanıcı sabit
    /// bir ekranı anlatırken tam olarak bu oluyor.
    ///
    /// Tekrarı `Idle` karelere bağlamak yetmedi (görüntü izi 10,8 sn'de kaldı, çünkü
    /// SCK bir süre sonra onları da göndermiyor). Bu yüzden çağrı bir ZAMANLAYICIDAN
    /// geliyor ve damga son gerçek kareden geçen süreyle türetiliyor — SCK'nın zaman
    /// çizgisinde kalınıyor.
    ///
    /// Bedeli yok: H.264 birebir aynı kareyi birkaç bitlik P-kare olarak kodluyor.
    /// `min_gap`ten daha yakın bir tekrar yazılmıyor.
    pub fn tick_repeat(&self, min_gap: std::time::Duration) -> bool {
        let mut track = self.video.lock().unwrap();
        if track.finished {
            return false;
        }
        let Some((base, at)) = track.last_pts else { return false };
        let elapsed = at.elapsed();
        if elapsed < min_gap {
            return false;
        }
        let Some(buf) = &track.last_frame else { return false };
        if !unsafe { track.adaptor.assetWriterInput().isReadyForMoreMediaData() } {
            return false;
        }
        let pts = next_pts(base, advance(base, elapsed));
        let pixels: &CVPixelBuffer = unsafe { &*buf.0.cast::<CVPixelBuffer>() };
        let ok = unsafe { track.adaptor.appendPixelBuffer_withPresentationTime(pixels, pts) };
        if ok {
            self.video_frames.fetch_add(1, Ordering::Relaxed);
            track.last_pts = Some((pts, std::time::Instant::now()));
        } else {
            self.dropped.fetch_add(1, Ordering::Relaxed);
        }
        ok
    }

    /// Bir ses örneği ekler. Oturum başlamadıysa sessizce atılır.
    ///
    /// # Safety
    /// `ptr` geçerli bir `CMSampleBufferRef` olmalı.
    pub unsafe fn append_audio(&self, ptr: *mut std::ffi::c_void) {
        if !self.session_started.load(Ordering::Acquire) {
            return; // ilk görüntü karesi henüz gelmedi
        }
        let Some(audio) = &self.audio else { return };
        let Some(sample) = (unsafe { Self::as_sample(ptr) }) else { return };
        let input = audio.lock().unwrap();
        if !input.isReadyForMoreMediaData() {
            self.audio_dropped.fetch_add(1, Ordering::Relaxed);
            return;
        }
        if unsafe { input.appendSampleBuffer(sample) } {
            self.audio_samples.fetch_add(1, Ordering::Relaxed);
        } else {
            // İlk ses hatası sessiz kalmasın: biçim uyuşmazlığı tüm sesi düşürür.
            if self.audio_dropped.fetch_add(1, Ordering::Relaxed) == 0 {
                log::warn!("ilk ses örneği eklenemedi — sebep: {}", describe(unsafe { self.writer.error() }));
            }
        }
    }

    /// Girdileri kapatır ve dosyayı sonlandırır. Tamamlanana kadar BLOKLAR.
    pub fn finish(&self, timeout: std::time::Duration) -> Result<(), String> {
        unsafe {
            if !self.session_started.load(Ordering::Acquire) {
                // Hiç kare gelmedi — oturum açılmadı, sonlandıracak bir şey yok.
                self.writer.cancelWriting();
                return Err("hiç kare yakalanamadı".into());
            }

            {
                let mut track = self.video.lock().unwrap();
                track.finished = true;
                track.adaptor.assetWriterInput().markAsFinished();
            }
            if let Some(a) = &self.audio {
                a.lock().unwrap().markAsFinished();
            }

            let (tx, rx) = std::sync::mpsc::channel::<()>();
            let block = block2::RcBlock::new(move || {
                let _ = tx.send(());
            });
            self.writer.finishWritingWithCompletionHandler(&block);

            // Zaman aşımı: sonlandırma takılırsa çağıran sonsuza dek beklemesin.
            let waited = rx.recv_timeout(timeout);

            let frames = self.video_frames.load(Ordering::Relaxed);
            let dropped = self.dropped.load(Ordering::Relaxed);
            let a_ok = self.audio_samples.load(Ordering::Relaxed);
            let a_drop = self.audio_dropped.load(Ordering::Relaxed);
            if dropped > 0 || a_drop > 0 {
                log::warn!(
                    "{frames} kare yazıldı ({dropped} düşürüldü), {a_ok} ses örneği ({a_drop} düşürüldü)"
                );
            } else {
                log::info!("{frames} kare yazıldı, {a_ok} ses örneği");
            }

            if waited.is_err() {
                return Err("sonlandırma zaman aşımına uğradı".into());
            }
            if self.writer.status() == AVAssetWriterStatus::Failed {
                return Err(format!("yazma başarısız: {}", describe(self.writer.error())));
            }
            Ok(())
        }
    }
}

/// Yazıcının hatası, kök nedeniyle. `{:?}` iç hatayı yalnız bellek adresi olarak basıyordu;
/// -11800 ("işlem tamamlanamadı") ise tek başına hiçbir şey söylemiyor.
fn describe(error: Option<Retained<NSError>>) -> String {
    let mut chain = Vec::new();
    let mut next = error;
    while let Some(e) = next {
        let why = e.localizedFailureReason().unwrap_or_else(|| e.localizedDescription());
        chain.push(format!("{} {} ({why})", e.domain(), e.code()));
        next = e.underlyingErrors().firstObject();
    }
    if chain.is_empty() { "bilinmiyor".into() } else { chain.join(" ← ") }
}

/// Ardışık iki karenin damgaları arasındaki en küçük aralık.
const MIN_STEP: std::time::Duration = std::time::Duration::from_millis(1);

/// Karenin yazılacağı damga: kendi damgası, ama son yazılandan en az [`MIN_STEP`] sonra.
///
/// `AVAssetWriter` geri giden damgada `Failed` durumuna düşüyor ve kaydın TAMAMI gidiyor.
/// Gerçek kareler geride kalabiliyor: damgaları ekranda göründükleri an, bize ulaşmaları
/// ise daha sonra. O arada [`AssetWriter::tick_repeat`] bir tekrar yazdıysa ve bu kare bir
/// öncekinden geç ulaştıysa damgası tekrarın gerisinde. Kare atılmıyor, öne alınıyor: ekran
/// o andan sonra yine durursa videoda kalacak görüntü bu.
fn next_pts(last: CMTime, pts: CMTime) -> CMTime {
    let mut earliest = advance(last, MIN_STEP);
    // Kaba ölçekte 1 ms sıfıra yuvarlanabilir.
    earliest.value = earliest.value.max(last.value + 1);
    // Ölçekler farklı olabilir; çapraz çarpılıyor.
    let ours = i128::from(pts.value) * i128::from(earliest.timescale.max(1));
    let floor = i128::from(earliest.value) * i128::from(pts.timescale.max(1));
    if ours < floor { earliest } else { pts }
}

/// Bir zaman damgasını verilen süre kadar ilerletir.
///
/// Ayrı bir fonksiyon çünkü sessizce yanlış olabilecek tek yer burası: `value`
/// saniye değil, `timescale` biriminde. Ölçeği unutmak izleri saatlerce kaydırırdı.
fn advance(base: CMTime, by: std::time::Duration) -> CMTime {
    let ts = base.timescale.max(1);
    CMTime {
        value: base.value + (by.as_secs_f64() * ts as f64).round() as i64,
        timescale: ts,
        flags: base.flags,
        epoch: base.epoch,
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn zaman_damgasi_olcek_biriminde_ilerliyor() {
        let base = objc2_core_media::CMTime {
            value: 1_000,
            timescale: 600,
            flags: objc2_core_media::CMTimeFlags(1),
            epoch: 0,
        };
        // 0,5 sn × 600 = 300 birim. CMTime PAKETLİ bir yapı, alanlarına referans
        // alınamıyor — önce kopyalanıyorlar.
        let a = advance(base, std::time::Duration::from_millis(500));
        let (v, ts, fl, ep) = (a.value, a.timescale, a.flags.0, a.epoch);
        assert_eq!(v, 1_300);
        assert_eq!(ts, 600);
        assert_eq!(fl, 1);
        assert_eq!(ep, 0);
        // Sıfır ölçek gelirse 1'e sabitleniyor — 0'a bölme yok.
        let bozuk = objc2_core_media::CMTime { value: 5, timescale: 0, ..base };
        let bts = advance(bozuk, std::time::Duration::from_secs(2)).timescale;
        assert_eq!(bts, 1);
    }

    use super::*;

    /// Kroma düzlemi TAM kopyalanıyor mu?
    ///
    /// Üretimde çıkan hata buydu: satır uzunluğu düzlemin PİKSEL genişliğinden
    /// hesaplanıyordu, oysa 420v'nin kroma düzleminde her piksel 2 bayt (Cb+Cr iç
    /// içe). Satırların yalnız ilk yarısı kopyalanıyor, kalanı sıfır kalıyordu —
    /// sıfır kroma yeşil demek, kullanıcı da "ekranın yarısı yeşil" olarak gördü.
    ///
    /// Test hedefi bilerek dolgu (0xAA) ile başlatıyor: eksik kopyalanan her bayt
    /// bu değerle yakalanır.
    #[test]
    fn kroma_duzlemi_satirlarin_tamamini_kopyaliyor() {
        const W: usize = 64;
        const H: usize = 32;
        const K_420V: u32 = 0x3432_3076; // '420v'

        unsafe fn make(fill: u8) -> *mut std::ffi::c_void {
            let mut pb: *mut std::ffi::c_void = std::ptr::null_mut();
            let rc = unsafe {
                CVPixelBufferCreate(std::ptr::null(), W, H, K_420V, std::ptr::null(), &mut pb)
            };
            assert_eq!(rc, 0, "CVPixelBufferCreate başarısız");
            unsafe {
                CVPixelBufferLockBaseAddress(pb, 0);
                for i in 0..CVPixelBufferGetPlaneCount(pb) {
                    let base = CVPixelBufferGetBaseAddressOfPlane(pb, i);
                    let stride = CVPixelBufferGetBytesPerRowOfPlane(pb, i);
                    let rows = CVPixelBufferGetHeightOfPlane(pb, i);
                    std::ptr::write_bytes(base, fill, stride * rows);
                }
                CVPixelBufferUnlockBaseAddress(pb, 0);
            }
            pb
        }

        unsafe {
            // Kaynak: her bayt 0x5A. Hedef: her bayt 0xAA (kopyalanmayan yer belli olsun).
            let src = make(0x5A);
            let dst = make(0xAA);
            assert!(copy_pixel_buffer(src, dst), "kopyalama başarısız");

            CVPixelBufferLockBaseAddress(dst, K_CV_READ_ONLY);
            let planes = CVPixelBufferGetPlaneCount(dst);
            assert_eq!(planes, 2, "420v iki düzlemli olmalı (Y + CbCr)");

            for i in 0..planes {
                let base = CVPixelBufferGetBaseAddressOfPlane(dst, i);
                let stride = CVPixelBufferGetBytesPerRowOfPlane(dst, i);
                let rows = CVPixelBufferGetHeightOfPlane(dst, i);
                let bytes = std::slice::from_raw_parts(base, stride * rows);
                let kalan = bytes.iter().filter(|&&b| b == 0xAA).count();
                assert_eq!(
                    kalan, 0,
                    "düzlem {i}: {kalan} bayt kopyalanmadı ({} baytın)                       — kroma yarısı eksik kalırsa görüntü yeşile döner",
                    bytes.len()
                );
            }
            CVPixelBufferUnlockBaseAddress(dst, K_CV_READ_ONLY);
            CFRelease(src);
            CFRelease(dst);
        }
    }

    /// Akışın verdiği biçimde (420v) düz bir kare. Çağıran `CFRelease` ile bırakıyor.
    fn frame() -> *mut std::ffi::c_void {
        const K_420V: u32 = 0x3432_3076;
        let mut pb: *mut std::ffi::c_void = std::ptr::null_mut();
        let rc = unsafe {
            CVPixelBufferCreate(std::ptr::null(), 320, 240, K_420V, std::ptr::null(), &mut pb)
        };
        assert_eq!(rc, 0, "CVPixelBufferCreate başarısız");
        pb
    }

    /// Ekranda `ms` anında görünen karenin damgası; ScreenCaptureKit nanosaniye ölçeği veriyor.
    fn at(ms: i64) -> objc2_core_media::CMTime {
        objc2_core_media::CMTime {
            value: 5_000_000_000 + ms * 1_000_000,
            timescale: 1_000_000_000,
            flags: objc2_core_media::CMTimeFlags(1),
            epoch: 0,
        }
    }

    fn writer(name: &str) -> (AssetWriter, std::path::PathBuf) {
        let path = std::env::temp_dir().join(format!("copyboard-{name}-{}.mp4", std::process::id()));
        let _ = std::fs::remove_file(&path);
        let w = AssetWriter::new(&path, 320, 240, 60, 5_000_000, false).expect("yazıcı kurulamadı");
        (w, path)
    }

    const FINISH: std::time::Duration = std::time::Duration::from_secs(10);

    /// Ekran bir süre durup yeniden oynayınca kayıt TAMAMEN gidiyordu (-11800).
    ///
    /// Zamanlayıcı son kareyi "şimdi"nin damgasıyla tekrarlıyor; ondan önce ekrana gelmiş
    /// ama bize sonra ulaşan kare geride kalıyor. GitHub'ın Mac'inde ölçüldü: tam ekran bir
    /// uygulamanın hareketsiz bir bölgesinin kaydı 37. karede bozuldu.
    #[test]
    fn tekrardan_geride_kalan_kare_kaydi_bozmuyor() {
        use std::time::Duration;
        let (w, path) = writer("geride");
        let kare = frame();
        let put = |ms| {
            unsafe { w.append_video(kare, at(ms)) };
            std::thread::sleep(Duration::from_millis(30));
        };
        put(0);
        put(33);
        put(66);
        std::thread::sleep(Duration::from_millis(100));
        assert!(w.tick_repeat(Duration::ZERO), "durgun ekranda tekrar yazılmadı");
        // Tekrarın damgası 190 ms'yi geçti; bu kare ekrana 120. ms'de gelmişti.
        put(120);
        put(400);
        put(433);
        let result = w.finish(FINISH);
        let dropped = w.dropped.load(Ordering::Relaxed);
        let bytes = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        unsafe { CFRelease(kare) };
        let _ = std::fs::remove_file(&path);
        assert_eq!(result, Ok(()));
        assert_eq!(dropped, 0, "hiçbir kare düşmemeli");
        assert!(bytes > 0);
    }

    /// Kareler ve tekrarlar ayrı thread'lerden AYNI ANDA geliyor. Kilitler ters sırayla
    /// alındığında ikisi birbirini bekliyor ve kayıt bir daha durdurulamıyordu.
    #[test]
    fn kareler_ve_tekrarlar_ayni_anda_yazilabiliyor() {
        use std::time::{Duration, Instant};
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let (w, path) = writer("eszamanli");
            let kare = frame();
            let live = AtomicBool::new(true);
            std::thread::scope(|s| {
                s.spawn(|| {
                    while live.load(Ordering::Relaxed) {
                        w.tick_repeat(Duration::ZERO);
                        std::thread::sleep(Duration::from_micros(300));
                    }
                });
                let t0 = Instant::now();
                for i in 0..500 {
                    // Teslim gecikmesi 0-8 ms arasında oynuyor.
                    let shown = t0.elapsed().as_millis() as i64 - (i % 5) * 2;
                    unsafe { w.append_video(kare, at(shown)) };
                    std::thread::sleep(Duration::from_millis(2));
                }
                live.store(false, Ordering::Relaxed);
            });
            let result = w.finish(FINISH);
            unsafe { CFRelease(kare) };
            let _ = std::fs::remove_file(&path);
            let _ = tx.send(result);
        });
        let result = rx.recv_timeout(Duration::from_secs(30)).expect("kare ve tekrar birbirini kilitledi");
        assert_eq!(result, Ok(()));
    }

    /// Zamanlayıcı en çok 250 ms geç uyanıyor; o arada kayıt bitmiş olabilir.
    #[test]
    fn biten_kayda_kare_eklenmiyor() {
        let (w, path) = writer("bitti");
        let kare = frame();
        unsafe { w.append_video(kare, at(0)) };
        let result = w.finish(FINISH);
        assert!(!w.tick_repeat(std::time::Duration::ZERO));
        unsafe { w.append_video(kare, at(50)) };
        let frames = w.video_frames.load(Ordering::Relaxed);
        unsafe { CFRelease(kare) };
        let _ = std::fs::remove_file(&path);
        assert_eq!(result, Ok(()));
        assert_eq!(frames, 1);
    }

    #[test]
    fn damga_son_yazilanin_gerisine_dusmuyor() {
        let ms = |t: CMTime| (t.value as f64 / f64::from(t.timescale) * 1000.0 - 5000.0).round() as i64;
        assert_eq!(ms(next_pts(at(100), at(116))), 116, "ilerideki damgaya dokunulmuyor");
        assert_eq!(ms(next_pts(at(100), at(100))), 101, "aynı damga öne alınıyor");
        assert_eq!(ms(next_pts(at(100), at(40))), 101, "geride kalan damga öne alınıyor");
        // Başka ölçekte verilen damga: 5,2 sn = 3120/600, son yazılandan (5,1 sn) ileride.
        let coarse = CMTime { value: 3_120, timescale: 600, ..at(0) };
        assert_eq!(ms(next_pts(at(100), coarse)), 200);
        // 1 ms'nin sıfıra yuvarlandığı kaba ölçekte de ilerliyor.
        let whole = CMTime { value: 7, timescale: 1, ..at(0) };
        let next = next_pts(whole, whole).value;
        assert_eq!(next, 8);
    }

    #[test]
    fn kalite_kademesi_bit_hizina_donusuyor() {
        // Electron'daki değerlerin aynısı olmalı — kaydın "eskisi gibi" görünmesi
        // buna bağlı.
        assert_eq!(quality_bitrate("ultra"), 50_000_000);
        assert_eq!(quality_bitrate("high"), 25_000_000);
        assert_eq!(quality_bitrate("medium"), 10_000_000);
        assert_eq!(quality_bitrate("low"), 5_000_000);
        // Bilinmeyen değer high'a düşer — kullanıcının kaydını bozmaktansa büyük
        // dosya üretmek yeğdir (quality_scale ile aynı politika).
        assert_eq!(quality_bitrate("bilinmeyen"), 25_000_000);
    }

    #[test]
    fn tavan_electron_hedefinin_altinda_kalmiyor() {
        // Ölçülen SCRecordingOutput tavanı ~10 Mbps'ti. Her kademe en az onun kadar
        // olmalı, yoksa "düzeltme" bazı kademelerde gerileme olurdu.
        for q in ["ultra", "high", "medium"] {
            assert!(
                quality_bitrate(q) >= 10_000_000,
                "{q} ölçülen tavanın altında"
            );
        }
    }
}
