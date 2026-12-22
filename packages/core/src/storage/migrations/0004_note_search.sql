CREATE TABLE `note_tag` (
	`path` text NOT NULL,
	`tag` text NOT NULL,
	PRIMARY KEY(`path`, `tag`)
);
--> statement-breakpoint
CREATE INDEX `note_tag_tag` ON `note_tag` (`tag`);--> statement-breakpoint
CREATE TABLE `note_text` (
	`id` integer PRIMARY KEY NOT NULL,
	`path` text NOT NULL,
	`title` text NOT NULL,
	`folder` text NOT NULL,
	`body` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `note_text_path_unique` ON `note_text` (`path`);--> statement-breakpoint
CREATE VIRTUAL TABLE `note_search` USING fts5(
	`title`,
	`folder`,
	`body`,
	content = 'note_text',
	content_rowid = 'id',
	tokenize = 'unicode61 remove_diacritics 2'
);
--> statement-breakpoint
CREATE TRIGGER `note_text_inserted` AFTER INSERT ON `note_text` BEGIN
	INSERT INTO `note_search` (`rowid`, `title`, `folder`, `body`) VALUES (new.`id`, new.`title`, new.`folder`, new.`body`);
END;
--> statement-breakpoint
CREATE TRIGGER `note_text_deleted` AFTER DELETE ON `note_text` BEGIN
	INSERT INTO `note_search` (`note_search`, `rowid`, `title`, `folder`, `body`) VALUES ('delete', old.`id`, old.`title`, old.`folder`, old.`body`);
END;
--> statement-breakpoint
CREATE TRIGGER `note_text_updated` AFTER UPDATE ON `note_text` BEGIN
	INSERT INTO `note_search` (`note_search`, `rowid`, `title`, `folder`, `body`) VALUES ('delete', old.`id`, old.`title`, old.`folder`, old.`body`);
	INSERT INTO `note_search` (`rowid`, `title`, `folder`, `body`) VALUES (new.`id`, new.`title`, new.`folder`, new.`body`);
END;
--> statement-breakpoint
-- The note index read the files for their links only: forgetting what it read makes it read every note again, for
-- their tags and text, the next time it is used.
DELETE FROM `note_link`;
--> statement-breakpoint
DELETE FROM `note_link_file`;
