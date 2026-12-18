import { beforeEach, describe, expect, it, vi } from "vitest";
import { db, kvs } from "./kvs-memory.js";

vi.mock("@forge/kvs", () => import("./kvs-memory.js"));

const { alone, appendLedger, claim, dropClaim, issueHistory, listLedger, newId, recentUsage, releaseWrite, reserveWrite } = await import("../src/store.js");

const ago = (ms) => new Date(Date.now() - ms);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const leave = (key, by, age) => db.set(key, { by, at: ago(age).toISOString() });
const racers = (n, run) => Promise.all(Array.from({ length: n }, (_, i) => run(`person-${i}`)));

beforeEach(() => {
  vi.restoreAllMocks();
  db.clear();
});

describe("claim", () => {
  it("gives the claim to exactly one of several callers at the same moment", async () => {
    const results = await racers(10, (me) => claim("job", me));
    expect(results.filter(Boolean)).toEqual([["claim:job"]]);
    expect(db.get("claim:job").by).toBe(`person-${results.findIndex(Boolean)}`);
  });

  it("leaves a claim younger than a minute alone", async () => {
    leave("claim:job", "earlier", 30_000);
    expect(await claim("job", "later")).toBeNull();
  });

  it("lets exactly one caller take over a claim older than a minute, and renews the claim left behind", async () => {
    const set = vi.spyOn(kvs, "set");
    leave("claim:job", "crashed", 120_000);
    const results = await racers(10, (me) => claim("job", me));
    const [keys] = results.filter(Boolean);
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(keys).toEqual([expect.stringMatching(/^claim:job:\d+$/), "claim:job"]);
    const winner = `person-${results.findIndex(Boolean)}`;
    expect(db.get("claim:job")).toMatchObject({ by: winner });
    expect(Date.now() - new Date(db.get("claim:job").at).getTime()).toBeLessThan(30_000);
    expect(set).toHaveBeenCalledWith("claim:job", expect.objectContaining({ by: winner }), { ttl: { value: 1, unit: "HOURS" } });
    expect(await claim("job", "late")).toBeNull();
    await dropClaim(keys);
    expect(db.has("claim:job")).toBe(false);
    expect(await claim("job", "next")).toEqual(["claim:job"]);
  });

  it("never gives two callers the claim when the one left behind expires during a takeover", async () => {
    leave("claim:job", "crashed", 120_000);
    const set = kvs.set;
    let expired = false;
    vi.spyOn(kvs, "set").mockImplementation(async (key, ...rest) => {
      await set(key, ...rest);
      if (/^claim:job:\d+$/.test(key) && !expired) {
        expired = true;
        db.delete("claim:job");
      }
    });
    const results = await racers(10, (me) => claim("job", me));
    expect(expired).toBe(true);
    expect(results.filter(Boolean).length).toBeLessThanOrEqual(1);
  });

  /** Makes the next read of the key return what is stored now, and then runs `after` before the caller goes on. */
  const afterNextRead = (key, after) => {
    const get = kvs.get.bind(kvs);
    vi.spyOn(kvs, "get").mockImplementationOnce(async (k) => {
      const seen = await get(k);
      if (k === key) after();
      return seen;
    });
  };

  it("never lets a slow caller take over a claim that somebody else has replaced since it looked", async () => {
    leave("claim:job", "crashed", 120_000);
    afterNextRead("claim:job", () => leave("claim:job", "faster", 0));
    expect(await claim("job", "slow")).toBeNull();
    expect(db.get("claim:job")).toMatchObject({ by: "faster" });
    expect([...db.keys()].filter((k) => k.startsWith("claim:"))).toEqual(["claim:job"]);
  });

  it("never lets a caller take over a claim that vanished, when somebody else took the free key first", async () => {
    leave("claim:job", "crashed", 120_000);
    const get = kvs.get.bind(kvs);
    let reads = 0;
    vi.spyOn(kvs, "get").mockImplementation(async (key) => {
      if (key !== "claim:job" || (reads += 1) < 2) return get(key);
      db.delete("claim:job");
      const seen = await get(key);
      leave("claim:job", "faster", 0);
      return seen;
    });
    expect(await claim("job", "slow")).toBeNull();
    expect(db.get("claim:job")).toMatchObject({ by: "faster" });
    expect([...db.keys()].filter((k) => k.startsWith("claim:"))).toEqual(["claim:job"]);
  });
});

describe("alone", () => {
  it("runs one job at a time, answers busy to the others and gives the claim back", async () => {
    let running = 0;
    let most = 0;
    const results = await racers(6, (me) =>
      alone("job", me, "busy", async () => {
        running += 1;
        most = Math.max(most, running);
        await sleep(5);
        running -= 1;
        return "done";
      }),
    );
    expect(most).toBe(1);
    expect(results).toContain("done");
    expect(results.every((r) => r === "done" || r === "busy")).toBe(true);
    expect(db.has("claim:job")).toBe(false);
  });

  it("gives the claim back when the job throws", async () => {
    await expect(alone("job", "me", "busy", async () => { throw new Error("broke"); })).rejects.toThrow("broke");
    expect(db.has("claim:job")).toBe(false);
  });

  it("answers busy while a fresh claim is held, and takes over a stale one", async () => {
    const work = vi.fn(async () => "done");
    leave("claim:job", "earlier", 5_000);
    expect(await alone("job", "me", "busy", work)).toBe("busy");
    expect(work).not.toHaveBeenCalled();
    leave("claim:job", "crashed", 90_000);
    expect(await alone("job", "me", "busy", work)).toBe("done");
  });
});

describe("the write budget", () => {
  const take = (over = {}) => reserveWrite({ id: "dec_a", runId: "run-1", now: new Date(), judge: () => ({ decision: "hold" }), accepts: () => true, ...over });

  it("marks the slot of a change that waits, and counts an approved change once", async () => {
    await take();
    expect(await recentUsage(new Date())).toMatchObject([{ id: "dec_a", runId: "run-1", held: true }]);
    let seen;
    await take({ approved: true, judge: (usage) => ((seen = usage), { decision: "hold" }) });
    expect(seen).toEqual([]);
    const usage = await recentUsage(new Date());
    expect(usage).toHaveLength(1);
    expect(usage[0].held).toBeUndefined();
  });

  it("gives a slot back, and ignores one that is not there", async () => {
    await take({ judge: () => ({ decision: "allow" }) });
    expect((await recentUsage(new Date()))[0].held).toBeUndefined();
    await releaseWrite("dec_other");
    expect(await recentUsage(new Date())).toHaveLength(1);
    await releaseWrite("dec_a");
    expect(await recentUsage(new Date())).toEqual([]);
  });
});

describe("a change cut off while it was running", () => {
  const entry = (age, over = {}) => {
    const at = ago(age);
    return { id: newId("dec", at), at: at.toISOString(), actor: "alice", kind: "transition", issueKey: "PAY-1", before: { issueKey: "PAY-1" }, verdict: { decision: "allow", reasons: [] }, status: "running", ...over };
  };

  it("is shown as interrupted after a minute, in the ledger and in the issue history", async () => {
    const cutOff = entry(300_000);
    const fresh = entry(10_000);
    const approvedJustNow = entry(7_200_000, { approvedAt: ago(10_000).toISOString() });
    const finished = entry(600_000, { status: "executed" });
    for (const e of [cutOff, fresh, approvedJustNow, finished]) await appendLedger(e);
    const expected = { [cutOff.id]: "interrupted", [fresh.id]: "running", [approvedJustNow.id]: "running", [finished.id]: "executed" };
    const statuses = (list) => Object.fromEntries(list.map((e) => [e.id, e.status]));
    expect(statuses(await listLedger())).toEqual(expected);
    expect(statuses(await issueHistory("PAY-1"))).toEqual(expected);
  });
});
