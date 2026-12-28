/*
 * Чат серии, события — методы EpisodeChat (js/chat/episode-chat.js), на его прототип их кладёт
 * js/shared/mixin.js: край списка, связь пропала и вернулась, изменения данных, ветка корневого,
 * свой комментарий, нажатия в списке.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

export const eventMethods = {
  /** Край списка: раньше — всегда; позже сам, без прокрутки человека, — только если известен конец серии. */
  _edge(dir, auto) {
    const s = this.store;
    if (!s || (dir === "after" && auto && !s.endKnown)) return;
    (dir === "before" ? s.loadBefore() : s.loadAfter()).catch(() => {});
  },

  /** Связь пропала и вернулась: события за обрыв потеряны — окно и число перечитываются. Подписку повторяет сам
   * js/shared/realtime.js; перечитывание — вразброс в пределах 3 с: после перезапуска сервера переподключаются
   * все разом. */
  _link(detail) {
    if (!detail?.up) { this._wasDown = true; return; }
    if (!this._wasDown || !this.store) return;
    this._wasDown = false;
    const store = this.store;
    setTimeout(() => {
      if (store !== this.store || !store.alive) return;
      store.loadCount().catch(() => {});
      if (this.open) this._load(false);
    }, Math.random() * 3000);
  },

  /** Изменение данных — список, полоски, число (у значка, в голове панели, на значке во весь экран). */
  _changed(change) {
    const s = this.store;
    if (change.type === "count") {
      const n = s.count || 0;
      for (const b of [this.badge, this.count, this.fsCount]) { b.textContent = String(n); b.hidden = !n; }
      return;
    }
    if (change.type === "update") { this.view.patch(change.item); return; }
    if (change.type === "thread") { this._thread(change.rootId); return; }
    if (!this.open) return;
    if (!s.roots.length) { if (change.type === "reset" || change.type === "remove") this.view.state("empty"); return; }
    if (change.type === "before") this.view.keepPlace(() => this.view.render(s.roots, this.t));
    else this.view.render(s.roots, this.t);
    this.strips.setRoots(s.roots);
    if (change.type === "insert" && Math.abs(change.item.moment - this.t) <= 2) this.strips.push(change.item, this.t);
  },

  /** Перерисовать ветку корневого; открытое поле ответа возвращается на место. */
  _thread(rootId) {
    const root = this.store.find(rootId);
    if (!root) return;
    const slot = this.view.thread(root, this.store.threads.get(rootId) || null);
    const reply = this._reply;
    if (!slot || reply?.rootId !== rootId) return;
    this.actions.openReply(slot, root, this.store.find(reply.targetId) || root);
    this.view.reveal(slot);
  },

  /** Свой комментарий: в список и сразу полоской; ответ — в ветку. */
  _posted(c) {
    this._reply = null;
    this.store.add(c);
    if (c.moment !== null && c.moment !== undefined && (!c.thread || c.thread === c.id)) this.strips.push(c, this.t);
  },

  /** Нажатие в списке. */
  async _act(name, id, button, rootId) {
    const s = this.store;
    if (name === "retry") { this._load(); return; }
    const c = s?.find(id);
    if (!c) return;
    const root = rootId ? s.find(rootId) : c;
    try {
      if (name === "seek" && this.canSeek) this.deps.seek(c.moment);
      else if (name === "like") await this.actions.like(c, button);
      else if (name === "menu") this.actions.openMenu(c, button, !!rootId);
      else if (name === "more") await s.loadThread(root.id, true);
      else if (name === "thread") {
        if (s.threads.has(root.id)) { s.dropThread(root.id); this._reply = null; this._thread(root.id); }
        else await s.loadThread(root.id);
      } else if (name === "reply") {
        this._reply = { rootId: root.id, targetId: c.id };
        if (!s.threads.has(root.id)) await s.loadThread(root.id);
        else this._thread(root.id);
      }
    } catch (err) { this.actions.fail(err); }
  },
};
