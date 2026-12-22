import { execFileSync } from "node:child_process";
import { isToolCallEventType, type ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * Не даёт модели убить саму себя.
 *
 * pi ставит своим процессам `process.title = "pi"`, и в `ps` главная сессия неотличима от
 * фонового раннера pi-subagents — модель, «прибирая» зависший сабагент, может сделать
 * `kill -9` по собственному PID. Здесь bash-команды с kill/pkill/killall проверяются до
 * запуска: нельзя трогать свой процесс и предков и процессы pi. Сабагентами управляет
 * пакет pi-subagents (инструмент `Agent`, команда `/agents`); запуск `pi` из bash тоже
 * запрещён — только через инструмент.
 *
 * Плюс стоп повторов: третий подряд одинаковый вызов (инструмент + аргументы) блокируется —
 * защита от зацикливания модели. Счётчик сбрасывается другим вызовом и новым промптом.
 *
 * Глобальное расширение: работает в главной сессии и в фоновых детях pi-subagents
 * (они грузят ambient-расширения); foreground-дети ambient-расширения не грузят.
 */

const MAX_IDENTICAL_CALLS = 3;

interface ProcInfo {
	pid: number;
	ppid: number;
	command: string;
}

function listProcesses(): ProcInfo[] {
	const out = execFileSync("ps", ["-A", "-o", "pid=,ppid=,command="], { encoding: "utf-8" });
	return out
		.split("\n")
		.map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
		.filter((m): m is RegExpMatchArray => m !== null)
		.map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), command: m[3] }));
}

function isPi(command: string): boolean {
	return /^pi(\s|$)/.test(command);
}

// PID → почему его трогать нельзя.
function protectedPids(): Map<number, string> {
	const procs = listProcesses();
	const byPid = new Map(procs.map((p) => [p.pid, p]));
	const result = new Map<number, string>();
	for (let pid = process.pid; pid > 1; ) {
		result.set(pid, pid === process.pid ? "this pi session itself" : "an ancestor of this pi session");
		const next = byPid.get(pid)?.ppid;
		if (next === undefined || next === pid) break;
		pid = next;
	}
	for (const p of procs) {
		if (!result.has(p.pid) && isPi(p.command)) result.set(p.pid, `a pi process (${p.command.slice(0, 60)})`);
	}
	return result;
}

const KILL_CMD = /(?:^|[;&|(`]\s*|\bsudo\s+|\bxargs\s+(?:-\S+\s+)*)(kill|pkill|killall)(?=\s|$)([^;&|`)\n]*)/g;
const PI_LAUNCH = /(?:^|[;&|(`]\s*|\b(?:nohup|exec|time|timeout\s+\S+)\s+)(?:\S*\/)?pi(?:\s|$)/m;
const PROTECTED_NAMES = /\b(pi|node)\b/;

const ADVICE =
	"Subagents are managed by the `Agent` tool; the user can stop them from `/agents`. " +
	"Do not kill pi processes from bash. If something seems stuck, tell the user instead.";

export function checkCommand(command: string): string | undefined {
	if (PI_LAUNCH.test(command)) {
		return `Launching pi from bash is blocked. Use the \`Agent\` tool to delegate to an agent. ${ADVICE}`;
	}

	for (const match of command.matchAll(KILL_CMD)) {
		const [, verb, rawArgs] = match;
		const args = rawArgs.trim().split(/\s+/).filter(Boolean);

		if (verb === "pkill" || verb === "killall") {
			if (args.some((a) => PROTECTED_NAMES.test(a))) {
				return `\`${verb} ${args.join(" ")}\` may hit this pi session or a subagent. ${ADVICE}`;
			}
			continue;
		}

		if (args[0] === "-l") continue;
		// Первый аргумент с `-` — сигнал (`-9`, `-KILL`, `-s KILL`); дальше `-N` — это уже группа процессов.
		let targets = args;
		if (targets[0] === "-s" || targets[0] === "-n") targets = targets.slice(2);
		else if (targets[0]?.startsWith("-") && targets[0] !== "--") targets = targets.slice(1);
		if (targets[0] === "--") targets = targets.slice(1);
		if (targets.length === 0) {
			// `xargs kill`, `kill -9` без PID — PID придут извне, проверить нельзя.
			return `\`kill\` with PIDs from a pipe can't be checked. Find the PID with \`ps -o pid,ppid,command\`, then run \`kill <pid>\` with a literal PID. ${ADVICE}`;
		}
		const guarded = protectedPids();
		for (const target of targets) {
			if (!/^\d+$/.test(target)) {
				return `\`kill ${target}\` — only literal PIDs are allowed (no variables, substitutions, process groups or -1). macOS: use \`ps -o pid,ppid,command\`, there is no /proc. ${ADVICE}`;
			}
			const pid = Number(target);
			if (pid <= 1) return `\`kill ${target}\` would hit a process group or init. ${ADVICE}`;
			const reason = guarded.get(pid);
			if (reason) return `PID ${pid} is ${reason}. ${ADVICE}`;
		}
	}
	return undefined;
}

export default function (pi: ExtensionAPI) {
	let lastCall = "";
	let repeats = 0;

	pi.on("tool_call", async (event) => {
		const key = `${event.toolName}\0${JSON.stringify(event.input)}`;
		repeats = key === lastCall ? repeats + 1 : 1;
		lastCall = key;
		if (repeats >= MAX_IDENTICAL_CALLS) {
			return {
				block: true,
				reason: `You are repeating the same call (${event.toolName}) — stop, do not retry, give the user your final answer with what you have.`,
			};
		}

		if (!isToolCallEventType("bash", event)) return;
		const reason = checkCommand(event.input.command ?? "");
		if (reason) return { block: true, reason };
	});

	pi.on("before_agent_start", async (event, ctx) => {
		lastCall = "";
		repeats = 0;
		const role = ctx.hasUI ? "the main pi session" : "a pi subagent or a headless pi session";
		const os = process.platform === "darwin" ? "macOS — BSD `ps` (use `ps -o pid,ppid,command`), no /proc, no `ps --forest`" : process.platform;
		event.systemPromptOptions.sections["process-environment"] =
			`You are ${role}, PID ${process.pid}. The OS is ${os}. ` +
			"Never kill pi processes — that kills you or your subagents.";
	});
}
