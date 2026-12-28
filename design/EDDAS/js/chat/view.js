/*
 * Чат серии, список в панели: комментарий разметкой ленты соцсети (comments__item: аватар 32 px слева, имя, текст
 * без пузыря, низ с временем, «Ответить» и «Нравится»), ветки ответов внутри комментария, отметка «Сейчас», подгрузка
 * при прокрутке, состояния пусто, загрузка и ошибка, размытые спойлеры.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 * Текст — только через textContent; упоминания @адрес становятся ссылками разбором, а не вставкой HTML. Нажатия
 * ловит один обработчик списка и отдаёт их делу (deps.act): seek, like, reply, menu, thread, more, expand, retry.
 * Спойлер — комментарий ниже «Сейчас» (у ответа — по минуте корневого): текст размыт, для экранных чтецов вместо
 * него «Спойлер, нажмите, чтобы показать»; нажатие открывает его одного, серия дошла до минуты — размытие снимается.
 * Разметка комментария и его ветки — методы из js/chat/comment.js, спойлеры — из js/chat/spoilers.js: на прототип
 * их кладёт js/shared/mixin.js.
 */
import { mixin } from "../shared/mixin.js";
import { commentMethods } from "./comment.js";
import { h, stateBox } from "./dom.js";
import { firstAfter, fmtMoment } from "./logic.js";
import { spoilerMethods } from "./spoilers.js";

const NEAR_EDGE = 160;

/** Список комментариев чата: строит, обновляет по месту, держит «Сейчас» и знает, куда прокручен. */
export class ChatView {
  /** list — прокручиваемый блок; deps: site(), ago(unix), guest(), canSeek(), act(name, id, node), edge(dir), follow(on). */
  constructor(list, deps) {
    this.list = list;
    this.deps = deps;
    this.nodes = new Map();
    this.now = h("div", "ed-date chat-now");
    this.now.append(h("span"));
    this.nowAt = -1;
    this.following = true;
    this._ours = false;
    this.hide = true;
    this.t = 0;
    this.revealed = new Set();
    list.addEventListener("click", e => this._click(e));
    list.addEventListener("keydown", e => {
      if ((e.key === "Enter" || e.key === " ") && e.target.matches?.(".comment__text.is-spoiler")) { e.preventDefault(); this._reveal(e.target); }
    });
    list.addEventListener("scroll", () => this._scrolled(), { passive: true });
  }

  /** Перерисовать список по корневым: свои узлы остаются (открытые ветки и развёрнутый текст не сбрасываются). */
  render(roots, t) {
    const keep = new Set(roots.map(c => c.id));
    for (const [id, node] of this.nodes) if (!keep.has(id)) { node.remove(); this.nodes.delete(id); }
    for (const node of [...this.list.children]) if (!node.classList.contains("comments__item")) node.remove();
    let before = this.list.firstChild;
    for (const c of roots) {
      let node = this.nodes.get(c.id);
      if (!node) { node = this.comment(c); this.nodes.set(c.id, node); }
      if (node !== before) this.list.insertBefore(node, before);
      before = node.nextSibling;
    }
    this.nowAt = -1;
    this.placeNow(roots, t);
    requestAnimationFrame(() => this.checkEdges(true));
  }

  /** Пусто, загрузка или ошибка вместо списка. */
  state(kind) {
    this._setFollow(true);
    this.nodes.clear();
    this.nowAt = -1;
    this.list.replaceChildren(stateBox(kind));
  }

  /** Отметка «Сейчас m:ss» перед первым комментарием позже t; в режиме следования — в нижней трети списка. */
  placeNow(roots, t) {
    if (!roots.length) return;
    const at = firstAfter(roots, t);
    this.now.firstChild.textContent = `Сейчас ${fmtMoment(t)}`;
    if (at !== this.nowAt || !this.now.isConnected) {
      this.nowAt = at;
      this.list.insertBefore(this.now, at < roots.length ? this.nodes.get(roots[at].id) : null);
      this.spoilers(t);
      if (this.following) this.toNow();
    }
  }

  /** Своя прокрутка списка — её обработчик прокрутки не принимает за человека. */
  _scroll(top) {
    this._ours = true;
    this.list.scrollTop = top;
    requestAnimationFrame(() => { this._ours = false; });
  }

  /** Прокрутить к «Сейчас» (нижняя треть списка, верх — по границе комментария) и снова следовать за серией. */
  toNow() {
    if (!this.now.isConnected) return;
    const l = this.list, top = this.now.offsetTop - l.clientHeight * 0.7;
    const cut = [...l.children].find(n => n.offsetTop <= top && n.offsetTop + n.offsetHeight > top);
    const fits = cut && this.now.offsetTop + this.now.offsetHeight - cut.offsetTop <= l.clientHeight;
    const edge = !cut ? top : fits ? cut.offsetTop : cut.offsetTop + cut.offsetHeight;
    this._scroll(Math.max(0, edge));
    this._setFollow(true);
  }

  /** Показать узел внутри списка (поле ответа в ветке), не двигая страницу; низ — выше «К текущей минуте». */
  reveal(node) {
    const l = this.list, top = node.getBoundingClientRect().top - l.getBoundingClientRect().top + l.scrollTop;
    const room = parseFloat(getComputedStyle(l).paddingBottom) || 0;
    if (top + node.offsetHeight > l.scrollTop + l.clientHeight - room) this._scroll(top + node.offsetHeight - l.clientHeight + room + 8);
    else if (top < l.scrollTop) this._scroll(top - 8);
  }

  /** Держать место при добавлении сверху: прокрутка сдвигается на выросшую высоту. */
  keepPlace(change) {
    const before = this.list.scrollHeight;
    change();
    this._scroll(this.list.scrollTop + this.list.scrollHeight - before);
  }

  /** Перемотка доступна или нет — у всех минут сразу. */
  setSeek(can) {
    for (const b of this.list.querySelectorAll(".comment__moment")) b.disabled = !can;
  }

  /** «5 минут назад» стареет: раз в минуту время публикации пересчитывается. */
  refreshDates() {
    for (const t of this.list.querySelectorAll("time.comment__date")) t.textContent = this.deps.ago(Number(t.dataset.ts));
  }

  /** Следует ли список за серией; изменение — deps.follow (кнопка «К текущей минуте»). */
  _setFollow(on) {
    if (on !== this.following) { this.following = on; this.deps.follow(on); }
  }

  /** Край списка рядом — подгрузить; auto — после отрисовки, а не от прокрутки человеком. */
  checkEdges(auto = false) {
    const l = this.list;
    if (!l.isConnected || !l.clientHeight) return;
    if (l.scrollTop < NEAR_EDGE) this.deps.edge("before", auto);
    if (l.scrollHeight - l.scrollTop - l.clientHeight < NEAR_EDGE) this.deps.edge("after", auto);
  }

  /** Прокрутка человеком: «Сейчас» ушла из виду — не следовать; у края — подгрузить. */
  _scrolled() {
    const l = this.list;
    if (!this._ours && this.now.isConnected) {
      const top = this.now.offsetTop - l.scrollTop;
      this._setFollow(top >= 0 && top <= l.clientHeight - this.now.offsetHeight);
    }
    this.checkEdges();
  }

  /** Нажатие в списке — действию по data-act с id комментария. */
  _click(e) {
    const b = e.target.closest("[data-act]");
    const spoiler = e.target.closest(".comment__text.is-spoiler");
    if (spoiler && this.list.contains(spoiler)) { e.preventDefault(); this._reveal(spoiler); return; }
    if (!b || !this.list.contains(b)) return;
    const item = b.closest(".comments__item");
    if (b.dataset.act === "expand") {
      const text = item.querySelector(":scope > .comment__info > .comment__text");
      text.classList.toggle("is-collapsed");
      b.textContent = text.classList.contains("is-collapsed") ? "Показать полностью" : "Свернуть";
      return;
    }
    const root = b.closest(".comment__thread")?.closest(".comments__item") || null;
    this.deps.act(b.dataset.act, item ? Number(item.dataset.id) : 0, b, root ? Number(root.dataset.id) : 0);
  }
}

mixin(ChatView, commentMethods, spoilerMethods);
