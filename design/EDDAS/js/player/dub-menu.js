/*
 * Окно озвучек плеера: озвучки и субтитры списками, открытие и закрытие (на телефоне — лист снизу), включение
 * озвучки.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { SheetDrag } from "../shared/sheet-drag.js";
import { $, esc } from "../app/base.js";
import { prefs } from "../app/state.js";
import { api } from "../app/api.js";

/** Плашка сбоя озвучки i плеера player: «Не удалось загрузить «…». Попробуйте ещё раз.» и «Повторить» — та же
 *  озвучка заново, с тем же перехватом, кадр — новым окном и при том же адресе (reload) */
function dubFailed(player, i) {
  const label = player.currentDubs[i]?.label;
  player.status(`Не удалось загрузить ${label ? `«${label}»` : "озвучку"}. Попробуйте ещё раз.`,
    { retry: () => playDubOrNotice(player, i, { reload: true }) });
}

/** Озвучка i плеера player (opts — как у playDub) с перехватом отказа: сбой включения — плашка dubFailed, а не
 *  тишина и вечное «Загружаем…». Устаревший запрос (сменили серию) или ушли со страницы — молча */
function playDubOrNotice(player, i, opts) {
  const reqId = player._reqId, d = player.currentDubs[i];
  player._nextPlay = null;  // выбор зрителя: пуска автоперехода нет (js/player/next-play.js)
  return player.playDub(i, opts).catch((err) => {
    if (player.destroyed || reqId !== player._reqId) return;
    console.warn("dub playback failed", err);
    dubFailed(player, player.currentDubs.indexOf(d));  // по объекту: список мог сдвинуться
  });
}

export const dubMenuMethods = {
  /** Окно озвучек заново: озвучек нет — кнопка «Озвучка» скрыта. Иначе на кнопке — короткое имя текущей (без
   *  «Озвучка», «Субтитры», «Оригинал» в начале), в окне — «Озвучки» и «Субтитры» отдельными списками (заголовки с
   *  числом — если есть оба), текущая отмечена. Выбор озвучки запоминается во вкладке и для тайтла, она
   *  включается (playDubOrNotice: сбой — плашка «Не удалось загрузить «…»» с «Повторить»), окно закрывается */
  renderDubs() {
    const box = $("#avDubTabs");
    const trigger = $("#avDubTrigger");
    const label = $(".sp-dub-label");
    if (!box) return;
    box.innerHTML = "";

    if (!this.currentDubs.length) {
      if (trigger) trigger.style.display = "none";
      return;
    }
    if (trigger) trigger.style.display = "inline-flex";

    const cur = this.currentDubs[this.currentDubIdx];
    if (cur && label) {
      label.textContent = this._shortDubLabel(cur);
    }

    const voices = this.currentDubs.map((d, i) => ({ d, i })).filter(({ d }) => !this._isSubDub(d));
    const subs = this.currentDubs.map((d, i) => ({ d, i })).filter(({ d }) => this._isSubDub(d));
    const sections = [
      { title: "Озвучки", items: voices },
      { title: "Субтитры", items: subs },
    ].filter(s => s.items.length);

    sections.forEach(g => {
      const section = document.createElement("div");
      section.className = "sp-dub-section";
      if (sections.length > 1) {
        const title = document.createElement("div");
        title.className = "sp-dub-sec-title";
        title.innerHTML = `${esc(g.title)}<span class="ed-badge ed-badge--muted">${g.items.length}</span>`;
        section.appendChild(title);
      }
      const listWrap = document.createElement("div");
      listWrap.className = "sp-dub-list";
      g.items.forEach(({ d, i }) => {
        const b = document.createElement("button");
        const active = i === this.currentDubIdx;
        b.type = "button";
        b.className = "ed-menu__item sp-dub-item" + (active ? " is-active" : "");
        b.setAttribute("aria-pressed", String(active));
        const short = this._shortDubLabel(d);
        b.innerHTML = `<span class="sp-dub-name">${esc(short)}</span>${active ? '<i class="fas fa-check" aria-hidden="true"></i>' : ""}`;
        b.title = d.label;
        b.addEventListener("click", () => {
          this.currentDubIdx = i;
          this._sessionDubKey = this._dubKey(d);
          prefs.setDub(this.malId, this._sessionDubKey);
          playDubOrNotice(this, i);
          this.closeDubPop();
        });
        listWrap.appendChild(b);
      });
      section.appendChild(listWrap);
      box.appendChild(section);
    });
  },

  /** Закрыть окно озвучек: фокус изнутри окна возвращается на кнопку «Озвучка», кнопка — закрытая, лист на
   *  телефоне снят */
  closeDubPop() {
    const pop = $("#avDubPop");
    const tr = $("#avDubTrigger");
    if (pop && !pop.hidden && pop.contains(document.activeElement)) tr?.focus({ preventScroll: true });
    if (pop) pop.hidden = true;
    if (tr) {
      tr.classList.remove("open");
      tr.setAttribute("aria-expanded", "false");
    }
    document.body.classList.remove("is-dub-sheet");
  },

  /** Открыть или закрыть окно озвучек. Открытое — кнопка «Озвучка» раскрыта; на телефоне (до 767 px) список — лист
   *  снизу: идёт за пальцем и закрывается смахиванием вниз (SheetDrag); фокус — на текущую озвучку, иначе на
   *  первую. Нет окна или кнопки — ничего */
  toggleDubPop() {
    const pop = $("#avDubPop");
    const tr = $("#avDubTrigger");
    if (!pop || !tr) return;
    const isOpen = !pop.hidden;
    if (isOpen) { this.closeDubPop(); return; }
    pop.hidden = false;
    tr.classList.add("open");
    tr.setAttribute("aria-expanded", "true");
    // On a phone the list is a bottom sheet: it follows the finger and closes when swiped down.
    const sheet = window.matchMedia("(max-width: 767px)").matches;
    document.body.classList.toggle("is-dub-sheet", sheet);
    const panel = pop.querySelector(".sp-dub-panel");
    if (sheet && panel) {
      SheetDrag.bind(panel, { scrim: pop.querySelector(".sp-dub-scrim"), scroll: ".sp-dub-panel", close: () => this.closeDubPop() });
    }
    (pop.querySelector(".sp-dub-item.is-active") || pop.querySelector(".sp-dub-item"))?.focus({ preventScroll: true });
  },

  /** Включить озвучку i текущей серии (нет её — ничего). Нет адреса кадра, а ключ озвучки есть (_sourceKey) —
   *  «Загружаем «…»…» и видео озвучки (api.backendVideos). Ключ просрочен и повтор разрешён (opts.retryStale не
   *  false) — озвучки серии заново и та же озвучка по подписи (иначе по _dubKey, иначе первая), без повтора; сбой этой
   *  перезагрузки — плашка «Не удалось загрузить «…»» с «Повторить» (dubFailed), у устаревшего запроса — молча.
   *  Прочие сбои видео — как «видео нет»: ключ озвучки заново по списку источника (по подписи) и ещё раз, сбой —
   *  молча. Адрес кадра — из видео типа iframe. Нет — переход к другому плееру (_fallbackNext); есть — кадр
   *  (createIframe; opts.reload === true — «Повторить»: новое окно и при том же адресе), слой статуса скрыт.
   *  Устаревший запрос — выход. true — кадр поставлен, иначе false */
  async playDub(i, opts) {
    const reload = opts?.reload === true, retryStale = opts?.retryStale !== false;
    const d = this.currentDubs[i];
    if (!d) return;
    // Текущая — d; озвучки выключенных видов, кроме неё, — из меню (js/player/kinds.js): номер дальше — по объекту d
    this._takeDub(d);
    const reqId = this._reqId;

    if (!d.iframeUrl && d._sourceKey) {
      this.status(`Загружаем «${d.label}»…`);
      let vids = [];
      try { vids = await api.backendVideos(d._sourceKey, d._src) || []; }
      catch (err) {
        if (retryStale && this._isStaleBackendKeyError(err)) {
          let freshDubs;
          try {
            freshDubs = await this._reloadCurrentEpisodeDubs(reqId);
          } catch (reloadErr) {
            // Озвучки серии не перезагрузились (сеть, сервер) — плашка с «Повторить», а не вечное «Загружаем…»
            if (reqId !== this._reqId || this.destroyed) return;
            console.warn("dub reload failed", reloadErr);
            dubFailed(this, this.currentDubs.indexOf(d));
            return;
          }
          if (reqId !== this._reqId) return;
          if (freshDubs?.length) {
            let freshIdx = freshDubs.findIndex(x => x.label === d.label);  // _dubKey у «Озвучка X» и «Дубляж X» общий
            if (freshIdx < 0) freshIdx = Math.max(0, freshDubs.findIndex(x => this._dubKey(x) === this._dubKey(d)));
            this.currentDubIdx = freshIdx;
            this.renderDubs();
            return this.playDub(freshIdx, { retryStale: false, reload });
          }
        }
      }
      if (reqId !== this._reqId) return;
      if (!vids?.length) {
        try {
          const ep = this.episodes[this.currentEp];
          const list = await api.backendSources(ep.yummyKey || ep.key, d._src || this._activeSource);
          if (reqId !== this._reqId) return;
          const match = list.find(s => s.name === d.label);  // нет такой озвучки — не играть другую под её подписью
          if (match) {
            d._sourceKey = match.key;
            vids = await api.backendVideos(match.key, d._src) || [];
            if (reqId !== this._reqId) return;
          }
        } catch {}
      }
      const iframe = vids.find(v => v.type === "iframe");
      if (iframe) d.iframeUrl = iframe.url;
    }

    if (!d.iframeUrl) { this._fallbackNext(); return false; }
    this.createIframe(d.iframeUrl, { reload });
    this.hideOverlay();
    return true;
    // Ранее здесь был 10-минутный таймер с фейковой записью в watch_history. Теперь это делает
    // серверный progress-event при seconds >= 300 — одна правда на фронте и на бэке.
  },
};
