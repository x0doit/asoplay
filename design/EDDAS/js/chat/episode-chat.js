/*
 * Чат серии на странице тайтла: значок у «Эпизод N» меняет панель «Эпизоды» на чат этой серии; комментарий встаёт на
 * минуту серии, список идёт по минутам, корневые комментарии пролетают полосками поверх видео, пока чат включён.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 * Плеер (js/player/: чат заводит controls.js) сообщает время видео (time), умеет ли он перематывать (setSeek) и смену
 * серии (setEpisode), а ещё — идёт ли видео (setPlaying: стоит — полосок нет).
 * Данные — js/chat/data.js (запросы к серверу — js/chat/api.js, ветки и живые изменения —
 * js/chat/store-live.js), список — js/chat/view.js, действия — js/chat/actions.js, полоски — js/chat/strips.js,
 * разметка значка и панели — js/chat/panel.js; раскладка и события — методы класса из
 * js/chat/place.js, js/chat/events.js и js/chat/fullscreen.js (во весь экран; js/shared/mixin.js). Открытие, закрытие
 * и новая высота колонки
 * объявляются событием av:chat на document: по нему кнопка «Наверх» (app/router.js) не ложится поверх чата.
 * Раскладка: от 1024 px чат стоит в колонке справа от плеера (на 1024–1311 колонка встаёт туда только с чатом),
 * уже — лист снизу под видео, без затемнения; страница под ним не прокручивается, поле держится над клавиатурой.
 * Число у значка живёт по живому соединению; после обрыва связи открытое окно перечитывается. Переключатель
 * «Спойлеры» в голове панели (выключен — ещё не просмотренное размыто) запоминается в браузере зрителя.
 */
import { mixin } from "../shared/mixin.js";
import { ChatActions } from "./actions.js";
import { ChatStore } from "./data.js";
import { eventMethods } from "./events.js";
import { fullscreenMethods } from "./fullscreen.js";
import { buildChat, spoilersShown } from "./panel.js";
import { placeMethods } from "./place.js";
import { ChatStrips } from "./strips.js";
import { ChatView } from "./view.js";

const LOOKAHEAD = 120;

/** Чат серии одного тайтла; deps: malId, backend, user(), seek(t), ago(unix), site(), gate(), confirm(o),
 * dialog(cls, html, o), watch(objects), sheetDrag. */
export class EpisodeChat {
  /** Значок и панель встают в разметку страницы тайтла. */
  constructor(deps) {
    this.deps = deps;
    this.open = false;
    this.t = 0;
    this.canSeek = false;
    this.store = null;
    this.object = "";
    this.layout = document.querySelector(".title-layout");
    this.sidebar = document.querySelector(".ep-sidebar");
    this.card = document.getElementById("avPlayerCard");
    this.video = this.card?.querySelector(".sp-video") || null;
    Object.assign(this, buildChat(this.sidebar, {
      toggle: () => (this.open ? this.close() : this.show()), close: () => this._dismiss(),
      toNow: () => this.view.toNow(), spoilers: shown => this.view.setHide(!shown),
    }));
    deps.sheetDrag?.bind(this.panel, { close: () => this._dismiss(), active: () => this.sheet,
      scroll: ".chat-list", skip: "textarea, .chat-compose, .chat-replybox" });
    this.view = new ChatView(this.list, {
      site: () => deps.site(), ago: unix => deps.ago(unix), guest: () => !deps.user(), canSeek: () => this.canSeek,
      act: (name, id, button, rootId) => this._act(name, id, button, rootId),
      edge: (dir, auto) => this._edge(dir, auto),
      follow: on => { this.toNow.hidden = on; },
    });
    this.view.setHide(!spoilersShown());
    this.actions = new ChatActions(this.panel, {
      backend: deps.backend, store: () => this.store, object: () => this.object, time: () => this.t,
      guest: () => !deps.user(), gate: deps.gate, confirm: deps.confirm, dialog: deps.dialog,
      posted: c => this._posted(c),
    });
    this.strips = new ChatStrips(this.video);
    this._fsBind();
    this._onComment = e => { if (e.detail?.object === this.object) this.store?.event(e.detail, !deps.user()); };
    this._onLink = e => this._link(e.detail);
    document.addEventListener("av:comment", this._onComment);
    document.addEventListener("av:link", this._onLink);
    this._onResize = () => { if (this.fs) this._fsLayout(); else if (this.open) this._place(); };
    window.addEventListener("resize", this._onResize);
    window.visualViewport?.addEventListener("resize", this._onResize);
    this._cardObserver = typeof ResizeObserver === "function" ? new ResizeObserver(() => this._fitHeight()) : null;
  }

  /** Серия сменилась: своя ветка, подписка на её события, число у значка; открытый чат перечитывается. */
  setEpisode(num) {
    const object = `asoplay:episode:${this.deps.malId}.${num}`;
    if (object === this.object) return;
    if (this.store) this.store.alive = false;
    this.object = object;
    this.store = new ChatStore(this.deps.backend, object, change => this._changed(change));
    this.deps.watch([object]);
    this.strips.stop();
    this.store.loadCount().catch(() => {});
    if (this.open) { this.strips.start(); this._load(); }
  }

  /** Время видео (и длительность, если плеер её знает): полоски, отметка «Сейчас», подсказка поля, подгрузка вперёд. */
  time(t, duration = 0) {
    if (!Number.isFinite(t) || t < 0) return;
    this.t = t;
    if (duration > 30) this.store?.setEnd(duration);
    if (!this.open || !this.store) return;
    this.strips.tick(t);
    if (Math.floor(t) !== this._shownSecond) {
      this._shownSecond = Math.floor(t);
      if (this.store.roots.length) this.view.placeNow(this.store.roots, t);
      this.actions.tickPlaceholder(t);
    }
    const s = this.store;
    if (s.covered !== null && !s.atEnd && t + LOOKAHEAD > s.covered) s.loadAfter().catch(() => {});
  }

  /** Умеет ли текущий плеер перематывать (наш кадр сообщил, Kodik): минуты — кнопки или текст. */
  setSeek(can) {
    this.canSeek = !!can;
    this.view.setSeek(this.canSeek);
  }

  /** Идёт ли видео (сигналы плеера «играет» и «пауза»; новый кадр стоит до пуска): стоит — полоски спрятаны. */
  setPlaying(on) {
    this.strips.setPlaying(on);
  }

  /** Открыть чат: вместо «Эпизодов» (или листом снизу), полоски поверх видео. */
  show() {
    if (this.open || !this.store) return;
    this.open = true;
    this.button.setAttribute("aria-pressed", "true");
    this.button.classList.add("ed-iconbtn--tonal");
    this.panel.hidden = false;
    this.sidebar?.classList.add("is-chat");
    this.layout?.classList.add("is-chat");
    this.actions.mountCompose(this.composeSlot);
    this.actions.tickPlaceholder(this.t);
    this._place();
    if (this.fs) this._fsLayout();
    this._cardObserver?.observe(this.card);
    if (this.card?.parentElement) this._cardObserver?.observe(this.card.parentElement);
    this.strips.start();
    this._load();
    this._dates = setInterval(() => this.view.refreshDates(), 60_000);
    this._announce();
  }

  /** Закрыть: «Эпизоды» на месте, поверх видео ничего нет. */
  close() {
    if (!this.open) return;
    this.open = false;
    this.button.setAttribute("aria-pressed", "false");
    this.button.classList.remove("ed-iconbtn--tonal");
    this.panel.hidden = true;
    this.panel.classList.remove("is-sheet");
    this.panel.style.top = this.panel.style.bottom = this.panel.style.height = "";
    this.sidebar?.classList.remove("is-chat");
    this.layout?.classList.remove("is-chat");
    document.documentElement.classList.remove("chat-sheet-open");
    this._cardObserver?.disconnect();
    this.actions.closeMenu();
    this.strips.stop();
    clearInterval(this._dates);
    if (this.fs) this._fsLayout();
    this._announce();
  }

  /** Странице: чат открылся, закрылся или колонка сменила высоту. */
  _announce() {
    document.dispatchEvent(new CustomEvent("av:chat", { detail: { open: this.open } }));
  }

  /** Окно вокруг текущей минуты: загрузка, потом список или пусто; отказ — ошибка с «Повторить». force — по нажатию
   * человека (открыл, «Повторить», другая серия), мимо паузы после отказа; после переподключения — с паузой. */
  async _load(force = true) {
    const store = this.store;
    this.view.state("loading");
    try { await store.loadAround(this.t, force); } catch (_) { if (store === this.store && this.open) this.view.state("error"); }
  }

  /** Страница уходит: слушатели, слой полосок, подписка. */
  destroy() {
    this.close();
    this._fsUnbind();
    if (this.store) this.store.alive = false;
    this.deps.watch([]);
    document.removeEventListener("av:comment", this._onComment);
    document.removeEventListener("av:link", this._onLink);
    window.removeEventListener("resize", this._onResize);
    window.visualViewport?.removeEventListener("resize", this._onResize);
    this.toggle.remove();
    this.panel.remove();
  }
}

mixin(EpisodeChat, placeMethods, eventMethods, fullscreenMethods);
