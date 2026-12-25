import { DurableObject } from "cloudflare:workers";
import {
  getServerHostKey,
  upsertServerHostKey,
} from "../db/server-host-keys";
import {
  getCredentialValue,
  getServer,
  type ServerRecordWithNetwork,
} from "../db/servers";
import { writeAuditLog } from "../lib/audit";
import { safeLogError } from "../lib/redact";
import {
  buildLightStatusCommand,
  buildProcessMetricsCommand,
  clampStatusPollIntervalMs,
  computeContainerNetRates,
  computeCpuUsage,
  computeInterfaceNetRates,
  computeNetRates,
  DEFAULT_PROCESS_LIMIT,
  DEFAULT_STATUS_POLL_INTERVAL_MS,
  MAX_STATUS_POLL_INTERVAL_MS,
  parseProcessLimitParam,
  parseStatusOutput,
} from "../lib/server-status";
import { buildSSHConnectionConfig } from "../lib/ssh-connection-config";
import { SSHSession } from "../ssh/session";
import {
  dialServerTransport,
  isNetworkMode,
  type NetworkMode,
} from "../ssh/transports";
import type { HostKeyInfo, SSHConnectionConfig } from "../ssh/types";

interface SessionRow {
  id: string;
  user_id: string;
  server_id: string;
  status: string;
}

interface StatusSubscription {
  pollIntervalMs: number;
  processLimit: number;
}

interface StatusPushPayload {
  serverId: string;
  collectedAt: string;
  metrics: ReturnType<typeof parseStatusOutput>["metrics"];
}

interface PendingHostKeyDecision {
  resolve: (decision: "allow" | "reject") => void;
  timer: ReturnType<typeof setTimeout>;
}

const HOST_KEY_CHALLENGE_TIMEOUT_MS = 60_000;
const DEFAULT_IDLE_TIMEOUT_MS = 30 * 60 * 1000;

function parseIdleTimeoutMs(raw?: string): number {
  const trimmed = raw?.trim();
  if (!trimmed) return DEFAULT_IDLE_TIMEOUT_MS;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return DEFAULT_IDLE_TIMEOUT_MS;
  if (parsed <= 0) return 0;
  // Treat values <= 86400 as seconds (e.g. 1800 = 30 min), larger values as milliseconds
  return parsed > 86_400 ? Math.floor(parsed) : Math.floor(parsed * 1000);
}

export class SshSession extends DurableObject<Env> {
  private sshSession: SSHSession | null = null;
  private statusSession: SSHSession | null = null;
  private execSession: SSHSession | null = null;
  private terminalWs: WebSocket | null = null;
  private sftpSockets = new Set<WebSocket>();
  private bootstrapping: Promise<void> | null = null;
  private statusBootstrapping: Promise<void> | null = null;
  private execBootstrapping: Promise<void> | null = null;
  private execChain: Promise<unknown> = Promise.resolve();
  private connectionConfig: SSHConnectionConfig | null = null;
  private serverRecord: ServerRecordWithNetwork | null = null;
  private activeSession: SessionRow | null = null;
  private lastActivityAt: number = 0;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private statusSubscriptions = new Map<string, StatusSubscription>();
  private pendingHostKeyDecision: PendingHostKeyDecision | null = null;
  private lastStatusHostKeyError: string | null = null;
  private lastNetSample: { rxBytes: number; txBytes: number; at: number } | null =
    null;
  private lastCpuSample: { total: number; idle: number; at: number } | null =
    null;
  private lastNetInterfaceSamples: Record<
    string,
    { rxBytes: number; txBytes: number; at: number }
  > | null = null;
  private lastContainerNetSamples: Record<
    string,
    { rxBytes: number; txBytes: number; at: number }
  > | null = null;
  private statusCollectChain: Promise<void> = Promise.resolve();
  private statusPushInFlight: Promise<void> | null = null;

  async fetch(request: Request): Promise<Response> {
    const parsed = parseRequestUrl(request.url);
    if (!parsed) {
      return new Response("Invalid session URL", { status: 400 });
    }

    const session = await this.env.DB.prepare(
      "SELECT id, user_id, server_id, status FROM sessions WHERE id = ?",
    )
      .bind(parsed.sessionId)
      .first<SessionRow>();

    if (!session) {
      return new Response("Session not found", { status: 404 });
    }

    if (parsed.channel === "status") {
      return this.handleStatus(session, request);
    }

    if (parsed.channel === "exec") {
      return this.handleExec(session, request);
    }

    const upgradeHeader = request.headers.get("Upgrade");
    if (upgradeHeader?.toLowerCase() !== "websocket") {
      return new Response("Expected WebSocket", { status: 426 });
    }

    const pair = new WebSocketPair();
    const [client, serverWs] = Object.values(pair);
    this.ctx.acceptWebSocket(serverWs);

    if (parsed.channel === "sftp") {
      queueMicrotask(() => {
        void this.attachSftp(serverWs);
      });
      return new Response(null, { status: 101, webSocket: client });
    }

    const serverRecord = await getServer(
      this.env.DB,
      session.user_id,
      session.server_id,
    );
    if (!serverRecord) {
      return new Response("Server not found", { status: 404 });
    }

    const credential = await getCredentialValue(
      this.env.DB,
      session.user_id,
      serverRecord.credential_ref,
      this.env,
    );
    if (credential === null || (!serverRecord.tailscale_ssh && !credential)) {
      return new Response("Credential not found", { status: 404 });
    }

    const config = buildSSHConnectionConfig(serverRecord, credential);

    this.serverRecord = serverRecord;
    this.activeSession = session;
    queueMicrotask(() => {
      void this.startTerminal(serverWs, config, session);
    });

    return new Response(null, { status: 101, webSocket: client });
  }

  async alarm(): Promise<void> {
    if (this.terminalWs && this.isIdleExpired()) {
      await this.checkIdleTimeout();
      return;
    }

    if (this.statusSubscriptions.size === 0) {
      await this.ctx.storage.deleteAlarm();
      return;
    }

    // Schedule the next tick from alarm start, not after collection finishes.
    // Otherwise slow SSH/docker stats drift the effective interval (e.g. 5s → ~8.5s).
    await this.ctx.storage.setAlarm(
      Date.now() + this.getEffectivePollIntervalMs(),
    );
    await this.collectAndPushStatus();
  }

  async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer) {
    if (this.sftpSockets.has(ws)) {
      await this.sshSession?.handleSFTPWebSocketMessage(ws, message);
      return;
    }

    if (ws === this.terminalWs) {
      if (
        typeof message === "string" &&
        this.handleTerminalStatusControl(message)
      ) {
        return;
      }
      await this.sshSession?.handleWebSocketMessage(message);
    }
  }

  async webSocketClose(
    ws: WebSocket,
    _code: number,
    _reason: string,
    _wasClean: boolean,
  ) {
    if (this.sftpSockets.has(ws)) {
      this.sftpSockets.delete(ws);
      this.sshSession?.detachSFTPWebSocket(ws, true);
      return;
    }

    if (ws === this.terminalWs || !this.terminalWs) {
      await this.cleanupTerminalSession();
    }
  }

  async webSocketError(ws: WebSocket, _error: unknown) {
    if (this.sftpSockets.has(ws)) {
      this.sftpSockets.delete(ws);
      this.sshSession?.detachSFTPWebSocket(ws, true);
      return;
    }

    if (ws === this.terminalWs || !this.terminalWs) {
      await this.cleanupTerminalSession();
    }
  }

  async destroy(): Promise<void> {
    const ws = this.terminalWs;
    await this.cleanupTerminalSession();
    if (ws) {
      try {
        ws.close(1000, "Session destroyed");
      } catch {
        // ignore
      }
    }
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private getIdleTimeoutMs(): number {
    return parseIdleTimeoutMs(this.env.IDLE_TIMEOUT);
  }

  private isIdleExpired(): boolean {
    const timeoutMs = this.getIdleTimeoutMs();
    if (timeoutMs <= 0 || this.lastActivityAt <= 0) return false;
    return Date.now() - this.lastActivityAt >= timeoutMs;
  }

  private recordActivity(): void {
    this.lastActivityAt = Date.now();
    this.armIdleTimer();
  }

  private armIdleTimer(): void {
    const timeoutMs = this.getIdleTimeoutMs();
    if (timeoutMs <= 0 || this.idleTimer || !this.terminalWs) return;

    const elapsed =
      this.lastActivityAt > 0 ? Date.now() - this.lastActivityAt : 0;
    const remaining = Math.max(1_000, timeoutMs - elapsed);
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      void this.checkIdleTimeout();
    }, remaining);
  }

  private async checkIdleTimeout(): Promise<void> {
    if (!this.terminalWs) return;
    const timeoutMs = this.getIdleTimeoutMs();
    if (timeoutMs <= 0) return;

    const elapsed = Date.now() - this.lastActivityAt;
    if (elapsed < timeoutMs) {
      this.armIdleTimer();
      return;
    }

    const ws = this.terminalWs;
    const session = this.activeSession;
    const minutes = Math.max(1, Math.round(timeoutMs / 60_000));
    try {
      ws.send(
        JSON.stringify({
          type: "error",
          message: `会话空闲超过 ${minutes} 分钟，已自动断开连接`,
        }),
      );
    } catch {
      // ignore
    }

    if (session) {
      await writeAuditLog(this.env.DB, {
        userId: session.user_id,
        action: "session.idle_timeout",
        targetType: "server",
        targetId: session.server_id,
        riskLevel: "low",
        result: "success",
        metadata: {
          sessionId: session.id,
          idleTimeoutMs: timeoutMs,
        },
      });
    }

    await this.cleanupTerminalSession();
    try {
      ws.close(1000, "Idle timeout");
    } catch {
      // ignore
    }
  }

  private async cleanupTerminalSession(): Promise<void> {
    const closedSession = this.activeSession;
    this.clearIdleTimer();
    this.lastActivityAt = 0;
    this.resolvePendingHostKey("reject");
    this.terminalWs = null;
    this.activeSession = null;
    this.statusSubscriptions.clear();
    void this.ctx.storage.deleteAlarm();
    if (this.sshSession) {
      this.sshSession.onActivity = undefined;
      this.sshSession.close();
      this.sshSession = null;
    }
    this.bootstrapping = null;
    this.connectionConfig = null;
    this.serverRecord = null;
    this.closeStatusSession(true);
    this.closeExecSession();
    for (const sftpWs of this.sftpSockets) {
      try {
        sftpWs.close(1000, "Terminal session closed");
      } catch {
        // ignore
      }
    }
    this.sftpSockets.clear();

    if (closedSession) {
      try {
        await this.env.DB.prepare(
          "UPDATE sessions SET status = 'closed', ended_at = datetime('now') WHERE id = ? AND user_id = ?",
        )
          .bind(closedSession.id, closedSession.user_id)
          .run();
      } catch (error) {
        safeLogError("failed to mark session closed", error, {
          sessionId: closedSession.id,
        });
      }
    }
  }

  private resolvePendingHostKey(decision: "allow" | "reject"): void {
    const pending = this.pendingHostKeyDecision;
    if (!pending) return;
    clearTimeout(pending.timer);
    this.pendingHostKeyDecision = null;
    pending.resolve(decision);
  }

  private async verifyHostKeyForTerminal(
    session: SessionRow,
    ws: WebSocket,
    info: HostKeyInfo,
  ): Promise<"allow" | "reject"> {
    const existing = await getServerHostKey(
      this.env.DB,
      session.user_id,
      session.server_id,
      info.keyType,
    );

    if (existing) {
      if (
        existing.fingerprint_sha256 === info.fingerprint &&
        existing.public_key_b64 === info.publicKeyB64
      ) {
        return "allow";
      }

      try {
        ws.send(
          JSON.stringify({
            type: "host_key_mismatch",
            host: info.host,
            port: info.port,
            keyType: info.keyType,
            expectedFingerprint: existing.fingerprint_sha256,
            receivedFingerprint: info.fingerprint,
          }),
        );
      } catch {
        // ignore
      }

      await writeAuditLog(this.env.DB, {
        userId: session.user_id,
        action: "ssh.host_key.mismatch",
        targetType: "server",
        targetId: session.server_id,
        riskLevel: "critical",
        result: "denied",
        metadata: {
          channel: "terminal",
          host: info.host,
          port: info.port,
          keyType: info.keyType,
          expectedFingerprint: existing.fingerprint_sha256,
          receivedFingerprint: info.fingerprint,
        },
      });

      return "reject";
    }

    this.resolvePendingHostKey("reject");

    try {
      ws.send(
        JSON.stringify({
          type: "host_key_challenge",
          host: info.host,
          port: info.port,
          keyType: info.keyType,
          fingerprint: info.fingerprint,
        }),
      );
    } catch {
      return "reject";
    }

    const decision = await new Promise<"allow" | "reject">((resolve) => {
      const timer = setTimeout(() => {
        this.pendingHostKeyDecision = null;
        try {
          ws.send(
            JSON.stringify({
              type: "error",
              message: "主机密钥确认超时，已取消连接",
            }),
          );
        } catch {
          // ignore
        }
        resolve("reject");
      }, HOST_KEY_CHALLENGE_TIMEOUT_MS);

      this.pendingHostKeyDecision = { resolve, timer };
    });

    if (decision === "allow") {
      await upsertServerHostKey(this.env.DB, {
        userId: session.user_id,
        serverId: session.server_id,
        host: info.host,
        port: info.port,
        keyType: info.keyType,
        fingerprintSha256: info.fingerprint,
        publicKeyB64: info.publicKeyB64,
        trustSource: "tofu",
      });

      await writeAuditLog(this.env.DB, {
        userId: session.user_id,
        action: "ssh.host_key.trust",
        targetType: "server",
        targetId: session.server_id,
        riskLevel: "medium",
        result: "success",
        metadata: {
          host: info.host,
          port: info.port,
          keyType: info.keyType,
          fingerprint: info.fingerprint,
          trustSource: "tofu",
        },
      });

      return "allow";
    }

    await writeAuditLog(this.env.DB, {
      userId: session.user_id,
      action: "ssh.host_key.reject",
      targetType: "server",
      targetId: session.server_id,
      riskLevel: "low",
      result: "denied",
      metadata: {
        host: info.host,
        port: info.port,
        keyType: info.keyType,
        fingerprint: info.fingerprint,
      },
    });

    return "reject";
  }

  private async verifyHostKeyForStatus(
    session: SessionRow,
    info: HostKeyInfo,
  ): Promise<"allow" | "reject"> {
    const existing = await getServerHostKey(
      this.env.DB,
      session.user_id,
      session.server_id,
      info.keyType,
    );

    if (!existing) {
      this.lastStatusHostKeyError =
        "主机指纹尚未确认，请先在终端中确认信任该服务器指纹";
      return "reject";
    }

    if (
      existing.fingerprint_sha256 !== info.fingerprint ||
      existing.public_key_b64 !== info.publicKeyB64
    ) {
      this.lastStatusHostKeyError =
        "主机密钥指纹不匹配，状态采集已阻断";
      await writeAuditLog(this.env.DB, {
        userId: session.user_id,
        action: "ssh.host_key.mismatch",
        targetType: "server",
        targetId: session.server_id,
        riskLevel: "critical",
        result: "denied",
        metadata: {
          channel: "status",
          host: info.host,
          port: info.port,
          keyType: info.keyType,
          expectedFingerprint: existing.fingerprint_sha256,
          receivedFingerprint: info.fingerprint,
        },
      });
      return "reject";
    }

    this.lastStatusHostKeyError = null;
    return "allow";
  }

  private handleTerminalStatusControl(message: string): boolean {
    let parsed: {
      type?: string;
      id?: string;
      pollIntervalMs?: number;
      processLimit?: number;
      accept?: boolean;
    };
    try {
      parsed = JSON.parse(message) as {
        type?: string;
        id?: string;
        pollIntervalMs?: number;
        processLimit?: number;
        accept?: boolean;
      };
    } catch {
      return false;
    }

    if (!parsed?.type) return false;

    if (parsed.type === "host_key_response") {
      this.resolvePendingHostKey(parsed.accept === true ? "allow" : "reject");
      return true;
    }

    if (parsed.type === "status_subscribe") {
      if (typeof parsed.id !== "string" || !parsed.id) return true;
      const pollIntervalMs =
        typeof parsed.pollIntervalMs === "number"
          ? clampStatusPollIntervalMs(parsed.pollIntervalMs)
          : DEFAULT_STATUS_POLL_INTERVAL_MS;
      const processLimit = parseProcessLimitParam(
        parsed.processLimit === undefined
          ? null
          : String(parsed.processLimit),
      );
      this.statusSubscriptions.set(parsed.id, {
        pollIntervalMs,
        processLimit,
      });
      void this.onStatusSubscriptionsChanged(true);
      return true;
    }

    if (parsed.type === "status_unsubscribe") {
      if (typeof parsed.id === "string" && parsed.id) {
        this.statusSubscriptions.delete(parsed.id);
      }
      void this.onStatusSubscriptionsChanged(false);
      return true;
    }

    if (parsed.type === "status_refresh") {
      void this.collectAndPushStatus();
      return true;
    }

    return false;
  }

  private getEffectivePollIntervalMs(): number {
    if (this.statusSubscriptions.size === 0) {
      return DEFAULT_STATUS_POLL_INTERVAL_MS;
    }

    let minInterval = MAX_STATUS_POLL_INTERVAL_MS;
    for (const subscription of this.statusSubscriptions.values()) {
      minInterval = Math.min(minInterval, subscription.pollIntervalMs);
    }
    return minInterval;
  }

  private getEffectiveProcessLimit(): number {
    let maxLimit = DEFAULT_PROCESS_LIMIT;
    for (const subscription of this.statusSubscriptions.values()) {
      maxLimit = Math.max(maxLimit, subscription.processLimit);
    }
    return maxLimit;
  }

  private scheduleStatusAlarm(): void {
    if (this.statusSubscriptions.size === 0) {
      void this.ctx.storage.deleteAlarm();
      return;
    }

    void this.ctx.storage.setAlarm(
      Date.now() + this.getEffectivePollIntervalMs(),
    );
  }

  private async onStatusSubscriptionsChanged(immediate: boolean): Promise<void> {
    if (this.statusSubscriptions.size === 0) {
      await this.ctx.storage.deleteAlarm();
      return;
    }

    this.scheduleStatusAlarm();
    if (immediate) {
      await this.collectAndPushStatus();
    }
  }

  private pushStatusPayload(payload: StatusPushPayload): void {
    if (!this.terminalWs || this.terminalWs.readyState !== WebSocket.OPEN) {
      return;
    }

    try {
      this.terminalWs.send(
        JSON.stringify({
          type: "metrics",
          serverId: payload.serverId,
          collectedAt: payload.collectedAt,
          metrics: payload.metrics,
        }),
      );
    } catch {
      // ignore
    }
  }

  private pushStatusError(message: string): void {
    if (!this.terminalWs || this.terminalWs.readyState !== WebSocket.OPEN) {
      return;
    }

    try {
      this.terminalWs.send(
        JSON.stringify({
          type: "metrics_error",
          message,
        }),
      );
    } catch {
      // ignore
    }
  }

  private async collectAndPushStatus(): Promise<void> {
    if (this.statusSubscriptions.size === 0) return;

    const run = async () => {
      const session = this.activeSession;
      if (!session) {
        this.pushStatusError("请先连接终端会话");
        return;
      }

      try {
        const payload = await this.gatherStatusPayload(
          session,
          this.getEffectiveProcessLimit(),
        );
        this.pushStatusPayload(payload);
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Status collection failed";
        this.pushStatusError(message);
      }
    };

    const next = (this.statusPushInFlight ?? Promise.resolve()).then(run);
    this.statusPushInFlight = next.then(
      () => {},
      () => {},
    );
    await next;
  }

  private async gatherStatusPayload(
    session: SessionRow,
    processLimit: number,
  ): Promise<StatusPushPayload> {
    const deadline = Date.now() + 30_000;

    while (Date.now() < deadline) {
      if (this.bootstrapping) {
        try {
          await this.bootstrapping;
        } catch {
          break;
        }
      }

      if (this.sshSession?.isSSHReady()) {
        const config = await this.resolveConnectionConfig(session);
        if (!config) {
          throw new Error("服务器配置不存在");
        }

        await this.ensureStatusSession(session, config);
        if (!this.statusSession?.isSSHReady()) {
          throw new Error(this.lastStatusHostKeyError ?? "状态采集连接未就绪");
        }

        const result = await this.collectStatusMetrics(
          session,
          config,
          processLimit,
        );
        const parsed = parseStatusOutput(result.stdout);
        const now = Date.now();
        const { netRxRate, netTxRate, sample } = computeNetRates(
          parsed.netRxBytes,
          parsed.netTxBytes,
          this.lastNetSample,
          now,
        );
        if (sample) {
          this.lastNetSample = sample;
        }
        const { cpuUsedPercent, sample: cpuSample } = computeCpuUsage(
          parsed.cpuTotalJiffies,
          parsed.cpuIdleJiffies,
          this.lastCpuSample,
          now,
        );
        if (cpuSample) {
          this.lastCpuSample = cpuSample;
        }
        const { interfaces: netInterfaces, samples: netInterfaceSamples } =
          computeInterfaceNetRates(
            parsed.netInterfaces,
            this.lastNetInterfaceSamples,
            now,
          );
        this.lastNetInterfaceSamples = netInterfaceSamples;
        const { containers, samples: containerNetSamples } =
          computeContainerNetRates(
            parsed.metrics.containers,
            parsed.containerNetBytes,
            this.lastContainerNetSamples,
            now,
          );
        this.lastContainerNetSamples = containerNetSamples;
        parsed.metrics.netRxRate = netRxRate;
        parsed.metrics.netTxRate = netTxRate;
        parsed.metrics.cpuUsedPercent = cpuUsedPercent;
        parsed.metrics.netInterfaces = netInterfaces;
        parsed.metrics.containers = containers;

        return {
          serverId: session.server_id,
          collectedAt: new Date(now).toISOString(),
          metrics: parsed.metrics,
        };
      }

      await new Promise((resolve) => setTimeout(resolve, 200));
    }

    throw new Error(
      this.sshSession ? "SSH 连接未就绪，请稍后重试" : "请先连接终端会话",
    );
  }

  private async handleStatus(
    session: SessionRow,
    request: Request,
  ): Promise<Response> {
    const processLimit = parseProcessLimitParam(
      new URL(request.url).searchParams.get("processLimit"),
    );

    try {
      const payload = await this.gatherStatusPayload(session, processLimit);
      return Response.json(payload);
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Status collection failed";
      const status =
        message === "请先连接终端会话" ||
        message === "SSH 连接未就绪，请稍后重试" ||
        message.includes("主机指纹尚未确认")
          ? 503
          : 500;
      return Response.json({ error: message }, { status });
    }
  }

  private async resolveServerRecord(
    session: SessionRow,
  ): Promise<ServerRecordWithNetwork | null> {
    if (this.serverRecord && this.serverRecord.id === session.server_id) {
      return this.serverRecord;
    }

    const serverRecord = await getServer(
      this.env.DB,
      session.user_id,
      session.server_id,
    );
    if (!serverRecord) return null;

    this.serverRecord = serverRecord;
    return serverRecord;
  }

  private async resolveConnectionConfig(
    session: SessionRow,
  ): Promise<SSHConnectionConfig | null> {
    if (this.connectionConfig) {
      return this.connectionConfig;
    }

    const serverRecord = await this.resolveServerRecord(session);
    if (!serverRecord) return null;

    const credential = await getCredentialValue(
      this.env.DB,
      session.user_id,
      serverRecord.credential_ref,
      this.env,
    );
    if (credential === null || (!serverRecord.tailscale_ssh && !credential)) {
      return null;
    }

    this.connectionConfig = buildSSHConnectionConfig(serverRecord, credential);
    return this.connectionConfig;
  }

  private closeStatusSession(clearNetSample = false): void {
    this.statusSession?.close();
    this.statusSession = null;
    this.statusBootstrapping = null;
    if (clearNetSample) {
      this.lastStatusHostKeyError = null;
      this.lastNetSample = null;
      this.lastCpuSample = null;
      this.lastNetInterfaceSamples = null;
      this.lastContainerNetSamples = null;
    }
  }

  private async ensureStatusSession(
    sessionRow: SessionRow,
    config: SSHConnectionConfig,
  ): Promise<void> {
    if (this.statusSession?.isSSHReady()) return;

    if (this.statusBootstrapping) {
      await this.statusBootstrapping;
      await this.waitForStatusReady(30_000);
      return;
    }

    this.closeStatusSession();
    this.lastStatusHostKeyError = null;

    this.statusBootstrapping = (async () => {
      const serverRecord = await this.resolveServerRecord(sessionRow);
      if (!serverRecord) {
        throw new Error("服务器配置不存在");
      }

      const networkMode: NetworkMode = isNetworkMode(serverRecord.network_mode)
        ? serverRecord.network_mode
        : "direct";
      const socket = await dialServerTransport({
        env: this.env,
        db: this.env.DB,
        userId: sessionRow.user_id,
        serverId: serverRecord.id,
        host: config.host,
        port: config.port,
        networkMode,
        networkProfileId: serverRecord.network_profile_id ?? null,
        jumpServerId: serverRecord.jump_server_id ?? null,
        channel: "status",
      });

      const noopWs = {
        send: () => {},
        close: () => {},
      } as unknown as WebSocket;

      const strictVerify = this.env.STRICT_HOST_KEY_VERIFY !== "false";
      const session = new SSHSession(
        noopWs,
        socket,
        config,
        strictVerify,
        false,
        undefined,
        true,
        (info) => this.verifyHostKeyForStatus(sessionRow, info),
      );
      this.statusSession = session;
      await session.startHandshake();
      await this.waitForStatusReady(30_000);
    })();

    try {
      await this.statusBootstrapping;
    } finally {
      this.statusBootstrapping = null;
    }
  }

  private async waitForStatusReady(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
      if (this.lastStatusHostKeyError) {
        throw new Error(this.lastStatusHostKeyError);
      }
      if (this.statusSession?.isSSHReady()) return;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }

    throw new Error(this.lastStatusHostKeyError ?? "状态采集连接未就绪");
  }

  private closeExecSession(): void {
    this.execSession?.close();
    this.execSession = null;
    this.execBootstrapping = null;
  }

  private async ensureExecSession(
    sessionRow: SessionRow,
    config: SSHConnectionConfig,
  ): Promise<SSHSession> {
    if (this.execSession?.isSSHReady()) return this.execSession;

    if (this.execBootstrapping) {
      await this.execBootstrapping;
      if (this.execSession?.isSSHReady()) return this.execSession;
    }

    this.closeExecSession();
    this.lastStatusHostKeyError = null;

    this.execBootstrapping = (async () => {
      const serverRecord = await this.resolveServerRecord(sessionRow);
      if (!serverRecord) {
        throw new Error("服务器配置不存在");
      }

      const networkMode: NetworkMode = isNetworkMode(serverRecord.network_mode)
        ? serverRecord.network_mode
        : "direct";
      const socket = await dialServerTransport({
        env: this.env,
        db: this.env.DB,
        userId: sessionRow.user_id,
        serverId: serverRecord.id,
        host: config.host,
        port: config.port,
        networkMode,
        networkProfileId: serverRecord.network_profile_id ?? null,
        jumpServerId: serverRecord.jump_server_id ?? null,
        channel: "status",
      });

      const noopWs = {
        send: () => {},
        close: () => {},
      } as unknown as WebSocket;

      const strictVerify = this.env.STRICT_HOST_KEY_VERIFY !== "false";
      const session = new SSHSession(
        noopWs,
        socket,
        config,
        strictVerify,
        false,
        undefined,
        true,
        (info) => this.verifyHostKeyForStatus(sessionRow, info),
      );
      this.execSession = session;
      await session.startHandshake();

      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        if (this.lastStatusHostKeyError) {
          throw new Error(this.lastStatusHostKeyError);
        }
        if (session.isSSHReady()) return;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
      throw new Error(this.lastStatusHostKeyError ?? "执行通道连接超时");
    })();

    try {
      await this.execBootstrapping;
    } finally {
      this.execBootstrapping = null;
    }

    if (!this.execSession?.isSSHReady()) {
      throw new Error("执行通道未就绪");
    }
    return this.execSession;
  }

  private async handleExec(
    session: SessionRow,
    request: Request,
  ): Promise<Response> {
    if (request.method !== "POST") {
      return Response.json({ error: "Method not allowed" }, { status: 405 });
    }
    if (!this.sshSession?.isSSHReady()) {
      return Response.json(
        { error: "SSH 连接未就绪，请先连接终端会话" },
        { status: 503 },
      );
    }

    let payload: { command?: string; timeoutMs?: number };
    try {
      payload = (await request.json()) as {
        command?: string;
        timeoutMs?: number;
      };
    } catch {
      return Response.json({ error: "Invalid JSON payload" }, { status: 400 });
    }

    const command = typeof payload.command === "string" ? payload.command : "";
    if (!command.trim()) {
      return Response.json({ error: "command is required" }, { status: 400 });
    }
    const rawTimeout =
      typeof payload.timeoutMs === "number" ? payload.timeoutMs : 15_000;
    const timeoutMs = Math.max(1_000, Math.min(25_000, Math.round(rawTimeout)));

    const run = this.execChain.then(async () => {
      const config = await this.resolveConnectionConfig(session);
      if (!config) {
        throw new Error("服务器连接凭据不可用");
      }
      const execSsh = await this.ensureExecSession(session, config);
      try {
        return await execSsh.execCommand(command, timeoutMs);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (this.isRetriableStatusError(msg)) {
          this.closeExecSession();
          const retrySsh = await this.ensureExecSession(session, config);
          return await retrySsh.execCommand(command, timeoutMs);
        }
        throw err;
      }
    });
    this.execChain = run.then(
      () => undefined,
      () => undefined,
    );

    try {
      const result = await run;
      return Response.json({
        stdout: result.stdout,
        stderr: result.stderr,
        exitCode: result.exitCode,
      });
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "Remote exec failed";
      const status =
        message.includes("主机指纹尚未确认") || message.includes("未就绪")
          ? 503
          : 500;
      return Response.json({ error: message }, { status });
    }
  }

  private isRetriableStatusError(message: string): boolean {
    return (
      message.includes("open failed") ||
      message.includes("Exec 通道打开失败") ||
      message.includes("Exec 请求被拒绝") ||
      message.includes("已有命令正在执行") ||
      message.includes("命令执行超时") ||
      message.includes("SSH 连接未就绪")
    );
  }

  private async collectStatusMetrics(
    sessionRow: SessionRow,
    config: SSHConnectionConfig,
    processLimit: number,
  ) {
    const lightCommand = buildLightStatusCommand();
    const processCommand = buildProcessMetricsCommand(processLimit);
    const run = async () => {
      try {
        const lightResult = await this.statusSession!.execCommand(
          lightCommand,
          8000,
        );
        const processResult = await this.statusSession!.execCommand(
          processCommand,
          8000,
        );
        return {
          stdout: `${lightResult.stdout}\n${processResult.stdout}`,
          stderr: `${lightResult.stderr}${processResult.stderr}`,
          exitCode: lightResult.exitCode || processResult.exitCode,
        };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (!this.isRetriableStatusError(message)) {
          throw error;
        }

        this.closeStatusSession();
        await this.ensureStatusSession(sessionRow, config);
        if (!this.statusSession?.isSSHReady()) {
          throw new Error(this.lastStatusHostKeyError ?? "状态采集连接未就绪");
        }
        const lightResult = await this.statusSession!.execCommand(
          lightCommand,
          8000,
        );
        const processResult = await this.statusSession!.execCommand(
          processCommand,
          8000,
        );
        return {
          stdout: `${lightResult.stdout}\n${processResult.stdout}`,
          stderr: `${lightResult.stderr}${processResult.stderr}`,
          exitCode: lightResult.exitCode || processResult.exitCode,
        };
      }
    };

    const result = this.statusCollectChain.then(run);
    this.statusCollectChain = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  private async startTerminal(
    ws: WebSocket,
    config: SSHConnectionConfig,
    sessionRow: SessionRow,
  ): Promise<void> {
    this.clearIdleTimer();
    this.resolvePendingHostKey("reject");
    this.terminalWs = ws;
    this.lastNetSample = null;

    if (this.sshSession) {
      this.sshSession.onActivity = undefined;
      this.sshSession.close();
      this.sshSession = null;
    }
    this.closeStatusSession(true);
    this.closeExecSession();

    try {
      await this.ensureSshSession(ws, config, sessionRow);
      await this.bootstrapping;
    } catch (error) {
      const message =
        error instanceof Error ? error.message : "SSH connection failed";
      try {
        ws.send(JSON.stringify({ type: "error", message: `连接失败: ${message}` }));
        ws.close(1011, message);
      } catch {
        // ignore
      }
      await this.cleanupTerminalSession();
    }
  }

  private async attachSftp(ws: WebSocket): Promise<void> {
    const deadline = Date.now() + 30_000;

    while (Date.now() < deadline) {
      if (this.bootstrapping) {
        try {
          await this.bootstrapping;
        } catch {
          break;
        }
      }

      if (this.sshSession?.isSSHReady()) {
        this.sftpSockets.add(ws);
        this.sshSession.attachSFTPWebSocket(ws);
        return;
      }

      await new Promise((resolve) => setTimeout(resolve, 200));
    }

    try {
      ws.send(
        JSON.stringify({
          type: "sftp_error",
          operation: "init",
          message: this.sshSession
            ? "SSH 连接未就绪，请稍后重试"
            : "请先连接终端会话",
        }),
      );
      ws.close(1013, "SSH session not ready");
    } catch {
      // ignore
    }
  }

  private async ensureSshSession(
    ws: WebSocket,
    config: SSHConnectionConfig,
    sessionRow: SessionRow,
  ): Promise<void> {
    if (this.sshSession && this.bootstrapping) {
      await this.bootstrapping;
      return;
    }

    if (this.sshSession) return;

    this.bootstrapping = (async () => {
      const serverRecord = await this.resolveServerRecord(sessionRow);
      if (!serverRecord) {
        throw new Error("服务器配置不存在");
      }

      const networkMode: NetworkMode = isNetworkMode(serverRecord.network_mode)
        ? serverRecord.network_mode
        : "direct";
      const socket = await dialServerTransport({
        env: this.env,
        db: this.env.DB,
        userId: sessionRow.user_id,
        serverId: serverRecord.id,
        host: config.host,
        port: config.port,
        networkMode,
        networkProfileId: serverRecord.network_profile_id ?? null,
        jumpServerId: serverRecord.jump_server_id ?? null,
        channel: "terminal",
        onStatus: (message) => {
          try {
            ws.send(JSON.stringify({ type: "status", message }));
          } catch {
            // ignore
          }
        },
      });

      if (this.terminalWs !== ws) {
        try {
          await socket.close();
        } catch {
          // ignore
        }
        return;
      }

      this.connectionConfig = config;
      const strictVerify = this.env.STRICT_HOST_KEY_VERIFY !== "false";
      const session = new SSHSession(
        ws,
        socket,
        config,
        strictVerify,
        false,
        undefined,
        false,
        (info) => this.verifyHostKeyForTerminal(sessionRow, ws, info),
      );
      session.onActivity = () => this.recordActivity();
      this.sshSession = session;
      this.recordActivity();
      try {
        await session.startHandshake();
      } catch (error) {
        session.onActivity = undefined;
        session.close();
        this.clearIdleTimer();
        throw error;
      }
    })();

    try {
      await this.bootstrapping;
    } finally {
      this.bootstrapping = null;
    }
  }
}

function parseRequestUrl(
  url: string,
): { sessionId: string; channel: "terminal" | "sftp" | "status" | "exec" } | null {
  const pathname = new URL(url).pathname;
  const execMatch = pathname.match(/\/sessions\/([^/]+)\/exec$/);
  if (execMatch?.[1]) {
    return { sessionId: execMatch[1], channel: "exec" };
  }
  const statusMatch = pathname.match(/\/sessions\/([^/]+)\/status$/);
  if (statusMatch?.[1]) {
    return { sessionId: statusMatch[1], channel: "status" };
  }
  const sftpMatch = pathname.match(/\/sessions\/([^/]+)\/sftp\/ws$/);
  if (sftpMatch?.[1]) {
    return { sessionId: sftpMatch[1], channel: "sftp" };
  }
  const terminalMatch = pathname.match(/\/sessions\/([^/]+)\/ws$/);
  if (terminalMatch?.[1]) {
    return { sessionId: terminalMatch[1], channel: "terminal" };
  }
  return null;
}
