/*
 * Чат серии, данные: ветки ответов и живые изменения хранилища — свой новый комментарий, удалённый, «Нравится»
 * и кадры «comment» живого соединения.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 * Методы ChatStore (js/chat/data.js), на его прототип их кладёт js/shared/mixin.js: this — хранилище с его
 * корневыми, ветками и числом.
 */
import { request } from "./api.js";
import { isRoot } from "./logic.js";

export const liveMethods = {
  /** Ответы ветки по 20, старые сверху; more — следующая страница. */
  async loadThread(rootId, more = false) {
    const prev = this.threads.get(rootId);
    if (more && !prev?.cursor) return;
    const data = await request(this.backend, this._query({ thread: rootId, sort: "old", limit: 20,
      cursor: more ? prev.cursor : null }));
    if (!this.alive) return;
    const thread = more ? prev : { items: [], cursor: null };
    for (const c of data?.items || []) if (!thread.items.some(x => x.id === c.id)) thread.items.push(c);
    thread.cursor = data?.next_cursor || null;
    this.threads.set(rootId, thread);
    this.onChange({ type: "thread", rootId });
  },

  /** Свёрнутая ветка больше не держится в памяти. */
  dropThread(rootId) {
    this.threads.delete(rootId);
  },

  /** Комментарий по id среди корневых и открытых веток. */
  find(id) {
    if (this.byId.has(id)) return this.byId.get(id);
    for (const t of this.threads.values()) {
      const c = t.items.find(x => x.id === id);
      if (c) return c;
    }
    return null;
  },

  /** Свой новый комментарий или ответ из ответа сервера (и из события added). */
  add(c) {
    if (!c || !Number.isInteger(c.id) || this.find(c.id)) return;
    if (isRoot(c)) {
      const inside = c.moment !== null && c.moment !== undefined && this.lo !== null
        && c.moment >= this.lo && c.moment <= this.covered;
      if (inside && this._take([c]).length) this.onChange({ type: "insert", item: c });
    } else {
      const root = this.byId.get(c.thread);
      if (root) root.replies_count = (root.replies_count || 0) + 1;
      const thread = this.threads.get(c.thread);
      if (thread && !thread.items.some(x => x.id === c.id)) thread.items.push(c);
      if (root) this.onChange({ type: "thread", rootId: root.id });
    }
    if (this.count !== null) { this.count += 1; this.onChange({ type: "count" }); }
  },

  /** Удалённый комментарий: корневой уходит с веткой, ответ — из ветки; thread — корневой ответа (из события). */
  remove(id, thread = null) {
    const root = this.byId.get(id);
    if (root) {
      this.roots.splice(this.roots.indexOf(root), 1);
      this.byId.delete(id);
      this.threads.delete(id);
      if (this.count !== null) this.count = Math.max(0, this.count - 1 - (root.replies_count || 0));
      this.onChange({ type: "remove", id });
    } else {
      for (const [rootId, t] of this.threads) {
        const i = t.items.findIndex(x => x.id === id);
        if (i < 0) continue;
        t.items.splice(i, 1);
        const parent = this.byId.get(rootId);
        if (parent) parent.replies_count = Math.max(0, (parent.replies_count || 0) - 1);
        this.onChange({ type: "thread", rootId });
        thread = null;
        break;
      }
      const parent = thread && thread !== id ? this.byId.get(thread) : null;
      if (parent) {  // ответ в свёрнутой ветке: её нет в памяти, но число у корневого — меньше
        parent.replies_count = Math.max(0, (parent.replies_count || 0) - 1);
        this.onChange({ type: "thread", rootId: parent.id });
      }
      if (this.count !== null) this.count = Math.max(0, this.count - 1);
    }
    this.onChange({ type: "count" });
  },

  /** «Нравится» из события или своего нажатия. */
  setLikes(id, count, liked) {
    const c = this.find(id);
    if (!c) return;
    if (Number.isInteger(count)) c.likes_count = count;
    if (typeof liked === "boolean") c.liked = liked;
    this.onChange({ type: "update", item: c });
  },

  /** Кадр «comment» живого соединения. Новый комментарий гостю — из поля comment кадра (вид гостя от соцсети,
   *  тот же id), без запроса; вошедшему (его liked и can) и без поля — читается с сервера. */
  async event(frame, guest = false) {
    if (!Number.isInteger(frame.comment_id) || frame.comment_id <= 0) return;
    if (frame.action === "liked") { this.setLikes(frame.comment_id, frame.likes_count); return; }
    if (frame.action === "deleted") { this.remove(frame.comment_id, Number.isInteger(frame.thread) ? frame.thread : null); return; }
    if (frame.action !== "added" || this.find(frame.comment_id)) return;
    if (guest && frame.comment?.id === frame.comment_id) { this.add(frame.comment); return; }
    try {
      const c = await request(this.backend, `/comments/item/${frame.comment_id}`);
      if (this.alive) this.add(c);
    } catch (_) { /* удалён, пока читали, или нет связи — после переподключения окно перечитается */ }
  },
};
