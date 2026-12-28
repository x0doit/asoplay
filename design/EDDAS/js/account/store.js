/*
 * store — все записи личных данных: вошедшему — запросом к серверу, гостю — окном «войдите». Методы — в трёх частях:
 * store-lists.js (списки и избранное), store-prefs.js (настройки и оценки), store-watch.js (прогресс и история);
 * здесь store собирается из них. Имена методов в частях не повторяются — это проверяет account-store.test.cjs.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

import { storeLists } from "./store-lists.js";
import { storePrefs } from "./store-prefs.js";
import { storeWatch } from "./store-watch.js";

// All functions are async; most return the updated local-cache value.
// Guests get a guest-gate popup and no state change.
//
// Списки и «Любимые» теперь в одной таблице aviev_user_lists:
//   - getListStatus / setListStatus — основной статус (watching/planned/…)
//   - hasFavorite / toggleFavorite / setFavorite — отдельный флаг is_favorite
// Сохраняем совместимые методы, чтобы старый UI-код не сломался.
export const store = { ...storeLists, ...storePrefs, ...storeWatch };
