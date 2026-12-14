# armat-

Рабочее пространство для создания AI-видео (TikTok, 9:16) с помощью [HyperFrames](https://github.com/heygen-com/hyperframes).

## Стиль «Чёрная хроника»

- **[`STYLE_CHRONICLE.md`](STYLE_CHRONICLE.md)** — замеры референса и правила: сетка, шрифты, темп, вставки, звук, QA.
- **[`toolkit/chronicle/`](toolkit/chronicle/EDIT_SCHEMA.md)** — генератор `build.mjs` и схема `edit.json`.
- **`toolkit/scripts/find_media.py`** — поиск и загрузка фото/видео (Pexels, Wikimedia Commons, Openverse) с листом превью и лицензиями.
- **`toolkit/scripts/make_map.py`** — спутниковый глобус: страны залиты флагами, обводка, позиции подписей и городов.
- **`toolkit/scripts/make_bed.py`** — временная музыкальная подложка под спектр референса (пока нет своей музыки).
- **`toolkit/chronicle/assets/sfx/`** — встроенные звуки (Pixabay); **`toolkit/library/emoji/`** — кэш векторных эмодзи Noto.

## Монтажная система «Garage Doodle»

- **[`EDITING_BIBLE.md`](EDITING_BIBLE.md)** — стиль-гайд: структура ролика, сетка кадра, типографика и цвет,
  рассказчик, темп, каталог приёмов, схемы, работа с фото, звук, синхронизация, QA.
- **[`docs/reference-analysis.md`](docs/reference-analysis.md)** — покадровый разбор пяти референсов.
- **[`toolkit/`](toolkit/README.md)** — конвейер: материалы → тайминги слов → `edit.json` → HyperFrames → MP4 → QA.

## Что настроено

- **HyperFrames CLI** `0.9.103` (через `npx`, без глобальной установки). Требуется Node.js 22+ и FFmpeg.
- **9 официальных навыков** из `heygen-com/hyperframes` в `.agents/skills/` (для Claude Code подключены через симлинки в `.claude/skills/`):
  `hyperframes`, `hyperframes-cli`, `hyperframes-registry`, `media-use`, `reverse-any-video`,
  `slideshow`, `style-sampling`, `remotion-to-hyperframes`, `figma`. Версии зафиксированы в `skills-lock.json`.
- **`test-video-9x16/`** — тестовая композиция 1080×1920, 5 секунд.

## Как пользоваться

```bash
cd test-video-9x16
npm run check     # проверить композицию
npm run dev       # превью в браузере
npm run render    # рендер в MP4 (папка renders/)
```

Новый проект в вертикальном формате:

```bash
npx hyperframes@0.9.103 init my-video --resolution portrait
```

Обновить навыки: `npx skills add heygen-com/hyperframes --all -a claude-code -y`.

Готовые видео (`renders/`, `*.mp4`) не коммитятся.
