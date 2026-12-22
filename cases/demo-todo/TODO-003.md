---
id: TODO-003
title: Todo list works
suite: demo-todo
tags: [selftest]
priority: low
role: none
mutates: false
steps:
  - "Open {{env.baseUrl}}"
  - "Add a few todos"
expected:
  - id: E1
    check: custom
    target: "Todo list works properly"
    value: "as expected"
cleanup: []
---
Self-test case: deliberately vague. Must be NEEDS_CLARIFICATION and never run.
