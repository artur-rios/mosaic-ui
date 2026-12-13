CREATE TABLE `unreadable_file` (
	`path` text PRIMARY KEY NOT NULL,
	`reason` text NOT NULL,
	`failed_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `vault_file` ADD `size` integer;