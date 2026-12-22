import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { type ExtensionAPI, truncateHead } from "@earendil-works/pi-coding-agent";
import { dataRoot } from "../lib/data-root.mjs";

/**
 * Вики и память проекта в контексте с первого хода.
 *
 * Проект — basename главного воркtree (первая строка `git worktree list`), как в link.sh:
 * так срабатывает и из соседнего воркtree. Данные — `$CLAUDE_DATA` (по умолчанию
 * `~/Documents/ai-config`): `projects/<П>/wiki/index.md`, `memory/<П>/MEMORY.md`.
 * Оба файла опциональны; не git — расширение молчит.
 *
 * Инжект — секциями системного промпта (`systemPromptOptions.sections`), а не скрытым
 * сообщением: секция переживает compaction и resume, не дублируется, а pi шлёт модели
 * только патч изменившихся секций — кэш промпта цел.
 *
 * Субагентам достаётся тот же набор: память и вики удерживают их в скоупе. Только подсказка про отсутствующий pi-слой — для сессии с UI (`ctx.hasUI`): ребёнок не должен
 * предлагать линковку и перезапуск pi.
 *
 * Третья секция — подсказка, если у проекта есть pi-слой (`projects/<П>/pi-settings.json`),
 * а в текущем воркtree нет `.pi/settings.json` (воркtree создан в обход `link.sh`). Сами не линкуем: проектные ресурсы pi грузит
 * до расширений, так что нужен перезапуск, и trust нового каталога выдаёт пользователь.
 */

const MAX_BYTES = 40 * 1024;

function mainWorktree(cwd: string): string | undefined {
	try {
		const out = execFileSync("git", ["-C", cwd, "worktree", "list", "--porcelain"], {
			encoding: "utf-8",
			stdio: ["ignore", "pipe", "ignore"],
		});
		const line = out.split("\n").find((l) => l.startsWith("worktree "));
		return line?.slice("worktree ".length) || undefined;
	} catch {
		return undefined;
	}
}

function gitToplevel(cwd: string): string | undefined {
	try {
		return execFileSync("git", ["-C", cwd, "rev-parse", "--show-toplevel"], {
			encoding: "utf-8",
			stdio: ["ignore", "pipe", "ignore"],
		}).trim() || undefined;
	} catch {
		return undefined;
	}
}

// Корень pi-тулинга: расширение — симлинк <тулинг>/home/extensions/project-context.ts.
function linkScript(): string {
	try {
		const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
		const real = realpathSync(join(agentDir, "extensions", "project-context.ts"));
		return join(dirname(dirname(dirname(real))), "link.sh");
	} catch {
		return "<pi-тулинг>/link.sh";
	}
}

function readOptional(path: string): string | undefined {
	try {
		return readFileSync(path, "utf-8");
	} catch {
		return undefined;
	}
}

function cap(text: string): string {
	return truncateHead(text, { maxBytes: MAX_BYTES }).content;
}

function wikiSection(wikiDir: string, index: string): string {
	return `Локальная wiki проекта (вне git): ${wikiDir}
Страницы: ${wikiDir}/pages/<slug>.md, схема: ${wikiDir}/${existsSync(join(wikiDir, "AGENTS.md")) ? "AGENTS.md" : "CLAUDE.md"}

Это шаг рабочего порядка, а не подсказка: ДО первого поиска по репозиторию —
до grep/find и до чтения файлов ради «понять, как тут устроено» — сверься с
каталогом ниже и прочитай подходящие pages/<slug>.md целиком.

Триггер — не «вопрос по архитектуре» (задачи так себя не называют и правило не
срабатывает), а простой: собираешься разбираться в незнакомой части проекта →
сначала страница, потом репозиторий. Задача вида «реализуй X в разделе Y» под
него попадает.

Как это уживается с правилом «сверься с источником истины»: страница говорит,
КУДА смотреть и какие грабли уже известны; код, макет и AGENTS.md/CLAUDE.md проекта
подтверждают, ЧТО там сейчас. Wiki не отменяет проверку по коду — она убирает
слепой поиск перед ней. Расходится страница с кодом — прав код, а страницу
поправь.

${cap(index)}`;
}

function memorySection(memoryDir: string, index: string | undefined): string {
	const head = `Память проекта (auto memory): ${memoryDir}/ — один факт на файл, индекс — MEMORY.md
в том же каталоге (правила записи — в глобальном AGENTS.md).`;
	return index ? `${head}\n\nТекущий MEMORY.md:\n\n${cap(index)}` : `${head}\nMEMORY.md пока нет.`;
}

export default function (pi: ExtensionAPI) {
	function sectionsFor(cwd: string, hasUI: boolean): Record<string, string> {
		const sections: Record<string, string> = {};
		const main = mainWorktree(cwd);
		if (!main) return sections;
		const project = basename(main);
		const data = dataRoot();

		const wikiDir = join(data, "projects", project, "wiki");
		const index = readOptional(join(wikiDir, "index.md"));
		if (index !== undefined) sections["project-wiki"] = wikiSection(wikiDir, index);

		const memoryDir = join(data, "memory", project);
		sections["project-memory"] = memorySection(memoryDir, readOptional(join(memoryDir, "MEMORY.md")));

		const worktree = gitToplevel(cwd);
		if (hasUI && worktree && existsSync(join(data, "projects", project, "pi-settings.json")) && !existsSync(join(worktree, ".pi", "settings.json"))) {
			sections["project-pi-layer"] = `В воркtree ${worktree} нет pi-слоя проекта (.pi/settings.json): проектные агенты, скиллы,
команды и MCP в этой сессии не загружены. Предложи пользователю: \`${linkScript()} ${worktree}\`,
потом перезапустить pi в этом каталоге и выдать trust (/trust).`;
		}
		return sections;
	}

	pi.on("before_agent_start", async (event, ctx) => {
		const cwd = event.systemPromptOptions.cwd ?? process.cwd();
		Object.assign(event.systemPromptOptions.sections, sectionsFor(cwd, ctx.hasUI));
	});
}
