# Changelog

## [1.7.0](https://github.com/joberthel/worktree/compare/worktree-v1.6.0...worktree-v1.7.0) (2026-12-09)


### Features

* link nested worktrees and their hosts in wt ls and wt info JSON ([#80](https://github.com/joberthel/worktree/issues/80)) ([fb7733b](https://github.com/joberthel/worktree/commit/fb7733bbaecedcdc5a70cba67a4299deb95c1876))
* run source before_create hook before creating the worktree ([#88](https://github.com/joberthel/worktree/issues/88)) ([2b5d6c4](https://github.com/joberthel/worktree/commit/2b5d6c411a5551bb185d4a152defe2661992680e))
* show the main checkout's Compose project with wt info --main ([#81](https://github.com/joberthel/worktree/issues/81)) ([1f85791](https://github.com/joberthel/worktree/commit/1f857919dcd72ed8e3053ceac49b25743205fa14))
* show the running hook instead of its output in VS Code ([#89](https://github.com/joberthel/worktree/issues/89)) ([fb18bad](https://github.com/joberthel/worktree/commit/fb18badbbc091a0ca2439d477abc854809036c81))


### Bug Fixes

* finish interrupted worktree removals and keep the repository lock short ([#76](https://github.com/joberthel/worktree/issues/76)) ([0feec36](https://github.com/joberthel/worktree/commit/0feec369068277d24f0e5e59101c521c65713e6d))
* run only worktree hooks on wt reset ([#86](https://github.com/joberthel/worktree/issues/86)) ([54f1858](https://github.com/joberthel/worktree/commit/54f1858771547a43718efe127ef0e1b70060fa1b))


### Performance Improvements

* clone configured paths with copy-on-write ([#87](https://github.com/joberthel/worktree/issues/87)) ([b2d4d3c](https://github.com/joberthel/worktree/commit/b2d4d3cfb9b7d56698ca91fa0034e080739cec02))

## [1.6.0](https://github.com/joberthel/worktree/compare/worktree-v1.5.0...worktree-v1.6.0) (2026-12-04)


### Features

* add a VS Code extension with a Worktrees view in Source Control ([#40](https://github.com/joberthel/worktree/issues/40)) ([2affd2d](https://github.com/joberthel/worktree/commit/2affd2dcaf881c9d3b88813dd83d1e54a50668c0))
* list services in the order of the Compose files ([#44](https://github.com/joberthel/worktree/issues/44)) ([87171a7](https://github.com/joberthel/worktree/commit/87171a7bd3a03b75629c97d71cc77eea4bcada80))
* report container numbers and one-off containers in wt info ([#46](https://github.com/joberthel/worktree/issues/46)) ([d7595d6](https://github.com/joberthel/worktree/commit/d7595d63a7d8239782af8dd1fff0ca0c27cd5a59))
* report the running step of an operation in wt ls and wt info ([#50](https://github.com/joberthel/worktree/issues/50)) ([fc68e03](https://github.com/joberthel/worktree/commit/fc68e03c0412b2ffc3ee10e74872f8f9f51050c4))


### Bug Fixes

* show running environments with exited containers as running in wt ls ([#39](https://github.com/joberthel/worktree/issues/39)) ([8f41b2c](https://github.com/joberthel/worktree/commit/8f41b2cc1bdc88fc997f2d6297e7afcda360ed46))

## [1.5.0](https://github.com/joberthel/worktree/compare/worktree-v1.4.0...worktree-v1.5.0) (2026-12-03)


### Features

* add volumes.pause_source for consistent volume copies ([#37](https://github.com/joberthel/worktree/issues/37)) ([25fe20d](https://github.com/joberthel/worktree/commit/25fe20df5ab412cfd2ec2aa8024f69f56c6f03f9))
* add wt path and a shell function for wt cd ([#35](https://github.com/joberthel/worktree/issues/35)) ([f8d61bc](https://github.com/joberthel/worktree/commit/f8d61bc017b2f46672c6c15f7079068504419c47))
* take over locks of killed commands and add wt unlock ([#36](https://github.com/joberthel/worktree/issues/36)) ([aa54647](https://github.com/joberthel/worktree/commit/aa54647d03d8951a673d1889a8df39bf534a84cd))


### Bug Fixes

* keep test helpers out of the npm package ([#29](https://github.com/joberthel/worktree/issues/29)) ([1a0b453](https://github.com/joberthel/worktree/commit/1a0b453afb6544fcd745733b03a73efca675a97c))


### Performance Improvements

* cache repository lookups for the duration of a command ([#33](https://github.com/joberthel/worktree/issues/33)) ([35bc5b2](https://github.com/joberthel/worktree/commit/35bc5b2754fd69d3d6ae20495ed4c4435e08b3d3))
* clone volumes in parallel and read Docker statuses once in wt ls ([#34](https://github.com/joberthel/worktree/issues/34)) ([425bb2c](https://github.com/joberthel/worktree/commit/425bb2c669d4ecf53ece68ec2d62aa396e664a2c))

## [1.4.0](https://github.com/joberthel/worktree/compare/worktree-v1.3.0...worktree-v1.4.0) (2026-12-02)


### Features

* lock each worktree separately so commands on other worktrees can run ([#18](https://github.com/joberthel/worktree/issues/18)) ([0c2bc0c](https://github.com/joberthel/worktree/commit/0c2bc0c7b3676da7036f68d08750e0207d65c247))

## [1.3.0](https://github.com/joberthel/worktree/compare/worktree-v1.2.0...worktree-v1.3.0) (2026-12-02)


### Features

* publish a JSON Schema for .wt.yml ([#15](https://github.com/joberthel/worktree/issues/15)) ([a0adc39](https://github.com/joberthel/worktree/commit/a0adc394c4525bc58dad3c27bc18c9592d06e857))

## [1.2.0](https://github.com/joberthel/worktree/compare/worktree-v1.1.0...worktree-v1.2.0) (2026-12-02)


### Features

* make wt easier to use for coding agents ([567e5af](https://github.com/joberthel/worktree/commit/567e5af296a50d402b25ad9b9decc4b9aa463d3d))

## [1.1.0](https://github.com/joberthel/worktree/compare/worktree-v1.0.1...worktree-v1.1.0) (2026-12-02)


### Features

* add docker-style --filter to wt ls ([9a5d440](https://github.com/joberthel/worktree/commit/9a5d44091bfc85618b6e0158c1199e1112b5584e))
* show OrbStack domains in wt info and wt ls ([8a2286d](https://github.com/joberthel/worktree/commit/8a2286dc40e889481359b6c14b2af36d8097aa35))

## [1.0.1](https://github.com/joberthel/worktree/compare/worktree-v1.0.0...worktree-v1.0.1) (2026-12-02)


### Bug Fixes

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
