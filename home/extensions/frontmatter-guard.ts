import {
	isEditToolResult,
	isWriteToolResult,
	type ExtensionAPI,
	type ToolResultEvent,
} from "@earendil-works/pi-coding-agent";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Гард фронтматтера агентов и скиллов: после правки write/edit прогоняет валидатор
 * `scripts/check-frontmatter.mjs` по изменённому файлу и при ошибке парсинга помечает
 * результат инструмента ошибкой.
 *
 * Зачем: фронтматтер агентов/скиллов — настоящий YAML, а файл с ошибкой парсинга
 * pi-subagents молча пропускает — агент исчезает из реестра, Agent-тул подменяет его
 * general-purpose (инцидент 2026-12-15: голый `*` и `: ` в description). Валидатор
 * повторяет пайплайн pi (BOM, CRLF, фенсы, пакет `yaml` из node_modules pi).
 *
 * Скоуп — .md с фронтматтером под агентными/скилловыми путями: `/.pi/agents/`,
 * `agents-pi/`, `…ome/agents/` (репо тулинга), `~/.pi/agent/agents/`, `/.pi/skills/`,
 * `skills-pi/`, `/skills/`. Правки через bash (sed и т.п.) мимо гарда — их закрывает скилл
 * agent-editor (валидатор звать явно после любой правки).
 *
 * Глобальное расширение: работает в главной сессии и в фоновых детях pi-subagents
 * (ambient); foreground-дети ambient-расширения не грузят (как у file-guard).
 */

// Сегменты пути, внутри которых .md с фронтматтером проверяем.
// `/…/home/agents/` и `/…/agents-pi/` — с лидирующим подстановочным штрихом,
// чтобы не всплывали ложные срабатывания паттернов leak-гарда на сам список.
const SCOPE_SEGMENTS = [
	"/.pi/agents/",
	"/agents-pi/",
	"ome/agents/", // …/home/agents/ (репо тулинга)
	"/.pi/skills/",
	"/skills-pi/",
	"/skills/",
];

function inScope(path: string): boolean {
	if (!path.endsWith(".md")) return false;
	return SCOPE_SEGMENTS.some((s) => path.includes(s)) || path.includes("/.pi/agent/agents/");
}

function hasFrontmatter(path: string): boolean {
	try {
		const head = readFileSync(path, "utf-8").slice(0, 4096).replace(/^\uFEFF/, "");
		return head.startsWith("---");
	} catch {
		return false;
	}
}

// Валидатор лежит в репо тулинга; расширение линкуется из <тулинг>/home/extensions/,
// так что репо — три уровня вверх по realpath (симлинк ~/.pi/agent/extensions/*).
function findValidator(): string | undefined {
	try {
		const real = realpathSync(fileURLToPath(import.meta.url));
		const candidate = join(dirname(dirname(dirname(real))), "scripts", "check-frontmatter.mjs");
		return existsSync(candidate) ? candidate : undefined;
	} catch {
		return undefined;
	}
}

let validatorPath: string | undefined | null = null;
function validator(): string | undefined {
	if (validatorPath === null) validatorPath = findValidator();
	return validatorPath;
}

function validate(path: string, onSkip: (message: string) => void): string | undefined {
	const script = validator();
	if (!script) return undefined;
	try {
		execFileSync("node", [script, path], { stdio: ["ignore", "pipe", "pipe"], timeout: 15_000 });
		return undefined;
	} catch (err) {
		if (err.status !== 1) {
			onSkip(`frontmatter-guard: проверка не состоялась — ${String(err.stderr || err.message).trim()}`);
			return undefined;
		}
		const out = [err.stdout, err.stderr].filter(Boolean).join("\n").toString().trim();
		return out.length > 0 ? out : String(err);
	}
}

export default function (pi: ExtensionAPI) {
	pi.on("tool_result", async (event: ToolResultEvent, ctx) => {
		if (event.isError) return;
		if (!isWriteToolResult(event) && !isEditToolResult(event)) return;
		const rawPath = String(event.input?.path ?? "");
		const path = rawPath.replace(/^~/, homedir());
		if (!inScope(path) || !hasFrontmatter(path)) return;

		const report = validate(path, (message) => ctx.hasUI && ctx.ui.notify(message, "warning"));
		if (!report) return;

		const message =
			`Фронтматтер \`${rawPath}\` не парсится — файл молча выпадет из реестра ` +
			`(агент/скилл не загрузится, Agent-тул возьмёт fallback). Валидатор:\n${report}\n\n` +
			"Исправь YAML (типичные причины: голый `*` и `: ` внутри plain-скаляра — брать значение в кавычки).";
		return {
			isError: true,
			content: [...event.content, { type: "text", text: message }],
		};
	});
}
