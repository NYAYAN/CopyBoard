// Otomatik kaydırma: tekerleği uygulama çevirirken sıradaki adımı bu modül seçiyor.
//
// stitcher.js gibi saf mantık: DOM'a, saate ve tekerleğe dokunmuyor. Birleştiricinin kararını
// (`frame`) ve gerçekten gönderilen tıkları (`sent`) duyuyor, `next` ile "şimdi kaç tık" diyor.
// Bu yüzden gerçek birleştirici ve sahte bir sayfayla sınanabiliyor (test/autoscroll.test.mjs).
//
// Baştan bilinmeyen iki şey var; ikisi de VARSAYILMIYOR, ölçülüyor:
//   - bir tık kaç piksel (uygulamaya, fare ayarına, ekran ölçeğine göre 16-300);
//   - sayfa ne kadar geç tepki veriyor (50 ms de oluyor 1 sn de; ilk tıklar hiç ulaşmayabiliyor).
//
// Önceki döngü gecikmeyi hesaba katmıyordu (kontrol listesi C7): sayfa 250-300 ms geç kalınca
// 40 px'lik tıkı 8 px sanıp beş kat hızlı kaydırıyor, 700 ms geç kalınca yönü ters çeviriyordu.
// İkisinde de resimde yalnız sayfanın başı kalıyordu.
//
// KURAL: gönderilmiş ama karede henüz görülmemiş kayma ("yoldaki"), birleştiricinin tek karede
// izleyebileceğini aşmaz. Sayfa ne kadar geç kalırsa kalsın, yoldakilerin hepsi bir anda görünse
// bile o kare eşleşir. Yine de kaybolursa ileri gidilmiyor: birleştirici tabanı tuttuğu için
// sayfa geri çevrilip yeniden bulunuyor.

export const AUTO = {
    // Hız: `next` çağrısı başına hedef, bölge yüksekliğinin oranı. Temiz birleşimlerde yavaşça
    // artıyor, kayıpta düşüyor. Kullanıcıya "yavaşla" demek yerine sistem kendi yavaşlıyor.
    startPct: 0.08,
    minPct: 0.02,
    maxPct: 0.20,
    slowFactor: 0.6,
    speedRecover: 1.03,
    slowAfterRejects: 6,     // bu kadar arka arkaya ret: ilerleme yok
    // Yoldaki kaymanın tavanı, birleştiricinin erişiminin (`stitcher.reach`) oranı. Erişimin
    // son dilimi gerçek sayfalarda güvenilmez: orada `ambiguous` retleri başlıyor (ölçüldü).
    window: 0.8,
    maxNotches: 20,

    firstFrameMs: 1000,      // ilk kare gelmeden kaydırılırsa sayfanın başı kaybolur
    minMove: 3,              // px; altı eşleştirme gürültüsü olabilir
    // Hareket görülene dek tek tek gönderilen tıkların anları ve yönleri (ms, ilkinden beri).
    // Aşağısı yanıt vermezse yukarısı (sayfa sonunda olabilir), sonra yine aşağısı (ilk tıklar
    // hiç ulaşmamış olabilir). Seyrek: hepsi birden geç gelirse de erişimi aşmasın.
    probes: [[0, -1], [400, -1], [1000, -1], [1500, 1], [1900, 1], [2500, -1], [2900, -1]],
    settleMs: 130,           // sayfa bu kadar süredir aynı yerdeyse durmuştur
    lostMs: 700,             // beklenen hareket bu kadar gecikirse: tık kaybolmuş ya da sayfa bitmiş
    giveUpMs: 3500,          // hiç kıpırdamadıysa kullanıcı kendi kaydırıyor
    maxLatency: 1000,        // başta uyuyan uygulama gecikmeyi olduğundan uzun gösterir
    maxLosses: 4             // arada ilerleme olmadan bu kadar kayıp: burada yürümüyor
};

/// `height`: bölgenin satır sayısı. `reach()`: birleştiricinin o an izleyebildiği en büyük kayma.
export function createAutoScroll({ height, reach, now, options = {} }) {
    const o = { ...AUTO, ...options };

    // wake: hareket bekleniyor, tek tek tık → settle: gönderilenlerin hepsi görünsün →
    // measure: TEK tıkla ölçüm → run: sürekli kaydırma. seek: kayboldu, sayfa aranıyor.
    let stage = 'wake';
    let failed = false;
    let dir = -1;            // gönderilecek tekerleğin işareti: -1 aşağı, +1 yukarı
    let want = 0;            // sayfanın gittiği yön, konum işaretiyle; ilk hareketten öğreniliyor
    let gain = 0;            // +1 tıkın konumda yaptığı değişiklik, px (çoğu yerde eksi); 0: ölçülmedi
    let pct = o.startPct;
    let budget = 0;          // hedef hız bir tıktan küçük olabiliyor: birikince tık gidiyor

    // Konumlar ilk kareye göre, piksel; sayfada aşağısı artı.
    let pos = 0;             // son eşleşen kare
    let base = 0;            // birleştiricinin tuttuğu taban
    let origin = 0;          // `total` bu yerden beri sayılıyor
    let total = 0;           // o yerden beri gönderilen tıkların işaretli toplamı
    let count = 0;           // baştan beri gönderilen tık
    let asking = 0;          // ölçüm başlarken sayfa neredeydi
    let doubted = false;     // ilk ölçüm ilk harekete ters düştü
    let recent = [];         // görünmesine henüz vakit olmayan tıklar: { at, n }

    let lost = false;        // son kare eşleşmedi
    let rejects = 0;
    let losses = 0;
    let lossAt = 0;          // son kayıpta taban neredeydi
    let search = [];         // kayıp sayfanın aranacağı yönler: { dir, left } (en çok kaç tık)

    let ready = false;       // ilk kare geldi mi
    let sentAt = 0;
    let movedAt = now;       // sayfanın yeri (ya da eşleşmeyen kare) son ne zaman değişti
    let asked = {};          // sayfa dururken gönderilen ilk tık, yön başına
    let answeredAt = 0;      // ondan sonraki ilk hareket; ikisinin farkı gecikme
    let latency = 0;
    const startedAt = now;

    /// Sayfa duruyor: bundan sonraki ilk tıkın yanıtı gecikmeyi gösterecek.
    function listen() {
        asked = {};
        answeredAt = 0;
    }

    function heard(way = dir, least = 0) {
        if (!answeredAt || !asked[way]) return;
        latency = Math.max(least, Math.min(o.maxLatency, answeredAt - asked[way]));
    }

    /// Yolda hiçbir şey kalmadı: sayım şimdiki yerden yeniden başlıyor.
    function sync() {
        origin = pos;
        total = 0;
        recent = [];
        listen();
    }

    /// Tek tıkla ölç. Yanıt gelmezse (tık kaybolmuş ya da sayfa bitmiş) yineleniyor; sayfa
    /// bittiyse yakalamayı çağıranın hareketsizlik sayacı bitiriyor.
    function ask() {
        asking = pos;
        stage = 'measure';
        return dir;
    }

    /// Bir tıkın ne yaptığı öğrenildi; sürekli kaydırma başlıyor.
    function learn(measured) {
        if (gain) {
            gain = Math.sign(gain) * Math.abs(measured);
        } else {
            gain = measured;
            if (!want) want = Math.sign(measured * dir);
            dir = Math.sign(want * gain);
        }
        doubted = false;
        sync();
        budget = 0;
        stage = 'run';
        return 0;
    }

    /// Birleştiricinin her kararından sonra.
    function frame(decision, at) {
        ready = true;
        lost = decision.status === 'reject';
        if (lost) {
            movedAt = at;
            if (!answeredAt) answeredAt = at;
            if (++rejects >= o.slowAfterRejects) {
                rejects = 0;
                pct = Math.max(o.minPct, pct * o.slowFactor);
            }
            return;
        }
        if (decision.undo) base -= decision.undo.offset;       // yarım çizilmiş kare geri alındı
        const place = base + decision.offset;
        if (place !== pos) movedAt = at;
        pos = place;
        if (!answeredAt && Math.abs(pos - origin) >= o.minMove) answeredAt = at;
        // Taban 'idle'da tutuluyor (stitcher.js): çok küçük kaymalar birikiyor.
        if (decision.status !== 'idle') base = pos;
        if (decision.base || decision.add) {
            rejects = 0;
            if (Math.abs(pos - lossAt) > height / 4) losses = 0;
            pct = Math.min(o.maxPct, pct * o.speedRecover);
        }
    }

    /// Tık gerçekten gönderildi. (İmleç bölgenin dışındaysa gönderilmiyor; o tık sayılmıyor.)
    function sent(n, at) {
        const way = Math.sign(n);
        if (!asked[way]) asked[way] = at;
        sentAt = at;
        total += n;
        count += Math.abs(n);
        recent.push({ at, n });
        budget = Math.max(0, budget - Math.abs(n * gain));
        if (stage === 'seek') search[0].left -= Math.abs(n);
    }

    /// Bu anda gelen karede beklenen ofset (bkz. stitcher.push): görünmesine vakit olmuş tıklar ×
    /// tıkın boyu. Belirsiz karede tahmin değil doğrulama. 0: beklenti yok.
    function hint(at) {
        if (!gain) return 0;
        recent = recent.filter((s) => s.at > at - latency);
        const shown = recent.reduce((n, s) => n - s.n, total);
        return origin + shown * gain - base;
    }

    /// Şimdi gönderilecek tık; işareti tekerleğin yönü, 0: bekle. Tık gitmezse `sent`
    /// çağrılmıyor ve bir sonraki çağrı aynı şeyi yeniden istiyor.
    function next(at) {
        if (failed || (!ready && at - startedAt < o.firstFrameMs)) return 0;
        if (stage === 'wake') return wake(at);

        const waited = at - sentAt;
        const still = at - movedAt > o.settleMs;
        // Durmayan bir şey (animasyon, video) her kareyi değiştirebilir; o zaman süre yetiyor.
        const overdue = waited > latency + o.lostMs;
        const settled = overdue || (still && waited > latency + o.settleMs);

        if (stage === 'seek') {
            if (lost) return settled ? seek() : 0;
            stage = 'settle';
            return 0;
        }
        if (lost && settled) return goBack();
        if (stage === 'settle') {
            if (!settled) return 0;
            // Yönü duran sayfa söylüyor: ilk hareketin karesi, benzer satırların kaydığı bir
            // tabloda ters okunabiliyor. Yukarısı da denendiyse toplamda ters tıklar da var,
            // o zaman ilk hareket geçerli.
            if (!gain && !losses && !asked[1]) want = Math.sign(pos - origin);
            // Tek tık gittiyse ölçüm zaten elde. Birden çoksa bir kısmı kaybolmuş olabilir.
            if (count === 1 && want) return learn((pos - origin) / total);
            sync();
            return ask();
        }
        if (stage === 'measure') {
            const shift = pos - asking;
            if (Math.abs(shift) < o.minMove) {
                if (total && !overdue) return 0;
                if (total && doubted) { sync(); dir = -dir; }
                return dir;
            }
            if (!settled) return 0;
            if (!gain && want && shift * want < 0 && !doubted) {
                // İlk harekete ters düştü. Tekerlek ters çevrilmiş olabilir (öyle araçlar var) ama
                // geç gelen eski bir tık da olabilir: yön değişmeden önce bir kez daha soruluyor.
                doubted = true;
                sync();
                return ask();
            }
            heard();
            // Tıkın boyu biliniyorsa kaymanın kaç tıktan geldiği de belli: geciken eski tıklar
            // da bu ana denk gelmiş olabilir.
            return learn(gain ? shift / Math.max(1, Math.round(shift / gain / dir)) : shift / total);
        }
        return run(at);
    }

    function wake(at) {
        if (!count) sync();                  // o ana dek görülen, kullanıcının kendi kaydırması
        if (count && answeredAt) {
            // Eşleşmeyen ilk kare yönü söylemiyor (yarım çizilmiş olabilir): sonraki bekleniyor.
            if (lost && at - answeredAt < o.settleMs) return 0;
            if (!lost) want = Math.sign(pos - origin);
            // İki yön de denendiyse sayfanın hangisine yanıt verdiğini hareketin yönü söylüyor.
            // Geç gelen ilk hareket, o sırada gönderilen ters tıka mal edilirse sayfa başa döner.
            if (asked[1]) dir = want < 0 ? 1 : -1;
            heard();
            stage = 'settle';
            return 0;
        }
        const waited = at - (asked[-1] || startedAt);
        if (waited > o.giveUpMs) { failed = true; return 0; }
        const probe = o.probes[count];
        if (!probe || (count && waited < probe[0])) return 0;
        dir = probe[1];
        return dir;
    }

    /// Tabandan kaç tık uzaktayız? Gönderilenlerin hesabı; işareti tıkın yönü.
    function away() {
        return Math.round(gain ? (origin + total * gain - base) / gain : total);
    }

    /// Sayfa durdu ve son kare hâlâ eşleşmiyor: ileri gitmek arayı açar.
    function goBack() {
        if (++losses > o.maxLosses) { failed = true; return 0; }
        lossAt = base;
        // Önce tabanın hesaptaki yerine. Orada da yoksa kullanıcı da çevirmiştir; ne yöne
        // çevirdiği bilinmiyor: iki bölge boyu geriye, sonra bir o kadar da ileriye bakılıyor.
        const known = away();
        const around = Math.ceil(2 * height / (Math.abs(gain) || 60));
        const back = -Math.sign(known) || -dir;
        search = [{ dir: back, left: Math.abs(known) + around }, { dir: -back, left: around * 2 }];
        pct = Math.max(o.minPct, pct * o.slowFactor);
        stage = 'seek';
        return seek();
    }

    /// Aramanın bir adımı: hesaptaki yere tek seferde, ötesine pencere boyu adımlarla.
    /// Tıkın boyu bilinmiyorsa birer birer.
    function seek() {
        if (search[0].left < 1) search.shift();
        if (!search.length) { failed = true; return 0; }
        const { dir: way, left } = search[0];
        heard(Math.sign(total), latency / 2);
        listen();
        const known = search.length > 1 ? -away() * way : 0;
        const step = !gain ? 1 : known > 0 ? known : Math.floor(reach() * o.window / Math.abs(gain));
        return Math.max(1, Math.min(step, left, o.maxNotches)) * way;
    }

    function run(at) {
        heard();                             // sayımdan sonraki ilk tıkın yanıtı
        let px = Math.abs(gain);
        const notches = total * dir;
        const seen = (pos - origin) * want;
        // Sayfa gönderilenden çok kayamaz: kaydıysa tık sanılandan büyüktür.
        if (notches > 0 && seen > notches * px) px = seen / notches;
        gain = px * want * dir;
        const ahead = notches * px - seen;
        // Gelecek olan geldi; kalanı ya boşa gitti ya da tık sanılandan küçük.
        if (ahead >= 1 && at - Math.max(movedAt, sentAt) > latency + o.lostMs) return ask();

        // Erişim tabandan sayılıyor; yarım çizilmiş bir karede taban geride kalıyor (stitcher.js).
        // Ölçüm tek tıktan geliyor ve yarım kalmış olabilir (sayfa kayarken takıldıysa): yolda
        // en çok o ana dek görülen kadar, bir de fazlası. Pencere gördükçe açılıyor.
        const room = Math.min(reach() * o.window - Math.abs(pos - base), seen + px) - ahead;
        budget = Math.min(budget + height * pct, Math.max(reach() * o.window, px));
        let n = Math.floor(Math.min(budget, room) / px);
        // Tık pencereden büyükse birer birer: öncekinin tamamı görülmeden yenisi gitmiyor.
        if (n < 1 && ahead < px / 2 && budget >= px) n = 1;
        return n < 1 ? 0 : Math.min(n, o.maxNotches) * dir;
    }

    return {
        next, sent, frame, hint,
        /// Otomatik kaydırma yürümüyor: kullanıcı kendi kaydırmalı.
        get failed() { return failed; },
        get dir() { return dir; },
        get pxPerNotch() { return Math.abs(gain); },
        get pct() { return pct; },
        get latency() { return latency; },
        get stage() { return stage; }
    };
}
