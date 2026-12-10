# Swift Home

**Fly Kit home together.** A multiplayer 3D storybook flight built on Supabase Realtime for Supabase Builder Day Singapore.

A storm scattered the flock. Kit, the youngest swift, has to fly through sea arches, a drowned town and shipwrecks to reach the lighthouse before dark. Everyone flies the same course each day, so you can see other players as ghost birds in real time.

- **Play:** https://fly-bird-3d.vercel.app
- **Live dashboard:** https://fly-bird-3d.vercel.app/dashboard.html
- **Fly with friends:** press "Fly with friends" on the title screen to get a private room link.

## How to play

Mouse or touch only. Click the left half of the screen to beat the left wing (Kit drifts right) and the right half for the right wing (Kit drifts left). Alternate to climb. Fly through 34 windows across three chapters to reach home.

## How it uses Supabase

| Feature | Supabase piece |
|---|---|
| Players without sign-up | Anonymous sign-ins |
| Saved runs and daily leaderboard | Postgres table `runs` with RLS (public read, insert own) and a `daily_best` view |
| Cheat guard | Check constraints, e.g. a run can't be faster than the course allows |
| "N swifts flying" | Realtime Presence on `flight:<room>:<date>` |
| Ghost birds of other players | Realtime Broadcast of position and wingbeats at ~10 Hz, interpolated client-side |
| "Golden Swift 93 made it home" toasts and the live dashboard | Realtime Postgres Changes on `runs` |

Schema: [`supabase/schema.sql`](supabase/schema.sql).

## Built with

three.js for rendering, Blender for every 3D model (generated from Python in [`blender/build_assets.py`](blender/build_assets.py)), Supabase for data and realtime, Vercel for hosting.

Rebuild the models:

```
blender -b --python blender/build_assets.py -- blender/out
python3 blender/pack_assets.py
```

Tests: [`tests/multiplayer`](tests/multiplayer) has a two-player test against a Supabase mock (`run.cjs`) and a live smoke test against the deployed site (`live.cjs`).
