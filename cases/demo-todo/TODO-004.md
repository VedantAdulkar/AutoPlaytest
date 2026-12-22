---
id: TODO-004
title: Completing a todo updates the counter (reference value missing)
suite: demo-todo
tags: [selftest]
priority: medium
role: none
mutates: false
data: data/{{env}}/todos.json
steps:
  - "Open {{env.baseUrl}}"
  - "Add the todos \"{{data.newTodo}}\" and \"{{data.secondTodo}}\""
  - "Tick the checkbox of \"{{data.newTodo}}\" to mark it completed"
expected:
  - id: E1
    check: checked
    target: "checkbox of the \"{{data.newTodo}}\" todo"
  - id: E2
    check: matches_reference
    target: "item counter in the footer"
    reference: "data/{{env}}/todos.json#counter.afterCompletingOne"
cleanup: []
---
Self-test case: E2 points at a reference that does not exist in the data file, so it
must be UNVERIFIED and the case PARTIAL (never PASS).
