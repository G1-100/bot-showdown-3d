// Server-side workshop engine. It intentionally keeps the state contract small so
// students can write a bot in any language, while the server remains the authority
// for chips, dealing, and scoring.
const RANKS = "23456789TJQKA";

export function seededRandom(seed) {
  let state = seed >>> 0;
  return () => ((state = (state * 1664525 + 1013904223) >>> 0) / 0x100000000);
}

function shuffle(deck, rng) { for (let i = deck.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [deck[i], deck[j]] = [deck[j], deck[i]]; } return deck; }
function deck(rng) { return shuffle(Array.from({ length: 52 }, (_, n) => n), rng); }
function cardName(card) { return `${RANKS[card >> 2]}${"♣♦♥♠"[card & 3]}`; }

// A compact but real 5-card evaluator. Higher values win; evaluateBest tests each
// 5-card subset of a seven-card Texas Hold'em hand.
function evalFive(cards) {
  const ranks = cards.map(c => (c >> 2) + 2).sort((a, b) => b - a);
  const counts = new Map(); ranks.forEach(rank => counts.set(rank, (counts.get(rank) || 0) + 1));
  const groups = [...counts].map(([rank, count]) => ({ rank, count })).sort((a, b) => b.count - a.count || b.rank - a.rank);
  const flush = cards.every(c => (c & 3) === (cards[0] & 3));
  const unique = [...new Set(ranks)]; const wheel = unique.join(",") === "14,5,4,3,2";
  const straightHigh = unique.length === 5 && (ranks[0] - ranks[4] === 4 || wheel) ? (wheel ? 5 : ranks[0]) : 0;
  // Pad to five kickers so the hand category always dominates: without padding, a
  // category with more kickers (high card) could outscore one with fewer (a flush).
  const value = (kind, kickers) => [...kickers, 0, 0, 0, 0, 0].slice(0, 5).reduce((score, rank) => score * 15 + rank, kind);
  if (flush && straightHigh) return value(8, [straightHigh]);
  if (groups[0].count === 4) return value(7, [groups[0].rank, groups[1].rank]);
  if (groups[0].count === 3 && groups[1].count === 2) return value(6, [groups[0].rank, groups[1].rank]);
  if (flush) return value(5, ranks);
  if (straightHigh) return value(4, [straightHigh]);
  if (groups[0].count === 3) return value(3, [groups[0].rank, ...groups.slice(1).map(g => g.rank)]);
  if (groups[0].count === 2 && groups[1].count === 2) return value(2, [groups[0].rank, groups[1].rank, groups[2].rank]);
  if (groups[0].count === 2) return value(1, [groups[0].rank, ...groups.slice(1).map(g => g.rank)]);
  return value(0, ranks);
}
export function evaluateBest(cards) {
  let best = -1;
  for (let a = 0; a < cards.length - 4; a++) for (let b = a + 1; b < cards.length - 3; b++) for (let c = b + 1; c < cards.length - 2; c++) for (let d = c + 1; d < cards.length - 1; d++) for (let e = d + 1; e < cards.length; e++) best = Math.max(best, evalFive([cards[a], cards[b], cards[c], cards[d], cards[e]]));
  return best;
}

// Splits the pot into layers by contribution, so an all-in player only wins what
// each opponent put in up to their own stake (side pots), and divides each layer
// evenly between tied hands; odd chips go to the first tied player left of the
// dealer. A layer no live hand can claim (an uncalled excess) goes back to whoever
// put it in.
export function awardPots(active, board, dealer) {
  const order = active.map((_, i) => active[(dealer + 1 + i) % active.length]);
  const scores = new Map(order.filter(p => !p.folded).map(p => [p, evaluateBest([...p.hole, ...board])]));
  const won = new Map(active.map(p => [p, 0])); const refunded = new Map(active.map(p => [p, 0]));
  let previous = 0;
  for (const level of [...new Set(active.map(p => p.paid))].filter(paid => paid > 0).sort((a, b) => a - b)) {
    const share = p => Math.max(0, Math.min(p.paid, level) - previous);
    const eligible = order.filter(p => scores.has(p) && p.paid >= level);
    if (eligible.length === 0) active.forEach(p => refunded.set(p, refunded.get(p) + share(p)));
    else {
      const amount = active.reduce((sum, p) => sum + share(p), 0); const top = Math.max(...eligible.map(p => scores.get(p)));
      const winners = eligible.filter(p => scores.get(p) === top); const each = Math.floor(amount / winners.length); let odd = amount - each * winners.length;
      for (const p of winners) won.set(p, won.get(p) + each + (odd-- > 0 ? 1 : 0));
    }
    previous = level;
  }
  return { won, refunded };
}

export function builtInAction(style, state, rng = Math.random) {
  const strength = ((state.hole[0] >> 2) + (state.hole[1] >> 2)) / 24 + (state.hole[0] >> 2 === state.hole[1] >> 2 ? 0.28 : 0);
  if (style === "nit" && strength < 0.52) return { type: "fold" };
  if (style === "shove" && strength > 0.45) return { type: "raise", amount: state.stack };
  if (style === "maniac" && rng() < 0.42) return { type: "raise", amount: Math.min(state.stack, state.toCall + 80) };
  if (style === "lag" && (strength > 0.38 || rng() < 0.25)) return { type: "raise", amount: Math.min(state.stack, state.toCall + 40) };
  return strength + rng() * 0.18 < 0.25 && state.toCall > 20 ? { type: "fold" } : { type: "call" };
}

function normaliseAction(action, state) {
  if (!action || typeof action !== "object") return { type: "call" };
  if (action.type === "fold") return { type: "fold" };
  if (action.type === "raise") return { type: "raise", amount: Math.max(state.toCall, Math.min(state.stack, Math.floor(Number(action.amount) || 0))) };
  return { type: "call" };
}

export async function playHand(players, { rng, dealer, decide }) {
  const cards = deck(rng); const board = cards.splice(0, 5); const active = players.filter(player => player.stack > 0).map(player => ({ ...player, hole: cards.splice(0, 2), folded: false, paid: 0 }));
  const blind = 20; let currentBet = blind; const events = [];
  for (const player of active) { const paid = Math.min(blind, player.stack); player.stack -= paid; player.paid += paid; }
  for (let offset = 1; offset <= active.length; offset++) {
    if (active.filter(p => !p.folded).length === 1) break; // everyone else folded: the hand is over
    const player = active[(dealer + offset) % active.length]; const state = { hand: "preflop", hole: player.hole, holeCards: player.hole.map(cardName), board: [], stack: player.stack, pot: active.reduce((sum, p) => sum + p.paid, 0), toCall: Math.max(0, currentBet - player.paid), players: active.filter(p => !p.folded).length };
    let decision, failed = false;
    try { decision = await decide(player, state); } catch { failed = true; } // a crashed or timed-out bot folds instead of ending the table
    const action = failed ? { type: "fold" } : normaliseAction(decision, state);
    if (action.type === "fold") { player.folded = true; events.push(failed ? { type: "fold", bot: player.name, reason: "error" } : { type: "fold", bot: player.name }); continue; }
    const add = action.type === "raise" ? action.amount : state.toCall; const paid = Math.min(player.stack, add); player.stack -= paid; player.paid += paid;
    if (action.type === "raise" && player.paid > currentBet) currentBet = player.paid;
    events.push({ type: action.type, bot: player.name, amount: paid });
  }
  const pot = active.reduce((sum, player) => sum + player.paid, 0); const { won, refunded } = awardPots(active, board, dealer);
  for (const player of active) player.stack += won.get(player) + refunded.get(player);
  const winners = active.filter(player => won.get(player) > 0).sort((a, b) => won.get(b) - won.get(a)).map(player => ({ name: player.name, amount: won.get(player) }));
  return { players: players.map(player => ({ ...player, stack: active.find(a => a.id === player.id)?.stack ?? player.stack })), event: {
    board: board.map(cardName), rawBoard: board, winner: winners[0]?.name, winners, pot, events,
    players: active.map(({ id, name, stack, hole, folded }) => ({ id, name, stack, hole, folded }))
  } };
}

export async function runTable(players, { seed = Date.now(), decide, maxHands = 12 } = {}) {
  const rng = seededRandom(seed); let table = players.map(player => ({ ...player, stack: player.stack ?? 1_000 })); const hands = [];
  for (let hand = 0; hand < maxHands && table.filter(p => p.stack > 0).length > 1; hand++) { const result = await playHand(table, { rng, dealer: hand % table.length, decide }); table = result.players; hands.push(result.event); }
  return { standings: [...table].sort((a, b) => b.stack - a.stack).map(({ id, name, stack }) => ({ id, name, stack })), hands };
}
