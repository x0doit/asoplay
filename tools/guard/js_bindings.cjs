/*
 * Сторож модулей темы: ни одной записи в импортированное имя и ни одного цикла импорта.
 *
 * Автор: Чепела Даниэль Максимович.
 *
 * Модули design/EDDAS/js/** (кроме lib, tests, vendor) разбирает acorn (tools/guard/acorn.cjs); свой обход строит
 * области видимости по правилам строгого модуля (var — в функцию, let/const/class/function — в блок, параметры, catch,
 * for, switch), так что местное имя, затеняющее импортированное, — своё. Нарушения:
 *  - запись в импортированное имя: присваивание (=, +=, ||= …), ++/--, цель деструктуризации, левая часть for-in/of
 *    без объявления; запись в свойство namespace (ns.x = …, ns.x++, delete ns.x) — в браузере это TypeError;
 *  - цикл импорта: import/export … from и import("строка").
 * Предел: имена, собранные во время выполнения (eval, new Function), не видны; в модулях темы их нет.
 *
 *   node tools/guard/js_bindings.cjs
 */
const fs = require("fs");
const path = require("path");
const acorn = require("./acorn.cjs");

const THEME = path.resolve(__dirname, "..", "..", "design", "EDDAS");
const SKIP = new Set(["lib", "tests", "vendor"]);
const FUNCTIONS = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);
const META = new Set(["type", "start", "end", "loc", "range", "raw"]);

/** Модули темы: пути от design/EDDAS, через «/». */
function modules(dir = path.join(THEME, "js")) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.isDirectory()) return SKIP.has(e.name) ? [] : modules(path.join(dir, e.name));
    return e.name.endsWith(".js") ? [path.relative(THEME, path.join(dir, e.name)).split(path.sep).join("/")] : [];
  });
}

/** Дочерние узлы node (без служебных полей). */
function children(node) {
  return Object.keys(node).filter((k) => !META.has(k)).flatMap((k) => [node[k]].flat())
    .filter((v) => v && typeof v.type === "string");
}

/** Область видимости: имя → {kind, from}. */
const scope = (parent) => ({ parent, names: new Map() });

/** Имена образца (имя, {…}, […], по умолчанию, …rest) — в область s. */
function declare(p, s, kind) {
  if (!p) return;
  if (p.type === "Identifier") return void s.names.set(p.name, { kind });
  const parts = p.type === "ObjectPattern" ? p.properties.map((q) => (q.type === "RestElement" ? q.argument : q.value))
    : p.type === "ArrayPattern" ? p.elements : [p.left || p.argument];
  parts.forEach((x) => declare(x, s, kind));
}

/** var внутри node, кроме вложенных функций, — в область функции s. */
function hoistVar(node, s) {
  if (!node || FUNCTIONS.has(node.type)) return;
  if (node.type === "VariableDeclaration" && node.kind === "var") {
    node.declarations.forEach((d) => declare(d.id, s, "var"));
  }
  children(node).forEach((c) => hoistVar(c, s));
}

/** let/const/class и объявления функций списка инструкций — в блок s. */
function hoistBlock(statements, s) {
  for (let st of statements) {
    if (st.type.startsWith("Export") && st.declaration) st = st.declaration;
    if (st.type === "VariableDeclaration" && st.kind !== "var") st.declarations.forEach((d) => declare(d.id, s, "let"));
    else if (/^(Function|Class)Declaration$/.test(st.type) && st.id) s.names.set(st.id.name, { kind: "function" });
  }
}

/** Один модуль: нарушения и спецификаторы его импортов. */
function check(rel) {
  const ast = acorn.parse(fs.readFileSync(path.join(THEME, rel), "utf8"),
    { ecmaVersion: "latest", sourceType: "module", locations: true });
  const problems = [], specs = [];
  const find = (name, s) => { for (; s; s = s.parent) if (s.names.has(name)) return s.names.get(name); return null; };
  const report = (node, what, b) => problems.push(`${rel}:${node.loc.start.line} — ${what} (из ${b.from})`);
  const pattern = (p, s, leaf) => {  // обход образца: leaf — для имён и свойств, значения по умолчанию читаются
    if (!p) return;
    if (p.type === "ObjectPattern") {
      p.properties.forEach((q) => (q.type === "RestElement" ? pattern(q.argument, s, leaf)
        : (q.computed && walk(q.key, s), pattern(q.value, s, leaf))));
    } else if (p.type === "ArrayPattern") p.elements.forEach((e) => pattern(e, s, leaf));
    else if (p.type === "AssignmentPattern") { pattern(p.left, s, leaf); walk(p.right, s); }
    else if (p.type === "RestElement") pattern(p.argument, s, leaf);
    else leaf(p);
  };
  const nsProp = (x, s) => {  // свойство namespace-импорта: объект модуля только для чтения
    const b = x.type === "MemberExpression" && x.object.type === "Identifier" ? find(x.object.name, s) : null;
    if (b && b.kind === "namespace") report(x, `запись в свойство пространства имён ${x.object.name}`, b);
  };
  const write = (t, s) => pattern(t, s, (x) => {  // цель записи: имя или свойство
    if (x.type !== "Identifier") return (nsProp(x, s), walk(x, s));
    const b = find(x.name, s);
    if (b && (b.kind === "import" || b.kind === "namespace")) report(x, `запись в импортированное имя ${x.name}`, b);
  });
  const fn = (f, s) => {
    const outer = f.type === "FunctionExpression" && f.id ? scope(s) : s;
    if (outer !== s) outer.names.set(f.id.name, { kind: "function" });
    const inner = scope(outer);
    f.params.forEach((p) => declare(p, inner, "param"));
    hoistVar(f.body, inner);
    if (f.body.type === "BlockStatement") hoistBlock(f.body.body, inner);
    f.params.forEach((p) => walk(p, inner));
    (f.body.type === "BlockStatement" ? f.body.body : [f.body]).forEach((st) => walk(st, inner));
  };
  const block = (statements, s, extra = []) => {
    const b = scope(s);
    hoistBlock([...extra, ...statements], b);
    return b;
  };
  // Чтения сторожу не нужны: особые узлы — только те, что заводят область, и места записи
  const walk = (n, s) => {
    if (!n || typeof n.type !== "string") return;
    switch (n.type) {
      case "AssignmentExpression": write(n.left, s); return walk(n.right, s);
      case "UpdateExpression": return write(n.argument, s);
      case "UnaryExpression": if (n.operator === "delete") nsProp(n.argument, s); return walk(n.argument, s);
      case "FunctionDeclaration": case "FunctionExpression": case "ArrowFunctionExpression": return fn(n, s);
      case "StaticBlock": case "BlockStatement": {
        const b = block(n.body, s);
        return n.body.forEach((st) => walk(st, b));
      }
      case "ForStatement": {
        const b = block([], s, n.init && n.init.type === "VariableDeclaration" ? [n.init] : []);
        return [n.init, n.test, n.update, n.body].forEach((x) => walk(x, b));
      }
      case "ForInStatement": case "ForOfStatement": {
        const decl = n.left.type === "VariableDeclaration";
        const b = block([], s, decl ? [n.left] : []);
        if (decl) walk(n.left, b); else write(n.left, b);
        walk(n.right, b);
        return walk(n.body, b);
      }
      case "CatchClause": {
        const c = scope(s);
        declare(n.param, c, "catch");
        walk(n.param, c);
        return walk(n.body, c);
      }
      case "SwitchStatement": {
        walk(n.discriminant, s);
        const b = block(n.cases.flatMap((c) => c.consequent), s);
        return n.cases.forEach((c) => { walk(c.test, b); c.consequent.forEach((st) => walk(st, b)); });
      }
      case "ImportExpression":
        if (n.source.type === "Literal" && typeof n.source.value === "string") specs.push(n.source.value);
        return walk(n.source, s);
      default: children(n).forEach((c) => walk(c, s));
    }
  };
  const top = scope(null);
  for (const st of ast.body) {
    if (st.source && typeof st.source.value === "string") specs.push(st.source.value);
    if (st.type !== "ImportDeclaration") continue;
    for (const sp of st.specifiers) {
      const kind = sp.type === "ImportNamespaceSpecifier" ? "namespace" : "import";
      top.names.set(sp.local.name, { kind, from: st.source.value });
    }
  }
  hoistVar(ast, top);
  hoistBlock(ast.body, top);
  ast.body.forEach((st) => walk(st, top));
  return { problems, specs };
}

/** Циклы графа импортов: путь каждого найденного цикла. */
function cycles(graph) {
  const state = new Map(), found = [];
  const dfs = (v, trail) => {
    state.set(v, 1);
    for (const w of graph.get(v) || []) {
      if (state.get(w) === 1) found.push([...trail.slice(trail.indexOf(w)), w]);
      else if (!state.get(w)) dfs(w, [...trail, w]);
    }
    state.set(v, 2);
  };
  for (const v of graph.keys()) if (!state.get(v)) dfs(v, [v]);
  return found;
}

/** Проверить все модули темы; код выхода 1 — если есть нарушения. */
function main() {
  const list = modules(), problems = [], graph = new Map();
  let edges = 0;
  for (const rel of list) {
    const { problems: p, specs } = check(rel);
    problems.push(...p);
    const targets = specs.filter((x) => /^\.\.?\//.test(x))
      .map((x) => path.posix.normalize(path.posix.join(path.posix.dirname(rel), x.split("?")[0])));
    graph.set(rel, new Set(targets));
    edges += targets.length;
  }
  const loops = cycles(graph);
  problems.forEach((line) => console.log("НАРУШЕНИЕ:", line));
  loops.forEach((loop) => console.log("НАРУШЕНИЕ: цикл импорта", loop.join(" → ")));
  console.log(`bindings: ${list.length} modules, ${edges} imports, ${problems.length} writes to imports, `
    + `${loops.length} cycles`);
  return problems.length || loops.length ? 1 : 0;
}

process.exitCode = main();
