# Model retest: thinking controls and tour latency

Same two saved Paris block inputs; same production tour prompts; fresh CLI sessions; full trials run sequentially. Model order was reversed on the second block.
Inputs already contain discovered places and enrichment, so these timings exclude place discovery and the research queue. Each full run includes the parallel opening, fresh web research, and researched continuation.
Credentials passed through an ephemeral loopback observer only to api.anthropic.com. Only model/thinking/effort/status metadata were saved from API requests. The observer adds the same local hop to every full trial.
An initial trial was discarded after a 10-second observer timeout; all reported trials used a 255-second idle timeout.

| Configuration | Block | Opening | Research | Writer | Researched first part | Full result | Words | Searches |
|---|---|---:|---:|---:|---:|---:|---:|---:|
| haiku45-off | 0db0bb | 8.3 s | 69.5 s | 19.4 s | 72.4 s | 88.9 s | 1214 | 20 |
| sonnet55-low | 0db0bb | 3.0 s | 58.5 s | 10.9 s | 60.8 s | 69.3 s | 713 | 5 |
| haiku55-low | 0db0bb | 6.3 s | 49.9 s | 23.8 s | 70.7 s | 73.8 s | 489 | 9 |
| sonnet5-off | 0db0bb | 10.7 s | 65.6 s | 18.8 s | 72.2 s | 84.4 s | 864 | 6 |
| sonnet5-off | 86d505 | 5.3 s | 69.2 s | 19.9 s | 72.3 s | 89.1 s | 787 | 7 |
| haiku55-low | 86d505 | 9.4 s | 34.1 s | 47.1 s | 76.8 s | 81.2 s | 657 | 6 |
| sonnet55-low | 86d505 | 3.5 s | 26.3 s | 8.9 s | 28.7 s | 35.3 s | 517 | 3 |
| haiku45-off | 86d505 | 70.7 s | 68.4 s | 18.0 s | 71.9 s | 86.4 s | 715 | 18 |

## Verified request settings

| Configuration | Actual models | Thinking modes sent | Thinking blocks observed | HTTP errors |
|---|---|---|---:|---:|
| haiku45-off | claude-haiku-4-5 | disabled | 0 | 0 |
| sonnet55-low | claude-sonnet-5-5 | adaptive, omitted | 3 | 0 |
| haiku55-low | claude-haiku-5-5 | adaptive, omitted | 28 | 0 |
| sonnet5-off | claude-sonnet-5 | disabled | 0 | 0 |

A disabled request is different from adaptive thinking that happened to emit no thinking blocks. Current CLI model aliases resolved to 5.5 and sent adaptive thinking despite the off setting; pinned Haiku 4.5 and Sonnet 5 sent disabled.

## Output checks

| Configuration | Block | Opening words (target 35–55) | Tagged parts | Sourced findings | Spoken URLs | Research meta in speech |
|---|---|---:|---:|---:|---|---|
| haiku45-off | 0db0bb | 371 | 3 | 12/12 | false | false |
| sonnet55-low | 0db0bb | 48 | 4 | 19/19 | false | false |
| haiku55-low | 0db0bb | 37 | 2 | 13/14 | false | false |
| sonnet5-off | 0db0bb | 267 | 3 | 18/18 | false | false |
| sonnet5-off | 86d505 | 106 | 8 | 15/15 | false | false |
| haiku55-low | 86d505 | 41 | 0 | 15/15 | false | false |
| sonnet55-low | 86d505 | 48 | 3 | 7/7 | false | false |
| haiku45-off | 86d505 | 61 | 5 | 19/19 | false | false |

## Fixed-research writing comparison

All writers receive the identical 19 findings from sonnet, with no opening call or web tools. Two rounds, reversed model order in round two.

| Configuration | Round | First part | Complete | Words | Tagged parts |
|---|---:|---:|---:|---:|---:|
| haiku45-off | 1 | 3.0 s | 19.6 s | 793 | 2 |
| sonnet5-off | 1 | 2.4 s | 22.7 s | 839 | 3 |
| haiku55-low | 1 | 28.7 s | 34.0 s | 705 | 2 |
| sonnet55-low | 1 | 2.3 s | 11.3 s | 616 | 3 |
| sonnet55-low | 2 | 2.2 s | 11.8 s | 621 | 3 |
| haiku55-low | 2 | 46.8 s | 51.9 s | 779 | 3 |
| sonnet5-off | 2 | 2.7 s | 21.7 s | 779 | 3 |
| haiku45-off | 2 | 3.0 s | 25.4 s | 1038 | 2 |

These are small live samples, not a statistical benchmark. Search paths vary across models. Counts and formatting checks do not establish factual accuracy; generated text and findings are retained for review. Latest-model low-effort runs are explicitly not labelled thinking-disabled.

## Haiku 5.5 with genuine API thinking disabled

The CLI forces adaptive mode for this model. An isolated loopback adapter set `thinking.type=disabled` and removed the incompatible `clear_thinking` context edit. No credentials were read or saved; requests went only to the Anthropic API. This adapter is an experiment, not part of the running app.

| Block | Research | Writer | First researched part | Full result | Words | Sourced findings | Place-linked parts | Opening words |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 0db0bb | 28.4 s | 8.3 s | 30.4 s | 36.7 s | 747 | 17/17 | 7 | 45 |
| 86d505 | 44.8 s | 10.4 s | 47.3 s | 55.2 s | 964 | 13/13 | 0 | 49 |

33 audited requests: all disabled, 0 thinking blocks, 0 HTTP errors.

A separate identical-research writer probe returned 687 words in 8.1 s, first part 2.4 s, zero thinking tokens. It overlapped a native Haiku adaptive writer run; neither is a strict isolated timing comparison. Full API-disabled trials above ran after the fixed-research series completed.

Interpretation: the previous “no change” conclusion was too strong. Genuine disabled Haiku 5.5 removed tens of seconds of writer thinking. Full-run means: Haiku disabled 46.0 s, Sonnet low 52.3 s, Haiku adaptive 77.5 s, Haiku 4.5 disabled 87.6 s. These are two samples per configuration, with variable web searches and sequential test batches; they do not prove a stable percentage gain or ready-on-entry performance.

The second disabled Haiku narration omitted every place_id (also seen with adaptive Haiku); this breaks place attachment and needs a quality gate before a live switch. The live model was not changed.
