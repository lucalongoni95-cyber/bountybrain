# 🧠 BountyBrain

**A personal agent for open-source bounty hunting that never starts from zero.**
Built for [Fly.io Hack-mas 2026](https://fly.io/hackmas/) (26 Dec 2026 – 1 Jan 2027), targeting the Pinecone partner prize.

BountyBrain remembers every issue and PR you've worked on — wins, losses, and the lesson from each — in **Pinecone vector memory**. Paste a new bounty issue and it:

1. **Embeds** the issue with Pinecone's hosted `multilingual-e5-large` model,
2. **Semantically searches** your memory (Pinecone index query) for similar past hunts,
3. **Reranks** the candidates with Pinecone's hosted `bge-reranker-v2-m3`,
4. **Scores** fit / effort / payout-rate against your own track record → `ATTACK`, `MAYBE`, or `SKIP`,
5. **Drafts an attack plan** that reuses patterns and lessons from your past wins (including the expensive ones).

It lives on a **Fly.io Sprite** and talks to Pinecone exclusively through the **Sprites connector gateway** — there are **zero API keys on the box**. The gateway authenticates the Sprite's identity and attaches the stored credential.

## Architecture

```
Browser ──► Sprite HTTP service (:8080, zero-dep Node)
              │
              ├─ GET  <gateway>/list                     connector discovery (cached, refreshed)
              ├─ POST <gateway>/pinecone/<conn>/embed    multilingual-e5-large
              ├─ POST <gateway>/pinecone/<conn>/indexes/bountybrain/query
              ├─ POST <gateway>/pinecone/<conn>/indexes/bountybrain/upsert
              └─ POST <gateway>/pinecone/<conn>/rerank   bge-reranker-v2-m3

Gateway base:  Sprites 2 → http://sprite.internal/v1/gateway
               Sprites 1 → https://api.sprites.dev/v1/gateway
No Authorization header is ever sent by the app.
```

Every Pinecone call is defensive: if the connector is missing or a call fails, BountyBrain falls back to a local in-memory vector store (deterministic hashing embeddings + cosine search) and the UI badge clearly shows **🌲 Pinecone LIVE** vs **💾 Local fallback**. The demo never breaks.

### Code map

| File | What |
|---|---|
| `src/server.mjs` | Zero-dependency HTTP server + agent loop (`/api/status`, `/api/memories`, `/api/analyze`, `/api/remember`) |
| `src/pinecone.mjs` | Gateway discovery (`/list`, both Sprites 1/2 bases) + Pinecone embed/query/upsert/rerank |
| `src/memory.mjs` | Local fallback vector store + seed memories (realistic past wins/losses) |
| `src/scoring.mjs` | Fit/effort/payout scoring + attack-plan drafting (pure, unit-tested) |
| `public/index.html` | Single-page dark UI: verdict gauges, closest memories, plan, retrieval trace, memory timeline |
| `test/` | 10 tests, `npm test`, all green |

## Run locally

```bash
npm test          # 10 tests
npm start         # http://localhost:8080  (local fallback memory)
```

Open the page, hit **“Ask BountyBrain →”** — the prefilled demo issue matches the seeded CLI-formatter win and returns an `ATTACK` verdict with the lesson attached.

## Deploy on a Sprite

1. **Create a Fly.io account** and a Sprite named e.g. `bountybrain` (dashboard or `sprite` CLI).
2. **Attach the Pinecone connector**: Fly dashboard → your org → **Connectors** → Pinecone → connect (your Pinecone API key lives in the org, never on the Sprite) → grant this Sprite access. In Pinecone, create an index named **`bountybrain`** (dimension **1024**, cosine — matches `multilingual-e5-large`). A different name works via `PINECONE_INDEX` env.
3. **Copy the code** into the Sprite (git clone your repo, or `sprite` file copy) and start it as a service:
   ```bash
   cd bountybrain
   sprite-env services create --http-port 8080 -- npm start
   ```
   (If your Sprite CLI version differs, any process manager that runs `node src/server.mjs` on `$PORT`/8080 works.)
4. **Verify**: open the Sprite's public URL — the badge should read **🌲 Pinecone LIVE via Sprites connector**. Inside the Sprite, `sprite-env connectors find pinecone` shows the gateway URL; `curl http://localhost:8080/api/status` shows discovery state.
5. **Seed Pinecone memory** (optional but recommended for the demo): `POST /api/remember` each past win — or just use the app; new memories upsert into Pinecone automatically when the connector is live.

## Submission (Hack-mas)

- **Code link:** your public GitHub repo for this project.
- **Demo:** 60-second screen recording — open the live Sprite URL, point at the 🌲 Pinecone LIVE badge, run the prefilled issue, show verdict + closest memory + lesson + attack plan, scroll the memory timeline.
- **Description (2 sentences):**
  > BountyBrain is a personal bounty-hunting agent living on a Fly.io Sprite: it remembers every open-source issue and PR I've worked on in Pinecone vector memory, then embeds, searches and reranks that memory to score any new bounty and draft an attack plan from my own past wins. It reaches Pinecone only through the Sprites connector gateway, so there are zero API keys on the box.
- **Social post draft** (X/Bluesky/LinkedIn/Reddit, tag @flydotio, attach demo video):
  > 🧠🌲 Meet BountyBrain, my Hack-mas agent on a @flydotio Sprite. It remembers every open-source bounty I've hunted in Pinecone vector memory — paste a new issue and it embeds, searches + reranks my past wins (bge-reranker-v2-m3), scores fit/effort/payout, and drafts the attack plan. Zero API keys on the box: Pinecone via Sprites connectors only. Demo 👇

## Notes

- AI tools were used to build this, as explicitly allowed by the Hack-mas rules.
- Seed memories are realistic demo data based on the author's actual bounty work; replace with your own via `/api/remember`.
- `BB_OFFLINE=1` skips gateway discovery (used by tests / pure-local runs).
