// Süre ve dosya boyutu, okunur biçimde: kayıt bildirimi (toast) ve Videolar bölümü ortak.
// render-utils.js gibi düz betik; i18n.js'ten sonra yüklenmeli.
(function () {
    const lang = window.CopyBoardI18n && window.CopyBoardI18n.lang;
    const locale = lang === 'en' ? 'en-GB' : 'tr-TR';
    const pad = (n) => String(n).padStart(2, '0');

    // 8,4 sn → "0:08" · 1 saatten uzunsa "1:02:05". Bilinmiyorsa boş.
    function duration(seconds) {
        if (!(seconds > 0)) return '';
        const s = Math.max(1, Math.round(seconds));
        const h = Math.floor(s / 3600);
        const m = Math.floor(s / 60) % 60;
        return h ? `${h}:${pad(m)}:${pad(s % 60)}` : `${m}:${pad(s % 60)}`;
    }

    function size(bytes) {
        if (!(bytes > 0)) return '';
        const units = ['KB', 'MB', 'GB'];
        let n = bytes / 1024;
        let unit = 0;
        while (n >= 1000 && unit < units.length - 1) {
            n /= 1024;
            unit++;
        }
        const text = Math.max(n, unit ? 0.1 : 1).toLocaleString(locale, { maximumFractionDigits: unit ? 1 : 0 });
        return `${text} ${units[unit]}`;
    }

    window.CopyBoardMedia = { duration, size };
})();
