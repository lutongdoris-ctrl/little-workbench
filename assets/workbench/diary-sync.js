(function () {
  const DB_NAME = 'little-workbench-diary-cloud-v1';
  const STORE_NAME = 'outbox';
  const REVISIONS_KEY = 'little-workbench-diary-revisions-v1';
  let databasePromise;
  const localEchoRevisions = new Map();
  let remoteHandler = null;
  let statusHandler = null;
  let syncing = false;

  function storage() {
    return window.WorkbenchStorage;
  }

  function client() {
    return storage()?.getClient() || null;
  }

  function user() {
    return storage()?.getUser() || null;
  }

  function available() {
    return Boolean(client() && user());
  }

  function setStatus(state, date) {
    if (statusHandler) statusHandler({ state, date });
  }

  function openDatabase() {
    if (databasePromise) return databasePromise;
    databasePromise = new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME, { keyPath: ['userId', 'date'] });
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return databasePromise;
  }

  function requestResult(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function transaction(mode, operation) {
    const database = await openDatabase();
    const transaction = database.transaction(STORE_NAME, mode);
    let resultPromise;
    operation(transaction.objectStore(STORE_NAME), request => { resultPromise = requestResult(request); });
    await new Promise((resolve, reject) => {
      transaction.oncomplete = resolve;
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('日记离线队列事务已取消'));
    });
    return resultPromise;
  }

  async function getQueued(date) {
    if (!user()) return null;
    return transaction('readonly', (store, capture) => capture(store.get([user().id, date])));
  }

  async function putQueued(record) {
    await transaction('readwrite', store => store.put(record));
  }

  async function deleteQueued(date) {
    if (!user()) return;
    await transaction('readwrite', store => store.delete([user().id, date]));
  }

  async function allQueued() {
    if (!user()) return [];
    const records = await transaction('readonly', (store, capture) => capture(store.getAll(IDBKeyRange.only([user().id]))));
    return records.filter(record => record.userId === user().id);
  }

  function revisionId(date) {
    return `${user()?.id || 'local'}:${date}`;
  }

  function revisions() {
    try {
      return JSON.parse(localStorage.getItem(REVISIONS_KEY) || '{}');
    } catch (error) {
      return {};
    }
  }

  function getRevision(date) {
    return revisions()[revisionId(date)] || 0;
  }

  function setRevision(date, revision) {
    const values = revisions();
    values[revisionId(date)] = revision;
    localStorage.setItem(REVISIONS_KEY, JSON.stringify(values));
  }

  async function getProfile() {
    if (!available()) return null;
    const { data, error } = await client().from('diary_profiles').select('auth').maybeSingle();
    if (error) throw error;
    return data?.auth || null;
  }

  async function saveProfile(auth) {
    if (!available()) return false;
    const { error } = await client().from('diary_profiles').upsert({ user_id: user().id, auth, updated_at: new Date().toISOString() });
    if (error) throw error;
    return true;
  }

  async function listEntries() {
    if (!available()) return [];
    const { data, error } = await client().from('diary_entries').select('entry_date,encrypted,revision,deleted');
    if (error) throw error;
    return data;
  }

  async function getEntry(date) {
    if (!available()) return null;
    const { data, error } = await client().from('diary_entries').select('entry_date,encrypted,revision,deleted').eq('entry_date', date).maybeSingle();
    if (error) throw error;
    return data;
  }

  async function uploadMedia(item) {
    const path = `${user().id}/${item.id}`;
    const blob = new Blob([item.data], { type: 'application/octet-stream' });
    const { error: uploadError } = await client().storage.from('diary-media').upload(path, blob, {
      contentType: 'application/octet-stream',
      upsert: true,
    });
    if (uploadError) throw uploadError;
    const { error } = await client().from('diary_media').upsert({
      user_id: user().id,
      id: item.id,
      entry_date: item.entryDate,
      iv: item.iv,
      storage_path: path,
      updated_at: new Date().toISOString(),
    });
    if (error) throw error;
  }

  async function removeMedia(ids) {
    if (!ids.length || !available()) return;
    const paths = ids.map(id => `${user().id}/${id}`);
    const { error: storageError } = await client().storage.from('diary-media').remove(paths);
    if (storageError) throw storageError;
    const { error } = await client().from('diary_media').delete().in('id', ids);
    if (error) throw error;
  }

  async function downloadMedia(id) {
    if (!available()) return null;
    const { data: record, error } = await client().from('diary_media').select('id,entry_date,iv,storage_path').eq('id', id).maybeSingle();
    if (error) throw error;
    if (!record) return null;
    const { data: blob, error: downloadError } = await client().storage.from('diary-media').download(record.storage_path);
    if (downloadError) throw downloadError;
    return {
      id: record.id,
      entryDate: record.entry_date,
      iv: record.iv,
      data: await blob.arrayBuffer(),
    };
  }

  async function withLock(date, operation) {
    const name = `diary-sync-${user().id}-${date}`;
    if (navigator.locks) return navigator.locks.request(name, operation);
    return operation();
  }

  async function flushEntry(date) {
    if (!available() || navigator.onLine === false) {
      setStatus('offline', date);
      return false;
    }
    return withLock(date, async () => {
      const queued = await getQueued(date);
      if (!queued) return true;
      setStatus('saving', date);
      try {
        for (const item of queued.mediaToWrite) await uploadMedia(item);
        const { data, error } = await client().rpc('save_diary_entry', {
          p_entry_date: date,
          p_encrypted: queued.deleted ? null : queued.encrypted,
          p_expected_revision: queued.baseRevision,
          p_deleted: queued.deleted,
        });
        if (error) throw error;
        if (data?.conflict) {
          setStatus('conflict', date);
          return false;
        }
        if (!data?.ok) throw new Error('云端没有确认保存');
        const current = await getQueued(date);
        if (current?.token === queued.token) await deleteQueued(date);
        setRevision(date, data.revision);
        localEchoRevisions.set(date, data.revision);
        await removeMedia(queued.removedIds);
        setStatus('saved', date);
        const next = await getQueued(date);
        if (next) return flushEntry(date);
        return true;
      } catch (error) {
        setStatus('offline', date);
        return false;
      }
    });
  }

  async function queueEntry({ date, encrypted, mediaToWrite = [], removedIds = [], deleted = false }) {
    if (!available()) return false;
    const existing = await getQueued(date);
    const retainedIds = new Set(mediaToWrite.map(item => item.id));
    const mediaMap = new Map();
    if (existing && !existing.deleted && !deleted) {
      existing.mediaToWrite.forEach(item => mediaMap.set(item.id, item));
    }
    mediaToWrite.forEach(item => mediaMap.set(item.id, item));
    const removed = new Set([...(existing?.removedIds || []), ...removedIds]);
    retainedIds.forEach(id => removed.delete(id));
    const record = {
      userId: user().id,
      date,
      encrypted: deleted ? null : encrypted,
      mediaToWrite: deleted ? [] : [...mediaMap.values()],
      removedIds: deleted ? [...new Set([...(existing?.removedIds || []), ...removedIds])] : [...removed],
      deleted,
      baseRevision: existing ? existing.baseRevision : getRevision(date),
      queuedAt: new Date().toISOString(),
      token: crypto.randomUUID(),
    };
    await putQueued(record);
    setStatus('offline', date);
    return flushEntry(date);
  }

  async function flush() {
    if (!available() || syncing) return false;
    syncing = true;
    try {
      const records = await allQueued();
      let success = true;
      for (const record of records) {
        if (!await flushEntry(record.date)) success = false;
      }
      return success;
    } finally {
      syncing = false;
    }
  }

  async function resolveConflict(date, choice) {
    const cloud = await getEntry(date);
    if (choice === 'cloud') {
      await deleteQueued(date);
      setRevision(date, cloud?.revision || 0);
      if (remoteHandler) await remoteHandler(cloud, true);
      setStatus('saved', date);
      return cloud;
    }
    const queued = await getQueued(date);
    if (!queued) return null;
    queued.baseRevision = cloud?.revision || 0;
    await putQueued(queued);
    await flushEntry(date);
    return queued;
  }

  async function handleRemote(record) {
    if (!available() || !record?.entry_date) return;
    const date = record.entry_date;
    const revision = Number(record.revision);
    if (localEchoRevisions.get(date) === revision || revision < getRevision(date)) return;
    if (await getQueued(date)) {
      await flushEntry(date);
      return;
    }
    const cloud = await getEntry(date);
    if (!cloud || cloud.revision !== revision) return;
    if (remoteHandler) await remoteHandler(cloud, false);
  }

  async function resetCloud() {
    if (!available()) return;
    const { data: media, error: mediaError } = await client().from('diary_media').select('id');
    if (mediaError) throw mediaError;
    if (media.length) await removeMedia(media.map(item => item.id));
    const tables = ['diary_entries', 'diary_sync', 'diary_profiles'];
    for (const table of tables) {
      const { error } = await client().from(table).delete().eq('user_id', user().id);
      if (error) throw error;
    }
    await transaction('readwrite', store => store.clear());
  }

  async function initialize() {
    await storage().whenReady();
    storage().subscribeDiary(record => {
      handleRemote(record).catch(() => setStatus('offline', record?.entry_date));
    });
    if (available()) await flush();
  }

  const ready = initialize();
  window.addEventListener('online', flush);

  window.DiarySync = {
    ready,
    available,
    getProfile,
    saveProfile,
    listEntries,
    getEntry,
    getQueued,
    allQueued,
    queueEntry,
    flush,
    flushEntry,
    resolveConflict,
    resetCloud,
    downloadMedia,
    getRevision,
    setRevision,
    setRemoteHandler: handler => { remoteHandler = handler; },
    setStatusHandler: handler => { statusHandler = handler; },
  };
})();
