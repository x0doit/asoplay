/*
 * acorn для сторожей: tools/guard/vendor/acorn/acorn.js — вне git (CODEX: vendor — вне git), со сверкой sha256.
 *
 * Автор: Чепела Даниэль Максимович.
 *
 * Положить: dist/acorn.js из npm-пакета acorn@8.17.0 (MIT), рядом его LICENSE и SOURCE.txt (версия, откуда, sha256).
 * Файла нет или он другой — сторож падает и говорит, что и куда положить; чужой JS он не выполняет.
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const FILE = path.join(__dirname, "vendor", "acorn", "acorn.js");
const VERSION = "8.17.0";
const SHA256 = "b373ccd10e9deb63654289f73216eeefcaf0405d9ee24289aabf596b91b4c318";

/** acorn после сверки; иначе — понятная ошибка и выход 2. */
function load() {
  const where = path.relative(path.resolve(__dirname, "..", ".."), FILE).split(path.sep).join("/");
  const need = `${where} — dist/acorn.js из npm-пакета acorn@${VERSION} (MIT, LICENSE рядом), sha256 ${SHA256}`;
  let data;
  try {
    data = fs.readFileSync(FILE);
  } catch (_) {
    console.error(`НЕТ ACORN: положите ${need}. Шаг описан в core/tests/README.md.`);
    process.exit(2);
  }
  const sum = crypto.createHash("sha256").update(data).digest("hex");
  if (sum !== SHA256) {
    console.error(`ЧУЖОЙ ACORN: ${where} — sha256 ${sum}, ждём ${SHA256}. Положите ${need}.`);
    process.exit(2);
  }
  // Выполняются ровно сверенные байты, а не файл, прочитанный ещё раз
  const mod = { exports: {} };
  new Function("module", "exports", data.toString("utf8"))(mod, mod.exports);
  return mod.exports;
}

module.exports = load();
