CREATE TABLE `calendar_feed` (
	`subscription_id` text PRIMARY KEY NOT NULL,
	`feed` text,
	`refreshed_at` integer,
	`failed_at` integer,
	`failure` text
);
