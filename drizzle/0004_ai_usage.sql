CREATE TABLE "ai_usage" (
	"day" text NOT NULL,
	"user_id" text NOT NULL,
	"calls" integer NOT NULL,
	CONSTRAINT "ai_usage_day_user_id_pk" PRIMARY KEY("day","user_id")
);
