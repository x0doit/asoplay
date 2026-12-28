/*
 * Тексты: русские подписи статусов, типов и жанров Jikan (tr, trGenre), есть ли в строке кириллица, размер заголовка
 * тайтла по длине названия, названия и длительность серий, похожесть двух названий, повторы тайтлов по названиям Jikan
 * и текст Shikimori без BB-кодов.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 */

// ---------- translation tables (Jikan EN → RU) ----------
export const STATUS_RU = {
  "Finished Airing": "Вышло",
  "Currently Airing": "Онгоинг",
  "Not yet aired": "Анонс",
  "On Hiatus": "На паузе",
  "Discontinued": "Прекращён",
};
export const TYPE_RU = {
  "TV": "ТВ-сериал", "Movie": "Фильм", "OVA": "OVA", "ONA": "ONA",
  "Special": "Спешл", "Music": "Клип", "TV Special": "ТВ-спешл",
  "PV": "Промо", "CM": "Реклама",
};
const GENRE_RU = {
  "Action": "Экшен", "Adventure": "Приключения", "Cars": "Гонки",
  "Comedy": "Комедия", "Dementia": "Безумие", "Demons": "Демоны",
  "Drama": "Драма", "Ecchi": "Этти", "Fantasy": "Фэнтези",
  "Game": "Игры", "Harem": "Гарем", "Historical": "Исторический",
  "Horror": "Ужасы", "Josei": "Дзёсэй", "Kids": "Детское",
  "Magic": "Магия", "Martial Arts": "Боевые искусства", "Mecha": "Меха",
  "Military": "Военная тематика", "Music": "Музыка", "Mystery": "Детектив",
  "Parody": "Пародия", "Police": "Полицейские", "Psychological": "Психология",
  "Romance": "Романтика", "Samurai": "Самураи", "School": "Школьная жизнь",
  "Sci-Fi": "Фантастика", "Seinen": "Сэйнэн", "Shoujo": "Сёдзё",
  "Shounen": "Сёнэн", "Slice of Life": "Повседневность",
  "Space": "Космос", "Sports": "Спорт", "Super Power": "Суперспособности",
  "Supernatural": "Сверхъестественное", "Thriller": "Триллер",
  "Vampire": "Вампиры", "Award Winning": "Награда",
  "Gourmet": "Кулинария", "Suspense": "Саспенс", "Avant Garde": "Авангард",
  "Boys Love": "Сёнэн-ай", "Girls Love": "Юри",
  "Isekai": "Исэкай", "Mythology": "Мифология", "Time Travel": "Путешествия во времени",
  "Reincarnation": "Реинкарнация", "Gag Humor": "Гэг-юмор",
  "Survival": "Выживание", "Detective": "Детективы",
  "Workplace": "Работа", "Video Game": "Видеоигры", "Adult Cast": "Взрослый каст",
  "Idols (Female)": "Айдолы",
  "Idols (Male)": "Айдолы (муж.)", "Love Polygon": "Любовный многоугольник",
  "Medical": "Медицина", "Otaku Culture": "Отаку-культура",
  "Performing Arts": "Искусства", "Pets": "Питомцы",
  "Racing": "Гонки", "Reverse Harem": "Обратный гарем",
  "Romantic Subtext": "Романтический подтекст", "Team Sports": "Командный спорт",
  "Visual Arts": "Изобразительные искусства",
  "Anthropomorphic": "Антропоморфизм", "CGDCT": "Милые девушки", "Childcare": "Забота о детях",
  "Combat Sports": "Единоборства", "Crossdressing": "Переодевание", "Delinquents": "Хулиганы",
  "Educational": "Образовательное", "Gore": "Жестокость", "High Stakes Game": "Игра на выживание",
  "Iyashikei": "Иясикэй", "Love Status Quo": "Любовь без перемен", "Magical Sex Shift": "Смена пола",
  "Mahou Shoujo": "Махо-сёдзё", "Organized Crime": "Организованная преступность", "Showbiz": "Шоу-бизнес",
  "Strategy Game": "Стратегические игры", "Urban Fantasy": "Городское фэнтези", "Villainess": "Злодейка",
  "Erotica": "Эротика", "Hentai": "Хентай",
};
export const GENRE_IDS = {  // номера MAL для ссылок (копия — core/functions/title_text.py); без номера не ссылка
  Action: 1, Adventure: 2, Racing: 3, Comedy: 4, "Avant Garde": 5, Mythology: 6, Mystery: 7, Drama: 8, Ecchi: 9, Fantasy: 10,
  "Strategy Game": 11, Hentai: 12, Historical: 13, Horror: 14, Kids: 15, "Martial Arts": 17, Mecha: 18, Music: 19, Parody: 20,
  Samurai: 21, Romance: 22, School: 23, "Sci-Fi": 24, Shoujo: 25, "Girls Love": 26, Shounen: 27, "Boys Love": 28, Space: 29,
  Sports: 30, "Super Power": 31, Vampire: 32, Harem: 35, "Slice of Life": 36, Supernatural: 37, Military: 38, Detective: 39,
  Psychological: 40, Suspense: 41, Seinen: 42, Josei: 43, "Award Winning": 46, Gourmet: 47, Workplace: 48, Erotica: 49,
  "Adult Cast": 50, Anthropomorphic: 51, CGDCT: 52, Childcare: 53, "Combat Sports": 54, Delinquents: 55, Educational: 56,
  "Gag Humor": 57, Gore: 58, "High Stakes Game": 59, "Idols (Female)": 60, "Idols (Male)": 61, Isekai: 62, Iyashikei: 63,
  "Love Polygon": 64, "Magical Sex Shift": 65, "Mahou Shoujo": 66, Medical: 67, "Organized Crime": 68, "Otaku Culture": 69,
  "Performing Arts": 70, Pets: 71, Reincarnation: 72, "Reverse Harem": 73, "Love Status Quo": 74, Showbiz: 75, Survival: 76,
  "Team Sports": 77, "Time Travel": 78, "Video Game": 79, "Visual Arts": 80, Crossdressing: 81, "Urban Fantasy": 82,
  Villainess: 83,
};
export const tr = (m, v) => m[v] || v;
// Имя жанра приходит и из адреса (/genre/{id}/{имя}): только свои ключи, «constructor» или «__proto__» — не жанр
export const trGenre = v => (Object.prototype.hasOwnProperty.call(GENRE_RU, v) ? GENRE_RU[v] : v);
// В адресе жанра — его имя строчными с дефисами: /genre/10/fantasy, /genre/24/sci-fi.
export const genreSlug = v => String(v).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
/** Название жанра для заголовка по имени из адреса; незнакомое — как есть */
export const genreTitle = part => trGenre(Object.keys(GENRE_RU).find(k => genreSlug(k) === genreSlug(part)) || part);
export const hasCyrillic = s => /[\u0400-\u04FF]/.test(s || "");

/** Размер заголовка тайтла по длине названия — в переменную --title-size: 38px после 45 знаков, 32 после 70, 26 после
 *  100, 22 после 140 и 18px после 180; 45 и короче — пусто */
export function fitHeroTitle(el) {
  if (!el) return;
  const len = (el.textContent || "").length;
  let fs = "";
  if (len > 180) fs = "18px";
  else if (len > 140) fs = "22px";
  else if (len > 100) fs = "26px";
  else if (len > 70)  fs = "32px";
  else if (len > 45)  fs = "38px";
  el.style.setProperty("--title-size", fs);
}

/** Название серии по-русски, номер — из num: пустое, «Episode N», «Эпизод N», «Серия N» или одно число — «Эпизод
 *  {num}»; «Episode N: имя» — «Эпизод {num}: имя»; иное — как есть */
export function ruEpisodeTitle(title, num) {
  const fallback = `\u042d\u043f\u0438\u0437\u043e\u0434 ${num}`;
  if (!title) return fallback;
  const t = String(title).trim();
  if (/^(episode|ep)\s*\.?\s*\d*\s*$/i.test(t)) return fallback;
  if (/^(\u044d\u043f\u0438\u0437\u043e\u0434|\u0441\u0435\u0440\u0438\u044f)\s*\.?\s*\d*\s*$/i.test(t)) return fallback;
  const m = t.match(/^(episode|ep)\s*\.?\s*\d*\s*[:\-–—]\s*(.+)$/i);
  if (m) return `${fallback}: ${m[2]}`;
  if (/^\d+$/.test(t)) return fallback;
  if (hasCyrillic(t)) return t;
  return t;
}

/** Безымянное ли название серии: пусто, одно число или «Episode/Эпизод/Серия N» без имени */
export function isGenericEpisodeTitle(title) {
  const t = String(title || "").trim();
  if (!t || /^\d+$/.test(t)) return true;
  return /^(episode|ep)\s*\.?\s*\d*\s*$/i.test(t)
      || /^(\u044d\u043f\u0438\u0437\u043e\u0434|\u0441\u0435\u0440\u0438\u044f)\s*\.?\s*\d*\s*$/i.test(t);
}

/** Длительность серии в минутах из строки Jikan («1 hr 30 min», «24 min per ep»); не разобрать или ноль — null */
export function parseEpDurationMin(s) {
  if (!s) return null;
  const str = String(s);
  const hr = (str.match(/(\d+)\s*hr/i) || [,0])[1];
  const min = (str.match(/(\d+)\s*min/i) || [,0])[1];
  const total = Number(hr) * 60 + Number(min);
  return total > 0 ? total : null;
}

// ---------- title matching ----------
export const normTitle = s => (s || "").toLowerCase()
  .replace(/[\u0000-\u001f]/g, "")
  .replace(/[:!?.,'"`()\[\]{}\-–—_\/\\]+/g, " ")
  .replace(/\s+(season|part|cour|tv|ova|ona|movie|sp|special)\s*\d*$/i, "")
  .replace(/\s+\d+$/, "")
  .replace(/\s+/g, " ").trim();

/** Ключ серии для повторов: normTitle, затем, пока на конце ключа порядковый номер («2nd», «3rd»), — без него и снова
 *  normTitle; без снятого номера normTitle не повторяется. «X 2nd Season» → «x 2nd» → «x»; «X Season 3 Part 2» →
 *  «x season», «Hunter x Hunter (2011)» → «hunter x hunter 2011», «86» → «86». Сам normTitle не меняется: по нему
 *  titleSimilarity различает сезоны у источников плеера */
function seriesKey(title) {
  let key = normTitle(title);
  for (;;) {
    const cut = key.replace(/\s+\d+(st|nd|rd|th)$/, "");
    if (cut === key) return key;
    key = normTitle(cut);
  }
}

/** Ключи тайтла Jikan для повторов: ключ серии (seriesKey) исходного (title) и английского (title_english) названий,
 *  без пустых и без двойников. В списках каталога наш Jikan отдаёт только title */
export function titleKeys(a) {
  return [...new Set([a?.title, a?.title_english].map(seriesKey).filter(Boolean))];
}

/** Тайтлы list без повторов по названиям Jikan, порядок прежний: тайтл — повтор, если любой его ключ (titleKeys) уже
 *  в seen, иначе все его ключи идут в seen; тайтл без названий повтором не бывает. seen — один на сетку: renderGrid
 *  заводит свой на каждую отрисовку */
export function dropTitleRepeats(list, seen = new Set()) {
  return list.filter(a => {
    const keys = titleKeys(a);
    if (keys.some(k => seen.has(k))) return false;
    keys.forEach(k => seen.add(k));
    return true;
  });
}

/** Похожесть двух названий от 0 до 1 после нормализации: равны — 1; одно внутри другого — от 0,6 до 1 по доле длины;
 *  иначе — доля общих слов длиннее двух букв, а при одном общем слове — не больше 0,5 */
export function titleSimilarity(a, b) {
  const A = normTitle(a), B = normTitle(b);
  if (!A || !B) return 0;
  if (A === B) return 1;
  if (A.includes(B) || B.includes(A)) {
    const s = Math.min(A.length, B.length), l = Math.max(A.length, B.length);
    return 0.6 + (s / l) * 0.4;
  }
  const tA = new Set(A.split(" ").filter(t => t.length > 2));
  const tB = new Set(B.split(" ").filter(t => t.length > 2));
  if (!tA.size || !tB.size) return 0;
  const inter = [...tA].filter(t => tB.has(t)).length;
  if (inter <= 1) {
    const denom = Math.max(tA.size, tB.size);
    return (inter / denom) * 0.5;
  }
  return inter / Math.max(tA.size, tB.size);
}

/** Текст Shikimori без части BB-кодов: теги b, i, u, s, url, character, anime, manga, ranobe, person, studio и
 *  spoiler убраны, текст внутри остаётся, прочие теги — как есть; вики-ссылки [[…]] — словами, [br] — переводом
 *  строки */
export function cleanBBCode(s) {
  return (s || "")
    .replace(/\[\/?(b|i|u|s|url[^\]]*|character[^\]]*|anime[^\]]*|manga[^\]]*|ranobe[^\]]*|person[^\]]*|studio[^\]]*|spoiler[^\]]*)\]/gi, "")
    // Shikimori wiki links: [[Синигами]] or [[Синигами|синигами]] read as plain words.
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\[br\]/gi, "\n")
    // Japanese spelling in square brackets inside the Russian text: «Хокагэ [波風ミナト]».
    .replace(/[ \t]*\[[\u3005\u3006\u3040-\u30ff\u3400-\u9fff\u3000 ]+\]/g, "").trim();
}
