# Socratic 1 — oral tutor widget

Built 2026-11-08 from the owner's standalone prototype ("Socratic 1 Proto", Oral Tutor Prototype folder, HANDOFF.md).
The prototype's bank, prompt and reminder are kept in `docs/socratic/` as format references only.

**Prompt precedence.** The tutor's guiding prompt and reminder live as defaults in `supabase/functions/socratic/index.ts`.
The Widgets tab shows them in text boxes; saving the page stores whatever is in the boxes in `oral_settings`, and a stored
text overrides the default from then on, so a later change to the default in code is not seen until the stored copy is
cleared (empty the box and save) or edited to match. (That happened: from 2026-11-09 to 2026-12-17 the live site ran a stored copy of the 2026-11-09 default, saved along with another setting. It matched that version exactly and was cleared on 2026-12-17; the built-in prompt is in force again.) `settings` reports `defaults.system_prompt` / `defaults.reminder`
true when the code default is in force. Prompt rules as of 2026-11-09 (evening): qualitative problems are credited when a reasonable teacher would accept the
answer (the rubric is not a checklist; missing points are added by the tutor in a sentence); quantitative problems credit a
correct number, and a wrong one is explained once, marked revealed, and followed by an easier or similar problem with more
guidance rather than pushed; at most one follow-up on a right answer; a one-word right answer gets one "why"; explain the
concept fully when asked; credit quickly what the student already knows and move on.

## What it is

A widget block, `\widget[type=socratic, bank=<bank id>, label=…]{optional framing}`, picked in the Builder's Widget menu.
A signed-in student (access code or account) taps Start; the tutor poses a problem from a bank the owner wrote, the
student answers in words, the tutor credits, diagnoses or scaffolds and picks the next problem by difficulty. Text only.
Formative, never graded. Everything about it is managed on the admin bar's **Widgets** tab, under **Socratic tutor**:
the guiding prompt, the per-turn reminder, model and effort, the weekly message allowance per student, the warning shown
as it runs low, the site-wide daily spend ceiling, and the problem banks (drop a .txt file or paste, edit with a live parse check, hide, delete).

## Pieces

| Piece | Where |
|---|---|
| Tables, grants, RLS | `supabase/socratic.sql` — `oral_banks`, `oral_settings` (admin only); `oral_sessions`, `oral_messages`, `oral_reports`, `oral_usage` (written only by the function; a student reads their own sessions and messages, an admin reads all). |
| Server function | `supabase/functions/socratic/index.ts` — actions `settings`, `check-bank` (admin), `resume`, `start`, `turn`, `end`, `report`. Verifies the login, applies the caps, assembles the call (prompt + rendered bank cached 1 h, append-only transcript, reminder as a mid-conversation system message), streams SSE, strips and stores the hidden state line, moves the difficulty target in code. Model `claude-sonnet-5-5`, effort medium by default; `fallbacks: "default"` so a safety-classifier decline is retried server-side. |
| Widget | `widgets/socratic.v2.js` + `WIDGETS.socratic` — conversation, text box, Send, End session, one progress line, warning line. Sign-in gate before Start. `ctx.call` = `ltFnStream('socratic', …)`. |
| Full page (beta, 2026-11-09) | Builder → the Socratic widget's "Full page interface" checkbox writes the bare `fullpage` flag: `\widget[type=socratic, id=…, bank=…, fullpage]{framing}`. The renderer adds `data-fullpage` to the block; `socFullpageSync()` (called after the lab render, on tab switch, and cleared at the top of `render()`) sets `body.soc-fullpage` whenever a visible block carries it. CSS under `body.soc-fullpage` turns that block into a chat page: no box, no widget header, tutor turns as plain text, student turns as rounded bubbles, the conversation scrolls with the page, and everything under it (`.soc-dock`: warning, note, answer box, End/Skip/Report, report box) sticks to the bottom of the window. The host hides its Stop button and starts the tutor on its own for a signed-in student (`ltBindWidgets`, line marked SOC-FULLPAGE); the lab's toolbar (PDF, print, copy link, clear entries) is hidden. Everything else (sessions, report line, review) is unchanged. **Revert:** delete the CSS block and JS block marked `SOC-FULLPAGE-BEGIN/END`, the four one-liners marked `// SOC-FULLPAGE`, and the `fullpage` option in `WIDGETS.socratic`; lab files keep working and the flag is ignored. |
| Needs-work loop (2026-11-09) | `conceptState` counts reveals per concept (`reveals`, `revealed_twice`). While any concept needs work, the reminder lists only remaining problems on those concepts and says the next new problem must be one of them; a concept revealed twice without credit gets an explanation with a worked example before one more problem. The session summary names a revealed concept that was never retried. `\answer[... of="…"]` names the quantity a multi-part problem's answer field refers to; the Widgets-tab check line advises on concepts with no difficulty 1–2 problem and on multi-question problems whose answer field lacks `of=`. Admin review shows "needs work: concept (revealed ×N)". |
| Credit by topic | The bank is a pool, not a set to finish. Credit attaches to the concepts in `\concepts`: a credited problem demonstrates the concepts it is tagged with, a revealed one marks them "needs work", skipped changes nothing. `conceptState(session, bank)` in the function derives `{ total, credited[], needs_work[], untouched[], all_done }` from `served`, sends it as `progress.topics / topics_total / all_done`, puts it in the per-turn reminder (credited, needs work, untouched; when all are credited the tutor is told to suggest ending instead of posing more) and writes it to `oral_sessions.concepts` after every turn (**needs the column: `alter table public.oral_sessions add column if not exists concepts jsonb;`**, in `supabase/socratic.sql`; the function retries without it until then). Student progress line: "{topics} of {total} topics credited · {posed} problems worked"; `socAllDone` note when every topic is credited; report line `socDoneLine` and admin review use the same numbers. The problem count of the bank is no longer shown to students. |
| Skip and Report | `widgets/socratic.v3.js`. **Skip this problem**: action `skip`; code closes the problem in play as `skipped` (no difficulty change, never re-posed, counted as posed but not done) and the tutor is told, acknowledges in a sentence and poses the next. Counts as one message against the weekly allowance. **Report a problem**: a small box under the tutor (intro, text, Send report); action `report` stores the note in `oral_reports` with the problem id and, when the session belongs to a lab, posts it into the student's help thread for that lab (`help_threads`/`help_messages`, role student, "Where" = bank title + problem id) so it shows in the Help panel and triggers the same email notice as a help question, whether or not Get help is switched on for that lab. Admin review of the student's lab lists the reports above the transcript. |
| Admin review | A reviewed student's lab shows every session of theirs on the block's bank, transcript folded under a one-line summary (`socraticReviewInto`). |
| Report | `\usesocratic{widget-id}` shows one line, "Socratic topics credited: N of M · K problems worked", once a session has ended; `\usesocratic[transcript]{…}` shows the whole conversation and the tutor's closing summary too. Builder: "Include the tutor session". |
| Banks | Exact grammar and every option in `docs/socratic/BANK-FORMAT.md`; worked example `docs/socratic/sample-bank.txt`; parsed by `parseBank` (function) and `oralParseBank` (admin check) — identical grammars, keep them in step. |

## Models, testers and the local model (2026-12-17)

**Menu.** Sonnet 5.5, Haiku 5.5 and Muse Glimmer (`MENU` in the function). `widgets/socratic.v10.js` draws it in the foot row, only when the account may use more than one model. The choice goes with each message (`model` in `start`, `turn`, `skip`, `end`), so it can change mid-chat; the next model gets the whole conversation. The session row keeps the last one used, `oral_messages.model` says who wrote each reply. "Model a new session starts with" on the Widgets tab is the default.

**Who.** `accessOf()` in the function decides before every action; the menu is only a picture of it. Admins, ticked accounts (`oral_testers`) and every seat of a ticked class (`oral_tester_groups`) get every model. Everyone else gets nothing, or Muse Glimmer only when `oral_settings.student_glimmer` is `seats` (class codes) or `all` (Google accounts too). **Accounts that are not ticked never get a Claude model** (owner, 2026-12-17: he does not want Sonnet tied to Google accounts, and students need clearance first). A refused account sees `socNotOpen`; it can still end a session it has open. The first run of the SQL ticks every account that already had a session.

**Muse Glimmer** runs on the owner's computer (llama.cpp, files in `~/LocalAI`). Nothing can connect in to it: `scripts/glimmer-worker.mjs` asks the function for work.

1. The page sends a message. The function saves it and adds a row to `oral_jobs`, then follows that row and streams it to the page. After 100 seconds it answers `pending` and the page asks again (`job`), so a reply can take as long as it needs, and a reload picks it up (`resume` returns `job`).
2. The laptop program is waiting in `worker-next` (up to 20 s a call; each call is also its sign of life in `oral_worker`, and it counts as online for 45 s). It gets the finished request, starts Glimmer if needed, and sends the text back about once a second (`worker-progress`).
3. `worker-done` saves the reply through the same `finishTurn` as a Claude reply.

Testers and class codes go ahead of Google accounts in line (`prio`). While Glimmer is offline a message is not saved and stays in the box. **Stop waiting** (`cancel`) puts the words back in the box; a failed reply does the same. `warm` makes the laptop read the bank while the student reads the opening.

**What Glimmer is told** (`local.ts`): the prompt and reminder in force, with "quote the student" lines swapped for the owner's rule (the verdict first, then what to change, never open by repeating the student); the bank as questions only (a 50-problem bank is about 12,000 tokens instead of 40,000; the laptop reads about 150 a second); and, in the reminder, the full record of the problem in play.

**Reply style, every model** (owner, 2026-12-17: "There's something very positive about telling the student whether they did it correctly or incorrectly immediately"). The built-in prompt and reminder say: the verdict first, then what to change, then one question; never open by repeating the student; never the same question twice.

**Formulas.** Banks may write `\ce{...}` without dollar signs; the page draws math only between them, and Glimmer sometimes copies a prompt exactly (found 2026-12-17). `dollars()` in `local.ts` adds the missing signs to replies from every model, to messages sent back to a page, and to what Glimmer reads.

**The progress line.** Glimmer often leaves out the hidden state line. `resolveState` then recognises a newly posed problem by the first words of its question and, when a problem was open, asks Glimmer one question with a fixed choice of answers (credited, revealed, open) after the reply is already on the page. The line it works out is written into the stored `raw`, so the next model sees a normal transcript.

**The laptop program's key.** `setup` makes it in `~/.config/ohschemlabs/glimmer.key` and prints its SHA-256 fingerprint, which the owner pastes on the Widgets tab (`oral_settings.worker_key_hash`). The site never has the key. It opens the `worker-*` actions only. Emptying the box shuts the computer out. The program logs times and token counts, never text, and Glimmer's own output is discarded. Commands: `setup`, `status`, `stop`, `start`. After changing the script run `start` again: the job runs a copy outside Dropbox.

**Deploy** the function with `--no-verify-jwt`: the laptop has a key, not a login. The function checks every caller itself. Run `supabase/socratic-models-2026-12-17.sql` first.

**A different computer or model.** Same script and steps on the new machine; a new fingerprint replaces the old one. For another model change `LOCAL_LABEL`, `LOCAL_PARAMS` and the file names in the script.

## How a session opens (2026-11-10)

Nothing is sent to the tutor until the student answers. A full-page tutor mounts only when its tab is shown (`socFullpageSync` calls the widget's `_ltAutoStart`), asks the function `resume` (no model call), and shows either the open session or one **Start session** button (`socStart`). In the boxed widget the host's Start button counts as that press (`ctx.begin`). `start` then creates the session and stores a written opening as the first assistant message: the bank's `\intro{…}`, then its `\levelcheck{…}` or the site text `socLevelAsk`. No model call, no usage row, no cost. A hidden note before it tells the tutor what the student was shown.

The student's first message is a self-report. The prompt (step 1, Opening) tells the tutor not to grade it, to choose a starting difficulty 1 to 4 from it, to write `level=N` in the state line and to pose the first problem at that level on the topic asked about. `applyState` copies `level` into `target_difficulty` while no problem has been posed; `buildReminder` carries the same instruction until the first problem exists. Skip is disabled until a problem has been posed. Banks without the two blocks still work: no overview, general question.

## Math layout

The tutor writes symbols, values and short expressions inline (`$...$`) and puts step equations on their own line (`$$...$$` with a blank line either side): a formula being introduced, a substitution, each line of a worked calculation, a balanced equation, a final result. The rule is in the prompt's `## Formatting` section. On the page, `socTidyMath()` removes the blank lines typed around a displayed equation (bubbles keep line breaks, and the equation has its own margin), and a wide equation scrolls sideways inside its bubble. The same cleanup runs in the report transcript and the teacher's review. Math is drawn when a reply finishes; while it streams the LaTeX shows as typed.

## Session carry-over

`oral_settings.carry_summary` (`on`/`off`, default off; the checkbox on the Socratic 1 page). Off: every session starts
clean. On: the closing summary of the student's last ended session on the same bank is handed to the tutor at the start
of the next one. The default prompt tells the tutor never to greet a student as returning.

## Limits and warning

`oral_settings.caps` = `{ turnsPerWeek, warnAt, siteDailyUsd }`. A student's messages are counted per calendar week (Monday
to Sunday, UTC) across all banks; when the allowance is used the tutor shows the `socLimit` text and takes no more turns
(ending a session is always allowed). When `remaining ≤ warnAt`, the owner's `warn_text` (with `{n}`) shows under the
conversation. `siteDailyUsd` stops every tutor for the rest of the day once the site's model spend passes it (0 = off).
A monthly spend limit in the Anthropic Console is the backstop.

## Owner setup (once)

1. **Tables.** Supabase dashboard → SQL editor → paste all of `supabase/socratic.sql` → Run.
2. **Command line.** In a terminal, in the Lab Site folder: `npx supabase login` (opens the browser), then
   `npx supabase link --project-ref nioebkjtrweyxvboajyv`. After that the assistant can run
   `npx supabase functions deploy socratic --no-verify-jwt` for every change.
3. **Key.** `npx supabase secrets set ANTHROPIC_API_KEY=sk-ant-…` in your own terminal (never pasted into chat), or
   dashboard → Edge Functions → Secrets. Set a monthly spend limit in the Anthropic Console.

## Rules carried over

No emails, no student logins beyond codes/seats. Every student-facing string is a text key (`soc*`, `widgetSignIn`).
Widgets passive until tapped, nothing kept in the browser, bare interface, calm failures, Get help never automatic.
Nothing student-authored is deleted by the site; a bank with sessions cannot be deleted, only hidden.

## Privacy page (2026-11-20)

The site's Privacy page (`privacyBody` in `DEFAULTS`; the live copy is the `site_content` row `privacyBody`, which wins over the default) describes the tutor: what the site stores (every message, the end summary, problems served, a message count; visible to the student and to admins; removed with the account by `on delete cascade`), what it does not (no audio or video), and what goes to Anthropic (the conversation text, the bank and the instructions, optionally the last summary; never the name, email, access code, seat, class or user id; the request leaves from the Edge Function, not the student's device). **If `runTurn` ever sends anything else (a `metadata.user_id`, a name in the prompt, an image), or the storage changes, update that text in both places in the same change.** The sentence about Anthropic's own retention (not used for training, deleted within about 30 days unless flagged) was checked against Anthropic's published API retention pages on 2026-11-20 and should be re-checked if the model or the account's terms change.

The Privacy page says nothing about grading, on purpose (owner, 2026-11-20): graded assignments with the tutor are planned, and whether work is graded is not a privacy matter. Keep the page to what data is stored, who sees it and where it is sent.

Name (owner, 2026-11-21): the tool is called **Socratic 1** wherever students read about it, never "the tutor". The code, table names (`oral_*`) and admin labels keep their older words.
