/* ServerOps: Data Center Defender — Authentication, Role Management, Leaderboard & Firebase Cloud Sync */
const AuthSystem = (() => {
  const ACCOUNTS_KEY = 'serverops_accounts_v2';
  const SESSION_KEY = 'serverops_session_v2';
  const CLOUD_URL_KEY = 'serverops_cloud_url_v2';
  const MAP_LOCK_KEY = 'serverops_map_lock_v1';
  const MAP_LOCK_CLOUD_KEY = '__map_settings__';
  const TEACHER_SIGNUP_CODE = 'TEACHER2026';
  const DEMO_READONLY_ERR = '🔒 บัญชีครูทดลอง (Demo) เป็นโหมดดูตัวอย่างเท่านั้น — ไม่สามารถบันทึกหรือแก้ไขข้อมูลในฐานข้อมูลได้';
  const INVALID_USERNAMES = new Set([MAP_LOCK_CLOUD_KEY, '__proto__', 'constructor', 'prototype', 'tostring', 'valueof']);
  const DEFAULT_RANKS = [
    { minXp: 0, title: 'Rookie Technician' },
    { minXp: 250, title: 'Junior SysAdmin' },
    { minXp: 650, title: 'Server Operator' },
    { minXp: 1200, title: 'Network & CLI Specialist' },
    { minXp: 1900, title: 'Senior Systems Engineer' },
    { minXp: 2800, title: 'Virtualization Architect' },
    { minXp: 3900, title: 'Cloud & Security Specialist' },
    { minXp: 5200, title: 'Principal Infrastructure Lead' },
    { minXp: 6800, title: 'Grand Data Center Architect' },
    { minXp: 8500, title: 'Legend of Infrastructure' }
  ];
  let demoTeacherMemoryAccount = null;

  function hasOwn(obj, key) {
    return Boolean(obj && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, key));
  }

  function isInvalidUsername(username) {
    const clean = String(username || '').trim().toLowerCase();
    return !clean || INVALID_USERNAMES.has(clean);
  }

  function safeTimestamp(val) {
    if (!val) return 0;
    const t = new Date(val).getTime();
    return Number.isFinite(t) ? t : 0;
  }

  function toSafeInt(val, max = 1000000) {
    const n = Math.floor(Number(val));
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.min(n, max);
  }

  function toUniqueStringArray(val) {
    if (Array.isArray(val)) {
      return [...new Set(val.map((x) => String(x ?? '').trim()).filter(Boolean))];
    }
    if (val && typeof val === 'object') {
      return [...new Set(Object.values(val).map((x) => String(x ?? '').trim()).filter(Boolean))];
    }
    return [];
  }

  function isDemoTeacherSession() {
    return getSessionUsername() === 'teacher';
  }

  /* Pure-JS SHA-256 fallback (works even on file:// where crypto.subtle may be unavailable) */
  function fallbackHash(str) {
    let h1 = 0xdeadbeef ^ str.length;
    let h2 = 0x41c6ce57 ^ str.length;
    for (let i = 0; i < str.length; i++) {
      const ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return 'fb_' + (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16);
  }

  async function hashPassword(password, salt) {
    const text = `${salt}:${password}:serverops_v2`;
    try {
      if (window.crypto && window.crypto.subtle) {
        const buf = new TextEncoder().encode(text);
        const digest = await window.crypto.subtle.digest('SHA-256', buf);
        return 'sha_' + Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('');
      }
    } catch {
      // fallback below
    }
    return fallbackHash(text);
  }

  function sanitizeCloudUrl(url) {
    let clean = String(url ?? '').trim().replace(/\/+\.json$/i, '').replace(/\/+$/, '');
    if (!clean) return '';
    if (!/^https?:\/\//i.test(clean)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(clean)) return '';
      clean = 'https://' + clean;
    }
    if (/\s/.test(clean)) return '';
    return clean;
  }

  /* Auto-capture ?cloud=... share link from URL on startup */
  function captureCloudUrlFromQuery() {
    try {
      const params = new URLSearchParams(window.location.search);
      const qCloud = params.get('cloud');
      if (qCloud && qCloud.trim()) {
        const clean = sanitizeCloudUrl(qCloud);
        if (clean) localStorage.setItem(CLOUD_URL_KEY, clean);
        params.delete('cloud');
        const newSearch = params.toString();
        const nextUrl = window.location.pathname + (newSearch ? '?' + newSearch : '') + window.location.hash;
        window.history.replaceState({}, '', nextUrl);
      }
    } catch {
      // ignore
    }
  }
  captureCloudUrlFromQuery();

  function getCloudUrl() {
    try {
      const stored = sanitizeCloudUrl(localStorage.getItem(CLOUD_URL_KEY) || '');
      if (stored) return stored;
    } catch {
      // ignore
    }
    const cfgUrl = sanitizeCloudUrl(window.SERVEROPS_CLOUD_CONFIG?.firebaseRtdbUrl || '');
    return cfgUrl;
  }

  function setCloudUrl(url) {
    if (isDemoTeacherSession()) return getCloudUrl();
    const clean = sanitizeCloudUrl(url);
    try {
      if (clean) localStorage.setItem(CLOUD_URL_KEY, clean);
      else localStorage.removeItem(CLOUD_URL_KEY);
    } catch {
      // ignore
    }
    return clean;
  }

  function buildClassroomShareUrl() {
    const cloud = getCloudUrl();
    if (!cloud) return '';
    const isFile = window.location.protocol === 'file:';
    const base = isFile
      ? 'https://watdafak89.github.io/server-os-game/'
      : (window.location.origin + window.location.pathname);
    return `${base}?cloud=${encodeURIComponent(cloud)}`;
  }

  function safeFirebaseKey(username) {
    return String(username || '').toLowerCase().replace(/[.#$\[\]\/]/g, '_');
  }

  function createEmptyGameData(fullName, avatar) {
    return {
      playerName: fullName || 'SysAdmin',
      avatar: avatar || 'avatar1',
      xp: 0,
      coins: 100,
      xpBoostActive: false,
      freePlay: false,
      warpPassPurchased: false,
      warpedZones: [],
      inventory: { shield: 1, hint: 1, heal: 0, warp_pass: 0 },
      stageStars: {},
      completedLabs: [],
      solvedChmod: [],
      solvedRaid: [],
      solvedFirewall: [],
      solvedSubnet: [],
      readChapters: [],
      installedVms: [],
      defenseHighScore: 0,
      blitzHighScore: 0,
      dailyQuests: {
        date: '',
        battlesWon: 0,
        labsOrPuzzles: 0,
        arcadePlayed: 0,
        arcadeXpEarned: 0,
        consolationXpEarned: 0,
        boostUsedToday: 0,
        claimed: []
      },
      examBestScore: 0,
      examPassed: false,
      currentCorrectStreak: 0,
      bestCorrectStreak: 0,
      unlockedBadges: [],
      analytics: {
        fundamentals: { correct: 0, total: 0 },
        hardware: { correct: 0, total: 0 },
        storage: { correct: 0, total: 0 },
        network: { correct: 0, total: 0 },
        users: { correct: 0, total: 0 },
        cli: { correct: 0, total: 0 },
        security: { correct: 0, total: 0 },
        backup: { correct: 0, total: 0 },
        cloud: { correct: 0, total: 0 },
        forensics: { correct: 0, total: 0 }
      }
    };
  }

  /* Normalize gameData so missing fields (e.g. stripped by Firebase RTDB) never cause runtime errors */
  function normalizeGameData(raw, fullName, avatar) {
    const base = createEmptyGameData(fullName, avatar);
    const src = raw && typeof raw === 'object' ? raw : {};
    const analytics = {};
    Object.keys(base.analytics).forEach((k) => {
      const item = src.analytics && typeof src.analytics === 'object' ? src.analytics[k] : null;
      analytics[k] = {
        correct: toSafeInt(item?.correct),
        total: toSafeInt(item?.total)
      };
    });
    const rawStars = src.stageStars && typeof src.stageStars === 'object' && !Array.isArray(src.stageStars)
      ? src.stageStars
      : {};
    const stageStars = {};
    Object.keys(rawStars).forEach((k) => {
      const v = toSafeInt(rawStars[k], 3);
      if (v > 0) stageStars[k] = v;
    });
    const rawDq = src.dailyQuests && typeof src.dailyQuests === 'object' ? src.dailyQuests : {};
    const rawInv = src.inventory && typeof src.inventory === 'object' ? src.inventory : {};
    return {
      ...base,
      ...src,
      playerName: typeof src.playerName === 'string' && src.playerName.trim() ? src.playerName : base.playerName,
      avatar: typeof src.avatar === 'string' && src.avatar.trim() ? src.avatar : base.avatar,
      xp: toSafeInt(src.xp, 1000000),
      coins: src.coins === undefined || src.coins === null ? base.coins : toSafeInt(src.coins, 1000000),
      xpBoostActive: Boolean(src.xpBoostActive),
      freePlay: Boolean(src.freePlay),
      warpPassPurchased: Boolean(src.warpPassPurchased),
      warpedZones: toUniqueStringArray(src.warpedZones),
      inventory: {
        shield: rawInv.shield === undefined ? base.inventory.shield : toSafeInt(rawInv.shield, 999),
        hint: rawInv.hint === undefined ? base.inventory.hint : toSafeInt(rawInv.hint, 999),
        heal: rawInv.heal === undefined ? base.inventory.heal : toSafeInt(rawInv.heal, 999),
        warp_pass: rawInv.warp_pass === undefined ? base.inventory.warp_pass : toSafeInt(rawInv.warp_pass, 999)
      },
      stageStars,
      completedLabs: toUniqueStringArray(src.completedLabs),
      solvedChmod: toUniqueStringArray(src.solvedChmod),
      solvedRaid: toUniqueStringArray(src.solvedRaid),
      solvedFirewall: toUniqueStringArray(src.solvedFirewall),
      solvedSubnet: toUniqueStringArray(src.solvedSubnet),
      readChapters: toUniqueStringArray(src.readChapters),
      installedVms: toUniqueStringArray(src.installedVms),
      defenseHighScore: toSafeInt(src.defenseHighScore),
      blitzHighScore: toSafeInt(src.blitzHighScore),
      dailyQuests: {
        ...base.dailyQuests,
        ...rawDq,
        date: typeof rawDq.date === 'string' ? rawDq.date : '',
        battlesWon: toSafeInt(rawDq.battlesWon, 9999),
        labsOrPuzzles: toSafeInt(rawDq.labsOrPuzzles, 9999),
        arcadePlayed: toSafeInt(rawDq.arcadePlayed, 9999),
        arcadeXpEarned: toSafeInt(rawDq.arcadeXpEarned, 99999),
        consolationXpEarned: toSafeInt(rawDq.consolationXpEarned, 99999),
        boostUsedToday: toSafeInt(rawDq.boostUsedToday, 999),
        claimed: toUniqueStringArray(rawDq.claimed)
      },
      examBestScore: toSafeInt(src.examBestScore, 100),
      examPassed: Boolean(src.examPassed),
      currentCorrectStreak: toSafeInt(src.currentCorrectStreak, 9999),
      bestCorrectStreak: toSafeInt(src.bestCorrectStreak, 9999),
      unlockedBadges: toUniqueStringArray(src.unlockedBadges),
      analytics
    };
  }

  function createDemoTeacherAccount(baseAcc) {
    const src = baseAcc && typeof baseAcc === 'object' ? baseAcc : {};
    return {
      ...src,
      username: 'teacher',
      fullName: src.fullName || 'อาจารย์ผู้สอน (Demo)',
      classroom: src.classroom || 'ผู้ดูแลรายวิชา',
      role: 'teacher',
      lastLogin: new Date().toISOString(),
      gameData: {
        ...createEmptyGameData('อาจารย์ผู้สอน (Demo)', 'avatar6'),
        xp: 9999,
        freePlay: true,
        coins: 999
      }
    };
  }

  function loadAccounts() {
    try {
      const raw = localStorage.getItem(ACCOUNTS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') return parsed;
      }
    } catch {
      // ignore
    }
    return {};
  }

  function saveAccounts(accounts) {
    try {
      localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(accounts));
    } catch {
      // ignore
    }
  }

  async function ensureSeedAccounts() {
    const accounts = loadAccounts();
    let changed = false;

    if (!hasOwn(accounts, 'teacher')) {
      const hash = await hashPassword('123456', 'teacher');
      accounts['teacher'] = {
        username: 'teacher',
        fullName: 'อาจารย์ผู้สอน (Demo)',
        classroom: 'ผู้ดูแลรายวิชา',
        role: 'teacher',
        passwordHash: hash,
        createdAt: new Date().toISOString(),
        lastLogin: new Date().toISOString(),
        gameData: {
          ...createEmptyGameData('อาจารย์ผู้สอน', 'avatar6'),
          xp: 9999,
          freePlay: true,
          coins: 999
        }
      };
      changed = true;
    } else if (!accounts['teacher'].gameData || (accounts['teacher'].gameData.xp || 0) !== 9999) {
      accounts['teacher'].gameData = {
        ...normalizeGameData(accounts['teacher'].gameData, 'อาจารย์ผู้สอน', 'avatar6'),
        xp: 9999,
        freePlay: true
      };
      changed = true;
    }

    if (!hasOwn(accounts, 'student01')) {
      const hash = await hashPassword('123456', 'student01');
      accounts['student01'] = {
        username: 'student01',
        fullName: 'นายสมชาย ใจดี (Demo)',
        classroom: 'ปวส.1/1',
        role: 'student',
        passwordHash: hash,
        passwordRequired: false,
        createdAt: new Date().toISOString(),
        lastLogin: new Date().toISOString(),
        gameData: createEmptyGameData('นายสมชาย ใจดี', 'avatar1')
      };
      changed = true;
    }

    if (changed) saveAccounts(accounts);
    return accounts;
  }

  /* ==================== MAP ZONE LOCK SETTINGS (LOCAL + CLOUD) ==================== */
  const VALID_LOCK_MODES = ['sequential', 'unlock_all', 'up_to', 'custom'];

  function defaultMapLockConfig() {
    return {
      _isMapSettings: true,
      mode: 'sequential',
      maxZone: 10,
      upToFreeAccess: false,
      unlockedZones: ['z1'],
      customFreeAccess: true,
      updatedAt: '',
      updatedBy: ''
    };
  }

  function normalizeMapLockConfig(raw) {
    const def = defaultMapLockConfig();
    if (!raw || typeof raw !== 'object') return def;
    const mode = VALID_LOCK_MODES.includes(raw.mode) ? raw.mode : 'sequential';
    const maxZoneNum = Math.max(1, Math.min(50, Math.round(Number(raw.maxZone) || 10)));
    const unlockedZones = Array.isArray(raw.unlockedZones)
      ? [...new Set(raw.unlockedZones.map((z) => String(z)).filter(Boolean))]
      : ['z1'];
    if (!unlockedZones.length) unlockedZones.push('z1');
    return {
      _isMapSettings: true,
      mode,
      maxZone: maxZoneNum,
      upToFreeAccess: Boolean(raw.upToFreeAccess),
      unlockedZones,
      customFreeAccess: raw.customFreeAccess === undefined ? true : Boolean(raw.customFreeAccess),
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
      updatedBy: typeof raw.updatedBy === 'string' ? raw.updatedBy : ''
    };
  }

  function getMapLockConfig() {
    try {
      const raw = localStorage.getItem(MAP_LOCK_KEY);
      if (raw) return normalizeMapLockConfig(JSON.parse(raw));
    } catch {
      // ignore
    }
    return defaultMapLockConfig();
  }

  function writeLocalMapLockConfig(cfg) {
    try {
      localStorage.setItem(MAP_LOCK_KEY, JSON.stringify(cfg));
    } catch {
      // ignore
    }
  }

  function mergeCloudMapLockConfig(cloudRaw) {
    if (!cloudRaw || typeof cloudRaw !== 'object' || !cloudRaw._isMapSettings) return false;
    const incoming = normalizeMapLockConfig(cloudRaw);
    const local = getMapLockConfig();
    const localTime = safeTimestamp(local.updatedAt);
    const cloudTime = safeTimestamp(incoming.updatedAt);
    if (!localTime || cloudTime >= localTime) {
      writeLocalMapLockConfig(incoming);
      return true;
    }
    return false;
  }

  async function saveMapLockConfig(nextCfg, updatedBy) {
    if (isDemoTeacherSession()) {
      return { ok: false, synced: false, error: DEMO_READONLY_ERR, config: getMapLockConfig() };
    }
    const safeNext = nextCfg && typeof nextCfg === 'object' ? nextCfg : {};
    const normalized = normalizeMapLockConfig({
      ...getMapLockConfig(),
      ...safeNext,
      updatedAt: new Date().toISOString(),
      updatedBy: updatedBy || getCurrentAccount()?.fullName || 'ครูผู้สอน'
    });
    writeLocalMapLockConfig(normalized);
    const base = getCloudUrl();
    if (!base) return { ok: true, synced: false, config: normalized };
    try {
      const res = await fetch(`${base}/serverops_accounts/${MAP_LOCK_CLOUD_KEY}.json`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(normalized)
      });
      return { ok: true, synced: res.ok, status: res.status, config: normalized };
    } catch {
      return { ok: true, synced: false, status: 0, config: normalized };
    }
  }

  async function pullMapLockConfigFromCloud() {
    const base = getCloudUrl();
    if (!base) return { ok: false, config: getMapLockConfig() };
    try {
      const res = await fetch(`${base}/serverops_accounts/${MAP_LOCK_CLOUD_KEY}.json`);
      if (!res.ok) return { ok: false, config: getMapLockConfig() };
      const data = await res.json();
      const changed = mergeCloudMapLockConfig(data);
      return { ok: true, changed, config: getMapLockConfig() };
    } catch {
      return { ok: false, config: getMapLockConfig() };
    }
  }

  /* ==================== FIREBASE RTDB REST SYNC ==================== */
  async function syncAccountToCloud(account) {
    if (isDemoTeacherSession()) return { ok: false, skipped: true };
    const base = getCloudUrl();
    const uname = String(account?.username || '').trim().toLowerCase();
    if (!base || !uname || uname === 'teacher' || isInvalidUsername(uname)) return { ok: false, skipped: true };
    try {
      const key = safeFirebaseKey(uname);
      const res = await fetch(`${base}/serverops_accounts/${key}.json`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(account)
      });
      return { ok: res.ok, status: res.status };
    } catch {
      return { ok: false, status: 0 };
    }
  }

  async function fetchSingleCloudAccount(username) {
    const base = getCloudUrl();
    const clean = String(username || '').trim().toLowerCase();
    if (!base || !clean || clean === 'teacher' || isInvalidUsername(clean)) return null;
    try {
      const key = safeFirebaseKey(clean);
      const res = await fetch(`${base}/serverops_accounts/${key}.json`);
      if (!res.ok) return null;
      const data = await res.json();
      if (!data || typeof data !== 'object' || data._isMapSettings || !data.username) return null;
      data.gameData = normalizeGameData(data.gameData, data.fullName);
      return data;
    } catch {
      return null;
    }
  }

  async function deleteCloudAccount(username) {
    if (isDemoTeacherSession()) return false;
    const base = getCloudUrl();
    const clean = String(username || '').trim().toLowerCase();
    if (!base || !clean || clean === 'teacher' || isInvalidUsername(clean)) return false;
    try {
      const key = safeFirebaseKey(clean);
      const res = await fetch(`${base}/serverops_accounts/${key}.json`, { method: 'DELETE' });
      return res.ok;
    } catch {
      return false;
    }
  }

  const CAMPAIGN_BADGE_IDS = [
    'first_blood',
    'zone1_clear', 'zone2_clear', 'zone3_clear', 'zone4_clear', 'zone5_clear',
    'final_boss', 'zone7_clear', 'zone8_clear', 'zone9_clear', 'zone10_clear'
  ];

  function shouldAcceptCloudAccount(localAcc, cloudAcc) {
    if (!cloudAcc || typeof cloudAcc !== 'object' || !cloudAcc.username) return false;
    if (!localAcc || typeof localAcc !== 'object') return true;
    const localAdminTs = Math.max(
      safeTimestamp(localAcc?.gameData?.mapResetAt),
      safeTimestamp(localAcc?.gameData?.xpResetAt),
      safeTimestamp(localAcc?.gameData?.xpBonusAt)
    );
    const cloudAdminTs = Math.max(
      safeTimestamp(cloudAcc?.gameData?.mapResetAt),
      safeTimestamp(cloudAcc?.gameData?.xpResetAt),
      safeTimestamp(cloudAcc?.gameData?.xpBonusAt)
    );
    if (cloudAdminTs > localAdminTs) return true;
    if (localAdminTs > cloudAdminTs) return false;
    const localTime = safeTimestamp(localAcc?.updatedAt) || safeTimestamp(localAcc?.lastLogin);
    const cloudTime = safeTimestamp(cloudAcc?.updatedAt) || safeTimestamp(cloudAcc?.lastLogin);
    const localXp = toSafeInt(localAcc?.gameData?.xp);
    const cloudXp = toSafeInt(cloudAcc?.gameData?.xp);
    if (cloudTime > localTime) return true;
    if (localTime > cloudTime) return false;
    return cloudXp > localXp;
  }

  function applyMapResetToAccount(acc, options = {}) {
    if (!acc || acc.role === 'teacher') return false;
    const now = new Date().toISOString();
    const base = createEmptyGameData(acc.fullName, acc.gameData?.avatar || 'avatar1');
    const prev = acc.gameData || {};
    const nextBadges = Array.isArray(prev.unlockedBadges)
      ? prev.unlockedBadges.filter((id) => !CAMPAIGN_BADGE_IDS.includes(id))
      : [];
    const nextInv = {
      ...base.inventory,
      ...(prev.inventory || {}),
      warp_pass: 0
    };
    acc.gameData = {
      ...base,
      ...prev,
      stageStars: {},
      importedStars: 0,
      warpedZones: [],
      warpPassPurchased: false,
      inventory: nextInv,
      unlockedBadges: nextBadges,
      mapResetAt: now
    };
    if (options.resetXpAndCoins) {
      acc.gameData.xp = 0;
      acc.gameData.coins = 100;
    }
    acc.updatedAt = now;
    return true;
  }

  async function resetStudentMapProgress(username, options = {}) {
    if (isDemoTeacherSession()) return { ok: false, error: DEMO_READONLY_ERR };
    const accounts = loadAccounts();
    const acc = hasOwn(accounts, username) ? accounts[username] : null;
    if (!acc || acc.role === 'teacher') return { ok: false, error: 'ไม่พบบัญชีนักศึกษา' };
    applyMapResetToAccount(acc, options);
    accounts[username] = acc;
    saveAccounts(accounts);
    const syncRes = await syncAccountToCloud(acc);
    return { ok: true, account: acc, synced: Boolean(syncRes?.ok) };
  }

  async function resetStudentsMapProgress(options = {}) {
    if (isDemoTeacherSession()) return { ok: false, count: 0, synced: 0, error: DEMO_READONLY_ERR };
    const classroom = (options.classroom || '').trim();
    const accounts = loadAccounts();
    const targets = Object.values(accounts).filter((acc) => {
      if (!acc || acc.role !== 'student') return false;
      if (classroom && (acc.classroom || '-') !== classroom) return false;
      return true;
    });
    if (!targets.length) {
      return { ok: false, count: 0, synced: 0, error: 'ไม่พบรายชื่อนักศึกษาตามเงื่อนไขที่เลือก' };
    }
    targets.forEach((acc) => {
      applyMapResetToAccount(acc, options);
      accounts[acc.username] = acc;
    });
    saveAccounts(accounts);
    let synced = 0;
    if (getCloudUrl()) {
      for (const acc of targets) {
        const r = await syncAccountToCloud(acc);
        if (r?.ok) synced += 1;
      }
    }
    return { ok: true, count: targets.length, synced };
  }

  function applyXpResetToAccount(acc) {
    if (!acc || acc.role === 'teacher') return false;
    const now = new Date().toISOString();
    const base = createEmptyGameData(acc.fullName, acc.gameData?.avatar || 'avatar1');
    acc.gameData = {
      ...base,
      ...(acc.gameData || {}),
      xp: 0,
      xpResetAt: now
    };
    acc.updatedAt = now;
    return true;
  }

  async function resetStudentXp(username) {
    if (isDemoTeacherSession()) return { ok: false, error: DEMO_READONLY_ERR };
    const accounts = loadAccounts();
    const acc = hasOwn(accounts, username) ? accounts[username] : null;
    if (!acc || acc.role === 'teacher') return { ok: false, error: 'ไม่พบบัญชีนักศึกษา' };
    applyXpResetToAccount(acc);
    accounts[username] = acc;
    saveAccounts(accounts);
    const syncRes = await syncAccountToCloud(acc);
    return { ok: true, account: acc, synced: Boolean(syncRes?.ok) };
  }

  async function resetStudentsXp(options = {}) {
    if (isDemoTeacherSession()) return { ok: false, count: 0, synced: 0, error: DEMO_READONLY_ERR };
    const classroom = (options.classroom || '').trim();
    const accounts = loadAccounts();
    const targets = Object.values(accounts).filter((acc) => {
      if (!acc || acc.role !== 'student') return false;
      if (classroom && (acc.classroom || '-') !== classroom) return false;
      return true;
    });
    if (!targets.length) {
      return { ok: false, count: 0, synced: 0, error: 'ไม่พบรายชื่อนักศึกษาตามเงื่อนไขที่เลือก' };
    }
    targets.forEach((acc) => {
      applyXpResetToAccount(acc);
      accounts[acc.username] = acc;
    });
    saveAccounts(accounts);
    let synced = 0;
    if (getCloudUrl()) {
      for (const acc of targets) {
        const r = await syncAccountToCloud(acc);
        if (r?.ok) synced += 1;
      }
    }
    return { ok: true, count: targets.length, synced };
  }

  function parseFiniteDelta(amount) {
    const num = Number(amount);
    if (!Number.isFinite(num)) return 0;
    return Math.max(-100000, Math.min(100000, Math.round(num)));
  }

  function applyXpGrantToAccount(acc, amount, reason, grantedBy) {
    if (!acc || acc.role === 'teacher') return false;
    const delta = parseFiniteDelta(amount);
    if (delta === 0) return false;
    const now = new Date().toISOString();
    const prev = normalizeGameData(acc.gameData, acc.fullName, acc.gameData?.avatar || 'avatar1');
    const nextXp = Math.max(0, (prev.xp || 0) + delta);
    acc.gameData = {
      ...prev,
      xp: nextXp,
      xpBonusAt: now,
      lastXpBonus: {
        amount: delta,
        reason: String(reason || '').trim() || 'ตอบคำถามในห้องเรียนได้',
        by: grantedBy || getCurrentAccount()?.fullName || 'ครูผู้สอน',
        at: now
      }
    };
    acc.updatedAt = now;
    return true;
  }

  async function grantStudentXp(username, amount, reason = '') {
    if (isDemoTeacherSession()) return { ok: false, error: DEMO_READONLY_ERR };
    const delta = parseFiniteDelta(amount);
    if (!delta) return { ok: false, error: 'กรุณาระบุจำนวน XP ที่ไม่เป็น 0' };
    const accounts = loadAccounts();
    const acc = hasOwn(accounts, username) ? accounts[username] : null;
    if (!acc || acc.role === 'teacher') return { ok: false, error: 'ไม่พบบัญชีนักศึกษา' };
    applyXpGrantToAccount(acc, delta, reason);
    accounts[username] = acc;
    saveAccounts(accounts);
    const syncRes = await syncAccountToCloud(acc);
    return { ok: true, account: acc, newXp: acc.gameData.xp, synced: Boolean(syncRes?.ok) };
  }

  async function grantStudentsXp({ classroom = '', amount = 50, reason = '' } = {}) {
    if (isDemoTeacherSession()) return { ok: false, count: 0, synced: 0, error: DEMO_READONLY_ERR };
    const delta = parseFiniteDelta(amount);
    if (!delta) return { ok: false, count: 0, synced: 0, error: 'กรุณาระบุจำนวน XP ที่ไม่เป็น 0' };
    const cleanClass = (classroom || '').trim();
    const accounts = loadAccounts();
    const targets = Object.values(accounts).filter((acc) => {
      if (!acc || acc.role !== 'student') return false;
      if (cleanClass && (acc.classroom || '-') !== cleanClass) return false;
      return true;
    });
    if (!targets.length) {
      return { ok: false, count: 0, synced: 0, error: 'ไม่พบรายชื่อนักศึกษาตามเงื่อนไขที่เลือก' };
    }
    targets.forEach((acc) => {
      applyXpGrantToAccount(acc, delta, reason);
      accounts[acc.username] = acc;
    });
    saveAccounts(accounts);
    let synced = 0;
    if (getCloudUrl()) {
      for (const acc of targets) {
        const r = await syncAccountToCloud(acc);
        if (r?.ok) synced += 1;
      }
    }
    return { ok: true, count: targets.length, synced };
  }

  async function pullAllFromCloud() {
    const base = getCloudUrl();
    if (!base) return { ok: false, error: 'ยังไม่ได้ตั้งค่า Firebase Realtime DB URL' };
    try {
      const res = await fetch(`${base}/serverops_accounts.json`);
      if (res.status === 401 || res.status === 403) {
        return { ok: false, error: 'ติดสิทธิ์ Firebase Rules (401/403) — กรุณาเปิดสิทธิ์ .read และ .write ที่เมนู Rules ใน Firebase' };
      }
      if (!res.ok) {
        return { ok: false, error: `เชื่อมต่อไม่สำเร็จ (HTTP ${res.status}) — ตรวจสอบ URL อีกครั้ง` };
      }
      const cloudData = await res.json();
      if (!cloudData || typeof cloudData !== 'object') {
        return { ok: true, count: 0 };
      }
      if (cloudData[MAP_LOCK_CLOUD_KEY]) {
        mergeCloudMapLockConfig(cloudData[MAP_LOCK_CLOUD_KEY]);
      }
      const local = loadAccounts();
      let count = 0;
      Object.values(cloudData).forEach((acc) => {
        if (!acc || typeof acc !== 'object' || acc._isMapSettings || !acc.username) return;
        const cleanU = String(acc.username).trim().toLowerCase();
        if (!cleanU || cleanU === 'teacher' || isInvalidUsername(cleanU)) return;
        const normalizedAcc = {
          ...acc,
          username: cleanU,
          gameData: normalizeGameData(acc.gameData, acc.fullName)
        };
        if (normalizedAcc.role === 'teacher') {
          normalizedAcc.gameData.xp = 9999;
        }
        const prev = hasOwn(local, cleanU) ? local[cleanU] : null;
        if (shouldAcceptCloudAccount(prev, normalizedAcc)) {
          local[cleanU] = normalizedAcc;
          count += 1;
        }
      });
      saveAccounts(local);
      return { ok: true, count };
    } catch {
      return { ok: false, error: 'ไม่สามารถเชื่อมต่อ Firebase ได้ (ตรวจสอบอินเทอร์เน็ตหรือ URL)' };
    }
  }

  async function pushAllToCloud() {
    if (isDemoTeacherSession()) return { ok: false, error: DEMO_READONLY_ERR };
    const base = getCloudUrl();
    if (!base) return { ok: false, error: 'ยังไม่ได้ตั้งค่า Firebase URL' };
    const list = Object.values(loadAccounts());
    let synced = 0;
    for (const acc of list) {
      if (!acc || !acc.username || acc.username === 'teacher' || isInvalidUsername(acc.username)) continue;
      const r = await syncAccountToCloud(acc);
      if (r.ok) synced += 1;
      else if (r.status === 401 || r.status === 403) {
        return { ok: false, error: 'ติดสิทธิ์เขียนข้อมูล Firebase Rules (401/403)' };
      }
    }
    const lockCfg = getMapLockConfig();
    if (lockCfg.updatedAt) {
      await fetch(`${base}/serverops_accounts/${MAP_LOCK_CLOUD_KEY}.json`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(lockCfg)
      }).catch(() => {});
    }
    return { ok: true, synced };
  }

  async function testCloudConnection(inputUrl) {
    if (isDemoTeacherSession()) return { ok: false, error: DEMO_READONLY_ERR };
    const base = sanitizeCloudUrl(inputUrl || getCloudUrl());
    if (!base) return { ok: false, error: 'กรุณากรอก Firebase Realtime Database URL ก่อนทดสอบ' };
    try {
      const pingUrl = `${base}/serverops_healthcheck.json`;
      const putRes = await fetch(pingUrl, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'ok', checkedAt: new Date().toISOString() })
      });
      if (putRes.status === 401 || putRes.status === 403) {
        return { ok: false, error: 'เชื่อมต่อเซิร์ฟเวอร์ได้ แต่ติดสิทธิ์ Rules (401/403) กรุณาตั้งค่า Rules ตามตัวอย่างด้านล่าง' };
      }
      if (!putRes.ok) {
        return { ok: false, error: `URL ไม่ถูกต้องหรือไม่พบฐานข้อมูล (HTTP ${putRes.status})` };
      }
      const getRes = await fetch(pingUrl);
      if (!getRes.ok) {
        return { ok: false, error: `เขียนได้แต่อ่านไม่ได้ (HTTP ${getRes.status})` };
      }
      return { ok: true, url: base };
    } catch {
      return { ok: false, error: 'เชื่อมต่อไม่สำเร็จ กรุณาตรวจสอบรูปแบบ URL (ต้องลงท้ายด้วย firebaseio.com หรือ firebasedatabase.app)' };
    }
  }

  /* ==================== REGISTER & LOGIN ==================== */
  async function register({ username, fullName, classroom, password, role, teacherCode, avatar }) {
    const cleanUser = String(username || '').trim().toLowerCase();
    const cleanName = String(fullName || '').trim();
    const cleanClass = String(classroom || '').trim() || '-';

    if (!/^[a-z0-9._-]{3,24}$/.test(cleanUser) || isInvalidUsername(cleanUser)) {
      return { ok: false, error: 'รหัสนักศึกษา/ชื่อผู้ใช้ต้องเป็นตัวอักษรภาษาอังกฤษหรือตัวเลข 3–24 ตัว (ห้ามเว้นวรรค)' };
    }
    if (cleanUser === 'teacher') {
      return { ok: false, error: 'ชื่อผู้ใช้ "teacher" สงวนไว้สำหรับบัญชีทดลอง กรุณาใช้ชื่อผู้ใช้อื่น' };
    }
    if (!cleanName || cleanName.length < 2) {
      return { ok: false, error: 'กรุณากรอกชื่อ-นามสกุลอย่างน้อย 2 ตัวอักษร' };
    }
    if (!password || String(password).length < 4) {
      return { ok: false, error: 'รหัสผ่านต้องมีอย่างน้อย 4 ตัวอักษร' };
    }
    if (role === 'teacher' && String(teacherCode || '').trim().toUpperCase() !== TEACHER_SIGNUP_CODE) {
      return { ok: false, error: `รหัสยืนยันครูผู้สอนไม่ถูกต้อง (ค่าเริ่มต้นคือ ${TEACHER_SIGNUP_CODE})` };
    }

    const accounts = await ensureSeedAccounts();

    // Check duplicate on Cloud too if configured
    if (getCloudUrl()) {
      const cloudExisting = await fetchSingleCloudAccount(cleanUser);
      if (cloudExisting) {
        accounts[cleanUser] = cloudExisting;
        saveAccounts(accounts);
      }
    }

    if (hasOwn(accounts, cleanUser)) {
      return { ok: false, error: `บัญชี "${cleanUser}" ถูกใช้งานแล้ว กรุณาใช้รหัสอื่นหรือเข้าสู่ระบบ` };
    }

    const passwordHash = await hashPassword(String(password), cleanUser);
    const now = new Date().toISOString();
    const newAccount = {
      username: cleanUser,
      fullName: cleanName,
      classroom: cleanClass,
      role: role === 'teacher' ? 'teacher' : 'student',
      passwordHash,
      passwordRequired: true,
      createdAt: now,
      updatedAt: now,
      lastLogin: now,
      gameData: {
        ...createEmptyGameData(cleanName, avatar || (role === 'teacher' ? '🛡️' : '👨‍💻')),
        xp: role === 'teacher' ? 9999 : 0,
        freePlay: role === 'teacher'
      }
    };

    accounts[cleanUser] = newAccount;
    saveAccounts(accounts);
    setSession(cleanUser);
    await syncAccountToCloud(newAccount);
    return { ok: true, account: newAccount };
  }

  async function login(username, password) {
    const cleanUser = String(username || '').trim().toLowerCase();
    if (!cleanUser || isInvalidUsername(cleanUser)) {
      return { ok: false, error: 'กรุณากรอกรหัสนักศึกษาหรือชื่อผู้ใช้ที่ถูกต้อง' };
    }
    const accounts = await ensureSeedAccounts();

    // Sync latest account from Cloud so user can seamlessly continue on another device (skip ephemeral demo teacher)
    if (getCloudUrl() && cleanUser !== 'teacher') {
      const cloudAcc = await fetchSingleCloudAccount(cleanUser);
      if (cloudAcc) {
        const localAcc = hasOwn(accounts, cleanUser) ? accounts[cleanUser] : null;
        if (shouldAcceptCloudAccount(localAcc, cloudAcc)) {
          accounts[cleanUser] = cloudAcc;
          saveAccounts(accounts);
        }
      }
    }

    const latestAccounts = loadAccounts();
    const acc = hasOwn(latestAccounts, cleanUser) ? latestAccounts[cleanUser] : null;
    if (!acc) {
      return { ok: false, error: `ไม่พบบัญชีผู้ใช้ "${cleanUser}" กรุณาสมัครสมาชิกก่อน` };
    }

    const inputHash = await hashPassword(String(password || ''), cleanUser);
    if (acc.passwordHash !== inputHash) {
      return { ok: false, error: 'รหัสผ่านไม่ถูกต้อง กรุณาลองใหม่อีกครั้ง' };
    }

    // Demo teacher ('teacher'): ephemeral in-memory session only (not saved to DB, cleared on tab/window close)
    if (cleanUser === 'teacher') {
      demoTeacherMemoryAccount = createDemoTeacherAccount(acc);
      setSession('teacher');
      return { ok: true, account: demoTeacherMemoryAccount };
    }

    acc.lastLogin = new Date().toISOString();
    acc.gameData = normalizeGameData(acc.gameData, acc.fullName);
    if (acc.role === 'teacher') {
      acc.gameData.xp = 9999;
      syncAccountToCloud(acc).catch(() => {});
    }
    latestAccounts[cleanUser] = acc;
    saveAccounts(latestAccounts);
    setSession(cleanUser);
    return { ok: true, account: acc };
  }

  function setSession(username) {
    try {
      if (username === 'teacher') {
        sessionStorage.setItem(SESSION_KEY, 'teacher');
        localStorage.removeItem(SESSION_KEY);
      } else if (username) {
        localStorage.setItem(SESSION_KEY, username);
        sessionStorage.removeItem(SESSION_KEY);
      } else {
        localStorage.removeItem(SESSION_KEY);
        sessionStorage.removeItem(SESSION_KEY);
        demoTeacherMemoryAccount = null;
      }
    } catch {
      // ignore
    }
  }

  function getSessionUsername() {
    try {
      return sessionStorage.getItem(SESSION_KEY) || localStorage.getItem(SESSION_KEY) || null;
    } catch {
      return null;
    }
  }

  function getCurrentAccount() {
    const uname = getSessionUsername();
    if (!uname || isInvalidUsername(uname)) return null;
    const accounts = loadAccounts();
    if (uname === 'teacher') {
      if (!demoTeacherMemoryAccount && hasOwn(accounts, 'teacher')) {
        demoTeacherMemoryAccount = createDemoTeacherAccount(accounts['teacher']);
      }
      return demoTeacherMemoryAccount || (hasOwn(accounts, 'teacher') ? accounts['teacher'] : null);
    }
    if (!hasOwn(accounts, uname)) return null;
    return accounts[uname];
  }

  function logout() {
    setSession(null);
  }

  function updateCurrentGameData(gameData) {
    const uname = getSessionUsername();
    if (!uname || isInvalidUsername(uname) || !gameData || typeof gameData !== 'object') return;
    // Demo teacher ('teacher'): keep gameplay strictly in RAM (never persist to localStorage or Firebase DB)
    if (uname === 'teacher') {
      if (!demoTeacherMemoryAccount) {
        const accounts = loadAccounts();
        demoTeacherMemoryAccount = createDemoTeacherAccount(hasOwn(accounts, 'teacher') ? accounts['teacher'] : null);
      }
      demoTeacherMemoryAccount.gameData = { ...gameData, xp: 9999 };
      return;
    }
    const accounts = loadAccounts();
    if (!hasOwn(accounts, uname)) return;
    if (accounts[uname].role === 'teacher') {
      gameData.xp = 9999;
    }
    accounts[uname].gameData = gameData;
    accounts[uname].updatedAt = new Date().toISOString();
    saveAccounts(accounts);
    syncAccountToCloud(accounts[uname]).catch(() => {});
  }

  function getAllAccountsList() {
    const accounts = loadAccounts();
    return Object.values(accounts).filter((acc) => acc && typeof acc === 'object' && acc.username && !acc._isMapSettings);
  }

  async function deleteAccount(username) {
    if (isDemoTeacherSession()) return false;
    const clean = String(username || '').trim().toLowerCase();
    if (!clean || clean === 'teacher' || isInvalidUsername(clean)) return false;
    const accounts = loadAccounts();
    if (!hasOwn(accounts, clean) || clean === getSessionUsername()) return false;
    delete accounts[clean];
    saveAccounts(accounts);
    await deleteCloudAccount(clean);
    return true;
  }

  async function lookupStudent(studentId) {
    const cleanId = String(studentId || '').trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,24}$/.test(cleanId) || isInvalidUsername(cleanId)) {
      return { ok: false, error: 'รหัสนักศึกษาต้องเป็นตัวเลขหรือตัวอักษรภาษาอังกฤษ 3–24 ตัว (ห้ามเว้นวรรค)' };
    }

    const accounts = await ensureSeedAccounts();
    if (getCloudUrl() && cleanId !== 'teacher') {
      const cloudAcc = await fetchSingleCloudAccount(cleanId);
      if (cloudAcc) {
        const localAcc = hasOwn(accounts, cleanId) ? accounts[cleanId] : null;
        if (shouldAcceptCloudAccount(localAcc, cloudAcc)) {
          accounts[cleanId] = cloudAcc;
          saveAccounts(accounts);
        }
      }
    }

    const latest = loadAccounts();
    const acc = hasOwn(latest, cleanId) ? latest[cleanId] : null;
    if (!acc) return { ok: true, exists: false, studentId: cleanId };
    return {
      ok: true,
      exists: true,
      studentId: cleanId,
      account: acc,
      requiresPassword: Boolean(acc.passwordRequired || acc.role === 'teacher')
    };
  }

  async function studentQuickLogin({ studentId, fullName, classroom, password, avatar } = {}) {
    const check = await lookupStudent(studentId);
    if (!check.ok) return check;

    const cleanId = check.studentId;
    const accounts = loadAccounts();

    if (check.exists) {
      const acc = check.account;
      if (acc.passwordRequired || acc.role === 'teacher') {
        if (!password) {
          return { ok: false, needPassword: true, account: acc, error: 'บัญชีนี้ตั้งรหัสผ่านไว้ กรุณากรอกรหัสผ่าน' };
        }
        const hash = await hashPassword(String(password), cleanId);
        if (acc.passwordHash !== hash) {
          return { ok: false, needPassword: true, account: acc, error: 'รหัสผ่านไม่ถูกต้อง กรุณาลองใหม่' };
        }
      }
      // Demo teacher ('teacher'): keep strictly in RAM even when logging in via Quick Login
      if (cleanId === 'teacher') {
        demoTeacherMemoryAccount = createDemoTeacherAccount(acc);
        setSession('teacher');
        return { ok: true, account: demoTeacherMemoryAccount, isNew: false };
      }
      acc.lastLogin = new Date().toISOString();
      acc.gameData = normalizeGameData(acc.gameData, acc.fullName);
      if (acc.role === 'teacher') {
        acc.gameData.xp = 9999;
      }
      accounts[cleanId] = acc;
      saveAccounts(accounts);
      setSession(cleanId);
      return { ok: true, account: acc, isNew: false };
    }

    // First-time student: create account immediately
    const cleanName = String(fullName || '').trim();
    const cleanClass = String(classroom || '').trim() || '-';
    if (!cleanName || cleanName.length < 2) {
      return { ok: false, needRegister: true, error: 'ไม่พบรหัสนักศึกษานี้ในระบบ กรุณากรอกชื่อ-นามสกุลเพื่อลงทะเบียนครั้งแรก' };
    }
    if (password && String(password).length < 4) {
      return { ok: false, needRegister: true, error: 'หากต้องการตั้งรหัสผ่านเสริม ต้องมีอย่างน้อย 4 ตัวอักษร (หรือเว้นว่างไว้ได้)' };
    }

    const pwStr = password ? String(password) : '';
    const hasPw = Boolean(pwStr && pwStr.length >= 4);
    const passwordHash = await hashPassword(hasPw ? pwStr : ('sid:' + cleanId), cleanId);
    const now = new Date().toISOString();
    const newAcc = {
      username: cleanId,
      fullName: cleanName,
      classroom: cleanClass,
      role: 'student',
      passwordHash,
      passwordRequired: hasPw,
      createdAt: now,
      updatedAt: now,
      lastLogin: now,
      gameData: createEmptyGameData(cleanName, avatar || '👨‍💻')
    };

    accounts[cleanId] = newAcc;
    saveAccounts(accounts);
    setSession(cleanId);
    await syncAccountToCloud(newAcc);
    return { ok: true, account: newAcc, isNew: true };
  }

  async function bulkImportStudents(rawText) {
    if (isDemoTeacherSession()) return { ok: false, error: DEMO_READONLY_ERR };
    const lines = String(rawText || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (!lines.length) return { ok: false, error: 'กรุณาวางรายชื่อนักศึกษาอย่างน้อย 1 บรรทัด' };

    const accounts = await ensureSeedAccounts();
    let added = 0;
    let updated = 0;
    let skipped = 0;
    const now = new Date().toISOString();
    const stripCsvCell = (c) => String(c || '').trim().replace(/^"(.*)"$/, '$1').replace(/""/g, '"').trim();

    for (const line of lines) {
      // Support Tab (copy directly from Excel) or Comma
      const cols = line.includes('\t')
        ? line.split('\t').map(stripCsvCell)
        : line.split(',').map(stripCsvCell);

      const rawId = (cols[0] || '').toLowerCase().replace(/\s+/g, '');
      const fullName = cols[1] || '';
      const classroom = cols[2] || '-';

      // Skip header row like "รหัสนักศึกษา, ชื่อ-นามสกุล" and reserved IDs
      if (!/^[a-z0-9._-]{3,24}$/.test(rawId) || !fullName || rawId === 'teacher' || isInvalidUsername(rawId)) {
        skipped += 1;
        continue;
      }

      if (hasOwn(accounts, rawId)) {
        if (accounts[rawId].role !== 'teacher') {
          accounts[rawId].fullName = fullName;
          if (classroom && classroom !== '-') accounts[rawId].classroom = classroom;
          accounts[rawId].gameData = normalizeGameData(accounts[rawId].gameData, fullName);
          accounts[rawId].gameData.playerName = fullName;
          accounts[rawId].updatedAt = now;
          await syncAccountToCloud(accounts[rawId]);
          updated += 1;
        } else {
          skipped += 1;
        }
      } else {
        const pwHash = await hashPassword('sid:' + rawId, rawId);
        accounts[rawId] = {
          username: rawId,
          fullName,
          classroom,
          role: 'student',
          passwordHash: pwHash,
          passwordRequired: false,
          createdAt: now,
          updatedAt: now,
          lastLogin: now,
          gameData: createEmptyGameData(fullName, '👨‍💻')
        };
        await syncAccountToCloud(accounts[rawId]);
        added += 1;
      }
    }

    saveAccounts(accounts);
    if (added + updated === 0) {
      return { ok: false, error: 'ไม่พบบรรทัดที่รูปแบบถูกต้อง (รูปแบบ: รหัสนักศึกษา, ชื่อ-นามสกุล, ห้องเรียน)' };
    }
    return { ok: true, added, updated, skipped };
  }

  async function resetUserPassword(username, newPassword) {
    if (isDemoTeacherSession()) return false;
    const clean = String(username || '').trim().toLowerCase();
    if (!clean || clean === 'teacher' || isInvalidUsername(clean)) return false;
    const accounts = loadAccounts();
    if (!hasOwn(accounts, clean)) return false;
    const pw = newPassword == null ? '' : String(newPassword);
    accounts[clean].passwordHash = await hashPassword(pw, clean);
    accounts[clean].passwordRequired = Boolean(pw);
    accounts[clean].updatedAt = new Date().toISOString();
    saveAccounts(accounts);
    await syncAccountToCloud(accounts[clean]);
    return true;
  }

  /* ==================== OFFLINE SCORE CODE EXPORT / IMPORT ==================== */
  function utf8ToBase64(str) {
    if (typeof TextEncoder !== 'undefined' && typeof btoa === 'function') {
      const bytes = new TextEncoder().encode(str);
      let bin = '';
      for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
      return btoa(bin);
    }
    return btoa(unescape(encodeURIComponent(str)));
  }

  function base64ToUtf8(b64) {
    const bin = atob(b64);
    if (typeof TextDecoder !== 'undefined') {
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    }
    return decodeURIComponent(escape(bin));
  }

  function countPuzzlesSolved(g) {
    if (!g || typeof g !== 'object') return 0;
    const direct =
      toUniqueStringArray(g.solvedChmod).length +
      toUniqueStringArray(g.solvedRaid).length +
      toUniqueStringArray(g.solvedFirewall).length +
      toUniqueStringArray(g.solvedSubnet).length;
    return Math.max(direct, toSafeInt(g.importedPuzzles, 500));
  }

  function encodeScoreReport(account) {
    if (!account || typeof account !== 'object' || !account.username) return '';
    const g = normalizeGameData(account.gameData, account.fullName);
    const stars = Math.max(
      Object.values(g.stageStars || {}).reduce((a, b) => a + toSafeInt(b, 3), 0),
      toSafeInt(g.importedStars, 9999)
    );
    const payload = {
      v: 2,
      u: String(account.username).trim().toLowerCase(),
      n: String(account.fullName || account.username).trim(),
      c: String(account.classroom || '-').trim() || '-',
      r: account.role === 'teacher' ? 'teacher' : 'student',
      av: g.avatar || '👨‍💻',
      xp: toSafeInt(g.xp),
      coins: toSafeInt(g.coins),
      stars,
      labs: Math.max(g.completedLabs.length, toSafeInt(g.importedLabs, 200)),
      vms: Math.max(g.installedVms.length, toSafeInt(g.importedVms, 50)),
      puz: countPuzzlesSolved(g),
      codex: Math.max(g.readChapters.length, toSafeInt(g.importedCodex, 100)),
      streak: toSafeInt(g.bestCorrectStreak, 9999),
      def: toSafeInt(g.defenseHighScore),
      blitz: toSafeInt(g.blitzHighScore),
      exam: toSafeInt(g.examBestScore, 100),
      pass: Boolean(g.examPassed),
      badges: Math.max(g.unlockedBadges.length, toSafeInt(g.importedBadges, 200)),
      ts: new Date().toISOString()
    };
    const json = JSON.stringify(payload);
    return 'SOPS2:' + utf8ToBase64(json);
  }

  function importScoreReport(codeStr) {
    if (isDemoTeacherSession()) return { ok: false, error: DEMO_READONLY_ERR };
    try {
      const cleaned = String(codeStr || '').trim();
      if (!cleaned.startsWith('SOPS2:')) {
        return { ok: false, error: 'รูปแบบรหัสคะแนนไม่ถูกต้อง (ต้องขึ้นต้นด้วย SOPS2:)' };
      }
      const b64 = cleaned.slice(6).replace(/\s+/g, '');
      if (!b64) {
        return { ok: false, error: 'รหัสคะแนนว่างเปล่า กรุณาคัดลอกให้ครบทุกตัวอักษร' };
      }
      const json = base64ToUtf8(b64);
      const p = JSON.parse(json);
      if (!p || typeof p !== 'object' || Array.isArray(p)) {
        return { ok: false, error: 'โครงสร้างข้อมูลในรหัสคะแนนไม่ถูกต้อง' };
      }

      const cleanUser = String(p.u || '').trim().toLowerCase();
      const cleanName = String(p.n || '').trim();
      const cleanClass = String(p.c || '').trim() || '-';
      if (!cleanUser || !cleanName) {
        return { ok: false, error: 'ข้อมูลในรหัสคะแนนไม่ครบถ้วน' };
      }
      if (!/^[a-z0-9._-]{3,24}$/.test(cleanUser) || cleanUser === 'teacher' || isInvalidUsername(cleanUser)) {
        return { ok: false, error: 'รหัสนักศึกษาในรหัสคะแนนไม่ถูกต้องหรือถูกสงวนสิทธิ์ไว้' };
      }

      const accounts = loadAccounts();
      const existing = hasOwn(accounts, cleanUser) ? accounts[cleanUser] : null;
      if (existing && existing.role === 'teacher') {
        return { ok: false, error: 'ไม่สามารถนำเข้ารหัสคะแนนทับบัญชีครูผู้สอนได้' };
      }

      const baseGame = normalizeGameData(existing?.gameData, cleanName, typeof p.av === 'string' ? p.av : undefined);
      const existingStars = Object.values(baseGame.stageStars || {}).reduce((a, b) => a + toSafeInt(b, 3), 0);
      const validTs = safeTimestamp(p.ts) ? new Date(p.ts).toISOString() : new Date().toISOString();

      const mergedData = {
        ...baseGame,
        playerName: cleanName,
        avatar: typeof p.av === 'string' && p.av.trim() ? p.av.trim() : baseGame.avatar,
        xp: Math.max(baseGame.xp || 0, toSafeInt(p.xp)),
        coins: Math.max(baseGame.coins || 0, toSafeInt(p.coins)),
        defenseHighScore: Math.max(baseGame.defenseHighScore || 0, toSafeInt(p.def)),
        blitzHighScore: Math.max(baseGame.blitzHighScore || 0, toSafeInt(p.blitz)),
        examBestScore: Math.max(baseGame.examBestScore || 0, toSafeInt(p.exam, 100)),
        examPassed: Boolean(baseGame.examPassed || p.pass),
        bestCorrectStreak: Math.max(baseGame.bestCorrectStreak || 0, toSafeInt(p.streak, 9999)),
        importedStars: Math.max(existingStars, toSafeInt(baseGame.importedStars, 9999), toSafeInt(p.stars, 9999)),
        importedLabs: Math.max(baseGame.completedLabs.length, toSafeInt(baseGame.importedLabs, 200), toSafeInt(p.labs, 200)),
        importedVms: Math.max(baseGame.installedVms.length, toSafeInt(baseGame.importedVms, 50), toSafeInt(p.vms, 50)),
        importedPuzzles: Math.max(countPuzzlesSolved(baseGame), toSafeInt(p.puz, 500)),
        importedCodex: Math.max(baseGame.readChapters.length, toSafeInt(baseGame.importedCodex, 100), toSafeInt(p.codex, 100)),
        importedBadges: Math.max(baseGame.unlockedBadges.length, toSafeInt(baseGame.importedBadges, 200), toSafeInt(p.badges, 200))
      };

      accounts[cleanUser] = {
        username: cleanUser,
        fullName: cleanName,
        classroom: cleanClass,
        role: 'student',
        passwordHash: existing?.passwordHash || fallbackHash('imported:' + cleanUser),
        passwordRequired: Boolean(existing?.passwordRequired),
        createdAt: existing?.createdAt || validTs,
        updatedAt: validTs,
        lastLogin: existing?.lastLogin && safeTimestamp(existing.lastLogin) > safeTimestamp(validTs)
          ? existing.lastLogin
          : validTs,
        gameData: mergedData
      };

      saveAccounts(accounts);
      syncAccountToCloud(accounts[cleanUser]).catch(() => {});
      return { ok: true, studentName: cleanName, username: cleanUser };
    } catch {
      return { ok: false, error: 'ไม่สามารถถอดรหัสคะแนนได้ กรุณาตรวจสอบว่าคัดลอกมาครบทุกตัวอักษร' };
    }
  }

  /* ==================== CSV EXPORT (UTF-8 BOM FOR THAI EXCEL) ==================== */
  function getRankLabelForXp(xp) {
    const rankList = typeof RANKS !== 'undefined' && Array.isArray(RANKS) && RANKS.length ? RANKS : DEFAULT_RANKS;
    const safeXp = toSafeInt(xp);
    let idx = 0;
    for (let i = 0; i < rankList.length; i++) {
      if (safeXp >= (rankList[i].minXp || 0)) idx = i;
    }
    return `Lv.${idx + 1} ${rankList[idx].title}`;
  }

  function sanitizeCsvCell(v) {
    if (v === null || v === undefined) return '""';
    if (typeof v === 'number') {
      return `"${Number.isFinite(v) ? v : 0}"`;
    }
    let s = String(v).replace(/\r\n|\r|\n/g, ' ');
    // Guard against CSV/Excel formula injection (=, +, -, @, tab, CR) even after leading whitespace
    if (s !== '-' && /^[\t\r ]*[=+\-@]|^[\t\r]/.test(s)) {
      s = "'" + s;
    }
    return `"${s.replace(/"/g, '""')}"`;
  }

  function formatLastActive(acc) {
    const ts = Math.max(safeTimestamp(acc?.updatedAt), safeTimestamp(acc?.lastLogin));
    if (!ts) return '-';
    try {
      return new Date(ts).toLocaleString('th-TH');
    } catch {
      return new Date(ts).toISOString().slice(0, 19).replace('T', ' ');
    }
  }

  function buildScoresCsv() {
    const rows = getAllAccountsList()
      .filter((a) => a.role === 'student')
      .sort((a, b) => toSafeInt(b.gameData?.xp) - toSafeInt(a.gameData?.xp));

    const totalLabs = typeof CLI_LABS !== 'undefined' && Array.isArray(CLI_LABS) ? CLI_LABS.length : 30;
    const totalVms = typeof VBoxSim !== 'undefined' && Array.isArray(VBoxSim.OS_MISSIONS) ? VBoxSim.OS_MISSIONS.length : 5;
    const totalCodex = typeof CODEX_VOLUMES !== 'undefined' && Array.isArray(CODEX_VOLUMES) ? CODEX_VOLUMES.length : 20;
    const hasPuzzleDefs =
      typeof CHMOD_PUZZLES !== 'undefined' &&
      typeof RAID_CHALLENGES !== 'undefined' &&
      typeof FIREWALL_PUZZLES !== 'undefined' &&
      typeof SUBNET_PUZZLES !== 'undefined';
    const totalPuzzles = hasPuzzleDefs
      ? CHMOD_PUZZLES.length + RAID_CHALLENGES.length + FIREWALL_PUZZLES.length + SUBNET_PUZZLES.length
      : 0;

    const header = [
      'รหัสนักศึกษา',
      'ชื่อ-นามสกุล',
      'ห้องเรียน',
      'ระดับ/ตำแหน่ง',
      'XP รวม',
      'ดาวแคมเปญ (เต็ม 450)',
      `แล็บ CLI (เต็ม ${totalLabs})`,
      `VirtualBox (เต็ม ${totalVms})`,
      totalPuzzles > 0 ? `พัซเซิลที่ผ่าน (เต็ม ${totalPuzzles})` : 'พัซเซิลที่ผ่าน',
      `คลังตำรา Codex (เต็ม ${totalCodex})`,
      'สถิติตอบถูกต่อเนื่องสูงสุด',
      'Packet Defense สูงสุด',
      'Lightning Blitz สูงสุด',
      'คะแนนสอบสูงสุด (เต็ม 30)',
      'เกียรติบัตร',
      'เหรียญตรา',
      'เข้าใช้งานล่าสุด'
    ];

    const lines = [header.map(sanitizeCsvCell).join(',')];

    rows.forEach((acc) => {
      const g = normalizeGameData(acc.gameData, acc.fullName);
      const stars = Math.max(
        Object.values(g.stageStars || {}).reduce((s, x) => s + toSafeInt(x, 3), 0),
        toSafeInt(g.importedStars, 9999)
      );
      const labs = Math.max(g.completedLabs.length, toSafeInt(g.importedLabs, 200));
      const vbox = Math.max(g.installedVms.length, toSafeInt(g.importedVms, 50));
      const puzzles = countPuzzlesSolved(g);
      const codex = Math.max(g.readChapters.length, toSafeInt(g.importedCodex, 100));
      const badges = Math.max(g.unlockedBadges.length, toSafeInt(g.importedBadges, 200));
      lines.push([
        acc.username,
        acc.fullName || '-',
        acc.classroom || '-',
        getRankLabelForXp(g.xp),
        g.xp,
        stars,
        labs,
        vbox,
        puzzles,
        codex,
        g.bestCorrectStreak,
        g.defenseHighScore,
        g.blitzHighScore,
        g.examBestScore,
        g.examPassed ? 'ผ่าน' : 'ยังไม่ผ่าน',
        badges,
        formatLastActive(acc)
      ].map(sanitizeCsvCell).join(','));
    });

    return {
      count: rows.length,
      csv: '\uFEFF' + lines.join('\r\n')
    };
  }

  function exportScoresCsv() {
    const { count, csv } = buildScoresCsv();
    if (typeof document !== 'undefined' && typeof Blob !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const dateTag = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `serverops_scores_${dateTag}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => {
        try { URL.revokeObjectURL(url); } catch { /* ignore */ }
      }, 1000);
    }
    return count;
  }

  return {
    TEACHER_SIGNUP_CODE,
    ensureSeedAccounts,
    createEmptyGameData,
    normalizeGameData,
    lookupStudent,
    studentQuickLogin,
    bulkImportStudents,
    register,
    login,
    logout,
    getCurrentAccount,
    updateCurrentGameData,
    getAllAccountsList,
    deleteAccount,
    resetUserPassword,
    encodeScoreReport,
    importScoreReport,
    buildScoresCsv,
    exportScoresCsv,
    getCloudUrl,
    setCloudUrl,
    buildClassroomShareUrl,
    testCloudConnection,
    syncAccountToCloud,
    pullAllFromCloud,
    pushAllToCloud,
    shouldAcceptCloudAccount,
    getMapLockConfig,
    saveMapLockConfig,
    pullMapLockConfigFromCloud,
    resetStudentMapProgress,
    resetStudentsMapProgress,
    resetStudentXp,
    resetStudentsXp,
    grantStudentXp,
    grantStudentsXp,
    isDemoTeacherSession
  };
})();
