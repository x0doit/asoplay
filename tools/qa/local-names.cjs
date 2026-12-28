/*
 * Свои запросы Node в QA к адресам *.localhost (вариант asoplay.localhost — страница как на проде): Chrome разрешает
 * такие имена сам, а Node (getaddrinfo Windows) — нет, ENOTFOUND. Только эти запросы и только имена *.localhost идут на
 * 127.0.0.1: своим lookup у запроса (getJson) или адресом и прежним заголовком Host у перехваченного запроса страницы
 * (routeFetch); общий DNS процесса не трогается, остальные адреса — как были.
 *
 * Автор: Чепела Даниэль Максимович.
 */
const dns = require("dns");
const http = require("http");
const https = require("https");

const LOCAL_NAME = /\.localhost\.?$/i;  // asoplay.localhost и прочие *.localhost; само «localhost» Node знает

/** lookup для одного запроса: *.localhost — 127.0.0.1, остальные имена — как обычно */
function lookup(host, options, callback) {
  if (!LOCAL_NAME.test(host)) return dns.lookup(host, options, callback);
  return process.nextTick(() => (options && options.all
    ? callback(null, [{ address: "127.0.0.1", family: 4 }]) : callback(null, "127.0.0.1", 4)));
}

/** JSON по адресу url своим запросом Node (GET, до 10 с); не 2xx или не JSON — ошибка */
function getJson(url) {
  return new Promise((resolve, reject) => {
    const client = url.startsWith("https:") ? https : http;
    const req = client.get(url, { lookup, timeout: 10000 }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { body += chunk; });
      res.on("end", () => {
        if (res.statusCode < 200 || res.statusCode > 299) return reject(new Error(`${url}: ${res.statusCode}`));
        try { resolve(JSON.parse(body)); } catch (err) { reject(err); }
      });
    });
    req.on("timeout", () => req.destroy(new Error(`${url}: timeout`)));
    req.on("error", reject);
  });
}

/** Ответ сервера на перехваченный запрос страницы (route.fetch): у *.localhost — на 127.0.0.1 с прежним Host и
 *  прежними заголовками (cookie тоже); остальные — как есть */
async function routeFetch(route) {
  const url = new URL(route.request().url());
  if (!LOCAL_NAME.test(url.hostname)) return route.fetch();
  const host = url.host;
  url.hostname = "127.0.0.1";
  return route.fetch({ url: url.href, headers: { ...(await route.request().allHeaders()), host } });
}

module.exports = { LOCAL_NAME, getJson, routeFetch };
