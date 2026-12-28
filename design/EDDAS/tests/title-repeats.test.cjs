/*
 * Повторы тайтлов по названиям Jikan (js/app/text.js titleKeys, dropTitleRepeats): ключи тайтла — ключ серии
 * (seriesKey: normTitle и снятый порядковый номер сезона), повтор по любому ключу, ключи повтора в «виденные» не идут,
 * тайтл без названий повтором не бывает, «виденные» можно делить между списками. Сетка (renderGrid) убирает повторы
 * этой функцией до отрисовки — grid-repeats.test.cjs.
 *
 * Автор: Чепела Даниэль Максимович.
 * AsoPlay — proprietary, все права защищены (см. /COPYRIGHT).
 *
 * Код фронтенда — из design/EDDAS/js, путь — от папки проверок (__dirname/..).
 *   node --test design/EDDAS/tests/*.test.cjs
 */
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { test } = require('node:test');

const source = readFileSync(join(__dirname, '..', 'js', 'app', 'text.js'), 'utf8');
const load = () => import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
const ids = list => list.map(a => a.mal_id);

// Первые страницы каталога по популярности: продолжения идут за первым сезоном. Ответ списка у нашего Jikan несёт
// только title — titleOnly() оставляет в тайтле только его
const AOT = { mal_id: 16498, title: 'Shingeki no Kyojin', title_english: 'Attack on Titan' };
const AOT2 = { mal_id: 25777, title: 'Shingeki no Kyojin Season 2', title_english: 'Attack on Titan Season 2' };
const AOT3 = { mal_id: 35760, title: 'Shingeki no Kyojin Season 3', title_english: 'Attack on Titan Season 3' };
const MHA = { mal_id: 31964, title: 'Boku no Hero Academia', title_english: 'My Hero Academia' };
const MHA2 = { mal_id: 33486, title: 'Boku no Hero Academia 2nd Season', title_english: 'My Hero Academia Season 2' };
const MHA3 = { mal_id: 36456, title: 'Boku no Hero Academia 3rd Season', title_english: 'My Hero Academia Season 3' };
const FMA = { mal_id: 5114, title: 'Fullmetal Alchemist: Brotherhood',
  title_english: 'Fullmetal Alchemist: Brotherhood' };
const AOT3P2 = { mal_id: 38524, title: 'Shingeki no Kyojin Season 3 Part 2',
  title_english: 'Attack on Titan Season 3 Part 2' };
const titleOnly = a => ({ mal_id: a.mal_id, title: a.title });

test('keys are the series keys of the Jikan title and English title, without empties and twins', async () => {
  const { titleKeys } = await load();
  assert.deepEqual(titleKeys(AOT2), ['shingeki no kyojin', 'attack on titan']);
  assert.deepEqual(titleKeys(MHA2), ['boku no hero academia', 'my hero academia']);
  assert.deepEqual(titleKeys(FMA), ['fullmetal alchemist brotherhood']);
  assert.deepEqual(titleKeys({ mal_id: 1, title: '', title_english: null }), []);
  assert.deepEqual(titleKeys({ mal_id: 1 }), []);
});

test('the series key drops a trailing ordinal, normTitle again only after a cut; «86», «II», «Final Season» stay',
  async () => {
  const { titleKeys } = await load();
  const key = title => titleKeys({ mal_id: 1, title });
  assert.deepEqual(key('Boku no Hero Academia 2nd Season'), ['boku no hero academia']);
  assert.deepEqual(key('Boku no Hero Academia 3rd Season'), ['boku no hero academia']);
  assert.deepEqual(key('Sakamoto Days 2nd Cour'), ['sakamoto days']);
  // Два снятия подряд (название собрано для проверки): «kingdom 4th season 2nd» → «kingdom 4th» → «kingdom»
  assert.deepEqual(key('Kingdom 4th Season 2nd Cour'), ['kingdom']);
  // Номера на конце нет — normTitle не повторяется: «Part 2» снят, «2nd Season» и «Season» без числа остаются, год тоже
  assert.deepEqual(key('Re:Zero kara Hajimeru Isekai Seikatsu 2nd Season Part 2'),
    ['re zero kara hajimeru isekai seikatsu 2nd season']);
  assert.deepEqual(key('Shingeki no Kyojin Season 3 Part 2'), ['shingeki no kyojin season']);
  assert.deepEqual(key('Hunter x Hunter (2011)'), ['hunter x hunter 2011']);
  assert.deepEqual(key('86'), ['86']);
  assert.deepEqual(key('Mob Psycho 100 II'), ['mob psycho 100 ii']);
  assert.deepEqual(key('Shingeki no Kyojin: The Final Season'), ['shingeki no kyojin the final']);
});

test('a sequel with the same Jikan title is a repeat; the first one stays, the order is kept', async () => {
  const { dropTitleRepeats } = await load();
  assert.deepEqual(ids(dropTitleRepeats([AOT, FMA, AOT2, AOT3])), [16498, 5114]);
});

test('a part of a numbered season and a title with a year are not repeats of the first one', async () => {
  const { dropTitleRepeats } = await load();
  const HXH = { mal_id: 136, title: 'Hunter x Hunter' };
  const HXH11 = { mal_id: 11061, title: 'Hunter x Hunter (2011)' };
  assert.deepEqual(ids(dropTitleRepeats([AOT, AOT3P2, HXH, HXH11])), [16498, 38524, 136, 11061]);
  assert.deepEqual(ids(dropTitleRepeats([AOT, AOT3, AOT3P2].map(titleOnly))), [16498, 38524]);
});

test('in a list answer (title only) the 2nd and 3rd seasons repeat the first one', async () => {
  const { dropTitleRepeats } = await load();
  assert.deepEqual(ids(dropTitleRepeats([MHA, AOT, MHA2, AOT2, MHA3, AOT3, FMA].map(titleOnly))),
    [31964, 16498, 5114]);
});

test('one matching key is enough: the English title alone makes a repeat', async () => {
  const { titleKeys, dropTitleRepeats } = await load();
  // Названия собраны для проверки: «II» ключ не снимает, английские совпадают после «Season 2»
  const first = { mal_id: 1, title: 'Hoshi no Umi', title_english: 'Sea of Stars' };
  const second = { mal_id: 2, title: 'Hoshi no Umi II', title_english: 'Sea of Stars Season 2' };
  assert.notEqual(titleKeys(second)[0], titleKeys(first)[0]);
  assert.deepEqual(ids(dropTitleRepeats([first, second])), [1]);
});

test('keys of a repeat do not join the seen set', async () => {
  const { dropTitleRepeats } = await load();
  const first = { mal_id: 1, title: 'Kimi no Na wa', title_english: 'Your Name' };
  const repeat = { mal_id: 2, title: 'Kimi no Na wa 2', title_english: 'Another Name' };
  const other = { mal_id: 3, title: 'Something Else', title_english: 'Another Name' };
  assert.deepEqual(ids(dropTitleRepeats([first, repeat, other])), [1, 3]);
});

test('a title without names is never a repeat', async () => {
  const { dropTitleRepeats } = await load();
  assert.deepEqual(ids(dropTitleRepeats([{ mal_id: 1 }, { mal_id: 2, title: '' }, { mal_id: 3, title_english: null }])),
    [1, 2, 3]);
});

test('the seen set can be shared: the second list drops what the first one kept', async () => {
  const { dropTitleRepeats } = await load();
  const seen = new Set();
  assert.deepEqual(ids(dropTitleRepeats([AOT, MHA], seen)), [16498, 31964]);
  assert.deepEqual(ids(dropTitleRepeats([AOT2, FMA, MHA2], seen)), [5114]);
  assert.deepEqual(ids(dropTitleRepeats([AOT2, FMA, MHA2])), [25777, 5114, 33486]);  // без общего — у каждого свой
});
