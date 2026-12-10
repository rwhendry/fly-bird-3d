# Swift Home

A 3D flappy-style story game built for Supabase Builder Day Singapore.

A storm scattered the flock. Kit, the youngest swift, has to fly through sea arches, a drowned town and shipwrecks to reach the lighthouse before dark.

- **Play:** mouse only. Click the left half of the screen to beat the left wing and the right half for the right wing. Alternate to climb.
- **3D:** three.js, with models built in Blender from `blender/build_assets.py` and packed into `assets.js`.
- **Supabase:** global leaderboard and live multiplayer (in progress).

Rebuild the models:

```
blender -b --python blender/build_assets.py -- blender/out
python3 blender/pack_assets.py
```
