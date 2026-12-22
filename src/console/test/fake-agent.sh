#!/usr/bin/env sh
# Self-test stand-in for `claude` (see fake-agent.ts).
exec node --import tsx "$(dirname "$0")/fake-agent.ts" "$@"
