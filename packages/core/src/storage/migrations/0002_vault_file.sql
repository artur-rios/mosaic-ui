CREATE TABLE `vault_file` (
	`path` text PRIMARY KEY NOT NULL,
	`item_id` text NOT NULL,
	`modified_at` integer NOT NULL,
	`hash` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `vault_file_item_id_unique` ON `vault_file` (`item_id`);--> statement-breakpoint
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_sync_item` (
	`item_id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`content_key_id` text NOT NULL,
	`name` text NOT NULL,
	`body` text,
	`trashed_at` integer,
	`revision` text,
	`base_name` text,
	`base_body` text,
	`pending` integer DEFAULT 0 NOT NULL,
	`changed_at` integer NOT NULL,
	`rejection` text,
	`failure` text
);
--> statement-breakpoint
INSERT INTO `__new_sync_item`("item_id", "kind", "content_key_id", "name", "body", "trashed_at", "revision", "base_name", "base_body", "pending", "changed_at", "rejection", "failure") SELECT "item_id", "kind", "content_key_id", "name", "body", "trashed_at", "revision", "base_name", "base_body", "pending", "changed_at", "rejection", "failure" FROM `sync_item`;--> statement-breakpoint
DROP TABLE `sync_item`;--> statement-breakpoint
ALTER TABLE `__new_sync_item` RENAME TO `sync_item`;--> statement-breakpoint
PRAGMA foreign_keys=ON;