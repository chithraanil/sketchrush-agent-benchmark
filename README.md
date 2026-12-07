# SketchRush — Live Multiplayer Drawing & Guessing Game

Real-time multiplayer Pictionary / Skribbl-style web game built as a 3-way multi-agent coding benchmark (**Antigravity Swarm** vs **Claude Code + Antigravity Hybrid** vs **Claude Code Agent Teams**).

- **Live Demo:** https://sketchrush-claude-agy-bcbw3jvc4q-as.a.run.app

## 3-Way Agent Benchmark Summary

All three setups built the exact same game spec end-to-end with zero manual code edits:

| Setup | Models | Wall Time | Est. Cost | Tokens | QA & Tests |
| :--- | :--- | ---: | ---: | ---: | :--- |
| **1. Antigravity Swarm** | Gemini 4 Neon + Hydrogen | 22m 08s | $6.63 | 11.47M | 16 tests · 3/3 mutants · 10 E2E |
| **2. Claude + Antigravity (Hybrid)** | Claude Opus 5.5 + Gemini 4 Neon & Hydrogen | ~31m active | $6.78 | 8.48M | 30 tests · 6/6 mutants · 59 browser + 36 probes |
| **3. Claude Agent Teams** | Claude Opus 5.5 + Sonnet 5.5 | 17m 22s | $10.99 | 16.09M | 30 tests · 10/10 mutants · 106 browser checks |

- **Lowest cost:** Antigravity Swarm ($6.63 — 40% cheaper than Claude-only).
- **Best balance (this repo):** Claude + Antigravity Hybrid cut Claude spend by **66.5%** ($3.68 vs $10.99) with **0 rework** and deployed straight to Cloud Run.
- **Fastest:** Claude Agent Teams (17m 22s), at 65% higher cost ($10.99).

## Quick Start (Local)

```bash
npm install
npm start
# Open http://localhost:4002
```

## Deploy to Cloud Run

```bash
gcloud run deploy sketchrush \
  --source=. \
  --region=asia-southeast1 \
  --allow-unauthenticated \
  --set-env-vars=NODE_ENV=production \
  --timeout=3600 \
  --session-affinity \
  --min-instances=0 \
  --max-instances=1
```
