// lib/tools/schema.mjs — 工具输出 schema 的共享片段 + import_chat 输出 schema
//
// 片段在多个工具 / 多个分支间按引用共享，一律深冻结：defineTool 编译时只读不改，冻结
// 保证任何一处就地改动都当场抛错，而不是悄悄串到别的工具上。
//
// import_chat 的输出 schema（IMPORT_OUTPUT_SCHEMA）= oneOf 两态（single / batch，兼顾
// preview 干跑）：在 DSH PTC 模式下宿主会把 output.schema 投影进 tools:sdk 的 TypeScript
// 类型定义，因此顶层与批量条目只声明核心辨别字段与状态枚举，其余诊断/降级计数/预览明细
// 走 additionalProperties: true 透出——既保留结构校验（mode/total/results/status 枚举/
// reimported 形状），又避免把几十个诊断字段在四态分支里重复展开撑爆上下文。

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const v of Object.values(value)) deepFreeze(v)
  }
  return value
}

const required = (schema) => ({ ...schema, required: true })
const str = { type: 'string' }
const int = { type: 'integer' }
const bool = { type: 'boolean' }

/** `T | null`：发现 / 识别结果里「来源没有这个字段」用 null 显式表示。 */
export const nullable = (type) => deepFreeze({ oneOf: [{ type }, { type: 'null' }] })

/** 重导另铸副本的缘由（docs/architecture.md D13；legacy-shape 见 D26 存量形状修复）。 */
export const REIMPORT_REASONS = deepFreeze(['continued-in-dsh', 'baseline-missing', 'forced', 'session-id-changed', 'legacy-shape'])

/** 重导另铸副本：previous 是原会话、current 是新副本、reason 点名缘由；两个会话都保留。 */
export const REIMPORTED_SCHEMA = deepFreeze({
  type: 'object',
  additionalProperties: false,
  properties: {
    previous: required(str),
    current: required(str),
    reason: { type: 'string', required: true, enum: REIMPORT_REASONS },
  },
})

/** 会话结构校验的单条问题（verify_session 与导入后校验共用）：seq 为 null 表示不定位到事件。 */
export const PROBLEM_ITEM_SCHEMA = deepFreeze({
  type: 'object',
  additionalProperties: false,
  properties: {
    kind: required(str),
    seq: { ...nullable('integer'), required: true },
    message: required(str),
  },
})

/** 导入结果的工作区归组字段：workspace = 目标工作区路径、workspaceMode = 归组方式、
 * workspaceCreated = 本次新建了工作区；ungrouped / ungroupedReason = 未归组会话数 + 首个原因。 */
export const WORKSPACE_PROPS = deepFreeze({
  workspace: str,
  workspaceMode: str,
  workspaceCreated: bool,
  ungrouped: int,
  ungroupedReason: str,
})

// ── 决策报告片段（restore_bundle 等工具共用）─────────────────────────────────

// 上下文预算裁剪报告（见 lib/budget.mjs）
const TRIMMED_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    budget: required(int),
    source: { type: 'string', enum: ['param', 'env', 'dynamic', 'default'], required: true },
    originalTokens: required(int),
    estimatedTokens: required(int),
    croppedBlocks: required(int),
    droppedTurns: required(int),
    droppedMessages: required(int),
    droppedToolCalls: required(int),
    droppedToolResults: required(int),
    droppedOversized: required(int),
    summaryInserted: required(bool),
  },
}

// 宿主残留幽灵会话（retract 后工件已删）时重导自动另铸后缀新 id：previous = 幽灵原 id、
// current = 新落盘 id
const STALE_GHOST_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: { previous: required(str), current: required(str) },
}

// registry 记录指向的会话已不在宿主里（日志被删 / DSH_HOME 迁移）：按无记录重建，
// previous = 记录里的旧会话 id、reason = 'session-log-missing'
const STALE_REGISTRY_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: { previous: required(str), reason: required(str) },
}

// 落盘事件的结构校验报告（runDecision：seq 连续性 / 轮次配对等宿主会拒的形状问题，
// 失败要大声）。单文件结果、批量条目与多会话源的批量顶层都可能出现（多会话结果由
// commitMulti 把 runDecision 的公开字段摊平到顶层，见 lib/import-core.mjs）。
const VALIDATION_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ok: required(bool),
    problems: { type: 'array', required: true, items: PROBLEM_ITEM_SCHEMA },
  },
}

/**
 * 导入状态机的决策层报告字段（>0 / 非空才占键）：「源未变」短路径（lib/import-state.mjs，
 * argsChanged / budgetChanged）、逐条决策（lib/imports.mjs 的 decideItem：续写 / 跳过原因 /
 * 重导副本 / 压缩与裁剪透传）与落盘（lib/import-core.mjs 的 runDecision：图片、归组、结构校验）。
 * 凡经这套状态机落盘的工具都可能带出它们——import_chat 之外，restore_bundle 也共用这一份。
 */
export const DECISION_REPORT_PROPS = deepFreeze({
  // Reasonix WAL 合并 / 原生压缩检查点导入报告
  walMerged: bool,
  walRecords: int,
  compacted: bool,
  compactions: int,
  compactionSummaryMissing: bool,
  // omp 的 reset_boundary（/clear）次数：源侧模型视角从最后一次清空点之后开始，而 DSH 的压缩
  // 检查点必须有摘要正文 → 与 Kimi「只有边界没有摘要」同口径切掉清空点之前的内容并上报
  resetBoundaries: int,
  // 无轮可挂的注入消息数（bash / python 执行活动；此前 pi 用 droppedBash 且未声明，
  // 被宿主的输出校验丢掉）
  droppedInjected: int,
  // 增量续写与跳过原因（docs/architecture.md D13）：storedShrunk = DSH 侧日志比上次落盘的
  // 基线短（被外部截短）→ 不写、跳过
  appendedTurns: int,
  appendedEvents: int,
  appendedSkipped: str,
  // 源里补回了更早的轮（只缓存最近一段的来源），append-only 日志插不进去的轮数
  olderTurnsSkipped: int,
  sourceShrunk: bool,
  storedShrunk: bool,
  changedInPlace: bool,
  argsChanged: bool,
  budgetChanged: bool,
  backfilled: bool,
  droppedBoundaryResults: int,
  // 存量旧形状自动修复（D26）：值 'legacy-shape'。replace = 纯镜像同 id 重建（status
  // 'replaced'）；copy = 保守另铸副本（status 'imported' + reimported.reason 'legacy-shape'）
  repaired: str,
  // 图片：images = 落成宿主附件的张数、imagesDegraded = 降级为 [image] 占位的张数（转换层
  // 拿不到字节的由 attachConversionDetails 合并进同一个计数）
  images: int,
  imagesDegraded: int,
  ...WORKSPACE_PROPS,
  // 显式预算（参数 / env）超过模型窗口可用上限被钳制时，回报钳制前的原值（lib/budget.mjs）
  budgetClampedFrom: int,
  trimmed: TRIMMED_SCHEMA,
  reimported: REIMPORTED_SCHEMA,
  staleGhost: STALE_GHOST_SCHEMA,
  staleRegistry: STALE_REGISTRY_SCHEMA,
  validation: VALIDATION_SCHEMA,
})

/** 已落盘 / 已判定的导入状态（单文件）：replaced = 同 id 删工件后全量重导（面板「刷新已导入」）；
 * 批量条目另有 'failed'（该条抛错）。 */
const IMPORT_STATUSES = ['imported', 'replaced', 'already-imported', 'appended', 'skipped', 'ignored']

export const IMPORT_OUTPUT_SCHEMA = deepFreeze({
  oneOf: [
    // 单文件模式（含 preview: true 干跑预览）；其余诊断/降级计数/预览明细经 additionalProperties: true 透出
    {
      type: 'object',
      additionalProperties: true,
      properties: {
        mode: { type: 'string', enum: ['single'], required: true },
        preview: { type: 'boolean', const: true },
        sessionId: str,
        status: { type: 'string', enum: IMPORT_STATUSES },
        alreadyImported: bool,
        turns: int,
        messages: int,
        toolCalls: int,
        skipped: int,
        skipReason: str,
        reason: str,
        ...WORKSPACE_PROPS,
        reimported: REIMPORTED_SCHEMA,
      },
    },
    // 目录 / 一库多会话批量模式（含 preview: true 干跑预览）
    {
      type: 'object',
      additionalProperties: true,
      properties: {
        mode: { type: 'string', enum: ['batch'], required: true },
        preview: { type: 'boolean', const: true },
        total: required(int),
        imported: int,
        alreadyImported: int,
        appended: int,
        reimported: int,
        skipped: int,
        ignored: int,
        failed: int,
        ...WORKSPACE_PROPS,
        results: {
          type: 'array',
          required: true,
          items: {
            type: 'object',
            additionalProperties: true,
            properties: {
              path: required(str),
              status: { type: 'string', enum: [...IMPORT_STATUSES, 'failed'] },
              sessionId: str,
              turns: int,
              messages: int,
              toolCalls: int,
              skipped: int,
              skipReason: str,
              alreadyImported: bool,
              reason: str,
              error: str,
            },
          },
        },
      },
    },
  ],
})
