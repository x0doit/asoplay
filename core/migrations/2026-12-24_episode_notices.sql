-- AsoPlay — proprietary. (c) Chepela Daniel Maximovich (x0doit, https://crazydev.pro/).
-- All rights reserved. See /COPYRIGHT for full terms.
--
-- Уведомления «Вышла N-я серия «…»» (core/functions/new_episodes.py): что о каждом тайтле уже сказали людям и когда
-- спрашивать источник снова. Применить до выкладки кода: без таблицы круг остановится на первом же тайтле, без
-- индекса выбор получателей читал бы все списки. Таблица и индекс только добавляются — прежнему коду не мешают.
-- Idempotent — safe to run again, after the earlier migrations. Годится и для MariaDB 10.11 (сервер), и для MySQL 8.
--
-- Apply with:
--     mysql -u root AnimeSocial < core/migrations/2026-12-24_episode_notices.sql

SET NAMES utf8mb4;

--
-- aviev_episode_notices — одна строка на тайтл, который у кого-то в «Смотрю»:
--   episode    — наибольший целый номер серии у источника, о котором уже сказали; первый взгляд запоминает номер
--                без рассылки, 0 — тайтла у источника ещё нет;
--   pending    — найден больший номер, рассылка не закончена (found_at — когда найден: через 6 часов её бросают);
--   due_at     — выход следующей серии по Shikimori: до него источник не спрашивают;
--   checked_at — последний опрос источника, videos — сколько видео было в его списке (большой список — реже);
--   sent_at    — последняя законченная рассылка.
--
CREATE TABLE IF NOT EXISTS `aviev_episode_notices` (
    `mal_id`      INT UNSIGNED       NOT NULL,
    `episode`     SMALLINT UNSIGNED  NOT NULL DEFAULT 0,
    `pending`     SMALLINT UNSIGNED  NULL,
    `found_at`    DATETIME           NULL,
    `due_at`      DATETIME           NULL,
    `checked_at`  DATETIME           NULL,
    `videos`      SMALLINT UNSIGNED  NOT NULL DEFAULT 0,
    `sent_at`     DATETIME           NULL,
    PRIMARY KEY (`mal_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

--
-- aviev_user_lists: ix_lists_title — кто смотрит тайтл (круг и получатели); прежние индексы начинаются с user_id.
--
SET @db := DATABASE();

SET @q := IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'aviev_user_lists' AND INDEX_NAME = 'ix_lists_title') = 0,
    'ALTER TABLE `aviev_user_lists` ADD KEY `ix_lists_title` (`mal_id`, `status`)', 'DO 0');
PREPARE st FROM @q; EXECUTE st; DEALLOCATE PREPARE st;
