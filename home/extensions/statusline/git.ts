import { execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export interface GitInfo {
	head: string;
	operation?: string;
	ahead: number;
	behind: number;
	stash: number;
	conflicted: number;
	staged: number;
	dirty: number;
	untracked: number;
}

const CONFLICTS = new Set(["DD", "AU", "UD", "UA", "DU", "AA", "UU"]);

/** Разбор `git status --porcelain=v2 -z --branch --show-stash`; detached HEAD → `@sha7`. */
export function parseStatus(output: string): GitInfo {
	const info: GitInfo = { head: "", ahead: 0, behind: 0, stash: 0, conflicted: 0, staged: 0, dirty: 0, untracked: 0 };
	let oid = "";
	const records = output.split("\0");
	for (let i = 0; i < records.length; i++) {
		const r = records[i];
		if (r.startsWith("# branch.head ")) info.head = r.slice(14);
		else if (r.startsWith("# branch.oid ")) oid = r.slice(13);
		else if (r.startsWith("# branch.ab ")) {
			const m = /^# branch\.ab \+(\d+) -(\d+)$/.exec(r);
			if (m) {
				info.ahead = Number(m[1]);
				info.behind = Number(m[2]);
			}
		} else if (r.startsWith("# stash ")) info.stash = Number(r.slice(8)) || 0;
		else if (r.startsWith("? ")) info.untracked++;
		else if (/^[12u] /.test(r)) {
			const xy = r.slice(2, 4);
			if (r[0] === "u" || CONFLICTS.has(xy)) info.conflicted++;
			else {
				if (xy[0] !== ".") info.staged++;
				if (xy[1] !== ".") info.dirty++;
			}
			if (r[0] === "2") i++; // у переименования отдельная запись с исходным путём
		}
	}
	if (info.head === "(detached)") info.head = `@${oid.slice(0, 7)}`;
	return info;
}

export function readOperation(gitDir: string): string | undefined {
	const has = (p: string) => existsSync(join(gitDir, p));
	const num = (p: string) => {
		try {
			return readFileSync(join(gitDir, p), "utf8").trim();
		} catch {
			return "";
		}
	};
	if (has("rebase-merge") || has("rebase-apply")) {
		const dir = has("rebase-merge") ? "rebase-merge" : "rebase-apply";
		const step = num(join(dir, dir === "rebase-merge" ? "msgnum" : "next"));
		const total = num(join(dir, dir === "rebase-merge" ? "end" : "last"));
		return `rebase${/^\d+$/.test(step) && /^\d+$/.test(total) ? ` ${step}/${total}` : ""}`;
	}
	for (const [file, name] of [
		["MERGE_HEAD", "merge"],
		["CHERRY_PICK_HEAD", "cherry-pick"],
		["REVERT_HEAD", "revert"],
		["BISECT_LOG", "bisect"],
	]) {
		if (has(file)) return name;
	}
	return undefined;
}

/** Полный вид: `main rebase 2/5 ⇣1 ⇡2 *1 ~1 +3 !4 ?5`; `symbols: false` — только ветка. */
export function gitText(g: GitInfo, symbols = true): string {
	const parts = [g.head];
	if (!symbols) return g.head;
	if (g.operation) parts.push(g.operation);
	for (const [key, sym] of [
		["behind", "⇣"],
		["ahead", "⇡"],
		["stash", "*"],
		["conflicted", "~"],
		["staged", "+"],
		["dirty", "!"],
		["untracked", "?"],
	] as const) {
		if (g[key]) parts.push(sym + g[key]);
	}
	return parts.join(" ");
}

/** ANSI-цвет ветки: голубой — чисто, жёлтый — есть изменения, красный — конфликт или rebase/merge. */
export function gitColor(g: GitInfo): string {
	if (g.operation || g.conflicted) return "31";
	if (g.staged || g.dirty || g.untracked) return "33";
	return "36";
}

function git(cwd: string, args: string[], signal: AbortSignal): Promise<string | undefined> {
	return new Promise((resolve) => {
		execFile(
			"git",
			["--no-optional-locks", "-C", cwd, ...args],
			{ encoding: "utf8", timeout: 3000, maxBuffer: 8 * 1024 * 1024, signal, env: { ...process.env, LC_ALL: "C", GIT_TERMINAL_PROMPT: "0" } },
			(error, stdout) => resolve(error ? undefined : stdout),
		);
	});
}

export async function readGit(cwd: string, signal: AbortSignal): Promise<GitInfo | undefined> {
	const gitDir = (await git(cwd, ["rev-parse", "--absolute-git-dir"], signal))?.trimEnd();
	if (!gitDir) return undefined;
	const status = await git(cwd, ["status", "--porcelain=v2", "-z", "--branch", "--show-stash", "--untracked-files=normal"], signal);
	if (status === undefined) return undefined;
	const info = parseStatus(status);
	info.operation = readOperation(gitDir);
	return info;
}

/** Опрос раз в `intervalMs` плюс `refresh()` по событиям; один запрос за раз. */
export function watchGit(cwd: string, changed: () => void, intervalMs = 5000) {
	let value: GitInfo | undefined;
	let running = false;
	let queued = false;
	let stopped = false;
	const controller = new AbortController();
	const refresh = async () => {
		if (stopped) return;
		if (running) {
			queued = true;
			return;
		}
		running = true;
		try {
			const next = await readGit(cwd, controller.signal).catch(() => undefined);
			if (!stopped && JSON.stringify(next) !== JSON.stringify(value)) {
				value = next;
				changed();
			}
		} finally {
			running = false;
			if (queued && !stopped) {
				queued = false;
				void refresh();
			}
		}
	};
	const timer = setInterval(() => void refresh(), intervalMs);
	timer.unref();
	void refresh();
	return {
		get value() {
			return value;
		},
		refresh: () => void refresh(),
		dispose: () => {
			stopped = true;
			clearInterval(timer);
			controller.abort();
		},
	};
}
