# Стек Android

Инструкция для агента, который подключает проект (`onboard-project`). В проект не копируется.

## Признаки

В `build.gradle*` или `gradle/libs.versions.toml` есть плагин `com.android.application` или
`com.android.library`, в модулях — `AndroidManifest.xml`. Kotlin Multiplatform с Android-таргетом тоже
подходит, но скажи пользователю, что правила рассчитаны на Android-часть.

## Что есть

| Имя | Зачем | Когда предлагать |
|---|---|---|
| `unit-tests` | стандарты тестов: JUnit, MockK, корутины, Flow, покрытие; вместо общего скилла | есть `src/test` или тесты планируются |
| `review-rules` | правила ревью: Compose, состояние экрана, корутины, Kotlin; их берут `reviewer` и `diff-review` | всегда |
| `compose-refactor` | перевод экрана с XML на Compose без регрессий | в проекте есть и Compose, и `res/layout` |
| `unit-test-writer` | агент: пишет тесты и сам доводит до зелёного | есть `src/test`; ставь вместе с `unit-tests` |

## Что подогнать

Правь копии в данных проекта, не этот каталог. Только то, что видно в файлах; чего не нашёл — спроси
или оставь общую формулировку. Раздел про библиотеку, которой в проекте нет, убери; общие правила (R8,
анимации) оставь.

- **Commands** в `AGENTS.md` проекта — по заготовке `commands.md` рядом: реальные модули, flavor'ы и
  build type, есть ли detekt, ktlint, Android Lint, Kover или JaCoCo.
- **`unit-tests`, раздел 1** — версия JUnit, библиотека моков, Turbine, kotest, общие базовые классы и
  правила инициализации. Источник — `libs.versions.toml`, convention-плагины и два-три соседних теста.
  - Нет kotest-property или Kover — убери разделы 6 и 7.
  - Библиотека другая — поправь ещё `description` и разделы 3, 5, 8 по таблице ниже.
  - Соседние тесты иначе названы или размечены (нет `WHEN … EXPECT …`, блоков, `expected`/`actual`) — это
    решает пользователь: спроси, оставить стиль проекта или вводить этот. До ответа — стиль проекта.
- **`review-rules`** — DI, способ хранить состояние экрана, принятый стиль Kotlin из `AGENTS.md`,
  `.editorconfig` и конфига detekt.
- **`compose-refactor`** — базовые классы экрана и ViewModel, DI, навигация, фича-флаги, модуль
  дизайн-системы. Найди один готовый экран на Compose и впиши его как образец. Нет такого — так и напиши.
- **`unit-test-writer`** — обычно ничего: команды он берёт из `AGENTS.md`.

| В скилле | JUnit 4 | | В скилле | Mockito-Kotlin |
|---|---|---|---|---|
| `@BeforeEach`, `@AfterEach` | `@Before`, `@After` | | `@MockK`, `mockk()` | `@Mock`, `mock()` |
| `@Disabled` | `@Ignore` | | `every`, `coEvery` | `whenever` |
| extension JUnit | `@get:Rule` | | `verify(exactly = 1)` | `verify(x, times(1))` |
| правило про `@BeforeEach` на переопределённом методе | убрать | | `confirmVerified` | `verifyNoMoreInteractions` |
| | | | `ofType<T>()` | `isA<T>()` |
| | | | `mockkStatic`, `mockkObject` | `mockStatic`; для `object` — оборачивать зависимостью |
