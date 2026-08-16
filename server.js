// server.js
//
// Same as step 1, but `runs` now lives in a real (hosted) Postgres database
// instead of an in-memory array. Set DATABASE_URL to your Supabase connection
// string (see README.md) and everything else works exactly the same.

require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');
const { validateRun } = require('./replayValidator');

const app = express();
app.use(cors());
app.use(express.json({ limit: '1mb' }));

if (!process.env.DATABASE_URL) {
  console.error(
    '\nDATABASE_URL is not set. Copy .env.example to .env and paste in your ' +
    'Supabase connection string - see README.md for exactly where to find it.\n'
  );
  process.exit(1);
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { rejectUnauthorized: false } // Supabase requires SSL; this is the standard setting for it
});

app.post('/api/validate-run', async (req, res) => {
  const { clientScore, mode, wallet, username, baseSize, replay } = req.body || {};

  if (!Array.isArray(replay)) {
    return res.status(400).json({ error: 'missing or invalid replay' });
  }

  const result = validateRun(replay, baseSize);
  const scoreMismatch = result.score !== clientScore;
  const flagged = result.flags.length > 0 || scoreMismatch;
  const runMode = mode === 'ranked' ? 'ranked' : 'unranked';

  try {
    if (wallet) {
      await pool.query(
        `insert into wallets (address) values ($1) on conflict (address) do nothing`,
        [wallet]
      );
    }

    const { rows } = await pool.query(
      `insert into runs (wallet, username, mode, client_score, validated_score, score_mismatch, flags, flagged)
       values ($1, $2, $3, $4, $5, $6, $7, $8)
       returning id, created_at`,
      [wallet || null, (username || '').slice(0, 16) || null, runMode, clientScore ?? null, result.score, scoreMismatch, result.flags, flagged]
    );

    console.log(
      `[run ${rows[0].id}] ${runMode} wallet=${wallet || '-'} ` +
      `client=${clientScore} validated=${result.score} ` +
      `${flagged ? 'FLAGGED: ' + result.flags.join(',') : 'ok'}`
    );

    res.json({ ok: true, validatedScore: result.score, flagged, flags: result.flags });
  } catch (err) {
    console.error('DB error on /api/validate-run:', err.message);
    res.status(500).json({ error: 'database error' });
  }
});

app.get('/api/runs', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `select id, wallet, mode, client_score, validated_score, score_mismatch, flags, flagged, created_at
       from runs order by created_at desc limit 50`
    );
    res.json(rows);
  } catch (err) {
    console.error('DB error on /api/runs:', err.message);
    res.status(500).json({ error: 'database error' });
  }
});

app.get('/api/leaderboard/today', async (req, res) => {
  try {
    const { rows } = await pool.query(
      `select wallet, username, validated_score as score, mode
       from runs
       where created_at >= date_trunc('day', now() at time zone 'utc')
         and flagged = false
       order by validated_score desc
       limit 10`
    );
    res.json(rows);
  } catch (err) {
    console.error('DB error on /api/leaderboard/today:', err.message);
    res.status(500).json({ error: 'database error' });
  }
});

const PORT = process.env.PORT || 8787;
app.listen(PORT, () => {
  console.log(`Sol Stack validator running at http://localhost:${PORT}`);
  console.log(`Connected to database.`);
});
