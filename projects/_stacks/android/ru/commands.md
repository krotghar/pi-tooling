# Заготовка раздела Commands для Android

Впиши в `AGENTS.md` проекта с реальными именами. `Debug` замени на вариант проекта (`BetaDebug`,
`FreeDebug`…): он складывается из `productFlavors` и `buildTypes` в `build.gradle*`. Flavor'ов несколько —
спроси, какой основной. Модуль без Android-плагина — задачи `compileKotlin` и `test`. Нет `gradlew` — спроси, чем
собирают. Команды неподключённых инструментов убери.

```bash
# компиляция одного модуля
./gradlew :<модуль>:compileDebugKotlin
# тесты одного модуля
./gradlew :<модуль>:testDebugUnitTest
# один класс
./gradlew :<модуль>:testDebugUnitTest --tests "<пакет>.<Класс>"
# все тесты: с flavor'ами — testFreeDebugUnitTest и т. п.; просто test прогонит ещё и release
./gradlew testDebugUnitTest
# контрольный прогон после правок: без него Gradle может отдать прошлый результат
./gradlew :<модуль>:testDebugUnitTest --rerun
# линт — что подключено в проекте
./gradlew detekt
./gradlew ktlintCheck
./gradlew :<модуль>:lintDebug
# покрытие: Kover; у JaCoCo имя задачи задаёт проект
./gradlew :<модуль>:koverHtmlReport
# сборка и установка
./gradlew :app:assembleDebug
adb -s <serial> install -r <путь к APK>
# запуск и наблюдение
adb -s <serial> shell am start -W -n <applicationId>/<Activity>
adb -s <serial> exec-out screencap -p > <файл>.png
adb -s <serial> logcat -d --pid="$(adb -s <serial> shell pidof <applicationId>)"
```

Отчёты: тесты — `<модуль>/build/reports/tests/<задача>/index.html`, XML —
`<модуль>/build/test-results/<задача>/`; detekt — `<модуль>/build/reports/detekt/`; Android Lint —
`<модуль>/build/reports/lint-results-<вариант>.html`.
