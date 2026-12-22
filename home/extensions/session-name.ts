import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

/**
 * Имя сессии по номеру задачи из первого промпта:
 * - в первой строке `PREFIX-123` (префикс — латиница/цифры, начинается и кончается буквой,
 *   до 6 цифр номера) → `PREFIX-123` в верхнем регистре;
 * - иначе голый номер `123` (1–6 цифр) — только самым первым токеном сообщения.
 *
 * Только первый промпт (в сессии ещё нет ответа ассистента) и только если имени ещё нет —
 * `--name` и `/name` не перетираются. Номера нет — имя не ставится. Сабагентам имя даёт
 * сам пакет pi-subagents, поэтому их расширение не трогает.
 */

const TICKET = /[a-z][a-z0-9]*[a-z][0-9]*-[0-9]{1,6}/i;
const BARE = /^[0-9]{1,6}$/;

export function taskFromPrompt(text: string): string | undefined {
	const head = text.split("\n", 1)[0] ?? "";
	const ticket = head.match(TICKET)?.[0];
	if (ticket) return ticket.toUpperCase();
	const first = head.trimStart().split(/[ \t]/, 1)[0] ?? "";
	return BARE.test(first) ? first : undefined;
}

export default function (pi: ExtensionAPI) {
	pi.on("input", async (event, ctx) => {
		if (event.source === "extension" || pi.getSessionName()) return;
		const answered = ctx.sessionManager
			.getEntries()
			.some((e) => e.type === "message" && (e as { message?: { role?: string } }).message?.role === "assistant");
		if (answered) return;
		const task = taskFromPrompt(event.text);
		if (task) pi.setSessionName(task);
	});
}
