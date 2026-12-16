"""Zero-shot relevance scorers: each maps (criterion, event text) to a score in [0, 1] meaning "act"."""
from __future__ import annotations

from typing import Protocol

import torch

RERANKER_INSTRUCTION = "Decide whether this GitHub event matches the agent's criteria for waking up."


class Scorer(Protocol):
    name: str

    def score(self, criterion: str, text: str) -> float: ...


class LayaScorer:
    """convaiinnovations/laya-multilingual through the laya package.

    `noul` asks a yes/no question; `choice` emulates it with two options, the workaround
    Laya documents (decision-model's exp_a0_noul_workaround found bare keys work as well).
    """

    def __init__(self, mode: str, device: str = "cpu"):
        import laya
        self.mode = mode
        self.name = f"laya_{mode}"
        self.agent = laya.load("convaiinnovations/laya-multilingual", device=device)

    def score(self, criterion: str, text: str) -> float:
        if self.mode == "noul":
            answer = self.agent.predict(text, {"q": {"type": "noul", "instructions": criterion}})["answers"]["q"]
            return float(answer["noul"])
        question = {"type": "choice", "instructions": f"Does this event match the criterion? {criterion}",
                    "criteria": {"A": "yes, it matches the criterion", "B": "no, it does not match"}}
        answer = self.agent.predict(text, {"q": question})["answers"]["q"]
        return float(answer["probabilities"].get("A", 0.0))


class QwenRerankerScorer:
    """Qwen/Qwen3-Reranker-0.6B: p(yes) over {yes, no} for the last token, as its model card describes."""

    name = "qwen3_reranker_0.6b"
    MAX_LENGTH = 2048

    def __init__(self, device: str = "cpu"):
        from transformers import AutoModelForCausalLM, AutoTokenizer
        model_id = "Qwen/Qwen3-Reranker-0.6B"
        self.device = device
        self.tokenizer = AutoTokenizer.from_pretrained(model_id, padding_side="left")
        dtype = torch.float32 if device == "cpu" else torch.float16
        self.model = AutoModelForCausalLM.from_pretrained(model_id, torch_dtype=dtype).to(device).eval()
        self.yes = self.tokenizer.convert_tokens_to_ids("yes")
        self.no = self.tokenizer.convert_tokens_to_ids("no")
        self.prefix = self.tokenizer.encode(
            "<|im_start|>system\nJudge whether the Document meets the requirements based on the Query and the Instruct "
            "provided. Note that the answer can only be \"yes\" or \"no\".<|im_end|>\n<|im_start|>user\n", add_special_tokens=False)
        self.suffix = self.tokenizer.encode("<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n", add_special_tokens=False)

    @torch.inference_mode()
    def score(self, criterion: str, text: str) -> float:
        # The event goes in the document slot only; the instruction and query are ours.
        pair = f"<Instruct>: {RERANKER_INSTRUCTION}\n<Query>: {criterion}\n<Document>: {text}"
        body = self.tokenizer.encode(pair, add_special_tokens=False)[: self.MAX_LENGTH - len(self.prefix) - len(self.suffix)]
        ids = torch.tensor([self.prefix + body + self.suffix], device=self.device)
        logits = self.model(input_ids=ids).logits[0, -1, [self.no, self.yes]].float()
        return float(torch.softmax(logits, dim=-1)[1])


class NliScorer:
    """MoritzLaurer/mDeBERTa-v3-base-xnli-multilingual-nli-2mil7: entailment vs contradiction."""

    name = "nli_mdeberta"

    def __init__(self, device: str = "cpu"):
        from transformers import AutoModelForSequenceClassification, AutoTokenizer
        model_id = "MoritzLaurer/mDeBERTa-v3-base-xnli-multilingual-nli-2mil7"
        self.device = device
        self.tokenizer = AutoTokenizer.from_pretrained(model_id)
        self.model = AutoModelForSequenceClassification.from_pretrained(model_id).to(device).eval()
        labels = {name.lower(): index for index, name in self.model.config.id2label.items()}
        self.entail, self.contradict = labels["entailment"], labels["contradiction"]

    @torch.inference_mode()
    def score(self, criterion: str, text: str) -> float:
        hypothesis = f"This event matches the criterion: {criterion}"
        inputs = self.tokenizer(text, hypothesis, truncation="only_first", max_length=512, return_tensors="pt").to(self.device)
        logits = self.model(**inputs).logits[0, [self.contradict, self.entail]].float()
        return float(torch.softmax(logits, dim=-1)[1])


def build(name: str, device: str = "cpu") -> Scorer:
    if name == "laya_noul":
        return LayaScorer("noul", device)
    if name == "laya_choice":
        return LayaScorer("choice", device)
    if name == "qwen3_reranker_0.6b":
        return QwenRerankerScorer(device)
    if name == "nli_mdeberta":
        return NliScorer(device)
    raise SystemExit(f"Unknown scorer: {name}")


ZERO_SHOT = ("laya_noul", "laya_choice", "qwen3_reranker_0.6b", "nli_mdeberta")
