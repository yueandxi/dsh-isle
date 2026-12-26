# life-template（示例「生活记录」骨架）

把整个目录复制到 `<dataDir>/life/`（默认 `~/.dsh/memory-chain/life`），重启/热加载后就会出现在注入里。

- `state.json` 的 `flags.lifeInjection: true` 是总开关；`defaultPerson` 要和 `people/<name>.md` 对上（默认 `owner`，也可在配置里写 `life.person`）。
- 其余文件都是普通 markdown（cover / self / index / open / people / windows / days / experience / places），插件只读不写——怎么写、写多少、要不要分窗口本子，全由你定。
- 人物按内容来源分页：`people/places/我.md` 是常驻页（主人/自己）；`life.places.groups` 把 QQ 群号映射到 `places/<页>.md`，`life.places.biliTriggers` 命中后注入 `places/b站评论区.md`；认不出时注入 `people.md` 目录。
- 人物页分层（可选写法）：一个人物拆两份——`people/<名>.md` 精简版（注入/常看，只留最常用的几行，别超 person 层预算）；`people/<名>-detail.md` 详细版（不注入，原文、旧事、来由放这里，想看时自己看）。精简版开头指一句路；插件只读 `<名>.md`，`-detail.md` 不进上下文。示例：`people/owner.md` + `people/owner-detail.md`。每个人的需求不一样，怎么分、留什么由主人自己调；插件或 AI 写进去的都可能会错，还要主人自己审。
- `experience/` 是独立的长期经验层（core + INDEX 注入，其余分类文件按需 grep）；不放也可以关掉：`life.experience.enabled: false`。
- 把示例里的名字/日期/人物换成你自己的。

- 想起（浮现）：`浮现.md` 最后一行写 `YYYY-MM-DD 一句话`（覆盖成最新一条），2 天内会作为一行「想起：……」注入；不想要就不建这个文件。夜游/你自己每天写一条就行。
