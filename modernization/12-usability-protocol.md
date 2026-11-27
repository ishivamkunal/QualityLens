# 12. Usability test protocol (five-person moderated study)

Purpose: find out whether QA engineers can find, judge and act on problems
with QualityLens faster and more confidently than with their current tools,
and which features they use. This protocol is ready to run; the sessions
themselves need you (participants, consent, a moderator).

## Participants

Five people who test websites for a living (QA engineers or developers who own
front-end quality). At least two who have used a visual-testing service
(Percy, Chromatic, Applitools) and two who have not. No one who worked on
QualityLens. Five finds most of the serious usability problems; it is not
enough for statistics, so report counts, not percentages.

## Setup

- QualityLens desktop app, a clean install, on the participant's machine or a
  prepared laptop.
- Prepared data, identical for everyone: one site (the lab fixture in
  `validation/`, or a public site) with a baseline and a test run that has
  (a) three real visual changes, one of them repeated on three pages,
  (b) one moving clock, (c) two broken links, (d) a contrast failure, and
  (e) one budget broken. Write the answer key down before the first session.
- Screen and audio recording with consent; a timer; this sheet.
- Think-aloud: the participant says what they look for and why.

## Tasks (read aloud; do not show menu names)

| # | Task | Success criterion | Measure |
|---|---|---|---|
| T1 | "A colleague deployed an hour ago. Did anything change on the site that matters?" | Names the new and regressed issues, ignores the still-open ones | Time to first correct statement; misses; false claims |
| T2 | "One change shows up on several pages. Accept it as intended." | Approves the sitewide change in one action | Time; number of approvals made |
| T3 | "Something on the About page keeps changing between runs. Stop it from failing future runs." | Masks the clock (or identifies it as unstable) | Time; success |
| T4 | "Find out why the run failed its quality budget." | States which budget and the actual value | Time; success |
| T5 | "File a ticket for the most serious accessibility problem." | Copies or opens a ticket with page, element and rule | Time; ticket contains page + rule |
| T6 | "Set this check to run every night and tell you only if something gets worse." | Creates a monitor with "new or regressed" alerts | Time; success |
| T7 | "Which page has the worst problems?" (open-ended) | Any correct answer; note which screen they use (findings, heatmap, site city, ask) | Screen used; time |

Time to triage = T1 time, the primary measure. Stop a task at 5 minutes and
count it as failed; note where they got stuck.

## Questionnaires

After all tasks: the standard 10-item **System Usability Scale** (SUS, scored
0–100), then three open questions: "What would you trust it for?", "What would
stop you using it?", "Which screen would you never open again?"

## Analysis

- Per task: successes out of 5, median time, where people got stuck.
- SUS: report each score and the mean; 68 is the usual average.
- Feature use: count which screens were opened unprompted in T7. A feature
  nobody opens and nobody misses is a candidate to cut (see the decisions in
  `10-evidence-report.md`).
- Severity of each usability problem: blocks the task / slows it / cosmetic.

## Not covered here

Accessibility of QualityLens itself for screen-reader users is audited
separately (keyboard-only pass automated in `validation/app-a11y.cjs`; an
NVDA pass needs a person listening, see the report).
