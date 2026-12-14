# LOAR handoff for 3D Factoryline

For LOAR (`loar.fun`, `EcosystemNetwork/loar`). What we actually called on `https://api.loar.fun` on 13 Dec 2026, and what production needs. Items marked **proposal** were not in the live API we used.

Greenwood universe we queried: `0xe9195753dbf2933d6fd2f71227f900af914428dd` (last 20 bytes of keccak256(`loar:offchain:greenwood-outlaws`)).

## Used today

**List.** `GET /trpc/entities.list?batch=1&input=` URL-encoded `{"0":{"universeAddress","limit":200,"cursor"?}}`. No auth. Body shape we parsed: `[{ result: { data: { entities, nextCursor } } }]`. One page returned 126 entities and `nextCursor: null` (107 `person`, 10 `thing`, 6 `place`, 2 `faction`, 1 `organization`).

**Get.** `GET /trpc/entities.get?batch=1&input={"0":{"entityId","universeAddress"}}`. No auth. We read `metadata.modelUrl`, `metadata.model3d.glbUrl`, `metadata.puppet.riggedModelUrl`.

**Person fields we branched on:** `id`, `name`, `kind`, `description`, `imageUrl`, `metadata.bodyType`, `metadata.role`, `metadata.equipment` (array length only), plus the model URLs above. A person is a factory job if any of model, rig, or equipment is missing. Missing model also counts as missing texture.

**What that list contained:** 6 lore leads (Wren Ashby, Big Tobin, Brother Aldo, Mira Fenn, Sheriff Morcant Vell, Sir Garrick Thorne) had no `imageUrl`, no model, no rig, `equipment: []`. 101 outlaw samples had Firebase `modelUrl` and `riggedModelUrl`, portraits, and `equipment: []`. 10 `thing` entities had models (quiver, cape, shield, …) and no attachment data we could use.

**GLB fetch.** Rigged outlaw GLBs are `https://firebasestorage.googleapis.com/...` (~8MB on one HEAD). That host sent no `Access-Control-Allow-Origin`, so the browser cannot load them in three.js. We proxy `GET /api/loar/model?entityId=` and only follow `https` URLs on `firebasestorage.googleapis.com`, capped at 20MB.

**Write-back (implemented, not called).** On whenever `LOAR_API_KEY` is set; `LOAR_WRITEBACK=false` opts out. Then `POST /v1/universes/{universeId}/submissions` with `Authorization: Bearer <LOAR_API_KEY>` and:

```json
{ "kind": "model", "entityId": "<uuid>", "url": "https://…", "title": "…", "rights": "original", "notes": "…" }
```

`GET /v1/universes/{id}` without a key returned **401** `Authentication required`. Docs in the LOAR repo say the key also works as `X-API-Key`, needs scope `universes.submit`, and approval (not this POST) attaches the GLB. We never got a 2xx from submissions.

**Other observations.** `GET /` is `OK`. `GET /health` returned JSON and `x-ratelimit-limit: 300` / `x-ratelimit-remaining`. Window was not documented on that response. tRPC `entities.list` accepts `limit` up to 200 and a `cursor` (`nextCursor` from the previous page). No webhook was subscribed.

## Must-have

1. **Backlog query.** Inferring “needs 3D” from empty URLs marks all 101 outlaws as gear jobs because `equipment` is `[]`. **Proposal:** `GET /v1/universes/{universeId}/factory-backlog?cursor&limit` (public read, or `universes.read`) returning only characters missing a step:

```json
{ "jobs": [{ "entityId", "name", "missing": ["model","texture","rig","equip"], "portraitUrl", "modelUrl", "riggedModelUrl" }], "nextCursor" }
```

2. **Equipment spec.** Equip and fit check need a mesh, a bone, and a scale. **Proposal:** on the person, `metadata.equipment[]`:

```json
{ "itemEntityId", "slot": "back", "bone": "spine_03", "modelUrl", "scale": 1 }
```

`thing` entities should carry the same `slot` / `bone` / `scale`. Without this, Factoryline cannot attach LOAR gear.

3. **Stable asset URLs + CORS.** Firebase token URLs are not a contract, and they block the viewer. **Proposal:** `GET /v1/universes/{universeId}/entities/{entityId}/model.glb` with `Access-Control-Allow-Origin` (or a documented CDN). Prefer `riggedModelUrl` when present. Keep URLs valid longer than a single browser session.

4. **Write-back that can be automated.** Today’s submission POST is the right *review* door, but it needs a documented machine response (`201` + `submissionId`) and a way to learn `approved` / `rejected`. **Proposal:** accept the JSON we already send, and `GET /v1/universes/{id}/submissions/{submissionId}` with the same Bearer key (`universes.submit` to create, `universes.read` to poll). Do not require SIWE for this path. Direct `entities.update` stays owner-only.

5. **API keys for production.** Public `entities.list` is enough for a demo. Production write-back needs a key scoped to one universe: `universes.read` + `universes.submit`. Please document rate limit (the `300` header’s window) and `429` + `Retry-After` on tRPC and `/v1`.

## Nice-to-have

6. **Rig metadata.** We never read bone lists. **Proposal:** `metadata.puppet`: `{ "riggedModelUrl", "spec": "mixamo"|"tripo", "bones": ["spine_03","hand_r"] }`. Fit check currently guesses those names.

7. **Reference images.** Lore leads had `imageUrl: null`, so Generate has no portrait. **Proposal:** `metadata.references[]` of `{ "slot": "front"|"side"|"back", "url" }` plus the existing portrait.

8. **Factory job status on the entity.** **Proposal:** `metadata.factory`: `{ "stage": "fit", "status": "needs_human"|"shipped", "sandboxId", "reportUrl", "updatedAt" }` written only when a submission is approved, so the board is not the only copy.

9. **Webhook for new backlog.** LOAR’s universe API already has owner webhooks in the server source; we did not call them. **Proposal:** event `factory.job.ready` to a URL we register, body `{ "universeId", "entityId", "missing": ["model"] }`, signed with a secret you issue. Polling `factory-backlog` remains the fallback.

10. **Pagination contract.** Please keep `nextCursor` opaque and stable if a row is inserted mid-page. Our client stops after 8 pages (`limit` 200).

Guesses above are proposals. The list/get shapes, the empty `equipment` arrays, the Firebase GLBs, the 401 on `/v1/universes/{id}`, and the submission body are what Factoryline does today.
