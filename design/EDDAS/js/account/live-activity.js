/*
 * Свой дневник активности сразу во всех вкладках: открытый свой профиль (js/account/profile.js) перечитывает граф и
 * ленту одним GET (refreshActivity, js/account/activity.js), когда сменилась запись дневника, и после обрыва связи.
 * Кадр «personal» всегда несёт activity — вставлена или стёрта ли запись дневника. Кадр «lists» несёт её у ручных
 * смен списков и избранного; у уборки, досмотра по каталогу и правил прогресса поля нет — неизвестно (досмотр пишет
 * «Завершил»), и профиль перечитывает. Кадры одной записи за 50 мс (прогресс шлёт «personal» и «lists» подряд) — один
 * GET. Чужой профиль кадрам не следует: они только о своём.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { refreshActivity } from "./activity.js";

let _box = null;   // блок активности своего профиля, который на экране
let _timer = 0;

/** Блок активности своего профиля на экране (null — чужой профиль): его ставит profile.js */
export function setLiveActivity(box) {
  _box = box;
}

/** Перечитать через 50 мс, если свой профиль на экране; кадры за это время — один GET */
function soon() {
  if (!_box?.isConnected) return;
  clearTimeout(_timer);
  _timer = setTimeout(() => { if (_box?.isConnected) refreshActivity(_box); }, 50);
}

document.addEventListener("av:personal", (e) => { if (e.detail?.activity) soon(); });
document.addEventListener("av:lists", (e) => { if (e.detail?.activity !== false) soon(); });
// Связь вернулась после обрыва, свои данные перечитаны (live-personal.js, what "all"): кадры за обрыв не дошли
document.addEventListener("av:personal-updated", (e) => { if (e.detail?.what === "all") soon(); });
