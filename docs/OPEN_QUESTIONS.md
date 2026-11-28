# Open questions

## Chief of Staff module (2026-11-28)

- Which bot should be the Chief of Staff? Until the app has a Chief role/setting, the planner uses the bot titled `Planning`, otherwise named `Chief of Staff`, otherwise the first bot returned by the store.
- Should tasks marked `requiresApproval: false` by the planner still wait for approval of the whole plan? New plan tasks currently all remain `pending-approval`, consistent with the goal-level approval endpoint and safe default.
- Should a revised plan automatically run after the user posts a mid-run instruction, or should its new tasks require a second explicit approval? New tasks currently require approval.
