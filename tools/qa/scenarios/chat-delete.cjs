/*
 * Сценарий QA «chat-delete» — удалить свой комментарий из меню «Ещё». Свой пишется через поле чата (POST в мок),
 * потом «Ещё» → «Удалить» → подтверждение, чья кнопка открывается только через 2 с. До подтверждения в мок не уходит
 * ни одного удаления, после — ровно один DELETE /comments/<id> своего комментария, и он пропадает из списка.
 * Компьютер 1600 px и лист на телефоне.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const { USER, check } = require("../lib.cjs");
const { chatDb } = require("../chat-mock.cjs");
const { until, openTitle } = require("../chat-page.cjs");

// Удаления комментариев в журнале мока — без «Нравится» (DELETE …/like)
const deletes = db => db.calls.filter(call => /^DELETE \/comments\/\d+$/.test(call));

/** Свой комментарий на одном размере: написать, удалить через меню и подтверждение, проверить; name — подпись. */
async function deleteOwn(browser, size, name) {
  const db = chatDb({ me: USER });
  const { ctx, page } = await openTitle(browser, { ...size, db });
  await page.click(".sp-chat__btn");
  await until(page, () => document.querySelectorAll(".chat-list .comments__item").length > 0);
  await page.fill(".chat-compose textarea", "Проверка удаления своего комментария");
  await page.press(".chat-compose textarea", "Enter");
  for (let i = 0; i < 100 && !db.posted.length; i += 1) await page.waitForTimeout(100);
  const id = db.posted.length === 1 ? db.nextId : null;
  const mine = `.chat-list .comments__item[data-id="${id}"]`;
  const shown = id !== null && await until(page, sel => !!document.querySelector(sel), mine);
  if (shown) {
    await page.click(`${mine} .comment__menu-btn`);
    await until(page, () => !!document.querySelector(".chat-menu"));
    // У своего комментария в меню одно «Удалить»: нажать его обработчиком, как «Пожаловаться» в chat-overlays.cjs
    await page.evaluate(() => [...document.querySelectorAll(".chat-menu .ed-menu__item")]
      .find(it => it.textContent.includes("Удалить"))?.click());
  }
  const ready = shown && await until(page, () => document.querySelector("#avConfirmYes")?.disabled === false, null,
    6000);
  const before = deletes(db).length;
  if (ready) await page.click("#avConfirmYes");
  const gone = ready && await until(page, sel => !document.querySelector(sel), mine);
  const s = { id, shown, ready, before, gone, deletes: deletes(db) };
  await check(page, `chat delete ${name}: «Удалить» on your own comment sends one DELETE for it only after the `
    + "confirm and takes it off the list", shown && ready && before === 0 && gone && s.deletes.length === 1
    && s.deletes[0] === `DELETE /comments/${id}`, JSON.stringify(s));
  await ctx.close();
}

module.exports = {
  async chatDelete(browser) {
    await deleteOwn(browser, { width: 1600, height: 900 }, "1600");
    await deleteOwn(browser, { width: 375, height: 812, phone: true }, "phone");
  },
};
