import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const LOCAL_ENV = join(dirname(dirname(dirname(fileURLToPath(import.meta.url)))), "local.env");

function expand(value) {
	return value.replace(/^~(?=\/|$)/, homedir()).replace(/\$\{HOME\}|\$HOME\b/g, homedir());
}

function fromLocalEnv() {
	try {
		const matches = [...readFileSync(LOCAL_ENV, "utf-8").matchAll(/^\s*(?:export\s+)?CLAUDE_DATA=(.*)$/gm)];
		const raw = matches.at(-1)?.[1].trim() ?? "";
		const quoted = raw.match(/^(["'])(.*?)\1/);
		return quoted ? quoted[2] : raw.replace(/\s+#.*$/, "");
	} catch {
		return "";
	}
}

/** Корень данных, порядок как в link.sh: $CLAUDE_DATA → local.env тулинга → ~/Documents/ai-config. */
export function dataRoot() {
	return expand(process.env.CLAUDE_DATA || fromLocalEnv() || "~/Documents/ai-config");
}
