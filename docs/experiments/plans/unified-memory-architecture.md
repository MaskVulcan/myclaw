---
title: "统一 Memory 架构设计"
summary: "面向 MyClaw 的完整统一记忆架构设计：覆盖生命周期、分层、存储模型、检索、治理、usercase/skill 融合点与分阶段路线"
read_when:
  - 你要统一 MyClaw 当前分散的 memory 写入/检索/归档链路
  - 你要规划 ontology、learnings、project-state、meeting、digest 等能力如何并入同一套 memory 底座
  - 你要决定 claw_usecases、myskill、hermes-agent 里哪些点应该直接落地，哪些只适合参考
---

# 统一 Memory 架构设计

## 为什么需要这份设计

`myclaw` 现在已经不是“没有记忆”的状态。

它已经至少具备这些能力：

- 预压缩前的自动 durable memory flush，会写入 `memory/YYYY-MM-DD.md`
- 微信私聊场景下的 scoped auto-memory，会把偏好、约束、用户画像等稳定信息写入私域记忆
- `/new`、`/reset` 触发的 session archive
- 基于 builtin vector + FTS 的语义搜索，以及 QMD 后端能力

真正的问题不是“缺少一个 memory feature”，而是：

- 记忆写入路径已经开始增多，但没有统一生命周期编排
- 不同来源的记忆没有统一的 provenance、scope、confidence、promotion、archive 机制
- 当前 memory plugin state 还是 v1 风格，只有 `promptBuilder / flushPlanResolver / runtime`
- 结构化记忆、经验晋升、项目状态、会议行动项、digest、治理账本都还没有并入同一底座

这会导致一个典型后果：

- 每新增一个 memory 场景，就更像是在加一条旁路，而不是在扩一套体系

这份设计的目标，是把 `myclaw` 从“已有多条记忆链路的系统”推进到“有统一记忆生命周期和分层治理的系统”。

## 设计目标

### 核心目标

- 用一套统一生命周期，收口所有 memory 的 capture、persist、index、recall、promote、archive、govern 流程
- 保留 Markdown-first 的可读、可迁移、可人工编辑特性
- 把结构化记忆作为补充层，而不是替代 `MEMORY.md` / `memory/*.md`
- 让记忆能力天然支持 scope 隔离：用户、渠道、群聊、会话、agent、项目
- 把 learnings/errors/features、meeting notes、project state、knowledge-base、digest 等能力纳入同一框架
- 为 future UI、second-brain、dashboard、automation 提供统一 public artifacts 和可查询数据面

### 非目标

- 不把外部向量库或外部知识库作为唯一 source of truth
- 不把所有事情都做成 prompt injection
- 不让后台自治任务无约束地改写长期记忆
- 不照搬 Hermes “只允许一个外部 memory provider” 的限制
- 不因为加入 ontology 而放弃当前 Markdown memory 的主地位

## 设计原则

### 1. 一个生命周期，多个记忆面

系统里可以有多种记忆面：

- 叙事型记忆
- 结构化图谱记忆
- 项目状态记忆
- 会议/行动项记忆
- learnings/errors/features 记忆
- digest / archive / ledger

但它们必须挂在同一条生命周期上，而不是各自长出独立写入逻辑。

### 2. Markdown 是主事实面，索引是派生面

- `MEMORY.md`、`memory/*.md`、`memory/meetings/*.md` 等是可读、可审计、可迁移的主事实面
- 向量索引、FTS、QMD、graph snapshot、artifact export 都是派生面
- 派生面必须支持重建，不应成为唯一真相

### 3. 先做统一编排，再扩新场景

优先级必须是：

1. 统一 capture/write/promote/archive 生命周期
2. 统一 scope/provenance/governance
3. 再加 ontology / meetings / project-state / digest / UI

否则只会继续新增烟囱。

### 4. scope 默认隔离，晋升必须显式

- 用户私域记忆默认不进共享 `MEMORY.md`
- 渠道/群聊/会话级记忆默认只在对应 scope 可见
- 从 scoped memory 晋升到共享长期记忆，必须经过分类和 promotion 规则

### 5. append-only 优先，重写受控

- 自动记忆优先 append-only
- 汇总、去重、归档、晋升可以生成新文件或受控更新 curated 文件
- 后台任务不应任意覆盖已有长期记忆

### 6. 每一条记忆都应有来源和信心

任何 durable memory candidate 都应有：

- 来源
- 作用域
- 时间
- 证据
- 分类
- 置信度
- 是否可晋升

## 现状判断

### 已有强项

`myclaw` 当前已经具备 4 个非常关键的基础：

- 自动 durable flush
- scoped memory capture
- session archive
- semantic retrieval

这意味着 `myclaw` 的 memory 已经有“写”和“搜”的雏形，不需要从零搭。

### 当前主要缺口

#### 1. 缺统一 lifecycle orchestrator

现有实现里，memory 相关行为分散在：

- 预压缩 flush
- 微信私聊 capture
- session reset/new archive
- memory plugin prompt builder
- memory runtime / search manager

这些能力之间没有一个统一的生命周期调度器。

#### 2. 缺统一 capability 模型

当前 `myclaw` 的 memory state 还是旧接口：

- `promptBuilder`
- `flushPlanResolver`
- `runtime`

而不是更完整的：

- primary capability
- corpus supplements
- prompt supplements
- public artifacts
- lifecycle providers
- maintenance jobs

#### 3. 检索强于治理

现有 semantic search 已经够强，但以下部分还弱：

- 记忆候选分级
- source-to-scope 路由
- promotion
- 归档
- freshness
- 审计
- 安全账本

#### 4. 缺结构化层

`myclaw` 目前更偏“文档记忆”，缺：

- typed ontology graph
- project event log
- meeting/action-item store
- learnings promotion chain

## 目标北极星

目标态的 `myclaw` memory 应该是这样一套系统：

```text
Sources
-> Capture Providers
-> Memory Lifecycle Orchestrator
-> Classify / Route / Govern
-> Storage Planes
-> Index / Search / Recall
-> Promote / Archive / Rebuild
-> Public Artifacts / Skills / UI / Automation
```

这套系统要回答的不只是“记住了什么”，还包括：

- 这条记忆从哪里来
- 属于谁
- 应该写到哪里
- 什么时候注入上下文
- 什么时候该晋升成长期规则
- 什么时候该归档
- 哪些自动任务可以无审批执行

## 统一生命周期

统一 memory 生命周期建议固定为 10 个阶段：

1. `capture`
   - 从 turn、session、hook、cron、tool、delegation、外部输入中收集候选记忆
2. `normalize`
   - 统一格式、清洗文本、提取 metadata、关联 source
3. `classify`
   - 判断 durability、type、scope、sensitivity、confidence、promotion 倾向
4. `route`
   - 决定写入哪个存储平面与哪个文件/对象
5. `persist`
   - append-only 或受控写入
6. `index`
   - 更新 builtin/QMD/FTS/vector 和结构化补充索引
7. `recall`
   - 按 query、scope、session、prompt policy 检索与注入
8. `promote`
   - 把稳定知识晋升到更高层记忆面或规范文件
9. `archive`
   - 对旧日记忆、旧事件、低热度内容做汇总、压缩、归档
10. `govern`

- 审计、限权、敏感信息控制、操作账本、ROI 统计、freshness 检查

如果未来新增能力，必须明确自己接在哪个阶段，而不是再独立发明一套 memory 流程。

## 统一记忆分层模型

上面的生命周期回答的是“记忆怎么流动”，这一节回答的是“记忆最终应该沉淀在哪一层”。

统一 memory 架构必须同时定义：

- 生命周期
- 分层
- 层间流转规则

否则即使有 capture / promote / archive，也会重新退化成路径散乱的文件集合。

### 分层目标

分层不是为了把文件夹越分越多，而是为了解决 4 个问题：

1. 不同粒度的内容应该停留多久
2. 不同 scope 的内容应该被谁看见
3. 什么内容应该被提炼，什么内容只应保留原始记录
4. 什么内容应该晋升为规则，什么内容只应作为证据或历史

### 统一分层总览

建议把 `myclaw` 的 memory 正式定义成 7 层：

```text
L0 Runtime Working Context
L1 Scoped Working Memory
L2 Source / Daily / Event Memory
L3 Candidate / Learning / Distillation Memory
L4 Curated Long-Term Memory
L5 Structured Semantic Memory
L6 Archive / Artifact / Ledger Memory
```

### L0：Runtime Working Context

这一层不算 durable memory，但必须在架构中被明确承认。

内容包括：

- 当前 turn 的上下文
- 当前模型调用前的 recall 注入
- 临时推理状态
- prompt supplement 注入结果

特点：

- 生命周期最短
- 不直接落为长期记忆
- 只有通过 `capture -> classify -> persist` 才能进入 L1 以上

这层的意义是把“模型临时知道的内容”和“系统真正记住的内容”彻底区分开。

### L1：Scoped Working Memory

这是最近邻、强隔离、可持续几个 session 的工作记忆层。

建议包含：

- `memory/scopes/users/<user-id>.md`
- `memory/scopes/channels/<provider>/<chat-id>.md`
- `memory/scopes/sessions/<session-key>.md`
- `memory/scopes/projects/<project-id>.md`

特点：

- 强 scope
- 贴近当前对话或当前关系
- 优先服务 recall
- 默认不直接晋升为共享记忆

适合放的内容：

- 用户偏好
- 当前群聊约定
- 某个会话里的短中期连续性
- 某个项目最近阶段的自然语言上下文

不适合直接放的内容：

- 全局规则
- 跨用户共享的长期准则
- 需要结构化约束的实体关系

### L2：Source / Daily / Event Memory

这一层是事件与原始 durable 记录层。

建议包含：

- `memory/YYYY-MM-DD.md`
- `memory/meetings/*.md`
- `memory/projects/*/events.jsonl`
- `memory/corpus/*/docs/*.md`
- 其他 append-only source notes

特点：

- 以“发生过什么”为核心
- 信息保留较全
- 是 distillation、promotion、archive 的主要上游输入

这层的作用不是直接变成“最好用的长期记忆”，而是作为：

- durable source
- evidence source
- 可重建 source

### L3：Candidate / Learning / Distillation Memory

这是 `myclaw` 后续最关键的新正式层。

建议包含：

- `memory/inbox/YYYY-MM-DD/*.md`
- `memory/steward/runs/*.jsonl`
- `memory/promotions/*.jsonl`
- `.learnings/LEARNINGS.md`
- `.learnings/ERRORS.md`
- `.learnings/FEATURE_REQUESTS.md`
- 各种 distillation staging outputs

特点：

- 不是最终长期记忆
- 也不是原始事件记录
- 它是“提炼后，待晋升/待归类/待合并”的中间层

这一层的存在非常重要，因为没有它：

- 原始记录会直接冲击长期记忆
- 后台总结会直接改长期文件
- 自我进化就没有安全缓冲层

### L4：Curated Long-Term Memory

这是最终对模型最重要、对用户最稳定的长期记忆层。

建议包含：

- `MEMORY.md`
- `SOUL.md`
- `AGENTS.md`
- `TOOLS.md`
- 未来如有需要，可加：
  - `memory/people/*.md`
  - `memory/topics/*.md`
  - `memory/mocs/*.md`

特点：

- 信息密度高
- 更新频率相对低
- 明显经过提炼、去重、归纳
- 更接近“规范”和“稳定事实”

只有满足下列条件的内容才适合进入这一层：

- 跨多次出现
- 经验证稳定
- 对后续行为有持续价值
- 不局限于单一短期上下文

### L5：Structured Semantic Memory

这一层解决 narrative memory 不擅长的部分。

建议包含：

- `memory/ontology/schema.yaml`
- `memory/ontology/graph.jsonl`
- `memory/ontology/snapshots/*.json`
- `memory/projects/*/state.json`
- `memory/meetings/action-items.jsonl`
- 可选 materialized views

特点：

- typed
- queryable
- 可约束
- 适合实体、关系、事件、状态、依赖

它和 L4 的关系是：

- L4 回答“长期应该记住什么”
- L5 回答“对象、关系、状态、依赖是什么”

两者互补，而不是替代关系。

### L6：Archive / Artifact / Ledger Memory

这一层是派生、维护、治理与产品化输出层。

建议包含：

- `memory/archive/**/*.md`
- `memory/digests/*.md`
- `memory/artifacts/*`
- `memory/ledgers/*.jsonl`

特点：

- 不一定是主要 recall 输入
- 但对可审计性、可回顾性、可运维性至关重要
- 支撑 dashboard、digest、ROI、safe-ops、history replay

### 层间流转规则

统一架构下，层间流转必须遵守以下规则：

1. `L0 -> L1/L2`
   - 必须经过 capture + classify
2. `L1/L2 -> L3`
   - 通过提炼、候选化、学习记录、总结
3. `L3 -> L4`
   - 通过 promotion，且必须带 provenance
4. `L2/L3 -> L5`
   - 通过结构化抽取、graph rebuild、project/meeting normalization
5. `L2/L3/L4/L5 -> L6`
   - 通过 archive、artifact、ledger、digest 等派生任务
6. `L6` 不反向成为 source of truth
   - 只能作为维护输出或产品输出

### 统一 recall 优先级

统一 recall 时，建议按以下顺序读层：

1. L4 Curated Long-Term
2. L1 Scoped Working
3. L2 Source / Daily / Event
4. L5 Structured Semantic
5. L6 Artifact / Digest / Ledger

原因是：

- 先给稳定结论
- 再给当前 scope 的连续性
- 再给必要证据
- 最后才给结构化补充或派生视图

### 统一写入优先级

自动写入时，建议默认目标优先级为：

1. 先写 L1 或 L2
2. 再产出 L3 candidate
3. 最后才决定是否进入 L4

这样能保证：

- 自动写入安全
- 有缓冲区可审计
- 长期记忆不会被高频噪声直接污染

### 分层模型的参考来源与吸收点

这一节不是抽象空想，而是明确吸收了当前可参考 markdown 和代码里的有效部分。

#### 来自 `myclaw` 当前代码的吸收点

- `src/auto-reply/reply/weixin-scoped-memory-capture.ts`
  - 吸收点：私域记忆必须作为正式层存在，不能默认直接进共享长期记忆
  - 体现到分层：L1 Scoped Working Memory
- `src/auto-reply/reply/agent-runner-memory.ts`
  - 吸收点：靠近 compaction 的 durable flush 应该落到 source/daily 层，而不是直接改长期规则层
  - 体现到分层：L2 Source / Daily / Event Memory
- `src/hooks/bundled/session-memory/handler.ts`
  - 吸收点：session 边界要保留独立的 archive/source 视图
  - 体现到分层：L2 与 L6
- `docs/concepts/memory.md`
  - 吸收点：Markdown-first、`MEMORY.md` + `memory/YYYY-MM-DD.md` 的基础模型仍成立
  - 体现到分层：L2 与 L4
- `src/plugins/memory-state.ts` 与 upstream `openclaw/src/plugins/memory-state.ts`
  - 吸收点：primary capability、supplements、public artifacts 应分层承载，不应继续把所有记忆行为压进单一 prompt/runtime 接口
  - 体现到分层：L4/L5/L6 与 Recall Plane

#### 来自 `claw_usecases` markdown 的吸收点

- `04-three-tier-memory-system.md`
  - 吸收点：长期记忆、运行记忆、短期上下文记忆必须明确分层
  - 体现到分层：L1/L2/L4 的骨架
- `second-brain.md`
  - 吸收点：capture 与 retrieval 不是一层，浏览与管理应该在 artifact/UI 层出现
  - 体现到分层：L6
- `knowledge-base-rag.md`
  - 吸收点：外部文档/URL ingest 应该形成 corpus 主存储，而不是只做 prompt 注入
  - 体现到分层：L2 与 L5
- `project-state-management.md`
  - 吸收点：项目状态要同时有 narrative 和记结构化 state
  - 体现到分层：L1/L2/L5
- `meeting-notes-action-items.md` 与 `68-meeting-notes-generator.md`
  - 吸收点：会议既要保留原始纪要，也要提取 action items
  - 体现到分层：L2 与 L5
- `60-memory-life-logger.md`
  - 吸收点：人物偏好和关系上下文应该首先进入 user-scoped layer，而非共享层
  - 体现到分层：L1
- `41-weekly-memory-archive.md`
  - 吸收点：archive 应该是独立层，不反向成为主 source of truth
  - 体现到分层：L6
- `42-safe-operations-ledger.md`
  - 吸收点：ledger 应作为正式 memory layer 存在，而不是零散日志
  - 体现到分层：L6

#### 来自 `myskill` 的吸收点

- `ontology`
  - 吸收点：结构化记忆必须独立成层，而不是塞进 `MEMORY.md`
  - 体现到分层：L5
- `self-improving-agent`
  - 吸收点：learnings/errors/features 必须有正式 staging 层
  - 体现到分层：L3

#### 来自 `hermes-agent` 的吸收点

- `memory_provider.py` / `memory_manager.py`
  - 吸收点：记忆不只是文件布局，还必须有明确 lifecycle hook
  - 体现到分层：分层与生命周期解耦，但通过 orchestrator 连起来

#### 明确没有照搬的部分

- 没有把 `semantic-memory-search.md` 里的外部 memsearch 方案作为新的主检索架构
  - 原因：`myclaw` 已有 builtin/QMD 检索底座，吸收的是“索引是派生层”的思想，而不是再造一套主检索
- 没有把 Hermes 的“只允许一个外部 memory provider”照搬进来
  - 原因：`myclaw` 需要多补充语料面和多结构化面并存
- 没有让 ontology 取代 narrative memory
  - 原因：结构化层和长期叙事层承担的问题不同

## 统一自我进化、提炼、总结闭环

这一节专门定义“自我进化”。

这里的自我进化，不是泛泛而谈的“模型越来越聪明”，而是：

- 系统能从历史 interaction 中抽取稳定知识
- 能把错误、修正、反复出现的问题变成 learnings
- 能把 learnings 晋升为长期规范
- 能定期压缩、去重、归档、重建
- 能根据 recall 命中率、是否被撤销、是否持续被使用来反向优化

这才是完整的 memory self-improvement loop。

### 自我进化闭环总览

```text
Observe
-> Capture
-> Distill
-> Stage
-> Promote
-> Consolidate
-> Evaluate
-> Adjust Policies
-> Repeat
```

### 阶段 1：Observe

观察源包括：

- 用户显式纠正
- 用户显式要求“以后默认这样”
- 助手任务失败
- tool/API 错误
- 会话中重复出现的偏好/约束
- 会议中的决策和 action items
- 项目中的 blocker / pivot / status change
- 用户持续点击/采用/保留的自治产出

这一阶段的目标不是写长期记忆，而是识别“哪些东西值得进入进化链路”。

### 阶段 2：Capture

Capture 负责把观察结果转换成候选对象：

- durable fact candidate
- learning candidate
- error candidate
- feature request candidate
- project event candidate
- meeting action candidate
- ontology mutation candidate

这一阶段只做采样与落源，不做高强度重写。

### 阶段 3：Distill

Distill 是提炼总结的核心阶段。

建议按粒度拆成 5 档：

#### A. Turn Distillation

每个 turn 结束时：

- 提取 durable facts
- 提取偏好/约束/用户画像
- 提取显式修正
- 提取错误与失败原因

这是最细粒度的提炼。

#### B. Session Distillation

每个 session 边界时：

- 生成 session archive
- 提取 session 内反复出现的稳定知识
- 汇总本会话 decisions / blockers / next steps

#### C. Daily Distillation

每日批处理时：

- 从 `memory/YYYY-MM-DD.md`、meetings、projects、corpus 增量生成 daily digest
- 聚合当天 learnings / errors / features
- 生成次日 recall 友好的摘要

#### D. Periodic Distillation

每周 / 每月：

- 去重
- 聚类
- 生成主题摘要
- 产出月度/季度项目视图
- 识别长期稳定规律

#### E. Semantic Distillation

面向结构化层：

- narrative -> ontology entity/relation
- meetings -> action items / decisions
- project events -> state snapshots
- corpus docs -> topic summaries / materialized views

### 阶段 4：Stage

所有提炼结果，原则上先落到 L3，而不是直接改长期层。

Stage 的主要作用：

- 给 promotion 留审计面
- 给自动提炼留缓冲
- 给 dedupe/merge 留空间
- 降低自动写长期文件的风险

这一步对应：

- `memory/inbox/*`
- `.learnings/*`
- promotion candidates
- structured extraction candidates

### 阶段 5：Promote

Promotion 是“把提炼结果升级为可长期复用知识”的过程。

建议统一分成 4 种 promotion：

#### 1. Fact Promotion

- 用户长期偏好
- 持续有效的 profile / persona / constraint
- 长期项目背景

目标：

- `MEMORY.md`
- `memory/people/*.md`
- `memory/projects/*.md`

#### 2. Behavior Promotion

- 沟通风格
- 回答偏好
- 工作方式

目标：

- `SOUL.md`

#### 3. Workflow Promotion

- 协作流程
- 代理分工模式
- 项目推进规则

目标：

- `AGENTS.md`

#### 4. Tooling Promotion

- 工具坑点
- 集成经验
- 命令约束

目标：

- `TOOLS.md`

### 阶段 6：Consolidate

Consolidate 负责把已经晋升的长期记忆做进一步整理：

- dedupe
- merge
- split oversized notes
- 补 links / aliases / tags
- 补 provenance
- 维持 note budget

这一步和简单 archive 不一样，它服务的是长期记忆质量。

当前建议明确采用：

- curated file 内的受控托管块（managed section），而不是任意位置追加
- block 内固定拆成 `Stable Facts` + `Source Entries`
- `Stable Facts` 负责跨 candidate 去重后的长期事实
- `Source Entries` 保留 candidate 级 provenance、证据、tags、来源路径
- consolidate 允许升级旧的 append-only promoted section，但不覆盖手写前置内容
- consolidate 过程必须写 ledger，便于后续 Evaluate / Adjust Policies

### 阶段 7：Evaluate

没有评估，就没有真正的“自我进化”。

建议至少评估：

- 某条 promoted memory 是否被 recall 使用
- recall 是否命中正确 scope
- promoted memory 是否后来被用户否定或覆盖
- 某类自治产出是否被保留或被撤销
- 某类总结是否太长、太空、太噪
- 某类 learnings 是否反复出现，说明还未真正内化

Evaluate 的最低实现不应只停留在“以后可做”，而应尽早把 recall 使用反馈落盘，例如：

- `memory_search` 的 query、命中路径、citation、session scope、provider/backends
- `memory_get` 的实际读取路径、行范围、是否为空读
- promoted candidate 是否随后被再次 recall / get
- 哪类 curated target 命中率高，哪类长期不被使用

当前落地形态建议明确为：

- `openclaw steward evaluate-memory`
- 输出 `memory/steward/evaluations/YYYY-MM-DD.json`
- 追加 `memory/ledgers/policy-adjustments/YYYY-MM-DD.jsonl`
- 同时在 `safe-ops` 中留下 evaluation run 记录
- `steward cycle` / `knowledge-steward` 直接复用同一 evaluate stage

这一阶段现在不应再被视为“未来能力”，而应视为已经落地的正式 lifecycle stage：

- `steward cycle`
  - 已把 `evaluate memory` 放进固定顺序
- `knowledge-steward` hook
  - 已在维护链路中调用同一 evaluate stage
- recall feedback ledger
  - 已作为评估输入的基础数据面

Evaluate 的第一版不一定直接改策略，但必须先产出：

- recall availability 信号
- empty get rate
- private vs shared recall usage差异
- curated target stale promotion 信号
- approval backlog 信号

### 阶段 8：Adjust Policies

根据 Evaluate 的结果，系统需要能反向调整：

- capture 阈值
- durability 评分
- promotion 阈值
- scope 路由策略
- archive 频率
- distillation 粒度
- 自动化允许范围

这一步才是真正意义上的“进化”，即：

- 不是只会记
- 而是会根据历史效果调整自己的记忆策略

当前第一版建议并已落地为：

- `openclaw steward adjust-memory-policy`
- effective state 写入 `memory/policies/current.json`
- apply ledger 写入 `memory/ledgers/policy-applied/YYYY-MM-DD.jsonl`
- `steward cycle` 与 `knowledge-steward` 统一走 `evaluate -> adjust` 两阶段

第一批已明确可自动调整的策略包括：

- `recall-availability-degraded`
  - 暂停 curated target 的 auto-apply
- `promotion-approval-backlog`
  - 提高非 shared scope 的 promotion floor
- `scope-private-dominates-recall`
  - 提高 private/non-shared 晋升门槛
- `recall-empty-get-rate-high`
  - 开启 `recall.preferCitationBoundGets`
- `stale-curated-<target>`
  - 提高对应 curated target 的最小置信度

这里要强调的是：

- Adjust 产出的不是“建议文本”
- 而是被后续 recall / promotion 真实消费的 effective policy state

## 统一提炼与总结节奏

为了避免“有总结能力，但不知道何时做”，建议把节奏也正式化。

### 实时节奏

- 每个 turn 后：turn distillation
- 临近压缩前：pre-compaction flush
- 每次 tool failure / user correction 后：learning capture

### 会话节奏

- `/new`
- `/reset`
- session timeout
- agent handoff / delegation completion

这些时机触发 session distillation。

### 日节奏

- 日终 daily distillation
- digest 生成
- action-item reminder refresh
- 项目状态刷新

### 周节奏

- weekly archive
- weekly dedupe
- weekly promotion review
- weekly graph rebuild

### 月节奏

- monthly summary
- stale memory cleanup
- ROI review
- policy tuning review

## 统一自我进化与 skill 孵化关系

自我进化不应只停留在 memory 文件上。

当系统发现某类工作流：

- 重复出现
- 边界清晰
- 输入输出稳定
- 有明显可复用性

它就应该从 L3 学习层进一步进入 skill incubation：

- `skills/_candidates/*`
- `steward evaluate-memory`
- `steward incubate-skills`
- `steward promote-skills`

因此完整闭环应该是：

```text
memory learning
-> workflow pattern extraction
-> skill candidate
-> promoted skill or capability
```

这也是“记忆驱动能力进化”的一部分。

### 自我进化闭环的参考来源与吸收点

这一闭环也不是凭空定义，而是把现有代码和参考 markdown 里真正有效的机制收敛成一条统一链路。

#### 来自 `myclaw` 当前代码的吸收点

- `src/auto-reply/reply/agent-runner-memory.ts`
  - 吸收点：在上下文即将丢失前做一轮 durable extraction
  - 对应闭环：Turn/Pre-compaction Distillation
- `src/auto-reply/reply/weixin-scoped-memory-capture.ts`
  - 吸收点：从 turn 中抽取偏好、原则、画像等稳定信息
  - 对应闭环：Observe -> Capture -> Turn Distillation
- `src/hooks/bundled/session-memory/handler.ts`
  - 吸收点：session 边界天然是总结与归档节点
  - 对应闭环：Session Distillation -> Stage / Archive
- 现有 memory search/runtime
  - 吸收点：是否 recall 命中、是否被再次引用，可以成为 Evaluate 的输入
  - 对应闭环：Evaluate

#### 来自 `myskill/self-improving-agent` 的吸收点

- `.learnings/LEARNINGS.md`
- `.learnings/ERRORS.md`
- `.learnings/FEATURE_REQUESTS.md`

吸收的不是“多几个文件”，而是这条完整逻辑：

- 观察纠正/失败/缺口
- 记录为 learning/error/feature
- 把广泛适用的内容晋升到长期规范文件

这直接对应：

- Observe
- Capture
- Stage
- Promote

#### 来自 `docs/experiments/plans/knowledge-steward-automation.md` 的吸收点

吸收点：

- candidate staging
- keep/discard 语义
- curate / maintain / incubate 的分阶段思想
- 不让后台模型直接无约束改长期记忆

这直接对应：

- Stage
- Consolidate
- Skill incubation

#### 来自 `hermes-agent` 的吸收点

吸收点：

- `on_pre_compress`
- `on_session_end`
- `on_memory_write`
- `on_delegation`

这些 hook 说明自我进化不能只依赖聊天主循环，还必须吸收：

- 压缩前总结
- 会话边界总结
- memory write 回流
- delegation 结果回流

这直接对应：

- Observe
- Distill
- Repeat

#### 来自 `claw_usecases` markdown 的吸收点

- `41-weekly-memory-archive.md`
  - 吸收点：archive 是进化链路的一部分，不只是清理文件
  - 对应闭环：Consolidate / Archive
- `40-knowledge-graph-rebuilder.md`
  - 吸收点：结构化重建应是定期任务，而不是只在写入瞬间完成
  - 对应闭环：Semantic Distillation / Rebuild
- `36-heartbeat-state-monitor.md`
  - 吸收点：要监控哪些记忆或项目已 stale
  - 对应闭环：Evaluate
- `45-morning-digest-generator.md` 与 `custom-morning-brief.md`
  - 吸收点：提炼的结果要能转成对人有价值的 digest，而不是只积压在内存系统里
  - 对应闭环：Daily Distillation / Artifact output
- `48-night-work-roi-tracker.md`
  - 吸收点：自我进化必须有“效果评估”，不然只是在不断写日志
  - 对应闭环：Evaluate / Adjust Policies
- `project-state-management.md`
  - 吸收点：项目里的 blocker、pivot、decision 是高价值 distillation 对象
  - 对应闭环：Observe / Distill / Promote
- `meeting-notes-action-items.md`
  - 吸收点：会议不是只存纪要，还要抽 action items、owner、deadline
  - 对应闭环：Semantic Distillation / Stage

#### 明确没有照搬的部分

- 没有把“总结”定义成单一 nightly summary
  - 吸收结果是 turn/session/daily/weekly/monthly 多节奏体系
- 没有把“自我进化”定义成自动直接改 `MEMORY.md`
  - 吸收结果是必须先进入 L3 staging
- 没有把“评估”只理解成主观好不好
  - 吸收结果是 recall hit、被否定率、被保留率、重复出现率这些可观测指标

## 统一架构的一句话定义

统一的完整 memory 架构，不只是：

- 有记忆文件
- 有搜索
- 有自动 flush

而是同时具备：

- 统一生命周期
- 统一分层
- 统一 scope 隔离
- 统一提炼总结链路
- 统一自我进化闭环
- 统一 promotion / archive / rebuild / governance

后面的各层 Plane，都是对这套统一骨架的具体实现。

## 分层架构

## 第 1 层：Capture Plane

Capture Plane 负责把“发生过的事情”变成规范化的 memory candidates。

### 统一输入源

- 显式记忆请求
  - “记住这个”
  - “以后默认这样”
- turn 结束后的自动捕获
- pre-compaction flush
- session end / reset / new
- tool 结果回写
- delegation 结果回写
- URL / PDF / 文档 ingest
- 会议纪要抽取
- 错误 / 修正 / feature request 抽取
- scheduled jobs 的巡检结果

### 建议的 capture provider 类型

- `turn_capture`
- `pre_compaction_capture`
- `session_boundary_capture`
- `delegation_capture`
- `document_ingest_capture`
- `meeting_capture`
- `learning_capture`
- `cron_capture`

### 建议的统一候选结构

```ts
type MemoryCandidate = {
  id: string;
  source:
    | "explicit"
    | "turn"
    | "pre_compaction"
    | "session_end"
    | "delegation"
    | "document_ingest"
    | "meeting"
    | "learning"
    | "cron";
  sourceRef?: string;
  agentId: string;
  workspaceDir: string;
  sessionKey?: string;
  scope: {
    visibility: "private" | "shared" | "group" | "project";
    userId?: string;
    channelId?: string;
    chatId?: string;
    projectId?: string;
  };
  memoryType:
    | "daily_note"
    | "long_term_fact"
    | "preference"
    | "constraint"
    | "persona"
    | "meeting"
    | "action_item"
    | "project_event"
    | "learning"
    | "error"
    | "feature_request"
    | "ontology_entity"
    | "ontology_relation"
    | "digest_item"
    | "safe_ops_event";
  durability: "transient" | "session" | "durable" | "promotable";
  sensitivity: "normal" | "private" | "restricted" | "secret_ref_only";
  confidence: number;
  text: string;
  evidence?: string[];
  tags?: string[];
  createdAt: string;
};
```

### 当前能力如何映射

- 现有 pre-compaction flush
  - 迁移为 `pre_compaction_capture`
- 现有微信私聊 capture
  - 迁移为 `turn_capture` 的一个 scoped provider
- 现有 session-memory hook
  - 迁移为 `session_boundary_capture`

这一步不是重写逻辑，而是把已有逻辑“注册化”和“标准化”。

## 第 2 层：Orchestration And Policy Plane

这一层是整个设计的核心，建议命名为：

- `MemoryLifecycleOrchestrator`

它借鉴 Hermes 的生命周期思路，但不照搬其 provider 限制。

### 建议承接的生命周期事件

- `initialize`
- `systemPromptBlock`
- `prefetch`
- `queuePrefetch`
- `onTurnStart`
- `onTurnEnd`
- `onPreCompress`
- `onSessionEnd`
- `onMemoryWrite`
- `onDelegation`
- `onCronTick`
- `onMaintenanceWindow`

### 核心职责

- 触发 capture providers
- 调用 classifier / router / policy engine
- 分发到不同存储平面
- 协调索引更新
- 汇总 recall 结果
- 运行 promotion / archive / rebuild / digest jobs
- 记录 ledger 和 metrics

### 建议的编排接口

```ts
type MemoryLifecycleOrchestrator = {
  initialize(params: RuntimeContext): Promise<void>;
  buildSystemPrompt(params: PromptContext): Promise<string[]>;
  prefetch(params: RecallContext): Promise<RecalledMemory[]>;
  queuePrefetch(params: RecallContext): Promise<void>;
  capture(params: CaptureContext): Promise<MemoryCandidate[]>;
  persist(params: PersistContext): Promise<PersistResult[]>;
  promote(params: PromotionContext): Promise<PromotionResult[]>;
  archive(params: ArchiveContext): Promise<ArchiveResult[]>;
  maintain(params: MaintenanceContext): Promise<MaintenanceResult[]>;
};
```

### Policy Engine 的职责

Policy Engine 负责以下判断：

- 这条候选记忆是不是 durable
- 属于哪个 scope
- 能不能进入共享长期记忆
- 是否涉及敏感信息
- 是否必须只存 `secret_ref`
- 是否允许自动执行
- 是否需要人工审批
- 是否应该仅记录到 ledger、不入普通记忆

这部分建议和 safe operations ledger 融合，而不是以后单独补一个安全模块。

### Effective Policy State

统一 memory policy 不应只停留在运行时判断里，而应有一份可审计、可回放、可被多阶段共用的 effective state。

当前建议并已落地第一版的形态是：

- `memory/policies/current.json`
  - 当前生效的 promotion / recall / evolution policy
- `openclaw steward evaluate-memory`
  - 产出评估快照与 policy recommendation
- `openclaw steward adjust-memory-policy`
  - 把 recommendation 安全折算到 effective policy state
- `memory/ledgers/policy-adjustments/YYYY-MM-DD.jsonl`
  - Evaluate 产出的 recommendation ledger
- `memory/ledgers/policy-applied/YYYY-MM-DD.jsonl`
  - 实际应用到 `current.json` 的策略变更

这份 effective state 目前至少应被两类平面共同消费：

- Promotion plane
  - target/scope 最小置信度
  - curated target 是否允许 auto-apply
- Recall plane
  - 是否偏好 citation-bound gets
  - 后续可继续扩到 recall scope weighting、freshness bias、cross-scope suppression

也就是说，policy 不应只是“晋升时看看”，而要成为 recall / promote / govern 共用的一致控制面。

## 第 3 层：Storage Plane

Storage Plane 不再只包含 `MEMORY.md` 和 `memory/YYYY-MM-DD.md`。

建议统一为以下几类：

### A. Curated Long-Term Layer

- `MEMORY.md`
  - 共享、稳定、长期、人工可读的核心记忆
- `SOUL.md`
  - 行为风格与交互原则
- `AGENTS.md`
  - 工作流、协作、代理编排规则
- `TOOLS.md`
  - 工具经验、坑点、使用约束

这几类文件是 promotion 的上游目标，不应该直接由任意 capture provider 改写。

### B. Daily And Scoped Narrative Layer

- `memory/YYYY-MM-DD.md`
  - 每日日志，append-only
- `memory/scopes/users/<user-id>.md`
  - 用户私域记忆
- `memory/scopes/channels/<provider>/<chat-id>.md`
  - 渠道或群聊级记忆
- `memory/scopes/sessions/<session-key>.md`
  - 会话级临时持续记忆
- `memory/scopes/projects/<project-id>.md`
  - 项目自然语言摘要层

### C. Candidate And Stewardship Layer

- `memory/inbox/YYYY-MM-DD/*.md`
  - 待处理 durable memory candidates
- `memory/steward/runs/YYYY-MM-DD.jsonl`
  - ingest / curate / maintain / promote 等运行记录
- `memory/steward/evaluations/YYYY-MM-DD.json`
  - evaluate 快照
- `memory/promotions/YYYY-MM-DD.jsonl`
  - 晋升日志
- `memory/ledgers/curated-consolidation.jsonl`
  - curated long-term 归并、去重、迁移记录
- `memory/ledgers/recall-feedback/YYYY-MM-DD.jsonl`
  - recall/search/get 的使用反馈记录
- `memory/ledgers/policy-adjustments/YYYY-MM-DD.jsonl`
  - Evaluate 产出的 policy recommendation
- `memory/ledgers/policy-applied/YYYY-MM-DD.jsonl`
  - 已应用到 effective policy state 的变更

这层直接吸收现有 `knowledge-steward` 计划的思路。

### D. Structured Layer

- `memory/ontology/schema.yaml`
- `memory/ontology/graph.jsonl`
- `memory/ontology/snapshots/*.json`
- `memory/projects/<project-id>/events.jsonl`
- `memory/projects/<project-id>/state.json`
- `memory/meetings/YYYY-MM-DD-<slug>.md`
- `memory/meetings/action-items.jsonl`
- `memory/corpus/<corpus-id>/manifest.jsonl`
- `memory/corpus/<corpus-id>/docs/*.md`

这里：

- ontology 负责 typed entities / relations
- projects 负责 event-driven state
- meetings 负责决策、行动项、跟进
- corpus 负责 knowledge-base / document ingest 的主存储

### E. Learnings Layer

- `.learnings/LEARNINGS.md`
- `.learnings/ERRORS.md`
- `.learnings/FEATURE_REQUESTS.md`

这一层来自 `myskill/self-improving-agent`，应被纳入正式 memory 架构，而不是保持孤立技能状态。

### F. Archive And Artifact Layer

- `memory/archive/YYYY/MM-summary.md`
- `memory/archive/YYYY/YYYY-summary.md`
- `memory/digests/YYYY-MM-DD.md`
- `memory/policies/current.json`
  - promotion / recall / evolution 的当前生效策略
- `memory/ledgers/safe-ops.jsonl`
- `memory/ledgers/night-roi.jsonl`
- `memory/artifacts/*.json`
- `memory/artifacts/*.md`

这部分既服务后台维护，也服务 UI / dashboard / export。

## 第 4 层：Retrieval And Recall Plane

这一层尽量复用现有检索能力，不重新发明搜索引擎。

### 原则

- 检索底座沿用 `memory-core` 的 builtin vector + FTS 能力
- QMD 继续作为高级后端/补充后端
- structured layer 通过 corpus supplements 接入，而不是全部揉成 prompt 文本

### 目标形态

检索层应包含：

- primary memory capability
  - 现有 markdown memory 搜索与读取
- corpus supplements
  - ontology
  - project state
  - meeting index
  - corpus/knowledge-base
- prompt supplements
  - 结构化摘要、状态提示、freshness note
- public artifacts
  - UI 和自动化可消费的输出

### Recall 策略

`prefetch` 和 `buildSystemPrompt` 不应再只依赖简单文件注入，而应按以下优先级组织：

1. `MEMORY.md`
   - 仅私有主会话
2. 今日/昨日 daily memory
3. 当前 user/channel/session/project scope 的 narrative memory
4. recall query 命中的检索片段
5. 结构化层的摘要或 targeted facts
6. prompt supplement 的运行时提示

Recall 本身也要成为闭环输入，而不是一次性输出：

- `memory_search` / `memory_get` 调用都应进入 recall feedback ledger
- 后续 steward / evaluate job 根据 recall feedback 反向调整 promotion 阈值和 consolidate 策略
- `memory_get` 比纯 search 更接近“真正被模型消费”，应给予更高权重
- `recall.preferCitationBoundGets` 这类 policy 必须真实影响工具行为，而不是只停留在 recommendation
  - 当前第一版实现应明确为：`memory_search` 返回 `preferredGet` 范围；`memory_get` 在省略 `from/lines` 时优先复用最近一次 search 的 citation 边界
  - 目标是降低 empty-get rate，减少“搜到了路径但打开了整篇无关内容”的噪声

### 工具层建议

短期内继续保持工具面克制：

- 保留 `memory_search`
- 保留 `memory_get`

中期再按密度决定是否增加：

- `ontology_query`
- `project_state_query`
- `meeting_lookup`

原则是：

- 结构化层先作为 supplement 接入
- 不因为有结构化层就立刻把工具面炸开

## 第 5 层：Promotion, Archive, Rebuild Plane

这是当前 `myclaw` 最缺的一层。

### Promotion

吸收 `self-improving-agent` 的经验，建立以下晋升路径：

- `.learnings/LEARNINGS.md` -> `MEMORY.md`
- `.learnings/LEARNINGS.md` -> `SOUL.md`
- `.learnings/LEARNINGS.md` -> `AGENTS.md`
- `.learnings/LEARNINGS.md` -> `TOOLS.md`
- scoped memory -> shared `MEMORY.md`
- project events / meetings -> project summary / curated notes

但 promotion 的目标文件不应继续是简单 append-only：

- `MEMORY.md` / `SOUL.md` / `AGENTS.md` / `TOOLS.md` 应被视为 curated planes
- promotion runner 只写受控 managed block
- managed block 内统一维护 stable facts 和 source provenance
- 人工写的前言、规则、人格描述、工具笔记必须保留

### Archive

吸收 weekly archive / monthly archive 的模式：

- 最近 30 天保留 daily granularity
- 超过窗口的 daily memory 汇总为月摘要
- 年度做更高层摘要
- archive 结果继续可检索，并保留 provenance

### Rebuild

吸收 knowledge graph rebuilder 的模式：

- 定期从 narrative memory、meetings、projects、corpus、learnings 重建图谱增量
- 生成 graph snapshot / materialized views
- 这些 snapshot 是派生层，允许重建

### Freshness

吸收 heartbeat state monitor 的模式：

- 监控哪些 memory planes 长期未更新
- 监控哪些 project state 已 stale
- 监控 digest、归档、promotion job 是否过期

## 第 6 层：Governance And Observability Plane

这一层决定系统能不能长期稳定运行。

### 必须具备的治理能力

- scope 隔离
- 敏感记忆 gating
- `secret_ref_only` 写入策略
- allowed write roots 校验
- 自动任务 ledger
- promotion ledger
- archive ledger
- safe-ops ledger
- 失败重试与幂等策略

### 安全账本

吸收 safe operations ledger 的模式：

- 允许无审批的自动操作
- 需要审批的操作
- 不允许自动执行的操作
- 模糊/不可逆操作的升级规则

Memory 相关后台任务默认应被纳入：

- 允许：索引更新、daily archive、graph rebuild、digest 生成、meeting reminder、workspace hygiene
- 需审批：把私域记忆晋升到共享长期记忆、外发消息、删除大量历史数据

### 可观测性

建议统一记录：

- `capture_count`
- `candidate_keep_rate`
- `promotion_count`
- `archive_compaction_ratio`
- `recall_hit_rate`
- `cross_scope_block_count`
- `sensitive_write_block_count`
- `maintenance_failures`
- `night_work_hit_rate`

## 统一插件与注册模型

建议以 upstream `openclaw` 的 capability 模型为基础，然后扩 memory lifecycle。

### 第一步：先对齐 upstream memory capability

目标至少要具备：

- `registerMemoryCapability`
- `registerMemoryCorpusSupplement`
- `registerMemoryPromptSupplement`
- `publicArtifacts`

### 第二步：在此之上扩展 lifecycle surfaces

建议新增：

- `registerMemoryCaptureProvider`
- `registerMemoryMaintenanceJob`
- `registerMemoryPromotionPolicy`
- `registerMemoryGovernancePolicy`

### 兼容策略

现有 v1 接口先保留兼容层：

- `registerMemoryPromptSection(...)`
- `registerMemoryFlushPlanResolver(...)`
- `registerMemoryRuntime(...)`

但内部全部通过 unified capability + lifecycle adapter 转发。

## 建议的模块边界

## A. MemoryLifecycleOrchestrator

职责：

- 事件入口
- provider 调度
- lifecycle 编排
- recall 聚合
- metrics / ledger

## B. MemoryClassifier

职责：

- durability 评分
- memoryType 分类
- sensitivity 分类
- promotion 倾向判断
- scope 路由建议

## C. MemoryRouter

职责：

- 根据 candidate 决定写入目标
- 选择 narrative / structured / learnings / ledger
- 管理 append-only 与 curated update 的差异

## D. MemoryPersistors

建议拆成：

- `NarrativeMemoryPersistor`
- `StructuredMemoryPersistor`
- `LearningsPersistor`
- `LedgerPersistor`

## E. MemoryRecallBroker

职责：

- 合并 primary search 与 supplements
- 做 scope filter
- 做 freshness / provenance 标记
- 控制注入预算

## F. MemoryMaintenanceRunner

职责：

- archive
- graph rebuild
- digest
- ROI tracking
- stale/freshness checks

## 建议的目录与模块落点

为了避免后续实现时继续把逻辑散落到 `auto-reply`、`hooks`、`plugins`、`skills`
各处，建议新增一套明确的 memory lifecycle 目录。

### 建议目录

```text
src/memory-lifecycle/
  orchestrator.ts
  types.ts
  runtime-context.ts
  lifecycle-events.ts

  capture/
    types.ts
    turn-capture-provider.ts
    pre-compaction-capture-provider.ts
    session-boundary-capture-provider.ts
    delegation-capture-provider.ts
    meeting-capture-provider.ts
    learning-capture-provider.ts
    document-ingest-capture-provider.ts

  classify/
    classifier.ts
    heuristics.ts
    sensitivity.ts
    scope.ts

  route/
    router.ts
    targets.ts

  persist/
    narrative-persistor.ts
    structured-persistor.ts
    learnings-persistor.ts
    ledger-persistor.ts

  recall/
    recall-broker.ts
    recall-budget.ts
    scope-filter.ts
    provenance.ts

  evaluate/
    evaluator.ts
    recall-feedback.ts

  evolution/
    policy-state.ts
    adjust-policy.ts

  promotion/
    promoter.ts
    policies.ts

  maintenance/
    archive-runner.ts
    digest-runner.ts
    graph-rebuild-runner.ts
    freshness-runner.ts
    roi-runner.ts

  governance/
    policy-engine.ts
    safe-ops.ts
    allowed-roots.ts
    ledgers.ts
```

当前第一版实现里，`evaluate.ts`、`policy-state.ts`、`adjust-policy.ts` 已先以顶层模块落地；后续可按上面的 `evaluate/` 与 `evolution/` 子目录整理，但职责边界应保持不变。

### 现有目录与新目录的关系

- `src/plugins/memory-state.ts`
  - 继续作为注册入口，但内部改成调用 `src/memory-lifecycle/`
- `extensions/memory-core/`
  - 继续承担 primary memory capability 与 search/runtime
- `src/auto-reply/reply/*`
  - 逐步只保留触发点与上下文收集，不再直接承担核心 memory 写入逻辑
- `src/hooks/bundled/session-memory/*`
  - 逐步改为 session-boundary capture provider 的入口

### 实施约束

- 新 memory feature 默认不允许直接写工作区文件
- 必须先产出 `MemoryCandidate`
- 再经过 classifier / router / persistor
- 所有自动写入都必须经过 governance 和 ledger

## 当前代码到新模型的映射

### 现有实现 -> 未来角色

- `src/auto-reply/reply/agent-runner-memory.ts`
  - `PreCompactionCaptureProvider`
- `src/auto-reply/reply/weixin-scoped-memory-capture.ts`
  - `ScopedTurnCaptureProvider`
- `src/hooks/bundled/session-memory/handler.ts`
  - `SessionBoundaryCaptureProvider`
- `extensions/memory-core/src/flush-plan.ts`
  - `MemoryCapability.flushPlanResolver` + lifecycle adapter
- `extensions/memory-core/src/memory/*.ts`
  - primary search/runtime capability
- `src/plugins/memory-state.ts`
  - 迁移到 unified capability registry

### 优先迁移顺序

1. `memory-state.ts` 先升级 capability registry
2. 三条现有写入链路迁为 capture providers
3. 增加统一 candidate / policy / route / persist 流程
4. 再接 promotion / archive / ontology / meetings / project-state

## usercase 融合映射

下面不是简单“照搬 usecase”，而是判断它们应该落在架构哪一层。

## 一类：应直接进入主架构的能力

### 1. Three-Tier Memory System

应直接吸收为存储与 recall 设计原则：

- curated long-term
- daily running memory
- scoped / situational / session memory

它应该成为 `myclaw` 的正式 memory layout，而不是经验性约定。

### 2. Weekly Memory Archive

应直接成为 `MemoryMaintenanceRunner` 的标准任务：

- 周归档
- 月摘要
- 年摘要
- 索引可重建

### 3. Second Brain

应进入 experience 层：

- 通过 `publicArtifacts` 暴露统一记忆浏览面
- 依赖统一 memory search 和 artifact manifests
- 这是 UI 层，不是底层 memory write 逻辑

### 4. Knowledge Base RAG

应进入 structured/corpus layer：

- URL / PDF / transcript ingest
- `memory/corpus/<corpus-id>/...`
- 通过 corpus supplement 接入 recall

### 5. Meeting Notes / Action Items

应进入 structured + maintenance layer：

- `memory/meetings/*.md`
- `action-items.jsonl`
- deadline reminder
- meeting-to-project/ontology linkage

### 6. Project State Management

应进入 project-state structured layer：

- `events.jsonl`
- `state.json`
- 自然语言摘要和结构化状态并存

### 7. Morning Digest / Morning Brief

应进入 maintenance + artifacts：

- 读取 memory/ledgers/meetings/projects/corpus
- 输出 digest artifact
- 这是读多写少的下游产品

### 8. Safe Operations Ledger

应直接进入 governance plane：

- 所有自治 memory 任务都应记账

### 9. Life Memory Logger

应进入 people/user scoped memory + ontology：

- 人物偏好
- 关系事项
- 跟进提醒

## 二类：应参考思路，但不应原样照搬

### 1. Semantic Memory Search

它的核心思想可参考，但 `myclaw` 已经有 builtin/QMD 检索底座。

因此不建议再引入另一套平行语义搜索方案作为主架构。

真正应该吸收的是：

- Markdown 是 source of truth
- 索引是派生缓存
- watch / incremental sync / dedup 是重要机制

### 2. Autonomous Project Management With Subagents

它适合作为 project-state 的上层工作流模式：

- subagent 通过 shared state / events 协作

但它不是 memory 核心底座，不应该先于 lifecycle 收口去实现。

### 3. Trello / Notion Organizer

它更像外部系统联动场景：

- 用 memory 记录上下文、决策、历史
- 用 Trello/Notion skill 执行外部同步

不应让 Trello/Notion 反客为主，成为主记忆源。

### 4. News Digest Aggregator

它是一个 artifact / delivery usecase，不是 memory 底座本身。

但它可复用：

- corpus ingest
- seen/unseen ledger
- digest generation

### 5. Night Work ROI Tracker

它不属于 memory 本体，但非常适合并入治理层：

- 统计自治工作命中率
- 反向优化 promotion / automation 策略

## skill 融合映射

## 来自 `myskill` 的关键融合点

### 1. ontology

这是 `myclaw` 未来 structured memory 的核心参考来源。

应吸收的点：

- typed entities / relations
- schema + constraint
- append-only `graph.jsonl`
- 可验证的 graph mutation
- graph query 作为共享状态层

不应直接照搬的点：

- 让 ontology 代替 narrative memory

正确方式是：

- ontology 作为结构化补充层
- narrative memory 仍然保留主地位

### 2. self-improving-agent

这是 promotion layer 的直接蓝本。

应吸收的点：

- `.learnings/LEARNINGS.md`
- `.learnings/ERRORS.md`
- `.learnings/FEATURE_REQUESTS.md`
- 从 learnings 晋升到 `MEMORY.md` / `AGENTS.md` / `TOOLS.md` / `SOUL.md`

这条链路非常适合和 `knowledge-steward` 合并。

## 来自 `hermes-agent` 的关键融合点

应吸收的是生命周期，而不是其单外部 provider 模式。

值得保留的 Hermes 思路：

- `initialize`
- `system_prompt_block`
- `prefetch`
- `queue_prefetch`
- `sync_turn`
- `on_session_end`
- `on_pre_compress`
- `on_memory_write`
- `on_delegation`

`myclaw` 可以把这些事件变成 lifecycle orchestrator 的标准 hook。

## 来自 `myclaw` 现有 skills 的关键融合点

### 1. `session-logs`

应成为 steward / ingest / audit 的输入面：

- 历史会话回灌
- 旧 session 提取 durable facts
- 分析反复出现的问题与工作流

### 2. `document-processing-pipeline`

应成为 knowledge-base / corpus ingest 的标准入口：

- 本地文档抽取
- OCR
- clean blocks
- 结构化导入

### 3. `smart-calendar`

应作为 event / people dossier / reminder 的上层入口：

- schedule 是 structured memory 的一个具体面
- 但存储与 recall 仍应纳入统一 memory lifecycle

### 4. `obsidian`

应作为 narrative memory 的外部兼容出口：

- `myclaw` 的 Markdown memory 天然适合 Obsidian
- second-brain 和人工维护可以直接复用

### 5. `notion` / `trello`

应作为 experience/integration 层，而不是底座：

- 读取外部工作台状态
- 把 meeting / project-state / action items 同步过去
- 但主记忆与审计仍保留在本地 memory layout

## 未来完整能力面

目标态下，`myclaw` 的 memory 体系应至少支持这些能力：

- 私有长期记忆
- 每日记忆
- 用户/渠道/会话 scoped 记忆
- learnings / errors / feature requests
- ontology graph
- project state
- meeting notes + action items
- knowledge-base / document corpus
- digest / brief / reminders
- archive / rebuild / freshness
- safe ops / ROI / promotion ledgers
- second-brain artifacts / UI

## 分阶段路线

## Phase 0：统一设计与落地边界

### 目标

先统一术语、路径、边界和生命周期。

### 交付

- 落本文档
- 明确 storage layout
- 明确 lifecycle 接口
- 明确 v1 -> unified capability 的迁移策略

## Phase 1：收口现有写入链路

### 目标

先把已有自动记忆能力拉进同一 orchestrator。

### 交付

- 引入 `MemoryLifecycleOrchestrator`
- 扩展 `memory-state.ts` 到 unified capability registry
- 把以下逻辑注册成 capture providers：
  - pre-compaction flush
  - weixin DM scoped capture
  - session boundary archive
- 统一 candidate / route / persist / ledger

### 验收

- 不改变现有行为结果
- 每条自动记忆都有 provenance
- 每条自动记忆都能看到 scope 和来源

## Phase 2：补 scope、治理、兼容层

### 目标

保证系统可安全扩展。

### 交付

- `memory/scopes/*` 正式化
- scope filter 与 cross-scope block
- `secret_ref_only` 支持
- safe ops ledger
- 兼容旧 `registerMemoryPromptSection` 等接口

### 验收

- 不同用户/渠道记忆不会串
- 自动任务不会越权写入共享长期记忆

## Phase 3：接入 steward 与 learnings

### 目标

把经验、修正、错误、可复用工作流纳入统一 memory。

### 交付

- `.learnings/*` 正式接入
- `memory/inbox/*` 候选层
- promotion ledger
- `steward ingest / curate / maintain` 的基础实现

### 验收

- 修正与错误不再只留在聊天历史里
- 能把广义 learnings 晋升到长期规范文件

## Phase 4：接入 structured memory

### 目标

让系统能回答“谁/项目/关系/事件/依赖/为什么”。

### 交付

- `memory/ontology/*`
- `memory/projects/*`
- `memory/meetings/*`
- `memory/corpus/*`
- recall broker 接入 corpus supplements

### 验收

- 能根据项目问状态
- 能根据会议问决策和 action items
- 能根据人物问偏好与上下文

## Phase 5：补后台维护和产品化输出

### 目标

让 memory 进入可持续运行状态。

### 交付

- weekly/monthly/yearly archive
- knowledge graph rebuild
- freshness heartbeat
- morning digest / brief
- night work ROI ledger
- public artifacts registry

### 验收

- 历史记忆规模可控
- 重要知识不因归档而丢失可检索性
- 后台自动化有账本可审计

## Phase 6：上层体验与外部同步

### 目标

让 memory 成为用户能直接消费的产品面。

### 交付

- second-brain dashboard
- meeting dashboard
- project memory dashboard
- Notion / Trello / Calendar 同步桥
- delivery channels：Telegram / Weixin / Web UI

### 验收

- 用户能稳定查询和浏览 memory
- 外部系统只是投影层，不是唯一源

## 实施优先级判断

如果只能先做 3 件事，顺序应该是：

1. 收口 lifecycle orchestrator + capability registry
2. 接入 `.learnings` + steward/promote
3. 接入 ontology / projects / meetings 结构化层

不建议先做：

- second-brain UI
- 新搜索引擎
- 大量外部同步

因为这些都会依赖统一底座。

## 验收标准

一套统一 memory 架构是否成立，可以用下面标准判断：

### 架构层面

- 新 memory 场景必须能作为 provider / supplement / maintenance job 接入
- 不再新增散落式写入逻辑
- 所有 durable write 都能追踪来源和 scope

### 用户层面

- 用户让系统“记住一件事”后，下次能在正确 scope 召回
- 系统能区分私域偏好和共享长期规则
- 系统能回答项目、会议、人物、知识库等跨面问题

### 运维层面

- 旧 memory 可以归档但仍可检索
- 检索可重建
- promotion 和自动后台任务有 ledger
- 跨 scope 泄漏可被阻断和审计

## 一句话结论

`myclaw` 下一阶段不是“再做几个 memory feature”，而是把现有自动记忆、检索、hooks、skills、structured memory、learnings、digest、governance 收敛为一套统一的 memory lifecycle architecture。

只有这一步收口完成，后面的 ontology、project-state、meeting memory、second-brain、Notion/Trello 同步和自治维护，才不会继续长成新的旁路系统。
