// 曲（メロディ、歌詞、音源）をブラウザ内の IndexedDB に保存する
(function (global) {
  'use strict';
  const DB = 'pitch-practice', STORE = 'songs';
  let dbp = null;

  function open() {
    if (dbp) return dbp;
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbp;
  }
  async function tx(mode, fn) {
    const db = await open();
    return new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode), st = t.objectStore(STORE);
      const req = fn(st);
      t.oncomplete = () => resolve(req && req.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error('保存に失敗しました（容量不足の可能性があります）'));
    });
  }

  const api = {
    /** 保存済みの曲の一覧（音源は含めない） */
    async list() {
      const all = await tx('readonly', (st) => st.getAll());
      return (all || []).map((r) => ({ id: r.id, name: r.name, created: r.created, notes: r.notes.length, hasVocal: !!r.vocal, hasBacking: !!r.backing }))
        .sort((a, b) => b.created - a.created);
    },
    get: (id) => tx('readonly', (st) => st.get(id)),
    put: (rec) => tx('readwrite', (st) => st.put(rec)),
    remove: (id) => tx('readwrite', (st) => st.delete(id)),
    /** ブラウザに、空き容量が足りなくても勝手に消さないよう頼む（認められない環境もある） */
    persist: () => (navigator.storage && navigator.storage.persist ? navigator.storage.persist() : Promise.resolve(false)),
  };
  global.SongStore = api;
})(this);
