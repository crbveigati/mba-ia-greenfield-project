# AGENTS.md

Instruction file for agentic tools that follow the `AGENTS.md` convention instead of Claude Code's `CLAUDE.md`.
It ports the AI foundation of this repository; it does not replace it. The source of truth stays in the Claude Code files listed below, and this file only says how a non-Claude agent must load them.

## Who uses this file

Phase 03 (Upload e Processamento de Vídeos) was executed by **Grok Bot**, Carlos Veiga's autonomous agent, running shell commands on a Linux box with Docker. Grok Bot has no native loader for Claude Code skills, sub-agents, hooks or `.mcp.json`, so the foundation was ported as described here and the workflow was conducted manually, stage by stage.

## Project instructions (equivalent of CLAUDE.md)

Read and obey, in this order, before any task:

1. `CLAUDE.md` — project overview, Docker networking, Definition of Done, Git Flow, scope limits, testing policy.
2. `nestjs-project/CLAUDE.md` — container-only commands, test suffixes, Jest config, env conventions, videos/storage/queue/worker section.
3. `.claude/rules/*.md` — each rule declares `paths:` in its front matter. Claude Code loads a rule when a matching file is edited; here the agent must open every rule whose `paths` glob matches the files it is about to change.

## Workflow (equivalent of .claude/skills and .claude/agents)

Each stage below is a Claude Code skill. Without a skill runtime, the agent opens the stage's `SKILL.md`, follows its steps by hand and writes the same artifact in the same format. The read-only sub-agents in `.claude/agents/` are replaced by the agent reading the files they would summarize.

| Stage | Playbook | Artifact |
|-------|----------|----------|
| research | `.claude/skills/research/SKILL.md` | `docs/decisions/technical-decisions-<slug>.md` |
| plan-context | `.claude/skills/plan-context/SKILL.md` | `docs/phases/<phase>/context.md` |
| plan-validate | `.claude/skills/plan-validate/SKILL.md` | `docs/phases/<phase>/validation.md` (must end `status: clean`) |
| plan-resolve | `.claude/skills/plan-resolve/SKILL.md` | updates decisions/context + `library-refs.md` |
| plan-build | `.claude/skills/plan-build/SKILL.md` | `docs/phases/<phase>/<phase>.md` (SIs + Technical Specifications + Dependency Map + Deliverables) |
| implement | `.claude/skills/implement/SKILL.md`, `.claude/skills/implement-phase/SKILL.md` | code + `docs/phases/<phase>/progress.md` |
| tests | `.claude/skills/testing-guide-nestjs-project/SKILL.md` | test layer per artifact type |

The orchestrator skill `.claude/skills/plan-pipeline/SKILL.md` defines the order: research → plan-context → plan-validate ⇄ plan-resolve (until clean) → plan-build → implement.

Where a skill asks the user a question (`AskUserQuestion`), the agent records the question and the answer it adopted in the artifact itself, so the decision stays traceable.

## MCP servers (equivalent of .mcp.json)

| Claude Code server | Port used by this agent |
|--------------------|-------------------------|
| `postgres` (`@modelcontextprotocol/server-postgres`) | `docker compose exec db psql -U streamtube streamtube` from `nestjs-project/` |
| `context7` (library docs) | official documentation pages fetched over the web; the URL and fetch date of each one are recorded in the phase's `library-refs.md` |

## Hooks (equivalent of .claude/settings.json)

The `UserPromptSubmit` hook only reminds the agent to activate the relevant skills. Here that is a standing rule: before each task, map it to the stages and rules above.
