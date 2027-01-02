//! Print Screen tuşunu Windows'un ekran alıntısından önce alır.
//!
//! ## Neden `RegisterHotKey` değil
//!
//! Windows 11 bu tuşu kendi aracına ayırıyor. `RegisterHotKey(VK_SNAPSHOT)` yine "oldu"
//! dönüyor ama basış gelmiyor, Ekran Alıntısı açılıyor. Aynı anda birkaç program birden
//! "oldu" cevabı alabiliyor (26200'de ölçüldü, 2027-01-01), yani cevap bir şey kanıtlamıyor.
//! Alçak düzey klavye kancası tuşu ondan önce görüyor: kullanıcının Windows ayarına
//! dokunulmuyor, CopyBoard kapanınca tuş kendiliğinden Windows'a dönüyor.
//!
//! Böyle bir kancadan bütün tuşlar geçer. Burada yalnız Print Screen'e bakılıyor, kalanı
//! okunmadan bırakılıyor. Kanca yalnız tuş bir araca verilmişken ya da ayarlardaki bir
//! kısayol kutusu tuş beklerken takılı.
//!
//! Windows, klavyeyi ham girdiye (raw input) kaydetmiş bir programın kancasını kendi penceresi
//! öndeyken ATLIYOR; tuş hiçbir kancaya uğramadan Windows'a gidiyor. Pencere kütüphanesi bunu
//! kendiliğinden yapıyor, `lib.rs` açılışta kapatıyor.
//!
//! Sınırı: yönetici olarak çalışan bir pencere öndeyken Windows kancayı çağırmıyor, tuş o
//! sırada yine Windows'un.

use std::cell::{Cell, OnceCell};
use std::sync::mpsc::{channel, Sender};
use std::sync::Mutex;
use std::thread::JoinHandle;

use windows::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
use windows::Win32::System::LibraryLoader::GetModuleHandleW;
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT, VK_SNAPSHOT,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, GetMessageW, PeekMessageW, PostThreadMessageW, SetTimer, SetWindowsHookExW,
    UnhookWindowsHookEx, HC_ACTION, HHOOK, KBDLLHOOKSTRUCT, MSG, PM_NOREMOVE, WH_KEYBOARD_LL,
    WM_KEYUP, WM_QUIT, WM_SYSKEYUP, WM_TIMER,
};

/// Windows, cevabı geciken kancayı HABER VERMEDEN söküyor (uykudan uyanış, ağır yük); bunu
/// sormanın yolu yok. Kanca bu aralıkla yenileniyor ki tuş kalıcı olarak ölmesin.
const RENEW_MS: u32 = 60_000;

/// Basılı tutulan tuşun iki tekrarı arasında en çok bu kadar geçer (Windows'un en uzun ilk
/// beklemesi 1 sn).
const REPEAT_GAP_MS: u32 = 1_200;

/// Kancanın thread'i, kimliğiyle. Yalnız tuş bizdeyken yaşıyor.
type HookThread = (u32, JoinHandle<()>);

static CURRENT: Mutex<Option<HookThread>> = Mutex::new(None);

thread_local! {
    static ON_PRESS: OnceCell<Box<dyn Fn()>> = const { OnceCell::new() };
    static KEY: Cell<Key> = const { Cell::new(Key { last_down: None }) };
}

/// Tuşu alır. `on_press` her basışta bir kez, kancanın thread'inde çağrılıyor ve hemen
/// dönmeli: o dönene dek bütün klavye bekliyor. `false`: kanca takılamadı.
pub fn take(on_press: impl Fn() + Send + 'static) -> bool {
    let mut current = CURRENT.lock().unwrap();
    stop(current.take());
    let (started, thread_id) = channel();
    let thread = std::thread::spawn(move || {
        ON_PRESS.with(|f| f.set(Box::new(on_press)).ok());
        watch(started);
    });
    *current = thread_id.recv().ok().map(|id| (id, thread));
    current.is_some()
}

/// Tuşu Windows'a geri verir. Döndüğünde kanca sökülmüş oluyor.
pub fn release() {
    stop(CURRENT.lock().unwrap().take());
}

fn stop(hook: Option<HookThread>) {
    let Some((id, thread)) = hook else { return };
    // SAFETY: thread'in ileti kuyruğu, kimliği bize ulaşmadan önce kurulmuştu.
    match unsafe { PostThreadMessageW(id, WM_QUIT, WPARAM(0), LPARAM(0)) } {
        Ok(()) => {
            let _ = thread.join();
        }
        Err(e) => log::error!("Print Screen kancası durdurulamadı: {e}"),
    }
}

/// Kancayı takar ve [`release`]e dek yaşatır. Takılamazsa `started`a hiçbir şey gelmiyor.
fn watch(started: Sender<u32>) {
    let mut msg = MSG::default();
    // SAFETY: bütün çağrılar bu thread'in kendi kuyruğu ve kendi kancası üzerinde.
    unsafe {
        let _ = PeekMessageW(&mut msg, None, 0, 0, PM_NOREMOVE); // kuyruğu kurduruyor
        let Some(mut hook) = install() else { return };
        SetTimer(None, 0, RENEW_MS, None);
        let _ = started.send(GetCurrentThreadId());
        // Kanca bu thread ileti beklerken çağrılıyor.
        while GetMessageW(&mut msg, None, 0, 0).0 > 0 {
            if msg.message == WM_TIMER {
                if let Some(fresh) = install() {
                    let _ = UnhookWindowsHookEx(std::mem::replace(&mut hook, fresh));
                }
            }
        }
        let _ = UnhookWindowsHookEx(hook);
    }
}

unsafe fn install() -> Option<HHOOK> {
    let module = unsafe { GetModuleHandleW(None) }.ok()?;
    match unsafe { SetWindowsHookExW(WH_KEYBOARD_LL, Some(on_key), Some(module.into()), 0) } {
        Ok(hook) => Some(hook),
        Err(e) => {
            log::error!("Print Screen kancası takılamadı: {e}");
            None
        }
    }
}

unsafe extern "system" fn on_key(code: i32, w: WPARAM, l: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        // SAFETY: WH_KEYBOARD_LL'de `l` her zaman geçerli bir KBDLLHOOKSTRUCT'ı gösteriyor.
        let event = unsafe { &*(l.0 as *const KBDLLHOOKSTRUCT) };
        if event.vkCode == VK_SNAPSHOT.0 as u32 {
            let mut key = KEY.get();
            let verdict = if matches!(w.0 as u32, WM_KEYUP | WM_SYSKEYUP) {
                key.up()
            } else {
                key.down(no_modifiers(), event.time)
            };
            KEY.set(key);
            if verdict == Verdict::Open {
                ON_PRESS.with(|f| f.get().map(|f| f()));
            }
            if verdict != Verdict::Pass {
                return LRESULT(1);
            }
        }
    }
    unsafe { CallNextHookEx(None, code, w, l) }
}

/// Alt+PrtSc etkin pencereyi, Win+PrtSc dosyayı alıyor: onlar Windows'ta kalıyor.
fn no_modifiers() -> bool {
    [VK_CONTROL, VK_MENU, VK_SHIFT, VK_LWIN, VK_RWIN]
        .into_iter()
        // SAFETY: yalnız tuşun o anki hâlini okuyor.
        .all(|k| unsafe { GetAsyncKeyState(k.0 as i32) } >= 0)
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Verdict {
    /// Yeni basış: araç açılacak, tuş Windows'a gitmeyecek.
    Open,
    /// Aynı basışın devamı: yalnız yutulacak.
    Swallow,
    /// Bizim değil.
    Pass,
}

#[derive(Clone, Copy)]
struct Key {
    /// Yuttuğumuz basışın son tekrarı (sistem saati, ms); tuş bizim değilse `None`.
    last_down: Option<u32>,
}

impl Key {
    fn down(&mut self, plain: bool, time: u32) -> Verdict {
        // Bırakışı görülmemiş olabilir (araya kilit ekranı ya da yönetici penceresi girdi):
        // uzun sessizlikten sonra gelen basış tekrar değil, yeni.
        let repeating = self.last_down.is_some_and(|last| time.wrapping_sub(last) < REPEAT_GAP_MS);
        if !repeating && !plain {
            self.last_down = None;
            return Verdict::Pass;
        }
        self.last_down = Some(time);
        if repeating { Verdict::Swallow } else { Verdict::Open }
    }

    /// Basışını yuttuğumuz tuşun bırakışı da yutuluyor: öndeki uygulama yarım bir tuş görmesin.
    fn up(&mut self) -> Verdict {
        if self.last_down.take().is_some() { Verdict::Swallow } else { Verdict::Pass }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn key() -> Key {
        Key { last_down: None }
    }

    #[test]
    fn basili_tutmak_bir_kez_aciyor() {
        let mut k = key();
        assert_eq!(k.down(true, 1_000), Verdict::Open);
        assert_eq!(k.down(true, 2_000), Verdict::Swallow);
        assert_eq!(k.down(false, 2_030), Verdict::Swallow, "tutarken Shift'e basıldı");
        assert_eq!(k.up(), Verdict::Swallow);
        assert_eq!(k.down(true, 2_100), Verdict::Open, "hemen ardından yeni basış");
    }

    #[test]
    fn degistiriciyle_basilan_windowsta_kaliyor() {
        let mut k = key();
        assert_eq!(k.down(false, 1_000), Verdict::Pass);
        assert_eq!(k.up(), Verdict::Pass);
    }

    #[test]
    fn birakisi_kacan_tus_kilitlenmiyor() {
        let mut k = key();
        assert_eq!(k.down(true, u32::MAX - 100), Verdict::Open);
        assert_eq!(k.down(true, 5_000), Verdict::Open, "sistem saati bu arada başa döndü");
    }

    #[test]
    fn kanca_takilip_sokuluyor() {
        assert!(take(|| {}));
        assert!(take(|| {}), "yeni seçim eskisinin yerine geçiyor");
        release(); // sökülmezse burada asılı kalırdı
        assert!(CURRENT.lock().unwrap().is_none());
    }
}
