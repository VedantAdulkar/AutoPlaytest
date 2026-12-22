---
id: TODO-001
title: Adding one todo shows it in the list and counts 1 item left
suite: demo-todo
tags: [smoke, selftest]
priority: high
role: none
mutates: false
automation: agent
specPath: null
preconditions:
  - "The todo list is empty (fresh browser context)"
data: data/{{env}}/todos.json
steps:
  - "Open {{env.baseUrl}}"
  - "Type \"{{data.newTodo}}\" into the 'What needs to be done?' box and press Enter"
expected:
  - id: E1
    check: count_equals
    target: "todo items in the list"
    value: 1
  - id: E2
    check: text_equals
    target: "first todo item label"
    value: "{{data.newTodo}}"
  - id: E3
    check: text_equals
    target: "item counter in the footer"
    value: "{{data.counter.oneItem}}"
  - id: E4
    check: url_matches
    target: "/todomvc"
cleanup: []
---
Self-test case: should PASS.
