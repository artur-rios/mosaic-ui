CREATE TABLE `note_link` (
	`from_path` text NOT NULL,
	`position` integer NOT NULL,
	`to_target` text NOT NULL,
	`subpath` text,
	`embed` integer NOT NULL,
	`target_name` text NOT NULL,
	`to_path` text,
	PRIMARY KEY(`from_path`, `position`)
);
--> statement-breakpoint
CREATE INDEX `note_link_to_path` ON `note_link` (`to_path`);--> statement-breakpoint
CREATE INDEX `note_link_target_name` ON `note_link` (`target_name`);--> statement-breakpoint
CREATE TABLE `note_link_file` (
	`path` text PRIMARY KEY NOT NULL,
	`size` integer NOT NULL,
	`modified_at` integer NOT NULL
);
