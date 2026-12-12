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
import { health, matchups, scheduledJobs, sessions, teams, transactions } from "@league/engine";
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

// Lets one test make the seeding throw; the rest use the real one.
const seedingThrows = { on: false };
vi.mock("../lib/weekPlan", async (importOriginal) => {
  const real = await importOriginal<typeof import("../lib/weekPlan")>();
  return {
    ...real,
    seedOrAdvancePlayoffs: async (...args: Parameters<typeof real.seedOrAdvancePlayoffs>) => {
      if (seedingThrows.on) throw new Error("database went away");
      return real.seedOrAdvancePlayoffs(...args);
    },
  };
});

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
  seedingThrows.on = false;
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

  it("still books the week when the seeding throws, records it, and re-throws", async () => {
    seedingThrows.on = true;
    await expect(planWeek(db, clock, 2)).rejects.toThrow(/database went away/);

    expect(await lineupCheckTeams()).toEqual(ids);
    expect((await db.select().from(scheduledJobs)).length).toBeGreaterThan(0);
    const row = (await db.select().from(health).where(eq(health.key, "playoffs")))[0];
    expect(row?.lastError).toMatch(/database went away/);
  });

  it("runs the playoffs to the end: after the final's week, only the champion is left", async () => {
    // Higher seed (home) wins every playoff game.
    async function finishWeek(week: number) {
      const rows = await db
        .select()
        .from(matchups)
        .where(and(eq(matchups.week, week), eq(matchups.isPlayoff, true)));
      expect(rows.length).toBeGreaterThan(0);
      for (const m of rows) {
        await db
          .update(matchups)
          .set({ final: true, homePoints: 100, awayPoints: 90, winnerTeamId: m.homeTeamId })
          .where(eq(matchups.id, m.id));
      }
    }
    await planWeek(db, clock, 2); // seeds; round 1 in week 2
    await finishWeek(2);
    await planWeek(db, clock, 3); // round 2
    await finishWeek(3);
    await planWeek(db, clock, 4); // the final
    const final = (await db.select().from(matchups).where(and(eq(matchups.week, 4), eq(matchups.isPlayoff, true))))[0]!;
    await finishWeek(4);
    await planWeek(db, clock, 5); // settles the final

    const alive = (await db.select().from(teams)).filter((t) => !t.eliminated).map((t) => t.id);
    expect(alive).toEqual([final.homeTeamId]);
    const settled = (await db.select().from(transactions)).filter(
      (t) => (t.payload as { action?: string }).action === "playoff_final_settled",
    );
    expect(settled).toHaveLength(1);
    expect(settled[0]!.payload).toMatchObject({ champion: final.homeTeamId, eliminated: [final.awayTeamId] });

    // Idempotent: a second plan of the same week records nothing new.
    await planWeek(db, clock, 5);
    const again = (await db.select().from(transactions)).filter(
      (t) => (t.payload as { action?: string }).action === "playoff_final_settled",
    );
    expect(again).toHaveLength(1);
  });
});
