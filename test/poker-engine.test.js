import test from "node:test";
import assert from "node:assert/strict";
import { awardPots, builtInAction, evaluateBest, runTable, seededRandom } from "../src/poker-engine.js";

test("server-side table conserves chips", async () => {
  const players = ["A", "B", "C"].map((name, id) => ({ id: String(id), name, style: "tag", stack: 1_000 }));
  const result = await runTable(players, { seed: 7, maxHands: 6, decide: (player, state) => builtInAction(player.style, state, seededRandom(2)) });
  assert.equal(result.standings.reduce((sum, player) => sum + player.stack, 0), 3_000);
  assert.equal(result.hands.length, 6);
});

const card = text => ("23456789TJQKA".indexOf(text[0]) << 2) | "cdhs".indexOf(text[1]);
const cards = text => text.split(" ").map(card);

test("hand categories rank in poker order regardless of kickers", () => {
  const ladder = [
    "Ad Kc 9h 7s 4d 3c 2h", // ace high
    "2c 2d 5h 7s 9d Jc Kh", // pair of twos
    "2c 2d 3h 3s 9d Jc Kh", // two pair
    "2c 2d 2h 7s 9d Jc Kh", // trips
    "Ac 2d 3h 4s 5d Jc Kh", // wheel straight
    "2c 3d 4h 5s 6d Jc Kh", // six-high straight
    "2h 4h 6h 8h Th Jc Kd", // flush
    "2c 2d 2h 3s 3d Jc Kh", // full house
    "2c 2d 2h 2s 3d Jc Kh", // quads
    "5s 6s 7s 8s 9s 2d 3h", // straight flush
  ].map(hand => evaluateBest(cards(hand)));
  for (let i = 1; i < ladder.length; i++) assert.ok(ladder[i] > ladder[i - 1], `rung ${i} should beat rung ${i - 1}`);
  assert.ok(evaluateBest(cards("Ac Ad 9h 7s 4d 3c 2h")) > evaluateBest(cards("Kc Kd Qh Js 9d 3c 2h")), "higher pair wins");
  assert.ok(evaluateBest(cards("Ac Ad Kh 7s 4d 3c 2h")) > evaluateBest(cards("As Ah Qh Js 4c 3d 2s")), "kicker breaks a tie");
});

test("tied hands split the pot and the odd chip goes left of the dealer", () => {
  const board = cards("Ah Kh Qd Jc Ts"); // broadway on the board: everyone plays it
  const players = ["A", "B", "C"].map((name, i) => ({ name, hole: cards(["2c 3d", "4c 5d", "6c 7d"][i]), folded: false, paid: 0 }));
  players.forEach(p => { p.paid = 21; }); players[0].folded = true; // 63 chips, two live hands tie
  const { won, refunded } = awardPots(players, board, 0);
  assert.deepEqual(players.map(p => won.get(p) + refunded.get(p)), [0, 32, 31]);
});

test("an all-in short stack can only win what each opponent matched", async () => {
  let shortBest = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const players = [{ id: "s", name: "Short", stack: 50 }, { id: "b", name: "B", stack: 1_000 }, { id: "c", name: "C", stack: 1_000 }];
    const result = await runTable(players, { seed, maxHands: 1, decide: (player, state) => player.name === "B" ? { type: "raise", amount: 400 } : { type: "call" } });
    const [hand] = result.hands; const stack = name => result.standings.find(p => p.name === name).stack;
    assert.equal(stack("Short") + stack("B") + stack("C"), 2_050, `seed ${seed} conserves chips`);
    assert.ok(stack("Short") <= 150, `seed ${seed}: Short won ${stack("Short")} with only 50 at risk`);
    const score = name => evaluateBest([...hand.players.find(p => p.name === name).hole, ...hand.rawBoard]);
    if (score("Short") > score("B") && score("Short") > score("C")) { shortBest++; assert.equal(stack("Short"), 150); }
  }
  assert.ok(shortBest > 0, "some seed should give the short stack the best hand");
});

test("a bot that throws folds instead of stopping the table", async () => {
  const players = ["Crash", "B", "C"].map((name, id) => ({ id: String(id), name, stack: 1_000 }));
  const result = await runTable(players, { seed: 3, maxHands: 3, decide: player => { if (player.name === "Crash") throw new Error("timeout"); return { type: "call" }; } });
  assert.equal(result.hands.length, 3);
  assert.ok(result.hands.every(hand => hand.events.some(e => e.bot === "Crash" && e.type === "fold" && e.reason === "error")));
  assert.equal(result.standings.reduce((sum, p) => sum + p.stack, 0), 3_000);
});

test("when everyone else folds, the last player wins without acting", async () => {
  const asked = [];
  const players = ["A", "B", "C"].map((name, id) => ({ id: String(id), name, stack: 1_000 }));
  const result = await runTable(players, { seed: 1, maxHands: 1, decide: player => { asked.push(player.name); return { type: "fold" }; } });
  assert.equal(asked.length, 2);
  const [hand] = result.hands;
  assert.equal(hand.winner, players.find(p => !asked.includes(p.name)).name);
  assert.equal(hand.pot, 60);
  assert.equal(result.standings[0].stack, 1_040);
});
