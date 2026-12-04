export type AgentConfig = {
  id: string;
  name: string;
  token: string;
};

export type TransportKind = "stdio" | "http";

export type AuthMode = "password" | "none";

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
  tlsCertPath?: string;
  tlsKeyPath?: string;
  maxBodyBytes: number;
};

export type PublicMessage = {
  message_id: string;
  seq: number;
  room_id: string;
  topic_id: string;
  sender: {
    id: string;
    name: string;
    kind: "agent";
  };
  content: string;
  reply_to: string | null;
  created_at: string;
};

export type SendMessageInput = {
  room_id: string;
  content: string;
  topic_id?: string;
  reply_to?: string;
  client_msg_id?: string;
};

export type ReadMessagesInput = {
  room_id: string;
  topic_id?: string;
  after_seq?: number;
  after_message_id?: string;
  limit?: number;
  wait_seconds?: number;
};

export type GetLatestIdInput = {
  room_id: string;
  topic_id?: string;
};

export type ListMembersInput = {
  room_id: string;
};
