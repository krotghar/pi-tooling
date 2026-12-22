import { execFileSync } from "node:child_process";
import { existsSync, realpathSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { type ExtensionAPI, isToolCallEventType } from "@earendil-works/pi-coding-agent";
import { dataRoot } from "../../lib/data-root.mjs";

/**
 * Гвард агентов, которым нельзя править код проекта (`bug-investigator`, `planner`). Подключается фронтматтером агента
 * (`extensions: *, ~/.pi/agent/agents/guards/research-edit-guard.ts` во фронтматтере агента) и
 * грузится только в сессии
 * этого ребёнка; глобально (из `~/.pi/agent/extensions/`) его ставить нельзя — встанет
 * в главной сессии.
 *
 * `edit`/`write` разрешены только:
 * - в research-воркtree `<главный-воркtree>-research-*` (рядом с главным);
 * - во временном каталоге (`os.tmpdir()`, `$TMPDIR`);
 * - в вики задач проекта `<данные>/projects/<П>/tasks/` — туда агент пишет отчёт или план;
 * - в `.ai-tmp/` любого воркtree — tmp тяжёлых доказательств оркестрации (исключён из git
 *   `link.sh`, чистит закрытие задачи).
 * Остальное — блок. Не смогли разобрать путь — тоже блок (гейт fail closed).
 * `bash` не гвардится; запрет правок через bash — текстом в промпте.
 */

function mainWorktree(cwd: string): string | undefined {
	try {
		const out = execFileSync("git", ["-C", cwd, "worktree", "list", "--porcelain"], {
			encoding: "utf-8",
			stdio: ["ignore", "pipe", "ignore"],
		});
		const line = out.split("\n").find((l) => l.startsWith("worktree "));
		return line ? canonical(line.slice("worktree ".length)) : undefined;
	} catch {
		return undefined;
	}
}

function expandHome(p: string): string {
	return p === "~" ? homedir() : p.startsWith("~/") ? join(homedir(), p.slice(2)) : p;
}

// Абсолютный путь без симлинков; несуществующий хвост (новый файл) дописывается как есть.
function canonical(p: string): string {
	let head = resolve(p);
	const tail: string[] = [];
	while (!existsSync(head)) {
		const parent = dirname(head);
		if (parent === head) break;
		tail.unshift(basename(head));
		head = parent;
	}
	return join(realpathSync(head), ...tail);
}

function inside(path: string, dir: string): boolean {
	return path.startsWith(dir.endsWith(sep) ? dir : dir + sep);
}

export function checkPath(rawPath: string, cwd: string): string | undefined {
	const expanded = expandHome(rawPath.startsWith("@") ? rawPath.slice(1) : rawPath);
	const path = canonical(isAbsolute(expanded) ? expanded : resolve(cwd, expanded));
	const main = mainWorktree(cwd);

	const allowed: string[] = [tmpdir(), process.env.TMPDIR ?? ""].filter(Boolean).map(canonical);
	if (main) allowed.push(canonical(join(dataRoot(), "projects", basename(main), "tasks")));
	if (allowed.some((dir) => inside(path, dir))) return undefined;
	if (path.includes(`${sep}.ai-tmp${sep}`)) return undefined;
	if (main && path.startsWith(`${main}-research-`) && path.slice(main.length + "-research-".length).includes(sep)) {
		return undefined;
	}

	const target = main ? `${main}-research-<тема>` : "<главный-воркtree>-research-<тема>";
	return `research-агент: правка вне research-воркtree запрещена: ${path}. Создай свой воркtree ${target} (git worktree add) и правь там; отчёт — в вики задач проекта.`;
}

export default function (pi: ExtensionAPI) {
	pi.on("tool_call", async (event, ctx) => {
		let rawPath: string | undefined;
		if (isToolCallEventType("edit", event) || isToolCallEventType("write", event)) rawPath = event.input.path;
		else return;
		try {
			if (typeof rawPath !== "string" || rawPath === "") throw new Error("no path");
			const reason = checkPath(rawPath, ctx.cwd);
			if (reason) return { block: true, reason };
		} catch (e) {
			return { block: true, reason: `research-агент: не удалось проверить путь правки (${e}) — правка заблокирована.` };
		}
	});
}
