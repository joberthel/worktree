# Changelog

## [1.2.0](https://github.com/joberthel/worktree/compare/worktree-v1.1.0...worktree-v1.2.0) (2026-12-02)


### Features

* make wt easier to use for coding agents ([d987880](https://github.com/joberthel/worktree/commit/d987880856244ef0960dd58efd6abb5694de92f1))
* make wt easier to use for coding agents ([567e5af](https://github.com/joberthel/worktree/commit/567e5af296a50d402b25ad9b9decc4b9aa463d3d))

## [1.1.0](https://github.com/joberthel/worktree/compare/worktree-v1.0.1...worktree-v1.1.0) (2026-12-02)


### Features

* add docker-style --filter to wt ls ([58e0385](https://github.com/joberthel/worktree/commit/58e0385794a8783587631277def5af00fcc5be80))
* add docker-style --filter to wt ls ([9a5d440](https://github.com/joberthel/worktree/commit/9a5d44091bfc85618b6e0158c1199e1112b5584e))
* show OrbStack domains in wt info and wt ls ([eb16086](https://github.com/joberthel/worktree/commit/eb16086bee2e4035ccb173af8d71e766a2b98520))
* show OrbStack domains in wt info and wt ls ([8a2286d](https://github.com/joberthel/worktree/commit/8a2286dc40e889481359b6c14b2af36d8097aa35))

## [1.0.1](https://github.com/joberthel/worktree/compare/worktree-v1.0.0...worktree-v1.0.1) (2026-12-02)


### Bug Fixes

* render progress without @inkjs/ui so global pnpm installs work ([ebe5bed](https://github.com/joberthel/worktree/commit/ebe5beda16660ece26008b085be6c6a88b7b10fc))
* render progress without @inkjs/ui so global pnpm installs work ([bce3124](https://github.com/joberthel/worktree/commit/bce31244650cb607432008676aa95b70886cab71))

## [1.0.0](https://github.com/joberthel/worktree/compare/worktree-v0.0.1...worktree-v1.0.0) (2026-12-02)


### ⚠ BREAKING CHANGES

* top-level `hooks.before_start` and `hooks.after_start` are no longer accepted. Move them to `hooks.worktree.before_create` and `hooks.worktree.after_create`.

### Features

* accept remote branches for wt create --branch ([8fdcaf0](https://github.com/joberthel/worktree/commit/8fdcaf0bb689d8d27701eeeda9b565e744ca332f))
* add --format json output for scripts and agents ([de0f35a](https://github.com/joberthel/worktree/commit/de0f35a3acee5f26dd9748d53cebb613a2ae6bd3))
* add -w/--working-dir to run wt for another directory ([9a9c961](https://github.com/joberthel/worktree/commit/9a9c961a51d2173644b0f28e5f00de817e5c0b4a))
* add progress ui and detect current worktree ([48b5599](https://github.com/joberthel/worktree/commit/48b5599edfc6ee9162eec81ea54c1dd4b4e55204))
* add shell completion for commands, options and worktree names ([4bd1bdc](https://github.com/joberthel/worktree/commit/4bd1bdcf585360a0d0619a4a929ba984e5fe9e96))
* add source checkout hooks and a clearer confirmation prompt ([fcba26f](https://github.com/joberthel/worktree/commit/fcba26f941f9fa6544ec0d91c032b95c0e08c5bc))
* complete only stopped or running worktrees for start, stop and restart ([b92c807](https://github.com/joberthel/worktree/commit/b92c8076dcaaf67e425bcdac3bf8518684642c0a))
* implement attached worktree functionality ([8c48969](https://github.com/joberthel/worktree/commit/8c48969abd89ab53dc9473c5b2e5004823250461))
* improve worktree environment setup and isolation ([843a7ec](https://github.com/joberthel/worktree/commit/843a7ec72d4da66e0db0295a724db5e06e648770))
* show wt info services by name with status indicators ([c80f228](https://github.com/joberthel/worktree/commit/c80f2281b97181a7e1819de0ac471516b3b7a1fd))


### Bug Fixes

* align the wt ls table columns ([29a3d1a](https://github.com/joberthel/worktree/commit/29a3d1a230688189b30dca30ba869717f39d7306))


### Performance Improvements

* load ink only when drawing the terminal UI ([9accf33](https://github.com/joberthel/worktree/commit/9accf33d370e730e552f196c41b22b5a11b202cf))
