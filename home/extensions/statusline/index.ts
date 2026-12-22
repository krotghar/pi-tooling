import { readFileSync, writeFileSync } from "node:fs";
import { hostname, userInfo } from "node:os";
import { join } from "node:path";
import { type ExtensionAPI, type ExtensionContext, getAgentDir, getSettingsListTheme } from "@earendil-works/pi-coding-agent";
import { Container, type SettingItem, SettingsList, Text, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { type GitInfo, gitColor, gitText, watchGit } from "./git.ts";

/**
 * Футер pi, заменяет встроенный.
 *
 * 1-я строка: `user@host:~/S/pi (main ⇡1 +2 !3) имя-сессии` — ветка
 * голубая, жёлтая при изменениях, красная при конфликте или rebase/merge.
 * 2-я строка: `Context NN% ▓▓▓░░░░░░░ · 45k из 200k`, статусы расширений (`setStatus`), справа —
 * модель и thinking. Пороги цвета бара — `warnPercent` и
 * `errorPercent` в `statusline.json`; ставь их ниже точки автокомпакта (окно минус `reserveTokens`).
 *
 * На узком терминале части ужимаются по ступеням (см. TOP_TIERS / BOTTOM_TIERS), лишние статусы
 * сворачиваются в `+N`. Что показывать — `/statusline`, хранится в `<agentDir>/statusline.json`.
 * В сабагентах и без UI (`pi -p`) выключено.
 */

const WIDTH = 10;
const ansi = (code: string, s: string) => `\x1b[${code}m${s}\x1b[0m`;

export interface Config {
	userHost: boolean;
	git: "full" | "branch" | "off";
	session: boolean;
	model: boolean;
	thinking: boolean;
	warnPercent: number;
	errorPercent: number;
}
export const DEFAULTS: Config = { userHost: true, git: "full", session: true, model: true, thinking: true, warnPercent: 60, errorPercent: 85 };

export function shortCwd(cwd: string, home = process.env.HOME ?? ""): string {
	let p = cwd;
	if (home && (p === home || p.startsWith(`${home}/`))) p = `~${p.slice(home.length)}`;
	const parts = p.split("/");
	if (parts.length === 1) return p;
	const last = parts.length > 1 ? parts.pop()! : "";
	const head = parts.map((s, i) => (i === 0 ? s : s.slice(0, 1))).filter((s, i) => i === 0 || s !== "");
	const out = [...head, last].join("/");
	return out === "" ? "/" : out;
}

export function fmt(n: number): string {
	if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
	if (n >= 1000) return `${Math.round(n / 1000)}k`;
	return String(n);
}

export interface StatusData {
	user: string;
	host: string;
	cwd: string;
	git?: GitInfo;
	branch?: string;
	sessionName?: string;
	percent: number | null;
	tokens: number | null;
	contextWindow: number;
	statuses: string[];
	model?: string;
	thinking?: string;
}

type Theme = { fg(color: "success" | "warning" | "error" | "dim" | "muted", text: string): string };

const TOP_TIERS = [
	{ userHost: true, gitSymbols: true, session: true, leaf: false },
	{ userHost: false, gitSymbols: true, session: true, leaf: false },
	{ userHost: false, gitSymbols: false, session: true, leaf: false },
	{ userHost: false, gitSymbols: false, session: false, leaf: false },
	{ userHost: false, gitSymbols: false, session: false, leaf: true },
];

const BOTTOM_TIERS = [
	{ label: true, window: true, thinking: true, modelRoom: Infinity, model: true },
	{ label: true, window: false, thinking: true, modelRoom: Infinity, model: true },
	{ label: true, window: false, thinking: false, modelRoom: Infinity, model: true },
	{ label: true, window: false, thinking: false, modelRoom: 16, model: true },
	{ label: false, window: false, thinking: false, modelRoom: 12, model: true },
	{ label: false, window: false, thinking: false, modelRoom: 0, model: false },
];

function topLine(width: number, d: StatusData, c: Config): string {
	let line = "";
	for (const t of TOP_TIERS) {
		const cwd = t.leaf ? (shortCwd(d.cwd).split("/").pop() ?? "") : shortCwd(d.cwd);
		line = c.userHost && t.userHost ? `${ansi("32", `${d.user}@${d.host}`)}:${ansi("34", cwd)}` : ansi("34", cwd);
		if (c.git !== "off") {
			if (d.git) line += ` ${ansi(gitColor(d.git), `(${gitText(d.git, c.git === "full" && t.gitSymbols)})`)}`;
			else if (d.branch) line += ` ${ansi("36", `(${d.branch})`)}`;
		}
		if (c.session && t.session && d.sessionName) line += ` ${ansi("35", d.sessionName.slice(0, 60))}`;
		if (visibleWidth(line) <= width) return line;
	}
	return truncateToWidth(line, width, "…");
}

/** Модель обрезается слева: у id смысл в хвосте (`…sonnet-4-5`). */
function cutLeft(s: string, room: number): string {
	if (s.length <= room) return s;
	return room <= 1 ? "" : `…${s.slice(s.length - room + 1)}`;
}

function bottomLine(width: number, d: StatusData, c: Config, theme: Theme): string {
	const pct = d.percent == null ? null : Math.floor(d.percent);
	const filled = pct == null ? 0 : Math.min(WIDTH, Math.max(0, Math.floor((pct * WIDTH) / 100)));
	const color = pct == null ? "dim" : pct >= c.errorPercent ? "error" : pct >= c.warnPercent ? "warning" : "success";
	const bar = theme.fg(color, "▓".repeat(filled)) + theme.fg("dim", "░".repeat(WIDTH - filled));
	const tokens = d.tokens == null ? "?" : fmt(d.tokens);
	const statuses = d.statuses.map((s) => s.replace(/\s+/g, " ").trim()).filter(Boolean);

	let last = "";
	for (const t of BOTTOM_TIERS) {
		const ctx = `${t.label ? "Context " : ""}${pct == null ? "?" : pct}% ${bar} · ${tokens}${t.window ? ` из ${fmt(d.contextWindow)}` : ""}`;
		let model = c.model && t.model && d.model ? d.model : "";
		if (model && c.thinking && t.thinking && d.thinking) model += ` • ${d.thinking}`;
		model = cutLeft(model, t.modelRoom);
		for (let k = statuses.length; k >= 0; k--) {
			const rest = statuses.length - k;
			const left = [ctx, ...statuses.slice(0, k), ...(rest ? [theme.fg("dim", `+${rest}`)] : [])].join("  ");
			const need = visibleWidth(left) + (model ? 2 + visibleWidth(model) : 0);
			last = left;
			if (need <= width) {
				return model ? left + " ".repeat(width - visibleWidth(left) - visibleWidth(model)) + theme.fg("dim", model) : left;
			}
		}
	}
	return truncateToWidth(last, width, "…");
}

export function renderLines(width: number, d: StatusData, c: Config, theme: Theme): string[] {
	return [topLine(width, d, c), bottomLine(width, d, c, theme)];
}

const configPath = () => join(getAgentDir(), "statusline.json");

function loadConfig(): Config {
	try {
		return { ...DEFAULTS, ...JSON.parse(readFileSync(configPath(), "utf8")) };
	} catch {
		return { ...DEFAULTS };
	}
}

const ON_OFF = ["on", "off"];
const BOOL_ITEMS: [keyof Config, string][] = [
	["userHost", "user@host"],
	["session", "Имя сессии"],
	["model", "Модель"],
	["thinking", "Уровень thinking"],
];

async function openSettings(ctx: ExtensionContext, config: Config, onChange: () => void) {
	await ctx.ui.custom<void>((tui, theme, _kb, done) => {
		const items: SettingItem[] = [
			{ id: "git", label: "Git", currentValue: config.git, values: ["full", "branch", "off"], description: "full — ветка и счётчики ⇣⇡*~+!?, branch — только ветка" },
			...BOOL_ITEMS.map(([id, label]) => ({ id, label, currentValue: config[id] ? "on" : "off", values: ON_OFF })),
		];
		const list = new SettingsList(
			items,
			10,
			getSettingsListTheme(),
			(id, value) => {
				if (id === "git") config.git = value as Config["git"];
				else (config as unknown as Record<string, boolean>)[id] = value === "on";
				try {
					writeFileSync(configPath(), `${JSON.stringify(config, null, 2)}\n`);
				} catch (e) {
					ctx.ui.notify(`statusline: не сохранить ${configPath()}: ${(e as Error).message}`, "error");
				}
				onChange();
				tui.requestRender();
			},
			() => done(undefined),
		);
		const container = new Container();
		container.addChild(new Text(theme.fg("accent", theme.bold("Statusline")), 0, 1));
		container.addChild(list);
		return {
			render: (width: number) => container.render(width),
			invalidate: () => container.invalidate(),
			handleInput: (input: string) => {
				list.handleInput(input);
				tui.requestRender();
			},
		};
	});
}

export default function (pi: ExtensionAPI) {
	// Статус-бар рисует только TUI главной сессии; у детей pi-subagents `ctx.hasUI` — false.
	const user = (() => {
		try {
			return userInfo().username;
		} catch {
			return process.env.USER ?? "user";
		}
	})();
	const host = hostname().split(".")[0] || "localhost";
	const config = loadConfig();
	let refreshGit: (() => void) | undefined;
	let rerender: (() => void) | undefined;

	pi.on("session_start", (_event, ctx) => {
		if (!ctx.hasUI) return;
		ctx.ui.setFooter((tui, theme, footerData) => {
			const watcher = watchGit(ctx.sessionManager.getCwd(), () => tui.requestRender());
			const unsub = footerData.onBranchChange(() => {
				watcher.refresh();
				tui.requestRender();
			});
			refreshGit = watcher.refresh;
			rerender = () => tui.requestRender();
			return {
				dispose() {
					unsub();
					watcher.dispose();
				},
				invalidate() {},
				render(width: number): string[] {
					const usage = ctx.getContextUsage();
					const model = ctx.model;
					const branch = footerData.getGitBranch();
					return renderLines(
						width,
						{
							user,
							host,
							cwd: ctx.sessionManager.getCwd(),
							git: watcher.value,
							branch: branch && branch !== "detached" ? branch : undefined,
							sessionName: pi.getSessionName(),
							percent: usage?.percent ?? null,
							tokens: usage?.tokens ?? null,
							contextWindow: usage?.contextWindow ?? model?.contextWindow ?? 0,
							statuses: [...footerData.getExtensionStatuses().entries()]
								.sort(([a], [b]) => a.localeCompare(b))
								.map(([, text]) => text),
							model: model?.id,
							thinking: model?.reasoning ? pi.getThinkingLevel() || "off" : undefined,
						},
						config,
						theme,
					);
				},
			};
		});
	});

	// Правки файлов агентом меняют git-счётчики — не ждём 5-секундного опроса.
	pi.on("turn_end", () => refreshGit?.());
	pi.on("agent_end", () => refreshGit?.());

	pi.registerCommand("statusline", {
		description: "Что показывать в футере: git, user@host, имя сессии, модель, thinking",
		handler: async (_args, ctx) => {
			if (!ctx.hasUI) return;
			await openSettings(ctx, config, () => rerender?.());
		},
	});
}
