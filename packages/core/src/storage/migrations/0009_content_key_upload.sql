CREATE TABLE `content_key_upload` (
	`key_id` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`wrapped_key` text NOT NULL,
	`created_at` integer NOT NULL
);
