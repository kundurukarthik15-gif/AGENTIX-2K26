# Server-Side Question Banks (AGENTIX 2K26)

All examination questions, options, correct answers, marks (`points`), and difficulty levels live strictly in this server-side directory—never in the database, never in `src/`, and never in `public/`.

The server loads and caches each file in memory, automatically reloading when a file is edited on disk. Only each participant's **assigned** questions and shuffled options (without `correctOptionIndex`, `explanation`, or `difficulty`) are ever sent to the browser.

## File Location & Naming

- Directory: `server/question-banks/` by default, or wherever `QUESTION_BANKS_DIR` points (Docker uses `/app/data/question-banks` so banks persist on the data volume and are included in automatic backups).
- One `.json` file per question paper set (for example: `quiz_cs_101.json`, `quiz_phys_201.json`, `set_a.json`, `set_b.json`).
- Allowed filename characters: letters, numbers, underscores (`_`), hyphens (`-`), ending in `.json`.

## Required JSON Format

```json
{
  "setId": "set_a",
  "title": "Round 1 — Paper Set A",
  "subject": "Artificial Intelligence",
  "description": "Optional description shown on the portal.",
  "allocateCount": null,
  "questions": [
    {
      "id": "ai_0001",
      "prompt": "Exact question text here?",
      "options": [
        "Option A",
        "Option B",
        "Option C",
        "Option D"
      ],
      "correctOptionIndex": 0,
      "points": 1,
      "difficulty": "easy",
      "explanation": "Optional server-only explanation."
    }
  ]
}
```

## Field Reference

| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `setId` | string | Yes | Identifier for this paper set. |
| `allocateCount` | number \| `null` | No | Number of questions randomly assigned per participant from this file (e.g., `50` from a `1000`-question bank). Use `null` to assign all questions in the file. |
| `questions[].id` | string | Yes | Unique question ID within this file (never reuse IDs after an exam begins). |
| `questions[].prompt` | string | Yes | Question text shown to participants. |
| `questions[].options` | string[] | Yes | 2 to 6 answer choices. |
| `questions[].correctOptionIndex` | integer | Yes | 0-based index into `options` (`0` = first option, `1` = second option, etc.). Kept strictly on the server. |
| `questions[].points` | number | Yes | Marks awarded for a correct answer. |
| `questions[].difficulty` | `"easy"` \| `"medium"` \| `"hard"` | No | Difficulty level (defaults to `"medium"` if omitted). Kept strictly on the server. |
| `questions[].explanation` | string | No | Optional note kept strictly on the server. |

## Adding ~1,000 Questions

- Keep unique, stable `id` values (e.g., `ai_0001` through `ai_1000`).
- Edit or replace the `.json` file directly; the server detects file changes automatically without requiring a database import.
- Do not place question bank files inside `src/`, `public/`, or `dist/`. Question banks contain answer keys: they are git-ignored by default and must be backed up (the built-in backups include them).

## Shipped bank

`agentix_ai_bank.json` is generated from `content/questions/*.txt` by `npm run bank` (see the main README). Do not edit the JSON by hand; edit the sources and regenerate. In Docker it is copied into the data volume on first boot and is never overwritten afterwards.
