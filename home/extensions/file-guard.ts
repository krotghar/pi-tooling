import { isToolCallEventType, type ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { homedir } from "node:os";
import { dataRoot } from "../lib/data-root.mjs";
import { readFileSync, existsSync } from "node:fs";
import { join } from "node:path";

/**
 * Гард append-only журналов: не даёт агенту перезаписать файлы, которые по схемам
 * допускают только дописывание (журналы задач, журналы решений).
 * Повод: `write` по журналу вместо `cat >>` стёр сотни строк истории.
 *
 * Блокируется:
 * - write/edit по защищённому пути;
 * - bash, где защищённый путь: с перезаписывающим редиректом `>` (не `>>`), rm/truncate,
 *   mv-поверх, tee без -a, sed -i.
 * Разрешены: чтения (cat/grep/tail/ls/...), `>>`, cp — бэкапы.
 *
 * Список защищённых путей — в данных, чтобы править без правки тулинга:
 * `$CLAUDE_DATA/home/append-only-paths`, по одному паттерну на строку, `#` — комментарий.
 * Файла нет — работает встроенный дефолт (DEFAULT_PATTERNS).
 *
 * Глобальное расширение: работает в главной сессии и в фоновых детях pi-subagents
 * (ambient); foreground-дети ambient-расширения не грузят (как у process-guard).
 */

const DEFAULT_PATTERNS = ["**/tasks/log.md", "**/decisions/log.md", "**/wiki/log.md"];

function loadPatterns(): string[] {
	const file = join(dataRoot(), "home", "append-only-paths");
	if (!existsSync(file)) return DEFAULT_PATTERNS;
	try {
		const lines = readFileSync(file, "utf-8")
			.split("\n")
			.map((l) => l.trim())
			.filter((l) => l.length > 0 && !l.startsWith("#"));
		return lines.length > 0 ? lines : DEFAULT_PATTERNS;
	} catch {
		return DEFAULT_PATTERNS;
	}
}

// Глоб `**/tasks/log.md` → регексп: `**` = любой путь, `*` = сегмент без `/`.
function patternToRegex(pattern: string): RegExp {
	const escaped = pattern
		.replace(/[.+^${}()|[\]\\]/g, "\\$&")
		.replace(/\*\*/g, "\u0000")
		.replace(/\*/g, "[^/]*")
		.replace(/\u0000/g, ".*");
	return new RegExp(`^${escaped}$`);
}

const ADVICE =
	"Файл append-only: дописывай `cat >> <файл> <<'EOF' … EOF` или `printf '%s\\n' … >> <файл>`. " +
	"Перезапись (write, edit, `>` поверх, rm, tee без -a, sed -i) уничтожает историю журнала.";

function bashTargets(command: string): string[] {
	return command
		.replace(/[\[\]]/g, " ")
		.split(/[\s;|&]+/)
		.filter((t) => t.length > 1 && !t.startsWith("-") && !/^\d+$/.test(t))
		.map((t) => t.replace(/^['"(]+|['")]+$/g, "").replace(/^~/, homedir()));
}

function rmLikeNear(command: string, target: string): boolean {
	const tEsc = target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	// `\b` перед путём не ставить: путь начинается с `/` (не-word символа), \b там не матчится.
	if (new RegExp(`\\b(?:rm|truncate)\\b[^;&|]*${tEsc}`).test(command)) return true;
	if (new RegExp(`\\bmv\\b[^;&|]*\\S+\\s+${tEsc}`).test(command)) return true; // mv поверх
	if (new RegExp(`\\btee\\b(?!\\s+-a)[^;&|]*${tEsc}`).test(command)) return true;
	if (new RegExp(`\\bsed\\b[^;&|]*-i[^;&|]*${tEsc}`).test(command)) return true;
	return false;
}

function hasOverwriteRedir(command: string, target: string): boolean {
	const tEsc = target.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(`(^|[^>])>\\s*('${tEsc}'|"${tEsc}"|${tEsc})\\b`).test(command);
}

export function checkBash(command: string, regexps: RegExp[]): string | undefined {
	const targets = bashTargets(command);
	const hasAppend = /(^|\s)>>/.test(command);
	for (const t of targets) {
		if (!regexps.some((re) => re.test(t))) continue;
		const tEsc = t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		// Явный append именно на этот путь — разрешить.
		if (hasAppend && new RegExp(`>>\\s*('${t}'|"${t}"|${tEsc})$`).test(command.trim())) continue;
		if (rmLikeNear(command, t)) return `${t} — append-only журнал, перезапись/удаление запрещены. ${ADVICE}`;
		if (hasOverwriteRedir(command, t)) return `${t} — append-only журнал, перезапись запрещена. ${ADVICE}`;
	}
	return undefined;
}

export default function (pi: ExtensionAPI) {
	const regexps = loadPatterns().map(patternToRegex);

	pi.on("tool_call", async (event) => {
		if (regexps.length === 0) return;

		if (isToolCallEventType("write", event) || isToolCallEventType("edit", event)) {
			const rawPath = String(event.input?.path ?? "");
			const path = rawPath.replace(/^~/, homedir());
			if (regexps.some((re) => re.test(path))) {
				return { block: true, reason: `\`${rawPath}\` — append-only файл. ${ADVICE}` };
			}
			return;
		}

		if (isToolCallEventType("bash", event)) {
			const reason = checkBash(String(event.input?.command ?? ""), regexps);
			if (reason) return { block: true, reason };
		}
	});
}
