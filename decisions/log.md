# Журнал решений — хронология

Append-only, новые записи в конец.

## [2026-12-22] public-tooling | тулинг стал самостоятельным и нейтральным
Не требует claude-tooling, личное вынесено в данные, `/skill:orchestrate` и `/check` переписаны под
`@tintinweb/pi-subagents`, добавлены `executor`, `device-checker`, `finish-task`.

## [2026-12-22] public-tooling | убрана команда-дубль `/orchestrate`
Остаётся `/skill:orchestrate` (решение 10).

## [2026-12-22] public-tooling | `orchestrate` вызывается и моделью
Снят `disable-model-invocation`, полный путь при самостоятельном вызове — по согласию (решение 11).

## [2026-12-22] public-tooling | слои под стек, первый — Android
`link.sh --stack`, `projects/_stacks/android`, скилл `review-rules`, шаг со стеком в `onboard-project`;
`architect` и `cleanup-branches` в общем шаблоне (решения 12–15).

## [2026-12-22] public-tooling | провайдер LLM любой
INSTALL: `/login` или свой адрес с любым протоколом; README: какая нужна модель (решение 16).
