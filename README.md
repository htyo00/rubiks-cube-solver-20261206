# Rubik's Cube Solver — 6 December 2026

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/htyo00/rubiks-cube-solver-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/htyo00/rubiks-cube-solver-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

A deterministic Rubik's Cube solver for make.fun's "Build the best Rubik's Cube solver, 6 December 2026" bounty. `main.ts` (Node 22, stdlib only) solves all 10 cubes of a set within a single 60-second wall budget, using a two-phase search with pruning tables and a deterministic node budget — no wall-clock decisions, so repeated runs produce byte-identical solutions.

Practice set score (kit `grade-local`): **667,388** vs the house two-phase baseline's 585,405 — all 10 instances solved, average solution length ~19.7 moves.

Run: `node main.ts` reads `/input/<id>/cube.txt` and writes `/output/<id>/solution.txt` for each instance.
