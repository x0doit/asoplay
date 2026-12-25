-- AsoPlay — proprietary. (c) Chepela Daniel Maximovich (x0doit, https://crazydev.pro/).
-- All rights reserved. See /COPYRIGHT for full terms.
--
-- Пропуск опенинга, свой поиск по звуку: отпечатки серий, края, поправки зрителей, очередь и трафик закачки
-- (core/functions/skip_store.py, skip_queue.py, skip_traffic.py; фоновая задача — core/modules/skip/). Применить до
-- выкладки кода: без aviev_skip_fixes встанет проход стирания, а при включённом в панели поиске /src/skip ответит
-- ошибкой и задача будет писать её в журнал на каждом круге. Таблицы только добавляются — прежнему коду не мешают.
-- Idempotent — safe to run again, after the earlier migrations.
-- Годится и для MariaDB 10.11 (сервер), и для MySQL 8.
--
-- Apply with:
--     mysql -u root AnimeSocial < core/migrations/2026-12-25_skip.sql

SET NAMES utf8mb4;

-- Группа — (mal_id, kind, dub): тайтл MAL, вид плеера (cvh, kodik) и озвучка — имя после source_filters.norm_dub_name,
-- до 128 знаков. episode — номер серии у источника. Времена краёв — десятые доли секунды файла серии, времена
-- отпечатков — миллисекунды.

--
-- aviev_skip_prints — отпечатки серии (сырые 32-битные числа Chromaprint): head — начало файла длиной head_ms, tail —
-- конец с tail_ms (оба NULL — окна конца нет); duration_ms — длина файла; used_at — последний пересчёт краёв с этой
-- серией (уборка — не использованные 90 дней).
--
CREATE TABLE IF NOT EXISTS `aviev_skip_prints` (
    `mal_id`      INT UNSIGNED       NOT NULL,
    `kind`        VARCHAR(8)         NOT NULL,
    `dub`         VARCHAR(128)       NOT NULL,
    `episode`     SMALLINT UNSIGNED  NOT NULL,
    `duration_ms` INT UNSIGNED       NOT NULL,
    `head_ms`     INT UNSIGNED       NOT NULL,
    `tail_ms`     INT UNSIGNED       NULL,
    `head`        MEDIUMBLOB         NOT NULL,
    `tail`        MEDIUMBLOB         NULL,
    `created_at`  DATETIME           NOT NULL,
    `used_at`     DATETIME           NOT NULL,
    PRIMARY KEY (`mal_id`, `kind`, `dub`, `episode`),
    KEY `ix_skip_prints_used` (`used_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

--
-- aviev_skip_times — края серии зрителю, уже с запасом: op_start и op_end — опенинг, ed_start — начало эндинга (NULL —
-- края нет). op_from и ed_from — откуда край: audio — свой поиск по звуку, people и admin — поправки (второй выпуск);
-- свой поиск края людей и админа не переписывает. duration — длина файла при поиске; rechecked — пересчёт по другой
-- длине у страницы уже назначен (раз на серию); details — края до запаса и голоса соседей, короткий JSON для разбора.
--
CREATE TABLE IF NOT EXISTS `aviev_skip_times` (
    `mal_id`      INT UNSIGNED       NOT NULL,
    `kind`        VARCHAR(8)         NOT NULL,
    `dub`         VARCHAR(128)       NOT NULL,
    `episode`     SMALLINT UNSIGNED  NOT NULL,
    `duration`    INT UNSIGNED       NOT NULL,
    `op_start`    INT UNSIGNED       NULL,
    `op_end`      INT UNSIGNED       NULL,
    `ed_start`    INT UNSIGNED       NULL,
    `op_from`     VARCHAR(8)         NULL,
    `ed_from`     VARCHAR(8)         NULL,
    `rechecked`   TINYINT(1)         NOT NULL DEFAULT 0,
    `details`     VARCHAR(500)       NULL,
    `updated_at`  DATETIME           NOT NULL,
    PRIMARY KEY (`mal_id`, `kind`, `dub`, `episode`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

--
-- aviev_skip_fixes — поправки зрителей («Неточно?», второй выпуск): край edge (op_start, op_end, ed_start) серии —
-- value; последняя поправка человека на край заменяет прежнюю. Стирание — по user_id (core/functions/erasure_rules.py).
--
CREATE TABLE IF NOT EXISTS `aviev_skip_fixes` (
    `user_id`     INT UNSIGNED       NOT NULL,
    `mal_id`      INT UNSIGNED       NOT NULL,
    `kind`        VARCHAR(8)         NOT NULL,
    `dub`         VARCHAR(128)       NOT NULL,
    `episode`     SMALLINT UNSIGNED  NOT NULL,
    `edge`        VARCHAR(8)         NOT NULL,
    `value`       INT UNSIGNED       NOT NULL,
    `created_at`  DATETIME           NOT NULL,
    PRIMARY KEY (`user_id`, `mal_id`, `kind`, `dub`, `episode`, `edge`),
    KEY `ix_skip_fixes_episode` (`mal_id`, `kind`, `dub`, `episode`, `edge`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

--
-- aviev_skip_queue — серии, которым нужны звук или пересчёт. night — только ночью (00:30–05:00 UTC); reason — откуда:
-- page — страница спросила, next — следующая за ней, near — соседи, new — новая серия тайтла из «Смотрю», length —
-- у страницы другая длина файла. tries — неудачные попытки (брошенная — 255: строка не даёт поставить серию снова до
-- уборки), next_at — раньше не брать.
--
CREATE TABLE IF NOT EXISTS `aviev_skip_queue` (
    `mal_id`      INT UNSIGNED       NOT NULL,
    `kind`        VARCHAR(8)         NOT NULL,
    `dub`         VARCHAR(128)       NOT NULL,
    `episode`     SMALLINT UNSIGNED  NOT NULL,
    `night`       TINYINT(1)         NOT NULL DEFAULT 0,
    `reason`      VARCHAR(8)         NOT NULL,
    `tries`       TINYINT UNSIGNED   NOT NULL DEFAULT 0,
    `next_at`     DATETIME           NULL,
    `created_at`  DATETIME           NOT NULL,
    PRIMARY KEY (`mal_id`, `kind`, `dub`, `episode`),
    KEY `ix_skip_queue_pick` (`tries`, `night`, `created_at`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

--
-- aviev_skip_traffic — байты закачки звука по окнам: day — дата окна (UTC; ночь 00:30–05:00 — того же числа, день —
-- до 00:30 следующего), part — day или night. Пределы и сумма за месяц — core/functions/skip_traffic.py.
--
CREATE TABLE IF NOT EXISTS `aviev_skip_traffic` (
    `day`         DATE               NOT NULL,
    `part`        VARCHAR(5)         NOT NULL,
    `bytes`       BIGINT UNSIGNED    NOT NULL DEFAULT 0,
    PRIMARY KEY (`day`, `part`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
