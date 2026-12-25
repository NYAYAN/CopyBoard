const TOAST_ICONS = {
    success: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
    error: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M15 9l-6 6M9 9l6 6"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-4m0-4h.01"/></svg>',
    warning: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><path d="M12 9v4M12 17h.01"/></svg>'
};

const t = (s) => window.CopyBoardI18n.t(s);

const toast = document.getElementById('toast');
const msg = document.getElementById('message');
const icon = document.getElementById('icon');
const progress = document.getElementById('progress');

const PLAIN_MS = 3000;
// A saved recording has something to read and three things to click.
const VIDEO_MS = 9000;
const AFTER_HOVER_MS = 2500;
// A hover that never ends (no mouseleave) must not leave the card up for good.
const HOVER_MAX_MS = 60000;

// The window is REUSED across toasts (main hides it on 'toast-finished' instead of
// destroying it), so a new toast can arrive while the previous one's timers are still
// pending. Clear them on every show or a stale timer would hide the fresh toast early.
let closeTimer = null;
let finishTimer = null;
let closesAt = 0;
let remaining = 0;
// The pointer is on the card and its countdown is stopped.
let held = false;
// The recording the card is about; null for a plain message, which is click-through.
let video = null;

// contextBridge through preload.js. `saved` only comes from the Tauri version.
window.api.onShowToast((message, type, saved) => {
    clearTimeout(closeTimer);
    clearTimeout(finishTimer);
    held = false;
    video = saved || null;

    msg.textContent = t(message);
    // Normalize unknown types (e.g. 'warning' is dispatched in production) so
    // the CSS class and the icon always agree. Note: no 'show' yet — the card stays
    // parked off-screen (translateX) until the window has been resized around it.
    const kind = TOAST_ICONS[type] ? type : 'info';
    toast.className = 'toast ' + kind + (video ? ' video' : '');
    icon.innerHTML = TOAST_ICONS[kind];
    if (video) {
        const thumb = document.getElementById('thumb');
        thumb.hidden = !video.thumb;
        if (video.thumb) thumb.src = video.thumb;
        toast.querySelector('[data-act="folder"]').title = video.file;
        document.getElementById('facts').textContent =
            [window.CopyBoardMedia.duration(video.duration), window.CopyBoardMedia.size(video.bytes)]
                .filter(Boolean)
                .join(' · ');
    }

    // Fit the OS window to the card. The window is a fixed rectangle, so a message
    // taller than it was silently CLIPPED — the end of a long warning was unreadable.
    // offsetHeight forces layout of the new text and ignores the off-screen transform;
    // CARD_MARGIN mirrors the .toast margin in toast.css.
    const CARD_MARGIN = 20;
    window.api.toastResize(toast.offsetHeight + CARD_MARGIN * 2);
    // The window lets clicks through; only the card itself takes them.
    if (video) {
        window.api.setHitAreas([{
            kind: 'rect', x: toast.offsetLeft, y: toast.offsetTop, w: toast.offsetWidth, h: toast.offsetHeight
        }]);
    }

    progress.style.transition = 'none';
    progress.style.width = '100%';
    void progress.offsetWidth; // the bar must be full before it starts to run out
    closeIn(video ? VIDEO_MS : PLAIN_MS);

    // Slide in on the next frame, after the resize has landed.
    requestAnimationFrame(() => toast.classList.add('show'));
});

function closeIn(ms) {
    clearTimeout(closeTimer);
    closesAt = performance.now() + ms;
    progress.style.transition = `width ${ms}ms linear`;
    progress.style.width = '0%';
    closeTimer = setTimeout(close, ms);
}

function close() {
    clearTimeout(closeTimer);
    held = false;
    video = null;
    toast.classList.remove('show');
    // notify main to hide the (reusable) toast window
    finishTimer = setTimeout(() => window.api.toastFinished(), 500);
}

// Under the pointer the card waits: it is being read, or about to be clicked.
//
// 'mousemove', not 'mouseenter': clicking a button hides the window under the pointer, so
// when the next card appears the page may still believe the pointer never left.
toast.addEventListener('mousemove', () => {
    if (!video || held) return;
    held = true;
    clearTimeout(closeTimer);
    remaining = closesAt - performance.now();
    progress.style.width = getComputedStyle(progress).width;
    progress.style.transition = 'none';
    closeTimer = setTimeout(close, HOVER_MAX_MS);
});
toast.addEventListener('mouseleave', () => {
    if (!held) return;
    held = false;
    closeIn(Math.max(remaining, AFTER_HOVER_MS));
});

toast.addEventListener('click', (e) => {
    if (!video) return;
    const button = e.target.closest('[data-act]');
    const act = button ? button.dataset.act : 'show';
    if (act === 'play') window.api.openVideo(video.id);
    else if (act === 'folder') window.api.revealVideo(video.id);
    else if (act === 'show') window.api.showVideo(video.id);
    close();
});
