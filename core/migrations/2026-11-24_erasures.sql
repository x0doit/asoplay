-- AsoPlay — proprietary. (c) Chepela Daniel Maximovich (x0doit, https://crazydev.pro/).
-- All rights reserved. See /COPYRIGHT for full terms.
--
-- Стирание тех, кого Anime Social удалила насовсем (core/functions/erasures.py, clients.md §18). Применить до
-- выкладки кода: без aviev_cursors проход стирания встанет на первом же человеке (откат, повтор по каждому поводу), а
-- без NULL в aviev_reports.user_id его жалобы не останутся без автора. Idempotent — safe to run again, after the
-- earlier migrations. Годится и для MariaDB 10.11 (сервер), и для MySQL 8.
--
-- Apply with:
--     mysql -u root AnimeSocial < core/migrations/2026-11-24_erasures.sql

SET NAMES utf8mb4;

--
-- aviev_cursors — курсоры списков соцсети: name — чей (erasures — GET /clients/erasures), value — id последней
-- обработанной записи; только растёт.
--
CREATE TABLE IF NOT EXISTS `aviev_cursors` (
    `name`        VARCHAR(64)     NOT NULL,
    `value`       BIGINT UNSIGNED NOT NULL DEFAULT 0,
    `updated_at`  DATETIME        NULL,
    PRIMARY KEY (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

--
-- aviev_reports.user_id — NULL, когда автор жалобы стёрт насовсем: жалоба остаётся без автора («СС-44.11»).
--
SET @db := DATABASE();

SET @q := IF((SELECT IS_NULLABLE FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'aviev_reports' AND COLUMN_NAME = 'user_id') = 'NO',
    'ALTER TABLE `aviev_reports` MODIFY `user_id` INT UNSIGNED NULL', 'DO 0');
PREPARE st FROM @q; EXECUTE st; DEALLOCATE PREPARE st;
