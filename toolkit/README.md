# toolkit — конвейер «материалы → готовый ролик»

Реализация [`EDITING_BIBLE.md`](../EDITING_BIBLE.md) поверх HyperFrames (HTML → MP4, кадр-в-кадр детерминированно).

```
toolkit/
  build.mjs              edit.json + words.json  →  index.html + compositions/{stage,captions,narrator}.html
  EDIT_SCHEMA.md         формат монтажного плана
  scripts/
    new-video.sh         раскладывает материалы пользователя в videos/<slug>/
    make_words.sh        тайминги слов: Whisper + исправление по сценарию, иначе офлайн-выравнивание
    words.py             fix (Whisper + сценарий) / align (без ASR, ±0.15 с)
    analyze_audio.py     огибающая голоса (рот), пики SFX, паузы
    make_bg.py           генератор серого «студийного» фона (seed, опц. оттенок)
    make_sfx_kit.sh      запасной набор SFX из шума (только если пользователь не дал свои)
    qa.sh                проверка готового MP4 + контакт-лист
  template/assets/       шрифты, фон, рассказчик (SVG), sfx-kit
  examples/demo/         smoke-тест всего конвейера (плейсхолдеры, синтетический голос)
```

## Порядок работы над новым роликом

```bash
H="node .claude/skills/hyperframes/scripts/plugin-cli.mjs"
toolkit/scripts/new-video.sh my-car /path/to/materials        # 1. разложить материалы
toolkit/scripts/make_words.sh videos/my-car en                 # 2. тайминги слов (ru для русской озвучки)
# 3. вырезать фон у фото:  (cd videos/my-car && $H remove-background assets/img/car.jpg ...)
# 4. Claude пишет videos/my-car/edit.json по Bible §11 (раскадровка по фразам)
node toolkit/build.mjs videos/my-car                           # 5. сборка (печатает отчёт: страниц, SFX/мин)
(cd videos/my-car && $H check --json)                          # 6. проверка композиции
(cd videos/my-car && $H snapshot --at 0.5,5,12,...)            # 7. посмотреть кадры, править edit.json → 5
(cd videos/my-car && $H render -o renders/my-car.mp4)          # 8. рендер (~4–5 мин на 60 с)
toolkit/scripts/qa.sh videos/my-car/renders/my-car.mp4 videos/my-car/assets/voiceover.wav   # 9. QA
```

## Заметки
- Whisper-модели качаются с `huggingface.co` — хост добавлен в сеть окружения; в этой (первой) сессии
  он ещё был закрыт, поэтому `make_words.sh` автоматически падает на офлайн-выравнивание по тексту сценария
  (средняя ошибка 0.14 с на демо). С Whisper точность выше — проверять первым делом.
- Демо: `node toolkit/build.mjs toolkit/examples/demo` — все проверки `qa.sh` проходят (PASS).
- Рендеры (`renders/`, `*.mp4`) в git не коммитятся.
