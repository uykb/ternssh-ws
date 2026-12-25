import type { DuplexByteStream, TransportDialer } from "./types";

interface VpcSocketLike {
  readable: ReadableStream<Uint8Array>;
  writable: WritableStream<Uint8Array>;
  opened?: Promise<unknown>;
  close(): Promise<void> | void;
}

interface VpcBindingLike {
  connect(address: { hostname: string; port: number }): VpcSocketLike;
}

export interface CfVpcDialerOptions {
  bindingName: string;
  env: Env;
}

function formatConnectHostname(host: string): string {
  const trimmed = host.trim();
  if (trimmed.startsWith("[") && trimmed.endsWith("]")) {
    return trimmed;
  }
  return trimmed.includes(":") ? `[${trimmed}]` : trimmed;
}

/**
 * Dials a private network host via a Cloudflare Workers VPC Service binding.
 */
export class CfVpcDialer implements TransportDialer {
  readonly name = "cf_vpc";
  private readonly bindingName: string;
  private readonly env: Env;

  constructor(options: CfVpcDialerOptions) {
    this.bindingName = options.bindingName.trim();
    this.env = options.env;
  }

  async dial(targetHost: string, targetPort: number): Promise<DuplexByteStream> {
    if (!this.bindingName) {
      throw new Error("Cloudflare Workers VPC Binding 名称未配置");
    }
    if (!targetHost.trim()) {
      throw new Error("目标主机不能为空");
    }
    if (!Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
      throw new Error("目标端口无效");
    }

    const envRecord = this.env as unknown as Record<string, unknown>;
    const candidate = envRecord[this.bindingName] as VpcBindingLike | undefined;

    if (!candidate || typeof candidate.connect !== "function") {
      throw new Error(
        `未找到 Cloudflare Workers VPC 绑定 "${this.bindingName}"，请在 wrangler.jsonc 中配置 vpc_services 并重新部署 Worker`,
      );
    }

    const socket = candidate.connect({
      hostname: formatConnectHostname(targetHost),
      port: targetPort,
    });

    try {
      if (socket.opened) {
        await socket.opened;
      }
    } catch (error) {
      try {
        await socket.close();
      } catch {
        // ignore
      }
      throw error;
    }

    let closed = false;
    return {
      readable: socket.readable,
      writable: socket.writable,
      close: async () => {
        if (closed) return;
        closed = true;
        try {
          await socket.close();
        } catch {
          // ignore
        }
      },
    };
  }
}
