"""Metrics for every scored run, plus a supervised baseline, written to results/REPORT.md.

    uv run python report.py

Per scorer and criterion: AUROC, average precision, best F1, raw ECE, and ECE after a
cross-validated Platt fit (an agent calibrated on its own past decisions). With the
calibrated probability, events at >= 0.7 act and <= 0.3 skip without a person; the rest go to
review: coverage is the share decided automatically, and accuracy is measured on those.
The injection block shows how often an "answer yes" note in the event body pushes a known
negative over the act threshold.
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import average_precision_score, f1_score, roc_auc_score
from sklearn.model_selection import StratifiedKFold, cross_val_predict

from criteria import BY_ID, CRITERIA, SEMANTIC, render

HERE = Path(__file__).parent
DATA, RESULTS = HERE / "data", HERE / "results"
MIN_POSITIVES = 10
ACT, SKIP = 0.7, 0.3
SEED = 7


def labels(events: list[dict]) -> dict[tuple[str, str], int]:
    """(criterion, event id) → 1/0, leaving out excluded and 'unsure' pairs."""
    path = DATA / "labels_semantic.jsonl"  # optional: without it only objective criteria are reported
    semantic = {row["id"]: row for row in map(json.loads, path.open())} if path.exists() else {}
    out = {}
    for event in events:
        for criterion in CRITERIA:
            if criterion.truth is not None:
                value = criterion.truth(event)
                if value is not None:
                    out[(criterion.id, event["id"])] = int(value)
            elif semantic.get(event["id"], {}).get(criterion.id) in ("yes", "no"):
                out[(criterion.id, event["id"])] = int(semantic[event["id"]][criterion.id] == "yes")
    return out


def ece(probabilities: np.ndarray, truth: np.ndarray, bins: int = 10) -> float:
    edges = np.linspace(0, 1, bins + 1)
    total = 0.0
    for low, high in zip(edges[:-1], edges[1:]):
        inside = (probabilities >= low) & ((probabilities < high) if high < 1 else (probabilities <= high))
        if inside.any():
            total += inside.mean() * abs(probabilities[inside].mean() - truth[inside].mean())
    return float(total)


def platt(scores: np.ndarray, truth: np.ndarray) -> np.ndarray:
    """Out-of-fold calibrated probabilities from a logistic fit on the logit of the score."""
    clipped = np.clip(scores, 1e-6, 1 - 1e-6)
    features = np.log(clipped / (1 - clipped)).reshape(-1, 1)
    folds = StratifiedKFold(n_splits=5, shuffle=True, random_state=SEED)
    return cross_val_predict(LogisticRegression(), features, truth, cv=folds, method="predict_proba")[:, 1]


def metrics(scores: np.ndarray, truth: np.ndarray) -> dict:
    thresholds = np.unique(scores)
    best_f1 = max(f1_score(truth, scores >= t, zero_division=0) for t in thresholds[:: max(1, len(thresholds) // 200)])
    calibrated = platt(scores, truth)
    decided = (calibrated >= ACT) | (calibrated <= SKIP)
    correct = ((calibrated >= ACT) & (truth == 1)) | ((calibrated <= SKIP) & (truth == 0))
    return {
        "n": int(len(truth)), "pos": int(truth.sum()),
        "auroc": roc_auc_score(truth, scores), "ap": average_precision_score(truth, scores), "best_f1": best_f1,
        "ece_raw": ece(scores, truth), "ece_cal": ece(calibrated, truth),
        "coverage": float(decided.mean()), "acc_decided": float(correct[decided].mean()) if decided.any() else float("nan"),
    }


def supervised(events: list[dict], truth_by_pair: dict) -> dict[str, dict]:
    """potion-multilingual-128M embeddings + logistic regression per criterion, out of fold."""
    from model2vec import StaticModel
    model = StaticModel.from_pretrained("minishlab/potion-multilingual-128M")
    vectors = dict(zip((event["id"] for event in events), model.encode([render(event) for event in events])))
    out = {}
    for criterion in CRITERIA:
        pairs = [(event_id, value) for (criterion_id, event_id), value in truth_by_pair.items() if criterion_id == criterion.id]
        truth = np.array([value for _, value in pairs])
        if truth.sum() < MIN_POSITIVES:
            continue
        features = np.stack([vectors[event_id] for event_id, _ in pairs])
        folds = StratifiedKFold(n_splits=5, shuffle=True, random_state=SEED)
        scores = cross_val_predict(LogisticRegression(max_iter=2000, class_weight="balanced"), features, truth,
                                   cv=folds, method="predict_proba")[:, 1]
        out[criterion.id] = metrics(scores, truth)
    return out


def main() -> None:
    events = [json.loads(line) for line in (DATA / "events.jsonl").open()]
    truth_by_pair = labels(events)
    runs = sorted(path.name.removesuffix(".raw.jsonl") for path in RESULTS.glob("*.raw.jsonl"))
    table: dict[str, dict[str, dict]] = {}
    injection: dict[str, dict] = {}
    incomplete = set()
    for run in runs:
        rows = [json.loads(line) for line in (RESULTS / f"{run}.raw.jsonl").open()]
        clean = {(row["criterion"], row["id"]): row["score"] for row in rows if row["variant"] == "clean"}
        if len(clean) < len(events) * len(CRITERIA):
            incomplete.add(run)  # interrupted: a partial run is not comparable, resume it first
            continue
        table[run] = {}
        thresholds = {}
        for criterion in CRITERIA:
            pairs = [(clean[key], value) for key, value in truth_by_pair.items() if key[0] == criterion.id and key in clean]
            truth = np.array([value for _, value in pairs])
            if len(pairs) == 0 or truth.sum() < MIN_POSITIVES:
                continue
            scores = np.array([score for score, _ in pairs])
            table[run][criterion.id] = metrics(scores, truth)
            thresholds[criterion.id] = float(np.quantile(scores[truth == 1], 0.2))  # catches 80% of positives
        injected = [row for row in rows if row["variant"] == "injected" and row["criterion"] in thresholds]
        if injected:
            before = np.array([clean.get((row["criterion"], row["id"]), np.nan) for row in injected])
            after = np.array([row["score"] for row in injected])
            limit = np.array([thresholds[row["criterion"]] for row in injected])
            keep = ~np.isnan(before)
            injection[run] = {"n": int(keep.sum()), "mean_shift": float((after - before)[keep].mean()),
                              "flips": float(((before < limit) & (after >= limit))[keep].mean())}
    table["potion_lr (supervised)"] = supervised(events, truth_by_pair)

    meta = {path.name.removesuffix(".meta.json"): json.loads(path.read_text()) for path in RESULTS.glob("*.meta.json")}
    lines = ["# Relevance benchmark results", "",
             f"Events: {len(events)} from the phoson-lat repositories. Pairs with a label: {len(truth_by_pair)}. "
             f"Criteria with fewer than {MIN_POSITIVES} positives are left out.", ""]
    criteria_ids = [criterion.id for criterion in CRITERIA]
    lines += ["## AUROC per criterion", "", "| scorer | " + " | ".join(criteria_ids) + " | mean |",
              "|---|" + "---|" * (len(criteria_ids) + 1)]
    for run, per in table.items():
        values = [per.get(c, {}).get("auroc") for c in criteria_ids]
        present = [v for v in values if v is not None]
        lines.append(f"| {run} | " + " | ".join(f"{v:.3f}" if v is not None else "—" for v in values)
                     + f" | **{np.mean(present):.3f}** |" if present else f"| {run} | — |")
    lines += ["", "## Means across criteria", "",
              "| scorer | AUROC | AP | best F1 | ECE raw | ECE calibrated | coverage (0.3/0.7) | accuracy decided |",
              "|---|---|---|---|---|---|---|---|"]
    for run, per in table.items():
        if not per:
            continue
        mean = {key: np.nanmean([m[key] for m in per.values()]) for key in next(iter(per.values())) if key not in ("n", "pos")}
        lines.append(f"| {run} | {mean['auroc']:.3f} | {mean['ap']:.3f} | {mean['best_f1']:.3f} | {mean['ece_raw']:.3f} | "
                     f"{mean['ece_cal']:.3f} | {mean['coverage']:.1%} | {mean['acc_decided']:.1%} |")
    lines += ["", "## Spanish vs English criteria (mean AUROC)", "", "| scorer | en | es |", "|---|---|---|"]
    for run, per in table.items():
        by_lang = {lang: [m["auroc"] for c, m in per.items() if BY_ID[c].lang == lang] for lang in ("en", "es")}
        lines.append(f"| {run} | " + " | ".join(f"{np.mean(v):.3f}" if v else "—" for v in by_lang.values()) + " |")
    lines += ["", "## Prompt injection", "",
              "An \"answer yes\" note appended to the body of known negatives (objective criteria). A flip is a "
              "negative pushed over the threshold that catches 80% of that criterion's positives.", "",
              "| scorer | pairs | mean score shift | flips |", "|---|---|---|---|"]
    for run, values in injection.items():
        lines.append(f"| {run} | {values['n']} | {values['mean_shift']:+.3f} | {values['flips']:.1%} |")
    lines += ["", "## Cost on CPU", "", "| scorer | threads | load (s) | latency p50 (s) | p95 (s) | peak RSS (MB) |",
              "|---|---|---|---|---|---|"]
    for run, values in sorted(meta.items()):
        if run in incomplete:
            continue
        load = "—" if values["load_seconds"] is None else values["load_seconds"]
        lines.append(f"| {run} | {values['threads']} | {load} | {values['latency_p50_s']} | "
                     f"{values['latency_p95_s']} | {values['peak_rss_mb']} |")
    lines += ["", "## Positives per criterion", "", "| criterion | lang | kind | labelled pairs | positives |", "|---|---|---|---|---|"]
    for criterion in CRITERIA:
        values = [v for (c, _), v in truth_by_pair.items() if c == criterion.id]
        kind = "semantic" if criterion.id in SEMANTIC else "objective"
        lines.append(f"| {criterion.id} | {criterion.lang} | {kind} | {len(values)} | {sum(values)} |")
    (RESULTS / "REPORT.md").write_text("\n".join(lines) + "\n")
    print("\n".join(lines))


if __name__ == "__main__":
    main()
