CREATE TABLE `sync_item` (
	`item_id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`content_key_id` text NOT NULL,
	`name` text NOT NULL,
	`body` text NOT NULL,
	`trashed_at` integer,
	`revision` text,
	`base_name` text,
	`base_body` text,
	`pending` integer DEFAULT 0 NOT NULL,
	`changed_at` integer NOT NULL,
	`rejection` text,
	`failure` text
);
