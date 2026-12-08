(() => {
  'use strict';

  const APP_ID = 'cgpt-content-flow';
  const VERSION = '1.4.0';
  // Khóa lưu trữ v1.3 (chrome.storage.local). Dữ liệu v1.2 được chuyển sang tự động.
  const SETTINGS_KEY = 'cgpt_content_flow_settings_v13';
  const FILES_KEY = 'cgpt_content_flow_files_v12';
  const LOCK_KEY = 'cgpt_content_flow_lock_v13';
  const LEGACY_SETTINGS_KEY = 'cgpt_content_flow_settings_v12';
  const LOCK_STALE_MS = 20000;

  if (window.__CGPT_CONTENT_FLOW_V13__) return;
  window.__CGPT_CONTENT_FLOW_V13__ = true;

  const defaults = {
    contentTitles: '',
    topicPrefix: 'Topic ',
    timeoutMinutes: 10,
    sound: true,
    stripOffer: true,
    allowedPath: '',
    collapsed: false,
    top: 82,
    right: 22
  };

  const run = {
    active: false,
    stopAfterReply: false,
    abort: false,
    currentTitle: '',
    completed: 0,
    path: '',
    heartbeat: null,
    audio: null
  };

  const TAB_TOKEN = (crypto?.randomUUID && crypto.randomUUID()) || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

  // ---------------------------------------------------------------- lưu trữ
  function storageGet(key, fallback) {
    return new Promise(resolve => {
      try {
        chrome.storage.local.get([key], result => {
          if (chrome.runtime?.lastError) return resolve(fallback);
          resolve(result?.[key] ?? fallback);
        });
      } catch (_) {
        resolve(fallback);
      }
    });
  }

  function storageSet(values) {
    return new Promise((resolve, reject) => {
      try {
        chrome.storage.local.set(values, () => {
          if (chrome.runtime?.lastError) reject(new Error(chrome.runtime.lastError.message));
          else resolve();
        });
      } catch (error) {
        reject(error);
      }
    });
  }

  function storageRemove(key) {
    return new Promise(resolve => {
      try { chrome.storage.local.remove([key], () => resolve()); } catch (_) { resolve(); }
    });
  }

  // Cài đặt và điểm tiếp tục được giữ trong bộ nhớ, ghi xuống chrome.storage.local
  // (không còn dùng localStorage của chatgpt.com, vốn mất khi xóa dữ liệu trang).
  let settingsCache = { ...defaults };

  function pickSettings(obj) {
    const out = {};
    for (const key of Object.keys(defaults)) if (obj && key in obj) out[key] = obj[key];
    return out;
  }

  function readLegacy(key) {
    try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (_) { return null; }
  }

  async function initStorage() {
    let stored = await storageGet(SETTINGS_KEY, null);
    if (!stored) {
      stored = pickSettings(readLegacy(LEGACY_SETTINGS_KEY) || {});
      await storageSet({ [SETTINGS_KEY]: stored }).catch(() => {});
    }
    settingsCache = { ...defaults, ...pickSettings(stored) };

  }

  function loadSettings() { return settingsCache; }

  function saveSettings(patch) {
    settingsCache = { ...settingsCache, ...patch };
    storageSet({ [SETTINGS_KEY]: settingsCache }).catch(() => {});
    return settingsCache;
  }

  async function loadFiles() {
    const files = await storageGet(FILES_KEY, []);
    return Array.isArray(files) ? files : [];
  }

  async function saveFiles(files) {
    await storageSet({ [FILES_KEY]: files });
  }


  // Khóa giữa các tab: chỉ một tab ChatGPT được chạy workflow tại một thời điểm
  // (hai tab cùng gửi sẽ trộn danh sách và file).
  async function acquireLock() {
    const lock = await storageGet(LOCK_KEY, null);
    if (lock && lock.token !== TAB_TOKEN && Date.now() - Number(lock.at || 0) < LOCK_STALE_MS) return false;
    await storageSet({ [LOCK_KEY]: { token: TAB_TOKEN, at: Date.now() } });
    await sleep(150);
    const check = await storageGet(LOCK_KEY, null);
    if (check?.token !== TAB_TOKEN) return false;
    run.heartbeat = setInterval(() => {
      storageSet({ [LOCK_KEY]: { token: TAB_TOKEN, at: Date.now() } }).catch(() => {});
    }, 5000);
    return true;
  }

  async function releaseLock() {
    clearInterval(run.heartbeat);
    run.heartbeat = null;
    const lock = await storageGet(LOCK_KEY, null);
    if (lock?.token === TAB_TOKEN) await storageRemove(LOCK_KEY);
  }

  // ---------------------------------------------------------------- tiện ích
  function visible(el) {
    if (!el || !el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    if (!(rect.width > 0 && rect.height > 0)) return false;
    for (let parent = el; parent; parent = parent.parentElement) {
      if (parent.hidden || parent.hasAttribute('inert')) return false;
      const computed = getComputedStyle(parent);
      if (computed.display === 'none' || computed.visibility === 'hidden' || computed.opacity === '0') return false;
    }
    return true;
  }

  function textOf(el) {
    return String(el?.innerText || el?.textContent || el?.value || '').replace(/\s+/g, ' ').trim();
  }

  function initAudio() {
    try {
      if (!run.audio) {
        const AudioContext = window.AudioContext || window.webkitAudioContext;
        if (AudioContext) run.audio = new AudioContext();
      }
      if (run.audio?.state === 'suspended') run.audio.resume();
    } catch (_) {}
  }

  function playDone() {
    if (!loadSettings().sound) return;
    initAudio();
    if (!run.audio) return;
    try {
      [[880, 0], [1174.66, 0.16]].forEach(([freq, delay]) => {
        const start = run.audio.currentTime + delay;
        const osc = run.audio.createOscillator();
        const gain = run.audio.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, start);
        gain.gain.setValueAtTime(0.0001, start);
        gain.gain.exponentialRampToValueAtTime(0.22, start + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.42);
        osc.connect(gain);
        gain.connect(run.audio.destination);
        osc.start(start);
        osc.stop(start + 0.46);
      });
    } catch (_) {}
  }

  // ---------------------------------------------------------------- giao diện
  function injectStyles() {
    if (document.getElementById(`${APP_ID}-style`)) return;
    const style = document.createElement('style');
    style.id = `${APP_ID}-style`;
    style.textContent = `
      #${APP_ID}{--brand:#10a37f;--brand2:#087b60;--text:#17191c;--muted:#6d7480;--line:#e1e5e9;--soft:#f6f7f8;position:fixed;top:82px;right:22px;width:394px;z-index:2147483000;background:#fff;color:var(--text);border:1px solid rgba(15,23,42,.13);border-radius:17px;box-shadow:0 24px 70px rgba(15,23,42,.2),0 4px 16px rgba(15,23,42,.08);overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif;box-sizing:border-box}
      #${APP_ID} *{box-sizing:border-box}
      #${APP_ID}.collapsed{width:282px}
      #${APP_ID}.collapsed .body,#${APP_ID}.collapsed .footer{display:none}
      #${APP_ID} .head{display:flex;align-items:center;justify-content:space-between;padding:13px 14px;background:linear-gradient(135deg,#111d19,#173c32);color:#fff;cursor:move;user-select:none}
      #${APP_ID} .brand{display:flex;align-items:center;gap:10px;min-width:0}
      #${APP_ID} .logo{width:32px;height:32px;border-radius:10px;display:grid;place-items:center;background:linear-gradient(145deg,#24c99a,#0a8a6a);box-shadow:0 6px 18px rgba(16,163,127,.3)}
      #${APP_ID} h2{margin:0;font-size:14px;line-height:1.2;font-weight:760;letter-spacing:-.15px}
      #${APP_ID} .sub{margin-top:2px;font-size:10px;color:rgba(255,255,255,.65)}
      #${APP_ID} .icon{width:30px;height:30px;border:1px solid rgba(255,255,255,.14);border-radius:9px;background:rgba(255,255,255,.08);color:#fff;cursor:pointer}
      #${APP_ID} .body{padding:14px;max-height:calc(100vh - 175px);overflow:auto}
      #${APP_ID} .tabs{display:grid;grid-template-columns:1fr 1fr;gap:4px;margin-bottom:12px;padding:4px;border-radius:11px;background:var(--soft);border:1px solid var(--line)}
      #${APP_ID} .tabBtn{height:34px;border:0;border-radius:8px;background:transparent;color:var(--muted);font:inherit;font-size:11px;font-weight:740;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:6px;transition:.16s}
      #${APP_ID} .tabBtn.active{background:#fff;color:var(--brand2);box-shadow:0 1px 4px rgba(15,23,42,.09)}
      #${APP_ID} .tabBadge{min-width:19px;height:19px;padding:0 5px;border-radius:999px;display:inline-flex;align-items:center;justify-content:center;background:#dfe5e3;color:#58616b;font-size:9px;font-weight:800}
      #${APP_ID} .tabBtn.active .tabBadge{background:#dff5ee;color:var(--brand2)}
      #${APP_ID} .tabView{display:none}
      #${APP_ID} .tabView.active{display:block}
      #${APP_ID} .row{display:flex;align-items:center;justify-content:space-between;gap:8px;margin-bottom:7px}
      #${APP_ID} .label{font-size:11px;font-weight:720;color:#363b42}
      #${APP_ID} .count{font-size:10px;font-weight:750;color:#087b60;background:#e7f7f2;border:1px solid #c7eadf;padding:3px 8px;border-radius:999px}
      #${APP_ID} textarea,#${APP_ID} input,#${APP_ID} select{width:100%;border:1px solid var(--line);border-radius:10px;background:#fff;color:var(--text);outline:none;font:inherit;transition:.16s}
      #${APP_ID} textarea:focus,#${APP_ID} input:focus,#${APP_ID} select:focus{border-color:#62c5ac;box-shadow:0 0 0 3px rgba(16,163,127,.11)}
      #${APP_ID} textarea{height:118px;max-height:240px;resize:vertical;padding:11px 12px;font-size:12px;line-height:1.55}
      #${APP_ID} textarea[readonly]{background:var(--soft);color:var(--muted)}
      #${APP_ID} input,#${APP_ID} select{height:38px;padding:0 10px;font-size:12px}
      #${APP_ID} .flow{display:flex;align-items:center;gap:5px;margin:10px 0 12px;overflow:auto;padding-bottom:2px}
      #${APP_ID} .chip{flex:0 0 auto;padding:4px 7px;border-radius:7px;border:1px solid var(--line);background:var(--soft);font-size:9px;font-weight:730;color:#59616b}
      #${APP_ID} .arrow{font-size:10px;color:#a2a8b0}
      #${APP_ID} .actions{display:grid;grid-template-columns:1fr auto auto;gap:6px}
      #${APP_ID} .btn{height:42px;border:0;border-radius:11px;padding:0 12px;font:inherit;font-size:12px;font-weight:760;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:7px;transition:.15s}
      #${APP_ID} .btn:hover:not(:disabled),#${APP_ID} .fileBtn:hover:not(:disabled){transform:translateY(-1px)}
      #${APP_ID} .btn:disabled,#${APP_ID} .fileBtn:disabled{opacity:.52;cursor:not-allowed}
      #${APP_ID} .primary{background:var(--brand);color:#fff;box-shadow:0 7px 18px rgba(16,163,127,.2)}
      #${APP_ID} .primary:hover:not(:disabled){background:var(--brand2)}
      #${APP_ID} .stop{font-size:11px;color:#a13a3a;background:#fff0f0;border:1px solid #efcaca}
      #${APP_ID} .abort{font-size:11px;color:#fff;background:#b54141}
      #${APP_ID} .card{margin-top:12px;padding:11px;border:1px solid var(--line);border-radius:12px;background:var(--soft)}
      #${APP_ID} .cardtop{display:flex;justify-content:space-between;gap:8px;margin-bottom:8px}
      #${APP_ID} .status{font-size:11px;font-weight:720;color:#4d545e;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      #${APP_ID} .step{font-size:10px;font-weight:760;color:var(--brand2)}
      #${APP_ID} .track{height:6px;background:#dfe5e3;border-radius:999px;overflow:hidden}
      #${APP_ID} .bar{height:100%;width:0;background:linear-gradient(90deg,#10a37f,#36c9a4);transition:width .25s;border-radius:999px}
      #${APP_ID} .msg{margin-top:8px;min-height:31px;padding:7px 8px;border:1px solid #e5e8eb;border-radius:8px;background:#fff;font-size:10px;line-height:1.45;color:#68707b;word-break:break-word}
      #${APP_ID} details{margin-top:11px;padding-top:10px;border-top:1px solid #eceff2}
      #${APP_ID} summary{cursor:pointer;list-style:none;font-size:11px;font-weight:720;color:#59616b;user-select:none}
      #${APP_ID} summary::-webkit-details-marker{display:none}
      #${APP_ID} .grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:9px}
      #${APP_ID} .full{grid-column:1/-1}
      #${APP_ID} .inline{display:grid;grid-template-columns:1fr auto;gap:6px}
      #${APP_ID} .mini{height:38px;padding:0 10px;border-radius:10px;border:1px solid var(--line);background:#fff;color:#4d5661;font:inherit;font-size:10px;font-weight:760;cursor:pointer;white-space:nowrap}
      #${APP_ID} .fieldlabel{display:block;margin-bottom:5px;font-size:9px;font-weight:700;color:#7a818b}
      #${APP_ID} .toggleRow{grid-column:1/-1;display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:34px;padding:7px 9px;border:1px solid var(--line);border-radius:9px;background:#fff;font-size:10px;color:#59616b}
      #${APP_ID} .toggle{appearance:none;flex:0 0 auto;width:34px;height:19px;border-radius:999px;background:#cfd5dc;position:relative;cursor:pointer;transition:.18s}
      #${APP_ID} .toggle:after{content:"";position:absolute;width:15px;height:15px;top:2px;left:2px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.2);transition:.18s}
      #${APP_ID} .toggle:checked{background:var(--brand)}
      #${APP_ID} .toggle:checked:after{transform:translateX(15px)}
      #${APP_ID} .scope{margin-top:8px;font-size:10px;color:var(--muted)}
      #${APP_ID} .scope.warn{color:#a13a3a;font-weight:700}
      #${APP_ID} .fileHead{display:flex;align-items:flex-start;justify-content:space-between;gap:10px;margin-bottom:9px}
      #${APP_ID} .fileTitle{font-size:12px;font-weight:760;color:var(--text)}
      #${APP_ID} .fileSub{margin-top:3px;font-size:10px;line-height:1.45;color:var(--muted)}
      #${APP_ID} .fileBulk{display:grid;grid-template-columns:1fr 1fr;gap:7px;margin-bottom:10px}
      #${APP_ID} .fileList{display:flex;flex-direction:column;gap:8px}
      #${APP_ID} .fileEmpty{padding:28px 15px;border:1px dashed var(--line);border-radius:12px;background:var(--soft);text-align:center;color:var(--muted)}
      #${APP_ID} .fileEmptyIcon{font-size:24px;margin-bottom:7px}
      #${APP_ID} .fileEmpty strong{display:block;font-size:11px;color:var(--text);margin-bottom:4px}
      #${APP_ID} .fileEmpty span{font-size:10px;line-height:1.45}
      #${APP_ID} .fileItem{padding:10px;border:1px solid var(--line);border-radius:11px;background:var(--soft)}
      #${APP_ID} .fileItemTop{display:flex;align-items:flex-start;justify-content:space-between;gap:8px}
      #${APP_ID} .fileName{min-width:0;font-size:11px;font-weight:760;color:var(--text);line-height:1.35;word-break:break-word}
      #${APP_ID} .fileState{flex:0 0 auto;padding:3px 6px;border-radius:999px;background:#fff3d9;color:#9a6508;border:1px solid #f2d8a2;font-size:8px;font-weight:800}
      #${APP_ID} .fileState.done{background:#e5f7f1;color:#087b60;border-color:#c6eade}
      #${APP_ID} .fileMeta{margin-top:4px;font-size:9px;color:var(--muted)}
      #${APP_ID} .fileActions{display:grid;grid-template-columns:1fr auto;gap:7px;margin-top:9px}
      #${APP_ID} .fileBtn{height:34px;border-radius:9px;border:1px solid var(--line);background:#fff;color:#4d5661;font:inherit;font-size:10px;font-weight:760;cursor:pointer;display:flex;align-items:center;justify-content:center;gap:5px;transition:.15s}
      #${APP_ID} .fileBtn:hover:not(:disabled){border-color:#75cbb5;color:var(--brand2)}
      #${APP_ID} .fileBtn.download{background:var(--brand);border-color:var(--brand);color:#fff}
      #${APP_ID} .fileBtn.download:hover{background:var(--brand2);color:#fff}
      #${APP_ID} .fileBtn.delete{width:36px;color:#a33d3d;background:#fff4f4;border-color:#efcece}
      #${APP_ID} .footer{padding:9px 14px 11px;border-top:1px solid #eceff2;background:#fbfcfd;display:flex;justify-content:space-between;font-size:9px;color:#9298a1}
      #${APP_ID} .ready{display:flex;align-items:center;gap:5px;color:#66707a;font-weight:650}
      #${APP_ID} .dot{width:6px;height:6px;border-radius:50%;background:var(--brand);box-shadow:0 0 0 3px rgba(16,163,127,.1)}
      #${APP_ID} .toast{position:absolute;left:12px;right:12px;bottom:12px;padding:10px 11px;border-radius:10px;background:#20252b;color:#fff;font-size:11px;font-weight:650;opacity:0;transform:translateY(8px);pointer-events:none;transition:.2s;box-shadow:0 10px 24px rgba(0,0,0,.22)}
      #${APP_ID} .toast.show{opacity:1;transform:translateY(0)}
      #${APP_ID} .toast.error{background:#a63838}#${APP_ID} .toast.success{background:#08795e}
      @media(prefers-color-scheme:dark){#${APP_ID}{--text:#f3f4f6;--line:#3b3d43;--soft:#2a2b2f;background:#202123;border-color:#3b3d43;box-shadow:0 24px 70px rgba(0,0,0,.45)}#${APP_ID} .label{color:#d9dce1}#${APP_ID} textarea,#${APP_ID} input,#${APP_ID} select,#${APP_ID} .toggleRow,#${APP_ID} .msg,#${APP_ID} .mini{background:#26272b;color:#f3f4f6}#${APP_ID} textarea[readonly]{background:#2a2b2f;color:#9aa0a8}#${APP_ID} .status,#${APP_ID} summary,#${APP_ID} .toggleRow{color:#c3c7cd}#${APP_ID} .footer{background:#1d1e20;border-color:#35373c}#${APP_ID} details{border-color:#35373c}#${APP_ID} .tabBtn.active,#${APP_ID} .fileBtn{background:#26272b}#${APP_ID} .fileItem,#${APP_ID} .card,#${APP_ID} .fileEmpty{background:#292a2f}#${APP_ID} .fileBtn.download{background:var(--brand)}#${APP_ID} .fileBtn.delete{background:#342526}}
    `;
    document.head.appendChild(style);
  }

  function el(id) { return document.getElementById(`${APP_ID}-${id}`); }

  function buildPanel() {
    if (document.getElementById(APP_ID)) return;
    const s = loadSettings();
    const panel = document.createElement('section');
    panel.id = APP_ID;
    panel.style.top = `${Math.max(8, Number(s.top) || 82)}px`;
    panel.style.right = `${Math.max(8, Number(s.right) || 22)}px`;
    if (s.collapsed) panel.classList.add('collapsed');

    panel.innerHTML = `
      <div class="head" id="${APP_ID}-drag">
        <div class="brand">
          <div class="logo"><svg width="17" height="17" viewBox="0 0 24 24" fill="none"><path d="M7 5.5h10A2.5 2.5 0 0 1 19.5 8v6A2.5 2.5 0 0 1 17 16.5h-4.2L8.5 20v-3.5H7A2.5 2.5 0 0 1 4.5 14V8A2.5 2.5 0 0 1 7 5.5Z" stroke="white" stroke-width="1.8"/><path d="M8 9h8M8 12.5h5.5" stroke="white" stroke-width="1.8" stroke-linecap="round"/></svg></div>
          <div><h2>ChatGPT Content Flow</h2><div class="sub">Topic → trả lời → File TXT</div></div>
        </div>
        <button class="icon" id="${APP_ID}-collapse" title="Thu gọn">⌄</button>
      </div>
      <div class="body">
        <div class="tabs">
          <button class="tabBtn active" id="${APP_ID}-tabControl">Nội dung</button>
          <button class="tabBtn" id="${APP_ID}-tabFiles">File TXT <span class="tabBadge" id="${APP_ID}-fileBadge">0</span></button>
        </div>

        <div class="tabView active" id="${APP_ID}-viewControl">
          <div class="row"><label class="label" for="${APP_ID}-titles">Danh sách tiêu đề</label><span class="count" id="${APP_ID}-countContent">0 tiêu đề</span></div>
          <textarea id="${APP_ID}-titles" spellcheck="false" placeholder="Mỗi dòng một tiêu đề…\n\nVí dụ:\nKỷ luật bản thân\nYêu chính mình"></textarea>
          <div class="flow"><span class="chip">Gửi “Topic &lt;tiêu đề&gt;”</span><span class="arrow">→</span><span class="chip">ChatGPT viết một mạch</span><span class="arrow">→</span><span class="chip">Lưu TXT</span><span class="arrow">→</span><span class="chip">Tiêu đề tiếp</span></div>
          <div class="actions">
            <button class="btn primary" id="${APP_ID}-startContent">▶ <span id="${APP_ID}-startText">Bắt đầu chạy</span></button>
            <button class="btn stop" id="${APP_ID}-stop" disabled title="Chờ ChatGPT trả lời xong bước hiện tại rồi dừng">Dừng sau phản hồi</button>
            <button class="btn abort" id="${APP_ID}-abort" disabled title="Dừng chờ ngay lập tức (không bấm nút Stop của ChatGPT)">Dừng ngay</button>
          </div>
          <div class="scope" id="${APP_ID}-scope"></div>
          <details>
            <summary>⚙ Tùy chỉnh</summary>
            <div class="grid">
              <div><label class="fieldlabel">Tiền tố trước tiêu đề</label><input id="${APP_ID}-prefix"></div>
              <div><label class="fieldlabel">Chờ phản hồi tối đa</label><select id="${APP_ID}-timeout"><option value="5">5 phút</option><option value="10">10 phút</option><option value="20">20 phút</option><option value="30">30 phút</option></select></div>
              <div class="full"><label class="fieldlabel">Chỉ chạy trong GPT / Project (để trống = mọi cuộc chat)</label>
                <div class="inline"><input id="${APP_ID}-allowed" placeholder="/g/g-xxxx…" spellcheck="false"><button class="mini" id="${APP_ID}-useHere" type="button">Dùng trang này</button></div></div>
              <label class="toggleRow"><span>Bỏ câu hỏi/đề nghị ở cuối mỗi phản hồi (vd. “Bạn có muốn mình viết tiếp không?”)</span><input class="toggle" type="checkbox" id="${APP_ID}-strip"></label>
              <label class="toggleRow"><span>Phát âm thanh khi hoàn thành</span><input class="toggle" type="checkbox" id="${APP_ID}-sound"></label>
            </div>
          </details>
        </div>

        <div class="card">
          <div class="cardtop"><span class="status" id="${APP_ID}-status">Sẵn sàng</span><span class="step" id="${APP_ID}-step">0/0</span></div>
          <div class="track"><div class="bar" id="${APP_ID}-bar"></div></div>
          <div class="msg" id="${APP_ID}-message">Chưa có nội dung đang gửi.</div>
        </div>

        <div class="tabView" id="${APP_ID}-viewFiles">
          <div class="fileHead"><div><div class="fileTitle">File TXT</div><div class="fileSub">Mỗi file là câu trả lời của ChatGPT cho một tiêu đề. File được giữ trong extension đến khi bạn xóa.</div></div></div>
          <div class="fileBulk">
            <button class="fileBtn download" id="${APP_ID}-downloadAll">↓ Tải tất cả chưa tải</button>
            <button class="fileBtn" id="${APP_ID}-clearDownloaded">🗑 Xóa file đã tải</button>
          </div>
          <div class="fileList" id="${APP_ID}-fileList"></div>
        </div>
      </div>
      <div class="footer"><span class="ready"><i class="dot"></i>Cuộc chat hiện tại</span><span>v${VERSION}</span></div>
      <div class="toast" id="${APP_ID}-toast"></div>
    `;

    document.body.appendChild(panel);

    const titles = el('titles');
    const prefix = el('prefix');
    const timeout = el('timeout');
    const sound = el('sound');
    const strip = el('strip');
    const allowed = el('allowed');

    titles.value = s.contentTitles || '';
    prefix.value = s.topicPrefix || 'Topic ';
    timeout.value = String(s.timeoutMinutes || 10);
    sound.checked = s.sound !== false;
    strip.checked = s.stripOffer !== false;
    allowed.value = s.allowedPath || '';

    titles.addEventListener('input', () => {
      if (run.active) return;
      saveSettings({ contentTitles: titles.value });
      refresh();
    });
    prefix.addEventListener('input', () => saveSettings({ topicPrefix: prefix.value }));
    timeout.addEventListener('change', () => saveSettings({ timeoutMinutes: Number(timeout.value) || 10 }));
    sound.addEventListener('change', () => saveSettings({ sound: sound.checked }));
    strip.addEventListener('change', () => saveSettings({ stripOffer: strip.checked }));
    allowed.addEventListener('input', () => { saveSettings({ allowedPath: normalizeScope(allowed.value) }); refresh(); });
    el('useHere').addEventListener('click', () => {
      const scope = scopeOf(location.pathname);
      if (!scope) return toast('Trang hiện tại không nằm trong GPT/Project nào (đường dẫn không bắt đầu bằng /g/…).', 'error');
      allowed.value = scope;
      saveSettings({ allowedPath: scope });
      refresh();
      toast(`Chỉ chạy trong ${scope}`, 'success');
    });

    el('tabControl').addEventListener('click', () => switchTab('control'));
    el('tabFiles').addEventListener('click', () => switchTab('files'));
    el('startContent').addEventListener('click', () => startContentWorkflow());
    el('stop').addEventListener('click', requestStop);
    el('abort').addEventListener('click', requestAbort);
    el('downloadAll').addEventListener('click', downloadAllPending);
    el('clearDownloaded').addEventListener('click', clearDownloaded);
    el('collapse').addEventListener('click', event => {
      event.stopPropagation();
      panel.classList.toggle('collapsed');
      saveSettings({ collapsed: panel.classList.contains('collapsed') });
    });

    makeDraggable(panel, el('drag'));
    refresh();
    renderFiles();
  }

  function switchTab(view) {
    const isControl = view === 'control';
    el('tabControl')?.classList.toggle('active', isControl);
    el('tabFiles')?.classList.toggle('active', !isControl);
    el('viewControl')?.classList.toggle('active', isControl);
    el('viewFiles')?.classList.toggle('active', !isControl);
    if (!isControl) renderFiles();
  }

  function makeDraggable(panel, handle) {
    let moving = false, sx = 0, sy = 0, sl = 0, st = 0;
    handle.addEventListener('pointerdown', event => {
      if (event.target.closest('button')) return;
      const rect = panel.getBoundingClientRect();
      moving = true; sx = event.clientX; sy = event.clientY; sl = rect.left; st = rect.top;
      panel.style.left = `${rect.left}px`; panel.style.right = 'auto';
      handle.setPointerCapture?.(event.pointerId);
    });
    handle.addEventListener('pointermove', event => {
      if (!moving) return;
      const width = panel.offsetWidth, height = panel.offsetHeight;
      const left = Math.min(Math.max(8, sl + event.clientX - sx), Math.max(8, innerWidth - width - 8));
      const top = Math.min(Math.max(8, st + event.clientY - sy), Math.max(8, innerHeight - Math.min(height, innerHeight - 16) - 8));
      panel.style.left = `${left}px`; panel.style.top = `${top}px`;
    });
    const end = event => {
      if (!moving) return;
      moving = false; handle.releasePointerCapture?.(event.pointerId);
      const rect = panel.getBoundingClientRect();
      const right = Math.max(8, Math.round(innerWidth - rect.right));
      saveSettings({ top: Math.round(rect.top), right });
      panel.style.left = 'auto'; panel.style.right = `${right}px`;
    };
    handle.addEventListener('pointerup', end);
    handle.addEventListener('pointercancel', end);
  }

  function toast(message, type = '') {
    const box = el('toast');
    if (!box) return;
    box.textContent = message;
    box.className = `toast ${type}`.trim();
    requestAnimationFrame(() => box.classList.add('show'));
    clearTimeout(toast.timer);
    toast.timer = setTimeout(() => box.classList.remove('show'), 3600);
  }

  // ---------------------------------------------------------------- danh sách tiêu đề
  function titleLines() {
    return (el('titles')?.value || '').split(/\r?\n/).map(x => x.trim()).filter(Boolean);
  }

  function firstTitle() { return titleLines()[0] || ''; }

  // Xóa đúng tiêu đề vừa chạy xong (không phải "dòng đầu tiên" bất kỳ).
  function removeTitle(title) {
    const textarea = el('titles');
    if (!textarea) return;
    const lines = textarea.value.split(/\r?\n/);
    const idx = lines.findIndex(line => line.trim() === title);
    if (idx < 0) return;
    lines.splice(idx, 1);
    while (lines.length && !lines[0].trim()) lines.shift();
    textarea.value = lines.join('\n');
    saveSettings({ contentTitles: textarea.value });
  }

  // ---------------------------------------------------------------- phạm vi GPT / Project
  function normalizeScope(value) {
    let v = String(value || '').trim();
    if (!v) return '';
    try { if (/^https?:/i.test(v)) v = new URL(v).pathname; } catch (_) {}
    return scopeOf(v) || v.replace(/\/+$/, '');
  }

  function scopeOf(path) {
    const m = String(path || '').match(/^\/g\/[^/]+/);
    return m ? m[0] : '';
  }

  function inScope() {
    const scope = loadSettings().allowedPath;
    return !scope || location.pathname === scope || location.pathname.startsWith(`${scope}/`);
  }

  function isConversation(path) { return /\/c\/[^/]+/.test(path); }

  // Dừng nếu người dùng chuyển sang cuộc chat khác trong lúc chạy.
  // Ngoại lệ: chat mới (/ hoặc /g/…) nhận đường dẫn /c/… sau tin nhắn đầu tiên.
  function checkLocation() {
    const now = location.pathname;
    if (now === run.path) return;
    const base = run.path.replace(/\/+$/, '');
    if (!isConversation(run.path) && isConversation(now) && (base === '' || now.startsWith(`${base}/`))) {
      run.path = now;
      return;
    }
    throw new Error('Trang chat đã đổi trong lúc chạy. Đã dừng để không gửi nhầm vào cuộc chat khác. Mở lại đúng cuộc chat rồi bấm Tiếp tục.');
  }

  function checkAbort() {
    if (run.abort) throw new Error('__ABORT__');
  }

  function refresh() {
    const contentCount = titleLines().length;
    el('countContent')?.replaceChildren(document.createTextNode(`${contentCount} tiêu đề`));

    const startText = el('startText');
    if (startText) {
      startText.textContent = run.active ? 'Đang chạy…' : 'Bắt đầu chạy';
    }

    const titles = el('titles');
    if (titles) titles.readOnly = run.active;
    const startBtn = el('startContent');
    if (startBtn) startBtn.disabled = run.active || !contentCount;
    const stopBtn = el('stop');
    if (stopBtn) stopBtn.disabled = !run.active || run.stopAfterReply;
    const abortBtn = el('abort');
    if (abortBtn) abortBtn.disabled = !run.active;

    const scopeEl = el('scope');
    if (scopeEl) {
      const scope = loadSettings().allowedPath;
      scopeEl.className = `scope${scope && !inScope() ? ' warn' : ''}`;
      scopeEl.textContent = !scope ? '' : inScope() ? `Phạm vi: ${scope}` : `Trang này không thuộc ${scope} — sẽ không chạy.`;
    }
  }

  function updateUI(status, stepLabel, message, progress) {
    const statusEl = el('status');
    const stepEl = el('step');
    const msgEl = el('message');
    const barEl = el('bar');
    if (statusEl) statusEl.textContent = status || 'Sẵn sàng';
    if (stepEl) stepEl.textContent = stepLabel || '0/0';
    if (msgEl) msgEl.textContent = message || 'Chưa có nội dung đang gửi.';
    if (barEl) barEl.style.width = `${Math.max(0, Math.min(100, Number(progress) || 0))}%`;
    refresh();
  }

  // ---------------------------------------------------------------- file TXT
  function formatBytes(value) {
    const bytes = Number(value) || 0;
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  }

  function formatDate(value) {
    try {
      return new Intl.DateTimeFormat('vi-VN', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(value));
    } catch (_) { return ''; }
  }

  function safeFileName(title) {
    const cleaned = String(title || '')
      .replace(/[<>:"/\\|?*\u0000-\u001F]/g, ' ')
      .replace(/\s+/g, ' ')
      .replace(/[. ]+$/g, '')
      .trim()
      .slice(0, 120);
    return `${cleaned || `tap-${Date.now()}`}.txt`;
  }

  function makeId() {
    if (crypto?.randomUUID) return crypto.randomUUID();
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }

  async function createAndStoreFile({ title, content, note }) {
    const files = await loadFiles();
    const text = String(content || '').trim();
    const file = {
      id: makeId(),
      title,
      filename: safeFileName(title),
      content: text,
      bytes: new Blob([text]).size,
      createdAt: Date.now(),
      downloadedAt: null,
      type: 'content',
      note: note || ''
    };
    files.unshift(file);
    await saveFiles(files);
    await renderFiles();
    return file;
  }

  function triggerDownload(file) {
    const blob = new Blob([`﻿${file.content || ''}`], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = file.filename || safeFileName(file.title);
    anchor.style.display = 'none';
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  async function markDownloaded(ids) {
    const files = await loadFiles();
    for (const f of files) if (ids.includes(f.id)) f.downloadedAt = Date.now();
    await saveFiles(files);
    await renderFiles();
  }

  async function downloadFile(file) {
    triggerDownload(file);
    await markDownloaded([file.id]);
    toast(`Đã tải ${file.filename}`, 'success');
  }

  async function downloadAllPending() {
    const pending = (await loadFiles()).filter(f => !f.downloadedAt);
    if (!pending.length) return toast('Không còn file nào chưa tải.');
    for (const file of pending) {
      triggerDownload(file);
      await sleep(450);
    }
    await markDownloaded(pending.map(f => f.id));
    toast(`Đã tải ${pending.length} file. Nếu trình duyệt hỏi “tải nhiều file”, hãy chọn Cho phép.`, 'success');
  }

  async function clearDownloaded() {
    const files = await loadFiles();
    const done = files.filter(f => f.downloadedAt);
    if (!done.length) return toast('Chưa có file nào đã tải.');
    if (!confirm(`Xóa ${done.length} file đã tải khỏi danh sách? (Không thể hoàn tác.)`)) return;
    await saveFiles(files.filter(f => !f.downloadedAt));
    await renderFiles();
  }

  async function deleteFile(file) {
    if (!file.downloadedAt && !confirm(`“${file.filename}” chưa được tải. Vẫn xóa?`)) return;
    const files = await loadFiles();
    await saveFiles(files.filter(f => f.id !== file.id));
    await renderFiles();
  }

  async function renderFiles() {
    const list = el('fileList');
    const badge = el('fileBadge');
    if (!list || !badge) return;
    const files = await loadFiles();
    badge.textContent = String(files.filter(file => !file.downloadedAt).length);
    list.textContent = '';

    if (!files.length) {
      const empty = document.createElement('div');
      empty.className = 'fileEmpty';
      empty.innerHTML = '<div class="fileEmptyIcon">📄</div><strong>Chưa có file hoàn thành</strong><span>File TXT sẽ xuất hiện tại đây sau khi ChatGPT trả lời xong một tiêu đề.</span>';
      list.appendChild(empty);
      return;
    }

    files.forEach(file => {
      const item = document.createElement('div'); item.className = 'fileItem';
      const top = document.createElement('div'); top.className = 'fileItemTop';
      const name = document.createElement('div'); name.className = 'fileName'; name.textContent = `${file.type && file.type !== 'content' ? '[Prompt ảnh cũ] ' : ''}${file.filename || safeFileName(file.title)}`;
      const stateEl = document.createElement('span'); stateEl.className = `fileState${file.downloadedAt ? ' done' : ''}`; stateEl.textContent = file.downloadedAt ? 'Đã tải' : 'Chờ tải';
      top.append(name, stateEl);
      const meta = document.createElement('div'); meta.className = 'fileMeta';
      meta.textContent = `${formatBytes(file.bytes || new Blob([file.content || '']).size)} • ${(file.content || '').length.toLocaleString('vi-VN')} ký tự • ${formatDate(file.createdAt)}${file.note ? ` • ${file.note}` : ''}`;
      const actions = document.createElement('div'); actions.className = 'fileActions';
      const download = document.createElement('button'); download.className = 'fileBtn download'; download.textContent = file.downloadedAt ? '↓ Tải lại' : '↓ Tải file TXT'; download.addEventListener('click', () => downloadFile(file));
      const remove = document.createElement('button'); remove.className = 'fileBtn delete'; remove.title = 'Xóa file khỏi danh sách'; remove.textContent = '×'; remove.addEventListener('click', () => deleteFile(file));
      actions.append(download, remove); item.append(top, meta, actions); list.appendChild(item);
    });
  }

  // ---------------------------------------------------------------- composer ChatGPT
  const COMPOSER_ROOT = '[data-chatgpt-composer], [data-type="unified-composer"], [data-testid="composer"], [data-mobile-composer], [data-composer-body], #composer';
  const TRANSCRIPT_EDITOR = '[data-message-author-role], [data-conversation-role], [data-chatgpt-search-unit-key][data-conversation-role], article[data-testid^="conversation-turn-"], [data-testid="chatgpt-writing-block"], .writing-block-editor';
  const SEND_SELECTOR = 'button[data-testid="send-button"], button[data-testid="composer-send-button"], button[data-composer-submit], button[data-composer-send-button], button[data-send-label], button[data-testid="composer-submit-button"], button#composer-submit-button, button[aria-label="Send message"], button[aria-label="Send prompt"], button[aria-label="Send"], button[aria-label*="Gửi"], button[aria-label*="Enviar"], button[aria-label*="Envoyer"]';
  const EDITOR_SELECTOR = 'textarea, [contenteditable="true"], [contenteditable="plaintext-only"]';
  const STRICT_COMPOSER = '#prompt-textarea, [data-testid="prompt-textarea"], #mobile-composer-prompt, [data-mobile-composer-prompt], [data-composer-markdown]';

  function usableComposer(node) {
    if (!visible(node) || node.closest(`#${APP_ID}, ${TRANSCRIPT_EDITOR}`)) return false;
    if (node.disabled || node.readOnly || node.getAttribute('aria-disabled') === 'true') return false;
    return node.matches('textarea, input[type="text"], [contenteditable="true"], [contenteditable="plaintext-only"]');
  }

  function labelledComposer(node) {
    const label = [node.getAttribute('aria-label'), node.getAttribute('placeholder'), node.getAttribute('name')].filter(Boolean).join(' ');
    return /ask chatgpt|chat with chatgpt|message chatgpt|hỏi chatgpt|nhắn tin cho chatgpt|send a message|gửi tin nhắn/i.test(label);
  }

  function composerCandidates() {
    const candidates = new Set();
    const add = node => { if (usableComposer(node)) candidates.add(node); };
    document.querySelectorAll(STRICT_COMPOSER).forEach(add);
    if (!candidates.size) {
      for (const root of document.querySelectorAll(COMPOSER_ROOT)) {
        if (!visible(root) || root.closest(`#${APP_ID}, ${TRANSCRIPT_EDITOR}`)) continue;
        root.querySelectorAll(EDITOR_SELECTOR).forEach(add);
      }
    }
    if (!candidates.size) {
      for (const form of document.querySelectorAll('form')) {
        if (!visible(form) || form.closest(`#${APP_ID}, ${TRANSCRIPT_EDITOR}`)) continue;
        if (!Array.from(form.querySelectorAll(SEND_SELECTOR)).some(isSendButton)) continue;
        form.querySelectorAll(EDITOR_SELECTOR).forEach(add);
      }
      document.querySelectorAll(EDITOR_SELECTOR).forEach(node => { if (labelledComposer(node)) add(node); });
    }
    const active = document.activeElement;
    const activeDialog = active?.closest('[role="dialog"],[aria-modal="true"]');
    return [...candidates].sort((a, b) => {
      const score = node => (node === active || node.contains(active) ? 100 : 0)
        + (activeDialog?.contains(node) ? 50 : 0) + (node.matches(STRICT_COMPOSER) ? 10 : 0);
      return score(b) - score(a);
    });
  }

  function composer() { return composerCandidates()[0] || null; }

  function composerValue(node) {
    if (!node) return '';
    if (node.matches('textarea, input')) return String(node.value || '');
    // ProseMirror lưu mỗi dòng trong một <p>: đọc theo block để giữ đúng dòng.
    const blocks = new Set(['P', 'DIV', 'PRE', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'BLOCKQUOTE']);
    const read = n => {
      if (n.nodeType === Node.TEXT_NODE) return n.nodeValue || '';
      if (n.nodeType !== Node.ELEMENT_NODE) return '';
      if (n.tagName === 'BR') return n.classList.contains('ProseMirror-trailingBreak') ? '' : '\n';
      if (n.matches('style,script,[contenteditable="false"],[aria-hidden="true"]')) return '';
      let text = '', previousBlock = false;
      for (const child of n.childNodes) {
        const block = child.nodeType === Node.ELEMENT_NODE && blocks.has(child.tagName);
        if (text && (block || previousBlock)) text += '\n';
        else if (previousBlock) text += '\n';
        text += read(child);
        previousBlock = block;
      }
      return text;
    };
    return read(node);
  }

  function setComposer(node, value) {
    node.focus();
    if (node instanceof HTMLTextAreaElement || node instanceof HTMLInputElement) {
      const proto = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(node, value); else node.value = value;
    } else {
      const selection = getSelection();
      if (!selection) throw new Error('Không thể chọn nội dung trong ô chat.');
      const range = document.createRange();
      range.selectNodeContents(node);
      selection.removeAllRanges();
      selection.addRange(range);
      if (!document.execCommand('insertText', false, value)) {
        throw new Error('Không thể điền nội dung vào ô chat ChatGPT. Hãy tải lại trang rồi thử lại.');
      }
    }
    node.dispatchEvent(new InputEvent('input', { bubbles: true, composed: true, inputType: 'insertText', data: value }));
    node.dispatchEvent(new Event('change', { bubbles: true, composed: true }));
  }

  function isStopButton(button) {
    const label = button.getAttribute('aria-label') || '';
    return button.matches('[data-testid="stop-button"], [data-testid="composer-stop-button"]')
      || /stop generating|stop streaming|dừng/i.test(label)
      || Boolean(button.getAttribute('data-stop-label') && label === button.getAttribute('data-stop-label'));
  }

  function isSendButton(button) {
    return visible(button) && !button.closest(`#${APP_ID}, ${TRANSCRIPT_EDITOR}`) && !isStopButton(button);
  }

  function sendButton(composerEl = composer()) {
    if (!usableComposer(composerEl)) return null;
    for (let root = composerEl.parentElement; root && root !== document.body; root = root.parentElement) {
      const other = Array.from(root.querySelectorAll(EDITOR_SELECTOR)).filter(usableComposer).filter(node => node !== composerEl);
      if (other.length) break;
      const candidates = Array.from(root.querySelectorAll(SEND_SELECTOR)).filter(isSendButton);
      const local = candidates.filter(button => {
        const form = composerEl.closest('form');
        return !form || !button.closest('form') || button.closest('form') === form;
      });
      if (local.length) return local.find(button => !button.disabled && button.getAttribute('aria-disabled') !== 'true') || local[0];
      if (root.matches('form')) {
        const validated = composerEl.matches(STRICT_COMPOSER) || labelledComposer(composerEl) || root.matches(COMPOSER_ROOT);
        if (validated) {
          const submits = Array.from(root.querySelectorAll('button[type="submit"]')).filter(isSendButton)
            .filter(button => !/voice|dictat|microphone|upload|attach|giọng|chép lời/i.test([button.getAttribute('aria-label'), button.getAttribute('title')].join(' ')));
          if (submits.length === 1) return submits[0];
        }
        break;
      }
      if (root.matches('main,[role="dialog"],[aria-modal="true"]')) break;
    }
    return null;
  }

  // Chỉ coi là "đang trả lời" khi thấy nút Stop của ChatGPT hoặc cờ streaming.
  // (v1.2.7 coi mọi nút có chữ "Dừng" — vd. "Dừng đọc to" — là đang trả lời, gây kẹt đến hết giờ.)
  function generating() {
    const selectors = [
      'button[data-testid="stop-button"]',
      'button[data-testid="composer-stop-button"]',
      'button[aria-label*="Stop generating"]',
      'button[aria-label*="Stop streaming"]',
      'button[aria-label*="Dừng tạo"]',
      'button[aria-label*="Dừng phản hồi"]',
      'button[aria-label*="Dừng trả lời"]'
    ];
    if (selectors.some(selector => Array.from(document.querySelectorAll(selector)).some(node => !node.closest(`#${APP_ID}`) && visible(node)))) return true;
    if (Array.from(document.querySelectorAll('button[data-composer-submit]')).some(node => visible(node) && isStopButton(node))) return true;
    return Array.from(document.querySelectorAll('[data-is-streaming="true"],[data-streaming="true"], [data-chatgpt-composer][aria-busy="true"], [data-mobile-composer][aria-busy="true"]'))
      .some(node => !node.closest(`#${APP_ID}`) && visible(node) && (node.closest('main') || node.closest(COMPOSER_ROOT) || node.closest('[data-conversation-role], [data-message-author-role]')));
  }

  // ---------------------------------------------------------------- đọc câu trả lời
  function cleanExtractedText(value) {
    return String(value || '')
      .replace(/ /g, ' ')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function writingBlockText(block) {
    if (!block) return '';
    const body =
      block.querySelector?.('[data-markdown-copy-content="true"]') ||
      block.querySelector?.('.writing-block-editor .ProseMirror') ||
      block.querySelector?.('[contenteditable="true"][role="textbox"]') ||
      null;
    if (!body) return '';
    let text = cleanExtractedText(body.innerText || body.textContent || '');
    const titleEl = block.querySelector?.('header .title-Nx5xpW .truncate, header .title-Nx5xpW, header button .truncate');
    const title = cleanExtractedText(titleEl?.innerText || titleEl?.textContent || '');
    if (title && text) {
      const lines = text.split('\n');
      if ((lines[0] || '').trim() === title.trim()) {
        lines.shift();
        text = cleanExtractedText(lines.join('\n'));
      }
    }
    return text;
  }

  function assistantText(node) {
    if (!node) return '';
    const writingBlocks = Array.from(node.querySelectorAll?.('[data-testid="chatgpt-writing-block"]') || []);
    if (writingBlocks.length) {
      const parts = writingBlocks.map(writingBlockText).filter(Boolean);
      if (parts.length) return parts.join('\n\n');
    }
    const content =
      node.matches?.('[data-markdown-text-style="assistant-message"]') ? node :
      node.querySelector?.('[data-markdown-text-style="assistant-message"]') ||
      node.querySelector?.('[data-message-content]') ||
      node.querySelector?.('.markdown, [class*="markdown"]') ||
      node;
    return cleanExtractedText(content.innerText || content.textContent || '');
  }

  function assistantEntries() {
    let messages = Array.from(document.querySelectorAll('[data-chatgpt-search-unit-key$=":assistant"]'))
      .filter(node => !node.closest(`#${APP_ID}`));
    if (!messages.length) {
      messages = Array.from(document.querySelectorAll('[data-conversation-role="assistant"]'))
        .map(role => role.closest('[data-chatgpt-search-unit-key]') || role.closest('article') || role.parentElement)
        .filter(node => node && !node.closest(`#${APP_ID}`));
    }
    if (!messages.length) {
      messages = Array.from(document.querySelectorAll('[data-message-author-role="assistant"]'))
        .filter(node => !node.closest(`#${APP_ID}`));
    }
    if (!messages.length) {
      messages = Array.from(document.querySelectorAll('article[data-testid^="conversation-turn-"]'))
        .map(article => article.querySelector('[data-message-author-role="assistant"], [data-markdown-text-style="assistant-message"]'))
        .filter(node => node && !node.closest(`#${APP_ID}`));
    }

    const seen = new Set();
    const entries = [];
    for (const node of messages) {
      if (!node || seen.has(node)) continue;
      seen.add(node);
      const rawIds = String(node.getAttribute?.('data-chatgpt-search-message-ids') || '').trim();
      const messageId = rawIds.split(/\s+/).filter(Boolean)[0]
        || node.getAttribute?.('data-message-id')
        || node.querySelector?.('[data-message-id]')?.getAttribute('data-message-id')
        || '';
      const unitKey = node.getAttribute?.('data-chatgpt-search-unit-key') || node.getAttribute?.('data-content-search-unit-key') || '';
      const text = assistantText(node);
      const key = messageId ? `id:${messageId}` : (unitKey ? `unit:${unitKey}` : `node:${entries.length}`);
      entries.push({ key, messageId, unitKey, text, node });
    }
    return entries;
  }

  function assistantSnapshot() {
    const byKey = {};
    for (const entry of assistantEntries()) byKey[entry.key] = entry.text || '';
    return { byKey };
  }

  function newestChangedAssistant(before) {
    const now = assistantEntries();
    const beforeMap = before?.byKey || {};
    const changed = now.filter(entry => !(entry.key in beforeMap) || Boolean(entry.text && entry.text !== beforeMap[entry.key]));
    if (!changed.length) return null;
    // Ưu tiên tin nhắn mới (chưa có trước khi gửi), và tin nhắn nằm cuối trang.
    const fresh = changed.filter(entry => !(entry.key in beforeMap));
    const pool = fresh.length ? fresh : changed;
    return pool[pool.length - 1];
  }

  const ERROR_WORDS = ['something went wrong', 'network error', 'rate limit', 'you\'ve reached', 'try again later', 'đã xảy ra lỗi', 'lỗi mạng', 'đạt giới hạn'];

  function alertNodes() {
    return Array.from(document.querySelectorAll('[role="alert"],[data-testid*="error"]')).filter(node => !node.closest(`#${APP_ID}`) && visible(node));
  }

  // Chỉ tính thông báo lỗi MỚI xuất hiện sau khi gửi (bỏ qua lỗi cũ còn hiển thị trên trang).
  function blockingError(baseline) {
    const text = alertNodes().filter(node => !baseline.has(node)).map(textOf).join(' ').toLowerCase();
    return ERROR_WORDS.some(word => text.includes(word));
  }

  // Bỏ đoạn cuối nếu nó chỉ là lời đề nghị viết tiếp (vd. "Bạn có muốn mình viết tiếp s2 không?").
  // Phải có CẢ lời đề nghị lẫn ý "viết tiếp/phần sau", để không xóa câu hỏi thật trong nội dung
  // (vd. "Bạn có muốn thử điều này không?" vẫn được giữ).
  const OFFER_PHRASE = /(bạn có muốn|bạn muốn mình|mình có thể|tôi có thể|có cần mình|có cần tôi|nếu bạn muốn|nếu bạn thấy ổn|want me to|would you like|shall i|should i|let me know)/i;
  const CONTINUE_REF = /(\bok\s*s\d\b|\bs\d\b|viết tiếp|làm tiếp|phần tiếp|phần sau|phần kế|bước tiếp|tiếp tục|continue|next (part|section|step))/i;
  const TYPE_OK = /^(👉|➡️|→)?\s*(hãy\s+)?(gõ|nhắn|trả lời|reply|type)\s.{0,40}\bok\s*s\d\b/i;

  function stripTrailingOffer(text) {
    const parts = String(text || '').trim().split(/\n{2,}/);
    if (parts.length < 2) return { text, removed: '' };
    const last = parts[parts.length - 1].trim();
    const offer = OFFER_PHRASE.test(last) && CONTINUE_REF.test(last) && /[?？]\s*\S{0,4}$/.test(last);
    if (last.length > 260 || !(offer || TYPE_OK.test(last))) return { text, removed: '' };
    parts.pop();
    while (parts.length && /^[-—_*\s]{3,}$/.test(parts[parts.length - 1].trim())) parts.pop();
    return { text: parts.join('\n\n').trim(), removed: last };
  }

  // ---------------------------------------------------------------- gửi & chờ
  async function waitComposer(timeout = 30000) {
    const start = Date.now();
    while (Date.now() - start < timeout) {
      checkAbort();
      checkLocation();
      const node = composer();
      if (node && !generating()) return node;
      await sleep(300);
    }
    throw new Error(generating() ? 'ChatGPT vẫn đang trả lời. Hãy chờ hoàn tất rồi chạy tiếp.' : 'Không tìm thấy ô nhập chat đang hoạt động. Hãy mở cuộc chat, đóng hộp thoại rồi thử lại.');
  }

  function matchingComposer(message, previous = null) {
    const expected = String(message).replace(/\r\n/g, '\n').trim();
    if (previous && usableComposer(previous) && composerValue(previous).replace(/\r\n/g, '\n').trim() === expected) return previous;
    return composerCandidates().find(node => composerValue(node).replace(/\r\n/g, '\n').trim() === expected) || null;
  }

  async function pressSend(node, message) {
    const start = Date.now();
    while (Date.now() - start < 12000) {
      checkAbort();
      const current = matchingComposer(message, node);
      if (!current) throw new Error('Nội dung trong ô chat không khớp hoặc ô chat đã được dựng lại. Chưa gửi tin nhắn; hãy thử lại.');
      const button = sendButton(current);
      if (!generating() && button && !button.disabled && button.getAttribute('aria-disabled') !== 'true') { button.click(); return; }
      await sleep(250);
    }
    throw new Error('Không tìm thấy nút Gửi sẵn sàng. Nội dung đã điền nhưng chưa gửi; hãy kiểm tra trang rồi chạy lại.');
  }

  // Câu trả lời dài có thể bị ChatGPT ngắt kèm nút "Continue generating / Tiếp tục tạo".
  function continueButton() {
    return Array.from(document.querySelectorAll('button')).find(button => !button.closest(`#${APP_ID}`) && visible(button)
      && !button.disabled && /continue generating|tiếp tục tạo|tiếp tục viết|tiếp tục phản hồi/i.test(textOf(button) + ' ' + (button.getAttribute('aria-label') || ''))) || null;
  }

  async function waitReply(before, baselineAlerts, timeoutMs) {
    const start = Date.now();
    let trackedKey = '', stableText = '', stableAt = 0, firstSeenAt = 0, continues = 0;

    while (Date.now() - start < timeoutMs) {
      checkAbort();
      checkLocation();
      if (blockingError(baselineAlerts)) throw new Error('ChatGPT đang báo lỗi hoặc đạt giới hạn.');

      const candidate = newestChangedAssistant(before);
      if (candidate && candidate.text) {
        if (!firstSeenAt) firstSeenAt = Date.now();
        if (candidate.key !== trackedKey || candidate.text !== stableText) {
          trackedKey = candidate.key;
          stableText = candidate.text;
          stableAt = Date.now();
        } else if (!generating() && Date.now() - firstSeenAt >= 2500 && Date.now() - stableAt >= 2500) {
          const more = continueButton();
          if (more && continues < 5) {
            continues += 1;
            more.click();
            stableAt = Date.now();
            await sleep(1500);
            continue;
          }
          return candidate.text;
        }
      }

      const status = el('status');
      if (status && run.active) {
        const secs = Math.floor((Date.now() - start) / 1000);
        status.textContent = candidate ? `Đã thấy phản hồi, đang chờ hoàn tất… ${secs}s` : `Đang chờ ChatGPT trả lời… ${secs}s`;
      }
      await sleep(400);
    }
    throw new Error(`Quá thời gian chờ ${Math.round(timeoutMs / 60000)} phút.`);
  }

  async function sendAndWait(message, timeoutMs) {
    const box = await waitComposer();
    const before = assistantSnapshot();
    const baselineAlerts = new Set(alertNodes());
    setComposer(box, message);
    await sleep(400);
    let current = matchingComposer(message, box);
    const deadline = Date.now() + 2000;
    while (!current && Date.now() < deadline) { await sleep(100); current = matchingComposer(message, box); }
    if (!current) throw new Error('Nội dung trong ô chat không khớp hoặc ô chat đã được dựng lại. Chưa gửi tin nhắn; hãy thử lại.');
    checkLocation();
    await pressSend(current, message);
    run.sent = true;
    await sleep(700);
    return await waitReply(before, baselineAlerts, timeoutMs);
  }

  function messageFor(title, settings) {
    return `${settings.topicPrefix ?? 'Topic '}${title}`.trim();
  }

  function requestStop() {
    if (!run.active) return;
    run.stopAfterReply = true;
    updateUI('Sẽ dừng sau phản hồi hiện tại', el('step')?.textContent || '0/0', 'ChatGPT trả lời xong tiêu đề hiện tại thì extension lưu file rồi dừng, không gửi tiêu đề tiếp.', parseFloat(el('bar')?.style.width || '0'));
  }

  function requestAbort() {
    if (!run.active) return;
    run.abort = true;
  }

  // ---------------------------------------------------------------- workflow
  async function startContentWorkflow() {
    if (run.active) return;
    if (!firstTitle()) return toast('Hãy nhập ít nhất một tiêu đề.', 'error');
    if (!inScope()) return toast(`Trang này không thuộc ${loadSettings().allowedPath}. Mở đúng GPT/Project hoặc xóa giới hạn trong Tùy chỉnh.`, 'error');
    if (generating()) return toast('ChatGPT đang trả lời. Hãy chờ hoàn tất trước.', 'error');
    if (!(await acquireLock())) return toast('Một tab ChatGPT khác đang chạy Content Flow. Dừng tab đó trước.', 'error');

    initAudio();
    const total = titleLines().length;
    Object.assign(run, { active: true, stopAfterReply: false, abort: false, completed: 0, path: location.pathname, sent: false });
    refresh();

    try {
      while (firstTitle()) {
        const title = firstTitle();
        run.currentTitle = title;
        run.sent = false;
        const settings = loadSettings();
        const timeoutMs = Math.max(1, Number(settings.timeoutMinutes) || 10) * 60000;
        const message = messageFor(title, settings);
        const pos = `${run.completed + 1}/${total}`;
        updateUI(`Đang viết: ${title}`, pos, `Đã gửi: ${message}`, (run.completed / total) * 100);

        const raw = await sendAndWait(message, timeoutMs);
        const { text, removed } = settings.stripOffer !== false ? stripTrailingOffer(raw) : { text: raw, removed: '' };
        if (!String(text || '').trim()) throw new Error(`ChatGPT trả lời rỗng cho “${title}”. Tiêu đề vẫn còn trong danh sách.`);
        await createAndStoreFile({
          title,
          content: text,
          note: removed ? 'đã bỏ câu hỏi cuối' : ''
        });
        removeTitle(title);
        run.completed += 1;
        updateUI(`Đã lưu: ${title}`, pos, removed ? `Đã lưu file TXT. Bỏ câu cuối: “${removed.slice(0, 90)}${removed.length > 90 ? '…' : ''}”` : 'Đã lưu file TXT.', (run.completed / total) * 100);
        if (run.stopAfterReply) throw new Error('__STOP__');
        await sleep(900);
      }

      run.active = false; run.stopAfterReply = false;
      updateUI(`Hoàn thành ${run.completed} tiêu đề`, `${run.completed}/${total}`, 'Toàn bộ danh sách đã được xử lý. Xem tab File TXT.', 100);
      playDone(); toast('Đã chạy xong toàn bộ tiêu đề.', 'success');
    } catch (error) {
      run.active = false;
      run.stopAfterReply = false;
      const msg = error?.message || 'Đã xảy ra lỗi.';
      const pos = `${run.completed}/${total}`;
      if (msg === '__STOP__') {
        updateUI('Đã tạm dừng', pos, 'Tiêu đề vừa xong đã được lưu. Bấm Bắt đầu để chạy các tiêu đề còn lại.', (run.completed / total) * 100);
        toast('Đã dừng sau khi lưu xong tiêu đề hiện tại.');
      } else if (msg === '__ABORT__') {
        const hint = run.sent
          ? `“${run.currentTitle}” đã được gửi nhưng chưa lưu (vẫn còn trong danh sách). Đợi ChatGPT trả lời xong rồi mới bấm Bắt đầu — extension sẽ gửi lại tiêu đề này.`
          : `Chưa gửi “${run.currentTitle}”. Bấm Bắt đầu để chạy lại.`;
        updateUI('Đã dừng ngay', pos, hint, (run.completed / total) * 100);
        toast('Đã dừng ngay.');
      } else {
        updateUI('Đã tạm dừng do lỗi', pos, `${msg} (“${run.currentTitle}” vẫn còn trong danh sách.)`, (run.completed / total) * 100);
        toast(msg, 'error');
      }
    } finally {
      run.abort = false;
      await releaseLock();
      refresh();
    }
  }

  // ---------------------------------------------------------------- khởi động
  function ensure() {
    if (!document.head || !document.body) return;
    injectStyles();
    buildPanel();
  }

  // Đồng bộ khi tab khác đổi cài đặt (không ghi đè khi tab này đang chạy hoặc đang gõ).
  function listenStorage() {
    try {
      chrome.storage.onChanged.addListener((changes, area) => {
        if (area !== 'local') return;
        if (changes[FILES_KEY]) renderFiles();
        if (changes[SETTINGS_KEY] && !run.active) {
          settingsCache = { ...defaults, ...pickSettings(changes[SETTINGS_KEY].newValue || {}) };
          const titles = el('titles');
          if (titles && document.activeElement !== titles && titles.value !== settingsCache.contentTitles) titles.value = settingsCache.contentTitles || '';
        }
        refresh();
      });
    } catch (_) {}
  }

  (async () => {
    await initStorage();
    ensure();
    listenStorage();
    // ChatGPT có thể dựng lại <body>: chỉ theo dõi con trực tiếp của body (không theo dõi cả cây
    // như v1.2.7, vốn chạy lại hàng nghìn lần mỗi khi ChatGPT stream câu trả lời).
    const observeBody = () => {
      if (!document.body || observeBody.target === document.body) return;
      observeBody.target = document.body;
      new MutationObserver(() => { if (!document.getElementById(APP_ID)) ensure(); }).observe(document.body, { childList: true });
    };
    observeBody();
    setInterval(() => { observeBody(); if (!document.getElementById(APP_ID)) ensure(); refresh(); }, 3000);
  })();
})();
