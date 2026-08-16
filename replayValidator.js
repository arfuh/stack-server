// replayValidator.js
//
// This mirrors the client's game logic (sol-stack.html) EXACTLY. If you change
// any of these constants or the drop-resolution rules on the client, you must
// change them here too, or valid runs will start getting flagged as invalid.
//
// The core idea: the client no longer accumulates the falling block's position
// frame-by-frame. It's a closed-form function of elapsed time since the block
// spawned. That means a replay is just a list of "at level N, the player
// tapped at time T after that block appeared" - nothing else is needed to
// reconstruct the entire run deterministically, except the one place the
// client itself uses Math.random() (the tile-widen bonus direction), which is
// why the client also logs `widenPick` for those levels.

const BLOCK_H = 40;
const BASE = 132;
const ISO_X = 0.87;
const TILE_SPEED = 13.82;
const TILE_SPEED_CAP = 23.04;
const PERFECT_TOL_PCT = 0.10;
const PERFECT_TOL_MIN = 9;

function speedForLevel(level) {
  return Math.min(TILE_SPEED + level * 0.08, TILE_SPEED_CAP);
}

// Same closed-form reflecting triangle-wave as the client's currentPosAtElapsed().
function posAtElapsed(startPos, range, size, speed, elapsedMs) {
  const travelSpan = (range - size) - (-range);
  const distPerMs = speed / 16.6667;
  const cycle = 2 * travelSpan;
  let phase = (distPerMs * elapsedMs) % cycle;
  if (phase < 0) phase += cycle;
  let pos = phase <= travelSpan ? startPos + phase : startPos + (cycle - phase);
  return Math.max(-range, Math.min(range - size, pos));
}

/**
 * Replays a full run from scratch and returns the independently-computed
 * score, plus a list of flags for anything that looks suspicious.
 *
 * @param {Array} replay - the client's replayLog: [{level, tapMs, vw, vh, widenPick?}, ...]
 * @param {number} baseSize - BASE sent by the client (should always be 132; included so a
 *                             tampered client changing its own BASE constant doesn't silently
 *                             produce a mismatched-but-"valid" score)
 */
function validateRun(replay, baseSize) {
  const flags = [];

  if (!Array.isArray(replay) || replay.length === 0) {
    return { score: 0, flags: ['empty_replay'], perfectCount: 0, missCount: 0 };
  }
  if (baseSize !== BASE) {
    flags.push('base_size_mismatch');
  }

  let stack = [{ x0: -BASE / 2, x1: BASE / 2, z0: -BASE / 2, z1: BASE / 2 }];
  let score = 0;
  let streak = 0;
  let perfectCount = 0;
  let missCount = 0; // should always end at exactly 1 (the run-ending miss) or 0 if replay was cut off
  let tapIntervals = [];
  let lastTapMs = 0;

  for (let i = 0; i < replay.length; i++) {
    const entry = replay[i];
    const level = stack.length;

    if (entry.level !== level) {
      flags.push(`level_mismatch_at_entry_${i}`);
      break; // replay no longer lines up with our own reconstruction - stop trusting it
    }

    const top = stack[stack.length - 1];
    const axis = level % 2 === 0 ? 'x' : 'z';
    const speed = speedForLevel(level);
    const size = axis === 'x' ? (top.x1 - top.x0) : (top.z1 - top.z0);
    const vw = entry.vw || 800, vh = entry.vh || 800;
    const range = (Math.max(vw, vh) * 0.9) / ISO_X;
    const startPos = -range;

    const tapMs = entry.tapMs;
    if (typeof tapMs !== 'number' || tapMs < 0) {
      flags.push(`bad_tap_time_at_entry_${i}`);
      break;
    }
    // a tap faster than the block could physically have moved into a
    // reasonable position, or absurdly slow, is worth flagging (tune these
    // thresholds against real play data once you have some)
    if (i > 0) tapIntervals.push(tapMs - lastTapMs > 0 ? tapMs : 0);
    lastTapMs = tapMs;

    const pos = posAtElapsed(startPos, range, size, speed, tapMs);
    const box = axis === 'x'
      ? { x0: pos, x1: pos + size, z0: top.z0, z1: top.z1 }
      : { x0: top.x0, x1: top.x1, z0: pos, z1: pos + size };

    const topLo = axis === 'x' ? top.x0 : top.z0, topHi = axis === 'x' ? top.x1 : top.z1;
    const curLo = axis === 'x' ? box.x0 : box.z0, curHi = axis === 'x' ? box.x1 : box.z1;
    const lo = Math.max(topLo, curLo), hi = Math.min(topHi, curHi), overlap = hi - lo;

    if (overlap <= 0.01) {
      missCount++;
      break; // this is how a real run ends - not a flag by itself
    }

    const tol = Math.max((topHi - topLo) * PERFECT_TOL_PCT, PERFECT_TOL_MIN);
    const perfect = Math.abs(overlap - (topHi - topLo)) <= tol;
    const newLo = perfect ? topLo : lo, newHi = perfect ? topHi : hi;
    const nb = axis === 'x'
      ? { x0: newLo, x1: newHi, z0: box.z0, z1: box.z1 }
      : { x0: box.x0, x1: box.x1, z0: newLo, z1: newHi };

    if (perfect) {
      streak += 1;
      perfectCount++;
      if (streak > 5) {
        const growth = BASE * 0.25;
        const pick = entry.widenPick;
        if (!['x0', 'x1', 'z0', 'z1'].includes(pick)) {
          flags.push(`missing_widen_pick_at_entry_${i}`);
        } else {
          if (pick === 'x0') nb.x0 -= growth;
          else if (pick === 'x1') nb.x1 += growth;
          else if (pick === 'z0') nb.z0 -= growth;
          else nb.z1 += growth;
        }
      }
    } else {
      streak = 0;
    }

    stack.push(nb);
    score += 1;
  }

  // --- heuristic flags (tune thresholds once you have real play data) ---
  const total = perfectCount + (score - perfectCount);
  if (total > 15) {
    const perfectRatio = perfectCount / total;
    if (perfectRatio > 0.97) flags.push('suspiciously_high_perfect_ratio');
  }
  if (tapIntervals.length > 10) {
    const variance = sampleVariance(tapIntervals);
    if (variance < 4) flags.push('suspiciously_low_tap_timing_variance'); // bots tend to be too consistent
  }

  return { score, flags, perfectCount, missCount };
}

function sampleVariance(arr) {
  const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
  return arr.reduce((a, b) => a + (b - mean) ** 2, 0) / arr.length;
}

module.exports = { validateRun, BLOCK_H, BASE };
