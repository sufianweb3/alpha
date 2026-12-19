CREATE TABLE "user_alert_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"rule_type" text NOT NULL,
	"threshold" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "app_meta" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "audit_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid,
	"action" text NOT NULL,
	"entity_type" text,
	"entity_id" text,
	"detail" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "background_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"type" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"payload" jsonb NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"max_attempts" integer DEFAULT 4 NOT NULL,
	"progress" integer DEFAULT 0 NOT NULL,
	"step" text,
	"run_after" timestamp with time zone DEFAULT now() NOT NULL,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "call_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"call_id" uuid NOT NULL,
	"seq" integer NOT NULL,
	"at_ts" bigint NOT NULL,
	"from_status" text,
	"to_status" text NOT NULL,
	"event_type" text NOT NULL,
	"detail" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "call_evidence" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"call_id" uuid NOT NULL,
	"evidence_type" text NOT NULL,
	"reference" text,
	"description" text NOT NULL,
	"data" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "call_outcomes" (
	"call_id" uuid PRIMARY KEY NOT NULL,
	"final_status" text NOT NULL,
	"outcome" jsonb NOT NULL,
	"simulated_pnl_micro" numeric(30, 0) NOT NULL,
	"simulated_roi_pct" double precision,
	"evaluated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"token_mint" text NOT NULL,
	"token_symbol" text NOT NULL,
	"token_name" text NOT NULL,
	"trigger_wallets" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"cluster_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"trigger_type" text NOT NULL,
	"trigger_label" text NOT NULL,
	"rule_version" text NOT NULL,
	"call_type" text NOT NULL,
	"created_at_ts" bigint NOT NULL,
	"first_observable_at" bigint NOT NULL,
	"market_snapshot" jsonb NOT NULL,
	"suggested_entry_range_usd" jsonb,
	"assumed_order_usd" numeric(30, 6) NOT NULL,
	"expected_slippage_bps" double precision NOT NULL,
	"expected_fees_usd" numeric(30, 6) NOT NULL,
	"risk_flags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"invalidation_condition" text NOT NULL,
	"exit_logic" text NOT NULL,
	"evaluation_horizon_hours" double precision NOT NULL,
	"confidence" text NOT NULL,
	"evidence_summary" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"profile_id" text NOT NULL,
	"profile_name" text NOT NULL,
	"profile_snapshot" jsonb NOT NULL,
	"status" text NOT NULL,
	"simulator_version" text NOT NULL,
	"data_source" text NOT NULL,
	"dedupe_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "data_coverage" (
	"wallet" text PRIMARY KEY NOT NULL,
	"coverage" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_notifications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"type" text NOT NULL,
	"title" text NOT NULL,
	"body" text NOT NULL,
	"entity_type" text,
	"entity_id" text,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"dedupe_key" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"read_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "paper_portfolios" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"name" text DEFAULT 'Default paper book' NOT NULL,
	"profile_id" text DEFAULT 'standard' NOT NULL,
	"starting_balance_micro" numeric(30, 0) NOT NULL,
	"backfill_from_ts" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "provider_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"provider" text NOT NULL,
	"endpoint" text NOT NULL,
	"ok" boolean NOT NULL,
	"status_code" integer,
	"duration_ms" integer NOT NULL,
	"error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "raw_transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chain" text DEFAULT 'solana' NOT NULL,
	"signature" text NOT NULL,
	"slot" bigint NOT NULL,
	"block_time" bigint NOT NULL,
	"source" text NOT NULL,
	"payload" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "score_formula_versions" (
	"id" text PRIMARY KEY NOT NULL,
	"version" text NOT NULL,
	"description" text NOT NULL,
	"config" jsonb NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "simulation_profiles" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" uuid,
	"name" text NOT NULL,
	"kind" text DEFAULT 'builtin' NOT NULL,
	"description" text DEFAULT '' NOT NULL,
	"params" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "simulation_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"wallet" text NOT NULL,
	"profile_id" text NOT NULL,
	"profile_name" text NOT NULL,
	"profile_params" jsonb NOT NULL,
	"simulator_version" text NOT NULL,
	"data_source" text NOT NULL,
	"params_hash" text NOT NULL,
	"ending_equity_micro" numeric(30, 0) NOT NULL,
	"net_pnl_micro" numeric(30, 0) NOT NULL,
	"results" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "solana_wallets" (
	"address" text PRIMARY KEY NOT NULL,
	"label" text,
	"entity_type" text DEFAULT 'wallet' NOT NULL,
	"description" text,
	"data_source" text NOT NULL,
	"first_observed_ts" bigint,
	"last_observed_ts" bigint,
	"in_fixture" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "token_metrics_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"data" jsonb NOT NULL,
	"analytics_version" text NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "token_mints" (
	"mint" text PRIMARY KEY NOT NULL,
	"symbol" text NOT NULL,
	"name" text NOT NULL,
	"decimals" integer DEFAULT 6 NOT NULL,
	"launch_time" bigint,
	"pool_ready_time" bigint,
	"rug_time" bigint,
	"deployer" text,
	"dex" text,
	"risk_notes" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "transaction_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"chain" text DEFAULT 'solana' NOT NULL,
	"signature" text NOT NULL,
	"event_index" integer NOT NULL,
	"wallet" text NOT NULL,
	"type" text NOT NULL,
	"mint" text,
	"token_amount_raw" numeric(78, 0),
	"token_decimals" integer,
	"sol_lamports" numeric(30, 0),
	"fee_lamports" numeric(30, 0),
	"priority_fee_lamports" numeric(30, 0),
	"sol_price_usd" numeric(38, 12),
	"price_usd" numeric(38, 18),
	"dex" text,
	"pool" text,
	"counterparty" text,
	"slot" bigint NOT NULL,
	"block_time" bigint NOT NULL,
	"source" text NOT NULL,
	"confidence" double precision DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_cluster_watchlist" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"cluster_id" uuid NOT NULL,
	"cluster_label" text,
	"source" text DEFAULT 'insiders' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"state" text DEFAULT 'active' NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_preferences" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"default_profile_id" text,
	"timezone" text DEFAULT 'UTC' NOT NULL,
	"settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_token_watchlist" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"mint" text NOT NULL,
	"symbol" text,
	"source" text DEFAULT 'top_coins' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"state" text DEFAULT 'active' NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "user_wallet_watchlist" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"user_id" uuid NOT NULL,
	"wallet" text NOT NULL,
	"wallet_label" text,
	"source" text DEFAULT 'explorer' NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"state" text DEFAULT 'active' NOT NULL,
	"notes" text,
	"alert_settings" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"is_anonymous" boolean DEFAULT true NOT NULL,
	"display_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"deleted_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "wallet_analytics_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"wallet" text NOT NULL,
	"analytics_version" text NOT NULL,
	"data_source" text NOT NULL,
	"input_hash" text,
	"analytics" jsonb NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wallet_cluster_members" (
	"cluster_id" uuid NOT NULL,
	"wallet" text NOT NULL,
	CONSTRAINT "wallet_cluster_members_cluster_id_wallet_pk" PRIMARY KEY("cluster_id","wallet")
);
--> statement-breakpoint
CREATE TABLE "wallet_clusters" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"cluster_key" text NOT NULL,
	"label" text NOT NULL,
	"method" text NOT NULL,
	"confidence" text NOT NULL,
	"wallet_count" integer NOT NULL,
	"summary" text NOT NULL,
	"evidence" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"data_source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wallet_network_snapshots" (
	"wallet" text PRIMARY KEY NOT NULL,
	"graph_version" text NOT NULL,
	"data_source" text NOT NULL,
	"network" jsonb NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wallet_relationships" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"from_wallet" text NOT NULL,
	"to_wallet" text NOT NULL,
	"type" text NOT NULL,
	"basis" text NOT NULL,
	"direction" text DEFAULT 'directed' NOT NULL,
	"observations" integer DEFAULT 1 NOT NULL,
	"total_value_micro" numeric(30, 0) DEFAULT '0' NOT NULL,
	"first_ts" bigint,
	"last_ts" bigint,
	"confidence" text NOT NULL,
	"confidence_score" double precision DEFAULT 0 NOT NULL,
	"summary" text NOT NULL,
	"recurrence" text DEFAULT 'single observation' NOT NULL,
	"alternative_explanations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"signatures" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"data_source" text NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wallet_scan_daily_stats" (
	"wallet_address" text NOT NULL,
	"day" text NOT NULL,
	"scans" integer DEFAULT 0 NOT NULL,
	"distinct_outcomes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "wallet_scan_daily_stats_wallet_address_day_pk" PRIMARY KEY("wallet_address","day")
);
--> statement-breakpoint
CREATE TABLE "wallet_scan_jobs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"wallet_address" text NOT NULL,
	"user_id" uuid,
	"status" text DEFAULT 'queued' NOT NULL,
	"step" text DEFAULT 'queued' NOT NULL,
	"progress" integer DEFAULT 0 NOT NULL,
	"events_found" integer DEFAULT 0 NOT NULL,
	"signatures_found" integer DEFAULT 0 NOT NULL,
	"error" text,
	"reused" boolean DEFAULT false NOT NULL,
	"result" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"data_source" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"completed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "wallet_scan_telemetry" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"wallet_address" text NOT NULL,
	"data_source" text NOT NULL,
	"outcome" text NOT NULL,
	"duration_ms" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wallet_score_components" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"snapshot_id" uuid NOT NULL,
	"score_name" text NOT NULL,
	"component_key" text NOT NULL,
	"label" text NOT NULL,
	"normalized" double precision NOT NULL,
	"weight" double precision NOT NULL,
	"contribution" double precision NOT NULL,
	"raw" text,
	"evidence" text
);
--> statement-breakpoint
CREATE TABLE "wallet_score_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"wallet" text NOT NULL,
	"formula_version" text NOT NULL,
	"execution_profile_id" text NOT NULL,
	"execution_profile_name" text NOT NULL,
	"input_analytics_id" uuid,
	"data_source" text NOT NULL,
	"scores" jsonb NOT NULL,
	"recommendation" text NOT NULL,
	"recommendation_label" text NOT NULL,
	"confidence" text NOT NULL,
	"confidence_score" double precision DEFAULT 0 NOT NULL,
	"explanations" jsonb NOT NULL,
	"components" jsonb NOT NULL,
	"input_snapshot" jsonb NOT NULL,
	"computed_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wallet_signatures" (
	"chain" text DEFAULT 'solana' NOT NULL,
	"wallet" text NOT NULL,
	"signature" text NOT NULL,
	"slot" bigint NOT NULL,
	"block_time" bigint NOT NULL,
	"source" text NOT NULL,
	CONSTRAINT "wallet_signatures_wallet_signature_pk" PRIMARY KEY("wallet","signature")
);
--> statement-breakpoint
ALTER TABLE "user_alert_rules" ADD CONSTRAINT "user_alert_rules_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "call_events" ADD CONSTRAINT "call_events_call_id_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."calls"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "call_evidence" ADD CONSTRAINT "call_evidence_call_id_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."calls"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "call_outcomes" ADD CONSTRAINT "call_outcomes_call_id_calls_id_fk" FOREIGN KEY ("call_id") REFERENCES "public"."calls"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_notifications" ADD CONSTRAINT "user_notifications_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "paper_portfolios" ADD CONSTRAINT "paper_portfolios_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "simulation_profiles" ADD CONSTRAINT "simulation_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_cluster_watchlist" ADD CONSTRAINT "user_cluster_watchlist_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_preferences" ADD CONSTRAINT "user_preferences_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_token_watchlist" ADD CONSTRAINT "user_token_watchlist_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_wallet_watchlist" ADD CONSTRAINT "user_wallet_watchlist_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallet_cluster_members" ADD CONSTRAINT "wallet_cluster_members_cluster_id_wallet_clusters_id_fk" FOREIGN KEY ("cluster_id") REFERENCES "public"."wallet_clusters"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallet_scan_jobs" ADD CONSTRAINT "wallet_scan_jobs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallet_score_components" ADD CONSTRAINT "wallet_score_components_snapshot_id_wallet_score_snapshots_id_fk" FOREIGN KEY ("snapshot_id") REFERENCES "public"."wallet_score_snapshots"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "user_alert_rules_unique" ON "user_alert_rules" USING btree ("user_id","entity_type","entity_id","rule_type");--> statement-breakpoint
CREATE INDEX "user_alert_rules_entity_idx" ON "user_alert_rules" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "audit_logs_entity_idx" ON "audit_logs" USING btree ("entity_type","entity_id");--> statement-breakpoint
CREATE UNIQUE INDEX "background_jobs_dedupe_idx" ON "background_jobs" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX "background_jobs_status_idx" ON "background_jobs" USING btree ("status","run_after");--> statement-breakpoint
CREATE INDEX "background_jobs_type_idx" ON "background_jobs" USING btree ("type");--> statement-breakpoint
CREATE UNIQUE INDEX "call_events_seq_idx" ON "call_events" USING btree ("call_id","seq");--> statement-breakpoint
CREATE INDEX "call_evidence_call_idx" ON "call_evidence" USING btree ("call_id");--> statement-breakpoint
CREATE UNIQUE INDEX "calls_dedupe_idx" ON "calls" USING btree ("dedupe_key");--> statement-breakpoint
CREATE INDEX "calls_created_idx" ON "calls" USING btree ("created_at_ts");--> statement-breakpoint
CREATE INDEX "calls_mint_idx" ON "calls" USING btree ("token_mint","created_at_ts");--> statement-breakpoint
CREATE INDEX "calls_status_idx" ON "calls" USING btree ("status");--> statement-breakpoint
CREATE INDEX "calls_type_idx" ON "calls" USING btree ("call_type");--> statement-breakpoint
CREATE UNIQUE INDEX "user_notifications_dedupe_idx" ON "user_notifications" USING btree ("user_id","dedupe_key");--> statement-breakpoint
CREATE INDEX "user_notifications_user_idx" ON "user_notifications" USING btree ("user_id","created_at");--> statement-breakpoint
CREATE INDEX "provider_requests_provider_idx" ON "provider_requests" USING btree ("provider","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "raw_transactions_sig_idx" ON "raw_transactions" USING btree ("chain","signature");--> statement-breakpoint
CREATE INDEX "simulation_profiles_user_idx" ON "simulation_profiles" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "simulation_runs_wallet_idx" ON "simulation_runs" USING btree ("wallet","created_at");--> statement-breakpoint
CREATE INDEX "token_metrics_snapshots_kind_idx" ON "token_metrics_snapshots" USING btree ("kind","computed_at");--> statement-breakpoint
CREATE UNIQUE INDEX "transaction_events_unique_idx" ON "transaction_events" USING btree ("chain","signature","event_index","wallet");--> statement-breakpoint
CREATE INDEX "transaction_events_wallet_idx" ON "transaction_events" USING btree ("wallet","block_time");--> statement-breakpoint
CREATE INDEX "transaction_events_mint_idx" ON "transaction_events" USING btree ("mint","block_time");--> statement-breakpoint
CREATE INDEX "transaction_events_type_idx" ON "transaction_events" USING btree ("type");--> statement-breakpoint
CREATE UNIQUE INDEX "user_cluster_watchlist_unique" ON "user_cluster_watchlist" USING btree ("user_id","cluster_id");--> statement-breakpoint
CREATE UNIQUE INDEX "user_token_watchlist_unique" ON "user_token_watchlist" USING btree ("user_id","mint");--> statement-breakpoint
CREATE UNIQUE INDEX "user_wallet_watchlist_unique" ON "user_wallet_watchlist" USING btree ("user_id","wallet");--> statement-breakpoint
CREATE INDEX "user_wallet_watchlist_wallet_idx" ON "user_wallet_watchlist" USING btree ("wallet");--> statement-breakpoint
CREATE INDEX "wallet_analytics_snapshots_wallet_idx" ON "wallet_analytics_snapshots" USING btree ("wallet","computed_at");--> statement-breakpoint
CREATE INDEX "wallet_cluster_members_wallet_idx" ON "wallet_cluster_members" USING btree ("wallet");--> statement-breakpoint
CREATE UNIQUE INDEX "wallet_clusters_key_idx" ON "wallet_clusters" USING btree ("cluster_key");--> statement-breakpoint
CREATE UNIQUE INDEX "wallet_relationships_unique_idx" ON "wallet_relationships" USING btree ("from_wallet","to_wallet","type");--> statement-breakpoint
CREATE INDEX "wallet_relationships_to_idx" ON "wallet_relationships" USING btree ("to_wallet");--> statement-breakpoint
CREATE INDEX "wallet_scan_jobs_wallet_idx" ON "wallet_scan_jobs" USING btree ("wallet_address","created_at");--> statement-breakpoint
CREATE INDEX "wallet_scan_telemetry_wallet_idx" ON "wallet_scan_telemetry" USING btree ("wallet_address","created_at");--> statement-breakpoint
CREATE INDEX "wallet_score_components_snapshot_idx" ON "wallet_score_components" USING btree ("snapshot_id","score_name");--> statement-breakpoint
CREATE INDEX "wallet_score_snapshots_wallet_idx" ON "wallet_score_snapshots" USING btree ("wallet","computed_at");--> statement-breakpoint
CREATE INDEX "wallet_score_snapshots_profile_idx" ON "wallet_score_snapshots" USING btree ("execution_profile_id","computed_at");--> statement-breakpoint
CREATE INDEX "wallet_signatures_sig_idx" ON "wallet_signatures" USING btree ("signature");