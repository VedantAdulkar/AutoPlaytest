---
id: TODO-002
title: Counter after adding one todo (deliberately wrong expected value)
suite: demo-todo
tags: [selftest]
priority: medium
role: none
mutates: false
data: data/{{env}}/todos.json
steps:
  - "Open {{env.baseUrl}}"
  - "Type \"{{data.newTodo}}\" into the 'What needs to be done?' box and press Enter"
expected:
  - id: E1
    check: text_equals
    target: "item counter in the footer"
    value: "{{data.counter.twoItems}}"
  - id: E2
    check: count_equals
    target: "todo items in the list"
    value: 1
cleanup: []
---
Self-test case: E1 is wrong on purpose (one todo shows "1 item left"). Must FAIL with
expected-vs-actual and a screenshot.
