#!/usr/bin/env node
/**
 * Валидатор YAML-фронтматтера агентов/скиллов — тем же парсером, каким грузит pi.
 *
 * pi читает фронтматтер пакетом `yaml` из своего node_modules; ошибка парсинга
 * одного файла молча выбрасывает агента из реестра, и Agent-тул подменяет его
 * general-purpose (симптом: «Unknown agent type» или отсутствие типа в списке).
 * Скрипт повторяет пайплайн pi (см. dist/utils/frontmatter.js): strip BOM,
 * CRLF → LF, фенсы `---` … `\n---`, parse тем же `yaml`.
 *
 * Использование:
 *   node check-frontmatter.mjs [файлы и/или каталоги...]
 *   # без аргументов — дефолтный набор:
 *   #   ~/.pi/agent/agents            (глобальные агенты)
 *   #   ./.pi/agents                  (агенты воркtree, если есть)
 *   #   $CLAUDE_DATA/projects/…/agents-pi  (исходники проектных агентов)
 *
 * Код возврата: 0 — всё распарсилось, 1 — есть ошибки, 2 — проверка не состоялась.
 *
 * Что ловит на практике (реальные случаи):
 *   - `extensions: *, /path`          — голый `*` это alias-токен YAML;
 *                                       csv-строку целиком брать в кавычки:
 *                                       `extensions: "*, /path"`, или список `["*", "/path"]`
 *   - `description: ... ключ: значение` — `: ` внутри plain-скаляра невалиден;
 *                                       длинное описание брать в кавычки
 * Валидируется только синтаксис, не семантика полей (tools/extensions и т.д.).
 */

import { readFileSync, readdirSync, existsSync, statSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join, delimiter, dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { dataRoot } from "../home/lib/data-root.mjs";

function onPath(name) {
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    try {
      return realpathSync(join(dir, name));
    } catch {}
  }
}

// yaml — ровно тот пакет, что стоит с pi: у standalone-установки — в releases/*, у npm — рядом с cli.
async function loadYaml() {
  const installDir = join(homedir(), ".pi", "agent", "install");
  const bases = [];
  try {
    bases.push(join(installDir, "releases", readFileSync(join(installDir, "current-version"), "utf8").trim()));
  } catch {}
  try {
    for (const r of readdirSync(join(installDir, "releases"))) bases.push(join(installDir, "releases", r));
  } catch {}
  const cli = onPath("pi");
  if (cli) bases.push(dirname(cli));
  for (const base of bases) {
    try {
      return await import(pathToFileURL(createRequire(join(base, "_.js")).resolve("yaml")));
    } catch {}
  }
  console.error("Не найден пакет yaml из установки pi (~/.pi/agent/install/releases или npm) — проверь, что pi стоит и есть в PATH");
  process.exit(2);
}

const { parse } = await loadYaml();

// Извлечение фронтматтера — копия dist/utils/frontmatter.js из pi.
function extractFrontmatter(content) {
  const normalized = content.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  if (!normalized.startsWith("---")) return null;
  const endIndex = normalized.indexOf("\n---", 3);
  if (endIndex === -1) return null;
  return normalized.slice(4, endIndex);
}

function mdFiles(path) {
  const st = statSync(path);
  if (st.isFile()) return [path];
  return readdirSync(path)
    .filter((f) => f.endsWith(".md"))
    .map((f) => join(path, f))
    .sort();
}

function defaultTargets() {
  const targets = [join(homedir(), ".pi", "agent", "agents")];
  // воркtree: от текущего каталога вверх до первого каталога с .pi/agents
  for (let d = process.cwd(); ; d = dirname(d)) {
    if (existsSync(join(d, ".pi", "agents"))) {
      targets.push(join(d, ".pi", "agents"));
      break;
    }
    if (d === dirname(d)) break;
  }
  const data = dataRoot();
  try {
    for (const p of readdirSync(join(data, "projects"))) {
      const d = join(data, "projects", p, "agents-pi");
      if (existsSync(d)) targets.push(d);
    }
  } catch {}
  return targets;
}

const args = process.argv.slice(2);
const targets = args.length > 0 ? args : defaultTargets();

let files;
try {
  files = targets.flatMap(mdFiles);
} catch (e) {
  console.error(`Не удалось прочитать цель: ${e.message}`);
  process.exit(2);
}

let failed = 0;
for (const file of files) {
  let name = file.replace(homedir(), "~");
  let fm;
  try {
    fm = extractFrontmatter(readFileSync(file, "utf8"));
  } catch (e) {
    console.log(`ERROR ${name} — не читается: ${e.message}`);
    failed++;
    continue;
  }
  if (fm === null) {
    console.log(`SKIP  ${name} — нет фронтматтера`);
    continue;
  }
  try {
    parse(fm);
    console.log(`OK    ${name}`);
  } catch (e) {
    const msg = String(e.message).split("\n").slice(0, 2).join(" ").trim();
    console.log(`ERROR ${name} — ${msg}`);
    failed++;
  }
}

console.log(failed === 0 ? `\nВсё чисто: ${files.length} файл(ов)` : `\nОшибок: ${failed} из ${files.length}`);
process.exit(failed === 0 ? 0 : 1);
