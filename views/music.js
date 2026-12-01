// เพลงประกอบเบาๆ สุ่มเล่นวนทุกหน้า
// - เบราว์เซอร์ไม่อนุญาตให้เล่นเสียงเองก่อนผู้ใช้แตะหน้าจอ จึงเริ่มเล่นเมื่อแตะ/คลิกครั้งแรก
// - ปุ่ม 🎵 บนแถบเมนูใช้เปิด/ปิด และจำค่าที่เลือกไว้ในเครื่อง
// - สุ่มลำดับเพลง (ไม่ซ้ำเพลงเดิมติดกัน) และจำเพลง/ตำแหน่งข้ามหน้า
// เพิ่มเพลง: ใส่ไฟล์ใน views/audio/ แล้วเพิ่มรายการด้านล่าง
(() => {
  const TRACKS = [
    { src: '/static/audio/buzzolute.mp3', title: 'Buzzolute' },
    { src: '/static/audio/you-are-the-magic.mp3', title: 'You are the magic' },
    { src: '/static/audio/the-winner.mp3', title: 'You are the winner' }
  ];
  const VOLUME = 0.18;
  const PREF_KEY = 'bgmEnabled';
  const STATE_KEY = 'bgmState';
  const storage = {
    get(store, key) { try { return window[store].getItem(key); } catch { return null; } },
    set(store, key, value) { try { window[store].setItem(key, value); } catch {} }
  };

  function shuffled(avoidFirst) {
    const order = TRACKS.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    if (order.length > 1 && order[0] === avoidFirst) order.push(order.shift());
    return order;
  }

  let saved = null;
  try { saved = JSON.parse(storage.get('sessionStorage', STATE_KEY) || 'null'); } catch {}
  const valid = saved && Array.isArray(saved.order) && saved.order.length === TRACKS.length
    && saved.order.every((i) => Number.isInteger(i) && i >= 0 && i < TRACKS.length);
  const state = valid
    ? { order: saved.order, pos: Math.min(Math.max(0, saved.pos | 0), TRACKS.length - 1), time: Number(saved.time) || 0 }
    : { order: shuffled(-1), pos: 0, time: 0 };

  const audio = new Audio();
  audio.preload = 'auto';
  audio.volume = 0;
  let enabled = storage.get('localStorage', PREF_KEY) !== 'off';
  let fadeTimer = null;
  let resumeOnVisible = false;
  let failures = 0;

  const currentTrack = () => TRACKS[state.order[state.pos]];
  function loadTrack(time = 0) {
    audio.src = currentTrack().src;
    state.time = time;
    if (time > 0) {
      audio.addEventListener('loadedmetadata', () => {
        try { if (time < audio.duration - 1) audio.currentTime = time; } catch {}
      }, { once: true });
    }
  }
  loadTrack(state.time);

  function saveState() {
    if (!audio.paused || audio.currentTime > 0) state.time = audio.currentTime;
    storage.set('sessionStorage', STATE_KEY, JSON.stringify(state));
  }

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'music-toggle';
  button.innerHTML = '<span class="eq" aria-hidden="true"><i></i><i></i><i></i><i></i></span><span class="mute" aria-hidden="true">🔇</span>';

  function render() {
    const playing = !audio.paused;
    button.classList.toggle('is-playing', playing);
    button.classList.toggle('is-off', !enabled);
    button.setAttribute('aria-pressed', enabled ? 'true' : 'false');
    const label = !enabled ? 'เปิดเพลงประกอบ'
      : playing ? `กำลังเล่น: ${currentTrack().title} · แตะเพื่อปิดเพลง`
        : 'เพลงประกอบจะเริ่มเมื่อแตะหน้าจอ';
    button.setAttribute('aria-label', label);
    button.title = label;
  }

  function fadeTo(target, done) {
    clearInterval(fadeTimer);
    fadeTimer = setInterval(() => {
      const up = target > audio.volume;
      const next = audio.volume + (up ? 0.02 : -0.03);
      if ((up && next >= target) || (!up && next <= target)) {
        audio.volume = Math.max(0, Math.min(1, target));
        clearInterval(fadeTimer);
        if (done) done();
      } else {
        audio.volume = Math.max(0, Math.min(1, next));
      }
    }, 60);
  }

  async function start() {
    if (!enabled || !audio.paused) return;
    try {
      audio.volume = 0;
      await audio.play();
      fadeTo(VOLUME);
      removeUnlock();
    } catch {
      // ยังไม่ได้รับอนุญาตให้เล่นเสียง: รอการแตะครั้งถัดไป
    }
    render();
  }

  function stop() {
    fadeTo(0, () => { audio.pause(); saveState(); render(); });
  }

  function nextTrack() {
    const last = state.order[state.pos];
    state.pos += 1;
    if (state.pos >= state.order.length) {
      state.order = shuffled(last);
      state.pos = 0;
    }
    loadTrack(0);
    saveState();
    if (enabled) {
      audio.volume = VOLUME;
      audio.play().catch(() => {});
    }
  }

  audio.addEventListener('ended', () => { failures = 0; nextTrack(); });
  audio.addEventListener('playing', () => { failures = 0; });
  audio.addEventListener('error', () => {
    // ไฟล์เปิดไม่ได้ (เช่น เบราว์เซอร์ไม่รองรับ) ข้ามไปเพลงถัดไป กันวนไม่รู้จบ
    failures += 1;
    if (failures < TRACKS.length) nextTrack();
  });

  const unlockEvents = ['pointerdown', 'keydown', 'touchstart'];
  function unlock(event) {
    if (event.target instanceof Element && event.target.closest('.music-toggle')) return;
    start();
  }
  function removeUnlock() {
    unlockEvents.forEach((type) => document.removeEventListener(type, unlock, true));
  }

  button.addEventListener('click', () => {
    enabled = !(enabled && !audio.paused);
    storage.set('localStorage', PREF_KEY, enabled ? 'on' : 'off');
    if (enabled) start(); else stop();
    render();
  });

  audio.addEventListener('play', render);
  audio.addEventListener('pause', render);
  window.addEventListener('pagehide', saveState);
  setInterval(() => { if (!audio.paused) saveState(); }, 2000);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      resumeOnVisible = !audio.paused;
      saveState();
      audio.pause();
    } else if (resumeOnVisible && enabled) {
      start();
    }
  });

  function mount() {
    const host = document.querySelector('.topnav-inner');
    if (!host) return;
    host.appendChild(button);
    render();
    if (enabled) {
      start();
      unlockEvents.forEach((type) => document.addEventListener(type, unlock, { capture: true, passive: true }));
    }
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount);
  else mount();
})();
