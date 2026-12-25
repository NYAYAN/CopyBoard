//! Windows panosunu AÇMADAN sorulanlar (açanlar: `clipboard`).
//!
//! macOS tarafıyla aynı iki gerekçe: `GetClipboardSequenceNumber` ile ucuz değişim
//! tespiti, ve parola yöneticilerinin yazdığı sentinel formatların tanınması.
//!
//! Windows'ta üç farklı sentinel format dolaşımda — hangisini yazacağı uygulamaya
//! göre değişiyor, bu yüzden üçü de kontrol ediliyor.

use windows::core::w;
use windows::Win32::System::DataExchange::{
    GetClipboardSequenceNumber, IsClipboardFormatAvailable, RegisterClipboardFormatW,
};

const CONCEALED_FORMATS: [windows::core::PCWSTR; 3] = [
    w!("Clipboard Viewer Ignore"),
    w!("ExcludeClipboardContentFromMonitorProcessing"),
    w!("CanIncludeInClipboardHistory"),
];

pub fn change_count() -> i64 {
    unsafe { GetClipboardSequenceNumber() as i64 }
}

pub fn is_concealed() -> bool {
    CONCEALED_FORMATS.iter().any(|name| unsafe {
        let id = RegisterClipboardFormatW(*name);
        id != 0 && IsClipboardFormatAvailable(id).is_ok()
    })
}
