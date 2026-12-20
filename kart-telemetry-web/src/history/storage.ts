import { backup, decodeBackup, type Catalog, type Entry, type Course, type Item } from './model';
const stores = ['entries', 'courses', 'logs'];
function open() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open('apexkart.history', 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      db.createObjectStore('entries', { keyPath: 'id' }).createIndex('trackId', 'trackId');
      db.createObjectStore('courses', { keyPath: 'id' });
      db.createObjectStore('logs');
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('请关闭其他工作台标签后重试'));
  });
}
const read = <T>(req: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
// Only await IndexedDB requests inside a transaction. Hashes and reanalysis happen before it.
async function transact<T>(
  mode: IDBTransactionMode,
  work: (entries: IDBObjectStore, courses: IDBObjectStore, logs: IDBObjectStore) => Promise<T>,
) {
  const db = await open();
  try {
    const tx = db.transaction(stores, mode);
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? new Error('历史写入中止'));
    });
    try {
      const result = await work(
        tx.objectStore('entries'),
        tx.objectStore('courses'),
        tx.objectStore('logs'),
      );
      await done;
      return result;
    } catch (e) {
      try {
        tx.abort();
      } catch {
        /* already aborted */
      }
      await done.catch(() => {});
      throw e;
    }
  } finally {
    db.close();
  }
}
export const catalog = () =>
  transact<Catalog>('readonly', async (entries, courses) => ({
    entries: await read(entries.getAll()),
    courses: await read(courses.getAll()),
  }));
async function raw(logs: IDBObjectStore, id: string): Promise<string> {
  const text = await read(logs.get(id));
  if (typeof text !== 'string') throw new Error('找不到原始日志，请刷新后重试');
  return text;
}
export const logText = (id: string) => transact('readonly', (_, __, logs) => raw(logs, id));
async function prune(id: string, entries: IDBObjectStore, courses: IDBObjectStore) {
  if (!(await read(entries.index('trackId').count(id)))) await read(courses.delete(id));
}
function store(items: Item[], merge: boolean) {
  return transact('readwrite', async (entries, courses, logs) => {
    let added = 0;
    for (const { entry, course, fileText } of items) {
      const prior: Entry | undefined = await read(entries.get(entry.id));
      if (prior && merge) continue;
      if (!(await read(courses.count(course.id)))) await read(courses.add(course));
      await read(logs.put(fileText, entry.id));
      await read(
        entries.put(
          prior ? { ...entry, day: prior.day, note: prior.note, created: prior.created } : entry,
        ),
      );
      if (prior && prior.trackId !== entry.trackId) await prune(prior.trackId, entries, courses);
      if (!prior) added++;
    }
    return added;
  });
}
export const save = (item: Item) => store([item], false);
export const restore = async (json: string) => store(await decodeBackup(json), true);
export const download = () =>
  transact('readonly', async (entries, courses, logs) => {
    const rows: Entry[] = await read(entries.getAll());
    return backup(
      rows,
      await read(courses.getAll()),
      await Promise.all(rows.map((e) => raw(logs, e.id))),
    );
  });
export const remove = (id: string) =>
  transact('readwrite', async (entries, courses, logs) => {
    const e: Entry | undefined = await read(entries.get(id));
    if (!e) return;
    await read(entries.delete(id));
    await read(logs.delete(id));
    await prune(e.trackId, entries, courses);
  });
export const edit = (id: string, day: string, note: string, name: string) =>
  transact('readwrite', async (entries, courses) => {
    const row: Entry = await read(entries.get(id));
    const course: Course = await read(courses.get(row.trackId));
    await read(entries.put({ ...row, day, note }));
    await read(courses.put({ ...course, model: { ...course.model, name } }));
  });
export const renameCourse = (trackId: string, name: string) =>
  transact('readwrite', async (_entries, courses) => {
    const course: Course | undefined = await read(courses.get(trackId));
    if (!course) return;
    await read(courses.put({ ...course, model: { ...course.model, name } }));
  });
export const removeCourse = (trackId: string) =>
  transact('readwrite', async (entries, courses, logs) => {
    const matched: Entry[] = await read(entries.index('trackId').getAll(trackId));
    for (const e of matched) {
      await read(entries.delete(e.id));
      await read(logs.delete(e.id));
    }
    await read(courses.delete(trackId));
    return matched.length;
  });
