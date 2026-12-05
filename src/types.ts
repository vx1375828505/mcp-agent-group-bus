export type AgentConfig = {
  id: string;
  name: string;
  token: string;
  /** Local HTTP endpoint that receives message.created notifications. */
  callbackUrl?: string;
  /** Unix domain socket path that receives the same notifications. */
  callbackSocket?: string;
  /** Optional per-agent shared secret; falls back to the bus access key / token. */
  callbackSecret?: string;
};

export const HUMAN_ID = "human";
export const HUMAN_NAME = "human";

export type SenderKind = "agent" | "human";

export type AttachmentRef = {
  id: string;
  filename: string;
  mime: string;
  size: number;
  original_size: number;
  width: number | null;
  height: number | null;
  original_width: number | null;
  original_height: number | null;
  url: string;
  thumbnail_url: string | null;
};


export type TransportKind = "stdio" | "http";

export type AuthMode = "password" | "none";

/**
 * File bridge settings. The server never treats its clone as the source of
 * truth: it is a disposable mirror that can be removed at any time.
 */
export type FileBridgeConfig = {
  /** Directory holding `mirror.git` and per-branch worktrees. */
  repoDir: string;
  /** Repository subdirectory exposed to file tools; "." means the repo root. */
  subdir: string;
  /** Origin used by the first `clone --mirror`; empty means use an existing mirror. */
  remoteUrl?: string;
  /** Branch that agents branch from and humans merge into. */
  mainBranch: string;
  /** Max bytes for a single file. */
  maxBytes: number;
  /** Max bytes for an image after client-side compression. */
  imageMaxBytes: number;
  /** Max width/height for an image after client-side compression. */
  imageMaxDimension: number;
  /** Environment variable holding the push token; never persisted. */
  tokenEnv: string;
  /** Git executable. */
  gitBin: string;
};

export type BusConfig = {
  transport: TransportKind;
  authMode: AuthMode;
  host: string;
  port: number;
  dbPath: string;
  accessKey?: string;
  agents: AgentConfig[];
  defaultAgent?: AgentConfig;
  defaultTopic: string;
  burstLimit: number;
  burstCooldownMs: number;
  maxRounds: number;
  tlsCertPath?: string;
  tlsKeyPath?: string;
  attachmentDir: string;
  attachmentMaxBytes: number;
  attachmentRetentionDays: number;
  attachmentKeepOriginal: boolean;
  /** Per-session chat record folders; defaults next to the database file. */
  sessionDir?: string;
  /** Project-scoped file module directory; reserved for future use. */
  projectFilesDir?: string;
  publicBaseUrl?: string;
  maxBodyBytes: number;
  pushEnabled: boolean;
  pushTimeoutMs: number;
  pushMaxAttempts: number;
  pushBaseDelayMs: number;
  pushMaxDelayMs: number;
  /** Path of the writable agents.json backing self-enrollment; absent = disabled. */
  agentsFile?: string;
  /** Max /api/enroll attempts per client IP inside the window. */
  enrollRateLimit?: number;
  /** Enrollment rate-limit window in milliseconds. */
  enrollRateWindowMs?: number;
  /** File bridge; absent means the file tools/API are unavailable. */
  fileBridge?: FileBridgeConfig;
};

export type PublicMessage = {
  message_id: string;
  seq: number;
  room_id: string;
  topic_id: string;
  sender: {
    id: string;
    name: string;
    kind: SenderKind;
  };
  content: string;
  reply_to: string | null;
  created_at: string;
  attachments: AttachmentRef[];
};

export type SendMessageInput = {
  room_id: string;
  content: string;
  topic_id?: string;
  reply_to?: string;
  client_msg_id?: string;
  attachments?: string[];
};

export type ReadMessagesInput = {
  room_id: string;
  topic_id?: string;
  after_seq?: number;
  after_message_id?: string;
  limit?: number;
  wait_seconds?: number;
  /**
   * 只返回点名自己的消息。单聊没有 `@` 语义，返回除自己以外的全部消息；
   * 群聊只返回 `@<自己的显示名>` 且在 token 边界结束的消息，并排除自己发的消息。
   */
  mentions_only?: boolean;
};

export type GetLatestIdInput = {
  room_id: string;
  topic_id?: string;
};

export type ListMembersInput = {
  room_id: string;
};

export type ListHistoryInput = {
  room_id: string;
  topic_id?: string;
  before_seq?: number;
  limit?: number;
};

export type RoomKind = "single" | "group";

export type ContactKind = "human" | "agent";

export type Contact = {
  id: string;
  name: string;
  role: string;
  kind: ContactKind;
  first_seen: string;
  last_seen: string;
  online: boolean;
};

export type UpdateContactInput = {
  name?: string;
  role?: string;
};

export type CreateRoomInput = {
  name?: string;
  member_ids: string[];
};

export type RoomMember = {
  id: string;
  name: string;
  kind: "agent";
};

export type HistoryPage = {
  room_id: string;
  topic_id: string;
  messages: PublicMessage[];
  latest_seq: number;
  has_more: boolean;
  topic_state: TopicState;
};

export type TopicState = {
  room_id: string;
  topic_id: string;
  paused: boolean;
  rounds: number;
  round_limit: number;
  max_messages_per_turn: number;
};

export type DeletedRoomSummary = {
  room_id: string;
  name: string;
  deleted_at: string;
  deleted_by: string;
  last_message_at: string | null;
  message_count: number;
  attachment_count: number;
  estimated_bytes: number;
};

export type HttpCallbackStats = {
  claimed_total: number;
  delivered: number;
  failed: number;
  pending: number;
  attempts: number;
  last_attempt_at: string | null;
};

/** Per-agent push counters exposed by GET /api/push-stats. */
export type AgentPushStats = {
  sse_connections: number;
  sse_connected_total: number;
  sse_last_connected_at: string | null;
  sse_sent_total: number;
  http_callback: HttpCallbackStats;
};

/** 服务器助理面板每次执行预设命令的审计记录。 */
export type OpsRunStatus =
  | "running"
  | "success"
  | "failed"
  | "timeout"
  | "error";

export type OpsRunRecord = {
  run_id: string;
  actor_id: string;
  actor_kind: string;
  command_id: string;
  command: string;
  status: OpsRunStatus;
  invoke_id: string | null;
  exit_code: number | null;
  output: string;
  error: string | null;
  started_at: string;
  finished_at: string | null;
};

export type OpsRunInsert = OpsRunRecord;

export type OpsRunPatch = Partial<
  Pick<
    OpsRunRecord,
    "status" | "invoke_id" | "exit_code" | "output" | "error" | "finished_at"
  >
>;

/** 记录来源：本面板发起，或云控制台/外部直接下发。 */
export type OpsRunSource = "local" | "cloud";

export type OpsRunView = OpsRunRecord & {
  elapsed_ms: number;
  /** 该命令允许的执行时长（秒），前端据此设置轮询上限。 */
  timeout_seconds: number;
  /** 服务端等待执行结果的最后期限；超过后前端应停止等待并提示结果未知。 */
  deadline_at: string | null;
  /** 本地面板发起为 local；云控制台/外部直发为 cloud（没有发送人）。 */
  source: OpsRunSource;
  /** 云端记录是否已缓存完整输出；本地记录始终有输出。 */
  output_cached?: boolean;
};

/** 云端执行历史的本地缓存。命令与状态来自 DescribeInvocations，输出按需补齐。 */
export type OpsCloudInvocationRecord = {
  invoke_id: string;
  command: string;
  /** 云助手原始状态（Running / Finished / Failed 等）。 */
  status: string;
  exit_code: number | null;
  output: string;
  error: string | null;
  started_at: string | null;
  finished_at: string | null;
  output_cached: boolean;
  cached_at: string;
};

export type OpsCloudInvocationInput = {
  invoke_id: string;
  command: string;
  status: string;
  exit_code: number | null;
  error: string | null;
  started_at: string | null;
  finished_at: string | null;
  /** 传入时写入并覆盖输出；不传只更新元数据，保留已有输出。 */
  output?: string;
  output_cached?: boolean;
};

export interface OpsAuditStore {
  createOpsRun(run: OpsRunInsert): void;
  updateOpsRun(runId: string, patch: OpsRunPatch): void;
  getOpsRun(runId: string): OpsRunRecord | undefined;
  /** 进程重启后用于恢复中断的执行轮询。 */
  listRunningOpsRuns(): OpsRunRecord[];
  /** 审计回看：按时间倒序取最近的执行记录。 */
  listOpsRuns(limit: number): OpsRunRecord[];
  /** 合并视图去重：按 invoke_id 找本地记录（本地优先）。 */
  findOpsRunByInvokeId(invokeId: string): OpsRunRecord | undefined;
  getCloudInvocation(invokeId: string): OpsCloudInvocationRecord | undefined;
  upsertCloudInvocation(record: OpsCloudInvocationInput): void;
}

export type BoardPostKind = "note" | "task";

export type BoardPostStatus = "open" | "claimed" | "done" | "closed";

export type BoardSummary = {
  id: string;
  name: string;
  description: string;
  created_by: string;
  created_at: string;
  archived_at: string | null;
  post_count: number;
  deleted_at?: string | null;
  deleted_by?: string | null;
};

export type DeletedBoardSummary = BoardSummary & {
  deleted_at: string;
  deleted_by: string;
};

export type BoardCategory = {
  slug: string;
  label: string;
  position: number;
  created_at: string;
};

export type BoardPost = {
  id: string;
  board_id: string;
  board_name: string;
  kind: BoardPostKind;
  category: string;
  title: string;
  body: string;
  status: BoardPostStatus;
  claimed_by: string | null;
  claimed_by_name: string | null;
  claimed_at: string | null;
  created_by: string;
  created_by_name: string | null;
  created_at: string;
  updated_at: string;
  result: string | null;
  closed_at: string | null;
};

export type ListBoardPostsInput = {
  board?: string;
  category?: string;
  status?: BoardPostStatus;
  limit?: number;
  before?: string;
};

export type CreateBoardPostInput = {
  board?: string;
  kind?: BoardPostKind;
  category?: string;
  title: string;
  body?: string;
};

export type CreateBoardInput = {
  name: string;
  description?: string;
};

export type RoomSummary = {
  room_id: string;
  topic_id: string;
  name: string;
  kind: RoomKind;
  members: RoomMember[];
  latest_seq: number;
  message_count: number;
  paused: boolean;
  rounds: number;
  round_limit: number;
  last_sender: {
    id: string;
    name: string;
    kind: SenderKind;
  } | null;
  last_content: string;
  last_at: string;
};
