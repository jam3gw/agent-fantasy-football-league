/**
 * §9.1/§9.2 — the week plan and the playoffs. The seeding runs before the
 * bookings, so the teams it eliminates get no sessions for the week; and it
 * never runs while a regular-season game is still to be played, so every
 * team keeps its agent through the regular season.
 *
 * A one-week regular season (week 1) and playoffs from week 2 keep the setup
 * small; the rules are the same as weeks 14 and 15.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { and, eq } from "drizzle-orm";
import { FixedClock } from "@league/shared";
import { health, matchups, scheduledJobs, sessions, teams } from "@league/engine";
import { createTestDb, type TestDb } from "../../../packages/engine/test/helpers/db";
import { makeGame, makePlayer, rosterPlayer, seedLeague, seedTeams } from "../../../packages/engine/test/helpers/factories";
import { planWeek } from "../lib/jobs";

// The schedule refresh (step 1) is not under test, and the real client
// retries a failed fetch with backoff; fail it at once.
vi.mock("@league/data", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@league/data")>()),
  fetchSchedule: async () => {
    throw new Error("no network in tests");
  },
}));

let db: TestDb;
let close: () => Promise<void>;
// Tuesday after week 1 finalizes; week 2's game is on Sunday.
const clock = new FixedClock("2026-09-15T09:00:00Z");
let ids: number[];

beforeEach(async () => {
  ({ db, close } = await createTestDb());
  await seedLeague(db, { currentWeek: 2, regularSeasonEndWeek: 1, playoffStartWeek: 2 });
  ids = await seedTeams(db);
  // Every team rosters a KC player, so every active team is due a lineup check.
  for (const teamId of ids) await rosterPlayer(db, teamId, await makePlayer(db, { nflTeam: "KC" }));
  await makeGame(db, { week: 2, kickoffAt: new Date("2026-09-20T17:00:00Z"), home: "KC", away: "DEN" });
  // Week 1: teams 1–6 beat teams 7–12, so 1–6 make the playoffs.
  for (let i = 0; i < 6; i++) {
    await db.insert(matchups).values({
      week: 1,
      homeTeamId: ids[i]!,
      awayTeamId: ids[i + 6]!,
      homePoints: 200 - i * 10,
      awayPoints: 50 - i,
      final: true,
      winnerTeamId: ids[i]!,
    });
  }
});
afterEach(async () => {
  await close();
});

async function lineupCheckTeams(): Promise<number[]> {
  const rows = await db.select().from(sessions).where(eq(sessions.kind, "lineup_check"));
  return rows.map((r) => r.teamId!).sort((a, b) => a - b);
}

describe("planWeek at the playoff start", () => {
  it("seeds first, so only the six playoff teams get lineup checks", async () => {
    await planWeek(db, clock, 2);

    const eliminated = (await db.select().from(teams)).filter((t) => t.eliminated).map((t) => t.id);
    expect(eliminated.sort((a, b) => a - b)).toEqual(ids.slice(6));
    expect(await lineupCheckTeams()).toEqual(ids.slice(0, 6));
    // The recurring bookings still ran.
    expect((await db.select().from(scheduledJobs)).length).toBeGreaterThan(0);
    const row = (await db.select().from(health).where(eq(health.key, "playoffs")))[0];
    expect(row?.lastError ?? null).toBeNull();
  });

  it("eliminates nobody while a regular-season game is not final, and still books every team", async () => {
    await db
      .update(matchups)
      .set({ final: false, winnerTeamId: null })
      .where(and(eq(matchups.week, 1), eq(matchups.homeTeamId, ids[0]!)));

    await planWeek(db, clock, 2);

    expect((await db.select().from(teams)).some((t) => t.eliminated)).toBe(false);
    expect(await db.select().from(matchups).where(eq(matchups.isPlayoff, true))).toHaveLength(0);
    expect(await lineupCheckTeams()).toEqual(ids);
    expect((await db.select().from(scheduledJobs)).length).toBeGreaterThan(0);
    const row = (await db.select().from(health).where(eq(health.key, "playoffs")))[0];
    expect(row?.lastError).toMatch(/regular season is not over/);
  });

  it("a regular-season week plan eliminates nobody", async () => {
    await planWeek(db, clock, 1);
    expect((await db.select().from(teams)).some((t) => t.eliminated)).toBe(false);
    expect(await db.select().from(health).where(eq(health.key, "playoffs"))).toHaveLength(0);
  });
});
