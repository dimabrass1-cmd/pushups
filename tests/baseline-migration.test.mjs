import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const baselinePath = path.join(root, 'supabase/migrations/202612150000_baseline_schema.sql');
const sql = readFileSync(baselinePath, 'utf8');

const EXPECTED_TABLES = [
  'app_secrets', 'challenges', 'daily_active', 'daily_quests', 'duel_invoices',
  'duel_sessions', 'events', 'item_catalog', 'league_members', 'league_results',
  'league_settlements', 'match_queue', 'matches', 'profiles', 'push_log',
  'streak_days', 'user_achievements', 'user_items', 'workouts',
];

const EXPECTED_FUNCTIONS = [
  'pb_apply_duel_player', 'pb_bootstrap_prep', 'pb_buy_freeze', 'pb_buy_item',
  'pb_calibrate', 'pb_check_achievements', 'pb_check_pre_checkout', 'pb_claim_quest',
  'pb_create_challenge', 'pb_credit_duel_payment', 'pb_daily_bot_start', 'pb_duel_start',
  'pb_elo_delta', 'pb_ensure_daily_quests', 'pb_ensure_duel_tickets', 'pb_ensure_league',
  'pb_ensure_profile', 'pb_equip_item', 'pb_finish_bot_duel', 'pb_level_for_xp',
  'pb_local_today', 'pb_mark_duel_streak', 'pb_profile_json', 'pb_recompute_streak',
  'pb_reconcile_streak', 'pb_record_workout', 'pb_refresh_league_points',
  'pb_refund_duel_ticket', 'pb_report_duel', 'pb_round_target', 'pb_save_settings',
  'pb_settle_duel_session', 'pb_settle_leagues', 'pb_sync_quest_progress',
  'pb_touch_active', 'pb_use_recovery', 'pb_weekly_chest', 'update_profiles_updated_at',
];

test('baseline creates all 19 production tables', () => {
  const matches = [...sql.matchAll(/CREATE TABLE IF NOT EXISTS public\.([a-z_]+)\s*\(/g)].map((m) => m[1]);
  assert.equal(matches.length, 19);
  assert.deepEqual([...matches].sort(), [...EXPECTED_TABLES].sort());
});

test('baseline creates all 38 public functions via CREATE OR REPLACE FUNCTION', () => {
  const matches = [...sql.matchAll(/CREATE OR REPLACE FUNCTION public\.([a-z_0-9]+)\(/g)].map((m) => m[1]);
  assert.equal(matches.length, 38);
  assert.deepEqual([...matches].sort(), [...EXPECTED_FUNCTIONS].sort());
  for (const fn of ['pb_mark_duel_streak', 'pb_sync_quest_progress', 'pb_apply_duel_player', 'pb_profile_json', 'pb_daily_bot_start', 'pb_settle_duel_session']) {
    assert.match(sql, new RegExp(`CREATE OR REPLACE FUNCTION public\\.${fn}\\(`));
  }
});

test('baseline matches parameter types of functions overridden by later migrations', () => {
  const m1 = readFileSync(path.join(root, 'supabase/migrations/202612240001_duel_streak.sql'), 'utf8');
  const m2 = readFileSync(path.join(root, 'supabase/migrations/202612240002_daily_duel_bot.sql'), 'utf8');
  const paramTypes = (s, name) => {
    const m = s.match(new RegExp(`CREATE OR REPLACE FUNCTION public\\.${name}\\(([^)]*)\\)`));
    assert.ok(m, `missing ${name}`);
    return m[1].split(',').map((p) => p.trim().replace(/\s+DEFAULT\s+.*$/i, '').split(/\s+/).slice(1).join(' '));
  };
  for (const [src, name] of [[m1, 'pb_mark_duel_streak'], [m1, 'pb_sync_quest_progress'], [m1, 'pb_apply_duel_player'], [m1, 'pb_profile_json'], [m2, 'pb_daily_bot_start'], [m2, 'pb_settle_duel_session']]) {
    assert.deepEqual(paramTypes(sql, name), paramTypes(src, name), `${name} parameter types differ`);
  }
});

test('baseline enables RLS on every table and recreates live policies', () => {
  const rls = [...sql.matchAll(/ALTER TABLE public\.([a-z_]+) ENABLE ROW LEVEL SECURITY;/g)].map((m) => m[1]);
  assert.equal(rls.length, 19);
  assert.deepEqual([...rls].sort(), [...EXPECTED_TABLES].sort());
  assert.equal((sql.match(/\bCREATE POLICY /g) || []).length, 3);
  assert.match(sql, /IF NOT EXISTS \(SELECT 1 FROM pg_policies/);
  assert.match(sql, /IF NOT EXISTS \(SELECT 1 FROM pg_constraint/);
  assert.match(sql, /CREATE POLICY "Anyone can view queue" ON public\.match_queue/);
  assert.match(sql, /CREATE POLICY "Anyone can view matches" ON public\.matches/);
  assert.match(sql, /CREATE POLICY "Profiles are viewable by everyone" ON public\.profiles/);
});

test('baseline includes constraints, indexes, trigger, identity columns, and search_path-safe settings', () => {
  const addCons = (sql.match(/ADD CONSTRAINT /g) || []).length;
  assert.equal(addCons, 53, `expected 53 named constraints, got ${addCons}`);
  assert.match(sql, /FOREIGN KEY \(workout_id\) REFERENCES public\.workouts\(id\) ON DELETE SET NULL/);
  assert.equal((sql.match(/CREATE (?:UNIQUE )?INDEX IF NOT EXISTS /g) || []).length, 13);
  assert.equal((sql.match(/CREATE TRIGGER on_profiles_updated_at /g) || []).length, 1);
  assert.match(sql, /CREATE TRIGGER on_profiles_updated_at BEFORE UPDATE ON public\.profiles FOR EACH ROW EXECUTE FUNCTION public\.update_profiles_updated_at\(\);/);
  assert.equal((sql.match(/GENERATED ALWAYS AS IDENTITY/g) || []).length, 2);
  assert.match(sql, /free_daily_bot boolean NOT NULL DEFAULT false/);
  assert.match(sql, /^SET check_function_bodies = off;/m);
  assert.match(sql, /^SET check_function_bodies = on;/m);
  assert.doesNotMatch(sql, /CREATE EXTENSION[^\n]*supabase_vault/i);
  assert.doesNotMatch(sql, /CREATE EXTENSION[^\n]*pg_cron/i);
  assert.doesNotMatch(sql, /CREATE EXTENSION[^\n]*pg_net/i);
});

test('baseline contains schema only and never dumps secrets or user rows', () => {
  const ddlSection = sql.slice(0, sql.indexOf('-- Functions'));
  assert.doesNotMatch(ddlSection, /\bINSERT\s+INTO\b/i);
  assert.doesNotMatch(sql, /\bINSERT\s+INTO\s+public\.app_secrets\b/i);
  assert.doesNotMatch(sql, /\bCOPY\s+public\./i);
});
