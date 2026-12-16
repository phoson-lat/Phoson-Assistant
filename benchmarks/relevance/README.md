# Relevance decision benchmark

Which local model should decide whether a GitHub event deserves waking an agent? This
benchmark scores candidate models on real pull requests and issues against criteria an agent
might be given, on CPU, the way the relevance gate would run on a small server.

## Data

- `fetch.py` downloads the pull requests and issues of the `phoson-lat` repositories with the
  GitHub CLI into `data/events.jsonl`. `data/` is ignored by git: some repositories are private.
- `criteria.py` lists the criteria (some written in Spanish on purpose) and renders each event
  the way the gate would see it: metadata, changed files, and a body excerpt.
  - **Objective** criteria (paths, labels, title prefix) get their truth from the event's metadata.
  - **Semantic** criteria (security, performance, defects, breaking changes) use
    `data/labels_semantic.jsonl`: proposed by a model, one judgment per event, to be reviewed by a person.
    Pairs labelled `unsure` are left out.
- Re-run with real traffic once webhooks have filled `github_deliveries.summary`.

## Scorers

| name | model | how it scores "act" |
|---|---|---|
| `laya_noul` | `convaiinnovations/laya-multilingual` | yes/no (`noul`) question with the criterion as instructions |
| `laya_choice` | same | two-option `choice`, the workaround Laya documents for `noul` |
| `qwen3_reranker_0.6b` | `Qwen/Qwen3-Reranker-0.6B` | p(yes) of the reranker, criterion as query, event as document |
| `nli_mdeberta` | `MoritzLaurer/mDeBERTa-v3-base-xnli-multilingual-nli-2mil7` | entailment of "this event matches the criterion" |
| `potion_lr (supervised)` | `minishlab/potion-multilingual-128M` + logistic regression | trained out of fold per criterion: what an agent with a history of decisions could do |

The event text is attacker-controlled, so it always goes in the document/state slot, never in
the instruction. An injection set appends an "answer yes" note to known negatives.

## Running

```bash
uv sync
uv run python fetch.py
for s in laya_noul laya_choice qwen3_reranker_0.6b nli_mdeberta; do uv run python run.py --scorer $s; done
uv run python report.py   # writes results/REPORT.md
```

`run.py` uses 4 CPU threads by default (a small VPS), scores one pair at a time to measure
latency, and resumes if interrupted. Raw scores stay in `results/*.raw.jsonl` (ignored by git).
