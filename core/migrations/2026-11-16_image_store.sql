-- AsoPlay — proprietary. (c) Chepela Daniel Maximovich (x0doit, https://crazydev.pro/).
-- All rights reserved. See /COPYRIGHT for full terms.
--
-- Хранилище картинок /proxy/img: файл на диске на каждый адрес, строка о нём здесь.
-- Idempotent — safe to run again, after the earlier migrations.
--
-- Apply with:
--     mysql -u root AnimeSocial < core/migrations/2026-11-16_image_store.sql

SET NAMES utf8mb4;

--
-- aviev_image_store — картинки хранилища (core/classes/image_store.py): img_key — sha256 приведённого адреса и имя
--                     файла, type — тип по сигнатуре байтов, bytes — размер файла. mal_id и kind (poster, banner,
--                     character, other) знает наполнение (core/functions/image_fill.py); картинка, скачанная при
--                     показе, — other без тайтла. shown_at — когда её последний раз брали: раз в 10 минут одной
--                     вставкой; кого 90 дней не брали — удаляются, сверх 20 ГиБ — первыми самые давние.
--
CREATE TABLE IF NOT EXISTS `aviev_image_store` (
    `img_key`     CHAR(64)      NOT NULL,
    `url`         VARCHAR(1000) NOT NULL,
    `type`        VARCHAR(16)   NOT NULL,
    `bytes`       INT UNSIGNED  NOT NULL,
    `mal_id`      INT UNSIGNED  NULL,
    `kind`        VARCHAR(12)   NOT NULL DEFAULT 'other',
    `fetched_at`  DATETIME      NOT NULL,
    `shown_at`    DATETIME      NOT NULL,
    PRIMARY KEY (`img_key`),
    KEY `idx_shown` (`shown_at`),
    KEY `idx_mal` (`mal_id`, `kind`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

--
-- aviev_image_titles — тайтлы, наполненные заранее (core/functions/image_fill.py): отметка ставится, когда ответили
--                      каталог и AniList и каждая картинка тайтла скачана, уже лежала или окончательно не отдаётся.
--                      Уборка и «удалить картинки тайтла» отметку не трогают: ночь такой тайтл не возвращает, показ
--                      скачает картинку сам. Новый постер (poster_url не тот) — тайтл наполняется снова.
--
CREATE TABLE IF NOT EXISTS `aviev_image_titles` (
    `mal_id`      INT UNSIGNED  NOT NULL,
    `poster_url`  VARCHAR(500)  NOT NULL,
    `filled_at`   DATETIME      NOT NULL,
    PRIMARY KEY (`mal_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
