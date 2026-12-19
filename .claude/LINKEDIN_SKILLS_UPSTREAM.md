# LinkedIn skills: upstream source and attribution

The `linkedin-*` skills in `.claude/skills/` and the files in `.claude/references/`
come from **linkedin-skills** by Sergey Bulaev, used under the MIT License. The full
license text is in `LICENSE-linkedin-skills` next to this file.

- Repository: https://github.com/sergebulaev/linkedin-skills
- Version: v1.1.32, commit `5fee38cb1736ff6e28d6cb2360fd04239622517f` (2026-12-04)
- Copyright (c) 2026 Sergey Bulaev
- Installed and trimmed: 2026-12-19

This project keeps the bundle as **Markdown only**: methodology for LinkedIn
analysis, writing, humanizing, planning and interviewing. It contains no code and
needs no runtime. The application does not read these files; methodology it adopts
is rewritten in TypeScript under `src/`, and those files cite this source.

## What is kept

| Path in `.claude/` | Purpose |
|---|---|
| `skills/linkedin-post-writer/` | Drafting with 20 hook formulas, picked by goal; grounding rules |
| `skills/linkedin-humanizer/` | AI-tell scrub (tiers, density scoring), post audit, voice profile, rubric, judge, learn-from-edits |
| `skills/linkedin-hook-extractor/` | Hook-formula classification of a post: structure, why it worked, template |
| `skills/linkedin-content-planner/` | Weekly plan, goal mix, formula-to-pillar mapping, readiness check |
| `skills/linkedin-interviewer/` | Story Bank interview and the 5-line post spine |
| `skills/linkedin-repurposer/` | Native-fit rules for turning other content into a LinkedIn post |
| `references/` | Shared rules the skills read: voice rules, precedence, hook formulas, founder angles, algorithm heuristics, engagement metrics, benchmarks, memory, untrusted content, Story Bank and Voice Profile templates |

## Local changes to upstream files

- `references/operating-rules.md` is rewritten for this project. Every skill reads it
  first, and it maps each step that mentions Python, `lib/`, `scripts/`, Apify, Publora
  or Pixfaro to a Markdown-only action: pasted input, copy-paste output, memory read
  from `./linkedin-memory/`, the judge run in a fresh subagent.
- Small edits removing references to removed files: `skills/linkedin-humanizer/SKILL.md`,
  `sub-skills/judge.md` (a note at the top), `sub-skills/voice-profile.md`,
  `sub-skills/rules-explainer.md`; `skills/linkedin-hook-extractor/SKILL.md` (the Apify
  connector paragraph); `skills/linkedin-post-writer/SKILL.md` (step 6, image generation);
  `skills/linkedin-content-planner/SKILL.md` (links to removed skills).

## What was removed, and why

- All Python (`lib/`, `scripts/`, `skills/linkedin-humanizer/scripts/`) and the
  requirements files: the project is TypeScript only.
- Apify, Publora and Pixfaro clients and setup (`SKILL.md` at the bundle root,
  `references/mcp-read-layer.md`, `sub-skills/illustration.md`): no new third-party services.
- AI-detector testing (`sub-skills/detector-tester.md`, `references/detector-list.md`,
  `scripts/test_detectors.py`, `detectors.env.example`).
- Skills outside LinkedIn content intelligence, or ones that only work through scraping
  or a publishing service: `linkedin-comment-drafter`, `linkedin-reply-handler`,
  `linkedin-engager-analytics`, `linkedin-thread-monitor`, `linkedin-employee-advocacy`,
  `linkedin-profile-optimizer`.
- `memory.example/`, which only the Python memory helper used.

## Updating

Clone a newer upstream tag into an empty temporary folder, diff it against these files,
and carry over methodology changes by hand. Do not copy code or service setup.
