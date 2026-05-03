const DB_NAME = "tinymark-project";
const STORE_NAME = "session";

function closeDatabase(database: IDBDatabase | null) {
  if (!database) {
    return;
  }

  try {
    database.close();
  } catch {
    // Ignore close failures from already-closing databases.
  }
}

function openDatabase() {
  return new Promise<IDBDatabase | null>((resolve, reject) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }

    const request = indexedDB.open(DB_NAME, 1);

    request.onupgradeneeded = () => {
      const database = request.result;

      if (!database.objectStoreNames.contains(STORE_NAME)) {
        database.createObjectStore(STORE_NAME);
      }
    };

    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("无法打开项目缓存。"));
  });
}

function withStore<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => IDBRequest<T> | void,
) {
  return openDatabase().then(
    (database) =>
      new Promise<T | undefined>((resolve, reject) => {
        if (!database) {
          resolve(undefined);
          return;
        }

        const transaction = database.transaction(STORE_NAME, mode);
        const store = transaction.objectStore(STORE_NAME);
        const request = run(store);

        transaction.oncomplete = () => {
          closeDatabase(database);

          if (!request) {
            resolve(undefined);
          }
        };

        transaction.onabort = () => {
          closeDatabase(database);
          reject(transaction.error ?? new Error("项目缓存操作已中断。"));
        };

        transaction.onerror = () => {
          closeDatabase(database);
          reject(transaction.error ?? new Error("项目缓存写入失败。"));
        };

        if (request) {
          request.onsuccess = () => resolve(request.result);
          request.onerror = () => {
            closeDatabase(database);
            reject(request.error ?? new Error("项目缓存读取失败。"));
          };
        }
      }),
  );
}

export function loadProjectSessionValue<T>(key: string) {
  return withStore<T>("readonly", (store) => store.get(key)).then(
    (result) => (result ?? null) as T | null,
  );
}

export function saveProjectSessionValue<T>(key: string, value: T) {
  return withStore("readwrite", (store) => store.put(value, key)).then(() => undefined);
}

export function removeProjectSessionValue(key: string) {
  return withStore("readwrite", (store) => store.delete(key)).then(() => undefined);
}
