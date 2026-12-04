const database = new Promise((resolve, reject) => {
  const request = indexedDB.open("reddit-cleaner", 1);
  request.onupgradeneeded = () => {
    const db = request.result;
    db.createObjectStore("items", { keyPath: ["account", "kind", "id"] }).createIndex("account", "account");
    db.createObjectStore("sync", { keyPath: ["account", "kind"] });
    db.createObjectStore("settings");
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
  request.onblocked = () => reject(new Error("Close other Reddit Cleaner tabs so your library can open."));
});

export const defaultDelay = 4;
const defaultSyncDelay = 2;

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function transaction(stores, mode, work) {
  const db = await database;
  const tx = db.transaction(stores, mode, mode === "readwrite" ? { durability: "strict" } : {});
  const finished = new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error ?? new Error("The library update stopped."));
  });
  const objects = Object.fromEntries(stores.map((name) => [name, tx.objectStore(name)]));
  const [result] = await Promise.all([work(objects), finished]);
  return result;
}

export function getSettings() {
  return transaction(["settings"], "readonly", async ({ settings }) => ({
    delay: defaultDelay,
    syncDelay: defaultSyncDelay,
    blockedUntil: 0,
    ...(await requestResult(settings.get("preferences"))),
  }));
}

export function saveSettings(change) {
  return transaction(["settings"], "readwrite", async ({ settings }) => {
    const previous = await requestResult(settings.get("preferences")) ?? {};
    settings.put({ ...previous, ...change }, "preferences");
  });
}

export function saveCooldown(until) {
  return transaction(["settings"], "readwrite", async ({ settings }) => {
    const previous = await requestResult(settings.get("preferences")) ?? {};
    settings.put({ ...previous, blockedUntil: Math.max(previous.blockedUntil ?? 0, until) }, "preferences");
  });
}

export function listItems(account) {
  return transaction(["items"], "readonly", ({ items }) => requestResult(items.index("account").getAll(account)));
}

export function getCheckpoint(account, kind) {
  return transaction(["sync"], "readonly", ({ sync }) => requestResult(sync.get([account, kind])));
}

export function savePage(checkpoint, rows) {
  return transaction(["items", "sync"], "readwrite", async ({ items, sync }) => {
    for (const row of rows) {
      const current = await requestResult(items.get([row.account, row.kind, row.id]));
      // A scan only restores a removed entry when Reddit offers its action again.
      if (current?.status === "removed" && !row.actionable) continue;
      const status = current?.status === "pending" && !row.actionable ? "pending" : "found";
      items.put({ ...current, ...row, status, firstSeenAt: current?.firstSeenAt ?? row.firstSeenAt });
    }
    sync.put(checkpoint);
  });
}

export function updateItem(item, update) {
  return transaction(["items"], "readwrite", async ({ items }) => {
    const current = await requestResult(items.get([item.account, item.kind, item.id]));
    if (!current) throw new Error("An item is missing from this browser's library.");
    const next = update(current);
    items.put(next);
    return next;
  });
}

export function confirmRemoval(item) {
  return updateItem(item, (current) => ({
    account: current.account,
    kind: current.kind,
    id: current.id,
    subreddit: current.subreddit,
    firstSeenAt: current.firstSeenAt,
    status: "removed",
    removedAt: Date.now(),
    protected: false,
  }));
}

export function clearLibrary(account) {
  return transaction(["items", "sync"], "readwrite", async ({ items, sync }) => {
    for (const key of await requestResult(items.index("account").getAllKeys(account))) items.delete(key);
    for (const kind of ["posts", "comments", "upvotes"]) sync.delete([account, kind]);
  });
}
