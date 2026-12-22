#!/usr/bin/env bash
#
# Идемпотентный установщик симлинков тулинга pi. Можно гонять повторно на уже
# размеченном месте.
#
#   link.sh --home                 глобальный слой pi: правила (AGENTS.md), личные
#                                  правила (APPEND_SYSTEM.md), скиллы, агенты, промпты,
#                                  расширения, mcp.json, fish-функции, память проектов;
#                                  висячие симлинки на тулинг/данные там же убирает
#   link.sh [--init] <воркtree>    слой проекта: AGENTS.md и .pi/ в воркtree;
#                                  --init сначала заводит данные проекта из
#                                  projects/_template/<язык>/ (только то, чего там ещё нет)
#   link.sh --stack <стек> <воркtree> [имя…]
#                                  докладывает проекту скиллы, агентов и скрипты стека (все или
#                                  названные) и перелинковывает; команду зовёт onboard-project
#
# Два корня:
#   тулинг — каталог этого скрипта (git): home/<язык>/, projects/_template/<язык>/;
#   данные — $CLAUDE_DATA (без git): projects/<П>/, memory/<П>/, home/*, fish/*.fish.
#            Имена переменных и раскладка — общие с claude-tooling, но он не нужен.
#
# Необязательное в данных:
#   home/pi-provider.json  ключ agentModels — модель и thinking агентов по ролям;
#                          роли нет — агент работает на модели сессии
#   home/mcp.json          свои MCP-серверы, накладываются поверх home/mcp.json тулинга
#   stacks/<стек>/         свои слои под стек; одноимённое важнее projects/_stacks тулинга
#
# Настройки — переменные окружения или файл local.env рядом со скриптом (его пишет
# инсталлятор, в git он не попадает; переменная из окружения сильнее local.env):
#   PLAYWRIGHT_MCP_EXTENSION_TOKEN — токен Playwright MCP Bridge (секрет; задан и сервер
#                        playwright включён — link.sh вписывает его в живой mcp.json)
#   CLAUDE_DATA          корень данных (по умолчанию ~/Documents/ai-config)
#   PI_AGENT_DIR         config dir pi (по умолчанию $PI_CODING_AGENT_DIR, иначе ~/.pi/agent)
#   CLAUDE_TOOLING_LANG  язык домашних правил: ru | en (по умолчанию ru)
#   CLAUDE_PROJECTS      папка с проектами; задана — --home линкует их память и для Claude Code
#                        (сам pi читает память прямо из данных)
#
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# local.env — дефолты; заданные в окружении переменные берут верх.
if [[ -f "$ROOT/local.env" ]]; then
  env_data="${CLAUDE_DATA:-}" env_agent_dir="${PI_AGENT_DIR:-}" env_projects="${CLAUDE_PROJECTS:-}" env_lang="${CLAUDE_TOOLING_LANG:-}"
  # shellcheck source=/dev/null
  source "$ROOT/local.env"
  CLAUDE_DATA="${env_data:-${CLAUDE_DATA:-}}"
  PI_AGENT_DIR="${env_agent_dir:-${PI_AGENT_DIR:-}}"
  CLAUDE_PROJECTS="${env_projects:-${CLAUDE_PROJECTS:-}}"
  CLAUDE_TOOLING_LANG="${env_lang:-${CLAUDE_TOOLING_LANG:-}}"
fi
DATA="${CLAUDE_DATA:-$HOME/Documents/ai-config}"
PI_AGENT_DIR="${PI_AGENT_DIR:-${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}}"
TOOLING_LANG="${CLAUDE_TOOLING_LANG:-ru}"
PROJECTS="${CLAUDE_PROJECTS:-}"

if [[ ! -d "$ROOT/home/$TOOLING_LANG" ]]; then
  echo "link.sh: unknown CLAUDE_TOOLING_LANG='$TOOLING_LANG' (no $ROOT/home/$TOOLING_LANG)" >&2
  exit 1
fi

# Ключ проекта в ~/.claude/projects/ — так его считает Claude Code: абсолютный путь
# главного воркtree, все символы кроме [A-Za-z0-9] заменены на '-'.
memory_key() {
  echo "$1" | sed 's/[^A-Za-z0-9]/-/g'
}

# Свободное имя для бэкапа: .bak, .bak.1, … — прежние бэкапы не затираем.
backup_name() {
  local bak="$1.bak" n=1
  while [[ -e "$bak" || -L "$bak" ]]; do bak="$1.bak.$n"; n=$((n + 1)); done
  echo "$bak"
}

# Существующий реальный файл/каталог на месте цели не затираем молча — переименовываем
# в .bak рядом и говорим об этом. Исключение — файл, совпадающий с target по содержимому:
# его просто заменяем симлинком.
link_one() {
  local target="$1" link_name="$2"
  if [[ -L "$link_name" ]]; then
    if [[ "$(readlink "$link_name")" == "$target" ]]; then
      echo "  ok: $link_name"
      return
    fi
    rm "$link_name"
  elif [[ -f "$link_name" ]] && cmp -s "$link_name" "$target"; then
    rm "$link_name"
  elif [[ -e "$link_name" ]]; then
    local bak
    bak="$(backup_name "$link_name")"
    echo "  бэкап реального файла: $link_name -> $bak"
    mv "$link_name" "$bak"
  fi
  mkdir -p "$(dirname "$link_name")"
  ln -s "$target" "$link_name"
  echo "  link: $link_name -> $target"
}

# Убирает в каталоге висячие симлинки на тулинг или данные — следы файлов, удалённых
# из репо. Чужие симлинки (цель вне $ROOT и $DATA) не трогаем, даже висячие.
prune_dangling() {
  local dir="$1" link target
  for link in "$dir"/*; do
    [[ -L "$link" && ! -e "$link" ]] || continue
    target="$(readlink "$link")"
    [[ "$target" == "$ROOT"/* || "$target" == "$DATA"/* ]] || continue
    rm "$link"
    echo "  убран висячий: $link -> $target"
  done
}

# Дописывает /<путь> в .git/info/exclude (общий на все воркtree), если строки
# там ещё нет.
ensure_excluded() {
  local worktree="$1" rel="$2"
  local common_dir
  common_dir="$(git -C "$worktree" rev-parse --git-common-dir 2>/dev/null)" || return 0
  [[ "$common_dir" = /* ]] || common_dir="$worktree/$common_dir"
  local exclude_file="$common_dir/info/exclude"
  mkdir -p "$(dirname "$exclude_file")"
  touch "$exclude_file"
  if ! grep -qxF "/$rel" "$exclude_file"; then
    echo "/$rel" >>"$exclude_file"
    echo "  exclude: /$rel"
  fi
}

# Копия агента с моделью и thinking из agentModels вместо плейсхолдеров.
materialize_agent() {
  python3 - "$1" "$2" "$DATA/home/pi-provider.json" "$(home_form "$PI_AGENT_DIR")" <<'PYEOF'
import json, os, re, sys
src, dst, snippet, agent_dir = sys.argv[1:5]
text = open(src).read().replace("~/.pi/agent/agents/guards/", agent_dir + "/agents/guards/")
roles = (json.load(open(snippet)).get("agentModels") or {}) if os.path.exists(snippet) else {}
role = roles.get(re.search(r"(?m)^name:\s*(\S+)", text).group(1), {})
for key, mark in (("model", "AGENT_MODEL"), ("thinking", "AGENT_THINKING")):
    line = f"{key}: {role[key]}\n" if role.get(key) else ""
    text = re.sub(rf"(?m)^{key}:\s*{mark}\([^)]*\)\n", lambda _: line, text)
open(dst, "w").write(text)
PYEOF
}

link_home() {
  if [[ ! -d "$PI_AGENT_DIR" ]]; then
    echo "link.sh: pi не найден ($PI_AGENT_DIR) — поставь pi и запусти его хотя бы раз" >&2
    exit 1
  fi
  command -v python3 >/dev/null || { echo "link.sh: нужен python3" >&2; exit 1; }
  echo "Глобальные симлинки pi в $PI_AGENT_DIR:"

  # Каталоги, которые pi читает сам, даже когда в них пусто.
  mkdir -p "$PI_AGENT_DIR"/{skills,agents,prompts,extensions}

  local dir
  for dir in "$PI_AGENT_DIR" "$PI_AGENT_DIR"/{skills,agents,prompts,extensions} "$HOME/.config/fish/functions"; do
    [[ -d "$dir" ]] && prune_dangling "$dir"
  done

  link_one "$ROOT/home/$TOOLING_LANG/AGENTS.md" "$PI_AGENT_DIR/AGENTS.md"
  [[ -f "$DATA/home/APPEND_SYSTEM.md" ]] &&
    link_one "$DATA/home/APPEND_SYSTEM.md" "$PI_AGENT_DIR/APPEND_SYSTEM.md"

  local fish_file
  for fish_file in "$DATA/fish"/*.fish; do
    [[ -f "$fish_file" ]] || continue
    link_one "$fish_file" "$HOME/.config/fish/functions/$(basename "$fish_file")"
  done

  # Поштучно: каталоги скиллов тулинга, потом личные из данных.
  local skill_dir
  for skill_dir in "$ROOT/home/$TOOLING_LANG/skills"/*/ "$DATA/home/skills"/*/; do
    [[ -d "$skill_dir" ]] || continue
    link_one "${skill_dir%/}" "$PI_AGENT_DIR/skills/$(basename "$skill_dir")"
  done

  # Агенты — не симлинки, а материализованные копии: в репо вместо моделей плейсхолдеры,
  # значения подставляются из agentModels в $DATA/home/pi-provider.json. Значения нет — строка
  # убирается: агент берёт модель и thinking сессии. Правки агента — в репо, затем --home.
  # Записанные нами копии перечислены в .pi-tooling: файла там нет — он чужой, уходит в .bak.
  mkdir -p "$PI_AGENT_DIR/agents"
  local agent_file agent_name agent_live bak manifest="$PI_AGENT_DIR/agents/.pi-tooling"
  touch "$manifest"
  for agent_file in "$ROOT/home/agents/"*.md; do
    [[ -f "$agent_file" ]] || continue
    agent_name="$(basename "$agent_file")"
    agent_live="$PI_AGENT_DIR/agents/$agent_name"
    if [[ -L "$agent_live" ]]; then
      rm "$agent_live"
    elif [[ -e "$agent_live" ]] && ! grep -qxF "$agent_name" "$manifest"; then
      bak="$(backup_name "$agent_live")"
      mv "$agent_live" "$bak"
      echo "  бэкап реального файла: $agent_live -> $bak"
    fi
    grep -qxF "$agent_name" "$manifest" || echo "$agent_name" >>"$manifest"
    materialize_agent "$agent_file" "$agent_live"
    echo "  agent: $agent_name (материализован)"
  done

  local sub item
  for sub in prompts extensions; do
    for item in "$ROOT/home/$sub"/*; do
      [[ -e "$item" ]] || continue
      link_one "$item" "$PI_AGENT_DIR/$sub/$(basename "$item")"
    done
  done
  # guards/ — расширение для детей, линкуется каталогом как есть (без подстановки).
  link_one "$ROOT/home/agents/guards" "$PI_AGENT_DIR/agents/guards"

  # mcp.json — живой файл, не симлинк: шаблон тулинга + личные серверы из данных + токен
  # Playwright (из окружения pi его для MCP не возьмёт). Ручные правки живого файла
  # перезаписываются — прежняя версия остаётся в .bak. Токен не задан — берём из живого файла.
  PLAYWRIGHT_MCP_EXTENSION_TOKEN="${PLAYWRIGHT_MCP_EXTENSION_TOKEN:-}" \
    python3 - "$ROOT/home/mcp.json" "$DATA/home/mcp.json" "$PI_AGENT_DIR/mcp.json" <<'PYEOF'
import json, os, sys
base, personal, dst = sys.argv[1:4]

def merge(a, b):
    for k, v in b.items():
        a[k] = merge(a[k], v) if isinstance(v, dict) and isinstance(a.get(k), dict) else v
    return a

doc = json.load(open(base))
if os.path.exists(personal):
    merge(doc, json.load(open(personal)))
KEY = "PLAYWRIGHT_MCP_EXTENSION_TOKEN"
try:
    live = json.load(open(dst))
except (OSError, ValueError):
    live = None
token = os.environ[KEY]
if not token and live:
    token = live.get("mcpServers", {}).get("playwright", {}).get("env", {}).get(KEY)
playwright = doc["mcpServers"].get("playwright", {})
if token and playwright.get("enabled", True):
    playwright.setdefault("env", {})[KEY] = token
if os.path.islink(dst):
    os.unlink(dst)
if os.path.exists(dst):
    if live == doc:
        print("  ok: mcp.json")
        sys.exit()
    bak, n = dst + ".bak", 1
    while os.path.exists(bak):
        bak, n = f"{dst}.bak.{n}", n + 1
    os.replace(dst, bak)
    os.chmod(bak, 0o600)
    print(f"  прежний mcp.json -> {bak}")
with open(os.open(dst, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as f:
    f.write(json.dumps(doc, ensure_ascii=False, indent=2) + "\n")
print("  mcp.json записан")
PYEOF

  # Память проектов, чей главный воркtree лежит в $CLAUDE_PROJECTS (если задана).
  # Остальные проекты не трогаем — памяти у них нет.
  if [[ -n "$PROJECTS" && -d "$DATA/memory" ]]; then
    local mem_dir proj_name main_worktree
    for mem_dir in "$DATA/memory"/*/; do
      [[ -d "$mem_dir" ]] || continue
      proj_name="$(basename "$mem_dir")"
      [[ "$proj_name" == _* ]] && continue
      main_worktree="$PROJECTS/$proj_name"
      [[ -d "$main_worktree" ]] || continue
      link_one "${mem_dir%/}" "$HOME/.claude/projects/$(memory_key "$main_worktree")/memory"
    done
  fi
}

# ~/… вместо $HOME/… — так пути в данных переносимы между машинами с разным $HOME.
home_form() {
  local path="$1"
  if [[ "$path" == "$HOME"/* ]]; then
    echo "~${path#"$HOME"}"
  else
    echo "$path"
  fi
}

# Подстановки в скопированном файле или каталоге. Без sed -i: у BSD и GNU sed он несовместим.
fill_placeholders() {
  local path="$1" proj_name="$2" data_root tooling_root today f
  data_root="$(home_form "$DATA")"
  tooling_root="$(home_form "$ROOT")"
  today="$(date +%F)"
  { grep -rlE '<Project>|<DataRoot>|<ToolingRoot>|<Today>' "$path" || true; } | while IFS= read -r f; do
    sed -e "s|<Project>|$proj_name|g" -e "s|<DataRoot>|$data_root|g" \
      -e "s|<ToolingRoot>|$tooling_root|g" -e "s|<Today>|$today|g" "$f" >"$f.tmp"
    cat "$f.tmp" >"$f" && rm "$f.tmp"
  done
}

# Данные проекта — копия (не симлинк) projects/_template/<язык>: проект специализирует её у
# себя. Копируется только то, чего ещё нет, — повторный --init ничего не затирает. У проекта,
# заведённого claude-tooling, контекст-файл называется CLAUDE.md: AGENTS.md рядом не создаём,
# иначе он перекроет заполненный. Подстановки: <Project>, <DataRoot>, <ToolingRoot>, <Today>.
init_project() {
  local proj_name="$1" proj_dir="$2"
  local tpl="$ROOT/projects/_template/$TOOLING_LANG"
  local item name
  mkdir -p "$proj_dir"
  echo "Данные проекта '$proj_name' из шаблона ($TOOLING_LANG):"
  for item in "$tpl"/*; do
    name="$(basename "$item")"
    if [[ "$name" == AGENTS.md && -e "$proj_dir/CLAUDE.md" ]]; then
      echo "  ok: $proj_dir/CLAUDE.md (вместо AGENTS.md)"
      continue
    fi
    if [[ -e "$proj_dir/$name" ]]; then
      echo "  ok: $proj_dir/$name"
      continue
    fi
    cp -R "$item" "$proj_dir/$name"
    fill_placeholders "$proj_dir/$name" "$proj_name"
    echo "  создано: $proj_dir/$name"
  done
  mkdir -p "$proj_dir/wiki/pages"
}

# Один элемент стека в данные проекта. Нет такого — копия; есть нетронутая копия общего
# шаблона — заменяем; есть своя или уже подогнанная — оставляем, решает пользователь.
install_item() {
  local src="$1" rel="$2" proj_name="$3" proj_dir="$4"
  local dst="$proj_dir/$rel" common="$ROOT/projects/_template/$TOOLING_LANG/$rel" tmp verb="создано"
  tmp="$(mktemp -d)"
  if [[ "$rel" == agents-pi/* ]]; then
    materialize_agent "$src" "$tmp/new"
  else
    cp -R "$src" "$tmp/new"
  fi
  fill_placeholders "$tmp/new" "$proj_name"
  if [[ -e "$dst" ]]; then
    if [[ -e "$common" ]]; then
      cp -R "$common" "$tmp/common"
      fill_placeholders "$tmp/common" "$proj_name"
    fi
    if diff -rq "$tmp/new" "$dst" >/dev/null; then
      echo "  ok: $dst"
      rm -rf "$tmp"
      return
    elif [[ -e "$tmp/common" ]] && diff -rq "$tmp/common" "$dst" >/dev/null; then
      rm -rf "$dst"
      verb="заменён общий шаблон"
    else
      echo "  оставлен (отличается от стека): $dst <> $src"
      rm -rf "$tmp"
      return
    fi
  fi
  mkdir -p "$(dirname "$dst")"
  cp -R "$tmp/new" "$dst"
  rm -rf "$tmp"
  echo "  $verb: $dst"
}

# Слой стека: projects/_stacks/<стек>/<язык> тулинга и $DATA/stacks/<стек>. Имена проверяются
# до копирования: опечатка не оставляет проект наполовину установленным.
install_stack() {
  local stack="$1" proj_name="$2" proj_dir="$3"
  shift 3
  local root src kind name want found
  local roots=() picked=()
  for root in "$DATA/stacks/$stack" "$ROOT/projects/_stacks/$stack/$TOOLING_LANG"; do
    [[ -n "$stack" && -d "$root" ]] && roots+=("$root")
  done
  if [[ ${#roots[@]} -eq 0 ]]; then
    echo "link.sh: нет стека '$stack' ни в $ROOT/projects/_stacks, ни в $DATA/stacks" >&2
    exit 1
  fi
  for want in "${@:-*}"; do
    found=""
    for root in "${roots[@]}"; do
      for kind in skills-pi agents-pi scripts; do
        for src in "$root/$kind"/*; do
          [[ -e "$src" ]] || continue
          name="$(basename "$src")"
          [[ "$want" == "*" || "${name%.*}" == "$want" || "$name" == "$want" ]] || continue
          found=1
          picked+=("$kind/$name|$src")
        done
      done
    done
    if [[ -z "$found" ]]; then
      echo "link.sh: в стеке '$stack' нет '$want'" >&2
      exit 1
    fi
  done
  echo "Стек '$stack' в данные проекта '$proj_name':"
  local item seen="|"
  for item in "${picked[@]}"; do
    name="${item%%|*}"
    [[ "$seen" == *"|$name|"* ]] && continue
    seen="$seen$name|"
    install_item "${item#*|}" "$name" "$proj_name" "$proj_dir"
  done
}

link_worktree() {
  local worktree="$1" mode="${2:-}" stack="${3:-}"
  shift "$(($# < 3 ? $# : 3))"
  worktree="$(cd "$worktree" && pwd)"

  local main_worktree
  main_worktree="$(git -C "$worktree" worktree list --porcelain | awk '/^worktree /{sub(/^worktree /, ""); print; exit}')"
  if [[ -z "$main_worktree" ]]; then
    echo "link.sh: не удалось определить главный воркtree для $worktree" >&2
    exit 1
  fi

  local proj_name proj_dir settings
  proj_name="$(basename "$main_worktree")"
  proj_dir="$DATA/projects/$proj_name"
  settings="$proj_dir/pi-settings.json"
  if [[ "$mode" == init ]]; then
    init_project "$proj_name" "$proj_dir"
  elif [[ ! -f "$settings" ]]; then
    echo "link.sh: у проекта '$proj_name' нет $settings (завести из шаблона: link.sh --init $worktree)" >&2
    exit 1
  fi

  [[ "$mode" == stack ]] && install_stack "$stack" "$proj_name" "$proj_dir" "$@"

  echo "Симлинки pi в $worktree (проект: $proj_name):"
  # Контекст-файл проекта, который pi читает из воркtree. Родное имя pi — AGENTS.md: есть он
  # в данных — линкуем его в <воркtree>/AGENTS.md (pi берёт его раньше CLAUDE.md); нет —
  # CLAUDE.md данных в <воркtree>/CLAUDE.md (проекты, общие с claude-tooling). Путь,
  # который проект держит в git, не трогаем: симлинк поверх него git видит как правку.
  local ctx
  for ctx in AGENTS.md CLAUDE.md; do
    [[ -f "$proj_dir/$ctx" ]] || continue
    if [[ -n "$(git -C "$worktree" ls-files -- "$ctx" 2>/dev/null)" ]]; then
      echo "  $ctx в git проекта — не линкую: $worktree/$ctx"
    else
      link_one "$proj_dir/$ctx" "$worktree/$ctx"
      ensure_excluded "$worktree" "$ctx"
    fi
    break
  done
  link_one "$settings" "$worktree/.pi/settings.json"
  ensure_excluded "$worktree" ".pi/settings.json"
  # Проектный MCP: если есть .mcp.json (формат Claude Code, файл не трогаем) —
  # линкуем его в .pi/mcp.json рилейтивом; иначе mcp-project.json из обвязки проекта.
  if [[ -f "$worktree/.mcp.json" ]]; then
    if [[ -L "$worktree/.pi/mcp.json" && "$(readlink "$worktree/.pi/mcp.json")" == "../.mcp.json" ]]; then
      echo "  ok: .pi/mcp.json"
    else
      mkdir -p "$worktree/.pi"
      ln -sfn ../.mcp.json "$worktree/.pi/mcp.json"
      echo "  link: .pi/mcp.json -> ../.mcp.json"
    fi
  elif [[ -f "$proj_dir/mcp-project.json" ]]; then
    link_one "$proj_dir/mcp-project.json" "$worktree/.pi/mcp.json"
  fi
  ensure_excluded "$worktree" ".pi/mcp.json"
  # Проектные pi-агенты — заводятся руками в данных, шаблона у них нет;
  # агент с именем глобального перекрывает его.
  if [[ -d "$proj_dir/agents-pi" ]]; then
    link_one "$proj_dir/agents-pi" "$worktree/.pi/agents"
    ensure_excluded "$worktree" ".pi/agents"
  fi
  # Проектные pi-скиллы: pi-subagents (@tintinweb) preload'ит скиллы агентов из
  # .pi/skills и отвергает симлинк-каталоги (Dirent с lstat-семантикой). Поэтому —
  # реальный каталог .pi/skills с плоскими симлинками на SKILL.md каждого скилла
  # (плоский <имя>.md — поддерживаемая раскладка; симлинк-файл читается).
  if [[ -d "$proj_dir/skills-pi" ]]; then
    mkdir -p "$worktree/.pi/skills"
    local skill
    for skill in "$proj_dir/skills-pi"/*/SKILL.md; do
      [[ -f "$skill" ]] || continue
      ln -sfn "$skill" "$worktree/.pi/skills/$(basename "$(dirname "$skill")").md"
    done
    ensure_excluded "$worktree" ".pi/skills"
    echo "  skills: .pi/skills ($(ls "$worktree/.pi/skills" | wc -l | tr -d ' ') шт)"
  fi
  # tmp-каталог тяжёлых доказательств оркестрации (скриншоты, логи сборки).
  ensure_excluded "$worktree" ".ai-tmp"
}

case "${1:-}" in
  --home)
    link_home
    ;;
  --init)
    [[ -n "${2:-}" ]] || { echo "Использование: link.sh --init <путь-к-воркtree>" >&2; exit 1; }
    link_worktree "$2" init
    ;;
  --stack)
    [[ -n "${3:-}" ]] || { echo "Использование: link.sh --stack <стек> <путь-к-воркtree> [имя…]" >&2; exit 1; }
    link_worktree "$3" stack "$2" "${@:4}"
    ;;
  "")
    echo "Использование: link.sh --home | link.sh [--init] <путь-к-воркtree> | link.sh --stack <стек> <путь-к-воркtree> [имя…]" >&2
    exit 1
    ;;
  *)
    link_worktree "$1"
    ;;
esac
