(function () {
  const API_URL = '/api/storage';
  const BACKUP_FORMAT = 'little-workbench-backup-v1';
  const DB_NAME = 'little-workbench-cloud-sync-v1';
  const REVISIONS_KEY = 'little-workbench-cloud-revisions-v1';
  const CONFLICTS_KEY = 'little-workbench-cloud-conflicts-v1';
  const ALLOWED_KEYS = [
    'xiaozhangben-v1',
    'daily-quadrant-todos-v1',
    'daily-quadrant-routines-v1',
    'vocabulary-cards-progress-v1',
    'review-notes-v1',
    'little-workbench-theme-v1',
  ];
  const saveChains = new Map();
  const localEchoRevisions = new Map();
  const subscribers = new Map();
  const diarySubscribers = new Set();
  const authSubscribers = new Set();
  const loadedKeys = new Set();
  let client = null;
  let user = null;
  let channel = null;
  let databasePromise;
  let cloudEnabled = false;
  let legacyPersistent = false;
  let realtimeConnected = false;
  let connectedOnce = false;
  let pending = 0;
  let syncing = false;
  let migrationKeys = [];
  let statusElement;
  let statusText;
  let statusActions;
  let authDialog;
  let currentState = 'loading';

  function readJson(storageKey, fallback) {
    try {
      const value = JSON.parse(localStorage.getItem(storageKey) || 'null');
      return value === null ? fallback : value;
    } catch (error) {
      return fallback;
    }
  }

  function writeJson(storageKey, value) {
    try {
      localStorage.setItem(storageKey, JSON.stringify(value));
      return true;
    } catch (error) {
      return false;
    }
  }

  function readLocal(key) {
    const raw = localStorage.getItem(key);
    if (raw === null) return { exists: false };
    try {
      return { exists: true, value: JSON.parse(raw) };
    } catch (error) {
      return { exists: false };
    }
  }

  function mirrorLocal(key, value) {
    return writeJson(key, value);
  }

  function revisionId(key, userId = user?.id) {
    return `${userId || 'local'}:${key}`;
  }

  function getRevision(key) {
    return readJson(REVISIONS_KEY, {})[revisionId(key)] || 0;
  }

  function setRevision(key, revision) {
    const revisions = readJson(REVISIONS_KEY, {});
    revisions[revisionId(key)] = revision;
    writeJson(REVISIONS_KEY, revisions);
  }

  function getConflict(key) {
    return readJson(CONFLICTS_KEY, {})[revisionId(key)] || null;
  }

  function setConflict(key, conflict) {
    const conflicts = readJson(CONFLICTS_KEY, {});
    if (conflict) conflicts[revisionId(key)] = conflict;
    else delete conflicts[revisionId(key)];
    writeJson(CONFLICTS_KEY, conflicts);
  }

  function openDatabase() {
    if (databasePromise) return databasePromise;
    databasePromise = new Promise((resolve, reject) => {
      if (!window.indexedDB) {
        reject(new Error('当前浏览器不支持离线队列'));
        return;
      }
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore('outbox', { keyPath: ['userId', 'key'] });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return databasePromise;
  }

  async function withOutbox(mode, operation) {
    const database = await openDatabase();
    const transaction = database.transaction('outbox', mode);
    const result = operation(transaction.objectStore('outbox'));
    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('离线队列事务已取消'));
    });
    return result;
  }

  function requestResult(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function getQueued(key) {
    if (!user) return null;
    let resultPromise;
    await withOutbox('readonly', store => { resultPromise = requestResult(store.get([user.id, key])); });
    return resultPromise;
  }

  async function putQueued(record) {
    await withOutbox('readwrite', store => store.put(record));
  }

  async function deleteQueued(key) {
    if (!user) return;
    await withOutbox('readwrite', store => store.delete([user.id, key]));
  }

  async function allQueued() {
    if (!user) return [];
    let resultPromise;
    await withOutbox('readonly', store => { resultPromise = requestResult(store.getAll(IDBKeyRange.only([user.id]))); });
    const records = await resultPromise;
    return records.filter(record => record.userId === user.id);
  }

  function makeButton(label, handler) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', handler);
    return button;
  }

  function ensureStatusElement() {
    if (statusElement || !document.body) return statusElement;
    const style = document.createElement('style');
    style.textContent = `
      .workbench-storage-status{position:fixed;right:14px;bottom:14px;z-index:400;max-width:min(680px,calc(100vw - 28px));padding:9px 13px;border-radius:10px;background:#256f4b;color:#fff;font:12px/1.6 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;box-shadow:0 4px 18px rgba(20,30,40,.16);pointer-events:auto;transition:opacity .2s}
      .workbench-storage-status[data-state="saved"]{opacity:.9}
      .workbench-storage-status[data-state="saving"],.workbench-storage-status[data-state="loading"]{background:#596273}
      .workbench-storage-status[data-state="offline"],.workbench-storage-status[data-state="login"],.workbench-storage-status[data-state="local"]{background:#6d6254}
      .workbench-storage-status[data-state="error"],.workbench-storage-status[data-state="conflict"]{background:#a93232}
      .workbench-storage-actions{display:inline-flex;flex-wrap:wrap;gap:6px;margin-left:10px;vertical-align:middle}
      .workbench-storage-actions button{padding:1px 6px;border:1px solid rgba(255,255,255,.55);border-radius:5px;background:transparent;color:inherit;font:inherit;cursor:pointer}
      .workbench-auth-dialog{border:0;border-radius:16px;padding:24px;width:min(390px,calc(100vw - 36px));color:#303a35;font:14px/1.5 -apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif}
      .workbench-auth-dialog::backdrop{background:rgba(30,40,35,.45)}
      .workbench-auth-dialog h2{margin:0 0 8px;font-size:21px}
      .workbench-auth-dialog p{margin:0 0 16px;color:#69736d}
      .workbench-auth-dialog label{display:block;margin:12px 0 5px;font-weight:600}
      .workbench-auth-dialog input{box-sizing:border-box;width:100%;padding:10px 11px;border:1px solid #cdd4cf;border-radius:8px;font:inherit}
      .workbench-auth-actions{display:flex;flex-wrap:wrap;gap:8px;margin-top:18px}
      .workbench-auth-actions button{flex:1;padding:9px;border:0;border-radius:8px;background:#435637;color:#fff;font:inherit;cursor:pointer}
      .workbench-auth-actions button.secondary{flex:0 0 auto;background:#e8ece8;color:#435637}
      .workbench-auth-error{min-height:21px;margin-top:12px!important;color:#a93232!important}
      @media(max-width:899px){.workbench-storage-status{bottom:78px}}
    `;
    document.head.appendChild(style);
    statusElement = document.createElement('div');
    statusElement.className = 'workbench-storage-status';
    statusElement.setAttribute('role', 'status');
    statusElement.setAttribute('aria-live', 'polite');
    statusText = document.createElement('span');
    statusActions = document.createElement('span');
    statusActions.className = 'workbench-storage-actions';
    statusElement.append(statusText, statusActions);
    document.body.appendChild(statusElement);
    return statusElement;
  }

  function refreshStatusActions() {
    if (!statusActions) return;
    statusActions.replaceChildren();
    if (currentState === 'loading' || currentState === 'saving') return;
    if (cloudEnabled && !user) statusActions.append(makeButton('登录同步', showAuthDialog));
    if (user && currentState === 'conflict') {
      statusActions.append(makeButton('保留本机', () => resolveConflicts('local')));
      statusActions.append(makeButton('使用云端', () => resolveConflicts('cloud')));
    }
    if (user && migrationKeys.length) statusActions.append(makeButton('迁移本机数据', migrateLocalData));
    if (user && currentState === 'offline') statusActions.append(makeButton('重试同步', flushAll));
    statusActions.append(makeButton('导出备份', exportBackup));
    statusActions.append(makeButton('导入备份', importBackup));
    if (user) statusActions.append(makeButton('退出', signOut));
  }

  function setStatus(state) {
    currentState = state;
    const element = ensureStatusElement();
    if (!element) return;
    element.dataset.state = state;
    const messages = {
      loading: '正在读取工作台数据…',
      saving: '正在同步到云端…',
      saved: cloudEnabled ? `已同步到云端${realtimeConnected ? ' · 实时已连接' : ' · 正在连接实时更新'}` : '已保存到本机 data/workbench.json',
      offline: cloudEnabled ? '修改已保存在本机，联网后自动同步' : '当前仅暂存浏览器，可导出备份',
      login: '当前使用本机数据，登录后可云端同步',
      migration: '云端还没有这部分数据，可迁移当前浏览器中的本机数据',
      local: '云端尚未配置，当前使用本机存储',
      conflict: '本机与云端都有修改，请选择要保留的版本',
      error: cloudEnabled ? '云端操作失败，本机修改仍会保留' : '保存失败，请检查启动窗口或导出备份',
    };
    statusText.textContent = messages[state] || '';
    refreshStatusActions();
  }

  function ensureAuthDialog() {
    if (authDialog) return authDialog;
    authDialog = document.createElement('dialog');
    authDialog.className = 'workbench-auth-dialog';
    authDialog.innerHTML = `
      <h2>登录小小工作台</h2>
      <p>同一账号登录后，手机和电脑会实时同步。</p>
      <form>
        <label for="workbenchAuthEmail">邮箱</label>
        <input id="workbenchAuthEmail" name="email" type="email" autocomplete="email" required>
        <label for="workbenchAuthPassword">密码</label>
        <input id="workbenchAuthPassword" name="password" type="password" autocomplete="current-password" minlength="6" required>
        <div class="workbench-auth-actions">
          <button class="sign-in" type="submit">登录</button>
          <button class="sign-up secondary" type="button">注册</button>
          <button class="cancel secondary" type="button">取消</button>
        </div>
        <p class="workbench-auth-error" role="alert"></p>
      </form>
    `;
    document.body.appendChild(authDialog);
    const form = authDialog.querySelector('form');
    const error = authDialog.querySelector('.workbench-auth-error');
    const email = authDialog.querySelector('[name="email"]');
    const password = authDialog.querySelector('[name="password"]');
    const setBusy = busy => form.querySelectorAll('button,input').forEach(element => { element.disabled = busy; });
    form.addEventListener('submit', async event => {
      event.preventDefault();
      error.textContent = '';
      setBusy(true);
      try {
        const { error: authError } = await client.auth.signInWithPassword({ email: email.value.trim(), password: password.value });
        if (authError) throw authError;
        password.value = '';
        authDialog.close();
      } catch (authError) {
        error.textContent = authError.message || '登录失败，请检查邮箱和密码';
      } finally {
        setBusy(false);
      }
    });
    authDialog.querySelector('.sign-up').addEventListener('click', async () => {
      if (!form.reportValidity()) return;
      error.textContent = '';
      setBusy(true);
      try {
        const { data, error: authError } = await client.auth.signUp({
          email: email.value.trim(),
          password: password.value,
          options: { emailRedirectTo: new URL('workbench.html', window.location.href).href },
        });
        if (authError) throw authError;
        error.textContent = data.session ? '注册成功，正在进入工作台。' : '注册成功，请先到邮箱确认，再回来登录。';
        if (data.session) authDialog.close();
      } catch (authError) {
        error.textContent = authError.message || '注册失败，请稍后重试';
      } finally {
        setBusy(false);
      }
    });
    authDialog.querySelector('.cancel').addEventListener('click', () => authDialog.close());
    return authDialog;
  }

  function showAuthDialog() {
    if (!client) return;
    ensureAuthDialog().showModal();
  }

  async function signOut() {
    const queued = await allQueued().catch(() => []);
    if (queued.length) {
      window.alert('还有修改等待同步，请联网同步完成后再退出，避免丢失本机修改。');
      return;
    }
    if (!window.confirm('退出后会清除此浏览器中的工作台缓存，云端数据仍会保留。是否继续？')) return;
    await client.auth.signOut();
    ALLOWED_KEYS.forEach(key => localStorage.removeItem(key));
    location.reload();
  }

  async function request(url, options = {}) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 6000);
    try {
      return await fetch(url, { ...options, signal: controller.signal, cache: 'no-store' });
    } finally {
      clearTimeout(timeout);
    }
  }

  async function legacyLoad(keys) {
    setStatus('loading');
    try {
      const response = await request(API_URL);
      if (!response.ok) throw new Error('读取失败');
      const payload = await response.json();
      if (!payload.data || typeof payload.data !== 'object' || Array.isArray(payload.data)) throw new Error('数据格式无效');
      legacyPersistent = true;
      connectedOnce = true;
      const migrations = [];
      keys.forEach(key => {
        if (Object.prototype.hasOwnProperty.call(payload.data, key)) mirrorLocal(key, payload.data[key]);
        else if (readLocal(key).exists) migrations.push(legacySave(key, readLocal(key).value));
      });
      await Promise.all(migrations);
      setStatus('saved');
      return true;
    } catch (error) {
      legacyPersistent = false;
      setStatus('offline');
      return false;
    }
  }

  function legacySave(key, value) {
    mirrorLocal(key, value);
    if (!legacyPersistent && !connectedOnce) {
      setStatus('offline');
      return Promise.resolve(false);
    }
    const previous = saveChains.get(key) || Promise.resolve();
    const operation = previous.catch(() => false).then(async () => {
      pending += 1;
      setStatus('saving');
      try {
        const response = await request(API_URL, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ key, value }),
        });
        if (!response.ok) throw new Error('写入失败');
        return true;
      } catch (error) {
        legacyPersistent = false;
        setStatus('offline');
        return false;
      } finally {
        pending -= 1;
        if (pending === 0 && legacyPersistent) setStatus('saved');
      }
    });
    saveChains.set(key, operation);
    return operation;
  }

  function notify(key, value, revision, source) {
    (subscribers.get(key) || []).forEach(callback => {
      try {
        callback({ key, value, revision, source });
      } catch (error) {
        console.error(error);
      }
    });
  }

  async function fetchRecord(key) {
    const { data, error } = await client.from('workbench_records').select('value,revision').eq('key', key).maybeSingle();
    if (error) throw error;
    return data;
  }

  async function handleRemote(key, revision) {
    if (!user || !ALLOWED_KEYS.includes(key)) return;
    if (localEchoRevisions.get(key) === revision || revision < getRevision(key)) return;
    try {
      if (await getQueued(key)) {
        await flushKey(key);
        return;
      }
      const record = await fetchRecord(key);
      if (!record || record.revision !== revision) return;
      mirrorLocal(key, record.value);
      setRevision(key, record.revision);
      notify(key, record.value, record.revision, 'remote');
    } catch (error) {
      setStatus('offline');
    }
  }

  async function handleDiaryRemote(record) {
    diarySubscribers.forEach(callback => {
      try {
        callback(record);
      } catch (error) {
        console.error(error);
      }
    });
  }

  async function activateUser() {
    if (!user || !client) return;
    if (channel) await client.removeChannel(channel);
    channel = client.channel(`workbench-sync-${user.id}`);
    channel.on('postgres_changes', { event: '*', schema: 'public', table: 'workbench_sync', filter: `user_id=eq.${user.id}` }, payload => {
      if (payload.new?.key) handleRemote(payload.new.key, Number(payload.new.revision));
    });
    channel.on('postgres_changes', { event: '*', schema: 'public', table: 'diary_sync', filter: `user_id=eq.${user.id}` }, payload => {
      if (payload.new?.entry_date) handleDiaryRemote(payload.new);
    });
    channel.subscribe(status => {
      if (status === 'SUBSCRIBED') {
        realtimeConnected = true;
        setStatus('saved');
        flushAll();
        refreshLoaded();
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        realtimeConnected = false;
        setStatus('error');
        if (statusText) statusText.textContent = `实时连接失败（${status}），修改会保留并在重试后同步`;
      }
    });
    authSubscribers.forEach(callback => {
      try { callback(user); } catch (error) { console.error(error); }
    });
  }

  async function refreshLoaded() {
    if (!user || !client || !loadedKeys.size) return false;
    try {
      const keys = [...loadedKeys];
      const { data, error } = await client.from('workbench_records').select('key,value,revision').in('key', keys);
      if (error) throw error;
      const records = new Map(data.map(record => [record.key, record]));
      migrationKeys = [];
      for (const key of keys) {
        const queued = await getQueued(key);
        if (queued) continue;
        const record = records.get(key);
        if (record) {
          mirrorLocal(key, record.value);
          setRevision(key, record.revision);
          notify(key, record.value, record.revision, 'remote');
        } else if (readLocal(key).exists) {
          migrationKeys.push(key);
        }
      }
      setStatus(migrationKeys.length ? 'migration' : 'saved');
      return true;
    } catch (error) {
      setStatus('offline');
      return false;
    }
  }

  async function load(keys) {
    keys.forEach(key => loadedKeys.add(key));
    await ready;
    if (!cloudEnabled) return legacyLoad(keys);
    if (!user) {
      setStatus('login');
      return false;
    }
    return refreshLoaded();
  }

  async function withLock(name, operation) {
    if (navigator.locks) return navigator.locks.request(name, operation);
    return operation();
  }

  async function flushKey(key) {
    if (!user || !client || navigator.onLine === false) {
      setStatus('offline');
      return false;
    }
    return withLock(`workbench-sync-${user.id}-${key}`, async () => {
      const queued = await getQueued(key);
      if (!queued) return true;
      setStatus('saving');
      let result;
      try {
        result = await client.rpc('save_workbench_record', {
          p_key: key,
          p_value: queued.value,
          p_expected_revision: queued.baseRevision,
        });
        if (result.error) throw result.error;
      } catch (error) {
        setStatus('offline');
        return false;
      }
      const payload = result.data;
      if (payload?.ok) {
        const current = await getQueued(key);
        if (current?.token === queued.token) await deleteQueued(key);
        setRevision(key, payload.revision);
        localEchoRevisions.set(key, payload.revision);
        setConflict(key, null);
        notify(key, queued.value, payload.revision, 'local');
        const next = await getQueued(key);
        if (next) return flushKey(key);
        setStatus('saved');
        return true;
      }
      if (payload?.conflict) {
        setConflict(key, { cloudValue: payload.value, cloudRevision: payload.revision });
        setStatus('conflict');
        return false;
      }
      setStatus('error');
      return false;
    });
  }

  function save(key, value) {
    if (!ALLOWED_KEYS.includes(key)) return Promise.resolve(false);
    mirrorLocal(key, value);
    loadedKeys.add(key);
    if (!cloudEnabled) return legacySave(key, value);
    if (!user) {
      setStatus('login');
      return Promise.resolve(false);
    }
    const previous = saveChains.get(key) || Promise.resolve();
    const operation = previous.catch(() => false).then(async () => {
      const existing = await getQueued(key);
      await putQueued({
        userId: user.id,
        key,
        value,
        baseRevision: existing ? existing.baseRevision : getRevision(key),
        queuedAt: new Date().toISOString(),
        token: crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`,
      });
      setConflict(key, null);
      return flushKey(key);
    }).catch(() => {
      setStatus('error');
      return false;
    });
    saveChains.set(key, operation);
    return operation;
  }

  async function flushAll() {
    if (!user || syncing) return false;
    syncing = true;
    try {
      const records = await allQueued();
      let success = true;
      for (const record of records) {
        if (!await flushKey(record.key)) success = false;
      }
      if (!records.length && success) setStatus('saved');
      return success;
    } catch (error) {
      setStatus('error');
      return false;
    } finally {
      syncing = false;
    }
  }

  async function resolveConflicts(choice) {
    const conflicts = Object.entries(readJson(CONFLICTS_KEY, {})).filter(([id]) => id.startsWith(`${user?.id}:`));
    let remaining = false;
    for (const [id, conflict] of conflicts) {
      const key = id.slice(user.id.length + 1);
      const record = await fetchRecord(key);
      const cloudRevision = record?.revision || 0;
      if (choice === 'cloud') {
        await deleteQueued(key);
        if (record) mirrorLocal(key, record.value);
        setRevision(key, cloudRevision);
        setConflict(key, null);
        if (record) notify(key, record.value, cloudRevision, 'remote');
      } else {
        const queued = await getQueued(key);
        if (!queued) {
          setConflict(key, null);
          continue;
        }
        queued.baseRevision = cloudRevision;
        await putQueued(queued);
        setConflict(key, null);
        if (!await flushKey(key)) remaining = true;
      }
    }
    if (!remaining) setStatus('saved');
  }

  async function migrateLocalData() {
    if (!user || !migrationKeys.length) return;
    if (!window.confirm(`将把本机的 ${migrationKeys.length} 个数据分区上传到当前云端空分区，是否继续？`)) return;
    const keys = [...migrationKeys];
    migrationKeys = [];
    for (const key of keys) {
      const local = readLocal(key);
      if (!local.exists || await fetchRecord(key)) continue;
      setRevision(key, 0);
      await save(key, local.value);
    }
    await refreshLoaded();
  }

  function downloadBackup(data) {
    const payload = { format: BACKUP_FORMAT, exportedAt: new Date().toISOString(), data };
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = `workbench-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function exportBackup() {
    let data = {};
    if (user && navigator.onLine !== false) {
      await flushAll();
      try {
        const { data: records, error } = await client.from('workbench_records').select('key,value');
        if (error) throw error;
        records.forEach(record => { data[record.key] = record.value; });
      } catch (error) {
        setStatus('offline');
      }
    }
    for (const key of ALLOWED_KEYS) {
      const queued = await getQueued(key).catch(() => null);
      const local = readLocal(key);
      if (queued) data[key] = queued.value;
      else if (!Object.prototype.hasOwnProperty.call(data, key) && local.exists) data[key] = local.value;
    }
    downloadBackup(data);
  }

  function importBackup() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'application/json,.json';
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        const backup = JSON.parse(await file.text());
        if (!backup || backup.format !== BACKUP_FORMAT || !backup.data || typeof backup.data !== 'object') throw new Error('备份格式无效');
        const entries = ALLOWED_KEYS.filter(key => Object.prototype.hasOwnProperty.call(backup.data, key));
        if (!entries.length) throw new Error('备份中没有可导入的数据');
        if (!window.confirm(`导入将覆盖备份中包含的 ${entries.length} 个数据分区，是否继续？`)) return;
        if (user) {
          for (const key of entries) {
            await deleteQueued(key);
            const record = await fetchRecord(key);
            setRevision(key, record?.revision || 0);
          }
        }
        const results = [];
        for (const key of entries) results.push(await save(key, backup.data[key]));
        if (results.every(Boolean)) location.reload();
        else setStatus(user ? 'offline' : 'login');
      } catch (error) {
        window.alert(`导入失败：${error.message}`);
      }
    });
    input.click();
  }

  function subscribe(key, callback) {
    const callbacks = subscribers.get(key) || [];
    callbacks.push(callback);
    subscribers.set(key, callbacks);
    return () => subscribers.set(key, (subscribers.get(key) || []).filter(item => item !== callback));
  }

  function subscribeDiary(callback) {
    diarySubscribers.add(callback);
    return () => diarySubscribers.delete(callback);
  }

  function onAuthStateChange(callback) {
    authSubscribers.add(callback);
    return () => authSubscribers.delete(callback);
  }

  async function initialize() {
    const config = window.WORKBENCH_CLOUD_CONFIG || {};
    cloudEnabled = Boolean(config.supabaseUrl && config.publishableKey && window.supabase);
    if (!cloudEnabled) {
      setStatus('local');
      return;
    }
    try {
      client = window.supabase.createClient(config.supabaseUrl, config.publishableKey, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
      });
      const { data, error } = await client.auth.getSession();
      if (error) throw error;
      user = data.session?.user || null;
      client.auth.onAuthStateChange((event, session) => {
        const nextUser = session?.user || null;
        const changed = nextUser?.id !== user?.id;
        user = nextUser;
        if (changed) setTimeout(() => {
          if (user) {
            activateUser();
            refreshLoaded();
            flushAll();
          } else if (channel) {
            client.removeChannel(channel);
            channel = null;
          }
          setStatus(user ? 'saved' : 'login');
        }, 0);
      });
      if (user) {
        await activateUser();
        setStatus('saved');
      } else {
        setStatus('login');
      }
    } catch (error) {
      user = null;
      setStatus('error');
      console.error(error);
    }
  }

  const ready = new Promise(resolve => {
    const start = () => initialize().then(resolve);
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
    else start();
  });

  window.addEventListener('online', () => {
    if (user) {
      refreshLoaded();
      flushAll();
    }
  });
  window.addEventListener('offline', () => {
    if (cloudEnabled) setStatus('offline');
  });
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || ['localhost', '127.0.0.1'].includes(location.hostname))) {
    window.addEventListener('load', () => navigator.serviceWorker.register('./sw.js').catch(() => {}));
  }

  window.WorkbenchStorage = {
    load,
    save,
    subscribe,
    subscribeDiary,
    onAuthStateChange,
    flush: flushAll,
    whenReady: () => ready,
    getClient: () => client,
    getUser: () => user,
    isCloudEnabled: () => cloudEnabled,
    exportBackup,
  };
})();
