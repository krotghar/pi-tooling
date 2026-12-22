import { execFile } from "node:child_process";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * Системное уведомление macOS, когда pi ждёт пользователя: агент закончил работу
 * (`agent_settled`) или встал на вопросе (`ui_prompt_start`). В субагентах и без UI
 * (print/json) выключено.
 *
 * - Ghostty (TERM_PROGRAM=ghostty): OSC 777 — уведомление шлёт сам терминал, оно
 *   приписано Ghostty, и клик по нему открывает окно Ghostty.
 * - Apple Terminal: OSC 777 не понимает, поэтому `osascript`. Такие уведомления
 *   приписаны Script Editor'у — клик открывает Script Editor, а не терминал (это
 *   свойство macOS, вылечить внутри osascript нельзя).
 */

function notifyOSC777(title: string, body: string): void {
	process.stdout.write(`\x1b]777;notify;${title};${body}\x07`);
}

function notifyOsascript(title: string, body: string): void {
	execFile(
		"osascript",
		[
			"-e",
			"on run argv",
			"-e",
			"display notification (item 2 of argv) with title (item 1 of argv)",
			"-e",
			"end run",
			title,
			body,
		],
		() => {},
	);
}

function notify(title: string, body: string): void {
	if (process.env.TERM_PROGRAM === "ghostty") notifyOSC777(title, body);
	else notifyOsascript(title, body);
}

export default function (pi: ExtensionAPI) {
	if (process.platform !== "darwin") return;

	const title = () => (pi.getSessionName() ? `pi · ${pi.getSessionName()}` : "pi");

	pi.on("agent_settled", (event, ctx) => {
		if (!ctx.hasUI || event.aborted) return;
		notify(title(), "Готов к вводу");
	});

	pi.on("ui_prompt_start", (event, ctx) => {
		if (!ctx.hasUI) return;
		notify(title(), event.title ? `Ждёт ответа: ${event.title}` : "Ждёт ответа");
	});
}
