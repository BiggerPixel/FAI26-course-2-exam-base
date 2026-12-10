# Assignment slot

Teacher-facing. This folder is empty in the template. Each assignment fills it. The generic tutor layer (`AGENTS.md`, `.agents/skills/`, `.course/`) never changes between assignments.

## What goes here

| File | Required | Content |
|---|---|---|
| `manifest.json` | Yes | Index of the assignment. Must follow `.course/manifest.schema.json`. Copy `.course/manifest.example.json` to start. |
| `ASSIGNMENT.md` | Yes | The assignment text for the students. |
| `steps/<id>-<name>.md` | Yes | One file per step (format below). |
| Other documents | No | For example `API-DOCS.md` or `DATA-SCHEMA.md`. List them in `manifest.documents`. |

File names are always English. The content can be in Swedish.

## Step file format

The skills look for these exact headings. Keep them in English. Write the content in the assignment's language.

```markdown
# <Step title>

## Goal
1–3 sentences: what the student can do or show when the step is done.

## Concepts
- `concept`: one line, and a link to course material if there is one.

## Done when
- [ ] Something the student can see or check, one per line.

## Hints
1. A small push in the right direction.
2. A more concrete hint.
3. Almost the answer, but still no code for the student's project.
```

Rules for a good step:

- A student should finish a step in 30–90 minutes.
- Every item under **Done when** must be checkable, either in the code or in the browser.
- The hints go from vague to concrete. The tutor gives them one at a time.

## Levels

`manifest.levels` defines the ambition levels the student chooses in `get-started`. Every step has a `level`. A student sees a step when the step's `level` is in the chosen level's `includes`.
