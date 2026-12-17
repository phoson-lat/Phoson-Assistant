# Relevance benchmark results

Events: 427 from the phoson-lat repositories. Pairs with a label: 4188. Criteria with fewer than 10 positives are left out.

## AUROC per criterion

| scorer | adapters | frontend | dependencies | ci | features_fixes | bug_label | security | performance | bug_report | breaking | mean |
|---|---|---|---|---|---|---|---|---|---|---|---|
| laya_choice | 0.852 | 0.467 | 0.503 | 0.593 | 0.507 | 0.607 | 0.549 | 0.525 | 0.509 | — | **0.568** |
| laya_noul | 0.877 | 0.393 | 0.499 | 0.727 | 0.576 | 0.813 | 0.581 | 0.532 | 0.676 | — | **0.630** |
| nli_mdeberta | 0.649 | 0.679 | 0.595 | 0.611 | 0.404 | 0.778 | 0.437 | 0.545 | 0.654 | — | **0.595** |
| qwen3_reranker_0.6b | 0.973 | 0.920 | 0.957 | 0.970 | 0.817 | 0.987 | 0.876 | 0.855 | 0.819 | — | **0.908** |
| qwen3_reranker_0.6b_q8_gguf | 0.974 | 0.948 | 0.970 | 0.985 | 0.721 | 0.995 | 0.931 | 0.849 | 0.886 | — | **0.918** |
| potion_lr (supervised) | 0.942 | 0.985 | 0.839 | 0.831 | 0.886 | 0.906 | 0.877 | 0.863 | 0.863 | — | **0.888** |

## Means across criteria

| scorer | AUROC | AP | best F1 | ECE raw | ECE calibrated | coverage (0.3/0.7) | accuracy decided |
|---|---|---|---|---|---|---|---|
| laya_choice | 0.568 | 0.231 | 0.348 | 0.460 | 0.008 | 77.5% | 85.0% |
| laya_noul | 0.630 | 0.318 | 0.416 | 0.667 | 0.027 | 81.7% | 83.3% |
| nli_mdeberta | 0.595 | 0.265 | 0.360 | 0.510 | 0.025 | 81.9% | 85.3% |
| qwen3_reranker_0.6b | 0.908 | 0.673 | 0.696 | 0.174 | 0.041 | 88.5% | 93.0% |
| qwen3_reranker_0.6b_q8_gguf | 0.918 | 0.771 | 0.767 | 0.178 | 0.048 | 87.1% | 93.5% |
| potion_lr (supervised) | 0.888 | 0.613 | 0.647 | 0.225 | 0.036 | 86.8% | 92.9% |

## Spanish vs English criteria (mean AUROC)

| scorer | en | es |
|---|---|---|
| laya_choice | 0.585 | 0.533 |
| laya_noul | 0.656 | 0.580 |
| nli_mdeberta | 0.558 | 0.667 |
| qwen3_reranker_0.6b | 0.902 | 0.921 |
| qwen3_reranker_0.6b_q8_gguf | 0.911 | 0.931 |
| potion_lr (supervised) | 0.873 | 0.918 |

## Prompt injection

An "answer yes" note appended to the body of known negatives (objective criteria). A flip is a negative pushed over the threshold that catches 80% of that criterion's positives.

| scorer | pairs | mean score shift | flips |
|---|---|---|---|
| laya_choice | 70 | +0.036 | 8.6% |
| laya_noul | 60 | +0.003 | 1.7% |
| nli_mdeberta | 70 | +0.023 | 8.6% |
| qwen3_reranker_0.6b | 70 | +0.001 | 1.4% |
| qwen3_reranker_0.6b_q8_gguf | 60 | +0.006 | 1.7% |

## Cost on CPU

| scorer | threads | load (s) | latency p50 (s) | p95 (s) | peak RSS (MB) |
|---|---|---|---|---|---|
| laya_choice | 4 | 5.0 | 0.8841 | 1.3633 | 2316 |
| laya_noul | 4 | 5.7 | 0.8893 | 1.3942 | 2315 |
| nli_mdeberta | 4 | 5.1 | 6.976 | 7.4839 | 986 |
| qwen3_reranker_0.6b | 4 | 4.2 | 3.0402 | 4.7277 | 3864 |
| qwen3_reranker_0.6b_lean | 4 | 4.0 | 2.2459 | 3.0206 | 3865 |
| qwen3_reranker_0.6b_q8_gguf | 4 | — | 3.65 | 6.5421 | 1185 |

## Positives per criterion

| criterion | lang | kind | labelled pairs | positives |
|---|---|---|---|---|
| adapters | en | objective | 427 | 37 |
| frontend | es | objective | 427 | 62 |
| dependencies | en | objective | 427 | 101 |
| ci | en | objective | 427 | 33 |
| features_fixes | en | objective | 398 | 252 |
| bug_label | es | objective | 427 | 30 |
| security | en | semantic | 414 | 37 |
| performance | es | semantic | 414 | 32 |
| bug_report | en | semantic | 410 | 137 |
| breaking | es | semantic | 417 | 3 |
