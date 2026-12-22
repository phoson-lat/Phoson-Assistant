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
    Pairs labelled `unsure` are left out. The file stays local; without it the report covers the
    objective criteria only.
- Re-run with real traffic once webhooks have filled the `events` table (`body` is erased after 30 days; titles and attributes are kept).

## Scorers

| name | model | how it scores "act" |
|---|---|---|
| `laya_noul` | `convaiinnovations/laya-multilingual` | yes/no (`noul`) question with the criterion as instructions |
| `laya_choice` | same | two-option `choice`, the workaround Laya documents for `noul` |
| `qwen3_reranker_0.6b` | `Qwen/Qwen3-Reranker-0.6B` | p(yes) of the reranker, criterion as query, event as document |
| `qwen3_reranker_0.6b_lean` | same | same scores, without projecting every position onto the vocabulary (CPU cost only) |
| `qwen3_reranker_0.6b_q8_gguf` | `ggml-org/Qwen3-Reranker-0.6B-Q8_0-GGUF` | same model on llama.cpp, with the generic instruction of its GGUF template |
| `d1_2b_q4_gguf`, `d1_omni_2b_q8_gguf`, `d1_omni_600m_q8_gguf` | `LiquidAI/d1-*-GGUF` | P(yes) of a `noul` question on llama.cpp; not fully scored yet, so left out of the report |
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

The `*_gguf` scorers need a running [llama.cpp](https://github.com/ggml-org/llama.cpp) server
(measured with build b13375). Add `--reranking` for the reranker only:

```bash
llama-server -m model.gguf --reranking -t 4 -tb 4 -c 4096 -b 4096 -ub 4096 -np 1 --port 8080 & pid=$!
LLAMA_URL=http://127.0.0.1:8080 LLAMA_PID=$pid uv run python run.py --scorer qwen3_reranker_0.6b_q8_gguf --measure 40
```

`report.py` leaves out runs that did not score every pair.

## Quantization on CPU

The Q8 GGUF keeps the reranker's quality (mean AUROC 0.918, against 0.908) and takes 1.2 GB
instead of 3.1 GB resident, but it is not faster: 3.7 s per event at 4 threads.

PyTorch dynamic int8 (`quantize_dynamic` on the linear layers) is ruled out for the reranker: it
is faster, but the scores stop following the original ones (correlation 0.14 on 290 pairs, and
0.14 to 0.18 on 80 pairs with per-channel weights, with and without `down_proj`).
